import { RECORD_BYTES, REMOTE_RECORD_BYTES, HEADER_BYTES, CONTAINER_HEADER_BYTES,
  REPLAY_BUDGET, REPLAY_INTERVAL_SEC, frameBytes } from './replayConfig.js';
import { COMBAT_DAMAGE_ZONES } from '../physics/combatDamage.js';

export const REPLAY_TRACK_VERSION = 2;
// Multiplayer room tracks only: solo flights stay v2 so older builds can still import them.
export const ROOM_TRACK_VERSION = 3;
// Combat tracks append a compact missile/bandit section after the pose frames.
export const COMBAT_TRACK_VERSION = 10;
export const COMBAT_SECTION_HEADER_BYTES = 18;
export const COMBAT_EVENT_BYTES = 32;
export const COMBAT_DIAGNOSTIC_BYTES = 28;
export const MISSILE_TYPE_IDS = Object.freeze(['AIM9X', 'AIM120C']);
export const COMBAT_EVENT_KINDS = Object.freeze([
  'detonation', 'expire', 'kill', 'launch', 'seeker_state',
  'decoy_dispense', 'decoy_transfer', 'damage', 'unresolved_end', 'decoy_expire',
]);
export const SEEKER_STATES = Object.freeze(['unknown', 'search', 'acquire', 'track', 'memory', 'lost']);
export const SEEKER_LOSS_REASONS = Object.freeze([
  'none', 'fov_limit', 'range_limit', 'terrain_occlusion', 'low_signal', 'invalid_geometry',
  'target_destroyed', 'incompatible_decoy', 'min_range',
]);
export const GUIDANCE_CUTOFF_REASONS = Object.freeze([
  'none', 'no_estimate', 'gimbal_limit', 'negative_closure', 'low_speed', 'range_too_close',
]);
export const HIT_ZONES = Object.freeze(['unknown', ...COMBAT_DAMAGE_ZONES]);
export const REPLAY_MAGIC = 'F3DR1';
export const REPLAY_CONTAINER_MAGIC = 'F3DC';
export const REPLAY_CONTAINER_VERSION = 1;
export const REPLAY_FILE_EXTENSION = '.f3dr.gz';
export const REPLAY_MIME_TYPE = 'application/gzip';
export { CONTAINER_HEADER_BYTES };
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const BOOL_FIELDS = Object.freeze(['onGround', 'isTransit', 'touchdown', 'isStalled', 'isPreStall',
  'isStallWarning', 'reverserActive', 'apEngaged']);
const GEAR_DAMAGE_STATES = Object.freeze(['normal', 'damaged', 'collapsed']);

// [name, offset, type, scale]. Scale is the encode-time multiplier, so it is the largest value
// divided by the wanted resolution: iasKnots 10 means 0.1 kt per count, egt 0.25 means 4 °C.
const SCALARS = Object.freeze([
  ['x', 0, 'f32', 1], ['y', 4, 'f32', 1], ['z', 8, 'f32', 1], ['timeSec', 12, 'f32', 1],
  ['elevator', 26, 'i8', 127], ['aileron', 27, 'i8', 127], ['rudder', 28, 'i8', 127],
  ['pitchTrim', 29, 'i8', 10], ['flapDegree', 30, 'u8', 1], ['flapIndex', 31, 'u8', 1],
  ['spoilers', 32, 'u8', 255], ['gearState', 33, 'u8', 255], ['throttle', 34, 'u8', 255],
  ['iasKnots', 38, 'u16', 10], ['tasKnots', 40, 'u16', 10], ['groundSpeedKnots', 42, 'u16', 10],
  ['vsiFpm', 44, 'i16', 1], ['radioAltFt', 46, 'i16', 2], ['mach', 48, 'u16', 1000],
  ['gForce', 50, 'i16', 100], ['pitchDeg', 52, 'i16', 100], ['rollDeg', 54, 'i16', 100],
  ['headingDeg', 56, 'u16', 100],
]);
const ENGINE_FIELDS = Object.freeze([['n1', 2], ['n2', 2], ['egt', 0.25], ['ff', 0.1]]);
const SELECTED_FIELDS = Object.freeze([['selectedHeading', 67, 'u16', 100],
  ['selectedAltitude', 69, 'u16', 0.125], ['selectedSpeed', 71, 'u16', 10]]);
const COMPRESSION_LEGS = Object.freeze(['nose', 'mainLeft', 'mainRight']);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const containerDecoder = new TextDecoder('utf-8', { fatal: true });

function finite(value) {
  return Number.isFinite(value) ? value : 0;
}

const ACCESSORS = Object.freeze({
  f32: ['setFloat32', 'getFloat32'], i8: ['setInt8', 'getInt8'], u8: ['setUint8', 'getUint8'],
  i16: ['setInt16', 'getInt16'], u16: ['setUint16', 'getUint16'], u32: ['setUint32', 'getUint32'],
});

function clampQuantized(value, type) {
  if (type === 'i8') return Math.max(-128, Math.min(127, Math.round(value)));
  if (type === 'u8') return Math.max(0, Math.min(255, Math.round(value)));
  if (type === 'i16') return Math.max(-32768, Math.min(32767, Math.round(value)));
  if (type === 'u32') return Math.max(0, Math.min(0xffffffff, Math.round(value)));
  return Math.max(0, Math.min(65535, Math.round(value)));
}

function writeScalar(dv, offset, type, value, scale) {
  if (type === 'f32') { dv[ACCESSORS.f32[0]](offset, finite(value)); return; }
  dv[ACCESSORS[type][0]](offset, clampQuantized(finite(value) * scale, type));
}

function readScalar(dv, offset, type, scale) {
  if (type === 'f32') return dv[ACCESSORS.f32[1]](offset);
  return dv[ACCESSORS[type][1]](offset) / scale;
}

/** Smallest-three: the dominant component is dropped and rebuilt from the unit norm plus a sign bit. */
function writeQuaternion(dv, offset, quat) {
  const raw = [0, 1, 2, 3].map(index => (Number.isFinite(quat?.[index]) ? quat[index] : 0));
  // Physics always supplies a unit quaternion; project anything else so the dropped component
  // rebuilds correctly instead of silently skewing the attitude.
  const norm = Math.hypot(...raw);
  const parts = norm > 1e-6 ? raw.map(value => Math.max(-1, Math.min(1, value / norm))) : [0, 0, 0, 1];
  let drop = 0;
  for (let index = 1; index < 4; index++) if (Math.abs(parts[index]) > Math.abs(parts[drop])) drop = index;
  const kept = parts.filter((_, index) => index !== drop);
  dv.setUint8(offset, (drop & 3) | (parts[drop] < 0 ? 0x10 : 0));
  for (let index = 0; index < 3; index++) {
    dv.setInt16(offset + 1 + index * 2, clampQuantized(kept[index] * 32767, 'i16'));
  }
}

