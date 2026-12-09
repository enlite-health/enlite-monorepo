#!/usr/bin/env bash
# Teste do R-7: fixture com provedor proibido => exit 1; fixture só com Vertex em região permitida => exit 0.
# Rodar da raiz do repo: bash scripts/guard-ai-providers.test.sh
set -u
G="$(cd "$(dirname "$0")" && pwd)/guard-ai-providers.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fail=0
esperar() { # nome, exit esperado, dir
  "$G" "$3" >/dev/null 2>&1; got=$?
  [ "$got" -eq "$2" ] && echo "ok   $1 (exit $got)" || { echo "FALHA $1: exit $got, esperado $2"; fail=1; }
}
mkdir -p "$T/proibida" "$T/permitida"
echo 'U = "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent"' > "$T/proibida/a.py"
echo 'U = "https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models/m"' > "$T/permitida/a.py"
esperar "fixture generativelanguage => reprova" 1 "$T/proibida"
esperar "fixture Vertex us-central1 => passa" 0 "$T/permitida"
exit $fail
