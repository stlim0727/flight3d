export const FLIGHT_UI_POSITIONS = Object.freeze([
  'top-strip',
  'top-left',
  'top-center',
  'top-right',
  'bottom-strip',
  'bottom-left',
  'bottom-center',
  'bottom-right',
  'left-edge',
  'right-edge',
]);

export const DEFAULT_GAP = 6;
const DOCK_BAND_POSITIONS = Object.freeze(['top-center', 'top-left', 'top-right']);
const DEFAULT_DISCLOSURE_SIZE = Object.freeze({ width: 160, height: 44 });
const EPSILON = 0.01;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function isTopPosition(position) {
  return position === 'top-strip' || position === 'top-left' || position === 'top-center' || position === 'top-right';
}

function isBottomPosition(position) {
  return position === 'bottom-strip' || position === 'bottom-left' || position === 'bottom-center' || position === 'bottom-right';
}

function isSidePosition(position) {
  return position === 'left-edge' || position === 'right-edge';
}

function horizontalOverlap(rect, left, right, gap) {
  return rect.left - gap < right - EPSILON && rect.right + gap > left + EPSILON;
}

function rectsOverlap(a, b, gap = 0) {
  return a.left < b.right + gap - EPSILON
    && a.right + gap - EPSILON > b.left
    && a.top < b.bottom + gap - EPSILON
    && a.bottom + gap - EPSILON > b.top;
}

function subtractIntervals(rangeStart, rangeEnd, blockers) {
  if (rangeEnd - rangeStart <= 0.5) return [];
  const merged = [];
  const sorted = blockers
    .map(({ start, end }) => ({
      start: Math.max(rangeStart, start),
      end: Math.min(rangeEnd, end),
    }))
    .filter(interval => interval.end > interval.start + EPSILON)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end + EPSILON) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }

  const free = [];
  let cursor = rangeStart;
  for (const block of merged) {
    if (block.start - cursor > 0.5) {
      free.push({ start: cursor, end: block.start, size: block.start - cursor });
    }
    cursor = Math.max(cursor, block.end);
  }
  if (rangeEnd - cursor > 0.5) {
    free.push({ start: cursor, end: rangeEnd, size: rangeEnd - cursor });
  }
  return free;
}

function freeHorizontalSpans(boundsLeft, boundsRight, occupied, yTop, yBottom, gap) {
  const blockers = [];
  for (const rect of occupied) {
    if (rect.top - gap < yBottom - EPSILON && rect.bottom + gap > yTop + EPSILON) {
      blockers.push({ start: rect.left - gap, end: rect.right + gap });
    }
  }
  return subtractIntervals(boundsLeft, boundsRight, blockers)
    .map(({ start, end, size }) => ({ left: start, right: end, width: size }));
}

function freeVerticalSpans(boundsTop, boundsBottom, occupied, xLeft, xRight, gap) {
  const blockers = [];
  for (const rect of occupied) {
    if (horizontalOverlap(rect, xLeft, xRight, gap)) {
      blockers.push({ start: rect.top - gap, end: rect.bottom + gap });
    }
  }
  return subtractIntervals(boundsTop, boundsBottom, blockers)
    .map(({ start, end, size }) => ({ top: start, bottom: end, height: size }));
}

