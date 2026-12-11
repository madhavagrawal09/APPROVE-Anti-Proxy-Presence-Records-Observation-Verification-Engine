#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
py="$root/backend/.venv/bin/python"
faculty="$root/faculty-web"
student="$root/student-app"
for bin in "$py" "$faculty/node_modules/.bin/vite" "$student/node_modules/.bin/expo"; do
  [[ -x "$bin" ]] || { echo "Install the prerequisites in docs/BROWSER-DEMO.md first." >&2; exit 1; }
done
"$py" - <<'PY'
import socket
for port in (8765, 5173, 8081):
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
        except OSError as exc:
            raise SystemExit(f"Demo needs free loopback port {port}: {exc.strerror}") from None
PY
tmp=$(mktemp -d)
# Metro caches transformed modules (including the compiled API URL) under TMPDIR.
export TMPDIR="$tmp"
unset PYTHONOPTIMIZE
pids=()
container=''
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export EXPO_PUBLIC_API_URL=http://127.0.0.1:8765/api/v1
export APPROVE_DEV_API=http://127.0.0.1:8765
export CORS_ORIGINS=http://127.0.0.1:8081
export EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 CI=1
(cd "$student" && ./node_modules/.bin/expo export --platform web --max-workers 2 --output-dir "$tmp/student")
(cd "$faculty" && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vite build --outDir "$tmp/faculty")

random() { "$py" -c 'import secrets; print(secrets.token_hex(32))'; }
export POSTGRES_PASSWORD=$(random)
container=$(docker run -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD postgres:17)
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -h 127.0.0.1 -U postgres
port=$(docker port "$container" 5432/tcp)
export DATABASE_URL="postgresql+psycopg://postgres:$POSTGRES_PASSWORD@127.0.0.1:${port##*:}/postgres"
export APP_ENV=test ENVIRONMENT=test JWT_SECRET_KEY=$(random)
export BOOTSTRAP_ADMIN_EMAIL=demo@example.invalid BOOTSTRAP_ADMIN_PASSWORD=$(random) DEMO_PASSWORD=$(random)
export PYTHONPATH="$root/backend"
(cd "$root/backend" && "$py" -m alembic upgrade head && "$py" scripts/seed_roles.py && "$py" scripts/bootstrap_admin.py)
"$py" -m uvicorn app.main:app --host 127.0.0.1 --port 8765 --no-access-log &
pids+=("$!")
(cd "$faculty" && exec ./node_modules/.bin/vite preview --outDir "$tmp/faculty" --host 127.0.0.1 --port 5173 --strictPort) &
pids+=("$!")
"$py" -m http.server 8081 --bind 127.0.0.1 --directory "$tmp/student" >"$tmp/static.log" 2>&1 &
pids+=("$!")
urls=(http://127.0.0.1:8765/health http://127.0.0.1:5173 http://127.0.0.1:8081)
for i in 0 1 2; do
  for ((j=0; j<30; j++)); do
    kill -0 "${pids[i]}"
    if curl -fsS "${urls[i]}" >/dev/null 2>&1; then break; fi
    sleep 1
  done
  kill -0 "${pids[i]}"; curl -fsS "${urls[i]}" >/dev/null
done
"$py" scripts/browser-demo/fixtures.py seed
node scripts/browser-demo/browser.cjs
"$py" scripts/browser-demo/fixtures.py verify
