const RAD = Math.PI / 180;

export function carrierApproachSlope(baseDeg, headwindMps) {
  return Math.min(6.5, Math.max(4.5, baseDeg + Math.max(0, headwindMps) * 0.05));
}

export function arrestingWires(deck) {
  const zone = deck.arrestorZone;
  const count = zone?.wireCount ?? 0;
  return Array.from({ length: count }, (_, index) =>
    zone.maxZ - index * (zone.maxZ - zone.minZ) / (count - 1));
}

export function crossedArrestingWire(deck, previous, current) {
  if (!previous || current.z >= previous.z || current.y > 0.35) return null;
  const center = deck.offsetX ?? 0;
  for (const wire of arrestingWires(deck)) {
    if (previous.z < wire || current.z > wire) continue;
    const fraction = (previous.z - wire) / (previous.z - current.z);
    const x = previous.x + (current.x - previous.x) * fraction;
    const y = previous.y + (current.y - previous.y) * fraction;
    if (Math.abs(x - center) <= deck.widthM * 0.42 && y >= -0.65 && y <= 0.35) return wire;
  }
  return null;
}

export function landingSignal({ range, lateral, glideError, speedError, headingError, roll, gearDown, occupied }) {
  if (occupied || (range < 100 && (!gearDown || Math.abs(headingError) > 12
    || Math.abs(lateral) > 9 || Math.abs(glideError) > 2 || Math.abs(roll) > 12
    || Math.abs(speedError) > 20))) return 'wave-off';
  if (Math.abs(lateral) > Math.max(2, range * 0.025)) return lateral > 0 ? 'left' : 'right';
  if (glideError > 0.8) return 'high';
  if (glideError < -0.8) return 'low';
  if (speedError > 8) return 'fast';
  if (speedError < -8) return 'slow';
  return range <= 35 && gearDown ? 'cut' : 'roger';
}

export function signalArms(signal, time) {
  const motion = Math.sin(time * 9);
  switch (signal) {
    case 'high': return [[-0.44, 0.49, 0], [0.44, 0.49, 0]];
    case 'low': return [[-0.44, -0.49, 0], [0.44, -0.49, 0]];
    case 'fast': return [[-0.43, 0, motion * 0.48], [0.43, 0, motion * 0.48]];
    case 'slow': return [[-0.47, motion * 0.43, 0], [0.47, motion * 0.43, 0]];
    case 'left': return [[-0.65, 0, 0], [-0.08 + motion * 0.14, 0.13, 0.26]];
    case 'right': return [[0.08 + motion * 0.14, 0.13, 0.26], [0.65, 0, 0]];
    case 'cut': return [[-0.45, -0.35, 0], [0.2 - (time * 3 % 1) * 0.49, 0.15, 0.22]];
    case 'wave-off': return [[0.18 + motion * 0.30, 0.53, 0.12], [-0.18 - motion * 0.30, 0.53, 0]];
    default: return [[-0.65, 0, 0], [0.65, 0, 0]];
  }
}

export function guideCarrierApproach(vessel, position, wind, telemetry, profile, occupied) {
  const deck = vessel.descriptor.flightDeck;
  const bow = vessel.worldToLocalXZ(vessel.position.x + (wind?.x ?? 0), vessel.position.z + (wind?.z ?? 0));
  const slope = carrierApproachSlope(deck.landingGuidance.glideSlopeDeg, bow.lz + vessel.speedMps);
  const { lx, lz } = vessel.worldToLocalXZ(position.x, position.z);
  const range = lz - ((deck.offsetZ ?? 0) + deck.lengthM / 2);
  const lateral = lx - (deck.offsetX ?? 0);
  const height = position.y - vessel.position.y - deck.heightM;
  if (range < -8 || range > 500 || Math.abs(lateral) > 70 + range * 0.25
    || height < -4 || height > 40 + range * 0.35 || telemetry.onGround) return { slope, range };
  const aim = range + 35;
  const glideError = Math.atan2(height, aim) / RAD - slope;
  const headingError = ((telemetry.headingDeg - vessel.headingDeg + 540) % 360) - 180;
  return {
    range,
    slope,
    signal: landingSignal({
      range, lateral, glideError, speedError: telemetry.iasKnots - profile.approachKnots,
      headingError, roll: telemetry.rollDeg, gearDown: telemetry.gearState > 0.95, occupied,
    }),
  };
}
