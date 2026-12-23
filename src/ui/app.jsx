// The app shell: menu on the left, screens, toasts and dialogs.
import '../engine/polyfills';
import { render } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import api from '../engine/api';
import device from '../engine/device';
import log from '../engine/log';
import { call } from './lib';
import { boot, current, getState, nav, setState, tune, useStore } from './store';
import { ensureFocus, installKeys } from './keys';
import { hideVideo } from './video';
import { CenterMessage, Icon } from './components';
import { GuideScreen } from './guide';
import { PlayerScreen } from './player';
import { MovieDetail, PlexMovie, PlexShow, SeriesDetail, VodBrowser } from './vod';
import { SearchScreen } from './search';
import { AddPlaylistScreen, HiddenChannelsScreen, LogScreen, ManageGroupsScreen, PlaylistsScreen, ReorderFavoritesScreen, SettingsScreen } from './settings';
import { BackupScreen } from './phone';
import { CatchUpDialog, ExitDialog, ProgramDialog, UpdateDialog } from './dialogs';

const SECTIONS = [['guide', 'TV Guide'], ['movies', 'Movies'], ['series', 'Series'], ['search', 'Search'], ['settings', 'Settings']];

function MainScreen({ section }) {
  // Live TV belongs to the guide; elsewhere it would be sound with no picture.
  useEffect(() => { call(section === 'guide' ? 'player.unpark' : 'player.park'); }, [section]);
  return (
    <div class="main">
      <div class="rail">
        <img class="rail-logo" src="logo_owl.png" alt="WiseTV" />
        {SECTIONS.map(([id, label]) => <button key={id} data-nav tabIndex={-1} class={`rail-item ${id === section ? 'selected' : ''}`} onClick={(e) => { e.currentTarget.blur(); if (id !== section) nav.replaceTop({ name: 'main', section: id }); }}><Icon name={id} size={40} /><span>{label}</span></button>)}
      </div>
      <div class="main-body" key={section}>
        {section === 'movies' ? <VodBrowser kind="movie" /> : section === 'series' ? <VodBrowser kind="series" /> : section === 'search' ? <SearchScreen /> : section === 'settings' ? <SettingsScreen /> : <GuideScreen />}
      </div>
    </div>
  );
}

const SCREENS = {
  main: MainScreen, player: PlayerScreen, movie: MovieDetail, series: SeriesDetail, plexMovie: PlexMovie, plexShow: PlexShow, playlists: PlaylistsScreen, manageGroups: ManageGroupsScreen,
  hiddenChannels: HiddenChannelsScreen, reorderFavorites: ReorderFavoritesScreen, backup: BackupScreen, addPlaylist: AddPlaylistScreen, log: LogScreen,
};

function goBack() {
  const cur = current();
  if (nav.pop()) return;
  if (cur.name === 'main' && cur.section !== 'guide') nav.replaceTop({ name: 'main', section: 'guide' });
  else setState({ exiting: true });
}

/** The update prompt waits until you're not watching full screen and no other dialog is open. */
function showUpdate(st, screen) {
  const x = st.update;
  if (!x || screen.name !== 'main' || st.programMenu || st.catchUp || st.exiting) return false;
  if (x.status === 'error') return !!(x.latest || st.updateManual) && st.updateDismissed !== (x.latest ? x.latest.version : 'error');
  return x.status === 'downloading' || (x.status === 'available' && st.updateDismissed !== x.latest.version);
}

function App() {
  const st = useStore();
  const s = st.nav[st.nav.length - 1];
  const started = useRef(false);
  // Startup: play the last channel.
  useEffect(() => {
    if (!st.ready || started.current || !st.playlistId) return;
    started.current = true;
    if (!st.settings.autoplayLast || !st.settings.lastChannelId || current().name !== 'main') return;
    call('channels.get', st.settings.lastChannelId).then((ch) => { if (ch && ch.playlistId === getState().playlistId && current().name === 'main' && current().section === 'guide' && !getState().player.nowPlaying) tune(ch, false); });
  }, [st.ready, st.playlistId]);
  // On screens without a place for the picture, live TV would be sound only.
  useEffect(() => { if (s.name !== 'main' && s.name !== 'player') call('player.park'); }, [s.name]);
  useEffect(() => { setTimeout(ensureFocus, 0); }, [s, st.ready]);
  if (!st.ready) return <CenterMessage title="Loading…" />;
  const Screen = SCREENS[s.name];
  const close = (k) => () => setState({ [k]: null });
  return (
    <>
      <Screen {...s} key={s.name === 'main' ? 'main' : `${st.nav.length}|${s.name}|${s.id || s.ratingKey || s.kind || s.editId || ''}`} />
      {st.toast ? <div class="toast">{st.toast}</div> : null}
      {st.programMenu ? <ProgramDialog menu={st.programMenu} onDismiss={close('programMenu')} /> : null}
      {st.catchUp ? <CatchUpDialog channel={st.catchUp.channel} onDismiss={close('catchUp')} /> : null}
      {showUpdate(st, s) ? <UpdateDialog u={st.update} /> : null}
      {st.exiting ? <ExitDialog /> : null}
    </>
  );
}

window.addEventListener('error', (e) => log.i(`error: ${e.message} ${e.lineno || ''}:${e.colno || ''}`));
window.addEventListener('unhandledrejection', (e) => log.i(`error: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`.split('\n').slice(0, 2).join(' ')));

(async () => {
  window.__wtVersion = device.version;
  window.__wtExit = device.exit;
  window.__wt = { getState, nav, call };
  hideVideo();
  installKeys({ back: goBack, exit: device.exit });
  render(<App />, document.getElementById('app'));
  await api.start();
  await boot();
  // It works: boot.js can trust this version.
  if (window.__wtStarted) setTimeout(window.__wtStarted, 3000);
})();
