// Settings, playlists, channel groups, hidden channels, adding a playlist, Plex linking, the log.
import { useEffect, useRef, useState } from 'preact/hooks';
import { call, Fmt, on, useQuery } from './lib';
import { getState, nav, setActivePlaylist, setSetting, setState, showToast, useStore } from './store';
import { useKeys } from './keys';
import { resetGuide } from './guide';
import { Btn, CenterMessage, Check, Dialog, DialogTitle, List, MenuRow, Spinner, TextInput } from './components';
import { PhoneAdd } from './phone';

const cycle = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

export function SettingsScreen() {
  const s = useStore((x) => x.settings);
  const pid = useStore((x) => x.playlistId);
  const pl = (useStore((x) => x.playlists) || []).find((x) => x.id === pid);
  const sync = useStore((x) => x.sync);
  const upd = useStore((x) => x.update);
  const plexQ = useQuery(() => call('plex.status'), []);
  const plex = plexQ.data || { linked: false, servers: [] };
  const [dialog, setDialog] = useState(null);
  useEffect(() => on('plex', () => plexQ.reload()), []);
  const when = (t) => (t > 0 ? `${Fmt.day(t)} ${Fmt.time(t)}` : 'never');
  const set = (k, list) => () => setSetting(k, cycle(list, s[k]));
  const flip = (k) => () => setSetting(k, !s[k]);
  const go = (screen) => () => nav.push(screen);
  const update = !upd || upd.status === 'idle' ? null : { checking: 'Checking…', current: 'Up to date', downloading: 'Updating…', error: 'Problem' }[upd.status] || (upd.latest ? `Version ${upd.latest.version} available` : null);

  const items = [
    { header: 'Playlists' },
    ['Playlists', pl ? pl.name : 'None', 'Add, edit, switch or remove playlists', go({ name: 'playlists' })],
    ['Update playlist and TV guide now', null, sync.status || (pl ? `Channels updated ${when(pl.lastSync)}  ·  guide ${when(pl.lastEpgSync)}` : null), () => { call('sync.refreshAll', true); showToast('Updating in the background…'); }],
    ['Update automatically every', `${s.refreshHours} hours`, 'While WiseTV is open', set('refreshHours', [6, 12, 24, 48])],
    ['Back up and restore', null, 'With a phone or computer. Works with WiseTV on Fire TV, Windows and phones too', go({ name: 'backup' })],
    { header: 'Plex' },
    ...(!plex.linked ? [['Link your Plex account', null, 'Your Plex movies and shows appear in Movies and Series', () => setDialog('link')]] : [
      ['Plex account', plex.user, null, () => setDialog('account')],
      ['Plex servers', plex.servers.length === 0 ? 'Choose…' : plex.servers.length === 1 ? plex.servers[0].name : `${plex.servers.length} servers`, plex.servers.length > 1 ? plex.servers.map((x) => x.name).join(', ') : null, () => setDialog('servers')],
      ['Plex quality away from home', s.plexRemoteKbps === 0 ? 'Original' : `${s.plexRemoteKbps / 1000} Mbps`, 'At home, files play at full quality', set('plexRemoteKbps', [0, 20000, 12000, 8000, 4000, 2000])],
    ]),
    { header: 'Channels and guide' },
    ['Channel groups', null, "Show or hide groups. Hidden groups aren't loaded into the guide, which keeps it fast", go({ name: 'manageGroups', playlistId: pid, kind: 'live' })],
    ['Order of favorites', null, 'Put your favorite channels in the order you like', go({ name: 'reorderFavorites', playlistId: pid })],
    ['Hidden channels', null, null, go({ name: 'hiddenChannels', playlistId: pid })],
    ['Movie categories', null, null, go({ name: 'manageGroups', playlistId: pid, kind: 'movie' })],
    ['Series categories', null, null, go({ name: 'manageGroups', playlistId: pid, kind: 'series' })],
    ['Days of TV guide to keep', `${s.epgDays} days`, 'Fewer days = faster updates. Applies at the next guide update', set('epgDays', [2, 3, 4, 5, 7, 10])],
    { header: 'Playback' },
    ['Live stream format', s.liveFormat === 'ts' ? 'MPEG-TS' : 'HLS', "Xtream playlists only. Try the other one if channels stutter or won't start", set('liveFormat', ['ts', 'm3u8'])],
    ['Up/Down in the player', s.invertChannelKeys ? 'Up = next channel' : 'Up = previous channel', null, flip('invertChannelKeys')],
    ['Play last channel at startup', s.autoplayLast ? 'On' : 'Off', null, flip('autoplayLast')],
    { header: 'About' },
    ['Check for updates', update, `This is version ${window.__wtVersion}. WiseTV also checks by itself`, async () => {
      setState({ updateDismissed: null, updateManual: true });
      const r = await call('update.check');
      if (r.status === 'current') showToast('WiseTV is up to date');
    }],
    ['Log', null, "Useful if something isn't working", go({ name: 'log' })],
    ['Leave WiseTV', null, null, () => setState({ exiting: true })],
  ];
  return (
    <div class="page">
      <div class="page-title">Settings</div>
      <div class="fill-rest mt18">
        <List id="settings" row={96} items={items} autoFocus onOk={(it) => it[3]()} render={([title, value, sub]) => (
          <div class="line-item"><div class="grow minw0"><div class="ell">{title}</div>{sub ? <div class="small dim ell">{sub}</div> : null}</div>{value != null ? <div class="value ell">{value}</div> : null}</div>
        )} />
      </div>
      {dialog ? <PlexDialogs which={dialog} onChange={(w) => { setDialog(w); plexQ.reload(); }} /> : null}
    </div>
  );
}

