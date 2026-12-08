#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$ROOT_DIR/.ray-job-ui.pid"

if [[ ! -f "$PID_FILE" ]]; then
  echo "Ray Job UI is not running (PID file not found)."
  exit 0
fi

app_pid="$(cat "$PID_FILE")"
if [[ ! "$app_pid" =~ ^[0-9]+$ ]]; then
  echo "Invalid PID file; removing $PID_FILE" >&2
  rm -f "$PID_FILE"
  exit 1
fi

if ! kill -0 "$app_pid" >/dev/null 2>&1; then
  echo "Ray Job UI is not running; removing stale PID file."
  rm -f "$PID_FILE"
  exit 0
fi

process_command="$(ps -p "$app_pid" -o command= 2>/dev/null || true)"
if [[ "$process_command" != *"node server.mjs"* ]]; then
  echo "PID $app_pid does not belong to Ray Job UI; refusing to stop it." >&2
  echo "Command: $process_command" >&2
  echo "Remove $PID_FILE manually after confirming it is stale." >&2
  exit 1
fi

echo "Stopping Ray Job UI (PID $app_pid)..."
kill "$app_pid"

for _ in $(seq 1 40); do
  if ! kill -0 "$app_pid" >/dev/null 2>&1; then
    rm -f "$PID_FILE"
    echo "Ray Job UI stopped."
    exit 0
  fi
  sleep 0.25
done

echo "Ray Job UI did not stop within 10 seconds (PID $app_pid)." >&2
exit 1
