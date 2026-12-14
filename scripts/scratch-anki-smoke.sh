#!/usr/bin/env bash
# Runs Lectern delivery end-to-end against a real, headless scratch Anki instance with AnkiConnect.
# Never touches the user's real Anki profile or port 8765.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${ANKI_SMOKE_PORT:-8766}"
if [ "$PORT" = "8765" ]; then
  echo "Refusing to use port 8765 (live AnkiConnect port). Pick an unused port via ANKI_SMOKE_PORT." >&2
  exit 1
fi

if [ -z "${ANKI_CONNECT_DIR:-}" ]; then
  if [ "$(uname -s)" = "Darwin" ]; then
    ANKI_CONNECT_DIR="$HOME/Library/Application Support/Anki2/addons21/2055492159"
  else
    ANKI_CONNECT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/Anki2/addons21/2055492159"
  fi
fi
AQT_VERSION="${ANKI_AQT_VERSION:-26.9.4}"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required to launch headless Anki (aqt==${AQT_VERSION})." >&2
  exit 1
fi

if [ ! -d "$ANKI_CONNECT_DIR" ]; then
  echo "AnkiConnect add-on not found at: $ANKI_CONNECT_DIR" >&2
  echo "Install AnkiConnect (code 2055492159) in Anki or set ANKI_CONNECT_DIR." >&2
  exit 1
fi

if ! python3 - "$PORT" <<'PY'
import socket, sys
port = int(sys.argv[1])
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
    if s.connect_ex(("127.0.0.1", port)) == 0:
        sys.exit(1)
PY
then
  echo "Port 127.0.0.1:$PORT is already in use; refusing to launch scratch Anki against an active listener." >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/lectern-anki-smoke.XXXXXX")"
ANKI_PID=""
cleanup() {
  if [ -n "$ANKI_PID" ]; then
    pkill -TERM -P "$ANKI_PID" 2>/dev/null || true
    kill -TERM "$ANKI_PID" 2>/dev/null || true
    for _ in $(seq 1 15); do
      kill -0 "$ANKI_PID" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$ANKI_PID" 2>/dev/null; then
      pkill -KILL -P "$ANKI_PID" 2>/dev/null || true
      kill -KILL "$ANKI_PID" 2>/dev/null || true
    fi
    wait "$ANKI_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

mkdir -p "$WORK/base/addons21" "$WORK/courses"
cp -R "$ANKI_CONNECT_DIR" "$WORK/base/addons21/2055492159"

# Patch both config.json and meta.json so AnkiConnect binds strictly to 127.0.0.1:$PORT.
python3 - "$WORK/base/addons21/2055492159" "$PORT" <<'PY'
import json
import sys
from pathlib import Path

addon_dir = Path(sys.argv[1])
port = int(sys.argv[2])

cfg_path = addon_dir / "config.json"
cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
cfg["webBindAddress"] = "127.0.0.1"
cfg["webBindPort"] = port
cfg_path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")

meta_path = addon_dir / "meta.json"
meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
meta_cfg = meta.get("config") if isinstance(meta.get("config"), dict) else {}
meta_cfg["webBindAddress"] = "127.0.0.1"
meta_cfg["webBindPort"] = port
meta["config"] = meta_cfg
meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
PY

export LOGNAME=lecternankismoke
export QT_QPA_PLATFORM=offscreen

uv run --with "aqt==${AQT_VERSION}" python - "$WORK/base" <<'PY'
import sys
from pathlib import Path
from aqt.profiles import ProfileManager

pm = ProfileManager(Path(sys.argv[1]))
pm.setupMeta()
pm.set_update_check(False)
pm.setLang("en_US")
if "test" not in pm.profiles():
    pm.create("test")
PY

uv run --with "aqt==${AQT_VERSION}" python -c "import sys, aqt; sys.argv = ['anki', '-b', sys.argv[1], '-p', 'test']; aqt.run()" "$WORK/base" >"$WORK/anki.log" 2>&1 &
ANKI_PID=$!

READY=0
for _ in $(seq 1 120); do
  if ! kill -0 "$ANKI_PID" 2>/dev/null; then
    echo "Headless Anki exited unexpectedly before AnkiConnect came up:" >&2
    tail -n 40 "$WORK/anki.log" >&2 || true
    exit 1
  fi
  if python3 - "$PORT" <<'PY' >/dev/null 2>&1
import json, sys, urllib.request
req = urllib.request.Request(
    f"http://127.0.0.1:{sys.argv[1]}",
    data=b'{"action":"version","version":6}',
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(req, timeout=1) as resp:
    data = json.loads(resp.read().decode("utf-8"))
assert data.get("error") is None and isinstance(data.get("result"), int)
PY
  then
    READY=1
    break
  fi
  sleep 0.5
done

if [ "$READY" -ne 1 ]; then
  echo "Timed out waiting for headless AnkiConnect on 127.0.0.1:$PORT:" >&2
  tail -n 40 "$WORK/anki.log" >&2 || true
  exit 1
fi

cd "$ROOT"
node packages/engine/eval/anki-smoke.ts "http://127.0.0.1:$PORT" "$WORK/courses"
