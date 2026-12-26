// Implementation lives in the independently versioned flightsim-core package.
import { MD500_CONFIG as CORE_MD500_CONFIG } from '@stlim0727/flightsim-core';
export { MD500_MASS_DISTRIBUTION, MD500_AIRCRAFT_SPEC } from '@stlim0727/flightsim-core';

export const MD500_CONFIG = Object.freeze({
  ...CORE_MD500_CONFIG,
  description: CORE_MD500_CONFIG.description
    ?? 'Single-turbine light utility helicopter with five-blade main rotor and skid landing gear',
  cockpit: Object.freeze({
    ...(CORE_MD500_CONFIG.cockpit ?? {}),
    captainEyePos: Object.freeze({ x: 0.30, y: 0.36, z: -1.42 }),
    portraitEyeX: 0.30,
    portraitEyeY: 0.36,
    chaseDistance: CORE_MD500_CONFIG.cockpit?.chaseDistance ?? 13.5,
  }),
});
