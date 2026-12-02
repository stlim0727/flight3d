import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GAP, planViewportLayout } from '../src/ui/flightUiLayoutSolver.js';

function rectsOverlap(a, b, gap = 0) {
  return a.left < b.right + gap - 0.05
    && a.right + gap - 0.05 > b.left
    && a.top < b.bottom + gap - 0.05
    && a.bottom + gap - 0.05 > b.top;
}

function assertLayoutIntegrity(items, result, viewport, label = 'layout') {
  const layoutRects = [];
  for (const item of items) {
    if (item.layer === 'overlay') continue;
    const rect = result.placements.get(item);
    if (!rect) continue;
    assert.ok(rect.left >= viewport.left - 0.5, `${label} ${item.id} left=${rect.left} < ${viewport.left}`);
    assert.ok(rect.right <= viewport.right + 0.5, `${label} ${item.id} right=${rect.right} > ${viewport.right}`);
    assert.ok(rect.top >= viewport.top - 0.5, `${label} ${item.id} top=${rect.top} < ${viewport.top}`);
    assert.ok(rect.bottom <= viewport.bottom + 0.5, `${label} ${item.id} bottom=${rect.bottom} > ${viewport.bottom}`);
    layoutRects.push({ id: item.id, rect });
  }
  if (result.disclosureRect) {
    layoutRects.push({ id: '__disclosure__', rect: result.disclosureRect });
  }
  for (let i = 0; i < layoutRects.length; i += 1) {
    for (let j = i + 1; j < layoutRects.length; j += 1) {
      assert.equal(
        rectsOverlap(layoutRects[i].rect, layoutRects[j].rect, 0),
        false,
        `${label}: overlap between ${layoutRects[i].id} (${JSON.stringify(layoutRects[i].rect)}) and ${layoutRects[j].id} (${JSON.stringify(layoutRects[j].rect)})`,
      );
    }
  }
}

test('highest-priority top strip and bottom controls claim space first and define safePlayfield', () => {
  const viewport = { left: 8, top: 8, right: 1432, bottom: 892 };
  const topBar = {
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'full',
    width: 1424,
    height: 44,
    minWidth: 44,
    minHeight: 44,
    spill: 'never',
    reservePlayfield: true,
  };
  const touchLeft = {
    id: 'touch-left',
    priority: 9500,
    preferredPosition: 'bottom-left',
    width: 150,
    height: 150,
    minWidth: 48,
    minHeight: 80,
    spill: 'never',
    reservePlayfield: true,
  };
  const touchRight = {
    id: 'touch-right',
    priority: 9500,
    preferredPosition: 'bottom-right',
    width: 150,
    height: 150,
    minWidth: 48,
    minHeight: 80,
    spill: 'never',
    reservePlayfield: true,
  };
  const banner = {
    id: 'banner',
    priority: 1000,
    preferredPosition: 'top-center',
    essential: true,
    width: 440,
    height: 88,
    minWidth: 260,
    minHeight: 64,
    spill: 'disclosure',
  };
  const items = [banner, touchLeft, topBar, touchRight];
  const result = planViewportLayout(items, viewport);

  assertLayoutIntegrity(items, result, viewport, 'desktop-playfield');
  const topRect = result.placements.get(topBar);
  const leftRect = result.placements.get(touchLeft);
  const rightRect = result.placements.get(touchRight);
  const bannerRect = result.placements.get(banner);

  assert.equal(topRect.left, 8);
  assert.equal(topRect.top, 8);
  assert.equal(topRect.width, 1424);
  assert.equal(leftRect.bottom, 892);
  assert.equal(rightRect.bottom, 892);
  assert.equal(bannerRect.top, topRect.bottom + DEFAULT_GAP);
  assert.equal(result.safePlayfield.top, topRect.bottom + DEFAULT_GAP);
  assert.equal(result.safePlayfield.bottom, leftRect.top - DEFAULT_GAP);
});

