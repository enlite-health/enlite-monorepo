#!/usr/bin/env bash
# Sobe a pilha do e2e do pre-screening (spec 120, T704): monolito + Postgres dos dois + emulador de auth (compose p114),
# e o prescreening-service e o backoffice-bff a partir das IMAGENS (D941: imagem do Artifact Registry, nunca o codigo do outro repo).
# Servico e BFF rodam como processo no host com o preload do stub (Vertex/KMS/Tasks falsos; o KMS falso assina com `openssl`,
# que a imagem alpine nao tem). Sai != 0 se qualquer peca nao responder; imprime so o fim do log da peca, nunca dado.
# GOOGLE_CLOUD_PROJECT no BFF: o firebase-admin le GOOGLE_CLOUD_PROJECT antes de GCLOUD_PROJECT, e o google-github-actions/auth exporta
# GOOGLE_CLOUD_PROJECT=enlite-prd no job; sem fixar aqui o BFF valida o token do emulador (aud demo-no-project) contra enlite-prd e da 401 em /session.
# Entrada: PRESCREENING_IMAGE, BFF_IMAGE. Opcional: STACK_DIR, PRESCREENING_MIGRATIONS_DIR (so local: a imagem do servico
# ainda nao traz migrations/ — em CI a imagem precisa trazer).
set -euo pipefail
: "${PRESCREENING_IMAGE:?imagem do prescreening-service (D941)}" "${BFF_IMAGE:?imagem do backoffice-bff (D941)}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${STACK_DIR:-${RUNNER_TEMP:-/tmp}/prescreening-stack}"
STUB="$ROOT/enlite-frontend/e2e/helpers/prescreening-vertex-stub.cjs"
ADMIN="postgresql://prescreening_admin:prescreening_password@localhost:5442/prescreening_e2e"
APP="postgresql://prescreening_app:prescreening_app_pw@localhost:5442/prescreening_e2e"
KEY_VERSION="projects/e2e/locations/global/keyRings/e2e/cryptoKeys/bff/cryptoKeyVersions/1"
ACTOR="bff-e2e@e2e.iam"
mkdir -p "$WORK"

compose() {
  (cd "$ROOT/worker-functions" && docker compose -p p114 -f docker-compose.yml -f docker-compose.test.yml -f docker-compose.firebase.yml \
    -f docker-compose.114-ports.yml -f docker-compose.114-oidc.yml "$@")
}
espera() { # nome url [log]
  for _ in $(seq 1 60); do
    curl -sf "$2" >/dev/null && echo "$1 pronto" && return 0
    sleep 2
  done
  echo "::error::$1 nao respondeu em 120s ($2)"
  [ -n "${3:-}" ] && tail -40 "$3" | cut -c1-200
  return 1
}
extrai() { # imagem destino
  rm -rf "$2"; mkdir -p "$2"
  local id; id="$(docker create "$1")"
  docker cp "$id:/app/." "$2"
  docker rm "$id" >/dev/null
}

# 1. Postgres dos dois + fake-gcs, API do monolito, emulador de auth (mesma ordem do job integration-e2e).
compose up -d postgres prescreening-postgres fake-gcs
espera "fake-gcs" http://localhost:54443/storage/v1/b
curl -sf -X POST http://localhost:54443/storage/v1/b -H 'Content-Type: application/json' -d '{"name":"enlite-patient-photos-ci"}' >/dev/null || true
compose up -d --no-deps firebase-emulator
compose up -d api
espera "api (monolito)" http://localhost:8091/health
espera "emulador Firebase" http://localhost:9391/

# 2. Imagens -> arvore local; banco do servico: papel de runtime + migrations.
docker image inspect "$PRESCREENING_IMAGE" >/dev/null 2>&1 || docker pull "$PRESCREENING_IMAGE"
docker image inspect "$BFF_IMAGE" >/dev/null 2>&1 || docker pull "$BFF_IMAGE"
extrai "$PRESCREENING_IMAGE" "$WORK/svc"
extrai "$BFF_IMAGE" "$WORK/bff"
[ -z "${PRESCREENING_MIGRATIONS_DIR:-}" ] || cp -R "$PRESCREENING_MIGRATIONS_DIR" "$WORK/svc/migrations"
[ -d "$WORK/svc/migrations" ] || { echo "::error::a imagem do prescreening-service nao traz migrations/ (D941: o CI do servico precisa publica-la)"; exit 1; }
for _ in $(seq 1 30); do psql "$ADMIN" -qAt -c 'select 1' >/dev/null 2>&1 && break; sleep 2; done
psql "$ADMIN" -v ON_ERROR_STOP=1 -v VERBOSITY=terse -qAt -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='prescreening_app') THEN CREATE ROLE prescreening_app LOGIN PASSWORD 'prescreening_app_pw'; END IF; END \$\$"
(cd "$WORK/svc" && DATABASE_URL="$ADMIN" node dist/scripts/migrate.js && DATABASE_URL="$ADMIN" node dist/scripts/migrate.js grant-runtime prescreening_app)

# 3. KMS falso (chave gerada na hora, nunca versionada) e os dois processos.
[ -f "$WORK/kms.pem" ] || openssl ecparam -name prime256v1 -genkey -noout -out "$WORK/kms.pem"
export E2E_KMS_KEY_FILE="$WORK/kms.pem"
(cd "$WORK/svc" && PORT=8092 FIREBASE_PROJECT_ID=demo-no-project FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9391 DATABASE_URL="$APP" \
  GCP_PROJECT_ID=demo-no-project VERTEX_LOCATION=us-central1 WORKER_FUNCTIONS_URL=http://localhost:8091 SERVICE_AUDIENCE=http://localhost:8092 \
  CORS_ALLOWED_ORIGINS=http://localhost:5174 ALLOWED_SERVICE_CALLERS=wf-e2e@e2e.iam INTERNAL_TOKEN_KEY_VERSION="$KEY_VERSION" INTERNAL_TOKEN_ACTORS="$ACTOR" \
  NODE_OPTIONS="--require $STUB" nohup node dist/src/main >"$WORK/svc.log" 2>&1 &)
(cd "$WORK/bff" && PORT=8093 ALLOWED_ORIGIN=http://localhost:5174 INTERNAL_TOKEN_KEY_VERSION="$KEY_VERSION" INTERNAL_TOKEN_ACT_SUB="$ACTOR" \
  PRESCREENING_URL=http://localhost:8092 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9391 GCLOUD_PROJECT=demo-no-project GOOGLE_CLOUD_PROJECT=demo-no-project \
  NODE_OPTIONS="--require $STUB" nohup node dist/main >"$WORK/bff.log" 2>&1 &)

# 4. Healthcheck: o passo falha (exit 1) se o servico ou o BFF nao subir.
espera "prescreening-service" http://localhost:8092/health "$WORK/svc.log"
espera "backoffice-bff" http://localhost:8093/health "$WORK/bff.log"
echo "pilha pronta"
