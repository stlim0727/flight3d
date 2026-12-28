/** Demo choices are separate from manual spawn presets. */
export function demoProfiles(aircraftId = 'B738', airport = 'coastal') {
  const sihwa={id:'sihwa-tour',labelKey:'demo.sihwa.name',briefingKey:'demo.sihwa.briefing'};
  const crosswind={id:'crosswind-landing',labelKey:'demo.crosswind.name',briefingKey:'demo.crosswind.briefing'};
  if (aircraftId === 'MD500') return [
    { id: 'jamsil-jhook', labelKey: 'demo.md500.jhook.name', briefingKey: 'demo.md500.jhook.briefing' },
    { id: 'jamsil-urban-combat', labelKey: 'demo.md500.combat.name', briefingKey: 'demo.md500.combat.briefing' },
    { id: 'jamsil-acrobatic', labelKey: 'demo.md500.jamsil.name', briefingKey: 'demo.md500.jamsil.briefing' },
  ];
  if(airport==='incheon' && aircraftId==='F16')return [
    sihwa,
    crosswind,
    { id: 'gimpo-sortie', labelKey: 'demo.f16.gimpo.name', briefingKey: 'demo.f16.gimpo.briefing' },
  ];
  if (aircraftId === 'F16') return airport === 'lukla'
    ? [
        { id: 'low-pass', labelKey: 'demo.f16.lukla', briefingKey: 'demo.f16.lukla.briefing' },
        { id: 'canyon-slalom', labelKey: 'demo.f16.slalom.name', briefingKey: 'demo.f16.slalom.briefing' },
        { id: 'canyon-chase', labelKey: 'demo.f16.canyon.chase', briefingKey: 'demo.f16.canyon.chase.briefing' },
      ] : [];
  if (aircraftId === 'B738' && airport === 'incheon') return [
    { id: 'incheon-departure', labelKey: 'departure.name', briefingKey: 'departure.briefing' },
    { id: 'jeju-bangkok-2503', labelKey: 'departure.bangkok.name', briefingKey: 'departure.bangkok.briefing' },
    crosswind,
    sihwa,
  ];
  if (aircraftId === 'C172') {
    if (airport === 'incheon') return [
      { id: 'incheon-tour', labelKey: 'demo.incheon.name', briefingKey: 'demo.incheon.briefing' },
      crosswind,
      sihwa,
    ];
    const scenic = airport === 'lukla'
      ? { id: 'scenic', labelKey: 'demo.c172.canyon', briefingKey: 'demo.c172.canyon.briefing' }
      : { id: 'scenic', labelKey: 'demo.c172.city', briefingKey: 'demo.c172.city.briefing' };
    const maneuvers = { id: 'maneuvers', labelKey: 'demo.c172.maneuvers', briefingKey: 'demo.c172.maneuvers.briefing' };
    // The proximity montage buzzes coastal landmarks (ship, forest, lake, tower) that
    // Lukla and Neon do not have; their valley/city pass and manoeuvres fly anywhere.
    if (airport === 'lukla' || airport === 'neon') return [scenic, maneuvers];
    return [{ id: 'proximity', labelKey: 'demo.c172.proximity', briefingKey: 'demo.c172.proximity.briefing' }, scenic, maneuvers];
  }
  if (airport === 'incheon') return [crosswind, sihwa];
  // The coastal choreography lands on a runway the Neon city does not have (#697).
  if (airport === 'neon') return [{ id: 'neon-departure', labelKey: 'demo.b738.neon', briefingKey: 'demo.b738.neon.briefing' }];
  return [{ id: 'classic', labelKey: 'demo.b738.classic', briefingKey: 'lobby.briefing.scenario.demo' }];
}

export function resolveDemoProfile(aircraftId, airport, requested) {
  const choices = demoProfiles(aircraftId, airport);
  return choices.find(choice => choice.id === requested) ?? choices[0] ?? { id: 'unavailable', labelKey: 'demo.f16.lukla', briefingKey: 'demo.f16.lukla.briefing' };
}
