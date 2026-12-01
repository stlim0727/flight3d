export const MAX_BEHAVIOR_SOURCE_BYTES = 16 * 1024;
export const MAX_BEHAVIOR_MESSAGE_BYTES = 2048;

export const CARRIER_BEHAVIOR_CAPABILITIES = Object.freeze({
  'carrier-approach-light': Object.freeze(['deck.read', 'light.setState']),
  'carrier-deck-status-board': Object.freeze(['recovery.phase.read', 'board.setState']),
});
