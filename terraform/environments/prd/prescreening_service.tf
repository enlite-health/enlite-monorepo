# ---------------------------------------------------------------------------
# prescreening-service (spec 114, DF-1 e DF-15): instância Cloud SQL própria, chave CMEK própria, conta única,
# eventos serviço -> monólito (Pub/Sub push + DLQ + alarme), fila de expiração e permissões de chamada nos dois sentidos.
# ---------------------------------------------------------------------------
# NÃO APLICADO — apply é GATE do Gabriel. Só recurso novo; nenhum recurso existente é tocado.
#
# Por que NÃO usa `module "sql_enlite_ar_db"` como molde: o módulo `cloud-sql` não expõe `encryption_key_name` (CMEK).
# A instância vive em `cloud_sql.tf` pelo módulo; esta é declarada direto, com cada escolha abaixo.
# Escolhas da instância (todas decididas aqui, sem herança):
#   - região southamerica-west1 (a mesma de `cloud_sql.tf:7`), ZONAL, Postgres 15, ENTERPRISE (shared-core só existe nela);
#   - tier db-g1-small (shared-core, 1,7 GB): ~730 pré-screenings/mês. Sem SLA de shared-core; subir para db-custom-1-3840 é troca de 1 linha;
#   - disco SSD de 10 GB (mínimo), com autoresize;
#   - CMEK própria (SUP-1 da spec): chave em keyring próprio, rotação de 365 dias;
#   - SSL: ssl_mode TRUSTED_CLIENT_CERTIFICATE_REQUIRED (o mesmo da enlite-ar-db), nenhuma rede autorizada;
#   - backup diário + PITR (7 dias de log); backups na MESMA região (CMEK exige chave na região do backup; ver pendência D920);
#   - deletion_protection ligado;
#   - login do serviço por IAM (sem senha, sem secret), como o attendance (`attendance_services.tf:46`).
#
# Sentidos de chamada:
#   monólito -> serviço: `enlite-functions-sa` ganha run.invoker no Cloud Run `prescreening-service`.
#   serviço -> monólito: o `worker-functions` é público (`cloud_run.tf` allow_all) e a trava é o `internalAuthMiddleware` (OIDC com
#     audience = `worker_functions_run_url`): não há binding IAM a declarar; a SA do serviço só precisa emitir ID token com essa audience.
#   serviço -> monólito, eventos: tópico `prescreening-events` + push com OIDC de `pubsub-invoker` (molde `talentum_inbox.tf:16-72`).
#
# DÍVIDA HERDADA (igual ao attendance): o Cloud Run de prd está fora do terraform e o serviço só existe depois do 1º deploy. Os dois
# `run.invoker` abaixo apontam pelo NOME LITERAL e só aplicam depois do deploy: no 1º apply use `-target` nos demais recursos.

locals {
  prescreening_labels = { service = "prescreening-service", setor = "recrutamento" }
}

# ---------------------------------------------------------------------------
# Conta de serviço única
# ---------------------------------------------------------------------------
module "sa_prescreening" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "prescreening-sa"
  display_name = "Prescreening Service"
  project_roles = [
    "roles/aiplatform.user", # motor de notas (Vertex, DF-8)
  ]
}

# ---------------------------------------------------------------------------
# Chave de cifra (CMEK) própria
# ---------------------------------------------------------------------------
resource "google_kms_key_ring" "prescreening" {
  project  = var.project_id
  name     = "prescreening-keys"
  location = var.region
}

resource "google_kms_crypto_key" "prescreening_sql" {
  name            = "sql-key"
  key_ring        = google_kms_key_ring.prescreening.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "31536000s" # 365 dias

  lifecycle {
    prevent_destroy = true
  }
}

# Agente de serviço do Cloud SQL: cifra/decifra pela chave. O serviço NÃO recebe permissão na chave.
resource "google_project_service_identity" "prescreening_sqladmin" {
  provider = google-beta
  project  = var.project_id
  service  = "sqladmin.googleapis.com"
}

resource "google_kms_crypto_key_iam_member" "prescreening_sql_agent" {
  crypto_key_id = google_kms_crypto_key.prescreening_sql.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${google_project_service_identity.prescreening_sqladmin.email}"
}

