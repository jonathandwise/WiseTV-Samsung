'use strict';
// Everything a screen can ask for. Called as call('name', ...args); the same names as in the Windows app's api.js.
const bus = require('./bus');
const db = require('./db');
const settings = require('./settings');
const playlists = require('./playlists');
const catchup = require('./catchup');
const sync = require('./sync');
const plex = require('./plex');
const playback = require('./playback');
const epg = require('./epg');
const updater = require('./updater');
const presets = require('./presets');
const device = require('./device');
const log = require('./log');
const { loginTryingVariants } = require('./xtream');

const CONTINUE = '__continue';
const FAVORITES = '__fav';
const RECENT = '__recent';
const PLEX_ERROR = 'plexerror:';
const presetList = () => device.testing('presets') || presets;

const bySort = (a, b) => a.sortIndex - b.sortIndex;
const byFavorite = (a, b) => a.favOrder - b.favOrder || a.sortIndex - b.sortIndex;
const dedupe = (list) => { const seen = new Set(); return list.filter((x) => !seen.has(x.id) && seen.add(x.id)); };
const channelsOf = async (pid) => (pid ? db.getChannels(pid) : []);

/** A stored row (see db.js) as an object. */
const movie = (r) => ({ streamId: r[0], name: r[1], poster: r[2], rating: r[3], categoryId: r[4], ext: r[5], year: r[7], directUrl: r[8] });
const series = (r) => ({ seriesId: r[0], name: r[1], cover: r[2], rating: r[3], categoryId: r[4], year: r[7], genre: r[8] });
const card = (r) => ({ id: r[0], title: r[1], image: r[2], rating: r[3], progress: null });

function plexCard(it) {
  const off = plex.offsetOf(it);
  return {
    id: `plex:${it.uid}`, title: it.title + (it.year ? ` (${it.year})` : ''), image: plex.image(it.serverId, it.thumb, 300, 450),
    rating: it.rating != null ? String(it.rating) : null, progress: off > 0 && it.durationMs > 0 ? off / it.durationMs : null,
  };
}

async function localCards(kind, pid, cat) {
  const rows = await db.getTitles(pid, kind);
  const named = (ids) => { const want = new Map(ids.map((id) => [id, null])); for (const r of rows) if (want.has(r[0])) want.set(r[0], r); return ids.map((id) => want.get(id)).filter(Boolean); };
  if (cat === CONTINUE) {
    const mine = db.allProgress().filter((p) => p.playlistId === pid).sort((a, b) => b.updatedAt - a.updatedAt);
    if (kind === 'movie') {
      return mine.filter((p) => p.kind === 'movie' && !p.finished && p.position > 60000).slice(0, 40)
        .map((p) => ({ id: p.refId, title: p.title, image: p.poster, rating: null, progress: p.position / Math.max(1, p.duration) }));
    }
    return named([...new Set(mine.filter((p) => p.kind === 'episode' && p.seriesKey).map((p) => p.seriesKey))].slice(0, 40)).map(card);
  }
  if (cat === FAVORITES) {
    const prefix = `${kind}:${pid}:`;
    return named(db.allFavorites(pid).filter((f) => f.key.startsWith(prefix)).sort((a, b) => b.addedAt - a.addedAt).map((f) => f.key.substring(prefix.length))).map(card);
  }
  if (cat === RECENT) return rows.slice().sort((a, b) => b[6] - a[6]).slice(0, 300).map(card);
  return rows.filter((r) => r[4] === cat).map(card);
}
async function loadCards(kind, pid, cat) {
  if (cat.startsWith(PLEX_ERROR)) return [];
  if (cat.startsWith('plex:')) {
    const [server, lib, what] = cat.substring(5).split(':');
    const found = (await plex.libraries()).libraries.find((l) => l.id === `${server}:${lib || ''}`);
    return found ? (await plex.items(found, (what || 'all') === 'new')).map(plexCard) : [];
  }
  const mine = await localCards(kind, pid, cat);
  if (cat !== CONTINUE || !plex.hasServer()) return dedupe(mine);
  let deck = [];
  try { deck = await plex.onDeck(); } catch (_) { /* just the provider's then */ }
  return dedupe(mine.concat(deck.map((it) => {
    if (kind === 'movie' && it.type === 'movie') return plexCard(it);
    if (kind === 'series' && it.type === 'episode' && it.grandparentRatingKey) {
      return { id: `plex:${it.serverId}:${it.grandparentRatingKey}`, title: it.grandparentTitle || it.title, image: plex.image(it.serverId, it.grandparentThumb || it.thumb, 300, 450), rating: null, progress: null };
    }
    return null;
  }).filter(Boolean)));
}