function readQuaternion(dv, offset, out) {
  const byte = dv.getUint8(offset);
  const drop = byte & 3;
  const kept = [0, 1, 2].map(index => dv.getInt16(offset + 1 + index * 2) / 32767);
  const remaining = Math.max(0, 1 - kept.reduce((sum, value) => sum + value * value, 0));
  const parts = [];
  for (let index = 0, cursor = 0; index < 4; index++) {
    parts.push(index === drop ? (byte & 0x10 ? -Math.sqrt(remaining) : Math.sqrt(remaining)) : kept[cursor++]);
  }
  const length = Math.hypot(...parts) || 1;
  out[0] = parts[0] / length; out[1] = parts[1] / length;
  out[2] = parts[2] / length; out[3] = parts[3] / length;
  return out;
}

function writeDamage(dv, offset, damage, ids) {
  let packed = 0;
  ids.forEach((id, index) => {
    if (index > 3) return;
    const state = damage?.[id];
    const code = state === 'collapsed' ? 2 : state === 'damaged' ? 1 : 0;
    packed |= code << (index * 2);
  });
  dv.setUint8(offset, packed);
}

function readDamage(dv, offset, ids) {
  const packed = dv.getUint8(offset);
  const damage = {};
  ids.forEach((id, index) => {
    if (index > 3) return;
    damage[id] = GEAR_DAMAGE_STATES[(packed >> (index * 2)) & 3];
  });
  return damage;
}

function writeSample(dv, base, sample, ids, version) {
  for (const [name, offset, type, scale] of SCALARS) writeScalar(dv, base + offset, type, sample[name], scale);
  writeQuaternion(dv, base + 16, sample.quat);
  let flags = 0;
  BOOL_FIELDS.forEach((name, index) => { if (sample[name]) flags |= 1 << index; });
  dv.setUint8(base + 23, flags);
  writeDamage(dv, base + 24, sample.gearDamage, ids.gear);
  let bodyMask = 0;
  ids.body.forEach((id, index) => {
    if (index > 7) return;
    if (sample.bodyDamage?.[id] >= 0.3) bodyMask |= 1 << index;
  });
  dv.setUint8(base + 25, bodyMask);
  const compressions = sample.compressions || {};
  COMPRESSION_LEGS.forEach((leg, index) => writeScalar(dv, base + 35 + index, 'u8', compressions[leg], 100));
  let flags2 = 0;
  if (sample.engine1?.failed) flags2 |= 1;
  if (sample.engine2?.failed) flags2 |= 2;
  if (sample.parkBrake) flags2 |= 4;
  dv.setUint8(base + 66, flags2);
  for (let engine = 0; engine < 2; engine++) {
    const state = sample[`engine${engine + 1}`] || {};
    ENGINE_FIELDS.forEach(([name, scale], index) => {
      writeScalar(dv, base + 58 + engine * 4 + index, 'u8', state[name], scale);
    });
  }
  for (const [name, offset, type, scale] of SELECTED_FIELDS) {
    writeScalar(dv, base + offset, type, sample[name], scale);
  }
  for (let offset = 73; offset < RECORD_BYTES; offset++) dv.setUint8(base + offset, 0);
  // v2 uses four reserved bytes for full-range fuel flow, retaining 80-byte records.
  for (let engine = 0; engine < 2; engine++) {
    writeScalar(dv, base + 73 + engine * 2, 'u16', sample[`engine${engine + 1}`]?.ff, 0.1);
  }
  // v3 marks respawns and restarts so playback never blends across a teleport.
  if (version >= 3) dv.setUint8(base + 77, segmentByte(sample.segment));
}

function segmentByte(segment) {
  return (Number.isSafeInteger(segment) ? segment : 0) & 255;
}

const REMOTE_FLAGS = Object.freeze(['visible', 'crashed', 'held', 'stale']);

/** A remote aircraft is a visual record only: pose, gear and flaps, never instruments. */
function writeRemote(dv, base, sample) {
  const visible = sample?.visible === true;
  for (let offset = 0; offset < REMOTE_RECORD_BYTES; offset++) dv.setUint8(base + offset, 0);
  if (visible) {
    writeScalar(dv, base, 'f32', sample.x, 1);
    writeScalar(dv, base + 4, 'f32', sample.y, 1);
    writeScalar(dv, base + 8, 'f32', sample.z, 1);
    writeScalar(dv, base + 19, 'u8', sample.gearState, 255);
    writeScalar(dv, base + 20, 'u8', sample.flapDegree, 2);
  }
  writeQuaternion(dv, base + 12, visible ? sample.quat : null);
  let flags = 0;
  REMOTE_FLAGS.forEach((name, index) => { if (sample?.[name] === true) flags |= 1 << index; });
  dv.setUint8(base + 21, visible ? flags : 0);
  dv.setUint8(base + 22, segmentByte(sample?.segment));
}

function readRemote(dv, base, timeSec) {
  const sample = { timeSec, x: dv.getFloat32(base), y: dv.getFloat32(base + 4), z: dv.getFloat32(base + 8),
    quat: readQuaternion(dv, base + 12, [0, 0, 0, 1]),
    gearState: readScalar(dv, base + 19, 'u8', 255), flapDegree: readScalar(dv, base + 20, 'u8', 2) };
  const flags = dv.getUint8(base + 21);
  REMOTE_FLAGS.forEach((name, index) => { sample[name] = Boolean(flags & (1 << index)); });
  sample.segment = dv.getUint8(base + 22);
  return sample;
}

function readSample(dv, base, ids, version) {
  const sample = { quat: [0, 0, 0, 1] };
  for (const [name, offset, type, scale] of SCALARS) sample[name] = readScalar(dv, base + offset, type, scale);
  sample.quat = readQuaternion(dv, base + 16, sample.quat);
  const flags = dv.getUint8(base + 23);
  BOOL_FIELDS.forEach((name, index) => { sample[name] = Boolean(flags & (1 << index)); });
  sample.gearDamage = readDamage(dv, base + 24, ids.gear);
  const bodyMask = dv.getUint8(base + 25);
  const bodyDamage = {};
  ids.body.forEach((id, index) => {
    if (index > 7) return;
    bodyDamage[id] = bodyMask & (1 << index) ? 0.3 : 0;
  });
  sample.bodyDamage = bodyDamage;
  const compressions = {};
  COMPRESSION_LEGS.forEach((leg, index) => {
    compressions[leg] = readScalar(dv, base + 35 + index, 'u8', 100);
  });
  sample.compressions = compressions;
  const flags2 = dv.getUint8(base + 66);
  sample.parkBrake = Boolean(flags2 & 4);
  for (let engine = 0; engine < 2; engine++) {
    const state = {};
    ENGINE_FIELDS.forEach(([name, scale], index) => {
      state[name] = readScalar(dv, base + 58 + engine * 4 + index, 'u8', scale);
    });
    if (version >= 2) state.ff = readScalar(dv, base + 73 + engine * 2, 'u16', 0.1);
    state.failed = Boolean(flags2 & (1 << engine));
    sample[`engine${engine + 1}`] = state;
  }
  for (const [name, offset, type, scale] of SELECTED_FIELDS) {
    sample[name] = readScalar(dv, base + offset, type, scale);
  }
  sample.segment = version >= 3 ? dv.getUint8(base + 77) : 0;
  return sample;
}

function trackDamageIds(track) {
  return {
    gear: Array.isArray(track.gearIds) && track.gearIds.length ? track.gearIds : COMPRESSION_LEGS,
    body: Array.isArray(track.bodyIds) ? track.bodyIds : [],
  };
}

