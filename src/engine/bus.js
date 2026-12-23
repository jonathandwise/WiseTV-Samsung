'use strict';
// Events between the engine and the interface.
const map = new Map();
const on = (name, fn) => {
  if (!map.has(name)) map.set(name, new Set());
  map.get(name).add(fn);
  return () => map.get(name).delete(fn);
};
const emit = (name, payload) => { for (const fn of [...(map.get(name) || [])]) try { fn(payload); } catch (e) { console.error(e); } };
module.exports = { on, emit };
