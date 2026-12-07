import { bindText, t } from '../i18n/index.js';
import { FLIGHT_UI_PREFERRED_POSITIONS } from '../addons/addonContract.js';

const renderer = value => (typeof value === 'function' ? value : () => value ?? '');

function missionFlightUi(elements) {
  return elements.sim?.flightUi ?? elements.flightUi ?? null;
}

function badgeTextElement(elements) {
  return elements.badgeTextEl ?? elements.badgeEl?.querySelector?.('.demo-badge-text') ?? null;
}

function syncPrimaryAction(elements, action) {
  elements.missionDialogueAction = typeof action?.onInvoke === 'function' ? action.onInvoke : null;
  elements.missionDialogueActionEnabled = typeof action?.enabled === 'function' ? action.enabled : () => true;
  const button = elements.skipBtn;
  if (!button) return;
  const actions = elements.bannerEl?.querySelector?.('.demo-actions');
  const placeInBanner = Boolean(action?.banner && elements.missionDialogueAction && actions);
  if (placeInBanner && button.parentNode !== actions) {
    elements.missionDialogueActionParent = button.parentNode;
    actions.append(button);
  } else if (!placeInBanner && elements.missionDialogueActionParent) {
    elements.missionDialogueActionParent.append(button);
    elements.missionDialogueActionParent = null;
  }
  if (button.style) button.style.display = elements.missionDialogueAction ? '' : 'none';
  button.disabled = !elements.missionDialogueActionEnabled();
  if (action?.labelKey) bindText(button, () => t(action.labelKey));
  if (action?.titleKey && typeof button.setAttribute === 'function') bindText(button, () => t(action.titleKey), 'title');
}

export function refreshMissionDialogueAction(elements) {
  if (elements.skipBtn && elements.missionDialogueActionEnabled) {
    elements.skipBtn.disabled = !elements.missionDialogueActionEnabled();
  }
}

export function isMissionDialogue(elements) {
  return elements.missionDialogueMode === 'mission';
}

export function setMissionDialogueMode(elements, mode = 'demo', {
  badgeKey = 'mission.dialogue.badge',
  primaryAction,
  preservePrimaryAction = false,
} = {}) {
  const mission = mode === 'mission';
  elements.missionDialogueMode = mission ? 'mission' : 'demo';

  const classList = elements.bannerEl?.classList;
  if (classList?.toggle) classList.toggle('mission-dialogue', mission);
  else if (mission) classList?.add?.('mission-dialogue');
  else classList?.remove?.('mission-dialogue');

  if (!preservePrimaryAction) {
    syncPrimaryAction(elements, primaryAction ?? (!mission ? {
      labelKey: 'take.control.esc',
      titleKey: 'switch.to.manual.control.esc',
      onInvoke: () => elements.requestManualControl?.(),
    } : null));
  }

  const badge = badgeTextElement(elements);
  if (badge) bindText(badge, () => t(mission ? badgeKey : 'mission.dialogue.demoBadge'));
}

export function updateMissionDialogue(elements, { title, description } = {}) {
  const renderTitle = renderer(title);
  const renderDescription = renderer(description);

  if (elements.titleEl) bindText(elements.titleEl, renderTitle);
  if (elements.descEl) bindText(elements.descEl, renderDescription);
  if (elements.pillTextEl) {
    bindText(elements.pillTextEl, () => {
      if (isMissionDialogue(elements)) return t('mission.dialogue.open');
      const match = String(renderTitle()).match(/\[(\d+\/\d+)\]/);
      return match ? t('auto.demo.value.open.guide', { value: match[1] }) : t('auto.demo.open.guide');
    });
  }
}

export function expandMissionDialogue(elements) {
  if (elements.bannerEl?.style) elements.bannerEl.style.display = 'flex';
  if (elements.openBtn?.style) elements.openBtn.style.display = 'none';
  missionFlightUi(elements)?.setElements?.('mission-banner');
}

export function minimizeMissionDialogue(elements) {
  if (elements.bannerEl?.style) elements.bannerEl.style.display = 'none';
  if (elements.openBtn?.style) elements.openBtn.style.display = 'inline-flex';
  const flightUi = missionFlightUi(elements);
  flightUi?.setPanels('mission-banner');
  if (elements.openBtn) {
    flightUi?.setElements?.('mission-banner', [{
      id: 'mission-pill',
      element: elements.openBtn,
      priority: 2000,
      preferredPosition: () => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1024px)')?.matches
        ? 'top-left'
        : 'top-center'),
      minHeight: 36,
      spill: 'never',
    }]);
  }
}

export function hideMissionDialogue(elements) {
  if (elements.bannerEl?.style) elements.bannerEl.style.display = 'none';
  if (elements.openBtn?.style) elements.openBtn.style.display = 'none';
  const flightUi = missionFlightUi(elements);
  flightUi?.setPanels('mission-banner');
  flightUi?.setElements?.('mission-banner');
}

export function showMissionDialogue(elements, options = {}) {
  setMissionDialogueMode(elements, 'mission', options);
  updateMissionDialogue(elements, options);
  expandMissionDialogue(elements);
  const flightUi = missionFlightUi(elements);
  if (flightUi && !flightUi.owners?.has('mission-banner')) {
    flightUi.setPanels('mission-banner', [missionDialoguePanel(elements)]);
  }
  refreshMissionDialogueAction(elements);
}

export function missionDialoguePanel(elements) {
  const position = FLIGHT_UI_PREFERRED_POSITIONS.includes(elements.preferredPosition)
    ? elements.preferredPosition
    : 'top-center';
  return {
    id: 'mission-banner',
    preferredPosition: position,
    essential: true,
    priority: 1000,
    minWidth: 260,
    title: () => t('mission.dialogue.badge'),
    render: container => {
      const banner = elements.bannerEl;
      if (!banner) return;
      container.append(banner);
      return () => {
        if (banner.parentNode !== container) return;
        const originalParent = elements.bannerOriginalParent ?? null;
        if (originalParent && document.contains(originalParent)) originalParent.append(banner);
      };
    },
    onCard: card => card?.classList.add('mission-banner-card'),
  };
}
