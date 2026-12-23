// The TV guide: program info and live preview on top, the program grid below, channel groups on the left.
import { useEffect, useRef, useState } from 'preact/hooks';
import { call, days, DAY, floor30, Fmt, HOUR, MIN, u, useNow, useQuery } from './lib';
import { getState, isFavorite, nav, setActivePlaylist, setSetting, setState, toggleFavorite, tune, useStore } from './store';
import { useElementKeys } from './keys';
import { useVideoHole } from './video';
import { Btn, CenterMessage, Icon, Img, List, ProgressLine } from './components';

const MIN_W = 9; // width of a minute
const ROW_H = 78;
const CHANNEL_W = 400;
const GRID_W = 1920 - 130 - CHANNEL_W;
const WINDOW = Math.floor(GRID_W / MIN_W); // minutes on screen
const ROWS = 8;
const AHEAD = 14 * DAY;

// Where you are in the guide, kept while going to the player and back.
const G = { row: 0, top: 0, focusTime: Date.now(), windowStart: floor30(Date.now()), pendingId: null };

// ------------------------------------------------------------------ programs, loaded for the channels on screen

const cache = { pid: 0, gen: 0, map: new Map() };
const loading = new Set();
const listeners = new Set();
const programsOf = (ch) => (ch && ch.epgId && cache.map.get(ch.epgId)) || null;
export const programAt = (ch, t) => { const l = programsOf(ch); return l ? l.find((p) => p.start <= t && p.stop > t) || null : null; };
/** What's on now, asked for if it isn't loaded. */
export async function nowOn(ch) {
  if (!ch || !ch.epgId) return null;
  if (!programsOf(ch)) await load([ch]);
  return programAt(ch, Date.now());
}
async function load(chs) {
  const { pid, gen, map } = cache;
  const keys = [...new Set(chs.filter((c) => c.playlistId === pid && c.epgId && !map.has(c.epgId) && !loading.has(c.epgId)).map((c) => c.epgId))];
  if (!keys.length) return;
  keys.forEach((k) => loading.add(k));
  try {
    const res = await call('guide.programs', pid, keys, Date.now() - 3 * HOUR, Date.now() + AHEAD + DAY);
    if (pid !== cache.pid || gen !== cache.gen) return;
    for (const k of keys) map.set(k, res[k] || []);
    // (The oldest go first; what's on screen was just added.)
    while (map.size > 250) map.delete(map.keys().next().value);
  } finally { keys.forEach((k) => loading.delete(k)); }
  for (const l of [...listeners]) l();
}
/** Loads the programs of `channels` and draws again when they're there. */
export function usePrograms(channels) {
  const pid = useStore((s) => s.playlistId);
  const playlists = useStore((s) => s.playlists);
  const gen = ((playlists || []).find((p) => p.id === pid) || {}).epgGen || 0;
  const [, tick] = useState(0);
  if (pid !== cache.pid || gen !== cache.gen) { cache.pid = pid; cache.gen = gen; cache.map = new Map(); loading.clear(); }
  useEffect(() => { const me = () => tick((x) => x + 1); listeners.add(me); return () => { listeners.delete(me); }; }, []);
  useEffect(() => { if (channels && channels.length) load(channels); });
}
export function useGuideChannels() {
  const pid = useStore((s) => s.playlistId);
  const group = useStore((s) => s.guideGroup);
  return useQuery(() => (pid ? call('guide.channels', pid, group) : []), [pid, group], ['channels', 'channel_groups']);
}
export const groupTitle = (id) => (id === '__all__' ? 'All channels' : id === '__fav__' ? 'Favorites' : id);

// ------------------------------------------------------------------ the screen

