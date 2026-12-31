import { MathUtils, Quaternion, Vector3 } from 'three';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { t } from '../i18n/index.js';
import { distanceLabel } from '../multiplayer/remoteIndicator.js';
import { MISSILE_TYPES } from '../weapons/missileSpecs.js';
import { FLOW } from './GameFlowController.js';
import { hudFlightOverlay } from './tacticalHud.js';
import { hudDirection, projectHudDirection } from './HudProjection.js';
import { toggleClassIfChanged } from './hudDomWrite.js';
import { computeHelicopterHudLayout, computeHelicopterHudState, isHelicopterAircraft } from './helicopterHud.js';

export const MAX_BANDIT_LOCATOR_RANGE_M = 15000;

export const HUD_VISUAL_STYLE = Object.freeze({
  flightAlpha: 0.62,
  pitchAlpha: 0.54,
  boresightAlpha: 0.72,
  tapeAlpha: 0.62,
  tapeReadoutAlpha: 0.80,
  combatAlpha: 0.72,
  weaponBlockAlpha: 0.66,
  seekerAlpha: 0.28,
  lineWidth: 1.0,
  thinLineWidth: 0.85,
  targetLineWidth: 1.2,
  shadowColor: 'rgba(8, 22, 14, 0.52)',
  shadowBlur: 0,
});

const tapeWidth = (scale) => Math.max(48, 68 * scale);

function strokeContactSymbol(ctx, x, y, size, shape) {
  ctx.beginPath();
  if (shape === 'diamond') {
    ctx.moveTo(x, y - size);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x, y + size);
    ctx.lineTo(x - size, y);
    ctx.closePath();
  } else if (shape === 'rectangle') {
    ctx.rect(x - size, y - size * .6, size * 2, size * 1.2);
  } else {
    const tick = size * .55;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        ctx.moveTo(x + sx * size, y + sy * (size - tick));
        ctx.lineTo(x + sx * size, y + sy * size);
        ctx.lineTo(x + sx * (size - tick), y + sy * size);
      }
    }
  }
  ctx.stroke();
}

