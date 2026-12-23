/* Starts WiseTV: the newest copy of its code there is. That's the one in the installed package, or a newer one that
 * WiseTV downloaded (see src/engine/updater.js). A downloaded copy that doesn't get going twice in a row is dropped and
 * the installed one starts instead. Part of the installed package: see CLAUDE.md before changing it. */
(function () {
  'use strict';
  var installed = window.__wtInstalled;
  var ls = window.localStorage;
  var started = false;
  function newer(a, b) {
    var x = String(a).split('.');
    var y = String(b).split('.');
    var i;
    for (i = 0; i < 3; i++) if ((+x[i] || 0) !== (+y[i] || 0)) return (+x[i] || 0) > (+y[i] || 0);
    return false;
  }
  function own() {
    var l;
    var s;
    if (started) return;
    started = true;
    l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'app.css';
    document.head.appendChild(l);
    s = document.createElement('script');
    s.src = 'app.js';
    document.body.appendChild(s);
  }
  function drop(version) {
    try {
      ls.setItem('wt.badVersion', version);
      ls.removeItem('wt.code');
      ls.removeItem('wt.tries');
    } catch (e) { /* nothing more to do */ }
  }
  function downloaded(app) {
    var css;
    var s;
    if (started) return;
    started = true;
    css = document.createElement('style');
    css.textContent = app.css;
    document.head.appendChild(css);
    s = document.createElement('script');
    s.textContent = app.js;
    document.body.appendChild(s);
  }
  /* Called by WiseTV once its screen is up. */
  window.__wtStarted = function () { try { ls.removeItem('wt.tries'); } catch (e) { /* fine */ } };

  var version = null;
  var tries = 0;
  try { version = ls.getItem('wt.code'); tries = Number(ls.getItem('wt.tries')) || 0; } catch (e) { /* no storage: the installed one */ }
  if (!version || !newer(version, installed)) { own(); return; }
  if (tries >= 2) { drop(version); own(); return; }
  try { ls.setItem('wt.tries', String(tries + 1)); } catch (e) { own(); return; }
  setTimeout(own, 5000); /* storage that never answers */
  try {
    var r = indexedDB.open('wisetv-code', 1);
    r.onupgradeneeded = function () { r.result.createObjectStore('code'); };
    r.onerror = own;
    r.onsuccess = function () {
      var g;
      try {
        g = r.result.transaction('code', 'readonly').objectStore('code').get('app');
        g.onerror = own;
        g.onsuccess = function () { if (g.result && g.result.version === version && g.result.js) downloaded(g.result); else own(); };
      } catch (e) { own(); }
    };
  } catch (e) { own(); }
}());
