import { Group } from 'three';

/** Three's compile() traverses hidden objects. Warm only this camera's visible scene. */
export function compileVisibleScene(renderer, scene, camera) {
  const visibleScene = new Group();
  // A traversal view preserves original objects/transforms without reparenting them.
  visibleScene.traverse = callback => scene.traverseVisible(object => {
    if (object.layers.test(camera.layers)) callback(object);
  });
  return renderer.compileAsync(visibleScene, camera, scene);
}

/**
 * Longest a quality change holds the scene draw while its programs link. On
 * ANGLE D3D11 (Intel Arc 140V) the streamed-terrain programs of one preset take
 * 1–2.5 s to link; a shorter hold hands the rest to the next draw, which blocks.
 */
export const QUALITY_SHADER_HOLD_MS = 4000;

/**
 * A quality change swaps shader defines (terrain ground layers, roads, water), so
 * the next draw would link every new program synchronously. Instead, the first
 * frame after the change starts `compile` (compileVisibleScene: compileAsync polls
 * KHR_parallel_shader_compile) and scene draws are held until it settles, for at
 * most `maxHoldMs`. The last drawn frame stays on screen; simulation keeps running.
 */
export class QualityShaderWarmup {
  constructor({ compile, clock = () => performance.now(), maxHoldMs = QUALITY_SHADER_HOLD_MS, onSettled = null }) {
    Object.assign(this, { compile, clock, maxHoldMs, onSettled });
    this.requested = false;
    this.pending = null;
  }

  /** Call after the quality's defines are set; the warmup starts on the next frame. */
  request() { this.requested = true; }

  /**
   * Call once per frame, after the scene update and before drawing. Starts a
   * requested warmup (so it sees this frame's materials) and returns true while
   * the draw should be skipped.
   */
  holdFrame() {
    if (this.requested) {
      this.requested = false;
      const pending = { start: this.clock(), done: false };
      this.pending = pending;
      let compiling;
      try { compiling = Promise.resolve(this.compile()); } catch (error) { compiling = Promise.reject(error); }
      compiling.catch(error => console.warn('Quality shader warmup failed:', error))
        .finally(() => { pending.done = true; });
    }
    const pending = this.pending;
    if (!pending) return false;
    const heldMs = this.clock() - pending.start;
    if (!pending.done && heldMs < this.maxHoldMs) return true;
    this.pending = null;
    this.onSettled?.({ heldMs: Math.round(heldMs), timedOut: !pending.done });
    return false;
  }
}