export function GuideScreen() {
  const pid = useStore((s) => s.playlistId);
  const group = useStore((s) => s.guideGroup);
  const player = useStore((s) => s.player);
  useStore((s) => s.favoriteChanges);
  const chQ = useGuideChannels();
  const channels = chQ.data || [];
  const [, force] = useState(0);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const now = useNow(20000);
  const playing = player.nowPlaying && player.nowPlaying.type === 'live' ? player.nowPlaying.channel : null;

  // Opening the guide always starts at what's on now, on the channel playing.
  useState(() => { G.focusTime = Date.now(); G.windowStart = floor30(Date.now()); if (playing) G.pendingId = playing.id; });

  // Keep the highlight on the same channel when the list changes.
  const before = useRef(null);
  if (chQ.data && chQ.data !== before.current) {
    const old = before.current;
    const want = G.pendingId !== null ? G.pendingId : old && old[G.row] ? old[G.row].id : null;
    const i = want !== null ? channels.findIndex((c) => c.id === want) : -1;
    if (i >= 0) { G.row = i; G.pendingId = null; } else if (G.row >= channels.length) G.row = Math.max(0, channels.length - 1);
    before.current = chQ.data;
  }
  // Time moves on while the guide stays open.
  if (G.focusTime < now) G.focusTime = now;
  if (G.windowStart < floor30(now)) G.windowStart = floor30(now);

  const selected = channels[G.row] || null;
  const pick = (id) => {
    if (id !== group) { setState({ guideGroup: id }); setSetting('lastGroup', id); G.row = 0; G.pendingId = null; }
    G.focusTime = Date.now();
    G.windowStart = floor30(Date.now());
    setGroupsOpen(false);
  };
  let body;
  if (!chQ.data) body = <CenterMessage title={chQ.error || 'Loading…'} />;
  else if (!channels.length) {
    body = (
      <CenterMessage title={group === '__fav__' ? 'No favorite channels yet' : 'No channels to show'}
        subtitle={group === '__fav__' ? 'Hold OK on a channel in the guide and choose Add to favorites.' : 'Pick another group, or check Settings › Channel groups.'}>
        <Btn primary autoFocus onClick={() => setGroupsOpen(true)}>Channel groups</Btn>
      </CenterMessage>
    );
  } else body = <Grid channels={channels} playing={playing} now={now} onChange={() => force((x) => x + 1)} onLeft={() => setGroupsOpen(true)} />;
  return (
    <div class="guide">
      <div class="guide-top">
        <Info channel={selected} program={programAt(selected, G.focusTime)} count={channels.length} group={group} now={now} />
        <Preview playing={playing} player={player} />
      </div>
      <div class="guide-bottom">
        {groupsOpen ? <Groups pid={pid} group={group} onPick={pick} onClose={() => setGroupsOpen(false)} /> : body}
      </div>
    </div>
  );
}

function Info({ channel, program: p, count, group, now }) {
  const sync = useStore((s) => s.sync);
  const playlists = useStore((s) => s.playlists) || [];
  const pid = useStore((s) => s.playlistId);
  const pl = playlists.length > 1 ? playlists.find((x) => x.id === pid) : null;
  const line = sync.error || sync.status;
  return (
    <div class="guide-info">
      <div class="row">
        <span class="group-chip ell">{pl ? `${pl.name} · ` : ''}{groupTitle(group)}</span>
        <span class="muted small nowrap">{count} channel{count === 1 ? '' : 's'}</span>
      </div>
      {channel ? <div class="muted ell mt8">{channel.number}&nbsp;&nbsp;{channel.name}</div> : null}
      <div class="info-title ell">{p ? p.title : channel ? channel.name : ''}</div>
      {p ? (
        <>
          <div class="muted ell">{[Fmt.day(p.start) !== 'Today' ? Fmt.day(p.start) : null, Fmt.range(p.start, p.stop), Fmt.duration(p.stop - p.start), p.episode, p.subtitle].filter(Boolean).join('  ·  ')}</div>
          {p.start <= now && p.stop > now ? <div class="mt8"><ProgressLine value={(now - p.start) / (p.stop - p.start)} width={330} /></div> : null}
          <div class="desc clamp2 mt8">{p.description || ''}</div>
        </>
      ) : null}
      <div class="grow" />
      <div class={`small ell ${sync.error ? 'warn' : 'muted'}`}>{line || 'OK: watch, again for full screen  ·  Hold OK: options  ·  Play/Pause: favorite  ·  CH: page'}</div>
    </div>
  );
}

function Preview({ playing, player }) {
  const ref = useVideoHole();
  return (
    <div ref={ref} class={`preview ${playing ? '' : 'empty'}`}>
      {playing ? (
        <>
          <span class="preview-label ell">{playing.name}</span>
          {player.buffering ? <span class="preview-label right">Loading…</span> : player.paused ? <span class="preview-label right">Paused</span> : null}
        </>
      ) : <div class="center-message"><div>Nothing playing</div><div class="muted small mt8">Press OK on a channel to watch it here.</div></div>}
    </div>
  );
}

