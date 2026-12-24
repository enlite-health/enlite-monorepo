#!/usr/bin/env bash
# Teste de scripts/guard-borda.sh (R-B1). 6 fixtures: árvore ok -> 0; proxy sem ssl_policy -> 1;
# backend sem security_policy -> 1; política TLS_1_0 -> 1;
# timeout_sec -> 1, salvo backend de instance group -> 0. Override para sabotagem local: GUARD_SCRIPT=/caminho.
set -u
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${GUARD_SCRIPT:-$AQUI/guard-borda.sh}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# $1 = dir; $2 = linha ssl_policy do proxy; $3 = linha security_policy do backend; $4 = min_tls_version
monta() {
  mkdir -p "$1"
  cat > "$1/edge.tf" <<TF
resource "google_compute_ssl_policy" "p" {
  name            = "p"
  profile         = "MODERN"
  min_tls_version = "$4"
}

resource "google_compute_backend_service" "b" {
  name = "b"
$3
}

resource "google_compute_target_https_proxy" "x" {
  name    = "x"
$2
}
TF
}

ok=0; total=6
caso() { # $1 = nome; $2 = exit esperado; $3.. = args de monta
  local nome="$1" esp="$2"; shift 2
  monta "$TMP/$nome" "$@"
  bash "$SCRIPT" "$TMP/$nome" >/dev/null 2>&1; local rc=$?
  if [ "$rc" -eq "$esp" ]; then ok=$((ok + 1)); echo "PASS $nome -> exit $esp"; else echo "FAIL $nome: exit $rc (esperado $esp)"; fi
}

caso ok 0 '  ssl_policy = "p"' '  security_policy = "s"' TLS_1_2
caso sem-ssl-policy 1 '  # sem politica' '  security_policy = "s"' TLS_1_2
caso backend-sem-armor 1 '  ssl_policy = "p"' '  # sem armor' TLS_1_2
caso tls-1-0 1 '  ssl_policy = "p"' '  security_policy = "s"' TLS_1_0
caso timeout-serverless 1 '  ssl_policy = "p"' $'  security_policy = "s"\n  timeout_sec = 3600' TLS_1_2
caso timeout-instance-group 0 '  ssl_policy = "p"' $'  security_policy = "s"\n  timeout_sec = 3600\n  backend {\n    group = google_compute_instance_group.g.self_link\n  }' TLS_1_2

echo "$ok/$total"
[ "$ok" -eq "$total" ]