function pickHorizontalPlacement(spans, item, position, bounds, minW) {
  const eligible = spans.filter(span => span.width >= minW - EPSILON);
  if (eligible.length === 0) return null;

  const targetW = Math.max(minW, item.width);
  const maxAllowedW = Number.isFinite(item.maxWidth) ? item.maxWidth : Infinity;

  if (position === 'top-strip' || position === 'bottom-strip') {
    if (item.span === 'full') {
      const span = eligible.reduce((best, curr) =>
        (curr.width > best.width + EPSILON ? curr : best), eligible[0]);
      const width = Math.min(span.width, maxAllowedW);
      return { left: span.left, width, spanWidth: span.width };
    }
    const span = eligible[0];
    const width = Math.min(targetW, maxAllowedW, span.width);
    return { left: span.left, width, spanWidth: span.width };
  }

  if (position === 'top-left' || position === 'bottom-left') {
    const span = eligible[0];
    const width = Math.min(targetW, maxAllowedW, span.width);
    return { left: span.left, width, spanWidth: span.width };
  }

  if (position === 'top-right' || position === 'bottom-right') {
    const span = eligible[eligible.length - 1];
    const width = Math.min(targetW, maxAllowedW, span.width);
    return { left: span.right - width, width, spanWidth: span.width };
  }

  const centerX = (bounds.left + bounds.right) / 2;
  const distToSpan = span => (centerX < span.left ? span.left - centerX : centerX > span.right ? centerX - span.right : 0);
  const span = eligible.reduce((best, curr) => {
    const dCurr = distToSpan(curr);
    const dBest = distToSpan(best);
    if (Math.abs(dCurr - dBest) > EPSILON) return dCurr < dBest ? curr : best;
    return curr.width > best.width + EPSILON ? curr : best;
  }, eligible[0]);
  const width = Math.min(targetW, maxAllowedW, span.width);
  const left = clamp(centerX - width / 2, span.left, span.right - width);
  return { left, width, spanWidth: span.width };
}

function dedupeSortedAsc(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const out = [];
  for (const val of sorted) {
    if (out.length === 0 || val - out[out.length - 1] > EPSILON) out.push(val);
  }
  return out;
}

function dedupeSortedDesc(values) {
  const sorted = [...values].sort((a, b) => b - a);
  const out = [];
  for (const val of sorted) {
    if (out.length === 0 || out[out.length - 1] - val > EPSILON) out.push(val);
  }
  return out;
}

function tryPlaceTop(item, position, occupied, bounds, gap, minW, minH) {
  const candidates = dedupeSortedAsc([
    bounds.top,
    ...occupied.map(rect => rect.bottom + gap),
  ]).filter(y => y >= bounds.top - EPSILON && y + minH <= bounds.bottom + EPSILON);

  for (const y of candidates) {
    const spans = freeHorizontalSpans(bounds.left, bounds.right, occupied, y, y + minH, gap);
    const picked = pickHorizontalPlacement(spans, item, position, bounds, minW);
    if (!picked) continue;

    const { left, width, spanWidth } = picked;
    const right = left + width;

    let ceilingBottom = bounds.bottom;
    for (const rect of occupied) {
      if (rect.bottom > y + EPSILON && rect.top >= y - EPSILON && horizontalOverlap(rect, left, right, gap)) {
        ceilingBottom = Math.min(ceilingBottom, rect.top - gap);
      }
    }
    const maxAvailH = ceilingBottom - y;
    if (maxAvailH < minH - EPSILON) continue;

    const maxAllowedH = Number.isFinite(item.maxHeight) ? item.maxHeight : Infinity;
    const height = clamp(item.height, minH, Math.min(maxAvailH, maxAllowedH));
    const rect = {
      left,
      top: y,
      right,
      bottom: y + height,
      width,
      height,
      maxWidth: Math.min(spanWidth, Number.isFinite(item.maxWidth) ? item.maxWidth : spanWidth),
      maxHeight: Math.min(maxAvailH, maxAllowedH),
      position,
      clippedWidth: width < item.width - 0.5,
      clippedHeight: height < item.height - 0.5,
    };
    if (occupied.some(existing => rectsOverlap(rect, existing, gap))) continue;
    return rect;
  }
  return null;
}

