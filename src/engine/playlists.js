'use strict';
// Adding, updating and deleting playlists (Xtream logins and M3U links).
const db = require('./db');
const http = require('./http');
const settings = require('./settings');
const log = require('./log');
const m3u = require('./m3u');
const { XtreamApi, credsFromM3uUrl, loginTryingVariants, unreachableMessage } = require('./xtream');

const xtream = (pl) => new XtreamApi(pl.url, pl.username, pl.password, pl.userAgent);
const hostOf = (url) => { try { return new URL(url).host || url; } catch (_) { return url; } };
const clean = (v) => String(v === undefined || v === null ? '' : v).trim();

let addedWhileInUse = null;

async function addXtream({ name = '', server, username, password, epgUrl = '', userAgent = '' }) {
  const { api, auth } = await loginTryingVariants(server, clean(username), clean(password), clean(userAgent), log);
  addedWhileInUse = auth.inUse ? auth.maxConnections : null;
  const id = db.addPlaylist({
    name: clean(name) || hostOf(api.base), type: 'xtream', url: api.base, username: clean(username), password: clean(password), epgUrl: clean(epgUrl),
    userAgent: clean(userAgent), maxConnections: auth.maxConnections, expiresAt: auth.expiresAt, status: auth.status,
  });
  if (settings.activePlaylistId <= 0) settings.activePlaylistId = id;
  db.changed('playlists');
  return id;
}