function remoteTracks(track) {
  return Array.isArray(track?.remotes) ? track.remotes : [];
}

/** The remote pilot list lives in metadata, so a decoder knows each frame's width before reading it. */
function encodedMetadata(track) {
  const remotes = remoteTracks(track);
  const metadata = remotes.length
    ? { ...track.metadata, remotes: remotes.map(({ samples, ...pilot }) => pilot) }
    : track?.metadata || {};
  return encoder.encode(JSON.stringify(metadata));
}

export function decodedByteLength(track) {
  const samples = track?.samples || [];
  const combat = hasCombat(track?.combat) ? track.combat : null;
  const version = combat ? resolveCombatVersion(track) : (track?.remotes?.length ? ROOM_TRACK_VERSION : REPLAY_TRACK_VERSION);
  return HEADER_BYTES + encodedMetadata(track).length + samples.length * frameBytes(remoteTracks(track).length)
    + (combat ? combatByteLength(combat, version) : 0);
}

function resolveCombatVersion(track) {
  if (track?.combat?.killEventsRecorded === false) return 5;
  if (track?.combat?.v6Legacy === true) return 6;
  if (track?.combat?.version !== undefined) return track.combat.version;
  return COMBAT_TRACK_VERSION;
}

/** Bytes one combat section costs: length prefix, fixed header, targets, samples and events. */
export function combatByteLength(combat, version = COMBAT_TRACK_VERSION) {
  if (!combat) return 0;
  const targets = Array.isArray(combat.targets) ? combat.targets : [];
  const targetBytes = targets.reduce((sum, target) => {
    const callsign = String(target?.callsign || '').slice(0, 64);
    return sum + 1 + encoder.encode(callsign).length + (version >= 8 ? 1 : 0);
  }, 0);
  const banditBytes = (combat.banditSamples?.length || 0) * (5 + targets.length * (version >= 8 ? 30 : 23));
  const missileBytes = (combat.missileSamples?.length || 0) * 26;
  const rawEvents = Array.isArray(combat.events) ? combat.events : [];
  const events = version >= 7 ? rawEvents : rawEvents.filter(e => {
    if (e.kind === 'detonation' || e.kind === 'expire') return true;
    if (version >= 6 && e.kind === 'kill') return true;
    return false;
  });
  const eventBytes = events.length * (COMBAT_EVENT_BYTES + (version >= 8 ? 7 : 0) + (version >= 9 ? 8 : 0));
  const hasDiag = version >= 7 && Array.isArray(combat.diagnosticSamples) && combat.diagnosticSamples.length > 0;
  const diagnosticBytes = hasDiag ? (6 + combat.diagnosticSamples.length * COMBAT_DIAGNOSTIC_BYTES) : 0;
  return 4 + COMBAT_SECTION_HEADER_BYTES + targetBytes + banditBytes + missileBytes + eventBytes + diagnosticBytes;
}

function hasCombat(combat) {
  if (!combat) return false;
  const hasBandit = Array.isArray(combat.banditSamples) && combat.banditSamples.length > 0;
  const hasMissile = Array.isArray(combat.missileSamples) && combat.missileSamples.length > 0;
  const hasEvents = Array.isArray(combat.events) && combat.events.length > 0;
  const hasDiag = Array.isArray(combat.diagnosticSamples) && combat.diagnosticSamples.length > 0;
  const hasTargets = Array.isArray(combat.targets) && combat.targets.length > 0;
  return Boolean(hasBandit || hasMissile || hasEvents || hasDiag || hasTargets);
}

export function encodeTrack(track) {
  if (!track || !Array.isArray(track.samples)) throw new Error('replay track requires a samples array');
  const remotes = remoteTracks(track);
  if (remotes.some(remote => !Array.isArray(remote?.samples) || remote.samples.length !== track.samples.length)) {
    throw new Error('replay remote tracks must share the local frames');
  }
  const combat = hasCombat(track.combat) ? track.combat : null;
  const version = combat ? resolveCombatVersion(track)
    : remotes.length ? ROOM_TRACK_VERSION : REPLAY_TRACK_VERSION;
  const frame = frameBytes(remotes.length);
  const metadata = encodedMetadata(track);
  if (metadata.length > 0xffff) throw new Error('replay track metadata is too large');
  const combatSize = combat ? combatByteLength(combat, version) : 0;
  const bytes = new Uint8Array(HEADER_BYTES + metadata.length + track.samples.length * frame + combatSize);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < REPLAY_MAGIC.length; index++) bytes[index] = REPLAY_MAGIC.charCodeAt(index);
  view.setUint8(5, version);
  view.setUint16(6, Math.round(finite(track.intervalSec ?? REPLAY_INTERVAL_SEC) * 1000));
  view.setUint32(8, track.samples.length);
  view.setFloat32(12, finite(track.durationSec));
  view.setUint16(16, metadata.length);
  bytes.set(metadata, HEADER_BYTES);
  const ids = trackDamageIds(track);
  const base = HEADER_BYTES + metadata.length;
  for (let index = 0; index < track.samples.length; index++) {
    const frameBase = base + index * frame;
    writeSample(view, frameBase, track.samples[index], ids, version);
    remotes.forEach((remote, slot) => {
      writeRemote(view, frameBase + RECORD_BYTES + slot * REMOTE_RECORD_BYTES, remote.samples[index]);
    });
  }
  if (combat) writeCombat(view, base + track.samples.length * frame, combat, version);
  return bytes;
}

// Seven bytes retain total damage and six localized structural budgets.
// 255 in the first byte marks an event without a damage snapshot.
function writeCombatDamage(view, offset, state) {
  view.setUint8(offset, state ? Math.round(Math.max(0, Math.min(1, state.damage ?? 0)) * 254) : 255);
  COMBAT_DAMAGE_ZONES.forEach((zone, index) => {
    view.setUint8(offset + 1 + index, Math.round(Math.max(0, Math.min(1, state?.damageZones?.[zone] ?? 0)) * 254));
  });
}

function readCombatDamage(view, offset) {
  const value = view.getUint8(offset);
  if (value === 255) return { damage: -1 };
  return { damage: value / 254, damageZones: Object.fromEntries(COMBAT_DAMAGE_ZONES.map((zone, index) =>
    [zone, view.getUint8(offset + 1 + index) / 254])) };
}

