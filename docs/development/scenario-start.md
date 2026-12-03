# Fresh scenario starts

A new flight must not integrate the outgoing flight's pose before the new
scenario installs its position, terrain and aircraft. `FlightStartCoordinator` owns
`startingFlight` across `spawnFlight()`, including the first lazy import of
`PilotArenaPanel`. `applyPendingScene()` delegates a rebuild transaction that
keeps its hold through scene preparation, spawning, the final loading-card paint
and cleanup. Ordinary preset spawning still runs inside the initial click task. `stepPhysics()` rejects pending-start ticks.

The scene-swap-only hold from #487 did not cover a lazy mission import after
`startFlight()` entered FLIGHT. Clearing damage after that import cannot undo
an explosion sound already played during the gap (#524).

Damage cleanup must also target the selected airframe. Aircraft instances are
cached: a clean global `isCrashed` does not prove every cached aircraft is clean.
Ordinary presets clear crash visuals/effects unconditionally; slalom preparation
selects the F16 before clearing them. A new slalom mission selects HUD through
`CameraSystem.MODES.HUD`, cancelling the lobby's AUTO/temporary belly view.

## Regression checks

- `tests/mainMenuFlow.test.js`: delayed spawn, rejected duplicate start, failed
  load returning to a frozen lobby without offering resume of the stale pose.
- `tests/presetReset.test.js`: cached damage, separation, virtual inputs and
  accumulator reset across runway/approach/cruise for B738, C172 and F16.
- `tests/slalomAdapter.test.js`: crashed retry and a damaged cached F16 selected
  after another aircraft; checks the production CameraSystem's HUD mode.
- `node scripts/verify-scenario-start.mjs`: hardware Chrome preflight, a 1500 ms
  network delay during the first arena import with a deliberately invalid
  outgoing pose, no collision/explosion, HUD start, real crash/retry, and cached
  F16 return after C172. Reports and screenshots go to `.tmp/scenario-start/`.
  Follow [GPU setup](browser-gpu.md); this script defaults to the user-owned
  hardware Chrome wrapper and requires Vulkan. The explosion counter checks
  sound dispatch, not subjective listening quality.

For the broader ownership inventory, confirmed lifecycle fixes and staged SOLID
refactoring recommendations, see [state lifecycle review](state-lifecycle-review.md).

The coordinator is directly importable without browser startup. Its narrow ports
separate lifecycle policy from `FlightStartLoadingView` presentation and the
`simulatorFlightStart` composition adapter. The `busy` guard covers both direct
starts and rebuilds; competing entry points cannot release the active hold.

Scenario installation is delegated to `ScenarioStartCoordinator`, with simulator
services wired in `simulatorScenarioStart`. The launched selection is captured
before asynchronous mission preparation and committed only after it succeeds.
`startValleyMission` invokes `PilotMissionStartController` directly: the mission
panel is a form adapter, not an execution API accessed via synthetic clicks.
Preparation rejection/cancellation propagates to the outer start transaction.
Ordinary presets, demos and mission adapters each own their own fresh recording;
commitment must not reset the prepared mission seed. Failed coordinated starts
stop recording and discard old crash/debrief presentation state.


## Loading presentation

`StartupProgressView` shares the startup card between initial boot and coordinated scene
changes. The primary bar counts milestones, not estimated download percentages. Details
show the active operation and total/current-task elapsed time. The expandable history
retains at most 40 completed/active operations with durations and its own scroll region;
new entries follow the bottom only while the user is already there. The eight-second
notice says the task is taking time, without diagnosing a hang or inventing progress.
History and the 500 ms display timer reset for a new scene change and stop on completion
or failure. Failures expand history to keep the interrupted operation visible. Labels
are localized in Korean and English; URLs, raw console messages and stack traces do not
appear in this user-facing history. Synchronous work can still pause the elapsed display;
recorded durations catch up after the browser can update again.

After `npm run build`, run the browser check with hardware GPU access:

```sh
GPU_ANGLE=vulkan CHROME_PATH=/home/stlim/.local/bin/chrome-headless node scripts/verify-loading-progress.mjs
```

It holds an actual boot await boundary to exercise the long-wait notice, keyboard disclosure,
mobile/landscape layout and scrollable history, then releases boot and changes scenery to
check reset/completion. Test telemetry is disabled. Reports and screenshots are saved in
`.cache/loading-progress/`.

## Active scenario lifecycle

`ScenarioSession` owns the active built-in demo or add-on scenario. A driver
implements synchronous start and stop hooks and receives updates at its
declared phase. Cinematic flight control runs before physics. Add-on objectives
run after combat, including updates supplied by the carrier mission. A new
scenario releases the previous driver before installing its own resources.
Airport-loading callbacks check the identity of the demo start that requested
the load before continuing.

Built-in demo implementations and opening stages are registered in
`src/director/scenarios/bundledDemoDefinitions.js`. The definitions also
declare optional departure voice prompts and handoff behavior. Lobby choices
and their display text come from `src/director/demoProfiles.js`.

### QuickJS demo guidance

During the Neon 737 lineup, the demo submits the gear-contact flag and
indicated airspeed to a bundled QuickJS guest. The guest can propose a climb
airspeed of 150–200 knots and a climb rate of 5–15 m/s. Flight3d validates
both values and locks the accepted pair when takeoff begins. Existing control
laws generate the actual pilot inputs. An invalid, unavailable, or unfinished
guest leaves the baseline targets in effect and does not pause physics.

## Pack-supplied content

A carrier recovery scenario can pin its default `pilotProgram` in the
manifest. The approved QuickJS program receives the pilot briefing and the
normal carrier observations. It can propose the five flight control axes.
Flight3d validates those commands and owns physics and judging. A historical
scenario without a program continues to use the bundled generic carrier pilot.
The scenario's pilot profile ID becomes its calibration identifier.

Exclusive catalogs can publish a `pickerNotice` and configure
`hud.flightOverlay` and `hud.engineReadout` independently. Older catalogs retain
their preset defaults. The trusted approval source remains host configuration.

The current Midway encounter uses profiles in its manifest. The compatibility
content module contains just the two profiles used by archived Midway releases.
Switch to the current pack catalog to use the data supplied by the pack.
An archived manifest remains deterministic when opened through its original pin.

The eastbound runway departure driver reads route dimensions, stage timing,
camera choices, localized keys, and climb targets from bundled Neon content.
