# Impact effects

`ExplosionSystem.spawnExplosion(result, worldVelocity)` receives the velocity
before `triggerCrash` damps it. Visual spread follows squared impact speed, with
bounded particle counts; emitted dust and fragments inherit world momentum.

- Water uses ballistic spray and a soft, expanding surface ring at sea level.
  Spray stretches during ascent, falls under gravity, and fades at the surface.
  Water emits no fire, flash light, glowing fragments or persistent black smoke.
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
  12 m × power × the fuel share (half tanks assumed: fuel state is not known
  here); it spreads from 30 % to full size in 1.2 s and fades out by 30 s.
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