// ============================================================================ playlists

const describe = (p) => [p.type === 'xtream' ? 'Xtream Codes' : 'M3U', p.expiresAt > 0 ? `expires ${Fmt.date(p.expiresAt)}` : null, p.type === 'xtream' ? `${p.maxConnections} connection${p.maxConnections === 1 ? '' : 's'}` : null, p.lastSync > 0 ? `updated ${Fmt.day(p.lastSync)}` : 'not loaded yet'].filter(Boolean).join('  ·  ');

export function PlaylistsScreen() {
  const playlists = useStore((s) => s.playlists) || [];
  const pid = useStore((s) => s.playlistId);
  const [open, setOpen] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const close = () => { setOpen(null); setConfirm(false); };
  const use = async (p) => { close(); if (p.id !== pid) { call('player.stop'); resetGuide(); } await setActivePlaylist(p.id); nav.resetTo({ name: 'main', section: 'guide' }); };
  const update = async (p) => { close(); showToast(`Updating ${p.name}…`); try { await call('sync.playlist', p.id, true); showToast(`${p.name} updated`); } catch (e) { showToast(`Update failed: ${e.message}`, 8000); } };
  const remove = async (p) => { close(); if (p.id === pid) resetGuide(); await call('playlists.delete', p.id); showToast('Playlist deleted'); };
  return (
    <div class="page">
      <div class="page-title">Playlists</div>
      <div class="row buttons mt18 mb18"><Btn primary autoFocus onClick={() => nav.push({ name: 'addPlaylist' })}>Add a playlist</Btn><Btn onClick={() => nav.push({ name: 'addPlaylist', tab: 'free' })}>Free channels</Btn></div>
      <div class="fill-rest">
        <List row={96} items={playlists} keyOf={(p) => p.id} onOk={setOpen} render={(p) => <div class="line-item"><div class="grow minw0"><div class="ell">{p.name}{p.id === pid ? '   (active)' : ''}</div><div class="small dim ell">{describe(p)}</div></div></div>} />
      </div>
      {open && !confirm ? (
        <Dialog key="menu" onDismiss={close}>
          <DialogTitle title={open.name} subtitle={describe(open)} />
          {open.id !== pid ? <MenuRow text="Use this playlist" autoFocus onClick={() => use(open)} /> : null}
          <MenuRow text="Update now" onClick={() => update(open)} />
          <MenuRow text="Edit" onClick={() => { const { id } = open; close(); nav.push({ name: 'addPlaylist', editId: id }); }} />
          <MenuRow text="Delete" danger onClick={() => setConfirm(true)} />
          <MenuRow text="Close" onClick={close} />
        </Dialog>
      ) : null}
      {open && confirm ? (
        <Dialog key="confirm" onDismiss={close}>
          <DialogTitle title={`Delete “${open.name}”?`} subtitle="Its channels, guide and favorites are removed from this TV." />
          <MenuRow text="Cancel" autoFocus onClick={close} />
          <MenuRow text="Delete" danger onClick={() => remove(open)} />
        </Dialog>
      ) : null}
    </div>
  );
}

