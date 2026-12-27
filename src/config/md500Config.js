// Implementation lives in the independently versioned flightsim-core package.
import { MD500_CONFIG as CORE_MD500_CONFIG } from '@stlim0727/flightsim-core';
export { MD500_MASS_DISTRIBUTION, MD500_AIRCRAFT_SPEC } from '@stlim0727/flightsim-core';

/**
 * Standard MD 500 Defender / AH-6 Little Bird armament mounted on twin lateral weapon planks:
 *   - Inner pylons (x = ±1.05 m): twin M134 7.62×51mm Minigun pods (1,500 rds each = 3,000 total)
 *   - Outer pylons (x = ±1.48 m): twin M260 7-tube Hydra 70 rocket pods (14 rockets total)
 */
export const MD500_WEAPONS = Object.freeze({
  guns: Object.freeze([
    Object.freeze({
      id: 'M134_L',
      label: 'M134 Minigun (L)',
      caliberMm: 7.62,
      capacity: 1500,
      roundsPerSecond: 50,
      muzzleVelocityMps: 853,
      projectileMassKg: 0.0095,
      dragCoefficient: 0.295,
      lifeSeconds: 2.0,
      hitRadiusM: 3.8,
      damagePerHit: 0.08,
      gunRangeM: 900,
      convergenceM: 320,
      muzzleOffset: Object.freeze([-1.05, -0.62, -1.16]),
      tracerColor: '#ffaa44',
    }),
    Object.freeze({
      id: 'M134_R',
      label: 'M134 Minigun (R)',
      caliberMm: 7.62,
      capacity: 1500,
      roundsPerSecond: 50,
      muzzleVelocityMps: 853,
      projectileMassKg: 0.0095,
      dragCoefficient: 0.295,
      lifeSeconds: 2.0,
      hitRadiusM: 3.8,
      damagePerHit: 0.08,
      gunRangeM: 900,
      convergenceM: 320,
      muzzleOffset: Object.freeze([1.05, -0.62, -1.16]),
      tracerColor: '#ffaa44',
    }),
  ]),
  rockets: Object.freeze({
    id: 'HYDRA70',
    label: 'M260 Hydra 70',
    pods: 2,
    tubesPerPod: 7,
    capacity: 14,
  }),
  missiles: false,
});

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
  weapons: MD500_WEAPONS,
});