function writeCombat(view, offset, combat, version = COMBAT_TRACK_VERSION) {
  const targets = combat.targets;
  const sectionLength = combatByteLength(combat, version) - 4;
  view.setUint32(offset, sectionLength);
  offset += 4;
  view.setUint16(offset, Math.round(finite(combat.banditIntervalSec ?? 0.5) * 1000));
  view.setUint16(offset + 2, Math.round(finite(combat.missileIntervalSec ?? 0.05) * 1000));
  view.setUint8(offset + 4, targets.length);
  view.setUint8(offset + 5, 0);
  view.setUint32(offset + 6, combat.banditSamples.length);
  view.setUint32(offset + 10, combat.missileSamples.length);
  const rawEvents = Array.isArray(combat.events) ? combat.events : [];
  const events = version >= 7 ? rawEvents : rawEvents.filter(e => {
    if (e.kind === 'detonation' || e.kind === 'expire') return true;
    if (version >= 6 && e.kind === 'kill') return true;
    return false;
  });
  view.setUint32(offset + 14, events.length);
  offset += COMBAT_SECTION_HEADER_BYTES;

  for (const [slot, target] of targets.entries()) {
    if (version >= 8) view.setUint8(offset++, (target.id ?? slot) & 255);
    const callsign = encoder.encode(String(target?.callsign || '').slice(0, 64));
    view.setUint8(offset, callsign.length);
    offset += 1;
    bytesSet(view, offset, callsign);
    offset += callsign.length;
  }

  for (const sample of combat.banditSamples) {
    writeScalar(view, offset, 'u32', sample.timeSec * 1000, 1);
    view.setUint8(offset + 4, sample.rails ?? 0x3f);
    offset += 5;
    for (let slot = 0; slot < targets.length; slot++) {
      const target = sample.targets?.[slot];
      writeScalar(view, offset, 'f32', target?.x, 1);
      writeScalar(view, offset + 4, 'f32', target?.y, 1);
      writeScalar(view, offset + 8, 'f32', target?.z, 1);
      writeScalar(view, offset + 12, 'i16', (target?.headingRad ?? 0) * 5000, 1);
      view.setUint8(offset + 14, target?.alive ? 1 : 0);
      const q = target?.quaternion ?? [0, -Math.sin((target?.headingRad ?? 0) / 2), 0, Math.cos((target?.headingRad ?? 0) / 2)];
      for (let axis = 0; axis < 4; axis++) writeScalar(view, offset + 15 + axis * 2, 'i16', q[axis] * 32767, 1);
      if (version >= 8) writeCombatDamage(view, offset + 23, target);
      offset += version >= 8 ? 30 : 23;
    }
  }

  for (const sample of combat.missileSamples) {
    writeScalar(view, offset, 'u32', sample.timeSec * 1000, 1);
    view.setUint8(offset + 4, (sample.id ?? 0) & 255);
    view.setUint8(offset + 5, Math.max(0, MISSILE_TYPE_IDS.indexOf(sample.typeId)));
    writeScalar(view, offset + 6, 'f32', sample.x, 1);
    writeScalar(view, offset + 10, 'f32', sample.y, 1);
    writeScalar(view, offset + 14, 'f32', sample.z, 1);
    writeQuaternion(view, offset + 18, sample.quat);
    view.setUint8(offset + 25, sample.powered ? 1 : 0);
    offset += 26;
  }

  for (const event of events) {
    writeScalar(view, offset, 'u32', event.timeSec * 1000, 1);
    const kindIdx = COMBAT_EVENT_KINDS.indexOf(event.kind);
    const kindCode = version >= 7 && kindIdx >= 0
      ? kindIdx
      : (event.kind === 'expire' ? 1 : event.kind === 'kill' ? 2 : 0);
    view.setUint8(offset + 4, kindCode);
    view.setUint8(offset + 5, (event.missileId ?? 0) & 255);

    let flags = event.surface ? 1 : 0;
    let extra = 0;
    if (version >= 7) {
      if (event.kind === 'launch') {
        flags = event.locked ? 1 : 0;
        extra = (event.targetId ?? 0) & 255;
      } else if (event.kind === 'seeker_state') {
        const lossIdx = SEEKER_LOSS_REASONS.indexOf(event.lossReason);
        flags = lossIdx >= 0 ? lossIdx : 0;
        const stateIdx = SEEKER_STATES.indexOf(event.state);
        extra = stateIdx >= 0 ? stateIdx : 0;
      } else if (event.kind === 'decoy_dispense' || event.kind === 'decoy_transfer' || event.kind === 'decoy_expire') {
        flags = event.decoyType === 'chaff' ? 2 : 1;
        extra = (event.remaining ?? event.decoyId ?? event.flareId ?? event.chaffId ?? 0) & 255;
      } else if (event.kind === 'damage' || event.kind === 'kill') {
        flags = (event.targetId ?? 0) & 255;
        const rawZone = event.hitZone ?? event.zone;
        const normZone = rawZone === 'leftWing' ? 'wingL' : rawZone === 'rightWing' ? 'wingR' : rawZone;
        const zoneIdx = HIT_ZONES.indexOf(normZone);
        const sourceCode = event.source === 'gun' ? 1 : event.source === 'antiAir' ? 2 : event.source === 'missile' ? 3 : 0;
        extra = version >= 10 ? ((zoneIdx >= 0 ? zoneIdx : 0) | (sourceCode << 5)) : (zoneIdx >= 0 ? zoneIdx : 0);
      } else if (event.kind === 'detonation') {
        extra = (event.reason === 'surface_collision' || event.surface) ? 2 : 1;
      }
    }
    view.setUint8(offset + 6, flags);
    view.setUint8(offset + 7, extra);

    writeScalar(view, offset + 8, 'f32', event.x, 1);
    writeScalar(view, offset + 12, 'f32', event.y, 1);
    writeScalar(view, offset + 16, 'f32', event.z, 1);
    writeScalar(view, offset + 20, 'f32', event.vx ?? event.signalQuality ?? event.amount ?? event.damage ?? event.lockProgress ?? 0, 1);
    writeScalar(view, offset + 24, 'f32', event.vy ?? event.distanceM ?? event.aspectAngleDeg ?? event.separationAngleDeg ?? 0, 1);
    writeScalar(view, offset + 28, 'f32', event.vz ?? event.observationAgeSec ?? 0, 1);
    if (version >= 8) writeCombatDamage(view, offset + COMBAT_EVENT_BYTES, event.damageZones ? event : null);
    if (version >= 9) {
      const details = offset + COMBAT_EVENT_BYTES + 7;
      view.setFloat32(details, Number.isFinite(event.amount) ? event.amount : -1);
      view.setFloat32(details + 4, Number.isFinite(event.distanceM) ? event.distanceM : -1);
    }
    offset += COMBAT_EVENT_BYTES + (version >= 8 ? 7 : 0) + (version >= 9 ? 8 : 0);
  }

  if (version >= 7 && Array.isArray(combat.diagnosticSamples) && combat.diagnosticSamples.length > 0) {
    view.setUint16(offset, Math.round(finite(combat.diagnosticIntervalSec ?? 0.2) * 1000));
    view.setUint32(offset + 2, combat.diagnosticSamples.length);
    offset += 6;
    for (const diag of combat.diagnosticSamples) {
      writeScalar(view, offset, 'u32', diag.timeSec * 1000, 1);
      view.setUint8(offset + 4, (diag.missileId ?? 0) & 255);
      const cutoff = diag.guidanceCutoffReason ?? diag.cutoffReason ?? 'none';
      const cutoffIdx = GUIDANCE_CUTOFF_REASONS.indexOf(cutoff);
      const isGuided = diag.guidanceActive ?? diag.guided ?? false;
      const isPowered = diag.powered ?? true;
      const isTracking = diag.tracking ?? (diag.seekerState === 'track');
      let flags = (isGuided ? 1 : 0) | (isPowered ? 2 : 0) | (isTracking ? 4 : 0);
      if (cutoffIdx > 0) flags |= (cutoffIdx & 0x1f) << 3;
      view.setUint8(offset + 5, flags);
      const stateIdx = SEEKER_STATES.indexOf(diag.seekerState);
      view.setUint8(offset + 6, stateIdx >= 0 ? stateIdx : 0);
      const lossIdx = SEEKER_LOSS_REASONS.indexOf(diag.seekerLossReason);
      view.setUint8(offset + 7, lossIdx >= 0 ? lossIdx : 0);
      const speed = diag.speedMps ?? (diag.mach ? diag.mach * 340 : 0);
      writeScalar(view, offset + 8, 'u16', speed, 10);
      writeScalar(view, offset + 10, 'i16', diag.altitudeM ?? 0, 1);
      const qBar = diag.dynamicPressurePa ?? diag.qBarPa ?? 0;
      writeScalar(view, offset + 12, 'u16', qBar / 1000, 100);
      const reqG = diag.requestedLateralG ?? diag.demandedG ?? 0;
      const availG = diag.availableLateralG ?? diag.availableG ?? 0;
      const delivG = diag.deliveredLateralG ?? diag.actualG ?? 0;
      writeScalar(view, offset + 14, 'u16', reqG, 100);
      writeScalar(view, offset + 16, 'u16', availG, 100);
      writeScalar(view, offset + 18, 'u16', delivG, 100);
      const mDrag = diag.maneuverDragN ?? (diag.dragN != null ? diag.dragN * 0.7 : 0);
      const bDrag = diag.baseDragN ?? (diag.dragN != null ? diag.dragN * 0.3 : 0);
      writeScalar(view, offset + 20, 'u16', mDrag, 0.1);
      writeScalar(view, offset + 22, 'u16', bDrag, 0.1);
      writeScalar(view, offset + 24, 'u8', diag.propellant ?? (isPowered ? 1.0 : 0), 255);
      writeScalar(view, offset + 25, 'u8', diag.signalQuality ?? 1.0, 100);
      const range = diag.targetRangeM ?? diag.separationM ?? 0;
      writeScalar(view, offset + 26, 'u16', range, 1);
      offset += COMBAT_DIAGNOSTIC_BYTES;
    }
  }
}

