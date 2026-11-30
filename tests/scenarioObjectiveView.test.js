import test from 'node:test';
import assert from 'node:assert/strict';
import { describeScenarioObjective } from '../src/ui/TheaterLobby.js';
import { buildScenarioHudSnapshot } from '../src/ui/tacticalHud.js';

test('carrier trap objective uses the shared tactical HUD snapshot', () => {
  const snapshot = buildScenarioHudSnapshot({
    runnerState: {
      status: 'running',
      scenarioId: 'cv6-carrier-landing',
      objectiveIndex: 0,
      totalObjectives: 1,
      currentObjective: { type: 'land-on-vessel', vesselId: 'tf16-carrier-recovery' },
    },
    vessels: [],
    playerPos: { x: 0, z: 0 },
    playerHeadingDeg: 0,
  });
  assert.equal(snapshot.currentObjective.type, 'land-on-vessel');
  assert.equal(describeScenarioObjective(snapshot.currentObjective, snapshot.objectiveIndex),
    '1. Trap on tf16-carrier-recovery');
});
