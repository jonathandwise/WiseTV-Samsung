'use strict';
// The page a phone or computer at home opens to add a playlist or to save and restore a backup. The TV's helper
// (tizen/service.js) passes requests on; every page is made here. As on Fire TV: adding a playlist needs nothing
// more than the address on the screen; backups can hold logins, so those ask for the PIN shown on the TV first.
const crypt = require('./crypt');
const device = require('./device');
const http = require('./http');
const log = require('./log');

const PORT = 8977;
const MAX_TRIES = 5;
const service = () => device.testing('service') || `http://127.0.0.1:${PORT}`;
const ask = async (path, body) => { const r = await http.request(`${service()}${path}`, { method: 'POST', body: JSON.stringify(body), totalMs: 15000 }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return JSON.parse(r.text); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ the helper

const running = async () => { try { return JSON.parse(await http.text(`${service()}/app/ping`, { totalMs: 2000 })).wisetv === 1; } catch (_) { return false; } };
/** 2025 and newer TVs start a helper through a module of their own. */
function startNew(id) {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    const done = (ok) => { clearTimeout(t); s.remove(); resolve(ok); };
    const t = setTimeout(() => done(false), 3000);
    window.__wtService = (Service) => { try { new Service(id).start(); done(true); } catch (e) { log.i(`helper: ${e.name}`); done(false); } };
    s.type = 'module';
    s.onerror = () => done(false);
    s.textContent = "import { Service } from 'wrt:service'; window.__wtService(Service);";
    document.head.appendChild(s);
  });
}
async function ensureRunning() {
  if (await running()) return true;
  const t = device.api();
  if (!t) return false;
  try {
    const id = `${t.application.getCurrentApplication().appInfo.packageId}.Helper`;
    if (!(parseFloat(device.tizen()) >= 9 && await startNew(id))) {
      await new Promise((resolve, reject) => t.application.launchAppControl(new t.ApplicationControl('http://tizen.org/appcontrol/operation/service'), id, resolve, reject));
    }
  } catch (e) { log.i(`helper didn't start: ${e.name} ${e.message}`); }
  for (let i = 0; i < 12; i++) { if (await running()) return true; await wait(500); }
  log.i('helper: no answer');
  return false;
}

// ------------------------------------------------------------------ pages

