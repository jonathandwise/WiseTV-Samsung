// Dialogs any screen can open: program options, catch-up, updates, leaving WiseTV.
import { call, days, Fmt, useQuery } from './lib';
import { catchUpAvailable, isFavorite, playCatchUp, setState, showToast, toggleFavorite, tune } from './store';
import { archiveText, openReorder } from './guide';
import { Dialog, DialogTitle, List, MenuRow, Spinner } from './components';

export function ProgramDialog({ menu, onDismiss }) {
  const { channel: ch, program: p } = menu;
  const now = Date.now();
  const airing = !p || (p.start <= now && p.stop > now);
  const finished = p && p.stop <= now;
  const then = (fn) => () => { onDismiss(); fn(); };
  const actions = [];
  if (airing) actions.push(['Watch now', null, () => tune(ch, true)]);
  if (catchUpAvailable(ch, p, now)) actions.push([finished ? 'Watch (catch-up)' : 'Watch from the start', finished ? "from your provider's archive" : 'catch-up', () => playCatchUp(ch, p)]);
  if (ch.archiveDays > 0) actions.push(['Catch-up', `${archiveText(ch)} on this channel`, () => setState({ catchUp: { channel: ch } })]);
  actions.push([isFavorite(ch) ? 'Remove from favorites' : 'Add to favorites', 'or press Play/Pause in the guide', () => toggleFavorite(ch)]);
  if (isFavorite(ch)) actions.push(['Move in favorites', 'change the order', () => openReorder(ch)]);
  actions.push(['Hide this channel', null, async () => { await call('channels.setHidden', ch.id, true); showToast(`${ch.name} is hidden. Unhide it in Settings › Hidden channels.`, 6000); }]);
  const sub = p ? [p.episode, p.subtitle, p.category].filter(Boolean).join(' · ') : '';
  return (
    <Dialog onDismiss={onDismiss}>
      <DialogTitle title={p ? p.title : ch.name} subtitle={[`${ch.number}  ${ch.name}`, p ? `${Fmt.day(p.start)}  ${Fmt.range(p.start, p.stop)}` : null].filter(Boolean).join('   ·   ')} />
      {sub ? <div class="accent">{sub}</div> : null}
      {p && p.description ? <div class="dim clamp4 mb8">{p.description}</div> : null}
      {actions.map(([text, detail, fn], i) => <MenuRow key={text} text={text} detail={detail} autoFocus={i === 0} onClick={then(fn)} />)}
      <MenuRow text="Close" onClick={onDismiss} />
    </Dialog>
  );
}

/** Past programs of a channel that can be watched again (catch-up), newest first, by day. */
export function CatchUpDialog({ channel: ch, onDismiss }) {
  const q = useQuery(() => call('catchup.programs', ch.id), [ch.id]);
  const items = [];
  let lastDay = null;
  for (const p of q.data || []) {
    const day = Fmt.day(p.start);
    if (day !== lastDay) { items.push({ header: day }); lastDay = day; }
    items.push(p);
  }
  const play = (p) => { onDismiss(); playCatchUp(ch, p); };
  return (
    <Dialog onDismiss={onDismiss} wide>
      <DialogTitle title={`Catch-up · ${ch.name}`} subtitle={`Past programs your provider keeps (${days(ch.archiveDays)}). OK plays from the start.`} />
      {items.length ? (
        <div class="catchup-list">
          <List row={72} items={items} autoFocus onOk={play} render={(p) => (
            <div class="line-item"><span class="time-col">{Fmt.time(p.start)}</span><span class="grow ell">{p.title}</span><span class="muted">{p.stop > Date.now() ? 'on now' : Fmt.duration(p.stop - p.start)}</span></div>
          )} />
        </div>
      ) : (
        <>
          {q.error ? <div class="warn">{q.error}</div> : q.data ? <div class="dim">Your provider has no past programs for this channel right now.</div> : <Spinner text="Asking your provider…" />}
          <MenuRow text="Close" autoFocus onClick={onDismiss} />
        </>
      )}
    </Dialog>
  );
}

export function ExitDialog() {
  const stay = () => setState({ exiting: false });
  return (
    <Dialog onDismiss={stay}>
      <DialogTitle title="Leave WiseTV?" />
      <MenuRow text="Stay" autoFocus onClick={stay} />
      <MenuRow text="Leave" onClick={() => { call('player.stop'); window.__wtExit(); }} />
    </Dialog>
  );
}

/** "A new version is available": downloads it and starts it. */
export function UpdateDialog({ u }) {
  const v = u.latest ? u.latest.version : '';
  const later = () => setState({ updateDismissed: v || 'error' });
  const notes = u.latest ? u.latest.notes.split(/\r?\n/).filter((l) => /^[-*]\s/.test(l.trim())).slice(0, 8) : [];
  if (u.status === 'error') {
    return <Dialog onDismiss={later}><DialogTitle title="Update problem" subtitle={u.error} />{u.latest ? <MenuRow text="Try again" onClick={() => call('update.install')} /> : null}<MenuRow text="OK" autoFocus onClick={later} /></Dialog>;
  }
  if (u.reinstall) {
    return (
      <Dialog onDismiss={later}>
        <DialogTitle title={`WiseTV ${v} needs to be installed again`} subtitle="This update changes a part that WiseTV can't replace by itself. Install the new WiseTV from your computer, the same way as the first time. Your playlists and favorites stay." />
        <MenuRow text="OK" autoFocus onClick={later} />
      </Dialog>
    );
  }
  return (
    <Dialog onDismiss={u.status === 'downloading' ? () => {} : later}>
      <DialogTitle title={`WiseTV ${v} is available`} />
      {notes.length ? <div class="dim small">{notes.map((l, i) => <div key={i} class="mt8">{l.replace(/^\s*[-*]\s*/, '• ')}</div>)}</div> : null}
      <div class="mt8" />
      {u.status === 'downloading' ? <Spinner text="Updating… WiseTV starts again by itself." /> : (
        <>
          <MenuRow text="Update now" detail="takes a few seconds" autoFocus onClick={() => call('update.install')} />
          <MenuRow text="Later" onClick={later} />
        </>
      )}
    </Dialog>
  );
}
