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

# ---------------------------------------------------------------------------
# Tarefa de conferencia (T502/T403): node dist/scripts/blockchain-verify.js <id>... ; sem agenda, so disparada a mao
# ---------------------------------------------------------------------------
# Imagem: a do attendance-service NO MOMENTO da criacao (data source em attendance_retention.tf); depois o HCL a ignora e quem a
# renova e o passo "Atualiza a imagem do job blockchain-verify" do deploy.yml do attendance (T403, F29). Sem args proprios: os IDs
# entram em `gcloud run jobs execute blockchain-verify --args=dist/scripts/blockchain-verify.js,<id>`.
resource "google_cloud_run_v2_job" "blockchain_verify" {
  project  = var.project_id
  name     = "blockchain-verify"
  location = "southamerica-west1"

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = module.sa_blockchain_opener.email
      max_retries     = 0
      timeout         = "300s"

      containers {
        image   = data.google_cloud_run_v2_service.attendance.template[0].containers[0].image
        command = ["node"]
        args    = ["dist/scripts/blockchain-verify.js"]

        env {
          name  = "NODE_ENV"
          value = "production"
        }
        env {
          name  = "INSTANCE_CONNECTION_NAME"
          value = module.sql_enlite_ar_db.connection_name
        }
        env {
          name  = "DB_NAME"
          value = "enlite_ar"
        }
        env {
          name  = "DB_USER"
          value = google_sql_user.blockchain_opener_iam.name
        }
        # Recurso da chave SEM a versao: a versao vem de key_version do registro.
        env {
          name  = "RECORD_OPEN_KEY"
          value = google_kms_crypto_key.attendance_blockchain.id
        }

        resources {
          limits = {
            cpu    = "1"
            memory = "512Mi"
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      template[0].template[0].containers[0].image,
      client,
      client_version,
    ]
  }
}

# ---------------------------------------------------------------------------
# Rotina horaria: POST /internal/v1/blockchain/sweep no attendance, com OIDC da blockchain-sweep-sa
# ---------------------------------------------------------------------------
# NASCE PAUSADA: ligar e ato do Gabriel, em PR proprio depois do deploy da rota (T806). Para ligar, trocar para `paused = false`
# e aplicar (nunca `gcloud scheduler jobs resume`: o HCL e a autoridade) e ligar o alerta "3 h sem rodar" NO MESMO apply.
# audience = SERVICE_AUDIENCE do attendance (deploy.yml); o servico confere audience e e-mail em ALLOWED_SERVICE_CALLERS.
resource "google_cloud_scheduler_job" "blockchain_sweep" {
  project          = var.project_id
  region           = var.scheduler_region
  name             = "blockchain-sweep"
  description      = "Spec 122: envia ao carimbo o que nao tem recibo, confirma o que tem e reenvia o de mais de 48 h (so contagens no log). Idempotente."
  schedule         = "0 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"
  paused           = true

  # Pior caso da rotina: 200 s (spec 7.6), dentro dos 300 s. Sem retry: a proxima hora refaz, e a rotina e idempotente.
  retry_config {
    retry_count          = 0
    max_backoff_duration = "3600s"
    max_doublings        = 5
    max_retry_duration   = "0s"
    min_backoff_duration = "5s"
  }

  http_target {
    http_method = "POST"
    uri         = "${data.google_cloud_run_v2_service.attendance.uri}/internal/v1/blockchain/sweep"

    oidc_token {
      service_account_email = module.sa_blockchain_sweep.email
      audience              = data.google_cloud_run_v2_service.attendance.uri
    }
  }

  depends_on = [google_cloud_run_v2_service_iam_member.blockchain_sweep_invokes_attendance]
}
