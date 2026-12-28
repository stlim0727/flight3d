import { t } from '../../i18n/index.js';
import { resolveDemoProfile } from '../demoProfiles.js';
import { SihwaTourScenario } from './SihwaTourScenario.js';
import { F16LuklaScenario } from './F16LuklaScenario.js';
import { F16CanyonSlalomScenario } from './F16CanyonSlalomScenario.js';
import { F16CanyonChaseScenario } from './F16CanyonChaseScenario.js';
import { IncheonDepartureScenario } from './IncheonDepartureScenario.js';
import { JejuBangkokDepartureScenario } from './JejuBangkokDepartureScenario.js';
import { IncheonCessnaScenario } from './IncheonCessnaScenario.js';
import { IncheonCrosswindDemoScenario } from './IncheonCrosswindDemoScenario.js';
import { LuklaCircuitScenario } from './LuklaCircuitScenario.js';
import { CessnaDemoScenario } from './CessnaDemoScenario.js';
import { CessnaProximityScenario } from './CessnaProximityScenario.js';
import { CoastalDemoScenario } from './CoastalDemoScenario.js';
import { NeonDepartureScenario } from './NeonDepartureScenario.js';
import { F16GimpoScenario } from './F16GimpoScenario.js';
import { JamsilHeliDemoScenario } from './JamsilHeliDemoScenario.js';
import { JamsilHeliCombatScenario } from './JamsilHeliCombatScenario.js';
import { JamsilHeliJHookScenario } from './JamsilHeliJHookScenario.js';

function departureManualControlOptions(translationPrefix, flightNumber, spoken, korean) {
  return [
    {
      id: 'a',
      tag: 'A',
      primary: t(`${translationPrefix}.optA.primary`),
      secondary: t(`${translationPrefix}.optA.secondary`),
      phrases: [
        `Jeju Air ${flightNumber}, taking manual control`,
        'taking manual control',
        `Jeju Air ${flightNumber}`,
        `Jeju Air ${spoken}`,
        `제주항공 ${flightNumber}, 직접 조종 인계`,
        `제주항공 ${korean} 직접 조종 인계`,
        `제주항공 ${flightNumber}`,
        '직접 조종 인계',
      ],
    },
    {
      id: 'b',
      tag: 'B',
      primary: t('departure.voice.esc.optB.primary'),
      secondary: t('departure.voice.esc.optB.secondary'),
      phrases: [
        'Disengaging autopilot, manual control',
        'autopilot disconnect',
        'manual control',
        '오토파일럿 해제, 수동 조종 전환',
        '오토파일럿 해제',
        '수동 조종 전환',
      ],
    },
  ];
}

