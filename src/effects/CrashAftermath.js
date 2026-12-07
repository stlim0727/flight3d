import * as THREE from 'three';
import { applyLogDepthOffset } from '../environment/RunwayMarkings.js';

/**
 * What a crash leaves in the scene after the initial burst (#1301): white
 * water on the sea and gouges, scrapes or snow furrows where wreckage slid
 * (phase 1), and a cue each time a piece strikes the ground or the sea again
 * (phase 2, `AircraftBreakup` contact events). It is
 * advanced only on the shared fixed physics step, with a seeded generator, so
 * one long deterministic step and many short ones leave the same marks.
 * Calibration follows Rolandjg/fableflight `crash.rs` (`Foam`, `piece_splash`).
 */

export const AFTERMATH_LIMITS = Object.freeze({ foam: 24, trail: 64, contacts: 48 });
// Ground with at least this snow share takes snow mist and pale furrows.
export const SNOW_COVER_MIN = 0.5;

const STRUCTURE_TYPES = new Set(['TOWER', 'BUILDING', 'SHIP', 'AIRCRAFT']);
// Foam rides just above the mean sea surface, trails just above the ground.
const FOAM_LIFT = 0.12;
const TRAIL_LIFT = 0.08;
const FOAM_FADE_IN = 0.25;
const FOAM_GROWTH_TIME = 10;
// A piece is on the ground while its contact sphere is within this of the floor.
const CONTACT_EPSILON = 0.05;
// Slower than this a piece rests or rolls; it does not plough a furrow.
const SKID_MIN_SPEED = 1.5;
const SKID_SPACING = 4;
// A tumbling piece that leaves the ground for longer than this starts a new trail.
const SKID_MAX_GAP = 3;
const TRAIL_LIFE = 180;
const TRAIL_FADE = 30;
const TRAIL_FADE_IN = 0.2;
const FLOAT_MIN_SPEED = 0.5;
const ENTRY_FOAM_MIN_SIZE = 0.6;
const ENTRY_FOAM_MAX_LIFE = 110;
const TRAIL_COLORS = {
  terrain: { color: new THREE.Color(0x3a2b1c), alpha: 0.85 },
  // Metal on asphalt leaves soot-black streaks, not a pale scratch.
  runway: { color: new THREE.Color(0x1d1b19), alpha: 0.75 },
  // A furrow in snow is packed, shadowed snow: paler than earth, darker than drift.
  snow: { color: new THREE.Color(0xb9c6d2), alpha: 0.8 },
};
const FOAM_COLOR = new THREE.Color(0xf4f8f8);
// White water is lace over the sea, not a solid sheet: overlapping patches
// must still let the water show through.
const FOAM_OPACITY = 0.7;
const TEXTURE_SIZE = 128;

/** mulberry32: small, fast and identical on every platform. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The seed depends only on where and when the impact happened. */
export function aftermathSeed(point, time = 0) {
  let h = 0x811c9dc5;
  for (const value of [point?.x ?? 0, point?.y ?? 0, point?.z ?? 0, time * 120]) {
    h = Math.imul(h ^ (Math.round(value * 100) | 0), 0x01000193) >>> 0;
  }
  return h;
}

/** Surface class at impact: water, runway, terrain or structure; air bursts leave none. */
export function classifyImpactSurface(crashResult, isOnRunway = null, terrain = null) {
  const type = crashResult?.type;
  if (!type || type === 'AIR') return null;
  if (type === 'WATER') return 'water';
  if (STRUCTURE_TYPES.has(type)) return 'structure';
  const point = crashResult.point;
  if (point && isOnRunway?.(point.x, point.z)) return 'runway';
  if (point && (terrain?.getSnowCover?.(point.x, point.z) ?? 0) >= SNOW_COVER_MIN) return 'snow';
  return 'terrain';
}

