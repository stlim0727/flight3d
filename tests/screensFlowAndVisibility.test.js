import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import en from '../src/i18n/en.js';
import ko from '../src/i18n/ko.js';
import { DebriefOverlay } from '../src/ui/DebriefOverlay.js';
import { TouchFlightControls } from '../src/controls/TouchFlightControls.js';

test('index.html contains back button in lobby header and 3 canonical pause modal options', () => {
  const html = readFileSync(resolve('index.html'), 'utf8');

  // 1. Lobby setup back button (hidden by default on boot)
  assert.ok(html.includes('id="btn-lobby-back"'), 'lobby header must have btn-lobby-back');
  assert.ok(/<button[^>]+id="btn-lobby-back"[^>]*hidden/.test(html), 'btn-lobby-back must be hidden on initial boot');

  // 2. Pause menu modal options (Resume, Restart, Exit)
  assert.ok(html.includes('id="btn-pause-resume"'), 'pause menu must have btn-pause-resume');
  assert.ok(html.includes('id="btn-pause-restart"'), 'pause menu must have btn-pause-restart');
  assert.ok(html.includes('id="btn-pause-exit"'), 'pause menu must have btn-pause-exit');
});

test('DiagnosticsInspector uses chevron glyph instead of OS window minus character', () => {
  const diagSrc = readFileSync(resolve('src/ui/DiagnosticsInspector.js'), 'utf8');
  assert.ok(diagSrc.includes('class="fold-glyph"'), 'diag fold button must have fold-glyph');
  assert.ok(!diagSrc.includes('&minus;'), 'diag fold button must not use &minus;');
  assert.ok(!diagSrc.includes("textContent = isFolded ? '+' : '−'"), 'diag fold must not toggle +/-');
});

test('DebriefOverlay offers a single Return to Lobby exit instead of tabs or a retry button (#649)', () => {
  // Check markup
  const debriefSrc = readFileSync(resolve('src/ui/DebriefOverlay.js'), 'utf8');
  assert.ok(debriefSrc.includes('id="debrief-lobby"'), 'debrief must have debrief-lobby');
  assert.ok(debriefSrc.includes('class="debrief-footer"'), 'the return to lobby button must live in the debrief-footer');
  assert.ok(debriefSrc.includes('data-i18n="debrief.lobby"'), 'lobby button must use debrief.lobby');
  assert.ok(debriefSrc.includes("this.el('lobby').addEventListener('click', onLobby)"), 'must bind onLobby');
  assert.ok(!debriefSrc.includes('id="debrief-retry"'), 'debrief must not reinstate the instant retry button');
  assert.ok(!debriefSrc.includes('id="debrief-change-setup"'), 'debrief must not reinstate the change setup button');
  assert.ok(!debriefSrc.includes('role="tab"'), 'debrief must not reinstate tabs');
});

test('Touch controls CSS and JS define translucent outline styles and auto-fading', () => {
  const css = readFileSync(resolve('src/styles/touch-controls.css'), 'utf8');
  assert.ok(css.includes('.touch-controls-overlay.touch-faded'), 'CSS must define .touch-controls-overlay.touch-faded');
  assert.ok(css.includes('rgba(15, 23, 42, 0.32)'), 'CSS must define translucent background for touch cards');

  // Check TouchFlightControls prototype method
  assert.equal(typeof TouchFlightControls.prototype.resetFadeTimer, 'function', 'TouchFlightControls must implement resetFadeTimer');
});

test('Lobby CSS defines dark background dim and solid accent button styling', () => {
  const css = readFileSync(resolve('src/styles/lobby-and-overlays.css'), 'utf8');
  assert.ok(css.includes('.lobby-back-btn'), 'lobby CSS must define .lobby-back-btn');
  assert.ok(css.includes('.pause-card .btn-pause-exit'), 'lobby CSS must define .btn-pause-exit');
  assert.ok(css.includes('.lobby-card .btn-fly'), 'lobby CSS must define .btn-fly');
});

test('i18n catalogs include translations for new screen flow actions', () => {
  assert.equal(en['ui.back'], 'Back');
  assert.equal(ko['ui.back'], '뒤로');
  assert.equal(en['pause.exit'], 'Exit to Lobby');
  assert.equal(ko['pause.exit'], '로비로 나가기');
  assert.equal(en['debrief.retrySame'], 'Instant Retry');
  assert.equal(ko['debrief.retrySame'], '같은 조건 즉시 재도전');
  assert.equal(en['debrief.changeConditions'], 'Change Flight Setup');
  assert.equal(ko['debrief.changeConditions'], '비행 조건 변경');
});

