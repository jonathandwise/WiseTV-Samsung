'use strict';
// Makes a backup of WiseTV on this TV, and puts one back. The file itself: backupfile.js.
const db = require('./db');
const settings = require('./settings');
const playlists = require('./playlists');
const sync = require('./sync');
const presets = require('./presets');
const log = require('./log');
const file = require('./backupfile');

const DEVICE = 'Samsung TV';
const KINDS = ['live', 'movie', 'series'];

const number = (min, max) => (v) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : undefined; };
const onOff = (v) => (v === 'true' ? true : v === 'false' ? false : undefined);
const choice = (...allowed) => (v) => (allowed.includes(v) ? v : undefined);
/** Restored on any device: the same names in all the apps. (Recording minutes and the connection limit: not on a Samsung TV.) */
const SHARED = { liveFormat: choice('ts', 'm3u8'), epgDays: number(2, 10), refreshHours: number(6, 48), plexRemoteKbps: number(0, 100000) };
/** Restored on a Samsung TV only. */
const OWN = { invertChannelKeys: onOff, autoplayLast: onOff, resizeMode: choice('fit', 'stretch'), subtitleSize: choice('small', 'normal', 'large') };
const saved = (defs) => Object.fromEntries(Object.keys(defs).map((k) => [k, String(settings[k])]));
function restoreSettings(defs, values) {
  for (const [k, parse] of Object.entries(defs)) { const v = values[k] === undefined ? undefined : parse(values[k]); if (v !== undefined && v !== settings[k]) settings.set(k, v); }
}

const channelFields = (xtream) => ({ id: (c) => (xtream ? c.streamKey : null), name: (c) => c.name, group: (c) => c.groupName });

async function describe(pl) {
  const xtream = pl.type === 'xtream';
  const all = await db.getChannels(pl.id);
  const groups = await db.getGroups(pl.id);
  const items = (chosen) => file.items(all, chosen, channelFields(xtream));
  const hiddenGroups = {};
  for (const kind of KINDS) hiddenGroups[kind] = groups.filter((g) => g.kind === kind && g.hidden).map((g) => g.categoryId);
  return {
    name: pl.name, type: xtream ? 'xtream' : 'm3u', address: xtream ? file.server(pl.url) : file.site(pl.url), publicLink: !xtream && presets.some((p) => p.url === pl.url) ? pl.url : null,
    active: pl.id === settings.activePlaylistId, epgShiftMinutes: pl.epgShiftMinutes || 0, hiddenGroups,
    favorites: items(all.filter((c) => c.favorite).sort((a, b) => a.favOrder - b.favOrder || a.sortIndex - b.sortIndex)), hiddenChannels: items(all.filter((c) => c.hidden)),
    titles: await titles(pl, xtream), rules: null,
    login: { username: pl.username, password: pl.password, url: xtream ? '' : pl.url, epgUrl: pl.epgUrl, userAgent: pl.userAgent },
  };
}
/** Favorite movies and series. Their saved key is "movie:<playlist>:<id>"; an M3U playlist's id is an address, so it's left out. */
async function titles(pl, xtream) {
  const out = [];
  for (const f of db.allFavorites(pl.id).sort((a, b) => a.addedAt - b.addedAt)) {
    const kind = f.key.split(':')[0];
    const ref = f.key.substring(`${kind}:${pl.id}:`.length);
    const row = (await db.getTitles(pl.id, kind)).find((r) => r[0] === ref);
    if (row) out.push({ kind, id: xtream ? ref : null, name: row[1], group: row[4], addedAt: f.addedAt });
  }
  return out;
}

const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const favorites = (b) => sum(b.playlists, (p) => p.favorites.length + p.titles.length);
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** The backup file's text. Logins are locked with `password`, or left out when it's blank. */
async function make(password, appVersion) {
  const list = [];
  for (const p of db.allPlaylists()) list.push(await describe(p));
  const b = { device: DEVICE, appVersion, created: Date.now(), shared: saved(SHARED), own: saved(OWN), playlists: list, network: null };
  log.i(`backup made playlists=${list.length} favorites=${favorites(b)} logins=${!!(password && password.trim())}`);
  return file.write(b, password);
}

let loaded = null; // the chosen backup, until it's restored
const alreadyHere = (p) => { const x = file.sameAs(p, db.allPlaylists()); return x ? x.id : null; };
/** What the phone's page needs to know about the chosen backup. Never its logins. */
function summary() {
  return {
    device: loaded.device, created: loaded.created, contents: [count(loaded.playlists.length, 'playlist'), count(favorites(loaded), 'favorite')].join(', '), locked: !!loaded.locked,
    // Playlists that can't be added without a login, by their number in the file.
    needLogin: loaded.playlists.map((p, index) => ({ index, name: p.name, type: p.type, ok: file.complete(p) || alreadyHere(p) != null })).filter((p) => !p.ok),
  };
}
function open(text) { loaded = file.read(text); log.i(`backup opened from=${loaded.device}`); return summary(); }
/** `password` null: go on without the logins. */
async function unlock(password) {
  if (!loaded) throw new Error('Choose the backup file again.');
  loaded = password === null ? { ...loaded, locked: null } : await file.unlock(loaded, password);
  return summary();
}

