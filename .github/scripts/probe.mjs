// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 11 2026: every station came back 403 on the 01:42Z daily run, with a limit of
// 54 -- nothing like the 2000 that was refused on Dec 9. Find what still works.
const BASE = 'https://lightning.ambientweather.net';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const box = new URLSearchParams({ '$publicBox[0][0]': -109.1, '$publicBox[0][1]': 37.0, '$publicBox[1][0]': -107.7, '$publicBox[1][1]': 37.6, '$limit': 10 });
const dr = await fetch(`${BASE}/devices?${box}`);
console.log(`station list: HTTP ${dr.status}`);
let all = [];
try { all = ((await dr.json()).data || []).filter(x => x.macAddress && x.info?.slug); } catch {}
console.log(`stations found: ${all.length}`);
if (!all.length) { console.log('cannot go on without a station'); process.exit(0); }
const st = all[0];
console.log('using:', st.info.name);

const now = Date.now(), day = 86400e3;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
async function hit(label, opts) {
  const { limit = 500, res = 5, days = 2, extra, ua = true, headers } = opts || {};
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: Math.round(now - days * day), end: Math.round(now), limit, res, ...(extra || {}) });
  const h = {};
  if (ua) h['user-agent'] = UA;
  Object.assign(h, headers || {});
  const r = await fetch(`${BASE}/device-data?${p}`, Object.keys(h).length ? { headers: h } : undefined);
  let n = 0; try { const j = await r.json(); n = (Array.isArray(j) ? j : j.data || []).length; } catch {}
  console.log(`  ${label.padEnd(38)} HTTP ${r.status}  ${n} records`);
  await sleep(600);
  return r.status;
}

console.log('\n== does anything get through at all? ==');
await hit('limit 500, res 5, chrome UA', {});
await hit('limit 500, res 5, no UA header', { ua: false });
await hit('limit 54, res 1440 summary (daily job)', { limit: 54, res: 1440, days: 4, extra: { stats: 'summary' } });
await hit('limit 532, res 5 (hourly job)', { limit: 532, days: 1.5 });
await hit('limit 1, res 5', { limit: 1 });
await hit('limit 288, res 5, one day', { limit: 288, days: 1 });

console.log('\n== with the headers a browser sends ==');
const bh = { 'accept': 'application/json, text/plain, */*', 'accept-language': 'en-US,en;q=0.9', 'origin': 'https://ambientweather.net', 'referer': 'https://ambientweather.net/' };
await hit('limit 500 + accept/origin/referer', { headers: bh });
await hit('limit 54 summary + those headers', { limit: 54, res: 1440, days: 4, extra: { stats: 'summary' }, headers: bh });

console.log('\n== is the station list still fine? ==');
const d2 = await fetch(`${BASE}/devices?${box}`);
console.log(`  /devices: HTTP ${d2.status}`);
