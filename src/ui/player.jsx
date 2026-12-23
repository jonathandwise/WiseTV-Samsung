// Full-screen player: live TV (info banner, channel list, options) and movies, episodes and catch-up.
import { useEffect, useRef, useState } from 'preact/hooks';
import { call, Fmt, useEvent, useNow, useQuery } from './lib';
import { catchUpAvailable, getState, isFavorite, nav, playCatchUp, playNext, setSetting, setState, toggleFavorite, tune, useStore } from './store';
import { useKeys } from './keys';
import { useFullVideo } from './video';
import { Icon, Img, List, MenuRow, ProgressLine, Spinner } from './components';
import { archiveText, groupTitle, programAt, useGuideChannels, usePrograms } from './guide';

export function PlayerScreen() {
  const np = useStore((s) => s.player.nowPlaying);
  useFullVideo();
  useEffect(() => {
    if (np) return undefined;
    // (Catch-up stops the channel, then asks the provider: that takes a moment.)
    const t = setTimeout(() => { if (!getState().player.nowPlaying && !getState().toast) nav.pop(); }, 1500);
    return () => clearTimeout(t);
  }, [np]);
  if (!np) return <div class="player" />;
  return np.type === 'live' ? <LivePlayer channel={np.channel} /> : <VodPlayer item={np.item} key={np.item.key} />;
}

