#!/usr/bin/env node
// Renders the family Weekly Highlights & TV Guide web page (GET /guide) and the
// Thursday email digest (GET /v1/stations/{station}/digest) from published Broadcast Week data.

const { formatLocalTime } = require('./weekly-scheduler.cjs');

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildDigest({ station, weekMeta, setup, catalog, days, guideUrl }) {
  const tz = setup?.timeZone || 'America/Edmonton';
  const weekStart = weekMeta?.weekStartDate || '';
  const strips = weekMeta?.strips || [];
  const leavingSoon = weekMeta?.leavingSoon || [];
  const comingSoon = weekMeta?.comingSoon || [];
  const channelsById = new Map((setup?.channels || []).map((c) => [c.id, c]));

  // Pick prime-time movie highlights (19:00-22:00 across the week)
  const movieHighlights = [];
  const seenMovies = new Set();
  for (const day of days || []) {
    const ch = channelsById.get(day.channelId);
    if (!ch || !ch.enabled) continue;
    for (const b of day.blocks || []) {
      if (b.isBumper || b.mediaOffsetSeconds > 0) continue;
      const item = catalog[b.itemId];
      if (!item || item.type !== 'movie' || seenMovies.has(item.title)) continue;
      const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(b.startUnix * 1000))) % 24;
      if (hour >= 19 && hour <= 21) {
        seenMovies.add(item.title);
        movieHighlights.push({
          dayKey: day.dayKey,
          time: formatLocalTime(b.startUnix, tz),
          channel: `CH ${ch.definition?.number ?? ch.id} ${ch.name}`,
          title: item.title,
          year: item.year || '',
        });
      }
      if (movieHighlights.length >= 12) break;
    }
    if (movieHighlights.length >= 12) break;
  }

  const subject = `StaticGroot Weekly TV Guide — Week of ${weekStart}`;
  const textLines = [
    subject,
    '='.repeat(subject.length),
    '',
    'DAILY STRIPS (Watch Together):',
    ...strips.slice(0, 12).map((s) => `  • ${s.timeLabel} — ${s.title} (CH ${s.channelNumber} ${s.channelName})`),
    '',
    'PRIME-TIME MOVIE HIGHLIGHTS:',
    ...movieHighlights.map((m) => `  • ${m.dayKey} ${m.time} — ${m.title}${m.year ? ` (${m.year})` : ''} [${m.channel}]`),
  ];
  if (comingSoon.length) {
    textLines.push('', 'COMING SOON:', ...comingSoon.map((c) => `  • ${c.title}${c.expectedDate ? ` (${c.expectedDate})` : ''}`));
  }
  if (leavingSoon.length) {
    textLines.push('', 'LEAVING SOON (Last Chance):', ...leavingSoon.map((l) => `  • ${l.title}${l.pruneDate ? ` (leaving ${l.pruneDate})` : ''}`));
  }
  if (guideUrl) textLines.push('', `Full 7-day TV Guide: ${guideUrl}`);

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0d1117;color:#e6edf3;padding:24px;max-width:680px;margin:0 auto;">
  <h1 style="color:#ffd166;margin-bottom:4px;">StaticGroot Weekly Guide</h1>
  <p style="color:#8b949e;margin-top:0;">Broadcast Week of <strong>${esc(weekStart)}</strong> (Monday 3:00 AM &ndash; Monday 3:00 AM)</p>
  ${guideUrl ? `<p><a href="${esc(guideUrl)}" style="display:inline-block;background:#00b4d8;color:#0d1117;font-weight:700;padding:10px 16px;border-radius:6px;text-decoration:none;">Open Full 7-Day TV Guide</a></p>` : ''}
  <h2 style="color:#00b4d8;border-bottom:1px solid #30363d;padding-bottom:6px;">Daily Strips (Same Time Every Day)</h2>
  <ul>${strips.slice(0, 12).map((s) => `<li><strong>${esc(s.timeLabel)}</strong> &mdash; ${esc(s.title)} <span style="color:#8b949e;">(CH ${esc(s.channelNumber)} ${esc(s.channelName)})</span></li>`).join('')}</ul>
  <h2 style="color:#f4a261;border-bottom:1px solid #30363d;padding-bottom:6px;">Prime-Time Movie Highlights</h2>
  <ul>${movieHighlights.map((m) => `<li><strong>${esc(m.dayKey)} ${esc(m.time)}</strong> &mdash; ${esc(m.title)}${m.year ? ` (${esc(m.year)})` : ''} <span style="color:#8b949e;">[${esc(m.channel)}]</span></li>`).join('')}</ul>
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
    comingSoon,
    leavingSoon,
    text: textLines.join('\n'),
    html,
  };
}

