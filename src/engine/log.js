'use strict';
// The last few hundred log lines, kept on the TV (Settings > Log): there's no other way to look inside.
// Never log addresses or logins here.
const KEY = 'wt.log';
const MAX = 400;
let lines = [];
let timer = null;
const ls = typeof localStorage === 'undefined' ? null : localStorage;
try { lines = JSON.parse((ls && ls.getItem(KEY)) || '[]'); } catch (_) { lines = []; }
const pad = (n) => String(n).padStart(2, '0');
function saveNow() {
  clearTimeout(timer);
  timer = null;
  try { if (ls) ls.setItem(KEY, JSON.stringify(lines.slice(-200))); } catch (_) { /* full: the log is the least of it */ }
}
function i(msg) {
  const d = new Date();
  const line = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${String(msg).slice(0, 400)}`;
  lines.push(line);
  if (lines.length > MAX) lines = lines.slice(-MAX);
  if (typeof process === 'undefined' || !process.env || !process.env.WISETV_QUIET) console.log(line);
  if (!timer && ls) timer = setTimeout(saveNow, 5000);
}
module.exports = { i, saveNow, all: () => lines.slice() };
