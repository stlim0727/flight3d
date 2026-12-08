// Re-score the frozen Songdo and Seongsan holdout. One vote per reference block.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const samples = JSON.parse(await readFile(
  new URL('../../docs/development/data/roof-block-samples.json', import.meta.url), 'utf8'));
const shapes = ['flat', 'gabled', 'hipped'];
const logRatio = (a, b) => Math.abs(Math.log2(a / b));
const rad = Math.PI / 180;

function separationMetres(a, b) {
  const dx = (a.longitude - b.longitude) * Math.cos((a.latitude + b.latitude) * rad / 2);
  return 6371000 * rad * Math.hypot(dx, a.latitude - b.latitude);
}

function predict(sample, references, withDensity) {
  const nearest = new Map();
  for (const ref of references) {
    if (ref.region !== sample.region || separationMetres(ref, sample) < 100) continue;
    const heightDistance = ref.heightM && sample.heightM
      ? logRatio(ref.heightM, sample.heightM) : Number(ref.heightM !== sample.heightM);
    const distance = Math.hypot(logRatio(ref.areaM2, sample.areaM2), logRatio(ref.aspect, sample.aspect),
      heightDistance, Number(ref.use !== sample.use),
      withDensity ? 0.5 * logRatio(1 + ref.neighbors100m, 1 + sample.neighbors100m) : 0);
    const current = nearest.get(ref.block);
    if (!current || distance < current.distance) nearest.set(ref.block, { distance, shape: ref.observed });
  }
  const donors = [...nearest.values()].sort((a, b) => a.distance - b.distance).slice(0, 3);
  if (donors.length < 3) return sample.baseline;
  const majority = donors.find(donor => donors.filter(other => other.shape === donor.shape).length >= 2);
  return majority?.shape ?? sample.baseline;
}

const references = samples.filter(s => s.split === 'reference' && shapes.includes(s.observed));
const holdout = samples.filter(s => s.split === 'holdout');
const referenceBlocks = new Set(samples.filter(s => s.split === 'reference').map(s => s.block));
assert.equal(new Set(samples.map(s => s.id)).size, samples.length, 'duplicate building');
assert.ok(holdout.every(s => !referenceBlocks.has(s.block)), 'shared evaluation block');
assert.ok(samples.every(s => [...shapes, 'other', 'unknown'].includes(s.observed)), 'invalid label');
// 'other' is an observed roof outside the three choices. All three rules miss it.
// 'unknown' has no reference label and contributes only to the coverage count.
function report(rows) {
  const result = { selected: rows.length, judged: 0, blocksJudged: 0, baseline: 0,
    withoutDensity: 0, withDensity: 0, changed: 0, gained: 0, lost: 0 };
  const blocks = new Set();
  for (const s of rows) {
    if (s.observed === 'unknown') continue;
    const b = predict(s, references, false);
    const c = predict(s, references, true);
    blocks.add(s.block);
    result.judged++;
    result.baseline += Number(s.baseline === s.observed);
    result.withoutDensity += Number(b === s.observed);
    result.withDensity += Number(c === s.observed);
    result.changed += Number(b !== c);
    result.gained += Number(b !== s.observed && c === s.observed);
    result.lost += Number(b === s.observed && c !== s.observed);
    if (process.argv.includes('--rows')) console.log(s.id, s.block, s.observed, s.baseline, b, c);
  }
  result.blocksJudged = blocks.size;
  return result;
}

async function reportIndependent() {
  const { pilot, samples: rows } = JSON.parse(await readFile(
    new URL('../../docs/development/data/seongsan-independent-roofs.json', import.meta.url), 'utf8'));
  const previous = [...samples, ...pilot];
  const usedBlocks = new Set(previous.map(s => s.block));
  const ids = new Set(previous.map(s => s.id));
  const labels = [...shapes, 'other', 'unknown'];
  assert.ok(rows.length > 0, 'empty independent sample');
  for (const s of rows) {
    assert.ok(s.region === 'Seongsan' && !usedBlocks.has(s.block) && !ids.has(s.id), 'reused block or ID');
    assert.ok(labels.includes(s.readerA) && labels.includes(s.readerB), 'invalid independent reading');
    const distance = Math.min(...pilot.map(p => separationMetres(s, p)));
    assert.ok(Math.abs(s.priorDistanceM - distance) < 2, 'pilot distance inconsistent with coordinates');
    assert.equal(s.cohort, s.priorDistanceM >= 65 ? 'primary' : 'boundary');
    ids.add(s.id);
  }
  const results = [];
  for (const cohort of ['primary', 'boundary']) {
    const batch = rows.filter(s => s.cohort === cohort);
    assert.ok(batch.length > 0, 'missing cohort');
    const counts = { cohort, selected: batch.length, agreement: 0, judged: 0, blocksJudged: 0,
      baseline: 0, candidate: 0, gained: 0, lost: 0 };
    const blocks = new Set();
    for (const s of batch) {
      const candidate = predict(s, references, false);
      const agree = s.readerA === s.readerB;
      if (process.argv.includes('--rows')) {
        console.log(s.index, s.id, s.block, cohort, s.readerA, s.readerB, s.baseline, candidate);
      }
      counts.agreement += Number(agree);
      if (!agree || s.readerA === 'unknown') continue;
      blocks.add(s.block);
      counts.judged++;
      const baseHit = s.baseline === s.readerA;
      const candidateHit = candidate === s.readerA;
      counts.baseline += Number(baseHit);
      counts.candidate += Number(candidateHit);
      counts.gained += Number(!baseHit && candidateHit);
      counts.lost += Number(baseHit && !candidateHit);
    }
    counts.blocksJudged = blocks.size;
    results.push(counts);
  }
  console.table(results);
}

if (process.argv.includes('--independent')) {
  await reportIndependent();
} else {
  const results = [];
  for (const region of ['Songdo', 'Seongsan']) {
    const rows = holdout.filter(s => s.region === region);
    assert.ok(new Set(references.filter(s => s.region === region).map(s => s.block)).size >= 3);
    for (const [round, batch] of Map.groupBy(rows, s => s.round)) {
      const counts = report(batch);
      assert.ok(counts.judged > 0);
      results.push({ region, round, ...counts });
    }
  }
  console.table(results);
}
