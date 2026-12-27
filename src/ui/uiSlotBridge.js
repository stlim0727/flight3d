/**
 * Pure bridge mapping `UiSlotRegistry` HUD slots to `FlightUiPlanner` panel
 * descriptors so built-in panels and addon UI contributions share one layout
 * priority and lane contract.
 */

export const HUD_SLOT_TO_PREFERRED_POSITION = Object.freeze({
  'hud.topLeft': 'top-left',
  'hud.topCenter': 'top-center',
  'hud.topRight': 'top-right',
  'hud.bottomCenter': 'bottom-center',
});

export function slotContributionToFlightUiPanel(contribution) {
  const preferredPosition = HUD_SLOT_TO_PREFERRED_POSITION[contribution?.slot];
  if (!preferredPosition) return null;
  return {
    id: contribution.id,
    title: contribution.title ?? contribution.id,
    text: contribution.text ?? '',
    essential: Boolean(contribution.essential),
    priority: Number.isFinite(contribution.priority) ? contribution.priority : 0,
    minWidth: Number.isFinite(contribution.minWidth) ? contribution.minWidth : 240,
    preferredPosition,
    overlap: preferredPosition === 'bottom-center' ? true : Boolean(contribution.overlap),
    render: typeof contribution.render === 'function' ? contribution.render : undefined,
  };
}

/** Resolve all visible HUD slot contributions into FlightUiPlanner descriptors. */
export function resolveFlightUiPanelsFromSlots(uiSlots, context = {}) {
  const panels = [];
  for (const slot of Object.keys(HUD_SLOT_TO_PREFERRED_POSITION)) {
    for (const contribution of uiSlots.resolve(slot, context)) {
      const panel = slotContributionToFlightUiPanel(contribution);
      if (panel) panels.push(panel);
    }
  }
  return panels;
}

/**
 * Push all currently visible `UiSlotRegistry` HUD contributions into a
 * `FlightUiPlanner` instance under a single owner key (clears when empty).
 */
export function syncUiSlotsToFlightUi(uiSlots, flightUi, context = {}, { owner = 'ui-slots' } = {}) {
  if (!uiSlots || typeof flightUi?.setPanels !== 'function') return 0;
  const panels = resolveFlightUiPanelsFromSlots(uiSlots, context);
  if (panels.length === 0) {
    flightUi.setPanels(owner);
    return 0;
  }
  flightUi.setPanels(owner, panels);
  return panels.length;
}
