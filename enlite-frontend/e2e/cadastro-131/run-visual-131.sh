#!/bin/sh
# Spec 131 — roda dentro da imagem Playwright (ver tasks.md "PW"): sobe o Vite e chama o config da régua visual.
# uso: run-visual-131.sh <args do playwright test...>
set -e
cd /work/enlite-frontend
export CI=1
npm i -g pnpm@8.15.5 >/dev/null 2>&1
[ -x node_modules/.bin/vite ] || pnpm install --frozen-lockfile >/dev/null 2>&1
command -v psql >/dev/null || { apt-get update -q >/dev/null 2>&1 && apt-get install -y -q postgresql-client >/dev/null 2>&1; }
# Firebase falso: o mesmo de _frontend-integration.yml (login é mock; nada sai para a rede real).
export VITE_FIREBASE_API_KEY=fake-api-key-for-e2e VITE_FIREBASE_AUTH_DOMAIN=demo-e2e.firebaseapp.com VITE_FIREBASE_PROJECT_ID=demo-e2e VITE_FIREBASE_STORAGE_BUCKET=demo-e2e.appspot.com VITE_FIREBASE_MESSAGING_SENDER_ID=000000000000 VITE_FIREBASE_APP_ID=1:000000000000:web:0000000000000000000000 VITE_API_WORKER_FUNCTIONS_URL=${API_URL:-http://localhost:8080}
[ -n "$API_URL" ] && curl -s -o /dev/null -w "api_health=%{http_code}\n" "$API_URL/health"
pnpm exec vite --port 5199 --host 127.0.0.1 >/tmp/vite.log 2>&1 &
for i in $(seq 1 60); do curl -sf http://127.0.0.1:5199/ >/dev/null && break; sleep 1; done
E2E_BASE_URL=http://127.0.0.1:5199 npx playwright test --config=playwright.visual-131.config.ts "$@"
