#!/usr/bin/env node
// Server-side Broadcast Week scheduler for StaticGroot.
// Builds a full 7-day Broadcast Week (Monday 03:00 -> Monday 03:00) centrally from Jellyfin,
// enforcing zero simultaneous cross-channel duplicates, three Dayparts with independent
// Progression Cursors, one Home Channel per TV series, unbreakable Multi-Part Stories,
// 3-minute max commercial breaks with tight-packed sitcoms, HA lifecycle filtering, and
// server-authored bumper promos + synced commercial clips.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BREAK_SECONDS = 180;
const MIN_BREAK_SECONDS = 30;
const FINE_GRID = 300;
const MID_BREAK_SECONDS = 60;
const DAY_START_HOUR = 3;
const PRUNE_CUTOFF_DAYS = 7;
const LEAVING_SOON_MAX_DAYS = 21;

function resolveRepoFile(relPath) {
  const local = path.join(__dirname, path.basename(relPath));
  if (fs.existsSync(local)) return local;
  const repo = path.join(__dirname, '..', relPath);
  if (fs.existsSync(repo)) return repo;
  return null;
}

function loadChannelFilter() {
  const file = resolveRepoFile('scripts/nostalgex-channel-filter.cjs');
  if (!file) throw new Error('Missing nostalgex-channel-filter.cjs');
  return require(file);
}

function loadChannelConfig() {
  const cfgPath = resolveRepoFile('channels.json');
  const memPath = resolveRepoFile('channels-memberships.json');
  if (!cfgPath) throw new Error('Missing channels.json');
  return {
    config: JSON.parse(fs.readFileSync(cfgPath, 'utf8')),
    memberships: memPath ? JSON.parse(fs.readFileSync(memPath, 'utf8')) : { channels: {} },
  };
}

// ------------------------------------------------------------------ Time zone helpers

function zonedParts(unixSeconds, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short', hourCycle: 'h23',
  });
  const map = {};
  for (const p of fmt.formatToParts(new Date(unixSeconds * 1000))) map[p.type] = p.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: map.weekday, // Mon, Tue, Wed, Thu, Fri, Sat, Sun
  };
}

