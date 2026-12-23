'use strict';
// A pretend Samsung TV for the test: the remote, and an AVPlay as strict about its states as the real one. It really
// opens the stream (so the pretend provider's one-connection limit counts), but only pretends to play it.
const http = require('http');
const { URL } = require('url');
const env = process.env;

window.__wtTest = { updateUrl: `${env.MOCK}/update/latest`, plexTv: env.MOCK, ip: '127.0.0.1', presets: [{ id: 'free', name: 'Free test channels', url: `${env.MOCK}/free.m3u`, note: 'Three channels' }] };
const TV = { log: [], calls: [], rect: null, playing: () => state === 'PLAYING' && !buffering, url: () => url, state: () => state, refuseFormat: null, exited: false, screenSaver: null, length: 0 };
window.__tv = TV;

let state = 'NONE';
let url = null;
let req = null;
let l = {};
let time = 0;
let length = 0;
let timer = null;
let busy = false; // between a call and its answer nothing else may be called
let buffering = false;
let stale = null; // after a seek, a real TV tells the old position for a while
const now = () => (stale && Date.now() < stale.until ? stale.time : time);
const oops = (name, what) => { const e = new Error(what); e.name = name; TV.log.push(`${name}: ${what}`); return e; };
function need(what, ...states) {
  if (busy) throw oops('InvalidStateError', `${what} while waiting for an answer`);
  if (!states.includes(state)) throw oops('InvalidStateError', `${what} in ${state}`);
}
function hangUp() { clearInterval(timer); timer = null; busy = false; buffering = false; if (req) { req.abort(); req = null; } }
/** Opens the stream like a player would; ok() with the first data. */
function connect(ok, bad) {
  const go = (u, left) => {
    let answered = false;
    const at = new URL(u);
    const mine = http.get({ hostname: at.hostname, port: at.port, path: at.pathname + at.search }, (r) => {
      if (mine !== req) return;
      if (r.statusCode >= 300 && r.statusCode < 400 && left) { go(new URL(r.headers.location, u).href, left - 1); return; }
      if (r.statusCode >= 400) { bad('PLAYER_ERROR_CONNECTION_FAILED'); return; }
      if (TV.refuseFormat && TV.refuseFormat.test(u)) { mine.abort(); bad('PLAYER_ERROR_NOT_SUPPORTED_FILE'); return; }
      const total = Number(r.headers['content-length'] || 0);
      r.on('data', () => { if (!answered && mine === req) { answered = true; ok(/mp4|\.mkv/.test(u) ? 120000 : TV.length || 0, total); } if (/mp4|parts/.test(u)) r.pause(); });
      r.on('error', () => {});
      r.on('end', () => { if (!answered && mine === req) bad('PLAYER_ERROR_CONNECTION_FAILED'); });
    });
    mine.on('error', () => { if (mine === req) bad('PLAYER_ERROR_CONNECTION_FAILED'); });
    req = mine;
  };
  go(url, 3);
}
const later = (f, ms) => { const u = url; const r = req; setTimeout(() => { if (u === url && (r === req || !r)) f(); }, ms); };

