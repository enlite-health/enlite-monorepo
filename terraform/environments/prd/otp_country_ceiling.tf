# D873/DS-8 (change app-prestador-entrada-e-celular-internacional): o teto diario de OTP por pais (ou o total estrangeiro) bateu → e-mail
# (var.events_notification_channel). Mesmo desenho de otp_global_ceiling.tf. O log do worker-functions traz ddi, cap e scope, nunca telefone.
resource "google_logging_metric" "otp_country_ceiling_reached" {
  project = var.project_id
  name    = "otp_country_ceiling_reached"
  filter  = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND jsonPayload.msg=\"otp_country_ceiling_reached\""
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_monitoring_alert_policy" "otp_country_ceiling_reached" {
  project               = var.project_id
  display_name          = "[ATENCAO] OTP: teto por pais atingido (OTP_COUNTRY_DAILY_MAX / OTP_FOREIGN_DAILY_MAX)"
  combiner              = "OR"
  enabled               = true
  severity              = "WARNING"
  notification_channels = [var.events_notification_channel]
  documentation {
    mime_type = "text/markdown"
    subject   = "OTP: teto por pais atingido"
    content   = "O worker-functions recusou envio de OTP a numero estrangeiro porque o pais (OTP_COUNTRY_DAILY_MAX, padrao 10) ou o total estrangeiro (OTP_FOREIGN_DAILY_MAX, padrao 30) chegou ao teto do dia (Buenos Aires). O app mostra o aviso de pais sem envio (400 PHONE_COUNTRY_NOT_SUPPORTED). Pode ser prestador legitimo morando fora ou bombeamento de SMS (SMS pumping): conferir em Cloud Logging jsonPayload.msg=\"otp_country_ceiling_reached\" (campos ddi, cap e scope; nunca telefone) e o volume no console da Twilio. Mudar o teto = mudar a env no Cloud Run."
  }
  alert_strategy {
    auto_close = "86400s"
  }
  conditions {
    display_name = "otp_country_ceiling_reached > 0 em 5 min"
    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/otp_country_ceiling_reached\" AND resource.type=\"cloud_run_revision\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"
      trigger {
        count = 1
      }
      aggregations {
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_SUM"
      }
    }
  }
  depends_on = [google_logging_metric.otp_country_ceiling_reached]
}
