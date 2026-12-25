import test from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveLogarithmicDepthBuffer,
  effectiveShadowMapSizes,
  initialRenderQuality,
  isXclipseVulkanRenderer,
  renderPixelRatio,
  RENDER_QUALITY,
} from '../src/config/renderQuality.js';

test('capability defaults preserve every explicit preset', () => {
  for (const quality of Object.keys(RENDER_QUALITY)) {
    assert.equal(initialRenderQuality(quality, { coarsePointer: true, deviceMemory: 2 }), quality);
  }
  assert.equal(initialRenderQuality(null), 'balanced');
  assert.equal(initialRenderQuality('invalid', { coarsePointer: true }), 'performance');
  assert.equal(initialRenderQuality(null, { deviceMemory: 4 }), 'performance');
  for (const deviceMemory of [0, -1, NaN, undefined, 8]) {
    assert.equal(initialRenderQuality(null, { deviceMemory }), 'balanced');
  }
});

test('all framebuffer budgets hold across desktop, portrait, and high density displays', () => {
  for (const [quality, preset] of Object.entries(RENDER_QUALITY)) {
    for (const [width, height] of [[390, 844], [1920, 1080], [3840, 2160], [7680, 4320]]) {
      for (const dpr of [0.5, 1, 2, 3]) {
        const ratio = renderPixelRatio(quality, width, height, dpr);
        assert.ok(ratio > 0 && ratio <= dpr && ratio <= preset.maxDpr);
        assert.ok(width * height * ratio ** 2 <= preset.maxPixels + 1e-6);
        assert.equal(ratio, renderPixelRatio(quality, height, width, dpr));
      }
    }
  }
});

test('resize and quality transitions restore clarity within each budget', () => {
  assert.equal(renderPixelRatio('balanced', 780, 437, 2), 1.5);
  assert.equal(renderPixelRatio('balanced', 3840, 2160, 2), 0.5);
  assert.equal(renderPixelRatio('high', 3840, 2160, 2), 1);
  assert.equal(renderPixelRatio('balanced', 780, 437, 1), 1);
  assert.equal(renderPixelRatio('balanced', 780, 437, 2), 1.5);
  assert.equal(renderPixelRatio('performance', 390, 844, 3), 1);
});

test('lower tiers reduce real geometry and framebuffer work', () => {
  const tiers = ['high', 'balanced', 'performance', 'ultraLow'];
  for (let i = 1; i < tiers.length; i++) {
    const previous = RENDER_QUALITY[tiers[i - 1]];
    const current = RENDER_QUALITY[tiers[i]];
    assert.ok(current.terrainSegments < previous.terrainSegments, `${tiers[i]} terrain density`);
    assert.ok(current.waterSegments < previous.waterSegments, `${tiers[i]} water density`);
    assert.ok(current.maxPixels <= previous.maxPixels, `${tiers[i]} framebuffer budget`);
  }
  assert.equal(RENDER_QUALITY.high.logarithmicDepthBuffer, true);
  assert.equal(RENDER_QUALITY.balanced.logarithmicDepthBuffer, true);
  assert.equal(RENDER_QUALITY.performance.logarithmicDepthBuffer, false);
  assert.equal(RENDER_QUALITY.ultraLow.logarithmicDepthBuffer, false);
  assert.equal(RENDER_QUALITY.balanced.shadowMapSize, 2048);
  assert.ok(RENDER_QUALITY.balanced.farShadowMapSize <= 1024, 'balanced uses efficient farShadowMapSize');
  const balanced = renderPixelRatio('balanced', 1440, 900, 1);
  const performance = renderPixelRatio('performance', 1440, 900, 1);
  assert.ok(performance < balanced, 'performance renders fewer physical pixels on a 1440x900 desktop');
  assert.ok(performance >= 0.75 && performance <= 0.9);
});

