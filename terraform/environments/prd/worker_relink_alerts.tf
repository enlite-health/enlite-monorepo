# Person refused at login for an unverified e-mail and still out 24 h later. The check is one Cloud Tasks task per block
# (queue worker-relink-checks), no scheduler. Apply BEFORE merging the code: without the queue, booking fails (reported in the log).
resource "google_monitoring_alert_policy" "worker_relink_still_blocked" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Prestador sem conseguir entrar há 24 h (e-mail não verificado)"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Prestador sem conseguir entrar há 24 h (e-mail não verificado)"
    content   = <<-EOT
      Uma pessoa tentou entrar, foi recusada porque o e-mail não está verificado e, 24 h depois, a ficha dela continua sem login.
      Ficha (hash): `$${log.extracted_label.worker}`

      1. Achar a ficha: `SELECT id FROM workers WHERE left(encode(sha256(convert_to(id::text, 'UTF8')), 'hex'), 12) = '<hash>';`
      2. Abrir `https://app.enlite.health/admin/workers/<id>` e pedir à operação que fale com a pessoa: entrar em /login e tocar em "Reenviar enlace".
      3. Vários avisos no mesmo dia = suspeitar do link: abrir `https://app.enlite.health/auth/action?mode=verifyEmail&oobCode=monitor` e conferir se aparece "Verificar mi correo".

      Sai no máximo um aviso a cada 5 min. Para ver todos: Logs Explorer, `jsonPayload.msg="worker_relink_still_blocked_24h"`.
    EOT
  }

  alert_strategy {
    auto_close = "604800s"
    notification_rate_limit {
      period = "300s"
    }
  }

  conditions {
    display_name = "ficha ainda bloqueada 24 h depois"
    condition_matched_log {
      filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"worker-functions\" AND jsonPayload.msg=\"worker_relink_still_blocked_24h\""
      label_extractors = {
        worker = "EXTRACT(jsonPayload.workerIdHash)"
      }
    }
  }
}
