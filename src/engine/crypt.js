'use strict';
// The few pieces of cryptography WiseTV needs (locking the logins in a backup, checking a download): the TV's own
// (Web Crypto) where it has it, else the same in plain JavaScript. The plain ones are checked against Node's in
// test/crypt.test.js.
const subtle = () => (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) || null;

const utf8 = (s) => new TextEncoder().encode(s);
const text = (b) => new TextDecoder('utf-8').decode(b);
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => {
  if (typeof s !== 'string' || s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('not hex');
  return Uint8Array.from({ length: s.length / 2 }, (_, i) => parseInt(s.substr(i * 2, 2), 16));
};
const random = (n) => (typeof window !== 'undefined' && window.crypto ? window.crypto : require('crypto').webcrypto).getRandomValues(new Uint8Array(n));

// ------------------------------------------------------------------ SHA-256

const K = new Uint32Array(64);
const H0 = new Uint32Array(8);
(() => {
  let n = 0;
  for (let c = 2; n < 64; c++) {
    let prime = true;
    for (let f = 2; f * f <= c; f++) if (c % f === 0) { prime = false; break; }
    if (!prime) continue;
    if (n < 8) H0[n] = (Math.pow(c, 1 / 2) % 1) * 4294967296;
    K[n++] = (Math.pow(c, 1 / 3) % 1) * 4294967296;
  }
})();

const W = new Uint32Array(64);
/** One 64-byte block: `h` (8 words) is updated. `m` holds the block as 16 words from `at`. */
function block(h, m, at) {
  for (let i = 0; i < 16; i++) W[i] = m[at + i];
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15];
    const b = W[i - 2];
    W[i] = (W[i - 16] + W[i - 7] + ((a >>> 7 | a << 25) ^ (a >>> 18 | a << 14) ^ a >>> 3) + ((b >>> 17 | b << 15) ^ (b >>> 19 | b << 13) ^ b >>> 10)) | 0;
  }
  let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], x = h[7];
  for (let i = 0; i < 64; i++) {
    const t1 = (x + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + W[i]) | 0;
    const t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0;
    x = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += x;
}
/** `data` with SHA-256's padding, as words. `before`: bytes already hashed ahead of it. */
function padded(data, before = 0) {
  const words = new Uint32Array(((data.length + 9 + 63) >> 6) << 4);
  for (let i = 0; i < data.length; i++) words[i >> 2] |= data[i] << (24 - (i % 4) * 8);
  words[data.length >> 2] |= 0x80 << (24 - (data.length % 4) * 8);
  const bits = (data.length + before) * 8;
  words[words.length - 2] = Math.floor(bits / 4294967296);
  words[words.length - 1] = bits;
  return words;
}
const bytes = (words) => { const out = new Uint8Array(words.length * 4); words.forEach((w, i) => { out[i * 4] = w >>> 24; out[i * 4 + 1] = w >>> 16; out[i * 4 + 2] = w >>> 8; out[i * 4 + 3] = w; }); return out; };
function sha256Plain(data) {
  const h = H0.slice();
  const m = padded(data);
  for (let i = 0; i < m.length; i += 16) block(h, m, i);
  return bytes(h);
}

