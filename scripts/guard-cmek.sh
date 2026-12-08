#!/usr/bin/env bash
# R-3 (spec phi-para-cloud-healthcare-api, T309): o HCL não pode criar dado clínico sem chave nossa (CMEK).
# Grep estrutural do HCL (sem ferramenta nova). Uso: scripts/guard-cmek.sh [dir-do-terraform]   (padrão: terraform)
# Reprova (exit 1) quando, fora de `modules/`:
#   1. bucket clínico (label setor="clinico" OU nome com patient|transcript|admission|enquadre) sem `default_kms_key_name`
#      — salvo nome listado em scripts/guard-cmek.allowlist (override: GUARD_CMEK_ALLOWLIST);
#   2. `google_healthcare_dataset` sem `encryption_spec`;
#   3. chave `healthcare-key` com rotação ≠ 7776000s (90 d) ou `storage-key`/`patient-photos-key`/`worker-data-key` ≠ 31536000s (365 d);
#   4. ambiente com `google_healthcare_dataset` e sem `google_project_iam_audit_config` de healthcare.googleapis.com com DATA_READ.
# NÃO cobre Cloud SQL (nenhuma instância tem CMEK até o PR-G, #38) nem alerta/pgaudit: ficam para quando existirem.
set -u
DIR="${1:-terraform}"
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ALLOW="${GUARD_CMEK_ALLOWLIST:-$AQUI/guard-cmek.allowlist}"
[ -d "$DIR" ] || { echo "guard-cmek: diretório '$DIR' não existe" >&2; exit 2; }

ARQUIVOS=$(find "$DIR" -name '*.tf' -not -path '*/modules/*' -not -path '*/.terraform/*' | sort)
# Contagem zero é "não medi": sem .tf, falha em vez de passar.
[ -n "$ARQUIVOS" ] || { echo "guard-cmek: nenhum .tf em '$DIR' (0 arquivos = não medi)" >&2; exit 2; }

PERMITIDOS=$(grep -v '^[[:space:]]*#' "$ALLOW" 2>/dev/null | awk 'NF{print $1}')

FALHAS=0
falha() { echo "REPROVADO: $1"; FALHAS=$((FALHAS + 1)); }

for f in $ARQUIVOS; do
  # Um registro por bloco de topo (terraform fmt fecha com `}` na coluna 0): "tipo|nome-do-bloco|<texto do bloco em 1 linha>".
  while IFS=$'\x1f' read -r kind label corpo; do
    case "$kind" in
      bucket)
        grep -qE 'default_kms_key_name|encryption *\{' <<< "$corpo" && continue
        bucket=$(sed -nE 's/.*[^_a-z]name *= *"([^"]+)".*/\1/p' <<< "$corpo" | head -1)
        grep -qxF "$bucket" <<< "$PERMITIDOS" && continue
        falha "$f: bucket clínico '${bucket:-$label}' sem default_kms_key_name (CMEK)"
        ;;
      dataset)
        grep -q 'encryption_spec' <<< "$corpo" || falha "$f: google_healthcare_dataset '$label' sem encryption_spec (CMEK)"
        ;;
      chave)
        nome=$(sed -nE 's/.*[^_a-z]name *= *"([^"]+)".*/\1/p' <<< "$corpo" | head -1)
        rot=$(sed -nE 's/.*rotation_period *= *"([^"]+)".*/\1/p' <<< "$corpo" | head -1)
        case "$nome" in
          healthcare-key) [ "$rot" = "7776000s" ] || falha "$f: $nome com rotação '${rot:-<ausente>}' (esperado 7776000s = 90 d)" ;;
          storage-key|patient-photos-key|worker-data-key) [ "$rot" = "31536000s" ] || falha "$f: $nome com rotação '${rot:-<ausente>}' (esperado 31536000s = 365 d)" ;;
        esac
        ;;
    esac
  done < <(awk '
    function fecha(   tipo) {
      tipo = ""
      if (head ~ /^resource "google_storage_bucket" /) tipo = "bucket"
      else if (head ~ /^module "/ && corpo ~ /source *= *"[^"]*modules\/storage"/) tipo = "bucket"
      else if (head ~ /^resource "google_healthcare_dataset" /) tipo = "dataset"
      else if (head ~ /^resource "google_kms_crypto_key" /) tipo = "chave"
      if (tipo == "bucket" && !(corpo ~ /setor *= *"clinico"/ || corpo ~ /name *= *"[^"]*(patient|transcript|admission|enquadre)[^"]*"/)) tipo = ""
      if (tipo != "") printf "%s\037%s\037%s\n", tipo, head, corpo
      head = ""; corpo = ""
    }
    /^(resource|module|data) / { head = $0; corpo = $0; dentro = 1; next }
    dentro && /^}/ { fecha(); dentro = 0; next }
    dentro { corpo = corpo " " $0 }
  ' "$f")
done

# 4. Auditoria: por diretório de ambiente que cria dataset.
for d in $(grep -l 'resource "google_healthcare_dataset"' $ARQUIVOS | xargs -n1 dirname | sort -u); do
  if ! cat "$d"/*.tf | tr '\n' ' ' | grep -qE 'google_project_iam_audit_config" *"[a-z_]+" *\{[^}]*service *= *"healthcare\.googleapis\.com"[^}]*(\{[^}]*\}[^}]*)*DATA_READ'; then
    falha "$d: dataset do Healthcare sem google_project_iam_audit_config de healthcare.googleapis.com com DATA_READ"
  fi
done

if [ "$FALHAS" -eq 0 ]; then
  echo "guard-cmek: OK ($(wc -l <<< "$ARQUIVOS" | tr -d ' ') arquivos .tf lidos)"
  exit 0
fi
echo "guard-cmek: $FALHAS violação(ões)"
exit 1