function createAftermathTexture(kind) {
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4);
  const random = seededRandom(kind === 'foam' ? 0x6f61 : 0x7472);
  // Value noise at two scales, so the foam is lacy and the gouge streaked.
  const octave = cells => {
    const grid = Array.from({ length: (cells + 1) * (cells + 1) }, random);
    return (u, v) => {
      const x = u * cells, y = v * cells;
      const i = Math.min(cells - 1, Math.floor(x)), j = Math.min(cells - 1, Math.floor(y));
      const fx = THREE.MathUtils.smoothstep(x - i, 0, 1), fy = THREE.MathUtils.smoothstep(y - j, 0, 1);
      const g = (a, b) => grid[b * (cells + 1) + a];
      const top = g(i, j) * (1 - fx) + g(i + 1, j) * fx;
      const bottom = g(i, j + 1) * (1 - fx) + g(i + 1, j + 1) * fx;
      return top * (1 - fy) + bottom * fy;
    };
  };
  const coarse = octave(8), fine = octave(24);
  const noise = (u, v) => 0.6 * coarse(u, v) + 0.4 * fine(u, v);
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const u = (x + 0.5) / TEXTURE_SIZE, v = (y + 0.5) / TEXTURE_SIZE;
      let alpha;
      if (kind === 'foam') {
        const r = Math.hypot(u - 0.5, v - 0.5) * 2;
        const edge = 1 - THREE.MathUtils.smoothstep(r, 0.35 + 0.4 * coarse(u, v), 1);
        // Threshold the noise into bubbly lace with open water between.
        alpha = edge * (0.15 + 0.85 * THREE.MathUtils.smoothstep(noise(u, v), 0.4, 0.62));
      } else {
        // Across the trail (u): a soft-edged furrow; along it (v): streaks.
        const across = 1 - Math.pow(Math.abs(2 * u - 1), 2.5);
        alpha = across * (0.55 + 0.45 * THREE.MathUtils.smoothstep(noise(u, v * 0.25), 0.3, 0.7));
      }
      const o = (y * TEXTURE_SIZE + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 255;
      data[o + 3] = Math.round(255 * THREE.MathUtils.clamp(alpha, 0, 1));
    }
  }
  const texture = new THREE.DataTexture(data, TEXTURE_SIZE, TEXTURE_SIZE, THREE.RGBAFormat);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Unlit, vertex-faded decal. The shared log-depth bias keeps it above the
 * ground and sea it lies on; startup warmup links the same program.
 */
function createAftermathMaterial(map) {
  return applyLogDepthOffset(new THREE.MeshBasicMaterial({
    map,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  }), 2);
}

function createQuadGeometry(capacity) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 12), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(capacity * 8), 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(capacity * 16), 4));
  const index = new Uint16Array(capacity * 6);
  for (let i = 0; i < capacity; i++) {
    index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.setDrawRange(0, 0);
  return geometry;
}

/** One quad with the aftermath program, for the startup explosion shader warmup. */
export function createAftermathWarmupMesh() {
  const geometry = createQuadGeometry(1);
  geometry.setDrawRange(0, 6);
  const mesh = new THREE.Mesh(geometry, createAftermathMaterial(createAftermathTexture('foam')));
  mesh.name = 'CrashAftermathWarmup';
  return mesh;
}

