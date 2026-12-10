// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: 5-minute readings run out between 48 and 60 days back (Bob/Teri).
// Pin the day, and check whether every live station shares the same wall.
const BASE = 'https://lightning.ambientweather.net';
const box = new URLSearchParams({ '$publicBox[0][0]': -109.1, '$publicBox[0][1]': 37.0, '$publicBox[1][0]': -107.7, '$publicBox[1][1]': 37.6, '$limit': 40 });
const all = ((await (await fetch(`${BASE}/devices?${box}`)).json()).data || []).filter(x => x.macAddress && x.info?.slug);

const now = Date.now(), day = 86400e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const d10 = ms => new Date(ms).toISOString().slice(0, 10);

async function readings(st, startMs, endMs) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: Math.round(startMs), end: Math.round(endMs), limit: 5000, res: 5 });
  for (let k = 1; k <= 3; k++) {
    const r = await fetch(`${BASE}/device-data?${p}`);
    if (r.status === 429 || r.status === 503) { await sleep(5000 * k); continue; }
    let a = []; try { const j = await r.json(); a = Array.isArray(j) ? j : j.data || []; } catch {}
    return a.length;
  }
  return -1;
}
// one calendar day, k days back
const dayBack = (st, k) => readings(st, now - (k + 1) * day, now - k * day);

// live = reporting in the last 2 days
console.log('finding live stations...');
const live = [];
for (const st of all) {
  if (live.length >= 4) break;
  if (await dayBack(st, 1) > 100) live.push(st);
  await sleep(300);
}
console.log(`${live.length} live stations: ${live.map(s => s.info.name).join(', ')}`);

for (const st of live) {
  console.log(`\n== ${st.info.name} ==`);
  // bracket by halving: lo has readings, hi does not
  let lo = 1, hi = 400;
  if (await dayBack(st, hi) > 0) { console.log('  still has readings 400 days back'); continue; }
  await sleep(300);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const n = await dayBack(st, mid);
    if (n > 0) lo = mid; else hi = mid;
    await sleep(350);
  }
  console.log(`  oldest day with 5-minute readings: ${lo} days back (${d10(now - lo * day)})`);
  console.log(`  first empty day:                   ${hi} days back (${d10(now - hi * day)})`);
  // confirm the edge is real and not one odd day
  const a = await dayBack(st, lo); await sleep(300);
  const b = await dayBack(st, hi); await sleep(300);
  const c = await dayBack(st, hi + 1); await sleep(300);
  console.log(`  check: ${lo}d=${a} readings, ${hi}d=${b}, ${hi + 1}d=${c}`);
}
