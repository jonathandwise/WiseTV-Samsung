/* WiseTV's helper on the TV: lets a phone or computer at home open WiseTV's page (add a playlist, back up and
 * restore) while a WiseTV screen shows its address. A Samsung TV app can't be a web server itself; this small
 * background program can. It knows nothing about playlists: it hands each request to the app and sends back
 * the app's answer. Nothing is served unless the app is asking for it.
 *
 * Runs on the TV's own Node.js: 4.4.3 on 2019 sets, so only old JavaScript (ES5) and no Buffer.from. It is part of the
 * installed package: a change here only reaches TVs when WiseTV is installed again (see CLAUDE.md). */
'use strict';
var http = require('http');

var PORT = 8977;
var MAX_BODY = 9 * 1024 * 1024;
var session = null; /* { secret, host, seen, waiting: [requests for the app], open: { id: response } } */
var counter = 0;
var server = null;

function send(res, status, type, body, headers) {
  var h = { 'Content-Type': type, 'Cache-Control': 'no-store', Connection: 'close', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
  var k;
  for (k in headers || {}) if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
  try { res.writeHead(status, h); res.end(body, 'utf8'); } catch (e) { /* the other side hung up */ }
}
function page(res, status, title, text) {
  send(res, status, 'text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WiseTV</title>' +
    '<body style="font-family:sans-serif;background:#0d1015;color:#e8edf2;padding:24px"><h2>' + title + '</h2><p>' + text + '</p>');
}
function json(res, status, o) {
  /* Only the TV itself gets these (see fromTv), and the app's page has no web address of its own. */
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(o), { 'Access-Control-Allow-Origin': '*' });
}
function fromTv(req) {
  var a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function end() {
  var s = session;
  var id;
  session = null;
  if (s) for (id in s.open) page(s.open[id], 503, 'Not open', 'Open this screen in WiseTV on the TV again.');
}
/* The app asks every second or so. When it stops, the screen was left or WiseTV closed. */
function alive() {
  if (session && Date.now() - session.seen > 20000) end();
  return !!session;
}
function read(req, res, then) {
  var parts = [];
  var size = 0;
  var over = false;
  req.on('data', function (c) {
    size += c.length;
    if (size > MAX_BODY) { over = true; parts = []; } else parts.push(c);
  });
  req.on('end', function () { then(over ? null : Buffer.concat(parts).toString('utf8')); });
  req.on('error', function () { then(null); });
}

function app(req, res, path) {
  if (path === '/app/ping') return json(res, 200, { wisetv: 1 });
  return read(req, res, function (body) {
    var o;
    var r;
    try { o = JSON.parse(body); } catch (e) { return json(res, 400, {}); }
    if (path === '/app/open') {
      end();
      session = { secret: String(o.secret), host: String(o.host), seen: Date.now(), waiting: [], open: {} };
      return json(res, 200, { ok: true });
    }
    if (!alive() || o.secret !== session.secret) return json(res, 403, {});
    session.seen = Date.now();
    if (path === '/app/poll') {
      r = session.waiting;
      session.waiting = [];
      return json(res, 200, { requests: r });
    }
    if (path === '/app/answer') {
      r = session.open[o.id];
      delete session.open[o.id];
      if (r) send(r, o.status || 200, o.type || 'text/html; charset=utf-8', String(o.body), o.headers);
      return json(res, 200, {});
    }
    if (path === '/app/close') { end(); return json(res, 200, {}); }
    return json(res, 404, {});
  });
}

function handle(req, res) {
  var path = String(req.url).split('?')[0];
  var id;
  var s;
  if (path.indexOf('/app/') === 0) {
    /* (Nor for a website open in the TV's browser: those send where they're from.) */
    if (!fromTv(req) || /^https?:/.test(req.headers.origin || '')) return page(res, 403, 'No', 'This part is for the TV only.');
    if (req.method === 'OPTIONS') return send(res, 204, 'text/plain', '', { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST' });
    return app(req, res, path);
  }
  if (!alive()) return page(res, 503, 'Not open', 'On the TV, open the WiseTV screen that shows this address, then load this page again.');
  /* Only by the address on the screen: another website can't point its own name at the TV. */
  if (req.headers.host !== session.host) return page(res, 403, 'Wrong address', 'Type the address exactly as the TV shows it.');
  if (req.method !== 'GET' && req.method !== 'POST') return page(res, 405, 'No', '');
  s = session;
  if (Object.keys(s.open).length > 20) return page(res, 503, 'Busy', 'Try again in a moment.');
  return read(req, res, function (body) {
    if (session !== s) return page(res, 503, 'Not open', 'Open this screen in WiseTV on the TV again.');
    id = String(++counter);
    s.open[id] = res;
    res.on('close', function () { delete s.open[id]; });
    s.waiting.push({ id: id, method: req.method, path: path, cookie: req.headers.cookie || '', body: body || '', tooBig: body === null });
  });
}

function start() {
  if (server) return;
  server = http.createServer(handle);
  server.on('error', function () { server = null; setTimeout(start, 3000); });
  server.listen(PORT);
}

/* The TV calls these; run by hand (tests), it starts by itself. */
module.exports.onStart = start;
module.exports.onRequest = start;
module.exports.onStop = function () { end(); if (server) { server.close(); server = null; } };
start();
