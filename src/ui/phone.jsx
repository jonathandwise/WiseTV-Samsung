// The two screens that work together with a phone or computer: adding a playlist, and backup and restore.
import { useEffect, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import phone from '../engine/phone';
import backup from '../engine/backup';
import { nav, setActivePlaylist, setState, useStore } from './store';
import { useKeys } from './keys';
import { Btn, Dialog, DialogTitle, MenuRow, Spinner } from './components';

/** Keeps the page open while the screen is. `make`: () -> pages (see engine/phone.js). */
function usePhonePage(make, deps) {
  const [address, setAddress] = useState(undefined); // undefined: starting, null: not on this TV
  useEffect(() => {
    let alive = true;
    setAddress(undefined);
    phone.open(make()).then((a) => { if (alive) setAddress(a); });
    return () => { alive = false; phone.close(); };
  }, deps);
  return address;
}
function QrCode({ text }) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return <svg class="qr" viewBox={`-3 -3 ${n + 6} ${n + 6}`} shape-rendering="crispEdges"><rect x="-3" y="-3" width={n + 6} height={n + 6} fill="#fff" /><path d={d} fill="#000" /></svg>;
}
function Address({ address, children }) {
  if (address === undefined) return <div class="mt24"><Spinner text="Getting an address for your phone…" /></div>;
  if (!address) return <div class="warn mt24">Phones can't reach this TV right now. Check that the TV is connected to your network.</div>;
  return (
    <div class="row mt24 phone-box">
      <QrCode text={address} />
      <div class="grow">
        <div class="muted">On a phone or computer on the same Wi-Fi or network, scan the code or open</div>
        <div class="link-url mt8">{address.replace('http://', '')}</div>
        {children}
      </div>
    </div>
  );
}

export function PhoneAdd({ onAdd }) {
  const add = useRef(onAdd);
  add.current = onAdd;
  const address = usePhonePage(() => phone.addPages({ onAdd: (f) => add.current(f) }), []);
  return (
    <Address address={address}>
      <div class="muted mt24">Type your playlist there. The TV goes on by itself.</div>
      <div class="muted mt8">No phone? Choose Xtream Codes or M3U link above to type with the remote.</div>
    </Address>
  );
}

export function BackupScreen() {
  const [pin, setPin] = useState(phone.newPin);
  const [locked, setLocked] = useState(false);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const sync = useStore((s) => s.sync);
  const restore = async (typed) => {
    setBusy(true);
    try {
      const r = await backup.restore(typed);
      setState({ favoriteChanges: {} });
      setResult(r);
    } catch (e) { setResult({ ok: false, summary: "The backup couldn't be restored.", notes: [e.message], watch: null }); } finally { setBusy(false); }
  };
  const address = usePhonePage(() => phone.backupPages({ backup, pin, onLockedOut: () => setLocked(true), onSaved: () => setNote('Backup saved on your phone or computer.'), onRestore: restore }), [pin]);
  const newPin = () => { setLocked(false); setPin(phone.newPin()); };
  useKeys((k) => k === 'Back' && busy); // (not in the middle of it)
  const done = async () => {
    const { watch } = result;
    setResult(null);
    if (watch) { await setActivePlaylist(watch); nav.resetTo({ name: 'main', section: 'guide' }); }
  };
  return (
    <div class="page">
      <div class="page-title">Back up and restore</div>
      <div class="muted mt8">Save your playlists, favorites, hidden groups and settings in a file on a phone or computer, or put them back.<br />A file from WiseTV on Fire TV, Windows or a phone works here too.</div>
      {busy ? <div class="mt24"><Spinner text={sync.status || 'Restoring…'} /></div> : (
        <Address address={address}>
          {locked ? <div class="warn mt24">Too many wrong PINs. Choose New PIN, then open the page again.</div> : <><div class="muted mt24">and enter this PIN:</div><div class="link-code">{`${pin.slice(0, 3)} ${pin.slice(3)}`}</div></>}
          {note ? <div class="good mt8">{note}</div> : null}
        </Address>
      )}
      <div class="row buttons mt24">{!busy ? <><Btn primary autoFocus onClick={() => nav.pop()}>Done</Btn><Btn onClick={newPin}>New PIN</Btn></> : null}</div>
      {result ? (
        <Dialog onDismiss={done}>
          <DialogTitle title={result.summary} />
          {result.notes.map((n, i) => <div key={i} class={result.ok ? 'dim' : 'warn'}>{n}</div>)}
          <MenuRow text={result.watch ? 'Start watching' : 'OK'} autoFocus onClick={done} />
        </Dialog>
      ) : null}
    </div>
  );
}
