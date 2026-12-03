import { bindText, t } from '../i18n/index.js';
import { FLIGHT_UI_PREFERRED_POSITIONS } from '../addons/addonContract.js';
import { DEFAULT_GAP, planViewportLayout } from './flightUiLayoutSolver.js';

const GAP = DEFAULT_GAP;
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

function isBottomPosition(position) {
  return position === 'bottom-strip'
    || position === 'bottom-left'
    || position === 'bottom-center'
    || position === 'bottom-right';
}

function entryIgnoresDock(entry) {
  return Boolean(entry?.ignoreDock || entry?.panel?.ignoreDock);
}

function resolveMinWidth(panel) {
  const value = typeof panel?.minWidth === 'function' ? panel.minWidth() : panel?.minWidth;
  return Number.isFinite(value) ? value : 240;
}

function resolveEssential(item) {
  const source = item?.panel?.essential !== undefined ? item.panel.essential : item?.essential;
  return Boolean(typeof source === 'function' ? source() : source);
}

export function planFlightUi(panels, { width, height, forceDisclosure = false }) {
  const placed = panels.filter(panel => !entryIgnoresDock(panel));
  const ordered = [...placed].sort((a, b) =>
    Number(resolveEssential(b)) - Number(resolveEssential(a))
    || (b.priority ?? 0) - (a.priority ?? 0)
    || (POSITION_RANK[preferredPosition(a)] ?? DOCKED_POSITIONS.length)
      - (POSITION_RANK[preferredPosition(b)] ?? DOCKED_POSITIONS.length));
  const totalWidth = ordered.reduce((sum, panel) => sum + resolveMinWidth(panel) + GAP, -GAP);
  const needsDisclosure = forceDisclosure || totalWidth > width || height < CARD_HEIGHT;
  const canShowCards = height >= CARD_HEIGHT + (needsDisclosure ? DISCLOSURE_HEIGHT : 0);
  const essentialOnly = !canShowCards && height >= ESSENTIAL_CARD_HEIGHT;
  const allEssentialFit = !forceDisclosure && essentialOnly && ordered.every(panel => resolveEssential(panel)) && totalWidth <= width;
  const reserveDisclosureWidth = essentialOnly && !allEssentialFit
    && height < ESSENTIAL_CARD_HEIGHT + DISCLOSURE_HEIGHT;
  const visible = [];
  const collapsed = [];
  let remaining = width - (reserveDisclosureWidth ? DISCLOSURE_SPACE : 0);

  for (const panel of ordered) {
    const minWidth = resolveMinWidth(panel);
    if ((canShowCards || (essentialOnly && resolveEssential(panel))) && minWidth <= remaining) {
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
    const minWidth = resolveMinWidth(panel);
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

function resolveElement(descriptor) {
  return typeof descriptor?.element === 'function' ? descriptor.element() : descriptor?.element ?? null;
}

function parseInsetPx(value, fallback = 8) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readSafeInsets(doc, getStyle) {
  const probe = doc.body ?? doc.documentElement;
  if (!probe || typeof getStyle !== 'function') {
    return { top: 8, right: 8, bottom: 8, left: 8 };
  }
  const style = getStyle(probe);
  return {
    top: parseInsetPx(style.scrollPaddingTop, parseInsetPx(style.getPropertyValue?.('--edge-top'), 8)),
    right: parseInsetPx(style.scrollPaddingRight, parseInsetPx(style.getPropertyValue?.('--edge-right'), 8)),
    bottom: parseInsetPx(style.scrollPaddingBottom, parseInsetPx(style.getPropertyValue?.('--edge-bottom'), 8)),
    left: parseInsetPx(style.scrollPaddingLeft, parseInsetPx(style.getPropertyValue?.('--edge-left'), 8)),
  };
}

function isManagedElementVisible(el, descriptor, getStyle) {
  if (!el || el.hidden || el.isConnected === false) return false;
  if (typeof descriptor.isVisible === 'function' && !descriptor.isVisible(el)) return false;
  if (typeof getStyle === 'function') {
    const style = getStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
  return true;
}

function snapshotEquals(prev, next) {
  if (!prev) return false;
  return prev.position === next.position
    && prev.span === next.span
    && prev.edge === next.edge
    && prev.left === next.left
    && prev.top === next.top
    && prev.bottom === next.bottom
    && prev.width === next.width
    && prev.maxWidth === next.maxWidth
    && prev.maxHeight === next.maxHeight;
}

const RO_LOOP_WINDOW_MS = 120;
const RO_SEEN_LIMIT = 64;
const RO_MAX_SIGNATURE_VISITS = 2;
const defaultNowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? performance.now()
  : Date.now());

function formatNullableRounded(value) {
  return Number.isFinite(value) ? String(Math.round(value)) : '';
}

function buildLayoutSignature(solverItems, result, viewportHeight) {
  const itemParts = [];
  for (const item of solverItems) {
    const placement = result.placements.get(item);
    if (!placement) continue;
    const isBottom = isBottomPosition(placement.position) && Number.isFinite(viewportHeight);
    const spanMode = item.kind === 'card' ? 'card' : (item.span === 'full' ? 'full' : 'intrinsic');
    const bottom = isBottom ? Math.max(0, Math.round(viewportHeight - placement.bottom)) : '';
    const fullW = item.kind !== 'card' && spanMode === 'full' ? Math.round(placement.width) : '';
    const cardMinW = item.kind === 'card' ? formatNullableRounded(item.minWidth) : '';
    itemParts.push([
      item.id,
      placement.position,
      spanMode,
      isBottom ? 'b' : 't',
      Math.round(placement.left),
      Math.round(placement.top),
      bottom,
      Math.round(placement.width),
      Math.round(placement.height),
      fullW,
      cardMinW,
      formatNullableRounded(placement.maxWidth),
      formatNullableRounded(placement.maxHeight),
    ].join(':'));
  }
  itemParts.sort();
  const collapsedIds = result.collapsed.map(item => item.id).sort().join(',');
  const disc = result.disclosureRect
    ? `${result.disclosureRect.position}:${Math.round(result.disclosureRect.left)}:${Math.round(result.disclosureRect.top)}:${formatNullableRounded(result.disclosureRect.maxWidth)}:${formatNullableRounded(result.disclosureRect.maxHeight)}`
    : '';
  const safe = result.safePlayfield;
  const safePart = `${Math.round(safe.top)},${Math.round(safe.right)},${Math.round(safe.bottom)},${Math.round(safe.left)}`;
  return `${itemParts.join('|')}#${collapsedIds}#${disc}#${safePart}`;
}

function resolveNextSibling(node) {
  if (node.nextSibling) return node.nextSibling;
  const children = node.parentNode?.children;
  if (!children) return null;
  const idx = [...children].indexOf(node);
  return idx >= 0 && idx + 1 < children.length ? children[idx + 1] : null;
}

function clearPreMeasureClipBounds(el, prev, prevClip, restorePreMeasure) {
  let cleared = false;
  if (prevClip?.width) {
    el.style?.removeProperty?.('--planner-max-width');
    cleared = true;
    if (prev?.maxWidth != null) {
      restorePreMeasure.push(() => el.style?.setProperty?.('--planner-max-width', `${prev.maxWidth}px`));
    }
  }
  if (prevClip?.height) {
    el.style?.removeProperty?.('--planner-max-height');
    cleared = true;
    if (prev?.maxHeight != null) {
      restorePreMeasure.push(() => el.style?.setProperty?.('--planner-max-height', `${prev.maxHeight}px`));
    }
  }
  return cleared;
}

function reparentCardWithRestore(card, targetParent, restorePreMeasure) {
  if (card.parentNode === targetParent) return;
  const prevParent = card.parentNode;
  const prevNext = resolveNextSibling(card);
  targetParent.append(card);
  if (prevParent) {
    restorePreMeasure.push(() => {
      prevParent.insertBefore(card, prevNext && prevNext.parentNode === prevParent ? prevNext : null);
    });
  }
}

function unwindPreMeasureRestores(restorePreMeasure) {
  for (let i = restorePreMeasure.length - 1; i >= 0; i -= 1) {
    restorePreMeasure[i]();
  }
}

/** Panels and persistent flight controls share one 2D priority layout planner. */
export class FlightUiPlanner {
  constructor(host, options = {}) {
    this.host = host;
    this._isActive = typeof options?.isActive === 'function' ? options.isActive : null;
    this._now = typeof options?.now === 'function' ? options.now : defaultNowMs;
    this._onHostKeydown = event => {
      if (event.key === 'Escape') return;
      const target = event.target;
      const editing = target.isContentEditable || target.closest('input, textarea, select');
      const activating = (event.key === 'Enter' || event.key === ' ')
        && target.closest('summary, button, a[href]');
      if (editing || activating) event.stopPropagation();
    };
    host.addEventListener('keydown', this._onHostKeydown);
    this.owners = new Map();
    this.elementOwners = new Map();
    this._observedElements = new Set();
    this._orderCounter = 0;
    this._lastApplied = new WeakMap();
    this._lastClipped = new WeakMap();
    this._rafId = null;
    this._roResetId = null;
    this._roStreak = 0;
    this._awaitingRoEcho = false;
    this._roSeenStates = new Map();
    this._pendingFromRo = false;
    this._lastCommittedSignature = null;
    this._lastLayoutAt = -Infinity;
    this._lastLayoutCommitted = false;
    this._inLayout = false;
    this._safePlayfield = { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
    this._lastPlayfieldVars = null;

    const doc = host.ownerDocument;
    this.row = doc.createElement('div');
    this.row.className = 'flight-ui-row';
    this.disclosure = doc.createElement('details');
    this.summary = doc.createElement('summary');
    this._unbindSummary = bindText(this.summary, () => t('flight.ui.more'));
    this.overflow = doc.createElement('div');
    this.overflow.className = 'flight-ui-overflow';
    this.disclosure.append(this.summary, this.overflow);
    this.bottomCenter = doc.createElement('div');
    this.bottomCenter.className = 'flight-ui-bottom-center';
    host.append(this.disclosure, this.row, this.bottomCenter);

    this.observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => this.requestLayout({ fromResizeObserver: true }))
      : null;
    this._observeElement(host);
    this._observeElement(this.summary);

    const win = doc.defaultView ?? globalThis.window;
    this._onWindowResize = () => this.requestLayout();
    if (typeof win?.addEventListener === 'function') {
      win.addEventListener('resize', this._onWindowResize, { passive: true });
    }
    this._mutationObserver = null;
    if (typeof MutationObserver === 'function' && doc.body?.nodeType === 1) {
      const attributeFilter = Array.isArray(options?.observeBodyAttributes) && options.observeBodyAttributes.length
        ? options.observeBodyAttributes
        : ['class'];
      this._mutationObserver = new MutationObserver(() => this.requestLayout());
      this._mutationObserver.observe(doc.body, {
        attributes: true,
        attributeFilter,
      });
    }
  }

  getSafePlayfield() {
    return { ...this._safePlayfield };
  }

  _cancelRoReset() {
    if (this._roResetId === null) return;
    const win = this.host?.ownerDocument?.defaultView ?? globalThis.window;
    const cancel = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    if (typeof cancel === 'function') cancel(this._roResetId);
    this._roResetId = null;
  }

  _resetRoTracking() {
    this._roStreak = 0;
    this._awaitingRoEcho = false;
    this._roSeenStates.clear();
    this._cancelRoReset();
  }

  _scheduleRoReset(win) {
    this._cancelRoReset();
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') return;
    let ranSync = false;
    let armed = false;
    const resetHandle = raf(() => {
      if (!armed) { ranSync = true; return; }
      this._roResetId = null;
      if (this._rafId === null) {
        this._awaitingRoEcho = false;
        this._roStreak = 0;
        this._roSeenStates.clear();
      }
    });
    armed = true;
    if (!ranSync) this._roResetId = resetHandle;
  }

  requestLayout({ fromResizeObserver = false } = {}) {
    if (!fromResizeObserver) {
      this._pendingFromRo = false;
      this._resetRoTracking();
    }
    if (this._inLayout || this._rafId !== null) return;

    if (fromResizeObserver) {
      const expired = !this._awaitingRoEcho
        || !this._lastLayoutCommitted
        || (this._now() - this._lastLayoutAt) > RO_LOOP_WINDOW_MS;
      if (expired) {
        this._roStreak = 0;
        this._roSeenStates.clear();
      }
      this._roStreak += 1;
      this._pendingFromRo = true;
      this._cancelRoReset();
    }

    const win = this.host?.ownerDocument?.defaultView ?? globalThis.window;
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      const fromRo = this._pendingFromRo;
      this._pendingFromRo = false;
      this.layout({ fromResizeObserver: fromRo });
      return;
    }
    let ranSync = false;
    const handle = raf(() => {
      ranSync = true;
      this._rafId = null;
      const fromRo = this._pendingFromRo;
      this._pendingFromRo = false;
      this.layout({ fromResizeObserver: fromRo });
    });
    if (!ranSync && this._rafId === null) this._rafId = handle;
  }

  _observeElement(el) {
    if (!el || this._observedElements.has(el)) return;
    this.observer?.observe?.(el);
    this._observedElements.add(el);
  }

  _unobserveElement(el) {
    if (!el || !this._observedElements.has(el)) return;
    this.observer?.unobserve?.(el);
    this._observedElements.delete(el);
  }

  setElements(owner, descriptors = []) {
    const previous = this.elementOwners.get(owner);
    const entries = new Map();

    for (const descriptor of descriptors) {
      if (!descriptor || !descriptor.id) continue;
      const element = resolveElement(descriptor);
      if (!element) continue;
      const existing = previous?.get(descriptor.id);
      const order = existing?.element === element ? existing.order : this._orderCounter++;
      entries.set(descriptor.id, { ...descriptor, element, order });
      this._observeElement(element);
    }

    for (const [id, prev] of previous ?? []) {
      const kept = entries.get(id);
      if (kept?.element === prev.element) continue;
      this._clearManagedPlacement(prev.element);
      if (prev.element && !this._isObservedElsewhere(prev.element, entries, owner)) {
        this._unobserveElement(prev.element);
      }
    }

    if (entries.size) this.elementOwners.set(owner, entries);
    else this.elementOwners.delete(owner);
    this.requestLayout();
  }

  _isObservedElsewhere(element, currentEntries, currentOwner) {
    if (element === this.host || element === this.summary) return true;
    for (const entry of currentEntries.values()) {
      if (entry.element === element) return true;
    }
    for (const [owner, map] of this.elementOwners) {
      if (owner === currentOwner) continue;
      for (const entry of map.values()) {
        if (entry.element === element) return true;
      }
    }
    for (const map of this.owners.values()) {
      for (const entry of map.values()) {
        if (entry.card === element) return true;
      }
    }
    return false;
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
        const initialMinW = typeof panel.minWidth === 'function' ? panel.minWidth() : (panel.minWidth ?? 240);
        card.style.setProperty('--flight-ui-width', `${initialMinW}px`);
        const unbinds = [];
        const entry = {
          panel, card, cleanup: null, unbinds, priority: panel.priority, minWidth: panel.minWidth, essential: panel.essential,
          overlap: panel.overlap, preferredPosition: preferredPosition(panel), ignoreDock: panel.ignoreDock === true,
          order: existing?.order ?? this._orderCounter++,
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
      else this._observeElement(entry.card);
    }
    for (const [id, entry] of previous ?? []) {
      if (entries.get(id) === entry) continue;
      if (!this._isObservedElsewhere(entry.card, new Map(), null)) {
        this._unobserveElement(entry.card);
      }
      this._lastApplied.delete(entry.card);
      this._lastClipped.delete(entry.card);
      disposeEntry(entry);
    }
    this.host.hidden = this.owners.size === 0;
    this._roStreak = 0;
    this.layout();
  }

  _clearManagedPlacement(el, { isCard = false } = {}) {
    if (!el) return;
    const prev = this._lastApplied.get(el);
    const hasAttr = el.getAttribute?.('data-planner-managed') === 'true'
      || el.getAttribute?.('data-planner-card') === 'true'
      || el.getAttribute?.('data-planner-disclosure') === 'true';
    if (!prev && !hasAttr) return;

    if (isCard) {
      el.removeAttribute?.('data-planner-card');
    } else {
      el.removeAttribute?.('data-planner-managed');
      el.removeAttribute?.('data-planner-position');
      el.removeAttribute?.('data-planner-span');
    }
    el.removeAttribute?.('data-planner-disclosure');
    el.removeAttribute?.('data-planner-edge');
    el.style?.removeProperty?.('--planner-left');
    el.style?.removeProperty?.('--planner-top');
    el.style?.removeProperty?.('--planner-bottom');
    el.style?.removeProperty?.('--planner-width');
    el.style?.removeProperty?.('--planner-max-width');
    el.style?.removeProperty?.('--planner-max-height');
    this._lastApplied.delete(el);
    this._lastClipped.delete(el);
  }

  _clearAllManagedPlacements() {
    for (const map of this.elementOwners.values()) {
      for (const entry of map.values()) {
        this._clearManagedPlacement(entry.element);
      }
    }
    for (const map of this.owners.values()) {
      for (const entry of map.values()) {
        this._clearManagedPlacement(entry.card, { isCard: true });
      }
    }
    this._clearManagedPlacement(this.disclosure);
    this._lastCommittedSignature = null;
  }

  _applyElementPlacement(el, placement, {
    spanMode = 'intrinsic',
    isCard = false,
    isDisclosure = false,
    forceWrite = false,
    viewportHeight = null,
  } = {}) {
    const isBottom = !isDisclosure && isBottomPosition(placement.position) && Number.isFinite(viewportHeight);
    const next = {
      position: placement.position,
      span: spanMode === 'full' ? 'full' : 'intrinsic',
      edge: isBottom ? 'bottom' : 'top',
      left: Math.round(placement.left),
      top: Math.round(placement.top),
      bottom: isBottom ? Math.max(0, Math.round(viewportHeight - placement.bottom)) : null,
      width: spanMode === 'full' ? Math.round(placement.width) : null,
      maxWidth: Number.isFinite(placement.maxWidth) ? Math.round(placement.maxWidth) : null,
      maxHeight: Number.isFinite(placement.maxHeight) ? Math.round(placement.maxHeight) : null,
    };

    const prev = this._lastApplied.get(el);
    const expectedAttr = isDisclosure ? 'data-planner-disclosure' : isCard ? 'data-planner-card' : 'data-planner-managed';
    const edgeOk = isBottom
      ? el.getAttribute?.('data-planner-edge') === 'bottom'
      : el.getAttribute?.('data-planner-edge') == null;
    const same = snapshotEquals(prev, next) && el.getAttribute?.(expectedAttr) === 'true' && edgeOk;
    if (same && !forceWrite) {
      return false;
    }

    if (isDisclosure) {
      el.setAttribute?.('data-planner-disclosure', 'true');
      el.setAttribute?.('data-planner-position', next.position);
    } else if (isCard) {
      el.setAttribute?.('data-planner-card', 'true');
    } else {
      el.setAttribute?.('data-planner-managed', 'true');
      el.setAttribute?.('data-planner-position', next.position);
      el.setAttribute?.('data-planner-span', next.span);
    }

    if (isBottom) {
      el.setAttribute?.('data-planner-edge', 'bottom');
      el.style.setProperty('--planner-bottom', `${next.bottom}px`);
    } else {
      el.removeAttribute?.('data-planner-edge');
      el.style.removeProperty('--planner-bottom');
    }

    el.style.setProperty('--planner-left', `${next.left}px`);
    el.style.setProperty('--planner-top', `${next.top}px`);
    if (next.width !== null) el.style.setProperty('--planner-width', `${next.width}px`);
    else el.style.removeProperty('--planner-width');

    if (next.maxWidth !== null) el.style.setProperty('--planner-max-width', `${next.maxWidth}px`);
    else el.style.removeProperty('--planner-max-width');

    if (next.maxHeight !== null) el.style.setProperty('--planner-max-height', `${next.maxHeight}px`);
    else el.style.removeProperty('--planner-max-height');

    this._lastApplied.set(el, next);
    this._lastClipped.set(el, {
      width: Boolean(placement.clippedWidth),
      height: Boolean(placement.clippedHeight),
      span: next.span,
    });
    return !same;
  }

  _publishSafePlayfield(doc, playfield) {
    this._safePlayfield = { ...playfield };
    const rootStyle = doc.documentElement?.style;
    if (!rootStyle) return;
    const next = {
      top: Math.round(playfield.top),
      right: Math.round(playfield.right),
      bottom: Math.round(playfield.bottom),
      left: Math.round(playfield.left),
    };
    const prev = this._lastPlayfieldVars;
    if (prev && prev.top === next.top && prev.right === next.right && prev.bottom === next.bottom && prev.left === next.left) {
      return;
    }
    this._lastPlayfieldVars = next;
    rootStyle.setProperty('--flight-safe-top', `${next.top}px`);
    rootStyle.setProperty('--flight-safe-right', `${next.right}px`);
    rootStyle.setProperty('--flight-safe-bottom', `${next.bottom}px`);
    rootStyle.setProperty('--flight-safe-left', `${next.left}px`);
    rootStyle.setProperty('--flight-panels-top', `${next.top}px`);
  }

  _resetSafePlayfield(doc) {
    this._safePlayfield = { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
    this._lastPlayfieldVars = null;
    const rootStyle = doc?.documentElement?.style;
    if (!rootStyle) return;
    rootStyle.removeProperty?.('--flight-safe-top');
    rootStyle.removeProperty?.('--flight-safe-right');
    rootStyle.removeProperty?.('--flight-safe-bottom');
    rootStyle.removeProperty?.('--flight-safe-left');
    rootStyle.removeProperty?.('--flight-panels-top');
  }

  layout({ fromResizeObserver = false } = {}) {
    if (this._inLayout) return;
    const doc = this.host.ownerDocument;
    const win = doc.defaultView ?? globalThis.window;
    if (this._rafId !== null && typeof (win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame) === 'function') {
      (win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame)(this._rafId);
      this._rafId = null;
    }
    this._pendingFromRo = false;
    if (!fromResizeObserver) {
      this._resetRoTracking();
    }

    this._inLayout = true;
    try {
      if (this._isActive && !this._isActive()) {
        this.disclosure.open = false;
        this._clearAllManagedPlacements();
        this._resetSafePlayfield(doc);
        this.host.removeAttribute?.('data-viewport-planner');
        this._lastLayoutCommitted = false;
        this._resetRoTracking();
        return;
      }

      const hasViewportDims = Boolean(
        win
        && Number.isFinite(win.innerWidth) && win.innerWidth > 0
        && Number.isFinite(win.innerHeight) && win.innerHeight > 0
        && doc.body,
      );

      if (!hasViewportDims) {
        this.host.removeAttribute?.('data-viewport-planner');
        this._lastCommittedSignature = null;
        this._resetSafePlayfield(doc);
        this._layoutStubDock();
        return;
      }

      this.host.setAttribute?.('data-viewport-planner', 'true');
      this._layoutViewport(doc, win, { fromResizeObserver });
    } finally {
      this._inLayout = false;
    }
  }

  _layoutStubDock() {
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

  _layoutViewport(doc, win, { fromResizeObserver = false } = {}) {
    const getStyle = typeof win.getComputedStyle === 'function'
      ? el => win.getComputedStyle(el)
      : (typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle : null);

    const insets = readSafeInsets(doc, getStyle);
    const viewport = {
      left: insets.left,
      top: insets.top,
      right: Math.max(insets.left, win.innerWidth - insets.right),
      bottom: Math.max(insets.top, win.innerHeight - insets.bottom),
    };
    const hostCssVisible = !this.host.hidden
      && (!getStyle || getStyle(this.host).display !== 'none');

    const focus = doc.activeElement;
    const solverItems = [];
    const managedItems = [];
    const restorePreMeasure = [];
    const hiddenManagedEls = [];
    const hiddenBottomCards = [];

    // Prepare managed elements: clear sticky clipping and update full-span width before measuring.
    const fullViewportWidth = Math.round(viewport.right - viewport.left);
    for (const [owner, map] of this.elementOwners) {
      for (const entry of map.values()) {
        const el = entry.element;
        if (!isManagedElementVisible(el, entry, getStyle)) {
          hiddenManagedEls.push(el);
          continue;
        }
        const prev = this._lastApplied.get(el);
        const spanMode = typeof entry.span === 'function' ? entry.span(el) : (entry.span === 'full' ? 'full' : 'intrinsic');
        const prevClip = this._lastClipped.get(el);
        let forceWrite = clearPreMeasureClipBounds(el, prev, prevClip, restorePreMeasure)
          || Boolean(prevClip && prevClip.span !== spanMode);
        if (prevClip && prevClip.span !== spanMode) {
          el.style?.removeProperty?.('--planner-width');
          el.setAttribute?.('data-planner-span', spanMode);
          restorePreMeasure.push(() => {
            if (prev?.width != null) el.style?.setProperty?.('--planner-width', `${prev.width}px`);
            else el.style?.removeProperty?.('--planner-width');
            if (prev?.span) el.setAttribute?.('data-planner-span', prev.span);
          });
        }
        if (spanMode === 'full' && el.getAttribute?.('data-planner-managed') === 'true') {
          const prevW = prev?.width;
          if (prevW !== fullViewportWidth) {
            el.style?.setProperty?.('--planner-width', `${fullViewportWidth}px`);
            forceWrite = true;
            restorePreMeasure.push(() => {
              if (prevW != null) el.style?.setProperty?.('--planner-width', `${prevW}px`);
              else el.style?.removeProperty?.('--planner-width');
            });
          }
        }
        managedItems.push({ owner, entry, el, spanMode, forceWrite });
      }
    }

    // Prepare dynamic panel cards if host is visible.
    const panelEntries = hostCssVisible
      ? [...this.owners.values()].flatMap(map => [...map.values()])
      : [];
    const bottomCenterCards = [];
    const dockCards = [];
    const forcedCards = new WeakSet();

    if (hostCssVisible) {
      for (const entry of panelEntries) {
        const { card } = entry;
        if (clearPreMeasureClipBounds(card, this._lastApplied.get(card), this._lastClipped.get(card), restorePreMeasure)) {
          forcedCards.add(card);
        }
        if (entry.overlap && entry.preferredPosition === 'bottom-center') {
          reparentCardWithRestore(card, this.bottomCenter, restorePreMeasure);
          bottomCenterCards.push(entry);
        } else {
          reparentCardWithRestore(card, this.row, restorePreMeasure);
          dockCards.push(entry);
        }
      }
    }

    // Read phase: measure natural bounding boxes once.
    for (const record of managedItems) {
      const { owner, entry, el, spanMode } = record;
      const rect = el.getBoundingClientRect?.();
      const width = Number.isFinite(entry.preferredWidth)
        ? entry.preferredWidth
        : Math.max(1, Math.ceil(rect?.width ?? 0));
      const height = Number.isFinite(entry.preferredHeight)
        ? entry.preferredHeight
        : Math.max(1, Math.ceil(rect?.height ?? 0));
      const pos = typeof entry.preferredPosition === 'function'
        ? entry.preferredPosition(el)
        : (entry.preferredPosition ?? 'top-right');
      const solverItem = {
        kind: 'element',
        record,
        id: `${owner}:${entry.id}`,
        priority: entry.priority ?? 0,
        preferredPosition: pos,
        fallbackPositions: entry.fallbackPositions,
        span: spanMode,
        layer: entry.layer ?? 'layout',
        spill: entry.spill ?? 'never',
        reservePlayfield: Boolean(entry.reservePlayfield),
        width,
        height,
        minWidth: Number.isFinite(entry.minWidth) ? entry.minWidth : Math.min(width, 160),
        minHeight: Number.isFinite(entry.minHeight) ? entry.minHeight : Math.min(height, 36),
        maxWidth: entry.maxWidth ?? Infinity,
        maxHeight: entry.maxHeight ?? Infinity,
        order: entry.order ?? 0,
      };
      record.solverItem = solverItem;
      solverItems.push(solverItem);
    }

    const cardRecords = [];
    if (hostCssVisible) {
      for (const entry of dockCards) {
        const { card, panel } = entry;
        const minWidth = resolveMinWidth(panel);
        if (typeof panel.minWidth === 'function') {
          const nextUiWidth = `${minWidth}px`;
          const prevUiWidth = card.style?.getPropertyValue?.('--flight-ui-width') ?? '';
          if (prevUiWidth !== nextUiWidth) {
            card.style?.setProperty?.('--flight-ui-width', nextUiWidth);
            restorePreMeasure.push(() => {
              if (prevUiWidth) card.style?.setProperty?.('--flight-ui-width', prevUiWidth);
              else card.style?.removeProperty?.('--flight-ui-width');
            });
          }
        }
        const rect = card.getBoundingClientRect?.();
        const measuredW = Math.ceil(rect?.width ?? 0);
        const measuredH = Math.ceil(rect?.height ?? 0);
        const width = Math.max(minWidth, measuredW || minWidth);
        const height = Math.max(36, measuredH || CARD_HEIGHT);
        const essential = resolveEssential(entry);
        const solverItem = {
          kind: 'card',
          entry,
          id: `card:${panel.id}`,
          priority: entry.priority ?? 0,
          essential,
          preferredPosition: entry.preferredPosition,
          fallbackPositions: entryIgnoresDock(entry) ? [] : undefined,
          layer: 'layout',
          spill: 'disclosure',
          reservePlayfield: Boolean(panel.reservePlayfield),
          width,
          height,
          minWidth,
          minHeight: Math.min(height, essential ? ESSENTIAL_CARD_HEIGHT : CARD_HEIGHT),
          order: entry.order ?? 0,
        };
        cardRecords.push({ entry, solverItem, bottomCenter: false });
        solverItems.push(solverItem);
      }

      for (const entry of bottomCenterCards) {
        const { card, panel } = entry;
        const hiddenCard = getStyle
          ? (getStyle(card).display === 'none'
            || (typeof card.getClientRects === 'function' && card.getClientRects().length === 0))
          : (card.children?.length > 0 && [...card.children].every(child => child.hidden));
        if (hiddenCard) {
          hiddenBottomCards.push(card);
          continue;
        }
        const rect = card.getBoundingClientRect?.();
        const rawMinW = typeof panel.minWidth === 'function' ? panel.minWidth() : (panel.minWidth ?? 240);
        const width = Math.max(1, Math.ceil(rect?.width ?? rawMinW));
        const height = Math.max(1, Math.ceil(rect?.height ?? 36));
        const solverItem = {
          kind: 'card',
          entry,
          id: `card:${panel.id}`,
          priority: entry.priority ?? 0,
          preferredPosition: 'bottom-center',
          layer: 'overlay',
          spill: 'never',
          width,
          height,
          minWidth: Math.min(width, 160),
          minHeight: Math.min(height, 28),
          order: entry.order ?? 0,
        };
        cardRecords.push({ entry, solverItem, bottomCenter: true });
        solverItems.push(solverItem);
      }
    }

    let disclosureSize;
    if (hostCssVisible && !this.disclosure.hidden) {
      const summaryRect = this.summary.getBoundingClientRect?.();
      if (summaryRect && summaryRect.width > 0 && summaryRect.height > 0) {
        disclosureSize = {
          width: Math.max(44, Math.ceil(summaryRect.width)),
          height: Math.max(44, Math.ceil(summaryRect.height)),
        };
      }
    }
    const result = planViewportLayout(solverItems, viewport, { gap: GAP, disclosureSize });
    const signature = buildLayoutSignature(solverItems, result, win.innerHeight);
    if (fromResizeObserver && signature === this._lastCommittedSignature) {
      unwindPreMeasureRestores(restorePreMeasure);
      this._lastLayoutAt = this._now();
      this._lastLayoutCommitted = false;
      this._resetRoTracking();
      return;
    }
    if (fromResizeObserver && this._awaitingRoEcho && (this._roSeenStates.get(signature) ?? 0) >= RO_MAX_SIGNATURE_VISITS) {
      unwindPreMeasureRestores(restorePreMeasure);
      this._lastLayoutAt = this._now();
      this._scheduleRoReset(win);
      return;
    }

    for (const el of hiddenManagedEls) this._clearManagedPlacement(el);
    for (const card of hiddenBottomCards) this._clearManagedPlacement(card, { isCard: true });
    if (!hostCssVisible) {
      this.disclosure.open = false;
      this.disclosure.hidden = true;
      this._clearManagedPlacement(this.disclosure);
    }

    this._publishSafePlayfield(doc, result.safePlayfield);

    let anyCommitted = false;

    // Commit managed elements.
    for (const record of managedItems) {
      const placement = result.placements.get(record.solverItem);
      if (!placement) {
        this._clearManagedPlacement(record.el);
        continue;
      }
      if (this._applyElementPlacement(record.el, placement, {
        spanMode: record.spanMode,
        forceWrite: record.forceWrite,
        viewportHeight: win.innerHeight,
      })) {
        anyCommitted = true;
      }
      record.entry.onPlace?.(placement, record.el);
    }

    // Commit dynamic cards & disclosure.
    if (hostCssVisible) {
      const collapsedSet = new Set(result.collapsed);
      const visibleDock = [];
      const collapsedDock = [];
      const positionsUsed = Object.fromEntries(DOCKED_POSITIONS.map(pos => [pos, false]));

      for (const { entry, solverItem, bottomCenter } of cardRecords) {
        if (bottomCenter) {
          const placement = result.placements.get(solverItem);
          if (placement) {
            if (this._applyElementPlacement(entry.card, placement, {
              isCard: true,
              forceWrite: forcedCards.has(entry.card),
              viewportHeight: win.innerHeight,
            })) anyCommitted = true;
            entry.card.style.setProperty('--flight-ui-position', placement.position);
            entry.card.style.setProperty('--flight-ui-stack-index', '0');
          }
          continue;
        }
        if (collapsedSet.has(solverItem)) {
          collapsedDock.push({ entry, solverItem });
        } else {
          const placement = result.placements.get(solverItem);
          if (placement) {
            if (DOCKED_POSITIONS.includes(placement.position)) positionsUsed[placement.position] = true;
            visibleDock.push({ entry, placement });
          } else {
            collapsedDock.push({ entry, solverItem });
          }
        }
      }

      for (const position of DOCKED_POSITIONS) {
        this.host.toggleAttribute(`data-${position}-used`, positionsUsed[position]);
      }
      this.host.toggleAttribute('data-disclosure-beside', false);

      this.disclosure.hidden = collapsedDock.length === 0;
      if (this.disclosure.hidden) {
        this.disclosure.open = false;
        this._clearManagedPlacement(this.disclosure);
      } else if (result.disclosureRect) {
        if (this._applyElementPlacement(this.disclosure, result.disclosureRect, { isDisclosure: true })) {
          anyCommitted = true;
        }
      }

      visibleDock.forEach(({ entry, placement }, index) => {
        const { card } = entry;
        const current = this.row.children[index];
        if (this._applyElementPlacement(card, placement, {
          isCard: true,
          forceWrite: forcedCards.has(card),
          viewportHeight: win.innerHeight,
        })) anyCommitted = true;
        card.style.setProperty('--flight-ui-position', placement.position);
        card.style.setProperty('--flight-ui-stack-index', '0');
        if (current !== card) this.row.insertBefore(card, current ?? null);
      });

      collapsedDock.forEach(({ entry }, index) => {
        const { card } = entry;
        const current = this.overflow.children[index];
        this._clearManagedPlacement(card, { isCard: true });
        card.style.removeProperty('--flight-ui-position');
        card.style.removeProperty('--flight-ui-stack-index');
        if (current !== card) this.overflow.insertBefore(card, current ?? null);
      });

      if (focus === this.summary && this.disclosure.hidden) {
        visibleDock[0]?.entry.card.focus({ preventScroll: true });
      } else if (this.host.contains(focus) && doc.activeElement !== focus) {
        const target = this.overflow.contains(focus) && !this.disclosure.open ? this.summary : focus;
        target.focus({ preventScroll: true });
      }
    }

    this._lastCommittedSignature = signature;
    this._lastLayoutAt = this._now();
    this._lastLayoutCommitted = anyCommitted;
    this._cancelRoReset();
    if (!anyCommitted) {
      this._awaitingRoEcho = false;
      this._roStreak = 0;
      this._roSeenStates.clear();
      return;
    }
    const nextVisits = (this._roSeenStates.get(signature) ?? 0) + 1;
    if (this._roSeenStates.has(signature)) {
      this._roSeenStates.delete(signature);
    } else if (this._roSeenStates.size >= RO_SEEN_LIMIT) {
      this._roSeenStates.delete(this._roSeenStates.keys().next().value);
    }
    this._roSeenStates.set(signature, nextVisits);
    this._awaitingRoEcho = true;
    this._scheduleRoReset(win);
  }

  dispose() {
    const doc = this.host?.ownerDocument;
    const win = doc?.defaultView ?? globalThis.window;
    const cancel = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    if (this._rafId !== null && typeof cancel === 'function') {
      cancel(this._rafId);
      this._rafId = null;
    }
    this._pendingFromRo = false;
    this._resetRoTracking();
    if (typeof win?.removeEventListener === 'function') {
      win.removeEventListener('resize', this._onWindowResize);
    }
    this.host?.removeEventListener?.('keydown', this._onHostKeydown);
    this._unbindSummary?.();
    this._unbindSummary = null;
    this.observer?.disconnect?.();
    this._observedElements.clear();
    this._mutationObserver?.disconnect?.();
    this._clearAllManagedPlacements();
    this._resetSafePlayfield(doc);
    for (const map of this.owners.values()) {
      for (const entry of map.values()) {
        this._lastApplied.delete(entry.card);
        this._lastClipped.delete(entry.card);
        disposeEntry(entry);
      }
    }
    this.owners.clear();
    this.elementOwners.clear();
    this.disclosure.open = false;
    this.disclosure.hidden = true;
    this.host.hidden = true;
    this.host.removeAttribute?.('data-viewport-planner');
  }
}