/** Adds an M3U link. Xtream "get.php" links are upgraded to full Xtream logins (adds movies and series). */
async function addM3u({ name = '', url, epgUrl = '', userAgent = '', maxConnections = 1 }) {
  const link = clean(url);
  const c = credsFromM3uUrl(link);
  if (c) {
    try { return await addXtream({ name, ...c, epgUrl, userAgent }); } catch (_) { /* not a working Xtream panel: a plain M3U link then */ }
  }
  if (!/^https?:\/\//i.test(link)) throw new Error('The playlist link must start with http:// or https://');
  addedWhileInUse = null;
  const id = db.addPlaylist({ name: clean(name) || hostOf(link), type: 'm3u', url: link, epgUrl: clean(epgUrl), userAgent: clean(userAgent), maxConnections });
  if (settings.activePlaylistId <= 0) settings.activePlaylistId = id;
  db.changed('playlists');
  return id;
}

/** Builds the channel list while keeping ids, favorites and hidden flags from the previous update. */
class ChannelListBuilder {
  constructor(existing) {
    this.old = new Map(existing.map((c) => [c.streamKey, c]));
    this.usedIds = new Set();
    this.list = [];
    this.groups = new Set();
  }

  /**
   * There were channels, and now there isn't one: a provider having trouble, not a provider without channels.
   * Replacing them would lose the favorites, hidden channels and hidden groups for good.
   */
  get lostEverything() { return this.list.length === 0 && this.old.size > 0; }

  oldGroup(streamKey) { const prev = this.old.get(streamKey); return prev ? prev.groupName : null; }

  add(c) {
    const prev = this.old.get(c.streamKey);
    const keepId = prev && !this.usedIds.has(prev.id);
    if (keepId) this.usedIds.add(prev.id);
    // A guide id found by name last time stays until the next guide update.
    this.list.push({ ...c, epgId: c.epgId || (keepId ? prev.epgId : ''), id: keepId ? prev.id : 0, number: c.number > 0 ? c.number : this.list.length + 1 });
    this.groups.add(c.groupName);
  }

  build() {
    return this.list.map((v, index) => ({ v, index })).sort((a, b) => a.v.number - b.v.number || a.index - b.index).map(({ v }, i) => ({ ...v, sortIndex: i }));
  }
}

async function replaceChannels(pid, list, groupNames) {
  await db.setGroups(pid, 'live', groupNames.map((g) => ({ id: g, name: g })));
  // Favorites and hidden channels as they are now: they may have been changed while the list was downloading.
  const marks = new Map((await db.getChannels(pid)).map((c) => [c.id, c]));
  await db.setChannels(pid, list.map((c) => {
    const m = c.id ? marks.get(c.id) : null;
    return { ...c, id: c.id || db.nextChannelId(), playlistId: pid, favorite: m ? m.favorite : 0, favOrder: m ? m.favOrder : 0, hidden: m ? m.hidden : 0 };
  }));
}

function categoriesWithFallback(cats, used) {
  const known = new Set(cats.map((c) => c.id));
  const extra = [...used].filter((u) => !known.has(u)).map((u) => ({ id: u, name: u === '0' ? 'Uncategorized' : 'Other' }));
  return cats.filter((c) => used.has(c.id)).concat(extra);
}

const has = (v) => v !== undefined && v !== null;
const orNull = (v) => (has(v) && clean(v) ? clean(v) : null);
const category = (m) => (has(m.category_id) && clean(m.category_id) ? String(m.category_id) : '0');
const rating = (m) => { const r = has(m.rating) ? String(m.rating) : ''; return r && r !== '0' ? r : null; };

async function syncXtream(pl, progress) {
  const api = xtream(pl);
  progress(`Signing in to ${pl.name}…`);
  const auth = await api.authenticate();
  await db.updatePlaylist(pl.id, { maxConnections: auth.maxConnections, expiresAt: auth.expiresAt, status: auth.status, serverTimezone: auth.timezone || '' });

  progress('Loading channels…');
  const liveCats = await api.categories('get_live_categories');
  const catNames = new Map(liveCats.map((c) => [c.id, c.name]));
  // No group names this time (the provider had a hiccup): keep the ones from before, and which are hidden.
  const oldGroups = liveCats.length ? [] : (await db.getGroups(pl.id)).filter((g) => g.kind === 'live').map((g) => g.name);
  const builder = new ChannelListBuilder(await db.getChannels(pl.id));
  await api.eachItem('get_live_streams', (m) => {
    if (!has(m.stream_id)) return;
    const sid = String(m.stream_id);
    builder.add({
      streamKey: sid, name: clean(m.name || `Channel ${sid}`), number: Math.trunc(parseFloat(m.num)) || 0, logo: orNull(m.stream_icon),
      groupName: catNames.get(String(m.category_id)) || (!liveCats.length && builder.oldGroup(sid)) || 'Uncategorized',
      epgId: m.epg_channel_id ? clean(m.epg_channel_id).toLowerCase() : '',
      // Its address is made when it's played (playback.js), so a new login or format works at once.
      url: '',
      // Catch-up: the provider keeps this many days of past programs (0 = none).
      archiveDays: String(m.tv_archive) === '1' ? Math.max(1, parseInt(m.tv_archive_duration, 10) || 1) : 0,
    });
  });
  const groupOrder = [...new Set(liveCats.map((c) => c.name).concat(oldGroups, [...builder.groups]))].filter((g) => builder.groups.has(g));
  if (builder.lostEverything) log.i(`sync: the provider sent no channels, keeping the ones from before playlist=${pl.id}`);
  else await replaceChannels(pl.id, builder.build(), groupOrder);
  db.changed('channels', 'channel_groups');

  const gen = Date.now();
  try {
    progress('Loading movies…');
    const vodCats = await api.categories('get_vod_categories');
    let rows = [];
    const used = new Set();
    await api.eachItem('get_vod_streams', (m) => {
      if (!has(m.stream_id)) return;
      const cat = category(m);
      used.add(cat);
      rows.push([String(m.stream_id), clean(m.name || `Movie ${m.stream_id}`), orNull(m.stream_icon), rating(m), cat, orNull(m.container_extension) || 'mp4', (parseInt(m.added, 10) || 0) * 1000, m.year ? String(m.year) : null, null]);
    });
    await db.putTitles(pl.id, gen, 'movie', rows);
    rows = [];
    progress('Loading series…');
    const seriesCats = await api.categories('get_series_categories');
    const sUsed = new Set();
    await api.eachItem('get_series', (m) => {
      if (!has(m.series_id)) return;
      const cat = category(m);
      sUsed.add(cat);
      rows.push([String(m.series_id), clean(m.name || `Series ${m.series_id}`), orNull(m.cover), rating(m), cat, '', (parseInt(m.last_modified, 10) || 0) * 1000, m.year ? String(m.year) : m.releaseDate ? String(m.releaseDate).slice(0, 4) : null, m.genre ? String(m.genre) : null]);
    });
    await db.putTitles(pl.id, gen, 'series', rows);
    // (With no movies at all, the categories stay: which ones are hidden would be forgotten otherwise.)
    if (used.size) await db.setGroups(pl.id, 'movie', categoriesWithFallback(vodCats, used));
    if (sUsed.size) await db.setGroups(pl.id, 'series', categoriesWithFallback(seriesCats, sUsed));
    await db.updatePlaylist(pl.id, { vodGen: gen });
    await db.dropOldTitles(pl.id, gen);
  } catch (e) {
    log.i(`vod sync failed: ${e.message}`);
    await db.dropTitles(pl.id, gen).catch(() => {});
  }
  db.changed('vod', 'series', 'channel_groups', 'playlists');
}

async function syncM3u(pl, progress) {
  progress(`Downloading ${pl.name}…`);
  const builder = new ChannelListBuilder(await db.getChannels(pl.id));
  const gen = Date.now();
  const rows = [];
  const vodGroups = new Set();
  let headerEpg = '';
  const feed = m3u.parser((urls) => { headerEpg = urls.join('\n'); }, (e) => {
    if (m3u.classify(e.url) === 'live') {
      builder.add({
        streamKey: e.url, name: e.name, number: e.number || 0, logo: e.logo, groupName: e.group, epgId: e.tvgId.trim().toLowerCase(), url: e.url,
        userAgent: e.userAgent || pl.userAgent || null, archiveDays: 0,
      });
    } else {
      vodGroups.add(e.group);
      rows.push([e.url, e.name, e.logo, null, e.group, m3u.extensionOf(e.url), 0, null, e.url]);
    }
  });
  try {
    await http.read(pl.url, async (t) => { feed(t); await http.breathe(); });
    feed(null);
  } catch (e) {
    if (e instanceof http.HttpError) throw new Error(`Playlist download failed (HTTP ${e.status}).${e.status === 404 ? ' Check the link is complete, and whether it starts with http:// or https://.' : ''}`);
    throw new Error(`${unreachableMessage(pl.url, e)} Also check whether the link starts with http:// or https://.`);
  }
  if (builder.list.length === 0 && rows.length === 0) throw new Error('No channels were found in this playlist.');
  await db.putTitles(pl.id, gen, 'movie', rows);
  if (!builder.lostEverything) await replaceChannels(pl.id, builder.build(), [...builder.groups]);
  await db.setGroups(pl.id, 'movie', [...vodGroups].map((g) => ({ id: g, name: g })));
  await db.updatePlaylist(pl.id, { m3uEpgUrl: headerEpg, vodGen: gen });
  await db.dropOldTitles(pl.id, gen);
  db.changed('channels', 'channel_groups', 'vod', 'series', 'playlists');
}

async function sync(id, progress) {
  const pl = db.playlist(id);
  if (!pl) return;
  if (pl.type === 'xtream') await syncXtream(pl, progress); else await syncM3u(pl, progress);
  await db.updatePlaylist(id, { lastSync: Date.now() });
  db.changed('playlists');
}

async function deletePlaylist(id) {
  await db.deletePlaylist(id);
  if (settings.activePlaylistId === id) { const first = db.allPlaylists()[0]; settings.activePlaylistId = first ? first.id : 0; }
  db.changed('playlists', 'channels', 'channel_groups', 'programs', 'vod', 'series', 'favorites', 'progress');
}

module.exports = { xtream, addXtream, addM3u, sync, deletePlaylist, hostOf, get addedWhileInUse() { return addedWhileInUse; } };
