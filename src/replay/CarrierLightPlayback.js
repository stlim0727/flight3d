import { Group } from 'three';
import { isCarrierVisualState, mountCarrierVisualBehavior } from '../arena/CarrierVisualBehavior.js';
import { CARRIER_EFFECTS_KIND } from '../arena/carrierBehaviorProtocol.js';
import { isCarrierEffectCommand, mountCarrierEffects } from '../arena/CarrierEffects.js';

const PHYSICS_HZ = 120;

export function createCarrierLightPlayback(scene, track, kindOverride = null) {
  const { kind, position, velocity, headingDeg, widthM, lengthM, heightM, startSec, events } = track ?? {};
  const visualKind = kindOverride ?? kind ?? 'carrier-approach-light';
  if (!scene || ![position?.x, position?.y, position?.z, velocity?.x, velocity?.z,
    headingDeg, widthM, lengthM, heightM, startSec].every(Number.isFinite)
    || !Array.isArray(events) || events.length > 902) return null;

  const root = new Group();
  root.rotation.y = -headingDeg * Math.PI / 180;
  const light = visualKind === CARRIER_EFFECTS_KIND
    ? mountCarrierEffects(root, { widthM, lengthM, heightM })
    : mountCarrierVisualBehavior(root, { widthM, lengthM, heightM }, visualKind);
  scene.add(root);
  return {
    seek(timeSec) {
      const elapsed = timeSec - startSec;
      root.visible = elapsed >= 0;
      if (!root.visible) return;
      root.position.set(position.x + velocity.x * elapsed, position.y, position.z + velocity.z * elapsed);
      const tick = Math.floor(elapsed * PHYSICS_HZ + 1e-7);
      const event = events.findLast(item => Number.isSafeInteger(item?.tick) && item.tick <= tick);
      const visible = !event || (event.type === 'state' && isCarrierVisualState(visualKind, event.state));
      light.setVisible(visible);
      if (visible) light.setState(event?.state ?? 'off');
      if (visualKind === CARRIER_EFFECTS_KIND) {
        const emitted = new Set();
        for (const record of events) {
          const timeSec = record.tick / PHYSICS_HZ;
          if (!emitted.has(record.tick) && record.type === 'emit' && timeSec <= elapsed
            && timeSec + 2 >= elapsed && isCarrierEffectCommand(record)) {
            emitted.add(record.tick);
            light.emit(record, timeSec);
          }
        }
        light.update(elapsed);
      }
    },
    dispose() {
      light.dispose();
      root.removeFromParent();
    },
  };
}
