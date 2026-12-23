'use strict';
// The engine running in Node: a pretend provider, the TV's web requests made with Node's, and storage in memory.
process.env.WISETV_QUIET = '1';
const http = require('http');

global.window = global;
global.XMLHttpRequest = class {
  constructor() { this.h = {}; this.readyState = 0; this.status = 0; this.ac = new AbortController(); }
  open(m, u) { this.m = m; this.u = u; }
  setRequestHeader(k, v) { this.h[k] = v; }
  abort() { this.ac.abort(); }
  send(body) {
    fetch(this.u, { method: this.m, headers: this.h, body: body || undefined, signal: this.ac.signal }).then(async (r) => {
      this.status = r.status;
      this.readyState = 2;
      if (this.onreadystatechange) this.onreadystatechange();
      if (this.ac.signal.aborted) return;
      this.responseText = await r.text();
      if (this.onload) this.onload();
    }).catch(() => { if (this.onerror && !this.ac.signal.aborted) this.onerror(); });
  }
};
const store = {};
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };

const HOUR = 3600000;
const stamp = (ms) => `${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14)} +0000`;

/** What the provider sends: change it between updates. */
const tv = {
  channels: [
    { stream_id: 1, name: 'ESPN SD', num: 1, category_id: '1', epg_channel_id: 'espn' },
    { stream_id: 2, name: 'ESPN FHD', num: 2, category_id: '1', epg_channel_id: 'espn' },
    { stream_id: 3, name: 'CNN', num: 3, category_id: '2' },
  ],
  groups: [{ category_id: '1', category_name: 'Sports' }, { category_id: '2', category_name: 'News' }],
  movies: [{ stream_id: 9, name: 'A Movie', category_id: '5', added: '1700000000' }],
  series: [{ series_id: 7, name: 'A "Quoted\\" {Series}', category_id: '6' }],
  guide: [], // { start, stop, title } on "espn"
  guideWorks: true,
  requests: [],
};
async function start() {
  const server = http.createServer((q, r) => {
    const x = new URL(q.url, 'http://x');
    const send = (o) => r.end(JSON.stringify(o));
    tv.requests.push(x.pathname);
    if (x.pathname === '/xmltv.php') {
      if (!tv.guideWorks) { r.statusCode = 500; return r.end(); }
      return r.end(`<tv><channel id="espn"/><channel id="cnn.us"><display-name>CNN HD</display-name></channel>${tv.guide.map((p) => `<programme channel="${p.channel || 'espn'}" start="${stamp(p.start)}" stop="${stamp(p.stop)}"><title>${p.title}</title></programme>`).join('')}</tv>`);
    }
    if (x.pathname === '/list.m3u') return r.end(tv.m3u);
    if (x.pathname !== '/player_api.php') { r.statusCode = 404; return r.end(); }
    switch (x.searchParams.get('action')) {
      case null: return send({ user_info: { auth: 1, status: 'Active', max_connections: '1', active_cons: '0' }, server_info: { timezone: 'UTC' } });
      case 'get_live_categories': return send(tv.groups);
      case 'get_live_streams': return send(tv.channels);
      case 'get_vod_categories': return send([{ category_id: '5', category_name: 'Action' }]);
      case 'get_vod_streams': return send(tv.movies);
      case 'get_series_categories': return send([{ category_id: '6', category_name: 'Drama' }]);
      case 'get_series': return send(tv.series);
      default: return send([]);
    }
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  server.unref();
  await require('../src/engine/db').open(require('../src/engine/disk').memory());
  require('../src/engine/settings').load();
  return `http://127.0.0.1:${server.address().port}`;
}
module.exports = { tv, start, HOUR, stamp };