async function plexPlayable(it) {
  const pb = await plex.playback(it);
  const episode = it.type === 'episode';
  return {
    key: `plex:${it.uid}`, playlistId: 0, kind: episode ? 'plex-episode' : 'plex-movie', refId: it.ratingKey, title: episode ? it.grandparentTitle || it.title : it.title,
    subtitle: episode ? `S${it.parentIndex || 0} E${it.index || 0} · ${it.title}` : it.year, url: pb.url, poster: plex.image(it.serverId, it.thumb, 300, 450), userAgent: null,
    plexKey: it.ratingKey, plexServer: it.serverId, plexSession: pb.session, subtitles: pb.subtitles,
  };
}
/** A queued Plex title: worked out in full only when its turn comes (converting starts a job on the server). */
const plexLater = (it) => ({
  key: `plex:${it.uid}`, kind: it.type === 'episode' ? 'plex-episode' : 'plex-movie', title: it.type === 'episode' ? it.grandparentTitle || it.title : it.title,
  subtitle: it.type === 'episode' ? `S${it.parentIndex || 0} E${it.index || 0} · ${it.title}` : it.year, plexKey: it.ratingKey, plexServer: it.serverId,
});
const withPlexImages = (item, w = 300, h = 450) => ({ ...item, img: plex.image(item.serverId, item.thumb, w, h), artImg: plex.image(item.serverId, item.art || item.thumb, 1280, 720), offset: plex.offsetOf(item) });

async function setGroup(pid, change) { const g = await db.getGroups(pid); g.forEach(change); await db.saveGroups(pid); db.changed('channel_groups', 'channels'); return true; }