function tryPlaceBottom(item, position, occupied, bounds, gap, minW, minH) {
  const candidates = dedupeSortedDesc([
    bounds.bottom,
    ...occupied.map(rect => rect.top - gap),
  ]).filter(bottomEdge => bottomEdge <= bounds.bottom + EPSILON && bottomEdge - minH >= bounds.top - EPSILON);

  for (const bottomEdge of candidates) {
    const spans = freeHorizontalSpans(bounds.left, bounds.right, occupied, bottomEdge - minH, bottomEdge, gap);
    const picked = pickHorizontalPlacement(spans, item, position, bounds, minW);
    if (!picked) continue;

    const { left, width, spanWidth } = picked;
    const right = left + width;

    let floorTop = bounds.top;
    for (const rect of occupied) {
      if (rect.top < bottomEdge - EPSILON && rect.bottom <= bottomEdge + EPSILON && horizontalOverlap(rect, left, right, gap)) {
        floorTop = Math.max(floorTop, rect.bottom + gap);
      }
    }
    const maxAvailH = bottomEdge - floorTop;
    if (maxAvailH < minH - EPSILON) continue;

    const maxAllowedH = Number.isFinite(item.maxHeight) ? item.maxHeight : Infinity;
    const height = clamp(item.height, minH, Math.min(maxAvailH, maxAllowedH));
    const top = bottomEdge - height;
    const rect = {
      left,
      top,
      right,
      bottom: bottomEdge,
      width,
      height,
      maxWidth: Math.min(spanWidth, Number.isFinite(item.maxWidth) ? item.maxWidth : spanWidth),
      maxHeight: Math.min(maxAvailH, maxAllowedH),
      position,
      clippedWidth: width < item.width - 0.5,
      clippedHeight: height < item.height - 0.5,
    };
    if (occupied.some(existing => rectsOverlap(rect, existing, gap))) continue;
    return rect;
  }
  return null;
}

function tryPlaceSide(item, position, occupied, bounds, gap, minW, minH) {
  const availW = Math.max(0, bounds.right - bounds.left);
  if (availW < minW - EPSILON) return null;
  const maxAllowedW = Number.isFinite(item.maxWidth) ? item.maxWidth : Infinity;
  const width = Math.min(Math.max(minW, item.width), maxAllowedW, availW);
  const left = position === 'left-edge' ? bounds.left : bounds.right - width;
  const right = left + width;

  const vSpans = freeVerticalSpans(bounds.top, bounds.bottom, occupied, left, right, gap)
    .filter(span => span.height >= minH - EPSILON);
  if (vSpans.length === 0) return null;

  const centerY = (bounds.top + bounds.bottom) / 2;
  const maxAllowedH = Number.isFinite(item.maxHeight) ? item.maxHeight : Infinity;
  let best = null;
  let bestDist = Infinity;

  for (const span of vSpans) {
    const height = clamp(item.height, minH, Math.min(span.height, maxAllowedH));
    const top = clamp(centerY - height / 2, span.top, span.bottom - height);
    const rectCenter = top + height / 2;
    const dist = Math.abs(rectCenter - centerY);
    if (dist < bestDist - EPSILON) {
      bestDist = dist;
      best = {
        left,
        top,
        right,
        bottom: top + height,
        width,
        height,
        maxWidth: Math.min(availW, maxAllowedW),
        maxHeight: Math.min(span.height, maxAllowedH),
        position,
        clippedWidth: width < item.width - 0.5,
        clippedHeight: height < item.height - 0.5,
      };
    }
  }
  return best;
}

function tryPlaceAtPosition(item, position, occupied, bounds, gap, minW, minH) {
  if (isTopPosition(position)) return tryPlaceTop(item, position, occupied, bounds, gap, minW, minH);
  if (isBottomPosition(position)) return tryPlaceBottom(item, position, occupied, bounds, gap, minW, minH);
  if (isSidePosition(position)) return tryPlaceSide(item, position, occupied, bounds, gap, minW, minH);
  return tryPlaceTop(item, 'top-right', occupied, bounds, gap, minW, minH);
}

