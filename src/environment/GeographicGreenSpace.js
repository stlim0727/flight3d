import * as THREE from 'three';
import { applyLogDepthOffset } from './RunwayMarkings.js';
import { addGroundSurfaceColor } from './groundSurfaceShader.js';
import { PMTiles } from 'pmtiles';
import { localToWgs84, wgs84ToLocal, wgs84ToTile } from '../geospatial/TileCoordinateSystem.js';
import { projectToLocal, INCHEON_PATCH } from '../geospatial/incheon.js';
import { JEJU_ORIGIN } from '../geospatial/CorridorCoordinateSystem.js';
import luklaGrid from '../config/luklaTerrainGrid.json' with { type: 'json' };
import { setMapAttributionSource } from '../ui/mapAttribution.js';
import { RENDER_QUALITY, resolveRenderQuality } from '../config/renderQuality.js';
import { isGeographicLand } from './geographicLand.js';
import { OPEN_WORLD_RENDER_MIN_Y } from './OpenWorldTerrain.js';
import { decodeGeographicGreenTile } from './geographicTileDecode.js';
import { canUseGeographicTileWorker, decodeGeographicTileInWorker } from './geographicTileWorkerPool.js';
import { sharedTileBudget } from './tileMainThreadBudget.js';

// Parks are absent from the z11 parent tile the water loader reads, so green
// space has its own z13 tile selection over the already-downloaded base archive.
const zoom = 13;
const neighbors = [[0, 0], [0, -1], [-1, 0], [1, 0], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];
const surfaceOffset = 0.2;
const maskResolution = 512;
const maskPadding = 4;
const maskSize = maskResolution + 2 * maskPadding;
const tileStart = (maskPadding / maskSize).toFixed(8);
const tileEnd = (1 - maskPadding / maskSize).toFixed(8);
const source = new PMTiles(
  'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/2026-11-18.0/base.pmtiles',
);

