/**
 * Adaptive resolution scaler for sustained GPU/frame overload.
 *
 * `renderPixelRatio()` caps physical framebuffer pixels per quality preset,
 * but weak/throttled GPUs can still sit below 20 fps even at that preset ratio.
 * This controller applies a smooth, hysteretic multiplier on top of the
 * preset's base ratio without changing `renderQuality` or recompiling shaders.
 */

export const ADAPTIVE_DPR_DEFAULTS = Object.freeze({
  downThresholdMs: 38,
  upThresholdMs: 22,
  downHoldMs: 1200,
  upHoldMs: 3000,
  stepFactor: 0.85,
  minScale: 0.55,
  minShortEdgePx: 540,
  minChange: 0.02,
  emaAlpha: 0.15,
  maxSampleMs: 250,
});

export class AdaptivePixelRatioScaler {
  constructor(options = {}) {
    this.config = { ...ADAPTIVE_DPR_DEFAULTS, ...options };
    this.scale = 1;
    this.smoothedMs = null;
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
  }

  reset() {
    this.scale = 1;
    this.smoothedMs = null;
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
  }

  /**
   * Feed a frame duration in milliseconds and return the updated scale factor.
   * Outliers (e.g. tab switches or modal pauses) above `maxSampleMs` are ignored.
   */
  recordFrame(frameMs) {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > this.config.maxSampleMs) {
      return this.scale;
    }
    const { emaAlpha, downThresholdMs, upThresholdMs, downHoldMs, upHoldMs, stepFactor, minScale } = this.config;
    this.smoothedMs = this.smoothedMs === null
      ? frameMs
      : this.smoothedMs + (frameMs - this.smoothedMs) * emaAlpha;

    if (this.smoothedMs > downThresholdMs) {
      this.underBudgetMs = 0;
      this.overBudgetMs += frameMs;
      if (this.overBudgetMs >= downHoldMs && this.scale > minScale) {
        this.scale = Math.max(minScale, this.scale * stepFactor);
        this.overBudgetMs = 0;
      }
    } else if (this.smoothedMs < upThresholdMs) {
      this.overBudgetMs = 0;
      this.underBudgetMs += frameMs;
      if (this.underBudgetMs >= upHoldMs && this.scale < 1) {
        this.scale = Math.min(1, this.scale / stepFactor);
        this.underBudgetMs = 0;
      }
    } else {
      this.overBudgetMs = 0;
      this.underBudgetMs = 0;
    }
    return this.scale;
  }

  /**
   * Compute the effective pixel ratio by applying `this.scale` to `baseRatio`
   * while preserving a readable minimum short-edge physical resolution.
   */
  effectiveRatio(baseRatio, width, height) {
    if (!Number.isFinite(baseRatio) || baseRatio <= 0) return 1;
    const shortEdge = Math.min(
      Number.isFinite(width) && width > 0 ? width : Infinity,
      Number.isFinite(height) && height > 0 ? height : Infinity,
    );
    const minRatioForLegibility = Number.isFinite(shortEdge) && shortEdge > 0
      ? Math.min(baseRatio, this.config.minShortEdgePx / shortEdge)
      : baseRatio * this.config.minScale;
    const scaled = baseRatio * this.scale;
    return Math.min(baseRatio, Math.max(minRatioForLegibility, scaled));
  }
}
