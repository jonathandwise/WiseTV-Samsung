'use strict';
// The one player (Samsung's AVPlay), shared by the guide's preview and the full screen. The same rules as the
// Windows app's playback.js, without recording and timeshift.
//
// AVPlay is strict: most calls only work in certain states, and after prepareAsync or seekTo nothing may be
// called until it answers. So every start gets a number (`turn`), and answers for an older one are ignored.
const db = require('./db');
const bus = require('./bus');
const settings = require('./settings');
const plex = require('./plex');
const log = require('./log');
const http = require('./http');
const device = require('./device');
const playlists = require('./playlists');
const catchup = require('./catchup');
const subtitles = require('./subtitles');
const { inUseMessage } = require('./xtream');

let nowPlaying = null; // {type:'live', channel} | {type:'vod', item}
let previousChannel = null;
let queue = [];
let queueIndex = -1;

let turn = 0; // counts starts: answers for an older one are ignored
let open = false; // AVPlay holds a stream
let loaded = false; // ...and it has started playing
let current = null; // { url, ua, live }
let paused = false;
let buffering = false;
let gaveUp = false; // it stopped with a message: nothing is loading any more
let position = 0; // within the stream, ms
let duration = 0;
let moving = null; // a seekTo on its way: { to, next }
let preparing = false; // AVPlay hasn't answered prepareAsync yet
let jumped = null; // the last seekTo: { from, at }. AVPlay goes on telling the old position for a while after it
let waitingSince = 0; // since when nothing has been playing that should be
let lastMoved = 0; // when `position` last changed
let everMoved = false; // it does change (for some live streams AVPlay doesn't tell)

let retries = 0;
let retryTimer = null;
let connCheckDone = false;
let connBlocked = false;
let progressTimer = null;
let parked = null;
let asleep = null; // what was playing when the TV put WiseTV in the background
let rect = null; // where the picture goes, in 1920x1080 points; null: the whole screen
const otherFormat = new Set(); // playlists whose channels play as HLS here although set to MPEG-TS, or the other way (until WiseTV closes)

let subs = { on: false, external: null, list: [], shown: '', until: 0 };

const av = () => device.player();
const event = (ev) => bus.emit('player-event', ev);
const live = () => !!nowPlaying && nowPlaying.type === 'live';
const vod = () => (nowPlaying && nowPlaying.type === 'vod' ? nowPlaying.item : null);

let telling = null;
function tell() {
  if (telling) return;
  telling = setTimeout(() => { telling = null; bus.emit('player', state()); }, 100);
}
function state() {
  return {
    nowPlaying, previousChannel, paused, buffering: !!nowPlaying && !gaveUp && !paused && (buffering || !loaded), position: positionMs(), duration: durationMs(),
    catchUp: catchUpItem() ? { live: catchUpLiveMs() } : null, hasNext: !!queue[queueIndex + 1], nextItem: queue[queueIndex + 1] || null, resizeMode: settings.resizeMode,
  };
}

// ---------------------------------------------------------------- AVPlay

function close() {
  turn++;
  preparing = false;
  moving = null;
  jumped = null;
  loaded = false;
  buffering = false;
  showSubtitle('');
  if (!open) return;
  open = false;
  try { av().stop(); } catch (_) { /* wasn't playing */ }
  try { av().close(); } catch (e) { log.i(`player close: ${e.name}`); }
}

/** AVPlay takes no other calls while it's working on one: these two wait for `settled`. */
const occupied = () => !open || preparing || !!moving;
function settled() { applyRect(); applyResize(); }
function applyRect() {
  if (occupied()) return;
  const r = rect || { x: 0, y: 0, w: 1920, h: 1080 };
  try { av().setDisplayRect(r.x, r.y, r.w, r.h); } catch (e) { log.i(`player rect: ${e.name}`); }
}
function applyResize() {
  if (occupied()) return;
  try { av().setDisplayMethod(settings.resizeMode === 'stretch' ? 'PLAYER_DISPLAY_MODE_FULL_SCREEN' : 'PLAYER_DISPLAY_MODE_LETTER_BOX'); } catch (e) { log.i(`player size: ${e.name}`); }
}
/** Where the picture goes: { x, y, w, h } on a 1920x1080 screen, or null for all of it. */
function setRect(r) {
  if (JSON.stringify(r) === JSON.stringify(rect)) return;
  rect = r;
  applyRect();
}