function renderWebGuide({ setup, catalog, days, weekMeta, selectedDay }) {
  const tz = setup?.timeZone || 'America/Edmonton';
  const channels = (setup?.channels || []).filter((c) => c.enabled)
    .sort((a, b) => (a.definition?.number ?? a.id) - (b.definition?.number ?? b.id));
  const allDates = [...new Set((days || []).map((d) => d.dayKey))].sort();
  const activeDay = selectedDay && allDates.includes(selectedDay) ? selectedDay : (allDates[0] || '');
  const dayByChannel = new Map();
  for (const d of days || []) {
    if (d.dayKey === activeDay) dayByChannel.set(d.channelId, d.blocks || []);
  }
  const strips = weekMeta?.strips || [];
  const comingSoon = weekMeta?.comingSoon || [];
  const leavingSoon = weekMeta?.leavingSoon || [];

  const dayTabs = allDates.map((d) => {
    const active = d === activeDay;
    return `<a href="?day=${esc(d)}" style="padding:8px 14px;border-radius:6px;text-decoration:none;font-weight:600;background:${active ? '#00b4d8' : '#161b22'};color:${active ? '#0d1117' : '#e6edf3'};border:1px solid #30363d;">${esc(d)}</a>`;
  }).join(' ');

  const rows = channels.map((ch) => {
    const blocks = (dayByChannel.get(ch.id) || []).filter((b) => !b.isBumper && b.mediaOffsetSeconds === 0);
    const color = ch.definition?.colorHex || '#00b4d8';
    const itemsHtml = blocks.map((b) => {
      const it = catalog[b.itemId] || { title: b.itemId };
      const label = it.episodeTitle ? `${it.title} — ${it.seTag ? `${it.seTag} ` : ''}${it.episodeTitle}` : it.title;
      return `<div style="display:flex;gap:12px;padding:6px 0;border-bottom:1px solid #21262d;">
        <span style="min-width:82px;color:#8b949e;font-variant-numeric:tabular-nums;">${esc(formatLocalTime(b.startUnix, tz))}</span>
        <span>${esc(label)}${it.multiPartGroup ? ' <span style="background:#ffb703;color:#0d1117;font-size:11px;padding:1px 6px;border-radius:4px;font-weight:700;">MULTI-PART</span>' : ''}</span>
      </div>`;
    }).join('');
    return `<section style="background:#161b22;border:1px solid #30363d;border-left:4px solid ${esc(color)};border-radius:8px;padding:14px 18px;margin-bottom:16px;">
      <h2 style="margin:0 0 10px 0;font-size:18px;"><span style="color:${esc(color)};">CH ${esc(ch.definition?.number ?? ch.id)}</span> ${esc(ch.name)}</h2>
      ${itemsHtml || '<p style="color:#8b949e;margin:0;">No listings for this day.</p>'}
    </section>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StaticGroot Weekly TV Guide</title></head>
<body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:24px;">
  <main style="max-width:960px;margin:0 auto;">
    <header style="margin-bottom:20px;">
      <h1 style="margin:0 0 6px 0;color:#ffd166;">StaticGroot Weekly TV Guide</h1>
      <p style="margin:0;color:#8b949e;">Timezone: ${esc(tz)}${weekMeta?.weekStartDate ? ` &bull; Week of ${esc(weekMeta.weekStartDate)}` : ''}</p>
    </header>
    ${strips.length ? `<section style="background:#161b22;border:1px solid #30363d;border-radius:8px;padding:14px 18px;margin-bottom:18px;">
      <h2 style="margin:0 0 8px 0;font-size:16px;color:#00b4d8;">Daily Strips (Watch Together)</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px;">
        ${strips.slice(0, 12).map((s) => `<div style="background:#0d1117;padding:8px 10px;border-radius:6px;"><strong>${esc(s.timeLabel)}</strong> ${esc(s.title)}<div style="color:#8b949e;font-size:12px;">CH ${esc(s.channelNumber)} ${esc(s.channelName)}</div></div>`).join('')}
      </div>
    </section>` : ''}
    ${(comingSoon.length || leavingSoon.length) ? `<section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-bottom:18px;">
      ${comingSoon.length ? `<div style="background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px 16px;"><h3 style="margin:0 0 6px 0;color:#00dd88;">Coming Soon</h3><ul style="margin:0;padding-left:18px;">${comingSoon.map((c) => `<li>${esc(c.title)}</li>`).join('')}</ul></div>` : ''}
      ${leavingSoon.length ? `<div style="background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px 16px;"><h3 style="margin:0 0 6px 0;color:#e63946;">Leaving Soon</h3><ul style="margin:0;padding-left:18px;">${leavingSoon.map((l) => `<li>${esc(l.title)}${l.pruneDate ? ` (${esc(l.pruneDate)})` : ''}</li>`).join('')}</ul></div>` : ''}
    </section>` : ''}
    <nav style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:18px;">${dayTabs}</nav>
    ${rows}
  </main>
</body></html>`;
}

module.exports = { buildDigest, renderWebGuide };
