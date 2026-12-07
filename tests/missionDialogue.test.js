import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n/index.js';
import {
  missionDialoguePanel,
  expandMissionDialogue,
  hideMissionDialogue,
  minimizeMissionDialogue,
  setMissionDialogueMode,
  showMissionDialogue,
  updateMissionDialogue,
} from '../src/ui/missionDialogue.js';

setLanguage('en', { setItem() {} });

function createElements() {
  const classes = new Set();
  const toolbar = { append(element) { element.parentNode = this; } };
  const actions = { append(element) { element.parentNode = this; } };
  const skipBtn = {
    style: {},
    parentNode: toolbar,
    setAttribute(name, value) { this[name] = value; },
  };
  return {
    bannerEl: {
      style: {},
      querySelector: selector => selector === '.demo-actions' ? actions : null,
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: name => classes.has(name),
      },
    },
    titleEl: { textContent: '' },
    descEl: { textContent: '' },
    badgeTextEl: { textContent: '' },
    skipBtn,
    toolbar,
    actions,
    openBtn: { style: {} },
    pillTextEl: { textContent: '' },
  };
}

test('demo and addon missions use the same banner with mode-specific badge and controls', () => {
  const elements = createElements();

  let takeoverCount = 0;
  showMissionDialogue(elements, {
    title: 'Carrier Landing',
    description: 'Trap the deck.',
    primaryAction: {
      labelKey: 'spectator.action.takeControl',
      onInvoke: () => { takeoverCount += 1; },
      enabled: () => true,
      banner: true,
    },
  });
  assert.equal(elements.bannerEl.style.display, 'flex');
  assert.equal(elements.titleEl.textContent, 'Carrier Landing');
  assert.equal(elements.descEl.textContent, 'Trap the deck.');
  assert.equal(elements.badgeTextEl.textContent, 'MISSION');
  assert.equal(elements.pillTextEl.textContent, 'MISSION ▾');
  assert.equal(elements.skipBtn.style.display, '');
  assert.equal(elements.skipBtn.textContent, 'Take control');
  elements.missionDialogueAction();
  assert.equal(takeoverCount, 1);
  assert.equal(elements.bannerEl.classList.contains('mission-dialogue'), true);
  assert.equal(elements.skipBtn.parentNode, elements.actions);

  updateMissionDialogue(elements, {
    title: () => 'Carrier Landing',
    description: 'Cleared to land.',
  });
  assert.equal(elements.descEl.textContent, 'Cleared to land.');

  elements.requestManualControl = () => { takeoverCount += 1; };
  setMissionDialogueMode(elements, 'demo');
  assert.equal(elements.badgeTextEl.textContent, 'AUTO DEMO');
  assert.equal(elements.skipBtn.style.display, '');
  elements.missionDialogueAction();
  assert.equal(takeoverCount, 2);
  assert.equal(elements.bannerEl.classList.contains('mission-dialogue'), false);
  assert.equal(elements.skipBtn.parentNode, elements.toolbar);

  updateMissionDialogue(elements, { title: '[2/9] Pushback', description: 'Tug connected.' });
  assert.equal(elements.pillTextEl.textContent, 'DEMO 2/9 ▾');
});

test('mission result reuses the dialog badge and minimize/hide states stay distinct', () => {
  const elements = createElements();
  showMissionDialogue(elements, {
    badgeKey: 'mission.dialogue.complete',
    title: 'Carrier Landing',
    description: 'All mission objectives complete.',
  });
  assert.equal(elements.badgeTextEl.textContent, 'MISSION COMPLETE');

  let takeoverCount = 0;
  setMissionDialogueMode(elements, 'mission', {
    primaryAction: {
      labelKey: 'spectator.action.takeControl',
      onInvoke: () => { takeoverCount += 1; },
      banner: true,
    },
  });
  showMissionDialogue(elements, {
    badgeKey: 'mission.dialogue.complete',
    title: 'Carrier Landing',
    description: 'All mission objectives complete.',
    preservePrimaryAction: true,
  });
  elements.missionDialogueAction();
  assert.equal(takeoverCount, 1);
  assert.equal(elements.skipBtn.parentNode, elements.actions);

  minimizeMissionDialogue(elements);
  assert.equal(elements.bannerEl.style.display, 'none');
  assert.equal(elements.openBtn.style.display, 'inline-flex');

  hideMissionDialogue(elements);
  assert.equal(elements.bannerEl.style.display, 'none');
  assert.equal(elements.openBtn.style.display, 'none');
});

test('the shared utility is safe when the HUD has no banner elements', () => {
  assert.doesNotThrow(() => {
    showMissionDialogue({}, { title: 'Carrier Landing', description: 'Trap the deck.' });
    updateMissionDialogue({}, { title: 'Carrier Landing', description: 'Cleared to land.' });
    hideMissionDialogue({});
  });
});

test('mission banner declares a prioritized top-center panel', () => {
  const elements = createElements();
  const panel = missionDialoguePanel(elements);
  assert.equal(panel.id, 'mission-banner');
  assert.equal(panel.preferredPosition, 'top-center');
  assert.equal(panel.priority, 1000);
  assert.equal(panel.essential, true);
  const container = {
    closest: () => ({ classList: { add() {} } }),
    append(node) { this.child = node; },
  };
  panel.render(container);
  assert.equal(container.child, elements.bannerEl);
  assert.equal(panel.minWidth, 260);
  assert.equal(panel.ignoreDock, undefined);
  assert.equal(typeof panel.onCard, 'function');
  const card = { classList: { add(name) { this.name = name; } } };
  panel.onCard(card);
  assert.equal(card.classList.name, 'mission-banner-card');
});

test('minimizing or hiding the banner updates planner panel and pill elements', () => {
  const elements = createElements();
  const released = [];
  const pillUpdates = [];
  elements.sim = {
    flightUi: {
      setPanels: (owner, panels) => released.push([owner, panels]),
      setElements: (owner, items) => pillUpdates.push([owner, items]),
    },
  };
  assert.equal(released.length, 0);
  showMissionDialogue(elements, { title: 'Carrier Landing' });
  assert.equal(released.length, 1);
  assert.equal(pillUpdates.at(-1)[1], undefined);

  minimizeMissionDialogue(elements);
  assert.equal(released.at(-1)[1], undefined);
  assert.equal(pillUpdates.at(-1)[0], 'mission-banner');
  assert.equal(pillUpdates.at(-1)[1]?.[0]?.id, 'mission-pill');
  assert.equal(pillUpdates.at(-1)[1]?.[0]?.element, elements.openBtn);
  assert.equal(pillUpdates.at(-1)[1]?.[0]?.minWidth, undefined);

  expandMissionDialogue(elements);
  assert.equal(released.length, 2);
  assert.equal(pillUpdates.at(-1)[1], undefined);

  hideMissionDialogue(elements);
  assert.deepEqual(released.map(([owner]) => owner), [
    'mission-banner', 'mission-banner', 'mission-banner',
  ]);
  assert.equal(released.at(-1)[1], undefined);
  assert.equal(pillUpdates.at(-1)[1], undefined);
});
