// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: how far back do 5-minute readings go? A request spans at most 8 days
// (any resolution, unless stats=summary), so reaching further means moving the
// window, not widening it. The hourly job assumes 8 days is all there is.
const BASE = 'https://lightning.ambientweather.net';
const box = new URLSearchParams({ '$publicBox[0][0]': -109.1, '$publicBox[0][1]': 37.0, '$publicBox[1][0]': -107.7, '$publicBox[1][1]': 37.6, '$limit': 40 });
const all = ((await (await fetch(`${BASE}/devices?${box}`)).json()).data || []).filter(x => x.macAddress && x.info?.slug);
console.log(`${all.length} stations in the box`);

const now = Date.now(), day = 86400e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const d10 = ms => new Date(ms).toISOString().slice(0, 10);

async function count(st, startMs, endMs, res, extra) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: Math.round(startMs), end: Math.round(endMs), limit: 5000, res, ...(extra || {}) });
  for (let k = 1; k <= 3; k++) {
    const r = await fetch(`${BASE}/device-data?${p}`);
    if (r.status === 429 || r.status === 503) { await sleep(5000 * k); continue; }
    let a = []; try { const j = await r.json(); a = Array.isArray(j) ? j : j.data || []; } catch {}
    return { status: r.status, n: a.length };
  }
  return { status: 'throttled', n: 0 };
}

// how old is each station? the summary reach says which ones are worth asking
console.log('\n== how far back each station has daily summaries ==');
const picks = [];
for (const st of all.slice(0, 12)) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: now - 6 * 365 * day, end: now, limit: 5000, res: 1440, stats: 'summary' });
  const r = await fetch(`${BASE}/device-data?${p}`);
  let a = []; try { const j = await r.json(); a = Array.isArray(j) ? j : j.data || []; } catch {}
  const ts = a.map(x => x.dateutc).filter(Boolean).sort((x, y) => x - y);
  const back = ts.length ? Math.round((now - ts[0]) / day) : 0;
  console.log(`  ${(st.info?.name || '?').slice(0, 26).padEnd(27)} ${String(a.length).padStart(4)} days, oldest ${ts.length ? d10(ts[0]) : '-'} (${back} days back)`);
  if (back > 400) picks.push({ st, back });
  await sleep(400);
}

// ── walk 5-minute readings back, 8 days at a time, on the oldest stations ──
const chosen = picks.sort((a, b) => b.back - a.back).slice(0, 3);
for (const { st, back } of chosen) {
  console.log(`\n== 5-minute readings walking back: ${st.info.name} (summaries reach ${back} days) ==`);
  let lastGood = 0;
  for (const k of [0, 8, 16, 24, 32, 40, 60, 90, 120, 180, 270, 365]) {
    const end = now - k * day, start = end - 8 * day;
    const { status, n } = await count(st, start, end, 5);
    console.log(`  ${String(k).padStart(3)}-${String(k + 8).padStart(3)} days back (${d10(start)}): HTTP ${status}, ${String(n).padStart(4)} readings`);
    if (n > 0) lastGood = k + 8; else break;
    await sleep(400);
  }
  console.log(`  -> 5-minute readings reach back at least ${lastGood} days`);
}
