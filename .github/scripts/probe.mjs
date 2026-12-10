// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: confirm the exact limits the fixed scripts will send are served,
// and that the old hardcoded 2000 is still refused, from this runner, right now.
const BASE = 'https://lightning.ambientweather.net';
const q = new URLSearchParams({ '$publicBox[0][0]': -109.1, '$publicBox[0][1]': 37.0, '$publicBox[1][0]': -107.7, '$publicBox[1][1]': 37.6, '$limit': 10 });
const all = ((await (await fetch(`${BASE}/devices?${q}`)).json()).data || []).filter(x => x.macAddress && x.info?.slug);
const st = all[0];
console.log('station:', st.info.name);
const now = Date.now(), day = 86400e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function hit(label, limit, res, days, extra) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: Math.round(now - days * day), end: Math.round(now), limit, res, ...(extra || {}) });
  const r = await fetch(`${BASE}/device-data?${p}`);
  let n = 0; try { const j = await r.json(); n = (Array.isArray(j) ? j : j.data || []).length; } catch {}
  const full = n >= limit ? '  <-- CAME BACK FULL' : '';
  console.log(`  ${label.padEnd(30)} limit ${String(limit).padStart(4)}  HTTP ${r.status}  ${String(n).padStart(4)} records${full}`);
  await sleep(400);
  return r.status;
}

console.log('\n== what the fixed scripts will send ==');
await hit('hourly, 1.5-day catch-up', 532, 5, 1.5);
await hit('hourly, full 6-day window', 1828, 5, 6);
await hit('daily, 3-day run', 54, 1440, 4, { stats: 'summary' });
await hit('daily, 10-day fill', 61, 1440, 11, { stats: 'summary' });
await hit('daily, 365-day rebuild', 416, 1440, 366, { stats: 'summary' });

console.log('\n== what they send today ==');
const a = await hit('hourly, hardcoded', 2000, 5, 6);
const b = await hit('daily, hardcoded', 2000, 1440, 4, { stats: 'summary' });
console.log(`\nold value still refused: ${a === 403 && b === 403 ? 'yes, both 403' : `no -- hourly ${a}, daily ${b}`}`);
