#!/usr/bin/env node
// Renders the detailed, self-contained family Weekly Highlights & TV Guide (GET /guide)
// and the Thursday email digest (GET /v1/stations/{station}/digest).
// The rendered /guide HTML embeds all published days and works standalone as a static file
// with zero callbacks to the home server.

const { formatLocalTime, daypartOf, zonedParts } = require('./weekly-scheduler.cjs');

function utcOffsetMinutes(unixSeconds, timeZone) {
  const p = zonedParts(unixSeconds, timeZone);
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
  return Math.round((localAsUtc - unixSeconds) / 60);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function formatDayLabel(dayKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return dayKey;
  const d = new Date(`${dayKey}T12:00:00Z`);
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d);
}

/** Merge split mid-break movie halves into one continuous program entry for guide/digest display. */
function programEntries(blocks, catalog, tz) {
  const out = [];
  for (let i = 0; i < (blocks || []).length; i++) {
    const b = blocks[i];
    if (b.isBumper || b.mediaOffsetSeconds > 0) continue;
    let endUnix = b.endUnix;
    // If followed by a mid-break + second half of the same item, combine endUnix for clean display.
    if (i + 2 < blocks.length && blocks[i + 1].isMidBreak && !blocks[i + 2].isBumper && blocks[i + 2].itemId === b.itemId) {
      endUnix = blocks[i + 2].endUnix;
    }
    const item = catalog[b.itemId] || { id: b.itemId, title: b.itemId, type: 'movie' };
    out.push({
      itemId: b.itemId,
      startUnix: b.startUnix,
      endUnix,
      startLabel: formatLocalTime(b.startUnix, tz),
      endLabel: formatLocalTime(endUnix, tz),
      daypart: daypartOf(b.startUnix, tz),
      title: item.title || b.itemId,
      type: item.type || 'movie',
      year: item.year || null,
      contentRating: item.contentRating || null,
      duration: item.duration || Math.round((endUnix - b.startUnix) / 60),
      genres: Array.isArray(item.genres) ? item.genres.slice(0, 4) : [],
      episodeTitle: item.episodeTitle || null,
      seTag: item.seTag || null,
      summary: (item.summary || '').replace(/\s+/g, ' ').trim(),
      multiPartGroup: item.multiPartGroup || null,
      isShort: Boolean(b.isShort || item.isShort),
    });
  }
  return out;
}

