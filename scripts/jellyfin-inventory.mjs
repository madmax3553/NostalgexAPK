#!/usr/bin/env node
/**
 * Read-only Jellyfin library inventory and channels.json sizing audit.
 *
 * Usage:
 *   node scripts/jellyfin-inventory.mjs --key <API_KEY> [--url <JELLYFIN_URL>]
 *   JELLYFIN_API_KEY=<API_KEY> node scripts/jellyfin-inventory.mjs
 *
 * If --url is omitted, reads the first URL from android/local.properties
 * (DEFAULT_JELLYFIN_URLS). Never writes credentials or server data to disk.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filter = require(path.join(ROOT, 'scripts/nostalgex-channel-filter.cjs'));

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1]?.startsWith('--') ? true : process.argv[++i];
}

function defaultUrlFromProps() {
  const file = path.join(ROOT, 'android/local.properties');
  if (!fs.existsSync(file)) return '';
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^DEFAULT_JELLYFIN_URLS\s*=\s*(.+)$/);
    if (m) return m[1].split(',')[0].trim();
  }
  return '';
}

const serverURL = String(args.url || process.env.JELLYFIN_URL || defaultUrlFromProps()).replace(/\/+$/, '');
const apiKey = String(args.key || process.env.JELLYFIN_API_KEY || '');
if (!serverURL || !apiKey) {
  console.error('Usage: node scripts/jellyfin-inventory.mjs --key <API_KEY> [--url <JELLYFIN_URL>]');
  process.exit(1);
}

const auth = `MediaBrowser Client="StaticGrootInventory", Device="CLI", DeviceId="staticgroot-inv", Version="1.0", Token="${apiKey}"`;

async function jf(pathname, query = {}) {
  const url = new URL(serverURL + pathname);
  for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: { Accept: 'application/json', Authorization: auth } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${pathname}`);
  return res.json();
}

const PART_RE = /(?:\b(?:part|pt\.?)\s*(?:[0-9]{1,2}|i{1,3}|iv|v|one|two|three)\b|\(\s*[1-9]\s*\)\s*$)/i;
const TBC_RE = /to be continued|part\s+1\s+of\s+\d|first\s+(?:part\s+)?of\s+a\s+(?:two|three|multi)-?part/i;

async function main() {
  const users = await jf('/Users');
  const user = args.user ? users.find((u) => u.Name === args.user) : users[0];
  if (!user) throw new Error('No Jellyfin user found');
  const views = (await jf(`/Users/${user.Id}/Views`)).Items || [];

  const movies = [];
  const series = [];
  const episodes = [];
  let commercials = 0;

  for (const v of views) {
    const ct = (v.CollectionType || '').toLowerCase();
    if (/commercial/i.test(v.Name || '')) {
      const c = await jf('/Items', { userId: user.Id, ParentId: v.Id, Recursive: 'true', Limit: 500 });
      commercials += (c.Items || []).length;
      continue;
    }
    if (ct === 'movies') {
      const r = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true', IncludeItemTypes: 'Movie',
        Fields: 'ProviderIds,Overview,Genres,Studios,ProductionYear,PremiereDate,DateCreated,UserData', Limit: 2000,
      });
      movies.push(...(r.Items || []));
    } else if (ct === 'tvshows') {
      const sr = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true', IncludeItemTypes: 'Series',
        Fields: 'ProviderIds,Overview,Genres,Studios,ProductionYear,PremiereDate,DateCreated', Limit: 1000,
      });
      series.push(...(sr.Items || []));
      const er = await jf('/Items', {
        userId: user.Id, ParentId: v.Id, Recursive: 'true', IncludeItemTypes: 'Episode',
        Fields: 'ProviderIds,Overview,Genres,ProductionYear,PremiereDate,DateCreated,UserData', Limit: 10000,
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
      id: m.Id, title: m.Name || '', type: 'movie', genres: m.Genres || [],
      year: m.ProductionYear || null, contentRating: m.OfficialRating || '',
      duration: dur, rating: m.CommunityRating || 0, viewCount: m.UserData?.PlayCount || 0,
      addedAt: m.DateCreated ? Math.floor(Date.parse(m.DateCreated) / 1000) : 0,
      tmdbID: m.ProviderIds?.Tmdb || null, summary: m.Overview || '',
    });
  }
  for (const e of episodes) {
    const dur = Math.floor((e.RunTimeTicks || 0) / 600_000_000);
    if (dur <= 0) continue;
    const show = seriesById.get(e.SeriesId);
    items.push({
      id: e.Id, title: show?.Name || e.SeriesName || '', episodeTitle: e.Name || '',
      seriesId: e.SeriesId || null, season: e.ParentIndexNumber || 0, episode: e.IndexNumber || 0,
      type: 'episode', genres: show?.Genres || e.Genres || [],
      year: show?.ProductionYear || e.ProductionYear || null,
      contentRating: show?.OfficialRating || e.OfficialRating || '',
      duration: dur, rating: show?.CommunityRating || 0, viewCount: e.UserData?.PlayCount || 0,
      addedAt: e.DateCreated ? Math.floor(Date.parse(e.DateCreated) / 1000) : 0,
      tmdbID: show?.ProviderIds?.Tmdb || null, summary: e.Overview || show?.Overview || '',
    });
  }

  const movieHrs = items.filter((i) => i.type === 'movie').reduce((a, i) => a + i.duration / 60, 0);
  const epHrs = items.filter((i) => i.type === 'episode').reduce((a, i) => a + i.duration / 60, 0);
  const multiPartCount = items.filter((i) => i.type === 'episode' && (PART_RE.test(i.episodeTitle || '') || TBC_RE.test(i.summary || ''))).length;

  console.log(`LIBRARY TOTALS`);
  console.log(`  Movies:      ${items.filter((i) => i.type === 'movie').length} (${movieHrs.toFixed(1)}h)`);
  console.log(`  TV Series:   ${series.length} series, ${items.filter((i) => i.type === 'episode').length} episodes (${epHrs.toFixed(1)}h)`);
  console.log(`  Commercials: ${commercials} clips`);
  console.log(`  Multi-part:  ${multiPartCount} episode part markers detected`);

  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'channels.json'), 'utf8'));
  const memberships = JSON.parse(fs.readFileSync(path.join(ROOT, 'channels-memberships.json'), 'utf8'));
  console.log(`\nCHANNELS (channels.json v${config.version})`);
  for (const ch of config.channels) {
    const pool = filter.filterPool(items, ch, { exclusiveRules: config.exclusiveRules, manifest: memberships }).items;
    const hrs = pool.reduce((a, i) => a + i.duration / 60, 0);
    const shows = new Set(pool.filter((i) => i.type === 'episode').map((i) => i.title)).size;
    const status = pool.length >= (ch.minItems || 1) ? 'OK  ' : 'LOW ';
    const extra = shows > 0 ? ` (${shows} shows)` : '';
    console.log(`  ${status} CH ${String(ch.number).padStart(2)} ${ch.name.padEnd(20)} items=${String(pool.length).padStart(4)}  hours=${hrs.toFixed(1).padStart(6)}h  primeWks=${(hrs / 84).toFixed(1).padStart(4)}x${extra}`);
  }
}

main().catch((err) => { console.error(err.message); process.exit(1); });
