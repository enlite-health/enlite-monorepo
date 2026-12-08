#!/usr/bin/env bash
# Teste de `scripts/guard-cmek.sh` (R-3, T309/T310): fixtures sintéticas em diretório temporário; prova os dois lados
# (com CMEK → exit 0, sem CMEK → exit 1). Override para sabotagem local: GUARD_CMEK_SCRIPT=/caminho/do/script.
set -u
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${GUARD_CMEK_SCRIPT:-$AQUI/guard-cmek.sh}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
: > "$TMP/allow-vazia"
export GUARD_CMEK_ALLOWLIST="$TMP/allow-vazia"

# Árvore-base correta: bucket de fotos e dataset com CMEK, chaves com a rotação da doc, auditoria DATA_READ.
base() {
  mkdir -p "$1/env"
  cat > "$1/env/phi.tf" <<'HCL'
module "bucket_patient_photos" {
  source                      = "../../modules/storage"
  name                        = "enlite-patient-photos"
  labels                      = { service = "enlite-patient-photos", setor = "clinico" }
  default_kms_key_name        = google_kms_crypto_key.patient_photos.id
}

resource "google_kms_crypto_key" "healthcare" {
  name            = "healthcare-key"
  rotation_period = "7776000s"
}

resource "google_kms_crypto_key" "storage" {
  name            = "storage-key"
  rotation_period = "31536000s"
}

resource "google_healthcare_dataset" "phi" {
  name     = "enlite-phi"
  location = "northamerica-northeast2"

  encryption_spec {
    kms_key_name = google_kms_crypto_key.healthcare.id
  }
}

resource "google_project_iam_audit_config" "healthcare" {
  project = "p"
  service = "healthcare.googleapis.com"

  audit_log_config {
    log_type = "DATA_READ"
  }
}
HCL
}

FALHAS=0; TOTAL=0
# caso <nome> <esperado-exit> <dir>
caso() {
  local nome="$1" esperado="$2" dir="$3" got
  TOTAL=$((TOTAL + 1))
  bash "$SCRIPT" "$dir" >"$TMP/saida" 2>&1; got=$?
  if [ "$got" = "$esperado" ]; then echo "[ok] $nome: exit $got"; else
    echo "[FALHOU] $nome: esperado exit $esperado, obtido $got"; sed 's/^/    /' "$TMP/saida"; FALHAS=$((FALHAS + 1)); fi
}

base "$TMP/ok";            caso "com-cmek"                              0 "$TMP/ok"
base "$TMP/b";             sed -i.bak '/default_kms_key_name/d' "$TMP/b/env/phi.tf"
                           caso "bucket-de-fotos-sem-encryption"        1 "$TMP/b"
base "$TMP/d";             sed -i.bak '/encryption_spec/,/^  }/d' "$TMP/d/env/phi.tf"
                           caso "fhir-dataset-sem-chave"                1 "$TMP/d"
base "$TMP/r";             sed -i.bak 's/7776000s/31536000s/' "$TMP/r/env/phi.tf"
                           caso "rotacao-90d-trocada-por-365d"          1 "$TMP/r"
base "$TMP/a";             sed -i.bak 's/DATA_READ/DATA_WRITE/' "$TMP/a/env/phi.tf"
                           caso "auditoria-sem-DATA_READ"               1 "$TMP/a"
base "$TMP/l";             sed -i.bak '/default_kms_key_name/d' "$TMP/l/env/phi.tf"
printf 'enlite-patient-photos motivo de teste\n' > "$TMP/allow-com-foto"
GUARD_CMEK_ALLOWLIST="$TMP/allow-com-foto" caso "bucket-na-allowlist" 0 "$TMP/l"
mkdir -p "$TMP/vazio";     caso "diretorio-sem-tf-nao-passa"            2 "$TMP/vazio"

echo "$((TOTAL - FALHAS))/$TOTAL"
[ "$FALHAS" -eq 0 ]
