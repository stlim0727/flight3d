import { MathUtils, Quaternion, Vector3 } from 'three';
import { resolveAircraftConfig } from '../config/aircraftConfigs.js';
import { trafficShape } from '../physics/squadronTraffic.js';
import { bindText, t } from '../i18n/index.js';
import { AA_TRACER_FADE_SEC } from '../weapons/AntiAirDefense.js';

const { clamp, degToRad } = MathUtils;
const VIEWS = { isometric: [0.55, 0.66], top: [0, Math.PI / 2], side: [0, 0] };
const COLORS = { friendly: '#6bf3df', hostile: '#fb9b7c', vessel: '#c6dbe9', round: '#ffe28a' };
const AIRCRAFT = [[0, -.55], [-.5, .11], [-.15, .05], [-.23, .46], [0, .4], [.23, .46], [.15, .05], [.5, .11]];
const VESSEL = [[0, -.53], [-.5, -.32], [-.5, .46], [.5, .46], [.5, -.32]];
const UP = new Vector3(0, 1, 0);
const AA_TRACER_LENGTH_SEC = 0.035;

function dimensions(config) {
  const shape = trafficShape(config);
  const points = shape.segments.flatMap(segment => [segment.p1, segment.p2]);
  const lengths = points.map(point => point[2]);
  return [
    config?.lengthM ?? config?.length ?? Math.max(...lengths) - Math.min(...lengths),
    config?.wingspanM ?? config?.wingspan ?? 2 * Math.max(...points.map(point => Math.abs(point[0]))),
  ];
}

function line(ctx, points, color, fill) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
  if (fill) {
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.strokeStyle = color;
  ctx.stroke();
}

function button(container, key, action, bindings) {
  const control = container.ownerDocument.createElement('button');
  control.type = 'button';
  control.className = 'btn';
  bindings.push(bindText(control, () => t(`spectator.cad.${key}`)));
  control.addEventListener('click', action);
  container.append(control);
  return control;
}

export class SpectatorCadView {
  constructor(container) {
    const doc = container.ownerDocument;
    this.canvas = doc.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    if (!this.ctx) return;
    this.canvas.className = 'spectator-cad-canvas';
    this.canvas.tabIndex = 0;
    this.canvas.hidden = true;
    this.toolbar = doc.createElement('div');
    this.toolbar.className = 'spectator-cad-toolbar';
    this.bindings = [bindText(this.canvas, () => t('spectator.cad.help'), 'aria-label')];

    this.active = false;
    this.center = new Vector3();
    this.right = new Vector3();
    this.up = new Vector3();
    this.point = new Vector3();
    this.orientation = new Quaternion();
    this.zoom = 0.1;
    this.trails = new WeakMap();
    this.shapes = new WeakMap();
    this.lastTrailTime = -Infinity;
    this.pointers = new Map();
    this.measure = [];
    this.markers = [];
    this.toggle = button(this.toolbar, 'toggle', () => this.setActive(!this.active), this.bindings);
    this.toggle.classList.add('spectator-cad-toggle');
    this.controls = doc.createElement('div');
    this.controls.className = 'spectator-cad-tools';
    this.controls.hidden = true;
    this.toolbar.append(this.controls);
    this.viewButtons = {};
    for (const name of Object.keys(VIEWS)) {
      this.viewButtons[name] = button(this.controls, name, () => this.setView(name), this.bindings);
    }
    button(this.controls, 'fit', () => {
      this.focused = null;
      this.needsFit = true;
    }, this.bindings);
    button(this.controls, 'zoomIn', () => this.adjustZoom(1.25), this.bindings);
    button(this.controls, 'zoomOut', () => this.adjustZoom(0.8), this.bindings);
    this.trailButton = button(this.controls, 'trails', () => {
      this.showTrails = !this.showTrails;
      this.trailButton.setAttribute('aria-pressed', String(this.showTrails));
    }, this.bindings);
    this.showTrails = true;
    this.trailButton.setAttribute('aria-pressed', 'true');
    this.enlargeButton = button(this.controls, 'enlarge', () => {
      this.enlarge = !this.enlarge;
      this.enlargeButton.setAttribute('aria-pressed', String(this.enlarge));
    }, this.bindings);
    this.enlarge = false;
    this.enlargeButton.setAttribute('aria-pressed', 'false');
    this.ruler = button(this.controls, 'measure', () => {
      this.measuring = !this.measuring;
      this.measure.length = 0;
      this.ruler.setAttribute('aria-pressed', String(this.measuring));
    }, this.bindings);
    this.ruler.setAttribute('aria-pressed', 'false');
    this.setView('isometric');
    this.toggle.setAttribute('aria-pressed', 'false');
    this.bindPointer();
    container.append(this.canvas, this.toolbar);
  }