# ---------------------------------------------------------------------------
# Instância, banco e usuário de runtime
# ---------------------------------------------------------------------------
resource "google_sql_database_instance" "prescreening" {
  project             = var.project_id
  name                = "prescreening-db"
  region              = var.region
  database_version    = "POSTGRES_15"
  encryption_key_name = google_kms_crypto_key.prescreening_sql.id
  deletion_protection = true

  settings {
    tier              = "db-g1-small"
    edition           = "ENTERPRISE"
    availability_type = "ZONAL"
    disk_size         = 10
    disk_type         = "PD_SSD"
    disk_autoresize   = true
    user_labels       = local.prescreening_labels

    location_preference {
      zone = "${var.region}-b"
    }

    database_flags {
      name  = "cloudsql.iam_authentication"
      value = "on"
    }

    backup_configuration {
      enabled                        = true
      start_time                     = "03:00"
      location                       = var.region
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7

      backup_retention_settings {
        retained_backups = 7
        retention_unit   = "COUNT"
      }
    }

    # Nenhuma rede autorizada: acesso só pelo socket /cloudsql (Cloud Run) e cloud-sql-proxy (operação).
    ip_configuration {
      ipv4_enabled = true
      require_ssl  = true # a API recusa TRUSTED_CLIENT_CERTIFICATE_REQUIRED com requireSsl=false
      ssl_mode     = "TRUSTED_CLIENT_CERTIFICATE_REQUIRED"
    }
  }

  depends_on = [google_kms_crypto_key_iam_member.prescreening_sql_agent]
}

resource "google_sql_database" "prescreening" {
  project  = var.project_id
  instance = google_sql_database_instance.prescreening.name
  name     = "prescreening"
}

# Login IAM da SA do serviço: nome = e-mail SEM `.gserviceaccount.com`, sem senha. As GRANTs da role de runtime
# (schema `prescreening`) são da migration do serviço (T004).
resource "google_sql_user" "prescreening_iam" {
  project  = var.project_id
  instance = google_sql_database_instance.prescreening.name
  name     = trimsuffix(module.sa_prescreening.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# Cloud SQL só nesta instância (condição; mesmo padrão de `attendance_services.tf:53`).
resource "google_project_iam_member" "prescreening_sql" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.value
  member   = module.sa_prescreening.member

  condition {
    title       = "only-prescreening-db"
    description = "spec 114: Cloud SQL do prescreening-service so na prescreening-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${google_sql_database_instance.prescreening.name}\""
  }
}

# ---------------------------------------------------------------------------
# Eventos serviço -> monólito (DF-15): tópico + push + DLQ + alarme
# ---------------------------------------------------------------------------
# A mensagem leva só o identificador do evento no outbox do serviço: nenhum texto, nenhum dado pessoal (DF-6, DF-13).
resource "google_pubsub_topic" "prescreening_events" {
  project = var.project_id
  name    = "prescreening-events"
  labels  = local.prescreening_labels
}

resource "google_pubsub_topic" "prescreening_events_dlq" {
  project = var.project_id
  name    = "prescreening-events-dlq"
  labels  = local.prescreening_labels
}

resource "google_pubsub_subscription" "prescreening_events_push" {
  project = var.project_id
  name    = "prescreening-events-push"
  topic   = google_pubsub_topic.prescreening_events.id

  ack_deadline_seconds       = 60
  message_retention_duration = "604800s"

  expiration_policy {
    ttl = "2678400s"
  }

  push_config {
    push_endpoint = "${var.events_api_base_url}/api/internal/prescreening/events"
    oidc_token {
      service_account_email = module.sa_pubsub_invoker.email
      audience              = var.worker_functions_run_url
    }
  }

  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.prescreening_events_dlq.id
    max_delivery_attempts = 5
  }
}

# Assinatura de leitura do DLQ: sem ela o tópico morto não retém nada e o alarme não tem o que medir.
resource "google_pubsub_subscription" "prescreening_events_dlq_pull" {
  project = var.project_id
  name    = "prescreening-events-dlq-pull"
  topic   = google_pubsub_topic.prescreening_events_dlq.id

  ack_deadline_seconds       = 60
  message_retention_duration = "604800s"

  expiration_policy {
    ttl = "" # nunca expira
  }
}

