#!/usr/bin/env bash
# Cria o repo de um serviço novo na org enlite-health (S34.infra.1): repo privado, branch protection igual à do
# `attendance-service` (check obrigatório `quality / quality-gate`, enforce_admins) e os secrets de deploy.
#
# Uso: scripts/novo-repo-servico.sh <nome>-service [--dry-run | --aplicar]
#   --dry-run (padrão) só IMPRIME os comandos; não chama gh nem terraform.
#   --aplicar          executa. Antes de criar qualquer coisa, lê TODOS os outputs do terraform; se um faltar, aborta
#                      sem ter criado repo (evita repo órfão sem secret).
#
# Sequência (6 comandos gh): 1 repo create · 2 branch protection · 3-6 secret set (GCP_WIF_PROVIDER, GCP_WIF_SA_EMAIL,
# GCP_PROJECT_ID, GCP_PROJECT_ID_STG). Os 5 primeiros são o núcleo da DoD; o `_STG` é o 6º.
# Segredo NUNCA vai em argv nem em log: o valor sai do `terraform output -raw` direto para o stdin do `gh secret set`
# (sem --body, o gh lê o stdin; `--body -` gravaria o literal "-").
set -euo pipefail

ORG="enlite-health"
CHECK="quality / quality-gate" # lido de attendance-service/branches/main/protection (contexts)
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TF_ROOT="${NOVO_REPO_TF_ROOT:-$AQUI/../terraform/environments}"

# secret | ambiente terraform | nome do output. Hoje NENHUM destes outputs existe no terraform (a pool/provider WIF
# está em wif_github.tf sem `output`): o modo --aplicar falha com mensagem clara até alguém expô-los.
SECRETS=(
  "GCP_WIF_PROVIDER|prd|github_wif_provider"
  "GCP_WIF_SA_EMAIL|prd|github_deploy_sa_email"
  "GCP_PROJECT_ID|prd|project_id"
  "GCP_PROJECT_ID_STG|stg|project_id"
)

die() { echo "erro: $*" >&2; exit 1; }

aplicar=0; nome=""
for a in "$@"; do
  case "$a" in
    --dry-run) aplicar=0 ;;
    --aplicar) aplicar=1 ;;
    -*) die "flag desconhecida: $a" ;;
    *) [ -z "$nome" ] || die "mais de um nome"; nome="$a" ;;
  esac
done
[[ "$nome" =~ ^[a-z][a-z0-9-]+-service$ ]] || die "nome inválido '${nome}': use ^[a-z][a-z0-9-]+-service\$"
repo="$ORG/$nome"

protecao() {
  cat <<JSON
{"required_status_checks":{"strict":false,"contexts":["$CHECK"]},"enforce_admins":true,"required_pull_request_reviews":null,"restrictions":null,"allow_force_pushes":false,"allow_deletions":false}
JSON
}

if [ "$aplicar" = 0 ]; then
  echo "[dry-run] gh repo create $repo --private --add-readme"
  echo "[dry-run] gh api -X PUT repos/$repo/branches/main/protection --input -   # corpo: $(protecao)"
  for s in "${SECRETS[@]}"; do
    IFS='|' read -r nome_secret env out <<<"$s"
    echo "[dry-run] terraform -chdir=$TF_ROOT/$env output -raw $out | gh secret set $nome_secret --repo $repo   # valor: <redacted>"
  done
  exit 0
fi

# Pré-voo: lê os valores antes de criar o repo.
VALORES=()
for s in "${SECRETS[@]}"; do
  IFS='|' read -r nome_secret env out <<<"$s"
  v="$(terraform -chdir="$TF_ROOT/$env" output -raw "$out" 2>/dev/null)" && [ -n "$v" ] ||
    die "output '$out' ($env) ausente no terraform; ele alimenta o secret $nome_secret. Nada foi criado."
  VALORES+=("$v")
done

echo "+ gh repo create $repo --private --add-readme"
gh repo create "$repo" --private --add-readme
echo "+ gh api -X PUT repos/$repo/branches/main/protection --input -"
protecao | gh api -X PUT "repos/$repo/branches/main/protection" --input -
i=0
for s in "${SECRETS[@]}"; do
  IFS='|' read -r nome_secret _ _ <<<"$s"
  echo "+ gh secret set $nome_secret --repo $repo   # valor: <redacted>"
  printf '%s' "${VALORES[$i]}" | gh secret set "$nome_secret" --repo "$repo"
  i=$((i + 1))
done
