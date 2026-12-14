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

const MAX_BREAK_SECONDS = 300;
const SHORT_BRIDGE_MAX_SECONDS = 1200;
const MIN_BREAK_SECONDS = 30;
const FINE_GRID = 300;
const MID_BREAK_SECONDS = 60;
const DAY_START_HOUR = 3;
const PRUNE_CUTOFF_DAYS = 7;
const LEAVING_SOON_MAX_DAYS = 21;
const FILM_HISTORY_DAYS = 30;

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

/** Minutes east of UTC for timeZone at that instant (negative in the Americas). */
function utcOffsetMinutes(unixSeconds, timeZone) {
  const p = zonedParts(unixSeconds, timeZone);
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
  return Math.round((localAsUtc - unixSeconds) / 60);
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
 * Whether an item > 30 min should include a 60s mid-break.
 * Skips the mid-break if the item already finishes on or within 90s before a clock boundary,
 * preventing exact-hour (60m) or 2-hour (119-120m) titles from spilling past :00/:30/:15.
 */
function shouldUseMidBreak(item, startUnix, dayStart, nextType, allowMidBreak = true) {
  if (!allowMidBreak) return false;
  const dur = item.duration * 60;
  if (dur <= 1800) return false;
  const grid = nextType === 'movie' ? 900 : 1800;
  const endNoMid = startUnix + dur;
  const rem = (grid - (((endNoMid - dayStart) % grid) + grid) % grid) % grid;
  return rem > 90;
}

function itemRuntimeSeconds(item, startUnix, dayStart, nextType, allowMidBreak = true) {
  const dur = item.duration * 60;
  return shouldUseMidBreak(item, startUnix, dayStart, nextType, allowMidBreak) ? dur + MID_BREAK_SECONDS : dur;
}

function blockRuntimeWithMid(item) {
  const dur = item.duration * 60;
  return dur > 1800 ? dur + MID_BREAK_SECONDS : dur;
}

function packDurationSeconds(epList, startUnix, dayStart, interEpBreak) {
  const allowMid = epList.length === 1;
  let cur = startUnix;
  for (let i = 0; i < epList.length; i++) {
    if (i > 0) cur += interEpBreak;
    cur += itemRuntimeSeconds(epList[i], cur, dayStart, 'episode', allowMid);
  }
  return cur - startUnix;
}

function unitTotalSeconds(unit, startUnix = 0, dayStart = 0) {
  const interEpBreak = unit.length > 1 ? 60 : 0;
  return packDurationSeconds(unit, startUnix, dayStart, interEpBreak);
}

function allowedShortTagsForChannel(channelId) {
  const allowedTags = new Set(['general']);
  if (channelId === 2 || channelId === 6) allowedTags.add('scifi');
  if (channelId === 2 || channelId === 4 || channelId === 7 || channelId === 8) allowedTags.add('action');
  if (channelId === 3 || channelId === 5) allowedTags.add('comedy');
  if (channelId === 9) allowedTags.add('toons');
  return allowedTags;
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
    // A seasonal channel carries single episodes of a series, so it is never that series's home.
    if (ch.category === 'seasonal') continue;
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
  filmHistory = {},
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
  const poolOptions = { exclusiveRules: config.exclusiveRules, manifest: memberships };
  for (const ch of staticChannels) {
    if (ch.rules?.catchAll) continue;
    poolsByChannel.set(ch.id, filter.filterPool(eligibleItems, ch, poolOptions).items);
  }

  const activeChannels = [...staticChannels];
  for (const b of seasonalBundles) {
    if (!b.activeMonths.includes(month)) continue;
    const members = config.channels.filter((c) => b.channelIDs.includes(c.id));
    const seen = new Set();
    const combined = [];
    for (const m of members) {
      for (const it of filter.filterPool(eligibleItems, m, poolOptions).items) {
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
  for (const ch of staticChannels) {
    if (!ch.rules?.catchAll) continue;
    const others = activeChannels.filter((c) => c.id !== ch.id).map((c) => poolsByChannel.get(c.id) || []);
    poolsByChannel.set(ch.id, filter.catchAllPool(eligibleItems, ch, others, poolOptions));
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

  // Per-channel week tracking for Prime variety & balanced rotation
  const itemById = new Map(eligibleItems.map((it) => [it.id, it]));
  // When each film last aired anywhere on the station, carried in from earlier weeks, so the
  // film that has waited longest goes first on every channel that holds it.
  const weekStartUnix = localDateTimeUnix(weekStartDate, DAY_START_HOUR, timeZone);
  const filmLastAired = new Map(Object.entries(filmHistory || {}));
  const lastAiredDay = (identity) => {
    const at = filmLastAired.get(identity);
    return at == null ? -Infinity : Math.floor((at - weekStartUnix) / 86400);
  };
  // Seasonal channels are packed first each day, so they get first pick of their few titles.
  const buildOrder = [...activeChannels].sort((a, b) =>
    (a.category === 'seasonal' ? 0 : 1) - (b.category === 'seasonal' ? 0 : 1) || a.number - b.number);
  const seriesAiredCount = new Map(); // channelId -> Map<seriesKey, count>
  const airedSeconds = new Map(); // channelId -> { movie, episode }, for channels that carry both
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

    for (const ch of buildOrder) {
      const pool = poolsByChannel.get(ch.id) || [];
      if (!pool.length) continue;
      if (!seriesAiredCount.has(ch.id)) seriesAiredCount.set(ch.id, new Map());
      airedTodayOnChannel.set(ch.id, new Set());

      const isTvChannel = pool.some((i) => i.type === 'episode');
      const movies = pool.filter((i) => i.type === 'movie');
      const chSeriesKeys = [...new Set(pool.filter((i) => i.type === 'episode').map((i) => i.seriesId || normalizeTitle(i.title)))];
      const homeKeys = chSeriesKeys.filter((k) => homeBySeries.get(k) === ch.id);
      const rerunKeys = chSeriesKeys.filter((k) => homeBySeries.get(k) !== ch.id);
      const orderedSeriesKeys = [...homeKeys, ...rerunKeys];
      const stripMap = stripsByChannel.get(ch.id) || new Map();

      // A channel that holds only some episodes of a series (a holiday channel) airs those
      // episodes, on its own cursor, and leaves the series's place everywhere else alone.
      const partialUnits = new Map();
      for (const key of chSeriesKeys) {
        const held = pool.filter((i) => i.type === 'episode' && (i.seriesId || normalizeTitle(i.title)) === key);
        if (held.length < (seriesEpisodes.get(key) || []).length) {
          held.sort((a, b) => (a.season ?? 999) - (b.season ?? 999) || (a.episode ?? 999) - (b.episode ?? 999) || a.id.localeCompare(b.id));
          partialUnits.set(key, held.map((ep) => [ep]));
        }
      }
      const unitsFor = (key) => partialUnits.get(key) || seriesUnits.get(key);
      const cursorKey = (key) => (partialUnits.has(key) ? `${key}@${ch.id}` : key);

      // Films and series on one channel share airtime in proportion to how much of each it holds.
      const isMixed = movies.length > 0 && chSeriesKeys.length > 0;
      const poolSeconds = { movie: 0, episode: 0 };
      for (const i of pool) poolSeconds[i.type] += i.duration * 60;
      if (!airedSeconds.has(ch.id)) airedSeconds.set(ch.id, { movie: 0, episode: 0 });
      const aired = airedSeconds.get(ch.id);
      const filmsAreBehind = () => aired.movie / poolSeconds.movie <= aired.episode / poolSeconds.episode;
      const nextStripStart = (atUnix) => {
        for (const hour of [...stripMap.keys()].sort((a, b) => a - b)) {
          if (airedStripsToday.has(hour)) continue;
          const start = localDateTimeUnix(dayKey, hour, timeZone);
          if (start > atUnix) return start;
        }
        return dayEnd;
      };

      const blocks = [];
      let cursor = dayStart;
      let lastMovieId = null;
      let lastMovieEnd = 0;
      let lastSeriesKey = null;
      const usedShortsInDaypart = new Set();
      const shortUseCount = new Map();
      const airedStripsToday = new Set();
      const allowedTags = allowedShortTagsForChannel(ch.id);
      let seriesRoundRobin = (dIdx * 3 + ch.id) % Math.max(1, orderedSeriesKeys.length);
      let promoIndex = (dIdx * 7 + ch.id) % Math.max(1, promoPool.length);

      function emitItem(item, startUnix, nextType, allowMidBreak = true) {
        const dur = item.duration * 60;
        const mId = movieIdentity(item);
        const ident = contentIdentity(item);
        let cur = startUnix;
        if (shouldUseMidBreak(item, startUnix, dayStart, nextType, allowMidBreak)) {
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
        aired[item.type] += dur;
        airedTodayOnChannel.get(ch.id).add(ident);
        if (mId) {
          lastMovieId = mId;
          lastMovieEnd = cur;
          filmLastAired.set(mId, startUnix);
        }
        return cur;
      }

      function planShortsForGap(fromUnix, toUnix, dp) {
        if (!shorts.length || toUnix - fromUnix <= MAX_BREAK_SECONDS) {
          return { picked: [], remainingBreak: Math.max(0, toUnix - fromUnix) };
        }
        let cur = fromUnix;
        const picked = [];
        const localUsed = new Set();
        for (let added = 0; added < 2 && toUnix - cur > MAX_BREAK_SECONDS; added++) {
          const sep = added > 0 ? 60 : 0;
          const availMin = Math.floor((toUnix - cur - sep - MIN_BREAK_SECONDS) / 60);
          if (availMin < 4) break;
          // Prefer unused-in-daypart category-matched shorts; gracefully fall back before allowing a long break.
          const pools = [
            (s) => !usedShortsInDaypart.has(`${dp}|${s.id}`) && allowedTags.has(s.tag || 'general'),
            (s) => !usedShortsInDaypart.has(`${dp}|${s.id}`),
            (s) => allowedTags.has(s.tag || 'general'),
            () => true,
          ];
          let candidates = [];
          for (const pred of pools) {
            candidates = shorts.filter((s) => s.duration <= availMin && !localUsed.has(s.id) && pred(s));
            if (candidates.length) break;
          }
          if (!candidates.length) break;
          candidates.sort((a, b) =>
            b.duration - a.duration ||
            (shortUseCount.get(a.id) || 0) - (shortUseCount.get(b.id) || 0) ||
            seededHash(`${ch.id}|${cur}|${a.id}`) - seededHash(`${ch.id}|${cur}|${b.id}`)
          );
          const chosen = candidates[0];
          localUsed.add(chosen.id);
          picked.push({ short: chosen, sep });
          cur += sep + chosen.duration * 60;
        }
        return { picked, remainingBreak: Math.max(0, toUnix - cur) };
      }

      function planNextStart(fromUnix, nextType, dp, requireMinBreak = false) {
        if (blocks.length === 0) return { startUnix: fromUnix, plannedShorts: [] };
        const baseGrid = nextType === 'movie' ? 900 : 1800;
        const offsetFromDay = fromUnix - dayStart;
        // Exact boundary landing: avoid a 15-30m jump caused solely by MIN_BREAK_SECONDS.
        if (!requireMinBreak && offsetFromDay % baseGrid === 0) {
          return { startUnix: fromUnix, plannedShorts: [] };
        }
        const minBreak = requireMinBreak ? 300 : MIN_BREAK_SECONDS;
        const ceilGrid = (grid) => dayStart + Math.ceil((offsetFromDay + minBreak) / grid) * grid;

        // 1) Direct reach within MAX_BREAK_SECONDS (prefer :00 > :30 > :15/:45)
        const directGrids = nextType === 'movie' ? [3600, 1800, 900] : [3600, 1800, 900];
        for (const grid of directGrids) {
          const cand = ceilGrid(grid);
          if (cand <= dayEnd && cand - fromUnix <= MAX_BREAK_SECONDS) {
            return { startUnix: cand, plannedShorts: [] };
          }
        }

        // 2) Short-bridged reach to :00 or :30 (and :15/:45 for movies) leaving <= MAX_BREAK_SECONDS bare break
        if (shorts.length > 0 && !requireMinBreak) {
          const bridgeGrids = nextType === 'movie' ? [3600, 1800, 900] : [3600, 1800];
          for (const grid of bridgeGrids) {
            const cand = ceilGrid(grid);
            if (cand <= dayEnd && cand - fromUnix <= SHORT_BRIDGE_MAX_SECONDS) {
              const plan = planShortsForGap(fromUnix, cand, dp);
              if (plan.picked.length > 0 && plan.remainingBreak <= MAX_BREAK_SECONDS) {
                return { startUnix: cand, plannedShorts: plan.picked };
              }
            }
          }
        }

        // 3) Hard-cap fallback: next 5-minute mark (guaranteed <= MAX_BREAK_SECONDS = 300s)
        const fine = ceilGrid(FINE_GRID);
        return { startUnix: Math.min(dayEnd, fine), plannedShorts: [] };
      }

      function clockFitScore(endUnix, nextType, dp) {
        const offset = endUnix - dayStart;
        const remHour = (3600 - (offset % 3600)) % 3600;
        const remHalf = (1800 - (offset % 1800)) % 1800;
        const remQtr = (900 - (offset % 900)) % 900;
        if (remHour <= MAX_BREAK_SECONDS) return 0;
        if (shorts.length > 0 && remHour <= SHORT_BRIDGE_MAX_SECONDS &&
            planShortsForGap(endUnix, endUnix + remHour, dp).remainingBreak <= MAX_BREAK_SECONDS) {
          return 1;
        }
        if (remHalf <= MAX_BREAK_SECONDS) return 2;
        if (shorts.length > 0 && remHalf <= SHORT_BRIDGE_MAX_SECONDS &&
            planShortsForGap(endUnix, endUnix + remHalf, dp).remainingBreak <= MAX_BREAK_SECONDS) {
          return 3;
        }
        if (remQtr <= MAX_BREAK_SECONDS) return 4;
        return 5;
      }

      function addBreak(nextItem, fromUnix, toUnix, dp, prePlannedShorts = null) {
        if (toUnix <= fromUnix) return fromUnix;
        let cur = fromUnix;
        const toInsert = prePlannedShorts !== null
          ? prePlannedShorts
          : (shorts.length > 0 && toUnix - cur > MAX_BREAK_SECONDS ? planShortsForGap(cur, toUnix, dp).picked : []);
        for (const { short: picked, sep } of toInsert) {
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
          usedShortsInDaypart.add(`${dp}|${picked.id}`);
          shortUseCount.set(picked.id, (shortUseCount.get(picked.id) || 0) + 1);
          cur += sDur;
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

      function pickMovie(atUnix, dp, latestEnd = dayEnd) {
        if (!movies.length) return null;
        const ranked = movies
          .map((m) => {
            const total = itemRuntimeSeconds(m, atUnix, dayStart, 'movie', true);
            return { m, total, fit: clockFitScore(atUnix + total, 'movie', dp) };
          })
          .filter(({ m, total }) => {
            if (atUnix + total > latestEnd) return false;
            const mId = movieIdentity(m);
            if (mId === lastMovieId && atUnix - lastMovieEnd < 300) return false;
            if (overlapsStation(contentIdentity(m), atUnix, atUnix + total, ch.id)) return false;
            return true;
          })
          .sort((a, b) => {
            const aOver = overlapsStation(contentIdentity(a.m), atUnix, atUnix + a.total) ? 1 : 0;
            const bOver = overlapsStation(contentIdentity(b.m), atUnix, atUnix + b.total) ? 1 : 0;
            if (aOver !== bOver) return aOver - bOver;
            // Least recently aired first, by broadcast day. Films last seen on the same day
            // are ordered by how well they land on the clock.
            const aDay = lastAiredDay(movieIdentity(a.m));
            const bDay = lastAiredDay(movieIdentity(b.m));
            if (aDay !== bDay) return aDay - bDay;
            if (a.fit !== b.fit) return a.fit - b.fit;
            return seededHash(`${dayKey}|${ch.id}|${a.m.id}`) - seededHash(`${dayKey}|${ch.id}|${b.m.id}`);
          });
        return ranked[0]?.m || null;
      }

      function buildBestPack(seriesKey, unit, unitCount, atUnix, dp) {
        const baseDur = unit[0].duration;
        if (unit.length > 1) {
          const interEpBreak = 60;
          const total = packDurationSeconds(unit, atUnix, dayStart, interEpBreak);
          if (atUnix + total > dayEnd) return null;
          if (overlapsStation(`series:${seriesKey}`, atUnix, atUnix + total, ch.id)) return null;
          return {
            toAir: [...unit], unitsConsumed: 1, interEpBreak, total,
            fit: clockFitScore(atUnix + total, 'episode', dp),
          };
        }
        const interEpBreak = baseDur <= 26 ? 60 : 60;
        const maxPack = baseDur <= 15 ? 5 : baseDur <= 26 ? 3 : (baseDur >= 36 && baseDur <= 45) ? 2 : 1;
        const maxSpan = baseDur <= 15 ? 3600 : baseDur <= 26 ? 4320 : 5400;
        const startIdx = getCursor(cursorKey(seriesKey), dp);
        const options = [];
        const eps = [unit[0]];
        for (let k = 1; k <= maxPack; k++) {
          if (k > 1) {
            const nextUnit = unitsFor(seriesKey)[(startIdx + k - 1) % unitCount];
            if (!nextUnit || nextUnit.length > 1) break;
            const d = nextUnit[0].duration;
            if (baseDur <= 15 && d > 15) break;
            if (baseDur <= 26 && d > 26) break;
            if (baseDur >= 36 && (d < 36 || d > 45)) break;
            eps.push(nextUnit[0]);
          }
          const total = packDurationSeconds(eps, atUnix, dayStart, interEpBreak);
          if (k > 1 && total > maxSpan) break;
          if (atUnix + total > dayEnd) break;
          if (overlapsStation(`series:${seriesKey}`, atUnix, atUnix + total, ch.id)) break;
          const fit = clockFitScore(atUnix + total, 'episode', dp);
          // Slight preference for packing tiny cartoons into >= 25m blocks and keeping regular shows tidy.
          const prefPenalty = (baseDur <= 15 && total < 1500) ? 1.5 : (k > 1 && baseDur >= 36 && fit >= 4) ? 0.5 : 0;
          options.push({
            toAir: [...eps], unitsConsumed: k, interEpBreak, total, fit,
            rank: fit + prefPenalty + (k === 1 ? 0 : 0.05 * k),
          });
        }
        if (!options.length) return null;
        options.sort((a, b) => a.rank - b.rank || a.total - b.total);
        return options[0];
      }

      function pickTvUnit(atUnix, dp) {
        if (!orderedSeriesKeys.length) return null;
        const local = zonedParts(atUnix, timeZone);
        const stripCandidate = dp === 'prime' && local.minute <= 15 && !airedStripsToday.has(local.hour)
          ? stripMap.get(local.hour)
          : null;

        // Try Daily Strip first when aligned near the top of its strip hour
        if (stripCandidate) {
          const units = unitsFor(stripCandidate);
          if (units && units.length) {
            const idx = getCursor(cursorKey(stripCandidate), dp);
            const unit = units[idx % units.length];
            const pack = buildBestPack(stripCandidate, unit, units.length, atUnix, dp);
            if (pack) {
              return { seriesKey: stripCandidate, unit, unitCount: units.length, pack, stripHour: local.hour };
            }
          }
        }

        const candidates = [];
        for (let offset = 0; offset < orderedSeriesKeys.length; offset++) {
          const sk = orderedSeriesKeys[(seriesRoundRobin + offset) % orderedSeriesKeys.length];
          if (sk !== stripCandidate) candidates.push({ sk, offset });
        }

        // Strict zero-simultaneous-overlap across channels; balance series airings while preferring clock-fit
        const sCounts = seriesAiredCount.get(ch.id);
        for (const allowSameSeries of [false, true]) {
          const viable = [];
          for (const { sk, offset } of candidates) {
            if (!allowSameSeries && sk === lastSeriesKey) continue;
            const units = unitsFor(sk);
            if (!units || !units.length) continue;
            const idx = getCursor(cursorKey(sk), dp);
            const unit = units[idx % units.length];
            const pack = buildBestPack(sk, unit, units.length, atUnix, dp);
            if (!pack) continue;
            const isHome = homeBySeries.get(sk) === ch.id ? 0 : 1;
            const cnt = sCounts.get(sk) || 0;
            viable.push({ seriesKey: sk, unit, unitCount: units.length, pack, stripHour: null, isHome, cnt, offset });
            if (viable.length >= 12) break;
          }
          if (!viable.length) continue;
          const minHome = Math.min(...viable.map((v) => v.isHome));
          const homePool = viable.filter((v) => v.isHome === minHome);
          const minCnt = Math.min(...homePool.map((v) => v.cnt));
          // Keep every series within 1 airing of the least-aired series on the channel, then optimize clock fit.
          const fairPool = homePool.filter((v) => v.cnt <= minCnt + 1);
          fairPool.sort((a, b) =>
            a.pack.fit - b.pack.fit ||
            a.cnt - b.cnt ||
            a.offset - b.offset
          );
          return fairPool[0];
        }
        return null;
      }

      while (cursor < dayEnd) {
        const dpNow = daypartOf(cursor, timeZone);
        const moviePlan = planNextStart(cursor, 'movie', dpNow, !isTvChannel && movies.length === 1);
        const tvPlan = planNextStart(cursor, 'episode', dpNow, false);
        const plannedMovieStart = moviePlan.startUnix;
        const plannedTvStart = tvPlan.startUnix;
        const dp = daypartOf(isTvChannel ? plannedTvStart : plannedMovieStart, timeZone);
        let filmTurn = null;
        if (isMixed && filmsAreBehind()) {
          const local = zonedParts(plannedMovieStart, timeZone);
          const movieDp = daypartOf(plannedMovieStart, timeZone);
          const stripDue = movieDp === 'prime' && local.minute <= 15 && stripMap.has(local.hour) && !airedStripsToday.has(local.hour);
          if (!stripDue) filmTurn = pickMovie(plannedMovieStart, movieDp, nextStripStart(plannedMovieStart));
        }
        if (!isTvChannel || (movies.length > 0 && orderedSeriesKeys.length === 0) || filmTurn) {
          const movie = filmTurn || pickMovie(plannedMovieStart, dp);
          if (!movie) break;
          const mDur = itemRuntimeSeconds(movie, plannedMovieStart, dayStart, 'movie', true);
          if (blocks.length > 0) {
            if (plannedMovieStart + mDur > dayEnd) break;
            cursor = addBreak(movie, cursor, plannedMovieStart, dp, moviePlan.plannedShorts);
          }
          if (overlapsStation(contentIdentity(movie), cursor, cursor + mDur, ch.id)) {
            stats.simultaneousConflicts++;
          }
          cursor = emitItem(movie, cursor, 'movie', true);
        } else {
          const pick = pickTvUnit(plannedTvStart, dp);
          if (!pick) {
            // Fallback to a movie on mixed channels like TOONS
            const movie = pickMovie(plannedMovieStart, dp);
            if (!movie) break;
            const mDur = itemRuntimeSeconds(movie, plannedMovieStart, dayStart, 'movie', true);
            if (blocks.length > 0) {
              if (plannedMovieStart + mDur > dayEnd) break;
              cursor = addBreak(movie, cursor, plannedMovieStart, dp, moviePlan.plannedShorts);
            }
            cursor = emitItem(movie, cursor, 'movie', true);
            continue;
          }
          const { seriesKey, unit, unitCount, pack, stripHour } = pick;
          const { toAir, unitsConsumed, interEpBreak, total } = pack;
          if (toAir.length >= 3 && unit[0].duration <= 26) stats.shortSitcomHours++;

          if (blocks.length > 0) {
            if (plannedTvStart + total > dayEnd) break;
            cursor = addBreak(toAir[0], cursor, plannedTvStart, dp, tvPlan.plannedShorts);
          }

          if (stripHour != null) airedStripsToday.add(stripHour);
          if (unit.length > 1) stats.multiPartGroupsScheduled++;
          const allowMid = toAir.length === 1;
          for (let eIdx = 0; eIdx < toAir.length; eIdx++) {
            const ep = toAir[eIdx];
            if (eIdx > 0) cursor = addBreak(ep, cursor, cursor + interEpBreak, dp, []);
            const epDur = itemRuntimeSeconds(ep, cursor, dayStart, 'episode', allowMid);
            if (overlapsStation(contentIdentity(ep), cursor, cursor + epDur, ch.id)) {
              stats.simultaneousConflicts++;
            }
            cursor = emitItem(ep, cursor, 'episode', allowMid);
          }
          for (let u = 0; u < unitsConsumed; u++) advanceCursor(cursorKey(seriesKey), dp, unitCount);
          const sCounts = seriesAiredCount.get(ch.id);
          sCounts.set(seriesKey, (sCounts.get(seriesKey) || 0) + 1);
          lastSeriesKey = seriesKey;
          seriesRoundRobin = (seriesRoundRobin + 1) % Math.max(1, orderedSeriesKeys.length);
        }
      }

      if (cursor < dayEnd && blocks.length > 0) {
        const lastProgram = [...blocks].reverse().find((b) => !b.isBumper) || blocks[blocks.length - 1];
        const lastItem = itemById.get(lastProgram.itemId) || { id: lastProgram.itemId, type: 'episode', title: '' };
        const endDp = daypartOf(cursor, timeZone);
        if (shorts.length > 0 && dayEnd - cursor > MAX_BREAK_SECONDS) {
          const endPlan = planShortsForGap(cursor, dayEnd, endDp);
          if (endPlan.picked.length > 0) {
            cursor = addBreak(lastItem, cursor, dayEnd, endDp, endPlan.picked);
          }
        }
        if (cursor < dayEnd) {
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
    filmHistory: Object.fromEntries([...filmLastAired].filter(([, at]) => at >= weekStartUnix - FILM_HISTORY_DAYS * 86400)),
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
  utcOffsetMinutes,
};
