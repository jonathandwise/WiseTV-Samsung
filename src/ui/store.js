// App-wide state and actions.
import { useEffect, useState } from 'preact/hooks';
import { call, on } from './lib';

const listeners = new Set();
let state = {
  ready: false,
  nav: [{ name: 'main', section: 'guide' }],
  playlistId: 0,
  playlists: null,
  settings: {},
  toast: null,
  programMenu: null,
  catchUp: null,
  exiting: false,
  player: { nowPlaying: null, paused: false, buffering: false, position: 0, duration: 0 },
  sync: { status: null, error: null },
  favoriteChanges: {},
  guideGroup: '__all__',
  update: null,
  updateDismissed: null,
};

export const getState = () => state;
export function setState(patch) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  for (const l of [...listeners]) l();
}
export function useStore(selector = (s) => s) {
  const [, force] = useState(0);
  useEffect(() => {
    let last = selector(state);
    const l = () => { const next = selector(state); if (next !== last) { last = next; force((x) => x + 1); } };
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return selector(state);
}

// ------------------------------------------------------------------ navigation

export const current = () => state.nav[state.nav.length - 1];
export const nav = {
  push(screen) { setState({ nav: [...state.nav, screen] }); },
  pop() { if (state.nav.length <= 1) return false; setState({ nav: state.nav.slice(0, -1) }); return true; },
  replaceTop(screen) { setState({ nav: [...state.nav.slice(0, -1), screen] }); },
  resetTo(screen) { setState({ nav: [screen] }); },
};
export const isPlayer = () => current().name === 'player';
const openPlayer = () => { if (!isPlayer()) nav.push({ name: 'player' }); };

let toastTimer = null;
export function showToast(msg, ms = 4500) {
  setState({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), ms);
}
export function setSetting(key, value) { setState({ settings: { ...state.settings, [key]: value } }); return call('settings.set', key, value); }

export async function setActivePlaylist(id) {
  if (id !== state.settings.activePlaylistId) { await setSetting('activePlaylistId', id); await setSetting('lastGroup', '__all__'); }
  if (id !== state.playlistId) setState({ playlistId: id, guideGroup: '__all__' });
}

// ------------------------------------------------------------------ playing

export async function tune(ch, fullscreen) {
  // `openPlayer` first: the picture then starts in its final size.
  if (fullscreen) openPlayer();
  return call('player.tune', ch);
}
export async function playVod(item, startMs) { const r = await call('player.playVod', item, startMs); openPlayer(); return r; }
export async function playQueue(items, index, startMs) { await call('player.setQueue', items, index); return playVod(items[index], startMs); }
export async function playNext() { try { return await call('player.playNext'); } catch (e) { showToast(e.message); return { ok: false }; } }
export async function playPlex(items, index, resume) { try { await call('player.playPlex', items, index, resume); openPlayer(); } catch (e) { showToast(`Plex: ${e.message}`, 7000); } }
/** Catch-up: plays a past (or the current) program of `channel` from its start. */
export async function playCatchUp(channel, program) {
  const np = state.player.nowPlaying;
  const before = np && np.type === 'live' ? np.channel : null;
  showToast('Asking your provider for this program…', 30000);
  try { await call('catchup.play', channel.id, program); setState({ toast: null }); openPlayer(); } catch (e) {
    showToast(e.message, 7000);
    // Back to what was on.
    if (before) tune(before, isPlayer()); else if (isPlayer()) nav.pop();
  }
}
/** Catch-up works for this program: on a channel whose provider keeps past programs, already started. */
export const catchUpAvailable = (ch, p, now = Date.now()) => !!(ch && ch.archiveDays > 0 && p && p.start <= now && p.start >= now - ch.archiveDays * 86400000);

export async function toggleFavorite(ch) {
  const r = await call('channels.toggleFavorite', ch.id);
  if (!r) return;
  setState({ favoriteChanges: { ...state.favoriteChanges, [ch.id]: r.favorite } });
  showToast(r.favorite ? `★ Added ${r.name} to favorites` : `Removed ${r.name} from favorites`);
}
export const isFavorite = (ch) => { const c = ch ? state.favoriteChanges[ch.id] : false; return c !== undefined ? c : !!ch.favorite; };

// ------------------------------------------------------------------ startup

export async function boot() {
  const [settings, player, sync, update] = await Promise.all([call('settings.all'), call('player.state'), call('sync.state'), call('update.state')]);
  setState({ settings, player, sync, update, guideGroup: settings.lastGroup || '__all__' });
  on('player', (p) => setState({ player: p }));
  on('sync', (s) => setState({ sync: s }));
  on('update', (x) => setState({ update: x }));
  on('settings', ({ key, value }) => setState({ settings: { ...state.settings, [key]: value } }));
  on('player-event', (ev) => {
    if (ev.type === 'notice') showToast(ev.message);
    if (ev.type === 'error' && !ev.transient && !isPlayer()) showToast(ev.message, ev.everywhere ? 12000 : 6000);
  });
  await refreshPlaylists();
  on('changed', (t) => { if (t.includes('playlists')) refreshPlaylists(); });
  setState({ ready: true });
}

const SETUP = ['addPlaylist', 'manageGroups', 'backup', 'phoneAdd'];
export async function refreshPlaylists() {
  const list = await call('playlists.list');
  const patch = { playlists: list };
  if (!list.length) {
    patch.playlistId = 0;
    if (!SETUP.includes(current().name)) patch.nav = [{ name: 'addPlaylist', firstRun: true }];
  } else {
    const active = list.find((p) => p.id === state.settings.activePlaylistId) || list[0];
    patch.playlistId = active.id;
    if (active.id !== state.settings.activePlaylistId) setSetting('activePlaylistId', active.id);
  }
  setState(patch);
}
