# Addon starter and picker

Follow-up to PR #1046 / Discussion #1045. The addon contract, catalog validator,
set linter and share-profile helpers are already in `src/addons/`. This patch
adds the developer quick-start tooling and the in-app user picker.

## Developer quick start

```sh
node scripts/addon-dev.mjs init region --publisher demo --name my-pack --core 1.8.0 --out my-addon
cd my-addon
node /path/to/flight3d/scripts/addon-contract.mjs validate addon.json --core 1.8.0
node /path/to/flight3d/scripts/addon-contract.mjs verify-runtime addon.json --core 1.8.0 --addon-dir .
node /path/to/flight3d/scripts/addon-contract.mjs lint-set addon.json --core 1.8.0
node /path/to/flight3d/scripts/addon-dev.mjs catalog addon.json <owner>/<repo>
```

`init` writes:

- `addon.json` — a kind-specific v1 manifest with valid identifiers and ranges;
- `catalog.json` — a single exact-version pin;
- `.github/workflows/validate-addon.yml` — runs both `validate` and `verify-runtime` in CI;
- `README.md` — the remaining publisher steps.

## Official Base Addon Repository & PR Workflow

Official addons live in [`stlim0727/flight3d-addons`](https://github.com/stlim0727/flight3d-addons), keeping Flight3d itself strictly addon-agnostic:

1. **Fork & develop**: Fork `stlim0727/flight3d-addons` and add your addon directory under `addons/<publisher>/<type>/<name>/addon.json` along with local assets.
2. **Open a Pull Request**: On PR creation/update, CI checks out `stlim0727/flight3d` and runs:
   - Schema validation (`validateAddonManifest` + deep `aircraft.physics` checks)
   - Set lint (`lintAddonSet`)
   - Headless runtime verification (`verifyAddonRuntime`: strict canonical `bodySupportPoints`, `B738 -> addon` switch, `runway`/`cruise`/`approach` simulation, forced ground/water contact, `airportSpawnPlan`, SHA-256 + byte budget, and GLB mesh/node checks)
3. **Preview verified PRs before merge**: Successful CI publishes `previews/pr-<N>.json` (`ciPassed: true`, `headSha`, SHA-pinned catalog). Users can test any PR safely in Flight3d via **로비 → 옵션 → 애드온 관리 → PR 번호 (`#N`)** or directly with `?addonPr=<N>`. Unverified or failed PRs are rejected before loading.
4. **Merge & default loading**: Merging a PR rebuilds `catalog.json` on `gh-pages` (`https://stlim0727.github.io/flight3d-addons/catalog.json`), which Flight3d loads fail-open by default at startup and as the default catalog in the Addon Manager.

Replace placeholder URLs (`packs.example`) and SHA-256 values before publishing.
`catalog` computes the manifest SHA-256 from the file and accepts either a full
HTTP(S) base URL or `owner/repo` shorthand for a GitHub repository. For the shorthand
it writes `https://raw.githubusercontent.com/<owner>/<repo>/main/addon.json`.
Binary asset checksums still need to be calculated by the publisher.

## User addon selection

The lobby **Options** tab contains an addon picker. Enter a catalog URL or
`<owner>/<repo>` for a GitHub-hosted addon, load it, filter by name or type, and
select compatible addons, then click
**선택 추가** to save the selected addons in local storage. The manager lists
saved pins under **적용된 애드온**; use **이 애드온만 제거** for one pin or
**저장된 애드온 모두 제거** to clear all of them. Saved pins are restored when the
catalog is loaded again and are applied by `resolveAddonSearch()` whenever the
game opens without addon URL parameters, so the ordinary default URL loads them.
An invalid or unreachable saved profile is skipped so the simulator can still
start; explicit URL parameters always override the saved profile and still fail
closed. **선택 공유 링크 만들기** produces a share URL that carries pinned addon
versions and checksums through `profileShareParams()`; click the generated URL
or use **링크 복사**.

Catalog entries with invalid IDs, versions, URLs or checksums are rejected by
`validateCatalog()`. Entries marked `compatible: false` are displayed but cannot
be selected.

## Tests

```sh
node --test tests/addonTooling.test.js
```

## Scenario script entities

A Tier-0 entry in `scenario.scripts` can declare `entityAssets`, an array of up
to eight `{ id, url, sha256 }` records. Give that script `entities.spawn`,
`entities.setPose`, and `entities.despawn` for the operations it needs.
The URL must use HTTPS and the SHA-256 digest must cover the original GLB bytes.

The script's `step()` can return up to eight operations in `entities`. For example:

```js
if (handle.spawnRequested) return null;
handle.spawnRequested = true;
return {
  entities: [
    { op: 'spawn', id: 'buoy', assetId: 'marker', pose: { x: 0, y: 2, z: -50 } },
    { op: 'setPose', id: 'buoy', pose: { x: 6, y: 2, z: -50, headingDeg: 90 }, lerpSec: 1 },
  ],
};
```

Coordinates are local world meters. Heading is in degrees and defaults to zero.
`lerpSec` defaults to zero for an immediate move and accepts durations up to five
simulation seconds. A pose applies while a model is loading, so the model appears
at its current position when ready. Send `{ op: 'despawn', id: 'buoy' }` to remove
it or cancel its load. Entity IDs belong to the script that spawned them.

Use self-contained, static GLB 2.0 triangle meshes, with embedded PNG textures
if needed. Each model can use up to 4 MiB, 25,000 triangles, 32 primitives, and
1,048,576 total texture pixels. The scenario allows eight live entities, four
pending loads, and 64 accepted spawn requests. Duplicate spawns and requests
over those limits are ignored. Models are visual only and are removed when
their script is disabled or the scenario ends.

## Scenario script visual and audio cues

Grant `fx.emit` to accept up to eight `fx` entries per `step()` and
`audio.playSound` to accept up to four `sounds` entries.

```js
return {
  fx: [
    { kind: 'puff', position: { x: 0, y: 4, z: -50 }, sizeM: 2, color: '#dce6eb', lifetimeSec: 1.5 },
    { kind: 'beam', position: { x: 0, y: 8, z: -50 }, end: { x: 40, y: 12, z: -80 } },
    { kind: 'decal', position: { x: 0, y: 0, z: -50 }, sizeM: 3 },
  ],
  sounds: [{ preset: 'hiss', position: { x: 0, y: 4, z: -50 }, volume: 0.7, pitch: 1 }],
};
```

Positions are in local world meters. Puffs expand and fade, beams connect two
points, and decals draw horizontal rings at the supplied elevation. `sizeM` sets
the radius (0.05–100 m), `lifetimeSec` accepts 0.05–10 simulation seconds, and
beams can span 0.05–1,000 m. The defaults are 1 m, 1 second, and white.
Each scenario can display 48 puffs, 16 beams, and 16 decals at once.

Audio uses the built-in `chime`, `hiss`, and `rumble` presets. Volume (0–1) and
pitch (0.5–2) both default to 1. Sounds follow the camera in stereo and roll off
with distance. The flight mixer controls mute and master volume. The host
allows eight concurrent voices and refills its launch budget at 12 voices per
simulation second. Over-budget cues are dropped. Cues are cleared on script
disable or scenario exit. These commands run during live scenarios.

## Spectator viewpoints

A scenario with `spectator: true` can add up to eight `spectatorViews`.
Each entry has a display `label` and one of these sources.

- `{ kind: 'script-entity', label, scriptId, entityId }` follows the named
  visual entity in the owning script's namespace. It is available while the
  entity exists, including when the script replaces its model in one step.
- `{ kind: 'vessel', label, vesselId, offset: [x, y, z], pitchDeg: -8 }`
  places a fixed camera on the named vessel. The offset is in metres from the
  vessel origin, with positive X to starboard, positive Y up, and negative Z
  toward the bow. The camera faces the vessel heading. Pitch is optional.

The built-in **Next view** action cycles through live aircraft and available
viewpoints. **Take control** is available on flyable aircraft.

## Node integration API

External addon tooling must import the supported package subpaths instead of
reaching into `src/` or `tests/`:

- `flight3d/addon-contract` resolves catalogs and profiles and binds aircraft,
  scenario, and vessel descriptors.
- `flight3d/addon-runtime` loads pinned guest source, QuickJS behaviors,
  formation pilot programs, scenario scripts, and scenario entity models.
- `flight3d/headless-addon` provides aircraft registration, combat and vessel
  construction, scenario encounters, mission runners, and headless simulation.
- `flight3d/addon-testing` provides the Node worker adapter and the small UI,
  localization, and pack-registry surface used by addon integration tests.

These entry points expose the addon API version `1.8.0`; the npm package version
is independent. `addon-testing` is Node-only and must not be imported by the
browser runtime.
