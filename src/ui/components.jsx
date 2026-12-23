// Small building blocks shared by every screen.
import { useEffect, useRef, useState } from 'preact/hooks';
import { ensureFocus, useElementKeys, useKeys } from './keys';
import { u } from './lib';

const auto = (on) => (on ? { 'data-autofocus': '' } : {});

export function Btn({ children, onClick, primary, selected, disabled, autoFocus, small, className = '' }) {
  return <button data-nav {...auto(autoFocus)} tabIndex={-1} disabled={disabled} class={`btn ${primary ? 'primary' : ''} ${selected ? 'selected' : ''} ${small ? 'small' : ''} ${className}`} onClick={onClick}>{children}</button>;
}

/** A choice in a dialog or menu: label on the left, optional detail on the right. */
export function MenuRow({ text, detail, onClick, autoFocus, danger, selected }) {
  return (
    <button data-nav {...auto(autoFocus)} tabIndex={-1} class={`menu-row ${danger ? 'danger' : ''} ${selected ? 'selected' : ''}`} onClick={onClick}>
      <span class="grow ell">{text}</span>
      {detail ? <span class="mr-detail">{detail}</span> : null}
    </button>
  );
}

const places = {}; // where the highlight was in each list with an `id`, for coming back to it
export const forgetPlace = (id) => { delete places[id]; };

/**
 * A list (or with `cols`, a grid) of any length: only what's on screen is drawn, and the highlight is a position,
 * not a page element, so 10,000 rows are as quick as ten. `items` that have a `header` are headings.
 * `render(item, focused, index)`. `onKey(key)` gets keys first; true when it used one. At its edges, the arrows go on to the buttons around it.
 */
export function List({ items, row, cols = 1, render, onOk, onOptions, onFavorite, onLeft, onMove, onKey, id, initial = 0, autoFocus, className = '', keyOf }) {
  const box = useRef(null);
  const [size, setSize] = useState({ h: 0, rowPx: 1 });
  const usable = (i) => i >= 0 && i < items.length && !(items[i] && items[i].header);
  const nearest = (i) => { for (let d = 0; d < items.length; d++) { if (usable(i + d)) return i + d; if (usable(i - d)) return i - d; } return 0; };
  const [at, setAt] = useState(() => nearest(Math.min(items.length - 1, Math.max(0, id && places[id] !== undefined ? places[id] : initial))));
  const [top, setTop] = useState(null); // first row shown
  const [has, setHas] = useState(false);
  const sel = usable(at) ? at : nearest(Math.min(at, items.length - 1));
  if (id) places[id] = sel;

  useEffect(() => {
    const el = box.current;
    const h = el.clientHeight;
    setSize({ h, rowPx: (row * window.innerWidth) / 1920 });
  }, [items.length > 0]);
  useEffect(() => { if (onMove && items.length) onMove(sel); }, [sel, items]);

  const rows = Math.ceil(items.length / cols);
  const fit = Math.max(1, Math.floor(size.h / size.rowPx));
  const r = Math.floor(sel / cols);
  let first = top === null ? Math.max(0, r - Math.floor(fit / 2)) : top;
  // (A heading right above the first row is shown with it.)
  const upper = cols === 1 && r > 0 && items[r - 1] && items[r - 1].header ? r - 1 : r;
  if (upper < first) first = upper;
  if (r >= first + fit) first = r - fit + 1;
  first = Math.max(0, Math.min(first, rows - fit));
  useEffect(() => { if (size.h) setTop(first); }, [first, size.h]);

  const go = (to, dir) => {
    let i = to;
    while (i >= 0 && i < items.length && !usable(i)) i += dir;
    if (!usable(i)) return false;
    setAt(i);
    return true;
  };
  useElementKeys(box, (key) => {
    if (onKey && onKey(key)) return true;
    switch (key) {
      case 'Up': return go(sel - cols, -1);
      case 'Down': if (go(sel + cols, 1)) return true; return cols > 1 && Math.floor(sel / cols) < rows - 1 ? go(items.length - 1, -1) : false;
      case 'Left': if (cols > 1 && sel % cols > 0) { setAt(sel - 1); return true; } if (onLeft) { onLeft(); return true; } return false;
      case 'Right': if (cols > 1 && sel % cols < cols - 1 && sel + 1 < items.length) { setAt(sel + 1); return true; } return false;
      case 'ChannelUp': case 'Rewind': go(Math.max(0, sel - fit * cols), 1); return true;
      case 'ChannelDown': case 'Forward': go(Math.min(items.length - 1, sel + fit * cols), -1); return true;
      case 'Ok': if (items.length) onOk(items[sel], sel); return true;
      case 'Options': if (onOptions && items.length) { onOptions(items[sel], sel); return true; } return false;
      case 'Favorite': case 'PlayPause': case 'Play': if (onFavorite && items.length) { onFavorite(items[sel], sel); return true; } return false;
      default: return false;
    }
  }, !!onOptions);

  const from = Math.max(0, first - 1) * cols;
  const to = Math.min(items.length, (first + fit + 2) * cols);
  const width = 100 / cols;
  return (
    <div ref={box} data-nav {...auto(autoFocus)} tabIndex={-1} class={`vlist ${className}`} onFocus={() => setHas(true)} onBlur={() => setHas(false)}>
      {size.h ? (
        <div class="vlist-in" style={{ transform: `translateY(${-first * size.rowPx}px)` }}>
          {items.slice(from, to).map((it, k) => {
            const i = from + k;
            return (
              <div key={keyOf ? keyOf(it, i) : i} class={`vitem ${it.header ? 'head' : ''} ${i === sel ? (has ? 'focus' : 'sel') : ''}`}
                style={{ top: u(Math.floor(i / cols) * row), height: u(row), left: `${(i % cols) * width}%`, width: `${width}%` }}>
                {it.header ? <div class="section-header">{it.header}</div> : render(it, i === sel && has, i)}
              </div>
            );
          })}
        </div>
      ) : null}
      {rows > fit && size.h ? <div class="bar"><div style={{ height: `${Math.max(4, (fit / rows) * 100)}%`, top: `${(first / rows) * 100}%` }} /></div> : null}
    </div>
  );
}

