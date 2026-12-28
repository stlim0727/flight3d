import { peerOptions } from './peerOptions.js';
import { VoiceLink } from './VoiceLink.js';
import { MultiplayerDialog } from './MultiplayerDialog.js';
import { RemoteAircraft } from './RemoteAircraft.js';
import { inviteUrl, parseRoom, inviteCompatibilityFailure, DEFAULT_CONFIG, slotOffset } from './protocol.js';
import { t, bindText } from '../i18n/index.js';
import { setSimulationWind } from '../physics/WindField.js';
import { bindMultiplayerPreferences } from './preferences.js';
import { RoomDirectoryClient } from './RoomDirectoryClient.js';
import { HEARTBEAT_INTERVAL_MS } from './roomDirectory.js';
import { RoomReplaySession } from '../replay/RoomReplaySession.js';
import { ROOM_REPLAY_ENABLED } from '../replay/replayConfig.js';
import { Atmosphere } from '../physics/Atmosphere.js';

const PRODUCTION_DIRECTORY_URL = 'https://flight3d-room-directory.stlim0727.workers.dev';

const DEFAULT_DIRECTORY_URL = typeof window !== 'undefined'
  ? (window.__FLIGHT3D_DIRECTORY_URL__
    || (typeof import.meta !== 'undefined' && import.meta.env?.VITE_MULTIPLAYER_DIRECTORY_URL)
    || (typeof import.meta !== 'undefined' && import.meta.env?.DEV ? '' : PRODUCTION_DIRECTORY_URL))
  : null;

