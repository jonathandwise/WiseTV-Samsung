'use strict';
// Old TVs: nothing newer than their web engine (Chromium 56) or Node (4.4) may slip in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

const file = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
require('node:child_process').execFileSync('node', [path.join(__dirname, '..', 'build.js')]);

test('the app is JavaScript of 2017', () => { acorn.parse(file('dist/app.js'), { ecmaVersion: 2017 }); });
test('the parts that run before it, and the helper, are ES5', () => { for (const f of ['tizen/boot.js', 'tizen/service.js']) acorn.parse(file(f), { ecmaVersion: 5 }); });
test('no newer browser features by name', () => {
  const src = fs.readdirSync(path.join(__dirname, '../src'), { recursive: true }).filter((f) => /\.jsx?$/.test(f) && !f.endsWith('polyfills.js')).map((f) => file(path.join('src', f))).join('\n');
  for (const bad of [/\bResizeObserver\b/, /\bAbortController\b/, /\ballSettled\b/, /\.replaceAll\(/, /\.replaceChildren\(/, /\bstructuredClone\b/, /\bqueueMicrotask\b/, /\bDisplayNames\b/, /\.finally\(/, /\.at\(-?\d/, /\bBigInt\b/, /for await/, /\.trimStart\(/, /\.trimEnd\(/, /\.isConnected\b/]) assert.ok(!bad.test(src), String(bad));
});
test('nor in the libraries that are built in', () => {
  const js = file('dist/app.js').replace(/typeof queueMicrotask=="function"\?queueMicrotask/, ''); // (asked for first: fine)
  for (const bad of ['queueMicrotask', 'ResizeObserver', 'AbortController', 'structuredClone', 'BigInt', 'allSettled', 'replaceChildren']) assert.ok(!new RegExp(`\\b${bad}\\b`).test(js), bad);
});
test('no newer CSS', () => {
  const css = file('src/ui/app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const bad of [/[^-]gap:/, /\binset:/, /aspect-ratio/, /:focus-visible/, /\b(min|max|clamp)\(/, /:is\(|:where\(|:has\(/, /backdrop-filter/, /fit-content/]) assert.ok(!bad.test(css), String(bad));
});
