import { Object3D } from 'three';
import { CameraSystem } from '../cameras/CameraSystem.js';
import { saveSimulatorPreferences } from '../config/simulatorPreferences.js';
import { bindText, getLanguage, inLanguage, onLanguageChange, t } from '../i18n/index.js';
import { canFightDogfight } from '../persona/SquadronDogfight.js';

const SPECTATOR_CAMERA_MODES = [
  [CameraSystem.MODES.CHASE, 'chase'],
  [CameraSystem.MODES.TOWER, 'tower'],
  [CameraSystem.MODES.HUD, 'hud'],
  [CameraSystem.MODES.DRONE, 'drone'],
  [CameraSystem.MODES.FLYBY, 'flyby'],
  [CameraSystem.MODES.DIRECTOR, 'director'],
];

function formationLabel(formations, faction, fallbackKey) {
  const match = (formations ?? []).find(formation => formation?.faction === faction);
  const raw = match?.id ?? match?.aircraftId;
  if (typeof raw !== 'string' || !raw.trim()) return t(fallbackKey);
  return raw.trim().replace(/[-_]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
}

/** Coordinates camera tracking and shared-dock controls for spectator scenarios. */
export class SquadronSpectator {
  constructor(sim, descriptor, { mountControlsPanel = true, onTakeControl = null, getViewpoints = () => [] } = {}) {
    this.sim = sim;
    this.descriptor = descriptor;
    this.anchor = new Object3D();
    this.getViewpoints = getViewpoints;
    this.onTakeControl = typeof onTakeControl === 'function' ? onTakeControl : null;
    this.controlsPanelMounted = Boolean(mountControlsPanel);
    this.externalFolded = false;
    this.followed = sim.missileCombat?.targets?.find(target => target.faction === 'friendly')
      ?? sim.missileCombat?.targets?.[0]
      ?? null;
    this.finished = false;
    this.cameraMode = null;
    this._snapshot = {
      friendlyCount: 0,
      hostileCount: 0,
      friendlySpotted: false,
      hostileSpotted: false,
      finished: false,
      friendlyCanFight: true,
      hostileCanFight: true,
      callsign: this.followed?.callsign ?? '',
    };
    this.status = null;
    this.followLabel = null;
    this.takeControlBtn = null;
    this.next = null;
    this.audioBtn = null;
    this.cameraSelect = null;
    this.radio = null;
    this.radioCalls = [];
    this.folded = false;
    this.card = null;

    this.panelDescriptor = {
      id: 'spectator-controls',
      essential: true,
      priority: 500,
      minWidth: () => (this.folded ? 44 : 240),
      title: () => this.descriptor?.title || t('spectator.title'),
      render: container => {
        const doc = container.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'spectator-panel';
        const unbinds = [];

        const header = doc.createElement('div');
        header.className = 'spectator-header';
        const fold = doc.createElement('button');
        fold.type = 'button';
        fold.className = 'btn spectator-fold-btn';
        const foldGlyph = doc.createElement('span');
        foldGlyph.className = 'fold-glyph';
        foldGlyph.setAttribute('aria-hidden', 'true');
        unbinds.push(bindText(fold, () => this.folded ? t('ui.unfold') : t('ui.fold'), 'aria-label'));
        unbinds.push(bindText(fold, () => this.folded ? t('ui.unfold') : t('ui.fold'), 'title'));
        unbinds.push(bindText(foldGlyph, () => this.folded ? '▴' : '▾'));
        fold.append(foldGlyph);
        header.append(fold);

        const details = doc.createElement('div');
        details.className = 'spectator-details';
        const status = doc.createElement('div');
        status.className = 'spectator-status';
        status.setAttribute('role', 'status');
        unbinds.push(bindText(status, () => this._formatStatus()));

        const followLabel = doc.createElement('div');
        followLabel.className = 'spectator-follow';
        unbinds.push(bindText(followLabel, () => this._formatFollow()));

        const pick = doc.createElement('select');
        pick.className = 'spectator-target-select';
        pick.addEventListener('change', () => {
          const targets = this.getFollowableTargets();
          this.setFollowed(targets[Number(pick.value)] ?? null);
        });
        unbinds.push(bindText(pick, () => {
          this._syncTargetList();
          return t('spectator.targetList');
        }, 'aria-label'));
        unbinds.push(bindText(pick, () => t('spectator.targetList'), 'title'));

        const cameraPick = doc.createElement('select');
        cameraPick.className = 'spectator-target-select';
        cameraPick.addEventListener('change', () => {
          const mode = Number(cameraPick.value);
          if (!Number.isFinite(mode)) return;
          this.setCameraMode(mode);
          this.sim.controls?.onSelectCamera?.(mode);
        });
        unbinds.push(bindText(cameraPick, () => t('spectator.cameraView'), 'aria-label'));
        unbinds.push(bindText(cameraPick, () => t('spectator.cameraView'), 'title'));
        for (const [mode, name] of SPECTATOR_CAMERA_MODES) {
          const option = doc.createElement('option');
          option.value = String(mode);
          bindText(option, () => t(`ui.camera.${name}`).replace(/ · [0-9]$/, ''));
          cameraPick.append(option);
        }

        const actions = doc.createElement('div');
        actions.className = 'spectator-actions';
        const button = (labelKey, action) => {
          const el = doc.createElement('button');
          el.type = 'button';
          el.className = 'btn';
          unbinds.push(bindText(el, () => t(labelKey)));
          el.addEventListener('click', action);
          actions.append(el);
          return el;
        };

        let takeControlBtn = null;
        if (this.onTakeControl) {
          takeControlBtn = button('spectator.action.takeControl', () => {
            if (this.canTakeControl()) this.onTakeControl(this.followed);
          });
          takeControlBtn.classList.add('is-primary');
          takeControlBtn.disabled = !this.canTakeControl();
        }
        const nextLabel = this.descriptor?.spectatorViews?.length ? 'spectator.action.nextView' : 'spectator.action.next';
        const nextBtn = button(nextLabel, () => this.cycleFollowed());
        const audioBtn = button('spectator.action.mute', () => this.toggleAudio());
        const updateAudioLabel = () => {
          const muted = Boolean(this.sim.audio?.isMuted);
          audioBtn.textContent = muted ? t('spectator.action.unmute') : t('spectator.action.mute');
          audioBtn.setAttribute('aria-pressed', String(muted));
        };
        unbinds.push(onLanguageChange(updateAudioLabel));
        updateAudioLabel();
        button('spectator.action.restart', () => this.sim.fly());
        button('spectator.action.lobby', () => this.sim.gameFlow.returnToLobby(false));

        const initialLiveCount = this.getFollowableTargets().length;
        nextBtn.disabled = initialLiveCount < 2;

        details.append(status, followLabel, pick, cameraPick, actions);
        root.append(header, details);
        container.append(root);
        this.status = status;
        this.followLabel = followLabel;
        this.targetSelect = pick;
        this.cameraSelect = cameraPick;
        this._targetKey = null;
        this._syncTargetList();
        this._syncCameraSelect();
        this.takeControlBtn = takeControlBtn;
        this.next = nextBtn;
        this.audioBtn = audioBtn;
        this._updateAudioLabel = updateAudioLabel;
        this.fold = fold;
        this.foldGlyph = foldGlyph;
        this.details = details;
        this._syncFolded();
        fold.addEventListener('click', () => this.setFolded(!this.folded));

        return () => {
          for (const unbind of unbinds) unbind();
          this.status = null;
          this.followLabel = null;
          this.targetSelect = null;
          this.cameraSelect = null;
          this.takeControlBtn = null;
          this.next = null;
          this.audioBtn = null;
          this._updateAudioLabel = null;
          this.fold = null;
          this.foldGlyph = null;
          this.details = null;
          this.card?.classList?.remove?.('spectator-foldable', 'is-folded');
          this.card = null;
          root.remove();
        };
      },
      onCard: card => {
        this.card = card;
        card.classList.add('spectator-foldable');
        this._syncFolded();
      },
    };

    this.radioPanelDescriptor = {
      id: 'spectator-radio',
      overlap: true,
      priority: 400,
      preferredPosition: 'bottom-center',
      render: container => {
        const doc = container.ownerDocument;
        const radio = doc.createElement('div');
        radio.className = 'spectator-radio';
        radio.setAttribute('role', 'log');
        radio.setAttribute('aria-live', 'polite');
        radio.hidden = true;
        const unbinds = [0, 1].map(index => {
          const line = doc.createElement('div');
          line.hidden = true;
          radio.append(line);
          return bindText(line, () => this._formatCall(index));
        });
        container.append(radio);
        this.radio = radio;
        this._syncFolded();
        return () => {
          for (const unbind of unbinds) unbind();
          this.radio = null;
        };
      },
    };

    const initialPanels = this.controlsPanelMounted
      ? [this.panelDescriptor, this.radioPanelDescriptor]
      : [this.radioPanelDescriptor];
    this.sim.flightUi?.setPanels('spectator', initialPanels);
    globalThis.document?.body?.classList?.add('squadron-spectating');
    this.sim.flightUi?.layout?.();
  }

  canTakeControl(target = this.followed) {
    return Boolean(target?.alive && !target.viewOnly && this.onTakeControl
      && this.sim.canTakeControlOfAircraft?.(target.aircraftId) !== false);
  }

  getFollowableTargets(combat = this.sim.missileCombat) {
    const keepRaidAircraft = Boolean(combat?.raid?.rules?.approachTurns);
    return [...(combat?.targets?.filter(target => target.alive || keepRaidAircraft) ?? []), ...this.getViewpoints()];
  }

  _targetLabel(target, index) {
    const name = target.callsign || target.aircraftId || `#${index + 1}`;
    if (target.faction === 'friendly' || target.faction === 'hostile') {
      const side = t(target.faction === 'hostile' ? 'spectator.side.hostile' : 'spectator.side.friendly');
      return `${name} (${side})`;
    }
    return name;
  }

  /** Rebuild the follow list when followable targets or locale change and keep selection in sync. */
  _syncTargetList(targets = this.getFollowableTargets()) {
    const select = this.targetSelect;
    if (!select) return;
    const key = `${getLanguage()}|${targets.map((target, index) => this._targetLabel(target, index)).join('|')}`;
    if (key !== this._targetKey) {
      this._targetKey = key;
      while (select.children.length > 0) select.children[0].remove();
      for (let index = 0; index < targets.length; index++) {
        const option = select.ownerDocument.createElement('option');
        option.value = String(index);
        option.textContent = this._targetLabel(targets[index], index);
        select.append(option);
      }
    }
    const index = targets.indexOf(this.followed);
    select.value = index >= 0 ? String(index) : '';
    select.disabled = targets.length < 2;
  }

  setFollowed(target) {
    const targets = this.getFollowableTargets();
    if (target && !targets.includes(target)) return this.followed;
    this.followed = target ?? null;
    this._snapshot.callsign = this.followed?.callsign ?? '';
    this.cameraMode = null;
    this._syncText();
    this._syncTargetList(targets);
    this._syncCameraSelect();
    if (this.takeControlBtn) this.takeControlBtn.disabled = !this.canTakeControl();
    return this.followed;
  }

  cycleFollowed() {
    const live = this.getFollowableTargets();
    if (live.length === 0) {
      this.followed = null;
    } else {
      this.followed = live[(live.indexOf(this.followed) + 1) % live.length] ?? live[0];
    }
    this._snapshot.callsign = this.followed?.callsign ?? '';
    this.cameraMode = null;
    this._syncText();
    this._syncTargetList(live);
    this._syncCameraSelect();
    if (this.takeControlBtn) this.takeControlBtn.disabled = !this.canTakeControl();
    return this.followed;
  }

  setCameraMode(mode) {
    if (!SPECTATOR_CAMERA_MODES.some(([candidate]) => candidate === mode)) return null;
    this.cameraMode = mode;
    this._syncCameraSelect();
    return mode;
  }

  toggleAudio() {
    const audio = this.sim.audio;
    if (!audio?.setMuted) return null;
    const muted = !audio.isMuted;
    audio.setMuted(muted);
    saveSimulatorPreferences({ audioMuted: muted });
    if (!muted) {
      audio.init();
      audio.ensureContextRunning?.();
    }
    this._updateAudioLabel?.();
    return muted;
  }

  _syncCameraSelect() {
    const select = this.cameraSelect;
    if (!select) return;
    const mode = this.cameraMode ?? (this.followed?.fixedView
      ? CameraSystem.MODES.TOWER : CameraSystem.MODES.CHASE);
    select.value = String(mode);
  }

  setRadioFolded(folded) {
    const next = Boolean(folded);
    if (this.externalFolded === next) return;
    const wasHidden = this.radio?.hidden;
    this.externalFolded = next;
    this._syncFolded();
    if (this.radio && wasHidden !== this.radio.hidden) {
      this.sim.flightUi?.requestLayout?.();
    }
  }

  enableDefaultControlsPanel() {
    if (this.controlsPanelMounted) return;
    this.controlsPanelMounted = true;
    this.folded = this.externalFolded;
    this.sim.flightUi?.setPanels('spectator', [this.panelDescriptor, this.radioPanelDescriptor]);
    this.sim.flightUi?.layout?.();
  }

  getObservation(locale = getLanguage()) {
    const live = this.getFollowableTargets();
    const {
      friendlyCount,
      hostileCount,
      friendlySpotted,
      hostileSpotted,
      finished,
      friendlyCanFight,
      hostileCanFight,
    } = this._snapshot;
    return inLanguage(locale, () => ({
      locale,
      scenarioTitle: this.descriptor?.title || t('spectator.title'),
      friendlyLabel: formationLabel(this.descriptor?.formations, 'friendly', 'spectator.side.friendly'),
      hostileLabel: formationLabel(this.descriptor?.formations, 'hostile', 'spectator.side.hostile'),
      friendlyCount,
      hostileCount,
      friendlySpotted,
      hostileSpotted,
      friendlyCanFight,
      hostileCanFight,
      finished,
      liveCount: live.length,
      followed: this.followed ? {
        callsign: this.followed.callsign ?? '',
        faction: this.followed.faction ?? 'friendly',
        aircraftId: this.followed.aircraftId ?? '',
        alive: Boolean(this.followed.alive),
        canTakeControl: this.canTakeControl(this.followed),
      } : null,
      radioCount: this.radioCalls.length,
    }));
  }

  _syncFolded() {
    if (this.card) {
      if (this.folded) this.card.classList.add('is-folded');
      else this.card.classList.remove('is-folded');
    }
    if (this.fold) {
      this.fold.setAttribute('aria-expanded', String(!this.folded));
      if (this.folded) this.fold.classList.add('is-folded');
      else this.fold.classList.remove('is-folded');
      this._refreshFoldText();
    }
    if (this.details) this.details.hidden = this.folded;
    const radioFolded = this.controlsPanelMounted ? this.folded : this.externalFolded;
    if (this.radio) this.radio.hidden = radioFolded || this.radioCalls.length === 0;
  }

  setFolded(folded) {
    this.folded = Boolean(folded);
    this._refreshFoldText();
    this._syncFolded();
    if (this.sim.flightUi?.requestLayout) this.sim.flightUi.requestLayout();
    else this.sim.flightUi?.layout?.();
  }

  _refreshFoldText() {
    if (!this.fold) return;
    const label = this.folded ? t('ui.unfold') : t('ui.fold');
    this.fold.setAttribute('aria-label', label);
    this.fold.setAttribute('title', label);
    if (this.foldGlyph) this.foldGlyph.textContent = this.folded ? '▴' : '▾';
  }

  _formatStatus() {
    const friendly = formationLabel(this.descriptor?.formations, 'friendly', 'spectator.side.friendly');
    const hostile = formationLabel(this.descriptor?.formations, 'hostile', 'spectator.side.hostile');
    const {
      friendlyCount,
      hostileCount,
      friendlySpotted,
      hostileSpotted,
      finished,
      friendlyCanFight,
      hostileCanFight,
    } = this._snapshot;
    if (this.sim.missileCombat?.raid) return this.sim.missileCombat.raid.report();
    if (finished) {
      if (friendlyCount && hostileCount) {
        if (friendlyCanFight || hostileCanFight) {
          return t('spectator.result.withdrawn', { side: friendlyCanFight ? hostile : friendly });
        }
        return t('spectator.result.bothWithdrawn');
      }
      if (friendlyCount) return t('spectator.result.sideAirborne', { side: friendly });
      if (hostileCount) return t('spectator.result.sideAirborne', { side: hostile });
      return t('spectator.result.noneAirborne');
    }
    return t('spectator.status', {
      friendly,
      friendlyCount,
      friendlyContact: t(friendlySpotted ? 'spectator.contact.spotted' : 'spectator.contact.searching'),
      hostile,
      hostileCount,
      hostileContact: t(hostileSpotted ? 'spectator.contact.spotted' : 'spectator.contact.searching'),
    });
  }

  _formatFollow() {
    return this._snapshot.callsign ? t('spectator.following', { callsign: this._snapshot.callsign }) : '';
  }

  _syncText() {
    if (this.status) {
      const status = this._formatStatus();
      if (this.status.textContent !== status) this.status.textContent = status;
    }
    if (this.followLabel) {
      const label = this._formatFollow();
      if (this.followLabel.textContent !== label) this.followLabel.textContent = label;
    }
  }

  _formatCall(index) {
    const call = this.radioCalls[index];
    return call ? t('spectator.radio.contact', call) : '';
  }

  _syncRadio(calls) {
    if (!this.radio || (this.radioCalls.at(-2) === calls.at(-2) && this.radioCalls.at(-1) === calls.at(-1))) return;
    const wasHidden = this.radio.hidden;
    this.radioCalls = calls.slice(-2);
    Array.from(this.radio.children).forEach((line, index) => {
      line.hidden = !this.radioCalls[index];
      line.textContent = this._formatCall(index);
    });
    this._syncFolded();
    if (wasHidden !== this.radio.hidden) {
      this.sim.flightUi?.requestLayout?.();
    }
  }

  refresh(combat) {
    const live = combat.targets.filter(target => target.alive);
    const friendlyCount = live.filter(target => target.faction === 'friendly').length;
    const hostileCount = live.length - friendlyCount;
    const friendlyCanFight = live.some(target => target.faction === 'friendly' && canFightDogfight(target));
    const hostileCanFight = live.some(target => target.faction === 'hostile' && canFightDogfight(target));
    const roundsInFlight = combat.targets.some(target => target.dogfightCannon?.bullets?.length);
    this.finished ||= combat.raid ? combat.raid.status !== 'active' : !roundsInFlight && (!friendlyCanFight || !hostileCanFight);

    const followable = this.getFollowableTargets(combat);
    if (!followable.includes(this.followed)) this.followed = followable[0] ?? null;
    if (this.followed) {
      this.anchor.position.copy(this.followed.position);
      this.anchor.quaternion.copy(this.followed.quaternion);
      this.anchor.updateMatrixWorld();
    }

    this._snapshot = {
      friendlyCount,
      hostileCount,
      friendlySpotted: combat.dogfightSightings.has('friendly'),
      hostileSpotted: combat.dogfightSightings.has('hostile'),
      finished: this.finished,
      friendlyCanFight,
      hostileCanFight,
      callsign: this.followed?.callsign ?? '',
    };
    this._syncText();
    this._syncRadio(combat.dogfightRadio ?? []);
    this._syncTargetList(followable);
    if (this.takeControlBtn) this.takeControlBtn.disabled = !this.canTakeControl();
    if (this.next) this.next.disabled = followable.length < 2;
    return this.anchor;
  }

  dispose() {
    this.sim.flightUi?.setPanels('spectator');
    globalThis.document?.body?.classList?.remove('squadron-spectating');
  }
}
