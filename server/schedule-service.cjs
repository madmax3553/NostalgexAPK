#!/usr/bin/env node
// StaticGroot Schedule Service: builds every Broadcast Week from Jellyfin and publishes it.
// TVs read the channel setup, the days and the station clock from here. They never build a day.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PlaybackProfiles } = require('./playback-profiles.cjs');
const { FailureLog } = require('./failure-log.cjs');
const {
  fetchJellyfinLibrary,
  buildBroadcastWeek,
  currentMondayDate,
  localDateTimeUnix,
  addDays,
  utcOffsetMinutes,
} = require('./weekly-scheduler.cjs');
const { buildDigest, renderWebGuide } = require('./web-guide.cjs');

const HISTORY_DAYS = 30;
const DAY_FILE = /^\d+_(\d{4}-\d{2}-\d{2})\.json$/;
const TV_BUILD_REFUSED = 'Days are built by the schedule service, not by TVs';

function refuse(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

class StationStore {
  constructor(directory) {
    this.directory = directory;
    fs.mkdirSync(directory, { recursive: true });
  }
  stationPath(station) {
    if (!/^[a-f0-9]{64}$/.test(station)) throw new Error('Invalid station id');
    const dir = path.join(this.directory, station);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  read(file) { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; }
  setup(station) {
    const saved = this.read(path.join(this.stationPath(station), 'setup.json'));
    if (saved) return saved;
    throw refuse('Schedule not built yet', 503);
  }
  updateSetup(station, proposal) {
    const saved = this.setup(station);
    if (proposal.version !== saved.version) { const error = new Error('Setup changed; reload before saving'); error.status = 409; throw error; }
    if (!Array.isArray(proposal.channels) || proposal.channels.length !== saved.channels.length ||
        proposal.channels.some((c, i) => c.id !== saved.channels[i].id || typeof c.enabled !== 'boolean'))
      throw new Error('Only channel enabled flags may be changed');
    const value = { ...saved, version: saved.version + 1,
      channels: saved.channels.map((c, i) => ({ ...c, enabled: proposal.channels[i].enabled })) };
    const file = path.join(this.stationPath(station), 'setup.json');
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 }); fs.renameSync(tmp, file);
    return value;
  }
  // Older apps post channels they derived from their own library. The service owns the channel
  // list now, so nothing is added and the saved setup is what they get back.
  addChannels(station) {
    return this.setup(station);
  }
  // The library revision lets TVs agree on when to reload from Jellyfin. The stamp is a content
  // hash each TV computes from its own load. Same stamp: nothing changed. Different stamp: the
  // revision goes up, and every TV that sees a newer revision reloads and posts its own stamp.
  library(station) {
    return this.read(path.join(this.stationPath(station), 'library.json')) ||
      { revision: 0, stamp: '', itemCount: 0, updatedAt: 0 };
  }
  setLibrary(station, proposal) {
    const stamp = proposal && proposal.stamp;
    if (typeof stamp !== 'string' || stamp.length < 1 || stamp.length > 128 ||
        !Number.isSafeInteger(proposal.itemCount) || proposal.itemCount < 0) throw new Error('Invalid library');
    const current = this.library(station);
    if (current.stamp === stamp) return current;
    const value = { revision: current.revision + 1, stamp, itemCount: proposal.itemCount, updatedAt: Date.now() };
    const file = path.join(this.stationPath(station), 'library.json');
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return value;
  }
  activeDir(station, setup = this.setup(station)) {
    return setup.generation ? path.join(this.stationPath(station), `generation-${setup.generation}`) : this.stationPath(station);
  }
  day(station, channelId, dayKey, proposal) {
    if (!Number.isSafeInteger(channelId) || channelId < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey))
      throw new Error('Invalid channel or day');
    const saved = this.read(path.join(this.activeDir(station), `${channelId}_${dayKey}.json`));
    if (saved && Array.isArray(saved.blocks) && saved.blocks.length > 0) return saved;
    if (proposal) throw refuse(TV_BUILD_REFUSED, 403);
    return saved;
  }
  lifecycle(station) {
    return this.read(path.join(this.stationPath(station), 'lifecycle.json')) ||
      { updatedAt: null, comingSoon: [], leavingSoon: [], doNotSchedule: [] };
  }
  setLifecycle(station, body) {
    if (!body || typeof body !== 'object') throw new Error('Invalid lifecycle payload');
    const cleanList = (arr) => Array.isArray(arr) ? arr.slice(0, 500) : [];
    const value = {
      updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : new Date().toISOString(),
      comingSoon: cleanList(body.comingSoon),
      leavingSoon: cleanList(body.leavingSoon),
      doNotSchedule: cleanList(body.doNotSchedule),
    };
    const file = path.join(this.stationPath(station), 'lifecycle.json');
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return value;
  }
  weekState(station, weekStartDate) {
    return this.read(path.join(this.stationPath(station), 'weeks', `${weekStartDate}.json`));
  }
  // What a week is built from: where the week before it left off. Rebuilding a week starts from
  // the same place it started the first time, so no series skips episodes.
  weekStartState(station, weekStartDate) {
    const before = this.weekState(station, addDays(weekStartDate, -7));
    if (before?.end) return before.end;
    const own = this.weekState(station, weekStartDate);
    if (own?.start) return own.start;
    return { cursors: this.read(path.join(this.stationPath(station), 'cursors.json')) || {}, filmHistory: {} };
  }
  weekBuilt(station, weekStartDate) {
    const setup = this.read(path.join(this.stationPath(station), 'setup.json'));
    if (!setup) return false;
    const dir = this.activeDir(station, setup);
    return fs.existsSync(dir) && fs.readdirSync(dir).some((n) => DAY_FILE.exec(n)?.[1] === weekStartDate);
  }
  publishServerWeek(station, { week, start, items, commercials, timeZone }) {
    const stationDir = this.stationPath(station);
    const setupFile = path.join(stationDir, 'setup.json');
    const existingSetup = this.read(setupFile);
    // The built week is the channel list. A channel someone switched off stays off.
    const switchedOff = new Set((existingSetup?.channels || []).filter((c) => c.enabled === false).map((c) => c.id));
    const channels = week.channels.map((def) => ({ id: def.id, name: def.name, enabled: !switchedOff.has(def.id), definition: def }));
    const sameLineup = existingSetup &&
      existingSetup.channels.length === channels.length &&
      existingSetup.channels.every((c, i) => c.id === channels[i].id);
    const generation = (existingSetup?.generation || 0) + (sameLineup ? 0 : 1);
    const nextSetup = {
      version: (existingSetup?.version || 0) + 1,
      timeZone: timeZone || existingSetup?.timeZone || 'America/Edmonton',
      channels,
      generation,
    };
    const writeJson = (file, val) => {
      const tmp = `${file}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(val), { mode: 0o600 });
      fs.renameSync(tmp, file);
    };
    const dir = this.activeDir(station, nextSetup);
    fs.mkdirSync(dir, { recursive: true });
    for (const d of week.days) {
      writeJson(path.join(dir, `${d.channelId}_${d.dayKey}.json`),
        { schemaVersion: 1, channelId: d.channelId, dayKey: d.dayKey, publishedAt: Date.now(), blocks: d.blocks });
    }
    const end = { cursors: week.cursors, filmHistory: week.filmHistory };
    fs.mkdirSync(path.join(stationDir, 'weeks'), { recursive: true });
    writeJson(path.join(stationDir, 'weeks', `${week.weekStartDate}.json`),
      { weekStartDate: week.weekStartDate, builtAt: new Date().toISOString(), start, end });
    writeJson(setupFile, nextSetup);
    writeJson(path.join(stationDir, 'cursors.json'), week.cursors);
    writeJson(path.join(stationDir, 'week-meta.json'), {
      weekStartDate: week.weekStartDate,
      weekDates: week.weekDates,
      timeZone: nextSetup.timeZone,
      strips: week.strips,
      leavingSoon: week.leavingSoon,
      comingSoon: week.comingSoon,
      stats: week.stats,
      builtAt: new Date().toISOString(),
    });
    const catalogMap = {};
    for (const it of items) catalogMap[it.id] = it;
    writeJson(path.join(stationDir, 'catalog.json'), catalogMap);
    writeJson(path.join(stationDir, 'catalog-full.json'), { items, commercials, updatedAt: Date.now() });
    this.pruneHistory(station, week.weekStartDate);
    return {
      setup: nextSetup, weekStartDate: week.weekStartDate, daysPublished: week.days.length, stats: week.stats,
      generationChanged: !sameLineup,
    };
  }
  // Keeps a month: days and week records older than that go, in every generation.
  pruneHistory(station, weekStartDate) {
    const stationDir = this.stationPath(station);
    const cutoff = addDays(weekStartDate, -HISTORY_DAYS);
    const pruneDays = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const dayKey = DAY_FILE.exec(name)?.[1];
        if (dayKey && dayKey < cutoff) fs.rmSync(path.join(dir, name));
      }
    };
    pruneDays(stationDir);
    const active = path.basename(this.activeDir(station));
    for (const name of fs.readdirSync(stationDir)) {
      if (!/^generation-\d+$/.test(name)) continue;
      const dir = path.join(stationDir, name);
      pruneDays(dir);
      if (name !== active && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
    const weeksDir = path.join(stationDir, 'weeks');
    for (const name of fs.existsSync(weeksDir) ? fs.readdirSync(weeksDir) : []) {
      const start = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1];
      if (start && start < addDays(cutoff, -7)) fs.rmSync(path.join(weeksDir, name));
    }
  }
  richCatalog(station) {
    const full = this.read(path.join(this.stationPath(station), 'catalog-full.json'));
    if (full && Array.isArray(full.items) && full.items.length > 0) {
      const map = {};
      for (const it of full.items) map[it.id] = it;
      return map;
    }
    return this.read(path.join(this.stationPath(station), 'catalog.json')) || {};
  }
  activeDays(station) {
    const setup = this.read(path.join(this.stationPath(station), 'setup.json'));
    if (!setup) return [];
    const dir = this.activeDir(station, setup);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((n) => DAY_FILE.test(n))
      .map((n) => this.read(path.join(dir, n)))
      .filter(Boolean);
  }
  firstStationId() {
    if (!fs.existsSync(this.directory)) return null;
    return fs.readdirSync(this.directory)
      .find((n) => /^[a-f0-9]{64}$/.test(n) && fs.existsSync(path.join(this.directory, n, 'setup.json'))) || null;
  }
  resolveStation(station) {
    if (!/^[a-f0-9]{64}$/.test(station)) throw new Error('Invalid station id');
    if (fs.existsSync(path.join(this.directory, station, 'setup.json'))) return station;
    return this.firstStationId() || station;
  }
}

function stationZone(store, station) {
  const saved = station ? store.read(path.join(store.stationPath(station), 'setup.json')) : null;
  return process.env.STATION_TIMEZONE || saved?.timeZone || 'America/Edmonton';
}

/** The weeks that should exist now: this one, and next week from Thursday 08:00 station time. */
function dueWeeks(nowUnix, timeZone) {
  const current = currentMondayDate(nowUnix, timeZone);
  const nextDueAt = localDateTimeUnix(addDays(current, 3), 8, timeZone);
  return nowUnix >= nextDueAt ? [current, addDays(current, 7)] : [current];
}

/**
 * Builds and publishes the given weeks in order, each from where the week before it ended.
 * A changed channel list starts a new generation with no days in it, so every week that
 * should be on air is then built again, in order.
 */
function buildWeeks(store, station, { lib, timeZone, weekStartDates, nowUnix = Math.floor(Date.now() / 1000) }) {
  let targets = [...new Set(weekStartDates)].sort();
  let results = [];
  for (let pass = 0; pass < 2; pass++) {
    results = [];
    for (const weekStartDate of targets) {
      const start = store.weekStartState(station, weekStartDate);
      const week = buildBroadcastWeek({
        items: lib.items, commercials: lib.commercials, shorts: lib.shorts || [], weekStartDate, timeZone,
        lifecycle: store.lifecycle(station), cursors: start.cursors, filmHistory: start.filmHistory,
      });
      results.push(store.publishServerWeek(station, {
        week, start, items: [...lib.items, ...(lib.shorts || [])], commercials: lib.commercials, timeZone,
      }));
    }
    const onAir = [...new Set([...targets, ...dueWeeks(nowUnix, timeZone)])].sort();
    if (!results.some((r) => r.generationChanged) || onAir.length === targets.length) break;
    targets = onAir;
  }
  return results;
}

let buildQueue = Promise.resolve();
/** One build at a time: the hourly check and a requested build must not interleave. */
function inTurn(job) {
  const run = buildQueue.then(job, job);
  buildQueue = run.catch(() => {});
  return run;
}

/** Builds whatever should be on air and is not, from the Jellyfin named in the environment. */
async function ensureSchedule(store, env = process.env) {
  if (!env.JELLYFIN_URL || !env.JELLYFIN_API_KEY) return [];
  const nowUnix = Math.floor(Date.now() / 1000);
  const known = store.firstStationId();
  if (known && dueWeeks(nowUnix, stationZone(store, known)).every((w) => store.weekBuilt(known, w))) return [];
  const lib = await fetchJellyfinLibrary({ url: env.JELLYFIN_URL, apiKey: env.JELLYFIN_API_KEY, userName: env.JELLYFIN_USER });
  const timeZone = stationZone(store, lib.stationId);
  const missing = dueWeeks(nowUnix, timeZone).filter((w) => !store.weekBuilt(lib.stationId, w));
  if (!missing.length) return [];
  return buildWeeks(store, lib.stationId, { lib, timeZone, weekStartDates: missing, nowUnix });
}

function createServer({ directory, token } = {}) {
  if (token !== undefined && token !== '' && token.length < 24) {
    throw new Error('STATICGROOT_TOKEN must contain at least 24 characters');
  }
  const store = new StationStore(directory);
  const expected = token ? Buffer.from(`Bearer ${token}`) : null;
  return http.createServer(async (req, res) => {
    const reply = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (expected) {
      const got = Buffer.from(req.headers.authorization || '');
      if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return reply(401, { error: 'Unauthorized' });
    }
    try {
      const urlObj = new URL(req.url, 'http://localhost');
      const parts = urlObj.pathname.split('/').filter(Boolean);
      if (parts.length === 1 && parts[0] === 'guide' && req.method === 'GET') {
        const station = urlObj.searchParams.get('station') || store.firstStationId();
        if (!station) return reply(404, { error: 'No station published yet' });
        const setup = store.read(path.join(store.stationPath(station), 'setup.json'));
        const catalog = store.richCatalog(station);
        const weekMeta = store.read(path.join(store.stationPath(station), 'week-meta.json')) || {};
        const days = store.activeDays(station);
        const html = renderWebGuide({ setup, catalog, days, weekMeta, selectedDay: urlObj.searchParams.get('day') });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(html);
      }
      if (parts[0] === 'v1' && parts[1] === 'apk' && parts.length === 2 && req.method === 'GET') {
        const apk = path.join(store.directory, 'app-debug.apk');
        if (!fs.existsSync(apk)) return reply(404, { error: 'APK not published' });
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Cache-Control': 'no-store' });
        return fs.createReadStream(apk).pipe(res);
      }
      if (parts[0] !== 'v1' || parts[1] !== 'stations') return reply(404, { error: 'Not found' });
      let body;
      if (req.method === 'POST' || req.method === 'PUT') {
        let bytes = 0; const chunks = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) { const e = new Error('Request too large'); e.status = 413; throw e; }
          chunks.push(chunk);
        }
        body = JSON.parse(Buffer.concat(chunks).toString());
      }
      const station = store.resolveStation(parts[2]);
      if (parts[3] === 'lifecycle' && parts.length === 4) {
        if (req.method === 'GET') return reply(200, store.lifecycle(station));
        if (req.method === 'POST') return reply(200, store.setLifecycle(station, body));
      }
      if (parts[3] === 'digest' && parts.length === 4 && req.method === 'GET') {
        const setup = store.read(path.join(store.stationPath(station), 'setup.json'));
        const catalog = store.richCatalog(station);
        const weekMeta = store.read(path.join(store.stationPath(station), 'week-meta.json')) || {};
        const days = store.activeDays(station);
        const publicUrl = process.env.PUBLIC_GUIDE_URL || (req.headers.host ? `http://${req.headers.host}/guide?station=${station}` : null);
        const digest = buildDigest({ station, weekMeta, setup, catalog, days, guideUrl: publicUrl });
        const fmt = urlObj.searchParams.get('format') || 'json';
        if (fmt === 'html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(digest.html);
        }
        if (fmt === 'text') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(digest.text);
        }
        return reply(200, digest);
      }
      if (parts[3] === 'clock' && parts.length === 4 && req.method === 'GET') {
        const nowUnix = Math.floor(Date.now() / 1000);
        const timeZone = stationZone(store, station);
        const zones = {};
        for (const zone of (urlObj.searchParams.get('zones') || '').split(',').filter(Boolean).slice(0, 24)) {
          try { zones[zone] = utcOffsetMinutes(nowUnix, zone); } catch { /* not a zone this server knows */ }
        }
        return reply(200, { nowUnixMs: Date.now(), timeZone, utcOffsetMinutes: utcOffsetMinutes(nowUnix, timeZone), zones });
      }
      if (parts[3] === 'build-week' && parts.length === 4 && req.method === 'POST') {
        const timeZone = body?.timeZone || stationZone(store, station);
        const nowUnix = Math.floor(Date.now() / 1000);
        const current = currentMondayDate(nowUnix, timeZone);
        if (body?.weekStartDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(body.weekStartDate)) throw new Error('Invalid weekStartDate');
        const weekStartDates = body?.weekStartDate ? [body.weekStartDate]
          : body?.week === 'next' ? [addDays(current, 7)]
          : body?.week === 'current' ? [current]
          : dueWeeks(nowUnix, timeZone);
        const results = await inTurn(async () => {
          const lib = await fetchJellyfinLibrary({
            url: body?.jellyfinUrl || process.env.JELLYFIN_URL,
            apiKey: body?.jellyfinApiKey || process.env.JELLYFIN_API_KEY,
            userName: body?.jellyfinUser || process.env.JELLYFIN_USER,
          });
          return buildWeeks(store, station, { lib, timeZone, weekStartDates, nowUnix });
        });
        return reply(200, {
          ...results[results.length - 1],
          weeks: results.map((r) => ({ weekStartDate: r.weekStartDate, daysPublished: r.daysPublished, stats: r.stats })),
        });
      }
      if (parts[3] === 'catalog' && parts.length === 4 && req.method === 'GET') {
        const full = store.read(path.join(store.stationPath(station), 'catalog-full.json'));
        if (full) return reply(200, full);
        const map = store.read(path.join(store.stationPath(station), 'catalog.json')) || {};
        return reply(200, { items: Object.entries(map).map(([id, v]) => ({ id, ...v })), commercials: [] });
      }
      if (parts[3] === 'catalog' && parts.length === 4 && req.method === 'POST') {
        if (!Array.isArray(body.items) || body.items.length > 100000) throw new Error('Invalid catalog');
        if (body.libraryRevision !== undefined && body.libraryRevision !== null &&
            (!Number.isSafeInteger(body.libraryRevision) || body.libraryRevision < store.library(station).revision)) {
          // An out-of-date TV must not overwrite a newer catalog.
          return reply(409, { error: 'Library changed; refresh before uploading the catalog' });
        }
        const catalog = {};
        for (const item of body.items) {
          if (typeof item.id !== 'string' || typeof item.title !== 'string' || !['movie', 'episode'].includes(item.type) ||
              (item.seriesId != null && typeof item.seriesId !== 'string')) throw new Error('Invalid catalog item');
          catalog[item.id] = { title: item.title, type: item.type, seriesId: item.seriesId || null };
        }
        const file = path.join(store.stationPath(station), 'catalog.json');
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(catalog), { mode: 0o600 }); fs.renameSync(`${file}.tmp`, file);
        return reply(200, { items: body.items.length });
      }
      if (parts[3] === 'library' && parts.length === 4) {
        if (req.method === 'GET') return reply(200, store.library(station));
        if (req.method === 'POST') return reply(200, store.setLibrary(station, body));
      }
      if (parts[3] === 'playback' && parts.length === 4) {
        const profiles = new PlaybackProfiles(path.join(store.stationPath(station), 'playback'));
        if (req.method === 'POST') return reply(200, profiles.observe(body));
        if (req.method === 'GET') {
          const query = new URL(req.url, 'http://localhost').searchParams;
          return reply(200, profiles.get(query.get('itemId'), query.get('source'), query.get('device')));
        }
      }
      if (parts[3] === 'failures' && parts.length === 4) {
        const failures = new FailureLog(path.join(store.stationPath(station), 'failures.jsonl'));
        if (req.method === 'POST') return reply(200, failures.add(body));
        if (req.method === 'GET') {
          const limit = Number(new URL(req.url, 'http://localhost').searchParams.get('limit') || 200);
          const catalog = store.read(path.join(store.stationPath(station), 'catalog.json')) || {};
          return reply(200, { failures: failures.recent(limit).map(f => ({ ...f, title: catalog[f.itemId]?.title ?? null })) });
        }
      }
      if (parts[3] === 'regenerate' && parts.length === 4 && req.method === 'POST')
        throw refuse(TV_BUILD_REFUSED, 403);
      if (parts[3] === 'selection' && parts.length === 4) {
        const file = path.join(store.stationPath(station), 'selection.json');
        if (req.method === 'GET') return reply(200, store.read(file) || { channelId: null });
        if (req.method === 'POST') {
          if (!store.setup(station).channels.some(c => c.id === body.channelId)) throw new Error('Unknown channel');
          const tmp = `${file}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify({ channelId: body.channelId }), { mode: 0o600 }); fs.renameSync(tmp, file);
          return reply(200, { channelId: body.channelId });
        }
      }
      if (parts[3] === 'setup' && parts[4] === 'channels' && parts.length === 5 && req.method === 'POST')
        return reply(200, store.addChannels(station));
      if (parts[3] === 'setup' && parts.length === 4) {
        if (req.method === 'POST' || req.method === 'GET') return reply(200, store.setup(station));
        if (req.method === 'PUT') return reply(200, store.updateSetup(station, body));
      }
      if (parts[3] === 'days' && parts.length === 6 && ['GET', 'POST'].includes(req.method)) {
        const day = store.day(station, Number(parts[4]), parts[5], body);
        return reply(day ? 200 : 404, day || { error: 'Day not published' });
      }
      reply(405, { error: 'Method not allowed' });
    } catch (error) { reply(error.status || 400, { error: error.message }); }
  });
}

module.exports = { StationStore, createServer, buildWeeks, dueWeeks, ensureSchedule };
if (require.main === module) {
  const token = process.env.STATICGROOT_REQUIRE_TOKEN === '1' ? process.env.STATICGROOT_TOKEN : undefined;
  const directory = process.env.STATICGROOT_DATA || '/data';
  const server = createServer({ directory, token });
  server.listen(Number(process.env.PORT || 8787), process.env.HOST || '0.0.0.0', () => console.log('StaticGroot schedules listening'));
  // At start and every hour: build this week if it is missing, and next week from Thursday.
  const store = new StationStore(directory);
  const check = () => inTurn(() => ensureSchedule(store))
    .then((built) => { for (const w of built) console.log(`StaticGroot built Broadcast Week ${w.weekStartDate}`); })
    .catch((err) => console.error('Schedule build failed:', err.message));
  check();
  setInterval(check, 60 * 60 * 1000).unref();
}
