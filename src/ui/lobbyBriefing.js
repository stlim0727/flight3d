import { t } from '../i18n/index.js';
import { APPROACH_DATA } from '../config/approachData.js';
import { getUnifiedScenarios, isScenarioCompatible } from '../config/scenarioRegistry.js';

const AIRPORT_NAME_KEYS = {
  incheon: 'incheon.airport',
  jeju: 'jeju.airport',
  coastal: 'coastal.airport',
  lukla: 'lukla.vnlk',
  neon: 'neon.metropolis',
  patagonia: 'patagonia.fitz.roy',
};

/**
 * Plain-text briefing lines for the lobby, derived from the airport's approach
 * data and the selected spawn scenario. The scenario line only appears when
 * the scenario registry offers that scenario at the selected airport.
 * DOM-free so node tests can assert it.
 */
export function lobbyBriefing(airportKey, presetType, { addonScenarios = [] } = {}) {
  const scenario = getUnifiedScenarios({ addonScenarios }).find(entry => entry.id === presetType) ?? null;
  const available = Boolean(scenario && isScenarioCompatible(scenario, { region: airportKey }));
  if (presetType === 'valley' && available) {
    return [t('valley.slalom.title'), t('lobby.briefing.scenario.valley')];
  }
  const data = APPROACH_DATA[airportKey];
  if (!data) return [];
  const lines = [
    t(AIRPORT_NAME_KEYS[airportKey]),
    t('lobby.briefing.runway', {
      heading: String(Math.round(data.headingDeg)).padStart(3, '0'),
      elevationFt: Math.round(data.elevationFt),
      gsAngle: data.gsAngleDeg,
    }),
  ];
  if (available && scenario.briefingKey) {
    lines.push(t(scenario.briefingKey));
  }
  if (airportKey === 'incheon') lines.push(t('incheon.limitations'));
  if (airportKey === 'jeju') lines.push(t('jeju.limitations'));
  return lines;
}