function Groups({ pid, group, onPick, onClose }) {
  const playlists = useStore((s) => s.playlists) || [];
  const q = useQuery(() => call('guide.groups', pid), [pid], ['channel_groups']);
  if (!q.data) return <div class="groups-panel" />;
  const items = [];
  if (playlists.length > 1) items.push({ header: 'Playlists' }, ...playlists.map((p) => ({ playlist: p.id, name: p.name })), { header: 'Channel groups' });
  items.push({ id: '__fav__', name: 'Favorites' }, { id: '__all__', name: 'All channels' }, ...q.data.map((g) => ({ id: g.categoryId, name: g.name })));
  const ok = (it) => {
    if (it.id !== undefined) onPick(it.id);
    else { onClose(); if (it.playlist !== pid) { call('player.stop'); G.row = 0; setActivePlaylist(it.playlist); } }
  };
  return (
    <>
      <div class="groups-panel">
        <div class="fill"><List row={64} autoFocus items={items} initial={items.findIndex((x) => x.id === group)} onOk={ok} onKey={(k) => { if (k !== 'Right' && k !== 'Back') return false; onClose(); return true; }}
          render={(it) => <div class="list-item ell">{it.playlist === pid && it.playlist ? '● ' : ''}{it.name}{it.id === group ? <span class="mark" /> : null}</div>} /></div>
      </div>
      <div class="groups-hint muted">Choose a channel group.<br />Right or Back: the guide.<br />Left: the menu.</div>
    </>
  );
}
// ------------------------------------------------------------------ the grid

const ensureTimeShown = (t) => {
  const first = floor30(Date.now());
  if (t < G.windowStart) G.windowStart = Math.max(first, floor30(t));
  else if (t >= G.windowStart + (WINDOW - 20) * MIN) G.windowStart = Math.max(first, floor30(t) - 30 * MIN);
};
function moveRight(ch) {
  const list = programsOf(ch) || [];
  const cur = list.find((p) => p.start <= G.focusTime && p.stop > G.focusTime);
  const next = cur ? list.find((p) => p.start >= cur.stop) : list.find((p) => p.start > G.focusTime);
  const to = next ? next.start : floor30(G.focusTime) + 30 * MIN;
  if (to > Date.now() + AHEAD) return;
  G.focusTime = to;
  ensureTimeShown(to);
}
/** False when the highlight is on what's on now already. */
function moveLeft(ch) {
  const now = Date.now();
  const list = programsOf(ch) || [];
  const cur = list.find((p) => p.start <= G.focusTime && p.stop > G.focusTime);
  const start = cur ? cur.start : floor30(G.focusTime);
  if (start <= now) { G.focusTime = now; G.windowStart = floor30(now); return false; }
  let prev = null;
  for (const p of list) if (p.stop <= start) prev = p;
  G.focusTime = prev && prev.stop > now ? Math.max(prev.start, now) : Math.max(now, start - 30 * MIN);
  ensureTimeShown(G.focusTime);
  return true;
}
function pageTime(by) {
  const now = Date.now();
  G.focusTime = Math.max(now, Math.min(now + AHEAD, G.focusTime + by));
  G.windowStart = Math.max(floor30(now), floor30(G.focusTime) - 30 * MIN);
}

