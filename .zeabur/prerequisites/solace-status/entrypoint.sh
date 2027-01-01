#!/bin/sh
# Gatus listens on :8081. PORT serves status.html and /hooks/stalwart, and passes the rest on to Gatus.
set -eu
umask 077

# An empty volume belongs to root, so the start gives it to gatus and goes on as that user.
if [ "$(id -u)" -eq 0 ]; then
	chown -R gatus:gatus /data
	exec su-exec gatus "$0" "$@"
fi

export GATUS_CONFIG_PATH=/run/gatus/config.yaml GATUS_INTERNAL_PORT=8081

python3 - <<'PYTHON'
from base64 import b64encode
from os import environ
from pathlib import Path

login = f"{environ.get('prometheus_user', '')}:{environ.get('prometheus_password', '')}"
if login == ":":
    print("prometheus_user and prometheus_password are not set, so the check of Stalwart's metrics will fail.")
config = Path("/config/config.yaml").read_text()
Path(environ["GATUS_CONFIG_PATH"]).write_text(config.replace("__PROMETHEUS_BASIC_AUTH__", b64encode(login.encode()).decode()))
PYTHON

[ -n "${DISCORD_WEBHOOK_URL:-}" ] || echo "DISCORD_WEBHOOK_URL is not set, so Discord gets no alerts." >&2

# An empty volume first gets its tables from a short run of Gatus.
if [ ! -s /data/gatus.db ]; then
	PORT="$GATUS_INTERNAL_PORT" timeout 5 /usr/local/bin/gatus || true
fi

python3 - <<'PYTHON'
from pathlib import Path
import sqlite3

db = sqlite3.connect("file:/data/gatus.db?mode=rw", uri=True)
db.executescript(Path("/config/confirmation.sql").read_text())
db.close()
PYTHON

PORT="$GATUS_INTERNAL_PORT" /usr/local/bin/gatus &
GATUS_PID=$!
python3 /config/stalwart-discord-bridge.py &
BRIDGE_PID=$!

stop_children() {
	kill -TERM "$GATUS_PID" "$BRIDGE_PID" 2>/dev/null || true
	wait "$GATUS_PID" "$BRIDGE_PID" 2>/dev/null || true
}

trap 'stop_children; exit 0' TERM INT
while kill -0 "$GATUS_PID" 2>/dev/null && kill -0 "$BRIDGE_PID" 2>/dev/null; do
	sleep 1
done

echo "The Gatus process or its proxy exited." >&2
stop_children
exit 1