test('detached top-right strip leaves left and center free on the same horizontal band', () => {
  const viewport = { left: 8, top: 8, right: 1272, bottom: 712 };
  const topBar = {
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'full',
    width: 1264,
    height: 44,
    spill: 'never',
    reservePlayfield: true,
  };
  const detached = {
    id: 'detached-toolbar',
    priority: 9800,
    preferredPosition: 'top-right',
    span: 'intrinsic',
    width: 240,
    height: 44,
    minWidth: 44,
    minHeight: 44,
    spill: 'never',
    reservePlayfield: true,
  };
  const leftPill = {
    id: 'left-pill',
    priority: 900,
    preferredPosition: 'top-left',
    width: 120,
    height: 36,
    minWidth: 64,
    minHeight: 28,
    spill: 'never',
  };
  const centerCard = {
    id: 'center-card',
    priority: 1000,
    preferredPosition: 'top-center',
    essential: true,
    width: 360,
    height: 88,
    minWidth: 260,
    minHeight: 64,
    spill: 'disclosure',
  };

  const items = [leftPill, centerCard, detached, topBar];
  const result = planViewportLayout(items, viewport);
  assertLayoutIntegrity(items, result, viewport, 'detached-row');

  const detachedRect = result.placements.get(detached);
  const leftRect = result.placements.get(leftPill);
  const centerRect = result.placements.get(centerCard);
  assert.equal(detachedRect.top, 58);
  assert.equal(leftRect.top, 58);
  assert.equal(centerRect.top, 58);
  assert.ok(centerRect.right + DEFAULT_GAP <= detachedRect.left + 0.05);
});

test('intrinsic top-strip lets top-right controls sit at y = edgeTop beside it, wrapping cleanly on 320px', () => {
  const mkTop = () => ({
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'intrinsic',
    width: 44,
    height: 44,
    minWidth: 44,
    minHeight: 44,
    spill: 'never',
    reservePlayfield: true,
  });
  const mkSpec = minWidth => ({
    id: 'spec-controls',
    priority: 500,
    essential: true,
    preferredPosition: 'top-right',
    width: 300,
    height: 96,
    minWidth,
    minHeight: 64,
    spill: 'disclosure',
  });

  for (const vp of [
    { left: 8, top: 8, right: 1432, bottom: 892 },
    { left: 8, top: 8, right: 382, bottom: 836 },
  ]) {
    const top = mkTop();
    const spec = mkSpec(300);
    const items = [top, spec];
    const result = planViewportLayout(items, vp);
    assertLayoutIntegrity(items, result, vp, `spectator-${vp.right}`);
    assert.equal(result.placements.get(top).top, vp.top);
    assert.equal(result.placements.get(spec).top, vp.top);
    assert.equal(result.placements.get(spec).right, vp.right);
  }

  const tightVp = { left: 8, top: 8, right: 312, bottom: 560 };
  const tightTop = mkTop();
  const tightSpec = mkSpec(260);
  const tightItems = [tightTop, tightSpec];
  const tightRes = planViewportLayout(tightItems, tightVp);
  assertLayoutIntegrity(tightItems, tightRes, tightVp, 'spectator-320');
  const specRect = tightRes.placements.get(tightSpec);
  assert.equal(specRect.top, tightVp.top + 44 + DEFAULT_GAP);
});

test('open popover + mission banner + multiple scenario cards spill excess cards cleanly via disclosure rollback', () => {
  const viewport = { left: 8, top: 8, right: 382, bottom: 836 };
  const topBar = {
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'full',
    width: 374,
    height: 92,
    spill: 'never',
    reservePlayfield: true,
  };
  const popover = {
    id: 'ap-popover',
    priority: 6000,
    preferredPosition: 'top-right',
    width: 296,
    height: 220,
    minWidth: 200,
    minHeight: 60,
    spill: 'never',
  };
  const banner = {
    id: 'mission-banner',
    priority: 1000,
    essential: true,
    preferredPosition: 'top-center',
    width: 340,
    height: 92,
    minWidth: 260,
    minHeight: 64,
    spill: 'disclosure',
  };
  const cards = [1, 2, 3].map(n => ({
    id: `addon-${n}`,
    priority: 100 - n,
    preferredPosition: 'top-right',
    width: 240,
    height: 88,
    minWidth: 220,
    minHeight: 64,
    spill: 'disclosure',
  }));
  const items = [topBar, popover, banner, ...cards];
  const result = planViewportLayout(items, viewport);

  assertLayoutIntegrity(items, result, viewport, 'portrait-disclosure');
  assert.ok(result.placements.has(popover), 'popover remains placed');
  assert.ok(result.collapsed.length >= 1, 'excess cards overflow into disclosure');
  assert.ok(result.disclosureRect, 'disclosure toggle rect reserved');
});

