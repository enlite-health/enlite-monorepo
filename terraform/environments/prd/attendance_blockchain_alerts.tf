# Spec 122 F5 (T502): metricas de log e alertas da rotina de carimbo blockchain do attendance.
#
# Sinal: a rota POST /internal/v1/blockchain/sweep loga UMA linha por execucao, so com contagens:
#   {"event":"blockchain_sweep","submitted":N,"confirmed":N,"pending_over_48h":N,"invalid":N,"failed":N}
# O attendance e um servico Cloud Run (Nest Logger), entao a linha chega em textPayload; por isso o filtro usa regex no texto.
# Canal: o de alertas de prd (var.events_notification_channel), como attendance_retention.tf.

resource "google_logging_metric" "blockchain_sweep_run" {
  project     = var.project_id
  name        = "blockchain_sweep_run"
  description = "Carimbo blockchain (spec 122): execucao concluida da rotina horaria blockchain-sweep"
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"attendance-service\" AND textPayload=~\"\\\"event\\\":\\\"blockchain_sweep\\\"\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

# pending_over_48h = network_ref IS NULL e created_at ha mais de 48 h (nunca submitted_at: o reenvio zeraria o alerta).
resource "google_logging_metric" "blockchain_sweep_pending_over_48h" {
  project     = var.project_id
  name        = "blockchain_sweep_pending_over_48h"
  description = "Carimbo blockchain (spec 122): execucao que terminou com registro sem recibo ha mais de 48 h"
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"attendance-service\" AND textPayload=~\"\\\"event\\\":\\\"blockchain_sweep\\\".*\\\"pending_over_48h\\\":[1-9]\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

# invalid = cabecalho do bloco que nao bate com o recibo. Nao se confunde com "ainda nao confirmou".
resource "google_logging_metric" "blockchain_sweep_invalid" {
  project     = var.project_id
  name        = "blockchain_sweep_invalid"
  description = "Carimbo blockchain (spec 122): execucao que terminou com recibo contra o cabecalho do bloco que nao bate (INVALID)"
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"attendance-service\" AND textPayload=~\"\\\"event\\\":\\\"blockchain_sweep\\\".*\\\"invalid\\\":[1-9]\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_monitoring_alert_policy" "blockchain_sweep_findings" {
  project      = var.project_id
  display_name = "[URGENTE] Carimbo blockchain: registro sem recibo ha mais de 48 h ou recibo invalido (blockchain_sweep)"
  combiner     = "OR"
  enabled      = true
  severity     = "ERROR"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Carimbo blockchain: pendente ha mais de 48 h ou INVALID"
    content   = "A rotina blockchain-sweep terminou com pending_over_48h > 0 (registro sem recibo ha mais de 48 h: rede de carimbo fora do ar ou envio falhando) ou invalid > 0 (recibo que nao bate com o cabecalho do bloco). Ver a linha event=blockchain_sweep nos logs do attendance-service (so contagens) e conferir um registro com `gcloud run jobs execute blockchain-verify --region=southamerica-west1 --project=enlite-prd --args=dist/scripts/blockchain-verify.js,<id> --wait`. A rotina e idempotente."
  }

  alert_strategy {
    auto_close = "86400s"
  }

  conditions {
    display_name = "execucao com pending_over_48h > 0"
    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/blockchain_sweep_pending_over_48h\" AND resource.type=\"cloud_run_revision\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      trigger {
        count = 1
      }

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  conditions {
    display_name = "execucao com invalid > 0"
    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/blockchain_sweep_invalid\" AND resource.type=\"cloud_run_revision\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      trigger {
        count = 1
      }

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [
    google_logging_metric.blockchain_sweep_pending_over_48h,
    google_logging_metric.blockchain_sweep_invalid,
  ]
}

# Alarme de NAO-EXECUCAO: nenhuma execucao em 3 h. COM A ROTINA PAUSADA ELE DISPARARIA (ausencia e o que a rotina pausada
# produz), por isso nasce `enabled = false`. Ao ligar a rotina (paused = false, T806), ligar a politica NO MESMO apply.
resource "google_monitoring_alert_policy" "blockchain_sweep_run_missing" {
  project      = var.project_id
  display_name = "[ATENCAO] Rotina de carimbo blockchain nao rodou ha 3 h (blockchain-sweep)"
  combiner     = "OR"
  enabled      = false
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Rotina de carimbo blockchain sem rodar ha 3 h: registros ficam pendentes"
    content   = "Nenhuma linha event=blockchain_sweep em 3 h. Modos de falha: Scheduler pausado (`gcloud scheduler jobs describe blockchain-sweep --location=southamerica-east1 --project=enlite-prd`), attendance fora do ar ou com 401/403 (blockchain-sweep-sa fora de ALLOWED_SERVICE_CALLERS ou audience diferente de SERVICE_AUDIENCE), rota estourando os 300 s. A rotina e idempotente; despausar pelo HCL (`paused = false`)."
  }

  alert_strategy {
    auto_close = "604800s"
  }

  conditions {
    display_name = "sem event=blockchain_sweep ha 3 h"
    condition_absent {
      filter   = "metric.type=\"logging.googleapis.com/user/blockchain_sweep_run\" AND resource.type=\"cloud_run_revision\""
      duration = "10800s"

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

  depends_on = [google_logging_metric.blockchain_sweep_run]
}
