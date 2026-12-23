'use strict';
// Playlists, channels, favorites, progress, movies and the TV guide. Small and often-used things are held in
// memory and saved behind the scenes; the guide is read from the TV's storage a few channels at a time, and
// movies and series are loaded when first needed.
const bus = require('./bus');
const disk = require('./disk');

let d = null;
let playlists = [];
let favorites = []; // { key, playlistId, addedAt }
let progress = {}; // key -> row
let counters = { playlist: 0, channel: 0 };
const channels = new Map(); // playlist id -> array, in the guide's order
const groups = new Map(); // playlist id -> array of { kind, categoryId, name, hidden, sortIndex }
const titles = new Map(); // `${pid}|${kind}` -> { gen, rows, at }

const changed = (...tables) => bus.emit('changed', tables);
const gone = (e) => { require('./log').i(`storage: save failed ${e && e.name} ${e && e.message}`); };
const save = (key, value) => d.put('kv', [[key, value]]).catch(gone);

async function open(adapter) {
  d = adapter || await disk.open();
  channels.clear(); groups.clear(); titles.clear();
  const [p, f, g, c] = await d.getMany('kv', ['playlists', 'favorites', 'progress', 'counters']);
  playlists = p || [];
  favorites = f || [];
  progress = g || {};
  counters = c || { playlist: 0, channel: 0 };
  return d.kind;
}

// ------------------------------------------------------------------ playlists

const PLAYLIST = {
  name: '', type: '', url: '', username: '', password: '', epgUrl: '', m3uEpgUrl: '', userAgent: '', maxConnections: 1, expiresAt: 0,
  status: '', lastSync: 0, lastEpgSync: 0, epgGen: 0, vodGen: 0, epgShiftMinutes: 0, serverTimezone: '',
};
const allPlaylists = () => playlists.map((p) => ({ ...p }));
const playlist = (id) => { const p = playlists.find((x) => x.id === id); return p ? { ...p } : null; };
function addPlaylist(row) {
  const id = ++counters.playlist;
  playlists.push({ ...PLAYLIST, ...row, id });
  save('counters', counters);
  save('playlists', playlists);
  return id;
}
function updatePlaylist(id, patch) {
  playlists = playlists.map((p) => (p.id === id ? { ...p, ...patch, id } : p));
  return save('playlists', playlists);
}
async function deletePlaylist(id) {
  playlists = playlists.filter((p) => p.id !== id);
  favorites = favorites.filter((f) => f.playlistId !== id);
  for (const k of Object.keys(progress)) if (progress[k].playlistId === id) delete progress[k];
  channels.delete(id); groups.delete(id); titles.delete(`${id}|movie`); titles.delete(`${id}|series`);
  save('playlists', playlists); save('favorites', favorites); save('progress', progress);
  await d.delRange('programs', `${id}|`, `${id}}`);
  await d.delRange('kv', `titles|${id}|`, `titles|${id}}`);
  for (const k of ['channels', 'marks', 'groups']) await d.del('kv', `${k}|${id}`);
}

// ------------------------------------------------------------------ channels
// Saved without favorite and hidden marks: those are saved apart, so a favorite doesn't rewrite thousands of channels.

async function getChannels(pid) {
  if (!channels.has(pid)) {
    const [list, marks] = await d.getMany('kv', [`channels|${pid}`, `marks|${pid}`]);
    // (Two screens may ask at once: the first answer counts, so both see the same channels.)
    if (!channels.has(pid)) {
      const m = marks || {};
      channels.set(pid, (list || []).map((c) => { const x = m[c.id] || [0, 0, 0]; return { ...c, playlistId: pid, favorite: x[0], favOrder: x[1], hidden: x[2] }; }));
    }
  }
  return channels.get(pid);
}
function saveMarks(pid) {
  const m = {};
  for (const c of channels.get(pid) || []) if (c.favorite || c.hidden) m[c.id] = [c.favorite ? 1 : 0, c.favOrder || 0, c.hidden ? 1 : 0];
  return save(`marks|${pid}`, m);
}
const nextChannelId = () => ++counters.channel;
async function setChannels(pid, list) {
  channels.set(pid, list);
  await d.put('kv', [
    [`channels|${pid}`, list.map(({ playlistId, favorite, favOrder, hidden, ...c }) => c)],
    ['counters', counters],
  ]);
  await saveMarks(pid);
}
async function channelById(id) {
  for (const p of playlists) {
    const c = (await getChannels(p.id)).find((x) => x.id === id);
    if (c) return c;
  }
  return null;
}

