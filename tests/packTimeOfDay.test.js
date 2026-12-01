import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { applyDeclaredTimeOfDay } from '../src/config/simulatorPreferences.js';
import { declaredScenarioTimeOfDay } from '../src/addons/scenarioPackBinding.js';
import { SkyAtmosphere } from '../src/environment/SkyAtmosphere.js';
import { WaterOcean } from '../src/environment/WaterOcean.js';

function packState({ scenario = null, fallback = null, pack = null, selected = 'pacific/scenario/cv6-carrier-landing' } = {}) {
  return {
    scenarios: [{ packId: 'pacific/scenario/cv6-carrier-landing', timeOfDay: scenario }],
    defaultScenario: { packId: 'pacific/scenario/midway-dogfight', timeOfDay: fallback },
    pack: { timeOfDay: pack },
    selected,
  };
}

test('declared sortie hour prefers the selected scenario over pack defaults', () => {
  const state = packState({ scenario: 8.5, fallback: 11, pack: 14 });
  assert.equal(declaredScenarioTimeOfDay(state, 'pacific/scenario/cv6-carrier-landing'), 8.5);
  assert.equal(declaredScenarioTimeOfDay(state, 'pacific/scenario/midway-dogfight'), 11);
  assert.equal(declaredScenarioTimeOfDay(packState({ fallback: 11, pack: 14 }), 'missing'), 11);
  assert.equal(declaredScenarioTimeOfDay(packState({ pack: 14 }), 'missing'), 14);
  assert.equal(declaredScenarioTimeOfDay(packState(), 'missing'), null);
  assert.equal(declaredScenarioTimeOfDay(packState({ scenario: 24 }), 'pacific/scenario/cv6-carrier-landing'), null);
});

test('declared time reaches water lighting uniforms at the first frame for day and night', () => {
  for (const { hours, daylight } of [{ hours: 10.5, daylight: true }, { hours: 0.5, daylight: false }]) {
    const frames = [];
    for (const tileCache of [null, { cached: true }]) {
      const water = new WaterOcean(2000, 32);
      const sky = new SkyAtmosphere(new THREE.Scene(), null, water, { deferHdr: true });
      const sim = {
        sky, water, foliage: null,
        openWorldSurface: tileCache,
        currentTerrain: { openWorld: tileCache },
        world: { customOrigin: { latitude: 28.19, longitude: -177.318 } },
      };

      assert.equal(applyDeclaredTimeOfDay(sim, hours), true);
      assert.equal(sim.sky.timeOfDay, hours);
      assert.equal(sim.deviceTimeOfDay, false);

      // First visible frame: the same sync the render loop performs on frame 1.
      sky.updateSun();
      water.syncWithAtmosphere(sky);
      const uniforms = water.material.uniforms;
      frames.push({
        hours: sim.sky.timeOfDay,
        sunY: uniforms.uSunDir.value.y,
        fog: uniforms.uFogColor.value.getHex(),
        origin: sim.world.customOrigin,
      });
      assert.ok(Number.isFinite(uniforms.uSunDir.value.y));
      assert.equal(uniforms.uDaylightScale.value, 1);
      if (daylight) {
        assert.ok(uniforms.uSunDir.value.y > 0.05, 'day input keeps the sun above the horizon');
        assert.ok(uniforms.uFogColor.value.b > 0.4, 'day haze stays bright in the reflection');
      } else {
        assert.ok(uniforms.uSunDir.value.y < 0, 'night input puts the sun below the horizon');
        assert.ok(uniforms.uFogColor.value.r < 0.15, 'night fog stays dark');
      }
    }
    assert.deepEqual(frames[0], frames[1], 'cold and warm tile cache must not change first-frame lighting');
  }
});
