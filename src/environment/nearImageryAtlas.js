import * as THREE from 'three';

/**
 * Rolling near-camera high-zoom satellite imagery atlas (z15/z16/z17).
 *
 * OpenWorldTerrain stitches z11 tiles (16 km × 16 km), where z14 already
 * takes 64 tiles (2048×2048) per tile. At low altitude (~70 m), z14 (~7.8 m/px
 * at mid-latitudes) magnifies visibly. Like tailfin's detail window, this class
 * composites only a small camera-centered Web Mercator square (6×6 = 1536 px on
 * balanced, 8×8 = 2048 px on high) into a single GPU texture so z16 (~1.95 m/px)
 * and z17 (~0.97 m/px) use the same or smaller memory/network budget as one z14 tile.
 */

export const NEAR_IMAGERY_TILE_PX = 256;
export const NEAR_IMAGERY_FADE_MS = 400;
export const NEAR_IMAGERY_RETRY_MS = 15000;
export const NEAR_IMAGERY_MIN_RELOAD_MS = 2500;
export const NEAR_IMAGERY_FAST_Z16_SPEED_MPS = 140; // ~272 kt
export const NEAR_IMAGERY_FAST_Z15_SPEED_MPS = 280; // ~544 kt
export const NEAR_IMAGERY_EDGE_FADE = 0.12;
export const NEAR_IMAGERY_ANTARCTICA_LAT = -60;

// Altitude hysteresis bands (metres above sea/local ground).
export const NEAR_IMAGERY_Z17_ENTER_M = 450;
export const NEAR_IMAGERY_Z17_EXIT_M = 650;
export const NEAR_IMAGERY_Z16_ENTER_M = 2500;
export const NEAR_IMAGERY_Z16_EXIT_M = 3200;
export const NEAR_IMAGERY_Z15_ENTER_M = 5800;
export const NEAR_IMAGERY_Z15_EXIT_M = 6600;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function wrapTileX(x, zoom) {
  const n = 2 ** zoom;
  return ((x % n) + n) % n;
}

export function tileDeltaX(a, b, zoom) {
  const n = 2 ** zoom;
  let d = a - b;
  if (d > n / 2) d -= n;
  if (d < -n / 2) d += n;
  return d;
}

export function tileToWgs84(x, y, zoom) {
  const n = 2 ** zoom;
  const lon = (x / n) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * RAD2DEG;
  return { lat, lon };
}

