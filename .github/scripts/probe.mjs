// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: how far back does the feed actually hold data, at each resolution?
// The `limit` parameter is not the wall (2000 is refused, 2500 and 10000 are fine);
// retention is, and it has never been measured.
const BASE = 'https://lightning.ambientweather.net';
const q = new URLSearchParams({ '$publicBox[0][0]': -107.95, '$publicBox[0][1]': 37.2, '$publicBox[1][0]': -107.75, '$publicBox[1][1]': 37.35, '$limit': 5 });
const st = ((await (await fetch(`${BASE}/devices?${q}`)).json()).data || []).find(x => (x.info?.name || '').includes('Perins Canyon') && x.macAddress && x.info?.slug);
console.log('station:', st.info.name);
const now = Date.now(), day = 86400e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const d10 = ms => new Date(ms).toISOString().slice(0, 10);

async function get(startMs, endMs, res, limit, extra) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: Math.round(startMs), end: Math.round(endMs), limit, res, ...(extra || {}) });
  for (let k = 1; k <= 3; k++) {
    const r = await fetch(`${BASE}/device-data?${p}`);
    if (r.status === 429 || r.status === 503) { await sleep(5000 * k); continue; }
    let a = []; try { const j = await r.json(); a = Array.isArray(j) ? j : j.data || []; } catch {}
    const ts = a.map(x => x.dateutc).filter(Boolean).sort((x, y) => x - y);
    return { status: r.status, n: a.length, first: ts[0], last: ts[ts.length - 1] };
  }
  return { status: 'throttled', n: 0 };
}

// ── 1. ask for everything, at each resolution ──
console.log('\n== one request reaching back 6 years (limit 10000) ==');
for (const [label, res, extra] of [['daily summary', 1440, { stats: 'summary' }], ['daily', 1440, null], ['hourly', 60, null], ['30-min', 30, null], ['5-min', 5, null]]) {
  const r = await get(now - 6 * 365 * day, now, res, 10000, extra);
  console.log(`  ${label.padEnd(14)} HTTP ${r.status}, ${String(r.n).padStart(5)} records, ${r.first ? d10(r.first) + ' to ' + d10(r.last) : 'nothing'}`);
  await sleep(500);
}

// ── 2. the oldest day the feed will serve: ask for one month at a time, going back ──
console.log('\n== daily summary, one month at a time, walking back ==');
let emptyRun = 0;
for (let m = 0; m < 80 && emptyRun < 3; m++) {
  const end = now - m * 30 * day, start = end - 30 * day;
  const r = await get(start, end, 1440, 500, { stats: 'summary' });
  const tag = r.n ? `${String(r.n).padStart(2)} records, ${d10(r.first)} to ${d10(r.last)}` : 'empty';
  if (m % 3 === 0 || !r.n) console.log(`  ${String(m * 30).padStart(4)} days back (from ${d10(start)}): HTTP ${r.status}, ${tag}`);
  emptyRun = r.n ? 0 : emptyRun + 1;
  await sleep(400);
}

// ── 3. the same question for 5-minute data, in days ──
console.log('\n== 5-minute, one day at a time, walking back ==');
emptyRun = 0;
for (let k = 0; k < 20 && emptyRun < 3; k++) {
  const end = now - k * day, start = end - day;
  const r = await get(start, end, 5, 500, null);
  console.log(`  ${String(k).padStart(2)} days back (${d10(start)}): HTTP ${r.status}, ${r.n} records`);
  emptyRun = r.n ? 0 : emptyRun + 1;
  await sleep(400);
}
