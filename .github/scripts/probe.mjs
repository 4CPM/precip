// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: how deep do 5-minute readings go across the archive's own stations?
// Four sampled stations ranged from 56 days to over 400, so depth is per station,
// not a server policy. This measures the spread before any backfill is considered.
import fs from 'fs/promises';
import path from 'path';

const BASE = 'https://lightning.ambientweather.net';
const OUT = 'history';
const now = Date.now(), day = 86400e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const sj = JSON.parse(await fs.readFile(path.join(OUT, 'stations.json'), 'utf8'));
const idx = JSON.parse(await fs.readFile(path.join(OUT, 'index.json'), 'utf8'));
const lastMonth = Object.keys(idx.months || {}).sort().pop();
const mj = JSON.parse(await fs.readFile(path.join(OUT, lastMonth + '.json'), 'utf8'));
const active = [...new Set(mj.rows.map(r => r[0]))];
console.log(`${active.length} stations reported in ${lastMonth}`);

// an even sample across the list, not the first N (the list is ordered by latitude)
const N = 60, step = Math.max(1, Math.floor(active.length / N));
const sample = [];
for (let i = 0; i < active.length && sample.length < N; i += step) {
  const [mac, lat, lon, name, key] = sj.list[active[i]];
  if (mac && key) sample.push({ mac, key, name, lat, lon });
}
console.log(`sampling ${sample.length} of them\n`);

async function readingsOn(st, daysBack) {
  const end = now - daysBack * day, start = end - day;
  const p = new URLSearchParams({ macAddress: st.mac, dataKey: st.key, start: Math.round(start), end: Math.round(end), limit: 500, res: 5 });
  for (let k = 1; k <= 3; k++) {
    const r = await fetch(`${BASE}/device-data?${p}`);
    if (r.status === 429 || r.status === 503) { await sleep(4000 * k); continue; }
    if (!r.ok) return -1;
    let a = []; try { const j = await r.json(); a = Array.isArray(j) ? j : j.data || []; } catch {}
    return a.length;
  }
  return -1;
}

const depths = [10, 30, 60, 90, 180, 365];
const have = Object.fromEntries(depths.map(d => [d, 0]));
let asked = 0, errs = 0;
const deepest = [];

for (const st of sample) {
  let best = 0;
  for (const d of depths) {
    const n = await readingsOn(st, d);
    asked++;
    if (n < 0) { errs++; continue; }
    if (n > 0) { have[d]++; best = d; }
    await sleep(120);
  }
  deepest.push(best);
}

console.log(`${asked} requests, ${errs} failed\n`);
console.log('stations with 5-minute readings that far back:');
for (const d of depths) {
  const n = have[d], pct = Math.round(100 * n / sample.length);
  console.log(`  ${String(d).padStart(3)} days: ${String(n).padStart(2)} of ${sample.length}  ${'#'.repeat(Math.round(pct / 2))} ${pct}%`);
}
const buckets = { 'under 10 days': 0, '10-29': 0, '30-59': 0, '60-89': 0, '90-179': 0, '180-364': 0, '365+': 0 };
for (const b of deepest) {
  if (b === 0) buckets['under 10 days']++;
  else if (b < 30) buckets['10-29']++;
  else if (b < 60) buckets['30-59']++;
  else if (b < 90) buckets['60-89']++;
  else if (b < 180) buckets['90-179']++;
  else if (b < 365) buckets['180-364']++;
  else buckets['365+']++;
}
console.log('\ndeepest probe that returned anything, per station:');
for (const [k, v] of Object.entries(buckets)) console.log(`  ${k.padEnd(14)} ${String(v).padStart(2)}`);
