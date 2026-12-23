'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const nodeHttp = require('node:http');
require('./helpers');
const epg = require('../src/engine/epg');
const http = require('../src/engine/http');
const catchup = require('../src/engine/catchup');
const subtitles = require('../src/engine/subtitles');
const updater = require('../src/engine/updater');

async function read(xml, size, wants = () => true) {
  const out = { channels: [], programs: [] };
  const feed = epg.xmltvReader({ onChannel: (id, names) => out.channels.push([id, names]), wants, onProgram: async (p) => { out.programs.push(p); } });
  for (let i = 0; i < xml.length; i += size) await feed(xml.slice(i, i + size));
  return out;
}
const GUIDE = `<?xml version="1.0"?><!DOCTYPE tv SYSTEM "xmltv.dtd"><tv><channel id="a.us"><display-name lang="en">A &amp; B</display-name><display-name>AB</display-name><icon src="x"/></channel><channel id='c'/>
<programme start="20261225200000 -0500" stop="20261225210000 -0500" channel="a.us"><title lang="en">Tom &amp; Jerry&#39;s &#x1F600;</title><sub-title><![CDATA[Cats & <dogs>]]></sub-title><desc>One
two</desc><category>Kids</category><icon src="http://x/i.png?a=1&amp;b=2" /><episode-num system="xmltv_ns">1.4.0/1</episode-num><episode-num system="dd_progid">EP123</episode-num><new/></programme>
<programme channel="a.us" start="202612260200"><title/></programme>
<programme start="20261226000000 +0000" stop="20261226010000 +0000" channel="skip"><title>No</title></programme><programme start="20261226010000 +0000" stop="20261226020000 +0000" channel="a.us"><title>Sloppy & unclosed</title>
<programme start="20261226020000 +0000" stop="20261226030000 +0000" channel="a.us"><title>Last</title></programme></tv>`;

test('the guide reads the same however it arrives', async () => {
  const whole = await read(GUIDE, 1e6, (id) => id !== 'skip');
  assert.deepEqual(whole.channels, [['a.us', ['A & B', 'AB']], ['c', []]]);
  assert.deepEqual(whole.programs.map((p) => p.title), ["Tom & Jerry's 😀", 'No title', 'Sloppy & unclosed', 'Last']);
  const [p, q] = whole.programs;
  assert.deepEqual([p.start, p.stop, p.subtitle, p.description, p.category, p.icon, p.episode, p.isNew], [Date.UTC(2026, 11, 26, 1), Date.UTC(2026, 11, 26, 2), 'Cats & <dogs>', 'One\ntwo', 'Kids', 'http://x/i.png?a=1&b=2', 'S2 E5', 1]);
  assert.equal(q.stop - q.start, 30 * 60000);
  for (const size of [1, 7, 64, 333]) assert.deepEqual(await read(GUIDE, size, (id) => id !== 'skip'), whole, `pieces of ${size}`);
});

test('lists are read entry by entry, zipped guides are unpacked, and broken ones are told apart', async () => {
  const list = [{ a: 1, t: 'x"y\\' }, { b: { c: [1, { d: '}' }] } }, { e: '😀 [{' }];
  const answers = {
    '/list': JSON.stringify(list), '/object': JSON.stringify({ 1: list[0], 2: list[1] }), '/empty': '[]', '/null': 'null', '/html': '<html>no</html>', '/cut': JSON.stringify(list).slice(0, -5),
    '/zip': Buffer.concat([zlib.gzipSync('Hello '.repeat(50000)), zlib.gzipSync('😀')]),
  };
  const server = nodeHttp.createServer((q, r) => {
    const b = Buffer.from(answers[q.url]);
    // In pieces that cut characters and escapes in two.
    let i = 0;
    const step = Math.max(1, Math.floor(b.length / 40));
    const next = () => { if (i >= b.length) { r.end(); return; } r.write(b.subarray(i, i + step)); i += step; setImmediate(next); };
    next();
  });
  await new Promise((d) => { server.listen(0, d); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const items = async (path) => { const out = []; await http.items(base + path, (x) => out.push(x)); return out; };
  assert.deepEqual(await items('/list'), list);
  assert.deepEqual(await items('/object'), [list[0], list[1]]);
  assert.deepEqual(await items('/empty'), []);
  assert.deepEqual(await items('/null'), []);
  await assert.rejects(items('/html'), SyntaxError);
  await assert.rejects(items('/cut'), SyntaxError);
  let text = '';
  await http.read(`${base}/zip`, async (t) => { text += t; });
  assert.equal(text.length, 300002);
  server.close();
});

test("catch-up addresses use the provider's clock, midnight included", () => {
  assert.equal(catchup.inZone(Date.UTC(2026, 11, 26, 5, 0), 'America/New_York'), '2026-12-26:00-00');
  assert.equal(catchup.inZone(Date.UTC(2026, 6, 1, 13, 5), 'America/New_York'), '2026-07-01:09-05');
  assert.equal(catchup.inZone(Date.UTC(2026, 6, 1, 13, 5), 'Nowhere/Else'), '2026-07-01:13-05');
});

test('subtitle files', () => {
  assert.deepEqual(subtitles.parse('\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hi</i>\r\nthere\r\n\r\n2\r\n00:01:00,000 --> 00:01:01,000\r\nBye'), [{ from: 1000, to: 2500, text: 'Hi\nthere' }, { from: 60000, to: 61000, text: 'Bye' }]);
  assert.deepEqual(subtitles.parse('WEBVTT\n\nx\n00:01.000 --> 00:02.000 align:start\nA &amp; B'), [{ from: 1000, to: 2000, text: 'A & B' }]);
  assert.deepEqual(subtitles.parse('[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:01.50,0:00:02.00,D,{\\i1}One, two\\Nthree'), [{ from: 1500, to: 2000, text: 'One, two\nthree' }]);
});

test('versions compare as numbers', () => {
  assert.ok(updater.newer('1.10.0', '1.9.9'));
  assert.ok(!updater.newer('1.9.9', '1.10.0'));
  assert.ok(!updater.newer('v1.0.0', '1.0.0'));
});
