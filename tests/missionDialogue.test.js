import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n/index.js';
import {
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
  return {
    bannerEl: {
      style: {},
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
    skipBtn: { style: {} },
    openBtn: { style: {} },
    pillTextEl: { textContent: '' },
  };
}

test('demo and addon missions use the same banner with mode-specific badge and controls', () => {
  const elements = createElements();

  showMissionDialogue(elements, {
    title: 'Carrier Landing',
    description: 'Trap the deck.',
  });
  assert.equal(elements.bannerEl.style.display, 'flex');
  assert.equal(elements.titleEl.textContent, 'Carrier Landing');
  assert.equal(elements.descEl.textContent, 'Trap the deck.');
  assert.equal(elements.badgeTextEl.textContent, 'MISSION');
  assert.equal(elements.pillTextEl.textContent, 'MISSION ▾');
  assert.equal(elements.skipBtn.style.display, 'none');
  assert.equal(elements.bannerEl.classList.contains('mission-dialogue'), true);

  updateMissionDialogue(elements, {
    title: () => 'Carrier Landing',
    description: 'Cleared to land.',
  });
  assert.equal(elements.descEl.textContent, 'Cleared to land.');

  setMissionDialogueMode(elements, 'demo');
  assert.equal(elements.badgeTextEl.textContent, 'AUTO DEMO');
  assert.equal(elements.skipBtn.style.display, '');
  assert.equal(elements.bannerEl.classList.contains('mission-dialogue'), false);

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

  minimizeMissionDialogue(elements);
  assert.equal(elements.bannerEl.style.display, 'none');
  assert.equal(elements.openBtn.style.display, 'inline-flex');

  hideMissionDialogue(elements);
  assert.equal(elements.bannerEl.style.display, 'none');
  assert.equal(elements.openBtn.style.display, 'none');
});


test('mission dialogue hides the duplicate tactical panel until it is closed', () => {
  const originalDocument = globalThis.document;
  const classes = new Set();
  globalThis.document = {
    body: {
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: name => classes.has(name),
      },
    },
  };
  try {
    const elements = createElements();
    showMissionDialogue(elements, { title: 'Carrier Landing', description: 'Trap the deck.' });
    assert.equal(classes.has('mission-dialogue-open'), true);

    minimizeMissionDialogue(elements);
    assert.equal(classes.has('mission-dialogue-open'), false);

    expandMissionDialogue(elements);
    assert.equal(classes.has('mission-dialogue-open'), true);

    hideMissionDialogue(elements);
    assert.equal(classes.has('mission-dialogue-open'), false);

    setMissionDialogueMode(elements, 'demo');
    assert.equal(classes.has('mission-dialogue-open'), false);
  } finally {
    globalThis.document = originalDocument;
  }
});
test('the shared utility is safe when the HUD has no banner elements', () => {
  assert.doesNotThrow(() => {
    showMissionDialogue({}, { title: 'Carrier Landing', description: 'Trap the deck.' });
    updateMissionDialogue({}, { title: 'Carrier Landing', description: 'Cleared to land.' });
    hideMissionDialogue({});
  });
});
