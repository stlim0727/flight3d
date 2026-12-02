import { Object3D } from 'three';

const TIME_LIMIT_SEC = 180;

export class SquadronSpectator {
  constructor(sim, descriptor) {
    this.anchor = new Object3D();
    this.followed = sim.missileCombat.targets.find(target => target.faction === 'friendly') ?? null;
    this.finished = false;
    this.panel = document.createElement('section');
    this.panel.className = 'squadron-spectator';
    this.panel.setAttribute('aria-label', descriptor.title);
    this.status = document.createElement('div');
    this.status.setAttribute('role', 'status');
    this.followLabel = document.createElement('div');
    const actions = document.createElement('div');
    actions.className = 'squadron-spectator-actions';
    const button = (label, action) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'btn';
      el.textContent = label;
      el.addEventListener('click', action);
      actions.append(el);
      return el;
    };
    this.next = button('Next aircraft', () => {
      const live = sim.missileCombat.targets.filter(target => target.alive);
      this.followed = live[(live.indexOf(this.followed) + 1) % live.length] ?? null;
    });
    button('Restart', () => sim.fly());
    button('Return to lobby', () => sim.gameFlow.returnToLobby(false));
    this.panel.append(this.status, this.followLabel, actions);
    document.body.append(this.panel);
    document.body.classList.add('squadron-spectating');
  }

  refresh(combat) {
    const live = combat.targets.filter(target => target.alive);
    const hellcats = live.filter(target => target.faction === 'friendly').length;
    const zeros = live.length - hellcats;
    const timedOut = combat.elapsed >= TIME_LIMIT_SEC;
    this.finished = !hellcats || !zeros || timedOut;
    const result = hellcats && zeros ? 'Time limit reached'
      : hellcats ? 'Hellcats remain airborne'
        : zeros ? 'Zeros remain airborne' : 'Both squadrons lost';
    const hellcatContact = combat.dogfightSightings.has('friendly') ? 'spotted' : 'searching';
    const zeroContact = combat.dogfightSightings.has('hostile') ? 'spotted' : 'searching';
    const status = this.finished ? result : `F6F ${hellcats} · ${hellcatContact}  |  A6M2 ${zeros} · ${zeroContact}`;
    if (this.status.textContent !== status) this.status.textContent = status;

    if (!this.followed?.alive && live.length) [this.followed] = live;
    if (this.followed) {
      this.anchor.position.copy(this.followed.position);
      this.anchor.quaternion.copy(this.followed.quaternion);
      this.anchor.updateMatrixWorld();
    }
    const label = this.followed ? `Following ${this.followed.callsign}` : '';
    if (this.followLabel.textContent !== label) this.followLabel.textContent = label;
    this.next.disabled = live.length < 2;
    return this.anchor;
  }

  dispose() {
    this.panel.remove();
    document.body.classList.remove('squadron-spectating');
  }
}