export function wgs84ToTileFloat(lat, lon, zoom) {
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = clampedLat * DEG2RAD;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/**
 * Choose the target imagery zoom level with altitude hysteresis.
 * Returns 0 when high-zoom overlay should be disabled (high altitude or Antarctica).
 */
export function selectNearImageryZoom(altitudeM, latitude, currentZoom = 0) {
  if (!Number.isFinite(altitudeM) || !Number.isFinite(latitude)) return 0;
  // Esri World Imagery returns a static placeholder above z13 south of 60°S.
  if (latitude < NEAR_IMAGERY_ANTARCTICA_LAT) return 0;
  const alt = Math.max(0, altitudeM);
  if (alt <= NEAR_IMAGERY_Z17_ENTER_M) return 17;
  if (alt <= NEAR_IMAGERY_Z17_EXIT_M) return currentZoom === 17 ? 17 : 16;
  if (alt <= NEAR_IMAGERY_Z16_ENTER_M) return 16;
  if (alt <= NEAR_IMAGERY_Z16_EXIT_M) return currentZoom === 16 ? 16 : 15;
  if (alt <= NEAR_IMAGERY_Z15_ENTER_M) return 15;
  if (alt <= NEAR_IMAGERY_Z15_EXIT_M) return currentZoom === 15 ? 15 : 0;
  return 0;
}

/** Compute the Web Mercator tile window centered around (lat, lon). */
export function computeNearImageryWindow(lat, lon, zoom, tileCount) {
  const n = 2 ** zoom;
  const { x: fx, y: fy } = wgs84ToTileFloat(lat, lon, zoom);
  const centerX = wrapTileX(Math.floor(fx), zoom);
  const centerY = Math.max(0, Math.min(n - 1, Math.floor(fy)));
  const half = Math.floor(tileCount / 2);
  const minX = wrapTileX(centerX - half, zoom);
  const minY = Math.max(0, Math.min(n - tileCount, centerY - half));
  return {
    zoom,
    tileCount,
    centerX,
    centerY,
    minX,
    minY,
    key: `${zoom}/${minX}/${minY}/${tileCount}`,
  };
}

/** Project a Web Mercator tile window to local-metre bounds [west, north, east, south]. */
export function projectWindowBounds(win, project) {
  const nw = tileToWgs84(win.minX, win.minY, win.zoom);
  const se = tileToWgs84(win.minX + win.tileCount, win.minY + win.tileCount, win.zoom);
  const [ax, az] = project(nw.lat, nw.lon);
  const [bx, bz] = project(se.lat, se.lon);
  const west = Math.min(ax, bx);
  const east = Math.max(ax, bx);
  const north = Math.min(az, bz);
  const south = Math.max(az, bz);
  return [west, north, east, south];
}

export class NearImageryAtlas {
  /**
   * @param {Object} options
   * @param {(lat: number, lon: number) => [number, number]} options.project
   * @param {(z: number, x: number, y: number) => Promise<HTMLImageElement|ImageBitmap|null>} options.getImagery
   * @param {number} [options.tileCount=6] - Grid dimension (e.g. 6 → 6×6 = 1536 px, 8 → 8×8 = 2048 px)
   * @param {number} [options.anisotropy=8]
   * @param {() => number} [options.now]
   * @param {(size: number) => HTMLCanvasElement} [options.createCanvas]
   */
  constructor({
    project,
    getImagery,
    tileCount = 6,
    anisotropy = 8,
    now = () => performance.now(),
    createCanvas = size => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      return canvas;
    },
  }) {
    this.project = project;
    this.getImagery = getImagery;
    this.tileCount = Math.max(0, Math.floor(tileCount));
    this.anisotropy = Math.max(1, anisotropy);
    this.now = now;
    this.createCanvas = createCanvas;

    this.activeWindow = null;
    this.activeBounds = null;
    this.pendingKey = null;
    this.retryKey = null;
    this.retryAt = 0;
    this.requestId = 0;
    this.disposed = false;
    this.targetZoom = 0;
    this.blend = 0;
    this.lastUpdateAt = 0;
    this.lastLoadAt = -Infinity;
    this.lastLat = null;
    this.lastLon = null;
    this.speedMps = 0;

    this.placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    this.placeholder.needsUpdate = true;
    this.texture = null;
    this.canvas = null;
    this.context = null;
    this.canvasSize = 0;

    this.uniforms = {
      uNearImageryMap: { value: this.placeholder },
      // (west, north, invWidth, invHeight)
      uNearImageryBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
      uNearImageryBlend: { value: 0 },
    };
  }

  setConfig({ tileCount, anisotropy }) {
    const nextCount = Math.max(0, Math.floor(tileCount ?? this.tileCount));
    const nextAniso = Math.max(1, anisotropy ?? this.anisotropy);
    if (nextAniso !== this.anisotropy) {
      this.anisotropy = nextAniso;
      if (this.texture) {
        this.texture.anisotropy = nextAniso;
        this.texture.needsUpdate = true;
      }
    }
    if (nextCount !== this.tileCount) {
      this.tileCount = nextCount;
      this.retryKey = null;
      this.retryAt = 0;
      if (nextCount === 0) {
        this.requestId++;
        this.pendingKey = null;
        this.targetZoom = 0;
        this.clearTexture();
      }
    }
  }

  clearTexture() {
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
    this.canvas = null;
    this.context = null;
    this.canvasSize = 0;
    this.uniforms.uNearImageryMap.value = this.placeholder;
    this.uniforms.uNearImageryBounds.value.set(0, 0, 0, 0);
    this.uniforms.uNearImageryBlend.value = 0;
    this.activeWindow = null;
    this.activeBounds = null;
    this.blend = 0;
  }

  shouldFetch(nextWin) {
    if (!this.activeWindow) return true;
    if (this.activeWindow.zoom !== nextWin.zoom || this.activeWindow.tileCount !== nextWin.tileCount) {
      return true;
    }
    const threshold = Math.max(1, Math.floor(nextWin.tileCount / 3));
    const dx = Math.abs(tileDeltaX(nextWin.centerX, this.activeWindow.centerX, nextWin.zoom));
    const dy = Math.abs(nextWin.centerY - this.activeWindow.centerY);
    return dx >= threshold || dy >= threshold;
  }

  update(lat, lon, altitudeM) {
    if (this.disposed) return;
    const now = this.now();
    const dt = this.lastUpdateAt > 0 ? Math.max(0, now - this.lastUpdateAt) : 0;
    this.lastUpdateAt = now;

    if (dt > 0 && dt < 5000 && this.lastLat != null && this.lastLon != null) {
      const cosLat = Math.cos(lat * DEG2RAD);
      const dxM = (lon - this.lastLon) * 111320 * cosLat;
      const dyM = (lat - this.lastLat) * 110540;
      const instSpeed = Math.hypot(dxM, dyM) / (dt / 1000);
      if (Number.isFinite(instSpeed) && instSpeed < 1500) {
        this.speedMps = this.speedMps === 0 ? instSpeed : this.speedMps * 0.8 + instSpeed * 0.2;
      }
    } else if (dt >= 5000) {
      this.speedMps = 0;
    }
    this.lastLat = lat;
    this.lastLon = lon;

    if (this.tileCount <= 0) {
      this.targetZoom = 0;
      return;
    }

    let desiredZoom = selectNearImageryZoom(altitudeM, lat, this.activeWindow?.zoom ?? this.targetZoom);
    if (desiredZoom > 15 && this.speedMps >= NEAR_IMAGERY_FAST_Z15_SPEED_MPS) {
      desiredZoom = 15;
    } else if (desiredZoom > 16 && this.speedMps >= NEAR_IMAGERY_FAST_Z16_SPEED_MPS) {
      desiredZoom = 16;
    }
    this.targetZoom = desiredZoom;

    if (desiredZoom > 0) {
      let nextWin = computeNearImageryWindow(lat, lon, desiredZoom, this.tileCount);
      let retryBlocked = this.retryKey === nextWin.key && now < this.retryAt;
      // If z17 fails (e.g. ocean/rural coverage gap), fall back to z16 during cooldown
      // so low-altitude flights never drop back all the way to z14.
      if (retryBlocked && desiredZoom === 17) {
        const fallbackWin = computeNearImageryWindow(lat, lon, 16, this.tileCount);
        if (!(this.retryKey === fallbackWin.key && now < this.retryAt)) {
          nextWin = fallbackWin;
          retryBlocked = false;
        }
      }
      const reloadReady = !this.activeWindow || now - this.lastLoadAt >= NEAR_IMAGERY_MIN_RELOAD_MS;
      if (!retryBlocked && reloadReady && this.pendingKey !== nextWin.key && this.shouldFetch(nextWin)) {
        void this.loadWindow(nextWin);
      }
    } else {
      // Cancel any in-flight high-zoom fetch once we climb above the cutoff.
      if (this.pendingKey) {
        this.requestId++;
        this.pendingKey = null;
      }
    }

    // Fade in when we have an active atlas matching the enabled state; fade out when disabled.
    const wantVisible = Boolean(this.texture && this.activeWindow && desiredZoom > 0);
    const step = dt > 0 ? dt / NEAR_IMAGERY_FADE_MS : 1;
    if (wantVisible) {
      this.blend = Math.min(1, this.blend + step);
    } else {
      this.blend = Math.max(0, this.blend - step);
      if (this.blend === 0 && desiredZoom === 0 && this.texture) {
        this.clearTexture();
      }
    }
    this.uniforms.uNearImageryBlend.value = this.blend;
  }

  async loadWindow(win) {
    const reqId = ++this.requestId;
    this.pendingKey = win.key;
    const { zoom, minX, minY, tileCount } = win;
    const total = tileCount * tileCount;
    let images;
    try {
      images = await Promise.all(
        Array.from({ length: total }, (_, i) => {
          const tx = wrapTileX(minX + (i % tileCount), zoom);
          const ty = minY + Math.floor(i / tileCount);
          return this.getImagery(zoom, tx, ty);
        }),
      );
    } catch {
      if (reqId === this.requestId) {
        this.pendingKey = null;
        this.retryKey = win.key;
        this.retryAt = this.now() + NEAR_IMAGERY_RETRY_MS;
      }
      return;
    }

    if (this.disposed || reqId !== this.requestId) return;
    this.pendingKey = null;

    const valid = images.every(
      img => img && img.width === NEAR_IMAGERY_TILE_PX && img.height === NEAR_IMAGERY_TILE_PX,
    );
    if (!valid) {
      this.retryKey = win.key;
      this.retryAt = this.now() + NEAR_IMAGERY_RETRY_MS;
      return;
    }

    const bounds = projectWindowBounds(win, this.project);
    const width = bounds[2] - bounds[0];
    const height = bounds[3] - bounds[1];
    if (!(width > 0 && height > 0)) return;

    const size = tileCount * NEAR_IMAGERY_TILE_PX;
    const reuseTexture = Boolean(this.texture && this.canvas && this.context && this.canvasSize === size);
    let canvas;
    let context;
    let texture;
    if (reuseTexture) {
      canvas = this.canvas;
      context = this.context;
      texture = this.texture;
    } else {
      canvas = this.createCanvas(size);
      context = canvas.getContext('2d', { alpha: false });
      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = this.anisotropy;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
    }
    for (let i = 0; i < total; i++) {
      const col = i % tileCount;
      const row = Math.floor(i / tileCount);
      context.drawImage(images[i], col * NEAR_IMAGERY_TILE_PX, row * NEAR_IMAGERY_TILE_PX);
    }
    texture.needsUpdate = true;

    const prevTexture = this.texture;
    this.canvas = canvas;
    this.context = context;
    this.canvasSize = size;
    this.texture = texture;
    this.activeWindow = win;
    this.activeBounds = bounds;
    this.lastLoadAt = this.now();
    this.retryKey = null;
    this.retryAt = 0;
    this.uniforms.uNearImageryMap.value = texture;
    this.uniforms.uNearImageryBounds.value.set(bounds[0], bounds[1], 1 / width, 1 / height);
    // Start smoothly from 0 on first activation; cross-replace immediately if already visible.
    if (!prevTexture) {
      this.blend = 0;
      this.lastUpdateAt = this.now();
    }
    this.uniforms.uNearImageryBlend.value = this.blend;
    if (prevTexture && prevTexture !== texture) prevTexture.dispose();
  }

  snapshot() {
    return {
      tileCount: this.tileCount,
      targetZoom: this.targetZoom,
      activeZoom: this.activeWindow?.zoom ?? 0,
      loaded: Boolean(this.texture && this.activeWindow),
      pending: Boolean(this.pendingKey),
      blend: Number(this.blend.toFixed(3)),
      bounds: this.activeBounds ? this.activeBounds.map(v => Math.round(v)) : null,
      key: this.activeWindow?.key ?? null,
    };
  }

  dispose() {
    this.disposed = true;
    this.requestId++;
    this.pendingKey = null;
    this.clearTexture();
    this.placeholder.dispose();
  }
}
