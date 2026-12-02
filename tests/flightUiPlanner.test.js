import test from 'node:test';
import assert from 'node:assert/strict';
import { planFlightUi, FlightUiPlanner } from '../src/ui/FlightUiPlanner.js';
import { getLanguage, setLanguage, t } from '../src/i18n/index.js';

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

function createDomStub() {
  class StubElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toLowerCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.attributes = new Map();
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.open = false;
      this.tabIndex = 0;
      this.isContentEditable = false;
      this.isConnected = true;
      this.clientWidth = 760;
      this.clientHeight = 180;
      this.style = {
        values: new Map(),
        setProperty: (name, value) => this.style.values.set(name, value),
      };
    }

    append(...nodes) {
      for (const node of nodes) this.insertBefore(node, null);
    }

    insertBefore(node, referenceNode) {
      if (node.parentNode) {
        const prevIndex = node.parentNode.children.indexOf(node);
        if (prevIndex !== -1) node.parentNode.children.splice(prevIndex, 1);
      }
      node.parentNode = this;
      if (referenceNode && this.children.includes(referenceNode)) {
        this.children.splice(this.children.indexOf(referenceNode), 0, node);
      } else {
        this.children.push(node);
      }
      return node;
    }

    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }

    contains(node) {
      let current = node;
      while (current) {
        if (current === this) return true;
        current = current.parentNode;
      }
      return false;
    }

    closest(selector) {
      const tags = selector.split(',').map(part => part.trim().split('[')[0]);
      let current = this;
      while (current) {
        if (tags.includes(current.tagName)) return current;
        current = current.parentNode;
      }
      return null;
    }

    toggleAttribute(name, force) {
      const present = force ?? !this.attributes.has(name);
      if (present) this.attributes.set(name, '');
      else this.attributes.delete(name);
      return present;
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }

    dispatchEvent(event) {
      for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    }
  }

  const doc = {
    activeElement: null,
    createElement(tagName) {
      return new StubElement(tagName, doc);
    },
  };
  const host = doc.createElement('div');
  return { doc, host };
}

test('FlightUiPlanner releases localized bindings on card replacement, owner clear, and render error', () => {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  const previousLanguage = getLanguage();
  const storage = { setItem() {} };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  try {
    setLanguage('ko', storage);
    const { host } = createDomStub();
    const planner = new FlightUiPlanner(host);

    let firstTitleCalls = 0;
    let firstTextCalls = 0;
    const firstPanel = {
      id: 'tour-targets',
      title: () => {
        firstTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      text: () => {
        firstTextCalls += 1;
        return t('demo.sihwa.target.ias', { value: 180 });
      },
    };

    planner.setPanels('demo', [firstPanel]);
    assert.equal(firstTitleCalls, 1);
    assert.equal(firstTextCalls, 1);

    // Reusing the same descriptor object preserves card state and bindings.
    planner.setPanels('demo', [firstPanel]);
    setLanguage('en', storage);
    assert.equal(firstTitleCalls, 2);
    assert.equal(firstTextCalls, 2);

    // Replacing the panel with a new descriptor unbinds the previous card's callbacks.
    let secondTitleCalls = 0;
    let secondTextCalls = 0;
    planner.setPanels('demo', [{
      id: 'tour-targets',
      title: () => {
        secondTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      text: () => {
        secondTextCalls += 1;
        return t('demo.sihwa.target.altitude', { value: 600 });
      },
    }]);
    setLanguage('ko', storage);
    assert.equal(firstTitleCalls, 2);
    assert.equal(firstTextCalls, 2);
    assert.equal(secondTitleCalls, 2);
    assert.equal(secondTextCalls, 2);

    // Clearing the owner unbinds the remaining card's callbacks.
    planner.setPanels('demo');
    setLanguage('en', storage);
    assert.equal(secondTitleCalls, 2);
    assert.equal(secondTextCalls, 2);

    // Rollback unbinds title if render throws before entry registration.
    let failingTitleCalls = 0;
    assert.throws(() => planner.setPanels('demo', [{
      id: 'broken',
      title: () => {
        failingTitleCalls += 1;
        return t('demo.sihwa.targets');
      },
      render() {
        throw new Error('render failed');
      },
    }]), /render failed/);
    setLanguage('ko', storage);
    assert.equal(failingTitleCalls, 1);
  } finally {
    globalThis.ResizeObserver = PreviousResizeObserver;
    setLanguage(previousLanguage, storage);
  }
});

test('FlightUiPlanner ignores non-function panel.render and limits keydown propagation to disclosure/inputs', () => {
  const PreviousResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  try {
    const { doc, host } = createDomStub();
    const planner = new FlightUiPlanner(host);

    // Defense in depth: a truthy non-function render value falls back to plain text safely.
    planner.setPanels('addon-scenario', [{ id: 'safe', title: 'Safe', text: 'Plain text', render: true }]);
    assert.equal(planner.row.children[0].children[1].textContent, 'Plain text');

    const input = doc.createElement('input');
    const dispatchKey = (target, key) => {
      let stopped = false;
      host.dispatchEvent({
        type: 'keydown',
        key,
        target,
        stopPropagation() { stopped = true; },
      });
      return stopped;
    };

    assert.equal(dispatchKey(planner.summary, 'g'), false);
    assert.equal(dispatchKey(planner.summary, 'Enter'), true);
    assert.equal(dispatchKey(planner.summary, ' '), true);
    assert.equal(dispatchKey(planner.summary, 'Escape'), false);
    assert.equal(dispatchKey(input, 'g'), true);
    assert.equal(dispatchKey(input, 'Escape'), false);
  } finally {
    globalThis.ResizeObserver = PreviousResizeObserver;
  }
});
