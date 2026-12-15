# Spec 122 F5 (T501): chave e identidades do carimbo blockchain das assinaturas e check-ins do attendance.
#
# O attendance TRANCA o conteudo com a chave PUBLICA (configurada no servico, sem chamar a rede) e nunca abre. Quem abre e
# so a identidade blockchain-opener-sa, no job de conferencia (blockchain-verify, T502/T403). Por isso o attendance-sa NAO
# recebe nenhum papel nesta chave: o attendance sem permissao no KMS e fato medido (F17) e continua assim.
#
# NAO cria o recurso de audit config do KMS: o registro de uso do cofre ja esta ligado em admission.tf (service
# cloudkms.googleapis.com) e e autoritativo por servico no projeto inteiro. Um segundo recurso disputaria o mesmo objeto, e
# remover um deles apagaria a auditoria do cofre de admissao.
#
# O job, a rotina (Cloud Scheduler, nasce pausada) e os alertas ficam na T502 (attendance_blockchain_alerts.tf).

# ---------------------------------------------------------------------------
# Chave: RSA-OAEP-SHA256 3072 em software (F5: ~US$ 0,06/mes)
# ---------------------------------------------------------------------------
resource "google_kms_key_ring" "attendance_blockchain" {
  project  = var.project_id
  name     = "attendance-blockchain"
  location = "southamerica-west1"
}

# Chave assimetrica nao tem rotacao automatica (rotation_period nao vale para ASYMMETRIC_DECRYPT). Destruir a chave
# tornaria ilegivel todo conteudo ja trancado: a trava de destruicao e a unica protecao no HCL; o rollback da fase 5 remove tudo MENOS a chave.
resource "google_kms_crypto_key" "attendance_blockchain" {
  name     = "attendance-blockchain"
  key_ring = google_kms_key_ring.attendance_blockchain.id
  purpose  = "ASYMMETRIC_DECRYPT"

  version_template {
    algorithm        = "RSA_DECRYPT_OAEP_3072_SHA256"
    protection_level = "SOFTWARE"
  }

  lifecycle {
    prevent_destroy = true
  }
}

# ---------------------------------------------------------------------------
# Identidade de abertura: a UNICA que abre a chave, e com login no banco para ler blockchain.record
# ---------------------------------------------------------------------------
module "sa_blockchain_opener" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "blockchain-opener-sa"
  display_name = "Blockchain opener (conferencia das assinaturas)"
}

resource "google_kms_crypto_key_iam_member" "blockchain_opener_decrypter" {
  crypto_key_id = google_kms_crypto_key.attendance_blockchain.id
  role          = "roles/cloudkms.cryptoKeyDecrypter"
  member        = module.sa_blockchain_opener.member
}

# Usuario IAM do Postgres = e-mail da SA sem `.gserviceaccount.com` (padrao de attendance_services.tf). O papel de banco
# `blockchain_opener` nasce na migration 012; a ligacao dele com este usuario e GRANT manual depois dela (T805b), nao HCL.
resource "google_sql_user" "blockchain_opener_iam" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_blockchain_opener.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

resource "google_project_iam_member" "blockchain_opener_sql_ar_db" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.value
  member   = module.sa_blockchain_opener.member

  condition {
    title       = "only-enlite-ar-db"
    description = "spec 122: Cloud SQL do blockchain-opener so na enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

# ---------------------------------------------------------------------------
# Identidade da rotina horaria (Cloud Scheduler -> attendance-service). Sem papel de projeto, sem banco, sem chave.
# ---------------------------------------------------------------------------
module "sa_blockchain_sweep" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "blockchain-sweep-sa"
  display_name = "Blockchain sweep (rotina horaria do attendance)"
}

# O attendance-service e adotado por data source/import (attendance_retention.tf, attendance_services.tf): o binding
# so cria o run.invoker. A mesma identidade tambem precisa estar em ALLOWED_SERVICE_CALLERS do servico (env do deploy, nao HCL).
resource "google_cloud_run_v2_service_iam_member" "blockchain_sweep_invokes_attendance" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = "attendance-service"
  role     = "roles/run.invoker"
  member   = module.sa_blockchain_sweep.member
}
