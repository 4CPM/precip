// 4 Corners Precip Map – nightly history archive.
//
// Runs on GitHub's servers (see .github/workflows/history.yml). It lists every
// public Ambient Weather Network station within 500 miles of the Four Corners
// Monument, asks the public Ambient feed for each station's readings, and works
// out each day's rain: the day's highest value of the station's daily rain counter
// (from the feed's daily summaries), which resets at the station's local midnight. Results go in history/ (format 2):
//   history/stations.json   { v: 2, list: [[device address, lat, lon, name, dashboard address, time zone], ...] }
//                           a station's place in the list is its number; stations are only ever added
//   history/YYYY-MM.json    { v: 2, month, days: [dates built], rows: [[station number, rain for day 1, day 2, ...], ...] }
//                           rain in hundredths of an inch (37 = 0.37 in), null where the station has no reading
//   history/index.json      { through, months: { 'YYYY-MM': [dates built] } }
// The map reads these files instead of asking Ambient station by station.
//
// DAYS (environment) = how many days back to rebuild, ending yesterday (Denver).
// Nightly runs rebuild the last 3 days to pick up late readings; the first run
// backfills a year with DAYS=365. A run also reaches back to the earliest day of
// the last 10 that the archive has not built yet, so a night that failed (GitHub
// down, Ambient down, the runner cut off) is made up by the next run.

import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = process.env.AWN_BASE || 'https://lightning.ambientweather.net';
const OUT = process.env.OUT_DIR || 'history';
const DAYS = Math.max(1, Math.min(366, +(process.env.DAYS || 3)));
const PAR = +(process.env.PAR || 24);                 // requests at a time
const CENTER = { lat: 36.99898, lon: -109.04517 };    // Four Corners Monument
const MAX_MI = 500;
const CELL_LAT = 1.0, CELL_LON = 1.2;                 // same cells as the map
const TZ = 'America/Denver';

