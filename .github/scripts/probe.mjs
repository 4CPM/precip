// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: binary-search the exact `limit` above which Ambient answers 403,
// and check whether the cap is the same at every resolution.
const BASE = 'https://lightning.ambientweather.net';
const q = new URLSearchParams({ '$publicBox[0][0]': -107.95, '$publicBox[0][1]': 37.2, '$publicBox[1][0]': -107.75, '$publicBox[1][1]': 37.35, '$limit': 5 });
const st = ((await (await fetch(`${BASE}/devices?${q}`)).json()).data || []).find(x => (x.info?.name || '').includes('Perins Canyon') && x.macAddress && x.info?.slug);
console.log('station:', st.info.name);
const now = Date.now(), day = 86400e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function hit(limit, res = 5, days = 8, extra) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: now - days * day, end: now, limit, res, ...(extra || {}) });
  for (let k = 1; k <= 3; k++) {
    const r = await fetch(`${BASE}/device-data?${p}`);
    if (r.status === 429 || r.status === 503) { await sleep(5000 * k); continue; }   // not an answer about the cap
    let n = 0; try { const j = await r.json(); n = (Array.isArray(j) ? j : j.data || []).length; } catch {}
    return { status: r.status, n };
  }
  return { status: 'throttled', n: 0 };
}

// ── 1. binary search: largest limit the feed still answers ──
console.log('\n== binary search between 1500 (known good) and 2000 (known refused) ==');
let lo = 1500, hi = 2000;              // lo answers, hi refuses
while (hi - lo > 1) {
  const mid = Math.floor((lo + hi) / 2);
  const { status, n } = await hit(mid);
  console.log(`  limit ${String(mid).padStart(4)}: HTTP ${status}, ${n} records`);
  if (status === 200) lo = mid; else hi = mid;
  await sleep(400);
}
console.log(`\n  highest limit answered: ${lo}`);
console.log(`  lowest limit refused:   ${hi}`);

// ── 2. is that boundary steady, or did one request just happen to fail? ──
console.log('\n== the boundary, five times each ==');
for (const limit of [lo, hi]) {
  const got = [];
  for (let i = 0; i < 5; i++) { const { status } = await hit(limit); got.push(status); await sleep(400); }
  console.log(`  limit ${String(limit).padStart(4)}: ${got.join(' ')}`);
}

// ── 3. far over the line, to confirm it is a ceiling and not a fluke ──
console.log('\n== well above the line ==');
for (const limit of [2500, 5000, 10000]) {
  const { status, n } = await hit(limit);
  console.log(`  limit ${String(limit).padStart(5)}: HTTP ${status}, ${n} records`);
  await sleep(400);
}

// ── 4. same cap at every resolution? the two archive jobs use different ones ──
console.log('\n== the boundary at each resolution the jobs use ==');
for (const [label, res, extra] of [['5-min (hourly job)', 5, null], ['daily summary (daily job)', 1440, { stats: 'summary' }], ['hourly', 60, null], ['30-min', 30, null]]) {
  const a = await hit(lo, res, 8, extra); await sleep(400);
  const b = await hit(hi, res, 8, extra); await sleep(400);
  console.log(`  ${label.padEnd(26)} limit ${lo}: HTTP ${a.status}   limit ${hi}: HTTP ${b.status}`);
}
