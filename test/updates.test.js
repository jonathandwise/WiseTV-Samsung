'use strict';
// What a playlist or guide update does to channels, favorites and hidden groups.
const test = require('node:test');
const assert = require('node:assert/strict');
const { tv, start, HOUR } = require('./helpers');
const db = require('../src/engine/db');
const settings = require('../src/engine/settings');
const { handlers: api } = require('../src/engine/api');

const T = Math.floor(Date.now() / HOUR) * HOUR;
let id;
let base;
const channel = async (name) => (await db.getChannels(id)).find((c) => c.name === name);
const marks = async () => [(await db.getChannels(id)).map((c) => [c.id, c.name, c.favorite, c.hidden, c.groupName]), (await db.getGroups(id)).map((g) => [g.kind, g.name, g.hidden])];

test.before(async () => {
  tv.guide = [{ start: T, stop: T + HOUR, title: 'Big Game' }, { channel: 'cnn.us', start: T, stop: T + HOUR, title: 'News' }];
  base = await start();
  id = (await api['playlists.addXtream']({ server: base, username: 'u', password: 'p' })).id;
  await api['sync.playlist'](id, true);
});
test.after(() => setImmediate(() => process.exit()));

test('channels, groups, movies, series and the guide are loaded', async () => {
  assert.deepEqual((await api['guide.channels'](id, '__all__')).map((c) => c.name), ['ESPN SD', 'ESPN FHD', 'CNN']);
  assert.deepEqual((await api['guide.groups'](id)).map((g) => g.name), ['Sports', 'News']);
  assert.deepEqual((await api['vod.cards']('movie', id, '5')).map((c) => c.title), ['A Movie']);
  assert.deepEqual((await api['vod.cards']('series', id, '__recent')).map((c) => c.title), ['A "Quoted\\" {Series}']);
  assert.equal((await api['guide.programs'](id, ['espn'], T, T + HOUR)).espn[0].title, 'Big Game');
});
test("a channel without a guide id finds its guide by name, and keeps it through a channel update", async () => {
  assert.equal((await channel('CNN')).epgId, 'cnn.us');
  await api['sync.playlist'](id, false);
  assert.equal((await channel('CNN')).epgId, 'cnn.us');
});
test('one empty answer from the provider keeps channels, favorites and hidden groups', async () => {
  await api['channels.toggleFavorite']((await channel('CNN')).id);
  await api['groups.setHidden'](id, 'live', 'News', true);
  await api['groups.setHidden'](id, 'movie', '5', true);
  const { channels, groups, movies } = tv;
  const before = await marks();
  Object.assign(tv, { channels: [], movies: [] });
  await api['sync.playlist'](id, false);
  assert.deepEqual(await marks(), before, 'no channels or movies');
  Object.assign(tv, { channels, groups: [], movies });
  await api['sync.playlist'](id, false);
  assert.deepEqual(await marks(), before, 'no group names');
  Object.assign(tv, { groups });
  await api['sync.playlist'](id, false);
  assert.deepEqual(await marks(), before, 'back to normal');
  await api['groups.setAllHidden'](id, 'live', false);
});
test('channels the provider really dropped do go away', async () => {
  const { channels } = tv;
  tv.channels = channels.concat({ stream_id: 4, name: 'Gone Soon', num: 4, category_id: '2' });
  await api['sync.playlist'](id, false);
  assert.ok(await channel('Gone Soon'));
  tv.channels = channels;
  await api['sync.playlist'](id, false);
  assert.ok(!await channel('Gone Soon'));
});
test('a guide that fails leaves the old one', async () => {
  tv.guideWorks = false;
  await assert.rejects(api['sync.playlist'](id, true), /HTTP 500/);
  tv.guideWorks = true;
  assert.equal((await api['guide.programs'](id, ['espn'], T, T + HOUR)).espn.length, 1);
});
test('everything survives closing WiseTV', async () => {
  const disk = require('../src/engine/disk').memory();
  await db.open(disk);
  settings.set('activePlaylistId', 0);
  id = (await api['playlists.addXtream']({ server: base, username: 'u', password: 'p' })).id;
  await api['sync.playlist'](id, true);
  await api['channels.toggleFavorite']((await channel('CNN')).id);
  api['favorites.toggle'](`movie:${id}:9`, id);
  const before = await marks();
  await new Promise((r) => { setTimeout(r, 20); });
  await db.open(disk);
  assert.deepEqual(await marks(), before);
  assert.deepEqual((await api['vod.cards']('movie', id, '__fav')).map((c) => c.title), ['A Movie']);
  assert.deepEqual((await api['guide.channels'](id, '__fav__')).map((c) => c.name), ['CNN']);
});
test('search finds channels, titles and coming programs', async () => {
  const r = await api['search.run'](id, 'espn');
  assert.equal(r.channels.length, 2);
  assert.equal((await api['search.run'](id, 'quoted')).series.length, 1);
  assert.deepEqual((await api['search.programs'](id, 'big', () => true)).map((x) => [x.p.title, x.c.name]), [['Big Game', 'ESPN SD']]);
});
test('an M3U link: live channels, movies, the guide link in its header', async () => {
  tv.m3u = `\uFEFF#EXTM3U x-tvg-url="${base}/xmltv.php"\r\n#EXTINF:-1 tvg-id="ESPN" tvg-logo="http://x/l.png" group-title="Sports, live",ESPN, the one\r\nhttp://x/1.ts\r\n#EXTINF:-1 group-title="Films",A Film\nhttp://x/f.mp4`;
  const m = (await api['playlists.addM3u']({ url: `${base}/list.m3u` })).id;
  await api['sync.playlist'](m, true);
  const [c] = await db.getChannels(m);
  assert.deepEqual([c.name, c.groupName, c.epgId, c.url], ['ESPN, the one', 'Sports, live', 'espn', 'http://x/1.ts']);
  assert.deepEqual((await api['vod.cards']('movie', m, 'Films')).map((x) => x.title), ['A Film']);
  assert.equal((await api['guide.programs'](m, ['espn'], T, T + HOUR)).espn.length, 1);
  await api['playlists.delete'](m);
  assert.equal(db.playlist(m), null);
  assert.equal(settings.activePlaylistId, id);
});
test('a backup restores on an empty TV, with and without the password', async () => {
  const backup = require('../src/engine/backup');
  const text = await backup.make('secret', '1.0.0');
  assert.ok(!text.includes('"p"'), 'no password in the open');
  await assert.rejects(async () => { backup.open(text); await backup.unlock('wrong'); }, /isn't the password/);
  await db.open(require('../src/engine/disk').memory());
  settings.set('activePlaylistId', 0);
  assert.equal(backup.open(text).locked, true);
  assert.deepEqual((await backup.unlock('secret')).needLogin, []);
  const r = await backup.restore();
  assert.deepEqual([r.ok, r.summary], [true, 'Restored: 1 playlist, 2 favorites, and your settings.']);
  id = r.watch;
  assert.equal((await channel('CNN')).favorite, 1);
});
