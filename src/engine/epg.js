'use strict';
// XMLTV guide download and import. The reader skips whole programs of channels that aren't in the guide without
// looking inside them, which is what makes a big guide bearable on a TV.
const db = require('./db');
const http = require('./http');
const settings = require('./settings');
const log = require('./log');
const { XtreamApi } = require('./xtream');

const HOUR = 3600000;
const DAY = 24 * HOUR;

/** Parses XMLTV times such as "20261025140000 +0000" or "20261025140000". */
function parseTime(s) {
  const m = /^\s*(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*(?:([+-])(\d{2}):?(\d{2}))?/.exec(s || '');
  if (!m) return null;
  const offset = m[7] ? (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) : 0;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - offset * 60000;
}

/** "0.4.0/1" -> "S1 E5" (xmltv_ns numbers are zero-based). */
function formatXmltvNs(s) {
  const parts = s.split('.');
  if (parts.length < 2) return null;
  const n = (x) => { const v = parseInt(x.split('/')[0].trim(), 10); return Number.isFinite(v) ? v + 1 : null; };
  const S = n(parts[0]);
  const E = n(parts[1]);
  if (S != null && E != null) return `S${S} E${E}`;
  return E != null ? `E${E}` : S != null ? `S${S}` : null;
}

const normalizeName = (s) => s.toLowerCase().replace(/\b(hd|fhd|uhd|4k|sd|hevc|h265)\b/g, '').replace(/[^a-z0-9]/g, '');

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const entities = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] || all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
}));
/** The text of an element: entities replaced, CDATA parts as they are. */
function plain(s) {
  if (s.indexOf('<') < 0) return entities(s).trim();
  return s.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map((p) => (p.startsWith('<![CDATA[') ? p.slice(9, -3) : entities(p.replace(/<[^>]*>/g, '')))).join('').trim();
}
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag); return m ? entities(m[1] !== undefined ? m[1] : m[2]) : null; };

const CHILD = /<(title|sub-title|desc|category|episode-num|icon|new)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g;

function readProgram(tag, inner, channel, shiftMs) {
  const start = parseTime(attr(tag, 'start'));
  if (start == null) return null;
  const end = parseTime(attr(tag, 'stop'));
  const p = { channel, start: start + shiftMs, stop: (end != null && end > start ? end : start + 30 * 60000) + shiftMs };
  let on = null;
  let ns = null;
  CHILD.lastIndex = 0;
  for (let m = CHILD.exec(inner); m; m = CHILD.exec(inner)) {
    const name = m[1];
    if (name === 'new') { p.isNew = 1; continue; }
    if (name === 'icon') { if (!p.icon) p.icon = attr(m[2], 'src') || undefined; continue; }
    const t = plain(m[3] || '');
    if (!t) continue;
    if (name === 'title') { if (!p.title) p.title = t; }
    else if (name === 'sub-title') { if (!p.subtitle) p.subtitle = t; }
    else if (name === 'desc') { if (!p.description) p.description = t; }
    else if (name === 'category') { if (!p.category) p.category = t; }
    else {
      const sys = (attr(m[2], 'system') || '').toLowerCase();
      if (sys === 'xmltv_ns') ns = t;
      else if (sys === 'onscreen') on = t;
      // Readable forms some guides use; "onscreen" still wins. Anything else (dd_progid...) is an internal id.
      else if (['', 'common', 'sxxexx'].includes(sys)) { if (!on) on = t; }
    }
  }
  p.title = p.title || 'No title';
  const ep = on || (ns ? formatXmltvNs(ns) : null);
  if (ep) p.episode = ep;
  return p;
}

/**
 * Returns an async function to feed the guide's text to, piece by piece. `sink`: onChannel(id, names),
 * wants(id) (false: skip this channel's programs) and onProgram(p).
 */
