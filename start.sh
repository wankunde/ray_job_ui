#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$ROOT_DIR/.ray-job-ui.pid"
LOG_DIR="$ROOT_DIR/logs"
LOG_FILE="$LOG_DIR/ray-job-ui.log"
ENV_FILE="$ROOT_DIR/.env.local"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-3000}"
CHECK_HOST="$HOST"
if [[ "$CHECK_HOST" == "0.0.0.0" || "$CHECK_HOST" == "::" ]]; then
  CHECK_HOST="127.0.0.1"
fi
BASE_URL="http://$CHECK_HOST:$PORT"

for command_name in node npm curl lsof; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  echo "node_modules is missing; installing dependencies..."
  (
    cd "$ROOT_DIR"
    npm ci
  )
fi

if [[ -f "$PID_FILE" ]]; then
  app_pid="$(cat "$PID_FILE")"
  if [[ "$app_pid" =~ ^[0-9]+$ ]] && kill -0 "$app_pid" >/dev/null 2>&1; then
    echo "Ray Job UI is already running: $BASE_URL (PID $app_pid)"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $PORT is already in use. Set PORT in .env.local or the environment." >&2
  exit 1
fi

mkdir -p "$LOG_DIR"
printf '\n[%s] Starting Ray Job UI\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG_FILE"

app_pid="$(
  node "$ROOT_DIR/scripts/launch-detached.mjs" \
    "$ROOT_DIR" \
    "$LOG_FILE" \
    "$PID_FILE"
)"
for _ in $(seq 1 50); do
  if ! kill -0 "$app_pid" >/dev/null 2>&1; then
    echo "Ray Job UI exited during startup. Recent log:" >&2
    tail -n 20 "$LOG_FILE" >&2
    rm -f "$PID_FILE"
    exit 1
  fi

  if curl -fsS --max-time 1 "$BASE_URL/api/health" >/dev/null 2>&1; then
    echo "Ray Job UI started: $BASE_URL"
    echo "PID: $app_pid"
    echo "Log: $LOG_FILE"
    if [[ -n "${RAY_DASHBOARD_BASE_URL:-}" ]]; then
      echo "Ray Dashboard proxy: ${RAY_DASHBOARD_BASE_URL%/}"
    else
      echo "Ray Dashboard proxy: disabled"
      echo "Set RAY_DASHBOARD_BASE_URL in .env.local to enable real operator order."
    fi
    exit 0
  fi

  sleep 0.2
done

echo "Ray Job UI did not become healthy at $BASE_URL/api/health." >&2
echo "Recent log:" >&2
tail -n 20 "$LOG_FILE" >&2
kill "$app_pid" >/dev/null 2>&1 || true
rm -f "$PID_FILE"
exit 1
