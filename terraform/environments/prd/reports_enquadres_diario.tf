# ---------------------------------------------------------------------------
# Relatório diário de enquadres por e-mail (spec 112): todo dia às 18h10 de Buenos Aires.
# ---------------------------------------------------------------------------
# A rota POST /api/internal/reports/enquadres-diario precisa estar deployada (merge na main) ANTES do apply.
# Os DESTINATÁRIOS vivem AQUI, no corpo do job (spec 112, RF-4): trocar ou adicionar é um apply, sem deploy e sem tocar a
# config do serviço vivo. A rota aceita de 1 a 5. Para mudar a lista, editar `local.reports_enquadres_diario_to` e aplicar.
# Todos os recursos são NOVOS (nada a importar). Molde: daily_report_pending_alerts.tf (Scheduler + métrica de log + alerta).

locals {
  reports_enquadres_diario_to = [
    "marcel@enlite.health",
    "gabriel.g.stein@gmail.com", # o mesmo endereço que recebe o "Monitor Enlite prod" (e2e-prod/src/report/sendgridReporter.ts)
  ]
}

resource "google_cloud_scheduler_job" "reports_enquadres_diario" {
  project          = var.project_id
  region           = var.scheduler_region
  name             = "reports-enquadres-diario"
  description      = "Spec 112: relatório da semana de enquadres (dom a sáb, BA) por e-mail, todo dia às 18h10 de Buenos Aires."
  schedule         = "10 18 * * *"
  time_zone        = "America/Argentina/Buenos_Aires"
  attempt_deadline = "300s"

  # Retry curto. O Scheduler é "at least once": o pior caso é um e-mail duplicado no mesmo dia (aceito na spec 112;
  # a rota só lê o banco). 500 = SendGrid fora ou erro de banco -> re-tenta.
  retry_config {
    retry_count          = 2
    max_backoff_duration = "300s"
    max_doublings        = 3
    max_retry_duration   = "0s"
    min_backoff_duration = "30s"
  }

  http_target {
    http_method = "POST"
    uri         = "${var.events_api_base_url}/api/internal/reports/enquadres-diario"
    body        = base64encode(jsonencode({ to = local.reports_enquadres_diario_to }))
    headers = {
      "Content-Type"      = "application/json"
      "X-Internal-Secret" = data.google_secret_manager_secret_version.internal_token.secret_data
    }
  }
}

# O controller loga `[reports/enquadres-diario] done` (INFO, só contagens, sem destinatário) a cada execução que termina com 200.
# Só conta envio de verdade (`dryRun=false`): um dry run manual não pode esconder um dia sem e-mail.
resource "google_logging_metric" "reports_enquadres_diario_run" {
  project     = var.project_id
  name        = "reports_enquadres_diario_run"
  description = "Execuções concluídas (HTTP 200, sem dry run) da rota POST /api/internal/reports/enquadres-diario (job reports-enquadres-diario, diário 18h10 BA)."
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND jsonPayload.msg=\"[reports/enquadres-diario] done\" AND jsonPayload.dryRun=false"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

# Alarme de NÃO-EXECUÇÃO. Limites da API (molde attendance_retention.tf): duration <= 23h30m e alinhamento + duração <= 25 h.
# Job diário não dá falso alarme (buraco entre pontos alinhados ~22h30 < 23h30); um dia perdido dispara em até ~46h30.
resource "google_monitoring_alert_policy" "reports_enquadres_diario_run_missing" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Relatório diário de enquadres não executou"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Relatório diário de enquadres não executou: o e-mail das 18h10 pode não ter chegado"
    content   = <<-EOT
      ## Impacto
      A rotina `POST /api/internal/reports/enquadres-diario` não concluiu nenhum envio (log `[reports/enquadres-diario] done` com `dryRun=false`) em ~23 h 30 min.
      O e-mail diário de enquadres (18h10 de Buenos Aires) pode não ter chegado ao Marcel.

      ## Modos de falha (em ordem de probabilidade)
      1. **SendGrid fora do ar ou chave inválida** — a rota devolve 500 e o Scheduler esgota o retry. Ver os logs de erro do worker-functions (`EnquadreDailyReportInternalController:handle`).
      2. **Job pausado / não aplicado** — `gcloud scheduler jobs describe reports-enquadres-diario --location=southamerica-east1 --project=enlite-prd`.
      3. **Segredo interno divergente** — 401/403 na chamada do Scheduler.

      ## Correção
      Disparar uma vez à mão (envia o e-mail de novo; duplicado é aceitável): `gcloud scheduler jobs run reports-enquadres-diario --location=southamerica-east1 --project=enlite-prd`.
      Só medir, sem enviar: `curl -X POST -H "X-Internal-Secret: $SEGREDO" -H "Content-Type: application/json" -d '{"to":["x@example.com"],"dryRun":true}' "$BASE/api/internal/reports/enquadres-diario"`.
    EOT
  }

  alert_strategy {
    auto_close = "86400s"
  }

  conditions {
    display_name = "nenhum envio do relatório diário de enquadres em 23 h 30 min"
    condition_absent {
      filter   = "metric.type=\"logging.googleapis.com/user/reports_enquadres_diario_run\" AND resource.type=\"cloud_run_revision\""
      duration = "84600s"

      trigger {
        count = 1
      }

      aggregations {
        alignment_period     = "5400s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [google_logging_metric.reports_enquadres_diario_run]
}