const toRad = x => x * Math.PI / 180;
const miles = (a1, o1, a2, o2) => {
  const dl = toRad(a2 - a1), dn = toRad(o2 - o1);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * Math.sin(dn / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ── dates ──
const fmtCache = new Map();
function localDay(ms, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    try { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }); }
    catch { f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }); }
    fmtCache.set(tz, f);
  }
  return f.format(ms);
}
const addDays = (ds, n) => new Date(Date.parse(ds + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
function denverMidnight(ds) {   // ms of 00:00 Denver time on date ds
  for (const off of [6, 7]) { const t = Date.parse(ds + 'T00:00:00Z') + off * 3600e3; if (localDay(t, TZ) === ds && localDay(t - 3600e3, TZ) !== ds) return t; }
  return Date.parse(ds + 'T07:00:00Z');
}

// what went wrong, counted by reason, so a failure names itself in the log
function tally() {
  const m = new Map();
  return {
    add(e) {
      let k;
      if (e && e.name === 'AbortError') k = 'timed out after 30s';
      else if (e && e.message) {
        k = String(e.message).slice(0, 60);
        // 'fetch failed' on its own says nothing; the cause carries the real reason
        const c = e.cause;
        if (c) k += ' (' + String(c.code || c.message || c).slice(0, 40) + ')';
      } else k = 'unknown';
      m.set(k, (m.get(k) || 0) + 1);
    },
    get total() { let n = 0; for (const v of m.values()) n += v; return n; },
    report() {
      return [...m.entries()].sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${v}\u00d7 ${k}`).join(', ');
    }
  };
}

// ── staying under Ambient's rate limit ──
// Ambient caps how fast one server may ask, and answers anything over the cap with
// HTTP 429 and a Cloudflare page (Nov 22 2026: 48 cells and 4,787 stations lost).
// Backing off only the request that was refused does not help, because the other
// workers keep the rate just as high. So this does two things: a 429 parks every
// worker for the cooldown Ambient asks for, and the pace of new requests is set
// globally and tightened each time one is refused, loosening again once a long run
// of requests has gone through. The job ends up running at whatever rate Ambient
// will take, instead of a fixed rate that is either too slow or gets half the day
// thrown away.
let gateUntil = 0, gateCount = 0, gateMs = 0;
let minGap = 0, nextAt = 0, okRun = 0;      // ms between request starts, 0 = no pacing
const MAX_GAP = 160;                        // never slower than 6 requests a second

function slower() { minGap = Math.min(MAX_GAP, minGap ? minGap * 1.4 : 15); okRun = 0; }
function faster() { if (++okRun >= 40 && minGap) { minGap = minGap < 8 ? 0 : minGap * 0.85; okRun = 0; } }
function hold(ms) {
  const t = Date.now() + ms;
  if (t > gateUntil) { gateMs += t - Math.max(gateUntil, Date.now()); gateUntil = t; }
  gateCount++;
}
async function pace() {
  for (let w = gateUntil - Date.now(); w > 0; w = gateUntil - Date.now()) await sleep(Math.min(w, 250));
  if (!minGap) return;
  const t = Math.max(Date.now(), nextAt);   // claim the next slot before any await, so workers queue
  nextAt = t + minGap;
  const w = t - Date.now();
  if (w > 0) await sleep(w);
}

// What this is, said plainly. In November 2026 Ambient answered a user-agent that
// named a robot with 403, so this claimed to be Chrome instead. On December 9 2026
// that inverted: the Chrome string is refused and the archive stopped. Measured from
// a runner on December 16, everything else identical -- none, `node`, `curl/8.5.0`
// and this string are all served; the Chrome string and one carrying a URL are not.
// So the feed does not refuse automation, it refuses a disguise. Do not put a URL in
// here, and do not dress this up as a browser again.
const UA = '4CornersPrecipMap/1.0 (rainfall archive; contact via site)';

// ── HTTP with retries ──
async function getJSON(url, tries = 6) {
  for (let k = 1; ; k++) {
    await pace();
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': UA } });
      clearTimeout(timer);
      if (r.status === 429 || r.status === 503) {
        const ra = Number(r.headers.get('retry-after'));
        slower();
        hold(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : Math.min(2000 * k, 30000));
        throw new Error('HTTP ' + r.status + ' (asked to slow down)');
      }
      faster();
      if (!r.ok) {
        let body = '';
        try { body = (await r.text()).replace(/\s+/g, ' ').slice(0, 120); } catch (e) {}
        throw new Error('HTTP ' + r.status + (body ? ': ' + body : ''));
      }
      return await r.json();
    } catch (e) {
      if (k >= tries) throw e;
      await sleep(400 * k + Math.random() * 400);
    } finally { clearTimeout(timer); }
  }
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } }));
}

// ── 1. station list ──
async function fetchBox(w, s, e, n, depth, seen) {
  const q = new URLSearchParams({ '$publicBox[0][0]': w, '$publicBox[0][1]': s, '$publicBox[1][0]': e, '$publicBox[1][1]': n, '$limit': 100 });
  const j = await getJSON(`${BASE}/devices?${q}`);
  const arr = j.data || [];
  if (arr.length >= 100 && depth < 6) {   // the feed returns at most 100 per box, so split full boxes
    const mx = (w + e) / 2, my = (s + n) / 2;
    await Promise.all([fetchBox(w, s, mx, my, depth + 1, seen), fetchBox(mx, s, e, my, depth + 1, seen),
                       fetchBox(w, my, mx, n, depth + 1, seen), fetchBox(mx, my, e, n, depth + 1, seen)]);
  } else for (const x of arr) seen.set(x.macAddress || x._id, x);
}
async function listStations() {
  const cells = [];
  for (let i = Math.floor((CENTER.lat - 8) / CELL_LAT); i <= Math.floor((CENTER.lat + 8) / CELL_LAT); i++)
    for (let j = Math.floor((CENTER.lon - 10) / CELL_LON); j <= Math.floor((CENTER.lon + 10) / CELL_LON); j++) {
      const lat = Math.min(Math.max(CENTER.lat, i * CELL_LAT), (i + 1) * CELL_LAT), lon = Math.min(Math.max(CENTER.lon, j * CELL_LON), (j + 1) * CELL_LON);
      if (miles(CENTER.lat, CENTER.lon, lat, lon) <= MAX_MI) cells.push([i, j]);
    }
  const seen = new Map();
  let failed = 0;
  const why = tally();
  await pool(cells, 8, async ([i, j]) => {
    try { await fetchBox(j * CELL_LON, i * CELL_LAT, (j + 1) * CELL_LON, (i + 1) * CELL_LAT, 0, seen); }
    catch (e) { failed++; why.add(e); }
  });
  const out = [];
  for (const x of seen.values()) {
    const co = x.info?.coords?.geo?.coordinates;
    if (!co || !x.macAddress || !x.info?.slug) continue;
    const lat = co[1], lon = co[0];
    if (miles(CENTER.lat, CENTER.lon, lat, lon) > MAX_MI) continue;
    const last = x.lastData?.dateutc;
    out.push({ mac: x.macAddress, key: x.info.slug, lat: +lat.toFixed(5), lon: +lon.toFixed(5),
      name: ((x.public && x.public.name) || x.info.name || 'Ambient station').trim(), tz: x.tz?.name || TZ, last, hasRain: x.lastData?.dailyrainin != null });
  }
  return { stations: out, cells: cells.length, failed, why };
}

// ── 2. one station's daily totals ──
// Plain requests only return about the last 8 days, so this asks for the feed's
// daily summaries (res=1440, stats=summary): one record per day for up to a year,
// each field given as { h: high, l: low, ... }. The day's rain is the high of the
// daily rain counter. A record's dateutc is the start of its day; 3 hours are
// added before reading the local date so time-zone edges can't shift it.
let truncated = 0;                                     // answers that came back exactly full
async function stationDays(st, first, last) {
  const dayMax = new Map();
  const start = denverMidnight(first) - 86400e3, end = Math.min(Date.now(), denverMidnight(addDays(last, 1)) + 3 * 3600e3);
  // `limit` follows the period asked for rather than being written in: one record
  // per day, plus room. A round 2,000 is what Ambient began refusing on December 9
  // 2026 (HTTP 403 from a datacenter, the same request served from a browser), and
  // this job was sending it to fetch three records. A number that tracks the period
  // is always above what the period can hold, so a full answer means we were cut
  // off -- the feed truncates to exactly `limit` and says nothing.
  const limit = Math.ceil((end - start) / 86400e3) + 50;
  const q = new URLSearchParams({ macAddress: st.mac, dataKey: st.key, start: Math.round(start), end: Math.round(end), limit, res: 1440, stats: 'summary' });
  const j = await getJSON(`${BASE}/device-data?${q}`);
  const arr = Array.isArray(j) ? j : (j.data || []);
  if (arr.length >= limit) truncated++;
  // The day's rain is how far the station's daily counter ROSE, not where it sat.
  // dailyrainin is a running total that resets at the station's local midnight, so
  // for a working gauge the low is 0 and the high is the day's rain -- the same
  // number either way. A gauge whose counter freezes sits at one value all day, and
  // reading the high alone records that much rain every day for as long as it stays
  // stuck: on December 10 2026, 131 stations were doing this, one of them adding
  // 4.62 in a day from a counter that had not moved since before December 7, and the
  // hourly archive (which has always measured the rise) correctly showed zero for
  // all of them. high - low is zero for a frozen counter and unchanged for a healthy
  // one. It does not help a gauge whose counter genuinely jumps -- that is what the
  // map's flagging is for -- nor a counter that resets mid-day, where rain after the
  // reset is still missed; the hourly archive handles that case and this does not.
  for (const x of arr) {
    const r = x.dailyrainin;
    const v = r && typeof r === 'object'
      ? (r.h == null ? null : +r.h - (+r.l || 0))
      : r;
    if (v == null || x.dateutc == null) continue;
    const ds = localDay(x.dateutc + 3 * 3600e3, st.tz);
    if (ds < first || ds > last) continue;
    if (!(dayMax.get(ds) >= +v)) dayMax.set(ds, +v);
  }
  return dayMax;
}

// ── 3. files ──
async function readJSON(f, fallback) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return fallback; } }
const monthDays = m => { const [y, mo] = m.split('-').map(Number), n = new Date(Date.UTC(y, mo, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`); };

// the earliest of the last 10 days that no month file has built yet (null when there is none)
async function earliestMissing(yesterday) {
  const idx = await readJSON(path.join(OUT, 'index.json'), null), months = (idx && idx.months) || {};
  if (!idx) return null;   // first run: DAYS says how far back to go
  for (let k = 9; k >= 0; k--) { const d = addDays(yesterday, -k); if (!(months[d.slice(0, 7)] || []).includes(d)) return d; }
  return null;
}

async function main() {
  const yesterday = addDays(localDay(Date.now(), TZ), -1);
  let first = addDays(yesterday, -(DAYS - 1));
  const missing = await earliestMissing(yesterday);
  if (missing && missing < first) { log(`${missing} is not in the archive yet; reaching back to it`); first = missing; }
  if (process.env.TOPUP && !missing) {
    const idx = await readJSON(path.join(OUT, 'index.json'), null);
    if (idx && idx.through >= yesterday) { log(`Archive is current through ${idx.through}; nothing to do.`); return; }
  }
  log(`Rebuilding ${first} to ${yesterday} from ${BASE}`);
  if (process.env.PLAN_ONLY) return;

  const { stations, cells, failed, why } = await listStations();
  log(`Station list: ${stations.length} stations with rain gauges and dashboards from ${cells} cells (${failed} cells failed)`);
  if (failed) log(`  cell failures: ${why.report()}`);
  if (!stations.length) {
    console.error(`No stations returned from ${cells} cells. What came back: ${why.report() || 'nothing recorded'}`);
    console.error('Ambient may be refusing requests from this server.');
    process.exit(1);
  }

  // skip stations that stopped reporting before the period began
  const active = stations.filter(s => s.hasRain && (!s.last || s.last >= denverMidnight(first) - 2 * 86400e3));
  log(`${active.length} stations reported during the period; fetching their readings, ${PAR} at a time`);

  const results = new Map();
  let done = 0, errs = 0, lastLog = Date.now();
  const stWhy = tally();
  const t0 = Date.now();
  await pool(active, PAR, async st => {
    try { results.set(st.mac, await stationDays(st, first, yesterday)); } catch (e) { errs++; stWhy.add(e); }
    done++;
    if (Date.now() - lastLog > 30000) { lastLog = Date.now(); log(`  ${done} of ${active.length} stations (${errs} failed)`); }
  });
  log(`Fetched ${done} stations in ${Math.round((Date.now() - t0) / 1000)} s; ${errs} failed`);
  if (errs) log(`  station failures: ${stWhy.report()}`);
  // A period that comes back exactly full was probably cut short, and the feed
  // gives no sign of it. Days would go quietly missing, so say so loudly.
  if (truncated) console.error(`WARNING: ${truncated} stations came back exactly full -- days may be missing. Ambient may have capped how many it will return; check before trusting these totals.`);
  if (gateCount) log(`  asked to slow down ${gateCount} times; waited ${Math.round(gateMs / 1000)} s; managed ${(done / Math.max(1, (Date.now() - t0) / 1000)).toFixed(1)} stations a second`);
  if (errs > active.length / 2) {
    console.error(`More than half the stations failed; not writing files. What came back: ${stWhy.report()}`);
    process.exit(1);
  }

  await fs.mkdir(OUT, { recursive: true });
  // station list: keep stations seen before, update the rest
  const sf = path.join(OUT, 'stations.json');
  let sj = await readJSON(sf, null);
  if (!sj || sj.v !== 2) sj = { v: 2, list: [] };
  const num = new Map(sj.list.map((r, i) => [r[0], i]));
  for (const s of stations) {
    const row = [s.mac, s.lat, s.lon, s.name, s.key, s.tz];
    if (num.has(s.mac)) sj.list[num.get(s.mac)] = row; else { num.set(s.mac, sj.list.length); sj.list.push(row); }
  }
  sj.updated = new Date().toISOString();
  sj.note = 'Daily rain totals from public Ambient Weather Network stations, collected nightly for the 4 Corners Precip Map. Readings are unofficial and unverified.';
  await fs.writeFile(sf, JSON.stringify(sj));

  // month files: set every rebuilt day for every station fetched
  const days = []; for (let d = first; d <= yesterday; d = addDays(d, 1)) days.push(d);
  const months = [...new Set(days.map(d => d.slice(0, 7)))];
  for (const m of months) {
    const f = path.join(OUT, m + '.json');
    let mj = await readJSON(f, null);
    if (!mj || mj.v !== 2) mj = { v: 2, month: m, days: [], rows: [] };
    const all = monthDays(m), idx = new Map(all.map((d, i) => [d, i]));
    const byNum = new Map(mj.rows.map(r => [r[0], r]));
    const built = new Set(mj.days);
    for (const d of days) if (d.startsWith(m)) built.add(d);
    for (const [mac, dm] of results) {
      const n = num.get(mac);
      const row = byNum.get(n) || [n, ...Array(all.length).fill(null)];
      for (const d of days) if (d.startsWith(m)) { const v = dm.get(d); row[1 + idx.get(d)] = v == null ? null : Math.round(v * 100); }
      if (row.slice(1).some(v => v != null)) byNum.set(n, row); else byNum.delete(n);
    }
    mj.rows = [...byNum.values()].sort((a, b) => a[0] - b[0]);
    mj.days = [...built].sort();
    mj.updated = new Date().toISOString();
    await fs.writeFile(f, JSON.stringify(mj));
    log(`Wrote ${f}: ${mj.rows.length} stations, ${mj.days.length} days built`);
  }
  // index of months available
  const names = (await fs.readdir(OUT)).filter(n => /^\d{4}-\d{2}\.json$/.test(n)).map(n => n.slice(0, 7)).sort();
  const index = { updated: new Date().toISOString(), through: yesterday, months: {} };
  for (const m of names) { const mj = await readJSON(path.join(OUT, m + '.json'), null); if (mj && mj.v === 2) index.months[m] = mj.days; }
  index.v = 2;
  await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify(index));
  log('Done.');
}
main().catch(e => { console.error(e); process.exit(1); });