function xmltvReader(sink, shiftMs = 0) {
  let buf = '';
  const START = /<(programme|channel)(?=[\s>])/g;
  return async (text) => {
    buf += text;
    let pos = 0;
    for (;;) {
      START.lastIndex = pos;
      const m = START.exec(buf);
      if (!m) { pos = Math.max(pos, buf.length - 12); break; } // (a tag may be cut in two)
      const at = m.index;
      const gt = buf.indexOf('>', at);
      if (gt < 0) { pos = at; break; }
      const tag = buf.slice(at, gt);
      let inner = '';
      let next = gt + 1;
      if (buf[gt - 1] !== '/') {
        const close = `</${m[1]}>`;
        let end = buf.indexOf(close, gt);
        // Sloppy guides sometimes forget to close one: it ends where the next begins.
        const other = buf.indexOf(`<${m[1]} `, gt);
        if (end < 0 && other < 0) {
          if (buf.length - at < 500000) { pos = at; break; }
          pos = gt; // not a guide entry at all
          continue;
        }
        if (end < 0 || (other >= 0 && other < end)) { end = other; next = other; } else next = end + close.length;
        inner = buf.slice(gt + 1, end);
      }
      pos = next;
      if (m[1] === 'channel') {
        const id = (attr(tag, 'id') || '').trim();
        const names = [];
        inner.replace(/<display-name\b[^>]*>([\s\S]*?)<\/display-name\s*>/g, (_, n) => { names.push(plain(n)); return ''; });
        if (id) sink.onChannel(id, names.filter(Boolean));
      } else {
        const id = (attr(tag, 'channel') || '').trim();
        if (id && sink.wants(id)) { const p = readProgram(tag, inner, id, shiftMs); if (p) await sink.onProgram(p); }
      }
      await http.breathe();
    }
    buf = buf.slice(pos);
  };
}

function urlsFor(pl) {
  const urls = [];
  const addAll = (t) => String(t || '').split(/[\n, \t]+/).map((x) => x.trim()).filter((x) => /^http/i.test(x)).forEach((x) => urls.push(x));
  addAll(pl.epgUrl);
  if (pl.type === 'xtream') urls.push(new XtreamApi(pl.url, pl.username, pl.password, pl.userAgent).epgUrl());
  else addAll(pl.m3uEpgUrl);
  return trimSources([...new Set(urls)]);
}

/** epgshare01's "ALL_SOURCES" file already contains every one of its per-country files. */
function trimSources(urls) {
  const isShare = (u) => /epgshare01\.online\//i.test(u);
  const all = urls.filter((u) => isShare(u) && /ALL_SOURCES/i.test(u));
  return all.length ? urls.filter((u) => !isShare(u) || all.includes(u)) : urls;
}

async function visibleChannels(pid) {
  const hidden = new Set((await db.getGroups(pid)).filter((g) => g.kind === 'live' && g.hidden).map((g) => g.categoryId));
  return (await db.getChannels(pid)).filter((c) => !c.hidden && !hidden.has(c.groupName));
}

/**
 * Downloads every guide source for the playlist and swaps in the new programs at once (by generation number),
 * so the guide never shows up empty while updating.
 */