// ============================================================================ groups and hidden channels

export function ManageGroupsScreen({ playlistId: pid, kind, firstRun }) {
  const groups = useQuery(() => call('groups.all', pid, kind), [pid, kind], ['channel_groups']);
  const counts = useQuery(() => (kind === 'live' ? call('groups.counts', pid) : {}), [pid, kind]).data || {};
  const changed = useRef(false);
  const list = groups.data || [];
  const what = { live: 'channel groups', movie: 'movie categories', series: 'series categories' }[kind];
  // However this screen is left (Done or Back): groups that were just turned on need their guide.
  useEffect(() => () => { if (kind === 'live' && (firstRun || changed.current)) { call('sync.epg', pid); showToast('Loading the TV guide in the background…'); } }, []);
  const done = () => { if (firstRun) nav.resetTo({ name: 'main', section: 'guide' }); else nav.pop(); };
  useKeys((k) => { if (k === 'Back' && firstRun) { done(); return true; } return false; });
  const all = (hidden) => () => { changed.current = true; call('groups.setAllHidden', pid, kind, hidden); };
  return (
    <div class="page">
      <div class="page-title">Choose which {what} to show</div>
      <div class="muted mt8">{firstRun ? "Hiding groups you don't watch keeps the guide fast. You can change this later in Settings." : `${list.filter((g) => !g.hidden).length} of ${list.length} shown`}</div>
      <div class="row buttons mt18 mb18"><Btn primary autoFocus onClick={done}>Done</Btn><Btn onClick={all(false)}>Show all</Btn><Btn onClick={all(true)}>Hide all</Btn></div>
      <div class="fill-rest">
        {list.length ? (
          <List row={72} items={list} keyOf={(g) => g.categoryId} onOk={(g) => { changed.current = true; call('groups.setHidden', pid, kind, g.categoryId, !g.hidden); }}
            render={(g) => <div class="line-item"><Check on={!g.hidden} /><span class="grow ell">{g.name}</span>{counts[g.categoryId] ? <span class="small dim">{counts[g.categoryId]} channel{counts[g.categoryId] === 1 ? '' : 's'}</span> : null}</div>} />
        ) : <CenterMessage title={groups.data ? 'Nothing here yet' : 'Loading…'} />}
      </div>
    </div>
  );
}

export function HiddenChannelsScreen({ playlistId: pid }) {
  const q = useQuery(() => call('channels.hidden', pid), [pid], ['channels']);
  return (
    <div class="page">
      <div class="page-title">Hidden channels</div>
      <div class="muted mt8 mb18">Press OK on a channel to show it again.</div>
      <div class="fill-rest">
        {q.data && q.data.length ? <List row={72} items={q.data} keyOf={(c) => c.id} autoFocus onOk={(c) => call('channels.setHidden', c.id, false)} render={(c) => <div class="line-item"><span class="ch-num">{c.number}</span><span class="grow ell">{c.name}</span><span class="small dim">{c.groupName}</span></div>} />
          : <CenterMessage title={q.data ? 'No hidden channels' : 'Loading…'}>{q.data ? <Btn autoFocus onClick={() => nav.pop()}>Back</Btn> : null}</CenterMessage>}
      </div>
    </div>
  );
}

/** The order of a playlist's favorite channels: OK picks one up, Up and Down move it, OK puts it down. */
export function ReorderFavoritesScreen({ playlistId, channelId }) {
  const [list, setList] = useState(null);
  const [row, setRow] = useState(0);
  const [held, setHeld] = useState(null); // the order to go back to
  useEffect(() => { call('favorites.channels', playlistId).then((l) => { setList(l); setRow(Math.max(0, l.findIndex((c) => c.id === channelId))); }); }, []);
  useKeys((k) => {
    const step = { Up: -1, Down: 1, ChannelUp: -8, ChannelDown: 8 }[k];
    if (!list || !list.length) return false;
    if (step) {
      const to = Math.min(list.length - 1, Math.max(0, row + step));
      if (held && to !== row) { const l = list.slice(); l.splice(to, 0, ...l.splice(row, 1)); setList(l); }
      setRow(to);
      return true;
    }
    if (k === 'Ok') { if (!held) { if (list.length > 1) setHeld({ list, row }); } else { setHeld(null); if (held.list !== list) call('favorites.reorder', playlistId, list.map((c) => c.id)); } return true; }
    if (k === 'Back' && held) { setList(held.list); setRow(held.row); setHeld(null); return true; }
    return false;
  });
  const first = Math.max(0, Math.min(row - 4, (list || []).length - 10));
  return (
    <div class="page">
      <div class="page-title">Order of favorites</div>
      <div class={`mt8 mb18 ${held ? 'accent' : 'muted'}`}>{held ? `Moving ${list[row].name}: Up or Down to move it, OK to put it down, Back to cancel.` : 'OK picks a channel up. Up and Down move it. OK puts it down.'}</div>
      {!list ? null : !list.length ? <CenterMessage title="No favorite channels yet" subtitle="Hold OK on a channel in the guide and choose Add to favorites." /> : (
        <div>{list.slice(first, first + 10).map((c, k) => (
          <div key={c.id} class={`line-item fav-row ${first + k === row ? (held ? 'held' : 'here') : ''}`}><span class="ch-num">{first + k + 1}</span><span class="grow ell">{c.name}</span><span class="small dim">{c.groupName}</span></div>
        ))}</div>
      )}
    </div>
  );
}

