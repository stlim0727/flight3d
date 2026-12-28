import { Peer } from 'peerjs';
import { RoomSession } from './RoomSession.js';
import { WaitingLease, WAITING_TIMEOUT_MS } from './WaitingLease.js';
import { newRoom, validRoom, roomPeerId, VERSION } from './protocol.js';

import { peerOptions } from './peerOptions.js';

/** Exactly one admitted peer. PeerJS is confined here so protocol tests need no browser. */
export class PeerRoom {
  constructor({ room, hostRoom, name, config, contract, voice, options = peerOptions(), prepare, fly, changed = () => {}, remoteStream = () => {}, ended = () => {}, waitingMs = WAITING_TIMEOUT_MS }) {
    if ((room && hostRoom) || (hostRoom && !validRoom(hostRoom)) || (room && !validRoom(room))) throw new Error('invalid-room');
    this.host = !room; this.room = room || hostRoom || newRoom(); this.closed = false; this.disposed = false; this.waitingMs = waitingMs; this.rejections = new Map();
    this.peerConnecting = false;
    this.signalingReconnects = 0;
    Object.assign(this, { voice, changed, remoteStream, ended });
    this.session = new RoomSession({ host: this.host, name, config, ...(contract ? { contract } : {}), prepare, canStart: () => this.checkWaiting(),
      fly: () => { this.hasStarted = true; fly?.(); },
      send: m => this.send(m), changed, ended: reason => this.close(reason) });
    this.peer = new Peer(this.host ? roomPeerId(this.room) : undefined, options);
    this.peer.on('open', () => {
      if (this.closed) return;
      this.registered = true;
      this.signalingReconnects = 0;
      if (this.host && !this.waitingLease) this.waitingLease = new WaitingLease({ duration: this.waitingMs });
      this.changed();
      if (!this.host && !this.connection) this.attach(this.peer.connect(roomPeerId(this.room), { reliable: true, serialization: 'json', metadata: { version: VERSION } }));
    });
    this.peer.on('connection', conn => {
      this.checkWaiting();
      if (this.closed) { this.reject(conn, 'cancelled'); return; }
      if (!this.host || this.connection) { this.reject(conn, 'full'); return; }
      this.peerConnecting = true;
      this.changed();
      this.attach(conn);
    });
    this.peer.on('call', call => {
      if (!this.checkWaiting()) { call.close(); return; }
      if (this.closed || !this.connection?.open || call.peer !== this.connection.peer || this.call || !this.voice) { call.close(); return; }
      this.attachCall(call); call.answer(this.voice.stream);
    });
    this.peer.on('error', error => {
      this.transportError = error.type;
      if (this.closed) { this.dispose(); return; }
      const transientSignaling = error.type === 'network'
        || error.type === 'server-error'
        || error.type === 'socket-error'
        || error.type === 'socket-closed';
      if (transientSignaling && this.connection?.open) return;
      this.close(error.type === 'peer-unavailable' ? 'not-found' : 'connection');
    });
    this.peer.on('disconnected', () => {
      if (this.closed) { this.dispose(); return; }
      // Once WebRTC P2P is open, a transient PeerJS signaling WebSocket drop must not tear down
      // the live flight (or drop the host address so late joiners see 'not-found' instead of 'full').
      if (this.connection?.open) {
        if (this.signalingReconnects < 3 && typeof this.peer.reconnect === 'function' && !this.reconnectTimer) {
          const delayMs = 250 * (2 ** this.signalingReconnects);
          this.signalingReconnects += 1;
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.closed || !this.connection?.open) return;
            try { this.peer.reconnect(); } catch { /* keep P2P alive */ }
          }, delayMs);
        }
        return;
      }
      this.close('connection');
    });
    this.lastHeartbeat = performance.now();
    this.timer = setInterval(() => {
      if (!this.checkWaiting()) return;
      const seconds = this.waitingSeconds;
      if (seconds !== this.shownSeconds) { this.shownSeconds = seconds; this.changed(); }
      if (performance.now() - this.lastHeartbeat < 1000) return;
      this.lastHeartbeat = performance.now();
      if (this.host && this.registered && !this.connection) this.session.createdAt = performance.now();
      this.session.tick();
    }, 100);
  }
  // Only until a friend is admitted: a joined room never expires while waiting for Start.
  get waiting() { return this.host && this.registered && !this.closed && this.session.state === 'connecting'; }
  get waitingSeconds() { return this.waiting ? Math.ceil(this.waitingLease.remaining / 1000) : null; }
  checkWaiting() {
    if (this.closed) return false;
    if (this.waiting && this.waitingLease.expired) { this.close('cancelled'); return false; }
    return true;
  }
  keepWaiting() {
    if (!this.checkWaiting() || !this.waiting || !this.waitingLease.renew()) return false;
    this.changed(); return true;
  }
  reject(conn, reason) {
    let retryTimer = null;
    let closeTimer = null;
    const cleanup = () => {
      if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
      this.rejections.delete(conn);
      try { conn.close(); } catch { /* already closed */ }
    };
    // Chrome can drop or throw INVALID_STATE on the answerer's first send as its channel opens,
    // so repeat the reason, a bounded number of times, both on a short timer and when the peer speaks.
    let replies = 0;
    const send = () => {
      if (this.disposed) { cleanup(); return; }
      if (conn.open && replies < 5) {
        try {
          conn.send({ type: 'reject', reason });
          replies += 1;
        } catch {
          // Retry on the next interval tick or incoming data frame.
        }
      }
      if (replies >= 5 && retryTimer) { clearInterval(retryTimer); retryTimer = null; }
    };
    closeTimer = setTimeout(cleanup, 5000);
    this.rejections.set(conn, cleanup);
    conn.on('error', cleanup);
    conn.on('open', () => {
      send();
      if (!this.rejections.has(conn)) return;
      if (!retryTimer && replies < 5) retryTimer = setInterval(send, 250);
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(cleanup, 2000);
    });
    conn.on('data', send);
  }
  attach(conn) {
    this.connection = conn;
    conn.on('open', () => {
      this.peerConnecting = false;
      if (!this.checkWaiting()) { conn.close(); return; }
      this.session.opened(); this.changed();
    });
    conn.on('data', message => {
      if (typeof message !== 'object' || message === null || JSON.stringify(message).length > 4096) return;
      if (!this.checkWaiting()) return;
      // Bound work from a peer independently of rendering and room heartbeat.
      const second = Math.floor(performance.now() / 1000);
      if (second !== this.messageSecond) { this.messageSecond = second; this.messageCount = 0; }
      if (++this.messageCount > 100) { this.close('connection'); return; }
      this.session.receive(message);
      if (!this.host && this.session.state === 'connected' && !this.call && this.voice) {
        this.attachCall(this.peer.call(conn.peer, this.voice.stream));
      }
    });
    conn.on('close', () => {
      this.peerConnecting = false;
      this.close(this.hasStarted ? 'peer-left' : 'cancelled');
    });
    conn.on('error', () => {
      this.peerConnecting = false;
      this.close('connection');
    });
  }
  attachCall(call) {
    if (!call) return;
    this.call = call;
    call.on('stream', stream => { if (this.closed || this.call !== call) return; this.mediaConnected = true; this.remoteStream(stream); this.changed(); });
    call.on('close', () => { this.mediaConnected = false; this.voiceError = !this.closed; this.changed(); });
    call.on('error', () => { this.mediaConnected = false; this.voiceError = true; this.changed(); });
  }
  send(message) {
    if (!this.connection?.open || this.closed) return;
    if (message.type === 'snapshot' && this.connection.dataChannel?.bufferedAmount > 16384) return;
    try { this.connection.send(message); } catch { this.close('connection'); }
  }
  close(reason = 'left') {
    if (this.closed) return;
    this.peerConnecting = false;
    this.send({ type: 'bye', reason: reason === 'cancelled' ? 'cancelled' : 'peer-left' }); this.closed = true; clearInterval(this.timer);
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.session.end(reason);
    for (const cleanup of [...this.rejections.values()]) cleanup();
    this.rejections.clear();
    this.call?.close(); this.connection?.close(); this.voice?.close();
    // Keep a cancelled host address reserved while this tab lives, so late joiners
    // get an explicit rejection rather than joining a silently abandoned room.
    if (!this.host || !this.registered || this.disposed || reason === 'connection') this.peer.destroy();
    this.ended(reason); this.changed();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.close();
    for (const cleanup of [...this.rejections.values()]) cleanup();
    this.rejections.clear(); this.peer.destroy();
  }
}
