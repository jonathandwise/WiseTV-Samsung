'use strict';
// Builds WiseTV for Samsung TVs into dist/ (what goes in the package) and build/:
//   WiseTV-Samsung-<version>.wgt  the package to install (not signed: the installer signs it for each TV)
//   wisetv-app.json               the update installed copies download (see src/engine/updater.js)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const root = __dirname;
const { version } = require('./package.json');
/** Raise when tizen/boot.js, service.js, index.html or config.xml change: those only reach a TV by installing again. */
const SHELL = 1;

const dist = path.join(root, 'dist');
const build = path.join(root, 'build');
for (const d of [dist, build]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d); }

const js = esbuild.buildSync({
  entryPoints: [path.join(root, 'src/ui/app.jsx')], bundle: true, write: false, minify: true, format: 'iife', target: ['chrome56'], jsx: 'automatic', jsxImportSource: 'preact',
  define: { __VERSION__: JSON.stringify(version) }, platform: 'browser', external: ['crypto'], legalComments: 'none',
}).outputFiles[0].text;
const css = esbuild.transformSync(fs.readFileSync(path.join(root, 'src/ui/app.css'), 'utf8').replace(/(\d*\.?\d+)px\b/g, (_, n) => `${+(n / 10).toFixed(3)}rem`), { loader: 'css', minify: true, target: 'chrome56' }).code;
fs.writeFileSync(path.join(dist, 'app.js'), js);
fs.writeFileSync(path.join(dist, 'app.css'), css);

const fill = (s) => s.replace(/@VERSION@/g, version).replace(/@SHELL@/g, String(SHELL));
for (const f of ['index.html', 'config.xml']) fs.writeFileSync(path.join(dist, f), fill(fs.readFileSync(path.join(root, 'tizen', f), 'utf8')));
for (const f of ['boot.js', 'service.js', 'icon.png', 'logo_owl.png', 'logo_lockup_light.png']) fs.copyFileSync(path.join(root, 'tizen', f), path.join(dist, f));

fs.writeFileSync(path.join(build, 'wisetv-app.json'), JSON.stringify({ version, shell: SHELL, js, css }));
const wgt = path.join(build, `WiseTV-Samsung-${version}.wgt`);
execFileSync('zip', ['-q', '-X', '-r', wgt, '.'], { cwd: dist });
console.log(`WiseTV for Samsung ${version}: app ${Math.round(js.length / 1024)} KB, package ${Math.round(fs.statSync(wgt).size / 1024)} KB`);
