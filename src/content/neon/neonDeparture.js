import { NEON_ISLAND } from '../../config/neonRiver.js';
import { CANYON_FLIGHT } from '../../config/neonBuildings.js';
import { NEON_CLIMB_GUEST } from './neonClimbGuest.js';

export const NEON_DEPARTURE = {
  headingDeg: 90,
  lineZ: CANYON_FLIGHT.z,
  lineupSeconds: 6,
  rotateIasKnots: 140,
  gearUpHeightM: 15,
  climbExitX: NEON_ISLAND.east,
  handoffAltitudeM: 760,
  stageTimeoutSeconds: 150,
  climbTargets: { iasKnots: 175, climbRateMps: 10 },
  climbGuest: NEON_CLIMB_GUEST,
  presentation: {
    lineup: {
      title: 'demo.b738.neon.stage.lineup', detail: 'demo.b738.neon.desc.lineup',
      camera: 'DRONE', orbit: [-Math.PI * 0.45, 40, 10],
    },
    takeoff: { title: 'demo.b738.neon.stage.takeoff', detail: 'demo.b738.neon.desc.takeoff', camera: 'COCKPIT' },
    canyon: { title: 'demo.b738.neon.stage.canyon', detail: 'demo.b738.neon.desc.canyon', camera: 'CHASE' },
    skyline: {
      title: 'demo.b738.neon.stage.skyline', detail: 'demo.b738.neon.desc.skyline', camera: 'FLYBY',
      exitCamera: 'CHASE', exitCameraSeconds: 8,
    },
  },
  completeKey: 'demo.b738.neon.complete',
  failedKey: 'demo.b738.neon.failed',
};