/** HUD is a camera presentation; all commands use the existing flight controls. */
export class HudView {
  constructor(sim) {
    this.sim = sim;
    this.root = document.createElement('section');
    this.root.id = 'hud-view';
    this.root.hidden = true;
    this.root.setAttribute('aria-label', 'HUD');
    this.root.innerHTML = '<canvas class="hud-flight-glass" aria-hidden="true"></canvas>';
    document.getElementById('hud-overlay')?.append(this.root);
    this.canvas = this.root.querySelector('canvas');
    this.ctx = this.canvas?.getContext('2d');
    if (typeof document !== 'undefined') {
      this.arrowCanvas = document.createElement('canvas');
      this.arrowCanvas.id = 'hud-locator-glass';
      this.arrowCanvas.setAttribute('aria-hidden', 'true');
      this.arrowCanvas.hidden = true;
      document.body?.append(this.arrowCanvas);
      this.arrowCtx = this.arrowCanvas.getContext?.('2d');
    }
    this._hudInverse = new Quaternion();
    this._hudPoint = new Vector3();
    this._hudForward = new Vector3();
    this._vesselMarkerPoint = new Vector3();
    this._viewportWidth = 0;
    this._viewportHeight = 0;
    this._arrowCanvasDirty = false;
    if (typeof ResizeObserver !== 'undefined' && this.root) {
      this._resizeObserver = new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect;
        if (rect && (rect.width > 0 || rect.height > 0)) {
          this._viewportWidth = rect.width;
          this._viewportHeight = rect.height;
        }
      });
      this._resizeObserver.observe(this.root);
    }
  }

  viewportSize() {
    if (this._resizeObserver && this._viewportWidth > 0 && this._viewportHeight > 0) {
      return { width: this._viewportWidth, height: this._viewportHeight };
    }
    const width = this.root.clientWidth || 0;
    const height = this.root.clientHeight || 0;
    if (this._resizeObserver && width > 0 && height > 0) {
      this._viewportWidth = width;
      this._viewportHeight = height;
    }
    return { width, height };
  }

  prepareCanvases(width, height) {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pxW = Math.round(width * dpr);
    const pxH = Math.round(height * dpr);
    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW;
      this.canvas.height = pxH;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (this.arrowCanvas) {
      const resized = this.arrowCanvas.width !== pxW || this.arrowCanvas.height !== pxH;
      if (resized) {
        this.arrowCanvas.width = pxW;
        this.arrowCanvas.height = pxH;
        this._arrowCanvasDirty = false;
      }
      if (this.arrowCtx && (resized || this._arrowCanvasDirty)) {
        this.arrowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (!resized) this.arrowCtx.clearRect(0, 0, width, height);
        this._arrowCanvasDirty = false;
      }
    }
  }

  update() {
    const sim = this.sim;
    this.scenarioContactHits = null;
    const flow = sim.gameFlow?.state;
    if (sim.cadView?.active && (flow === FLOW.FLIGHT || flow === FLOW.PAUSED)) {
      this.root.hidden = true;
      if (this.arrowCanvas) this.arrowCanvas.hidden = true;
      toggleClassIfChanged(globalThis.document?.body, 'hud-camera-mode', false);
      return;
    }
    const hudFolded = typeof document !== 'undefined' && document.body?.classList.contains('hud-folded');
    const spectating = typeof document !== 'undefined' && document.body?.classList.contains('squadron-spectating');
    const hudActive = !spectating && sim.cameraSystem.mode === CameraSystem.MODES.HUD
      && !sim.cameraSystem.isLookingAwayFromCenter() && !sim.isCrashed && !hudFolded;
    // Cockpit and chase views keep a light target/weapon overlay so the player
    // can still see the lock without switching to the full HUD camera.
    const combat = this.combatHudState();
    const combatOnly = !hudActive && !sim.isCrashed && !hudFolded && Boolean(combat);
    // DIRECTOR is the replay's film camera: the jet and each live round carry a
    // label so the viewer can tell what the shot is following.
    const markers = this.replayMarkers();
    const markerOnly = !hudActive && !sim.isCrashed && !hudFolded && Boolean(markers?.length);
    const contactStyles = !sim.isCrashed && !hudFolded ? this.scenarioContactStyles() : null;
    const visible = hudActive || combatOnly || markerOnly || Boolean(contactStyles);
    if (this.root.hidden === visible) this.root.hidden = !visible;
    if (this.arrowCanvas && this.arrowCanvas.hidden === visible) this.arrowCanvas.hidden = !visible;
    if (typeof document !== 'undefined') toggleClassIfChanged(document.body, 'hud-camera-mode', hudActive);
    if (!visible) return;
    if (!hudActive) {
      this.drawCombatOnly(combat);
      if (markers?.length) {
        const { width, height } = this.viewportSize();
        this.drawReplayMarkers(markers, width, height);
      }
    } else {
      const heading = ((Math.round(sim.telemetry.headingDeg || 0) % 360) + 360) % 360;
      this.draw(sim.telemetry, heading, combat);
    }
    if (contactStyles) {
      const { width, height } = this.viewportSize();
      this.drawScenarioContacts(width, height, contactStyles, combat?.selectedTarget);
    }
  }

  get scenarioContactMarkerMode() {
    return this.sim.squadronSpectator?.contactMarkerMode
      ?? this.sim.activeHudConfig?.()?.contactMarkerMode ?? 'full';
  }

  scenarioContactStyles() {
    const sim = this.sim;
    if (!sim.addonScenarioRunner?.scenario || sim.gameFlow?.state !== FLOW.FLIGHT
      || this.scenarioContactMarkerMode === 'off'
      || sim.startingFlight || sim.replayDirector?.active) return null;
    return sim.activeHudConfig?.()?.contactMarkers ?? null;
  }

  drawScenarioContacts(width, height, styles, selectedTarget) {
    if (!width || !height) return;
    const { ctx, sim } = this;
    const spectator = sim.squadronSpectator;
    const minimal = this.scenarioContactMarkerMode === 'minimal';
    const view = spectator?.followed ?? sim.addonScenarioRunner?.scenario;
    if (this.inspectedContact?.view !== view) this.inspectedContact = null;
    const scale = Math.min(1, width / 1100);
    const size = minimal ? Math.max(4, 6 * scale) : Math.max(9, 13 * scale);
    const font = Math.max(10, 12 * scale);
    const markers = [];
    ctx.save();
    ctx.font = `600 ${font}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = minimal ? 1 : 1.5;
    ctx.lineJoin = 'round';
    // Avoid ctx.shadowBlur (expensive per-frame CPU Gaussian blur); outline labels instead.
    ctx.shadowBlur = 0;

    const drawMarker = ({ x, y, color, shape, label, count = 1 }) => {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = minimal && !label ? 0.6 : 1;
      strokeContactSymbol(ctx, x, y, size, shape);
      if (label) {
        ctx.strokeStyle = '#0c1014';
        ctx.lineWidth = 2.5;
        ctx.strokeText?.(label, x, y - size - font);
        ctx.fillText(label, x, y - size - font);
        ctx.lineWidth = minimal ? 1 : 1.5;
      } else if (count > 1) {
        ctx.textAlign = 'left';
        ctx.fillText(String(count), x + size + 3, y);
        ctx.textAlign = 'center';
      }
    };
    const addMarker = (position, faction, label, kind, aircraft = null) => {
      if (!Object.hasOwn(styles, faction)) return;
      const { color, [kind]: shape } = styles[faction];
      if (!shape) return;
      const { x, y, behind } = this.projectWorld(position, width, height);
      if (behind || x < 0 || x > width || y < 0 || y > height) return;

      const selected = aircraft && aircraft === this.inspectedContact?.aircraft;
      const range = sim.camera.position.distanceTo(position) / 1852;
      if (minimal && !selected && range > 5) return;
      const text = !minimal || selected ? `${label}  ${range.toFixed(1)} NM` : '';
      if (!minimal) {
        drawMarker({ x, y, color, shape, label: text });
        return;
      }

      const grouped = kind === 'aircraft' && !selected && markers.find(marker =>
        marker.kind === kind && marker.faction === faction && !marker.label
        && Math.hypot(marker.x - x, marker.y - y) <= size * 3);
      if (grouped) grouped.count++;
      else markers.push({ x, y, color, shape, label: text, kind, faction, aircraft, count: 1 });
    };

    for (const aircraft of sim.missileCombat?.targets ?? []) {
      if (!aircraft.alive || aircraft === selectedTarget || (minimal && aircraft === spectator?.followed)) continue;
      addMarker(aircraft.position, aircraft.faction, aircraft.callsign, 'aircraft', aircraft);
    }
    for (const vessel of sim.addonVessels?.vessels ?? []) {
      if (minimal && vessel.id === spectator?.followed?.view?.vesselId) continue;
      const position = this._vesselMarkerPoint.copy(vessel.position);
      position.y += vessel.descriptor?.flightDeck?.heightM ?? 0;
      addMarker(position, vessel.faction, vessel.descriptor?.name ?? vessel.id, 'vessel');
    }
    for (const marker of markers) if (!marker.label) drawMarker(marker);
    for (const marker of markers) if (marker.label) drawMarker(marker);
    if (minimal) this.scenarioContactHits = { view, markers };
    ctx.restore();
  }

  inspectScenarioContact(clientX, clientY) {
    const sim = this.sim;
    const view = sim.squadronSpectator?.followed ?? sim.addonScenarioRunner?.scenario;
    const hits = this.scenarioContactHits;
    if (this.scenarioContactMarkerMode !== 'minimal' || this.root.hidden || !hits || hits.view !== view) return false;

    const bounds = this.root.getBoundingClientRect();
    const x = clientX - bounds.left;
    const y = clientY - bounds.top;
    let nearest = null;
    let distance = 20;
    for (const marker of hits.markers) {
      if (!marker.aircraft?.alive) continue;
      const candidate = Math.hypot(marker.x - x, marker.y - y);
      if (candidate < distance) {
        nearest = marker.aircraft;
        distance = candidate;
      }
    }
    const previous = this.inspectedContact;
    this.inspectedContact = nearest && nearest !== previous?.aircraft ? { view, aircraft: nearest } : null;
    return Boolean(nearest || previous || sim.squadronSpectator?.followed?.fixedView);
  }

  /** Live armed-aircraft state, or the recorded combat state while a replay owns the scene. */
  combatHudState() {
    if (this.sim.replayDirector?.active) return this.sim.replayDirector.combatHudState?.() ?? null;
    if (this.sim.combatActive?.()) {
      const state = this.sim.missileCombat?.getHudState?.() ?? null;
      if (!state) return null;
      const capabilities = this.sim.combatCapabilities?.() ?? null;
      return capabilities ? { ...state, capabilities } : state;
    }
    return null;
  }

  /** Resolve effective weapon and RWR capabilities, preserving legacy defaults when unspecified. */
  resolveCapabilities(state) {
    const caps = state?.capabilities ?? this.sim.combatCapabilities?.() ?? null;
    if (caps) return caps;
    return {
      hasGuns: Boolean(state?.gun),
      hasMissiles: true,
      hasRwr: Boolean(state?.rwr),
      preset: this.sim.activeHudConfig?.()?.preset ?? 'default',
      flightOverlay: this.sim.activeHudConfig?.()?.flightOverlay,
      gunsight: 'default',
    };
  }

  /** Identity markers belong to the replay's DIRECTOR camera, not live flight. */
  replayMarkers() {
    const director = this.sim.replayDirector;
    if (!director?.active || this.sim.cameraSystem.mode !== CameraSystem.MODES.DIRECTOR) return null;
    return director.markerState?.() ?? null;
  }

  /** Transparent target/weapon/RWR layer for cockpit and chase cameras. */
  drawCombatOnly(combat) {
    const { width, height } = this.viewportSize();
    if (!width || !height) return;
    this.prepareCanvases(width, height);
    if (combat) this.drawCombat(width, height, Math.min(1, width / 1100), combat, true);
  }

  /** Labels and edge locators for the replay host aircraft and each live round. */
  drawReplayMarkers(markers, width, height) {
    if (!width || !height) return;
    const ctx = this.ctx;
    const scale = Math.min(1, width / 1100);
    const font = Math.max(10, 12 * scale);
    const camera = this.sim.camera;
    ctx.save();
    ctx.font = `600 ${font}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // Avoid ctx.shadowBlur (expensive per-frame CPU Gaussian blur); stroke a dark halo instead.
    ctx.shadowBlur = 0;
    for (const marker of markers) {
      if (!marker?.position) continue;
      const player = marker.kind === 'player';
      const color = player ? '#b8ff9b' : '#ffcc66';
      const label = player ? t('replay.marker.player')
        : t(MISSILE_TYPES[marker.typeId]?.labelKey ?? 'replay.marker.missile');
      const screen = this.projectWorld(marker.position, width, height);
      const offscreen = screen.behind || screen.x < 0 || screen.x > width
        || screen.y < 0 || screen.y > height;
      if (offscreen) {
        this.drawReplayLocator(screen, width, height, scale, color, label,
          distanceLabel(camera.position.distanceTo(marker.position)));
        continue;
      }
      const x = screen.x, y = screen.y;
      const size = Math.max(9, 13 * scale);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = player ? 1.8 : 1.5;
      if (player) {
        const arm = size * .55;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.beginPath();
          ctx.moveTo(x + sx * size, y + sy * size - sy * arm);
          ctx.lineTo(x + sx * size, y + sy * size);
          ctx.lineTo(x + sx * size - sx * arm, y + sy * size);
          ctx.stroke();
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(x, y - size); ctx.lineTo(x + size, y);
        ctx.lineTo(x, y + size); ctx.lineTo(x - size, y);
        ctx.closePath(); ctx.stroke();
      }
      ctx.strokeStyle = '#0a141c';
      ctx.lineWidth = 2.5;
      ctx.strokeText?.(label, x, y - size - font * .75);
      ctx.fillText(label, x, y - size - font * .75);
    }
    ctx.restore();
  }

  /** Edge arrow plus range for a marker whose subject is outside the shot. */
  drawReplayLocator(screen, width, height, scale, color, label, range) {
    const ctx = this.ctx;
    const angle = screen.behind
      ? screen.angle || 0
      : Math.atan2(screen.x - width / 2, height / 2 - screen.y);
    const radius = Math.min(width, height) * .43;
    const x = width / 2 + Math.sin(angle) * radius;
    const y = height / 2 - Math.cos(angle) * radius;
    const size = Math.max(7, 10 * scale);
    const font = Math.max(10, 12 * scale);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -size); ctx.lineTo(-size * .65, size * .55);
    ctx.lineTo(size * .65, size * .55); ctx.closePath(); ctx.fill();
    ctx.restore();
    // Keep both text lines inside the frame, on the sightline side of the arrow.
    const inset = size + 10 + font * 2.1;
    const half = Math.max(label.length, range.length) * font * .32 + 6;
    const tx = MathUtils.clamp(x - Math.sin(angle) * inset, half, width - half);
    const ty = MathUtils.clamp(y + Math.cos(angle) * inset, font * 1.2, height - font * 1.2);
    ctx.save();
    ctx.font = `600 ${font}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#0a141c';
    ctx.lineWidth = 2.5;
    ctx.fillStyle = color;
    ctx.strokeText?.(label, tx, ty - font * .55);
    ctx.fillText(label, tx, ty - font * .55);
    ctx.strokeText?.(range, tx, ty + font * .55);
    ctx.fillText(range, tx, ty + font * .55);
    ctx.restore();
  }

  draw(data, heading, combat) {
    const { width, height } = this.viewportSize();
    if (!width || !height) return;
    this.prepareCanvases(width, height);
    const ctx = this.ctx;
    const scale = Math.min(1, width / 1100);
    if (hudFlightOverlay(combat?.capabilities ?? this.sim.activeHudConfig?.()) === 'reflector') {
      this.drawWw2Hud(width, height, scale, data, heading, combat);
      return;
    }
    const narrow = width < 700, touch = document.body.classList.contains('touch-mode');
    const hy = height * (touch && (narrow || height < 550) ? .62 : .79);
    const font = Math.max(10.5, 14 * scale);
    ctx.save();
    ctx.strokeStyle = '#b8ff9b'; ctx.fillStyle = '#b8ff9b'; ctx.lineWidth = HUD_VISUAL_STYLE.lineWidth;
    ctx.globalAlpha = HUD_VISUAL_STYLE.flightAlpha;
    ctx.font = `500 ${font}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // Avoid ctx.shadowBlur (expensive per-frame CPU Gaussian blur across full-screen canvas).
    ctx.shadowBlur = 0;
    const project = (h, e) => projectHudDirection(hudDirection(h, e), this.sim.camera, width, height);
    const segment = (e, start, end) => {
      ctx.beginPath();
      let drawing = false;
      for (let h = start; h <= end + .01; h += .5) {
        const p = project(heading + h, e);
        if (!p) { drawing = false; continue; }
        if (drawing) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
        drawing = true;
      }
      ctx.stroke();
    };
    // Clip only the conformal symbols: side tapes and menus retain fixed positions.
    ctx.save();
    ctx.globalAlpha = HUD_VISUAL_STYLE.pitchAlpha;
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    ctx.beginPath(); ctx.rect(width * (width < 700 ? .37 : .31), height * .14, width * (width < 700 ? .26 : .38), Math.max(0, hy - 35 - height * .14)); ctx.clip();
    for (let pitch = -80; pitch <= 80; pitch += 5) {
      ctx.setLineDash(pitch < 0 ? [4, 5] : []);
      const span = pitch === 0 ? 30 : 9;
      segment(pitch, -span, -2); segment(pitch, 2, span);
      if (pitch && pitch % 10 === 0) {
        for (const sign of [-1, 1]) {
          const p = project(heading + sign * 11, pitch);
          if (p) ctx.fillText(String(pitch), p.x, p.y);
        }
      }
    }
    ctx.restore(); ctx.setLineDash([]);
    const cx = width / 2, cy = height / 2;
    ctx.save();
    ctx.globalAlpha = HUD_VISUAL_STYLE.boresightAlpha;
    ctx.lineWidth = HUD_VISUAL_STYLE.lineWidth;
    ctx.beginPath(); ctx.moveTo(cx - 34 * scale, cy); ctx.lineTo(cx - 8, cy);
    ctx.moveTo(cx + 8, cy); ctx.lineTo(cx + 34 * scale, cy); ctx.moveTo(cx, cy - 13); ctx.lineTo(cx, cy - 7.5);
    ctx.stroke(); ctx.beginPath(); ctx.arc(cx, cy, 7.5, 0, Math.PI * 2); ctx.stroke();
    // Portrait clipping leaves little room for ladder labels; retain a numeric pitch.
    if (narrow) {
      const forward = hudDirection(0, 0).applyQuaternion(this.sim.camera.quaternion);
      const pitch = Math.asin(Math.max(-1, Math.min(1, forward.y))) * 180 / Math.PI;
      ctx.fillText(`${pitch > 0 ? '+' : ''}${pitch.toFixed(0)}°`, cx, cy + 23);
    }
    ctx.restore();
    // Roll scale: aircraft pointer rotates against the fixed angle marks.
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    const radius = Math.min(width * .14, height * .21), ry = height * .29;
    for (const degrees of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const a = degrees * Math.PI / 180;
      ctx.beginPath(); ctx.moveTo(cx + Math.sin(a) * radius, ry - Math.cos(a) * radius);
      ctx.lineTo(cx + Math.sin(a) * (radius + 6), ry - Math.cos(a) * (radius + 6)); ctx.stroke();
    }
    const up = hudDirection(0, 90).applyQuaternion(this.sim.camera.quaternion.clone().invert());
    const roll = Math.atan2(up.x, up.y);
    ctx.save(); ctx.translate(cx, ry); ctx.rotate(roll);
    ctx.beginPath(); ctx.moveTo(0, -radius + 5); ctx.lineTo(-4.5, -radius + 14); ctx.lineTo(4.5, -radius + 14); ctx.closePath(); ctx.stroke(); ctx.restore();
    const tapeY = height * .46;
    // Portrait has no room to clear the conformal centre; landscape must not press into the corner controls.
    const gutter = tapeWidth(scale) / 2 + 12;
    const hug = narrow && height > width;
    const speedX = hug ? gutter : width * .265;
    const altX = hug ? width - gutter : width * .735;
    const tapeHalfH = Math.min(145, height * .21);
    this.tape(speedX, tapeY, Math.max(0, data.iasKnots || 0), 10, 'KT', scale);
    this.tape(altX, tapeY, data.altitudeFt || 0, 100, 'FT', scale);
    ctx.globalAlpha = HUD_VISUAL_STYLE.flightAlpha;
    ctx.fillStyle = '#b8ff9b';
    const iasMps = Math.max(0, data.iasKnots || 0) * 0.514444;
    const vsiMps = (data.vsiFpm || 0) * 0.00508;
    const vsiSign = vsiMps >= 0.05 ? '+' : vsiMps <= -0.05 ? '-' : '';
    ctx.fillText(`${iasMps.toFixed(1)} m/s`, speedX, tapeY + tapeHalfH + 20);
    ctx.fillText(`${data.vsiFpm > 0 ? '+' : ''}${Math.round(data.vsiFpm || 0)} FPM`, altX, tapeY + tapeHalfH + 20);
    ctx.fillText(`${vsiSign}${Math.abs(vsiMps).toFixed(1)} m/s`, altX, tapeY + tapeHalfH + 20 + font * 1.15);
    const spacing = Math.max(2, Math.min(4, width / 360));
    ctx.save(); ctx.beginPath(); ctx.rect(cx - width * .18, hy - 22, width * .36, 55); ctx.clip();
    for (let delta = -60; delta <= 60; delta++) {
      const degree = heading + delta;
      if (degree % 5 !== 0) continue;
      const x = cx + delta * spacing;
      ctx.beginPath(); ctx.moveTo(x, hy); ctx.lineTo(x, hy + (degree % 10 === 0 ? 8 : 4)); ctx.stroke();
      if (degree % (narrow ? 30 : 10) === 0) ctx.fillText(String((degree % 360 + 360) % 360).padStart(3, '0'), x, hy + 21);
    }
    ctx.restore(); ctx.fillText(`${String(heading).padStart(3, '0')}°`, cx, hy - 12);
    const destination = data.destination;
    if (destination) {
      const known = Number.isFinite(destination.bearingDeg) && Number.isFinite(destination.distanceNm);
      const degrees = known ? String(Math.round(destination.bearingDeg)).padStart(3, '0') : '';
      const bearing = known ? ` ${destination.synthetic ? '~' : ''}${degrees}${destination.synthetic ? '°' : '°T'}` : '';
      const range = known ? ` ${destination.synthetic ? '~' : ''}${Math.round(destination.distanceNm)}NM` : '';
      const prepare = destination.prepare === 'loading' ? ' PREP'
        : destination.prepare === 'failed' ? ' NO DATA' : '';
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(`DEST ${destination.code}${bearing}${range}${prepare}`, cx, hy - font * 2.2);
      ctx.fillStyle = '#b8ff9b';
    }
    ctx.restore();
    if (isHelicopterAircraft(this.sim.currentAircraftId, this.sim.currentAircraftConfig)) {
      this.drawHelicopterIndicators(width, height, scale, data, speedX, altX, tapeY, font, hug);
    }
    if (combat) this.drawCombat(width, height, scale, combat);
  }

  /** Helicopter-only HUD overlays: torque, dual tach (NR/N2), hover drift vector, and RADALT/VRS. */
  drawHelicopterIndicators(width, height, scale, data, speedX, altX, tapeY, font, hug) {
    const ctx = this.ctx;
    const state = computeHelicopterHudState(data, {
      linearVelocity: this.sim.linearVelocity,
      quaternion: this.sim.quaternion,
    });
    const green = '#b8ff9b';
    const amber = '#ffcc66';
    const red = '#ff6b57';
    const levelColor = (level) => (level === 'warning' ? red : level === 'caution' ? amber : green);
    const small = Math.max(9.5, 11 * scale);
    const tapeHalfH = Math.min(145, height * 0.21);
    const cx = width / 2;
    const cy = height / 2;

    ctx.save();
    ctx.shadowBlur = 0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `500 ${small}px monospace`;

    // 1. Hover drift velocity vector (centered on boresight; fades out above 25–40 kt)
    if (state.hover.visible) {
      const ringR = Math.max(38, Math.min(width, height) * 0.11);
      const vx = cx + state.hover.normX * ringR;
      const vy = cy + state.hover.normY * ringR;
      ctx.save();
      ctx.globalAlpha = HUD_VISUAL_STYLE.pitchAlpha * 0.72 * state.hover.alpha;
      ctx.strokeStyle = green;
      ctx.fillStyle = green;
      ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, ringR * 0.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = HUD_VISUAL_STYLE.boresightAlpha * state.hover.alpha;
      ctx.lineWidth = HUD_VISUAL_STYLE.targetLineWidth;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(vx, vy);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(vx, vy, Math.max(3, 3.8 * scale), 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `500 ${small}px monospace`;
      ctx.fillText(`HVR ${Math.round(state.hover.speedKt)}KT`, cx, cy + ringR + small * 1.15);
      ctx.restore();
    }

    // 2. Torque gauge (TRQ % + collective/hover reference tick) & 3. Dual Tachometer (NR / N2)
    const layout = computeHelicopterHudLayout({
      speedX,
      altX,
      tapeY,
      tapeHalfH,
      tapeHalfW: tapeWidth(scale) / 2,
      scale,
      small,
      font,
      hug,
      height,
    });
    const { barW, barH, barTop, barBottom, trqCenterX: leftGroupX, tachCenterX, radY: baseRadY, radStackDir } = layout;
    // Leave room in landscape for the m/s vertical-speed readout directly beneath FPM.
    const radY = hug ? baseRadY : baseRadY + font * 1.15;

    // Torque bar
    const trqColor = levelColor(state.torque.level);
    ctx.save();
    ctx.globalAlpha = HUD_VISUAL_STYLE.tapeAlpha;
    ctx.strokeStyle = green;
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    ctx.strokeRect(leftGroupX - barW / 2, barTop, barW, barH);
    // Caution/warning tick marks at 85% and 95%
    ctx.strokeStyle = amber;
    const y85 = barBottom - barH * 0.85;
    ctx.beginPath();
    ctx.moveTo(leftGroupX - barW / 2 - 3, y85);
    ctx.lineTo(leftGroupX + barW / 2 + 3, y85);
    ctx.stroke();
    ctx.strokeStyle = red;
    const y95 = barBottom - barH * 0.95;
    ctx.beginPath();
    ctx.moveTo(leftGroupX - barW / 2 - 3, y95);
    ctx.lineTo(leftGroupX + barW / 2 + 3, y95);
    ctx.stroke();
    // Fill
    const trqFillH = barH * state.torque.barFrac;
    ctx.fillStyle = trqColor;
    ctx.fillRect(leftGroupX - barW / 2 + 1, barBottom - trqFillH, barW - 2, trqFillH);
    // Estimated hover collective mark
    if (state.torque.hoverEstPct !== null) {
      const yHvr = barBottom - barH * (state.torque.hoverEstPct / 100);
      ctx.strokeStyle = amber;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(leftGroupX - barW / 2 - 5, yHvr);
      ctx.lineTo(leftGroupX + barW / 2 + 5, yHvr);
      ctx.stroke();
    }
    ctx.globalAlpha = HUD_VISUAL_STYLE.tapeReadoutAlpha;
    ctx.fillStyle = trqColor;
    ctx.fillText('TRQ', leftGroupX, barTop - small * 0.95);
    ctx.fillText(`${Math.round(state.torque.pct)}%`, leftGroupX, barBottom + small * 1.05);
    ctx.fillStyle = green;
    ctx.globalAlpha = HUD_VISUAL_STYLE.flightAlpha;
    ctx.fillText(`COL ${Math.round(state.torque.collectivePct)}`, leftGroupX, barBottom + small * 2.15);
    ctx.restore();

    // Dual Tachometer (NR / N2) placed adjacent to torque bar
    const tachBarW = Math.max(6, 7.5 * scale);
    const gap = Math.max(3, 4 * scale);
    const nrX = tachCenterX - tachBarW / 2 - gap / 2;
    const n2X = tachCenterX + tachBarW / 2 + gap / 2;
    const nrColor = levelColor(state.rotor.level);
    const n2Color = state.rotor.engineOn ? (state.rotor.split ? amber : green) : red;
    ctx.save();
    ctx.globalAlpha = HUD_VISUAL_STYLE.tapeAlpha;
    ctx.strokeStyle = green;
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    ctx.strokeRect(nrX - tachBarW / 2, barTop, tachBarW, barH);
    ctx.strokeRect(n2X - tachBarW / 2, barTop, tachBarW, barH);
    // Nominal 95–103% green band ticks across both bars
    const yNominalLo = barBottom - barH * (95 / 110);
    const yNominalHi = barBottom - barH * (103 / 110);
    ctx.beginPath();
    ctx.moveTo(nrX - tachBarW / 2 - 3, yNominalLo);
    ctx.lineTo(n2X + tachBarW / 2 + 3, yNominalLo);
    ctx.moveTo(nrX - tachBarW / 2 - 3, yNominalHi);
    ctx.lineTo(n2X + tachBarW / 2 + 3, yNominalHi);
    ctx.stroke();
    // Fills
    ctx.fillStyle = nrColor;
    const nrFillH = barH * state.rotor.nrFrac;
    ctx.fillRect(nrX - tachBarW / 2 + 1, barBottom - nrFillH, tachBarW - 2, nrFillH);
    ctx.fillStyle = n2Color;
    const n2FillH = barH * state.rotor.n2Frac;
    ctx.fillRect(n2X - tachBarW / 2 + 1, barBottom - n2FillH, tachBarW - 2, n2FillH);
    ctx.globalAlpha = HUD_VISUAL_STYLE.tapeReadoutAlpha;
    ctx.fillStyle = nrColor;
    ctx.fillText('NR/N2', tachCenterX, barTop - small * 0.95);
    ctx.fillText(`${Math.round(state.rotor.nrPct)}/${Math.round(state.rotor.n2Pct)}`, tachCenterX, barBottom + small * 1.05);
    if (state.rotor.split) {
      ctx.fillStyle = amber;
      ctx.fillText('SPLIT', tachCenterX, barBottom + small * 2.15);
    } else if (!state.rotor.engineOn) {
      ctx.fillStyle = red;
      ctx.fillText('ENG OFF', tachCenterX, barBottom + small * 2.15);
    }
    ctx.restore();

    // 4. Radar Altimeter (RADALT / AGL) + IGE / VRS callouts
    if (state.radalt.showNumeric) {
      const raColor = levelColor(state.radalt.level);
      const raText = state.radalt.onGround
        ? 'RA GND'
        : `RA ${Math.round(state.radalt.aglFt)} FT`;
      ctx.save();
      ctx.globalAlpha = HUD_VISUAL_STYLE.tapeReadoutAlpha;
      ctx.fillStyle = raColor;
      ctx.font = `600 ${Math.max(10, 12.5 * scale)}px monospace`;
      ctx.fillText(raText, altX, radY);
      if (state.radalt.inGroundEffect) {
        ctx.fillStyle = amber;
        ctx.font = `500 ${small}px monospace`;
        ctx.fillText('IGE', altX, radY + radStackDir * small * 1.25);
      }
      ctx.restore();
    }
    if (state.radalt.vrsCaution) {
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = red;
      ctx.font = `700 ${Math.max(11, 13 * scale)}px monospace`;
      ctx.fillText('VRS', altX, radY + radStackDir * small * (state.radalt.inGroundEffect ? 2.5 : 1.35));
      ctx.restore();
    }

    ctx.restore();
  }

  /** Project a world point into HUD pixels; behind-eye points clamp to the frame. */
  projectWorld(point, width, height) {
    const camera = this.sim.camera;
    this._hudInverse.copy(camera.quaternion).invert();
    this._hudPoint.copy(point).sub(camera.position).applyQuaternion(this._hudInverse);
    const behind = this._hudPoint.z >= -0.001;
    const focal = height / (2 * Math.tan(MathUtils.degToRad(camera.fov) / 2));
    if (behind) {
      // Behind the camera there is no perspective projection, so point along the
      // camera-relative side/up offset. A target on the rear axis itself has no
      // screen direction; keep the azimuth fallback (bottom edge) for that case.
      const offset = Math.hypot(this._hudPoint.x, this._hudPoint.y);
      const angle = offset > Math.abs(this._hudPoint.z) * 1e-4
        ? Math.atan2(this._hudPoint.x, this._hudPoint.y)
        : Math.atan2(this._hudPoint.x, -this._hudPoint.z);
      return { behind, angle, x: width / 2 + Math.sin(angle) * width * .42, y: height / 2 - Math.cos(angle) * height * .38 };
    }
    return {
      behind,
      angle: Math.atan2(this._hudPoint.x, -this._hudPoint.z),
      x: width / 2 + this._hudPoint.x / -this._hudPoint.z * focal,
      y: height / 2 - this._hudPoint.y / -this._hudPoint.z * focal,
    };
  }

  /** Boresight pixel only while its projected symbol is fully inside the frame. */
  projectBoresight(width, height, inset) {
    this._hudForward.set(0, 0, -1).applyQuaternion(this.sim.quaternion);
    const bore = projectHudDirection(this._hudForward, this.sim.camera, width, height);
    if (!bore || bore.x < inset || bore.x > width - inset
      || bore.y < inset || bore.y > height - inset) return null;
    return bore;
  }

  /** Minimal WWII HUD-only view: reflector sight, military heading tape with carrier bearings, and compact flight readouts. */
  drawWw2Hud(width, height, scale, data, heading, combat) {
    const ctx = this.ctx;
    const amber = '#ffaa44';
    const ivory = '#f5ecd7';
    const font = Math.max(11, 14 * scale);
    const small = Math.max(10, 12 * scale);
    const cx = width / 2;
    const narrow = width < 700;
    const touch = typeof document !== 'undefined' && document.body?.classList?.contains('touch-mode');
    const compassY = Math.max(66, height * (touch && narrow ? 0.14 : 0.12));

    ctx.save();
    ctx.strokeStyle = ivory;
    ctx.fillStyle = ivory;
    ctx.globalAlpha = 0.68;
    ctx.lineWidth = HUD_VISUAL_STYLE.lineWidth;
    ctx.font = `500 ${font}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowBlur = 0;

    // Compact heading compass strip with live vessel markers
    const spacing = Math.max(2.2, Math.min(4, width / 340));
    const halfSpan = narrow ? width * 0.32 : width * 0.22;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - halfSpan, compassY - 22, halfSpan * 2, 54);
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(cx - halfSpan, compassY);
    ctx.lineTo(cx + halfSpan, compassY);
    ctx.stroke();
    for (let delta = -65; delta <= 65; delta++) {
      const degree = heading + delta;
      if (degree % 5 !== 0) continue;
      const x = cx + delta * spacing;
      ctx.beginPath();
      ctx.moveTo(x, compassY);
      ctx.lineTo(x, compassY + (degree % 10 === 0 ? 9 : 4));
      ctx.stroke();
      if (degree % (narrow ? 30 : 15) === 0) {
        const norm = ((degree % 360) + 360) % 360;
        const cardinal = norm === 0 ? 'N' : norm === 90 ? 'E' : norm === 180 ? 'S' : norm === 270 ? 'W' : String(norm).padStart(3, '0');
        ctx.fillText(cardinal, x, compassY + 20);
      }
    }
    const snapshot = this.sim.scenarioHudSnapshot?.() ?? null;
    for (const vessel of snapshot?.vessels ?? []) {
      const rel = vessel.relativeBearingDeg;
      const vx = MathUtils.clamp(cx + rel * spacing, cx - halfSpan + 10, cx + halfSpan - 10);
      const color = vessel.faction === 'friendly' ? '#60a5fa' : vessel.faction === 'hostile' ? '#ff6b57' : amber;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(vx, compassY - 2);
      ctx.lineTo(vx - 5, compassY - 10);
      ctx.lineTo(vx + 5, compassY - 10);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    ctx.fillStyle = amber;
    ctx.fillText(`${String(heading).padStart(3, '0')}°`, cx, compassY - 16);

    // Compact WWII IAS & ALT readouts flanking the sightline
    const sideInset = narrow ? 46 : width * 0.24;
    const readoutY = height * 0.5;
    ctx.fillStyle = ivory;
    ctx.font = `700 ${Math.max(12, 15 * scale)}px monospace`;
    ctx.textAlign = 'left';
    ctx.fillText(`IAS ${Math.round(Math.max(0, data.iasKnots || 0))} KT`, sideInset, readoutY);
    ctx.textAlign = 'right';
    ctx.fillText(`ALT ${Math.round(data.altitudeFt || 0)} FT`, width - sideInset, readoutY);
    ctx.font = `600 ${small}px monospace`;
    ctx.restore();

    if (combat) {
      this.drawCombat(width, height, scale, combat, false);
    } else {
      this.drawReflectorReticle(width, height, scale, null);
    }
  }

  /** Optical Mk.8-style amber reflector gunsight (no lead assist in this release). */
  drawReflectorReticle(width, height, scale, gun) {
    const ctx = this.ctx;
    const amber = '#ffaa44';
    const dimAmber = '#c97a28';
    const outerR = Math.max(26, 38 * scale);
    const innerR = outerR * 0.45;
    const hasAmmo = !gun || gun.rounds > 0;
    const bore = this.projectBoresight(width, height,
      outerR + Math.max(8, 12 * scale));
    if (!bore) return;
    const bx = bore.x, by = bore.y;

    ctx.save();
    ctx.strokeStyle = hasAmmo ? amber : dimAmber;
    ctx.fillStyle = hasAmmo ? amber : dimAmber;
    ctx.shadowBlur = 0;
    ctx.globalAlpha = hasAmmo ? 0.68 : 0.35;
    ctx.lineWidth = 1.1;

    // Outer optical ring
    ctx.beginPath();
    ctx.arc(bx, by, outerR, 0, Math.PI * 2);
    ctx.stroke();

    // Inner range ring
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    ctx.beginPath();
    ctx.arc(bx, by, innerR, 0, Math.PI * 2);
    ctx.stroke();

    // Cardinal reticle ticks
    const tickOut = outerR + Math.max(8, 12 * scale);
    const tickIn = innerR * 0.6;
    ctx.beginPath();
    ctx.moveTo(bx - tickOut, by); ctx.lineTo(bx - tickIn, by);
    ctx.moveTo(bx + tickIn, by); ctx.lineTo(bx + tickOut, by);
    ctx.moveTo(bx, by - tickOut); ctx.lineTo(bx, by - tickIn);
    ctx.moveTo(bx, by + tickIn); ctx.lineTo(bx, by + tickOut);
    ctx.stroke();

    // Center illuminated pipper dot
    ctx.beginPath();
    ctx.arc(bx, by, Math.max(2, 2.5 * scale), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawCombat(width, height, scale, state, light = false) {
    const ctx = this.ctx;
    const caps = this.resolveCapabilities(state);
    const reflector = hudFlightOverlay(caps) === 'reflector';
    ctx.save();
    ctx.lineWidth = HUD_VISUAL_STYLE.lineWidth;
    ctx.globalAlpha = HUD_VISUAL_STYLE.combatAlpha;
    ctx.textBaseline = 'middle';
    ctx.shadowBlur = 0;
    const green = '#b8ff9b';
    const amber = reflector ? '#ffaa44' : '#ffcc66';
    const red = '#ff6b57';
    const friendlyBlue = '#60a5fa';
    const font = Math.max(10.5, 13.5 * scale);
    const small = Math.max(9.5, 11.5 * scale);
    const target = state.selectedTarget;

    // Seeker field-of-view circle is gated on missile capability.
    if (caps.hasMissiles) {
      this._hudForward.set(0, 0, -1).applyQuaternion(this.sim.quaternion);
      const boresight = light ? null : projectHudDirection(this._hudForward, this.sim.camera, width, height);
      if (boresight) {
        const radius = height / (2 * Math.tan(MathUtils.degToRad(this.sim.camera.fov) / 2))
          * Math.tan(MathUtils.degToRad(28));
        ctx.save();
        ctx.strokeStyle = target && state.lockProgress > 0 ? amber : green;
        ctx.globalAlpha = HUD_VISUAL_STYLE.seekerAlpha;
        ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
        ctx.setLineDash([5, 8]);
        ctx.beginPath(); ctx.arc(boresight.x, boresight.y, radius, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
    }

    if (target) {
      const screen = this.projectWorld(target.position, width, height);
      const offscreen = screen.behind || screen.x < 0 || screen.x > width
        || screen.y < 0 || screen.y > height;
      const inLocatorRange = !Number.isFinite(state.rangeM) || state.rangeM <= MAX_BANDIT_LOCATOR_RANGE_M;
      if (offscreen) {
        if (inLocatorRange) {
          this.drawTargetLocator(screen, width, height, scale, caps.hasMissiles ? state : { locked: false }, red);
        }
      } else {
        // Conformal symbols follow the actual line of sight, including near the edge.
        const x = screen.x;
        const y = screen.y;
        const locked = caps.hasMissiles && Boolean(state.locked);
        const size = Math.max(13, 18 * scale);
        const targetColor = reflector
          ? (target.faction === 'friendly' ? friendlyBlue : red)
          : (locked ? amber : green);
        ctx.save();
        ctx.strokeStyle = targetColor;
        ctx.fillStyle = targetColor;
        ctx.globalAlpha = locked ? 0.84 : 0.74;
        ctx.lineWidth = HUD_VISUAL_STYLE.targetLineWidth;
        strokeContactSymbol(ctx, x, y, size, locked ? 'diamond' : 'corners');
        if (!locked && caps.hasMissiles && state.lockProgress > 0) {
          ctx.beginPath();
          ctx.arc(x, y, size + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.lockProgress);
          ctx.stroke();
        }

        ctx.font = `500 ${small}px monospace`;
        ctx.textAlign = 'center';
        ctx.fillText(`${target.callsign}  ${(state.rangeM / 1852).toFixed(1)} NM`, x, y - size - 13);
        if (!reflector && Number.isFinite(state.closureMps)) {
          const closure = Math.round(state.closureMps * 1.94384);
          ctx.fillText(`${closure >= 0 ? '+' : ''}${closure} KT`, x, y + size + 14);
        }
        if (caps.hasMissiles) {
          if (locked && state.remaining > 0 && state.nextMissileType && state.rangeM <= state.nextMissileType.seekerRangeM) {
            ctx.fillStyle = amber;
            ctx.fillText(t('weapons.shoot'), x, y - size - 29);
          } else if (state.lockProgress > 0 && !locked) {
            ctx.fillStyle = green;
            ctx.fillText(t('weapons.acquiring'), x, y - size - 29);
          }
        }
        ctx.restore();
      }
    }

    if (reflector) {
      this.drawReflectorReticle(width, height, scale, state.gun);
    } else {
      this.drawGunSight(width, height, scale, state);
    }
    if (caps.hasRwr) {
      this.drawRwr(width, height, scale, state.rwr);
    }

    // Weapon inventory block: gated on effective missile/gun capabilities.
    const blockX = width < 700 ? width * .5 : Math.max(90 * scale, width * .12);
    const blockY = width < 700 ? height * .17 : height * .23;
    let line = 0;
    ctx.globalAlpha = HUD_VISUAL_STYLE.weaponBlockAlpha;
    ctx.textAlign = 'left';
    ctx.font = `500 ${font}px monospace`;
    if (caps.hasMissiles) {
      const label = state.nextMissileType ? t(state.nextMissileType.labelKey) : t('weapons.empty');
      ctx.fillStyle = state.remaining > 0 ? green : amber;
      ctx.fillText(`${label}  ${state.remaining}/${state.total}`, blockX, blockY);
      line++;
    }
    if (caps.hasGuns && state.gun) {
      ctx.fillStyle = state.gun.rounds > 0 ? (reflector ? amber : green) : red;
      ctx.fillText(`${t('weapons.gun')}  ${state.gun.rounds}/${state.gun.capacity}`, blockX, blockY + (font + 5) * line);
      line++;
    }
    if (!reflector) {
      ctx.fillStyle = green;
      ctx.fillText(`${t('weapons.splash')} ${state.splash}`, blockX, blockY + (font + 5) * line);
      line++;
    }
    if (caps.hasMissiles && state.missilesInFlight > 0) {
      ctx.fillStyle = amber;
      ctx.fillText(`${t('weapons.inFlight')} ${state.missilesInFlight}`, blockX, blockY + (font + 5) * line);
    }
    ctx.restore();
  }

  /**
   * Gun reticle and LCOS pipper. The fixed cross marks the boresight; when a
   * bandit is inside gun range the pipper sits at the lead point that puts the
   * projectile on the target after gravity drop.
   */
  drawGunSight(width, height, scale, state) {
    const gun = state.gun;
    if (!gun) return;
    const ctx = this.ctx;
    const green = '#b8ff9b';
    const amber = '#ffcc66';
    // The fixed cross follows the aircraft boresight, not the camera centre,
    // so cockpit head turns do not move the gun line.
    const bore = this.projectBoresight(width, height, Math.max(5, 6 * scale));
    if (!bore) return;
    const bx = bore.x, by = bore.y;
    ctx.save();
    ctx.lineWidth = HUD_VISUAL_STYLE.lineWidth;
    ctx.strokeStyle = gun.rounds > 0 ? green : amber;
    ctx.globalAlpha = .58;
    const size = Math.max(5, 6 * scale);
    ctx.beginPath(); ctx.moveTo(bx - size, by); ctx.lineTo(bx - size * .35, by);
    ctx.moveTo(bx + size * .35, by); ctx.lineTo(bx + size, by);
    ctx.moveTo(bx, by - size); ctx.lineTo(bx, by - size * .35);
    ctx.moveTo(bx, by + size * .35); ctx.lineTo(bx, by + size);
    ctx.stroke();
    ctx.restore();

    const aim = gun.aim;
    if (!aim) return;
    const pipper = this.projectWorld(aim.point, width, height);
    if (pipper.behind) return;
    const px = MathUtils.clamp(pipper.x, 24, width - 24);
    const py = MathUtils.clamp(pipper.y, 24, height - 24);
    ctx.save();
    ctx.strokeStyle = amber;
    ctx.fillStyle = amber;
    ctx.globalAlpha = .72;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 5]);
    const spread = Math.max(18, 24 * scale);
    ctx.beginPath();
    ctx.moveTo(bx - spread, by + 70 * scale); ctx.lineTo(px - 3, py + 3);
    ctx.moveTo(bx + spread, by + 70 * scale); ctx.lineTo(px + 3, py + 3);
    ctx.stroke();
    ctx.setLineDash([]);
    const radius = Math.max(7, 9 * scale);
    ctx.beginPath(); ctx.arc(px, py, radius, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(px, py, 1.4, 0, Math.PI * 2); ctx.fill();
    ctx.font = `500 ${Math.max(9.5, 11.5 * scale)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(aim.rangeM)} m`, px, py + radius + 12);
    if (gun.firing) ctx.fillText(t('weapons.gun'), px, py - radius - 11);
    ctx.restore();
  }

  drawTargetLocator(screen, width, height, scale, state, redColor) {
    const ctx = this.arrowCtx || this.ctx;
    if (!ctx) return;
    if (ctx === this.arrowCtx) this._arrowCanvasDirty = true;
    const angle = screen.behind
      ? screen.angle || 0
      : Math.atan2(screen.x - width / 2, height / 2 - screen.y);
    const padTop = Math.max(54, 64 * scale);
    const padBottom = Math.max(60, 72 * scale);
    const padSide = Math.max(28, 36 * scale);
    const radius = Math.min(
      width / 2 - padSide,
      height / 2 - Math.max(padTop, padBottom),
      Math.min(width, height) * .40
    );
    const minX = padSide, maxX = width - padSide;
    const minY = padTop, maxY = height - padBottom;
    const x = MathUtils.clamp(width / 2 + Math.sin(angle) * radius, minX, maxX);
    const y = MathUtils.clamp(height / 2 - Math.cos(angle) * radius, minY, maxY);
    const size = Math.max(7, 10 * scale);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = state.locked ? '#ffcc66' : redColor;
    ctx.strokeStyle = '#142b1c';
    ctx.lineWidth = 1.25;
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(0, -size); ctx.lineTo(-size * .65, size * .55); ctx.lineTo(size * .65, size * .55); ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }

  dispose() {
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this.root?.remove();
    this.arrowCanvas?.remove();
  }

  drawRwr(width, height, scale, rwr) {
    if (!rwr) return;
    const ctx = this.ctx;
    const radius = Math.max(32, 44 * scale);
    const narrow = width < 700;
    const cx = narrow ? width * .85 : width - radius - 26;
    const cy = narrow ? height * .23 : height - radius - 26;
    const level = rwr.level || 0;
    const color = level >= 3 ? '#ff6b57' : level === 2 ? '#ffcc66' : level === 1 ? '#b8ff9b' : '#6f8f76';
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = level ? (level >= 3 ? .82 : .60) : .30;
    ctx.lineWidth = level >= 3 ? 1.5 : .9;
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, radius * .16, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy - radius * .82);
    ctx.stroke();
    for (const contact of rwr.contacts || []) {
      const a = contact.bearingRad;
      const r0 = radius * .38, r1 = radius * .9;
      ctx.strokeStyle = contact.level >= 3 ? '#ff6b57' : contact.level === 2 ? '#ffcc66' : '#b8ff9b';
      ctx.lineWidth = contact.level >= 2 ? 1.3 : .9;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * r0, cy - Math.cos(a) * r0);
      ctx.lineTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.globalAlpha = level ? .72 : .42;
    ctx.font = `500 ${Math.max(9, 10.5 * scale)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('RWR', cx, cy + radius + 11);
    if (level) ctx.fillText(String(rwr.levelName || '').toUpperCase(), cx, cy + radius + 11 + Math.max(10, 11.5 * scale));
    ctx.restore();
  }

  tape(x, y, value, step, unit, scale) {
    const ctx = this.ctx;
    const viewportHeight = this.viewportSize?.().height || this.root?.clientHeight || 0;
    const half = Math.min(140, viewportHeight * .20);
    const w = tapeWidth(scale), pixels = half / (step * 3);
    const isLeft = unit === 'KT';
    const edgeX = isLeft ? x + w / 2 : x - w / 2;
    const tickDir = isLeft ? -1 : 1;
    const font = Math.max(10.5, 14 * scale);

    ctx.save();
    ctx.globalAlpha = HUD_VISUAL_STYLE.tapeAlpha;
    ctx.fillStyle = 'rgba(9,24,36,.07)';
    ctx.fillRect(x - w / 2, y - half, w, half * 2);

    // Open-sided hairline rail with subtle end caps instead of a heavy enclosed box.
    ctx.strokeStyle = '#b8ff9b';
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    ctx.beginPath();
    ctx.moveTo(edgeX + tickDir * 6, y - half);
    ctx.lineTo(edgeX, y - half);
    ctx.lineTo(edgeX, y + half);
    ctx.lineTo(edgeX + tickDir * 6, y + half);
    ctx.stroke();

    ctx.fillStyle = '#b8ff9b';
    ctx.font = `500 ${font}px monospace`;
    ctx.fillText(unit, x, y - half - 12);
    ctx.save(); ctx.beginPath(); ctx.rect(x - w / 2, y - half + 1, w, half * 2 - 2); ctx.clip();
    for (let i = -4; i <= 4; i++) {
      const tick = Math.floor(value / step) * step + i * step;
      if (unit === 'KT' && tick < 0) continue;
      const ty = y - (tick - value) * pixels;
      ctx.beginPath(); ctx.moveTo(edgeX + tickDir * 6, ty); ctx.lineTo(edgeX, ty); ctx.stroke();
      ctx.fillText(String(tick), x + tickDir * 3, ty);
    }
    ctx.restore();

    const bx = x - w / 2 - 2, by = y - 14, bw = w + 4, bh = 28;
    // Punch the ticks out from under the readout so the box can stay translucent without ghosting.
    ctx.save(); ctx.shadowBlur = 0; ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'destination-out';
    ctx.fillRect(bx, by, bw, bh); ctx.restore();

    ctx.fillStyle = 'rgba(10,28,20,.28)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.lineWidth = HUD_VISUAL_STYLE.thinLineWidth;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.globalAlpha = HUD_VISUAL_STYLE.tapeReadoutAlpha;
    ctx.fillStyle = '#cbffb2'; ctx.font = `500 ${Math.max(14, 20 * scale)}px monospace`;
    ctx.fillText(String(Math.round(value)), x, y);
    ctx.restore();
  }
}