async function importEpg(pl, progress) {
  const urls = urlsFor(pl);
  // Nothing to fetch: still count it as checked, or the playlist looks stale forever and reloads on every start.
  if (!urls.length) { await db.updatePlaylist(pl.id, { lastEpgSync: Date.now() }); return 0; }
  const channels = await visibleChannels(pl.id);
  const wanted = new Set();
  const byName = new Map();
  for (const c of channels) {
    if (c.epgId) wanted.add(c.epgId);
    else { const k = normalizeName(c.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(c); }
  }
  if (!wanted.size && !byName.size) return 0;

  const gen = Date.now();
  const now = gen;
  const from = now - 2 * HOUR;
  const to = now + Math.min(14, Math.max(1, settings.epgDays)) * DAY;
  // Channels with catch-up keep more of the past: their list is completed from it (catchup.offered).
  const archived = new Set(channels.filter((c) => c.archiveDays > 0).map((c) => c.epgId));
  const filledBefore = new Set();
  const stored = new Set(); // channels with something saved already this time
  let matched = false;
  let count = 0;
  let anySuccess = false;
  let lastError = null;
  let held = new Map();
  let holding = 0;

  const flush = async () => {
    const entries = [...held];
    held = new Map();
    holding = 0;
    if (!entries.length) return;
    const again = entries.filter(([k]) => stored.has(k));
    const old = again.length ? await db.getPrograms(pl.id, gen, again.map(([k]) => k)) : [];
    again.forEach((e, i) => { e[1] = (old[i] || []).concat(e[1]); });
    for (const e of entries) { e[1].sort((a, b) => a.start - b.start); stored.add(e[0]); }
    for (let i = 0; i < entries.length; i += 200) { await db.putPrograms(pl.id, gen, entries.slice(i, i + 200)); await http.breathe(); }
  };

  for (let i = 0; i < urls.length; i++) {
    progress(urls.length > 1 ? `Downloading TV guide ${i + 1} of ${urls.length}…` : 'Downloading TV guide…');
    const filledNow = new Set();
    let mine = 0;
    try {
      const feed = xmltvReader({
        onChannel(id, names) {
          const key = id.toLowerCase();
          if (wanted.has(key) || !byName.size) return;
          for (const n of names) {
            const k = normalizeName(n);
            const got = byName.get(k);
            if (!got) continue;
            for (const c of got) c.epgId = key;
            byName.delete(k);
            wanted.add(key);
            matched = true;
          }
        },
        wants(id) { const key = id.toLowerCase(); return wanted.has(key) && !filledBefore.has(key); },
        async onProgram(p) {
          const key = p.channel.toLowerCase();
          if (p.stop <= (archived.has(key) ? now - 12 * HOUR : from) || p.start >= to) return;
          if (p.stop > from) filledNow.add(key);
          delete p.channel;
          p.title = p.title.slice(0, 200);
          if (p.subtitle) p.subtitle = p.subtitle.slice(0, 200);
          if (p.description) p.description = p.description.slice(0, 500);
          if (p.category) p.category = p.category.slice(0, 60);
          if (p.episode) p.episode = p.episode.slice(0, 30);
          p.epgKey = key;
          p.id = `${key}@${p.start}`;
          if (!held.has(key)) held.set(key, []);
          held.get(key).push(p);
          mine++; count++;
          if (count % 5000 === 0) progress(`Loading TV guide… ${count / 1000}k programs`);
          if (++holding >= 15000) await flush();
        },
      }, (pl.epgShiftMinutes || 0) * 60000);
      try {
        await http.read(urls[i], feed);
      } catch (e) {
        // A guide that breaks part-way through is still useful: keep what was read.
        if (mine === 0) throw e;
        log.i(`epg partial source=${i + 1} programs=${mine} error=${e.message}`);
      }
      await flush();
      anySuccess = true;
    } catch (e) {
      lastError = e;
      log.i(`epg source ${i + 1} failed: ${e.message}`);
    }
    for (const k of filledNow) filledBefore.add(k);
  }

  if (!anySuccess) {
    await db.dropPrograms(pl.id, gen);
    if (lastError instanceof http.HttpError) throw new Error(`Guide download failed (HTTP ${lastError.status})`);
    throw lastError || new Error('Guide download failed');
  }
  log.i(`epg done playlist=${pl.id} programs=${count} channels=${stored.size}`);
  if (matched) await db.setChannels(pl.id, await db.getChannels(pl.id));
  await db.updatePlaylist(pl.id, { epgGen: gen, lastEpgSync: now });
  await db.dropOldPrograms(pl.id, gen);
  db.changed('playlists', 'programs', 'channels');
  return count;
}

module.exports = { importEpg, xmltvReader, parseTime, formatXmltvNs, normalizeName, urlsFor, visibleChannels };
