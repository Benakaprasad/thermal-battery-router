#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"

cleanup() {
  echo ""
  echo "Stopping Thermal-Battery servers..."
  [[ -n "${BACKEND_PID:-}" ]] && kill -TERM "$BACKEND_PID" 2>/dev/null || true
  [[ -n "${FRONTEND_PID:-}" ]] && pkill -TERM -P "$FRONTEND_PID" 2>/dev/null || true
  [[ -n "${FRONTEND_PID:-}" ]] && kill -TERM "$FRONTEND_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for port in 8000 5173; do
  existing_pids=$(lsof -t -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
  if [[ -n "$existing_pids" ]]; then
    echo "Freeing existing process on port $port ($existing_pids)..."
    kill -TERM $existing_pids 2>/dev/null || true
    sleep 1
  fi
done

echo "Starting FastAPI backend (port 8000)..."
"$BACKEND_DIR/.venv/bin/uvicorn" main:app --app-dir "$BACKEND_DIR" --host 127.0.0.1 --port 8000 &
BACKEND_PID=$!

echo "Waiting for OSMnx street graph to load..."
for _ in $(seq 1 30); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "Backend exited unexpectedly."
    exit 1
  fi
  if "$BACKEND_DIR/.venv/bin/python" -c "import httpx; httpx.Client(trust_env=False).get('http://127.0.0.1:8000/api/health', timeout=1.0).raise_for_status()" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo "Starting Vite frontend (port 5173)..."
npm run dev --prefix "$FRONTEND_DIR" -- --host 0.0.0.0 --port 5173 &
FRONTEND_PID=$!

LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)

echo ""
echo "Ready!"
echo "  Desktop / DevTools: http://127.0.0.1:5173/"
if [[ -n "$LAN_IP" ]]; then
  echo "  Real Phone (Wi-Fi): http://$LAN_IP:5173/"
fi
echo "Press Ctrl+C to stop both servers cleanly."

wait "$BACKEND_PID" "$FRONTEND_PID"
