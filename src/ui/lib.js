// Shared plumbing for the screens: calls to the engine, live queries, sizes, formatting.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import api from '../engine/api';

export const call = api.call;
export const on = api.on;

/** Sizes are written for a 1920x1080 screen. `u` for styles, `px` for real pixels. */
export const u = (n) => `${n / 10}rem`;
export const px = (n) => (n * window.innerWidth) / 1920;

/** Runs an async loader, re-running it when deps change or when any of `tables` change. */
export function useQuery(loader, deps, tables = []) {
  const [state, setState] = useState({ data: undefined, error: null, loading: true });
  const seq = useRef(0);
  const run = useCallback(() => {
    const my = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    Promise.resolve().then(loader).then(
      (data) => { if (my === seq.current) setState({ data, error: null, loading: false }); },
      (e) => { if (my === seq.current) setState((s) => ({ data: s.data, error: e.message || 'Something went wrong', loading: false })); },
    );
  }, deps);
  useEffect(() => { run(); return () => { seq.current++; }; }, [run]);
  useEffect(() => {
    if (!tables.length) return undefined;
    let t = null;
    const off = on('changed', (changed) => {
      if (!changed.some((x) => tables.includes(x))) return;
      clearTimeout(t);
      t = setTimeout(run, 200);
    });
    return () => { clearTimeout(t); off(); };
  }, [run, tables.join(',')]);
  return { ...state, reload: run };
}

export function useEvent(name, fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => on(name, (p) => ref.current(p)), [name]);
}

/** Current time, ticking every `ms`. */
export function useNow(ms = 30000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

// ------------------------------------------------------------------ formatting (American English throughout)

const fmt = (o) => new Intl.DateTimeFormat('en-US', o);
const t12 = fmt({ hour: 'numeric', minute: '2-digit' });
const dayFmt = fmt({ weekday: 'short', month: 'short', day: 'numeric' });
const shortDayFmt = fmt({ weekday: 'short', day: 'numeric' });
const dateFmt = fmt({ month: 'short', day: 'numeric', year: 'numeric' });
const dayNumber = (ms) => { const d = new Date(ms); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
const two = (n) => String(n).padStart(2, '0');

export const Fmt = {
  time: (ms) => t12.format(new Date(ms)),
  range: (a, b) => `${t12.format(new Date(a))} – ${t12.format(new Date(b))}`,
  date: (ms) => dateFmt.format(new Date(ms)),
  day(ms) { const d = dayNumber(ms) - dayNumber(Date.now()); return d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : d === -1 ? 'Yesterday' : dayFmt.format(new Date(ms)); },
  shortDay: (ms) => (dayNumber(ms) === dayNumber(Date.now()) ? 'Today' : shortDayFmt.format(new Date(ms))),
  duration(ms) { const n = Math.max(0, Math.floor(ms / 60000)); return n >= 60 ? `${Math.floor(n / 60)}h ${two(n % 60)}m` : `${n} min`; },
  clock(ms) { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); return `${h ? `${h}:${two(Math.floor((s % 3600) / 60))}` : Math.floor(s / 60)}:${two(s % 60)}`; },
};

export const MIN = 60000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const floor30 = (t) => t - (t % (30 * MIN));
export const ratingText = (r) => { const n = parseFloat(r); return n > 0 ? `★ ${n.toFixed(1)}` : null; };
export const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
