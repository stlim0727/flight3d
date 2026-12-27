import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';

// Load the production adapter without importing its browser-only PeerJS dependency.
const source = readFileSync(new URL('../src/multiplayer/PeerRoom.js', import.meta.url), 'utf8');
const PeerRoom = new Function(`return (${source.slice(source.indexOf('export class ') + 7)});`)();

test('rejected peers get the reason again when an opening send is dropped', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = Object.assign(Object.create(PeerRoom.prototype), { disposed: false, rejections: new Map() });
  const conn = Object.assign(new EventEmitter(), { open: false, sent: [], closed: 0,
    send(m) { this.sent.push(m); }, close() { this.closed++; } });
  room.reject(conn, 'full');
  // Chrome can report the answerer's channel open while dropping its first send (INVALID_STATE).
  conn.open = true; conn.emit('open'); conn.sent.length = 0;
  conn.emit('data', { type: 'hello' });
  assert.deepEqual(conn.sent, [{ type: 'reject', reason: 'full' }]);
  for (let i = 0; i < 20; i++) conn.emit('data', { type: 'ping' });
  assert.ok(conn.sent.length <= 5, 'a rejected peer cannot drive unbounded replies');
  t.mock.timers.tick(2000);
  assert.equal(conn.closed, 1); assert.equal(room.rejections.size, 0);
});

test('transient signaling disconnect keeps an open P2P room alive and reconnects with bounded retries', () => {
  const peer = Object.assign(new EventEmitter(), {
    reconnectCalls: 0,
    connectCalls: 0,
    reconnect() { this.reconnectCalls += 1; },
    connect() { this.connectCalls += 1; return {}; },
    destroy() {},
  });
  let closeReason = null;
  const FakePeer = class { constructor() { return peer; } };
  const FakeSession = class { constructor() { this.state = 'connected'; } tick() {} end() {} };
  const FakeLease = class { get expired() { return false; } get remaining() { return 60000; } renew() { return true; } };
  const Ctor = new Function(
    'Peer', 'RoomSession', 'WaitingLease', 'WAITING_TIMEOUT_MS', 'newRoom', 'validRoom', 'roomPeerId', 'VERSION', 'peerOptions',
    `return (${source.slice(source.indexOf('export class ') + 7)});`,
  )(FakePeer, FakeSession, FakeLease, 60000, () => 'ABCDEF', () => true, id => `r-${id}`, 1, () => ({}));

  const room = new Ctor({ name: 'Host', config: {}, ended: r => { closeReason = r; } });
  clearInterval(room.timer);
  peer.emit('open');
  room.connection = { open: true };
  // Signaling drops 4 times while P2P stays open: room must stay alive and cap reconnects at 3.
  for (let i = 0; i < 4; i++) peer.emit('disconnected');
  assert.equal(closeReason, null, 'open P2P room must survive signaling disconnect');
  assert.equal(room.closed, false);
  assert.equal(peer.reconnectCalls, 3);
  // Once signaling reopens, guest must not open a duplicate data connection and retry counter resets.
  peer.emit('open');
  assert.equal(room.signalingReconnects, 0);
  assert.equal(peer.connectCalls, 0);
  // If signaling drops with NO open P2P connection, room still closes cleanly.
  room.connection = null;
  peer.emit('disconnected');
  assert.equal(closeReason, 'connection');
  assert.equal(room.closed, true);
});