function normalizeItem(raw, index) {
  const preferredPosition = FLIGHT_UI_POSITIONS.includes(raw?.preferredPosition)
    ? raw.preferredPosition
    : 'top-right';
  const spill = raw?.spill === 'never' ? 'never' : 'disclosure';
  const layer = raw?.layer === 'overlay' ? 'overlay' : 'layout';
  const width = Math.max(1, Number.isFinite(raw?.width) ? raw.width : (raw?.minWidth ?? 240));
  const height = Math.max(1, Number.isFinite(raw?.height) ? raw.height : (raw?.minHeight ?? 44));
  const minWidth = Math.max(1, Number.isFinite(raw?.minWidth) ? raw.minWidth : Math.min(width, 160));
  const minHeight = Math.max(1, Number.isFinite(raw?.minHeight) ? raw.minHeight : Math.min(height, 36));
  const fallbackPositions = Array.isArray(raw?.fallbackPositions)
    ? raw.fallbackPositions.filter(pos => FLIGHT_UI_POSITIONS.includes(pos) && pos !== preferredPosition)
    : spill === 'disclosure' && DOCK_BAND_POSITIONS.includes(preferredPosition)
      ? DOCK_BAND_POSITIONS.filter(pos => pos !== preferredPosition)
      : [];

  return {
    raw,
    id: raw?.id ?? `item-${index}`,
    priority: Number.isFinite(raw?.priority) ? raw.priority : 0,
    essential: Boolean(raw?.essential),
    reservePlayfield: Boolean(raw?.reservePlayfield),
    preferredPosition,
    fallbackPositions,
    span: raw?.span === 'full' ? 'full' : 'intrinsic',
    layer,
    spill,
    width,
    height,
    minWidth,
    minHeight,
    maxWidth: Number.isFinite(raw?.maxWidth) ? Math.max(1, raw.maxWidth) : Infinity,
    maxHeight: Number.isFinite(raw?.maxHeight) ? Math.max(1, raw.maxHeight) : Infinity,
    order: Number.isFinite(raw?.order) ? raw.order : index,
  };
}

function tryPlaceWithFallbacks(item, occupied, bounds, gap) {
  const candidates = [item.preferredPosition, ...item.fallbackPositions];
  for (const position of candidates) {
    const placed = tryPlaceAtPosition(item, position, occupied, bounds, gap, item.minWidth, item.minHeight);
    if (placed) return placed;
  }
  return null;
}

function placePinnedSafetyFallback(item, occupied, viewport, bounds, gap) {
  const vpW = Math.max(1, viewport.right - viewport.left);
  const vpH = Math.max(1, viewport.bottom - viewport.top);
  const relaxedMinW = Math.min(item.minWidth, vpW, 120);
  const relaxedMinH = Math.min(item.minHeight, vpH, 36);
  const candidates = [item.preferredPosition, ...item.fallbackPositions];

  for (const position of candidates) {
    const placed = tryPlaceAtPosition(item, position, occupied, bounds, gap, relaxedMinW, relaxedMinH);
    if (placed) return placed;
  }
  for (const position of candidates) {
    const placed = tryPlaceAtPosition(item, position, occupied, viewport, gap, relaxedMinW, relaxedMinH);
    if (placed) return placed;
  }

  const width = Math.min(item.width, item.maxWidth, vpW);
  const height = Math.min(item.height, item.maxHeight, vpH);
  const pos = item.preferredPosition;
  let left = viewport.left;
  if (pos === 'top-right' || pos === 'bottom-right' || pos === 'right-edge') {
    left = viewport.right - width;
  } else if (pos === 'top-center' || pos === 'bottom-center') {
    left = viewport.left + (vpW - width) / 2;
  }
  let top = bounds.top;
  if (isBottomPosition(pos)) top = Math.max(viewport.top, viewport.bottom - height);
  else if (isSidePosition(pos)) top = viewport.top + (vpH - height) / 2;

  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    maxWidth: vpW,
    maxHeight: vpH,
    position: pos,
    clippedWidth: width < item.width - 0.5,
    clippedHeight: height < item.height - 0.5,
  };
}