function bytesSet(view, offset, bytes) {
  for (let index = 0; index < bytes.length; index++) view.setUint8(offset + index, bytes[index]);
}

export function decodeTrack(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('replay track requires bytes');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER_BYTES) throw new Error('replay track is truncated');
  const magic = String.fromCharCode(...bytes.subarray(0, 5));
  if (magic !== REPLAY_MAGIC) throw new Error(`not a flight3d replay track (${magic})`);
  const version = view.getUint8(5);
  if (version < 1 || version > COMBAT_TRACK_VERSION) throw new Error(`unsupported replay track version ${version}`);
  const count = view.getUint32(8);
  const metadataLength = view.getUint16(16);
  if (bytes.length < HEADER_BYTES + metadataLength) throw new Error('replay track is truncated');
  let metadata = {};
  try {
    metadata = JSON.parse(decoder.decode(bytes.subarray(HEADER_BYTES, HEADER_BYTES + metadataLength)));
  } catch {
    throw new Error('replay track metadata is corrupt');
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('replay track metadata is corrupt');
  }
  const pilots = version >= ROOM_TRACK_VERSION && Array.isArray(metadata.remotes) ? metadata.remotes : [];
  if ((version === ROOM_TRACK_VERSION && !pilots.length)
    || (metadata.remotes !== undefined && !Array.isArray(metadata.remotes))
    || pilots.some(pilot => !pilot || typeof pilot !== 'object' || Array.isArray(pilot))) {
    throw new Error('replay track metadata is corrupt');
  }
  const timeline = metadata.room?.timeline;
  if (timeline !== undefined && (!Array.isArray(timeline) || timeline.some((event, index) =>
    !event || !Number.isFinite(event.timeSec) || event.timeSec < 0
    || (index > 0 && event.timeSec < timeline[index - 1].timeSec)
    || !Array.isArray(event.states) || event.states.length !== pilots.length + 1
    || event.states.some(state => !state || typeof state !== 'object'
      || !['visible', 'held', 'crashed', 'stale'].every(key => typeof state[key] === 'boolean')
      || !Number.isSafeInteger(state.segment) || state.segment < 0)))) {
    throw new Error('replay room timeline is corrupt');
  }
  const frame = frameBytes(pilots.length);
  const poseEnd = HEADER_BYTES + metadataLength + count * frame;
  if (version < 4 && bytes.length !== poseEnd) {
    throw new Error(`replay track length ${bytes.length} does not match ${poseEnd}`);
  }
  if (version >= 4 && bytes.length < poseEnd + 4) {
    throw new Error('replay combat section is truncated');
  }
  const intervalSec = view.getUint16(6) / 1000;
  const durationSec = view.getFloat32(12);
  if (!(intervalSec > 0) || !Number.isFinite(durationSec) || durationSec < 0) {
    throw new Error('replay track timing is corrupt');
  }
  const ids = trackDamageIds({ gearIds: metadata.gearIds, bodyIds: metadata.bodyIds });
  const samples = [];
  const remotes = pilots.map(pilot => ({ ...pilot, samples: [] }));
  for (let index = 0; index < count; index++) {
    const frameBase = HEADER_BYTES + metadataLength + index * frame;
    const sample = readSample(view, frameBase, ids, version);
    if (![sample.timeSec, sample.x, sample.y, sample.z, ...sample.quat].every(Number.isFinite)
      || sample.timeSec < 0 || (index > 0 && sample.timeSec <= samples[index - 1].timeSec)) {
      throw new Error('replay track sample is corrupt');
    }
    samples.push(sample);
    remotes.forEach((remote, slot) => {
      const pose = readRemote(view, frameBase + RECORD_BYTES + slot * REMOTE_RECORD_BYTES, sample.timeSec);
      if (![pose.x, pose.y, pose.z].every(Number.isFinite)) throw new Error('replay track sample is corrupt');
      remote.samples.push(pose);
    });
  }
  const decoded = { version, intervalSec, durationSec,
    metadata, samples, gearIds: ids.gear, bodyIds: metadata.bodyIds || [] };
  if (remotes.length) decoded.remotes = remotes;
  if (version >= 4) {
    const combatLength = view.getUint32(poseEnd);
    if (bytes.length !== poseEnd + 4 + combatLength) {
      throw new Error('replay combat section length is corrupt');
    }
    decoded.combat = readCombat(view, poseEnd + 4, combatLength, version);
  }
  return decoded;
}

