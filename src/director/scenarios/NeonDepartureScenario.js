import { NEON_DEPARTURE } from '../../content/neon/neonDeparture.js';
import { RunwayDepartureScenario } from './RunwayDepartureScenario.js';

export class NeonDepartureScenario extends RunwayDepartureScenario {
  constructor(director, simulator) {
    super(director, simulator, NEON_DEPARTURE);
  }
}
