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
  assert.match(hud, /elPapiItem\.hidden = !papi/);
  assert.match(hud, /elPapi\.replaceChildren\(\.\.\.papi\.lights\.map/);
  assert.match(hud, /papi-white|papi\.lights\.length - papi\.whiteCount/);
});