/** Shows something for a while after `poke()`. */
function useAutoHide(ms) {
  const [visible, setVisible] = useState(true);
  const timer = useRef(null);
  const poke = () => { setVisible(true); clearTimeout(timer.current); timer.current = setTimeout(() => setVisible(false), ms); };
  const hide = () => { clearTimeout(timer.current); setVisible(false); };
  useEffect(() => { poke(); return () => clearTimeout(timer.current); }, []);
  return [visible, poke, hide];
}
function useMessage() {
  const [message, setMessage] = useState(null);
  const timer = useRef(null);
  useEvent('player-event', (ev) => {
    if (ev.type !== 'error') return;
    setMessage(ev.message);
    clearTimeout(timer.current);
    // A message about something that has stopped stays until it plays again.
    if (ev.transient) timer.current = setTimeout(() => setMessage(null), 4000);
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  return [message, setMessage];
}

function Subtitles({ raised }) {
  const [text, setText] = useState('');
  const size = useStore((s) => s.settings.subtitleSize);
  useEvent('subtitle', setText);
  return text ? <div class={`subtitles ${size} ${raised ? 'raised' : ''}`}>{text.split('\n').map((l, i) => <div key={i}><span>{l}</span></div>)}</div> : null;
}

// ============================================================================ live

function LivePlayer({ channel }) {
  const st = useStore((s) => s.player);
  const settings = useStore((s) => s.settings);
  const channels = useGuideChannels().data || [];
  const [panel, setPanel] = useState(null); // 'list' | 'menu'
  const [pending, setPending] = useState(null);
  const [digits, setDigits] = useState('');
  const [message, setMessage] = useMessage();
  const [banner, poke, hide] = useAutoHide(6000);
  const at = channels.findIndex((c) => c.id === channel.id);
  const shown = (pending !== null && channels[pending]) || channel;

  useEffect(() => { setMessage(null); poke(); }, [channel.id]);
  const waiting = st.buffering;
  useEffect(() => { if (!waiting && !st.paused && st.position > 0) setMessage(null); }, [waiting, st.position > 0]);

  // Changing channel waits a moment, so several presses go straight to the one you want.
  useEffect(() => {
    if (pending === null) return undefined;
    const t = setTimeout(() => { const ch = channels[pending]; setPending(null); if (ch && ch.id !== channel.id) tune(ch, true); }, 600);
    return () => clearTimeout(t);
  }, [pending]);
  useEffect(() => {
    if (!digits) return undefined;
    const t = setTimeout(() => { const ch = channels.find((c) => c.number === parseInt(digits, 10)); setDigits(''); if (ch && ch.id !== channel.id) tune(ch, true); }, 1500);
    return () => clearTimeout(t);
  }, [digits]);

  const step = (dir) => {
    if (!channels.length) return;
    const d = settings.invertChannelKeys ? -dir : dir;
    const base = pending !== null ? pending : at;
    setPending(base < 0 ? 0 : (base + d + channels.length) % channels.length);
    poke();
  };
  useKeys((key, repeat) => {
    if (/^Digit/.test(key)) { setDigits((d) => (d + key.slice(5)).slice(0, 5)); return true; }
    switch (key) {
      case 'Up': case 'ChannelUp': step(-1); return true;
      case 'Down': case 'ChannelDown': step(1); return true;
      case 'Ok': case 'Left': case 'ChannelList': if (!repeat) { hide(); setPanel('list'); } return true;
      case 'Right': case 'Options': if (!repeat) { hide(); setPanel('menu'); } return true;
      case 'PlayPause': case 'Play': case 'Pause': if (!repeat && !(key === 'Pause' && st.paused)) { call('player.togglePause'); poke(); } return true;
      case 'LastChannel': case 'Rewind': case 'Previous': if (!repeat && st.previousChannel) tune(st.previousChannel, true); return true;
      case 'Favorite': if (!repeat) toggleFavorite(channel); return true;
      case 'Stop': call('player.stop'); nav.pop(); return true;
      case 'Guide': nav.pop(); return true;
      default: return false;
    }
  }, !panel, true);

  return (
    <div class={`player ${panel ? 'with-dialog' : ''}`}>
      {waiting && pending === null ? <div class="center-abs"><Spinner /></div> : null}
      {st.paused ? <div class="center-abs"><div class="pill row"><Icon name="pause" /><span class="ml12">Paused. Play goes back to live TV.</span></div></div> : null}
      <Subtitles raised={banner} />
      {message ? <div class="top-message">{message}</div> : null}
      {digits ? <div class="digits">{digits}</div> : null}
      {banner && !panel ? <Banner channel={shown} /> : null}
      {panel === 'list' ? <ChannelPanel channels={channels} current={channel} onClose={() => setPanel(null)} /> : null}
      {panel === 'menu' ? <PlayerMenu live={channel} onClose={() => setPanel(null)} /> : null}
    </div>
  );
}

function Banner({ channel: ch }) {
  const now = useNow(10000);
  usePrograms([ch]);
  const cur = programAt(ch, now);
  const next = cur ? programAt(ch, cur.stop) : null;
  return (
    <div class="info-banner">
      <div class="banner-logo">{ch.logo ? <Img src={ch.logo} fit="contain" /> : <span>{ch.number}</span>}</div>
      <div class="grow minw0">
        <div class="row"><span class="accent semibold ell">{ch.number}&nbsp;&nbsp;{ch.name}</span>{isFavorite(ch) ? <span class="fav ml12">★</span> : null}</div>
        <div class="banner-title ell">{cur ? cur.title : 'No program information'}</div>
        {cur ? (
          <div class="row">
            <span class="muted">{Fmt.range(cur.start, cur.stop)}</span>
            <span class="mx18"><ProgressLine value={(now - cur.start) / (cur.stop - cur.start)} width={390} /></span>
            <span class="muted">{Math.max(0, Math.floor((cur.stop - now) / 60000))} min left</span>
          </div>
        ) : null}
        {cur && (cur.episode || cur.subtitle) ? <div class="dim ell">{[cur.episode, cur.subtitle].filter(Boolean).join(' · ')}</div> : null}
        {next ? <div class="muted ell mt8">Next&nbsp; {Fmt.time(next.start)}&nbsp; {next.title}</div> : null}
      </div>
      <div class="banner-right">
        <div class="clock">{Fmt.time(now)}</div>
        <div class="muted small">Up/Down: channels<br />OK: channel list<br />Right: options</div>
      </div>
    </div>
  );
}

function ChannelPanel({ channels, current, onClose }) {
  const group = useStore((s) => s.guideGroup);
  const now = useNow(30000);
  useStore((s) => s.favoriteChanges);
  const [near, setNear] = useState(0);
  usePrograms(channels.slice(Math.max(0, near - 12), near + 13));
  useKeys((k) => { if (k === 'Back' || k === 'Left' || k === 'Right') { onClose(); return true; } return !['Up', 'Down', 'Exit'].includes(k); });
  const at = Math.max(0, channels.findIndex((c) => c.id === current.id));
  return (
    <div class="side-panel left">
      <div class="panel-title ell">{groupTitle(group)}</div>
      <div class="fill-rest">
        <List row={88} items={channels} initial={at} autoFocus onMove={setNear} keyOf={(c) => c.id} onOk={(c) => { onClose(); if (c.id !== current.id) tune(c, true); }}
          onOptions={(c) => { onClose(); setState({ programMenu: { channel: c, program: programAt(c, Date.now()) } }); }} onFavorite={toggleFavorite}
          render={(c) => {
            const p = programAt(c, now);
            return (
              <div class="line-item">
                <span class="ch-num">{c.number}</span>
                <span class="ch-logo"><Img src={c.logo} fit="contain" /></span>
                <span class="grow minw0"><div class={`ell ${c.id === current.id ? 'accent-text semibold' : ''}`}>{c.name}</div>{p ? <div class="ell small dim">{p.title}</div> : null}</span>
                {isFavorite(c) ? <span class="fav">★</span> : null}
              </div>
            );
          }} />
      </div>
      <div class="muted small mt8">Hold OK: options  ·  Play/Pause: favorite</div>
    </div>
  );
}

// ============================================================================ options

const SIZES = [['fit', 'Fit'], ['stretch', 'Stretch to fill']];
const TEXT = [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']];
const nameOf = (list, v) => (list.find((x) => x[0] === v) || list[0])[1];
const after = (list, v) => list[(list.findIndex((x) => x[0] === v) + 1) % list.length][0];

function PlayerMenu({ live, onClose }) {
  const st = useStore((s) => s.player);
  const text = useStore((s) => s.settings.subtitleSize);
  const [page, setPage] = useState('main');
  const found = useQuery(async () => ({ page, list: page === 'audio' || page === 'sub' ? await call('player.tracks', page) : null }), [page]).data;
  const tracks = found && found.page === page ? found.list : null;
  const info = useQuery(() => (page === 'info' ? call('player.streamInfo') : null), [page, Math.floor(useNow(1000) / 1000)]).data;
  useKeys((k) => { if (k === 'Back' || k === 'Left') { if (page === 'main') onClose(); else setPage('main'); return true; } if (k === 'Options') { onClose(); return true; } return !['Up', 'Down', 'Ok', 'Exit'].includes(k); });
  const then = (fn) => () => { onClose(); fn(); };
  let content;
  if (page === 'info') {
    content = <>{(info || []).map(([k, v]) => <div class="row info-row" key={k}><span class="muted k">{k}</span><span>{v}</span></div>)}<MenuRow key="b" text="Back" autoFocus onClick={() => setPage('main')} /></>;
  } else if (page !== 'main') {
    const usable = tracks && tracks.length > (page === 'sub' ? 1 : 0);
    // (Nothing to choose until they're there, or the highlight would settle on Back.)
    content = !tracks ? null : (
      <>
        {!usable ? <div class="muted mb8">None available for this {live ? 'channel' : 'video'}</div> : null}
        {usable ? tracks.map((t) => <MenuRow key={t.id} text={t.label} detail={t.selected ? 'on' : null} selected={t.selected} autoFocus={t.selected || !tracks.some((x) => x.selected)} onClick={() => { call('player.selectTrack', page, t.id); onClose(); }} />) : null}
        {page === 'sub' && usable ? <MenuRow key="size" text="Text size" detail={nameOf(TEXT, text)} onClick={() => setSetting('subtitleSize', after(TEXT, text))} /> : null}
        <MenuRow key="b" text="Back" onClick={() => setPage('main')} />
      </>
    );
  } else {
    const p = live ? programAt(live, Date.now()) : null;
    content = (
      <>
        {live && catchUpAvailable(live, p) ? <MenuRow key="start" text="Watch from the start" detail="catch-up" onClick={then(() => playCatchUp(live, p))} /> : null}
        {live && live.archiveDays > 0 ? <MenuRow key="cu" text="Catch-up" detail={archiveText(live)} onClick={then(() => setState({ catchUp: { channel: live } }))} /> : null}
        {live ? <MenuRow key="fav" text={isFavorite(live) ? 'Remove from favorites' : 'Add to favorites'} onClick={then(() => toggleFavorite(live))} /> : null}
        {live && st.previousChannel ? <MenuRow key="prev" text="Previous channel" detail={st.previousChannel.name} onClick={then(() => tune(st.previousChannel, true))} /> : null}
        {st.catchUp ? <MenuRow key="live" text="Live TV" detail="this channel now" onClick={then(() => call('player.watchLive'))} /> : null}
        {!live && st.hasNext ? <MenuRow key="next" text="Next episode" onClick={then(playNext)} /> : null}
        <MenuRow key="a" text="Audio track" onClick={() => setPage('audio')} />
        <MenuRow key="s" text="Subtitles" onClick={() => setPage('sub')} />
        <MenuRow key="z" text="Picture size" detail={nameOf(SIZES, st.resizeMode)} onClick={() => call('player.setResize', after(SIZES, st.resizeMode))} />
        <MenuRow key="i" text="Stream info" onClick={() => setPage('info')} />
        <MenuRow key="c" text="Close" onClick={onClose} />
      </>
    );
  }
  return <div class="side-panel right scroller"><div class="panel-title mb8">{{ main: 'Options', audio: 'Audio track', sub: 'Subtitles', info: 'Stream info' }[page]}</div>{content}</div>;
}

// ============================================================================ movies, episodes, catch-up

function VodPlayer({ item }) {
  const st = useStore((s) => s.player);
  const [menu, setMenu] = useState(false);
  const [skip, setSkip] = useState(0);
  const [message, setMessage] = useMessage();
  const [nextUp, setNextUp] = useState(null);
  const [left, setLeft] = useState(10);
  const [controls, poke] = useAutoHide(5000);
  const visible = (controls || st.paused || skip !== 0) && !menu && !nextUp;
  const seekTimer = useRef(null);
  const held = useRef(0);
  const skipping = useRef(0);

  useEffect(() => () => { clearTimeout(seekTimer.current); call('player.stopVod', item.key); }, []);
  useEffect(() => { if (!st.buffering && st.position > 0) setMessage(null); }, [st.buffering]);
  useEvent('player-event', (ev) => {
    if (ev.type !== 'ended') return;
    const s = getState().player;
    if (item.kind.endsWith('episode') && s.nextItem) { setLeft(10); setNextUp(s.nextItem); } else nav.pop();
  });
  useEffect(() => { if (!nextUp) return undefined; const t = setInterval(() => setLeft((c) => c - 1), 1000); return () => clearInterval(t); }, [nextUp]);
  const next = () => { setNextUp(null); playNext().then((r) => { if (!r.ok) nav.pop(); }); };
  useEffect(() => { if (nextUp && left <= 0) next(); }, [left]);

  // Catch-up: where live TV is in a program that's still on (0: it has ended).
  const live = st.catchUp ? st.catchUp.live : 0;
  const seekBy = (ms) => {
    clearTimeout(seekTimer.current);
    // As far as live TV: go there, without waiting for the key to be let go.
    if (ms > 0 && live && st.position + skipping.current + ms >= live) { skipping.current = 0; setSkip(0); call('player.watchLive'); return; }
    skipping.current = Math.max(-st.position, Math.min(skipping.current + ms, st.duration > 0 ? st.duration - st.position : Infinity));
    setSkip(skipping.current);
    seekTimer.current = setTimeout(() => { call('player.seekBy', skipping.current); skipping.current = 0; setSkip(0); }, 700);
    poke();
  };
  useKeys((key, repeat) => {
    if (nextUp) { if (key === 'Ok') next(); else if (key === 'Back') { setNextUp(null); nav.pop(); } return key !== 'Exit'; }
    // Held down, a skip gets bigger: 10 seconds, then 30, 60 and 2 minutes.
    held.current = repeat ? held.current + 1 : 0;
    // (Smaller in something short.)
    const by = Math.min(held.current < 6 ? 10000 : held.current < 16 ? 30000 : held.current < 30 ? 60000 : 120000, st.duration > 0 ? Math.max(10000, st.duration / 40) : Infinity);
    switch (key) {
      case 'Left': seekBy(-by); return true;
      case 'Right': seekBy(by); return true;
      case 'Rewind': seekBy(-60000); return true;
      case 'Forward': seekBy(60000); return true;
      case 'Ok': case 'PlayPause': if (!repeat) { call('player.togglePause'); poke(); } return true;
      case 'Play': if (!repeat && st.paused) call('player.togglePause'); poke(); return true;
      case 'Pause': if (!repeat && !st.paused) call('player.togglePause'); poke(); return true;
      case 'Up': poke(); return true;
      case 'Down': case 'Options': if (!repeat) setMenu(true); return true;
      case 'Next': case 'ChannelUp': if (!repeat && st.hasNext) next(); return true;
      case 'Stop': nav.pop(); return true;
      default: return false;
    }
  }, !menu, true);

  const dur = st.duration;
  const at = Math.max(0, Math.min(live || (dur > 0 ? dur : Infinity), st.position + skip));
  const pct = dur > 0 ? `${(at / dur) * 100}%` : '0%';
  return (
    <div class={`player ${menu ? 'with-dialog' : ''}`}>
      {st.buffering ? <div class="center-abs"><Spinner /></div> : null}
      <Subtitles raised={visible} />
      {message ? <div class="top-message">{message}</div> : null}
      {visible ? (
        <div class="vod-controls">
          <div class="banner-title ell">{item.title}</div>
          {item.subtitle ? <div class="muted ell">{item.subtitle}</div> : null}
          <div class="seekbar"><div class="seek-fill" style={{ width: pct }} />{live && dur > 0 ? <div class="seek-live" style={{ left: `${(live / dur) * 100}%` }} /> : null}<div class="seek-knob" style={{ left: pct }} /></div>
          <div class="row">
            <Icon name={st.paused ? 'play' : 'pause'} size={34} />
            <span class="ml12">{Fmt.clock(at)}{skip ? <span class="accent">{`   ${skip > 0 ? '+' : '−'}${Fmt.clock(Math.abs(skip))}`}</span> : null}</span>
            <span class="grow center muted small">OK: {st.paused ? 'play' : 'pause'}  ·  Left/Right: skip  ·  Down: options{st.hasNext ? '  ·  CH: next episode' : ''}</span>
            <span class="muted">{live ? `${Fmt.clock(live - at)} behind live` : dur > 0 ? `−${Fmt.clock(dur - at)}` : ''}</span>
          </div>
        </div>
      ) : null}
      {nextUp ? <div class="next-up"><div class="accent">Next episode in {Math.max(0, left)}</div><div class="next-title">{nextUp.subtitle || nextUp.title}</div><div class="muted small mt8">OK: play now  ·  Back: stop</div></div> : null}
      {menu ? <PlayerMenu live={null} onClose={() => { setMenu(false); poke(); }} /> : null}
    </div>
  );
}
