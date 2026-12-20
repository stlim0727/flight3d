import { isFormationPilotProgram } from '../addonContract.js';
import { COMMAND_AXES, validateCommand } from '../../pilot/PilotProtocol.js';
import { prepareAddonBehaviorVm } from './addonBehaviorVm.js';
import { loadApprovedAddonSource } from './loadApprovedAddonBehavior.js';

const COMMAND_KEYS = new Set([...Object.keys(COMMAND_AXES), 'phase', 'release']);
const PHASES = new Set(['formation', 'engage', 'search', 'ingress', 'dive', 'egress']);

export async function prepareFormationPilotPrograms(formations, signal, options) {
  if (formations.some(({ pilotProgram: program }) => program !== undefined && !isFormationPilotProgram(program))) {
    throw new Error('invalid-formation-pilot-program');
  }
  const programs = new Map();
  for (const { pilotProgram: program } of formations) {
    if (!program) continue;
    const key = formationPilotProgramKey(program);
    if (programs.has(key)) continue;
    const vmOptions = options?.initDeadlineMs !== undefined ? { initDeadlineMs: options.initDeadlineMs } : undefined;
    const pending = loadApprovedAddonSource(program, signal, options).then(source => prepareAddonBehaviorVm(source, vmOptions));
    programs.set(key, pending);
  }
  return new Map(await Promise.all([...programs].map(async ([key, pending]) => [key, await pending])));
}

export function formationPilotProgramKey(program) {
  return JSON.stringify([program.url, program.sha256]);
}

export function validateFormationPilotCommand(output) {
  const result = validateCommand(output);
  if (!result.ok || Object.keys(output).some(key => !COMMAND_KEYS.has(key))
    || (output.release !== undefined && typeof output.release !== 'boolean')
    || (output.phase !== undefined && !PHASES.has(output.phase))) {
    throw new Error('invalid-formation-pilot-command');
  }
  return { controls: result.command, equipment: null, phase: output.phase, release: output.release === true };
}
