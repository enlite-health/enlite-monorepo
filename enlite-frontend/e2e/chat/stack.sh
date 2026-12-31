#!/bin/sh
# Spec 134 (F13-19): local stack of e2e/chat/inbox.chat.ts. Real engine, chat-service, worker-functions and both
# databases; Google, KMS and Firebase Auth are the doubles of the chat-service stack. `down` removes only what `up` made.
# Env: CHAT_SERVICE_ROOT (a built chat-service checkout), E2E_CHAT_STACK_DIR (scratch dir, outside the repository).
# Needs `npm run build` in both services. Usage: sh e2e/chat/stack.sh up|down
set -eu
: "${CHAT_SERVICE_ROOT:?}" "${E2E_CHAT_STACK_DIR:?}"
export CHAT_SERVICE_ROOT E2E_CHAT_STACK_DIR
F=$(cd "$(dirname "$0")/../.." && pwd)
W=$(cd "$F/../worker-functions" && pwd)
RUN_DIR=$E2E_CHAT_STACK_DIR/panel
HELPER=$W/tests/e2e/helpers/chatStack134.sh
PG=wf134panel-pg
DB=postgresql://enlite_admin:enlite_password@localhost:5490/enlite_e2e

wait_for() {
  what=$1
  shift
  i=0
  until "$@" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 120 ] || { echo "timed out waiting for $what (logs in $RUN_DIR)" >&2; exit 1; }
    sleep 1
  done
}

start() {
  name=$1
  shift
  nohup "$@" >"$RUN_DIR/$name.log" 2>&1 </dev/null &
  echo $! >"$RUN_DIR/$name.pid"
}

up() {
  [ -f "$W/dist/index.js" ] || { echo "run npm run build in $W first" >&2; exit 1; }
  [ -f "$CHAT_SERVICE_ROOT/dist/src/main.js" ] || { echo "run npm run build in $CHAT_SERVICE_ROOT first" >&2; exit 1; }
  # A busy port would mean talking to someone else's process: fail naming it, kill nothing.
  for p in 5490 5180 5190 5191 5192 8434 5170 5171 5172 5173 5174 5175 5176 9197 9198 9199 16170 16171; do
    if lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $p is busy" >&2; exit 1; fi
  done
  mkdir -p "$RUN_DIR"

  docker run -d --name "$PG" -p 127.0.0.1:5490:5432 -e POSTGRES_USER=enlite_admin \
    -e POSTGRES_PASSWORD=enlite_password -e POSTGRES_DB=enlite_e2e postgis/postgis:16-3.4 >/dev/null
  : >"$RUN_DIR/pg.up"
  # Over TCP: the temporary server of the image init only listens on the socket.
  wait_for postgres docker exec "$PG" pg_isready -h 127.0.0.1 -U enlite_admin -d enlite_e2e
  (cd "$W" && DATABASE_URL=$DB node scripts/run-migrations-docker.js) >"$RUN_DIR/migrations.log" 2>&1 ||
    { echo "migrations failed (log in $RUN_DIR)" >&2; exit 1; }

  # The api boots with the permission engine on and refuses a database whose groups were never migrated; this one is new.
  docker exec "$PG" psql -U enlite_admin -d enlite_e2e -v ON_ERROR_STOP=1 -qc \
    "INSERT INTO iam.rollout_state (key, value, note) VALUES ('permission_groups_migrated', 'done', 'e2e-chat') ON CONFLICT (key) DO NOTHING;"

  : >"$RUN_DIR/chat.up"
  sh "$HELPER" up
  start edge node "$F/e2e/chat/edge.mjs"
  wait_for edge curl -sf http://127.0.0.1:5192/counts
  start api env DATABASE_URL=$DB PORT=8434 sh "$HELPER" api-login
  wait_for worker-functions curl -sf http://127.0.0.1:8434/health

  project=$(sed -n 's/^FIREBASE_PROJECT_ID=//p' "$E2E_CHAT_STACK_DIR/chat134-f1/env")
  # Public by nature (it goes in the bundle) and synthetic here; passed by environment, never as an argument.
  chat_key=$(cd "$CHAT_SERVICE_ROOT" && TMPDIR=$E2E_CHAT_STACK_DIR node --input-type=module \
    -e "import('./test/engine/target.mjs').then((m) => process.stdout.write(m.apiKey()))")
  (cd "$F"
    export VITE_API_WORKER_FUNCTIONS_URL=http://localhost:8434 VITE_FIREBASE_AUTH_EMULATOR=http://127.0.0.1:9199 \
      VITE_FIREBASE_API_KEY=local VITE_FIREBASE_PROJECT_ID="${project:?}" VITE_CHAT_BASE_URL=http://127.0.0.1:5191 \
      VITE_CHAT_API_KEY="${chat_key:?}"
    start vite node_modules/.bin/vite --port 5190 --strictPort)
  wait_for vite curl -sf http://localhost:5190/
  echo "panel chat stack up (logs in $RUN_DIR)"
}

down() {
  for name in vite api edge; do
    [ -f "$RUN_DIR/$name.pid" ] || continue
    kill "$(cat "$RUN_DIR/$name.pid")" 2>/dev/null || true
    rm -f "${RUN_DIR:?}/${name:?}.pid"
  done
  if [ -f "$RUN_DIR/chat.up" ]; then
    sh "$HELPER" down
    rm -f "${RUN_DIR:?}/chat.up"
  fi
  if [ -f "$RUN_DIR/pg.up" ]; then
    docker rm -f -v "$PG" >/dev/null 2>&1 || true
    rm -f "${RUN_DIR:?}/pg.up"
  fi
  echo "panel chat stack down (logs in $RUN_DIR)"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