function start(url, ua, startPos, isLive, isRetry = false) {
  close();
  clearTimeout(retryTimer);
  current = { url, ua, live: isLive };
  catchUpJumping = false;
  gaveUp = false;
  paused = false;
  position = 0;
  duration = 0;
  everMoved = false;
  waitingSince = Date.now();
  if (!isRetry) { retries = 0; connCheckDone = false; connBlocked = false; }
  const mine = turn;
  const p = av();
  tell();
  if (!p) { fail(mine, 'NO_PLAYER'); return; }
  const ok = (fn) => (...a) => { if (mine === turn) fn(...a); };
  try {
    p.open(url);
    open = true;
    p.setListener({
      onbufferingstart: ok(() => { buffering = true; waitingSince = waitingSince || Date.now(); tell(); }),
      onbufferingprogress: () => {},
      onbufferingcomplete: ok(() => { buffering = false; if (loaded) waitingSince = 0; tell(); }),
      oncurrentplaytime: ok((t) => moved(t)),
      onstreamcompleted: ok(() => ended()),
      onevent: () => {},
      onerror: ok((e) => fail(mine, String(e))),
      onsubtitlechange: ok((ms, text) => { if (subs.on && !subs.external) { showSubtitle(subtitles.clean(String(text || ''))); subs.until = Date.now() + (Number(ms) || 4000); } }),
      ondrmevent: () => {},
    });
    applyRect();
    applyResize();
    if (ua) try { p.setStreamingProperty('USER_AGENT', ua); } catch (e) { log.i(`player user agent: ${e.name}`); }
    preparing = true;
    p.prepareAsync(ok(() => {
      preparing = false;
      settled();
      try { p.play(); } catch (e) { fail(mine, e.name); return; }
      loaded = true;
      waitingSince = 0;
      lastMoved = Date.now();
      if (!catchUpItem()) retries = 0; // (a past program's tries are counted per spot: retryCatchUp)
      try { duration = p.getDuration() || 0; } catch (_) { duration = 0; }
      if (!subs.on) try { p.setSilentSubtitle(true); } catch (_) { /* no subtitles in it */ }
      log.i(`player started duration=${Math.round(duration / 1000)}s`);
      // (Only now: before play(), seekTo fails on many model years.)
      if (startPos > 0) seekInStream(startPos);
      tell();
    }), ok((e) => fail(mine, (e && (e.name || e.message)) || String(e))));
  } catch (e) {
    fail(mine, e.name || e.message);
  }
}

function moved(t) {
  const ms = Number(t) || 0;
  if (moving) return;
  if (jumped) {
    const since = Date.now() - jumped.at;
    if (since < 10000 && ms > jumped.from - 2000 && ms < jumped.from + since + 2000) return;
    jumped = null;
  }
  if (ms !== position) { lastMoved = Date.now(); if (position > 0) everMoved = true; }
  position = ms;
  tell();
}

function seekInStream(to, failed) {
  const target = Math.max(0, Math.round(duration > 0 ? Math.min(to, duration - 1000) : to));
  if (moving) { moving.next = target; position = target; tell(); return; }
  if (!open || !loaded) return;
  const mine = turn;
  // (A short skip: the old and new positions can't be told apart, and needn't be.)
  jumped = Math.abs(target - position) > 5000 ? { from: position, at: Date.now() } : null;
  position = target;
  moving = { next: null };
  waitingSince = Date.now();
  const done = (ok) => () => {
    if (mine !== turn || !moving) return;
    const { next } = moving;
    moving = null;
    settled();
    waitingSince = 0;
    lastMoved = Date.now();
    if (!ok) { jumped = null; log.i(`player seek failed to=${Math.round(target / 1000)}s`); if (failed) { failed(); return; } }
    if (next !== null) seekInStream(next, failed);
    tell();
  };
  showSubtitle('');
  try { av().seekTo(target, done(true), done(false)); } catch (e) { log.i(`player seek: ${e.name}`); setTimeout(done(false), 0); }
  tell();
}

