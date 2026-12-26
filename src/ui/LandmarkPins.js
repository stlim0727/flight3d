import { Vector3 } from 'three';
import {
  LANDMARK_LABEL_OFFSET_M,
  landmarkName,
  landmarksForMap,
  nearestLandmarks,
  resolveLandmarkHeight,
} from '../config/landmarks.js';
import { dedupeLandmarks } from '../geospatial/overtureLandmarks.js';
import { landmarkPinIcon } from './landmarkPinIcons.js';
import { CockpitOcclusionMask, isCockpitOccluded, isTerrainOccluded } from './landmarkOcclusion.js';
import { getLanguage } from '../i18n/index.js';

const minRange = 200;
const maxPins = 5;

/** Screen-space pin markers for discovered and cataloged named places, ranked by prominence. */
export class LandmarkPins {
  constructor(container, places, kinds) {
    this.container = container;
    this.places = places;
    this.kinds = kinds;
    this.pins = Array.from({ length: maxPins }, () => {
      const element = document.createElement('span');
      element.className = 'landmark-pin';
      element.hidden = true;
      const label = document.createElement('span');
      label.className = 'landmark-pin__label';
      const marker = document.createElement('span');
      marker.className = 'landmark-pin__marker';
      const icon = document.createElement('span');
      icon.className = 'landmark-pin__icon';
      marker.append(icon);
      element.append(label, marker);
      container.append(element);
      return { element, label, icon, lastLabel: '', lastIcon: '', lastTransform: '', lastHidden: true };
    });
    this.position = new Vector3();
    this.clip = new Vector3();
    this.cockpitOcclusion = new CockpitOcclusionMask();
    this._cachedRecords = null;
    this._cachedCandidates = [];
    this._cachedAt = -Infinity;
    this._cachedPos = new Vector3(Infinity, Infinity, Infinity);
    this._heightCache = new WeakMap();
    this._terrainOcclusionCache = new WeakMap();
    this._containerHidden = null;
    this._containerWidth = 0;
    this._containerHeight = 0;
    this._resizeObserver = null;
    if (typeof ResizeObserver === 'function' && container) {
      this._resizeObserver = new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect;
        if (rect) {
          this._containerWidth = rect.width;
          this._containerHeight = rect.height;
        }
      });
      this._resizeObserver.observe(container);
    }
  }

  dispose() {
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this.cockpitOcclusion?.dispose();
  }

  update(sim, visible) {
    const hidden = !visible;
    if (this._containerHidden !== hidden) {
      this.container.hidden = hidden;
      this._containerHidden = hidden;
    }
    if (!visible) return;
    const streamLayer = this.places === undefined ? sim.geographicLandmarkLayer : null;
    const streamVersion = streamLayer?.version ?? 0;
    const customOrigin = sim.world?.customOrigin ?? sim.currentTerrain?.customOrigin ?? null;
    if (!this.loaded || sim.activeAirport !== this.map || sim.currentTerrain !== this.terrain
      || sim.currentAirport !== this.airport || this.places !== this.loadedPlaces
      || streamLayer !== this.streamLayer || streamVersion !== this.streamVersion
      || customOrigin !== this.customOrigin) {
      this.map = sim.activeAirport;
      this.terrain = sim.currentTerrain;
      this.airport = sim.currentAirport;
      this.loadedPlaces = this.places;
      this.streamLayer = streamLayer;
      this.streamVersion = streamVersion;
      this.customOrigin = customOrigin;
      const baseRecords = landmarksForMap(this.map, this.terrain, this.airport, this.places, { customOrigin });
      const streamedRecords = streamLayer?.records;
      this.records = streamedRecords?.length
        ? dedupeLandmarks([...baseRecords, ...streamedRecords])
        : baseRecords;
      this._heightCache = new WeakMap();
      this.loaded = true;
    }
    const { camera } = sim;
    camera.updateMatrixWorld();
    if (!this._containerWidth || !this._containerHeight) {
      this._containerWidth = this.container.clientWidth;
      this._containerHeight = this.container.clientHeight;
    }
    const width = this._containerWidth;
    const height = this._containerHeight;
    const locale = getLanguage();
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const movedFar = this._cachedPos.distanceToSquared(camera.position) > 150 * 150;
    if (this._cachedRecords !== this.records || movedFar || now - this._cachedAt >= 150) {
      this._cachedRecords = this.records;
      this._cachedAt = now;
      this._cachedPos.copy(camera.position);
      this._terrainOcclusionCache = new WeakMap();
      this._cachedCandidates = nearestLandmarks(this.records, camera.position, {
        limit: Infinity,
        kinds: this.kinds,
        terrain: this.terrain,
      });
    }
    const candidates = this._cachedCandidates;
    const maxVisible = width < 650 ? 3 : maxPins;
    const placed = [];
    for (const { record, distance } of candidates) {
      if (placed.length >= maxVisible) break;
      if (distance < minRange) continue;
      let recordHeight = this._heightCache.get(record);
      if (recordHeight === undefined) {
        recordHeight = resolveLandmarkHeight(record, this.terrain);
        this._heightCache.set(record, recordHeight);
      }
      this.position.set(record.x, recordHeight + LANDMARK_LABEL_OFFSET_M, record.z);
      this.clip.copy(this.position).project(camera);
      if (this.clip.z < -1 || this.clip.z > 1 || Math.abs(this.clip.x) > 0.8 || Math.abs(this.clip.y) > 0.68) continue;
      const x = (this.clip.x + 1) * width / 2;
      const y = (1 - this.clip.y) * height / 2;
      if (placed.some(other => Math.abs(other.x - x) < 146 && Math.abs(other.y - y) < 42)) continue;
      if (isCockpitOccluded(sim, this.position, this.clip, this.cockpitOcclusion)) continue;
      let terrainOccluded = this._terrainOcclusionCache.get(record);
      if (terrainOccluded === undefined) {
        terrainOccluded = isTerrainOccluded(camera.position, this.position, sim.currentTerrain);
        this._terrainOcclusionCache.set(record, terrainOccluded);
      }
      if (terrainOccluded) continue;
      placed.push({ distance, name: landmarkName(record, locale), icon: landmarkPinIcon(record), x, y });
    }
    for (const [i, pin] of this.pins.entries()) {
      const next = placed[i];
      const nextHidden = !next;
      if (pin.lastHidden !== nextHidden) {
        pin.element.hidden = nextHidden;
        pin.lastHidden = nextHidden;
      }
      if (!next) continue;
      const nextTransform = `translate3d(${next.x.toFixed(1)}px, ${next.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      if (pin.lastTransform !== nextTransform) {
        pin.element.style.transform = nextTransform;
        pin.lastTransform = nextTransform;
      }
      const nextLabel = `${next.name} · ${(next.distance / 1000).toFixed(1)} km`;
      if (pin.lastLabel !== nextLabel) {
        pin.label.textContent = nextLabel;
        pin.lastLabel = nextLabel;
      }
      if (pin.lastIcon !== next.icon) {
        pin.icon.innerHTML = next.icon;
        pin.lastIcon = next.icon;
      }
    }
  }
}
