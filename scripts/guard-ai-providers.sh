#!/usr/bin/env bash
# R-7: provedor de IA só da allowlist. Uso: scripts/guard-ai-providers.sh [dir ...]  (default: raiz do repo)
# exit 1 + linhas arquivo:linha se achar provedor fora da allowlist; exit 0 se limpo; exit 2 se allowlist ausente.
# shortcut: não checa SDK de IA (@google-cloud/vertexai etc.) nem região vinda de default em código (`|| 'global'`), só host/URL/env; ampliar quando aparecer SDK novo.
set -u
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
ALLOW="${AI_ALLOWLIST:-$RAIZ/.github/ai-providers-allowlist.txt}"
[ -s "$ALLOW" ] || { echo "guard-ai-providers: allowlist ausente/vazia ($ALLOW)" >&2; exit 2; }
ALVOS=("$@"); [ ${#ALVOS[@]} -eq 0 ] && ALVOS=("$RAIZ")
PROIBIDO='generativelanguage\.googleapis\.com|GEMINI_API_KEY|GOOGLE_GENERATIVE_AI|api\.anthropic\.com|api\.openai\.com'
INCL=(--include='*.py' --include='*.sh' --include='*.yml' --include='*.yaml' --include='*.json' --include='*.tf' --include='Dockerfile*' --include='*.ts' --include='*.tsx' --include='*.js' --include='*.mjs'
      --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=coverage --exclude='guard-ai-providers*' --exclude='package-lock.json')
DIVIDA="$(sed -n 's/^divida: \([^ ]*\) |.*/\1/p' "$ALLOW")"
REGIOES="$(grep -vE '^(#|divida:)' "$ALLOW")"
rc=0
rel() { sed -E "s#^($RAIZ/|\./)##"; }
em_divida() { grep -qxF "$1" <<<"$DIVIDA"; }
while IFS=: read -r arq lin resto; do
  em_divida "$arq" && continue
  echo "$arq:$lin: provedor de IA proibido (R-7): $resto" | cut -c1-200; rc=1
done < <(grep -rnE "${INCL[@]}" "$PROIBIDO" "${ALVOS[@]}" | rel)
# região fora da allowlist: host regional <x>-aiplatform.googleapis.com, locations/<x>/publishers e VERTEX_LOCATION
while IFS=: read -r arq lin reg; do
  grep -qxF "$reg" <<<"$REGIOES" || { echo "$arq:$lin: região Vertex fora da allowlist: $reg"; rc=1; }
done < <(grep -rnoE "${INCL[@]}" -e '[a-z0-9]+(-[a-z0-9]+)*-aiplatform\.googleapis\.com' -e 'locations/[a-z0-9]+(-[a-z0-9]+)*/publishers' -e "VERTEX_LOCATION(:-|:[ ]+|=|[ ]*=[ ]*[\"'])[a-z0-9-]+" "${ALVOS[@]}" | rel |
  sed -E 's#^([^:]+):([0-9]+):.*locations/([a-z0-9-]+)/publishers$#\1:\2:\3#; s#^([^:]+):([0-9]+):VERTEX_LOCATION[^a-z0-9]*([a-z0-9-]+)$#\1:\2:\3#; s#^([^:]+):([0-9]+):([a-z0-9-]+)-aiplatform\.googleapis\.com$#\1:\2:\3#')
exit $rc
