'use strict';
// Checks GitHub (jonathandwise/WiseTV-Samsung releases) for a newer WiseTV, downloads it and starts it. A Samsung TV
// won't let an app install packages, so an update is WiseTV's own code (wisetv-app.json: script and styles), kept in
// the TV's storage. tizen/boot.js starts the newest copy there is, and goes back to the installed one if it fails.
const bus = require('./bus');
const crypt = require('./crypt');
const device = require('./device');
const http = require('./http');
const log = require('./log');

const REPO = 'jonathandwise/WiseTV-Samsung';
const api = () => device.testing('updateUrl') || `https://api.github.com/repos/${REPO}/releases/latest`;
const state = { status: 'idle', latest: null, error: null, checkedAt: 0, reinstall: false };
const emit = () => { bus.emit('update', { ...state }); return { ...state }; };

/** "1.10.2" > "1.9.0" */
function newer(a, b) {
  const p = (v) => String(v).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
/** The number of the installed package's own files (boot.js, helper, config.xml). */
const shell = () => (typeof window !== 'undefined' && window.__wtShell) || 1;
const failed = () => { try { return localStorage.getItem('wt.badVersion'); } catch (_) { return null; } };

async function check() {
  if (state.status === 'downloading') return { ...state };
  state.status = 'checking';
  state.error = null;
  emit();
  try {
    const rel = await http.json(api(), { headers: { Accept: 'application/vnd.github+json' }, totalMs: 20000 });
    state.checkedAt = Date.now();
    const version = String(rel.tag_name || '').replace(/^v/i, '');
    const asset = (rel.assets || []).find((a) => a.name === 'wisetv-app.json');
    if (version && asset && newer(version, device.version) && version !== failed()) {
      state.latest = { version, notes: (rel.body || '').trim(), url: asset.browser_download_url, sha256: String(asset.digest || '').replace(/^sha256:/, '') };
      state.status = 'available';
      log.i(`update available ${version} (running ${device.version})`);
    } else {
      state.latest = null;
      state.status = 'current';
    }
  } catch (e) {
    state.status = 'error';
    state.error = e instanceof http.HttpError && e.status === 403 ? 'GitHub is busy. Try again in an hour.' : `Couldn't check for updates: ${e.message}`;
    log.i(`update check failed: ${e.message}`);
  }
  return emit();
}

function store(app) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('wisetv-code', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('code');
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const t = r.result.transaction('code', 'readwrite');
      t.objectStore('code').put(app, 'app');
      t.oncomplete = () => { r.result.close(); resolve(); };
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    };
  });
}
async function install() {
  if (!state.latest || state.status === 'downloading') return { ...state };
  state.status = 'downloading';
  emit();
  try {
    const text = await http.text(state.latest.url, { totalMs: 120000 });
    if (state.latest.sha256 && crypt.hex(await crypt.sha256(crypt.utf8(text))) !== state.latest.sha256) throw new Error('the download was damaged');
    const app = JSON.parse(text);
    if (app.version !== state.latest.version || !app.js || !app.css) throw new Error("the download isn't a WiseTV update");
    if (app.shell > shell()) {
      state.status = 'available';
      state.reinstall = true;
      return emit();
    }
    await store({ version: app.version, js: app.js, css: app.css });
    localStorage.setItem('wt.code', app.version);
    log.i(`update ${app.version} ready`);
    log.saveNow();
    location.reload();
  } catch (e) {
    state.status = 'error';
    state.error = `The update didn't work: ${e.message}`;
    log.i(`update failed: ${e.message}`);
  }
  return emit();
}

module.exports = { state, check, install, newer };
