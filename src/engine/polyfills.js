'use strict';
// What the code uses that a 2017-2020 Samsung TV's web engine (Chromium 47-69) doesn't have.
/* eslint-disable no-extend-native */
const def = (o, k, v) => { if (!o[k]) Object.defineProperty(o, k, { value: v, writable: true, configurable: true }); };
if (typeof window !== 'undefined' && !window.globalThis) window.globalThis = window;
def(Array.prototype, 'flat', function flat(depth) {
  const d = depth === undefined ? 1 : depth;
  return this.reduce((out, x) => { if (Array.isArray(x) && d > 0) out.push(...x.flat(d - 1)); else out.push(x); return out; }, []);
});
def(Array.prototype, 'flatMap', function flatMap(f, me) { return this.map(f, me).flat(); });
def(Object, 'fromEntries', (list) => { const o = {}; for (const [k, v] of list) o[k] = v; return o; });
def(String.prototype, 'matchAll', function matchAll(re) {
  const r = new RegExp(re.source, re.flags);
  const out = [];
  for (let m = r.exec(this); m; m = r.exec(this)) { out.push(m); if (m[0] === '') r.lastIndex++; }
  return out[Symbol.iterator]();
});
