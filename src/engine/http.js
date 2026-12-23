'use strict';
// Web requests from the TV. The TV's web engine sets its own user agent on these; a playlist's own user agent
// is used for the video itself (playback.js).
const { Gunzip } = require('fflate');

class HttpError extends Error {
  constructor(status, msg) { super(msg || `HTTP ${status}`); this.status = status; }
}
const NO_ANSWER = 'The server did not answer in time.';
const UNREACHABLE = "couldn't connect. Check the address and the TV's internet connection.";

/** A request with an answer that's read whole. Resolves to { status, ok, text }. */
function request(url, { method = 'GET', headers = {}, body = null, totalMs = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.timeout = totalMs;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.onload = () => resolve({ status: x.status, ok: x.status >= 200 && x.status < 300, text: x.responseText });
    x.onerror = () => reject(new Error(UNREACHABLE));
    x.ontimeout = () => reject(new Error(NO_ANSWER));
    x.onabort = () => reject(new Error('The connection was interrupted.'));
    x.send(body);
  });
}

async function text(url, opts) {
  const r = await request(url, opts);
  if (!r.ok) throw new HttpError(r.status);
  return r.text;
}
const json = async (url, opts) => JSON.parse(await text(url, opts));

/** Just what the server answers with: hangs up as soon as the status is in. */
function status(url, { headers = {}, totalMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.timeout = totalMs;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.onreadystatechange = () => { if (x.readyState >= 2 && x.status) { const s = x.status; x.onreadystatechange = null; x.abort(); resolve(s); } };
    x.onerror = () => reject(new Error(UNREACHABLE));
    x.ontimeout = () => reject(new Error(NO_ANSWER));
    x.send();
  });
}

const within = (p, ms) => {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(NO_ANSWER)), ms); })])
    .then((v) => { clearTimeout(t); return v; }, (e) => { clearTimeout(t); throw e; });
};

/**
 * Reads a big text answer piece by piece: calls `await onText(text)` for each. Unpacks .gz files (known by their
 * first two bytes). Throws HttpError for a refusal, and an Error when the connection breaks part-way.
 */
async function read(url, onText, { connectMs = 30000, idleMs = 60000 } = {}) {
  let res;
  try { res = await within(fetch(url), connectMs); } catch (e) { throw e.message === NO_ANSWER ? e : new Error(UNREACHABLE); }
  if (!res.ok) { if (res.body && res.body.cancel) res.body.cancel().catch(() => {}); throw new HttpError(res.status); }
  const dec = new TextDecoder('utf-8');
  let unzip = null;
  let out = [];
  let first = true;
  const feed = async (chunk) => {
    if (first && chunk.length) {
      first = false;
      if (chunk.length >= 2 && chunk[0] === 0x1f && chunk[1] === 0x8b) { unzip = new Gunzip(); unzip.ondata = (part) => { if (part.length) out.push(part); }; }
    }
    if (unzip) unzip.push(chunk); else out.push(chunk);
    const parts = out;
    out = [];
    for (const p of parts) { const t = dec.decode(p, { stream: true }); if (t) await onText(t); }
  };
  if (!res.body || !res.body.getReader) {
    const all = new Uint8Array(await within(res.arrayBuffer(), 180000));
    for (let i = 0; i < all.length; i += 262144) await feed(all.subarray(i, i + 262144));
  } else {
    const reader = res.body.getReader();
    try {
      for (;;) {
        let r;
        try { r = await within(reader.read(), idleMs); } catch (e) { throw e.message === NO_ANSWER ? e : new Error('The connection was interrupted.'); }
        if (r.done) break;
        await feed(r.value);
      }
    } catch (e) { reader.cancel().catch(() => {}); throw e; }
  }
  const rest = dec.decode();
  if (rest) await onText(rest);
}

/** Gives the interface a moment when work has been going on for a while. Call often; it's cheap. */
let since = 0;
const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now());
async function breathe() {
  if (now() - since < 24) return;
  await new Promise((r) => setTimeout(r, 0));
  since = now();
}

/**
 * Reads a JSON list (or an object of objects) one entry at a time, so a provider's list of 50,000 movies never
 * sits in memory as one text. Calls onItem(object). Throws a SyntaxError when it isn't JSON.
 */
async function items(url, onItem, opts) {
  let buf = '';
  let pos = 0; // how far `buf` has been looked at
  let start = -1; // where the entry being read starts in `buf`
  let depth = 0;
  let inText = false;
  let word = '';
  let seen = false;
  let closed = false;
  await read(url, async (t) => {
    buf += t;
    for (; pos < buf.length; pos++) {
      const c = buf.charCodeAt(pos);
      if (inText) {
        if (c === 92) pos++; // a backslash: whatever follows is part of the text (it may be in the next piece)
        else if (c === 34) inText = false;
        continue;
      }
      if (c === 34) inText = true;
      else if (c === 123 || c === 91) {
        if (!seen) seen = true;
        if (depth === 1 && c === 123) start = pos;
        depth++;
      } else if (c === 125 || c === 93) {
        depth--;
        if (depth === 1 && c === 125 && start >= 0) {
          onItem(JSON.parse(buf.slice(start, pos + 1)));
          start = -1;
          await breathe();
        }
        if (depth === 0) closed = true;
      } else if (!seen && c > 32 && c !== 0xfeff) {
        word += buf[pos]; // an empty list is "null" or "false" to some providers
        if (!'null'.startsWith(word) && !'false'.startsWith(word)) throw new SyntaxError('not a list');
      }
    }
    const keep = start >= 0 ? start : buf.length;
    const over = pos - buf.length; // 1 when an escaped character is still to come
    buf = buf.slice(keep);
    pos = buf.length + over;
    if (start >= 0) start = 0;
  }, opts);
  if (word === 'null' || word === 'false') return;
  if (!seen || !closed) throw new SyntaxError('not a complete list');
}

module.exports = { request, text, json, status, read, items, breathe, HttpError };
