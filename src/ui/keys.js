// The remote. Every press gets a name ("Up", "Ok", "Back"...) and goes to, in this order: the dialog, panel or
// screen that asked for keys last, the list that has the highlight, and else moves the highlight between buttons.
//
// Smart Remotes have few buttons, so holding OK stands for "Options" wherever something has them.
import { useEffect, useRef } from 'preact/hooks';

const NAMES = {
  13: 'Ok', 37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down', 10009: 'Back', 27: 'Back', 10182: 'Exit', 427: 'ChannelUp', 428: 'ChannelDown', 33: 'ChannelUp', 34: 'ChannelDown',
  10252: 'PlayPause', 415: 'Play', 19: 'Pause', 413: 'Stop', 412: 'Rewind', 417: 'Forward', 10232: 'Previous', 10233: 'Next', 10073: 'ChannelList', 10190: 'LastChannel',
  457: 'Options', 406: 'Options', 405: 'Favorite', 458: 'Guide',
};
const HOLD_MS = 550;

const stack = [];
let onBack = () => {};
let onExit = () => {};

/** Takes keys while `active`: `fn(key, repeat)` returns true when it used the key. `hold`: holding OK gives "Options" (else OK acts at once). */
export function useKeys(fn, active = true, hold = false) {
  const ref = useRef();
  ref.current = fn;
  useEffect(() => {
    if (!active) return undefined;
    const entry = { fn: (k, r) => ref.current(k, r), hold };
    stack.push(entry);
    return () => { stack.splice(stack.indexOf(entry), 1); };
  }, [active, hold]);
}
/** The same for one element, while it has the highlight. */
export function useElementKeys(ref, fn, hold = false) { useEffect(() => { if (ref.current) ref.current.__keys = { fn, hold }; }); }

const layer = () => { const all = document.querySelectorAll('.dialog-layer'); return all[all.length - 1] || document.getElementById('app'); };
const shown = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
const buttons = () => [...layer().querySelectorAll('[data-nav]:not([disabled])')];
/** What has the highlight, if it's on the topmost layer. */
export function focused() { const a = document.activeElement; return a && a !== document.body && a.closest('[data-nav]') && layer().contains(a) ? a : null; }

function focusOn(el) { el.focus(); if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
/**
 * When nothing has the highlight (a screen just opened, or a button went away): what should. The menu only when a
 * key is pressed and there's nothing else, or it would keep the highlight from a screen that's still loading.
 */
export function ensureFocus(pressed = false) {
  if (focused() || typing() || document.querySelector('.player:not(.with-dialog)')) return;
  const all = buttons();
  const el = all.find((x) => x.hasAttribute('data-autofocus')) || all.find((x) => !x.closest('.rail')) || (pressed === true ? all[0] : null);
  if (el) focusOn(el);
}

function move(dir) {
  const cur = focused();
  if (!cur) { ensureFocus(true); return; }
  const a = cur.getBoundingClientRect();
  const upDown = dir === 'Up' || dir === 'Down';
  const inMenu = !!cur.closest('.rail');
  let best = null;
  let bestScore = Infinity;
  for (const el of buttons()) {
    if (el === cur || el.contains(cur)) continue;
    // The menu on the left is reached with Left only, and left with Right.
    if (upDown && !!el.closest('.rail') !== inMenu) continue;
    const b = el.getBoundingClientRect();
    if (b.width <= 0) continue;
    if (!shown(b) && !el.closest('.scroller')) continue;
    const gap = dir === 'Right' ? b.left - a.right : dir === 'Left' ? a.left - b.right : dir === 'Down' ? b.top - a.bottom : a.top - b.bottom;
    if (gap < -4) continue;
    // How far to the side: nothing when they overlap, so a wide list is "straight ahead" of every button beside it.
    const side = upDown ? Math.max(0, a.left - b.right, b.left - a.right) : Math.max(0, a.top - b.bottom, b.top - a.bottom);
    const middle = upDown ? Math.abs(b.left + b.width / 2 - a.left - a.width / 2) : Math.abs(b.top + b.height / 2 - a.top - a.height / 2);
    const score = Math.max(0, gap) + side * 3 + middle * 0.05;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) focusOn(best);
}

export const typing = () => { const a = document.activeElement; return !!a && a.tagName === 'INPUT'; };

const zone = () => { const f = focused(); return f && f.__keys ? f.__keys : null; };
function dispatch(key, repeat) {
  const z = zone();
  // A dialog's or panel's own handler comes before a list on it only for what the list doesn't use.
  if (z && z.fn(key, repeat)) return;
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].fn(key, repeat)) return;
  if (key === 'Back') onBack();
  else if (key === 'Exit') onExit();
  else if (key === 'Ok') { const f = focused(); if (f) f.click(); } else if (['Up', 'Down', 'Left', 'Right'].includes(key)) move(key);
}
const wantsHold = () => { const z = zone(); return !!(z && z.hold) || (!z && stack.length > 0 && stack[stack.length - 1].hold); };

let holding = null;
export function installKeys({ back, exit }) {
  onBack = back;
  onExit = exit;
  window.addEventListener('keydown', (e) => {
    const code = e.keyCode;
    if (typing()) {
      // The TV's keyboard is up: it has the keys. Done (65376) and Cancel (65385) give the highlight back to the field.
      if ([13, 10009, 27, 65376, 65385].includes(code)) { e.preventDefault(); const f = document.activeElement.closest('[data-nav]'); document.activeElement.blur(); if (f) f.focus(); }
      return;
    }
    const digit = (code >= 48 && code <= 57) ? code - 48 : (code >= 96 && code <= 105) ? code - 96 : null;
    const key = digit !== null ? `Digit${digit}` : NAMES[code] || (code === 8 ? 'Back' : null);
    if (!key) return;
    e.preventDefault();
    // Pressed before the highlight had found its place on a new screen: give it one now, so the press counts.
    ensureFocus(true);
    if (key !== 'Ok') { dispatch(key, e.repeat); return; }
    if (e.repeat || holding) return;
    if (!wantsHold()) { holding = { done: true }; dispatch('Ok', false); return; }
    holding = { done: false, timer: setTimeout(() => { if (holding) { holding.done = true; dispatch('Options', false); } }, HOLD_MS) };
  });
  window.addEventListener('keyup', (e) => {
    if (e.keyCode !== 13 || !holding) return;
    const h = holding;
    holding = null;
    clearTimeout(h.timer);
    if (!h.done) dispatch('Ok', false);
  });
  // (A key let go while the TV showed something else never says so.)
  window.addEventListener('blur', () => { if (holding) { clearTimeout(holding.timer); holding = null; } });
  setInterval(() => ensureFocus(), 250);
}