const UNPLAYABLE = /NOT_SUPPORTED/i;
function fail(mine, why) {
  if (mine !== turn) return;
  const at = position;
  const played = loaded;
  log.i(`player error ${why} live=${!!(current && current.live)} played=${played}`);
  close();
  tell();
  const src = nowPlaying;
  if (!src) return;
  if (why === 'NO_PLAYER') { stopWith("This TV's video player isn't available to WiseTV."); return; }
  if (src.type === 'live') { scheduleRetry(src); return; }
  const item = src.item;
  if (item.kind === 'catchup') {
    // Providers often refuse a new stream for a moment after the previous one stops: ask again.
    if (!leaveStream() && !retryCatchUp()) stopWith(played || catchUpOffsetMs > 0 ? catchup.NOT_SENDING : `${catchup.NOT_THERE} If something else is using your connection, stop it and try again.`);
    return;
  }
  // The TV can't play this Plex file after all: have the server convert it.
  if (item.plexServer && !item.plexSession && UNPLAYABLE.test(why)) { convert(src, played ? at : startedAt); return; }
  stopWith(friendly(why));
}
async function convert(src, at) {
  const mine = turn;
  try {
    const it = await plex.metadata(src.item.plexServer, src.item.plexKey);
    const pb = await plex.playback(it, true);
    if (mine !== turn || nowPlaying !== src) return;
    src.item.url = pb.url;
    src.item.plexSession = pb.session;
    start(pb.url, null, at, false);
  } catch (e) { if (mine === turn && nowPlaying === src) stopWith(`Plex: ${e.message}`); }
}
function stopWith(message, everywhere = false) {
  gaveUp = true;
  tell();
  event({ type: 'error', message, everywhere });
}
function friendly(why) {
  if (UNPLAYABLE.test(why)) return "Samsung TVs can't play this video's format.";
  if (/NO_SUCH_FILE/.test(why)) return 'The provider no longer has this video.';
  if (/CONNECTION|INVALID_URI/.test(why)) return "Couldn't play this. The server may have refused it, or your connection limit may be reached.";
  return `Couldn't play this (${why.replace('PLAYER_ERROR_', '').toLowerCase().replace(/_/g, ' ')}).`;
}

function ended() {
  log.i('player: end of the stream');
  const src = nowPlaying;
  position = duration || position;
  if (!src) return;
  if (src.type === 'live') { close(); scheduleRetry(src); return; }
  if (carryOnCatchUp()) return;
  saveProgress({ finished: true });
  close();
  gaveUp = true;
  tell();
  event({ type: 'ended' });
}

/** Every half second: subtitles, and streams that got stuck without AVPlay saying so. */
function watchdog() {
  if (!nowPlaying || gaveUp) return;
  if (!occupied() && loaded && !paused) try { moved(av().getCurrentTime()); } catch (_) { /* not in this state */ }
  if (subs.external) showSubtitle(subtitles.at(subs.list, positionMs()));
  else if (subs.shown && Date.now() > subs.until) showSubtitle('');
  if (paused || catchUpJumping || goingLive) return;
  const now = Date.now();
  const waited = waitingSince ? now - waitingSince : 0;
  if (catchUpItem()) {
    if (inStreamJump) { if (waited > 8000) stuck(); return; }
    // Longer each time, in case the provider is just slow to start.
    if (waited > [10000, 15000, 25000][Math.min(2, retries)]) stuck();
  } else if (live()) {
    // Buffering for 20 seconds, or a picture that has stood still that long: connect again.
    const frozen = loaded && !buffering && everMoved && now - lastMoved > 20000;
    if (open && (waited > (loaded ? 20000 : 30000) || frozen)) { log.i(`player stalled${frozen ? ' (frozen)' : ''}, reconnecting`); close(); scheduleRetry(nowPlaying); }
  }
}

// ---------------------------------------------------------------- live

/** The channel's address now: made from the playlist's login for Xtream, so it's always the current one. */
function urlOf(ch, alternate) {
  const pl = db.playlist(ch.playlistId);
  if (!pl || pl.type !== 'xtream') return ch.url;
  const swap = otherFormat.has(ch.playlistId) !== !!alternate;
  const hls = (settings.liveFormat === 'm3u8') !== swap;
  return playlists.xtream(pl).liveUrl(ch.streamKey, hls ? 'm3u8' : 'ts');
}
const uaOf = (ch) => ch.userAgent || (db.playlist(ch.playlistId) || {}).userAgent || null;