async function add(p) {
  const l = p.login || { username: '', password: '', url: '', epgUrl: '', userAgent: '' };
  const id = p.type === 'xtream' ? await playlists.addXtream({ name: p.name, server: p.address, username: l.username, password: l.password, epgUrl: l.epgUrl, userAgent: l.userAgent })
    : await playlists.addM3u(p.publicLink ? { name: p.name, url: p.publicLink, maxConnections: 10 } : { name: p.name, url: l.url, epgUrl: l.epgUrl, userAgent: l.userAgent });
  if (p.epgShiftMinutes) await db.updatePlaylist(id, { epgShiftMinutes: p.epgShiftMinutes });
  return id;
}
/** Favorites, hidden channels and hidden groups of one playlist. Returns how many favorites were found, and how many are gone. */
async function applyMarks(p, pid) {
  const xtream = db.playlist(pid).type === 'xtream';
  const groups = await db.getGroups(pid);
  for (const g of groups) if (p.hiddenGroups[g.kind]) g.hidden = p.hiddenGroups[g.kind].includes(g.categoryId) ? 1 : 0;
  await db.saveGroups(pid);
  const all = await db.getChannels(pid);
  const favs = file.find(p.favorites, all, channelFields(xtream)).filter(Boolean);
  const hidden = file.find(p.hiddenChannels, all, channelFields(xtream)).filter(Boolean);
  for (const c of all) { c.favorite = 0; c.favOrder = 0; c.hidden = 0; }
  favs.forEach((c, i) => { c.favorite = 1; c.favOrder = i + 1; });
  hidden.forEach((c) => { c.hidden = 1; });
  await db.saveMarks(pid);
  const list = [];
  for (const t of p.titles) {
    const rows = await db.getTitles(pid, t.kind);
    let ref = xtream && t.id != null ? t.id : null;
    if (!ref && t.kind === 'movie') { const same = rows.filter((r) => r[1] === t.name); const hit = same.find((r) => r[4] === t.group) || same[0]; ref = hit ? hit[0] : null; }
    if (ref) list.push({ key: `${t.kind}:${pid}:${ref}`, playlistId: pid, addedAt: t.addedAt });
  }
  await db.setFavorites(pid, list);
  const found = favs.length + list.length;
  return { found, gone: p.favorites.length + p.titles.length - found };
}

/**
 * Restores the chosen backup. `typed`: logins entered for playlists that came without, by their number in the file.
 * Nothing on this TV is deleted: playlists in the backup get its favorites and hidden groups, others stay as they are.
 */
async function restore(typed = {}) {
  const b = loaded;
  if (!b || b.locked) throw new Error('Choose the backup file again.');
  loaded = null;
  const hadNone = !db.allPlaylists().length;
  restoreSettings(SHARED, b.shared);
  if (b.device === DEVICE) restoreSettings(OWN, b.own);
  const notes = [];
  const done = [];
  let found = 0;
  let gone = 0;
  let rules = 0;
  for (const [i, entry] of b.playlists.entries()) {
    const p = typed[i] ? { ...entry, login: { username: '', password: '', url: '', epgUrl: '', userAgent: '', ...typed[i] } } : entry;
    let added = null;
    try {
      let id = alreadyHere(p);
      if (id == null && !file.complete(p)) { notes.push(`${p.name} was left out: it needs its ${p.type === 'xtream' ? 'login' : 'link'}.`); continue; }
      if (id == null) { id = await add(p); added = id; }
      if (added || !(await db.getChannels(id)).length) await sync.syncPlaylist(id, false);
      const r = await applyMarks(p, id);
      found += r.found;
      gone += r.gone;
      rules += (p.rules || []).length;
      done.push({ id, active: p.active });
    } catch (e) {
      if (added) await playlists.deletePlaylist(added); // so that restoring again starts clean
      notes.push(`${p.name} couldn't be loaded: ${e.message}`);
      log.i(`restore failed for playlist ${i + 1}: ${e.message}`);
    }
  }
  db.changed('playlists', 'channels', 'channel_groups', 'favorites');
  done.forEach((d) => sync.launchEpg(d.id));
  if (gone > 0) notes.push(`${count(gone, 'favorite')} ${gone === 1 ? "isn't" : "aren't"} in the playlist anymore.`);
  if (rules > 0) notes.push("Series rules were left out: WiseTV on a Samsung TV doesn't record.");
  log.i(`restore done playlists=${done.length} of ${b.playlists.length} favorites=${found} gone=${gone} from=${b.device}`);
  if (!done.length && b.playlists.length) return { ok: false, summary: 'No playlists could be restored.', notes, watch: null };
  const first = done.find((d) => d.active) || done[0];
  return { ok: true, summary: `Restored: ${[count(done.length, 'playlist'), found ? count(found, 'favorite') : null].filter(Boolean).join(', ')}, and your settings.`, notes, watch: hadNone && first ? first.id : null };
}

module.exports = { make, open, unlock, restore };
