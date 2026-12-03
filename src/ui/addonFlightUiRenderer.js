import { bindText, getLanguage, onLanguageChange, t } from '../i18n/index.js';
import { resolveLocalizedText } from '../addons/flightUiControllerProtocol.js';

function resolveLines(spec, locale) {
  if (Array.isArray(spec.lines)) {
    return spec.lines.filter(item => typeof item === 'string' && item.trim());
  }
  if (spec.text !== undefined) {
    const resolved = resolveLocalizedText(spec.text, locale);
    return resolved.split('\n').map(line => line.trim()).filter(Boolean);
  }
  return [];
}

function setClass(el, className, active) {
  if (!el?.classList) return;
  if (active) el.classList.add(className);
  else el.classList.remove(className);
}

/**
 * Shared declarative panel renderer for both static `scenario.flightUi`
 * declarations and QuickJS-driven `scenario.uiController` commands.
 */
export function createDeclarativeFlightUiPanel(initialSpec, {
  flightUi = null,
  onAction = null,
  onFoldChange = null,
  initialFolded = false,
} = {}) {
  let spec = {
    ...initialSpec,
    foldable: initialSpec?.foldable === true,
  };
  let folded = spec.foldable ? Boolean(initialFolded) : false;
  let disposed = false;

  let card = null;
  let headingEl = null;
  let root = null;
  let header = null;
  let foldBtn = null;
  let foldGlyph = null;
  let detailsEl = null;
  let linesEl = null;
  let actionsEl = null;
  let baseUnbinds = [];
  const lineElements = [];
  const buttonMap = new Map();

  const clearBaseUnbinds = () => {
    for (const unbind of baseUnbinds) unbind();
    baseUnbinds = [];
  };

  const syncFoldUi = () => {
    const isFoldable = Boolean(spec.foldable);
    const activeFold = isFoldable && folded;
    setClass(card, 'flight-ui-foldable', isFoldable);
    setClass(card, 'is-folded', activeFold);
    if (header) header.hidden = !isFoldable;
    if (foldBtn) {
      foldBtn.hidden = !isFoldable;
      foldBtn.setAttribute('aria-expanded', String(!activeFold));
      setClass(foldBtn, 'is-folded', activeFold);
      const label = activeFold ? t('ui.unfold') : t('ui.fold');
      foldBtn.setAttribute('aria-label', label);
      foldBtn.setAttribute('title', label);
    }
    if (foldGlyph) foldGlyph.textContent = activeFold ? '▴' : '▾';
    if (detailsEl) detailsEl.hidden = activeFold;
  };

  const syncHeading = locale => {
    if (!headingEl) return;
    const nextTitle = resolveLocalizedText(spec.title, locale);
    if (headingEl.textContent !== nextTitle) headingEl.textContent = nextTitle;
  };

  const syncLines = locale => {
    if (!linesEl) return;
    const doc = linesEl.ownerDocument;
    const nextLines = resolveLines(spec, locale);
    while (lineElements.length > nextLines.length) {
      lineElements.pop().remove();
    }
    nextLines.forEach((value, index) => {
      let el = lineElements[index];
      if (!el) {
        el = doc.createElement('div');
        el.className = 'flight-ui-line';
        linesEl.append(el);
        lineElements.push(el);
      }
      if (el.textContent !== value) el.textContent = value;
    });
    linesEl.hidden = nextLines.length === 0;
  };

  const syncActions = locale => {
    if (!actionsEl) return;
    const doc = actionsEl.ownerDocument;
    const nextActions = Array.isArray(spec.actions) ? spec.actions : [];
    const nextIds = new Set(nextActions.map(action => action.id));
    for (const [id, record] of buttonMap) {
      if (nextIds.has(id)) continue;
      record.unbind();
      record.el.remove();
      buttonMap.delete(id);
    }
    nextActions.forEach((action, index) => {
      let record = buttonMap.get(action.id);
      if (!record) {
        const el = doc.createElement('button');
        el.type = 'button';
        el.className = 'btn';
        const entry = { id: action.id, spec: action, el, unbind: null };
        entry.unbind = bindText(el, () => resolveLocalizedText(entry.spec.label, getLanguage()));
        el.addEventListener('click', () => {
          if (disposed || entry.spec.disabled) return;
          onAction?.(entry.spec);
        });
        buttonMap.set(action.id, entry);
        record = entry;
      } else {
        record.spec = action;
        const label = resolveLocalizedText(action.label, locale);
        if (record.el.textContent !== label) record.el.textContent = label;
      }
      record.el.disabled = Boolean(action.disabled);
      setClass(record.el, 'is-primary', Boolean(action.primary));
      const current = actionsEl.children[index];
      if (current !== record.el) actionsEl.insertBefore(record.el, current ?? null);
    });
    actionsEl.hidden = nextActions.length === 0;
  };

  const syncAll = () => {
    const locale = getLanguage();
    syncHeading(locale);
    syncFoldUi();
    syncLines(locale);
    syncActions(locale);
  };

  const setFolded = nextFolded => {
    if (disposed || !spec.foldable) return;
    const value = Boolean(nextFolded);
    if (folded === value) return;
    folded = value;
    syncFoldUi();
    onFoldChange?.(folded);
    if (flightUi?.requestLayout) flightUi.requestLayout();
    else flightUi?.layout?.();
  };

  const update = nextSpec => {
    if (disposed || !nextSpec || typeof nextSpec !== 'object') return;
    const prevFoldable = Boolean(spec.foldable);
    const prevFolded = folded;
    const prevEssential = spec.essential === true;
    const prevMinWidth = spec.minWidth ?? 240;
    const prevLineCount = resolveLines(spec, getLanguage()).length;
    const prevActionKey = (spec.actions ?? []).map(a => a.id).join(',');

    spec = {
      ...spec,
      ...nextSpec,
      foldable: nextSpec.foldable === undefined ? prevFoldable : Boolean(nextSpec.foldable),
    };
    if (!spec.foldable) folded = false;

    const nextEssential = spec.essential === true;
    const nextMinWidth = spec.minWidth ?? 240;
    const nextLineCount = resolveLines(spec, getLanguage()).length;
    const nextActionKey = (spec.actions ?? []).map(a => a.id).join(',');

    syncAll();
    if (folded !== prevFolded) onFoldChange?.(folded);

    const structuralChange = prevFoldable !== Boolean(spec.foldable)
      || prevEssential !== nextEssential
      || prevMinWidth !== nextMinWidth
      || prevLineCount !== nextLineCount
      || prevActionKey !== nextActionKey;
    if (structuralChange) {
      if (flightUi?.requestLayout) flightUi.requestLayout();
      else flightUi?.layout?.();
    }
  };

  const panelDescriptor = {
    id: initialSpec?.id ?? 'addon-panel',
    essential: () => spec.essential === true,
    priority: Number.isSafeInteger(initialSpec?.priority) ? initialSpec.priority : 0,
    preferredPosition: initialSpec?.preferredPosition ?? 'top-right',
    overlap: initialSpec?.overlap === true,
    minWidth: () => (folded && spec.foldable ? 44 : (spec.minWidth ?? 240)),
    title: () => resolveLocalizedText(spec.title, getLanguage()),
    render: container => {
      const doc = container.ownerDocument;
      root = doc.createElement('div');
      root.className = 'addon-flight-ui-panel';

      header = doc.createElement('div');
      header.className = 'flight-ui-panel-header';
      foldBtn = doc.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'btn flight-ui-fold-btn';
      foldGlyph = doc.createElement('span');
      foldGlyph.className = 'fold-glyph';
      foldGlyph.setAttribute('aria-hidden', 'true');
      clearBaseUnbinds();
      baseUnbinds = [
        bindText(foldBtn, () => (folded ? t('ui.unfold') : t('ui.fold')), 'aria-label'),
        bindText(foldBtn, () => (folded ? t('ui.unfold') : t('ui.fold')), 'title'),
        bindText(foldGlyph, () => (folded ? '▴' : '▾')),
        onLanguageChange(locale => {
          if (disposed) return;
          const prevCount = lineElements.length;
          syncLines(locale);
          if (lineElements.length !== prevCount) {
            if (flightUi?.requestLayout) flightUi.requestLayout();
            else flightUi?.layout?.();
          }
        }),
      ];
      foldBtn.addEventListener('click', () => setFolded(!folded));
      header.append(foldBtn);

      detailsEl = doc.createElement('div');
      detailsEl.className = 'flight-ui-panel-details';
      linesEl = doc.createElement('div');
      linesEl.className = 'flight-ui-lines';
      linesEl.setAttribute('role', 'status');
      actionsEl = doc.createElement('div');
      actionsEl.className = 'flight-ui-actions';
      detailsEl.append(linesEl, actionsEl);

      root.append(header, detailsEl);
      container.append(root);
      syncAll();

      return () => {
        clearBaseUnbinds();
        lineElements.length = 0;
        for (const record of buttonMap.values()) record.unbind();
        buttonMap.clear();
        setClass(card, 'flight-ui-foldable', false);
        setClass(card, 'is-folded', false);
        card = null;
        headingEl = null;
        root.remove();
        root = null;
        header = null;
        foldBtn = null;
        foldGlyph = null;
        detailsEl = null;
        linesEl = null;
        actionsEl = null;
      };
    },
    onCard: nextCard => {
      card = nextCard;
      const firstChild = nextCard?.children?.[0];
      headingEl = firstChild?.tagName?.toLowerCase?.() === 'h2' ? firstChild : null;
      syncFoldUi();
    },
  };

  return {
    panelDescriptor,
    update,
    setFolded,
    isFolded: () => folded,
    dispose() {
      disposed = true;
      clearBaseUnbinds();
    },
  };
}
