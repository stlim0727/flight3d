import { bindText, t } from '../i18n/index.js';
import { FLIGHT_UI_PREFERRED_POSITIONS } from '../addons/addonContract.js';

const GAP = 6;
const CARD_HEIGHT = 104;
const DISCLOSURE_HEIGHT = 50;
const DISCLOSURE_WIDTH = 160;
const DISCLOSURE_SPACE = DISCLOSURE_WIDTH + GAP;
const ESSENTIAL_CARD_HEIGHT = 64;
const DOCKED_POSITIONS = FLIGHT_UI_PREFERRED_POSITIONS.filter(position => position !== 'bottom-center');
const POSITION_RANK = Object.fromEntries(DOCKED_POSITIONS.map((position, index) => [position, index]));

function preferredPosition(panel) {
  if (panel.overlap && panel.preferredPosition === 'bottom-center') return 'bottom-center';
  return DOCKED_POSITIONS.includes(panel.preferredPosition)
    ? panel.preferredPosition
    : 'top-right';
}

function entryIgnoresDock(entry) {
  return Boolean(entry?.ignoreDock || entry?.panel?.ignoreDock);
}

export function planFlightUi(panels, { width, height, forceDisclosure = false }) {
  const placed = panels.filter(panel => !entryIgnoresDock(panel));
  const ordered = [...placed].sort((a, b) =>
    Number(Boolean(b.essential)) - Number(Boolean(a.essential))
    || (b.priority ?? 0) - (a.priority ?? 0)
    || (POSITION_RANK[preferredPosition(a)] ?? DOCKED_POSITIONS.length)
      - (POSITION_RANK[preferredPosition(b)] ?? DOCKED_POSITIONS.length));
  const totalWidth = ordered.reduce((sum, panel) => sum + (panel.minWidth ?? 240) + GAP, -GAP);
  const needsDisclosure = forceDisclosure || totalWidth > width || height < CARD_HEIGHT;
  const canShowCards = height >= CARD_HEIGHT + (needsDisclosure ? DISCLOSURE_HEIGHT : 0);
  const essentialOnly = !canShowCards && height >= ESSENTIAL_CARD_HEIGHT;
  const allEssentialFit = !forceDisclosure && essentialOnly && ordered.every(panel => panel.essential) && totalWidth <= width;
  const reserveDisclosureWidth = essentialOnly && !allEssentialFit
    && height < ESSENTIAL_CARD_HEIGHT + DISCLOSURE_HEIGHT;
  const visible = [];
  const collapsed = [];
  let remaining = width - (reserveDisclosureWidth ? DISCLOSURE_SPACE : 0);

  for (const panel of ordered) {
    const minWidth = panel.minWidth ?? 240;
    if ((canShowCards || (essentialOnly && panel.essential)) && minWidth <= remaining) {
      visible.push(panel);
      remaining -= minWidth + GAP;
    } else {
      collapsed.push(panel);
    }
  }

  return { visible, collapsed, disclosureBeside: reserveDisclosureWidth && visible.length > 0 };
}

/** Assigns cards in priority order, trying other lanes when the preferred lane is full. */
export function assignPanelPositions(visible, { width, maxRows = Infinity }) {
  const positions = Object.fromEntries(DOCKED_POSITIONS.map(position => [position, []]));
  const remaining = Object.fromEntries(DOCKED_POSITIONS.map(position => [position, width]));
  const rows = [];
  for (const panel of visible) {
    const preferred = preferredPosition(panel);
    const minWidth = panel.minWidth ?? 240;
    for (const position of [preferred, ...DOCKED_POSITIONS.filter(lane => lane !== preferred)]) {
      if (!(remaining[position] >= minWidth)) continue;
      let left = 0;
      if (position === 'top-center') left = (width - minWidth) / 2;
      else if (position === 'top-right') left = width - minWidth;
      const right = left + minWidth;
      const freeRow = rows.findIndex(row =>
        row.every(bounds => right + GAP <= bounds.left || left >= bounds.right + GAP));
      const stackIndex = freeRow === -1 ? rows.length : freeRow;
      if (stackIndex >= maxRows) continue;
      remaining[position] -= minWidth + GAP;
      rows[stackIndex] ??= [];
      rows[stackIndex].push({ left, right });
      positions[position].push({ panel, stackIndex });
      break;
    }
  }
  return positions;
}

export function planDockedPanels(panels, { width, height }, forceDisclosure = false) {
  const ignored = panels.filter(entryIgnoresDock);
  const { visible, collapsed, disclosureBeside } = planFlightUi(panels, { width, height, forceDisclosure });
  const dockedWidth = width - (disclosureBeside ? DISCLOSURE_SPACE : 0);
  // The dock is at most 180px high, enough for one full card row.
  const positions = assignPanelPositions(visible, { width: dockedWidth, maxRows: 1 });
  const assignments = new Map();
  for (const [position, positioned] of Object.entries(positions)) {
    for (const { panel, stackIndex } of positioned) assignments.set(panel, { position, stackIndex });
  }
  const unplaced = visible.filter(entry => !assignments.has(entry));
  if (unplaced.length && !collapsed.length && !forceDisclosure) {
    return planDockedPanels(panels, { width, height }, true);
  }
  return {
    visible: [...ignored, ...visible.filter(entry => assignments.has(entry))],
    collapsed: [...unplaced, ...collapsed],
    disclosureBeside,
    positions,
    assignments,
  };
}