export function Dialog({ onDismiss, children, wide }) {
  useKeys((k) => { if (k === 'Back') { onDismiss(); return true; } return k !== 'Up' && k !== 'Down' && k !== 'Left' && k !== 'Right' && k !== 'Ok' && k !== 'Exit'; });
  const before = useRef(document.activeElement);
  useEffect(() => { setTimeout(ensureFocus, 0); }, []);
  useEffect(() => () => { const el = before.current; setTimeout(() => { if (el && document.contains(el) && document.activeElement === document.body) el.focus(); }, 0); }, []);
  return <div class="dialog-layer"><div class={`dialog scroller ${wide ? 'wide' : ''}`}>{children}</div></div>;
}
export const DialogTitle = ({ title, subtitle }) => <div class="dialog-title"><div class="t clamp2">{title}</div>{subtitle ? <div class="s">{subtitle}</div> : null}</div>;

export function CenterMessage({ title, subtitle, children }) {
  return <div class="center-message"><div class="t">{title}</div>{subtitle ? <div class="s">{subtitle}</div> : null}{children ? <div class="mt24">{children}</div> : null}</div>;
}
export const ProgressLine = ({ value, className = '', width }) => (
  <div class={`progress ${className}`} style={width ? { width: u(width) } : null}><div style={{ width: `${Math.max(0, Math.min(1, value || 0)) * 100}%` }} /></div>
);

/** A field for typing. OK opens the TV's keyboard (moving past a field shouldn't). */
export function TextInput({ label, value, onInput, hint, secret, autoFocus, onDone, placeholder }) {
  const field = useRef(null);
  const input = useRef(null);
  const [editing, setEditing] = useState(false);
  const edit = () => { setEditing(true); };
  useEffect(() => { if (editing && input.current) { input.current.focus(); const n = input.current.value.length; try { input.current.setSelectionRange(n, n); } catch (_) { /* fine */ } } }, [editing]);
  const done = () => { setEditing(false); if (onDone) onDone(); };
  return (
    <div class="text-input">
      <div class="label">{label}</div>
      <div ref={field} data-nav {...auto(autoFocus)} tabIndex={-1} class={`field ${editing ? 'editing' : ''}`} onClick={edit}>
        {editing ? <input ref={input} type="text" value={value} spellcheck={false} autocomplete="off" autocapitalize="off" onInput={(e) => onInput(e.currentTarget.value)} onBlur={done} />
          : <span class={`ell ${value ? '' : 'muted'}`}>{value ? (secret ? '•'.repeat(Math.min(24, value.length)) : value) : placeholder || 'Press OK to type'}</span>}
      </div>
      {hint ? <div class="hint">{hint}</div> : null}
    </div>
  );
}

export function Img({ src, fit = 'cover' }) {
  const [bad, setBad] = useState(null);
  return src && bad !== src ? <img src={src} alt="" style={{ objectFit: fit }} onError={() => setBad(src)} /> : null;
}
export const Spinner = ({ text = 'Loading…' }) => <div class="spinner"><span class="wheel" />{text}</div>;
export const Check = ({ on }) => <span class={`check ${on ? 'on' : ''}`}>{on ? <Icon name="check" size={26} /> : null}</span>;

/** Icons: simple strokes, in the color of the text. */
export function Icon({ name, size = 36 }) {
  const p = { width: u(size), height: u(size), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: { width: u(size), height: u(size) } };
  switch (name) {
    case 'guide': return <svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M9 10v9" /></svg>;
    case 'movies': return <svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M10 9l5 3-5 3z" fill="currentColor" /></svg>;
    case 'series': return <svg {...p}><rect x="4" y="7" width="16" height="12" rx="2" /><path d="M8 3l4 4 4-4" /></svg>;
    case 'search': return <svg {...p}><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></svg>;
    case 'settings': return <svg {...p}><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /></svg>;
    case 'play': return <svg {...p}><path d="M7 4l13 8-13 8z" fill="currentColor" /></svg>;
    case 'pause': return <svg {...p}><path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor" stroke="none" /></svg>;
    case 'check': return <svg {...p} stroke-width="3"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
    case 'back': return <svg {...p}><path d="M2.5 4.5v5h5" /><path d="M4.2 14.5a8.5 8.5 0 1 0 2-8.7L2.5 9.5" /></svg>;
    case 'down': return <svg {...p}><path d="M6 9l6 6 6-6" /></svg>;
    default: return null;
  }
}
