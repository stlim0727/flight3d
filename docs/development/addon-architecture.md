# Unified Addon & Extension Architecture (RFC)

> **Status:** Active baseline (reconciles `src/addons/` API `1.8.0` with remaining core switchboards)
>
> **Related docs:** [addon-contract-poc.md](addon-contract-poc.md), [addon-tooling.md](addon-tooling.md), [physics-modeling-principles.md](physics-modeling-principles.md)

## 1. Purpose

`flight3d` already ships a mature external addon subsystem under `src/addons/`
(`ADDON_API_VERSION = '1.8.0'`, SHA-256 pinned manifests for `region`, `aircraft`,
`scenario`, and `vessel`, `packRegistry.js`, `lintAddonSet.js`, `flightUiControllerProtocol.js`,
and a worker-based behavior runtime under `src/addons/runtime/`).

However, built-in components still use scattered hardcoded switchboards:

- `src/main.js` constructs built-in aircraft via a positional ternary (`F16` / `MD500` / `C172` / `Boeing737`) and checks raw IDs (`currentAircraftId === 'F16'`, `aircraftId === 'MD500'`).
- `src/config/scenarioRegistry.js` (`SPAWN_SCENARIOS`) and `src/dev/scenarios/index.js` (`DEV_SCENARIOS`) use two separate descriptor shapes.
- `src/multiplayer/compatibility.js` checks `PROTOCOL_VERSION` and `FLIGHT_REVISION` without optional `addonApi` / `worldHash` verification for simulation-affecting packages.
- UI panels and input actions are wired directly inside `src/ui/SimulatorHudAndBindings.js` rather than through shared command and UI slot registries.

This RFC defines the **single, unified extension contract** so built-in components
and runtime-loaded addon packs follow the exact same patterns.

---

## 2. Core Principles

1. **Same API for Built-in and Addon Components**
   Core aircraft, scenarios, worlds, and UI panels register through the same
   typed registries as external packs. Adding a new component should be an
   isolated module registration, not an edit to central `if/else` chains.
2. **Tier 1 (Data-Driven First) → Tier 2 (Sandboxed Behavior)**
   - **Tier 1 (default):** Declarative, JSON-serializable manifests validated by
     strict plain-data rules (aircraft physics/assets, scenario definitions,
     world bounds/runways/palettes, declarative UI panels and commands).
   - **Tier 2 (opt-in):** Behavioral code runs inside isolated runtimes
     (`src/addons/runtime/` workers with bounded plain-data envelopes, no direct
     `sim.*` or Three.js mutation).
3. **Deterministic & Content-Addressed**
   - Registry iteration order is always canonical (sorted by `id`).
   - Simulation-affecting packages (`aircraft`, `scenario`, `region`, `vessel`)
     contribute to a deterministic `worldHash` used in multiplayer compatibility
     checks. Cosmetic/UI-only extensions are excluded from `worldHash`.
   - Physics inner loops (`FlightPhysicsCore`, `Aerodynamics`, `LandingGear`)
     remain flat, typed, and allocation-free. Plugins configure specs and plug
     in *around* the 120 Hz loop, never via dynamic per-substep dispatch.
4. **Capability Queries Over ID Checks**
   Systems query capabilities (`hasCapability(id, 'missiles')`,
   `hasCapability(id, 'rotorcraft')`) instead of comparing aircraft or region
   IDs against hardcoded string literals.
5. **Symmetric Lifecycle & Failure Isolation**
   Providers expose explicit `mount` / `dispose` hooks and commands execute
   through a fault-isolated bus so an addon error cannot crash the sim loop.

---

## 3. Architecture Overview

```mermaid
flowchart TB
  subgraph Kernel["Simulator Host Kernel (src/core/)"]
    Ext["ExtensionRegistry\n(canonical sorted registries)"]
    Cmd["CommandBus\n(named commands, fault isolation)"]
    Slot["UiSlotRegistry\n(lanes, priority, essential, when())"]
    World["WorldProvider contract\n(mount/dispose + spatial queries)"]
    MP["Multiplayer Compatibility\n(flight + addonApi + worldHash)"]
  end

  subgraph Builtins["Built-in Components"]
    B_AC["B738, C172, F16, MD500"]
    B_SC["SPAWN_SCENARIOS + DEV_SCENARIOS"]
    B_WD["coastal, lukla, incheon, neon, valley, ..."]
  end

  subgraph Addons["External Addons (src/addons/)"]
    A_T1["Tier-1 Data Packs\n(region, aircraft, scenario, vessel)"]
    A_T2["Tier-2 Sandboxed Runtime\n(addonBehavior.worker.js + protocol)"]
  end

  Builtins --> Ext
  A_T1 --> Ext
  A_T2 --> Cmd
  Ext --> World
  Ext --> MP
  Cmd --> Slot
```

---

## 4. Module Contracts & Phased Migration

| Phase | Module | Responsibility |
| --- | --- | --- |
| **Phase 0** | `docs/development/addon-architecture.md` | This RFC and architectural contract |
| **Phase 1** | `src/core/ExtensionRegistry.js` | Deterministic registries for `aircraft`, `scenarios`, `worlds`, `uiSlots`, `commands`, with capability helpers |
| **Phase 1** | `src/core/aircraftFactoryRegistry.js` + `src/main.js` | Replace hardcoded aircraft ternary and raw ID checks with registered factory + capability descriptors |
| **Phase 2** | `src/core/unifiedScenarios.js` | Normalized descriptor view unifying `SPAWN_SCENARIOS`, `DEV_SCENARIOS`, and addon scenarios |
| **Phase 3** | `src/core/WorldProvider.js` | Interface validation and adapter factory for terrain/water/runway/spawn providers + optional `windField`, `obstacles`, `navigation`, `atmosphere`, `traffic` |
| **Phase 3** | `src/multiplayer/compatibility.js` | Backward-compatible `addonApi` and `worldHash` verification (SHA-256 of canonical simulation-affecting package descriptors) |
| **Phase 4** | `src/core/CommandBus.js` + `src/ui/UiSlotRegistry.js` | Named command execution and priority/essential-ordered UI slot registry compatible with `flightUiControllerProtocol.js` |

---

## 5. Multiplayer & Sandbox Determinism Rules

1. **Canonical ordering:** Sort simulation-affecting package entries by `(id, version, sha256)` before hashing `worldHash`.
2. **Cosmetic exclusion:** Entries with `scope: 'cosmetic'` or `scope: 'ui'` (HUD themes, cockpit layouts, liveries) do **not** affect `worldHash`.
3. **Backward compatibility:** Peers omitting `worldHash` remain compatible when the local host has no simulation-affecting addons active (empty/null `worldHash`).
4. **Plain-data boundary:** Tier-2 runtime messages must pass strict plain-data validation (finite numbers, no prototypes/getters/cycles, bounded size/depth), reusing `src/pilot/PilotProtocol.js` and `src/addons/runtime/behaviorLimits.js`.

---

## 6. Non-Goals

- No big-bang rewrite of `src/main.js` or `src/core/PresetSpawner.js`.
- No dynamic plugin calls inside the 120 Hz rigid-body integration math loop.
- No replacement of `src/addons/addonContract.js` — new kernel registries complement and wrap it.
