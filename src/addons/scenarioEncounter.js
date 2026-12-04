import { CarrierRaid } from './CarrierRaid.js';
import { canFightDogfight, WITHDRAW_DAMAGE } from '../persona/SquadronDogfight.js';

export function scenarioSeed(scenario) {
  return scenario.objectives?.find(objective => Number.isSafeInteger(objective.seed))?.seed ?? null;
}

/** Install the same encounter from a bound catalog descriptor in any host. */
export function installScenarioEncounter(scenario, { combat, vessels, vesselDescriptors = [], origin, programs }) {
  const raidObjective = scenario.objectives?.find(objective => objective.type === 'defend-vessel');
  const formations = scenario.formations ?? [];
  if (formations.length && combat) {
    combat.reset?.();
    if (programs) combat.formationPilotPrograms = programs;
    combat.pilotSeed = scenarioSeed(scenario);
    if (raidObjective) {
      const defenders = formations.find(group => group.id === raidObjective.defenderGroupId);
      const physicalStrike = formations.some(group => group.pilotProgram
        && (group.pilotKind === 'bomber' || group.task === 'strike')
        && group.strikeTarget?.kind === 'vessel' && group.strikeTarget.id === raidObjective.vesselId);
      combat.raid = new CarrierRaid(raidObjective, defenders.count, { launchOnly: physicalStrike });
      combat.raid.defenderFormation = defenders;
    }
    for (const formation of formations) {
      if (raidObjective?.launchMode === 'staged' && formation.id === raidObjective.defenderGroupId) continue;
      combat.spawnFormation?.(formation, { origin });
    }
  }

  if (scenario.vessels?.length && vessels) {
    vessels.clear?.();
    for (const placement of scenario.vessels) {
      const descriptor = vesselDescriptors.find(item => item.id === placement.vesselId || item.packId === placement.vesselId);
      if (descriptor) vessels.spawnVessel(placement, descriptor, { origin });
    }
  }
  combat?.setAntiAirVessels?.(scenario.vessels?.length ? vessels?.vessels ?? [] : []);
  return raidObjective;
}

export function scenarioCombatObservation(combat) {
  const hostiles = combat?.targets?.filter(target => target.hostile !== false) ?? [];
  return {
    remainingHostiles: hostiles.length ? hostiles.filter(target => target.alive).length : null,
    destroyedGroups: combat?.destroyedGroups?.() ?? new Set(),
  };
}

export function spectatorCombatState(combat) {
  const live = combat.targets.filter(target => target.alive);
  const canContinue = target => canFightDogfight(target)
    || (target.bomber && target.damage < WITHDRAW_DAMAGE);
  const friendlyCanContinue = live.some(target => target.faction === 'friendly' && canContinue(target));
  const hostileCanContinue = live.some(target => target.faction === 'hostile' && canContinue(target));
  const roundsInFlight = combat.targets.some(target => target.dogfightCannon?.bullets?.length);
  const activeAddonPilot = live.some(target => target.addonPilot && !target.addonPilot.error);
  const friendlyCount = live.filter(target => target.faction === 'friendly').length;
  return {
    friendlyCount,
    hostileCount: live.length - friendlyCount,
    friendlyCanContinue,
    hostileCanContinue,
    finished: !activeAddonPilot && (combat.raid
      ? combat.raid.status !== 'active' : !roundsInFlight && (!friendlyCanContinue || !hostileCanContinue)),
  };
}

export function scenarioEncounterSnapshot(runner, combat) {
  return {
    objectives: runner?.getState() ?? null,
    scenarioEvents: [...(runner?.eventHistory ?? [])],
    formationCounts: Object.fromEntries(combat?.groupCounts?.() ?? []),
    aircraft: (combat?.targets ?? []).map(({ callsign, faction, aircraftId, alive, damage }) =>
      ({ callsign, faction, aircraftId, alive, damage })),
  };
}