export function LogScreen() {
  const lines = (useQuery(() => call('log.all'), []).data || []).map((t) => ({ t }));
  return (
    <div class="page">
      <div class="page-title">Log</div>
      <div class="muted mt8 mb18">Newest at the bottom. You can also read it on a phone or computer: Settings › Back up and restore.</div>
      <div class="fill-rest">{lines.length ? <List row={40} className="log" items={lines} initial={lines.length - 1} autoFocus onOk={() => {}} render={(l) => <div class="ell">{l.t}</div>} /> : null}</div>
    </div>
  );
}

// ============================================================================ add / edit a playlist

/** Adds a playlist and loads it, then goes on to choosing groups. Used by this screen and the phone page. */
export async function addAndLoad(form, onBusy) {
  let created = null;
  try {
    onBusy(form.type === 'xtream' ? 'Checking your login…' : 'Adding the playlist…');
    const r = await call(form.type === 'xtream' ? 'playlists.addXtream' : 'playlists.addM3u', form);
    created = r.id;
    if (r.inUseMax) showToast(`Your provider's ${r.inUseMax === 1 ? '1 connection is' : `${r.inUseMax} connections are`} in use by another app or device right now.`, 9000);
    onBusy('Loading channels, movies and series…');
    await call('sync.playlist', r.id, false);
    call('player.stop');
    resetGuide();
    await setActivePlaylist(r.id);
    nav.resetTo({ name: 'manageGroups', playlistId: r.id, kind: 'live', firstRun: true });
  } catch (e) {
    // A playlist whose first load failed is removed, so it can be added again cleanly.
    if (created && !(await call('playlists.hasChannels', created))) await call('playlists.delete', created);
    throw e;
  }
}
export function checkForm(f) {
  const blank = (k) => !(f[k] || '').trim();
  if (f.type === 'xtream' && (blank('server') || blank('username') || blank('password'))) return 'Enter the server address, username and password.';
  if (f.type === 'm3u' && blank('url')) return 'Enter the M3U link.';
  return null;
}