function createGreenMaterial(alphaMap) {
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    alphaMap,
    transparent: Boolean(alphaMap),
    depthWrite: !alphaMap,
    forceSinglePass: true,
  });
  material.onBeforeCompile = shader => {
    addGroundSurfaceColor(shader, `
      float patches = groundNoise(vGroundXZ / 28.0);
      float details = groundNoise(vGroundXZ / 2.5);
      diffuseColor.rgb *= 1.0 + patches * 0.32 + details * 0.18;
      diffuseColor.rgb += patches * vec3(0.028, 0.013, 0.0);
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <alphamap_fragment>', `
      #ifdef USE_ALPHAMAP
        float coverage = texture2D(alphaMap, vAlphaMapUv).g;
        // The mask includes the vector-tile buffer so its blur can cross tile edges.
        if (any(lessThan(vAlphaMapUv, vec2(${tileStart}))) ||
            any(greaterThanEqual(vAlphaMapUv, vec2(${tileEnd})))) discard;
        // Geometry defines coverage. Sub-pixel polygons can be absent from the
        // blurred mask, so use it only to reduce opacity near the edges.
        diffuseColor.a *= mix(0.32, 0.62, smoothstep(0.45, 0.95, coverage));
      #endif
    `);
  };
  material.customProgramCacheKey = () => 'geographic-green-ground';
  return applyLogDepthOffset(material, 3);
}

function createCoverageMask() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = maskSize;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return null;
  context.fillStyle = '#000';
  context.fillRect(0, 0, maskSize, maskSize);
  context.fillStyle = '#fff';
  return context;
}

let _blurScratchCanvas = null;
let _blurScratchContext = null;

function finalizeCoverageMask(context) {
  if (!context?.canvas || typeof document === 'undefined') return;
  if (!_blurScratchCanvas) {
    _blurScratchCanvas = document.createElement('canvas');
    _blurScratchCanvas.width = _blurScratchCanvas.height = maskSize;
    _blurScratchContext = _blurScratchCanvas.getContext('2d', { alpha: false });
  }
  if (!_blurScratchContext) return;
  // Apply blur once over the completed mask using a reused scratch canvas.
  _blurScratchContext.filter = 'blur(1px)';
  _blurScratchContext.drawImage(context.canvas, 0, 0);
  context.drawImage(_blurScratchCanvas, 0, 0);
}

function drawCoverage(context, rings) {
  context.beginPath();
  for (const [first, ...rest] of rings) {
    context.moveTo(first.u * maskSize, first.v * maskSize);
    for (const point of rest) context.lineTo(point.u * maskSize, point.v * maskSize);
    context.closePath();
  }
  context.fill('evenodd');
}

function createGreenGeometryState(terrain, exclude, coverage) {
  const positions = [];
  const colors = [];
  const uvs = [];
  const triangles = [];
  const color = new THREE.Color();
  const masked = (x, z, height) => !isGeographicLand(terrain, x, z, height) || exclude(x, z)
    || (Number.isFinite(terrain.size) && Math.max(Math.abs(x), Math.abs(z)) > terrain.size / 2);

  const addVertex = (x, z, u, v) => {
    const height = terrain.getHeight(x, z);
    // Streamed terrain renders no lower than its sea floor, which sea-level land shares,
    // and grades lake beds and banks under the lake surface (#1444): a park edge
    // following the DEM bank would reach out over the water.
    const drawn = terrain.openWorld?.renderHeight?.(x, z, height) ?? height;
    const ground = terrain.openWorld && Number.isFinite(drawn) ? Math.max(OPEN_WORLD_RENDER_MIN_Y, drawn) : drawn;
    positions.push(x, ground + surfaceOffset, z);
    colors.push(color.r, color.g, color.b);
    uvs.push(u, v);
    return { x, z, u, v, height, masked: masked(x, z, height), index: positions.length / 3 - 1 };
  };
  const midpoint = (a, b) => {
    return addVertex((a.x + b.x) / 2, (a.z + b.z) / 2, (a.u + b.u) / 2, (a.v + b.v) / 2);
  };
  const pushTriangle = (a, b, c, depth = 0) => {
    const x = (a.x + b.x + c.x) / 3;
    const z = (a.z + b.z + c.z) / 3;
    const span = Math.max(Math.hypot(a.x - b.x, a.z - b.z),
      Math.hypot(b.x - c.x, b.z - c.z), Math.hypot(c.x - a.x, c.z - a.z));
    const height = terrain.getHeight(x, z);
    const centerMasked = masked(x, z, height);
    const crossesMask = [a, b, c].some(vertex => Boolean(vertex.masked) !== Boolean(centerMasked));
    const needsDraping = !centerMasked && Math.abs(height - (a.height + b.height + c.height) / 3) > 0.5;
    if ((crossesMask && depth < 5 && span > 6) || (needsDraping && depth < 3 && span > 12)) {
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      pushTriangle(a, ab, ca, depth + 1);
      pushTriangle(b, bc, ab, depth + 1);
      pushTriangle(c, ca, bc, depth + 1);
      pushTriangle(ab, bc, ca, depth + 1);
      return;
    }
    if (!centerMasked) triangles.push(a.index, b.index, c.index);
  };

  return { positions, colors, uvs, triangles, color, addVertex, pushTriangle, coverage };
}

function appendDecodedGreenPolygon(state, polygon, project) {
  const { colorHex, rings: wgsRings, faces } = polygon;
  state.color.setHex(colorHex);
  const rings = wgsRings.map(ring => ring.map(([latitude, longitude, u, v]) => {
    const [localX, localZ] = project(latitude, longitude);
    return { x: localX, y: localZ, u, v };
  }));
  const [outer] = rings;
  if (!outer || outer.length < 3 || Math.abs(THREE.ShapeUtils.area(outer)) < 4) return;
  const flat = rings.flat();
  if (!flat.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) return;
  const firstTriangle = state.triangles.length;
  const vertices = flat.map(({ x, y, u, v }) => state.addVertex(x, y, u, v));
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    state.pushTriangle(vertices[face[2]], vertices[face[1]], vertices[face[0]]);
  }
  if (state.coverage && state.triangles.length > firstTriangle) drawCoverage(state.coverage, rings);
}

function finalizeGreenGeometry(state) {
  if (!state.triangles.length) return null;
  if (state.coverage) finalizeCoverageMask(state.coverage);
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(state.triangles);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(state.positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(state.colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(state.uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

function buildGreenGeometryFromDecoded(decodedPolygons, project, terrain, exclude = () => false, coverage = null) {
  if (!decodedPolygons?.length) return null;
  const state = createGreenGeometryState(terrain, exclude, coverage);
  for (let i = 0; i < decodedPolygons.length; i++) {
    appendDecodedGreenPolygon(state, decodedPolygons[i], project);
  }
  return finalizeGreenGeometry(state);
}

const GREEN_FACE_SLICE_SIZE = 16;

async function buildGreenGeometryFromDecodedAsync(decodedPolygons, project, terrain, exclude = () => false, coverage = null, signal = null) {
  if (!decodedPolygons?.length) return null;
  const state = createGreenGeometryState(terrain, exclude, coverage);
  let sliceStart = performance.now();
  for (let i = 0; i < decodedPolygons.length; i++) {
    if (signal?.aborted) return null;
    const { colorHex, rings: wgsRings, faces } = decodedPolygons[i];
    state.color.setHex(colorHex);
    const rings = wgsRings.map(ring => ring.map(([latitude, longitude, u, v]) => {
      const [localX, localZ] = project(latitude, longitude);
      return { x: localX, y: localZ, u, v };
    }));
    const [outer] = rings;
    if (!outer || outer.length < 3 || Math.abs(THREE.ShapeUtils.area(outer)) < 4) continue;
    const flat = rings.flat();
    if (!flat.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) continue;
    const firstTriangle = state.triangles.length;
    const vertices = flat.map(({ x, y, u, v }) => state.addVertex(x, y, u, v));
    for (let f = 0; f < faces.length; f++) {
      const face = faces[f];
      state.pushTriangle(vertices[face[2]], vertices[face[1]], vertices[face[0]]);
      if ((f + 1) % GREEN_FACE_SLICE_SIZE === 0 && f + 1 < faces.length
        && sharedTileBudget.shouldYield(performance.now() - sliceStart)) {
        await sharedTileBudget.yieldTurn(signal);
        if (signal?.aborted) return null;
        sliceStart = performance.now();
      }
    }
    if (state.coverage && state.triangles.length > firstTriangle) drawCoverage(state.coverage, rings);
    if (i + 1 < decodedPolygons.length && sharedTileBudget.shouldYield(performance.now() - sliceStart)) {
      await sharedTileBudget.yieldTurn(signal);
      sliceStart = performance.now();
    }
  }
  if (signal?.aborted) return null;
  return finalizeGreenGeometry(state);
}

export function buildGeographicGreenTile(data, tile, project, terrain, exclude = () => false, coverage = null) {
  const { polygons } = decodeGeographicGreenTile({ data, tile, zoom });
  return buildGreenGeometryFromDecoded(polygons, project, terrain, exclude, coverage);
}

function disposeGreenMesh(mesh) {
  mesh.geometry.dispose();
  mesh.material.alphaMap?.dispose();
  mesh.material.dispose();
}

export class GeographicGreenSpace {
  constructor({ origin, project, terrain, exclude, archive = source, onTileData = null }) {
    this.origin = origin;
    this.project = project;
    this.terrain = terrain;
    this.exclude = exclude ?? (() => false);
    this.archive = archive;
    this.onTileData = onTileData;
    this.group = new THREE.Group();
    this.group.name = 'Geographic parks and green space';
    this.tiles = new Map();
    this.pending = null;
    this.retryAt = new Map();
  }

  tilesAround(position) {
    const worldTiles = 2 ** zoom;
    const { latitude, longitude } = localToWgs84(position.x, position.z, this.origin);
    const coordinate = wgs84ToTile(latitude, longitude, zoom);
    return neighbors.map(([dx, dy]) => {
      const x = (coordinate.x + dx + worldTiles) % worldTiles;
      const y = coordinate.y + dy;
      return { key: `${x}/${y}`, x, y };
    }).filter(tile => tile.y >= 0 && tile.y < worldTiles);
  }

  tilesNear(position) {
    if (position.y - this.terrain.getHeight(position.x, position.z) >= 3500) return [];
    return this.tilesAround(position);
  }

  hasGround(tile) {
    return this.terrain.openWorld?.readyForTile(tile, zoom) ?? true;
  }

  update(position, cameraPosition = position) {
    if (this.terrain.isLoaded === false) return;
    const aircraftTiles = this.tilesNear(position);
    const cameraTiles = cameraPosition === position ? [] : this.tilesNear(cameraPosition);
    const selection = `${aircraftTiles[0]?.key ?? ''}:${cameraTiles[0]?.key ?? ''}`;
    if (selection !== this.selection) {
      this.selection = selection;
      this.aircraftTiles = new Set(aircraftTiles.map(tile => tile.key));
      this.wantedTiles = [...new Map([...aircraftTiles, ...cameraTiles].map(tile => [tile.key, tile])).values()];
      this.retainTiles(this.wantedTiles);
      if (this.pending && !this.aircraftTiles.has(this.pending.key)
        && aircraftTiles.some(({ key }) => !this.tiles.has(key))) this.pending.controller.abort();
    }
    if (this.pending) return;
    const now = performance.now();
    const tile = this.wantedTiles.find(candidate => !this.tiles.has(candidate.key)
      && now >= (this.retryAt.get(candidate.key) ?? 0) && this.hasGround(candidate));
    if (tile) void this.load(tile);
  }

  retainTiles(wanted) {
    const wantedKeys = new Set(wanted.map(tile => tile.key));
    for (const [key, mesh] of this.tiles) {
      if (wantedKeys.has(key)) continue;
      mesh?.removeFromParent();
      if (mesh) disposeGreenMesh(mesh);
      this.tiles.delete(key);
    }
    for (const key of this.retryAt.keys()) if (!wantedKeys.has(key)) this.retryAt.delete(key);
    if (this.pending && !wantedKeys.has(this.pending.key)) this.pending.controller.abort();
  }

  async load(tile) {
    const controller = new AbortController();
    this.pending = { key: tile.key, controller };
    try {
      const response = await this.archive.getZxy(zoom, tile.x, tile.y, controller.signal);
      if (controller.signal.aborted) return;
      if (response?.data) this.onTileData?.(tile, zoom, response.data);
      let decoded = null;
      if (response?.data && canUseGeographicTileWorker()) {
        try {
          decoded = await decodeGeographicTileInWorker({
            kind: 'green',
            data: response.data,
            tile: { key: tile.key, x: tile.x, y: tile.y },
            zoom,
          });
        } catch {
          decoded = null;
        }
        if (controller.signal.aborted) return;
      }
      if (response?.data && !decoded) {
        decoded = decodeGeographicGreenTile({ data: response.data, tile, zoom });
      }
      const coverage = decoded?.polygons?.length ? createCoverageMask() : null;
      const geometry = decoded?.polygons?.length
        ? await buildGreenGeometryFromDecodedAsync(decoded.polygons, this.project, this.terrain, this.exclude, coverage, controller.signal)
        : null;
      if (controller.signal.aborted) return;
      if (geometry) {
        const alphaMap = coverage ? new THREE.CanvasTexture(coverage.canvas) : null;
        if (alphaMap) alphaMap.flipY = false;
        const mesh = new THREE.Mesh(geometry, createGreenMaterial(alphaMap));
        // Blend into the opaque ground before translucent scenery such as road lights.
        mesh.renderOrder = -1;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.tiles.set(tile.key, mesh);
      } else {
        this.tiles.set(tile.key, null);
      }
      this.retryAt.delete(tile.key);
    } catch {
      if (!controller.signal.aborted) this.retryAt.set(tile.key, performance.now() + 5000);
    } finally {
      this.pending = null;
    }
  }

  dispose() {
    this.pending?.controller.abort();
    this.group.removeFromParent();
    for (const mesh of this.tiles.values()) if (mesh) disposeGreenMesh(mesh);
    if (this.terrain.geographicGreenLayer === this) delete this.terrain.geographicGreenLayer;
    this.group.clear();
    this.tiles.clear();
    this.retryAt.clear();
  }
}

const frames = {
  incheon: INCHEON_PATCH.origin,
  jeju: JEJU_ORIGIN,
  lukla: luklaGrid.origin,
};

export function updateGeographicGreenSpace(sim) {
  const terrain = sim.currentTerrain;
  if (!RENDER_QUALITY[resolveRenderQuality(sim.renderQuality)].greenSpace) {
    sim.geographicGreenLayer?.dispose();
    sim.geographicGreenLayer = null;
    setMapAttributionSource('geographic-green-attribution', false);
    return;
  }
  const customOrigin = sim.world?.customOrigin ?? null;
  const origin = customOrigin ?? (Object.hasOwn(frames, sim.activeAirport) && frames[sim.activeAirport]);
  const originChanged = Boolean(
    sim.geographicGreenLayer?.origin && origin && (
      Math.abs(sim.geographicGreenLayer.origin.latitude - origin.latitude) > 1e-6
      || Math.abs(sim.geographicGreenLayer.origin.longitude - origin.longitude) > 1e-6
    )
  );
  if (sim.geographicGreenLayer?.terrain !== terrain || !origin || originChanged) {
    sim.geographicGreenLayer?.dispose();
    sim.geographicGreenLayer = null;
  }
  if (origin && terrain?.mesh && !sim.geographicGreenLayer) {
    const project = (!customOrigin && sim.activeAirport === 'incheon') ? projectToLocal
      : (latitude, longitude) => wgs84ToLocal(latitude, longitude, origin);
    const airport = sim.currentAirport;
    const probePos = new THREE.Vector3();
    const probeList = [{ pos: probePos, radius: 1, desc: 'green space' }];
    sim.geographicGreenLayer = new GeographicGreenSpace({
      origin, project, terrain,
      onTileData: (tile, tileZoom, data) => sim.geographicLandmarkLayer?.ingestBaseTile(tile, tileZoom, data),
      exclude: (x, z) => {
        if (airport?.hasModeledBuilding?.(x, z) || airport?.isRunwaySafetyArea?.(x, z)) return true;
        if (sim.geographicRoadLayer?.covers(x, z)) return true;
        const buildings = sim.geographicBuildingLayer;
        if (!buildings?.checkCollision) return false;
        probePos.set(x, terrain.getHeight(x, z), z);
        return Boolean(buildings.checkCollision(probeList));
      },
    });
    terrain.geographicGreenLayer = sim.geographicGreenLayer;
    terrain.mesh.add(sim.geographicGreenLayer.group);
  }
  sim.geographicGreenLayer?.update(sim.position, sim.camera.position);
  setMapAttributionSource('geographic-green-attribution', Boolean(sim.geographicGreenLayer?.tiles.size));
}
