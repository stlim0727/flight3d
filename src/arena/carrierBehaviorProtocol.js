export const CARRIER_EFFECTS_KIND = 'carrier-effects';
export const CARRIER_BEHAVIOR_CAPABILITIES = Object.freeze({
  'carrier-approach-light': Object.freeze(['deck.read', 'light.setState']),
  'carrier-deck-status-board': Object.freeze(['recovery.phase.read', 'board.setState']),
  [CARRIER_EFFECTS_KIND]: Object.freeze(['vessel.motion.read', 'effects.emitPuff']),
});