async function pbkdf2Plain(password, salt, iterations) {
  const k = new Uint8Array(64);
  k.set(password.length > 64 ? sha256Plain(password) : password);
  // The hash after the key's own block, worked out once: that halves the work.
  const inner = H0.slice();
  const outer = H0.slice();
  block(inner, padded(k.map((x) => x ^ 0x36)), 0);
  block(outer, padded(k.map((x) => x ^ 0x5c)), 0);
  const h = new Uint32Array(8);
  const mac = (words) => {
    h.set(inner);
    for (let i = 0; i < words.length; i += 16) block(h, words, i);
    last.set(h);
    h.set(outer);
    block(h, last, 0);
  };
  const last = new Uint32Array(16);
  last[8] = 0x80000000;
  last[15] = 96 * 8;
  const first = new Uint8Array(salt.length + 4);
  first.set(salt);
  first[salt.length + 3] = 1;
  mac(padded(first, 64));
  const out = h.slice();
  const next = last.slice();
  for (let n = 1; n < iterations; n++) {
    next.set(h);
    mac(next);
    for (let i = 0; i < 8; i++) out[i] ^= h[i];
    if (n % 2000 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  return bytes(out);
}

// ------------------------------------------------------------------ AES-256-GCM

const SBOX = new Uint8Array(256);
(() => {
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0)) & 255;
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ (q << 1 | q >> 7) ^ (q << 2 | q >> 6) ^ (q << 3 | q >> 5) ^ (q << 4 | q >> 4);
    SBOX[p] = (x ^ 0x63) & 255;
  } while (p !== 1);
  SBOX[0] = 0x63;
})();
function expand(key) {
  const w = new Uint8Array(240);
  w.set(key);
  let rcon = 1;
  for (let i = 32; i < 240; i += 4) {
    let t = [w[i - 4], w[i - 3], w[i - 2], w[i - 1]];
    if (i % 32 === 0) { t = [SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]]; rcon <<= 1; } else if (i % 32 === 16) t = t.map((x) => SBOX[x]);
    for (let j = 0; j < 4; j++) w[i + j] = w[i - 32 + j] ^ t[j];
  }
  return w;
}
const twice = (x) => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 255;
function aes(w, input) {
  let s = input.map((x, i) => x ^ w[i]);
  for (let r = 1; r <= 14; r++) {
    const t = new Uint8Array(16);
    for (let i = 0; i < 16; i++) t[i] = SBOX[s[(i + (i % 4) * 4) % 16]]; // bytes swapped and rows shifted
    if (r < 14) {
      for (let c = 0; c < 16; c += 4) {
        const [a, b, d, e] = [t[c], t[c + 1], t[c + 2], t[c + 3]];
        const all = a ^ b ^ d ^ e;
        t[c] = a ^ all ^ twice(a ^ b); t[c + 1] = b ^ all ^ twice(b ^ d); t[c + 2] = d ^ all ^ twice(d ^ e); t[c + 3] = e ^ all ^ twice(e ^ a);
      }
    }
    s = t.map((x, i) => x ^ w[r * 16 + i]);
  }
  return s;
}
function gcm(key, iv, data, opening) {
  const w = expand(key);
  const counter = new Uint8Array(16);
  counter.set(iv);
  const block0 = () => aes(w, counter);
  const words = (b, o = 0) => [0, 4, 8, 12].map((i) => (b[o + i] << 24 | b[o + i + 1] << 16 | b[o + i + 2] << 8 | b[o + i + 3]) >>> 0);
  const H = words(aes(w, new Uint8Array(16)));
  const times = (x) => {
    let v = H.slice();
    const z = [0, 0, 0, 0];
    for (let i = 0; i < 128; i++) {
      if (x[i >> 5] >>> (31 - (i % 32)) & 1) for (let j = 0; j < 4; j++) z[j] ^= v[j];
      const odd = v[3] & 1;
      v = [v[0] >>> 1, (v[1] >>> 1 | v[0] << 31) >>> 0, (v[2] >>> 1 | v[1] << 31) >>> 0, (v[3] >>> 1 | v[2] << 31) >>> 0];
      if (odd) v[0] = (v[0] ^ 0xe1000000) >>> 0;
    }
    return z.map((n) => n >>> 0);
  };
  counter[15] = 1;
  const mask = block0();
  const out = new Uint8Array(data.length);
  let y = [0, 0, 0, 0];
  for (let i = 0, n = 2; i < data.length; i += 16, n++) {
    counter[12] = n >>> 24; counter[13] = n >>> 16; counter[14] = n >>> 8; counter[15] = n;
    const k = block0();
    const c = new Uint8Array(16);
    for (let j = 0; j < 16 && i + j < data.length; j++) { out[i + j] = data[i + j] ^ k[j]; c[j] = opening ? data[i + j] : out[i + j]; }
    y = times(words(c).map((x, j) => (x ^ y[j]) >>> 0));
  }
  y = times([y[0], y[1], (y[2] ^ Math.floor(data.length / 536870912)) >>> 0, (y[3] ^ data.length << 3) >>> 0]);
  return { out, tag: bytes(Uint32Array.from(y)).map((x, i) => x ^ mask[i]) };
}

const plain = {
  sha256: async (data) => sha256Plain(data),
  pbkdf2: pbkdf2Plain,
  async encrypt(key, iv, data) { const { out, tag } = gcm(key, iv, data, false); const all = new Uint8Array(out.length + 16); all.set(out); all.set(tag, out.length); return all; },
  async decrypt(key, iv, all) {
    const body = all.subarray(0, all.length - 16);
    const { out, tag } = gcm(key, iv, body, true);
    let bad = all.length < 16 ? 1 : 0;
    for (let i = 0; i < 16; i++) bad |= tag[i] ^ all[body.length + i];
    if (bad) throw new Error('wrong key');
    return out;
  },
};

// ------------------------------------------------------------------ the TV's own, when it works

let works = null;
async function own() {
  if (works === null) {
    try { works = !!subtle() && hex(new Uint8Array(await subtle().digest('SHA-256', utf8('abc')))).startsWith('ba7816bf'); } catch (_) { works = false; }
  }
  return works;
}
const aesKey = (key, use) => subtle().importKey('raw', key, 'AES-GCM', false, [use]);

module.exports = {
  utf8, text, hex, unhex, random, plain,
  sha256: async (data) => (await own() ? new Uint8Array(await subtle().digest('SHA-256', data)) : plain.sha256(data)),
  async pbkdf2(password, salt, iterations) {
    if (!await own()) return plain.pbkdf2(password, salt, iterations);
    const k = await subtle().importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, k, 256));
  },
  async encrypt(key, iv, data) { return await own() ? new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, await aesKey(key, 'encrypt'), data)) : plain.encrypt(key, iv, data); },
  async decrypt(key, iv, data) { return await own() ? new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv }, await aesKey(key, 'decrypt'), data)) : plain.decrypt(key, iv, data); },
};