window.webapis = {
  avplay: {
    open(u) { need('open', 'NONE', 'IDLE'); hangUp(); if (!/^https?:/.test(u)) throw oops('InvalidValuesError', u); url = u; time = 0; length = 0; state = 'IDLE'; TV.calls.push(`open ${u}`); },
    close() { hangUp(); state = 'NONE'; url = null; },
    stop() { if (state !== 'NONE') state = 'IDLE'; hangUp(); },
    setListener(x) { l = x; },
    setDisplayRect(x, y, w, h) { need('setDisplayRect', 'IDLE', 'READY', 'PLAYING', 'PAUSED'); if ([x, y, w, h].some((n) => !Number.isInteger(n) || n < 0) || x + w > 1920 || y + h > 1080) throw oops('InvalidValuesError', `rect ${[x, y, w, h]}`); TV.rect = [x, y, w, h]; },
    setDisplayMethod(m) { need('setDisplayMethod', 'IDLE', 'READY', 'PLAYING', 'PAUSED'); TV.method = m; },
    setStreamingProperty(k, v) { need('setStreamingProperty', 'IDLE'); TV.calls.push(`property ${k}=${v}`); },
    prepareAsync(ok, bad) {
      need('prepareAsync', 'IDLE');
      busy = true;
      connect((len) => later(() => { busy = false; length = len; state = 'READY'; ok(); }, 150), (e) => { busy = false; state = 'IDLE'; if (req) req = null; bad(oops('UnknownError', e)); });
    },
    play() {
      need('play', 'READY', 'PLAYING', 'PAUSED');
      state = 'PLAYING';
      clearInterval(timer);
      timer = setInterval(() => {
        if (state !== 'PLAYING' || buffering || busy) return;
        time += 250;
        if (l.oncurrentplaytime) l.oncurrentplaytime(now());
        if (length && time >= length) { clearInterval(timer); if (l.onstreamcompleted) l.onstreamcompleted(); }
      }, 250);
    },
    pause() { need('pause', 'PLAYING', 'PAUSED'); state = 'PAUSED'; },
    seekTo(ms, ok, bad) { need('seekTo', 'PLAYING', 'PAUSED'); // (stricter than the documentation: before play() it fails on real TVs)
       if (!Number.isInteger(ms)) throw oops('TypeMismatchError', `seek ${ms}`); busy = true; TV.calls.push(`seek ${ms}`); later(() => { busy = false; if (length && ms > length) bad(oops('UnknownError', 'seek')); else { stale = { time, until: Date.now() + 900 }; time = ms; ok(); } }, 200); },
    getState: () => state,
    getDuration: () => length,
    getCurrentTime: () => { if (busy) throw oops('InvalidStateError', 'getCurrentTime while waiting'); return now(); },
    setSilentSubtitle() { need('setSilentSubtitle', 'PLAYING', 'PAUSED'); },
    setSelectTrack(type, i) { need('setSelectTrack', 'PLAYING', 'PAUSED'); TV.calls.push(`track ${type} ${i}`); if (type === 'TEXT') setTimeout(() => l.onsubtitlechange(3000, 'Built-in <b>subtitle</b>', 0, []), 300); },
    getTotalTrackInfo: () => { need('getTotalTrackInfo', 'READY', 'PLAYING', 'PAUSED'); return [{ index: 0, type: 'VIDEO', extra_info: '{"fourCC":"H264","Width":"1280","Height":"720","Bit_rate":"3000000"}' }, { index: 1, type: 'AUDIO', extra_info: '{"language":"eng","channels":"6","sample_rate":"48000","fourCC":"AC3"}' }, { index: 2, type: 'AUDIO', extra_info: '{"language":"spa","channels":"2","fourCC":"AAC"}' }, { index: 3, type: 'TEXT', extra_info: '{"track_lang":"en"}' }]; },
    getCurrentStreamInfo: () => window.webapis.avplay.getTotalTrackInfo().slice(0, 2),
  },
  productinfo: { getRealModel: () => 'QN65Q80RAFXZA' },
  network: { getIp: () => '127.0.0.1' },
  appcommon: { AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 }, setScreenSaver(v) { TV.screenSaver = v; } },
};
/** Test controls: a stream that hangs, or breaks. */
TV.freeze = (on) => { buffering = on; if (on) l.onbufferingstart(); else l.onbufferingcomplete(); };
TV.breakNow = (why) => { hangUp(); l.onerror(why || 'PLAYER_ERROR_CONNECTION_FAILED'); };
TV.jump = (ms) => { time = ms; };
TV.time = () => time;
window.tizen = {
  tvinputdevice: { registerKey(k) { if (k === 'ChannelList') throw new Error('not on this remote'); } },
  application: { getCurrentApplication: () => ({ appInfo: { packageId: 'WiseTVSmsg' }, exit() { TV.exited = true; } }), launchAppControl(c, id, ok) { TV.helper = id; ok(); } },
  ApplicationControl: function ApplicationControl(op) { this.operation = op; },
};
const send = (type, code, repeat) => { const e = new KeyboardEvent(type, { bubbles: true, cancelable: true, repeat: !!repeat }); Object.defineProperty(e, 'keyCode', { get: () => code }); (document.activeElement || document.body).dispatchEvent(e); };
TV.down = (code, repeat) => send('keydown', code, repeat);
TV.up = (code) => send('keyup', code);

// Something to see where the picture would be.
document.addEventListener('DOMContentLoaded', () => { document.getElementById('av-player').style.visibility = 'hidden'; document.documentElement.style.background = 'linear-gradient(135deg, #24506e, #6e4a24 60%, #2c6e45)'; });
