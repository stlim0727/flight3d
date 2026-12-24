/**
 * Pure, DOM/WebGL-independent continuous physics model for the MD 500 helicopter.
 *
 * Coordinate frame (matches Flight3d world/body convention):
 *   +X = starboard (right)
 *   +Y = up
 *   -Z = forward (nose)
 *
 * Rotation / sign conventions (right-handed):
 *   pitch (+X): nose up
 *   yaw   (+Y): nose left (CCW viewed from above)
 *   roll  (+Z): bank left
 *
 * US helicopter convention (MD 500):
 *   Main rotor spins CCW viewed from above -> angular velocity along +Y.
 *   Reaction torque turns fuselage CW viewed from above (nose RIGHT, -Y).
 *   Increasing collective increases torque -> requires more LEFT pedal (-rudder -> +Y yaw).
 */

const G = 9.80665;
const RHO_SEA_LEVEL = 1.225;

export const MD500_SPECS = Object.freeze({
  id: 'MD500',
  name: 'MD 500',
  massKg: 1150,            // Typical takeoff weight (empty 672 kg, MTOW 1361 kg)
  ixx: 1100,               // Roll/pitch inertia estimates (kg·m²)
  iyy: 2600,               // Yaw inertia
  izz: 2200,
  rotorRadiusM: 4.025,     // 8.05 m diameter, 5 blades
  rotorBlades: 5,
  rotorNominalRpm: 492,    // 100% Nr
  rotorInertiaKgM2: 320,   // Main rotor rotational inertia
  rotorMastHeightM: 1.15,  // Local Y of rotor hub above CG
  tailRotorArmM: 4.73,     // Distance aft of CG to tail rotor
  tailRotorRadiusM: 0.81,
  tailRotorNominalRpm: 2948,
  maxEnginePowerW: 313000, // Allison 250-C20B (~420 shp)
  bladeLiftSlope: 5.7,     // Cl_alpha (per rad)
  bladeChordM: 0.171,
  bladeCd0: 0.011,
  collectiveMinRad: -0.02, // ~ -1.1 deg (autorotation / flat pitch)
  collectiveMaxRad: 0.245, // ~ 14.0 deg
  cyclicMaxTiltRad: 0.145, // ~ 8.3 deg rotor disc tilt
  // Fuselage equivalent flat-plate drag areas (m²)
  dragAreaFrontM2: 1.65,
  dragAreaSideM2: 4.2,
  dragAreaVerticalM2: 5.4,
  // Skid contact geometry (local body frame, metres)
  skidBottomY: -1.378,
  skidHalfTrackX: 0.917,
  skidFrontZ: -1.752,
  skidRearZ: 0.607,
  skidSpringK: 42000,      // N/m per corner (4 corners)
  skidDamperC: 6800,       // N·s/m per corner
});

/** Standard ISA air density approximation (kg/m³) from geometric altitude (m). */
export function airDensityAtAltitude(altM) {
  const h = Math.max(-200, Math.min(10000, altM));
  const t = 288.15 - 0.0065 * h;
  const p = 101325 * Math.pow(t / 288.15, 5.25588);
  return p / (287.05 * t);
}

/** Smooth Cheeseman-Bennett In-Ground-Effect thrust multiplier. */
export function groundEffectFactor(heightAboveGroundM, rotorRadiusM = MD500_SPECS.rotorRadiusM) {
  const z = Math.max(rotorRadiusM * 0.42, heightAboveGroundM);
  const ratio = rotorRadiusM / (4 * z);
  const denom = Math.max(0.72, 1 - ratio * ratio);
  return 1 / denom;
}

