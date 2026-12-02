import { Object3D } from 'three';
import { bindText, t } from '../i18n/index.js';
import { canFightDogfight } from '../persona/SquadronDogfight.js';

function formationLabel(formations, faction, fallbackKey) {
  const match = (formations ?? []).find(formation => formation?.faction === faction);
  const raw = match?.id ?? match?.aircraftId;
  if (typeof raw !== 'string' || !raw.trim()) return t(fallbackKey);
  return raw.trim().replace(/[-_]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
}

/** Coordinates camera tracking and shared-dock controls for spectator scenarios. */
export class SquadronSpectator {
  constructor(sim, descriptor) {
    this.sim = sim;
    this.descriptor = descriptor;
    this.anchor = new Object3D();
    this.followed = sim.missileCombat?.targets?.find(target => target.faction === 'friendly')
      ?? sim.missileCombat?.targets?.[0]
      ?? null;
    this.finished = false;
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
    this.next = null;

    this.panelDescriptor = {
      id: 'spectator-controls',
      essential: true,
      priority: 100,
      minWidth: 300,
      title: () => this.descriptor?.title || t('spectator.title'),
      render: container => {
        const doc = container.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'spectator-panel';
        const unbinds = [];

        const status = doc.createElement('div');
        status.className = 'spectator-status';
        status.setAttribute('role', 'status');
        unbinds.push(bindText(status, () => this._formatStatus()));

        const followLabel = doc.createElement('div');
        followLabel.className = 'spectator-follow';
        unbinds.push(bindText(followLabel, () => this._formatFollow()));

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

        const nextBtn = button('spectator.action.next', () => {
          const live = this.sim.missileCombat?.targets?.filter(target => target.alive) ?? [];
          this.followed = live[(live.indexOf(this.followed) + 1) % live.length] ?? null;
          this._snapshot.callsign = this.followed?.callsign ?? '';
          this._syncText();
        });
        button('spectator.action.restart', () => this.sim.fly());
        button('spectator.action.lobby', () => this.sim.gameFlow.returnToLobby(false));

        const initialLiveCount = this.sim.missileCombat?.targets?.filter(target => target.alive).length ?? 0;
        nextBtn.disabled = initialLiveCount < 2;

        root.append(status, followLabel, actions);
        container.append(root);
        this.status = status;
        this.followLabel = followLabel;
        this.next = nextBtn;

        return () => {
          for (const unbind of unbinds) unbind();
          this.status = null;
          this.followLabel = null;
          this.next = null;
          root.remove();
        };
      },
    };

    this.sim.flightUi?.setPanels('spectator', [this.panelDescriptor]);
    globalThis.document?.body?.classList?.add('squadron-spectating');
    this.sim.flightUi?.layout?.();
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

  refresh(combat) {
    const live = combat.targets.filter(target => target.alive);
    const friendlyCount = live.filter(target => target.faction === 'friendly').length;
    const hostileCount = live.length - friendlyCount;
    const friendlyCanFight = live.some(target => target.faction === 'friendly' && canFightDogfight(target));
    const hostileCanFight = live.some(target => target.faction === 'hostile' && canFightDogfight(target));
    const roundsInFlight = combat.targets.some(target => target.dogfightCannon?.bullets?.length);
    this.finished ||= !roundsInFlight && (!friendlyCanFight || !hostileCanFight);

    if (!this.followed?.alive) this.followed = live[0] ?? null;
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
    if (this.next) this.next.disabled = live.length < 2;
    return this.anchor;
  }

  dispose() {
    this.sim.flightUi?.setPanels('spectator');
    globalThis.document?.body?.classList?.remove('squadron-spectating');
  }
}