/** Epoch seconds for YYYY-MM-DD at local HH:00:00 in timeZone. */
function localDateTimeUnix(dateStr, hour, timeZone) {
  const [y, m, d] = dateStr.split('-').map(Number);
  let guess = Math.floor(Date.UTC(y, m - 1, d, hour, 0, 0) / 1000);
  // Two Newton-like iterations converge cleanly across DST boundaries.
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, timeZone);
    const actualUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
    const targetUtc = Date.UTC(y, m - 1, d, hour, 0, 0) / 1000;
    const diff = Math.round(targetUtc - actualUtc);
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function diffDays(fromDateStr, toDateStr) {
  const a = Date.parse(`${fromDateStr}T00:00:00Z`);
  const b = Date.parse(`${toDateStr}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

/** Next upcoming Monday (or today if Monday before 03:00), as YYYY-MM-DD. */
function nextMondayDate(nowUnix, timeZone) {
  const p = zonedParts(nowUnix, timeZone);
  const today = `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  const map = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  const dow = map[p.weekday] || 1;
  const daysUntilMon = (8 - dow) % 7 || 7;
  return addDays(today, daysUntilMon);
}

function currentMondayDate(nowUnix, timeZone) {
  const shifted = nowUnix - DAY_START_HOUR * 3600;
  const p = zonedParts(shifted, timeZone);
  const bday = `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  const map = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  return addDays(bday, -(map[p.weekday] || 0));
}

function daypartOf(unixSeconds, timeZone) {
  const p = zonedParts(unixSeconds, timeZone);
  if (p.hour >= 23 || p.hour < 6) return 'overnight';
  const isWeekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  if (!isWeekend && p.hour >= 8 && p.hour < 15) return 'working';
  return 'prime';
}

function formatLocalTime(unixSeconds, timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone, hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(unixSeconds * 1000));
}

// ------------------------------------------------------------------ Jellyfin read-only scan

async function fetchJellyfinLibrary({ url, apiKey, userName }) {
  const base = String(url || '').replace(/\/+$/, '');
  if (!base || !apiKey) throw new Error('JELLYFIN_URL and JELLYFIN_API_KEY are required');
  const auth = `MediaBrowser Client="StaticGrootServer", Device="Server", DeviceId="staticgroot-server", Version="1.0", Token="${apiKey}"`;
  async function jf(pathname, query = {}) {
    const u = new URL(base + pathname);
    for (const [k, v] of Object.entries(query)) if (v != null) u.searchParams.set(k, String(v));
    const res = await fetch(u, { headers: { Accept: 'application/json', Authorization: auth } });
    if (!res.ok) throw new Error(`Jellyfin HTTP ${res.status} on ${pathname}`);
    return res.json();
  }

  const info = await jf('/System/Info/Public');
  const users = await jf('/Users');
  const user = userName ? users.find((u) => u.Name === userName) : users[0];
  if (!user) throw new Error('No Jellyfin user found');
  const stationId = crypto.createHash('sha256').update(`${info.Id}|${user.Id}`).digest('hex');

  const views = (await jf(`/Users/${user.Id}/Views`)).Items || [];
  const movies = [];
  const series = [];
  const episodes = [];
  const commercials = [];
  const shorts = [];

  for (const v of views) {
    const ct = (v.CollectionType || '').toLowerCase();
    if (/commercial/i.test(v.Name || '')) {
      const c = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true',
        IncludeItemTypes: 'Movie,Video,MusicVideo', Limit: 1000,
      });
      for (const clip of c.Items || []) {
        const sec = Math.round((clip.RunTimeTicks || 0) / 10_000_000);
        if (sec >= 5 && sec <= 180) commercials.push({ id: clip.Id, title: clip.Name || '', durationSeconds: sec });
      }
      continue;
    }
    if (/shorts?/i.test(v.Name || '')) {
      const s = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true',
        IncludeItemTypes: 'Movie,Video,Episode',
        Fields: 'Overview,Genres,ProductionYear,OfficialRating', Limit: 1000,
      });
      for (const clip of s.Items || []) {
        const sec = Math.round((clip.RunTimeTicks || 0) / 10_000_000);
        const rawName = clip.Name || 'Short';
        const cleanTitle = rawName
          .replace(/\s*\[[A-Za-z0-9_-]{6,}\]\s*$/g, '')
          .replace(/^(?:Movie Trailer|SciFiShort|ActionCrime|ToonsShort|ComedyShort|DramaShort|Short Film)\s*[-:]\s*/i, '')
          .trim() || rawName;
        // Trailers and clips <= 3.5 min go into the commercial/bumper clip pool so they play inside breaks!
        if (/trailer/i.test(rawName) || (sec >= 15 && sec <= 210)) {
          if (sec >= 15 && sec <= 240) commercials.push({ id: clip.Id, title: cleanTitle, durationSeconds: sec, isTrailer: true });
          continue;
        }
        const dur = Math.floor((clip.RunTimeTicks || 0) / 600_000_000);
        if (dur >= 4 && dur <= 15) {
          const tag = /^SciFiShort/i.test(rawName) || /sci[- ]?fi|dust/i.test(rawName) ? 'scifi'
            : /^ActionCrime/i.test(rawName) ? 'action'
            : /^ToonsShort/i.test(rawName) ? 'toons'
            : /^ComedyShort/i.test(rawName) ? 'comedy'
            : 'general';
          shorts.push({
            id: clip.Id, title: cleanTitle, type: 'movie',
            genres: clip.Genres?.length ? clip.Genres : ['Short'],
            year: clip.ProductionYear || null, contentRating: clip.OfficialRating || null,
            duration: dur, summary: clip.Overview || '', isShort: true, tag,
          });
        }
      }
      continue;
    }
    if (ct === 'movies') {
      const r = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true', IncludeItemTypes: 'Movie',
        Fields: 'ProviderIds,Overview,Genres,Studios,MediaSources,ProductionYear,PremiereDate,DateCreated,UserData',
        Limit: 5000,
      });
      movies.push(...(r.Items || []));
    } else if (ct === 'tvshows') {
      const sr = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true', IncludeItemTypes: 'Series',
        Fields: 'ProviderIds,Overview,Genres,Studios,ProductionYear,PremiereDate,DateCreated',
        Limit: 2000,
      });
      series.push(...(sr.Items || []));
      const er = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true', IncludeItemTypes: 'Episode',
        Fields: 'ProviderIds,Overview,Genres,MediaSources,ProductionYear,PremiereDate,DateCreated,UserData',
        Limit: 20000,
      });
      episodes.push(...(er.Items || []));
    }
  }

  const seriesById = new Map(series.map((s) => [s.Id, s]));
  const items = [];
  for (const m of movies) {
    const dur = Math.floor((m.RunTimeTicks || 0) / 600_000_000);
    if (dur <= 0) continue;
    items.push({
      id: m.Id,
      title: m.Name || '',
      type: 'movie',
      genres: m.Genres || [],
      year: m.ProductionYear || null,
      originallyAvailableAt: m.PremiereDate ? m.PremiereDate.slice(0, 10) : null,
      contentRating: m.OfficialRating || null,
      duration: dur,
      rating: m.CommunityRating || 0,
      viewCount: m.UserData?.PlayCount || 0,
      addedAt: m.DateCreated ? Math.floor(Date.parse(m.DateCreated) / 1000) : 0,
      studio: m.Studios?.[0]?.Name || null,
      tmdbID: providerId(m.ProviderIds, 'Tmdb'),
      imdbID: providerId(m.ProviderIds, 'Imdb'),
      librarySource: 'movie',
      summary: m.Overview || '',
      seriesId: null,
      episodeTitle: null,
      seTag: null,
      season: null,
      episode: null,
    });
  }
  for (const e of episodes) {
    const dur = Math.floor((e.RunTimeTicks || 0) / 600_000_000);
    if (dur <= 0) continue;
    const show = seriesById.get(e.SeriesId);
    const sNum = e.ParentIndexNumber ?? null;
    const eNum = e.IndexNumber ?? null;
    const seTag = (sNum != null ? `S${String(sNum).padStart(2, '0')}` : '') +
      (eNum != null ? `E${String(eNum).padStart(2, '0')}` : '') || null;
    items.push({
      id: e.Id,
      title: show?.Name || e.SeriesName || '',
      type: 'episode',
      genres: show?.Genres || e.Genres || [],
      episodeTitle: e.Name || null,
      seTag,
      season: sNum,
      episode: eNum,
      year: show?.ProductionYear || e.ProductionYear || null,
      originallyAvailableAt: (e.PremiereDate || show?.PremiereDate)?.slice(0, 10) || null,
      contentRating: show?.OfficialRating || e.OfficialRating || null,
      duration: dur,
      rating: show?.CommunityRating || 0,
      viewCount: e.UserData?.PlayCount || 0,
      addedAt: e.DateCreated ? Math.floor(Date.parse(e.DateCreated) / 1000) : 0,
      studio: show?.Studios?.[0]?.Name || null,
      tmdbID: providerId(show?.ProviderIds, 'Tmdb'),
      imdbID: providerId(show?.ProviderIds, 'Imdb'),
      librarySource: 'tv',
      summary: e.Overview || show?.Overview || '',
      seriesId: e.SeriesId || null,
    });
  }

  return { stationId, serverName: info.ServerName || 'Jellyfin', items, commercials, shorts };
}

function providerId(map, key) {
  if (!map || typeof map !== 'object') return null;
  for (const [k, v] of Object.entries(map)) {
    if (k.toLowerCase() === key.toLowerCase() && v) return String(v);
  }
  return null;
}

// ------------------------------------------------------------------ Multi-Part Story detection

const ROMAN_MAP = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, one: 1, two: 2, three: 3, four: 4, five: 5 };
const PART_TITLE_RE = /(?:\b(?:part|pt\.?)\s*([0-9]{1,2}|i{1,3}|iv|v|one|two|three|four|five)\b|\(\s*([1-9])\s*\))\s*$/i;
const TBC_OVERVIEW_RE = /to be continued|part\s+1\s+of\s+\d|first\s+(?:part\s+)?of\s+a\s+(?:two|three|multi)-?part/i;

function parsePartNumber(episodeTitle) {
  if (!episodeTitle) return null;
  const m = PART_TITLE_RE.exec(episodeTitle.trim());
  if (!m) return null;
  const raw = (m[1] || m[2] || '').toLowerCase();
  if (/^\d+$/.test(raw)) return Number(raw);
  return ROMAN_MAP[raw] || null;
}

function isConsecutiveEpisode(prev, curr) {
  if (prev.season != null && curr.season != null && prev.episode != null && curr.episode != null) {
    if (prev.season === curr.season && curr.episode === prev.episode + 1) return true;
    // Season finale cliffhanger -> next season premiere
    if (curr.season === prev.season + 1 && curr.episode === 1) return true;
  }
  return false;
}

/**
 * Sorts a series's episodes in numeric (season, episode) order, sets nextEpisodeId for
 * Catch-Up / Binge Mode, and groups Multi-Part Stories into unbreakable units.
 */
function buildSeriesUnits(episodes) {
  const sorted = [...episodes].sort((a, b) =>
    (a.season ?? 999) - (b.season ?? 999) ||
    (a.episode ?? 999) - (b.episode ?? 999) ||
    a.id.localeCompare(b.id)
  );
  for (let i = 0; i < sorted.length; i++) {
    sorted[i].nextEpisodeId = i + 1 < sorted.length ? sorted[i + 1].id : null;
  }
  const units = [];
  let i = 0;
  while (i < sorted.length) {
    const group = [sorted[i]];
    let prev = sorted[i];
    let prevPart = parsePartNumber(prev.episodeTitle);
    let prevTbc = TBC_OVERVIEW_RE.test(prev.summary || '');
    while (i + 1 < sorted.length) {
      const next = sorted[i + 1];
      if (!isConsecutiveEpisode(prev, next)) break;
      const nextPart = parsePartNumber(next.episodeTitle);
      const linkedByPart = prevPart != null && nextPart === prevPart + 1;
      const linkedByTbc = prevTbc && group.length === 1;
      if (!linkedByPart && !linkedByTbc) break;
      group.push(next);
      prev = next;
      prevPart = nextPart;
      prevTbc = TBC_OVERVIEW_RE.test(next.summary || '');
      i++;
    }
    if (group.length > 1) {
      const groupId = group[0].id;
      for (const ep of group) ep.multiPartGroup = groupId;
    }
    units.push(group);
    i++;
  }
  return units;
}

// ------------------------------------------------------------------ Lifecycle helpers

function normalizeTitle(t) {
  return String(t || '').toLowerCase().replace(/\s*\(\d{4}\)\s*$/, '').trim();
}

function buildLifecycleIndex(lifecycle, weekStartDate) {
  const lc = lifecycle || {};
  const excludedIds = new Set();
  const excludedTmdb = new Set();
  const excludedTitles = new Set();
  const leavingSoonList = [];
  const comingSoonList = Array.isArray(lc.comingSoon) ? lc.comingSoon : [];

  for (const entry of lc.doNotSchedule || []) {
    if (entry.jellyfinId) excludedIds.add(String(entry.jellyfinId));
    if (entry.tmdbId) excludedTmdb.add(String(entry.tmdbId));
    if (entry.title) excludedTitles.add(normalizeTitle(entry.title));
  }
  for (const entry of lc.leavingSoon || []) {
    const daysLeft = entry.pruneDate ? diffDays(weekStartDate, entry.pruneDate) : 999;
    if (daysLeft <= PRUNE_CUTOFF_DAYS) {
      if (entry.jellyfinId) excludedIds.add(String(entry.jellyfinId));
      if (entry.tmdbId) excludedTmdb.add(String(entry.tmdbId));
      if (entry.title) excludedTitles.add(normalizeTitle(entry.title));
    } else if (daysLeft <= LEAVING_SOON_MAX_DAYS) {
      leavingSoonList.push({ ...entry, daysLeft });
    }
  }
  return {
    isExcluded(item) {
      if (excludedIds.has(item.id) || (item.seriesId && excludedIds.has(item.seriesId))) return true;
      if (item.tmdbID && excludedTmdb.has(String(item.tmdbID))) return true;
      if (excludedTitles.has(normalizeTitle(item.title))) return true;
      return false;
    },
    leavingSoon: leavingSoonList,
    comingSoon: comingSoonList,
  };
}

// ------------------------------------------------------------------ Identity & timing

function movieIdentity(item) {
  if (item.type !== 'movie') return null;
  if (item.tmdbID) return `tmdb:${item.tmdbID}`;
  return `${normalizeTitle(item.title)}:${item.year || ''}`;
}

function contentIdentity(item) {
  if (item.type === 'episode') return `series:${item.seriesId || normalizeTitle(item.title)}`;
  return `movie:${movieIdentity(item)}`;
}

/**
 * Clean cable clock alignment (zero per-channel offset):
 * - TV programs start cleanly on :00 or :30 (1800s grid).
 * - Movies start cleanly on :00, :15, :30 or :45 (900s grid).
 */
function nextStartAligned(endUnix, dayStart, nextType) {
  const grid = nextType === 'movie' ? 900 : 1800;
  const elapsed = endUnix - dayStart + MIN_BREAK_SECONDS;
  return dayStart + Math.ceil(elapsed / grid) * grid;
}

function blockRuntimeWithMid(item) {
  const dur = item.duration * 60;
  return dur > 1800 ? dur + MID_BREAK_SECONDS : dur;
}

function unitTotalSeconds(unit) {
  let sum = 0;
  for (let i = 0; i < unit.length; i++) {
    sum += blockRuntimeWithMid(unit[i]);
    if (i + 1 < unit.length) sum += 60; // short 1-min break between parts
  }
  return sum;
}

function seededHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickCommercials(commercials, breakSeconds, seedKey) {
  if (!commercials.length || breakSeconds < 15) return [];
  const picked = [];
  let remaining = breakSeconds;
  let h = seededHash(seedKey);
  for (let attempt = 0; attempt < 6 && remaining >= 15; attempt++) {
    const eligible = commercials.filter((c) => c.durationSeconds <= remaining);
    if (!eligible.length) break;
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    const clip = eligible[h % eligible.length];
    picked.push({ itemId: clip.id, durationSeconds: clip.durationSeconds });
    remaining -= clip.durationSeconds;
  }
  return picked;
}

// ------------------------------------------------------------------ Home Channel assignment

function assignHomeChannels(tvChannels, poolsByChannel) {
  // Map seriesKey -> list of eligible channel IDs
  const seriesChannels = new Map();
  const seriesStats = new Map();
  for (const ch of tvChannels) {
    for (const item of poolsByChannel.get(ch.id) || []) {
      if (item.type !== 'episode') continue;
      const key = item.seriesId || normalizeTitle(item.title);
      if (!seriesChannels.has(key)) seriesChannels.set(key, new Set());
      seriesChannels.get(key).add(ch.id);
      if (!seriesStats.has(key)) seriesStats.set(key, { title: item.title, genres: new Set(), count: 0, durSum: 0 });
      const st = seriesStats.get(key);
      for (const g of item.genres || []) st.genres.add(g.toLowerCase());
      st.count++;
      st.durSum += item.duration;
    }
  }

  const homeBySeries = new Map();
  for (const [key, chSet] of seriesChannels.entries()) {
    const ids = [...chSet];
    const st = seriesStats.get(key);
    const avgDur = st.durSum / Math.max(1, st.count);
    const has = (g) => st.genres.has(g);
    let home = ids[0];
    if (chSet.has(9) && (has('animation') || has('animated') || has('anime'))) home = 9;
    else if (chSet.has(6) && (has('sci-fi & fantasy') || has('sci-fi') || has('science fiction'))) home = 6;
    else if (chSet.has(5) && has('comedy') && avgDur <= 35) home = 5;
    else if (chSet.has(7) && (has('crime') || has('action & adventure') || has('action'))) home = 7;
    else if (chSet.has(8) && (has('drama') || has('western') || has('documentary'))) home = 8;
    homeBySeries.set(key, home);
  }
  return homeBySeries;
}

// ------------------------------------------------------------------ Main weekly builder

function buildBroadcastWeek({
  items,
  commercials = [],
  shorts = [],
  weekStartDate,
  timeZone = 'America/Edmonton',
  lifecycle = null,
  cursors = {},
}) {
  const filter = loadChannelFilter();
  const { config, memberships } = loadChannelConfig();
  const lc = buildLifecycleIndex(lifecycle, weekStartDate);
  const eligibleItems = items.filter((i) => !lc.isExcluded(i));

  // Determine active channels for this Broadcast Week (collapse seasonal bundles)
  const month = Number(weekStartDate.slice(5, 7));
  const seasonalBundles = (config.bundles || []).filter((b) => Array.isArray(b.activeMonths));
  const seasonalMemberIds = new Set(seasonalBundles.flatMap((b) => b.channelIDs));

  const staticChannels = config.channels.filter((c) => !seasonalMemberIds.has(c.id));
  const poolsByChannel = new Map();
  for (const ch of staticChannels) {
    const pool = filter.filterPool(eligibleItems, ch, {
      exclusiveRules: config.exclusiveRules, manifest: memberships,
    }).items;
    poolsByChannel.set(ch.id, pool);
  }

  const activeChannels = [...staticChannels];
  for (const b of seasonalBundles) {
    if (!b.activeMonths.includes(month)) continue;
    const members = config.channels.filter((c) => b.channelIDs.includes(c.id));
    const seen = new Set();
    const combined = [];
    for (const m of members) {
      for (const it of filter.filterPool(eligibleItems, m, { exclusiveRules: config.exclusiveRules, manifest: memberships }).items) {
        if (!seen.has(it.id)) { seen.add(it.id); combined.push(it); }
      }
    }
    if (combined.length > 0) {
      const def = {
        id: 1000000 + seededHash(`seasonal:${b.id}`) % 900000,
        number: Math.min(...members.map((m) => m.number)),
        name: b.name,
        colorHex: members[0].colorHex,
        category: 'seasonal',
        minItems: 1,
      };
      activeChannels.push(def);
      poolsByChannel.set(def.id, combined);
    }
  }
  activeChannels.sort((a, b) => a.number - b.number);

  // Build ordered Multi-Part Story units for every TV series
  const seriesEpisodes = new Map();
  for (const it of eligibleItems) {
    if (it.type !== 'episode') continue;
    const key = it.seriesId || normalizeTitle(it.title);
    if (!seriesEpisodes.has(key)) seriesEpisodes.set(key, []);
    seriesEpisodes.get(key).push(it);
  }
  const seriesUnits = new Map();
  const seriesTitle = new Map();
  for (const [key, eps] of seriesEpisodes.entries()) {
    seriesUnits.set(key, buildSeriesUnits(eps));
    seriesTitle.set(key, eps[0].title);
  }

  // Assign one Home Channel per TV series
  const tvChannels = activeChannels.filter((c) => {
    const p = poolsByChannel.get(c.id) || [];
    return p.some((i) => i.type === 'episode');
  });
  const homeBySeries = assignHomeChannels(tvChannels, poolsByChannel);

  // Build recurring Prime Strip roster per TV channel (up to 8 anchor series, 15:00-22:00)
  const nextCursors = JSON.parse(JSON.stringify(cursors || {}));
  function getCursor(seriesKey, daypart) {
    if (!nextCursors[seriesKey]) nextCursors[seriesKey] = { prime: 0, working: 0, overnight: 0 };
    return nextCursors[seriesKey][daypart] || 0;
  }
  function advanceCursor(seriesKey, daypart, unitCount) {
    if (!nextCursors[seriesKey]) nextCursors[seriesKey] = { prime: 0, working: 0, overnight: 0 };
    nextCursors[seriesKey][daypart] = ((nextCursors[seriesKey][daypart] || 0) + 1) % Math.max(1, unitCount);
  }

  const stripsByChannel = new Map();
  const stripHighlights = [];
  for (const ch of tvChannels) {
    const homeSeries = [...seriesUnits.keys()]
      .filter((k) => homeBySeries.get(k) === ch.id)
      .sort((a, b) => seriesUnits.get(b).length - seriesUnits.get(a).length);
    const stripMap = new Map(); // hour -> seriesKey
    const stripHours = [15, 16, 17, 18, 19, 20, 21, 22];
    for (let i = 0; i < Math.min(stripHours.length, homeSeries.length); i++) {
      const hour = stripHours[i];
      const sk = homeSeries[i];
      stripMap.set(hour, sk);
      stripHighlights.push({
        channelId: ch.id,
        channelNumber: ch.number,
        channelName: ch.name,
        seriesKey: sk,
        title: seriesTitle.get(sk),
        hour,
        timeLabel: hour === 12 ? '12:00 PM' : hour > 12 ? `${hour - 12}:00 PM` : `${hour}:00 AM`,
      });
    }
    stripsByChannel.set(ch.id, stripMap);
  }

  // Build promo pool for server-authored bumpers
  const promoPool = [];
  for (const s of stripHighlights) {
    promoPool.push({
      badge: 'DAILY STRIP',
      kicker: `CH ${s.channelNumber} ${s.channelName}`,
      headline: s.title,
      subhead: `Every day at ${s.timeLabel}`,
    });
  }
  for (const ls of lc.leavingSoon) {
    promoPool.push({
      badge: 'LEAVING SOON',
      kicker: 'CATCH IT BEFORE IT GOES',
      headline: ls.title,
      subhead: ls.pruneDate ? `Leaving ${ls.pruneDate}` : 'Leaving soon',
    });
  }
  for (const cs of lc.comingSoon) {
    promoPool.push({
      badge: 'COMING SOON',
      kicker: 'NEXT ON STATICGROOT',
      headline: cs.title,
      subhead: cs.expectedDate ? `Arriving ${cs.expectedDate}` : 'Coming next week',
    });
  }

  // Station-wide overlap tracker: identity -> [{ start, end, channelId }]
  const activeIntervals = new Map();
  function overlapsStation(identity, start, end, excludeChannelId = null) {
    const list = activeIntervals.get(identity);
    if (!list) return false;
    for (const iv of list) {
      if (excludeChannelId != null && iv.channelId === excludeChannelId) continue;
      if (iv.start < end && start < iv.end) return true;
    }
    return false;
  }
  function recordInterval(identity, start, end, channelId) {
    if (!activeIntervals.has(identity)) activeIntervals.set(identity, []);
    activeIntervals.get(identity).push({ start, end, channelId });
  }

  // Per-channel week tracking for Prime variety
  const primeUsedThisWeek = new Map(); // channelId -> Set<itemId>
  const movieAiredCount = new Map(); // channelId -> Map<movieId, count>
  const daysOutput = []; // [{ channelId, dayKey, blocks }]
  const weekDates = Array.from({ length: 7 }, (_, i) => addDays(weekStartDate, i));

  // Stats for verification
  const stats = {
    totalBlocks: 0,
    multiPartGroupsScheduled: 0,
    multiPartSplitCount: 0,
    maxBreakSeconds: 0,
    simultaneousConflicts: 0,
    shortSitcomHours: 0,
  };

  for (let dIdx = 0; dIdx < weekDates.length; dIdx++) {
    const dayKey = weekDates[dIdx];
    const dayStart = localDateTimeUnix(dayKey, DAY_START_HOUR, timeZone);
    const dayEnd = localDateTimeUnix(addDays(dayKey, 1), DAY_START_HOUR, timeZone);
    const airedTodayOnChannel = new Map(); // channelId -> Set<identity>

    for (const ch of activeChannels) {
      const pool = poolsByChannel.get(ch.id) || [];
      if (!pool.length) continue;
      if (!primeUsedThisWeek.has(ch.id)) primeUsedThisWeek.set(ch.id, new Set());
      if (!movieAiredCount.has(ch.id)) movieAiredCount.set(ch.id, new Map());
      airedTodayOnChannel.set(ch.id, new Set());

      const isTvChannel = pool.some((i) => i.type === 'episode');
      const movies = pool.filter((i) => i.type === 'movie');
      const chSeriesKeys = [...new Set(pool.filter((i) => i.type === 'episode').map((i) => i.seriesId || normalizeTitle(i.title)))];
      const homeKeys = chSeriesKeys.filter((k) => homeBySeries.get(k) === ch.id);
      const rerunKeys = chSeriesKeys.filter((k) => homeBySeries.get(k) !== ch.id);
      const orderedSeriesKeys = [...homeKeys, ...rerunKeys];
      const stripMap = stripsByChannel.get(ch.id) || new Map();

      const blocks = [];
      let cursor = dayStart;
      let lastMovieId = null;
      let lastMovieEnd = 0;
      let lastSeriesKey = null;
      const usedShortsToday = new Set();
      let seriesRoundRobin = (dIdx * 3 + ch.id) % Math.max(1, orderedSeriesKeys.length);
      let promoIndex = (dIdx * 7 + ch.id) % Math.max(1, promoPool.length);

      function emitItem(item, startUnix) {
        const dur = item.duration * 60;
        const mId = movieIdentity(item);
        const ident = contentIdentity(item);
        let cur = startUnix;
        if (dur > 1800) {
          const half = Math.floor(dur / 2);
          blocks.push({ itemId: item.id, startUnix: cur, endUnix: cur + half, isBumper: false, mediaOffsetSeconds: 0, isMidBreak: false, movieIdentity: mId });
          cur += half;
          blocks.push({
            itemId: item.id, startUnix: cur, endUnix: cur + MID_BREAK_SECONDS, isBumper: true,
            mediaOffsetSeconds: half, isMidBreak: true, movieIdentity: mId,
            commercials: pickCommercials(commercials, MID_BREAK_SECONDS, `${ch.id}|${cur}|mid`),
          });
          cur += MID_BREAK_SECONDS;
          blocks.push({ itemId: item.id, startUnix: cur, endUnix: cur + (dur - half), isBumper: false, mediaOffsetSeconds: half, isMidBreak: false, movieIdentity: mId });
          cur += (dur - half);
        } else {
          blocks.push({ itemId: item.id, startUnix: cur, endUnix: cur + dur, isBumper: false, mediaOffsetSeconds: 0, isMidBreak: false, movieIdentity: mId });
          cur += dur;
        }
        recordInterval(ident, startUnix, cur, ch.id);
        airedTodayOnChannel.get(ch.id).add(ident);
        if (daypartOf(startUnix, timeZone) === 'prime') primeUsedThisWeek.get(ch.id).add(item.id);
        if (mId) {
          lastMovieId = mId;
          lastMovieEnd = cur;
          const map = movieAiredCount.get(ch.id);
          map.set(mId, (map.get(mId) || 0) + 1);
        }
        return cur;
      }

      function addBreak(nextItem, fromUnix, toUnix) {
        if (toUnix <= fromUnix) return fromUnix;
        let cur = fromUnix;
        // Fill long gaps (> 5 min) before the next :00/:30 boundary with up to 2 unique, channel-appropriate Shorts.
        if (shorts.length > 0 && toUnix - cur > 300) {
          const allowedTags = new Set(['general']);
          if (ch.id === 2 || ch.id === 6) allowedTags.add('scifi');
          if (ch.id === 2 || ch.id === 4 || ch.id === 7 || ch.id === 8) allowedTags.add('action');
          if (ch.id === 3 || ch.id === 5) allowedTags.add('comedy');
          if (ch.id === 9) allowedTags.add('toons');
          let added = 0;
          while (added < 2 && toUnix - cur > 300) {
            const sep = added > 0 ? 60 : 0;
            const availMin = Math.floor((toUnix - cur - sep - MIN_BREAK_SECONDS) / 60);
            const candidates = shorts.filter((s) =>
              s.duration <= availMin &&
              !usedShortsToday.has(s.id) &&
              allowedTags.has(s.tag || 'general')
            );
            if (!candidates.length) break;
            candidates.sort((a, b) => b.duration - a.duration || seededHash(`${ch.id}|${cur}|${a.id}`) - seededHash(`${ch.id}|${cur}|${b.id}`));
            const picked = candidates[0];
            usedShortsToday.add(picked.id);
            if (sep > 0) {
              blocks.push({
                itemId: nextItem.id, startUnix: cur, endUnix: cur + sep,
                isBumper: true, mediaOffsetSeconds: 0, isMidBreak: false,
                movieIdentity: movieIdentity(nextItem),
                commercials: pickCommercials(commercials, sep, `${ch.id}|${cur}|sbrk`),
              });
              cur += sep;
            }
            const sDur = picked.duration * 60;
            blocks.push({
              itemId: picked.id, startUnix: cur, endUnix: cur + sDur,
              isBumper: false, mediaOffsetSeconds: 0, isMidBreak: false, isShort: true, movieIdentity: null,
            });
            cur += sDur;
            added++;
          }
        }
        if (toUnix <= cur) return cur;
        const dur = toUnix - cur;
        if (dur > stats.maxBreakSeconds && toUnix < dayEnd) stats.maxBreakSeconds = dur;
        const promo = promoPool.length > 0 ? promoPool[promoIndex++ % promoPool.length] : null;
        blocks.push({
          itemId: nextItem.id,
          startUnix: cur,
          endUnix: toUnix,
          isBumper: true,
          mediaOffsetSeconds: 0,
          isMidBreak: false,
          movieIdentity: movieIdentity(nextItem),
          promo,
          commercials: pickCommercials(commercials, dur, `${ch.id}|${cur}|brk`),
        });
        return toUnix;
      }

      function pickMovie(atUnix, dp) {
        if (!movies.length) return null;
        const counts = movieAiredCount.get(ch.id);
        const primeUsed = primeUsedThisWeek.get(ch.id);
        const ranked = movies
          .filter((m) => {
            const total = blockRuntimeWithMid(m);
            if (atUnix + total > dayEnd) return false;
            const mId = movieIdentity(m);
            if (mId === lastMovieId && atUnix - lastMovieEnd < 300) return false;
            if (overlapsStation(contentIdentity(m), atUnix, atUnix + total, ch.id)) return false;
            return true;
          })
          .sort((a, b) => {
            const aOver = overlapsStation(contentIdentity(a), atUnix, atUnix + blockRuntimeWithMid(a)) ? 1 : 0;
            const bOver = overlapsStation(contentIdentity(b), atUnix, atUnix + blockRuntimeWithMid(b)) ? 1 : 0;
            if (aOver !== bOver) return aOver - bOver;
            if (dp === 'prime') {
              const aUsed = primeUsed.has(a.id) ? 1 : 0;
              const bUsed = primeUsed.has(b.id) ? 1 : 0;
              if (aUsed !== bUsed) return aUsed - bUsed;
            }
            const aCnt = counts.get(movieIdentity(a)) || 0;
            const bCnt = counts.get(movieIdentity(b)) || 0;
            if (aCnt !== bCnt) return aCnt - bCnt;
            return seededHash(`${dayKey}|${ch.id}|${a.id}`) - seededHash(`${dayKey}|${ch.id}|${b.id}`);
          });
        return ranked[0] || null;
      }

      function pickTvUnit(atUnix, dp) {
        if (!orderedSeriesKeys.length) return null;
        const localHour = zonedParts(atUnix, timeZone).hour;
        const preferredStrip = dp === 'prime' ? stripMap.get(localHour) : null;
        const candidates = [];
        if (preferredStrip) candidates.push(preferredStrip);
        // Rotate through Home Channel series first, then rerun series
        for (let offset = 0; offset < orderedSeriesKeys.length; offset++) {
          const sk = orderedSeriesKeys[(seriesRoundRobin + offset) % orderedSeriesKeys.length];
          if (sk !== preferredStrip) candidates.push(sk);
        }

        // Strict zero-simultaneous-overlap across channels
        for (const allowSameSeries of [false, true]) {
          for (const sk of candidates) {
            if (!allowSameSeries && sk === lastSeriesKey && sk !== preferredStrip) continue;
            const units = seriesUnits.get(sk);
            if (!units || !units.length) continue;
            const idx = getCursor(sk, dp);
            const unit = units[idx % units.length];
            const total = unitTotalSeconds(unit);
            if (atUnix + total > dayEnd) continue;
            const ident = `series:${sk}`;
            if (overlapsStation(ident, atUnix, atUnix + total, ch.id)) continue;
            return { seriesKey: sk, unit, unitCount: units.length };
          }
        }
        return null;
      }

      while (cursor < dayEnd) {
        const plannedMovieStart = blocks.length > 0 ? nextStartAligned(cursor, dayStart, 'movie') : cursor;
        const plannedTvStart = blocks.length > 0 ? nextStartAligned(cursor, dayStart, 'episode') : cursor;
        const dp = daypartOf(isTvChannel ? plannedTvStart : plannedMovieStart, timeZone);
        if (!isTvChannel || (movies.length > 0 && orderedSeriesKeys.length === 0)) {
          const movie = pickMovie(plannedMovieStart, dp);
          if (!movie) break;
          if (blocks.length > 0) {
            if (plannedMovieStart + blockRuntimeWithMid(movie) > dayEnd) break;
            cursor = addBreak(movie, cursor, plannedMovieStart);
          }
          if (overlapsStation(contentIdentity(movie), cursor, cursor + blockRuntimeWithMid(movie), ch.id)) {
            stats.simultaneousConflicts++;
          }
          cursor = emitItem(movie, cursor);
        } else {
          const pick = pickTvUnit(plannedTvStart, dp);
          if (!pick) {
            // Fallback to a movie on mixed channels like TOONS
            const movie = pickMovie(plannedMovieStart, dp);
            if (!movie) break;
            if (blocks.length > 0) {
              if (plannedMovieStart + blockRuntimeWithMid(movie) > dayEnd) break;
              cursor = addBreak(movie, cursor, plannedMovieStart);
            }
            cursor = emitItem(movie, cursor);
            continue;
          }
          const { seriesKey, unit, unitCount } = pick;
          // Clock-friendly HBO/cable packing:
          // - Short sitcoms (<= 25 min): pack 3 if they fit in a 60-min slot, else 2 with a 2-min break.
          // - Hour-long dramas (36..52 min): pack 2 into a 90-min block (:00 -> :30 -> :00) with a 2-min break!
          const toAir = [...unit];
          let unitsConsumed = 1;
          const interEpBreak = unit[0].duration <= 25 ? 60 : 120;
          if (unit.length === 1 && unit[0].duration <= 25) {
            let running = blockRuntimeWithMid(unit[0]);
            for (let extra = 1; extra <= 2; extra++) {
              const nextIdx = (getCursor(seriesKey, dp) + extra) % unitCount;
              const nextUnit = seriesUnits.get(seriesKey)[nextIdx];
              if (!nextUnit || nextUnit.length > 1 || nextUnit[0].duration > 25) break;
              const addDur = interEpBreak + blockRuntimeWithMid(nextUnit[0]);
              if (running + addDur > 3570) break; // keep 3-ep sitcom block cleanly inside 60 min!
              if (plannedTvStart + running + addDur > dayEnd) break;
              if (overlapsStation(`series:${seriesKey}`, plannedTvStart, plannedTvStart + running + addDur, ch.id)) break;
              toAir.push(nextUnit[0]);
              running += addDur;
              unitsConsumed++;
            }
            if (toAir.length === 3) stats.shortSitcomHours++;
          } else if (unit.length === 1 && unit[0].duration >= 36 && unit[0].duration <= 52) {
            const nextIdx = (getCursor(seriesKey, dp) + 1) % unitCount;
            const nextUnit = seriesUnits.get(seriesKey)[nextIdx];
            if (nextUnit && nextUnit.length === 1 && nextUnit[0].duration >= 36 && nextUnit[0].duration <= 52) {
              const running = blockRuntimeWithMid(unit[0]) + interEpBreak + blockRuntimeWithMid(nextUnit[0]);
              if (running <= 5370 && plannedTvStart + running <= dayEnd &&
                  !overlapsStation(`series:${seriesKey}`, plannedTvStart, plannedTvStart + running, ch.id)) {
                toAir.push(nextUnit[0]);
                unitsConsumed = 2;
              }
            }
          }

          if (blocks.length > 0) {
            const needed = toAir.reduce((a, ep, i) => a + blockRuntimeWithMid(ep) + (i > 0 ? interEpBreak : 0), 0);
            if (plannedTvStart + needed > dayEnd) break;
            cursor = addBreak(toAir[0], cursor, plannedTvStart);
          }

          if (unit.length > 1) stats.multiPartGroupsScheduled++;
          for (let eIdx = 0; eIdx < toAir.length; eIdx++) {
            const ep = toAir[eIdx];
            if (eIdx > 0) cursor = addBreak(ep, cursor, cursor + interEpBreak);
            if (overlapsStation(contentIdentity(ep), cursor, cursor + blockRuntimeWithMid(ep), ch.id)) {
              stats.simultaneousConflicts++;
            }
            cursor = emitItem(ep, cursor);
          }
          for (let u = 0; u < unitsConsumed; u++) advanceCursor(seriesKey, dp, unitCount);
          lastSeriesKey = seriesKey;
          seriesRoundRobin = (seriesRoundRobin + 1) % Math.max(1, orderedSeriesKeys.length);
        }
      }

      if (cursor < dayEnd && blocks.length > 0) {
        const lastProgram = [...blocks].reverse().find((b) => !b.isBumper) || blocks[blocks.length - 1];
        const promo = promoPool.length > 0 ? promoPool[promoIndex++ % promoPool.length] : null;
        blocks.push({
          itemId: lastProgram.itemId,
          startUnix: cursor,
          endUnix: dayEnd,
          isBumper: true,
          mediaOffsetSeconds: 0,
          isMidBreak: false,
          movieIdentity: lastProgram.movieIdentity || null,
          promo,
          commercials: pickCommercials(commercials, dayEnd - cursor, `${ch.id}|${cursor}|end`),
        });
      }

      stats.totalBlocks += blocks.length;
      daysOutput.push({ channelId: ch.id, dayKey, blocks });
    }
  }

  return {
    weekStartDate,
    weekDates,
    timeZone,
    channels: activeChannels,
    days: daysOutput,
    cursors: nextCursors,
    strips: stripHighlights,
    leavingSoon: lc.leavingSoon,
    comingSoon: lc.comingSoon,
    stats,
  };
}

module.exports = {
  MAX_BREAK_SECONDS,
  DAY_START_HOUR,
  fetchJellyfinLibrary,
  buildSeriesUnits,
  buildBroadcastWeek,
  nextMondayDate,
  currentMondayDate,
  daypartOf,
  formatLocalTime,
  localDateTimeUnix,
  addDays,
  zonedParts,
};