function disposeEntry(entry) {
  for (const unbind of entry.unbinds) unbind();
  try {
    if (typeof entry.cleanup === 'function') entry.cleanup();
  } catch (error) {
    console.error('FlightUiPlanner panel cleanup failed:', error);
  }
  entry.card.remove();
}

/** Panels share one dock. Owners can replace their panels independently. */
export class FlightUiPlanner {
  constructor(host) {
    this.host = host;
    host.addEventListener('keydown', event => {
      if (event.key === 'Escape') return;
      const target = event.target;
      const editing = target.isContentEditable || target.closest('input, textarea, select');
      const activating = (event.key === 'Enter' || event.key === ' ')
        && target.closest('summary, button, a[href]');
      if (editing || activating) event.stopPropagation();
    });
    this.owners = new Map();
    const doc = host.ownerDocument;
    this.row = doc.createElement('div');
    this.row.className = 'flight-ui-row';
    this.disclosure = doc.createElement('details');
    this.summary = doc.createElement('summary');
    bindText(this.summary, () => t('flight.ui.more'));
    this.overflow = doc.createElement('div');
    this.overflow.className = 'flight-ui-overflow';
    this.disclosure.append(this.summary, this.overflow);
    this.bottomCenter = doc.createElement('div');
    this.bottomCenter.className = 'flight-ui-bottom-center';
    host.append(this.disclosure, this.row, this.bottomCenter);
    this.observer = new ResizeObserver(() => this.layout());
    this.observer.observe(host);
  }

  setPanels(owner, panels = []) {
    const previous = this.owners.get(owner);
    const entries = new Map();
    const created = [];
    const doc = this.host.ownerDocument;
    try {
      for (const panel of panels) {
        const existing = previous?.get(panel.id);
        if (existing?.panel === panel) {
          entries.set(panel.id, existing);
          continue;
        }

        const card = doc.createElement('section');
        card.className = 'flight-ui-card';
        card.tabIndex = -1;
        card.style.setProperty('--flight-ui-width', `${panel.minWidth ?? 240}px`);
        const unbinds = [];
        const entry = {
          panel, card, cleanup: null, unbinds, priority: panel.priority, minWidth: panel.minWidth, essential: panel.essential,
          overlap: panel.overlap, preferredPosition: preferredPosition(panel), ignoreDock: panel.ignoreDock === true,
        };
        created.push(entry);
        const heading = doc.createElement('h2');
        if (typeof panel.title === 'function') unbinds.push(bindText(heading, panel.title));
        else heading.textContent = panel.title;
        const content = doc.createElement('div');
        if (panel.title) card.append(heading);
        card.append(content);
        if (typeof panel.render === 'function') entry.cleanup = panel.render(content);
        else if (typeof panel.text === 'function') unbinds.push(bindText(content, panel.text));
        else content.textContent = panel.text ?? '';
        entries.set(panel.id, entry);
        if (panel.onCard) panel.onCard(card);
      }
    } catch (error) {
      for (const entry of created) disposeEntry(entry);
      throw error;
    }

    if (entries.size) this.owners.set(owner, entries);
    else this.owners.delete(owner);
    for (const entry of created) {
      if (entries.get(entry.panel.id) !== entry) disposeEntry(entry);
    }
    for (const [id, entry] of previous ?? []) {
      if (entries.get(id) === entry) continue;
      disposeEntry(entry);
    }
    this.host.hidden = this.owners.size === 0;
    this.layout();
  }

  layout() {
    if (this.host.hidden || this.host.clientWidth === 0) {
      this.disclosure.open = false;
      return;
    }
    const entries = [...this.owners.values()].flatMap(owner => [...owner.values()]);
    const bottomCenter = entries.filter(entry => entry.overlap && entry.preferredPosition === 'bottom-center');
    const docked = entries.filter(entry => !bottomCenter.includes(entry));
    const { visible, collapsed, disclosureBeside, positions, assignments } = planDockedPanels(docked, {
      width: this.host.clientWidth,
      height: this.host.clientHeight,
    });
    const focus = this.host.ownerDocument.activeElement;
    this.host.toggleAttribute('data-disclosure-beside', disclosureBeside);
    for (const position of DOCKED_POSITIONS) {
      this.host.toggleAttribute(`data-${position}-used`, positions[position].length > 0);
    }
    this.disclosure.hidden = collapsed.length === 0;
    if (this.disclosure.hidden) this.disclosure.open = false;
    for (const [target, panels] of [
      [this.row, visible],
      [this.overflow, collapsed],
      [this.bottomCenter, bottomCenter],
    ]) {
      panels.forEach((entry, index) => {
        const { card } = entry;
        const current = target.children[index];
        const assignment = assignments.get(entry);
        if (entryIgnoresDock(entry)) {
          card.style.setProperty('--flight-ui-position', entry.preferredPosition ?? 'top-right');
          card.style.setProperty('--flight-ui-stack-index', '0');
        } else if (assignment) {
          card.style.setProperty('--flight-ui-position', assignment.position);
          card.style.setProperty('--flight-ui-stack-index', String(assignment.stackIndex));
        } else {
          card.style.removeProperty('--flight-ui-position');
          card.style.removeProperty('--flight-ui-stack-index');
        }
        if (current !== card) target.insertBefore(card, current ?? null);
      });
    }
    if (focus === this.summary && this.disclosure.hidden) {
      visible[0]?.card.focus({ preventScroll: true });
    } else if (this.host.contains(focus) && this.host.ownerDocument.activeElement !== focus) {
      const target = this.overflow.contains(focus) && !this.disclosure.open ? this.summary : focus;
      target.focus({ preventScroll: true });
    }
  }
}
