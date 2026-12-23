'use strict';
// Where WiseTV keeps its lists on the TV: IndexedDB, or just memory if the TV won't open it.
// Two stores: "kv" (playlists, channels, movies...) and "programs" (the TV guide, one entry per channel).
const log = require('./log');

const NAME = 'wisetv';
const STORES = ['kv', 'programs'];

function memory() {
  const maps = { kv: new Map(), programs: new Map() };
  const within = (s, a, b) => [...maps[s].keys()].filter((k) => k >= a && k < b).sort();
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  return {
    kind: 'memory',
    get: async (s, k) => copy(maps[s].get(k)),
    getMany: async (s, keys) => keys.map((k) => copy(maps[s].get(k))),
    put: async (s, entries) => { for (const [k, v] of entries) maps[s].set(k, copy(v)); },
    del: async (s, k) => { maps[s].delete(k); },
    delRange: async (s, a, b) => { for (const k of within(s, a, b)) maps[s].delete(k); },
    range: async (s, a, b) => within(s, a, b).map((k) => copy(maps[s].get(k))),
    /** Calls fn(values) with a few entries at a time; stops when it returns false. */
    scan: async (s, a, b, fn) => { for (const k of within(s, a, b)) if (fn([copy(maps[s].get(k))]) === false) return; },
  };
}

function indexed(db) {
  const tx = (s, mode, work) => new Promise((resolve, reject) => {
    const t = db.transaction(s, mode);
    let out;
    t.oncomplete = () => resolve(typeof out === 'function' ? out() : out);
    t.onabort = () => reject(t.error || new Error('Saving on the TV failed.'));
    t.onerror = () => reject(t.error || new Error('Saving on the TV failed.'));
    out = work(t.objectStore(s));
  });
  const range = (a, b) => IDBKeyRange.bound(a, b, false, true);
  return {
    kind: 'indexeddb',
    get: (s, k) => tx(s, 'readonly', (o) => { const r = o.get(k); return () => r.result; }),
    getMany: (s, keys) => tx(s, 'readonly', (o) => { const rs = keys.map((k) => o.get(k)); return () => rs.map((r) => r.result); }),
    put: (s, entries) => tx(s, 'readwrite', (o) => { for (const [k, v] of entries) o.put(v, k); }),
    del: (s, k) => tx(s, 'readwrite', (o) => { o.delete(k); }),
    delRange: (s, a, b) => tx(s, 'readwrite', (o) => { o.delete(range(a, b)); }),
    range: (s, a, b) => tx(s, 'readonly', (o) => { const r = o.getAll(range(a, b)); return () => r.result; }),
    scan: async (s, a, b, fn) => {
      let from = a;
      let open = false;
      for (;;) {
        const r = open ? IDBKeyRange.bound(from, b, true, true) : range(from, b);
        const [keys, values] = await tx(s, 'readonly', (o) => { const k = o.getAllKeys(r, 60); const v = o.getAll(r, 60); return () => [k.result, v.result]; });
        if (!keys.length || fn(values) === false) return;
        from = keys[keys.length - 1];
        open = true;
      }
    },
  };
}

function open() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(memory());
  return new Promise((resolve) => {
    let done = false;
    const give = (d) => { if (!done) { done = true; resolve(d); } };
    const fail = (why) => { if (done) return; log.i(`storage: IndexedDB failed (${why}); nothing will be remembered`); give(memory()); };
    setTimeout(() => fail('no answer'), 8000);
    try {
      const r = indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => give(indexed(r.result));
      r.onerror = () => fail(r.error && r.error.name);
      r.onblocked = () => fail('blocked');
    } catch (e) { fail(e.name); }
  });
}

module.exports = { open, memory };