export class CrashAftermath {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'CrashAftermath';
    this.foamTexture = createAftermathTexture('foam');
    this.trailTexture = createAftermathTexture('trail');
    this.foamMesh = this.createLayer('crash-foam', AFTERMATH_LIMITS.foam, this.foamTexture);
    this.trailMesh = this.createLayer('crash-trail', AFTERMATH_LIMITS.trail, this.trailTexture);
    // Trails draw under the foam where a slide ends in the water.
    this.trailMesh.renderOrder = 1;
    this.foamMesh.renderOrder = 2;
    this.scene?.add(this.group);
    this.reset();
  }

  createLayer(name, capacity, map) {
    const mesh = new THREE.Mesh(createQuadGeometry(capacity), createAftermathMaterial(map));
    mesh.name = name;
    // Quads are rewritten in world space every step; bounds would always be stale.
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.group.add(mesh);
    return mesh;
  }

  reset() {
    this.active = false;
    this.surface = null;
    this.time = 0;
    this.foam = [];
    this.trail = [];
    this.pieceState = new Map();
    this.contacts = [];
    this.cues = [];
    this.random = seededRandom(0);
    this.isOnRunway = null;
    this.writeGeometry();
  }

  /**
   * Starts the aftermath of a crash. `time` is the simulation time of the
   * impact, `waterLevel` the visible sea surface (or null), `scale` the
   * aircraft's size next to a light single. `seed` (a replay's recorded one)
   * overrides the seed from the impact point and time.
   */
  begin(crashResult, velocity = new THREE.Vector3(), { time = 0, seed = null, waterLevel = null, scale = 1, isOnRunway = null, terrain = null } = {}) {
    this.reset();
    const surface = classifyImpactSurface(crashResult, isOnRunway, terrain);
    if (!surface) return;
    this.active = true;
    this.surface = surface;
    this.isOnRunway = isOnRunway;
    const point = crashResult.point ?? new THREE.Vector3();
    this.random = seededRandom(Number.isInteger(seed) ? seed : aftermathSeed(point, time));
    if (surface !== 'water') return;
    const speed = Math.max(velocity.length(), (crashResult.speedKnots || 0) / 1.94384);
    const power = THREE.MathUtils.clamp(speed / 65, 0.7, 2.2);
    const s = THREE.MathUtils.clamp(scale, 1, 3);
    const level = Number.isFinite(waterLevel) ? waterLevel : point.y;
    const base = new THREE.Vector3(point.x, level, point.z);
    const forward = new THREE.Vector3(velocity.x, 0, velocity.z);
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, 1);
    forward.normalize();
    // White water where it went in, and a second patch where the wreck slid on.
    this.addFoam(base, (5 + 3.5 * power) * s, 0.9, 150);
    this.addFoam(base.clone().addScaledVector(forward, (6 + 4 * power) * s), (4 + 2 * power) * s, 0.7, 110, 0.2);
  }

  addFoam(at, r0, grow, life, delay = 0) {
    if (this.foam.length >= AFTERMATH_LIMITS.foam) {
      // Replace the patch nearest its end rather than refusing the new one.
      let oldest = 0;
      for (let i = 1; i < this.foam.length; i++) {
        if (this.foam[i].t0 + this.foam[i].life < this.foam[oldest].t0 + this.foam[oldest].life) oldest = i;
      }
      this.foam.splice(oldest, 1);
    }
    this.foam.push({ x: at.x, y: at.y, z: at.z, r0, grow, life, t0: this.time + delay, angle: this.random() * Math.PI * 2 });
  }

  addTrail(from, to, width, surface) {
    if (this.trail.length >= AFTERMATH_LIMITS.trail) this.trail.shift();
    this.trail.push({
      ax: from.x, ay: from.y, az: from.z,
      bx: to.x, by: to.y, bz: to.z,
      width, surface, t0: this.time,
      // Each segment's texture starts somewhere else along the streaks.
      v0: this.random(),
    });
  }

  /** Ground class under (x, z): snow, runway or terrain. */
  groundSurface(x, z, terrain) {
    if (this.isOnRunway?.(x, z)) return 'runway';
    if ((terrain?.getSnowCover?.(x, z) ?? 0) >= SNOW_COVER_MIN) return 'snow';
    return 'terrain';
  }

  /**
   * Advance by one fixed physics step and record what the debris did in it:
   * `contacts` are the breakup's secondary contact events for the step.
   */
  update(dt, pieces = [], terrain = null, waterLevel = null, contacts = []) {
    if (!this.active || !(dt > 0)) return;
    this.time += dt;
    for (const piece of pieces ?? []) this.trackPiece(piece, terrain, waterLevel);
    for (const contact of contacts ?? []) this.recordContact(contact, terrain);
    this.foam = this.foam.filter(f => this.time - f.t0 < f.life);
    this.trail = this.trail.filter(t => this.time - t.t0 < TRAIL_LIFE);
    this.writeGeometry(terrain);
  }

  /** Turn a debris contact into a cue for the effects and audio (bounded per crash). */
  recordContact(contact, terrain) {
    if (this.contacts.length >= AFTERMATH_LIMITS.contacts) return;
    const { point, closing } = contact;
    const surface = contact.surface === 'water' ? 'water' : this.groundSurface(point.x, point.z, terrain);
    const radius = contact.piece?.radius ?? 1;
    const cue = {
      surface,
      point: point.clone(),
      velocity: contact.velocity?.clone() ?? new THREE.Vector3(),
      closing,
      size: THREE.MathUtils.clamp(2 * radius, 0.6, 8),
      time: this.time,
    };
    this.contacts.push(cue);
    this.cues.push(cue);
  }

  /** Cues recorded since the last call, oldest first; the queue is emptied. */
  takeCues() {
    const cues = this.cues;
    this.cues = [];
    return cues;
  }

  trackPiece(piece, terrain, waterLevel) {
    const position = piece.object?.position;
    if (!position) return;
    let state = this.pieceState.get(piece);
    if (!state) {
      state = { wet: false, foamAt: null, trailAt: null };
      this.pieceState.set(piece, state);
    }
    const radius = piece.radius ?? 1;
    const size = THREE.MathUtils.clamp(2 * radius, 0.6, 8);
    const velocity = piece.velocity ?? new THREE.Vector3();
    const horizontal = Math.hypot(velocity.x, velocity.z);
    const floor = terrain?.getHeight?.(position.x, position.z) ?? 0;
    if (Number.isFinite(waterLevel) && floor < waterLevel) {
      state.trailAt = null;
      const inWater = position.y - radius <= waterLevel;
      const surfacePoint = new THREE.Vector3(position.x, waterLevel, position.z);
      if (inWater && !state.wet) {
        // A piece going in throws up its own patch of white water.
        const closing = Math.max(0, -velocity.y);
        if (size > ENTRY_FOAM_MIN_SIZE) {
          this.addFoam(surfacePoint, size * 1.3 + closing * 0.25, 0.8, Math.min(ENTRY_FOAM_MAX_LIFE, 50 + closing * 3));
        }
        state.foamAt = surfacePoint;
      } else if (inWater && horizontal > FLOAT_MIN_SPEED && state.foamAt
        && state.foamAt.distanceTo(surfacePoint) > SKID_SPACING + size) {
        // Wreckage still driving through the water leaves a broken wake of foam.
        this.addFoam(surfacePoint, size * 0.9 + 1, 0.6, 70);
        state.foamAt = surfacePoint;
      }
      state.wet = inWater;
      return;
    }
    state.wet = false;
    state.foamAt = null;
    const grounded = position.y - radius <= floor + CONTACT_EPSILON;
    if (!grounded) return;
    const contact = new THREE.Vector3(position.x, floor, position.z);
    if (!state.trailAt || horizontal < SKID_MIN_SPEED) {
      state.trailAt = horizontal < SKID_MIN_SPEED ? null : contact;
      return;
    }
    const spacing = SKID_SPACING + size;
    const distance = Math.hypot(contact.x - state.trailAt.x, contact.z - state.trailAt.z);
    if (distance < spacing) return;
    // A long hop (a tumble off a bounce) does not draw a furrow through the air.
    if (distance <= spacing * SKID_MAX_GAP) {
      const mid = state.trailAt.clone().lerp(contact, 0.5);
      const surface = this.groundSurface(mid.x, mid.z, terrain);
      this.addTrail(state.trailAt, contact, THREE.MathUtils.clamp(size * 0.8, 0.5, 6), surface);
    }
    state.trailAt = contact;
  }

  foamAlpha(f) {
    const age = this.time - f.t0;
    if (age < 0 || age >= f.life) return 0;
    return FOAM_OPACITY * Math.pow(1 - age / f.life, 0.8) * Math.min(1, age / FOAM_FADE_IN);
  }

  foamRadius(f) {
    const age = Math.max(0, this.time - f.t0);
    return f.r0 * (1 + f.grow * (1 - Math.exp(-age / FOAM_GROWTH_TIME)));
  }

  trailAlpha(t) {
    const age = this.time - t.t0;
    if (age < 0 || age >= TRAIL_LIFE) return 0;
    return TRAIL_COLORS[t.surface].alpha * Math.min(1, age / TRAIL_FADE_IN, (TRAIL_LIFE - age) / TRAIL_FADE);
  }

  writeGeometry(terrain = null) {
    this.writeFoam();
    this.writeTrail(terrain);
  }

  writeFoam() {
    const geometry = this.foamMesh.geometry;
    const position = geometry.attributes.position, uv = geometry.attributes.uv, color = geometry.attributes.color;
    let n = 0;
    for (const f of this.foam) {
      const alpha = this.foamAlpha(f);
      if (alpha <= 0) continue;
      const r = this.foamRadius(f);
      const c = Math.cos(f.angle) * r, s = Math.sin(f.angle) * r;
      const corners = [[-c + s, -s - c], [c + s, s - c], [c - s, s + c], [-c - s, -s + c]];
      corners.forEach(([dx, dz], k) => {
        position.setXYZ(n * 4 + k, f.x + dx, f.y + FOAM_LIFT, f.z + dz);
        color.setXYZW(n * 4 + k, FOAM_COLOR.r, FOAM_COLOR.g, FOAM_COLOR.b, alpha);
      });
      uv.setXY(n * 4, 0, 0); uv.setXY(n * 4 + 1, 1, 0); uv.setXY(n * 4 + 2, 1, 1); uv.setXY(n * 4 + 3, 0, 1);
      n++;
    }
    this.finishLayer(this.foamMesh, n);
  }

  writeTrail(terrain) {
    const geometry = this.trailMesh.geometry;
    const position = geometry.attributes.position, uv = geometry.attributes.uv, color = geometry.attributes.color;
    const side = new THREE.Vector3();
    let n = 0;
    for (const t of this.trail) {
      const alpha = this.trailAlpha(t);
      if (alpha <= 0) continue;
      side.set(t.bz - t.az, 0, t.ax - t.bx);
      const length = side.length();
      if (length < 1e-6) continue;
      side.multiplyScalar(t.width / (2 * length));
      const corners = [
        [t.ax - side.x, t.az - side.z, t.ay], [t.ax + side.x, t.az + side.z, t.ay],
        [t.bx + side.x, t.bz + side.z, t.by], [t.bx - side.x, t.bz - side.z, t.by],
      ];
      const { color: tint } = TRAIL_COLORS[t.surface];
      corners.forEach(([x, z, y], k) => {
        // Drape each corner on the ground beneath it.
        const ground = terrain?.getHeight?.(x, z);
        position.setXYZ(n * 4 + k, x, (Number.isFinite(ground) ? ground : y) + TRAIL_LIFT, z);
        color.setXYZW(n * 4 + k, tint.r, tint.g, tint.b, alpha);
      });
      const v1 = t.v0 + length / Math.max(t.width, 0.5) * 0.25;
      uv.setXY(n * 4, 0, t.v0); uv.setXY(n * 4 + 1, 1, t.v0); uv.setXY(n * 4 + 2, 1, v1); uv.setXY(n * 4 + 3, 0, v1);
      n++;
    }
    this.finishLayer(this.trailMesh, n);
  }

  finishLayer(mesh, count) {
    const geometry = mesh.geometry;
    geometry.setDrawRange(0, count * 6);
    for (const name of ['position', 'uv', 'color']) geometry.attributes[name].needsUpdate = true;
    mesh.visible = count > 0;
  }

  /** Marks drawn this step whose opacity is at least `minAlpha`. */
  visibleCount(minAlpha = 0.05) {
    return {
      foam: this.foam.filter(f => this.foamAlpha(f) >= minAlpha).length,
      trail: this.trail.filter(t => this.trailAlpha(t) >= minAlpha).length,
    };
  }

  /** Plain state for comparisons (determinism tests, diagnostics). */
  snapshot() {
    return {
      active: this.active,
      surface: this.surface,
      time: this.time,
      foam: this.foam.map(f => ({ x: f.x, z: f.z, radius: this.foamRadius(f), alpha: this.foamAlpha(f) })),
      trail: this.trail.map(t => ({ ax: t.ax, az: t.az, bx: t.bx, bz: t.bz, width: t.width, surface: t.surface, alpha: this.trailAlpha(t) })),
      contacts: this.contacts.map(c => ({ surface: c.surface, x: c.point.x, y: c.point.y, z: c.point.z, closing: c.closing, time: c.time })),
    };
  }

  clear() {
    this.reset();
  }

  dispose() {
    this.reset();
    for (const mesh of [this.foamMesh, this.trailMesh]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.foamTexture.dispose();
    this.trailTexture.dispose();
    this.scene?.remove(this.group);
  }
}
