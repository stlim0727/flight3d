import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIIRS_NIGHT_LIGHTS_GLSL,
  VIIRS_ZOOM,
  ViirsNightLights,
  installViirsNightLights,
  viirsTileUrl,
} from '../src/environment/viirsNightLights.js';

test('viirsTileUrl formats NASA GIBS Level8 URL template', () => {
  const url = viirsTileUrl(219, 100, VIIRS_ZOOM);
  assert.ok(url.includes('/GoogleMapsCompatible_Level8/8/100/219.png'));
});

test('ViirsNightLights degrades safely in headless env and installs shader uniforms', () => {
  const viirs = new ViirsNightLights({ latitude: 37.45, longitude: 126.45 }, () => [0, 0]);
  viirs.update({ x: 0, z: 0 }, 0.01);
  assert.equal(viirs.uniforms.uViirsNightBounds.value.w, 0);

  const shader = { uniforms: {}, fragmentShader: 'void main() {}' };
  installViirsNightLights(shader, viirs);
  assert.equal(shader.uniforms.uViirsNightTex, viirs.uniforms.uViirsNightTex);
  assert.equal(shader.uniforms.uViirsNightBounds, viirs.uniforms.uViirsNightBounds);
  assert.ok(shader.fragmentShader.includes('sampleViirsNightEmission'));
  assert.ok(VIIRS_NIGHT_LIGHTS_GLSL.includes('0.025'));

  viirs.dispose();
  assert.equal(viirs.disposed, true);
});
