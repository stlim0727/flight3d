import { Group } from 'three';
import { mountApproachLight } from '../arena/ApproachLightBehavior.js';

const PHYSICS_HZ = 120;
const STATES = new Set(['off', 'amber', 'green']);

export function createCarrierLightPlayback(scene, track) {
  const { position, velocity, headingDeg, widthM, lengthM, heightM, startSec, events } = track ?? {};
  if (!scene || ![position?.x, position?.y, position?.z, velocity?.x, velocity?.z,
    headingDeg, widthM, lengthM, heightM, startSec].every(Number.isFinite)
    || !Array.isArray(events) || events.length > 902) return null;

  const root = new Group();
  root.rotation.y = -headingDeg * Math.PI / 180;
  const light = mountApproachLight(root, { widthM, lengthM, heightM });
  scene.add(root);
  return {
    seek(timeSec) {
      const elapsed = timeSec - startSec;
      root.visible = elapsed >= 0;
      if (!root.visible) return;
      root.position.set(position.x + velocity.x * elapsed, position.y, position.z + velocity.z * elapsed);
      const tick = Math.floor(elapsed * PHYSICS_HZ + 1e-7);
      const event = events.findLast(item => Number.isSafeInteger(item?.tick) && item.tick <= tick);
      const visible = !event || (event.type === 'state' && STATES.has(event.state));
      light.setVisible(visible);
      if (visible) light.setState(event?.state ?? 'off');
    },
    dispose() {
      light.dispose();
      root.removeFromParent();
    },
  };
}
