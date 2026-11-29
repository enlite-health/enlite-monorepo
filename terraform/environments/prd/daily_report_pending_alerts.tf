# ---------------------------------------------------------------------------
# Informe da guarda pendente (change reporte-diario-pendente-om-cifra, D840/D841, DC-5/DC-16): alerta à coordenação a cada 15 min
# ---------------------------------------------------------------------------
# NÃO APLICADO — apply é GATE do Gabriel, depois do deploy da main (a rota
# POST /api/internal/daily-report/pending-alerts precisa existir antes do primeiro disparo) e DEPOIS de o attendance servir
# GET /internal/v1/presence/closed (a rota devolve 500 se o attendance estiver fora do ar ou sem a rota).
#
# AGENDADOR PRÓPRIO: este job NÃO liga o `presence-alerts` (presence_alerts.tf) e vice-versa.
# O job nasceu pausado e foi LIGADO em 29/11/2026 por decisão do Gabriel (`paused = false`; dryRun em prd: pending=0, failures=0).
# Para pausar de novo, ligar a flag `paused` neste arquivo e aplicar (nunca `gcloud scheduler jobs resume/pause`: o HCL é a autoridade). Antes de ligar, medir o atraso real com `{"dryRun": true}` (nenhum canal é tocado).
# Todos os recursos são NOVOS (nada a importar). O `apply` de prd TAMBÉM cria os recursos de presence_alerts.tf enquanto ele não tiver sido aplicado:
# medir o `plan` de prd antes (a role `roles/run.invoker` do WF sobre o attendance, `wf_invokes_attendance`, vive em presence_alerts.tf e serve às duas rotas).
# Molde: presence_alerts.tf (Scheduler com X-Internal-Secret de internal-token-secret + métrica de log + alert policy).

resource "google_cloud_scheduler_job" "daily_report_pending_alerts" {
  project          = var.project_id
  region           = var.scheduler_region
  name             = "daily-report-pending-alerts"
  description      = "D840: alerta à coordenação do informe da guarda sem envio 4 h depois da saída. Idempotente (UNIQUE kind+occurrence_id). Ligado em 29/11/2026."
  schedule         = "*/15 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"
  paused           = false

  # Retry curto: a rota é idempotente e o Scheduler é "at least once" (500 -> retry; attendance fora do ar = 500).
  retry_config {
    retry_count          = 2
    max_backoff_duration = "300s"
    max_doublings        = 3
    max_retry_duration   = "0s"
    min_backoff_duration = "5s"
  }

  http_target {
    http_method = "POST"
    uri         = "${var.events_api_base_url}/api/internal/daily-report/pending-alerts"
    headers = {
      "X-Internal-Secret" = data.google_secret_manager_secret_version.internal_token.secret_data
    }
  }
}

# O controller loga `[daily-report/pending-alerts] done` (INFO, só contagens, sem PII) a CADA execução que termina com 200.
resource "google_logging_metric" "daily_report_pending_alerts_run" {
  project     = var.project_id
  name        = "daily_report_pending_alerts_run"
  description = "Execuções concluídas (HTTP 200) da rota POST /api/internal/daily-report/pending-alerts (job daily-report-pending-alerts, a cada 15 min)."
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND jsonPayload.msg=\"[daily-report/pending-alerts] done\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

# Alarme de NÃO-EXECUÇÃO: nenhuma execução concluída por 45 min (3 ciclos de 15 min).
# Nasceu desabilitado porque, com o job pausado, ele dispararia (ausência é exatamente o que o job pausado produz).
# Ligado em 29/11/2026 junto com o job (`enabled = true`), por decisão do Gabriel. Se o job voltar a ser pausado, desligar a política NO MESMO apply.
resource "google_monitoring_alert_policy" "daily_report_pending_alerts_run_missing" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Alerta do informe pendente à coordenação não executou (job daily-report-pending-alerts)"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Alerta do informe pendente não executou há 45 min: informes de guarda sem envio podem não estar chegando à coordenação"
    content   = <<-EOT
      ## Impacto
      A rotina `POST /api/internal/daily-report/pending-alerts` não concluiu nenhuma execução (log `[daily-report/pending-alerts] done`) por 45 minutos.
      Sem ela, a coordenação não é avisada do informe da guarda sem envio 4 h depois da saída.

      ## Modos de falha (em ordem de probabilidade)
      1. **Job pausado / não aplicado** — `gcloud scheduler jobs describe daily-report-pending-alerts --location=southamerica-east1`.
      2. **Rota respondendo 500** — attendance fora do ar ou sem a rota `GET /internal/v1/presence/closed` (a rota devolve 500 para o Scheduler re-tentar) ou erro do worker-functions.
      3. **Segredo interno divergente** — 401/403 na chamada do Scheduler.

      ## Correção
      Despausar pelo HCL ou disparar uma vez à mão (idempotente; `{"dryRun": true}` só mede, não grava nem avisa ninguém):
      `curl -X POST -H "X-Internal-Secret: $SEGREDO" -H "Content-Type: application/json" -d '{"dryRun": true}' "$BASE/api/internal/daily-report/pending-alerts"`.
    EOT
  }

  alert_strategy {
    auto_close = "604800s"
  }

  conditions {
    display_name = "nenhuma execução do alerta do informe pendente em 45 min"
    condition_absent {
      filter   = "metric.type=\"logging.googleapis.com/user/daily_report_pending_alerts_run\" AND resource.type=\"cloud_run_revision\""
      duration = "2700s"

      trigger {
        count = 1
      }

      aggregations {
        alignment_period     = "900s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [google_logging_metric.daily_report_pending_alerts_run]
}
