#!/usr/bin/env bash
# Tests WiseTV in the web engines around a 2019 Samsung TV's (Chromium 63): Electron 2 has 61, Electron 3 has 66.
#   ci/e2e/run.sh <folder with electron> [output folder]     ONLY="movies" runs just the steps with that in their name
# HELPER=<node 4> runs the TV's helper on a Node as old as the TV's.
set -uo pipefail
cd "$(dirname "$0")/../.."
E="$(realpath "$1")"; OUT="${2:-ci/out}"; PORT="${PORT:-8080}"
[ -d ci/media ] || bash ci/make_media.sh ci/media
node build.js || exit 1
rm -rf "$OUT" ci/media/wisetv-app.json; mkdir -p "$OUT"
python3 ci/mock_server.py ci/media "$PORT" > "$OUT/server.txt" 2>&1 & S=$!
"${HELPER:-node}" -e 'require("./tizen/service.js")' & H=$!
trap 'kill $S $H 2>/dev/null' EXIT
sleep 1
PROFILE="$(mktemp -d)"
export LD_LIBRARY_PATH="$E:${LD_LIBRARY_PATH:-}" OUT="$(realpath "$OUT")" MOCK="http://127.0.0.1:$PORT" DIST="$PWD/dist" MEDIA="$PWD/ci/media" PROFILE
xvfb-run -a -s "-screen 0 1920x1080x24" "$E/electron" --no-sandbox ci/e2e/main.js 2>&1 | grep --line-buffered -v 'ERROR:\|Gtk\|dbus\|libva\|^$'
exit "${PIPESTATUS[0]}"
