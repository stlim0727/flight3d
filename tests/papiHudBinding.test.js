import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/styles/hud-and-modals.css', import.meta.url), 'utf8');
const hud = readFileSync(new URL('../src/ui/SimulatorHudAndBindings.js', import.meta.url), 'utf8');

test('PAPI strip item starts hidden and renders four lights only during approach', () => {
  assert.match(html, /<div[^>]+data-hud="papi"[^>]+hidden>/);
  assert.match(html, /id="hud-papi"[^>]+class="hud-val papi-lights"/);
  assert.match(css, /\.hud-item\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /\.papi-light\.white\s*\{/);
  const strip = readFileSync(new URL('../src/styles/flight-strip.css', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../src/styles/flight-layout.css', import.meta.url), 'utf8');
  assert.match(strip, /hud-item:not\(\.hud-primary\):not\(\[data-hud="papi"\]\)/);
  assert.match(layout, /hud-item\[data-hud="papi"\]:not\(\[hidden\]\)/);
  assert.match(hud, /elPapiItem\.hidden = !carrier && !papi/);
  assert.match(hud, /elPapi\.replaceChildren\(\.\.\.papi\.lights\.map/);
  assert.match(hud, /papi-white|papi\.lights\.length - papi\.whiteCount/);
});

test('the WW2 strip hides PAPI without suppressing period carrier cues', () => {
  const styles = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const rule = 'body[data-hud-preset="ww2-prop"] .hud-item[data-hud="papi"]';
  assert.ok(styles.includes(`${rule}:not(:has(.carrier-approach-cue)),`));
  assert.ok(!styles.includes(`${rule},`));
});
