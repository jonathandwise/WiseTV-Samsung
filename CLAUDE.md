# WiseTV for Samsung TVs

Samsung (Tizen) version of WiseTV: a web app that plays through the TV's own player (AVPlay). Owner: Jonathan. His TV is a
QN65Q80RAFXZA: 2019, Tizen 5.0, web engine Chromium 63. Others use it too, each on their own TV. Installed with Apps2Samsung
(`docs/SETUP.md`); after that installed copies update themselves from the latest release of this repo.

## Releasing an update
1. Make the change; `npm test` and `ci/e2e/run.sh` (see Testing).
2. Bump `version` in `package.json` (semver; patch for fixes, minor for features).
3. Add a `## <version>` section at the top of `CHANGELOG.md`: short, plain-language bullets (shown in the app's update dialog).
4. Commit and push to `main`. "Test and release" tests it and publishes release `v<version>` with the package (`.wgt`, not signed:
   the installer signs it for each TV) and `wisetv-app.json`, the update installed copies download. Never re-use a published version.

**An update only replaces `app.js` and `app.css`.** `tizen/` (config.xml, index.html, boot.js, service.js, pictures) reaches a TV only by
installing the package again, by hand, on every TV. Avoid changing it. If it's needed, raise `SHELL` in `build.js`: WiseTV then tells
people to install again instead of updating. `boot.js` starts the newest copy and goes back to the installed one if it fails twice.

To try something without releasing it, push a branch named `test/...`: the run keeps the package (Artifacts).

## Old TVs: what may be used
- The app: JavaScript that esbuild can bring down to Chromium 56, and only browser features that old. No ResizeObserver,
  AbortController, `gap` in flexbox, `inset`, `aspect-ratio`, `min()`, `:focus-visible`... `test/compat.test.js` checks; missing
  small functions are in `src/engine/polyfills.js`. Stay on Preact 10 (11 needs newer engines).
- `tizen/service.js` runs on the TV's Node.js, 4.4.3 in 2019: ES5, one file, no `Buffer.from`. `tizen/boot.js` is ES5 too.
- CSS is written in px for 1920x1080; the build turns px into rem.

## AVPlay (`src/engine/playback.js`)
It throws or misbehaves when called in the wrong state. After `prepareAsync` or `seekTo`, call nothing until it answers. `seekTo` fails
before `play()` on many model years. After a seek it goes on telling the old position for a while. The picture is *behind* the page: the page leaves a hole
(`src/ui/video.js`), and `setDisplayRect` is always in 1920x1080 points. No DTS or TrueHD sound. Subtitle files are drawn by WiseTV itself.
What the TV's player says in Settings > Log (`player error ...`) is the first thing to ask for when something doesn't play.

## Layout
- `src/engine/`: the Windows app's `src/main/`, file for file where possible. `xtream.js`, `m3u.js`, `catchup.js`, `plex.js`, `backupfile.js`
  and `presets.js` are the same code with small changes: bring fixes over both ways. Different here: `db.js` + `disk.js` (IndexedDB; small
  lists in memory), `epg.js` (its own fast reader), `http.js`, `crypt.js`, `playback.js`, `device.js` (Samsung's APIs), `phone.js` (pages for a
  phone: add a playlist, backup), `updater.js`.
- `src/ui/`: screens. `keys.js` (the remote; holding OK = Options), `components.jsx` (`List` draws only what's on screen), `guide.jsx`, `player.jsx`...
- `tizen/service.js`: the helper that lets a phone open those pages. It only passes requests on; nothing is served unless a screen is asking.

## Testing (Linux)
- `npm test`: the engine against a pretend provider, the readers, the cryptography, what old TVs can run.
- `ci/e2e/run.sh <electron 2.0.18 or 3.1.13 folder>`: the whole app in Chromium 61 or 66 with a pretend Samsung TV (`ci/e2e/tv.js`: remote,
  strict AVPlay) and a pretend provider and Plex (`ci/mock_server.py`). Screenshots and `report.txt` in `ci/out`. The binaries come from
  Electron's GitHub releases; needs Xvfb, GTK 2, and `libgconf-2.so.4` (gone from newer Linux: an empty stand-in with its functions will do).
- There's no real TV here. Anything about AVPlay, installing or the remote is only sure once Jonathan has tried it.

## WiseTV is one app on four devices (read this before any change)

Jonathan thinks of WiseTV as **one app in four forms**, each in its own repo:

| Device | Repo | Built with |
|---|---|---|
| Fire TV (remote control) | `jonathandwise/wisetv` (private; releases go to the public `jonathandwise/wisetv-releases`) | Kotlin, Compose for TV, Media3, Room |
| Windows (mouse and keyboard) | `jonathandwise/WiseTV-PC` | Electron, Preact, mpv, node:sqlite |
| Phone (touch) | `jonathandwise/WiseTV-mobile` | Kotlin, Compose, Media3, Room |
| Samsung TV (remote control) | `jonathandwise/WiseTV-Samsung` | Tizen web app: Preact, AVPlay, IndexedDB |

Fire TV and Phone share most of their data, Plex and player code (`data/`, `player/`), file for file;
Windows is a JavaScript port of the same logic (`src/main/`), and Samsung is a port of the Windows one
(`src/engine/`, the same file names).

**For every change Jonathan asks for, in any of the four:**
1. Decide which devices it applies to, and say so in one line before starting ("all four", "Fire TV and
   Phone", "Windows only: mouse handling"). Bug fixes in shared logic (Xtream, M3U, TV guide parsing, Plex,
   search, playback queue, connection limit) go to **all four** unless there's a reason not to.
2. If the other repos aren't open in this session, attach them (`add_repo`) and make the change there too,
   or tell Jonathan which repos still need it. Never leave a shared fix in only one version silently.
3. Respect the differences that are on purpose (listed in `FEATURES.md` with reasons): no recording on the
   phone; Chromecast and background audio only on the phone; Dolby passthrough only on Fire TV; Windows
   plays through mpv, so the Android decoder workarounds don't apply there; no recording or timeshift on Samsung.
4. Update `FEATURES.md` in **all four repos** (it's the same file in each) when a feature or fix lands, or
   when one is deliberately left out of a device.
5. Release each changed app the way its own section of this file says, with a plain-language changelog.

Wording in the apps: American English ("program", "canceled", "favorite").