test('missing dimensions and invalid DPR remain finite', () => {
  for (const dpr of [NaN, Infinity, 0, -1]) {
    assert.equal(renderPixelRatio('invalid', 390, 844, dpr), 1);
  }
  assert.equal(renderPixelRatio('balanced', 0, 0, 2), 1.5);
});

test('F16 framebuffer never grows when dropping quality at a fixed viewport', () => {
  for (const [width, height] of [[390, 844], [1280, 720], [1440, 900], [3840, 2160], [7680, 4320]]) {
    for (const dpr of [0.5, 1, 1.5, 2, 3]) {
      let previous = Infinity;
      for (const quality of Object.keys(RENDER_QUALITY)) {
        const ratio = renderPixelRatio(quality, width, height, dpr, 'F16');
        assert.ok(ratio <= previous, `${quality}: ${width}x${height} at DPR ${dpr}`);
        const standard = renderPixelRatio(quality, width, height, dpr);
        assert.equal(renderPixelRatio(quality, width, height, dpr, 'B738'), standard);
        if (quality === 'high') assert.equal(ratio, standard);
        if (quality === 'balanced') assert.equal(ratio, standard * .85);
        previous = ratio;
      }
    }
  }
  assert.equal(renderPixelRatio('performance', 1280, 720, 1, 'F16'), .85);
  assert.equal(renderPixelRatio('ultraLow', 1440, 900, 1, 'F16'), .75);
});

test('effectiveShadowMapSizes caps high-tier shadow buffers on touch and low-memory devices', () => {
  assert.equal(RENDER_QUALITY.high.farShadowMapSize, 2048);
  assert.deepEqual(effectiveShadowMapSizes('high', { coarsePointer: false, deviceMemory: 8 }), {
    shadowMapSize: 4096,
    farShadowMapSize: 2048,
    farShadowRange: 4000,
  });
  assert.deepEqual(effectiveShadowMapSizes('high', { coarsePointer: true, deviceMemory: 8 }), {
    shadowMapSize: 2048,
    farShadowMapSize: 1024,
    farShadowRange: 4000,
  });
  assert.deepEqual(effectiveShadowMapSizes('high', { coarsePointer: false, deviceMemory: 4 }), {
    shadowMapSize: 2048,
    farShadowMapSize: 1024,
    farShadowRange: 4000,
  });
  assert.deepEqual(effectiveShadowMapSizes('ultraLow', { coarsePointer: true, deviceMemory: 2 }), {
    shadowMapSize: 0,
    farShadowMapSize: 0,
    farShadowRange: 0,
  });
});

test('effectiveLogarithmicDepthBuffer disables log depth on Samsung Xclipse Vulkan', () => {
  const xclipse = 'ANGLE (Samsung Electronics Co. Ltd., ANGLE ((Samsung Xclipse 940) on Vulkan 1.3.304), OpenGL ES 3.2)';
  const adreno = 'ANGLE (Qualcomm, Adreno (TM) 750, OpenGL ES 3.2)';
  const nvidia = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0)';
  assert.equal(isXclipseVulkanRenderer(xclipse), true);
  assert.equal(isXclipseVulkanRenderer(adreno), false);
  assert.equal(isXclipseVulkanRenderer(nvidia), false);
  assert.equal(isXclipseVulkanRenderer(null), false);
  assert.equal(effectiveLogarithmicDepthBuffer(RENDER_QUALITY.balanced, { unmaskedRenderer: xclipse }), false);
  assert.equal(effectiveLogarithmicDepthBuffer(RENDER_QUALITY.high, { unmaskedRenderer: xclipse }), false);
  assert.equal(effectiveLogarithmicDepthBuffer(RENDER_QUALITY.balanced, { unmaskedRenderer: adreno }), true);
  assert.equal(effectiveLogarithmicDepthBuffer(RENDER_QUALITY.balanced, { unmaskedRenderer: nvidia }), true);
  assert.equal(effectiveLogarithmicDepthBuffer(RENDER_QUALITY.performance, { unmaskedRenderer: nvidia }), false);
});