async function getGroups(pid) {
  if (!groups.has(pid)) {
    const g = await d.get('kv', `groups|${pid}`);
    if (!groups.has(pid)) groups.set(pid, g || []);
  }
  return groups.get(pid);
}
/** Replaces the groups of one kind, keeping which ones are hidden. `list`: [{ id, name }]. */
async function setGroups(pid, kind, list) {
  const all = await getGroups(pid);
  const hidden = new Set(all.filter((g) => g.kind === kind && g.hidden).map((g) => g.categoryId));
  const seen = new Set();
  const mine = [];
  for (const g of list) {
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    mine.push({ kind, categoryId: g.id, name: g.name, hidden: hidden.has(g.id) ? 1 : 0, sortIndex: mine.length });
  }
  groups.set(pid, all.filter((g) => g.kind !== kind).concat(mine));
  return save(`groups|${pid}`, groups.get(pid));
}
const saveGroups = (pid) => save(`groups|${pid}`, groups.get(pid) || []);

// ------------------------------------------------------------------ movies and series
// A row: [id, name, poster, rating, categoryId, ext, added, year, url or genre]
const CHUNK = 3000;
async function putTitles(pid, gen, kind, rows) {
  for (let i = 0, n = 0; i < rows.length; i += CHUNK, n++) await d.put('kv', [[`titles|${pid}|${gen}|${kind}|${String(n).padStart(5, '0')}`, rows.slice(i, i + CHUNK)]]);
}
/** Everything of `pid` except generation `gen` goes. */
async function dropOldTitles(pid, gen) {
  await d.delRange('kv', `titles|${pid}|`, `titles|${pid}|${gen}|`);
  await d.delRange('kv', `titles|${pid}|${gen}}`, `titles|${pid}}`);
}
const dropTitles = (pid, gen) => d.delRange('kv', `titles|${pid}|${gen}|`, `titles|${pid}|${gen}}`);
async function getTitles(pid, kind) {
  const p = playlists.find((x) => x.id === pid);
  if (!p || !p.vodGen) return [];
  const key = `${pid}|${kind}`;
  const hit = titles.get(key);
  if (hit && hit.gen === p.vodGen) { hit.at = Date.now(); return hit.rows; }
  const rows = (await d.range('kv', `titles|${pid}|${p.vodGen}|${kind}|`, `titles|${pid}|${p.vodGen}|${kind}}`)).flat();
  titles.set(key, { gen: p.vodGen, rows, at: Date.now() });
  return rows;
}
/** Lists nobody has looked at for ten minutes give their memory back. */
function tidy(now = Date.now()) { for (const [k, v] of titles) if (now - v.at > 600000) titles.delete(k); }

// ------------------------------------------------------------------ TV guide

const pk = (pid, gen, key) => `${pid}|${gen}|${key}`;
const getPrograms = (pid, gen, keys) => d.getMany('programs', keys.map((k) => pk(pid, gen, k)));
/** `entries`: [[epgKey, programs]] */
const putPrograms = (pid, gen, entries) => d.put('programs', entries.map(([k, v]) => [pk(pid, gen, k), v]));
const dropPrograms = (pid, gen) => d.delRange('programs', `${pid}|${gen}|`, `${pid}|${gen}}`);
async function dropOldPrograms(pid, gen) {
  await d.delRange('programs', `${pid}|`, `${pid}|${gen}|`);
  await d.delRange('programs', `${pid}|${gen}}`, `${pid}}`);
}
const scanPrograms = (pid, gen, fn) => d.scan('programs', `${pid}|${gen}|`, `${pid}|${gen}}`, fn);

// ------------------------------------------------------------------ favorites (titles) and progress

const allFavorites = (pid) => favorites.filter((f) => f.playlistId === pid);
function setFavorites(pid, list) { favorites = favorites.filter((f) => f.playlistId !== pid).concat(list); return save('favorites', favorites); }
const allProgress = () => Object.values(progress);
const getProgress = (key) => progress[key] || null;
function putProgress(row) {
  progress[row.key] = row;
  const rows = Object.values(progress);
  if (rows.length > 1500) for (const r of rows.sort((a, b) => a.updatedAt - b.updatedAt).slice(0, 200)) delete progress[r.key];
  return save('progress', progress);
}

module.exports = {
  open, changed, allPlaylists, playlist, addPlaylist, updatePlaylist, deletePlaylist, getChannels, setChannels, saveMarks, channelById, nextChannelId,
  getGroups, setGroups, saveGroups, putTitles, dropTitles, dropOldTitles, getTitles, tidy, getPrograms, putPrograms, dropPrograms, dropOldPrograms,
  scanPrograms, allFavorites, setFavorites, allProgress, getProgress, putProgress,
};