export function AddPlaylistScreen({ editId, firstRun, tab }) {
  const editing = editId !== undefined;
  const [type, setType] = useState(tab || (editing ? null : 'phone'));
  const [f, setF] = useState({ name: '', server: '', username: '', password: '', url: '', epgUrl: '', userAgent: '', epgShiftMinutes: 0 });
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const sync = useStore((s) => s.sync);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    if (editing) call('playlists.get', editId).then((p) => { setType(p.type); setF({ ...f, ...p, server: p.type === 'xtream' ? p.url : '', url: p.type === 'm3u' ? p.url : '' }); });
  }, []);
  useKeys((k) => (k === 'Back' && !!busy)); // (not in the middle of it)

  const submit = async (form) => {
    const problem = checkForm(form);
    setError(problem);
    if (problem) return;
    try {
      if (!editing) { await addAndLoad(form, setBusy); return; }
      setBusy(type === 'xtream' ? 'Checking your login…' : 'Saving…');
      await call('playlists.save', editId, form);
      setBusy('Updating channels…');
      await call('sync.playlist', editId, true);
      showToast('Playlist saved');
      nav.pop();
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  };
  const tabs = [['phone', 'Use a phone'], ['xtream', 'Xtream Codes'], ['m3u', 'M3U link'], ['free', 'Free channels']];
  if (!type) return null;
  return (
    <div class="page add-playlist">
      {firstRun ? <><img src="logo_lockup_light.png" class="lockup" alt="WiseTV" /><div class="muted mb18">Welcome! Add your IPTV playlist to get started.</div></> : <div class="page-title mb18">{editing ? 'Edit playlist' : 'Add a playlist'}</div>}
      {!editing ? (
        <div class="row buttons">
          {tabs.map(([id, name], i) => <Btn key={id} selected={type === id} disabled={!!busy} autoFocus={i === tabs.findIndex((t) => t[0] === (tab || 'phone'))} onClick={() => { setType(id); setError(null); }}>{name}</Btn>)}
          {firstRun ? <Btn disabled={!!busy} onClick={() => nav.push({ name: 'backup' })}>Restore a backup</Btn> : null}
        </div>
      ) : null}
      {busy ? <div class="mt24"><Spinner text={sync.status || busy} /></div> : null}
      {error ? <div class="warn mt18 error-text">{error}</div> : null}
      {busy ? null : type === 'free' ? <FreePlaylists firstRun={firstRun} /> : type === 'phone' ? <PhoneAdd onAdd={submit} /> : (
        <div class="form mt18 scroller">
          <TextInput label="Playlist name (optional)" value={f.name} onInput={set('name')} autoFocus={editing} />
          {type === 'xtream' ? (
            <>
              <TextInput label="Server address" value={f.server} onInput={set('server')} placeholder="http://example.com:8080" />
              <TextInput label="Username" value={f.username} onInput={set('username')} />
              <TextInput label="Password" value={f.password} onInput={set('password')} secret />
            </>
          ) : <TextInput label="M3U link" value={f.url} onInput={set('url')} placeholder="http://…" hint="An Xtream get.php link also works, and adds movies and series" />}
          <TextInput label="Extra TV guide (XMLTV) link (optional)" value={f.epgUrl} onInput={set('epgUrl')} />
          {editing ? (
            <>
              <TextInput label="User agent for video (optional)" value={f.userAgent} onInput={set('userAgent')} hint="Only if your provider requires one" />
              <div><Btn onClick={() => set('epgShiftMinutes')(f.epgShiftMinutes >= 720 ? -720 : f.epgShiftMinutes + 60)}>Guide time shift: {f.epgShiftMinutes >= 0 ? '+' : ''}{f.epgShiftMinutes / 60} h</Btn></div>
            </>
          ) : null}
          <div class="row buttons mt8"><Btn primary onClick={() => submit({ ...f, type })}>{editing ? 'Save' : 'Add playlist'}</Btn>{!firstRun ? <Btn onClick={() => nav.pop()}>Cancel</Btn> : null}</div>
        </div>
      )}
    </div>
  );
}

/** One-press free channel playlists. */
function FreePlaylists({ firstRun }) {
  const presets = useQuery(() => call('presets.list'), [], ['playlists']).data || [];
  const playlists = useStore((s) => s.playlists) || [];
  const sync = useStore((s) => s.sync);
  const [busy, setBusy] = useState(null);
  const add = async (p) => {
    if (p.added || busy) return;
    setBusy(p.id);
    try {
      const r = await call('playlists.addPreset', p.id);
      showToast(`${p.name} added. Its TV guide loads in the background.`);
      if (firstRun || !getState().playlistId) await setActivePlaylist(r.id);
    } catch (e) { showToast(e.message, 8000); } finally { setBusy(null); }
  };
  return (
    <>
      <div class="muted mt18 mb18">Free, ad-supported channels. Add as many as you like; switch between playlists from the guide's list of groups.</div>
      <div class="fill-rest"><List row={92} items={presets} keyOf={(p) => p.id} onOk={add} render={(p) => (
        <div class="line-item"><div class="grow minw0"><div class="ell">{p.name}</div><div class="small dim ell">{busy === p.id && sync.status ? sync.status : p.note}</div></div><span class={p.added ? 'accent-text' : 'muted'}>{p.added ? 'Added' : busy === p.id ? 'Adding…' : 'OK to add'}</span></div>
      )} /></div>
      {playlists.length ? <div class="row mt18 mb18"><Btn primary disabled={!!busy} onClick={() => nav.resetTo({ name: 'main', section: 'guide' })}>{busy ? 'Adding…' : 'Done: go to the TV guide'}</Btn></div> : null}
    </>
  );
}