function computeSafePlayfield(occupied, viewport, gap) {
  let top = viewport.top;
  let bottom = viewport.bottom;
  for (const rect of occupied) {
    if (!rect.reservePlayfield) continue;
    if (isTopPosition(rect.position)) top = Math.max(top, rect.bottom + gap);
    else if (isBottomPosition(rect.position)) bottom = Math.min(bottom, rect.top - gap);
  }
  if (bottom <= top) bottom = viewport.bottom;
  const vpWidth = Math.max(0, viewport.right - viewport.left);
  return {
    top,
    right: viewport.right,
    bottom,
    left: viewport.left,
    width: vpWidth,
    height: Math.max(0, bottom - top),
  };
}

function computeDockBounds(occupied, viewport, gap, explicitDockMaxBottom) {
  const playfield = computeSafePlayfield(occupied, viewport, gap);
  const vpHeight = Math.max(0, viewport.bottom - viewport.top);
  const defaultMaxBottom = vpHeight <= 220
    ? viewport.bottom
    : Math.min(playfield.bottom, playfield.top + Math.min(200, Math.max(110, vpHeight * 0.35)));
  const dockMaxBottom = Number.isFinite(explicitDockMaxBottom)
    ? Math.min(viewport.bottom, explicitDockMaxBottom)
    : defaultMaxBottom;
  return {
    left: viewport.left,
    top: viewport.top,
    right: viewport.right,
    bottom: Math.max(viewport.top, dockMaxBottom),
  };
}

function runLayoutQueue(sortedLayout, viewport, gap, disclosureSize, explicitDockMaxBottom) {
  const firstDockIdx = sortedLayout.findIndex(item => item.spill !== 'never');

  const execute = (startIdx, initialOccupied, initialPlacements, reserveDisclosure) => {
    const occupied = [...initialOccupied];
    const placements = new Map(initialPlacements);
    const collapsed = [];
    let disclosureRect = null;
    let disclosureFitInDock = true;

    if (reserveDisclosure) {
      const dockBounds = computeDockBounds(occupied, viewport, gap, explicitDockMaxBottom);
      const discItem = normalizeItem({
        id: '__disclosure__',
        width: disclosureSize.width,
        height: disclosureSize.height,
        minWidth: Math.min(disclosureSize.width, Math.max(1, dockBounds.right - dockBounds.left)),
        minHeight: Math.min(disclosureSize.height, Math.max(1, viewport.bottom - viewport.top)),
        preferredPosition: 'top-right',
        fallbackPositions: ['top-left', 'top-center'],
        spill: 'never',
      }, -1);
      disclosureRect = tryPlaceWithFallbacks(discItem, occupied, dockBounds, gap);
      disclosureFitInDock = Boolean(disclosureRect);
      disclosureRect ??= tryPlaceWithFallbacks(discItem, occupied, viewport, gap);
      if (disclosureRect) {
        occupied.push({ ...disclosureRect, id: '__disclosure__', priority: 0, reservePlayfield: false });
      }
    }

    const dockSnapshots = new Map();
    let firstCollapsedIdx = -1;
    for (let i = startIdx; i < sortedLayout.length; i++) {
      const item = sortedLayout[i];
      if (item.spill === 'never') {
        const placed = tryPlaceWithFallbacks(item, occupied, viewport, gap)
          ?? placePinnedSafetyFallback(item, occupied, viewport, viewport, gap);
        occupied.push({
          ...placed,
          id: item.id,
          priority: item.priority,
          reservePlayfield: item.reservePlayfield,
        });
        placements.set(item.raw, placed);
      } else {
        dockSnapshots.set(i, {
          occupied: [...occupied],
          placements: new Map(placements),
        });
        const dockBounds = computeDockBounds(occupied, viewport, gap, explicitDockMaxBottom);
        const placed = tryPlaceWithFallbacks(item, occupied, dockBounds, gap);
        if (placed) {
          occupied.push({
            ...placed,
            id: item.id,
            priority: item.priority,
            reservePlayfield: item.reservePlayfield,
          });
          placements.set(item.raw, placed);
        } else {
          if (firstCollapsedIdx === -1) firstCollapsedIdx = i;
          collapsed.push(item.raw);
        }
      }
    }

    return { occupied, placements, collapsed, disclosureRect, disclosureFitInDock, dockSnapshots, firstCollapsedIdx };
  };

  const first = execute(0, [], new Map(), false);
  if (first.collapsed.length === 0 || firstDockIdx === -1) return first;

  // Preserve higher-priority cards already placed before the first collapsed card when reserving disclosure;
  // only roll back earlier cards if disclosure cannot fit within dock bounds alongside them.
  const candidateIndices = [...first.dockSnapshots.keys()]
    .filter(idx => idx <= first.firstCollapsedIdx)
    .reverse();

  let fallbackResult = null;
  for (const idx of candidateIndices) {
    const snap = first.dockSnapshots.get(idx);
    const attempt = execute(idx, snap.occupied, snap.placements, true);
    if (!fallbackResult) fallbackResult = attempt;
    if (attempt.disclosureRect && attempt.disclosureFitInDock) return attempt;
  }
  return fallbackResult ?? execute(firstDockIdx, [], new Map(), true);
}

