#!/usr/bin/env bash
# Teste de scripts/guard-run-in-tf.sh (R-B4). 2 fixtures: árvore ok -> exit 0; serviço fora do mapa -> exit 1.
# Override para sabotagem local: GUARD_SCRIPT=/caminho/do/script.sh. rc!=0 se qualquer caso falhar.
set -u
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${GUARD_SCRIPT:-$AQUI/guard-run-in-tf.sh}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

monta() { # $1 = dir; $2 = serviço extra que o workflow deploya
  mkdir -p "$1/tf/environments/prd" "$1/wf"
  cat > "$1/tf/environments/prd/cloud_run.tf" <<'TF'
locals {
  cloud_run_services = {
    "alfa" = {
      cpu = "1"
    }
    "beta" = {
      cpu = "1"
    }
  }
}
TF
  cat > "$1/tf/environments/prd/cloud_tasks.tf" <<'TF'
locals {
  cloud_tasks_queues = {
    "fila-x" = {
      a = 1
    }
  }
}
TF
  cat > "$1/tf/environments/prd/events_topics.tf" <<'TF'
resource "google_pubsub_topic" "t" {
  name = "topico-y"
}
TF
  cat > "$1/tf/environments/prd/messaging_ownership.tf" <<'TF'
locals {
  messaging_ownership = {
    "queue/fila-x"   = "alfa"
    "topic/topico-y" = "alfa"
  }
}
TF
  printf 'env:\n  SERVICE_NAME: alfa\n' > "$1/wf/a-prd.yml"
  printf 'env:\n  SERVICE_NAME: %s\n' "$2" > "$1/wf/b-prd.yml"
}

ok=0; total=2
monta "$TMP/ok" beta
bash "$SCRIPT" "$TMP/ok/tf" "$TMP/ok/wf" >/dev/null 2>&1; rc=$?
if [ "$rc" -eq 0 ]; then ok=$((ok + 1)); echo "PASS arvore ok -> exit 0"; else echo "FAIL arvore ok: exit $rc (esperado 0)"; fi

monta "$TMP/fora" gama
bash "$SCRIPT" "$TMP/fora/tf" "$TMP/fora/wf" >/dev/null 2>&1; rc=$?
if [ "$rc" -eq 1 ]; then ok=$((ok + 1)); echo "PASS servico fora do mapa -> exit 1"; else echo "FAIL servico fora do mapa: exit $rc (esperado 1)"; fi

echo "$ok/$total"
[ "$ok" -eq "$total" ]
