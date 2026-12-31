#!/usr/bin/env node
/**
 * Objective AST & ESM Architecture Fitness Gate for Flight3d.
 *
 * Tracks complexity, layer violations, hardcoded aircraft ID branching outside
 * aircraft/config/addons directories, and file-level circular dependencies,
 * enforcing ratchet upper bounds against scripts/arch-baseline.json.
 *
 * Usage:
 *   node scripts/check-arch-metrics.mjs                  # Ratchet check
 *   node scripts/check-arch-metrics.mjs --report         # Detailed table report
 *   node scripts/check-arch-metrics.mjs --update-baseline # Lock current baseline
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_BASELINE = path.join(__dirname, 'arch-baseline.json');

const AIRCRAFT_IDS = new Set([
  'C172', 'c172', 'B738', 'b738', 'B737', 'b737', 'B747', 'b747', 'A320', 'a320', 'A350', 'a350', 'A380', 'a380',
  'F16', 'f16', 'F22', 'f22', 'F18', 'f18', 'F15', 'f15', 'CONCORDE', 'concorde', 'MD500', 'md500',
  'CL215', 'cl215', 'DC10', 'dc10', 'MD80', 'md80', 'ATR72', 'atr72', 'A6M2', 'a6m2', 'SPITFIRE', 'spitfire',
  'P51', 'p51', 'F4U', 'f4u', 'B17', 'b17', 'CESSNA', 'cessna', 'GLIDER', 'glider',
]);

function collectJsFiles(dir, rootDir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'vendor') continue;
      collectJsFiles(full, rootDir, out);
    } else if (ent.isFile() && /\.(m?js)$/.test(ent.name)) {
      out.push(path.relative(rootDir, full));
    }
  }
  return out.sort();
}

function walk(node, visitors, ancestors = []) {
  if (!node || typeof node !== 'object') return;
  if (node.type && visitors[node.type]) visitors[node.type](node, ancestors);
  if (node.type && visitors['*']) visitors['*'](node, ancestors);
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const c of val) if (c && typeof c.type === 'string') walk(c, visitors, ancestors);
    } else if (val && typeof val.type === 'string') {
      walk(val, visitors, ancestors);
    }
  }
  ancestors.pop();
}

function isFn(node) {
  return node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';
}

function getFnName(node, ancestors) {
  if (node.id?.name) return node.id.name;
  const p = ancestors[ancestors.length - 1];
  if (!p) return '<anon>';
  if (p.type === 'MethodDefinition' || p.type === 'Property') return p.key?.name || p.key?.value || '<method>';
  if (p.type === 'VariableDeclarator' && p.id?.name) return p.id.name;
  return '<anon>';
}

function computeFnMetrics(fnNode) {
  let cc = 1;
  let cognitive = 0;
  let maxDepth = 0;

  function traverse(node, depth, isElseIf) {
    if (!node || typeof node !== 'object') return;
    if (node !== fnNode && isFn(node)) return;
    let nextDepth = depth;
    switch (node.type) {
      case 'IfStatement':
        cc += 1;
        cognitive += 1 + (isElseIf ? 0 : depth);
        if (depth + 1 > maxDepth) maxDepth = depth + 1;
        traverse(node.test, depth, false);
        traverse(node.consequent, depth + 1, false);
        if (node.alternate) {
          if (node.alternate.type === 'IfStatement') traverse(node.alternate, depth, true);
          else {
            cognitive += 1;
            traverse(node.alternate, depth + 1, false);
          }
        }
        return;
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        cc += 1;
        cognitive += 1 + depth;
        nextDepth = depth + 1;
        if (nextDepth > maxDepth) maxDepth = nextDepth;
        break;
      case 'SwitchStatement':
        cognitive += 1 + depth;
        nextDepth = depth + 1;
        if (nextDepth > maxDepth) maxDepth = nextDepth;
        break;
      case 'SwitchCase':
        if (node.test) cc += 1;
        break;
      case 'CatchClause':
      case 'ConditionalExpression':
        cc += 1;
        cognitive += 1 + depth;
        nextDepth = depth + 1;
        if (nextDepth > maxDepth) maxDepth = nextDepth;
        break;
      case 'LogicalExpression':
        if (node.operator === '&&' || node.operator === '||' || node.operator === '??') {
          cc += 1;
          cognitive += 1;
        }
        break;
    }
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'range') continue;
      const v = node[k];
      if (Array.isArray(v)) for (const c of v) if (c && typeof c.type === 'string') traverse(c, nextDepth, false);
      else if (v && typeof v.type === 'string') traverse(v, nextDepth, false);
    }
  }

  traverse(fnNode.body, 0, false);
  return { cc, cognitive, maxDepth, loc: fnNode.loc.end.line - fnNode.loc.start.line + 1 };
}

function resolveImport(fromFile, spec, fileSet) {
  if (!spec || !spec.startsWith('.')) return null;
  const base = path.normalize(path.join(path.dirname(fromFile), spec));
  if (fileSet.has(base)) return base;
  if (fileSet.has(`${base}.js`)) return `${base}.js`;
  if (fileSet.has(path.join(base, 'index.js'))) return path.join(base, 'index.js');
  return null;
}

function computeSCCs(nodes, edgesMap) {
  let idx = 0;
  const indices = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  function sc(v) {
    indices.set(v, idx);
    low.set(v, idx);
    idx += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of edgesMap.get(v) || []) {
      if (!indices.has(w)) {
        sc(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indices.get(w)));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) sccs.push(comp);
    }
  }

  for (const n of nodes) if (!indices.has(n)) sc(n);
  return sccs;
}

export function analyzeFlight3d(rootDir = DEFAULT_ROOT) {
  const files = collectJsFiles(path.join(rootDir, 'src'), rootDir);
  const fileSet = new Set(files);
  const efferent = new Map(files.map((f) => [f, new Set()]));
  const allFns = [];
  const layerViolations = [];
  let aircraftCmpOutsideConfig = 0;
  let aircraftCmpTotal = 0;

  for (const rel of files) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    let ast;
    try {
      ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true, sourceType: 'module' });
    } catch {
      ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true, sourceType: 'script' });
    }

    const srcDir = rel.split('/')[1] || 'root';
    const isRegistryDir = srcDir === 'aircraft' || srcDir === 'config' || srcDir === 'addons' || rel.includes('Registry');

    walk(ast, {
      ImportDeclaration(node) {
        const spec = node.source?.value;
        if (spec === 'three' && srcDir === 'physics') {
          layerViolations.push({ from: rel, to: spec, reason: 'physics -> three' });
        }
        const resolved = resolveImport(rel, spec, fileSet);
        if (resolved) {
          efferent.get(rel).add(resolved);
          const tgtDir = resolved.split('/')[1] || 'root';
          if (srcDir === 'physics' && (tgtDir === 'ui' || tgtDir === 'audio' || tgtDir === 'cameras')) {
            layerViolations.push({ from: rel, to: resolved, reason: `physics -> ${tgtDir}` });
          }
          if (srcDir === 'core' && tgtDir === 'ui') {
            layerViolations.push({ from: rel, to: resolved, reason: 'core -> ui' });
          }
        }
      },
      BinaryExpression(node) {
        if (node.operator === '===' || node.operator === '==' || node.operator === '!==' || node.operator === '!=') {
          const vals = [];
          if (node.left.type === 'Literal' && typeof node.left.value === 'string') vals.push(node.left.value);
          if (node.right.type === 'Literal' && typeof node.right.value === 'string') vals.push(node.right.value);
          for (const v of vals) {
            if (AIRCRAFT_IDS.has(v)) {
              aircraftCmpTotal += 1;
              if (!isRegistryDir) aircraftCmpOutsideConfig += 1;
            }
          }
        }
      },
      '*'(node, ancestors) {
        if (!isFn(node)) return;
        const p = ancestors[ancestors.length - 1];
        if (p && p.type === 'CallExpression' && p.callee === node) return;
        allFns.push({ file: rel, name: getFnName(node, ancestors), line: node.loc.start.line, ...computeFnMetrics(node) });
      },
    });
  }

  const fileSCCs = computeSCCs(files, efferent);
  const metrics = {
    fileSCCCount: fileSCCs.length,
    layerViolationsCount: layerViolations.length,
    aircraftCmpOutsideConfig,
    aircraftCmpTotal,
    maxCyclomaticComplexity: allFns.reduce((m, f) => Math.max(m, f.cc), 0),
    maxCognitiveComplexity: allFns.reduce((m, f) => Math.max(m, f.cognitive), 0),
    functionsWithCC_GE_25: allFns.filter((f) => f.cc >= 25).length,
    functionsWithLoc_GE_200: allFns.filter((f) => f.loc >= 200).length,
  };

  return { metrics, allFns, layerViolations, fileSCCs };
}

export function compareWithBaseline(metrics, baseline) {
  const regressions = [];
  const improvements = [];
  for (const [key, limit] of Object.entries(baseline.thresholds || {})) {
    const actual = metrics[key];
    if (typeof actual !== 'number') continue;
    if (actual > limit) regressions.push({ key, actual, limit, delta: actual - limit });
    else if (actual < limit) improvements.push({ key, actual, limit, delta: limit - actual });
  }
  return { regressions, improvements };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const { metrics, allFns, layerViolations } = analyzeFlight3d(DEFAULT_ROOT);

  if (args.has('--update-baseline')) {
    const payload = {
      schemaVersion: 1,
      description: 'Ratchet upper-bound thresholds for Flight3d architecture metrics. Lower is better.',
      thresholds: metrics,
    };
    fs.writeFileSync(DEFAULT_BASELINE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`✔ Updated Flight3d architecture baseline: ${path.relative(DEFAULT_ROOT, DEFAULT_BASELINE)}`);
    console.log(JSON.stringify(metrics, null, 2));
    return;
  }

  if (args.has('--report')) {
    console.log(JSON.stringify(metrics, null, 2));
    console.table([...allFns].sort((a, b) => b.cc - a.cc).slice(0, 12));
    console.table(layerViolations);
    return;
  }

  if (!fs.existsSync(DEFAULT_BASELINE)) {
    console.error(`Missing baseline: ${DEFAULT_BASELINE}. Run with --update-baseline first.`);
    process.exitCode = 1;
    return;
  }

  const baseline = JSON.parse(fs.readFileSync(DEFAULT_BASELINE, 'utf8'));
  const { regressions, improvements } = compareWithBaseline(metrics, baseline);
  if (regressions.length > 0) {
    console.error('✖ Flight3d architecture metric regression(s) detected:');
    for (const r of regressions) {
      console.error(`  - ${r.key}: ${r.actual} > baseline ${r.limit} (+${r.delta})`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`✔ Flight3d architecture metrics passed ratchet gate (${Object.keys(baseline.thresholds).length} metrics checked)`);
  for (const imp of improvements) {
    console.log(`  ↓ ${imp.key}: ${imp.actual} (was ${imp.limit}, -${imp.delta})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