test('bottom panels and right-edge action clear touch controls when touch is ON vs anchoring directly when OFF', () => {
  const vp = { left: 8, top: 8, right: 836, bottom: 382 };
  const topBar = {
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'full',
    width: 828,
    height: 44,
    spill: 'never',
    reservePlayfield: true,
  };
  const touchLeft = {
    id: 'touch-left',
    priority: 9500,
    preferredPosition: 'bottom-left',
    width: 140,
    height: 140,
    minWidth: 48,
    minHeight: 80,
    spill: 'never',
    reservePlayfield: true,
  };
  const touchRight = {
    id: 'touch-right',
    priority: 9500,
    preferredPosition: 'bottom-right',
    width: 140,
    height: 140,
    minWidth: 48,
    minHeight: 80,
    spill: 'never',
    reservePlayfield: true,
  };
  const touchCenter = {
    id: 'touch-center',
    priority: 9490,
    preferredPosition: 'bottom-center',
    width: 140,
    height: 48,
    minWidth: 48,
    minHeight: 36,
    spill: 'never',
    reservePlayfield: true,
  };
  const povPanel = {
    id: 'pov-panel',
    priority: 5500,
    preferredPosition: 'bottom-right',
    width: 260,
    height: 140,
    minWidth: 180,
    minHeight: 80,
    spill: 'never',
  };
  const valleyNav = {
    id: 'valley-nav',
    priority: 1500,
    preferredPosition: 'bottom-left',
    width: 220,
    height: 54,
    minWidth: 160,
    minHeight: 40,
    spill: 'never',
  };
  const mapAttr = {
    id: 'map-attribution',
    priority: 1200,
    preferredPosition: 'bottom-right',
    width: 30,
    height: 30,
    minWidth: 28,
    minHeight: 28,
    spill: 'never',
  };
  const voice = {
    id: 'voice-challenge',
    priority: 5000,
    preferredPosition: 'bottom-center',
    width: 400,
    height: 60,
    minWidth: 200,
    minHeight: 40,
    spill: 'never',
  };
  const camBack = {
    id: 'camera-back',
    priority: 2500,
    preferredPosition: 'right-edge',
    width: 44,
    height: 44,
    minWidth: 44,
    minHeight: 44,
    spill: 'never',
  };

  const withTouchItems = [topBar, touchLeft, touchRight, touchCenter, povPanel, voice, camBack, valleyNav, mapAttr];
  const withTouch = planViewportLayout(withTouchItems, vp);
  assertLayoutIntegrity(withTouchItems, withTouch, vp, 'landscape-touch-on');
  const povRect = withTouch.placements.get(povPanel);
  const trRect = withTouch.placements.get(touchRight);
  assert.ok(povRect.bottom <= trRect.top + 0.05 || povRect.right <= trRect.left + 0.05);
  assert.ok(withTouch.placements.get(voice).bottom <= withTouch.placements.get(touchCenter).top + 0.05);
  const backRect = withTouch.placements.get(camBack);
  assert.equal(backRect.right, vp.right);
  assert.ok(backRect.top >= withTouch.placements.get(topBar).bottom + DEFAULT_GAP - 0.05);
  assert.ok(backRect.bottom <= trRect.top + 0.05);

  const widePovPanel = { ...povPanel, minWidth: 220 };
  const tuckedTouch = planViewportLayout([topBar, touchLeft, touchRight, touchCenter, widePovPanel], vp);
  assertLayoutIntegrity([topBar, touchLeft, touchRight, touchCenter, widePovPanel], tuckedTouch, vp, 'landscape-touch-tucked-pov');
  const tuckedPovRect = tuckedTouch.placements.get(widePovPanel);
  const tuckedTrRect = tuckedTouch.placements.get(touchRight);
  assert.ok(tuckedPovRect.right <= tuckedTrRect.left - DEFAULT_GAP + 0.05);

  const portraitVp = { left: 8, top: 8, right: 382, bottom: 836 };
  const portraitTop = { ...topBar, width: 374 };
  const stackedPortrait = planViewportLayout([portraitTop, touchLeft, touchRight, widePovPanel], portraitVp);
  assertLayoutIntegrity([portraitTop, touchLeft, touchRight, widePovPanel], stackedPortrait, portraitVp, 'portrait-touch-stacked-pov');
  assert.ok(stackedPortrait.placements.get(widePovPanel).bottom <= stackedPortrait.placements.get(touchRight).top - DEFAULT_GAP + 0.05);

  const withoutTouchItems = [topBar, povPanel, voice, valleyNav, mapAttr];
  const withoutTouch = planViewportLayout(withoutTouchItems, vp);
  assertLayoutIntegrity(withoutTouchItems, withoutTouch, vp, 'landscape-touch-off');
  assert.equal(withoutTouch.placements.get(povPanel).bottom, vp.bottom);
  assert.equal(withoutTouch.placements.get(voice).bottom, vp.bottom);
});