async function playChannel(ch, force = false) {
  const cur = nowPlaying;
  if (!force && cur && cur.type === 'live' && cur.channel.id === ch.id && !gaveUp) return { ok: true };
  endCurrent();
  parked = null;
  if (cur && cur.type === 'live' && cur.channel.id !== ch.id) previousChannel = cur.channel;
  nowPlaying = { type: 'live', channel: ch };
  resetSubtitles();
  log.i(`tune channel=${ch.name}`);
  start(urlOf(ch), uaOf(ch), 0, true);
  settings.lastChannelId = ch.id;
  device.keepAwake(true);
  return { ok: true };
}

function scheduleRetry(src) {
  clearTimeout(retryTimer);
  if (connBlocked || nowPlaying !== src) return;
  if (retries >= 8) { stopWith("This channel isn't responding. Try another channel or try again later."); return; }
  retries++;
  const n = retries;
  waitingSince = Date.now();
  // Checked only after several refusals: a provider can briefly count our own previous stream too.
  if (n === 3 && !connCheckDone) checkConnections(src);
  // The first retry is silent: providers often refuse a new stream for a moment after a channel change.
  if (n > 1) event({ type: 'error', message: 'Reconnecting…', transient: true });
  // The second and fourth ask for the provider's other format (MPEG-TS or HLS): some channels only play as one.
  const alternate = n === 2 || n === 4;
  const mine = turn;
  retryTimer = setTimeout(() => {
    if (nowPlaying !== src || mine !== turn || connBlocked) return;
    const url = urlOf(src.channel, alternate);
    start(url, uaOf(src.channel), 0, true, true);
    if (alternate && url !== urlOf(src.channel)) keepIfItPlays(src.channel.playlistId, turn);
  }, n === 1 ? 800 : 1500 * n);
}
/** The other format has played for a while: this playlist's channels start with it from now on. */
function keepIfItPlays(pid, mine) {
  setTimeout(() => {
    if (mine !== turn || !loaded || buffering) return;
    if (otherFormat.has(pid)) otherFormat.delete(pid); else otherFormat.add(pid);
    log.i(`player: the other live format works better for playlist=${pid}`);
  }, 6000);
}

/**
 * A channel keeps being refused: ask the provider whether its connections are all in use. If so, another app or
 * device has it, so say that instead of trying on.
 */
async function checkConnections(src) {
  connCheckDone = true;
  const pl = db.playlist(src.channel.playlistId);
  if (!pl || pl.type !== 'xtream') return;
  let max;
  try {
    const auth = await playlists.xtream(pl).authenticate();
    log.i(`connections active=${auth.activeConnections} max=${auth.maxConnections}`);
    if (!auth.inUse) return;
    max = auth.maxConnections;
  } catch (e) {
    if (!e.connectionLimit) return;
    max = pl.maxConnections;
  }
  if (nowPlaying !== src || connBlocked || loaded) return;
  connBlocked = true;
  clearTimeout(retryTimer);
  close();
  stopWith(inUseMessage(max), true);
}

// ---------------------------------------------------------------- movies, episodes, catch-up

let startedAt = 0;
function setQueue(items, index) { queue = items; queueIndex = index; }
function playVod(item, startMs) {
  endCurrent();
  parked = null;
  const idx = queue.findIndex((q) => q.key === item.key);
  if (idx >= 0) queueIndex = idx;
  nowPlaying = { type: 'vod', item };
  resetSubtitles();
  log.i(`play kind=${item.kind} title=${item.title} [${item.subtitle || ''}] from=${Math.round(startMs / 1000)}s`);
  catchUpOffsetMs = 0;
  catchUpStuckAt = 0;
  catchUpEndedAt = -60000;
  startedAt = item.kind === 'catchup' ? 0 : startMs;
  start(item.url, item.userAgent, startedAt, false);
  clearInterval(progressTimer);
  progressTimer = setInterval(() => { if (!paused) saveProgress({}); }, 10000);
  device.keepAwake(true);
  return { ok: true };
}
const nextInQueue = () => queue[queueIndex + 1] || null;
function refreshQueued(item) { queue = queue.map((q) => (q.key === item.key ? item : q)); }

// ---------------------------------------------------------------- control

