#!/usr/bin/env node
import { COMBAT_SKILLS } from '../src/pilot/CombatSkills.js';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { combatExperimentConfig, runCombatExperiment } from './lib/combatExperiment.mjs';

if (!isMainThread) {
  const report = runCombatExperiment(workerData, completed => parentPort.postMessage({ completed }));
  parentPort.postMessage({ report });
}

export function runBoundedCombat(config, onProgress = () => {}) {
  return new Promise((resolveRun, rejectRun) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: config });
    let settled = false;
    const finish = (error, report) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().then(() => error ? rejectRun(error) : resolveRun(report), rejectRun);
    };
    const timer = setTimeout(() => finish(new Error('Combat experiment timed out; results are incomplete')),
      config.timeoutSeconds * 1000);
    worker.on('message', message => {
      if (message.report) finish(null, message.report);
      else if (Number.isInteger(message.completed)) onProgress(message.completed);
    });
    worker.on('error', error => finish(error));
    worker.on('exit', code => { if (!settled) finish(new Error(`Worker exited without a report (${code})`)); });
  });
}

function save(path, report) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n');
  renameSync(temporary, path);
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    'attack-skill': { type: 'string' }, 'evasion-skill': { type: 'string' },
    'countermeasure-policy': { type: 'string' }, seconds: { type: 'string' }, 'list-skills': { type: 'boolean' },
    scenario: { type: 'string' }, defense: { type: 'string' }, types: { type: 'string' },
    ranges: { type: 'string' }, aspects: { type: 'string' }, speeds: { type: 'string' },
    'altitude-pairs': { type: 'string' }, timeout: { type: 'string' }, 'bandit-count': { type: 'string' },
    diagnostics: { type: 'boolean' }, output: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values['list-skills']) { console.log(JSON.stringify(COMBAT_SKILLS)); return; }
  if (values.help) {
    console.log('Coastal/F16/Cruise: --scenario coastal --seconds 300 [--bandit-count 1..16] --attack-skill pursuit|close-pursuit|hold --evasion-skill legacy-break|hold --countermeasure-policy single|none; --list-skills');
    console.log('npm run combat:experiment -- [--scenario locked-ir|defense|single] [--defense all|passive|reaction-only|reaction-flare|reaction-chaff|reaction-both]\n' +
      '  [--types AIM9X,AIM120C] [--ranges 1500,2500] [--aspects 0,90] [--speeds 108,250]\n' +
      '  [--altitude-pairs 750:1210,1500:1500] [--diagnostics] [--timeout 60] [--output path.json]');
    return;
  }
  const output = resolve(values.output ?? `.cache/combat-experiment/${values.scenario ?? 'locked-ir'}.json`);
  const summaryPath = output.replace(/\.json$/i, '') + '.summary.json';
  if (output === summaryPath) throw new Error('Report and summary paths must differ');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const git = args => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000 }).trim();
    } catch (error) {
      if (error?.code === 'ETIMEDOUT') return null;
      throw error;
    }
  };
  const metadata = { revision: null, dirty: null,
    nodeVersion: process.version, timestepSeconds: 1 / 120, terrain: 'flat-zero', renderer: 'none',
    launchPolicy: 'confirmed-lock-single', fixture: 'evasive_ai', randomSeed: null };
  const started = performance.now();
  let completedCases = 0;
  let config = null, compactConfig = null, expectedCases = null;
  const running = { status: 'running', metadata, requested: values, config, expectedCases };
  save(output, running);
  save(summaryPath, { ...running, config: compactConfig });
  try {
    config = combatExperimentConfig(values);
    expectedCases = config.scenario === 'coastal' ? 1 : config.geometries.length * config.variants.length;
    if (config.scenario === 'coastal') Object.assign(metadata, { terrain: 'coastal', fixture: 'F16-cruise',
      launchPolicy: 'confirmed-lock-one-in-flight', contactSensor: 'ideal-position-5Hz-12km-terrain-LOS',
      warningSensor: 'existing-plume-rwr-fixture', skills: config.skills });
    compactConfig = { scenario: config.scenario, seconds: config.seconds, skills: config.skills, geometryCount: config.geometries.length,
      variants: config.variants.map(v => v.id), recordTrajectory: config.recordTrajectory,
      recordDiagnostics: config.recordDiagnostics,
      targetSpeedMps: config.targetSpeedMps, timeoutSeconds: config.timeoutSeconds };
    const rev = git(['rev-parse', 'HEAD']);
    const status = git(['status', '--porcelain']);
    metadata.revision = rev;
    metadata.dirty = status === null ? null : Boolean(status);
    const report = await runBoundedCombat(config, completed => { completedCases = completed; });
    const complete = { status: 'complete', metadata: { ...metadata, durationSeconds: (performance.now() - started) / 1000 },
      config, expectedCases, completedCases: report.results.length, ...report };
    save(output, complete);
    let sortiePath = null;
    if (config.scenario === 'coastal' && config.recordDiagnostics && report.results[0]?.diagnostics?.sortie) {
      sortiePath = output.replace(/\.json$/i, '') + '.sortie.json';
      save(sortiePath, report.results[0].diagnostics.sortie);
    }
    const { results, ...summary } = complete;
    save(summaryPath, { ...summary, config: compactConfig });
    console.log(JSON.stringify({ status: complete.status, completedCases: complete.completedCases,
      durationSeconds: complete.metadata.durationSeconds,
      cohorts: report.summary.map(s => ({ variant: s.variant, type: s.type, cases: s.total,
        launches: s.launched, kills: s.kills, noLock: s.noLock, unresolved: s.unresolved,
        ...(config.scenario === 'coastal' ? { noLaunch: s.noLaunch, crashed: s.crashed,
          elapsedSeconds: s.elapsedSeconds, termination: s.termination, remaining: s.remaining } : {}) })),
      output, summaryPath, ...(sortiePath ? { sortiePath } : {}) }));
  } catch (error) {
    const failed = { status: 'incomplete', metadata, requested: values, config, expectedCases, completedCases, error: error.message };
    save(output, failed);
    save(summaryPath, { ...failed, config: compactConfig });
    throw error;
  }
}

if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
