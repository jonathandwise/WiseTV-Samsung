'use strict';
// What only a Samsung TV has: its remote, its player, its screen saver. Everything here copes with the feature
// missing (another model year, or a browser on a PC).
const log = require('./log');

const T = () => (typeof tizen === 'undefined' ? null : tizen); // eslint-disable-line no-undef
const A = () => (typeof webapis === 'undefined' ? null : webapis); // eslint-disable-line no-undef
const attempt = (f, other) => { try { const v = f(); return v === undefined ? other : v; } catch (_) { return other; } };

/** Set by the build. */
const version = typeof __VERSION__ === 'undefined' ? '0.0.0' : __VERSION__; // eslint-disable-line no-undef

const KEYS = ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaRewind', 'MediaFastForward', 'MediaTrackPrevious', 'MediaTrackNext', 'ChannelUp', 'ChannelDown',
  'ChannelList', 'PreviousChannel', 'Info', 'Guide', 'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
function registerKeys() {
  const t = T();
  if (!t || !t.tvinputdevice) return;
  // One by one: an unknown name in a batch would lose them all.
  for (const k of KEYS) try { t.tvinputdevice.registerKey(k); } catch (_) { log.i(`remote: no ${k} key`); }
}

const player = () => attempt(() => A().avplay || null, null);
const model = () => attempt(() => A().productinfo.getRealModel(), '') || attempt(() => A().productinfo.getModel(), '') || 'unknown';
const tizenVersion = () => (/Tizen (\d+(?:\.\d+)?)/.exec(typeof navigator === 'undefined' ? '' : navigator.userAgent) || [])[1] || '5.0';
const ip = () => attempt(() => A().network.getIp(), null);

function keepAwake(on) {
  attempt(() => { const c = A().appcommon; c.setScreenSaver(on ? c.AppCommonScreenSaverState.SCREEN_SAVER_OFF : c.AppCommonScreenSaverState.SCREEN_SAVER_ON); });
}
function exit() {
  log.saveNow();
  if (T()) attempt(() => T().application.getCurrentApplication().exit()); else window.close();
}

/** Test hooks (ci/e2e): never set on a TV. */
const testing = (name) => (typeof window !== 'undefined' && window.__wtTest ? window.__wtTest[name] : undefined);

module.exports = { version, registerKeys, player, model, tizen: tizenVersion, ip, keepAwake, exit, testing, api: T };