function buildDigest({ station, weekMeta, setup, catalog, days, guideUrl }) {
  const tz = setup?.timeZone || 'America/Edmonton';
  const weekStart = weekMeta?.weekStartDate || '';
  const weekDates = new Set(weekMeta?.weekDates || []);
  const strips = weekMeta?.strips || [];
  const leavingSoon = weekMeta?.leavingSoon || [];
  const comingSoon = weekMeta?.comingSoon || [];
  const channels = (setup?.channels || []).filter((c) => c.enabled)
    .sort((a, b) => (a.definition?.number ?? a.id) - (b.definition?.number ?? b.id));
  const channelsById = new Map(channels.map((c) => [c.id, c]));

  const relevantDays = weekDates.size > 0
    ? (days || []).filter((d) => weekDates.has(d.dayKey))
    : (days || []);

  // Balanced prime-time movie highlights across ALL movie channels (up to 3 per channel, 12 total)
  const movieByChannel = new Map();
  const seenMovies = new Set();
  const multiPartAlerts = [];
  const seenMultiPart = new Set();

  for (const day of [...relevantDays].sort((a, b) => a.dayKey.localeCompare(b.dayKey) || a.channelId - b.channelId)) {
    const ch = channelsById.get(day.channelId);
    if (!ch) continue;
    const entries = programEntries(day.blocks, catalog, tz);
    for (const e of entries) {
      const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(e.startUnix * 1000))) % 24;
      if (e.type === 'movie' && hour >= 19 && hour <= 21 && !seenMovies.has(e.title)) {
        seenMovies.add(e.title);
        if (!movieByChannel.has(ch.id)) movieByChannel.set(ch.id, []);
        movieByChannel.get(ch.id).push({
          dayKey: day.dayKey,
          dayLabel: formatDayLabel(day.dayKey),
          time: e.startLabel,
          channel: `CH ${ch.definition?.number ?? ch.id} ${ch.name}`,
          title: e.title,
          year: e.year || '',
          rating: e.contentRating || '',
          summary: e.summary.slice(0, 140),
        });
      }
      if (e.multiPartGroup && e.daypart === 'prime' && !seenMultiPart.has(`${e.multiPartGroup}|${day.dayKey}`)) {
        seenMultiPart.add(`${e.multiPartGroup}|${day.dayKey}`);
        multiPartAlerts.push({
          dayKey: day.dayKey,
          dayLabel: formatDayLabel(day.dayKey),
          time: e.startLabel,
          channel: `CH ${ch.definition?.number ?? ch.id} ${ch.name}`,
          title: e.title,
          seTag: e.seTag || '',
          episodeTitle: e.episodeTitle || '',
        });
      }
    }
  }

  // Round-robin pick across all movie channels for balanced variety
  const movieHighlights = [];
  const queues = [...movieByChannel.values()];
  for (let round = 0; round < 4 && movieHighlights.length < 12; round++) {
    for (const q of queues) {
      if (q[round] && movieHighlights.length < 12) movieHighlights.push(q[round]);
    }
  }
  movieHighlights.sort((a, b) => a.dayKey.localeCompare(b.dayKey) || a.time.localeCompare(b.time));

  const subject = `StaticGroot Weekly TV Guide — Week of ${weekStart || 'This Week'}`;
  const textLines = [
    subject,
    '='.repeat(subject.length),
    '',
    'DAILY STRIPS (Same Time Every Day):',
    ...strips.slice(0, 16).map((s) => `  • ${s.timeLabel} — ${s.title} (CH ${s.channelNumber} ${s.channelName})`),
    '',
    'PRIME-TIME MOVIE HIGHLIGHTS:',
    ...movieHighlights.map((m) => `  • ${m.dayLabel} ${m.time} — ${m.title}${m.year ? ` (${m.year})` : ''} [${m.channel}]`),
  ];
  if (multiPartAlerts.length) {
    textLines.push('', 'BACK-TO-BACK MULTI-PART EPISODES:',
      ...multiPartAlerts.slice(0, 10).map((m) => `  • ${m.dayLabel} ${m.time} — ${m.title} ${m.seTag} "${m.episodeTitle}" [${m.channel}]`));
  }
  if (comingSoon.length) {
    textLines.push('', 'COMING SOON:', ...comingSoon.map((c) => `  • ${c.title}${c.expectedDate ? ` (${c.expectedDate})` : ''}`));
  }
  if (leavingSoon.length) {
    textLines.push('', 'LEAVING SOON (Last Chance):', ...leavingSoon.map((l) => `  • ${l.title}${l.pruneDate ? ` (leaving ${l.pruneDate})` : ''}`));
  }
  if (guideUrl) textLines.push('', `Full Interactive TV Guide: ${guideUrl}`);

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0d1117;color:#e6edf3;padding:24px;max-width:700px;margin:0 auto;">
  <h1 style="color:#ffd166;margin-bottom:4px;">StaticGroot Weekly Guide</h1>
  <p style="color:#8b949e;margin-top:0;">Broadcast Week of <strong>${esc(weekStart || 'This Week')}</strong> (Monday 3:00 AM &ndash; Monday 3:00 AM)</p>
  ${guideUrl ? `<p><a href="${esc(guideUrl)}" style="display:inline-block;background:#00b4d8;color:#0d1117;font-weight:700;padding:10px 18px;border-radius:6px;text-decoration:none;">Open Full Interactive TV Guide</a></p>` : ''}
  <h2 style="color:#00b4d8;border-bottom:1px solid #30363d;padding-bottom:6px;">Daily Strips (Watch Together)</h2>
  <ul>${strips.slice(0, 16).map((s) => `<li><strong>${esc(s.timeLabel)}</strong> &mdash; ${esc(s.title)} <span style="color:#8b949e;">(CH ${esc(s.channelNumber)} ${esc(s.channelName)})</span></li>`).join('')}</ul>
  <h2 style="color:#f4a261;border-bottom:1px solid #30363d;padding-bottom:6px;">Prime-Time Movie Highlights</h2>
  <ul>${movieHighlights.map((m) => `<li style="margin-bottom:8px;"><strong>${esc(m.dayLabel)} ${esc(m.time)}</strong> &mdash; <strong>${esc(m.title)}</strong>${m.year ? ` (${esc(m.year)})` : ''}${m.rating ? ` [${esc(m.rating)}]` : ''} <span style="color:#8b949e;">&bull; ${esc(m.channel)}</span>${m.summary ? `<div style="color:#8b949e;font-size:13px;margin-top:2px;">${esc(m.summary)}${m.summary.length >= 140 ? '…' : ''}</div>` : ''}</li>`).join('')}</ul>
  ${multiPartAlerts.length ? `<h2 style="color:#ffb703;border-bottom:1px solid #30363d;padding-bottom:6px;">Back-to-Back Multi-Part Episodes</h2><ul>${multiPartAlerts.slice(0, 10).map((m) => `<li><strong>${esc(m.dayLabel)} ${esc(m.time)}</strong> &mdash; ${esc(m.title)} ${esc(m.seTag)} <em>${esc(m.episodeTitle)}</em> <span style="color:#8b949e;">[${esc(m.channel)}]</span></li>`).join('')}</ul>` : ''}
  ${comingSoon.length ? `<h2 style="color:#00dd88;border-bottom:1px solid #30363d;padding-bottom:6px;">Coming Soon</h2><ul>${comingSoon.map((c) => `<li>${esc(c.title)}${c.expectedDate ? ` <span style="color:#8b949e;">(${esc(c.expectedDate)})</span>` : ''}</li>`).join('')}</ul>` : ''}
  ${leavingSoon.length ? `<h2 style="color:#e63946;border-bottom:1px solid #30363d;padding-bottom:6px;">Leaving Soon</h2><ul>${leavingSoon.map((l) => `<li>${esc(l.title)}${l.pruneDate ? ` <span style="color:#8b949e;">(leaving ${esc(l.pruneDate)})</span>` : ''}</li>`).join('')}</ul>` : ''}