/** Solve Glauert momentum-theory induced velocity (m/s) for a rotor disc. */
export function solveInducedVelocity(thrustN, rho, discAreaM2, vTangential, vAxial, iterations = 8) {
  if (thrustN <= 0 || rho <= 0 || discAreaM2 <= 0) return 0;
  const vHover = Math.sqrt(thrustN / (2 * rho * discAreaM2));
  let vi = vHover;
  for (let i = 0; i < iterations; i++) {
    const vTotal = Math.sqrt(vTangential * vTangential + (vAxial + vi) * (vAxial + vi));
    const target = thrustN / (2 * rho * discAreaM2 * Math.max(0.25, vTotal));
    vi = 0.55 * vi + 0.45 * target;
  }
  return vi;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Rotate a vector (x, y, z) by quaternion q = [x, y, z, w]. */
function quatRotate(q, v) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Rotate a vector by the conjugate (inverse) of unit quaternion q. */
function quatInvRotate(q, v) {
  return quatRotate([-q[0], -q[1], -q[2], q[3]], v);
}

/** Multiply two quaternions a * b. */
function quatMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function quatNormalize(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

export class HelicopterPhysics {
  constructor(specs = MD500_SPECS) {
    this.specs = specs;
    this.discArea = Math.PI * specs.rotorRadiusM * specs.rotorRadiusM;
    this.solidity = (specs.rotorBlades * specs.bladeChordM) / (Math.PI * specs.rotorRadiusM);
    this.omegaNominal = (specs.rotorNominalRpm * 2 * Math.PI) / 60;
    this.reset();
  }

  reset({ x = 0, y = -this.specs.skidBottomY, z = 0, headingRad = 0, engineOn = true } = {}) {
    this.position = [x, y, z];
    this.velocity = [0, 0, 0];          // World m/s
    this.angularVelocity = [0, 0, 0];   // Body rad/s (pitchRate, yawRate, rollRate)
    const half = headingRad * 0.5;
    this.quaternion = [0, Math.sin(half), 0, Math.cos(half)];

    // Rotor & engine state
    this.engineOn = engineOn;
    this.rotorOmega = engineOn ? this.omegaNominal : 0;
    this.mainRotorAngle = 0;
    this.tailRotorAngle = 0;
    this.torquePct = 0;
    this.thrustN = 0;
    this.inducedVelocity = 0;
    this.groundEffect = 1.0;
    this.onGround = true;

    // Force trim offsets (cyclic neutral point)
    this.trimPitch = 0;
    this.trimRoll = 0;

    // Optional real-world stability augmentation (angular rate damping only)
    this.sasEnabled = true;

    // Optional anti-torque pedal assist for mobile thumbs (false = pure manual)
    this.yawAssist = false;

    // Cached flight telemetry
    this.ias = 0;       // m/s
    this.vsi = 0;       // m/s
    this.agl = Math.max(0, y + this.specs.skidBottomY);
    this.collectiveInput = 0;
    this.pitchCyclic = 0;
    this.rollCyclic = 0;
    this.pedalInput = 0;
  }

  /** Set force trim to current cyclic deflection (so pilot can release stick). */
  captureForceTrim(elevator, aileron) {
    this.trimPitch = clamp(this.trimPitch + elevator * 0.65, -0.75, 0.75);
    this.trimRoll = clamp(this.trimRoll + aileron * 0.65, -0.75, 0.75);
  }

  clearForceTrim() {
    this.trimPitch = 0;
    this.trimRoll = 0;
  }

  /**
   * Estimate the collective input [0..1] needed to hover at the given altitude
   * and height above ground. Derived from the exact same rotor thrust equation
   * so mobile/HUD reference marks stay physically consistent.
   */
  hoverCollectiveEstimate(altM = 0, heightAboveGroundM = 50) {
    const s = this.specs;
    const rho = airDensityAtAltitude(altM);
    const tipSpeed = this.omegaNominal * s.rotorRadiusM;
    const ige = groundEffectFactor(heightAboveGroundM, s.rotorRadiusM);
    const targetThrust = (s.massKg * G) / ige;
    const ct = targetThrust / (rho * this.discArea * tipSpeed * tipSpeed);
    const vi = Math.sqrt(targetThrust / (2 * rho * this.discArea));
    const inflow = vi / tipSpeed;
    // Ct ≈ (sigma * a / 2) * (theta_0 / 3 - inflow / 2)
    const theta0 = 3 * ((2 * ct) / (this.solidity * s.bladeLiftSlope) + inflow * 0.5);
    return clamp((theta0 - s.collectiveMinRad) / (s.collectiveMaxRad - s.collectiveMinRad), 0, 1);
  }

  /**
   * Advance the helicopter state by dt seconds (clamped for stability).
   *
   * @param {number} dt - Timestep in seconds
   * @param {object} inputs - { collective [0..1], elevator [-1..1], aileron [-1..1], rudder [-1..1] }
   *   elevator > 0: pull back (nose up / decelerate)
   *   aileron  > 0: stick right (bank right / drift right)
   *   rudder   > 0: right pedal (nose right / yaw -Y)
   * @param {function} [groundHeightAt] - (x, z) => ground elevation in metres
   */
  step(dt, inputs = {}, groundHeightAt = () => 0) {
    const s = this.specs;
    const h = clamp(dt, 0, 0.05);
    if (h <= 0) return this.getTelemetry();

    const collective = clamp(inputs.collective ?? 0, 0, 1);
    const rawElev = clamp(inputs.elevator ?? 0, -1, 1);
    const rawAil = clamp(inputs.aileron ?? 0, -1, 1);
    const rawRudder = clamp(inputs.rudder ?? 0, -1, 1);

    this.collectiveInput = collective;
    // Total cyclic = pilot stick + force trim
    const elev = clamp(rawElev + this.trimPitch, -1, 1);
    const ail = clamp(rawAil + this.trimRoll, -1, 1);
    this.pitchCyclic = elev;
    this.rollCyclic = ail;

    const altM = this.position[1];
    const groundY = groundHeightAt(this.position[0], this.position[2]);
    const agl = Math.max(0, this.position[1] + s.skidBottomY - groundY);
    this.agl = agl;

    const rho = airDensityAtAltitude(altM);
    const omega = this.rotorOmega;
    const tipSpeed = omega * s.rotorRadiusM;

    // Velocity in body frame
    const vBody = quatInvRotate(this.quaternion, this.velocity);
    const vForward = -vBody[2]; // + forward
    const vRight = vBody[0];
    const vUp = vBody[1];
    const vTangential = Math.hypot(vForward, vRight);

    // Collective blade pitch (radians)
    const theta0 = s.collectiveMinRad + collective * (s.collectiveMaxRad - s.collectiveMinRad);

    // In-ground-effect multiplier (smoothly approaches 1.0 out of ground effect)
    const ige = groundEffectFactor(agl + s.rotorMastHeightM, s.rotorRadiusM);
    this.groundEffect = ige;

    // Blade-element / momentum-theory thrust and induced velocity
    let thrustN = 0;
    let inducedV = 0;
    if (tipSpeed > 2.0) {
      // Iterative inflow solve (converges in a few steps)
      const qTerm = rho * this.discArea * tipSpeed * tipSpeed;
      for (let i = 0; i < 6; i++) {
        const inflow = (vUp + inducedV) / Math.max(1.0, tipSpeed);
        const ct = Math.max(0, (this.solidity * s.bladeLiftSlope * 0.5) * (theta0 / 3 - inflow * 0.5));
        thrustN = ct * qTerm * ige;
        inducedV = solveInducedVelocity(thrustN, rho, this.discArea, vTangential, vUp, 4);
      }
      // Prevent runaway thrust at extreme inputs
      thrustN = Math.min(thrustN, s.massKg * G * 2.25);
    }
    this.thrustN = thrustN;
    this.inducedVelocity = inducedV;

    // Aerodynamic torque absorbed by main rotor (induced + profile drag)
    const inducedPowerW = thrustN * Math.max(0, inducedV + Math.max(0, vUp * 0.35));
    const profilePowerW = rho * this.discArea * tipSpeed * tipSpeed * tipSpeed * (this.solidity * s.bladeCd0 / 8);
    // In autorotation descent (vUp < 0), upward flow through the disc drives the rotor!
    const autoDrivePowerW = vUp < -0.5 ? Math.min(0.95 * (inducedPowerW + profilePowerW), -vUp * thrustN * 0.62) : 0;
    const rotorLoadPowerW = Math.max(0, inducedPowerW + profilePowerW - autoDrivePowerW);
    const rotorTorqueNm = omega > 1.0 ? rotorLoadPowerW / omega : 0;

    // Engine turboshaft governor (tries to hold 100% Nr up to max power)
    let enginePowerW = 0;
    if (this.engineOn) {
      const rpmErr = this.omegaNominal - omega;
      const governorDemand = rotorLoadPowerW + rpmErr * 82000;
      enginePowerW = clamp(governorDemand, 18000, s.maxEnginePowerW);
      this.torquePct = clamp((enginePowerW / s.maxEnginePowerW) * 100, 0, 125);
    } else {
      this.torquePct = 0;
    }
    const engineTorqueNm = omega > 2.0 ? enginePowerW / omega : (this.engineOn ? 1400 : 0);

    // Integrate rotor angular speed (freewheeling clutch: engine only adds torque when driving)
    const netRotorTorque = Math.max(0, engineTorqueNm - rotorTorqueNm) - Math.max(0, rotorTorqueNm - engineTorqueNm) - omega * 1.4;
    this.rotorOmega = clamp(omega + (netRotorTorque / s.rotorInertiaKgM2) * h, 0, this.omegaNominal * 1.18);
    this.mainRotorAngle = (this.mainRotorAngle + this.rotorOmega * h) % (Math.PI * 2);
    this.tailRotorAngle = (this.tailRotorAngle + this.rotorOmega * (s.tailRotorNominalRpm / s.rotorNominalRpm) * h) % (Math.PI * 2);

    // Cyclic tilts the main rotor disc in body frame
    // elevator > 0 (pull back) -> tilts thrust AFT (+Z) -> nose up (+X torque)
    // aileron  > 0 (stick right) -> tilts thrust RIGHT (+X) -> bank right (-Z torque)
    const tiltPitch = elev * s.cyclicMaxTiltRad;
    const tiltRoll = ail * s.cyclicMaxTiltRad;
    const sinP = Math.sin(tiltPitch);
    const sinR = Math.sin(tiltRoll);
    const cosDisc = Math.sqrt(Math.max(0.5, 1 - sinP * sinP - sinR * sinR));

    // Main rotor thrust force vector in body frame
    const fRotorX = thrustN * sinR;
    const fRotorY = thrustN * cosDisc;
    const fRotorZ = thrustN * sinP;

    // Cyclic control moment (hub mast height + elastomeric hinge stiffness)
    const hubMomentScale = 1.0 + 0.55 * (thrustN / (s.massKg * G));
    let mPitch = elev * 3200 * hubMomentScale;  // +X = nose up
    let mRoll = -ail * 2800 * hubMomentScale;   // -Z = bank right

    // Dissymmetry of lift (blowback / flapback): gentle nose-up pitch with forward speed
    mPitch += vForward * 18.0;

    // Parasitic fuselage drag in body frame
    const speedMag = Math.hypot(vRight, vUp, vForward);
    const fDragX = -0.5 * rho * s.dragAreaSideM2 * speedMag * vRight;
    const fDragY = -0.5 * rho * s.dragAreaVerticalM2 * speedMag * vUp;
    const fDragZ = 0.5 * rho * s.dragAreaFrontM2 * speedMag * vForward; // +Z opposes forward (-Z)

    // Anti-torque tail rotor (CCW main rotor -> reaction yaw torque is NEGATIVE / nose right)
    const mainReactionYaw = -rotorTorqueNm;
    const trimPedal = this.yawAssist
      ? clamp(rotorTorqueNm / (s.tailRotorArmM * 2600), -0.85, 0.85)
      : 0;
    const pedal = clamp(rawRudder - trimPedal, -1, 1);
    this.pedalInput = pedal;
    // Right pedal (+rudder) reduces tail thrust (or pushes nose right: -Y yaw)
    const tailThrustAuthority = 2600 * (this.rotorOmega / this.omegaNominal) ** 2;
    const tailForceX = pedal * tailThrustAuthority;
    const tailYawMoment = -tailForceX * s.tailRotorArmM; // Right pedal -> -Y (nose right)
    // Weathercock yaw stability from vertical fin in forward flight
    const weathercockYaw = -vRight * Math.max(0, vForward) * 32.0;
    const mYaw = mainReactionYaw + tailYawMoment + weathercockYaw;

    // Angular rate damping (aerodynamic rotor flapping + optional real-world SAS)
    const [wx, wy, wz] = this.angularVelocity;
    const dampPitch = this.sasEnabled ? 5200 : 1900;
    const dampRoll = this.sasEnabled ? 4600 : 1650;
    const dampYaw = this.sasEnabled ? 5400 : 2100;

    let bodyFx = fRotorX + fDragX + tailForceX;
    let bodyFy = fRotorY + fDragY;
    let bodyFz = fRotorZ + fDragZ;
    let bodyMx = mPitch - wx * dampPitch;
    let bodyMy = mYaw - wy * dampYaw;
    let bodyMz = mRoll - wz * dampRoll;

    // Convert body aerodynamic forces to world frame + gravity
    const worldF = quatRotate(this.quaternion, [bodyFx, bodyFy, bodyFz]);
    worldF[1] -= s.massKg * G;

    // 4-point skid landing gear spring-damper & Coulomb friction
    const corners = [
      [-s.skidHalfTrackX, s.skidBottomY, s.skidFrontZ],
      [s.skidHalfTrackX, s.skidBottomY, s.skidFrontZ],
      [-s.skidHalfTrackX, s.skidBottomY, s.skidRearZ],
      [s.skidHalfTrackX, s.skidBottomY, s.skidRearZ],
    ];
    let groundContacts = 0;
    const wWorld = quatRotate(this.quaternion, this.angularVelocity);
    for (const c of corners) {
      const rWorld = quatRotate(this.quaternion, c);
      const px = this.position[0] + rWorld[0];
      const py = this.position[1] + rWorld[1];
      const pz = this.position[2] + rWorld[2];
      const gY = groundHeightAt(px, pz);
      const pen = gY - py;
      if (pen > 0) {
        groundContacts++;
        // Point velocity = v + w x r
        const vx = this.velocity[0] + (wWorld[1] * rWorld[2] - wWorld[2] * rWorld[1]);
        const vy = this.velocity[1] + (wWorld[2] * rWorld[0] - wWorld[0] * rWorld[2]);
        const vz = this.velocity[2] + (wWorld[0] * rWorld[1] - wWorld[1] * rWorld[0]);
        const fn = Math.max(0, pen * s.skidSpringK - vy * s.skidDamperC);
        const mu = 0.55;
        const fx = clamp(-vx * 1800, -mu * fn, mu * fn);
        const fz = clamp(-vz * 1800, -mu * fn, mu * fn);
        worldF[0] += fx;
        worldF[1] += fn;
        worldF[2] += fz;
        // Torque r x F in world frame -> rotate back to body frame
        const tw = [
          rWorld[1] * fz - rWorld[2] * fn,
          rWorld[2] * fx - rWorld[0] * fz,
          rWorld[0] * fn - rWorld[1] * fx,
        ];
        const tb = quatInvRotate(this.quaternion, tw);
        bodyMx += tb[0];
        bodyMy += tb[1];
        bodyMz += tb[2];
      }
    }
    this.onGround = groundContacts > 0;

    // Integrate linear motion (semi-implicit Euler)
    this.velocity[0] += (worldF[0] / s.massKg) * h;
    this.velocity[1] += (worldF[1] / s.massKg) * h;
    this.velocity[2] += (worldF[2] / s.massKg) * h;
    this.position[0] += this.velocity[0] * h;
    this.position[1] += this.velocity[1] * h;
    this.position[2] += this.velocity[2] * h;

    // Integrate angular motion
    this.angularVelocity[0] = clamp(wx + (bodyMx / s.ixx) * h, -2.5, 2.5);
    this.angularVelocity[1] = clamp(wy + (bodyMy / s.iyy) * h, -2.5, 2.5);
    this.angularVelocity[2] = clamp(wz + (bodyMz / s.izz) * h, -2.5, 2.5);

    const [nwx, nwy, nwz] = this.angularVelocity;
    const dq = [nwx * 0.5 * h, nwy * 0.5 * h, nwz * 0.5 * h, 1];
    this.quaternion = quatNormalize(quatMul(this.quaternion, dq));

    this.ias = Math.hypot(this.velocity[0], this.velocity[2]);
    this.vsi = this.velocity[1];
    this.agl = Math.max(0, this.position[1] + s.skidBottomY - groundHeightAt(this.position[0], this.position[2]));

    return this.getTelemetry();
  }

  getTelemetry() {
    const s = this.specs;
    return {
      position: [...this.position],
      velocity: [...this.velocity],
      quaternion: [...this.quaternion],
      angularVelocity: [...this.angularVelocity],
      rotorRpmPct: (this.rotorOmega / this.omegaNominal) * 100,
      torquePct: this.torquePct,
      thrustN: this.thrustN,
      inducedVelocity: this.inducedVelocity,
      groundEffect: this.groundEffect,
      mainRotorAngle: this.mainRotorAngle,
      tailRotorAngle: this.tailRotorAngle,
      ias: this.ias,
      vsi: this.vsi,
      agl: this.agl,
      onGround: this.onGround,
      engineOn: this.engineOn,
      trimPitch: this.trimPitch,
      trimRoll: this.trimRoll,
      hoverCollectiveEst: this.hoverCollectiveEstimate(this.position[1], this.agl + s.rotorMastHeightM),
    };
  }
}