  setActive(active) {
    this.active = active;
    this.canvas.hidden = !active;
    this.controls.hidden = !active;
    this.toggle.setAttribute('aria-pressed', String(active));
    if (active) {
      this.needsFit = true;
      this.focused = null;
      this.canvas.focus({ preventScroll: true });
    } else {
      this.pointers.clear();
      this.measure.length = 0;
      this.toggle.focus({ preventScroll: true });
    }
  }

  mountToggle(container) {
    if (!this.toggle) return;
    container.append(this.toggle);
    return () => {
      if (this.toggle.parentNode === container) this.toolbar.prepend(this.toggle);
    };
  }

  reset() {
    if (!this.ctx) return;
    this.trails = new WeakMap();
    this.shapes = new WeakMap();
    this.lastTrailTime = -Infinity;
    this.focused = null;
    this.measure.length = 0;
    this.markers.length = 0;
    this.needsFit = true;
  }

  setView(view) {
    [this.yaw, this.pitch] = VIEWS[view];
    for (const [name, control] of Object.entries(this.viewButtons)) {
      control.setAttribute('aria-pressed', String(name === view));
    }
  }

  adjustZoom(factor) {
    this.zoom = clamp(this.zoom * factor, 0.006, 20);
  }

  bindPointer() {
    const canvas = this.canvas;
    canvas.addEventListener('contextmenu', event => event.preventDefault());
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      event.stopPropagation();
      this.adjustZoom(Math.exp(-event.deltaY * 0.0015));
    }, { passive: false });
    canvas.addEventListener('pointerdown', event => {
      event.stopPropagation();
      canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, travel: 0 });
    });
    canvas.addEventListener('pointermove', event => {
      const previous = this.pointers.get(event.pointerId);
      if (!previous) return;
      event.stopPropagation();
      const dx = event.clientX - previous.x, dy = event.clientY - previous.y;
      if (this.pointers.size === 2) {
        const peer = [...this.pointers.values()].find(point => point !== previous);
        const before = Math.hypot(previous.x - peer.x, previous.y - peer.y);
        const after = Math.hypot(event.clientX - peer.x, event.clientY - peer.y);
        if (before > 1) this.adjustZoom(after / before);
        this.pan(dx / 2, dy / 2);
      } else if (event.shiftKey || event.buttons === 2 || event.buttons === 4) {
        this.pan(dx, dy);
      } else {
        this.yaw -= dx * 0.008;
        this.pitch = clamp(this.pitch + dy * 0.007, -1.52, Math.PI / 2);
        for (const control of Object.values(this.viewButtons)) control.setAttribute('aria-pressed', 'false');
      }
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, travel: previous.travel + Math.hypot(dx, dy) });
    });
    canvas.addEventListener('lostpointercapture', event => this.pointers.delete(event.pointerId));
    canvas.addEventListener('pointerup', event => {
      const previous = this.pointers.get(event.pointerId);
      this.pointers.delete(event.pointerId);
      if (!previous || previous.travel > 4 || event.button !== 0) return;
      const { left, top } = canvas.getBoundingClientRect();
      const x = event.clientX - left, y = event.clientY - top;
      let picked = null, nearest = 15;
      for (const marker of this.markers) {
        const distance = Math.hypot(marker.screen[0] - x, marker.screen[1] - y);
        if (distance < nearest) {
          nearest = distance;
          picked = marker;
        }
      }
      if (!picked) return;
      if (this.measuring) {
        if (this.measure.length === 2) this.measure.length = 0;
        this.measure.push(picked.object);
      } else {
        this.focused = picked.object;
        if (picked.object.callsign) this.onFollow?.(picked.object);
      }
    });
    canvas.addEventListener('keydown', event => {
      const movement = { ArrowLeft: [-32, 0], ArrowRight: [32, 0], ArrowUp: [0, -32], ArrowDown: [0, 32] }[event.key];
      if (movement && (!this.player || event.shiftKey)) this.pan(...movement);
      else if (event.key === '+' || event.key === '=') this.adjustZoom(1.25);
      else if (event.key === '-') this.adjustZoom(0.8);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  pan(dx, dy) {
    this.focused = null;
    this.center.addScaledVector(this.right, -dx / this.zoom).addScaledVector(this.up, dy / this.zoom);
  }

  project(x, y, z) {
    this.point.set(x, y, z).sub(this.center);
    return [this.width / 2 + this.point.dot(this.right) * this.zoom,
      this.height / 2 - this.point.dot(this.up) * this.zoom];
  }

  fit(objects) {
    const points = objects.map(object => object.position);
    if (!points.length) return;
    const bounds = new Vector3(Infinity, Infinity, Infinity);
    const ceiling = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of points) {
      this.point.set(p.x, p.y, p.z);
      bounds.min(this.point);
      ceiling.max(this.point);
    }
    this.center.copy(bounds).lerp(ceiling, 0.5);
    this.zoom = clamp(Math.min(this.width, this.height) * 0.76 / Math.max(900, ceiling.distanceTo(bounds)), 0.006, 2);
    this.needsFit = false;
  }

  drawGrid() {
    const { ctx, center } = this;
    const ideal = 70 / this.zoom;
    const power = 10 ** Math.floor(Math.log10(ideal));
    const step = power * (ideal / power < 2 ? 1 : ideal / power < 5 ? 2 : 5);
    const extent = Math.min(70, Math.ceil(Math.max(this.width, this.height) / (step * this.zoom)));
    const x = Math.round(center.x / step), z = Math.round(center.z / step);
    for (let i = -extent; i <= extent; i++) {
      line(ctx, [this.project((x + i) * step, 0, (z - extent) * step), this.project((x + i) * step, 0, (z + extent) * step)], i % 5 === 0 ? '#2b4659' : '#192c3c');
      line(ctx, [this.project((x - extent) * step, 0, (z + i) * step), this.project((x + extent) * step, 0, (z + i) * step)], i % 5 === 0 ? '#2b4659' : '#192c3c');
    }
    this.label(`${t('spectator.cad.grid')} ${step >= 1000 ? `${step / 1000} km` : `${step} m`}`, [16, this.height - 82], '#adc4d6');
  }

  label(text, [x, y], color) {
    const { ctx } = this;
    ctx.fillStyle = '#08131de8';
    ctx.fillRect(x - 4, y - 12, ctx.measureText(text).width + 8, 17);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  drawObject(object) {
    const { ctx } = this;
    const vessel = Boolean(object.descriptor);
    const shapeKey = vessel ? object : resolveAircraftConfig(object.aircraftId);
    let size = shapeKey && this.shapes.get(shapeKey);
    if (!size) {
      size = vessel
        ? [object.descriptor.lengthM ?? 100, object.descriptor.beamM ?? 15]
        : dimensions(shapeKey);
      if (shapeKey) this.shapes.set(shapeKey, size);
    }
    const color = vessel ? COLORS.vessel : COLORS[object.faction] ?? COLORS.vessel;
    const { x, y, z } = object.position;
    const quaternion = vessel ? this.orientation.setFromAxisAngle(UP, -degToRad(object.headingDeg ?? 0)) : object.quaternion;
    const factor = !vessel && this.enlarge ? 8 : 1;
    const [length, span] = size;
    const points = (vessel ? VESSEL : AIRCRAFT).map(([px, pz]) => {
      const rotated = new Vector3(px * span * factor, 0, pz * length * factor).applyQuaternion(quaternion);
      return this.project(x + rotated.x, y + rotated.y, z + rotated.z);
    });
    line(ctx, points, color, `${color}35`);
    const screen = this.project(x, y, z);
    if (vessel || object === this.focused || object === this.player) {
      const title = object.callsign ?? object.descriptor?.name ?? object.id;
      this.label(vessel ? title : `${title} · ${Math.round(y)} m`, [screen[0] + 10, screen[1] - 8], color);
    }
    this.markers.push({ object, screen });
  }

  drawTrails(targets, elapsed) {
    if (elapsed - this.lastTrailTime >= 0.25) {
      this.lastTrailTime = elapsed;
      for (const target of targets) {
        const trail = this.trails.get(target) ?? [];
        trail.push(target.position.clone());
        if (trail.length > 60) trail.shift();
        this.trails.set(target, trail);
      }
    }
    if (!this.showTrails) return;
    this.ctx.globalAlpha = 0.3;
    for (const target of targets) {
      const trail = this.trails.get(target);
      if (trail?.length > 1) line(this.ctx, trail.map(p => this.project(p.x, p.y, p.z)), COLORS[target.faction] ?? COLORS.vessel);
    }
    this.ctx.globalAlpha = 1;
  }

  drawRounds(targets) {
    for (const target of targets) {
      for (const round of target.dogfightCannon?.bullets ?? []) {
        if (!round.alive) continue;
        const { position: p, velocity: v } = round;
        const a = this.project(p.x, p.y, p.z);
        const b = this.project(p.x - v.x * 0.024, p.y - v.y * 0.024, p.z - v.z * 0.024);
        line(this.ctx, [a, b], COLORS.round);
        this.ctx.fillStyle = COLORS.round;
        this.ctx.fillRect(a[0] - 1, a[1] - 1, 2, 2);
      }
    }
  }

  drawAntiAirPaths(vessels, elapsed) {
    for (const vessel of vessels) {
      for (const battery of vessel.antiAir ?? []) {
        for (const { from, to, launchedSec, arrivalSec } of battery.bursts ?? []) {
          if (elapsed <= launchedSec || elapsed >= arrivalSec + AA_TRACER_FADE_SEC) continue;
          const duration = arrivalSec - launchedSec;
          const head = clamp((elapsed - launchedSec) / duration, 0, 1);
          const tail = clamp(head - AA_TRACER_LENGTH_SEC / duration, 0, 1);
          const project = progress => this.project(
            MathUtils.lerp(from.x, to.x, progress),
            MathUtils.lerp(from.y, to.y, progress) + 12 * duration * duration * progress * (1 - progress),
            MathUtils.lerp(from.z, to.z, progress),
          );
          this.ctx.globalAlpha = 1 - Math.max(0, elapsed - arrivalSec) / AA_TRACER_FADE_SEC;
          line(this.ctx, [project(tail), project(head)], COLORS.round);
        }
      }
    }
    this.ctx.globalAlpha = 1;
  }

  drawMeasure(objects) {
    if (!this.measuring) return;
    const selected = this.measure.filter(object => objects.includes(object));
    if (selected.length !== 2) {
      this.label(t('spectator.cad.pick'), [16, 42], COLORS.round);
      return;
    }
    const [a, b] = selected.map(object => object.position);
    const p = this.project(a.x, a.y, a.z), q = this.project(b.x, b.y, b.z);
    line(this.ctx, [p, q], COLORS.round);
    const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    this.label(`${Math.round(distance)} m`, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2 - 4], COLORS.round);
  }

  render(combat, vessels = [], { player = null, aircraft = [], elapsed = combat?.elapsed ?? 0 } = {}) {
    if (!this.active) return false;
    const { canvas, ctx } = this;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return false;
    const pixelRatio = Math.min(globalThis.devicePixelRatio ?? 1, 2);
    const physicalWidth = Math.round(width * pixelRatio), physicalHeight = Math.round(height * pixelRatio);
    if (canvas.width !== physicalWidth || canvas.height !== physicalHeight) {
      canvas.width = physicalWidth;
      canvas.height = physicalHeight;
    }
    this.width = width;
    this.height = height;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.fillStyle = '#09131e';
    ctx.fillRect(0, 0, width, height);
    ctx.font = '12px monospace';
    this.player = player;
    if (elapsed < this.lastTrailTime) this.reset();
    const targets = (combat?.targets ?? []).filter(target => target.alive);
    targets.push(...aircraft);
    if (player) targets.push(player);
    const objects = [...vessels, ...targets];
    if (this.needsFit) {
      this.fit(objects);
      if (player && objects.length === 1) this.focused = player;
    }
    if (objects.includes(this.focused)) {
      const { x, y, z } = this.focused.position;
      this.center.set(x, y, z);
    }
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), p = Math.sin(this.pitch), q = Math.cos(this.pitch);
    this.right.set(c, 0, -s);
    this.up.set(-s * p, q, -c * p);
    const depth = object => object.position.x * s * q + object.position.y * p + object.position.z * c * q;
    this.drawGrid();
    this.drawTrails(targets, elapsed);
    this.markers.length = 0;
    for (const object of objects.sort((a, b) => depth(a) - depth(b))) this.drawObject(object);
    this.drawRounds(player ? [...(combat?.targets ?? []), player] : combat?.targets ?? []);
    this.drawAntiAirPaths(vessels, combat?.elapsed ?? elapsed);
    this.drawMeasure(objects);
    this.label(t('spectator.cad.help'), [16, 20], '#adc4d6');
    return true;
  }

  dispose() {
    for (const unbind of this.bindings ?? []) unbind();
    this.canvas.remove();
    this.toggle?.remove();
    this.toolbar?.remove();
  }
}
