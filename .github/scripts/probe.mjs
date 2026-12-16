// One-off check of the public Ambient feed. Prints what comes back; writes nothing.
// Dec 16 2026: the Chrome user-agent is still refused, no user-agent is served.
// Before changing the scripts, find out whether an agent that says truthfully what
// this is gets through, so the choice is not between one tested and one guessed.
const BASE = 'https://lightning.ambientweather.net';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const box = new URLSearchParams({ '$publicBox[0][0]': -109.1, '$publicBox[0][1]': 37.0, '$publicBox[1][0]': -107.7, '$publicBox[1][1]': 37.6, '$limit': 10 });
const all = ((await (await fetch(`${BASE}/devices?${box}`)).json()).data || []).filter(x => x.macAddress && x.info?.slug);
const st = all[0];
console.log('using:', st.info.name);
const now = Date.now(), day = 86400e3;

async function hit(label, ua) {
  const p = new URLSearchParams({ macAddress: st.macAddress, dataKey: st.info.slug, start: Math.round(now - 2 * day), end: Math.round(now), limit: 500, res: 5 });
  const r = await fetch(`${BASE}/device-data?${p}`, ua === null ? undefined : { headers: { 'user-agent': ua } });
  let n = 0; try { const j = await r.json(); n = (Array.isArray(j) ? j : j.data || []).length; } catch {}
  console.log(`  ${label.padEnd(46)} HTTP ${r.status}  ${n} records`);
  await sleep(700);
}

console.log('\n== user-agent, everything else identical ==');
await hit('none', null);
await hit('4CPM-archive/1.0 (+https://4cpm.github.io/precip/)', '4CPM-archive/1.0 (+https://4cpm.github.io/precip/)');
await hit('4CornersPrecipMap/1.0 (rainfall archive; contact via site)', '4CornersPrecipMap/1.0 (rainfall archive; contact via site)');
await hit('node', 'node');
await hit('curl/8.5.0', 'curl/8.5.0');
await hit('Chrome 131 (what the scripts send now)', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