test('Mobile header layout and audio hint snackbar positioning are correctly configured', () => {
  const lobbyCss = readFileSync(resolve('src/styles/lobby-and-overlays.css'), 'utf8');
  assert.ok(lobbyCss.includes('.lobby-header-actions'), 'lobby CSS must define .lobby-header-actions');
  assert.ok(lobbyCss.includes('body[data-flow="lobby"] .menu-toggle'), 'lobby CSS must hide redundant menu toggle during lobby');
  assert.ok(lobbyCss.includes('.lobby-actions'), 'lobby CSS must style .lobby-actions');
  assert.ok(lobbyCss.includes('.lobby-panels::-webkit-scrollbar'), 'lobby CSS must style slim scrollbar for panels');

  const hudCss = readFileSync(resolve('src/styles/hud-and-modals.css'), 'utf8');
  assert.ok(hudCss.includes('.audio-start-hint'), 'hud CSS must style .audio-start-hint');
  assert.ok(hudCss.includes('pointer-events: auto'), 'audio start hint must be clickable to dismiss on touch');
  assert.ok(hudCss.includes('.hud-val'), 'hud CSS must style .hud-val');
  assert.ok(hudCss.includes('tabular-nums'), 'hud telemetry values must use tabular nums');

  const flightLayoutCss = readFileSync(resolve('src/styles/flight-layout.css'), 'utf8');
  assert.ok(flightLayoutCss.includes('body[data-flow="flight"] .audio-start-hint'), 'flight-layout CSS must only elevate audio hint during flight');

  const lobbyJs = readFileSync(resolve('src/ui/LobbyScreen.js'), 'utf8');
  assert.ok(lobbyJs.includes('updateBackButton'), 'LobbyScreen must manage back button visibility via updateBackButton');

  const debriefJs = readFileSync(resolve('src/ui/DebriefOverlay.js'), 'utf8');
  assert.ok(debriefJs.includes('debrief-altitude-gradient'), 'DebriefOverlay must render gradient under altitude chart');
  assert.ok(debriefJs.includes('debrief-chart-area'), 'DebriefOverlay must update area polygon points');

  const mpCss = readFileSync(resolve('src/styles/multiplayer.css'), 'utf8');
  assert.ok(mpCss.includes('border-radius: 14px'), 'multiplayer dialog must use unified 14px border radius');
  assert.ok(mpCss.includes('#0284c7'), 'multiplayer start button must use unified sky blue CTA color');

  const replayCss = readFileSync(resolve('src/styles/replay.css'), 'utf8');
  assert.ok(replayCss.includes('::file-selector-button'), 'replay library must style file selector button');
  assert.ok(replayCss.includes('border-radius: 14px'), 'replay library must use unified 14px border radius');
});

