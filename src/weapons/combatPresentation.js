import * as THREE from 'three';

function resolveVector(vector, x = 0, y = 0, z = 0) {
  if (vector && typeof vector.x === 'number') return vector;
  return new THREE.Vector3(x, y, z);
}

/**
 * Present one combat event across audio, 3D effects, and optional UI callbacks.
 * Accepts both live AirToAirMissileSystem events (`type`, Vector3 fields) and
 * decoded replay combat events (`kind`, scalar fields) so live sorties and
 * replay playback share one presentation path.
 *
 * @param {object} event
 * @param {object} [context]
 * @returns {string|null} normalized event kind that was handled, or null
 */
export function presentCombatEvent(event, context = {}) {
  if (!event) return null;
  const kind = event.kind ?? event.type ?? null;
  if (!kind) return null;

  const { view, explosionSystem, audio, camera, onKill, onGunEmpty, onPlayerGunHit } = context;

  if (kind === 'launch') {
    const launchPos = event.position ?? event.missile?.position ?? null;
    const hasCoords = launchPos?.x !== undefined || event.x !== undefined;
    const distance = hasCoords && camera?.position?.distanceTo
      ? camera.position.distanceTo(resolveVector(launchPos, event.x, event.y, event.z))
      : 0;
    audio?.playMissileLaunch?.(distance);
    return kind;
  }

  if (kind === 'flare_dispense' || kind === 'chaff_dispense' || kind === 'decoy_dispense') {
    // Live events carry the decoy object; recorded events carry scalars and decoyType.
    const decoy = event.flare ?? event.chaff ?? event.decoy ?? null;
    const position = event.position ?? decoy?.position ?? null;
    const hasCoords = position?.x !== undefined || event.x !== undefined;
    const distance = hasCoords && camera?.position?.distanceTo
      ? camera.position.distanceTo(resolveVector(position, event.x, event.y, event.z))
      : 0;
    const decoyType = event.decoyType ?? decoy?.type ?? (kind === 'chaff_dispense' ? 'chaff' : 'flare');
    if (decoyType === 'chaff') audio?.playChaffDispense?.(distance);
    else audio?.playFlareDispense?.(distance);
    return kind;
  }

  if (kind === 'detonation' || kind === 'bombImpact') {
    const position = resolveVector(event.position, event.x, event.y, event.z);
    const velocity = resolveVector(event.velocity, event.vx, event.vy, event.vz);
    view?.spawnExplosion?.(explosionSystem, { ...event, position, velocity });
    const cameraPos = camera?.position;
    const distance = cameraPos?.distanceTo ? cameraPos.distanceTo(position) : 0;
    const isWater = Boolean(kind === 'bombImpact' ? event.water : event.surface);
    audio?.playRemoteExplosion?.(distance, isWater, kind === 'bombImpact' ? { isBomb: true } : undefined);
    return kind;
  }

  if (kind === 'aaBurst') {
    const pos = event.position ?? null;
    const hasCoords = pos?.x !== undefined || event.x !== undefined;
    const distance = hasCoords && camera?.position?.distanceTo
      ? camera.position.distanceTo(resolveVector(pos, event.x, event.y, event.z))
      : 0;
    audio?.playAntiAirBurst?.(distance, { heavy: Boolean(event.heavy), rounds: event.rounds });
    return kind;
  }

  if (kind === 'lock') {
    audio?.playLockTone?.();
    return kind;
  }

  if (kind === 'kill') {
    if (event.source === 'gun' || event.source === 'antiAir') {
      const pos = event.position ?? null;
      const hasCoords = pos?.x !== undefined || event.x !== undefined;
      const distance = hasCoords && camera?.position?.distanceTo
        ? camera.position.distanceTo(resolveVector(pos, event.x, event.y, event.z))
        : 0;
      audio?.playBulletHit?.(distance, {
        isPlayer: Boolean(event.target?.isPlayer),
        heavy: event.source === 'antiAir' && (event.amount ?? 0) >= 0.008,
      });
    }
    onKill?.(event);
    return kind;
  }

  if (kind === 'gunEmpty') {
    onGunEmpty?.(event);
    return kind;
  }

  if (kind === 'playerGunHit') {
    const pos = event.position ?? null;
    const hasCoords = pos?.x !== undefined || event.x !== undefined;
    const distance = hasCoords && camera?.position?.distanceTo
      ? camera.position.distanceTo(resolveVector(pos, event.x, event.y, event.z))
      : 0;
    audio?.playBulletHit?.(distance, { isPlayer: true, heavy: false });
    onPlayerGunHit?.(event);
    return kind;
  }

  if (kind === 'aaHit' || (kind === 'damage' && (event.source === 'gun' || event.source === 'antiAir'))) {
    const pos = event.position ?? null;
    const hasCoords = pos?.x !== undefined || event.x !== undefined;
    const distance = hasCoords && camera?.position?.distanceTo
      ? camera.position.distanceTo(resolveVector(pos, event.x, event.y, event.z))
      : 0;
    audio?.playBulletHit?.(distance, {
      isPlayer: Boolean(event.target?.isPlayer),
      heavy: (kind === 'aaHit' || event.source === 'antiAir') && (event.amount ?? 0) >= 0.008,
    });
    return kind;
  }

  return null;
}

/**
 * Sync continuous combat audio (in-flight missile rocket/whoosh) from either
 * live AirToAirMissileSystem or CombatReplayPlayback.state.
 */
export function syncCombatAudio(system, { audio, camera = null, paused = false } = {}) {
  audio?.syncMissileFlight?.(paused ? [] : (system?.missiles || []), camera?.position ?? null);
  audio?.syncRemoteEngines?.(paused ? [] : (system?.targets || []), camera);
  audio?.syncAntiAirWhiz?.(paused ? [] : (system?.antiAirVessels || []), camera?.position ?? null);
  audio?.syncCarrierAlert?.(paused ? [] : (system?.antiAirVessels || []), camera?.position ?? null);
}