export class MultiplayerController {
  constructor(sim) {
    this.sim = sim; this.preparing = false; this.preparationHold = false;
    this.roomReplay = ROOM_REPLAY_ENABLED ? new RoomReplaySession(sim.replayStore, {
      onSaved: result => {
        if (!result.entry) sim.showToast(() => t('replay.roomSaveFailed'));
      },
    }) : null;
    this.remoteCrashed = false;
    this.soloControls = new Map();
    this.dialog = document.getElementById('mp-dialog');
    this.modal = new MultiplayerDialog(sim, this.dialog, () => this.dismissDialog());
    document.getElementById('mp-open-create').onclick = () => this.openDialog('host');
    document.getElementById('mp-open-private').onclick = () => this.openDialog('join');
    const roomMenu = document.getElementById('mp-room-menu');
    roomMenu.onclick = () => this.openDialog();
    sim.flightUi?.setElements?.('multiplayer', [{
      id: 'mp-room-menu',
      element: roomMenu,
      priority: 3500,
      preferredPosition: 'top-right',
      minWidth: 80,
      minHeight: 36,
      spill: 'never',
    }]);
    document.getElementById('mp-dialog-close').onclick = () => this.dismissDialog();
    document.getElementById('mp-keep-waiting').onclick = () => this.room?.keepWaiting();
    this.audio = document.getElementById('mp-audio');
    this.roomInput = document.getElementById('mp-room');
    this.publicCheckbox = document.getElementById('mp-public-room');
    this.refreshRoomsBtn = document.getElementById('mp-refresh-rooms');
    this.roomListContainer = document.getElementById('mp-room-list');
    const dirUrl = typeof window !== 'undefined' ? (window.__FLIGHT3D_DIRECTORY_URL__ ?? DEFAULT_DIRECTORY_URL) : null;
    this.directoryClient = new RoomDirectoryClient({ directoryUrl: dirUrl });
    this.hostDirectoryClient = null;
    this.isPublicHost = false;
    this.registeringHost = false;
    this.registrationGeneration = 0;
    this.refreshingRooms = false;
    this.lastJoinMethod = 'code';
    this.connectStartedAt = null;
    this.hasConnected = false;
    this.connecting = false;
    this.iceServersPromise = null;
    this.ensureIceServers();
    if (this.refreshRoomsBtn) this.refreshRoomsBtn.onclick = () => this.refreshOpenRooms();
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.directoryChannel = new BroadcastChannel('flight3d-directory-channel');
        this.directoryChannel.onmessage = () => this.refreshRoomListIfVisible();
      } catch {}
    }
    this.preferences = bindMultiplayerPreferences();
    document.getElementById('mp-create').onclick = () => this.connect();
    document.getElementById('mp-join').onclick = () => {
      this.lastJoinMethod = 'code';
      this.connectInvite(this.roomInput.value);
    };
    document.getElementById('mp-start').onclick = () => {
      this.sim.ensureAudio?.();
      this.playAudio();
      this.room?.session.start();
    };
    document.getElementById('mp-respawn').onclick = () => this.respawnLocal();
    document.getElementById('mp-leave').onclick = () => this.room?.close();
    document.getElementById('mp-copy-code').onclick = () => this.copyInvite('code');
    document.getElementById('mp-copy').onclick = () => this.copyInvite('link');
    document.getElementById('mp-microphone').onclick = () => {
      this.sim.ensureAudio?.();
      this.playAudio();
      if (this.voice?.microphone) {
        const newMuted = !this.voice.muted;
        this.voice.setMuted(newMuted);
        this.sim.analytics?.trackMultiplayerVoiceToggled?.({ enabled: true, muted: newMuted });
      } else {
        this.enableVoiceMicrophone();
        this.sim.analytics?.trackMultiplayerVoiceToggled?.({ enabled: true, muted: false });
      }
    };
    document.getElementById('mp-listen').onclick = () => {
      this.sim.ensureAudio?.();
      this.playAudio();
    };
    document.getElementById('mp-mute').onclick = () => {
      this.audio.muted = !this.audio.muted;
      this.syncRemoteAudioOutput();
      this.refresh();
    };
    window.addEventListener('pagehide', () => {
      this.roomReplay?.finish('pagehide');
      this.registrationGeneration++;
      this.registeringHost = false;
      this.hostDirectoryClient?.unregister();
      this.hostDirectoryClient = null;
      this.directoryChannel?.close();
      this.room?.dispose();
    });
    this.refresh();
    const params = new URLSearchParams(location.search);
    this.joinInvite(params.has('r') || params.has('room') ? location.href : null);
  }
  joinInvite(invite) {
    if (invite === null) return;
    this.lastJoinMethod = 'invite';
    this.chooseSetup('join');
    this.roomInput.value = invite;
    this.openDialog();
    this.connectInvite(invite);
  }
  connectInvite(invite) {
    const room = parseRoom(invite);
    if (!room) { this.message = 'invalid-room'; this.refresh(); return; }
    if (inviteCompatibilityFailure(invite)) { this.message = 'incompatible'; this.refresh(); return; }
    this.connect(room);
  }
  chooseSetup(mode) {
    for (const path of ['host', 'join']) {
      const panel = document.getElementById(`mp-${path}-panel`);
      if (panel) panel.hidden = path !== mode;
    }
  }
  ensureIceServers() {
    if (!this.iceServersPromise) {
      this.iceServersPromise = (this.directoryClient?.getIceServers?.() || Promise.resolve(null))
        .catch(() => null)
        .finally(() => {
          this.iceServersPromise = null;
        });
    }
    return this.iceServersPromise;
  }
  get modalOpen() { return this.dialog.open; }
  openDialog(mode) {
    if (mode) this.chooseSetup(mode);
    this.ensureIceServers();
    this.modal.open();
    this.refresh();
  }
  /** The room browser lives in the lobby's multi tab, so refresh it only while that tab is showing. */
  refreshRoomListIfVisible() {
    const tab = document.getElementById('lobby-tab-multi');
    if (!this.active && tab?.getAttribute('aria-selected') === 'true') this.refreshOpenRooms();
  }
  dismissDialog() {
    if (this.connecting || (this.active && this.room.session.state !== 'flying')) {
      this.registrationGeneration++;
      this.connecting = false;
      this.registeringHost = false;
      this.hostDirectoryClient?.unregister();
      this.hostDirectoryClient = null;
      this.room?.close('cancelled');
    }
    this.modal.close();
    this.refreshRoomListIfVisible();
  }
  async copyInvite(kind) {
    if (!this.active) return;
    const room = this.room;
    const input = document.getElementById(kind === 'code' ? 'mp-code' : 'mp-invite');
    let copied = false;
    try { await navigator.clipboard.writeText(kind === 'code' ? room.room : input.value); copied = true; }
    catch { /* Offer manual selection below if this room is still live. */ }
    // Permission prompts can outlive the waiting deadline or a replacement room.
    if (room !== this.room || room.closed) return;
    if (!copied) {
      if (kind === 'link') document.getElementById('mp-link-details').open = true;
      input.select();
    }
    this.message = copied ? 'copied' : 'copy-manually'; this.refresh();
  }
  get active() { return Boolean(this.room && !this.room.closed); }
  get locked() { return this.active && !this.preparing; }
  loadPeerRoom() {
    return import('./PeerRoom.js').then(mod => mod.PeerRoom);
  }
  async connect(room) {
    if (this.active || this.connecting || this.preparing || this.sim.startingFlight || this.sim.airportLoading) return;
    this.preferences.save();
    this.message = null;
    this.connecting = true;
    const generation = (this.registrationGeneration = (this.registrationGeneration || 0) + 1);
    this.registeringHost = false;
    this.hostDirectoryClient?.unregister();
    this.hostDirectoryClient = null;
    this.isPublicHost = !room && Boolean(this.publicCheckbox?.checked);
    this.room?.dispose();
    this.connectStartedAt = performance.now();
    this.hasConnected = false;
    const config = Object.fromEntries(Object.keys(DEFAULT_CONFIG).map(key => [key, document.getElementById(`mp-${key}`).value]));

    const icePromise = Promise.resolve(this.ensureIceServers()).catch(() => null);
    const peerRoomPromise = this.loadPeerRoom();
    const [iceResult, peerRoomResult] = await Promise.allSettled([icePromise, peerRoomPromise]);

    if (generation !== this.registrationGeneration) {
      return;
    }

    const dynamicServers = iceResult.status === 'fulfilled' ? iceResult.value : null;

    try {
      if (peerRoomResult.status !== 'fulfilled') {
        throw peerRoomResult.reason;
      }
      const PeerRoom = peerRoomResult.value;
      this.voice = new VoiceLink({ changed: () => this.refresh() });
      // Invite URLs join without a gesture; blocked audio can be enabled in the modal.
      this.voice.context.resume().catch(() => {});
      this.sim.ensureAudio?.();
      this.playAudio();
      const options = peerOptions(undefined, dynamicServers);
      const contract = typeof this.sim.kernel?.getSessionContract === 'function'
        ? await this.sim.kernel.getSessionContract({ onlyWhenAddonsActive: true })
        : undefined;
      if (generation !== this.registrationGeneration) {
        this.voice?.close?.();
        this.voice = null;
        return;
      }
      this.room = new PeerRoom({ room, name: document.getElementById('mp-name').value, config, contract, voice: this.voice, options,
        prepare: (c, slot) => this.prepare(c, slot), fly: () => this.startTogether(),
        changed: () => this.refresh(),
        remoteStream: stream => {
          this.audio.srcObject = stream;
          this.voice?.attachRemoteStream?.(stream);
          for (const track of stream?.getAudioTracks?.() ?? []) {
            track.addEventListener?.('unmute', () => this.playAudio());
          }
          this.playAudio();
        },
        ended: reason => this.ended(reason) });
      this.connecting = false;
      if (!room) {
        this.sim.analytics?.trackMultiplayerRoomCreated?.({
          room: this.room.room,
          scenario: config.scenario,
          aircraft: config.aircraft,
          airport: config.airport,
          isPublic: this.isPublicHost,
        });
      } else {
        this.sim.analytics?.trackMultiplayerRoomJoined?.({
          room: this.room.room,
          method: this.lastJoinMethod || 'code',
        });
      }
      this.enableVoiceMicrophone();
      this.snapshotTimer = setInterval(() => this.sendSnapshot(), 1000 / 15);
    } catch {
      if (generation === this.registrationGeneration) {
        this.connecting = false;
      }
      this.voice?.close();
      this.message = 'connection';
    }
    this.refresh();
  }
  enableVoiceMicrophone() {
    const pending = this.voice?.enableMicrophone?.();
    pending?.then?.(() => {
      if (!this.active) return;
      this.sim.ensureAudio?.();
      this.playAudio();
    }, () => {});
    return pending;
  }
  syncRemoteAudioOutput() {
    const elementPlaying = Boolean(this.audio?.srcObject && !this.playbackBlocked && this.audio.paused !== true);
    const useWebAudioFallback = Boolean(this.audio?.srcObject && !this.audio?.muted && !elementPlaying);
    this.voice?.setRemoteOutput?.(useWebAudioFallback);
  }
  startTogether() {
    this.preparationHold = false;
    this.remoteCrashed = false;
    this.modal.close({ resume: false });
    this.sim.gameFlow.enterFlight(); this.sim.syncFlowUi();
    const session = this.room?.session;
    this.roomReplay?.start({ ...session.config, timeOfDay: this.sim.sky.timeOfDay,
      room: { code: this.room.room, local: { name: session.name, slot: this.slot,
        aircraft: session.config.aircraft } } },
    [{ name: session.remoteName, slot: 1 - this.slot, aircraft: session.config.aircraft }]);
    this.sim.ensureAudio?.();
    this.playAudio();
    this.sim.analytics?.trackMultiplayerRoundStarted?.({
      room: this.room?.room,
      round: this.room?.session?.round ?? 1,
      scenario: this.sim.lastPresetType ?? this.room?.session?.config?.scenario,
      aircraft: this.sim.currentAircraftId ?? this.room?.session?.config?.aircraft,
      airport: this.sim.activeAirport ?? this.room?.session?.config?.airport,
    });
  }
  releasePreparationHold() {
    const owned = this.preparationHold;
    this.preparationHold = false;
    if (owned && this.sim.gameFlow.state === 'paused') this.sim.gameFlow.resume();
  }
  async prepare(config, slot) {
    const room = this.room;
    // The saved-replay library stays open in a room; a round start must not fly under it.
    this.sim.replayPanel?.closeLibrary();
    this.openDialog();
    this.preparing = true; this.preparationHold = true; this.slot = slot;
    this.remoteCrashed = false;
    this.remote?.dispose(); this.remote = null;
    try {
      this.sim.pilotArena?.stop('multiplayer'); this.sim.demoDirector.stop();
      this.sim.gameFlow.returnToLobby(true); this.sim.gameFlow.holdForPendingStart();
      Object.assign(this.sim.lobby, { airport: config.airport, aircraft: config.aircraft, preset: config.scenario, pilotMode: 'human' });
      this.sim.lobby.mapPlan = null;
      await this.sim.fly();
      if (!this.active || this.room !== room) {
        this.releasePreparationHold();
        return;
      }
      if (this.sim.activeAirport !== config.airport || this.sim.currentAircraftId !== config.aircraft || this.sim.lastPresetType !== config.scenario) throw new Error('prepare-failed');
      this.sim.setTimeOfDay(12, { persist: false, userChoice: false });
      setSimulationWind(this.sim);
      this.sim.aero.windWorld.set(0, 0, 0);
      this.sim.gameFlow.pause();
      this.remote = new RemoteAircraft(this.sim.scene, config.aircraft, {
        terrain: this.sim.currentTerrain,
        explosionSystem: this.sim.explosionSystem,
        audio: this.sim.audio,
      });
    } finally { this.preparing = false; this.refresh(); }
  }
  /** Called exactly once at the end of each preset reset, including crash recovery. */
  respawn() {
    if (!this.active || !['starting', 'flying'].includes(this.room.session.state)) return;
    this.remoteCrashed = false;
    const sim = this.sim;
    sim.position.add(slotOffset(this.room.session.config.scenario, this.slot, sim.quaternion));
    sim.renderPose.reset(sim.position, sim.quaternion);
    sim.aircraft.group.position.copy(sim.position); sim.aircraft.group.quaternion.copy(sim.quaternion);
    sim.aircraft.group.updateMatrixWorld(true); sim.cameraSystem.snapToTarget(sim.aircraft.group);
    this.room.session.epoch++;
  }
  respawnLocal() {
    if (!this.active || this.room.session.state !== 'flying') return;
    this.remoteCrashed = false;
    this.sim.setPreset(this.room.session.config.scenario);
    this.modal.close({ resume: false });
    this.sim.gameFlow.enterFlight();
    this.sim.beginFlightRecording();
  }
  sendSnapshot() {
    if (!this.active || this.room.session.state !== 'flying') return;
    const sim = this.sim;
    this.room.session.snapshot({ p: sim.position.toArray(), q: sim.quaternion.toArray(), v: sim.linearVelocity.toArray(),
      crashed: sim.isCrashed, held: this.modalOpen || sim.browserBackgrounded === true || sim.gameFlow.isPhysicsFrozen(),
      gear: sim.gear.gearState, flaps: sim.aero.currentFlapAngle, talking: this.voice?.talking === true });
  }
  getCollisionTargets() {
    if (!this.active || this.room?.session?.state !== 'flying') return [];
    if (!this.remote || this.remote.disposed) return [];
    const sample = this.remote.group.userData.remote;
    if (!sample || sample.crashed || sample.held || sample.stale) return [];
    if (!this.remote.group.visible) return [];
    return [{
      position: this.remote.group.position,
      quaternion: this.remote.group.quaternion,
      aircraft: this.remote.aircraft || this.room?.session?.config?.aircraft || 'C172',
      name: this.room?.session?.remoteName || 'Pilot',
      velocity: Array.isArray(sample.v)
        ? { x: sample.v[0], y: sample.v[1], z: sample.v[2], length() { return Math.hypot(this.x, this.y, this.z); } }
        : null,
      crashed: sample.crashed === true,
    }];
  }
  recordReplay() {
    if (!this.roomReplay?.active) return;
    const sim = this.sim, session = this.room.session;
    const visible = session.state === 'flying' && !this.preparing && !sim.browserBackgrounded;
    const crash = sim.crashResult;
    this.roomReplay.observe({
      telemetry: { ...sim.telemetry, x: sim.position.x, z: sim.position.z,
        altitudeFt: Atmosphere.metersToFeet(sim.position.y) },
      quaternion: sim.quaternion,
      segment: `${session.round}:${session.epoch}`,
      round: session.round,
      local: { visible, held: this.modalOpen || sim.gameFlow.isPhysicsFrozen(), crashed: sim.isCrashed,
        crash: crash ? { type: crash.type ?? 'unknown', speedKnots: Number.isFinite(crash.speedKnots) ? crash.speedKnots : null,
          // The ignition outcome (#1382), so the room replay burns as live did (#1383).
          ...(typeof crash.ignited === 'boolean' ? { ignited: crash.ignited } : {}),
          ...(Number.isFinite(crash.fuel) ? { fuel: Math.round(crash.fuel * 1e4) / 1e4 } : {}) } : undefined },
      remotes: [visible ? session.track.sample(performance.now()) : null],
    });
  }
  update() {
    this.recordReplay();
    if (!this.remote || !this.active) return;
    if (!this.remote.terrain && this.sim.currentTerrain) this.remote.terrain = this.sim.currentTerrain;
    if (!this.remote.explosionSystem && this.sim.explosionSystem) this.remote.explosionSystem = this.sim.explosionSystem;
    if (!this.remote.audio && this.sim.audio) this.remote.audio = this.sim.audio;
    const s = this.room.session;
    const sample = s.track.sample(performance.now());
    const status = `${sample?.talking ? ' ●' : ''}${sample?.held ? ` · ${t('mp.held')}` : ''}${sample?.stale ? ` · ${t('mp.stale')}` : ''}`;
    this.remote.update(sample, s.remoteName, this.sim.camera, {
      status,
      showIndicator: s.state === 'flying' && this.sim.gameFlow.state === 'flight' && !this.modalOpen && !this.sim.isCrashed,
      localPosition: this.sim.position,
      cameraMode: this.sim.cameraSystem.mode,
    });
    if (sample) {
      if (sample.crashed) {
        if (!this.remoteCrashed) {
          this.remoteCrashed = true;
          if (!this.remote.explosionSystem) {
            const remoteVel = Array.isArray(sample.v)
              ? { x: sample.v[0], y: sample.v[1], z: sample.v[2], length() { return Math.hypot(this.x, this.y, this.z); } }
              : { x: 0, y: 0, z: 0, length() { return 0; } };
            const speedKnots = remoteVel.length() * 1.94384;
            this.sim.explosionSystem?.spawnExplosion({
              point: this.remote.group.position,
              type: 'AIRCRAFT',
              speedKnots,
            }, remoteVel, { remote: true });
            this.sim.audio?.playExplosion(false);
          }
        }
      } else {
        this.remoteCrashed = false;
      }
    }
  }
  async playAudio() {
    this.voice?.context.resume().catch(() => {});
    if (!this.audio?.srcObject) {
      this.audio?.play?.().catch(() => {});
      return;
    }
    try {
      // A suspended AudioContext resume can remain pending until another gesture.
      // Do not let it prevent the audio element from reporting autoplay rejection.
      await this.audio.play(); this.playbackBlocked = false;
    }
    catch { this.playbackBlocked = true; }
    this.syncRemoteAudioOutput();
    this.refresh();
  }
  ended(reason) {
    this.connecting = false;
    this.roomReplay?.finish(reason);
    this.remoteCrashed = false;
    const durationSeconds = this.connectStartedAt ? Number(((performance.now() - this.connectStartedAt) / 1000).toFixed(1)) : 0;
    const roundsPlayed = this.room?.session?.round ?? 0;
    this.sim.analytics?.trackMultiplayerSessionEnded?.({
      room: this.room?.room ?? null,
      role: this.room?.host ? 'host' : 'guest',
      reason,
      durationSeconds,
      roundsPlayed,
    });
    this.connectStartedAt = null;
    this.hasConnected = false;
    this.registrationGeneration++;
    this.registeringHost = false;
    this.hostDirectoryClient?.unregister();
    this.hostDirectoryClient = null;
    this.isPublicHost = false;
    clearInterval(this.snapshotTimer); this.remote?.dispose(); this.remote = null;
    this.audio.pause(); this.audio.srcObject = null; this.audio.muted = false;
    this.playbackBlocked = false;
    this.message = reason;
    this.sim.showToast(() => t(`mp.status.${reason}`));
    this.sim.lobbyScreen?.setSelectionBusy(false);
    this.sim.lobbyScreen?.refresh();
    // A failed prepare must not leave the local simulator stuck at the barrier.
    this.releasePreparationHold();
    this.modal.hold();
    // An early local resume may already be in flight while input still belongs to the barrier.
    this.sim.syncFlowUi();
    this.refresh();
  }
  refresh() {
    const active = this.active, room = this.room, s = room?.session;
    if (active && s?.state === 'connected' && !this.hasConnected) {
      this.hasConnected = true;
      const connectionDurationMs = this.connectStartedAt ? performance.now() - this.connectStartedAt : null;
      this.sim.analytics?.trackMultiplayerConnected?.({
        room: room.room,
        role: room.host ? 'host' : 'guest',
        connectionDurationMs,
      });
    }
    document.getElementById('mp-controls').hidden = !active;
    document.getElementById('mp-intro').hidden = active;
    bindText(document.getElementById('mp-dialog-help'), () => {
      if (!active) return t('mp.setupHelp');
      if (s.state === 'starting') return t('mp.state.starting');
      if (s.state === 'flying') return t('mp.dialogHelp');
      if (room.host) {
        if (s.state === 'connected') return t('mp.hostReadyHelp');
        if (room.peerConnecting) return t('mp.hostConnectingHelp');
        return t('mp.hostWaitingHelp');
      }
      return s.state === 'connected' ? t('mp.guestWaitingHelp') : t('mp.guestConnectingHelp');
    });
    document.getElementById('mp-connect').disabled = active;
    document.getElementById('mp-connect').hidden = active;
    const roomMenu = document.getElementById('mp-room-menu');
    if (roomMenu && roomMenu.hidden !== !active) {
      roomMenu.hidden = !active;
      this.sim?.flightUi?.requestLayout?.();
    }
    bindText(document.getElementById('mp-dialog-close'), () => t(active && s.state !== 'flying' ? 'mp.cancelAndClose' : 'mp.closeDialog'));
    const waiting = active && room.waiting;
    document.getElementById('mp-waiting').hidden = !waiting;
    document.getElementById('mp-keep-waiting').disabled = !waiting;
    bindText(document.getElementById('mp-waiting-status'), () => waiting ? t('mp.keepWaitingCountdown', { seconds: room.waitingSeconds }) : '');
    document.getElementById('mp-create').disabled = active;
    document.getElementById('mp-join').disabled = active;
    document.getElementById('mp-invite-row').hidden = !active || !room.host || !room.registered;
    if (active && room.host && room.room) {
      const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
      document.getElementById('mp-invite').value = inviteUrl(room.room, base);
      document.getElementById('mp-code').value = `${room.room.slice(0, 3)} ${room.room.slice(3)}`;
    }
    document.getElementById('mp-respawn').disabled = s?.state !== 'flying';
    const start = document.getElementById('mp-start');
    start.hidden = !active || !room.host;
    start.disabled = !['connected', 'flying'].includes(s?.state);
    // Highlight the first start once a friend joins; move focus to it only on that transition.
    const ready = active && room.host && s.state === 'connected';
    start.setAttribute('data-ready', String(ready));
    if (ready && !this.startReady && this.dialog?.open) start.focus?.();
    this.startReady = ready;
    bindText(start, () => t(s?.state === 'flying' ? 'mp.restart' : 'mp.start'));
    bindText(document.getElementById('mp-status'), () => {
      if (this.message) {
        const msg = t(`mp.status.${this.message}`);
        if (['timeout', 'connection'].includes(this.message) && !active) {
          return `${msg} (${t('mp.networkHint')})`;
        }
        return msg;
      }
      if (!active) return t('mp.idle');
      if (s.state === 'connecting') {
        if (!room.host) return `${t('mp.guestConnecting')} · 1/2`;
        if (room.peerConnecting) return `${t('mp.peerConnecting')} · 1/2`;
      }
      return `${t(`mp.state.${s.state}`)}${s.remoteName ? ` · ${s.remoteName} · 2/2` : ' · 1/2'}`;
    });
    bindText(document.getElementById('mp-roster'), () => active ? `${s.name} + ${s.remoteName || t('mp.waiting')} · ${s.config ? `${t(`mp.${s.config.airport}`)} / ${s.config.aircraft} / ${t(`mp.${s.config.scenario}`)}` : ''}` : '');
    const microphone = document.getElementById('mp-microphone');
    microphone.disabled = !active || this.voice?.requesting;
    bindText(microphone, () => t(this.voice?.microphone ? (this.voice.muted ? 'mp.unmuteMic' : 'mp.muteMic') : 'mp.enableMic'));
    microphone.setAttribute('aria-pressed', String(Boolean(this.voice?.muted)));
    bindText(document.getElementById('mp-voice-status'), () => t(this.voice?.error ? 'mp.status.microphone' : room?.voiceError ? 'mp.voiceFailed' : this.voice?.muted ? 'mp.micMuted' : this.voice?.talking ? 'mp.transmitting' : room?.mediaConnected ? 'mp.voiceReady' : 'mp.listenOnly'));
    document.getElementById('mp-listen').hidden = !this.playbackBlocked;
    document.getElementById('mp-mute').setAttribute('aria-pressed', String(this.audio.muted));
    // Room configuration stays immutable even when the flight menu is reopened.
    if (active) {
      for (const el of document.querySelectorAll('#lobby-panel-scenario button, #lobby-panel-scenario select, #lobby-panel-settings select, #btn-fly')) {
        if (!this.soloControls.has(el)) this.soloControls.set(el, el.disabled);
        el.disabled = true;
      }
    } else if (this.soloControls.size) {
      for (const [el, disabled] of this.soloControls) el.disabled = disabled;
      this.soloControls.clear();
      this.sim.lobbyScreen?.refresh();
    }
    this.syncRemoteAudioOutput();
    if (active && this.voice?.context?.state === 'running' && this.sim.audio && (!this.sim.audio.isInitialized || this.sim.audio.ctx?.state !== 'running')) {
      this.sim.audio.init?.();
      this.sim.audio.ensureContextRunning?.();
    }
    this.sim.syncAudioHint?.();
    this.syncDirectoryHost();
  }
  createHostDirectoryClient() {
    return new RoomDirectoryClient({
      directoryUrl: this.directoryClient?.directoryUrl,
      fetchFn: this.directoryClient?.fetchFn,
      localStore: this.directoryClient?.localStore,
    });
  }
  syncDirectoryHost() {
    if (!this.isPublicHost || !this.room?.host || !this.room.registered || this.hostDirectoryClient?.isRegistered || this.registeringHost) return;
    this.registeringHost = true;
    const currentRoom = this.room;
    const generation = ++this.registrationGeneration;
    const client = this.createHostDirectoryClient();
    this.hostDirectoryClient = client;
    const s = currentRoom.session;
    client.register({
      roomCode: currentRoom.room,
      name: (typeof document !== 'undefined' ? document.getElementById('mp-name')?.value : null) || s?.name || 'Pilot',
      airport: s?.config?.airport || 'coastal',
      aircraft: s?.config?.aircraft || 'C172',
      scenario: s?.config?.scenario || 'cruise',
      currentPlayers: s?.remoteName ? 2 : 1,
      maxPlayers: 2,
      status: s?.state === 'flying' ? 'flying' : (s?.remoteName ? 'full' : 'waiting'),
    }).then(async res => {
      if (this.registrationGeneration !== generation || !this.isPublicHost || this.room !== currentRoom || currentRoom.closed || this.hostDirectoryClient !== client) {
        if (res?.ok) {
          await client.unregisterLease(res.registration).catch(() => {});
        }
        return;
      }
      if (res?.ok) {
        client.startHeartbeat({
          intervalMs: HEARTBEAT_INTERVAL_MS,
          getStatus: () => {
            const cur = this.room?.session;
            const currentPlayers = cur?.remoteName ? 2 : 1;
            const status = cur?.state === 'flying' ? 'flying' : (cur?.remoteName ? 'full' : 'waiting');
            return { currentPlayers, maxPlayers: 2, status };
          },
        });
      }
    }).catch(() => {}).finally(() => {
      if (this.registrationGeneration === generation) {
        this.registeringHost = false;
      }
    });
  }
  async refreshOpenRooms() {
    if (!this.roomListContainer || this.refreshingRooms) return;
    this.refreshingRooms = true;
    if (this.refreshRoomsBtn) {
      this.refreshRoomsBtn.disabled = true;
      this.refreshRoomsBtn.textContent = t('mp.refreshing');
    }

    try {
      const res = await (this.directoryClient?.fetchRooms() ?? Promise.resolve({ ok: false }));
      if (!this.roomListContainer) return;
      this.roomListContainer.replaceChildren();

      if (!res.ok) {
        const errP = document.createElement('p');
        errP.className = 'mp-room-list-empty';
        errP.textContent = t('mp.directoryError');
        this.roomListContainer.appendChild(errP);
        return;
      }

      if (!res.rooms || res.rooms.length === 0) {
        const emptyP = document.createElement('p');
        emptyP.className = 'mp-room-list-empty';
        emptyP.textContent = t('mp.noOpenRooms');
        this.roomListContainer.appendChild(emptyP);
        return;
      }

      for (const room of res.rooms) {
        const item = document.createElement('div');
        item.className = 'mp-room-item';

        const info = document.createElement('div');
        info.className = 'mp-room-item-info';

        const title = document.createElement('div');
        title.className = 'mp-room-item-title';
        title.textContent = room.name || 'Pilot';

        const desc = document.createElement('div');
        desc.className = 'mp-room-item-desc';
        const airportName = t(`mp.${room.airport}`) || room.airport;
        const scenarioName = t(`mp.${room.scenario}`) || room.scenario;
        desc.textContent = `${room.aircraft} · ${airportName} · ${scenarioName}`;

        info.append(title, desc);

        const actions = document.createElement('div');
        actions.className = 'mp-room-item-actions';

        const isFull = room.currentPlayers >= room.maxPlayers || room.status === 'full';
        const badge = document.createElement('span');
        badge.className = `mp-room-badge ${isFull ? 'full' : ''}`;
        badge.textContent = `${room.currentPlayers}/${room.maxPlayers} · ${isFull ? t('mp.roomFull') : t('mp.roomAvailable')}`;

        const joinBtn = document.createElement('button');
        joinBtn.className = 'btn';
        joinBtn.type = 'button';
        joinBtn.textContent = t('mp.joinRoom');
        joinBtn.disabled = isFull || this.active;
        joinBtn.onclick = () => {
          this.lastJoinMethod = 'directory';
          if (this.roomInput) this.roomInput.value = room.roomCode;
          this.openDialog('join');
          this.connectInvite(room.roomCode);
        };

        actions.append(badge, joinBtn);
        item.append(info, actions);
        this.roomListContainer.appendChild(item);
      }
    } finally {
      this.refreshingRooms = false;
      if (this.refreshRoomsBtn) {
        this.refreshRoomsBtn.disabled = false;
        this.refreshRoomsBtn.textContent = t('mp.refresh');
      }
    }
  }
}