function stop() {
  endCurrent();
  clearTimeout(retryTimer);
  close();
  nowPlaying = null;
  device.keepAwake(false);
  tell();
}
/** Stops live TV but remembers the channel (leaving the guide). */
function park() { if (live()) parked = nowPlaying; if (nowPlaying) stop(); }
async function unpark() {
  const src = parked;
  parked = null;
  return src && !nowPlaying ? playChannel(src.channel, true) : null;
}
/** The TV shows something else (another app, or it's going to standby): it has to let go of the player. */
function sleep() {
  if (asleep || !nowPlaying) return;
  log.i('in the background');
  asleep = { src: nowPlaying, at: positionMs() };
  saveProgress({ stopping: true });
  clearTimeout(retryTimer);
  catchUpTurn++;
  close();
}
function wake() {
  const w = asleep;
  asleep = null;
  if (!w || nowPlaying !== w.src) return;
  log.i('back in front');
  if (w.src.type === 'live') { playChannel(w.src.channel, true); return; }
  if (catchUpItem()) { jumpCatchUp(w.at, w.at); return; }
  startedAt = w.at;
  start(w.src.item.url, w.src.item.userAgent, w.at, false);
}

function togglePause() {
  if (!nowPlaying) return;
  if (live()) {
    // Live TV isn't kept: going on after a pause means going back to what's on now.
    if (paused || gaveUp) { start(urlOf(nowPlaying.channel), uaOf(nowPlaying.channel), 0, true); return; }
  } else if (gaveUp) {
    // It stopped with a message: try again.
    if (catchUpItem()) jumpCatchUp(positionMs(), positionMs()); else start(vod().url, vod().userAgent, Math.max(position, startedAt), false);
    return;
  }
  if (occupied() || !loaded) return;
  try { if (paused) av().play(); else av().pause(); } catch (e) { log.i(`player pause: ${e.name}`); return; }
  paused = !paused;
  lastMoved = Date.now();
  waitingSince = 0;
  device.keepAwake(!paused);
  tell();
}

// ---------------------------------------------------------------- catch-up
// Providers send a past program as a stream that can't be jumped in, so a jump asks the provider for the program
// from a later minute (forward: the next whole minute, back: the one before).
let catchUpOffsetMs = 0; // where the current catch-up stream starts within its program
let catchUpTurn = 0; // counts catch-up starts and jumps, so a late answer can't replace a newer one
let goingLive = false; // on its way from catch-up to the channel itself (watchLive)
let catchUpJumping = false; // a jump is on its way: its stream hasn't started yet
let inStreamJump = null; // a jump made within the stream itself that isn't playing yet: { from, to }
const noInStreamJumps = new Set(); // playlists whose streams say they can be jumped in, but got stuck on it (until WiseTV closes)
let catchUpStuckAt = 0; // where the program last got stuck, so a spot that keeps getting stuck isn't tried forever
let catchUpEndedAt = -60000; // where the provider's stream last ended before the program did (carryOnCatchUp)
let catchUpJumper = null; // async (item, minute) -> url, set by api.js
function setCatchUpJumper(fn) { catchUpJumper = fn; }
function catchUpItem() { const i = vod(); return i && i.kind === 'catchup' ? i : null; }
function positionMs() { return catchUpItem() ? catchUpOffsetMs + (catchUpJumping ? 0 : position) : position; }
function durationMs() { const c = catchUpItem(); return c && c.durationHint > 0 ? c.durationHint : duration; }

/** False: there's nothing to jump to. */
function jumpCatchUp(targetMs, fromMs, isRetry = false) {
  const item = catchUpItem();
  if (!item || !catchUpJumper) return false;
  const minute = catchup.jumpMinute(fromMs, targetMs, item.program.start, item.program.stop);
  if (minute == null) { log.i(`catchup has nothing further on than ${Math.round(fromMs / 1000)}s`); return false; }
  catchUpOffsetMs = minute * 60000;
  catchUpJumping = true;
  gaveUp = false;
  paused = false;
  inStreamJump = null;
  const mine = ++catchUpTurn;
  log.i(`catchup jump to=${Math.round(targetMs / 1000)}s minute=${minute}${isRetry ? ` again=${retries}` : ''}`);
  close();
  position = 0;
  tell();
  clearTimeout(retryTimer);
  // A moment for more presses, and for the provider to see that the previous stream has stopped (many allow one
  // at a time). Longer each time it has to be asked again.
  retryTimer = setTimeout(async () => {
    const still = () => mine === catchUpTurn && catchUpItem() && catchUpItem().key === item.key;
    try {
      const url = await catchUpJumper(item, minute);
      if (still()) start(url, item.userAgent, 0, false, isRetry);
    } catch (e) {
      log.i(`catchup jump failed: ${e.message}`);
      if (!still()) return;
      catchUpJumping = false;
      stopWith(e.message || "Catch-up didn't work");
    }
  }, isRetry ? 1000 * retries : 400);
  return true;
}
/** Where live TV is within a catch-up program that's still on, in ms from its start (0: it has ended). */
function catchUpLiveMs() { const i = catchUpItem(); return i && Date.now() < i.program.stop ? Date.now() - i.program.start : 0; }

