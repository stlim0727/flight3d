import * as THREE from 'three';

// Live instrument display rectangles in 1376x768 panel pixel coordinates.
// Rendered behind transparent PNG bezel cutouts, so these areas also occlude exterior labels.
const PHOTO_DISPLAY_RECTS = Object.freeze([
  Object.freeze({ x: 605, y: 456, w: 131, h: 149 }),
  Object.freeze({ x: 768, y: 456, w: 132, h: 149 }),
  Object.freeze({ x: 950, y: 458, w: 58, h: 87 }),
  Object.freeze({ x: 1034, y: 456, w: 132, h: 149 }),
]);

/**
 * Helper to safely load textures in both Browser and Node.js environments
 */
function loadTextureSafe(url) {
  if (typeof window === 'undefined') {
    return new THREE.Texture();
  }
  const loader = new THREE.TextureLoader();
  const tex = loader.load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Boeing 737 Photorealistic 2D Cockpit Overlay (Photo Panel)
 * 
 * Provides an authentic, real-photo cockpit flight deck overlay:
 * 1. 100% photorealistic Boeing 737 captain flight deck with molded glare shield,
 *    MCP autopilot panel, window pillars, compass, and captain control yoke.
 * 2. Transparent windshield cutouts through which the real-time 3D runway, ALS lighting,
 *    terrain, sky, clouds, and Gimpo airport are visible without blocky 3D primitives.
 * 3. Live 60 FPS vector instrumentation (PFD, ND, Upper EICAS, ISFD) rendered inside
 *    display unit bezel cutouts with subpixel alignment.
 */
export class CockpitPhotoOverlay {
  constructor(pfdCanvas = null, ndCanvas = null, eicasCanvas = null, isfdCanvas = null) {
    this.pfdCanvas = pfdCanvas;
    this.ndCanvas = ndCanvas;
    this.eicasCanvas = eicasCanvas;
    this.isfdCanvas = isfdCanvas;

    this.enabled = true;
    this.panelWidth = 1376.0;
    this.panelHeight = 768.0;
    this.panelAspect = this.panelWidth / this.panelHeight;

    // Dedicated 2D Orthographic Scene & Camera
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(
      -this.panelAspect,
      this.panelAspect,
      1.0,
      -1.0,
      0.1,
      10.0
    );
    this.camera.position.z = 5.0;

    // Root group for all overlay elements
    this.group = new THREE.Group();
    this.scene.add(this.group);

    // Subtle yoke articulation state
    this.yokeRollAngle = 0;
    this._alphaMask = null;

    this.initMeshes();
  }

  initMeshes() {
    const W = this.panelWidth;
    const H = this.panelHeight;
    const aspect = this.panelAspect;

    // Helper to calculate NDC coordinates for screen quads
    const getScreenNDC = (px, py, pw, ph) => {
      const u = px / W;
      const v = py / H;
      const uw = pw / W;
      const vh = ph / H;
      return {
        x: -aspect + (u + uw * 0.5) * (2.0 * aspect),
        y: 1.0 - (v + vh * 0.5) * 2.0,
        w: uw * 2.0 * aspect,
        h: vh * 2.0
      };
    };

    // 1. Live Flight Instrument Screen Displays (Render Order 1: behind photo bezels)
    const createScreenMesh = (canvas, px, py, pw, ph, name) => {
      const coords = getScreenNDC(px, py, pw, ph);
      const geo = new THREE.PlaneGeometry(coords.w, coords.h);
      const texture = canvas?.texture || new THREE.Texture();
      const mat = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: false,
        depthTest: false,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.position.set(coords.x, coords.y, 0.5);
      mesh.renderOrder = 1;
      return mesh;
    };

    // Captain Primary Flight Display (PFD)
    this.pfdMesh = createScreenMesh(this.pfdCanvas, 605, 456, 131, 149, 'PFD_Screen');
    this.group.add(this.pfdMesh);

    // Captain Navigation Display (ND)
    this.ndMesh = createScreenMesh(this.ndCanvas, 768, 456, 132, 149, 'ND_Screen');
    this.group.add(this.ndMesh);

    // Integrated Standby Flight Display (ISFD)
    this.isfdMesh = createScreenMesh(this.isfdCanvas, 950, 458, 58, 87, 'ISFD_Screen');
    this.group.add(this.isfdMesh);

    // Upper Engine Indication and Crew Alerting System (EICAS)
    this.eicasMesh = createScreenMesh(this.eicasCanvas, 1034, 456, 132, 149, 'EICAS_Screen');
    this.group.add(this.eicasMesh);

    // 2. High-Resolution Real-Photo Cockpit Panel (Render Order 2: in front of screen displays)
    this.panelTexture = null;
    this.panelGeo = new THREE.PlaneGeometry(2.0 * aspect, 2.0);
    this.panelMat = new THREE.MeshBasicMaterial({
      map: null,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    this.panelMesh = new THREE.Mesh(this.panelGeo, this.panelMat);
    this.panelMesh.name = 'Cockpit_Photo_Panel';
    this.panelMesh.position.set(0, 0, 1.0);
    this.panelMesh.renderOrder = 2;
    this.group.add(this.panelMesh);
  }

  /**
   * Lazy-loads the 2D photo panel texture when 2D photo cockpit view is actually enabled.
   */
  ensurePanelTexture() {
    if (this.panelTexture) return this.panelTexture;
    this.panelTexture = loadTextureSafe(`${import.meta.env?.BASE_URL ?? '/'}textures/cockpit/b737_cockpit_panel_overlay.png`);
    if (this.panelMat) {
      this.panelMat.map = this.panelTexture;
      this.panelMat.needsUpdate = true;
    }
    return this.panelTexture;
  }

  /**
   * Resizes overlay camera and scales panel to seamlessly fit viewport
   */
  onResize(viewportWidth, viewportHeight) {
    if (!viewportWidth || !viewportHeight) return;

    const screenAspect = viewportWidth / viewportHeight;

    // Cover scaling: ensure photo panel fills the screen without black borders
    if (screenAspect >= this.panelAspect) {
      // Screen is wider than 16:9
      const scale = screenAspect / this.panelAspect;
      this.group.scale.set(scale, scale, 1);
    } else {
      // Screen is taller than 16:9 (tablet / mobile portrait / 4:3)
      // Slight vertical scale to keep instrument cluster comfortably centered
      this.group.scale.set(1.0, 1.0, 1.0);
    }

    this.camera.left = -screenAspect;
    this.camera.right = screenAspect;
    this.camera.top = 1.0;
    this.camera.bottom = -1.0;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Updates dynamic instrument textures and subtle animations
   */
  update(telemetry = {}) {
    if (!this.enabled) return;
    this.ensurePanelTexture();

    // Refresh dynamic canvas textures
    if (this.pfdCanvas?.texture) this.pfdCanvas.texture.needsUpdate = true;
    if (this.ndCanvas?.texture) this.ndCanvas.texture.needsUpdate = true;
    if (this.eicasCanvas?.texture) this.eicasCanvas.texture.needsUpdate = true;
    if (this.isfdCanvas?.texture) this.isfdCanvas.texture.needsUpdate = true;
  }

  /**
   * Builds a compact cached alpha mask from the loaded photo panel texture so
   * screen-space overlays (e.g. landmark labels) can test windshield vs. panel occlusion in O(1).
   */
  ensureAlphaMask() {
    if (this._alphaMask) return this._alphaMask;
    const img = this.panelTexture?.image;
    if (!img || !(img.width > 0) || !(img.height > 0) || img.complete === false) return null;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const width = 256;
    const height = 144;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext?.('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3];
    this._alphaMask = { width, height, alpha };
    return this._alphaMask;
  }

  /**
   * Returns true when a projected screen NDC point `(ndcX, ndcY)` lands on an
   * opaque cockpit panel, pillar, glareshield, or instrument display area.
   */
  isScreenPointOccluded(ndcX, ndcY) {
    if (!this.enabled) return false;
    const screenAspect = this.camera.right || this.panelAspect;
    const scaleX = this.group.scale.x || 1;
    const scaleY = this.group.scale.y || 1;
    const localX = (ndcX * screenAspect) / scaleX;
    const localY = ndcY / scaleY;
    const u = (localX + this.panelAspect) / (2 * this.panelAspect);
    const v = (1 - localY) / 2;
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;

    const px = u * this.panelWidth;
    const py = v * this.panelHeight;
    for (const rect of PHOTO_DISPLAY_RECTS) {
      if (px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h) {
        return true;
      }
    }

    const mask = this.ensureAlphaMask();
    if (!mask) return false;
    const mx = Math.min(mask.width - 1, Math.max(0, Math.floor(u * mask.width)));
    const my = Math.min(mask.height - 1, Math.max(0, Math.floor(v * mask.height)));
    return mask.alpha[my * mask.width + mx] >= 128;
  }

  /**
   * Renders the 2D photo cockpit overlay over the 3D scene
   */
  render(renderer) {
    if (!this.enabled || !renderer) return;
    this.ensurePanelTexture();

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
  }
}