function Grid({ channels, playing, now, onChange, onLeft }) {
  const box = useRef(null);
  const [has, setHas] = useState(true);
  const drawn = useRef(new Map());
  const move = (by) => { G.row = Math.max(0, Math.min(channels.length - 1, G.row + by)); };
  const ok = (ch, p) => {
    const t = Date.now();
    if (p && !(p.start <= t && p.stop > t)) setState({ programMenu: { channel: ch, program: p } });
    else tune(ch, !!playing && ch.id === playing.id);
  };
  useElementKeys(box, (key, repeat) => {
    const ch = channels[G.row];
    if (!ch) return false;
    switch (key) {
      // (At the top, Up stays: the info above has nothing to choose.)
      case 'Up': move(-1); break;
      case 'Down': move(1); break;
      case 'ChannelUp': move(-ROWS); break;
      case 'ChannelDown': move(ROWS); break;
      case 'Right': moveRight(ch); break;
      case 'Left': if (!moveLeft(ch) && !repeat) onLeft(); break;
      case 'Forward': case 'Next': pageTime(2 * HOUR); break;
      case 'Rewind': case 'Previous': pageTime(-2 * HOUR); break;
      case 'Guide': G.focusTime = Date.now(); G.windowStart = floor30(Date.now()); break;
      case 'Ok': ok(ch, programAt(ch, G.focusTime)); return true;
      case 'Options': setState({ programMenu: { channel: ch, program: programAt(ch, G.focusTime) } }); return true;
      case 'PlayPause': case 'Play': case 'Favorite': if (!repeat) toggleFavorite(ch); return true;
      default: return false;
    }
    onChange();
    return true;
  }, true);

  if (G.row < G.top) G.top = G.row;
  if (G.row >= G.top + ROWS) G.top = G.row - ROWS + 1;
  G.top = Math.max(0, Math.min(G.top, Math.max(0, channels.length - ROWS)));
  const visible = channels.slice(G.top, G.top + ROWS + 1);
  usePrograms(visible);

  const start = G.windowStart;
  const end = start + WINDOW * MIN;
  const x = (t) => ((t - start) / MIN) * MIN_W;
  const ticks = [];
  for (let t = start; t < end - 10 * MIN; t += 30 * MIN) ticks.push(t);
  return (
    <div ref={box} class="epg" data-nav data-autofocus tabIndex={-1} onFocus={() => setHas(true)} onBlur={() => setHas(false)}>
      <div class="ruler">
        <div class="ruler-day accent" style={{ width: u(CHANNEL_W) }}>{Fmt.shortDay(Math.max(start, now))}</div>
        {ticks.map((t) => <div key={t} class="tick" style={{ left: u(CHANNEL_W + x(t)) }}>{Fmt.time(t)}</div>)}
      </div>
      <div class="epg-rows">
        {visible.map((ch, k) => {
          // A row that looks the same as last time is given back as it was: the highlight then moves without drawing the others.
          const on = has && G.top + k === G.row;
          const isOn = !!playing && playing.id === ch.id;
          const looks = [ch, programsOf(ch), k, on ? G.focusTime : 0, isOn, start, now, isFavorite(ch)];
          const old = drawn.current.get(ch.id);
          if (old && old.looks.every((v, i) => v === looks[i])) return old.row;
          const row = <Row key={ch.id} ch={ch} top={k} on={on} playing={isOn} start={start} end={end} now={now} x={x} />;
          if (drawn.current.size > 60) drawn.current.clear();
          drawn.current.set(ch.id, { looks, row });
          return row;
        })}
        {now >= start && now < end ? <div class="now-line" style={{ left: u(CHANNEL_W + x(now)) }} /> : null}
      </div>
    </div>
  );
}

function Row({ ch, top, on, playing, start, end, now, x }) {
  const list = programsOf(ch);
  const shown = list ? list.filter((p) => p.stop > start && p.start < end) : [];
  // (Some guides overlap: only one is highlighted.)
  const sel = on ? shown.find((p) => p.start <= G.focusTime && p.stop > G.focusTime) : null;
  return (
    <div class="epg-row" style={{ top: u(top * ROW_H) }}>
      <div class={`ch-cell ${on ? 'sel' : ''}`} style={{ width: u(CHANNEL_W - 4) }}>
        <span class="ch-num">{ch.number}</span>
        <span class="ch-logo"><Img src={ch.logo} fit="contain" /></span>
        <span class={`grow ell ${playing ? 'accent semibold' : ''}`}>{ch.name}</span>
        {isFavorite(ch) ? <span class="fav">★</span> : null}
        {ch.archiveDays > 0 ? <span class="muted"><Icon name="back" size={24} /></span> : null}
      </div>
      {!shown.length ? (
        <div class={`prog-cell current ${on ? 'focus' : ''}`} style={{ left: u(CHANNEL_W), width: u(GRID_W - 4) }}><span class="ell">{!ch.epgId ? ch.name : !list ? 'Loading…' : 'No information'}</span></div>
      ) : shown.map((p) => {
        const from = Math.max(p.start, start);
        const w = x(Math.min(p.stop, end)) - x(from) - 4;
        if (w < 6) return null;
        return (
          <div key={p.id} class={`prog-cell ${p === sel ? 'focus' : ''} ${p.start <= now && p.stop > now ? 'current' : ''}`} style={{ left: u(CHANNEL_W + x(from)), width: u(w) }}>
            {w > 60 ? <span class="ell">{p.title}{w > 260 ? <span class="ptime">{Fmt.range(p.start, p.stop)}</span> : null}</span> : null}
          </div>
        );
      })}
      {on && !sel && shown.length ? <div class="prog-cell focus" style={{ left: u(CHANNEL_W + Math.max(0, x(G.focusTime))), width: u(200) }}><span class="ell">No information</span></div> : null}
    </div>
  );
}

// ------------------------------------------------------------------ used by dialogs

export const archiveText = (ch) => `past ${days(ch.archiveDays)}`;
export const resetGuide = () => { G.row = 0; G.pendingId = null; };
export const playlistName = () => { const s = getState(); const p = (s.playlists || []).find((x) => x.id === s.playlistId); return p ? p.name : ''; };
export const openReorder = (ch) => nav.push({ name: 'reorderFavorites', playlistId: ch.playlistId, channelId: ch.id });