/** From catch-up to its channel as it is now. */
function watchLive() {
  const item = catchUpItem();
  if (!item || goingLive) return;
  log.i(`catchup to live TV from=${Math.round(positionMs() / 1000)}s`);
  catchUpOffsetMs = catchUpLiveMs() || positionMs();
  goingLive = true;
  catchUpJumping = true;
  gaveUp = false;
  inStreamJump = null;
  const mine = ++catchUpTurn;
  close();
  tell();
  clearTimeout(retryTimer);
  // (The provider may allow one stream at a time: let it see the old one stop.)
  retryTimer = setTimeout(async () => {
    const ch = await db.channelById(item.channelId);
    if (mine !== catchUpTurn) return;
    if (ch) { playChannel(ch); return; }
    goingLive = false;
    catchUpJumping = false;
    stopWith('This channel is no longer in your playlists');
  }, 300);
}
/** A jump within the stream got stuck or failed: ask for that part of the program instead, now and from now on. */
function leaveStream() {
  const jump = inStreamJump;
  if (!jump) return false;
  noInStreamJumps.add(catchUpItem().playlistId);
  return jumpCatchUp(jump.to, jump.from) || jumpCatchUp(jump.to, jump.to);
}
/** Asks the provider again from the minute the program is at: at most twice for the same spot. */
function retryCatchUp() {
  const at = positionMs();
  if (at > catchUpStuckAt + 90000) retries = 0; // it played on since it was last stuck
  if (retries >= 2) return false;
  retries++;
  catchUpStuckAt = at;
  return jumpCatchUp(at, at, true);
}
/**
 * A past program's stream ended. Well before the program does, the connection broke or the provider cut it short
 * (or, for a program still on, had only saved that much when it was asked): ask for the rest. Not when it ended at
 * this spot before: then that's all there is. A program still on then goes over to live TV.
 */
function carryOnCatchUp() {
  const item = catchUpItem();
  if (!item) return false;
  const at = positionMs();
  const now = catchUpLiveMs();
  const left = (now || item.program.stop - item.program.start) - at;
  if (left >= (now ? 120000 : 300000) && Math.abs(at - catchUpEndedAt) >= 60000) {
    catchUpEndedAt = at;
    log.i(`catchup ended early at=${Math.round(at / 1000)}s`);
    if (jumpCatchUp(at, at)) return true;
  }
  if (!now) return false;
  watchLive();
  return true;
}
function stuck() {
  log.i(`catchup stuck at=${Math.round(positionMs() / 1000)}s loading`);
  waitingSince = 0;
  if (leaveStream() || retryCatchUp()) return;
  close();
  stopWith(catchup.NOT_SENDING);
}

function seekTo(ms) {
  if (!nowPlaying || live()) return;
  const target = Math.max(0, ms);
  const item = catchUpItem();
  if (!item) { if (!gaveUp) seekInStream(target); return; }
  // Forward in a program that's still on, as far as live TV (or to within 30 seconds of it): watch that.
  if (goingLive) return;
  const now = catchUpLiveMs();
  const from = positionMs();
  if (now && target > from && target >= now - 30000) { watchLive(); return; }
  // Only if the provider's stream can really be jumped in (most can't), else ask the provider for that part.
  // (A stream that isn't about as long as what's left of the program has a broken clock.)
  const left = Math.min(item.program.stop, Date.now()) - item.program.start - catchUpOffsetMs;
  const inStream = target - catchUpOffsetMs;
  if (loaded && !catchUpJumping && inStream >= 0 && duration > 0 && !noInStreamJumps.has(item.playlistId) && Math.abs(duration - left) < 180000) {
    inStreamJump = { from, to: target };
    seekInStream(inStream, leaveStream);
    const j = inStreamJump;
    const done = setInterval(() => { if (inStreamJump !== j) clearInterval(done); else if (!moving && !buffering && !waitingSince) { inStreamJump = null; clearInterval(done); } }, 500);
  } else if (!jumpCatchUp(target, from) && now) watchLive(); // nothing further on is saved yet
}
function seekBy(ms) { if (durationMs() > 0 || catchUpItem()) seekTo(Math.min(positionMs() + ms, Math.max(0, durationMs() - 1000))); }

