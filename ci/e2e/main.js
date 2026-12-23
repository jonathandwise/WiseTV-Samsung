'use strict';
// Runs WiseTV from dist/ in an old web engine (see run.sh) against the pretend provider, with the remote only.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');

const OUT = process.env.OUT;
const MOCK = process.env.MOCK;
const DIST = process.env.DIST;
const only = process.env.ONLY;
app.setPath('userData', process.env.PROFILE);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let win;
let failures = 0;
const results = [];
const js = (code) => win.webContents.executeJavaScript(`(async () => { try { return { v: await (async () => { ${code} })() }; } catch (e) { return { e: String(e && e.stack || e) }; } })()`).then((r) => { if (r.e) throw new Error(r.e); return r.v; });
const text = () => js('return document.getElementById("app").innerText');
const KEYS = { ok: 13, left: 37, up: 38, right: 39, down: 40, back: 10009, chup: 427, chdown: 428, play: 10252, rew: 412, ff: 417, n1: 49, n5: 53, n3: 51 };
async function key(...names) { for (const n of names) { await js(`__tv.down(${KEYS[n]}); __tv.up(${KEYS[n]});`); await wait(130); } }
async function hold(name, ms) { await js(`__tv.down(${KEYS[name]})`); const end = Date.now() + (ms || 800); while (Date.now() < end) { await wait(60); await js(`__tv.down(${KEYS[name]}, true)`); } await js(`__tv.up(${KEYS[name]})`); await wait(150); }
async function until(what, cond, ms) {
  const end = Date.now() + (ms || 8000);
  for (;;) {
    const v = typeof cond === 'string' ? (await text()).includes(cond) : cond instanceof RegExp ? cond.test(await text()) : await cond();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited for: ${what || cond}\n--- on screen:\n${(await text()).slice(0, 900)}`);
    await wait(100);
  }
}
const see = (t, ms) => until(null, t, ms);
let shots = 0;
const shot = async (name) => { await wait(250); const img = await new Promise((r) => win.webContents.capturePage(r)); fs.writeFileSync(path.join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`), img.toPNG()); };
const check = (ok, what) => { if (!ok) throw new Error(`not so: ${what}`); };
async function type(value) {
  await key('ok');
  await until('the keyboard', () => js('return document.activeElement.tagName === "INPUT"'), 2000);
  await js(`const i = document.activeElement; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise(r => setTimeout(r, 50)); __tv.down(65376);`);
  await wait(150);
}
const focusText = () => js('const a = document.activeElement; if (a === document.body) return ""; const f = a.querySelector && a.querySelector(".focus"); return (f || a).innerText || ""');
/** Goes to the row or button with `label` (looking the other way after 30 presses) and presses OK. */
async function pick(label, dir) { const other = { up: 'down', down: 'up', left: 'right', right: 'left' }[dir || 'down']; for (let i = 0; i < 90; i++) { if ((await focusText()).includes(label)) { await key('ok'); return; } if (await js('return document.activeElement === document.body')) await wait(150); else await key(i < 30 ? dir || 'down' : other); } throw new Error(`never got to "${label}"; at "${await focusText()}"\n${(await text()).slice(0, 700)}`); }
const web = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: 8977, path: p, method, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie || '' } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: t })); });
  r.on('error', reject);
  r.end(body);
});
const form = (o) => Object.keys(o).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(o[k])}`).join('&');
const mock = (p) => new Promise((resolve) => { http.get(`${MOCK}${p}`, (r) => { r.resume(); r.on('end', resolve); }); });
const player = () => js('return __wt.getState().player');
const playing = (ms) => until('the picture', () => js('return __tv.playing()'), ms || 12000);
const menuTo = async (label) => { await until('the menu', () => js('return !!document.querySelector(".rail-item.selected")')); await js('document.activeElement.blur(); document.querySelector(".rail-item.selected").focus()'); await wait(80); for (let i = 0; i < 6; i++) await key('up'); await pick(label); await wait(300); };

const steps = [];
const step = (name, fn) => steps.push([name, fn]);

step('first start: add a playlist from a phone', async () => {
  await see('Welcome!');
  await see('127.0.0.1:8977', 15000);
  await shot('welcome');
  check((await web('GET', '/')).text.includes('Add a playlist to WiseTV'), 'the page opens on the phone');
  check((await web('POST', '/app/poll', '{}')).status === 403, 'a phone page without the secret gets nothing');
  await web('POST', '/add', form({ type: 'xtream', name: 'Test TV', server: MOCK, username: 'u', password: 'p' }));
  await see('Choose which channel groups to show', 20000);
  await see('Entertainment');
  await shot('groups');
  await key('ok');
  await see('News One HD');
});
step('the guide: what is on, moving around', async () => {
  await see(/The Daily Show|Morning Briefing|City Desk/, 15000);
  await until('the guide loaded', () => js('return !__wt.getState().sync.status'), 15000);
  await shot('guide');
  await key('down', 'down', 'right', 'right');
  check((await js('return document.querySelectorAll(".prog-cell.focus").length')) === 1, 'one program is highlighted');
  check(/Daily Stories/.test(await js('return document.querySelector(".guide-info").innerText')), 'the info follows the highlight');
  await key('left', 'left', 'left', 'up', 'up');
});
step('OK plays in the corner, again: full screen, Back: the guide', async () => {
  if (await js('return !!document.querySelector(".groups-panel")')) await key('back');
  await key('chup', 'chup', 'ok');
  await playing();
  const r = await js('return __tv.rect');
  check(r[2] === 544 && r[3] === 306, `small picture ${r}`);
  await shot('guide-playing');
  await key('ok');
  await until('full screen', async () => (await js('return __tv.rect'))[2] === 1920);
  await shot('player-banner');
  check((await js('return __tv.screenSaver')) === 0, 'no screen saver while watching');
  await key('back');
  await until('small again', async () => (await js('return __tv.rect'))[2] === 544);
  check(await js('return __tv.playing()'), 'it kept playing');
  await key('ok');
});
step('changing channel, numbers, the list, the previous channel', async () => {
  await key('down', 'down');
  await until('two channels on', async () => (await player()).nowPlaying.channel.name === 'Daily Stories');
  await playing();
  await key('n5');
  await until('channel 5', async () => (await player()).nowPlaying.channel.name === 'Sports Arena', 6000);
  await playing();
  await key('rew');
  await wait(1600);
  await until('back to 3', async () => (await player()).nowPlaying.channel.name === 'Daily Stories');
  await playing();
  await key('ok');
  await see('All channels');
  await shot('channel-list');
  await key('up', 'ok');
  await until('channel 2 (HLS)', async () => (await player()).nowPlaying.channel.name === 'World Report (HLS)');
  await playing();
  await key('play');
  await see('Paused');
  await key('play');
  await playing();
});
step('options: sound, subtitles, stream info, favorite', async () => {
  await key('right');
  await see('Audio track');
  await shot('player-options');
  await pick('Audio track');
  await see('Spanish');
  await pick('Spanish');
  check((await js('return __tv.calls.join()')).includes('track AUDIO 2'), 'the sound track changed');
  await key('right');
  await pick('Subtitles');
  await see('English');
  await pick('English');
  await see('Built-in subtitle');
  await hold('ok');
  await pick('Stream info');
  await see('1280×720');
  await key('back', 'back');
  await key('right');
  await pick('Add to favorites');
  await see('Added World Report');
  await key('back');
  await wait(300);
});
step('holding OK gives options in the guide; hide and unhide', async () => {
  await hold('ok');
  await see('Remove from favorites');
  await shot('program-options');
  await key('back');
  await key('down', 'down', 'play');
  await see('Added Capital News');
  await key('left');
  await see('Choose a channel group');
  await shot('group-panel');
  await pick('Favorites', 'up');
  await until('two favorites', () => js('return document.querySelectorAll(".epg-row").length === 2'));
  await key('left');
  await pick('All channels');
  await until('all again', () => js('return document.querySelectorAll(".epg-row").length >= 8'));
});
step('catch-up: from the start, jumping, over to live TV', async () => {
  for (let i = 0; i < 12; i++) await key('up');
  await hold('ok');
  await pick('Catch-up');
  await see('Today');
  await wait(300);
  await shot('catch-up');
  await key('down', 'down', 'ok');
  await until('the program', async () => { const p = await player(); return p.nowPlaying && p.nowPlaying.type === 'vod' && p.nowPlaying.item.kind === 'catchup'; });
  await playing(15000);
  await shot('catch-up-playing');
  await key('right', 'right', 'right', 'right');
  await until('a minute on', async () => (await player()).position >= 60000, 6000);
  await playing(10000);
  await key('down');
  await pick('Live TV');
  await until('live', async () => { const p = await player(); return p.nowPlaying && p.nowPlaying.type === 'live'; }, 8000);
  await playing();
  await mock('/test/catchup?refuse=1');
  await key('right');
  await pick('Watch from the start');
  await playing(20000);
  await mock('/test/catchup');
  await key('back');
});
step('a channel that breaks comes back by itself, and one that only works as HLS too', async () => {
  await key('ok');
  await playing();
  await js('__tv.breakNow()');
  await playing(8000);
  await js('__tv.refuseFormat = /\\.ts$/');
  await js('__tv.breakNow()');
  await until('HLS', () => js('return __tv.playing() && /m3u8/.test(__tv.url())'), 15000);
  await js('__tv.refuseFormat = null');
  // (Long enough for the other format to be remembered.)
  await wait(6500);
  await js('__tv.breakNow()');
  await until('HLS straight away', () => js('return __tv.playing() && /m3u8/.test(__tv.url())'), 4000);
});
step('movies: posters, details, playing, skipping, resuming', async () => {
  await menuTo('Movies');
  await see('Test Movie 1 (2001)');
  await wait(300);
  check(!(await player()).nowPlaying, 'live TV stops outside the guide');
  await key('right');
  await wait(300);
  await shot('movies');
  await key('right', 'down', 'ok');
  await see('Director: F. Mpeg');
  await shot('movie');
  const title = (await text()).match(/Test Movie \d+/)[0];
  await key('ok');
  await playing();
  await key('right', 'right', 'right', 'right');
  await hold('right', 300);
  await until('skipped ahead', async () => { const at = (await player()).position; return at > 60000 && at < 110000; }, 5000);
  await shot('movie-playing');
  await key('play');
  await until('paused', async () => (await player()).paused);
  await key('play', 'back');
  await see('Resume from');
  await key('ok');
  await playing();
  await until('resumed', async () => (await player()).position > 60000 && (await js('return __tv.time()')) > 60000);
  for (let i = 0; i < 12; i++) { check((await player()).position > 60000, 'the time never jumps back after a skip'); await wait(100); }
  await key('back', 'back');
  await see('Test Movie 1 (2001)');
  check((await focusText()).includes(title), `the highlight is back on ${title}: ${await focusText()}`);
  await key('left', 'left');
  for (let i = 0; i < 4; i++) await key('up');
  await pick('Continue watching');
  await see(title);
});
step('series: seasons, next episode', async () => {
  await menuTo('Series');
  await see('Test Series 1');
  await key('right', 'ok');
  await see('Chapter 1');
  await shot('series');
  await key('ok');
  await playing();
  await js('__tv.jump(119000)');
  await see('Next episode in', 5000);
  await shot('next-episode');
  await key('ok');
  await until('chapter 2', async () => (await player()).nowPlaying.item.subtitle.includes('Chapter 2'));
  await playing();
  await key('back');
  await see(/Continue S1 E2|Play S1 E2/);
  await see('watched');
  await key('back');
});
step('search', async () => {
  await menuTo('Search');
  await see('Type at least two letters');
  await type('city');
  await see('ON TV', 8000).catch(() => see('On TV', 1000));
  await see('City Desk');
  await shot('search');
  await key('up');
  await type('sports');
  await see('Sports Arena');
  await key('down', 'ok');
  await playing();
  await key('back');
  await see('Sports Arena');
});
step('Plex: link, libraries, direct play, subtitles, converting', async () => {
  await menuTo('Settings');
  await shot('settings');
  await pick('Link your Plex account');
  await see('WTV4');
  await shot('plex-link');
  await see('Plex is ready', 25000);
  await menuTo('Movies');
  await see('Movies · Home Plex', 10000);
  await key('left').catch(() => {});
  await js('document.querySelector(".cat-list .vlist").focus()');
  await pick('Movies · Home Plex · New');
  await see('A Plex Movie');
  await js('document.querySelector(".posters").focus()');
  await key('ok');
  await see('served by the pretend Plex server');
  await key('ok');
  await playing();
  check(/library\/parts\/1001/.test(await js('return __tv.url()')), 'the file as it is');
  await key('down');
  await pick('Subtitles');
  await pick('English (SRT External)');
  await see('Subtitle from Plex');
  await shot('plex-subtitles');
  await key('back', 'back');
  await key('right', 'ok');
  await see('converts this one');
  await key('ok');
  await playing();
  check(/transcode/.test(await js('return __tv.url()')), 'converted');
  await key('back', 'back');
});
step('back up on a phone, with the PIN; restore', async () => {
  await menuTo('Settings');
  await pick('Back up and restore', 'up');
  const pin = await until('a PIN', async () => ((await text()).match(/\b(\d{3}) (\d{3})\b/) || []).slice(1).join('') || false, 10000);
  await shot('backup');
  check((await web('GET', '/')).text.includes('Type the PIN'), 'asks for the PIN');
  check((await web('POST', '/pin', 'pin=000')).text.includes("isn't the PIN"), 'a wrong PIN');
  const cookie = (await web('POST', '/pin', `pin=${pin}`)).headers['set-cookie'][0].split(';')[0];
  check((await web('GET', '/', null, 'wisetv=1')).text.includes('Type the PIN'), 'not with another cookie');
  const file = await web('POST', '/backup', form({ password: 'secret' }), cookie);
  check(/attachment; filename="WiseTV-backup-/.test(file.headers['content-disposition']) && JSON.parse(file.text).playlists[0].favorites.length === 2, 'the file');
  check(!file.text.includes('"password"'), 'no login in the open');
  await see('Backup saved');
  check((await web('POST', '/restore', form({ file: 'junk' }), cookie)).text.includes("isn't a WiseTV backup"), 'junk is refused');
  check((await web('POST', '/restore', form({ file: file.text }), cookie)).text.includes('Backup password'), 'asks for the password');
  check((await web('POST', '/unlock', form({ password: 'no' }), cookie)).text.includes("isn't the password"), 'a wrong password');
  await web('POST', '/unlock', form({ password: 'secret' }), cookie);
  await web('POST', '/go', '', cookie);
  await see('Restored: 1 playlist, 2 favorites', 20000);
  await key('ok');
});
step('free channels, playlists, groups, order of favorites, the log', async () => {
  await key('back');
  await menuTo('Settings');
  await key('right');
  for (let i = 0; i < 30; i++) await key('up');
  await pick('Playlists', 'up');
  await pick('Free channels', 'right');
  await see('Free test channels');
  await js('document.querySelector(".vlist").focus()');
  await key('ok');
  await see('Added', 10000);
  await shot('free-channels');
  await key('back', 'back');
  await pick('Order of favorites');
  await see('OK picks a channel up');
  const order = () => js('return [...document.querySelectorAll(".fav-row .grow")].map((x) => x.innerText).join()');
  const before = await order();
  await key('ok', 'down', 'ok');
  check(before !== await order(), 'the order changed');
  await key('back');
  await pick('Channel groups', 'up');
  await see('of 3 shown');
  await key('down', 'ok');
  await see('2 of 3 shown');
  await key('ok');
  await see('3 of 3 shown');
  await key('back');
  await pick('Log');
  await see('tune channel=');
  await shot('log');
  await key('back');
});
step('the background and back; leaving', async () => {
  await menuTo('TV Guide');
  await key('ok');
  await playing();
  await js('Object.defineProperty(document, "hidden", { value: true, configurable: true }); document.dispatchEvent(new Event("visibilitychange"))');
  check((await js('return __tv.state()')) === 'NONE', 'lets go of the player');
  await js('Object.defineProperty(document, "hidden", { value: false, configurable: true }); document.dispatchEvent(new Event("visibilitychange"))');
  await playing();
  await key('back');
  await see('Leave WiseTV?');
  await key('ok');
  await wait(200);
  check(!(await text()).includes('Leave WiseTV?'), 'stays');
});
step('everything is still there after a restart, the last channel plays', async () => {
  await wait(500);
  win.reload();
  await wait(1500);
  await see('News One HD', 15000);
  await playing();
  check((await js('return __wt.getState().playlists.length')) === 2, 'both playlists');
});
step('an update: found, installed, started; a broken one goes back', async () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(DIST, '../build/wisetv-app.json')));
  const version = appJson.version;
  const put = (o) => fs.writeFileSync(path.join(process.env.MEDIA, 'wisetv-app.json'), JSON.stringify(Object.assign({}, appJson, o)));
  put({ version: '99.0.0', js: appJson.js.split(`"${version}"`).join('"99.0.0"') });
  await js('__wt.call("update.check")');
  await see('WiseTV 99.0.0 is available');
  await shot('update');
  await key('ok');
  await until('the new version', () => js('return window.__wtVersion === "99.0.0"').catch(() => false), 15000);
  await see('News One HD', 15000);
  await wait(3500);
  check((await js('return localStorage.getItem("wt.tries")')) === null, 'the new version is trusted');
  put({ version: '99.0.1', js: 'throw new Error("broken")' });
  await js('__wt.call("update.check")');
  await see('WiseTV 99.0.1 is available');
  await key('ok');
  await wait(2500);
  win.reload(); await wait(1500);
  win.reload(); await wait(1500);
  await until('the installed version', () => js(`return window.__wtVersion === ${JSON.stringify(version)}`).catch(() => false), 15000);
  await see('News One HD', 15000);
});

app.on('ready', async () => {
  win = new BrowserWindow({ width: 1920, height: 1080, useContentSize: true, frame: false, webPreferences: { preload: path.join(__dirname, 'tv.js'), webSecurity: false, nodeIntegration: false, contextIsolation: false, backgroundThrottling: false } });
  const lines = [];
  win.webContents.on('console-message', (e, level, m) => lines.push(m));
  win.loadURL(`file://${DIST}/index.html`);
  for (const [name, fn] of steps) {
    if (only && !name.startsWith('first') && !name.includes(only)) continue;
    const t = Date.now();
    try { await fn(); results.push(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`); } catch (e) {
      failures++;
      results.push(`FAIL  ${name}\n      ${String(e.message).replace(/\n/g, '\n      ')}`);
      await shot(`FAILED-${name.slice(0, 20).replace(/\W+/g, '-')}`).catch(() => {});
      if (name.startsWith('first')) { console.log(results[results.length - 1]); break; }
      // Back to a known place for the next step.
      await js('__wt.nav.resetTo({ name: "main", section: "guide" }); document.querySelectorAll(".dialog-layer").length && __tv.down(10009); document.activeElement.blur()').catch(() => {});
      await wait(600);
    }
    console.log(results[results.length - 1]);
  }
  const strict = await js('return __tv.log.filter((x) => !/^UnknownError/.test(x))').catch(() => []);
  const errors = lines.filter((x) => /error:/i.test(x) && !/broken|PLAYER_ERROR/.test(x));
  const tail = [`chromium ${process.versions.chrome}`, `player rules broken: ${strict.length ? strict.join('; ') : 'none'}`, `errors: ${errors.length ? errors.slice(0, 10).join('\n') : 'none'}`];
  console.log(tail.join('\n'));
  fs.writeFileSync(path.join(OUT, 'report.txt'), results.concat(tail).join('\n'));
  fs.writeFileSync(path.join(OUT, 'app-log.txt'), lines.join('\n'));
  app.exit(failures || strict.length || errors.length ? 1 : 0);
});