# O dead-letter exige o agente do Pub/Sub publicando no DLQ e assinando a subscription de origem.
resource "google_pubsub_topic_iam_member" "prescreening_events_dlq_publisher" {
  project = var.project_id
  topic   = google_pubsub_topic.prescreening_events_dlq.name
  role    = "roles/pubsub.publisher"
  member  = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

resource "google_pubsub_subscription_iam_member" "prescreening_events_push_subscriber" {
  project      = var.project_id
  subscription = google_pubsub_subscription.prescreening_events_push.name
  role         = "roles/pubsub.subscriber"
  member       = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

# Só o serviço publica, e só neste tópico (sem papel de projeto).
resource "google_pubsub_topic_iam_member" "prescreening_events_publisher" {
  project = var.project_id
  topic   = google_pubsub_topic.prescreening_events.name
  role    = "roles/pubsub.publisher"
  member  = module.sa_prescreening.member
}

resource "google_monitoring_alert_policy" "prescreening_events_dlq" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Eventos do prescreening-service na fila morta (DLQ)"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Evento do pré-screening não chegou ao monólito: o card do Kanban pode estar desatualizado"
    content   = <<-EOT
      ## O que este alerta afirma
      Há mensagem parada na assinatura `prescreening-events-dlq-pull`: o monólito recusou o evento 5 vezes
      (`POST /api/internal/prescreening/events`). Só contagem; a mensagem leva identificador, nunca texto da prestadora.

      ## Primeiros passos
      1. Ler os logs do `worker-functions` na rota acima (status e código, sem PII).
      2. Corrigir a causa e republicar da DLQ para `prescreening-events`; o consumidor é idempotente.
    EOT
  }

  alert_strategy {
    auto_close = "604800s"
  }

  conditions {
    display_name = "mensagens na DLQ do prescreening-service"
    condition_threshold {
      filter          = "metric.type=\"pubsub.googleapis.com/subscription/num_undelivered_messages\" AND resource.type=\"pubsub_subscription\" AND resource.label.\"subscription_id\"=\"${google_pubsub_subscription.prescreening_events_dlq_pull.name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "300s"

      aggregations {
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_MAX"
      }
    }
  }
}

# ---------------------------------------------------------------------------
# Fila de expiração (Cloud Tasks): o serviço agenda a expiração de 24 h (SUP-7) e a fila chama o próprio serviço.
# ---------------------------------------------------------------------------
resource "google_cloud_tasks_queue" "prescreening_expiration" {
  project  = var.project_id
  location = "southamerica-east1" # Cloud Tasks nao existe em southamerica-west1 (API 400); mesma regiao das filas de cloud_tasks.tf
  name     = "prescreening-expiration"

  rate_limits {
    max_dispatches_per_second = 5
    max_concurrent_dispatches = 5
  }

  retry_config {
    max_attempts  = 5
    min_backoff   = "30s"
    max_backoff   = "600s"
    max_doublings = 4
  }
}

# Só o serviço enfileira, e só nesta fila; e só ele pode "ser" a SA do token OIDC da tarefa (actAs em si mesma).
resource "google_cloud_tasks_queue_iam_member" "prescreening_enqueuer" {
  project  = var.project_id
  location = google_cloud_tasks_queue.prescreening_expiration.location
  name     = google_cloud_tasks_queue.prescreening_expiration.name
  role     = "roles/cloudtasks.enqueuer"
  member   = module.sa_prescreening.member
}

resource "google_service_account_iam_member" "prescreening_acts_as_self" {
  service_account_id = module.sa_prescreening.name
  role               = "roles/iam.serviceAccountUser"
  member             = module.sa_prescreening.member
}

# ---------------------------------------------------------------------------
# Permissões de chamada ao Cloud Run `prescreening-service` (só aplicam depois do 1º deploy; ver cabeçalho)
# ---------------------------------------------------------------------------
# monólito -> serviço (DF-15; carga da cópia das perguntas, elegibilidade inversa etc.)
resource "google_cloud_run_v2_service_iam_member" "wf_invoca_prescreening" {
  project  = var.project_id
  location = var.region
  name     = "prescreening-service"
  role     = "roles/run.invoker"
  member   = module.sa_enlite_functions.member
}

# Cloud Tasks -> serviço (expiração): a tarefa leva o OIDC da própria SA do serviço.
resource "google_cloud_run_v2_service_iam_member" "prescreening_invoca_self" {
  project  = var.project_id
  location = var.region
  name     = "prescreening-service"
  role     = "roles/run.invoker"
  member   = module.sa_prescreening.member
}

# BFF mobile -> serviço (spec 114): o serviço só é chamado por BFFs.
resource "google_cloud_run_v2_service_iam_member" "mobile_bff_invoca_prescreening" {
  project  = var.project_id
  location = var.region
  name     = "prescreening-service"
  role     = "roles/run.invoker"
  member   = module.sa_mobile_bff.member
}

# BFF do backoffice -> serviço (spec 114).
resource "google_cloud_run_v2_service_iam_member" "backoffice_bff_invoca_prescreening" {
  project  = var.project_id
  location = var.region
  name     = "prescreening-service"
  role     = "roles/run.invoker"
  member   = module.sa_backoffice_bff.member
}

# O serviço verifica o token interno (ES256): lê a chave PÚBLICA (cada verificador traz o seu grant; ver internal_token_key.tf).
# `_member` (aditivo): o `_binding` do signer é dono só de `cloudkms.signer`, papel distinto, sem conflito.
resource "google_kms_crypto_key_iam_member" "prescreening_verifica_token_interno" {
  crypto_key_id = google_kms_crypto_key.internal_token_signing.id
  role          = "roles/cloudkms.publicKeyViewer"
  member        = module.sa_prescreening.member
}
