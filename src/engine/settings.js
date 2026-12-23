'use strict';
// App preferences, in the TV's local storage. Names shared with the other WiseTV apps where they mean the same.
const bus = require('./bus');

const KEY = 'wt.settings';
const DEFAULTS = {
  activePlaylistId: 0,
  lastChannelId: 0,
  lastGroup: '__all__',
  liveFormat: 'ts', // "ts" or "m3u8" for Xtream live streams
  epgDays: 3,
  refreshHours: 12,
  invertChannelKeys: false,
  autoplayLast: true,
  resizeMode: 'fit', // fit | stretch
  subtitleSize: 'normal', // small | normal | large
  searchHistory: [],
  plexToken: '',
  plexUser: '',
  plexClientId: '',
  plexServers: [],
  plexRemoteKbps: 8000,
};

const ls = typeof localStorage === 'undefined' ? null : localStorage;
let data = { ...DEFAULTS };

function load() {
  try { data = { ...DEFAULTS, ...JSON.parse((ls && ls.getItem(KEY)) || '{}') }; } catch (_) { data = { ...DEFAULTS }; }
}
function set(key, value) {
  if (!(key in DEFAULTS)) throw new Error(`Unknown setting ${key}`);
  data[key] = value;
  if (ls) ls.setItem(KEY, JSON.stringify(data));
  bus.emit('settings', { key, value });
}

const s = { load, set, all: () => ({ ...data }) };
for (const k of Object.keys(DEFAULTS)) Object.defineProperty(s, k, { get: () => data[k], set: (v) => set(k, v), enumerable: true });
module.exports = s;