/**
 * Pure priority-based 2D free-space layout solver. Blind to specific UI identities:
 * every item supplies its own priority, preferredPosition, span, layer, spill, and reservePlayfield.
 */
export function planViewportLayout(items = [], viewport = {}, options = {}) {
  const left = Number.isFinite(viewport?.left) ? viewport.left : 0;
  const top = Number.isFinite(viewport?.top) ? viewport.top : 0;
  const right = Number.isFinite(viewport?.right) ? viewport.right : Math.max(left, viewport?.width ?? 0);
  const bottom = Number.isFinite(viewport?.bottom) ? viewport.bottom : Math.max(top, viewport?.height ?? 0);
  const vp = {
    left,
    top,
    right: Math.max(left, right),
    bottom: Math.max(top, bottom),
  };
  const gap = Number.isFinite(options.gap) ? options.gap : DEFAULT_GAP;
  const disclosureSize = options.disclosureSize ?? DEFAULT_DISCLOSURE_SIZE;

  const normalized = items.map(normalizeItem);
  const sortedLayout = normalized
    .filter(item => item.layer !== 'overlay')
    .sort((a, b) => (b.priority - a.priority)
      || (Number(b.essential) - Number(a.essential))
      || (a.order - b.order));
  const sortedOverlay = normalized
    .filter(item => item.layer === 'overlay')
    .sort((a, b) => (b.priority - a.priority) || (a.order - b.order));

  const layoutResult = runLayoutQueue(
    sortedLayout, vp, gap, disclosureSize, options.dockMaxBottom,
  );
  const placements = new Map(layoutResult.placements);
  const placedOverlays = [];

  for (const item of sortedOverlay) {
    const blockers = [
      ...layoutResult.occupied.filter(rect => rect.priority > item.priority),
      ...placedOverlays,
    ];
    const placed = tryPlaceWithFallbacks(item, blockers, vp, gap)
      ?? placePinnedSafetyFallback(item, blockers, vp, vp, gap);
    placedOverlays.push({ ...placed, id: item.id, priority: item.priority });
    placements.set(item.raw, placed);
  }

  return {
    placements,
    collapsed: layoutResult.collapsed,
    disclosureRect: layoutResult.disclosureRect,
    occupied: layoutResult.occupied,
    overlayOccupied: placedOverlays,
    safePlayfield: computeSafePlayfield(layoutResult.occupied, vp, gap),
  };
}