function readCombat(view, offset, sectionLength, version) {
  const end = offset + sectionLength;
  if (sectionLength < COMBAT_SECTION_HEADER_BYTES || end > view.byteLength) {
    throw new Error('replay combat section is truncated');
  }
  const banditIntervalSec = view.getUint16(offset) / 1000;
  const missileIntervalSec = view.getUint16(offset + 2) / 1000;
  const targetCount = view.getUint8(offset + 4);
  const banditCount = view.getUint32(offset + 6);
  const missileCount = view.getUint32(offset + 10);
  const eventCount = view.getUint32(offset + 14);
  offset += COMBAT_SECTION_HEADER_BYTES;

  if (targetCount > 16 || banditCount > 100000 || missileCount > 100000 || eventCount > 100000) {
    throw new Error('replay combat section is corrupt');
  }
  const targets = [];
  for (let slot = 0; slot < targetCount; slot++) {
    if (offset + (version >= 8 ? 1 : 0) >= end) throw new Error('replay combat targets are truncated');
    const id = version >= 8 ? view.getUint8(offset++) : slot;
    const length = view.getUint8(offset++);
    if (offset + length > end) throw new Error('replay combat targets are truncated');
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length);
    targets.push({ callsign: decoder.decode(bytes), ...(version >= 8 ? { id } : {}) });
    offset += length;
  }
  const banditSamples = [];
  for (let index = 0; index < banditCount; index++) {
    const timeSec = view.getUint32(offset) / 1000;
    const rails = view.getUint8(offset + 4);
    offset += 5;
    const sampleTargets = [];
    for (let slot = 0; slot < targetCount; slot++) {
      const targetBytes = version >= 8 ? 30 : version >= 5 ? 23 : 15;
      if (offset + targetBytes > end) throw new Error('replay combat bandits are truncated');
      sampleTargets.push({
        x: view.getFloat32(offset), y: view.getFloat32(offset + 4), z: view.getFloat32(offset + 8),
        headingRad: view.getInt16(offset + 12) / 5000, alive: Boolean(view.getUint8(offset + 14)),
      });
      if (version >= 5) sampleTargets.at(-1).quaternion = Array.from({ length: 4 }, (_, axis) => view.getInt16(offset + 15 + axis * 2) / 32767);
      if (version >= 8) Object.assign(sampleTargets.at(-1), readCombatDamage(view, offset + 23));
      offset += targetBytes;
    }
    banditSamples.push({ timeSec, rails, targets: sampleTargets });
  }
  const missileSamples = [];
  for (let index = 0; index < missileCount; index++) {
    if (offset + 26 > end) throw new Error('replay combat missiles are truncated');
    missileSamples.push({
      timeSec: view.getUint32(offset) / 1000,
      id: view.getUint8(offset + 4),
      typeId: MISSILE_TYPE_IDS[view.getUint8(offset + 5)] || MISSILE_TYPE_IDS[0],
      x: view.getFloat32(offset + 6), y: view.getFloat32(offset + 10), z: view.getFloat32(offset + 14),
      quat: readQuaternion(view, offset + 18, [0, 0, 0, 1]),
      powered: Boolean(view.getUint8(offset + 25)),
    });
    offset += 26;
  }
  const events = [];
  for (let index = 0; index < eventCount; index++) {
    if (offset + COMBAT_EVENT_BYTES + (version >= 8 ? 7 : 0) + (version >= 9 ? 8 : 0) > end) throw new Error('replay combat events are truncated');
    const timeSec = view.getUint32(offset) / 1000;
    const rawKind = view.getUint8(offset + 4);
    const missileId = view.getUint8(offset + 5);
    const flags = view.getUint8(offset + 6);
    const extra = view.getUint8(offset + 7);
    const x = view.getFloat32(offset + 8);
    const y = view.getFloat32(offset + 12);
    const z = view.getFloat32(offset + 16);
    const vx = view.getFloat32(offset + 20);
    const vy = view.getFloat32(offset + 24);
    const vz = view.getFloat32(offset + 28);

    let kind = 'detonation';
    if (version >= 7 && rawKind < COMBAT_EVENT_KINDS.length) {
      kind = COMBAT_EVENT_KINDS[rawKind];
    } else if (rawKind === 1) {
      kind = 'expire';
    } else if (version >= 6 && rawKind === 2) {
      kind = 'kill';
    }

    const eventObj = {
      timeSec,
      kind,
      missileId,
      surface: Boolean(flags & 1),
      x, y, z, vx, vy, vz,
    };

    if (version >= 7) {
      if (kind === 'launch') {
        eventObj.locked = Boolean(flags & 1);
        eventObj.targetId = extra;
        eventObj.lockProgress = vx;
      } else if (kind === 'seeker_state') {
        eventObj.state = SEEKER_STATES[extra] || 'unknown';
        eventObj.lossReason = SEEKER_LOSS_REASONS[flags] || 'none';
        eventObj.signalQuality = vx;
        eventObj.aspectAngleDeg = vy;
        eventObj.observationAgeSec = vz;
      } else if (kind === 'decoy_dispense' || kind === 'decoy_transfer' || kind === 'decoy_expire') {
        eventObj.decoyType = flags === 2 ? 'chaff' : 'flare';
        if (kind === 'decoy_dispense') eventObj.remaining = extra;
        else if (kind === 'decoy_expire') eventObj.decoyId = extra;
        else {
          eventObj.decoyId = extra;
          eventObj.signalQuality = vx;
          eventObj.separationAngleDeg = vy;
        }
      } else if (kind === 'damage' || kind === 'kill') {
        if (version >= 8 || flags > 0) eventObj.targetId = flags;
        if (version >= 10) {
          eventObj.hitZone = HIT_ZONES[extra & 7] || 'unknown';
          const sourceCode = (extra >> 5) & 7;
          if (sourceCode === 1) eventObj.source = 'gun';
          else if (sourceCode === 2) eventObj.source = 'antiAir';
          else if (sourceCode === 3) eventObj.source = 'missile';
        } else {
          eventObj.hitZone = HIT_ZONES[extra] || 'unknown';
        }
        if (kind === 'damage') {
          eventObj.amount = vx;
          eventObj.damage = vx;
        }
      } else if (kind === 'unresolved_end') {
        eventObj.reason = 'unresolved_sortie_ended';
      } else if (kind === 'detonation') {
        eventObj.reason = extra === 2 ? 'surface_collision' : 'proximity_fuze';
        eventObj.distanceM = vy;
      }
    }
    if (version >= 8) {
      const damage = readCombatDamage(view, offset + COMBAT_EVENT_BYTES);
      if (damage.damage >= 0) Object.assign(eventObj, damage);
    }
    if (version >= 9) {
      const details = offset + COMBAT_EVENT_BYTES + 7;
      const amount = view.getFloat32(details);
      const distance = view.getFloat32(details + 4);
      if (kind === 'damage' || kind === 'kill') eventObj.amount = amount >= 0 ? amount : null;
      if (kind === 'detonation') eventObj.distanceM = distance >= 0 ? distance : null;
    } else if (kind === 'detonation' && eventObj.distanceM === 0) {
      // Older recorders substituted zero when the blast event omitted distance.
      eventObj.distanceM = null;
    }
    events.push(eventObj);
    offset += COMBAT_EVENT_BYTES + (version >= 8 ? 7 : 0) + (version >= 9 ? 8 : 0);
  }

  const diagnosticSamples = [];
  let diagnosticIntervalSec = 0.2;
  let diagnosticCount = 0;
  if (version >= 7 && offset < end) {
    diagnosticIntervalSec = view.getUint16(offset) / 1000;
    diagnosticCount = view.getUint32(offset + 2);
    offset += 6;
  }
  if (version >= 7 && diagnosticCount > 0) {
    for (let index = 0; index < diagnosticCount; index++) {
      if (offset + COMBAT_DIAGNOSTIC_BYTES > end) throw new Error('replay combat diagnostics are truncated');
      const timeSec = view.getUint32(offset) / 1000;
      const missileId = view.getUint8(offset + 4);
      const flags = view.getUint8(offset + 5);
      const seekerStateCode = view.getUint8(offset + 6);
      const seekerLossReasonCode = view.getUint8(offset + 7);
      const cutoffIdx = (flags >> 3) & 0x1f;

      const isGuided = Boolean(flags & 1);
      const cutoffReason = GUIDANCE_CUTOFF_REASONS[cutoffIdx] || 'none';
      const speed = readScalar(view, offset + 8, 'u16', 10);
      const qBar = readScalar(view, offset + 12, 'u16', 100) * 1000;
      const reqG = readScalar(view, offset + 14, 'u16', 100);
      const availG = readScalar(view, offset + 16, 'u16', 100);
      const delivG = readScalar(view, offset + 18, 'u16', 100);
      const mDrag = readScalar(view, offset + 20, 'u16', 0.1);
      const bDrag = readScalar(view, offset + 22, 'u16', 0.1);
      const range = readScalar(view, offset + 26, 'u16', 1);

      diagnosticSamples.push({
        timeSec,
        missileId,
        guidanceActive: isGuided,
        guided: isGuided,
        powered: Boolean(flags & 2),
        tracking: Boolean(flags & 4),
        guidanceCutoffReason: cutoffReason,
        cutoffReason,
        seekerState: SEEKER_STATES[seekerStateCode] || 'unknown',
        seekerLossReason: SEEKER_LOSS_REASONS[seekerLossReasonCode] || 'none',
        speedMps: speed,
        mach: Number((speed / 340).toFixed(2)),
        altitudeM: readScalar(view, offset + 10, 'i16', 1),
        dynamicPressurePa: qBar,
        qBarPa: qBar,
        requestedLateralG: reqG,
        demandedG: reqG,
        availableLateralG: availG,
        availableG: availG,
        deliveredLateralG: delivG,
        actualG: delivG,
        maneuverDragN: mDrag,
        baseDragN: bDrag,
        dragN: Number((mDrag + bDrag).toFixed(1)),
        propellant: readScalar(view, offset + 24, 'u8', 255),
        signalQuality: readScalar(view, offset + 25, 'u8', 100),
        targetRangeM: range,
        separationM: range,
      });
      offset += COMBAT_DIAGNOSTIC_BYTES;
    }
  }

  if (offset !== end) throw new Error('replay combat section has trailing bytes');
  return {
    version,
    banditIntervalSec,
    missileIntervalSec,
    diagnosticIntervalSec,
    targets,
    banditSamples,
    missileSamples,
    diagnosticSamples,
    events,
    killEventsRecorded: version >= 6,
    diagnosticRecorded: version >= 7,
  };
}

