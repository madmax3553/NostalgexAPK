#!/usr/bin/env node
// StaticGroot companion: immutable day manifests and shared channel setup.
// Clients propose schedules; the first valid publication wins atomically.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PlaybackProfiles } = require('./playback-profiles.cjs');
const { FailureLog } = require('./failure-log.cjs');
const {
  fetchJellyfinLibrary,
  buildBroadcastWeek,
  nextMondayDate,
  currentMondayDate,
  zonedParts,
} = require('./weekly-scheduler.cjs');
const { buildDigest, renderWebGuide } = require('./web-guide.cjs');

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
  writeNew(file, value) {
    // Synchronous operation in this single-process server; rename publishes a complete file.
    if (fs.existsSync(file)) {
      const existing = this.read(file);
      if (!Array.isArray(existing?.blocks) || existing.blocks.length > 0) return existing;
    }
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return value;
  }
  setup(station, proposal) {
    const file = path.join(this.stationPath(station), 'setup.json');
    const saved = this.read(file);
    if (saved) return saved;
    if (!proposal || !Array.isArray(proposal.channels) || !proposal.timeZone) throw new Error('Setup required');
    new Intl.DateTimeFormat('en', { timeZone: proposal.timeZone });
    const ids = proposal.channels.map(c => c.id);
    if (ids.length > 1000 || ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length)
      throw new Error('Invalid channels');
    return this.writeNew(file, { version: 1, timeZone: proposal.timeZone, channels: proposal.channels });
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
  // Appends channels the client generated from its library (franchise, genre and seasonal
  // channels). Append-only: ids already present are left alone, so a second device or a later
  // launch cannot rewrite a channel other devices already publish days for. Generated ids live
  // at or above 1,000,000, which keeps this endpoint away from the static channels.
  addChannels(station, proposal) {
    const saved = this.setup(station);
    const list = proposal && proposal.channels;
    if (!Array.isArray(list) || list.length > 200) throw new Error('Invalid channels');
    const have = new Set(saved.channels.map(c => c.id));
    const fresh = [];
    for (const c of list) {
      if (!c || !Number.isSafeInteger(c.id) || c.id < 1000000 || c.id >= 2147483647 ||
          typeof c.name !== 'string' || c.name.length < 1 || c.name.length > 80 ||
          !c.definition || typeof c.definition !== 'object' || c.definition.id !== c.id)
        throw new Error('Invalid channel');
      if (!have.has(c.id) && !fresh.some(f => f.id === c.id)) fresh.push({ id: c.id, name: c.name, enabled: true, definition: c.definition });
    }
    if (saved.channels.length + fresh.length > 1000) throw new Error('Too many channels');
    if (fresh.length === 0) return saved;
    const value = { ...saved, version: saved.version + 1, channels: [...saved.channels, ...fresh] };
    const file = path.join(this.stationPath(station), 'setup.json');
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 }); fs.renameSync(tmp, file);
    return value;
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
  day(station, channelId, dayKey, proposal) {
    if (!Number.isSafeInteger(channelId) || channelId < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey))
      throw new Error('Invalid channel or day');
    const setup = this.setup(station);
    const dir = setup.generation ? path.join(this.stationPath(station), `generation-${setup.generation}`) : this.stationPath(station);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${channelId}_${dayKey}.json`);
    const saved = this.read(file);
    if (saved && Array.isArray(saved.blocks) && saved.blocks.length > 0) return saved;
    if (!proposal) return saved;
    if (proposal.generation !== undefined && proposal.generation !== (setup.generation || 0)) {
      const error = new Error('Schedule regenerated; restart to reload'); error.status = 409; throw error;
    }
    // A TV that has not seen the latest library must not lock in a new day. Clients that do not
    // send libraryRevision (older apps) are accepted as before.
    if (proposal.libraryRevision !== undefined && proposal.libraryRevision !== null &&
        (!Number.isSafeInteger(proposal.libraryRevision) || proposal.libraryRevision < this.library(station).revision)) {
      const error = new Error('Library changed; refresh before publishing'); error.status = 409; throw error;
    }
    if (!setup.channels.some(c => c.id === channelId)) throw new Error('Unknown channel');
    const blocks = proposal.blocks;
    if (!Array.isArray(blocks) || blocks.length > 10000) throw new Error('Invalid blocks');
    let previousEnd = null;
    let lastMovie = null;
    let lastMovieEnd = null;
    for (const b of blocks) {
      if (typeof b.itemId !== 'string' || !Number.isSafeInteger(b.startUnix) || !Number.isSafeInteger(b.endUnix) ||
          b.endUnix <= b.startUnix || !Number.isSafeInteger(b.mediaOffsetSeconds) || b.mediaOffsetSeconds < 0 ||
          typeof b.isBumper !== 'boolean' || typeof b.isMidBreak !== 'boolean' ||
          (previousEnd !== null && b.startUnix !== previousEnd)) throw new Error('Invalid program timing');
      if (!b.isBumper && b.mediaOffsetSeconds === 0 && b.movieIdentity) {
        if (lastMovie === b.movieIdentity && b.startUnix - lastMovieEnd < 300)
          throw new Error('Movie repeated back-to-back');
        lastMovie = b.movieIdentity;
        lastMovieEnd = b.endUnix;
      } else if (!b.isBumper && b.movieIdentity === lastMovie) {
        lastMovieEnd = b.endUnix;
      }
      previousEnd = b.endUnix;
    }
    const value = { schemaVersion: 1, channelId, dayKey, publishedAt: Date.now(), blocks };
    return this.writeNew(file, value);
  }
  regenerate(station, proposal) {
    const setup = this.setup(station);
    if (proposal.generation !== (setup.generation || 0)) { const e = new Error('Generation conflict'); e.status = 409; throw e; }
    if (!Array.isArray(proposal.days) || proposal.days.length > 3000) throw new Error('Invalid days');
    const generation = (setup.generation || 0) + 1;
    const stationDir = this.stationPath(station);
    const dir = path.join(stationDir, `generation-${generation}`);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true });
    fs.mkdirSync(dir);
    // Validate all proposals in an isolated store before changing the active pointer.
    const scratch = fs.mkdtempSync(path.join(stationDir, 'validate-'));
    try {
      const validator = new StationStore(scratch);
      validator.setup(station, setup);
      for (const day of proposal.days) {
        const checked = validator.day(station, day.channelId, day.dayKey, { blocks: day.blocks });
        fs.writeFileSync(path.join(dir, `${day.channelId}_${day.dayKey}.json`), JSON.stringify(checked), { mode: 0o600 });
      }
      const updated = { ...setup, generation };
      const file = path.join(stationDir, 'setup.json');
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(updated), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      return updated;
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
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
  publishServerWeek(station, { week, items, commercials, timeZone, replaceSetup = false }) {
    const stationDir = this.stationPath(station);
    const setupFile = path.join(stationDir, 'setup.json');
    const existingSetup = this.read(setupFile);
    const channels = week.channels.map((def) => ({ id: def.id, name: def.name, enabled: true, definition: def }));
    const sameLineup = existingSetup &&
      existingSetup.channels.length === channels.length &&
      existingSetup.channels.every((c, i) => c.id === channels[i].id);
    const bumpGen = !existingSetup || (replaceSetup && !sameLineup);
    const generation = (existingSetup?.generation || 0) + (bumpGen ? 1 : 0);
    const nextSetup = {
      version: (existingSetup?.version || 0) + 1,
      timeZone: timeZone || existingSetup?.timeZone || 'America/Edmonton',
      channels: (replaceSetup || !existingSetup) ? channels : existingSetup.channels,
      generation,
    };
    const dir = generation ? path.join(stationDir, `generation-${generation}`) : stationDir;
    fs.mkdirSync(dir, { recursive: true });
    for (const d of week.days) {
      const value = { schemaVersion: 1, channelId: d.channelId, dayKey: d.dayKey, publishedAt: Date.now(), blocks: d.blocks };
      const f = path.join(dir, `${d.channelId}_${d.dayKey}.json`);
      const tmp = `${f}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
      fs.renameSync(tmp, f);
    }
    const writeJson = (name, val) => {
      const f = path.join(stationDir, name);
      const tmp = `${f}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(val), { mode: 0o600 });
      fs.renameSync(tmp, f);
    };
    writeJson('setup.json', nextSetup);
    writeJson('cursors.json', week.cursors);
    writeJson('week-meta.json', {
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
    writeJson('catalog.json', catalogMap);
    writeJson('catalog-full.json', { items, commercials, updatedAt: Date.now() });
    return { setup: nextSetup, weekStartDate: week.weekStartDate, daysPublished: week.days.length, stats: week.stats };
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
    const dir = setup.generation ? path.join(this.stationPath(station), `generation-${setup.generation}`) : this.stationPath(station);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((n) => /^\d+_\d{4}-\d{2}-\d{2}\.json$/.test(n))
      .map((n) => this.read(path.join(dir, n)))
      .filter(Boolean);
  }
  firstStationId() {
    if (!fs.existsSync(this.directory)) return null;
    return fs.readdirSync(this.directory).find((n) => /^[a-f0-9]{64}$/.test(n)) || null;
  }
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
      const station = parts[2];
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
      if (parts[3] === 'build-week' && parts.length === 4 && req.method === 'POST') {
        const jfUrl = body?.jellyfinUrl || process.env.JELLYFIN_URL;
        const jfKey = body?.jellyfinApiKey || process.env.JELLYFIN_API_KEY;
        const jfUser = body?.jellyfinUser || process.env.JELLYFIN_USER;
        const lib = await fetchJellyfinLibrary({ url: jfUrl, apiKey: jfKey, userName: jfUser });
        const tz = body?.timeZone || store.read(path.join(store.stationPath(station), 'setup.json'))?.timeZone || 'America/Edmonton';
        const nowSec = Math.floor(Date.now() / 1000);
        const weekStartDate = body?.week === 'next'
          ? nextMondayDate(nowSec, tz)
          : (body?.weekStartDate || currentMondayDate(nowSec, tz));
        const cursors = store.read(path.join(store.stationPath(station), 'cursors.json')) || {};
        const lifecycle = store.lifecycle(station);
        const week = buildBroadcastWeek({
          items: lib.items, commercials: lib.commercials, shorts: lib.shorts || [], weekStartDate, timeZone: tz, lifecycle, cursors,
        });
        const allItems = [...lib.items, ...(lib.shorts || [])];
        const result = store.publishServerWeek(station, {
          week, items: allItems, commercials: lib.commercials, timeZone: tz,
          replaceSetup: Boolean(body?.replaceSetup),
        });
        return reply(200, result);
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
        return reply(200, store.regenerate(station, body));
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
        return reply(200, store.addChannels(station, body));
      if (parts[3] === 'setup' && parts.length === 4) {
        if (req.method === 'POST') return reply(200, store.setup(station, body));
        if (req.method === 'GET') return reply(200, store.setup(station));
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

module.exports = { StationStore, createServer };
if (require.main === module) {
  const token = process.env.STATICGROOT_REQUIRE_TOKEN === '1' ? process.env.STATICGROOT_TOKEN : undefined;
  const server = createServer({ directory: process.env.STATICGROOT_DATA || '/data', token });
  server.listen(Number(process.env.PORT || 8787), process.env.HOST || '0.0.0.0', () => console.log('StaticGroot schedules listening'));
  // Autonomous Thursday weekly build for next Monday's Broadcast Week when Jellyfin credentials are configured.
  if (process.env.JELLYFIN_URL && process.env.JELLYFIN_API_KEY) {
    const store = new StationStore(process.env.STATICGROOT_DATA || '/data');
    const tz = process.env.STATION_TIMEZONE || 'America/Edmonton';
    const checkThursday = async () => {
      try {
        const now = Math.floor(Date.now() / 1000);
        const p = zonedParts(now, tz);
        if (p.weekday !== 'Thu' || p.hour < 8) return;
        const targetMonday = nextMondayDate(now, tz);
        const lib = await fetchJellyfinLibrary({
          url: process.env.JELLYFIN_URL, apiKey: process.env.JELLYFIN_API_KEY, userName: process.env.JELLYFIN_USER,
        });
        const meta = store.read(path.join(store.stationPath(lib.stationId), 'week-meta.json'));
        if (meta?.weekStartDate === targetMonday) return;
        const cursors = store.read(path.join(store.stationPath(lib.stationId), 'cursors.json')) || {};
        const lifecycle = store.lifecycle(lib.stationId);
        const week = buildBroadcastWeek({
          items: lib.items, commercials: lib.commercials, shorts: lib.shorts || [], weekStartDate: targetMonday, timeZone: tz, lifecycle, cursors,
        });
        store.publishServerWeek(lib.stationId, { week, items: [...lib.items, ...(lib.shorts || [])], commercials: lib.commercials, timeZone: tz, replaceSetup: false });
        console.log(`StaticGroot Thursday auto-build published Broadcast Week ${targetMonday}`);
      } catch (err) {
        console.error('Thursday auto-build failed:', err.message);
      }
    };
    setInterval(checkThursday, 60 * 60 * 1000).unref();
  }
}
