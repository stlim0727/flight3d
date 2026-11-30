/** Compatibility entry point. The self-contained Arena source lives in
 * carrierLanding.js, which PilotArenaPanel loads as raw worker source.
 */
export {
  createPilot,
  carrierApproachPilotSource,
  carrierLandingPilotSource,
} from './carrierLanding.js';