// Earlier definitions match more specific profiles before airport or aircraft defaults.
const DEMOS = [
  { slot: 'jamsilHeliJHookScenario', Scenario: JamsilHeliJHookScenario, aircraft: 'MD500', profile: 'jamsil-jhook', opening: 'LIFTOFF' },
  { slot: 'jamsilHeliCombatScenario', Scenario: JamsilHeliCombatScenario, aircraft: 'MD500', profile: 'jamsil-urban-combat', opening: 'ENGAGE' },
  { slot: 'jamsilHeliScenario', Scenario: JamsilHeliDemoScenario, aircraft: 'MD500', profile: 'jamsil-acrobatic', opening: 'LIFTOFF' },
  { slot: 'f16GimpoScenario', Scenario: F16GimpoScenario, airport: 'incheon', profile: 'gimpo-sortie', opening: 'PREPARE' },
  {
    slot: 'incheonCrosswindScenario', Scenario: IncheonCrosswindDemoScenario, airport: 'incheon',
    profile: 'crosswind-landing', opening: 'INTERCEPT',
  },
  {
    slot: 'sihwaTourScenario', Scenario: SihwaTourScenario, airport: 'incheon', profile: 'sihwa-tour',
    opening: 'COAST', retainSpeedBrakes: true,
  },
  { slot: 'f16SlalomScenario', Scenario: F16CanyonSlalomScenario, aircraft: 'F16', profile: 'canyon-slalom', opening: 'INGRESS' },
  { slot: 'f16CanyonScenario', Scenario: F16CanyonChaseScenario, aircraft: 'F16', profile: 'canyon-chase', opening: 'INGRESS' },
  { slot: 'f16Scenario', Scenario: F16LuklaScenario, aircraft: 'F16', opening: 'ESTABLISH' },
  {
    slot: 'jejuBangkokScenario', Scenario: JejuBangkokDepartureScenario, airport: 'incheon',
    aircraft: 'B738', profile: 'jeju-bangkok-2503', opening: 'GATE',
    manualControlOptions: () => departureManualControlOptions('departure.bangkok.voice', '2503', 'Two Five Zero Three', '이오공삼'),
  },
  {
    slot: 'incheonDepartureScenario', Scenario: IncheonDepartureScenario, airport: 'incheon', aircraft: 'B738',
    opening: 'GATE',
    manualControlOptions: () => departureManualControlOptions('departure.voice.esc', '1102', 'One One Zero Two', '일일공이'),
  },
  { slot: 'incheonCessnaScenario', Scenario: IncheonCessnaScenario, airport: 'incheon', aircraft: 'C172', opening: 'TAKEOFF' },
  { slot: 'cessnaProximityScenario', Scenario: CessnaProximityScenario, aircraft: 'C172', profile: 'proximity', opening: 'SHIP_BUZZ' },
  { slot: 'cessnaScenario', Scenario: CessnaDemoScenario, aircraft: 'C172', opening: 'ESTABLISH' },
  { slot: 'neonDepartureScenario', Scenario: NeonDepartureScenario, airport: 'neon', opening: 'LINEUP' },
  {
    slot: 'luklaScenario', Scenario: LuklaCircuitScenario, airport: 'lukla', opening: 'CLIFF_TAKEOFF',
    cancelResultForAircraft: 'B738',
  },
  { slot: 'coastalScenario', Scenario: CoastalDemoScenario, opening: 'PREFLIGHT_ORBIT' },
].map(definition => Object.freeze({ ...definition, openingStage: definition.Scenario.STAGES[definition.opening] }));

const AIRPORTS = new Map([
  ['incheon', { labelKey: 'incheon.airport' }],
  ['lukla', { labelKey: 'airport.lukla.name', streamedAirport: 'VNLK' }],
  ['neon', { labelKey: 'neon.metropolis' }],
]);
const DEFAULT_AIRPORT = { labelKey: 'coastal.airport.09l' };

export const BUNDLED_DEMO_STAGES = {
  coastal: CoastalDemoScenario.STAGES,
  lukla: LuklaCircuitScenario.STAGES,
};

export function bundledDemoAirport(airport) {
  return AIRPORTS.get(airport) ?? DEFAULT_AIRPORT;
}

export function canStartBundledDemo(aircraft, airport, requestedProfile) {
  if (airport === 'incheon') {
    const { id } = resolveDemoProfile(aircraft, airport, requestedProfile);
    return id === 'sihwa-tour' || id === 'crosswind-landing' || id === 'gimpo-sortie' || id === 'jamsil-jhook' || id === 'jamsil-acrobatic' || id === 'jamsil-urban-combat' || ['B738', 'C172', 'MD500'].includes(aircraft);
  }
  return aircraft !== 'F16' || airport === 'lukla';
}

export function bundledDemoDefinition(aircraft, airport, profile) {
  return DEMOS.find(demo => (demo.aircraft === undefined || demo.aircraft === aircraft)
    && (demo.airport === undefined || demo.airport === airport)
    && (demo.profile === undefined || demo.profile === profile));
}

export function createBundledDemoScenarios(director, simulator) {
  return Object.fromEntries(DEMOS.map(({ slot, Scenario }) => [slot, new Scenario(director, simulator)]));
}
