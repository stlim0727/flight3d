import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Section 3 metrics of discussion #1119, per region/altitude/stage.
const dir = new URL('./out/', import.meta.url);
const runs = readdirSync(dir).filter(f => /^(songdo|seongsan)-(base|final)-\d+-\d\.json$/.test(f))
  .map(f => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const p95 = a => { const s = [...a].sort((x, y) => x - y); return s[Math.ceil(0.95 * s.length) - 1]; };
const r1 = x => Math.round(x * 10) / 10;

const groups = {};
for (const run of runs) {
  const stable = run.samples.filter(r => !r[3]);
  const metrics = {
    pass: run.pass,
    readyS: r1(run.sinceNavigationMs / 1000), // page entry -> tile list stable (first altitude only meaningful)
    warmupS: r1(run.warmupMs / 1000),
    stable: stable.length, total: run.samples.length,
    median: r1(median(stable.map(r => r[0]))), p95: r1(p95(stable.map(r => r[0]))),
    calls: median(run.samples.map(r => r[1])), tris: median(run.samples.map(r => r[2])),
    buildings: run.geometry.buildings, gables: run.geometry.gables, buildingTris: run.geometry.triangles,
  };
  (groups[`${run.region}|${run.altitude}|${run.stage}`] ||= []).push(metrics);
}
const out = {};
for (const [key, list] of Object.entries(groups).sort()) {
  list.sort((a, b) => a.pass - b.pass);
  const agg = {};
  for (const m of ['readyS', 'warmupS', 'stable', 'median', 'p95', 'calls', 'tris', 'buildings', 'gables', 'buildingTris']) {
    const v = list.map(x => x[m]);
    agg[m] = { median: median(v), min: Math.min(...v), max: Math.max(...v), runs: v };
  }
  out[key] = agg;
  console.log(key.padEnd(22), ['readyS', 'stable', 'median', 'p95', 'calls', 'tris', 'gables'].map(m => `${m}=${agg[m].median} [${agg[m].runs.join(',')}]`).join('  '));
}
writeFileSync(new URL('summary.json', dir), JSON.stringify(out, null, 1));