// ============================================================================ Plex

function PlexDialogs({ which, onChange }) {
  if (which === 'link') return <LinkDialog key="link" onChange={onChange} />;
  if (which === 'servers') return <ServersDialog key="servers" onChange={onChange} />;
  return (
    <Dialog key="account" onDismiss={() => onChange(null)}>
      <DialogTitle title="Plex account" subtitle={getState().settings.plexUser} />
      <MenuRow text="Choose servers" autoFocus onClick={() => onChange('servers')} />
      <MenuRow text="Unlink Plex" danger onClick={async () => { await call('plex.unlink'); onChange(null); showToast('Plex unlinked'); }} />
      <MenuRow text="Close" onClick={() => onChange(null)} />
    </Dialog>
  );
}

/** Shows a short code to enter at plex.tv/link, and waits until it has been entered. */
function LinkDialog({ onChange }) {
  const [pin, setPin] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(null);
    setPin(null);
    (async () => {
      try {
        const p = await call('plex.startPin');
        if (alive) setPin(p);
        const end = Date.now() + 15 * 60000;
        while (alive && Date.now() < end) {
          await new Promise((r) => setTimeout(r, 2000));
          const token = alive ? await call('plex.pollPin', p) : null;
          if (token && alive) { await call('plex.finishLink', token); onChange('servers'); return; }
        }
        if (alive) setError('The code has expired.');
      } catch (e) { if (alive) setError(`Couldn't reach plex.tv: ${e.message}`); }
    })();
    return () => { alive = false; };
  }, [attempt]);
  return (
    <Dialog onDismiss={() => onChange(null)}>
      <DialogTitle title="Link your Plex account" />
      {error ? <><div class="warn">{error}</div><MenuRow text="Try again" autoFocus onClick={() => setAttempt(attempt + 1)} /></> : !pin ? <Spinner text="Getting a code…" /> : (
        <><div class="muted">On your phone or computer, go to</div><div class="link-url">plex.tv/link</div><div class="muted mt18">and enter this code:</div><div class="link-code">{pin.code}</div><div class="small muted mb8">This continues by itself once you've entered the code.</div></>
      )}
      <MenuRow text="Cancel" onClick={() => onChange(null)} />
    </Dialog>
  );
}

function ServersDialog({ onChange }) {
  const [list, setList] = useState(null);
  const [checked, setChecked] = useState({});
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const apply = async (chosen) => {
    setBusy(chosen.length ? `Connecting to ${chosen.map((x) => x.name).join(', ')}…` : 'Saving…');
    const failed = Object.entries(await call('plex.setServers', chosen)).filter(([, v]) => v);
    onChange(null);
    showToast(failed.length ? `Couldn't connect to ${failed.map(([k]) => k).join(', ')}` : chosen.length ? 'Plex is ready: look in Movies and Series' : 'No Plex servers in use', 7000);
  };
  useEffect(() => {
    (async () => {
      try {
        const st = await call('plex.status');
        const l = await call('plex.accountServers');
        setList(l);
        setChecked(Object.fromEntries(st.servers.map((x) => [x.id, true])));
        if (!st.servers.length && l.length) apply(l); // first link: use everything
      } catch (e) { setError(`Couldn't get your servers from plex.tv: ${e.message}`); }
    })();
  }, []);
  return (
    <Dialog onDismiss={() => onChange(null)}>
      <DialogTitle title="Plex servers" subtitle="Choose which servers to use" />
      {error ? <div class="warn">{error}</div> : null}
      {busy || (!list && !error) ? <Spinner text={busy || 'Getting your servers…'} /> : null}
      {list && !busy ? (
        <>
          {!list.length ? <div class="muted">No Plex servers on this account.</div> : null}
          {list.map((x, i) => <MenuRow key={x.id} autoFocus={i === 0} text={x.name} detail={`${x.owned ? 'yours' : 'shared with you'}  ·  ${checked[x.id] ? 'in use' : 'not used'}`} selected={!!checked[x.id]} onClick={() => setChecked({ ...checked, [x.id]: !checked[x.id] })} />)}
          <MenuRow text="Save" onClick={() => apply(list.filter((x) => checked[x.id]))} />
        </>
      ) : null}
      <MenuRow text="Cancel" onClick={() => onChange(null)} />
    </Dialog>
  );
}