export function toBase64(bytes) {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = (bytes[index] << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const remaining = bytes.length - index;
    output += ALPHABET[(chunk >> 18) & 63] + ALPHABET[(chunk >> 12) & 63];
    output += remaining > 1 ? ALPHABET[(chunk >> 6) & 63] : '';
    output += remaining > 2 ? ALPHABET[chunk & 63] : '';
  }
  return output;
}

const LOOKUP = new Int8Array(128).fill(-1);
for (let index = 0; index < ALPHABET.length; index++) LOOKUP[ALPHABET.charCodeAt(index)] = index;
// Tolerate the standard alphabet so imported files and hand-pasted payloads decode alike.
LOOKUP[43] = 62; LOOKUP[47] = 63;

export function fromBase64(text) {
  if (typeof text !== 'string' || !text.length) throw new Error('replay payload is empty');
  const bytes = new Uint8Array(Math.ceil(text.length * 3 / 4));
  let cursor = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    let value = code < 128 ? LOOKUP[code] : -1;
    if (value < 0) {
      if (code === 61 || code === 10 || code === 13 || code === 32) continue;
      throw new Error('replay payload is not base64');
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[cursor++] = (buffer >> bits) & 255;
    }
  }
  if (cursor === 0) throw new Error('replay payload is empty');
  return bytes.subarray(0, cursor);
}

export function isGzipBytes(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function isContainerBytes(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 4
    && bytes[0] === 0x46 && bytes[1] === 0x33 && bytes[2] === 0x44 && bytes[3] === 0x43;
}

function resolveContainerLimits(limits = {}) {
  const maxReportBytes = Number.isFinite(limits.maxReportBytes) ? limits.maxReportBytes : REPLAY_BUDGET.entryReportBytes;
  const maxTrackBytes = Number.isFinite(limits.maxTrackBytes) ? limits.maxTrackBytes : REPLAY_BUDGET.entryTrackBytes;
  const maxDecompressedBytes = Number.isFinite(limits.maxDecompressedBytes)
    ? limits.maxDecompressedBytes
    : REPLAY_BUDGET.entryDecompressedBytes;
  return { maxReportBytes, maxTrackBytes, maxDecompressedBytes };
}

/**
 * Inspect and validate a container header before allocating or decoding payloads.
 * Layout (13 bytes, big-endian):
 *   0..3  ASCII 'F3DC'
 *   4     u8  container version (separate from ReplayCodec track version)
 *   5..8  u32 UTF-8 report JSON byte length
 *   9..12 u32 ReplayCodec binary payload byte length
 */
export function inspectContainerHeader(bytes, limits = {}) {
  if (!(bytes instanceof Uint8Array)) throw new Error('replay container requires bytes');
  if (bytes.byteLength < CONTAINER_HEADER_BYTES) throw new Error('replay container is truncated');
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== REPLAY_CONTAINER_MAGIC) throw new Error(`not a flight3d replay container (${magic})`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(4);
  if (version < 1 || version > REPLAY_CONTAINER_VERSION) {
    throw new Error(`unsupported replay container version ${version}`);
  }
  const reportByteLength = view.getUint32(5);
  const trackByteLength = view.getUint32(9);
  const totalByteLength = CONTAINER_HEADER_BYTES + reportByteLength + trackByteLength;
  const { maxReportBytes, maxTrackBytes, maxDecompressedBytes } = resolveContainerLimits(limits);
  if (reportByteLength > maxReportBytes
    || trackByteLength > maxTrackBytes
    || totalByteLength > maxDecompressedBytes) {
    throw new Error('replay container exceeds decompressed size limit');
  }
  return { version, reportByteLength, trackByteLength, totalByteLength };
}

/** Encode a report JSON object and ReplayCodec binary track into a versioned binary container. */
export function encodeReplayContainer({ report = null, track = null, trackBytes = null } = {}, limits = {}) {
  let resolvedTrackBytes;
  if (trackBytes instanceof Uint8Array) {
    resolvedTrackBytes = trackBytes;
  } else if (track !== null && track !== undefined) {
    resolvedTrackBytes = encodeTrack(track);
  } else {
    resolvedTrackBytes = new Uint8Array(0);
  }

  let reportBytes;
  if (report === null || report === undefined) {
    reportBytes = new Uint8Array(0);
  } else if (typeof report === 'object' && !Array.isArray(report)) {
    reportBytes = encoder.encode(JSON.stringify(report));
  } else {
    throw new Error('replay container report must be an object or null');
  }

  const { maxReportBytes, maxTrackBytes, maxDecompressedBytes } = resolveContainerLimits(limits);
  const totalByteLength = CONTAINER_HEADER_BYTES + reportBytes.byteLength + resolvedTrackBytes.byteLength;
  if (reportBytes.byteLength > maxReportBytes
    || resolvedTrackBytes.byteLength > maxTrackBytes
    || totalByteLength > maxDecompressedBytes) {
    throw new Error('replay container exceeds decompressed size limit');
  }

  const bytes = new Uint8Array(totalByteLength);
  for (let index = 0; index < REPLAY_CONTAINER_MAGIC.length; index++) {
    bytes[index] = REPLAY_CONTAINER_MAGIC.charCodeAt(index);
  }
  const view = new DataView(bytes.buffer);
  view.setUint8(4, REPLAY_CONTAINER_VERSION);
  view.setUint32(5, reportBytes.byteLength);
  view.setUint32(9, resolvedTrackBytes.byteLength);
  bytes.set(reportBytes, CONTAINER_HEADER_BYTES);
  bytes.set(resolvedTrackBytes, CONTAINER_HEADER_BYTES + reportBytes.byteLength);
  return bytes;
}

/** Validate and decode a versioned binary container back into `{ version, report, track, trackBytes }`. */
export function decodeReplayContainer(bytes, options = {}) {
  const { version, reportByteLength, trackByteLength, totalByteLength } = inspectContainerHeader(bytes, options);
  if (bytes.byteLength < totalByteLength) throw new Error('replay container is truncated');
  if (bytes.byteLength !== totalByteLength) {
    throw new Error(`replay container length ${bytes.byteLength} does not match ${totalByteLength}`);
  }
  let report = null;
  if (reportByteLength > 0) {
    try {
      const reportSlice = bytes.subarray(CONTAINER_HEADER_BYTES, CONTAINER_HEADER_BYTES + reportByteLength);
      report = JSON.parse(containerDecoder.decode(reportSlice));
    } catch {
      throw new Error('replay container report is corrupt');
    }
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
      throw new Error('replay container report is corrupt');
    }
  }
  const trackStart = CONTAINER_HEADER_BYTES + reportByteLength;
  const trackSlice = bytes.subarray(trackStart, totalByteLength);
  if (trackByteLength === 0) {
    if (options.requireTrack) throw new Error('replay container has no track');
    return { version, report, track: null, trackBytes: new Uint8Array(0) };
  }
  const track = decodeTrack(trackSlice);
  return { version, report, track, trackBytes: trackSlice.slice() };
}

