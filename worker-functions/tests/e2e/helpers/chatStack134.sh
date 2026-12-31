#!/bin/sh
# Local stack of tests/e2e/134-chat-case-group.e2e.test.ts: chat-service with its engine and database (a patched copy of its own
# test/engine/stack.sh, pointed at the real worker-functions through the test's proxy) and the worker-functions server.
# Env: CHAT_SERVICE_ROOT (a built chat-service checkout), E2E_CHAT_STACK_DIR (scratch dir), DATABASE_URL + PORT (only for `api`).
# Usage: sh chatStack134.sh up|down|stop-service|start-service|api|api-login
# `api-login` is `api` with real tokens of the stack's Auth emulator, for the panel (e2e/chat of enlite-frontend), and
# with the permission engine on for `admin.patients`: the panel journeys prove what an account without a cell sees.
set -eu
: "${CHAT_SERVICE_ROOT:?}" "${E2E_CHAT_STACK_DIR:?}"
PROXY=http://127.0.0.1:5180
export TMPDIR="$E2E_CHAT_STACK_DIR"
DIR="$TMPDIR/chat134-f1"

patched() {
  mkdir -p "$E2E_CHAT_STACK_DIR"
  sed -e "s|^HERE=.*|HERE=$CHAT_SERVICE_ROOT/test/engine|" \
    -e 's|chat134-f1-\(net\|pg\|srv\)$|wf134chat-\1|' -e 's|^NET=.*|NET=wf134chat-net|' -e 's|^PG=.*|PG=wf134chat-pg|' -e 's|^SRV=.*|SRV=wf134chat-srv|' \
    -e 's|10\.134\.35\.0/24|10.134.77.0/24|' \
    -e 's|--name "\$PG" --network "\$NET"|& --network-alias chat134-f1-pg|' \
    -e "s|WORKER_FUNCTIONS_URL=\"[^\"]*\"|WORKER_FUNCTIONS_URL=\"$PROXY\"|" \
    -e 's|PUSH_REQUESTS=on|PUSH_REQUESTS=off|' \
    -e 's|start service node "\$HERE/service.mjs")|export -p >"$DIR/service.env"; &|' \
    "$CHAT_SERVICE_ROOT/test/engine/stack.sh" >"$E2E_CHAT_STACK_DIR/stack.sh"
  grep -q "WORKER_FUNCTIONS_URL=\"$PROXY\"" "$E2E_CHAT_STACK_DIR/stack.sh" && grep -q 'service.env' "$E2E_CHAT_STACK_DIR/stack.sh" &&
    grep -q '^PG=wf134chat-pg' "$E2E_CHAT_STACK_DIR/stack.sh" || { echo "stack.sh changed: the patch no longer applies" >&2; exit 1; }
}

listening() { lsof -nP -iTCP:5170 -sTCP:LISTEN >/dev/null 2>&1; }

case "${1:-}" in
  up | down) patched; sh "$E2E_CHAT_STACK_DIR/stack.sh" "$1" ;;
  stop-service)
    kill "$(cat "$DIR/service.pid")"
    while listening; do sleep 0.2; done
    ;;
  start-service)
    (. "$DIR/service.env" && { nohup node "$CHAT_SERVICE_ROOT/test/engine/service.mjs" >"$DIR/service.log" 2>&1 & echo $! >"$DIR/service.pid"; })
    i=0
    until grep -q "listening on 5170" "$DIR/service.log"; do
      i=$((i + 1))
      [ "$i" -lt 90 ] || { echo "chat-service did not come back (log in $DIR)" >&2; exit 1; }
      sleep 1
    done
    ;;
  api | api-login)
    # Same switches as the e2e compose file. Google credentials come from the stack's metadata double (empty HOME keeps
    # the operator's gcloud login out), and the network guard of the monorepo's tests refuses any non-local host.
    : "${DATABASE_URL:?}" "${PORT:?}"
    mkdir -p "$E2E_CHAT_STACK_DIR/home"
    WF=$(cd "$(dirname "$0")/../../.." && pwd)
    cd "$WF"
    if [ "$1" = api-login ]; then
      # The screen signs in once and the same token is good on both services.
      project=$(sed -n 's/^FIREBASE_PROJECT_ID=//p' "$DIR/env")
      set -- USE_MOCK_AUTH=false FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 FIREBASE_PROJECT_ID="${project:?}" \
        GCP_PROJECT_ID="$project" CORS_ALLOWED_ORIGINS=http://localhost:5190 \
        PERMISSION_ENGINE_ENABLED=true PERMISSION_ENFORCED_ROUTES=admin.patients PERMISSION_CATALOG_SYNC_ENABLED=true \
        PERMISSION_CACHE_TTL_MS=0
    else
      set -- USE_MOCK_AUTH=true
    fi
    exec env -i PATH="$PATH" HOME="$E2E_CHAT_STACK_DIR/home" CLOUDSDK_CONFIG="$E2E_CHAT_STACK_DIR/home" NODE_ENV=test PORT="$PORT" \
      DATABASE_URL="$DATABASE_URL" "$@" INTERNAL_TOKEN_SECRET=test-secret-for-e2e-only USE_CERBOS=false \
      USE_KMS_ENCRYPTION=false VERTEX_LOCATION=global SENDGRID_API_KEY= \
      GCE_METADATA_HOST=127.0.0.1:5172 METADATA_SERVER_DETECTION=assume-present CHAT_SERVICE_URL="$PROXY" \
      NODE_OPTIONS="--require=$WF/../scripts/rede-bloqueada-em-teste.cjs" node dist/index.js
    ;;
  *) echo "usage: $0 up|down|stop-service|start-service|api|api-login" >&2; exit 2 ;;
esac
