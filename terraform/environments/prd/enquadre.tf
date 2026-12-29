# ---------------------------------------------------------------------------
# Enquadre (spec 052, Fase 3) — cofre da transcrição e agendadores da esteira pós-call
# ---------------------------------------------------------------------------
# ⚠️ ESTES RECURSOS NÃO FORAM APLICADOS. Escritos para revisão: falta o "vai" do Gabriel (regra do CLAUDE.md:
# infra de prd para antes do apply). Todos NOVOS — nenhum import. Molde: `admission.tf` (NÃO editado).
#
# Ordem (desarmar → importar → alinhar): nada do enquadre existe em prd → nada a desarmar nem importar; este arquivo é o "alinhar".
# O state da admissão devolve 403 em storage.buckets.get (conta pessoal fora do IAM autoritativo): o plan e o apply deste arquivo
# vão SÓ com `-target` nos endereços abaixo.
#
# Reaproveita do `admission.tf` (sem copiar): `local.admission_region`, `local.admission_tf_admin_member`,
# `var.admission_vault_readers` (a mesma lista de resgate), `var.admission_vault_retention_seconds`, o agente de serviço do GCS
# (`data.google_storage_project_service_account.gcs`) e o secret `internal-token-secret`.
#
# Env do Cloud Run (ENQUADRE_TRANSCRIPT_VAULT_BUCKET) NÃO é deste arquivo: vive em `.github/workflows/backend-prd.yml`.
# Sem bucket de ensaio, sem métricas e sem alertas por ora (lista de pendências da fase).

locals {
  # Os jobs do enquadre (separados dos da admissão — D506). Mesma cadência: post-call a cada 15 min, import defasado 7 min
  # (o import lê o que o post-call acabou de fechar).
  enquadre_jobs = {
    enquadre-post-call = {
      schedule = "*/15 * * * *"
      path     = "/api/internal/jobs/enquadre-post-call"
    }
    enquadre-import = {
      schedule = "7,22,37,52 * * * *"
      path     = "/api/internal/jobs/enquadre-import"
    }
    # spec 119 F41(c): renova os canais events.watch da agenda do encuadre (vencem em ~7 dias) e lê o delta ao final. De hora em
    # hora; a rota roda `internalAuthMiddleware` (X-Internal-Secret, sem oidc_token), igual aos demais jobs deste arquivo.
    enquadre-calendar-watch-renew = {
      schedule = "13 * * * *"
      path     = "/api/internal/enquadre/calendar-watch/renew"
    }
  }
}

# ---------------------------------------------------------------------------
# Cofre: chave KMS própria + bucket CMEK
# ---------------------------------------------------------------------------
resource "google_kms_key_ring" "enquadre_vault" {
  project  = var.project_id
  name     = "enquadre-vault"
  location = local.admission_region
}

resource "google_kms_crypto_key" "enquadre_transcripts" {
  name            = "enquadre-transcripts"
  key_ring        = google_kms_key_ring.enquadre_vault.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "31536000s" # anual

  lifecycle {
    prevent_destroy = true
  }
}

# O bucket cifra/decifra pela identidade do agente de serviço do Storage — o backend NÃO recebe permissão na chave.
resource "google_kms_crypto_key_iam_member" "enquadre_vault_gcs_agent" {
  crypto_key_id = google_kms_crypto_key.enquadre_transcripts.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${data.google_storage_project_service_account.gcs.email_address}"
}

# Sem o módulo `storage`: ele não expõe CMEK/versionamento/retention (T13). Mesmos atributos do cofre da admissão.
resource "google_storage_bucket" "enquadre_transcripts" {
  project                     = var.project_id
  name                        = "enlite-enquadre-transcripts-prd"
  labels                      = { service = "enlite-enquadre-transcripts-prd", setor = "recrutamento" }
  location                    = "SOUTHAMERICA-WEST1"
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  encryption {
    default_kms_key_name = google_kms_crypto_key.enquadre_transcripts.id
  }

  versioning {
    enabled = true
  }

  soft_delete_policy {
    retention_duration_seconds = 90 * 86400
  }

  # Destravada de propósito (mesma decisão da admissão): is_locked é irreversível.
  retention_policy {
    retention_period = var.admission_vault_retention_seconds
    is_locked        = false
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_kms_crypto_key_iam_member.enquadre_vault_gcs_agent]
}

# IAM do cofre: política AUTORITATIVA (mesmo motivo da admissão: tira os vínculos legacy padrão de projectViewer/Editor/Owner).
# - Backend: SÓ cria objeto. Não lê, não lista, não apaga, não sobrescreve.
# - Leitura: só o resgate (`var.admission_vault_readers`). Lista vazia = nenhum binding.
# - tf-admin: legacyBucketOwner EXPLÍCITO e só dele (administra o bucket, não lê a transcrição).
data "google_iam_policy" "enquadre_transcripts" {
  binding {
    role    = "roles/storage.objectCreator"
    members = [module.sa_enlite_functions.member]
  }

  dynamic "binding" {
    for_each = length(var.admission_vault_readers) > 0 ? [1] : []
    content {
      role    = "roles/storage.objectViewer"
      members = var.admission_vault_readers
    }
  }

  binding {
    role    = "roles/storage.legacyBucketOwner"
    members = [local.admission_tf_admin_member]
  }
}

resource "google_storage_bucket_iam_policy" "enquadre_transcripts" {
  bucket      = google_storage_bucket.enquadre_transcripts.name
  policy_data = data.google_iam_policy.enquadre_transcripts.policy_data
}

