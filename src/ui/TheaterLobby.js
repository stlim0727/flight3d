import { DEFAULT_EXCLUSIVE_PACKS } from '../addons/packRegistry.js';
import { catalogGitInfo } from '../addons/catalogGitInfo.js';
import { describeCommitAge } from './BuildInfo.js';

const GIT_LABELS = {
  repository: 'Add-on repository',
  catalogRef: 'Package branch',
  catalogGit: 'Package commit',
};

/**
 * Format a scenario objective into concise, accurate copy that mirrors
 * `AddonScenarioRunner`'s actual evaluation rule.
 */
export function describeScenarioObjective(objective, index = 0) {
  if (!objective || typeof objective !== 'object') return '';
  const step = index + 1;
  switch (objective.type) {
    case 'destroy-group':
      return `${step}. Destroy hostile formation (${objective.groupId ?? 'hostiles'})`;
    case 'defend-vessel':
      return `${step}. Defend the carrier through the raid (${objective.integrity} hull points)`;
    case 'survive':
      return `${step}. Maintain air superiority for ${Math.round(objective.durationSec ?? 60)}s`;
    case 'reach-waypoint':
      return `${step}. Reach waypoint at ${Math.round(objective.altitudeM ?? 0)} m`;
    case 'maintain-altitude-band':
      return `${step}. Hold altitude band for ${Math.round(objective.durationSec ?? 5)}s`;
    case 'land-at':
      return `${step}. Land at ${objective.airportId ?? 'target airfield'}`;
    case 'land-on-vessel':
      return `${step}. Trap on ${objective.vesselId ?? 'carrier deck'}`;
    case 'photograph-landmark':
      return `${step}. Recon landmark (${objective.landmarkId ?? 'target'})`;
    default:
      return `${step}. ${objective.id ?? objective.type ?? 'Objective'}`;
  }
}

export function formatAircraftArmament(descriptor) {
  const guns = descriptor?.weapons?.guns ?? descriptor?.config?.weapons?.guns ?? [];
  if (!Array.isArray(guns) || guns.length === 0) return 'Unarmed';
  return guns.map(gun => {
    const barrels = Array.isArray(gun.muzzleOffsets) && gun.muzzleOffsets.length > 0
      ? gun.muzzleOffsets.length
      : 1;
    const caliber = Number.isFinite(gun.caliberMm) ? `${gun.caliberMm}mm` : 'gun';
    const rounds = Number.isFinite(gun.capacity) ? ` · ${gun.capacity} rds` : '';
    return `${barrels}× ${caliber}${rounds}`;
  }).join(', ');
}

/**
 * Manages the Base lobby pack switcher strip and the Exclusive Pack theater
 * lobby panel without duplicating DOM listeners across repeated mode switches.
 */
export class TheaterLobbyView {
  constructor({
    switcherRoot = null,
    theaterRoot = null,
    body = typeof document !== 'undefined' ? document.body : null,
    registeredPacks = DEFAULT_EXCLUSIVE_PACKS,
    getModeState = () => ({ mode: 'base', activeState: null, loading: null, lastError: null }),
    getSelectedScenarioId = () => null,
    getSelectedAircraftId = () => null,
    onActivatePack = () => {},
    onReturnToBase = () => {},
    onSelectScenario = () => {},
    onSelectAircraft = () => {},
    onLaunchSortie = () => {},
    onRetry = null,
  } = {}) {
    this.switcherRoot = switcherRoot;
    this.theaterRoot = theaterRoot;
    this.body = body;
    this.registeredPacks = registeredPacks;
    this.getModeState = getModeState;
    this.getSelectedScenarioId = getSelectedScenarioId;
    this.getSelectedAircraftId = getSelectedAircraftId;
    this.onActivatePack = onActivatePack;
    this.onReturnToBase = onReturnToBase;
    this.onSelectScenario = onSelectScenario;
    this.onSelectAircraft = onSelectAircraft;
    this.onLaunchSortie = onLaunchSortie;
    this.onRetry = onRetry;
    this._lastAttemptedTarget = null;
    this._mounted = false;
    this._boundSwitcherClick = event => this._handleSwitcherClick(event);
    this._boundTheaterClick = event => this._handleTheaterClick(event);
  }