const STYLE = `body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0d1015;color:#e8edf2;margin:0;padding:24px}
.card{max-width:520px;margin:0 auto 18px;background:#151a21;border:1px solid #2a313b;border-radius:14px;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:0 0 4px}p{color:#8c96a4;margin:0 0 18px;line-height:1.4}a{color:#2ec4e6}
label{display:block;font-size:13px;color:#8c96a4;margin:14px 0 6px}
input{width:100%;box-sizing:border-box;padding:12px;border-radius:8px;border:1px solid #2a313b;background:#0d1015;color:#e8edf2;font-size:16px}
.tabs{display:flex;gap:8px;margin-bottom:6px}.tabs label{flex:1;margin:0;text-align:center;padding:10px;border:1px solid #2a313b;border-radius:8px;cursor:pointer;color:#e8edf2;font-size:15px}
#t1:checked~.tabs label[for=t1],#t2:checked~.tabs label[for=t2]{border-color:#2ec4e6;color:#2ec4e6;font-weight:600}
button{margin-top:22px;width:100%;padding:14px;border:0;border-radius:8px;background:#2ec4e6;color:#000;font-size:17px;font-weight:600}
button.plain{margin-top:10px;background:none;border:1px solid #2a313b;color:#e8edf2;font-weight:400;font-size:15px}
.warn{color:#f5a623}.pin{font-size:26px;letter-spacing:8px;text-align:center}.hint{font-size:13px;margin:10px 0 0}
.m3u{display:none}#t2:checked~.fields .m3u{display:block}#t2:checked~.fields .xt{display:none}pre{white-space:pre-wrap;word-break:break-word;font-size:12px}`;
const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const html = (content, title = 'WiseTV') => ({ body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body>${content}</body></html>` });
const warn = (t) => (t ? `<p class="warn">${escape(t)}</p>` : '');
const go = (to, headers = {}) => ({ status: 303, body: '', headers: { ...headers, Location: to } });
const PLAIN = 'autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"';
const form = (body) => {
  const o = {};
  for (const part of body.split('&')) {
    const i = part.indexOf('=');
    if (i > 0) try { o[decodeURIComponent(part.slice(0, i).replace(/\+/g, ' '))] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' ')); } catch (_) { /* skip it */ }
  }
  return o;
};

const ADD = `<div class="card"><h1>Add a playlist to WiseTV</h1><p>Fill this in and press Add. Your TV will continue on its own.</p>
<form method="post" action="/add"><input type="radio" name="type" value="xtream" id="t1" checked hidden><input type="radio" name="type" value="m3u" id="t2" hidden>
<div class="tabs"><label for="t1">Xtream Codes</label><label for="t2">M3U link</label></div><div class="fields">
<label>Playlist name (optional)</label><input name="name" autocomplete="off">
<div class="xt"><label>Server address</label><input name="server" placeholder="http://example.com:8080" ${PLAIN}><label>Username</label><input name="username" ${PLAIN}><label>Password</label><input name="password" ${PLAIN}></div>
<div class="m3u"><label>M3U link</label><input name="url" placeholder="http://…" ${PLAIN}></div>
<label>Extra TV guide (XMLTV) link (optional)</label><input name="epgUrl" ${PLAIN}></div><button type="submit">Add playlist</button></form></div>`;

/** The page for adding a playlist. `onAdd`: { type, name, server, username, password, url, epgUrl }. */
function addPages({ onAdd }) {
  return async (req) => {
    if (req.method !== 'POST' || req.path !== '/add') return html(ADD, 'WiseTV setup');
    onAdd(form(req.body));
    return html('<div class="card"><h1>Sent to your TV</h1><p>Look at the TV: WiseTV is checking the details and loading your channels. You can close this page.</p></div>');
  };
}

/** The pages for saving and restoring a backup, behind a PIN. `backup`: backup.js. */
function backupPages({ backup, pin, onLockedOut, onSaved, onRestore }) {
  const token = crypt.hex(crypt.random(16));
  let wrong = 0;
  let summary = null; // of the backup that was sent, until it's restored
  const day = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const pinPage = (problem) => html(`<div class="card"><h1>WiseTV backup</h1><p>Type the PIN shown on the TV.</p>${warn(problem)}<form method="post" action="/pin"><input class="pin" name="pin" inputmode="numeric" autocomplete="off" maxlength="7" autofocus><button type="submit">Continue</button></form></div>`);
  const lockedOut = () => html('<div class="card"><h1>Too many wrong PINs</h1><p>On the TV, choose <b>New PIN</b>, then open this page again.</p></div>');
  const home = (problem) => html(`<div class="card"><h2>Save a backup</h2><p>Saves this TV's playlists, favorites, hidden groups and settings in a file on this device. Your Plex sign-in isn't included.</p>
<form method="post" action="/backup"><label>Backup password (optional)</label><input name="password" ${PLAIN}>
<p class="hint">With a password, your playlist logins are saved too, locked with it. Without one they're left out, and you type them again when you restore. WiseTV can't recover a forgotten backup password.</p><button type="submit">Save a backup</button></form>
<p class="hint">If your browser warns that the download isn't secure, you can keep it: the file comes straight from your TV over your home network.</p></div>
<div class="card"><h2>Restore a backup</h2><p>From this TV, or from WiseTV on another TV, a phone or a PC.</p>${warn(problem)}
<form id="r" method="post" action="/restore"><label>Backup file</label><input type="file" id="f" required><input type="hidden" name="file" id="t"><button type="submit">Continue</button></form>
<script>document.getElementById('r').addEventListener('submit',function(e){var t=document.getElementById('t'),f=document.getElementById('f').files[0],r;if(t.value||!f)return;e.preventDefault();r=new FileReader();r.onload=function(){t.value=r.result;e.target.submit()};r.readAsText(f)})</script></div>
<div class="card"><p style="margin:0">Something not working? <a href="/log">See this TV's log</a>.</p></div>`);
  const review = (problem) => {
    const from = `From ${escape(summary.device)}, ${day(summary.created)}: ${escape(summary.contents)}.`;
    if (summary.locked) {
      return html(`<div class="card"><h1>Restore a backup</h1><p>${from}</p>${warn(problem)}<form method="post" action="/unlock"><label>Backup password</label><input name="password" ${PLAIN} autofocus>
<button type="submit">Continue</button><button class="plain" type="submit" name="skip" value="1">I don't have it: continue without the logins</button></form></div>`);
    }
    const fields = summary.needLogin.map((p) => (p.type === 'xtream'
      ? `<label>${escape(p.name)}: username</label><input name="u${p.index}" ${PLAIN}><label>${escape(p.name)}: password</label><input name="p${p.index}" ${PLAIN}>`
      : `<label>${escape(p.name)}: M3U link</label><input name="l${p.index}" ${PLAIN}>`)).join('');
    return html(`<div class="card"><h1>Restore a backup</h1><p>${from}</p><p>Favorites and hidden groups of the playlists in this backup are replaced by the saved ones. Everything else on the TV stays.</p>
<form method="post" action="/go">${fields ? '<p>This backup came without some logins. Type them here, or leave one empty to skip that playlist.</p>' : ''}${fields}<button type="submit">Restore to the TV</button></form></div>`);
  };

  return async (req) => {
    const post = req.method === 'POST';
    if (!req.cookie.split(';').some((c) => c.trim() === `wisetv=${token}`)) {
      if (wrong >= MAX_TRIES) return lockedOut();
      if (!post || req.path !== '/pin') return pinPage();
      if ((form(req.body).pin || '').replace(/\D/g, '') === pin) { wrong = 0; return go('/', { 'Set-Cookie': `wisetv=${token}; Path=/; HttpOnly; SameSite=Strict` }); }
      if (++wrong >= MAX_TRIES) { onLockedOut(); return lockedOut(); }
      return pinPage("That isn't the PIN on the TV.");
    }
    if (!post) {
      if (req.path === '/log') return html(`<div class="card"><h1>WiseTV log</h1><pre>${escape(log.all().join('\n'))}</pre></div>`);
      if (req.path !== '/') return go('/');
      summary = null;
      return home();
    }
    const f = form(req.body);
    switch (req.path) {
      case '/backup': {
        const text = await backup.make(f.password || '', device.version);
        onSaved();
        const d = new Date();
        const name = `WiseTV-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
        return { body: text, type: 'application/json', headers: { 'Content-Disposition': `attachment; filename="${name}"` } };
      }
      case '/restore':
        if (req.tooBig) return home('That file is too big to be a WiseTV backup.');
        if (!f.file) return home('Choose a backup file first.');
        try { summary = backup.open(f.file); } catch (e) { return home(e.message); }
        return review();
      case '/unlock':
        if (!summary) return go('/');
        try { summary = await backup.unlock(f.skip ? null : f.password || ''); } catch (e) { return review(e.message); }
        return review();
      case '/go': {
        if (!summary) return go('/');
        const typed = {};
        for (const { index, type } of summary.needLogin) {
          if (type === 'xtream' && (f[`u${index}`] || '').trim()) typed[index] = { username: f[`u${index}`].trim(), password: (f[`p${index}`] || '').trim() };
          else if (type !== 'xtream' && (f[`l${index}`] || '').trim()) typed[index] = { url: f[`l${index}`].trim() };
        }
        summary = null;
        onRestore(typed);
        return html('<div class="card"><h1>Sent to your TV</h1><p>Look at the TV: WiseTV is putting everything back. You can close this page.</p></div>');
      }
      default: return go('/');
    }
  };
}

const newPin = () => { const n = crypt.random(4); return String(((n[0] << 24 | n[1] << 16 | n[2] << 8 | n[3]) >>> 0) % 1000000).padStart(6, '0'); };

// ------------------------------------------------------------------ open while a screen is

let current = 0;
/** Opens the page and returns the address to show, or null when this TV can't. `pages`: async (request) -> answer. */
async function open(pages) {
  const mine = ++current;
  const ip = device.testing('ip') || device.ip();
  if (!ip || ip === '0.0.0.0' || !await ensureRunning() || mine !== current) return null;
  const secret = crypt.hex(crypt.random(16));
  const host = `${ip}:${PORT}`;
  try { await ask('/app/open', { secret, host }); } catch (e) { log.i(`phone page: ${e.message}`); return null; }
  log.i('phone page open');
  (async () => {
    let failures = 0;
    while (mine === current && failures < 10) {
      try {
        const { requests } = await ask('/app/poll', { secret });
        failures = 0;
        for (const r of requests) {
          let a;
          try { a = await pages(r); } catch (e) { log.i(`phone page failed: ${e.message}`); a = { status: 500, ...html('<div class="card"><h1>Something went wrong</h1><p>Go back and try again.</p></div>') }; }
          await ask('/app/answer', { secret, id: r.id, ...a });
        }
      } catch (_) { failures++; }
      await wait(700);
    }
    ask('/app/close', { secret }).catch(() => {});
  })();
  return `http://${host}`;
}
/** After a moment, so the last page still reaches the phone. */
function close() { const mine = current; setTimeout(() => { if (mine === current) current++; }, 2500); }

module.exports = { open, close, addPages, backupPages, newPin };