# ---------------------------------------------------------------------------
# Schedulers (molde: admission.tf — X-Internal-Secret do secret internal-token-secret). ATIVOS (Gabriel, 14/10).
# ---------------------------------------------------------------------------
resource "google_cloud_scheduler_job" "enquadre" {
  for_each = local.enquadre_jobs

  project          = var.project_id
  region           = var.scheduler_region
  name             = each.key
  schedule         = each.value.schedule
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"

  # Retry curto: os jobs são idempotentes e o Scheduler é "at least once".
  retry_config {
    retry_count          = 2
    max_backoff_duration = "3600s"
    max_doublings        = 5
    max_retry_duration   = "0s"
    min_backoff_duration = "5s"
  }

  http_target {
    http_method = "POST"
    uri         = "${var.events_api_base_url}${each.value.path}"
    body        = base64encode("{}")
    headers = {
      "Content-Type"      = "application/json"
      "X-Internal-Secret" = data.google_secret_manager_secret_version.internal_token.secret_data
    }
  }
}

# Spec 140 (DF-8 / RF-8): alarms for the hourly job enquadre-calendar-watch-renew (13 * * * *, job location southamerica-east1),
# route POST /api/internal/enquadre/calendar-watch/renew on worker-functions. It answered 503 for 14+ days with no alarm.
resource "google_logging_metric" "enquadre_calendar_watch_renew_5xx" {
  project     = var.project_id
  name        = "enquadre_calendar_watch_renew_5xx"
  description = "5xx responses of POST /api/internal/enquadre/calendar-watch/renew (Cloud Run request log)."
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND httpRequest.requestUrl:\"/api/internal/enquadre/calendar-watch/renew\" AND httpRequest.status>=500"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

# Success signal: the job's final log with errors=0. The route answers 200 even when a calendar fails, so 5xx alone misses that.
resource "google_logging_metric" "enquadre_calendar_watch_renew_ok" {
  project     = var.project_id
  name        = "enquadre_calendar_watch_renew_ok"
  description = "Runs of enquadre.calendar_watch_job that finished with errors=0."
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND jsonPayload.msg=\"enquadre.calendar_watch_job\" AND jsonPayload.errors=0"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

# Threshold: 3 or more 5xx in a rolling 3 h window. A failed run is normally 3 requests (retry_count = 2), so the first fully
# failed run already alarms. Without retries, 3 hourly runs (minute 13) span 2 h, so they still fit in the 3 h window with 1 h slack.
resource "google_monitoring_alert_policy" "enquadre_calendar_watch_renew_5xx" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Renovação do canal da agenda respondendo 5xx (job enquadre-calendar-watch-renew)"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Renovação do canal da agenda falhando: respostas aos convites podem não estar chegando"
    content   = <<-EOT
      ## Impacto
      `POST /api/internal/enquadre/calendar-watch/renew` respondeu 5xx 3 vezes ou mais em 3 h. O canal do Google Agenda não é
      criado/renovado, e as respostas aos convites do enquadre podem parar de ser gravadas.

      ## Primeiro passo
      Logs do serviço `worker-functions` (southamerica-west1) filtrando `httpRequest.requestUrl:"calendar-watch/renew"` e
      `jsonPayload.msg="enquadre.calendar_watch_job_failed"`. Conferir se a variável `ENQUADRE_CALENDAR_WEBHOOK_URL` existe
      na revisão que está servindo e se o último deploy mexeu nela.
    EOT
  }

  alert_strategy {
    auto_close = "604800s"
  }

  conditions {
    display_name = "3 ou mais respostas 5xx em 3 h"
    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/enquadre_calendar_watch_renew_5xx\" AND resource.type=\"cloud_run_revision\""
      comparison      = "COMPARISON_GT"
      threshold_value = 2
      duration        = "0s"
      trigger {
        count = 1
      }
      aggregations {
        alignment_period     = "10800s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [google_logging_metric.enquadre_calendar_watch_renew_5xx]
}

# Absence: alignment 1 h + duration 2 h = alarm about 3 h after the last good run. One missed run (2 h gap) does not fire.
# condition_absent stays silent if the metric never had data; the 5xx policy above covers that start.
resource "google_monitoring_alert_policy" "enquadre_calendar_watch_renew_missing" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Renovação do canal da agenda sem execução limpa há 3 h (job enquadre-calendar-watch-renew)"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Renovação do canal da agenda sem execução com errors=0 há 3 h"
    content   = <<-EOT
      ## Impacto
      Nenhuma execução de `enquadre.calendar_watch_job` terminou com `errors=0` em cerca de 3 h. As respostas aos convites do
      enquadre podem não estar sendo gravadas.

      ## Primeiro passo
      `gcloud scheduler jobs describe enquadre-calendar-watch-renew --location=southamerica-east1` (pausado? último status?).
      Se o job roda, ler nos logs do `worker-functions` o `errors` de `jsonPayload.msg="enquadre.calendar_watch_job"` e o
      `errorName` de `enquadre.calendar_watch_job_failed`.
    EOT
  }

  alert_strategy {
    auto_close = "604800s"
  }

  conditions {
    display_name = "nenhuma execução com errors=0 em 3 h"
    condition_absent {
      filter   = "metric.type=\"logging.googleapis.com/user/enquadre_calendar_watch_renew_ok\" AND resource.type=\"cloud_run_revision\""
      duration = "7200s"
      trigger {
        count = 1
      }
      aggregations {
        alignment_period     = "3600s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [google_logging_metric.enquadre_calendar_watch_renew_ok]
}