test('Compact theater lobby scrolls its content instead of overlapping the flight action bar', () => {
  const themeCss = readFileSync(resolve('style.css'), 'utf8');
  assert.doesNotMatch(themeCss, /body\.compact-ui\[data-lobby-mode="theater"\] \.lobby-theater-panel\s*\{[^}]*overscroll-behavior:\s*contain/, 'theater panel must not trap scroll with overscroll-behavior: contain inside .lobby-panels');
  assert.match(themeCss, /body\.compact-ui\[data-lobby-mode="theater"\] \.lobby-actions\s*\{\s*position:\s*static/, 'theater flight actions must not stick over the details');

  const lobbyCss = readFileSync(resolve('src/styles/lobby-and-overlays.css'), 'utf8');
  assert.match(lobbyCss, /\.lobby-panels\s*\{[^}]*overflow-y:\s*auto/, 'lobby-panels must scroll theater details inside the compact lobby card');
  assert.match(lobbyCss, /body\.compact-ui\[data-lobby-mode="theater"\][^}]*height:\s*min\(720px/, 'compact theater card must keep its bounded height when the base scenario panel is collapsed');
});

test('DebriefOverlay UI layout, header hierarchy, and styling tokens', () => {
  const debriefSrc = readFileSync(resolve('src/ui/DebriefOverlay.js'), 'utf8');
  assert.ok(debriefSrc.includes('<header class="debrief-header">'), 'must have a debrief-header');
  assert.ok(debriefSrc.includes('id="debrief-feedback"'), 'header must contain debrief-feedback');
  assert.ok(debriefSrc.includes('id="debrief-fold"'), 'header must contain debrief-fold');
  assert.ok(debriefSrc.includes('id="debrief-pill"'), 'header must contain debrief-pill');
  assert.ok(debriefSrc.includes('class="debrief-share-section"'), 'actions must live in debrief-share-section');

  const css = readFileSync(resolve('src/styles/debrief.css'), 'utf8');
  assert.ok(css.includes('rgba(15, 23, 42, 0.85)'), 'debrief overlay must use dark cockpit glass background');
  assert.ok(css.includes('backdrop-filter: blur(16px)'), 'debrief overlay must use 16px blur');
  assert.ok(css.includes('max-width: min(calc(440px * var(--ui-scale, 1))') || css.includes('max-width: 440px'), 'debrief overlay must enforce scaled max width');
  assert.ok(css.includes('max-height: calc(100dvh - 32px)'), 'debrief overlay must enforce max height');
  assert.ok(css.includes('.debrief-overlay'), 'CSS must define the debrief-overlay container');
  assert.ok(css.includes('.debrief-footer'), 'CSS must define the debrief-footer bar');
});

test('Multi-viewport screens showcases, concurrent capture, and navigation switcher', () => {
  const desktopHtml = readFileSync(resolve('screens.html'), 'utf8');
  const portraitHtml = readFileSync(resolve('screens-mobile-portrait.html'), 'utf8');
  const landscapeHtml = readFileSync(resolve('screens-mobile-landscape.html'), 'utf8');

  // Verify all 3 pages define the viewport switcher
  for (const html of [desktopHtml, portraitHtml, landscapeHtml]) {
    assert.ok(html.includes('class="viewport-switcher"'), 'must contain viewport-switcher');
    assert.ok(html.includes('href="./screens.html"'), 'must link to desktop screens');
    assert.ok(html.includes('href="./screens-mobile-portrait.html"'), 'must link to mobile portrait screens');
    assert.ok(html.includes('href="./screens-mobile-landscape.html"'), 'must link to mobile landscape screens');
  }

  // Verify respective active states and catalog endpoints
  assert.ok(desktopHtml.includes('class="viewport-tab active" data-viewport="desktop"'));
  assert.ok(desktopHtml.includes('screenshots/ui/catalog.json'));

  assert.ok(portraitHtml.includes('class="viewport-tab active" data-viewport="mobile-portrait"'));
  assert.ok(portraitHtml.includes('screenshots/ui-mobile-portrait/catalog.json'));

  assert.ok(landscapeHtml.includes('class="viewport-tab active" data-viewport="mobile-landscape"'));
  assert.ok(landscapeHtml.includes('screenshots/ui-mobile-landscape/catalog.json'));

  // Verify Vite rollup inputs include all 3 HTML files
  const viteConfig = readFileSync(resolve('vite.config.js'), 'utf8');
  assert.ok(viteConfig.includes("screens: 'screens.html'"));
  assert.ok(viteConfig.includes("screensMobilePortrait: 'screens-mobile-portrait.html'"));
  assert.ok(viteConfig.includes("screensMobileLandscape: 'screens-mobile-landscape.html'"));

  // Verify package.json concurrent and multi-viewport scripts
  const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  assert.ok(pkg.scripts['screens:capture:all'].includes('--all-viewports'));
  assert.ok(pkg.scripts['screens:capture:portrait'].includes('--viewport mobile-portrait'));
  assert.ok(pkg.scripts['screens:capture:landscape'].includes('--viewport mobile-landscape'));

  // Verify mobile catalogs exist and reference valid screens
  const portraitCatalog = JSON.parse(readFileSync(resolve('public/screenshots/ui-mobile-portrait/catalog.json'), 'utf8'));
  const landscapeCatalog = JSON.parse(readFileSync(resolve('public/screenshots/ui-mobile-landscape/catalog.json'), 'utf8'));
  assert.ok(Array.isArray(portraitCatalog.screens) && portraitCatalog.screens.length > 0);
  assert.ok(Array.isArray(landscapeCatalog.screens) && landscapeCatalog.screens.length > 0);
});

test('Screens showcases header hierarchy and build-info metadata synchronization', () => {
  const desktopHtml = readFileSync(resolve('screens.html'), 'utf8');
  const portraitHtml = readFileSync(resolve('screens-mobile-portrait.html'), 'utf8');
  const landscapeHtml = readFileSync(resolve('screens-mobile-landscape.html'), 'utf8');

  for (const html of [desktopHtml, portraitHtml, landscapeHtml]) {
    // 1. Verify header layout defines dedicated sub-toolbar row separating navigation and switcher
    assert.ok(html.includes('class="header-sub"'), 'must define .header-sub toolbar row');
    assert.ok(html.includes('.header-sub {'), 'CSS must define .header-sub flex styles');

    // 2. Verify git info is present in both top header and footer
    assert.ok(html.includes('id="top-build-info"'), 'header must define #top-build-info');
    assert.ok(html.includes('id="top-timestamp"'), 'header build info must have #top-timestamp');
    assert.ok(html.includes('id="top-branch"'), 'header build info must have #top-branch');
    assert.ok(html.includes('id="top-commit"'), 'header build info must have #top-commit');

    assert.ok(html.includes('id="footer-build-info"'), 'footer must define #footer-build-info');
    assert.ok(html.includes('id="footer-timestamp"'), 'footer build info must have #footer-timestamp');
    assert.ok(html.includes('id="footer-branch"'), 'footer build info must have #footer-branch');
    assert.ok(html.includes('id="footer-commit"'), 'footer build info must have #footer-commit');

    // 3. Verify header build info is NOT hidden on mobile
    assert.ok(!html.includes('.top-build-info {\n        display: none;'), 'must not hide top-build-info on mobile');
  }
});
