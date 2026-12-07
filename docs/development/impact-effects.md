# Impact effects

`ExplosionSystem.spawnExplosion(result, worldVelocity)` receives the velocity
before `triggerCrash` damps it. Visual spread follows squared impact speed, with
bounded particle counts; emitted dust and fragments inherit world momentum.

- Water uses ballistic spray and a soft, expanding surface ring at sea level.
  Spray stretches during ascent, falls under gravity, and fades at the surface.
  Water emits no fire, flash light, glowing fragments or persistent black smoke.
  Lasting white water is described under [crash aftermath](#crash-aftermath-1301).
- Terrain uses brown dust; structures use grey dust. Dust slows and settles.
  Solid impacts emit small, non-additive fragments, with a short heat flash and
  limited fire at high speed. No horizontal shockwave floats at building height.
- Air bursts (`type: 'AIR'`) blend fire normally and use a darker, more opaque
  smoke core. Additive fire washes out against a bright sky; normal blending keeps
  a missile kill readable above cloud and haze.
- Reset disposes particle materials/ring geometry and clears lights. Shared
  atlases are retained until system disposal. Particle counts remain bounded.

## Surface contact (#1295)

City-building strikes (coastal city and Neon Metropolis towers, including
oriented boxes) report the contact on the struck surface: `CollisionDetector`
projects the overlapping probe onto the least-penetrated face the aircraft is
moving into, and returns that point with the face's outward `normal`. A level
strike near a roof edge therefore stays on the façade; a descent onto it hits
the roof. Other obstacles still report the probe centre and no normal.

With a `normal`, `spawnExplosion` anchors the solid-impact effects to the surface:

- Emission starts 1.2 m off the surface; sprites are depth-clipped by the wall.
- A contact flare starts 2 m off the surface and swells threefold in 0.22 s,
  from 10 m per unit of impact power (speed / 65 m/s, 0.7–2.2; ≤ 45 m). Sizes
  follow the reference crash model (Rolandjg/fableflight `crash.rs`). It draws
  after the dust it lights (`renderOrder` 1); the struck wall depth-clips it.
  A flash light off the surface with a 40–110 m range fires even below the
  fuel-fire threshold, so a C172 strike flashes.
- Dust spreads across the face and drifts outward; fragments, fire and comets
  are emitted in a cone about the normal. Incoming momentum keeps only its
  component along the surface, so nothing is thrown into the building.
- A wall decal (3–10 m, unlit, with the shared `applyLogDepthOffset` depth bias)
  glows ember-orange for 1 s, cools to soot by 5 s, and fades out between 8 and
  12 s. Soot alone is invisible on the dark Neon façades; the glow is what marks
  the strike there.
- A wall strike at least 6 m above the ground also scorches the street below,
  half a radius out from the wall foot, as in the reference model. Radius is
  12 m × power × (0.35 + 0.65 × the fuel share aboard; half tanks for remote
  crashes and tracks recorded before #1383), and only when the fuel caught (see Crash aftermath,
  Ignition); it spreads from 30 % to full size in 1.2 s and fades out by 30 s.
  Roof strikes and low wall strikes leave only the surface mark. On the unlit
  Neon streets at night the soot scorch is barely visible.
- At most four marks exist; `clear()` removes them. The decal program is linked
  in the startup explosion warmup, so the first mark does not compile a shader.

The replay crash marker stores `point` (cm) and `normal` (1e-3); playback stages
the impact there. Tracks recorded before this keep the aircraft origin.
Local building damage is a follow-up and is not modelled.

These are particle effects, not fluid simulation or structural deformation.
Damage detection and audio remain separate from particle emission. Aircraft
breakup and its camera are described below.

## Survivable glancing contact (#1297)

A building or tree contact no longer always ends the flight. `CollisionDetector`
reports which probe touched which obstacle (`crash.contact`), and
`PhysicsIntegrator.checkObstacleCollisions` hands it to `ObstacleContactState`
(`src/physics/obstacleContact.js`) before deciding on a crash. Calibration
follows Rolandjg/fableflight `plane.rs` (`trees`, `dent`, `crumple_offset`);
the numbers are gameplay values, not crash-test data.

- **Damage zone.** Each probe maps to a `gear.bodyDamage` zone (fin → tail).
  That state already drives the flight model (`computeAeroDamageEffects`:
  lift, drag, roll/yaw asymmetry, aileron/elevator/rudder authority; engine
  contact damage), so handling after a graze changes without new aerodynamics.
- **Rigid façades.** The contact normal comes from the probe sphere against the
  box (`buildingProbeContact`): the closest face point while the probe centre
  is outside, the struck face once inside. An inflated-box corner the sphere
  does not reach is no contact. Damage is the ground-contact scale on the
  closing speed (wing 2 → 8 m/s, as `bodyDamage.js`) plus friction work over
  250 kJ. The impulse at the contact point cancels the closing speed, bounded
  to 3 m/s of CG velocity change, with friction 0.15 against the slip; the
  airframe is pushed out of the box by at most 0.6 m per step.
- **Trees.** The crown is penetrable. A part's first entry into the foliage
  costs `0.14 × (v / 45)²` damage and an impulse against the contact point's
  motion (8 % of the speed for 1100 kg, at most 10 % of the contact point's
  own momentum), so the aircraft slows and yaws toward the struck side. Inside
  0.45 of the crown radius the part meets the trunk and fails. Staying in the
  same crown costs nothing more; a tree is forgotten 1 s after the last overlap.
- **Escalation.** A zone reaching 1, or a probe without a zone, calls the
  existing `triggerCrash` with the original crash result: explosion, breakup,
  camera and audio are unchanged. Direct impacts arrive far past the fatal
  closing speed, so a nose into a tower or a wing into a trunk still crashes.
- **Dents.** A contact crumples the part by `v² · L / (2 a₀)` with `a₀` 12 g for
  wings and tail, 30 g elsewhere (`L` = half-span / 5.5 m), over a radius of
  `(0.35 + 0.04 v) · L` and never deeper than a quarter of it; nearby strikes
  deepen one dent and at most four are kept. Foliage counts 12 % of the
  contact speed. The same displacement moves the collision probes
  (`applyProbeDeformation`) and, once per frame, the drawn model
  (`AirframeDents`, a private copy of each mesh it reaches; flexible struts,
  skinned/instanced/batched meshes are left alone).
- **Looking past a graze.** A resolved contact is skipped for the rest of the
  step and the detector runs again, so a wingtip in foliage cannot hide a trunk,
  terrain or water impact in the same step. Trees report the deepest probe.
- **Cues.** A new contact (not the same scrape continuing from the previous
  substep, on a per-substep clock) shows a toast, knocks by closing speed, adds
  camera trauma and `spawnGrazeContact`: sparks and, above 0.5 m/s closing, a
  small flare and (above 1.5 m/s) a mark on a façade; twigs and a leaf puff in
  a tree. A damage state change snaps. `telemetry.obstacleContact` records the
  last contact.
- **Reset.** `clearCrashState` (preset reset, crash reset) clears dents, tree
  memory, probe offsets and model copies; `gear.resetDamage` clears the zones.

Not modelled: obstacle damage (towers keep no mark beyond the decal, trees stay
standing), shedding part of a wing and flying on, and dents in replays or on
remote aircraft (zones are recorded as before).

Developer scenarios compare the two outcomes with a C172: **Neon tower wingtip
graze** (1.5° into a façade, a scripted pilot banks 15° away for 1.5 s) against
**Neon tower direct impact**, and **Tree crown wingtip graze** (0.6 m into a
crown edge) against **Wing into tree trunk** on the coastal map. Neon has no
trees; the crown cases use the coastal forest.

Measured with the production integrator (`node --test tests/obstacleGraze.test.js`),
C172 at 50 m/s:

| Case | Outcome |
| --- | --- |
| Façade, 1–2° | First strike: 0.9–1.7 m/s closing, wing damage 0.016–0.032; the push on the high wing rolls it away, friction yaws it toward the tower |
| Façade, 1.5°, no pilot | The damaged wing rolls the aircraft back into the tower: crash |
| Façade, 1.5°, scripted pilot | Banks away, 10 s later still flying above 35 m/s |
| Façade, 3–6° (no pilot) | Survives the first strike, then the nose or the failing wing meets the tower within 0.5 s |
| Façade, ≥ 9° or nose-on | Fatal on first contact |
| Crown edge | Wing damage ≈ 0.16, a 14 cm dent, one cue, flight continues |
| Wing or nose into trunk | Crash (TREE) |

In the browser (hardware Chrome, Arc 140V D3D11) both graze scenarios passed
and both direct scenarios crashed on the expected obstacle.

## Collision audio (#1296)

`src/audio/impactSoundState.js` maps the contact data the visuals use to sound
cues; `src/audio/nodes/ImpactSoundEffects.js` synthesizes them in the existing
Web Audio graph (voices after Rolandjg/fableflight `audio.rs`).

- **Scrape.** Every physics substep, `bodyScrapeState` reads the solver's body
  contacts (the slide-dust source) into `telemetry.bodyScrape`. Loudness follows
  the fastest sliding patch and the total patch load; below 0.3 m/s it is silent.
  Ground roughness lowers the metal bands and raises a low grind. The scrape gain
  attacks in 25 ms and releases in 60 ms, so it lasts as long as contact slides
  and stops when the patch separates or comes to rest. It passes through the
  cockpit filter and exterior distance stage like the touchdown sounds.
- **Knock and snap.** A new body contact (`bodyContact`) knocks, scaled by its
  closing speed. Gear (`gearDamage`) and body (`bodyDamage`) state changes snap,
  scaled by the new state. Cues within 0.12 s merge, so legs failing together
  sound as one break.
- **Crash.** `triggerCrash` passes `crashImpactCue(crashResult, impactVelocity)`
  to `playExplosion`: severity is the effect's impact speed over 65 m/s
  (0.15–2). Trees add a splintering crunch, structures a snap and terrain a
  lighter snap over the detonation. Water replaces the detonation with the
  layered water impact. Calls without a cue (remote and replay) are unchanged.
- **Water.** A slap (low thump and torn water), the spray sheet breaking up, and
  a delayed settling hiss with droplet patter. Ditching uses the entry velocity
  (a sink counts 2.5 times its horizontal speed) and still ducks engine and wind.
- Runway touchdown screech/thump, mute, pause and reset are unchanged. A water
  touchdown (`onWater`) no longer plays the tyre screech; the water impact covers
  it. Crash, crash reset, preset changes and aircraft changes release the scrape,
  so a frozen lobby or debrief does not replay the last slide; muted or paused
  cues are not started.

`node --test tests/impactSoundState.test.js` runs the production C172 contact
solver for a wingtip graze, belly slide, hard touchdown and ditching, and checks
the scrape duration, separation and cue calls. `tests/flightAudio.test.js`
covers the audio graph. Listening needs a browser; Node tests do not judge timbre.

## Verification

Run `node --test tests/effectFlipbook.test.js` for water/solid separation,
ballistic settling, speed scaling, lifetimes, budgets and reset sequences, and
`node --test tests/impactContact.test.js` for surface contact, normal-oriented
emission, mark lifetime and warmup coverage.

Start Vite, then use the project browser lease:

```sh
PORT=5188 CRASH_SCREENSHOTS=0 ARTIFACT_DIR=review-artifacts/impact-realism \
  chrome-session --project flight3d node scripts/test-crash-scenarios.js
```

The script checks tower, water, terrain, building, tree, runway excursion and
restart. It also asserts that collision detection and effect emission receive the
same preserved pre-contact velocity, including a body-contact case where the
contact impulse changes the live velocity. It then renders controlled effect scenes at 0.4 and 2.4 seconds, checks
shader diagnostics and captures all three materials. Controlled captures show
particle appearance without the aircraft/HUD occluding them; they do not replace
collision assertions or establish whole-scene camera acceptance. Omit
`CRASH_SCREENSHOTS=0` for the ordinary in-flight captures as well.

See [captured effects](../../review-artifacts/impact-realism/README.md).

## Aircraft breakup and crash camera

`AircraftBreakup` partitions the active exterior's triangles into left/right
outboard regions and four longitudinal center sections. It retains source
materials/UVs, including batched GLBs and the 737's separate procedural landing
gear, and hides the intact aircraft until reset.
Debris inherits pre-contact world velocity plus a bounded outward impulse, then
integrates gravity, drag, rotation and damped terrain contact in the shared 120 Hz
physics steps. Debris begins advancing on the tick after impact, so deterministic
stepping applies only post-impact time without truncating long requests. Paused
physics also holds debris. Water drag and seabed restitution vary with each
piece's immersed height above the current terrain, independently of the collision
label. This lets ship-impact debris sink and water-impact debris reach dry land.
Scenes without a visible ocean supply no water surface.

After the selected airframe finishes loading, `prepareCrashVisuals` partitions its
geometry off-scene and starts `compileAsync` with the current scene lighting.
Initial startup waits for this shader warmup behind the loading overlay; later
model swaps start warmup before the next physics frame. Impact reuses those
buffers, samples current source transforms/materials and visibility (including
stowed/deployed gear), and positions rigid fragments without copying vertices.
C172 flexible struts retain a source-vertex mapping: when suspension deformation
changes their position-buffer version, impact refreshes those small fragments'
positions/normals and bounds in place. Their buffers are still reused, and rigid
airframe/wheel geometry is not refreshed.
Reset retains the prepared buffers for another crash. Selecting another aircraft
or changing between loaded/procedural geometry disposes the previous cache;
`disposePrepared()` releases it explicitly. Source materials/textures stay shared.
The cache retains one selected aircraft's expanded geometry, trading memory and
preparation time for a shorter impact task. Direct callers without preparation
still build synchronously as a fallback.

The camera cuts immediately outside, fits the debris bounds (including portrait
aspect ratios), follows its center and prevents view switches until crash reset.
Reset restores the previous view, user/automatic camera selection state and the
intact aircraft. Deterministic steps snap the camera to the final debris bounds.
Node verification is `node --test tests/aircraftBreakup.test.js tests/crashPreparation.test.js tests/f16.test.js tests/physicsTiming.test.js`;
`test:crash` checks the exterior view, complete loaded geometry including gear,
camera reset, and equal debris/camera state for one 10-second request versus ten
1-second requests. It captures `aircraft_breakup_exterior.png`.

## Crash response and realism rollout

1. **Prepare breakup before impact (this change).** Reuse partitioned geometry
   and start debris material shader compilation before collision. Preserve current
   gear poses, material changes, reset behavior and camera framing. Browser checks
   verify buffer identity across impact and report setup time for all three aircraft.
2. **Remove remaining first-frame GPU/effect stalls.** Measure actual collision to
   first presented crash frame, separately from CPU setup. Warm shadow variants,
   upload debris buffers/textures and prepare bounded particle pools off-screen.
   Cover first/repeated crashes, aircraft/quality changes and slower devices. A
   breakup-only render measurement does not include particle/audio/debrief work;
   `compileAsync` alone does not guarantee a stall-free first frame.
   The explosion path now keeps one flash light visible at zero intensity and
   links its flipbook, spark and shockwave materials during the existing startup
   shader gate; a cold bandit detonation no longer invalidates the scene program
   cache. Airport local lights still toggle with altitude, and a crash that brings
   an unloaded cockpit or a new airport view into frame can still compile that
   view; those are separate from the explosion path.
3. **Improve fracture surfaces.** Replace open regional cuts with authored or
   prepared closed fracture meshes, exposed internal surfaces and damaged materials.
   Keep the mesh/draw-call budget bounded and review close-range screenshots.
4. **Improve impact-dependent motion and effects.** Derive fragment impulses/spin
   from contact position, surface normal, incoming momentum and angular velocity.
   Improve ground sliding/settling, directional dust/spray, and severity/fuel-based
   fire. Verify low/high-energy terrain, runway, structure and water impacts over
   time, alongside camera and reset sequences.

The three-second crash-to-debrief timer is separate from impact rendering. This
rollout does not shorten that viewing interval or claim the observed end-to-end
delay is fully resolved by step 1.

This is a bounded visual breakup approximation, not a structural solver: region
boundaries have open cut faces, and debris uses approximate terrain contact radii.
It does not simulate collisions between fragments or with buildings after impact.

## Crash aftermath (#1301)

`CrashAftermath` (`src/effects/CrashAftermath.js`) keeps what a local crash
leaves in the scene after the burst. Phase 1 (#1380) covers white water and
skid trails, phase 2 (#1381) secondary debris contacts and snow, phase 3
(#1382) fuel ignition, phase 4 (#1383) its lifecycle on reset, in replays and
for remote aircraft.
Calibration follows Rolandjg/fableflight `crash.rs` (`Foam`, `piece_splash`,
`crash_ignition_chance`).

- **Clock and seed.** `triggerCrash` starts it at the impact; `stepPhysics`
  advances it right after the debris, on the same post-impact fixed steps, and
  it samples each piece once per step. A seeded generator (impact point and
  simulation time) replaces `Math.random`, so one 10 s deterministic request
  leaves the same marks as ten 1 s requests, and paused physics holds them.
  The same seed draws the ignition and the spin of detached parts (separate
  streams), and `crashResult.seed` keeps it. `stageCrashScene`
  (`src/core/crashScene.js`) stages burst, breakup and aftermath from a crash
  record; `advanceCrashScene` (`physicsTiming.js`) is one fixed step of the
  debris and aftermath.
- **Surface.** The impact is classed water, runway (`isOnRunway` of the
  current airport), snow, terrain (trees included) or structure; an air burst
  leaves nothing. Each trail segment and each secondary contact is classed
  again under it.
- **Snow.** Ground is snow where the terrain's `getSnowCover(x, z)` is at
  least 0.5. The coastal `Terrain` returns the high-quality material's
  normalized snow weight (elevation 340–420 m, normal y 0.40–0.65, none on the
  airport mesa), and none at the low and ultra-low terrain quality, whose
  materials draw that ground as rock; the generated valley returns its vertex snow band (320–620 m
  above the floor, less on cliffs); `UnifiedWorld` forwards the surface under
  the point. Streamed open-world terrain has no snow query yet (its snow layer
  needs the satellite colour), so it reads as terrain. A crash into snow tints
  the impact dust plume white (`spawnExplosion` option `snow`).
- **White water.** A ditching lays two patches: (5 + 3.5 p)·s m where it went
  in (150 s) and (4 + 2 p)·s m ahead along the slide (110 s), with p the
  impact power (speed / 65 m/s, 0.7–2.2) and s the aircraft size next to a
  light single (debris radius / 10 m, 1–3). Each piece entering the sea adds
  a patch of 1.3 × its size plus a quarter of its sink rate (50 s + 3 s per
  m/s, ≤ 110 s); wreckage still driving through the water leaves a patch every
  4 m + its size. Patches fade in over 0.25 s, spread toward 1 + growth times
  their radius with a 10 s time constant, and fade as 0.7 (1 − age/life)^0.8.
  The foam texture is lace, so overlapping patches still show the sea.
  A local or replayed crash therefore no longer uses the fixed 30 s foam
  emitter; remote crashes still do (`spawnExplosion` option `persistentFoam`).
- **Skid trails.** A piece whose contact sphere is on the ground and moving
  faster than 1.5 m/s horizontally lays a segment every 4 m + its size, 0.8 ×
  its size wide (0.5–6 m): a dark earth gouge on terrain, soot-black streaks
  on a runway, a pale blue-grey furrow of packed snow on snow. A hop longer than three spacings starts a new trail instead of a
  furrow through the air. Corners are draped on the terrain; segments last
  180 s and fade over the last 30 s.
- **Secondary contacts.** `AircraftBreakup.integratePieces` reports a piece
  striking the ground, or entering the sea, at 2 m/s or more of closing speed
  (along the ground normal, or downward into the sea, as the step starts), so
  wreckage sliding down a slope is not a strike. A piece reports at most once per 0.3 s,
  and not in the first 0.3 s, which the explosion already covers;
  `firstContact` is unchanged. The breakup queues at most 32 contacts for its
  consumer; `stepPhysics` hands them to the aftermath, which classes the
  surface and keeps at most 48 cues per crash, and `presentDebrisContacts`
  shows each: a small splash on water, else a low puff (earth dust, grey
  runway grit or white snow mist) with a few clods, metal fragments or snow
  clumps carrying part of the piece's motion. The hardest contact of the step
  plays the body-contact knock (`bodyContactKnockSeverity` of the closing
  speed), or a small water slap, on the exterior bus; unlike the in-flight
  knock it plays after the crash, coalesced to one per 0.12 s, and not while
  muted or paused. These ejecta are transient particles; the contact record
  itself is deterministic.
- **Ignition.** `triggerCrash` decides once whether the fuel catches
  (`src/effects/crashIgnition.js`) and records `crashResult.fuel` (the share
  of tank capacity aboard, `engines.fuelKg / engines.fuelCapacityKg`) and
  `crashResult.ignited`. The chance is fableflight's: none at or below 2 %
  fuel; 0.95 × fuel with a tank already burning (the player's localized
  combat damage `burning`, the nearest thing to fableflight's ruptured wing
  tank; there is no per-tank damage); otherwise smoothstep((½v² − 250) /
  1750) × fuel × (0.45 + 0.55 × steep), with steep the downward share of the
  impact velocity. A ditching never burns; a building or tower strike always
  does while fuel is above 2 %. The draw comes from its own stream of the
  aftermath seed (impact point and simulation time), so the same crash always
  ends the same way and the foam and trail draws are unchanged. Not ignited:
  no fireball, fire flash, comet debris, detonation sound, street scorch or
  smoke column, only the brief dust plume and fragments. Ignited: the
  fireball (at least half heat, even at low speed), then a wreck fire for
  70 s (85 s with a wingspan over 11 m) that follows the fuselage while it
  slides: flames every 0.12 s and a dark smoke column, sized for a heavy as
  fableflight's (span / 5.5)^0.75 next to an 11 m span (at most 2.5×), dying down over
  the last 20 s, within the existing fireball (60) and smoke (120) budgets.
  The street scorch below a wall strike scales with 0.35 + 0.65 × fuel instead
  of assumed half tanks. Air bursts, remote crashes and tracks recorded before
  #1383 pass no outcome and keep the speed-driven burst and the 30 s smoke.
- **Rendering and budget.** Foam and trails are two unlit, vertex-faded quad
  batches (one draw call each, at most 24 patches and 64 segments, the oldest
  giving way), with the shared `applyLogDepthOffset` bias. The startup
  explosion warmup links the program.
- **Reset (#1383).** A local reset (`clearCrashState`, which every preset
  spawn, crash restart and lobby backdrop goes through) clears the whole crash
  scene at once: no patches, segments, piece memory or contact cues, no
  breakup pieces or cloned wreckage, and no burst particles, marks, smoke,
  fire or foam emitters (`ExplosionSystem.clear({ keepRemote: true })`,
  `AircraftBreakup.clear()`); nothing advances until the next crash. Only
  remote aircraft keep their wreck for 30 s through a respawn: `RemoteAircraft`
  tags its burst (`spawnExplosion` option `remote`), which the local reset
  keeps, and clears its own breakup with `persist`.
- **Replay (#1383).** The crash marker also stores `seed`, `fuel`, `ignited`,
  the unrounded impact `velocity` and the `wreckPose` (position and
  quaternion) the airframe broke up at. Playback stages the scene from them
  with `stageCrashScene` and steps it with `advanceCrashScene` on the fixed
  physics step from frame time, so the debris, foam, trails, contacts and fire
  match the live crash after as long, whatever the frame rate; a seek back
  clears it and a seek forward rebuilds it. Contact dust and splashes show;
  their knocks stay silent. Markers without these fields use the track's last
  pose and velocity, a seed from the marker's point and time, and the legacy
  30 s smoke. Room replays carry the local pilot's `ignited` and `fuel` in the
  timeline crash state and keep their 30 s effect lifetime.

`node --test tests/crashAftermath.test.js` checks surface classes, foam and
trails still visible at 20 s, split-request determinism (contacts included),
caps, reset, the local/remote foam hand-off, the warmup program, contact rate
limits, water contacts, snow cover on coastal and valley terrain, snow mist
and furrows, cue presentation and debris audio. `tests/crashIgnition.test.js`
checks the ignition table (the reference tests included), fixed-seed
outcomes, unignited and burning wrecks, the legacy 30 s smoke, the
fuel-scaled scorch and the `triggerCrash` record. `tests/crashLifecycle.test.js`
checks that a local reset leaves no crash objects while a remote wreck smokes
on, that a replay staged from the recorded marker matches the live scene at an
uneven frame rate, that a scrub back and forward rebuilds it, ignited and
unignited replays, and legacy markers.
