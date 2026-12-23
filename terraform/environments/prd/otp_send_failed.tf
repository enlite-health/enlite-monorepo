# Envio de OTP falhou por causa NOSSA (5xx): credencial/conta Twilio recusada (20003) ou erro inesperado.
# Incidente 11/12/2026: conta Twilio suspensa por saldo, 47 falhas em ~5h45 sem nenhum alerta.
# Recusa por usuario (60410, PHONE_IN_USE, rate limit) fica de fora: nao e falha da plataforma.
# Logs emitidos em StartPhoneVerificationUseCase.ts (catch do start).
resource "google_logging_metric" "otp_send_failed" {
  project = var.project_id
  name    = "otp_send_failed"
  filter  = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND jsonPayload.msg=(\"otp_twilio_auth_failed\" OR \"phone_verification_start_failed\")"
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_monitoring_alert_policy" "otp_send_failed" {
  project               = var.project_id
  display_name          = "[CRITICO] OTP: envio de codigo falhando (Twilio recusou ou erro interno)"
  combiner              = "OR"
  enabled               = true
  severity              = "CRITICAL"
  notification_channels = [var.events_notification_channel]
  documentation {
    mime_type = "text/markdown"
    subject   = "OTP: envio de codigo de verificacao falhando"
    content   = "phone-verification/start esta respondendo 500 (OTP_START_FAILED): nenhum prestador recebe codigo e o cadastro trava. Conferir em Cloud Logging jsonPayload.msg=\"otp_twilio_auth_failed\" (20003 = conta Twilio suspensa/credencial recusada: ver saldo e status no console Twilio, Billing) ou jsonPayload.msg=\"phone_verification_start_failed\" (erro inesperado; ver campos de erro e traceId)."
  }
  alert_strategy {
    auto_close = "86400s"
  }
  conditions {
    display_name = "otp_send_failed > 0 em 5 min"
    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/otp_send_failed\" AND resource.type=\"cloud_run_revision\""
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
  depends_on = [google_logging_metric.otp_send_failed]
}
