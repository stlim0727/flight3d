const RAD = Math.PI / 180;
const MAX_RANGE_M = 500;
const AIRCRAFT = {
  'f6f-hellcat': { vesselId: 'usn-carrier', approachKnots: 135 },
  'sbd3-dauntless': { vesselId: 'usn-carrier', approachKnots: 110 },
  'a6m2-zero': { vesselId: 'ijn-akagi-1942' },
  'd3a1-val': { vesselId: 'ijn-akagi-1942' },
};

export function carrierApproachIndicator(vessels, aircraftId, { position, telemetry, wind, targets, vesselId }) {
  if (!Object.hasOwn(AIRCRAFT, aircraftId) || telemetry.onGround) return null;
  const profile = AIRCRAFT[aircraftId];
  let best = null;
  for (const vessel of vessels) {
    if (vessel.descriptor.id !== profile.vesselId || (vesselId && vessel.id !== vesselId)) continue;
    const deck = vessel.descriptor.flightDeck;
    if (!deck) continue;
    const { lx, lz } = vessel.worldToLocalXZ(position.x, position.z);
    const stern = (deck.offsetZ ?? 0) + deck.lengthM / 2;
    const range = lz - stern;
    const lateral = lx - (deck.offsetX ?? 0);
    const height = position.y - vessel.position.y - deck.heightM;
    const headingError = ((telemetry.headingDeg - vessel.headingDeg + 540) % 360) - 180;
    if (![range, lateral, height, headingError].every(Number.isFinite) || range <= 0 || range > MAX_RANGE_M
      || Math.abs(lateral) > 30 + range * 0.18 || Math.abs(headingError) > 45
      || height < -4 || height > 18 + range * 0.25 || (best && range >= best.range)) continue;
    const japanese = profile.vesselId === 'ijn-akagi-1942';
    const headwind = vessel.worldToLocalXZ(vessel.position.x + (wind?.x ?? 0), vessel.position.z + (wind?.z ?? 0)).lz
      + vessel.speedMps;
    const slope = Math.min(6.5, (japanese ? 5.5 : 4.5) + Math.max(0, headwind) * 0.05);

    if (japanese) {
      // Two athwartship lamp rows in perspective. The teal row is 12 m
      // farther forward and sits below the red row. Their angles coincide on slope.
      const rear = Math.atan2(-height, range);
      const front = Math.atan2(-height - 12 * Math.tan(slope * RAD), range + 12);
      const error = Math.atan2(height, range) / RAD - slope;
      const state = error > 0.7 ? 'high' : error < -0.7 ? 'low' : 'roger';
      best = { kind: 'chakkan', state, range, separation: (front - rear) / RAD };
      continue;
    }
    const zone = deck.arrestorZone;
    const aim = zone ? stern - (zone.minZ + zone.maxZ) / 2 : 35;
    const glideError = Math.atan2(height, range + aim) / RAD - slope;
    const speedError = telemetry.iasKnots - profile.approachKnots;
    const gearDown = telemetry.gearState > 0.95;
    const occupied = targets?.some(target => {
      if (!target.alive || !target.position) return false;
      const surface = vessel.sampleDeckSurface(target.position.x, target.position.z);
      return surface && Math.abs(target.position.y - surface.heightM) < 5;
    });
    let state = 'roger';
    if (occupied || (range <= 100 && (!gearDown || Math.abs(glideError) > 2
      || Math.abs(lateral) > 9 || Math.abs(headingError) > 12 || Math.abs(telemetry.rollDeg) > 12
      || Math.abs(speedError) > 20))) state = 'waveOff';
    else if (Math.abs(lateral) > Math.max(2, range * 0.025)) state = lateral > 0 ? 'left' : 'right';
    else if (glideError > 0.8) state = 'high';
    else if (glideError < -0.8) state = 'low';
    else if (speedError > 8) state = 'fast';
    else if (speedError < -8) state = 'slow';
    else if (range <= 35 && gearDown && Number.isFinite(speedError)) state = 'cut';
    best = { kind: 'lso', state, range };
  }
  return best;
}

export function drawCarrierApproachCue(canvas, cue, seconds) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, 64, 40);
  if (cue.kind === 'chakkan') {
    const separation = cue.state === 'roger' ? 3
      : Math.sign(cue.separation) * Math.min(10, Math.max(4, Math.abs(cue.separation) * 110));
    for (const [color, y, stagger] of [['#ff6262', 20 + separation, 0], ['#60f5d0', 20 - separation, 3]]) {
      ctx.fillStyle = color;
      for (let index = 0; index < 4; index++) {
        ctx.beginPath();
        ctx.arc(13 + index * 12 + stagger, y, 2.7, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
    return;
  }

  const wave = Math.sin(seconds * 9);
  const arms = {
    roger: [[9, 20], [55, 20]], high: [[12, 6], [52, 6]],
    low: [[12, 34], [52, 34]], fast: [[11 + wave * 6, 20], [53 - wave * 6, 20]],
    slow: [[11, 20 + wave * 12], [53, 20 + wave * 12]],
    left: [[9, 20], [33 + wave * 5, 16]], right: [[31 + wave * 5, 16], [55, 20]],
    cut: [[15, 33], [43 - (seconds * 3 % 1) * 22, 15]],
    waveOff: [[38 + wave * 8, 6], [26 - wave * 8, 6]],
  };
  ctx.fillStyle = '#e5e0cd';
  ctx.fillRect(27, 17, 10, 19);
  ctx.beginPath();
  ctx.arc(32, 11, 4, 0, 2 * Math.PI);
  ctx.fill();
  arms[cue.state].forEach(([x, y], index) => {
    ctx.beginPath();
    ctx.moveTo(index === 0 ? 27 : 37, 20);
    ctx.lineTo(x, y);
    ctx.strokeStyle = '#e5e0cd';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#ffd86c';
    ctx.fillRect(x - 3, y - 4, 6, 8);
  });
}