test('overlay items clear higher-priority layout items and other overlays without shifting lower-priority layout controls', () => {
  const vp = { left: 8, top: 8, right: 1272, bottom: 712 };
  const topBar = {
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'full',
    width: 1264,
    height: 44,
    spill: 'never',
  };
  const scenario = {
    id: 'scenario-center',
    priority: 500,
    preferredPosition: 'top-center',
    width: 300,
    height: 80,
    minWidth: 200,
    minHeight: 44,
    spill: 'never',
  };
  const touchCenter = {
    id: 'touch-center',
    priority: 9490,
    preferredPosition: 'bottom-center',
    width: 140,
    height: 56,
    minWidth: 48,
    minHeight: 36,
    spill: 'never',
  };
  const warning = {
    id: 'hud-warning',
    priority: 8000,
    preferredPosition: 'top-center',
    layer: 'overlay',
    width: 240,
    height: 34,
    minWidth: 160,
    minHeight: 32,
    spill: 'never',
  };
  const stall = {
    id: 'hud-stall',
    priority: 7990,
    preferredPosition: 'top-center',
    layer: 'overlay',
    width: 200,
    height: 34,
    minWidth: 160,
    minHeight: 32,
    spill: 'never',
  };
  const toast = {
    id: 'toast-msg',
    priority: 7500,
    preferredPosition: 'bottom-center',
    layer: 'overlay',
    width: 220,
    height: 32,
    minWidth: 120,
    minHeight: 30,
    spill: 'never',
  };

  const baseOnly = planViewportLayout([topBar, scenario, touchCenter], vp);
  const withOverlays = planViewportLayout([topBar, scenario, touchCenter, warning, stall, toast], vp);

  // Interactive controls stay untouched when overlays appear.
  assert.deepEqual(withOverlays.placements.get(scenario), baseOnly.placements.get(scenario));
  assert.deepEqual(withOverlays.placements.get(touchCenter), baseOnly.placements.get(touchCenter));

  // Warning (8000) clears higher-priority top-bar (10000), ignoring lower-priority scenario (500).
  const warnRect = withOverlays.placements.get(warning);
  const stallRect = withOverlays.placements.get(stall);
  assert.equal(warnRect.top, withOverlays.placements.get(topBar).bottom + DEFAULT_GAP);
  assert.ok(stallRect.top >= withOverlays.placements.get(topBar).bottom + DEFAULT_GAP - 0.05);
  assert.equal(rectsOverlap(warnRect, stallRect, DEFAULT_GAP - 0.1), false);

  // On a narrow viewport where warning + stall cannot sit side-by-side, stall stacks below warning,
  // and toast stacks above bottom controls when no horizontal pocket fits beside them.
  const narrowVp = { left: 8, top: 8, right: 382, bottom: 836 };
  const narrowTop = { ...topBar, width: 374 };
  const fullBottom = { id: 'touch-bottom', priority: 9500, preferredPosition: 'bottom-center', width: 374, height: 60, minWidth: 300, minHeight: 40, spill: 'never' };
  const narrowRes = planViewportLayout([narrowTop, fullBottom, warning, stall, toast], narrowVp);
  assert.equal(
    narrowRes.placements.get(stall).top,
    narrowRes.placements.get(warning).bottom + DEFAULT_GAP,
  );
  assert.ok(narrowRes.placements.get(toast).bottom <= narrowRes.placements.get(fullBottom).top - DEFAULT_GAP + 0.05);

  // Toast (7500) clears higher-priority touchCenter (9490) on wide screens without overlapping.
  const toastRect = withOverlays.placements.get(toast);
  assert.equal(rectsOverlap(toastRect, withOverlays.placements.get(touchCenter), DEFAULT_GAP - 0.1), false);
});