  mount() {
    if (this._mounted) return;
    this._mounted = true;
    this.switcherRoot?.addEventListener('click', this._boundSwitcherClick);
    this.theaterRoot?.addEventListener('click', this._boundTheaterClick);
    this.render();
  }

  dispose() {
    if (!this._mounted) return;
    this._mounted = false;
    this.switcherRoot?.removeEventListener('click', this._boundSwitcherClick);
    this.theaterRoot?.removeEventListener('click', this._boundTheaterClick);
  }

  _handleSwitcherClick(event) {
    const btn = event.target?.closest?.('[data-pack-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.packAction;
    if (action === 'activate') {
      const target = btn.dataset.packTarget;
      if (target) {
        this._lastAttemptedTarget = target;
        this.onActivatePack(target);
      }
    } else if (action === 'base') {
      this._lastAttemptedTarget = null;
      this.onReturnToBase();
    } else if (action === 'retry') {
      if (this.onRetry) this.onRetry(this._lastAttemptedTarget);
      else if (this._lastAttemptedTarget) this.onActivatePack(this._lastAttemptedTarget);
    }
  }

  _handleTheaterClick(event) {
    const btn = event.target?.closest?.('[data-theater-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.theaterAction;
    if (action === 'return-base') {
      this._lastAttemptedTarget = null;
      this.onReturnToBase();
    } else if (action === 'select-scenario') {
      const packId = btn.dataset.scenarioPackId;
      if (packId) this.onSelectScenario(packId);
    } else if (action === 'select-aircraft') {
      const aircraftId = btn.dataset.aircraftId;
      if (aircraftId) this.onSelectAircraft(aircraftId);
    } else if (action === 'launch') {
      this.onLaunchSortie();
    } else if (action === 'retry') {
      if (this.onRetry) this.onRetry(this._lastAttemptedTarget);
      else if (this._lastAttemptedTarget) this.onActivatePack(this._lastAttemptedTarget);
    }
  }

  render() {
    const state = this.getModeState() ?? {};
    const activePack = state.activeState?.mode === 'exclusive' ? state.activeState : null;
    const isTheater = Boolean(activePack);
    const isLoading = Boolean(state.loading);
    const errorText = state.lastError ?? null;

    if (this.body) {
      this.body.dataset.lobbyMode = isTheater ? 'theater' : 'base';
      if (activePack?.pack?.lobby?.theme) {
        this.body.dataset.packTheme = activePack.pack.lobby.theme;
      } else {
        delete this.body.dataset.packTheme;
      }
    }

    this._renderSwitcher({ activePack, isLoading, loadingLabel: state.loading?.label ?? '', errorText });
    this._renderTheater({ activePack, isLoading, errorText });
  }

  _renderSwitcher({ activePack, isLoading, loadingLabel, errorText }) {
    if (!this.switcherRoot) return;
    this.switcherRoot.hidden = Boolean(activePack);
    if (activePack) return;

    const cards = (this.registeredPacks ?? []).map(pack => {
      const target = pack.alias || pack.catalogUrl;
      const busy = isLoading && (loadingLabel === target || loadingLabel === pack.catalogUrl || loadingLabel === pack.title);
      return `
        <div class="pack-switcher-card" data-pack-id="${pack.id}">
          <div class="pack-switcher-meta">
            <strong class="pack-switcher-title">${escapeHtml(pack.title)}</strong>
            ${pack.subtitle ? `<span class="pack-switcher-subtitle">${escapeHtml(pack.subtitle)}</span>` : ''}
          </div>
          <button type="button" class="btn pack-switcher-btn" data-pack-action="activate" data-pack-target="${escapeAttr(target)}" ${isLoading ? 'disabled' : ''}>
            ${busy ? 'Loading…' : 'Enter Pack'}
          </button>
        </div>`;
    }).join('');

    const errorHtml = errorText ? `
      <div class="pack-switcher-error" role="alert">
        <span>${escapeHtml(errorText)}</span>
        ${this._lastAttemptedTarget ? '<button type="button" class="btn pack-retry-btn" data-pack-action="retry">Retry</button>' : ''}
      </div>` : '';

    this.switcherRoot.innerHTML = `
      <div class="pack-switcher-header">
        <span class="lobby-label">Exclusive Packs</span>
        <span class="pack-mode-badge">Base ON</span>
      </div>
      <div class="pack-switcher-list">${cards}</div>
      ${errorHtml}
    `;
  }

  _renderTheater({ activePack, isLoading, errorText }) {
    if (!this.theaterRoot) return;
    const scenarioSelected = globalThis.document?.getElementById?.('lobby-tab-scenario')?.getAttribute?.('aria-selected') !== 'false';
    this.theaterRoot.hidden = !activePack || !scenarioSelected;
    if (!activePack) {
      this.theaterRoot.replaceChildren();
      return;
    }

    const pack = activePack.pack;
    const scenarios = activePack.scenarios ?? [];
    const selectedScenarioPackId = this.getSelectedScenarioId() ?? activePack.defaultScenario?.packId ?? scenarios[0]?.packId ?? null;
    const selectedScenario = scenarios.find(item => item.packId === selectedScenarioPackId)
      ?? activePack.defaultScenario
      ?? scenarios[0]
      ?? null;

    const playableAircrafts = activePack.playableAircrafts ?? [activePack.defaultAircraft].filter(Boolean);
    const selectedAircraftId = this.getSelectedAircraftId() ?? activePack.defaultAircraft?.id ?? playableAircrafts[0]?.id ?? null;

    const vesselMap = new Map((activePack.vessels ?? []).map(v => [v.id, v]));
    const vesselListHtml = (selectedScenario?.vessels ?? []).map(placement => {
      const desc = vesselMap.get(placement.vesselId);
      const name = desc?.name ?? placement.vesselId;
      const factionTag = placement.faction === 'friendly' ? 'USN / Allied' : placement.faction === 'hostile' ? 'Hostile' : 'Vessel';
      return `<li class="theater-vessel-item" data-faction="${escapeAttr(placement.faction ?? 'neutral')}"><span>${escapeHtml(factionTag)}</span><strong>${escapeHtml(name)}</strong></li>`;
    }).join('');

    const objectivesHtml = (selectedScenario?.spectator ? [] : selectedScenario?.objectives ?? [])
      .map((obj, idx) => `<li>${escapeHtml(describeScenarioObjective(obj, idx))}</li>`)
      .join('');

    const briefingText = selectedScenario?.briefing
      ?? selectedScenario?.description
      ?? selectedScenario?.events?.find(ev => ev.action === 'set-briefing' && ev.text)?.text
      ?? pack.description
      ?? '';

    const scenarioButtonsHtml = scenarios.map(scenario => {
      const active = scenario.packId === selectedScenario?.packId;
      return `
        <button type="button" class="btn theater-scenario-btn${active ? ' active' : ''}"
          data-theater-action="select-scenario"
          data-scenario-pack-id="${escapeAttr(scenario.packId)}"
          aria-pressed="${String(active)}">
          <strong>${escapeHtml(scenario.title ?? scenario.id)}</strong>
          <small>${escapeHtml(scenario.spectator ? 'spectator demo' : scenario.kind ?? 'sortie')} · ${Math.round(scenario.start?.altitudeM ?? 0)} m airborne</small>
        </button>`;
    }).join('');

    const aircraftButtonsHtml = playableAircrafts.map(descriptor => {
      const active = descriptor.id === selectedAircraftId;
      const faction = descriptor.faction ? `${descriptor.faction} · ` : '';
      const displayName = descriptor.spec?.name ?? descriptor.title ?? descriptor.id;
      return `
        <button type="button" class="btn theater-aircraft-btn${active ? ' active' : ''}"
          data-theater-action="select-aircraft"
          data-aircraft-id="${escapeAttr(descriptor.id)}"
          aria-pressed="${String(active)}">
          <strong>${escapeHtml(faction + displayName)}</strong>
          <small>${escapeHtml(formatAircraftArmament(descriptor))}</small>
        </button>`;
    }).join('');

    const errorHtml = errorText ? `
      <div class="pack-switcher-error" role="alert">
        <span>${escapeHtml(errorText)}</span>
        <button type="button" class="btn pack-retry-btn" data-theater-action="retry">Retry</button>
      </div>` : '';

    const git = catalogGitInfo(activePack.catalog, activePack.liveGitHead);
    const repositoryLabel = git?.repository ? `${GIT_LABELS.repository}: ${git.repository}` : '';
    const commitParts = [git?.ref, git?.commitDate ? describeCommitAge(git.commitDate) : null].filter(Boolean);
    const commitLabel = git?.revision ? `${GIT_LABELS.catalogGit}: ${git.href
      ? `<a href="${escapeAttr(git.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(git.revision)}</a>`
      : escapeHtml(git.revision)}${commitParts.length ? ` · ${escapeHtml(commitParts.join(' · '))}` : ''}` : '';
    const gitHtml = (repositoryLabel || commitLabel) ? `
      <p class="theater-git-info" data-theater-git>
        ${repositoryLabel ? `<span>${escapeHtml(repositoryLabel)}</span>` : ''}
        ${commitLabel ? `<span>${commitLabel}</span>` : ''}
      </p>` : '';

    this.theaterRoot.innerHTML = `
      <div class="theater-header">
        <div class="theater-heading">
          <span class="theater-era-badge">EXCLUSIVE PACK</span>
          <h2 class="theater-title">${escapeHtml(pack.title)}</h2>
          ${pack.subtitle ? `<p class="theater-subtitle">${escapeHtml(pack.subtitle)}</p>` : ''}
        </div>
        <button id="btn-pack-return-base" type="button" class="btn theater-return-base" data-theater-action="return-base" ${isLoading ? 'disabled' : ''}>
          ${isLoading ? 'Switching…' : '← Base Flight3d'}
        </button>
      </div>
      ${errorHtml}
      ${pack.description ? `<p class="theater-pack-note">${escapeHtml(pack.description)}</p>` : ''}
      ${gitHtml}
      <div class="theater-section">
        <span class="lobby-label">Sortie Scenario</span>
        <div class="theater-scenario-list">${scenarioButtonsHtml}</div>
        ${selectedScenario ? `
          <div class="theater-briefing-card">
            ${briefingText ? `<p class="theater-briefing-text">${escapeHtml(briefingText)}</p>` : ''}
            ${objectivesHtml ? `<div class="theater-objectives"><span class="lobby-label">Objectives</span><ol>${objectivesHtml}</ol></div>` : ''}
            ${vesselListHtml ? `<div class="theater-vessels"><span class="lobby-label">Task Forces</span><ul>${vesselListHtml}</ul></div>` : ''}
          </div>` : ''}
      </div>
      ${selectedScenario?.spectator
        ? `<button type="button" class="btn" data-theater-action="launch" ${isLoading ? 'disabled' : ''}>Watch demo</button>`
        : `<div class="theater-section">
        <span class="lobby-label">Playable Aircraft</span>
        <div class="theater-aircraft-list">${aircraftButtonsHtml}</div>
      </div>`}
    `;
  }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeAttr(text) {
  return escapeHtml(text).replaceAll("'", '&#39;');
}
