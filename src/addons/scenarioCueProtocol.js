export const SCENARIO_CUE_CAPABILITIES = Object.freeze(['fx.emit', 'audio.playSound']);
export const SCENARIO_SOUND_PRESETS = Object.freeze(['chime', 'hiss', 'rumble', 'siren', 'sample']);
export const SAMPLE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function position(value) {
  if (!value || ![value.x, value.y, value.z].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000)) return null;
  return { x: value.x, y: value.y, z: value.z };
}

const inRange = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;

function effect(value) {
  const { kind, color = '#ffffff', sizeM = 1, lifetimeSec = 1 } = value ?? {};
  const at = position(value?.position);
  if (!at || !['puff', 'beam', 'decal'].includes(kind) || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)
    || !inRange(sizeM, 0.05, 100) || !inRange(lifetimeSec, 0.05, 10)) return null;
  const result = { kind, position: at, color, sizeM, lifetimeSec };
  if (kind === 'beam') {
    const end = position(value.end);
    if (!end || !inRange(Math.hypot(end.x - at.x, end.y - at.y, end.z - at.z), 0.05, 1000)) return null;
    result.end = end;
    if (value.trailM !== undefined) {
      if (!inRange(value.trailM, 0.05, 100)) return null;
      result.trailM = value.trailM;
    }
  }
  return result;
}

function sound(value) {
  const { preset, volume = 1, pitch = 1 } = value ?? {};
  const at = position(value?.position);
  if (!at || !SCENARIO_SOUND_PRESETS.includes(preset) || !inRange(volume, 0, 1) || !inRange(pitch, 0.5, 2)) return null;
  const result = { preset, position: at, volume, pitch };
  if (preset === 'sample') {
    if (typeof value.name !== 'string' || !SAMPLE_NAME.test(value.name)) return null;
    result.name = value.name;
  }
  return result;
}

export function validateScenarioCues(command, capabilities, result) {
  for (const [key, capability, limit, parse] of [
    ['fx', 'fx.emit', 64, effect],
    ['sounds', 'audio.playSound', 4, sound],
  ]) {
    const items = command[key];
    if (items === undefined) continue;
    if (!capabilities.includes(capability) || !Array.isArray(items) || items.length < 1 || items.length > limit) return false;
    const parsed = items.map(parse);
    if (parsed.some(item => !item)) return false;
    result[key] = parsed;
  }
  return true;
}