</body></html>`;

  return {
    station,
    weekStart,
    subject,
    guideUrl: guideUrl || null,
    strips,
    movieHighlights,
    multiPartAlerts: multiPartAlerts.slice(0, 10),
    comingSoon,
    leavingSoon,
    text: textLines.join('\n'),
    html,
  };
}

function renderWebGuide({ setup, catalog, days, weekMeta, selectedDay }) {
  const tz = setup?.timeZone || 'America/Edmonton';
  const channels = (setup?.channels || []).filter((c) => c.enabled)
    .sort((a, b) => (a.definition?.number ?? a.id) - (b.definition?.number ?? b.id))
    .map((c) => ({
      id: c.id,
      number: c.definition?.number ?? c.id,
      name: c.name,
      color: c.definition?.colorHex || '#00b4d8',
      category: c.definition?.category || '',
    }));

  const allDates = [...new Set((days || []).map((d) => d.dayKey))].sort();
  const scheduleByDay = {};
  for (const date of allDates) scheduleByDay[date] = {};
  for (const d of days || []) {
    if (!scheduleByDay[d.dayKey]) scheduleByDay[d.dayKey] = {};
    scheduleByDay[d.dayKey][d.channelId] = programEntries(d.blocks, catalog, tz);
  }

  const payload = {
    timeZone: tz,
    utcOffsetMinutes: utcOffsetMinutes(Math.floor(Date.now() / 1000), tz),
    weekStartDate: weekMeta?.weekStartDate || allDates[0] || '',
    builtAt: weekMeta?.builtAt || null,
    selectedDay: selectedDay && allDates.includes(selectedDay) ? selectedDay : null,
    dates: allDates.map((d) => ({ key: d, label: formatDayLabel(d) })),
    channels,
    strips: weekMeta?.strips || [],
    comingSoon: weekMeta?.comingSoon || [],
    leavingSoon: weekMeta?.leavingSoon || [],
    scheduleByDay,
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>StaticGroot Weekly TV Guide</title>
<style>
  :root{--bg:#0b0f14;--card:#131a22;--card2:#1a2330;--border:#263242;--text:#e6edf3;--muted:#8b9ab0;--cyan:#00d4ff;--gold:#ffd166;--green:#00dd88;--red:#e63946;--amber:#ffb703;}
  *{box-sizing:border-box;}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);margin:0;padding:20px;line-height:1.45;}
  main{max-width:1120px;margin:0 auto;}
  header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px;margin-bottom:18px;border-bottom:1px solid var(--border);padding-bottom:14px;}
  h1{margin:0;color:var(--gold);font-size:28px;letter-spacing:.5px;}
  .sub{color:var(--muted);font-size:14px;margin-top:4px;}
  .panel{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:16px 18px;margin-bottom:16px;}
  .panel h2{margin:0 0 12px 0;font-size:16px;text-transform:uppercase;letter-spacing:.8px;color:var(--cyan);}
  .on-now-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;}
  .now-card{background:var(--card2);border:1px solid var(--border);border-left:4px solid var(--cyan);border-radius:8px;padding:10px 12px;}
  .now-ch{font-size:12px;font-weight:700;letter-spacing:.5px;margin-bottom:4px;}
  .now-title{font-size:15px;font-weight:700;}
  .now-ep{font-size:12px;color:var(--muted);margin-top:2px;}
  .bar{height:4px;background:#263242;border-radius:2px;margin:8px 0 6px;overflow:hidden;}
  .bar>div{height:100%;background:var(--cyan);}
  .now-meta{font-size:11px;color:var(--muted);display:flex;justify-content:space-between;}
  .controls{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px;}
  .search{flex:1;min-width:220px;background:var(--card);border:1px solid var(--border);color:var(--text);padding:10px 14px;border-radius:8px;font-size:15px;}
  .search:focus{outline:none;border-color:var(--cyan);}
  .tabs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;}
  .btn{background:var(--card);color:var(--text);border:1px solid var(--border);padding:7px 12px;border-radius:7px;cursor:pointer;font-size:13px;font-weight:600;}
  .btn.active{background:var(--cyan);color:#091018;border-color:var(--cyan);}
  .ch-section{background:var(--card);border:1px solid var(--border);border-left:4px solid var(--cyan);border-radius:10px;padding:14px 18px;margin-bottom:16px;}
  .ch-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;}
  .ch-head h3{margin:0;font-size:18px;}
  .prog{padding:10px 0;border-bottom:1px solid #1e2836;cursor:pointer;}
  .prog:last-child{border-bottom:none;}
  .prog.live{background:rgba(0,212,255,.08);margin:0 -12px;padding:10px 12px;border-radius:8px;}
  .prog-top{display:flex;flex-wrap:wrap;gap:10px;align-items:baseline;}
  .time{min-width:142px;color:var(--cyan);font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;}
  .title{font-size:16px;font-weight:700;}
  .ep{color:#c9d4e3;font-size:14px;font-weight:500;}
  .badges{display:inline-flex;flex-wrap:wrap;gap:5px;margin-left:auto;}
  .badge{font-size:11px;font-weight:700;padding:2px 7px;border-radius:4px;text-transform:uppercase;letter-spacing:.4px;}
  .b-live{background:var(--cyan);color:#081018;}
  .b-mp{background:var(--amber);color:#081018;}
  .b-strip{background:#243b55;color:#9cd3ff;}
  .b-dp{background:#1d2633;color:var(--muted);}
  .meta{font-size:12px;color:var(--muted);margin:4px 0 0 152px;}
  .synopsis{font-size:13px;color:#b4c0d0;margin:6px 0 0 152px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
  .prog.expanded .synopsis{-webkit-line-clamp:unset;overflow:visible;}
  .strips-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;}
  .strip-item{background:var(--card2);padding:8px 11px;border-radius:7px;font-size:13px;}
  .lc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:16px;}
  @media (max-width:640px){.meta,.synopsis{margin-left:0;}.time{min-width:auto;}}
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>StaticGroot Weekly TV Guide</h1>
      <div class="sub" id="subtitle"></div>
    </div>
    <div class="sub" id="clock"></div>
  </header>

  <section class="panel" id="on-now-panel" style="display:none;">
    <h2>On Air Right Now</h2>
    <div class="on-now-grid" id="on-now-grid"></div>
  </section>

  <section class="panel" id="strips-panel" style="display:none;">
    <h2>Daily Strips &mdash; Watch Together Every Day</h2>
    <div class="strips-grid" id="strips-grid"></div>
  </section>

  <div class="lc-grid" id="lc-grid"></div>

  <div class="controls">
    <input class="search" id="search" type="search" placeholder="Search all days (show, movie, episode, genre, synopsis)…">
    <div class="tabs" id="daypart-tabs" style="margin:0;"></div>
  </div>
  <div class="tabs" id="day-tabs"></div>
  <div class="tabs" id="channel-tabs"></div>
  <div id="listings"></div>
</main>
<script>
const DATA = ${safeJsonForScript(payload)};
const state = {
  day: DATA.selectedDay || pickTodayKey(),
  daypart: 'prime',
  channelId: 0,
  query: '',
};

function pickTodayKey() {
  const shifted = new Date(Date.now() + (DATA.utcOffsetMinutes - 180) * 60000);
  const key = shifted.toISOString().slice(0, 10);
  if (DATA.dates.some(d => d.key === key)) return key;
  return DATA.dates[0]?.key || '';
}

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

const stripKeySet = new Set(DATA.strips.map(s => s.channelId + '|' + s.title.toLowerCase()));

function renderHeader() {
  document.getElementById('subtitle').textContent =
    'Timezone: ' + DATA.timeZone + ' • ' + DATA.channels.length + ' Channels • ' + DATA.dates.length + ' Published Days';
  const stationNow = new Date(Date.now() + DATA.utcOffsetMinutes * 60000);
  document.getElementById('clock').textContent = 'Station Clock: ' +
    new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday:'short', hour:'numeric', minute:'2-digit', hour12:true }).format(stationNow);
}

function renderOnNow() {
  const now = Math.floor(Date.now() / 1000);
  const cards = [];
  for (const ch of DATA.channels) {
    let live = null, upNext = null;
    for (const d of DATA.dates) {
      const list = (DATA.scheduleByDay[d.key] || {})[ch.id] || [];
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (e.startUnix <= now && now < e.endUnix) {
          live = e;
          upNext = list[i + 1] || null;
          break;
        }
      }
      if (live) break;
    }
    if (!live) continue;
    const pct = Math.min(100, Math.max(0, ((now - live.startUnix) / Math.max(1, live.endUnix - live.startUnix)) * 100));
    const rem = Math.max(1, Math.ceil((live.endUnix - now) / 60));
    cards.push('<div class="now-card" style="border-left-color:' + esc(ch.color) + '">' +
      '<div class="now-ch" style="color:' + esc(ch.color) + '">CH ' + ch.number + ' ' + esc(ch.name) + '</div>' +
      '<div class="now-title">' + esc(live.title) + (live.year ? ' (' + live.year + ')' : '') + '</div>' +
      (live.episodeTitle ? '<div class="now-ep">' + esc((live.seTag ? live.seTag + ' • ' : '') + live.episodeTitle) + '</div>' : '') +
      '<div class="bar"><div style="width:' + pct.toFixed(1) + '%"></div></div>' +
      '<div class="now-meta"><span>' + rem + ' min left</span><span>' + (upNext ? 'Next: ' + esc(upNext.title) : '') + '</span></div>' +
    '</div>');
  }
  const panel = document.getElementById('on-now-panel');
  if (cards.length) {
    panel.style.display = '';
    document.getElementById('on-now-grid').innerHTML = cards.join('');
  } else {
    panel.style.display = 'none';
  }
}

function renderStaticPanels() {
  if (DATA.strips.length) {
    document.getElementById('strips-panel').style.display = '';
    document.getElementById('strips-grid').innerHTML = DATA.strips.map(s =>
      '<div class="strip-item"><strong style="color:var(--gold)">' + esc(s.timeLabel) + '</strong> ' + esc(s.title) +
      '<div style="color:var(--muted);font-size:12px;">CH ' + s.channelNumber + ' ' + esc(s.channelName) + '</div></div>'
    ).join('');
  }
  const lc = [];
  if (DATA.comingSoon.length) {
    lc.push('<div class="panel"><h2 style="color:var(--green)">Coming Soon</h2><ul style="margin:0;padding-left:18px;">' +
      DATA.comingSoon.map(c => '<li>' + esc(c.title) + (c.expectedDate ? ' <span style="color:var(--muted)">(' + esc(c.expectedDate) + ')</span>' : '') + '</li>').join('') +
      '</ul></div>');
  }
  if (DATA.leavingSoon.length) {
    lc.push('<div class="panel"><h2 style="color:var(--red)">Leaving Soon</h2><ul style="margin:0;padding-left:18px;">' +
      DATA.leavingSoon.map(l => '<li>' + esc(l.title) + (l.pruneDate ? ' <span style="color:var(--muted)">(leaving ' + esc(l.pruneDate) + ')</span>' : '') + '</li>').join('') +
      '</ul></div>');
  }
  document.getElementById('lc-grid').innerHTML = lc.join('');
}

function renderTabs() {
  const dps = [
    { id: 'prime', label: 'Prime / Viewing' },
    { id: 'working', label: 'Working Hours' },
    { id: 'overnight', label: 'Overnight' },
    { id: 'all', label: 'Full 24h' },
  ];
  document.getElementById('daypart-tabs').innerHTML = dps.map(d =>
    '<button class="btn ' + (state.daypart === d.id ? 'active' : '') + '" data-dp="' + d.id + '">' + d.label + '</button>'
  ).join('');
  document.getElementById('day-tabs').innerHTML = DATA.dates.map(d =>
    '<button class="btn ' + (state.day === d.key ? 'active' : '') + '" data-day="' + d.key + '">' + esc(d.label) + '</button>'
  ).join('');
  document.getElementById('channel-tabs').innerHTML =
    '<button class="btn ' + (state.channelId === 0 ? 'active' : '') + '" data-ch="0">All Channels</button>' +
    DATA.channels.map(c =>
      '<button class="btn ' + (state.channelId === c.id ? 'active' : '') + '" data-ch="' + c.id + '">CH ' + c.number + ' ' + esc(c.name) + '</button>'
    ).join('');
}

function renderProgramRow(e, ch, now, dayLabel) {
  const isLive = e.startUnix <= now && now < e.endUnix;
  const isStrip = stripKeySet.has(ch.id + '|' + e.title.toLowerCase()) && e.daypart === 'prime';
  const badges = [];
  if (isLive) badges.push('<span class="badge b-live">ON NOW</span>');
  if (e.isShort) badges.push('<span class="badge b-strip">SHORT</span>');
  if (e.multiPartGroup) badges.push('<span class="badge b-mp">MULTI-PART</span>');
  if (isStrip) badges.push('<span class="badge b-strip">DAILY STRIP</span>');
  badges.push('<span class="badge b-dp">' + esc(e.daypart) + '</span>');

  const metaParts = [];
  if (dayLabel) metaParts.push(dayLabel);
  if (e.year) metaParts.push(String(e.year));
  if (e.contentRating) metaParts.push(e.contentRating);
  metaParts.push(e.duration + ' min');
  if (e.genres.length) metaParts.push(e.genres.join(' / '));

  return '<div class="prog ' + (isLive ? 'live' : '') + '" onclick="this.classList.toggle(\\'expanded\\')">' +
    '<div class="prog-top">' +
      '<span class="time">' + esc(e.startLabel) + ' &ndash; ' + esc(e.endLabel) + '</span>' +
      '<span class="title">' + esc(e.title) + '</span>' +
      (e.episodeTitle ? '<span class="ep">' + esc((e.seTag ? e.seTag + ' — ' : '') + e.episodeTitle) + '</span>' : '') +
      '<span class="badges">' + badges.join('') + '</span>' +
    '</div>' +
    '<div class="meta">' + esc(metaParts.join(' • ')) + '</div>' +
    (e.summary ? '<div class="synopsis">' + esc(e.summary) + '</div>' : '') +
  '</div>';
}

function renderListings() {
  const now = Math.floor(Date.now() / 1000);
  const q = state.query.trim().toLowerCase();
  const channels = state.channelId ? DATA.channels.filter(c => c.id === state.channelId) : DATA.channels;
  const out = [];

  if (q) {
    // Search across ALL published days!
    let hits = 0;
    for (const ch of channels) {
      const rows = [];
      for (const d of DATA.dates) {
        const list = (DATA.scheduleByDay[d.key] || {})[ch.id] || [];
        for (const e of list) {
          if (state.daypart !== 'all' && e.daypart !== state.daypart) continue;
          const hay = (e.title + ' ' + (e.episodeTitle || '') + ' ' + (e.seTag || '') + ' ' + e.genres.join(' ') + ' ' + e.summary).toLowerCase();
          if (hay.includes(q)) {
            rows.push(renderProgramRow(e, ch, now, d.label));
            hits++;
          }
        }
      }
      if (rows.length) {
        out.push('<section class="ch-section" style="border-left-color:' + esc(ch.color) + '"><div class="ch-head"><h3><span style="color:' + esc(ch.color) + '">CH ' + ch.number + '</span> ' + esc(ch.name) + '</h3><span class="sub">' + rows.length + ' matches</span></div>' + rows.join('') + '</section>');
      }
    }
    document.getElementById('listings').innerHTML = out.length ? out.join('') : '<div class="panel">No matches for "' + esc(q) + '".</div>';
    return;
  }

  for (const ch of channels) {
    const list = ((DATA.scheduleByDay[state.day] || {})[ch.id] || [])
      .filter(e => state.daypart === 'all' || e.daypart === state.daypart);
    const rows = list.map(e => renderProgramRow(e, ch, now, null));
    out.push('<section class="ch-section" style="border-left-color:' + esc(ch.color) + '"><div class="ch-head"><h3><span style="color:' + esc(ch.color) + '">CH ' + ch.number + '</span> ' + esc(ch.name) + '</h3><span class="sub">' + rows.length + ' programs</span></div>' +
      (rows.length ? rows.join('') : '<div class="sub">No listings in this daypart.</div>') + '</section>');
  }
  document.getElementById('listings').innerHTML = out.join('');
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-day],button[data-dp],button[data-ch]');
  if (!b) return;
  if (b.dataset.day) state.day = b.dataset.day;
  if (b.dataset.dp) state.daypart = b.dataset.dp;
  if (b.dataset.ch !== undefined) state.channelId = Number(b.dataset.ch);
  renderTabs();
  renderListings();
});
document.getElementById('search').addEventListener('input', (ev) => {
  state.query = ev.target.value;
  renderListings();
});

renderHeader();
renderOnNow();
renderStaticPanels();
renderTabs();
renderListings();
setInterval(() => { renderHeader(); renderOnNow(); }, 60000);
</script>
</body>
</html>`;
}

module.exports = { buildDigest, renderWebGuide };
