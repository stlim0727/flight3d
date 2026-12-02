import test from 'node:test';
import assert from 'node:assert/strict';
import { planFlightUi } from '../src/ui/FlightUiPlanner.js';

const notes = { id: 'notes', minWidth: 180 };
const targets = { id: 'targets', priority: 10, minWidth: 220 };
const map = { id: 'map', priority: 5, minWidth: 300 };
const panels = [notes, targets, map];

test('the shared dock prioritizes panels on desktop, portrait and short landscape', () => {
  assert.deepEqual(planFlightUi(panels, { width: 760, height: 180 }), {
    visible: [targets, map, notes], collapsed: [], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi(panels, { width: 414, height: 180 }), {
    visible: [targets, notes], collapsed: [map], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi(panels, { width: 560, height: 108 }), {
    visible: [], collapsed: [targets, map, notes], disclosureBeside: false,
  });
});

test('a short dock can fit a single card without reserving a disclosure', () => {
  assert.deepEqual(planFlightUi([targets], { width: 220, height: 104 }), {
    visible: [targets], collapsed: [], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([targets], { width: 219, height: 180 }), {
    visible: [], collapsed: [targets], disclosureBeside: false,
  });
});

test('essential panels take the first slot even with a lower numeric priority', () => {
  const essential = { ...notes, essential: true, priority: -1 };
  assert.deepEqual(planFlightUi([targets, essential], { width: 375, height: 180 }), {
    visible: [essential], collapsed: [targets], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([targets, essential], { width: 560, height: 90 }), {
    visible: [essential], collapsed: [targets], disclosureBeside: true,
  });
  assert.deepEqual(planFlightUi([targets, essential], { width: 320, height: 120 }), {
    visible: [essential], collapsed: [targets], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([essential], { width: 220, height: 90 }), {
    visible: [essential], collapsed: [], disclosureBeside: false,
  });
  assert.deepEqual(planFlightUi([targets, essential], { width: 320, height: 90 }), {
    visible: [], collapsed: [essential, targets], disclosureBeside: false,
  });
});
