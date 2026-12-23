'use strict';
// Playlist and guide updates, one at a time, with a status line for the screen.
const db = require('./db');
const bus = require('./bus');
const settings = require('./settings');
const log = require('./log');
const playlists = require('./playlists');
const epg = require('./epg');

let chain = Promise.resolve();
const state = { status: null, error: null };
let errTimer = null;
const tell = () => bus.emit('sync', { ...state });
function setStatus(s) { state.status = s; tell(); }
function report(msg) {
  state.error = msg;
  tell();
  clearTimeout(errTimer);
  errTimer = setTimeout(() => { state.error = null; tell(); }, 12000);
}
function locked(fn) { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; }

async function importEpg(id) {
  const pl = db.playlist(id);
  if (!pl) return;
  setStatus('Loading TV guide…');
  await epg.importEpg(pl, setStatus);
}

/** Used right after adding a playlist; errors are thrown to the caller. */
const syncPlaylist = (id, withEpg) => locked(async () => {
  try {
    await playlists.sync(id, setStatus);
    log.i(`sync done playlist=${id}`);
    if (withEpg) await importEpg(id);
  } finally { setStatus(null); }
});

const launchEpg = (id) => locked(async () => {
  try { await importEpg(id); } catch (e) { report(`Couldn't load the TV guide: ${e.message}`); } finally { setStatus(null); }
});

async function refreshAll(force) {
  const now = Date.now();
  const interval = settings.refreshHours * 3600000;
  for (const pl of db.allPlaylists()) {
    if (!force && now - pl.lastSync <= interval && now - pl.lastEpgSync <= interval) continue;
    await locked(async () => {
      if (!db.playlist(pl.id)) return;
      try {
        await playlists.sync(pl.id, setStatus);
        await importEpg(pl.id);
      } catch (e) { report(`Couldn't update ${pl.name}: ${e.message}`); log.i(`update failed playlist=${pl.id}: ${e.message}`); } finally { setStatus(null); }
    });
  }
}

let timer = null;
function startAuto() {
  clearInterval(timer);
  timer = setInterval(() => { refreshAll(false).catch(() => {}); db.tidy(); }, 15 * 60000);
}

module.exports = { state, syncPlaylist, launchEpg, refreshAll, startAuto };