const handlers = {
  'settings.all': () => settings.all(),
  'settings.set': (k, v) => { settings.set(k, v); return true; },
  'log.all': () => log.all(),

  // ---------------------------------------------------------------- playlists
  'playlists.list': () => db.allPlaylists(),
  'playlists.get': (id) => db.playlist(id),
  'playlists.addXtream': async (form) => ({ id: await playlists.addXtream(form), inUseMax: playlists.addedWhileInUse }),
  'playlists.addM3u': async (form) => ({ id: await playlists.addM3u(form), inUseMax: playlists.addedWhileInUse }),
  'playlists.save': async (id, f) => {
    const old = db.playlist(id);
    if (!old) throw new Error('Playlist not found');
    // An Xtream address that only works with http/https swapped (or as the bare host) is saved that way.
    const login = old.type === 'xtream' ? await loginTryingVariants(f.server, f.username.trim(), f.password.trim(), f.userAgent, log) : null;
    await db.updatePlaylist(id, {
      name: (f.name || '').trim() || old.name, url: login ? login.api.base : f.url.trim(), username: (f.username || '').trim(), password: (f.password || '').trim(),
      epgUrl: (f.epgUrl || '').trim(), userAgent: (f.userAgent || '').trim(), epgShiftMinutes: f.epgShiftMinutes || 0,
    });
    db.changed('playlists');
    return true;
  },
  'playlists.delete': async (id) => {
    const np = playback.nowPlaying;
    if (np && (np.channel || np.item).playlistId === id) playback.stop();
    await playlists.deletePlaylist(id);
    return settings.activePlaylistId;
  },
  'playlists.hasChannels': async (id) => (await channelsOf(id)).length > 0,
  'presets.list': () => { const have = new Set(db.allPlaylists().filter((p) => p.type === 'm3u').map((p) => p.url)); return presetList().map((p) => ({ ...p, added: have.has(p.url) })); },
  /** Adds one of the free playlists and loads its channels. Free channels have no connection limit. */
  'playlists.addPreset': async (presetId) => {
    const p = presetList().find((x) => x.id === presetId);
    if (!p) throw new Error('Unknown playlist');
    const existing = db.allPlaylists().find((x) => x.type === 'm3u' && x.url === p.url);
    if (existing) return { id: existing.id, existed: true };
    const id = await playlists.addM3u({ name: p.name, url: p.url, maxConnections: 10 });
    try { await sync.syncPlaylist(id, false); } catch (e) { await playlists.deletePlaylist(id); throw new Error(`${p.name} couldn't be loaded: ${e.message}`); }
    sync.launchEpg(id);
    return { id };
  },
  'sync.playlist': (id, withEpg) => sync.syncPlaylist(id, withEpg),
  'sync.epg': (id) => { sync.launchEpg(id); return true; },
  'sync.refreshAll': (force) => { sync.refreshAll(force); return true; },
  'sync.state': () => ({ ...sync.state }),

  // ---------------------------------------------------------------- guide
  'guide.groups': async (pid) => (await db.getGroups(pid)).filter((g) => g.kind === 'live' && !g.hidden).sort(bySort),
  'guide.channels': async (pid, group) => {
    if (group === '__all__') return epg.visibleChannels(pid);
    const all = await channelsOf(pid);
    if (group === '__fav__') return all.filter((c) => c.favorite).sort(byFavorite);
    return all.filter((c) => c.groupName === group && !c.hidden);
  },
  'guide.programs': async (pid, keys, from, to) => {
    const pl = db.playlist(pid);
    const lists = pl && pl.epgGen ? await db.getPrograms(pid, pl.epgGen, keys) : [];
    return Object.fromEntries(keys.map((k, i) => [k, (lists[i] || []).filter((p) => p.stop > from && p.start < to)]));
  },
  'channels.get': (id) => db.channelById(id),
  'channels.toggleFavorite': async (id) => {
    const ch = await db.channelById(id);
    if (!ch) return null;
    const all = await channelsOf(ch.playlistId);
    ch.favOrder = all.reduce((m, c) => Math.max(m, c.favOrder || 0), 0) + 1;
    ch.favorite = ch.favorite ? 0 : 1;
    db.saveMarks(ch.playlistId);
    db.changed('channels');
    return { favorite: !!ch.favorite, name: ch.name };
  },
  'favorites.channels': async (pid) => (await channelsOf(pid)).filter((c) => c.favorite).sort(byFavorite),
  /** Puts favorite channels in the order of `ids`. */
  'favorites.reorder': async (pid, ids) => {
    const at = new Map(ids.map((id, i) => [id, i + 1]));
    for (const c of await channelsOf(pid)) if (at.has(c.id)) c.favOrder = at.get(c.id);
    db.saveMarks(pid);
    db.changed('channels');
    return true;
  },
  'channels.setHidden': async (id, hidden) => { const c = await db.channelById(id); if (c) { c.hidden = hidden ? 1 : 0; db.saveMarks(c.playlistId); db.changed('channels'); } return true; },
  'channels.hidden': async (pid) => (await channelsOf(pid)).filter((c) => c.hidden),
  'groups.all': async (pid, kind) => (await db.getGroups(pid)).filter((g) => g.kind === kind).sort(bySort).map((g) => ({ ...g })),
  'groups.counts': async (pid) => { const n = {}; for (const c of await channelsOf(pid)) n[c.groupName] = (n[c.groupName] || 0) + 1; return n; },
  'groups.setHidden': (pid, kind, cat, hidden) => setGroup(pid, (g) => { if (g.kind === kind && g.categoryId === cat) g.hidden = hidden ? 1 : 0; }),
  'groups.setAllHidden': (pid, kind, hidden) => setGroup(pid, (g) => { if (g.kind === kind) g.hidden = hidden ? 1 : 0; }),

  // ---------------------------------------------------------------- movies and series
  'vod.categories': async (pid, kind) => (await db.getGroups(pid)).filter((g) => g.kind === kind && !g.hidden).sort(bySort),
  'vod.plexEntries': async (kind) => {
    if (!plex.hasServer()) return [];
    const type = kind === 'movie' ? 'movie' : 'show';
    const r = await plex.libraries();
    const several = plex.servers().length > 1;
    return r.libraries.filter((l) => l.type === type).flatMap((l) => {
      const label = several ? `${l.title} · ${l.serverName}` : `${l.title} · Plex`;
      return [[`plex:${l.id}:new`, `${label} · New`], [`plex:${l.id}:all`, label]];
    }).concat(r.unreachable.map((n) => [`${PLEX_ERROR}${n}`, `${n} · can't connect`]));
  },
  'vod.cards': loadCards,
  'vod.movie': async (pid, id) => { const r = (await db.getTitles(pid, 'movie')).find((x) => x[0] === id); return { vod: r ? movie(r) : null }; },
  'vod.movieInfo': async (pid, id) => { const pl = db.playlist(pid); if (!pl || pl.type !== 'xtream') return null; try { return await playlists.xtream(pl).vodInfo(id); } catch (_) { return null; } },
  'vod.moviePlayable': async (pid, id, ext) => {
    const pl = db.playlist(pid);
    const r = (await db.getTitles(pid, 'movie')).find((x) => x[0] === id);
    if (!pl || !r) throw new Error('This movie is no longer available');
    const v = movie(r);
    return { key: `movie:${pid}:${id}`, playlistId: pid, kind: 'movie', refId: id, title: v.name, subtitle: v.year, url: v.directUrl || playlists.xtream(pl).movieUrl(id, ext || v.ext), poster: v.poster, userAgent: pl.userAgent || null };
  },
  'vod.series': async (pid, id) => { const r = (await db.getTitles(pid, 'series')).find((x) => x[0] === id); return { series: r ? series(r) : null }; },
  'vod.seriesInfo': async (pid, id) => {
    const pl = db.playlist(pid);
    const r = (await db.getTitles(pid, 'series')).find((x) => x[0] === id);
    if (!pl || !r) throw new Error('This series is no longer available');
    const s = series(r);
    const api = playlists.xtream(pl);
    const info = await api.seriesInfo(id);
    return {
      info,
      playables: info.episodes.map((e) => ({
        key: `ep:${pid}:${e.id}`, playlistId: pid, kind: 'episode', refId: e.id, title: s.name, subtitle: `S${e.season} E${e.number}${e.title ? ` · ${e.title}` : ''}`,
        url: api.episodeUrl(e.id, e.ext), poster: s.cover, userAgent: pl.userAgent || null, seriesKey: id, season: e.season, episode: e.number,
      })),
    };
  },
  'favorites.keys': (pid) => db.allFavorites(pid).map((f) => f.key),
  'favorites.toggle': (key, pid) => {
    const mine = db.allFavorites(pid);
    const on = !mine.some((f) => f.key === key);
    db.setFavorites(pid, on ? mine.concat({ key, playlistId: pid, addedAt: Date.now() }) : mine.filter((f) => f.key !== key));
    db.changed('favorites');
    return on;
  },
  'progress.get': (key) => db.getProgress(key),
  'progress.series': (pid, sid) => db.allProgress().filter((p) => p.playlistId === pid && p.seriesKey === sid),

  // ---------------------------------------------------------------- catch-up
  'catchup.programs': async (channelId, force) => {
    const ch = await db.channelById(channelId);
    const pl = ch && db.playlist(ch.playlistId);
    if (!ch || !pl || pl.type !== 'xtream' || !(ch.archiveDays > 0)) return [];
    const guide = async (from, to) => (ch.epgId && pl.epgGen ? ((await db.getPrograms(pl.id, pl.epgGen, [ch.epgId]))[0] || []).filter((p) => p.stop > from && p.start < to) : []);
    return catchup.programs(playlists.xtream(pl), pl.id, ch, guide, !!force);
  },
  /** Plays `program` ({ title, start, stop, ... }) of channel `channelId` from the start. */
  'catchup.play': async (channelId, program) => {
    const address = async (c, p, minute, item) => catchup.urlFor(playlists.xtream(p), p.id, c, item.program, p.serverTimezone, item.ext, minute);
    playback.setCatchUpJumper(async (item, minute) => {
      const c = await db.channelById(item.channelId);
      const p = c && db.playlist(c.playlistId);
      if (!p) throw new Error('This channel is no longer in your playlists');
      return address(c, p, minute, item);
    });
    const ch = await db.channelById(channelId);
    const pl = ch && db.playlist(ch.playlistId);
    if (!pl || pl.type !== 'xtream') throw new Error('Catch-up works with Xtream playlists only');
    if (!catchup.canWatch(ch, program)) throw new Error(`${ch.name} keeps past programs for ${ch.archiveDays || 0} day(s) only`);
    playback.stop(); // the provider may allow one connection: free it before asking for the program
    const when = new Date(program.start);
    const item = {
      key: `catchup:${ch.id}:${program.start}`, playlistId: pl.id, kind: 'catchup', refId: String(program.start), title: program.title,
      subtitle: `${ch.name} · ${when.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
      url: '', poster: ch.logo || null, userAgent: ch.userAgent || pl.userAgent || null, channelId: ch.id, durationHint: program.stop - program.start, program, ext: settings.liveFormat === 'm3u8' ? 'm3u8' : 'ts',
    };
    item.url = await address(ch, pl, 0, item);
    playback.setQueue([item], 0);
    return { ...playback.playVod(item, 0), item };
  },

  // ---------------------------------------------------------------- Plex
  'plex.status': () => ({ linked: plex.linked(), user: settings.plexUser, servers: plex.servers().map(({ token, ...s }) => s), remoteKbps: settings.plexRemoteKbps }),
  'plex.startPin': () => plex.startPin(),
  'plex.pollPin': async (pin) => { try { return await plex.pollPin(pin); } catch (_) { return null; } },
  'plex.finishLink': (token) => plex.finishLink(token),
  'plex.unlink': () => { plex.unlink(); return true; },
  'plex.accountServers': () => plex.accountServers(),
  'plex.setServers': (list) => plex.setServers(list),
  'plex.movie': async (serverId, rk) => { const it = await plex.metadata(serverId, rk); return { ...withPlexImages(it), convertNote: plex.convertNote(serverId, it.media) }; },
  'plex.show': async (serverId, rk) => {
    const [show, eps] = await Promise.all([plex.metadata(serverId, rk), plex.episodes(serverId, rk)]);
    return { show: withPlexImages(show), episodes: eps.map((e) => withPlexImages(e, 320, 180)) };
  },
  'plex.markWatched': (serverId, rk) => plex.markWatched(serverId, rk),
  'plex.serverName': (serverId) => (plex.servers().length > 1 ? (plex.server(serverId) || {}).name || 'Plex' : 'Plex'),

  // ---------------------------------------------------------------- playing
  'player.state': () => playback.state(),
  'player.tune': (ch, force) => playback.playChannel(ch, force),
  'player.setQueue': (items, index) => { playback.setQueue(items, index); return true; },
  'player.playVod': (item, startMs) => playback.playVod(item, startMs),
  // A Plex episode is looked up afresh first, for its subtitle files and the server's current address.
  'player.playNext': async () => {
    let next = playback.nextInQueue();
    if (!next) return { ok: false };
    if (next.plexServer) { next = await plexPlayable(await plex.metadata(next.plexServer, next.plexKey)); playback.refreshQueued(next); }
    return { ...playback.playVod(next, 0), item: next };
  },
  'player.playPlex': async (items, index, resume) => {
    let full = items[index];
    try { full = await plex.metadata(full.serverId, full.ratingKey); } catch (_) { /* use what we have */ }
    const now = await plexPlayable(full);
    playback.setQueue(items.map((it, i) => (i === index ? now : plexLater(it))), index);
    return playback.playVod(now, resume ? plex.offsetOf(full) : 0);
  },
  'player.stop': () => { playback.stop(); return true; },
  /** Leaving the player of title `key` (not when the next one has taken its place). */
  'player.stopVod': (key) => { const np = playback.nowPlaying; if (np && np.type === 'vod' && np.item.key === key) playback.stop(); return true; },
  'player.park': () => { playback.park(); return true; },
  'player.unpark': () => playback.unpark(),
  'player.togglePause': () => { playback.togglePause(); return true; },
  'player.seekBy': (ms) => { playback.seekBy(ms); return true; },
  'player.watchLive': () => { playback.watchLive(); return true; },
  'player.setResize': (m) => { playback.setResize(m); return true; },
  'player.setRect': (r) => { playback.setRect(r); return true; },
  'player.tracks': (type) => playback.tracks(type),
  'player.selectTrack': (type, id) => playback.selectTrack(type, id),
  'player.streamInfo': () => playback.streamInfo(),

  // ---------------------------------------------------------------- updates
  'update.state': () => ({ ...updater.state }),
  'update.check': () => updater.check(),
  'update.install': () => updater.install(),

  // ---------------------------------------------------------------- search
  'search.run': async (pid, q) => {
    const t = q.toLowerCase();
    const has = (name) => name.toLowerCase().includes(t);
    const byName = (a, b) => a.name.localeCompare(b.name);
    const pick = async (kind, make) => { const out = []; for (const r of await db.getTitles(pid, kind)) if (has(r[1])) { out.push(make(r)); if (out.length >= 200) break; } return out.sort(byName).slice(0, 40); };
    return { channels: (await channelsOf(pid)).filter((c) => !c.hidden && has(c.name)).slice(0, 40), movies: await pick('movie', movie), series: await pick('series', series), programs: [], plex: [] };
  },
  /** The whole guide has to be read for this, so it comes after the rest. `alive()` false: stop, nobody's waiting. */
  'search.programs': async (pid, q, alive) => {
    const pl = db.playlist(pid);
    if (!pl || !pl.epgGen) return [];
    const t = q.toLowerCase();
    const now = Date.now();
    const found = [];
    await db.scanPrograms(pid, pl.epgGen, (lists) => {
      for (const list of lists) for (const p of list) if (p.stop > now && p.title.toLowerCase().includes(t)) found.push(p);
      return alive() && found.length < 2000;
    });
    const channels = await epg.visibleChannels(pid);
    const byKey = new Map();
    for (const c of channels) if (c.epgId && !byKey.has(c.epgId)) byKey.set(c.epgId, c);
    return found.sort((a, b) => a.start - b.start).map((p) => ({ p, c: byKey.get(p.epgKey) })).filter((x) => x.c).slice(0, 60);
  },
  'search.plex': async (q) => {
    if (!plex.hasServer()) return [];
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => { log.i('search: Plex timed out'); resolve([]); }, 12000); });
    try { return (await Promise.race([plex.search(q).catch(() => []), timeout])).map((it) => withPlexImages(it)); } finally { clearTimeout(timer); }
  },
};

async function call(method, ...args) {
  const h = handlers[method];
  if (!h) throw new Error(`Unknown call ${method}`);
  try { return await h(...args); } catch (e) { log.i(`call ${method} failed: ${e && e.message}`); throw e; }
}

/** Gets everything ready. Before anything else. */
async function start() {
  settings.load();
  const kind = await db.open();
  log.i(`WiseTV ${device.version} started on ${device.model()} (Tizen ${device.tizen()}) storage=${kind}`);
  device.registerKeys();
  playback.init();
  sync.startAuto();
  setTimeout(() => { sync.refreshAll(false).catch(() => {}); }, 6000);
  setTimeout(() => { updater.check(); }, 15000);
  setInterval(() => { updater.check(); }, 12 * 3600000);
}

module.exports = { call, on: bus.on, start, handlers };
