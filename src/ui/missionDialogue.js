import { bindText, t } from '../i18n/index.js';

const renderer = value => (typeof value === 'function' ? value : () => value ?? '');

function badgeTextElement(elements) {
  return elements.badgeTextEl ?? elements.badgeEl?.querySelector?.('.demo-badge-text') ?? null;
}

const TACTICAL_HIDDEN_CLASS = 'mission-dialogue-open';

function syncTacticalPanel(visible) {
  if (typeof document === 'undefined' || !document.body?.classList) return;
  const classList = document.body.classList;
  if (classList.toggle) classList.toggle(TACTICAL_HIDDEN_CLASS, Boolean(visible));
  else if (visible) classList.add?.(TACTICAL_HIDDEN_CLASS);
  else classList.remove?.(TACTICAL_HIDDEN_CLASS);
}

export function isMissionDialogue(elements) {
  return elements.missionDialogueMode === 'mission';
}

export function setMissionDialogueMode(elements, mode = 'demo', { badgeKey = 'mission.dialogue.badge' } = {}) {
  const mission = mode === 'mission';
  elements.missionDialogueMode = mission ? 'mission' : 'demo';

  const classList = elements.bannerEl?.classList;
  if (classList?.toggle) classList.toggle('mission-dialogue', mission);
  else if (mission) classList?.add?.('mission-dialogue');
  else classList?.remove?.('mission-dialogue');

  if (elements.skipBtn?.style) elements.skipBtn.style.display = mission ? 'none' : '';

  const badge = badgeTextElement(elements);
  if (badge) bindText(badge, () => t(mission ? badgeKey : 'mission.dialogue.demoBadge'));
  if (!mission) syncTacticalPanel(false);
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
  syncTacticalPanel(isMissionDialogue(elements));
}

export function minimizeMissionDialogue(elements) {
  if (elements.bannerEl?.style) elements.bannerEl.style.display = 'none';
  if (elements.openBtn?.style) elements.openBtn.style.display = 'inline-flex';
  syncTacticalPanel(false);
}

export function hideMissionDialogue(elements) {
  if (elements.bannerEl?.style) elements.bannerEl.style.display = 'none';
  if (elements.openBtn?.style) elements.openBtn.style.display = 'none';
  syncTacticalPanel(false);
}

export function showMissionDialogue(elements, options = {}) {
  setMissionDialogueMode(elements, 'mission', options);
  updateMissionDialogue(elements, options);
  expandMissionDialogue(elements);
}