function concatChunks(chunks, total) {
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export async function toReplayBytes(input, maxBytes = Infinity) {
  if (input instanceof Uint8Array) {
    if (input.byteLength > maxBytes) throw new Error('replay payload exceeds compressed size limit');
    return input;
  }
  if (input instanceof ArrayBuffer) {
    if (input.byteLength > maxBytes) throw new Error('replay payload exceeds compressed size limit');
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    if (input.byteLength > maxBytes) throw new Error('replay payload exceeds compressed size limit');
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input && typeof input.arrayBuffer === 'function') {
    if (Number.isFinite(input.size) && input.size > maxBytes) {
      throw new Error('replay payload exceeds compressed size limit');
    }
    const bytes = new Uint8Array(await input.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error('replay payload exceeds compressed size limit');
    return bytes;
  }
  throw new Error('replay payload requires bytes');
}

/** Compress a Uint8Array with the browser/Node Web Streams CompressionStream('gzip'). */
export async function compressGzip(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('compressGzip requires a Uint8Array');
  if (typeof CompressionStream !== 'function') throw new Error('CompressionStream is unavailable');
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const writePromise = (async () => {
    const chunkBytes = 16384;
    for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
      await writer.write(bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkBytes)));
    }
    await writer.close();
  })();
  writePromise.catch(() => {});
  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks, total);
}

/**
 * Decompress a gzip-compressed Blob/ArrayBuffer/Uint8Array with streaming byte-budget and
 * early container-header checks before allocating the full output buffer.
 */
export async function decompressGzip(input, options = {}) {
  if (typeof DecompressionStream !== 'function') throw new Error('DecompressionStream is unavailable');
  const maxCompressedBytes = Number.isFinite(options.maxCompressedBytes)
    ? options.maxCompressedBytes
    : REPLAY_BUDGET.entryCompressedBytes;
  const maxDecompressedBytes = Number.isFinite(options.maxDecompressedBytes)
    ? options.maxDecompressedBytes
    : REPLAY_BUDGET.entryDecompressedBytes;
  const bytes = await toReplayBytes(input, maxCompressedBytes);
  if (bytes.byteLength === 0) throw new Error('replay payload is empty');
  // Minimum RFC 1952 gzip member is 10-byte header + 8-byte trailer = 18 bytes.
  if (bytes.byteLength < 18 || !isGzipBytes(bytes)) throw new Error('replay payload is not gzip compressed');

  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  let aborted = false;
  const writePromise = (async () => {
    const chunkBytes = 4096;
    for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
      if (aborted) return;
      await writer.write(bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkBytes)));
    }
    if (!aborted) await writer.close();
  })();
  writePromise.catch(() => {});
  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  let headerInfo = null;
  try {
    for (;;) {
      let readResult;
      try {
        readResult = await reader.read();
      } catch (error) {
        aborted = true;
        throw new Error(error?.message || 'replay gzip stream is corrupt or truncated');
      }
      const { done, value } = readResult;
      if (done) break;
      total += value.byteLength;
      if (total > maxDecompressedBytes) {
        aborted = true;
        await reader.cancel().catch(() => {});
        throw new Error('replay container exceeds decompressed size limit');
      }
      chunks.push(value);
      if (options.expectContainer && !headerInfo && total >= CONTAINER_HEADER_BYTES) {
        const prefix = new Uint8Array(CONTAINER_HEADER_BYTES);
        let copied = 0;
        for (const chunk of chunks) {
          const take = Math.min(chunk.byteLength, CONTAINER_HEADER_BYTES - copied);
          prefix.set(chunk.subarray(0, take), copied);
          copied += take;
          if (copied === CONTAINER_HEADER_BYTES) break;
        }
        try {
          headerInfo = inspectContainerHeader(prefix, options);
        } catch (error) {
          aborted = true;
          await reader.cancel().catch(() => {});
          throw error;
        }
      }
      if (headerInfo && total > headerInfo.totalByteLength) {
        aborted = true;
        await reader.cancel().catch(() => {});
        throw new Error('replay container exceeds declared container size');
      }
    }
    try {
      await writePromise;
    } catch (error) {
      throw new Error(error?.message || 'replay gzip stream is corrupt or truncated');
    }
  } finally {
    aborted = true;
    reader.releaseLock();
  }
  return concatChunks(chunks, total);
}

export async function encodeCompressedContainer(payload, limits = {}) {
  const container = encodeReplayContainer(payload, limits);
  return compressGzip(container);
}

export async function decodeCompressedContainer(input, options = {}) {
  const decompressed = await decompressGzip(input, { ...options, expectContainer: true });
  return decodeReplayContainer(decompressed, options);
}

export { BOOL_FIELDS, COMPRESSION_LEGS };