// ---------------------------------------------------------------- sound and subtitles

const LANGUAGES = { en: 'English', eng: 'English', es: 'Spanish', spa: 'Spanish', fr: 'French', fre: 'French', fra: 'French', de: 'German', ger: 'German', deu: 'German', it: 'Italian', ita: 'Italian', pt: 'Portuguese', por: 'Portuguese', nl: 'Dutch', dut: 'Dutch', nld: 'Dutch', ja: 'Japanese', jpn: 'Japanese', ko: 'Korean', kor: 'Korean', zh: 'Chinese', chi: 'Chinese', zho: 'Chinese', ar: 'Arabic', ara: 'Arabic', ru: 'Russian', rus: 'Russian', pl: 'Polish', pol: 'Polish', tr: 'Turkish', tur: 'Turkish', sv: 'Swedish', swe: 'Swedish', no: 'Norwegian', nor: 'Norwegian', da: 'Danish', dan: 'Danish', fi: 'Finnish', fin: 'Finnish', el: 'Greek', gre: 'Greek', ell: 'Greek', he: 'Hebrew', heb: 'Hebrew', hi: 'Hindi', hin: 'Hindi', vi: 'Vietnamese', vie: 'Vietnamese', uk: 'Ukrainian', ukr: 'Ukrainian', ro: 'Romanian', rum: 'Romanian', ron: 'Romanian', cs: 'Czech', cze: 'Czech', ces: 'Czech', hu: 'Hungarian', hun: 'Hungarian' };
const language = (c) => { const k = String(c || '').trim().toLowerCase(); return !k || k === 'und' ? null : LANGUAGES[k] || LANGUAGES[k.slice(0, 2)] || String(c); };
const extra = (t) => { try { return JSON.parse(t.extra_info) || {}; } catch (_) { return {}; } };
function tracks(type) {
  let all = [];
  let now = [];
  if (!occupied() && loaded) {
    try { all = av().getTotalTrackInfo() || []; } catch (_) { /* none yet */ }
    try { now = av().getCurrentStreamInfo() || []; } catch (_) { /* none yet */ }
  }
  const want = type === 'audio' ? 'AUDIO' : 'TEXT';
  const on = now.find((t) => t.type === want);
  const out = all.filter((t) => t.type === want).map((t, i) => {
    const x = extra(t);
    const ch = { 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' }[Number(x.channels)];
    const label = [language(x.language || x.track_lang), type === 'audio' ? ch : null, type === 'audio' && x.fourCC ? String(x.fourCC).trim() : null].filter(Boolean).join(' · ');
    return { id: `tv:${t.index}`, label: label || `Track ${i + 1}`, selected: type === 'audio' ? !!on && on.index === t.index : subs.on && !subs.external && subs.track === t.index };
  });
  if (type === 'audio') return out;
  const files = ((vod() && vod().subtitles) || []).map((s, i) => ({ id: `file:${i}`, label: s.title || language(s.language) || `Subtitles ${i + 1}`, selected: subs.external === `file:${i}` }));
  return [{ id: 'off', label: 'Off', selected: !subs.on }, ...files, ...out];
}
function showSubtitle(text) {
  if (text === subs.shown) return;
  subs.shown = text;
  bus.emit('subtitle', text);
}
function resetSubtitles() { showSubtitle(''); subs = { on: false, external: null, track: null, list: [], shown: '', until: 0 }; }
async function selectTrack(type, id) {
  const n = Number(id.split(':')[1]);
  if (type === 'audio') { try { av().setSelectTrack('AUDIO', n); } catch (e) { event({ type: 'notice', message: "The TV can't switch to that sound track." }); } return; }
  const silent = (v) => { try { av().setSilentSubtitle(v); } catch (_) { /* no subtitles in it */ } };
  resetSubtitles();
  if (id === 'off') { silent(true); return; }
  if (id.startsWith('tv:')) {
    try { av().setSelectTrack('TEXT', n); silent(false); subs.on = true; subs.track = n; } catch (e) { event({ type: 'notice', message: "The TV can't show those subtitles." }); }
    return;
  }
  silent(true);
  const item = vod();
  try {
    const list = subtitles.parse(await http.text(item.subtitles[n].url, { totalMs: 30000 }));
    if (!list.length) throw new Error('empty');
    if (vod() !== item) return;
    subs = { ...subs, on: true, external: id, list };
  } catch (e) { event({ type: 'notice', message: "Those subtitles couldn't be loaded." }); }
}

function streamInfo() {
  let now = [];
  if (!occupied() && loaded) try { now = av().getCurrentStreamInfo() || []; } catch (_) { /* none yet */ }
  const v = extra(now.find((t) => t.type === 'VIDEO') || {});
  const a = extra(now.find((t) => t.type === 'AUDIO') || {});
  const rate = Number(v.Bit_rate || v.bit_rate);
  let stateNow = 'none';
  try { stateNow = av().getState(); } catch (_) { /* no player */ }
  return [
    ['Video', [v.fourCC, v.Width ? `${v.Width}×${v.Height}` : null, rate > 0 ? `${(rate / 1e6).toFixed(1)} Mbps` : null].filter(Boolean).join('  ·  ') || 'unknown'],
    ['Audio', [a.fourCC, a.channels ? `${a.channels} ch` : null, a.sample_rate ? `${a.sample_rate} Hz` : null, language(a.language)].filter(Boolean).join('  ·  ') || 'unknown'],
    ['Format', current ? (/\.m3u8(\?|$)/i.test(current.url) ? 'HLS' : live() ? 'MPEG-TS or other' : 'File') : 'none'],
    ['Player', `${String(stateNow).toLowerCase()}${retries ? `, ${retries} tries` : ''}`],
  ];
}
function setResize(mode) { settings.resizeMode = mode; applyResize(); tell(); }

// ---------------------------------------------------------------- where a title got to

/** Saves where the current title got to and tells Plex to stop converting it. */
function endCurrent() {
  goingLive = false;
  catchUpTurn++;
  catchUpJumping = false;
  inStreamJump = null;
  asleep = null;
  if (!gaveUp || !vod() || loaded) saveProgress({ stopping: true });
  clearInterval(progressTimer);
  progressTimer = null;
  const item = vod();
  if (item && item.plexSession && item.plexServer) plex.stopTranscode(item.plexServer, item.plexSession);
}
function saveProgress({ finished = false, stopping = false }) {
  const item = vod();
  if (!item || item.kind === 'catchup' || !(duration > 0) || (!loaded && !finished)) return; // past TV programs don't go in "Continue watching"
  const pos = finished ? duration : position;
  const done = finished || pos >= duration * 0.95;
  if (item.plexKey && item.plexServer) {
    plex.timeline(item.plexServer, item.plexKey, stopping || finished ? 'stopped' : paused ? 'paused' : 'playing', pos, duration, item.plexSession)
      .then(() => { if (done && (stopping || finished)) plex.markWatched(item.plexServer, item.plexKey); });
    return;
  }
  db.putProgress({
    key: item.key, playlistId: item.playlistId, kind: item.kind, refId: item.refId, title: item.title, poster: item.poster || null, position: Math.round(pos), duration: Math.round(duration),
    updatedAt: Date.now(), seriesKey: item.seriesKey || null, season: item.season === undefined ? null : item.season, episodeNum: item.episode === undefined ? null : item.episode, finished: done ? 1 : 0,
  });
  db.changed('progress');
}

function init() {
  setInterval(watchdog, 500);
  document.addEventListener('visibilitychange', () => { if (document.hidden) sleep(); else wake(); });
}

module.exports = {
  init, state, setRect, playChannel, setQueue, playVod, nextInQueue, refreshQueued, stop, park, unpark, togglePause, seekBy, seekTo, watchLive, setCatchUpJumper, setResize, tracks,
  selectTrack, streamInfo, urlOf, get nowPlaying() { return nowPlaying; },
};