test('portrait 390px top-right card fits beside intrinsic strip and keeps top-right priority when lower cards spill to disclosure', () => {
  const viewport = { left: 8, top: 8, right: 382, bottom: 836 };
  const topStrip = {
    id: 'top-bar',
    priority: 10000,
    preferredPosition: 'top-strip',
    span: 'intrinsic',
    width: 84,
    height: 44,
    minWidth: 44,
    minHeight: 44,
    spill: 'never',
    reservePlayfield: true,
  };
  const spectatorCard = {
    id: 'card:spectator-controls',
    priority: 500,
    essential: true,
    preferredPosition: 'top-right',
    width: 300,
    height: 112,
    minWidth: 240,
    minHeight: 64,
    spill: 'disclosure',
  };
  const briefingCard = {
    id: 'card:addon-brief',
    priority: 10,
    preferredPosition: 'top-center',
    width: 240,
    height: 110,
    minWidth: 240,
    minHeight: 104,
    spill: 'disclosure',
  };
  const extraCard = {
    id: 'card:extra-status',
    priority: 5,
    preferredPosition: 'top-right',
    width: 240,
    height: 110,
    minWidth: 240,
    minHeight: 104,
    spill: 'disclosure',
  };

  // Expanded high-priority card shares row 1 with intrinsic strip (382 - 8 - 84 - 6 = 284 >= 240),
  // and even when lower-priority cards spill into disclosure, disclosure sits below it rather than evicting it.
  const items = [extraCard, topStrip, briefingCard, spectatorCard];
  const res = planViewportLayout(items, viewport);
  assertLayoutIntegrity(items, res, viewport, 'portrait-spectator-overflow');
  const specRect = res.placements.get(spectatorCard);
  assert.equal(specRect.top, 8);
  assert.equal(specRect.left, 98);
  assert.equal(specRect.width, 284);
  assert.ok(res.collapsed.includes(extraCard));
  assert.ok(res.disclosureRect);
  assert.ok(res.disclosureRect.top >= specRect.bottom + DEFAULT_GAP - 0.05);

  // Folded state collapses to compact corner pill at top-right.
  const foldedCard = { ...spectatorCard, width: 44, height: 36, minWidth: 44, minHeight: 36 };
  const foldedRes = planViewportLayout([topStrip, foldedCard], viewport);
  assertLayoutIntegrity([topStrip, foldedCard], foldedRes, viewport, 'portrait-spectator-folded');
  assert.equal(foldedRes.placements.get(foldedCard).top, 8);
  assert.equal(foldedRes.placements.get(foldedCard).right, 382);
  assert.equal(foldedRes.placements.get(foldedCard).width, 44);
});
