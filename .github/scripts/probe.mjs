// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 10 2026: sweeping `limit` to find the cap above which Ambient answers 403.
const BASE = 'https://lightning.ambientweather.net';
const q = new URLSearchParams({ '$publicBox[0][0]': -107.95, '$publicBox[0][1]': 37.2, '$publicBox[1][0]': -107.75, '$publicBox[1][1]': 37.35, '$limit': 5 });
const st = ((await (await fetch(`${BASE}/devices?${q}`)).json()).data || []).find(x => (x.info?.name || '').includes('Perins Canyon') && x.macAddress && x.info?.slug);
console.log('station:', st.info.name);
const now = Date.now(), day = 86400e3;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
async function hit(limit, res, days, ua) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: now - days * day, end: now, limit, res });
  const r = await fetch(`${BASE}/device-data?${p}`, ua ? { headers: { 'user-agent': UA } } : undefined);
  let n = 0; try { const j = await r.json(); n = (Array.isArray(j) ? j : j.data || []).length; } catch {}
  return { status: r.status, n };
}

// 1. where is the cap?
console.log('\n== limit sweep (res=5, 8 days, plain UA) ==');
for (const limit of [2000, 1500, 1200, 1100, 1024, 1000, 999, 900, 800, 500, 288]) {
  const { status, n } = await hit(limit, 5, 8, false);
  console.log(`  limit ${String(limit).padStart(4)}: HTTP ${status}, ${n} records`);
  await new Promise(r => setTimeout(r, 300));
}

// 2. does the Chrome user-agent change anything at the cap?
console.log('\n== same limits with the Chrome user-agent the scripts send ==');
for (const limit of [2000, 1000, 800]) {
  const { status, n } = await hit(limit, 5, 8, true);
  console.log(`  limit ${String(limit).padStart(4)}: HTTP ${status}, ${n} records`);
  await new Promise(r => setTimeout(r, 300));
}

// 3. is it the limit value itself, or the number of records the window implies?
console.log('\n== limit 1000, widening window (res=5) ==');
for (const days of [1, 2, 4, 6, 8]) {
  const { status, n } = await hit(1000, 5, days, false);
  console.log(`  ${days} days: HTTP ${status}, ${n} records`);
  await new Promise(r => setTimeout(r, 300));
}
