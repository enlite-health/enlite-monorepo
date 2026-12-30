# Spec 112 (RF-8/RF-9): relatório semanal de enquadres por e-mail, todo dia às 18h10 de Buenos Aires.
# Cloud Run Job reports-enquadres roda reports/enquadres/relatorio.py --enviar: lê o Postgres de prd (só SELECT) pelo
# socket /cloudsql com enlite_app + senha do secret, gera o HTML e manda um e-mail por destinatário pelo SendGrid,
# com o HTML anexo. Loga "[reports/enquadres] done ... enviados=N" (só contagens; nenhum endereço) a cada execução.
# Molde: attendance_retention.tf (job + Scheduler com oauth_token + métrica de log + alerta).
#
# ORDEM DO APPLY (o job exige uma imagem que já exista):
#   1. terraform apply -target=module.ar_reports
#   2. merge na main -> reports-enquadres.yml publica reports/enquadres:latest
#   3. terraform plan completo (só os recursos novos) e apply
# Imagem: :latest na criação; depois o HCL ignora a imagem e quem a troca é o workflow (padrão do attendance_retention).
# Destinatários: REPORT_TO abaixo (1 a 5, separados por vírgula). Trocar = apply, sem deploy de código.
# Envio duplicado: max_retries = 0 no job e retry_count = 0 no Scheduler; falha aparece no alerta e no status da execução.

module "sa_reports_enquadres" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "reports-enquadres-sa"
  display_name = "Relatório diário de enquadres (spec 112)"
}

# Cloud SQL só na enlite-ar-db (condição; mesmo padrão do attendance_sql_ar_db). Login por senha (enlite_app):
# não precisa de cloudsql.instanceUser.
resource "google_project_iam_member" "reports_enquadres_sql_ar_db" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = module.sa_reports_enquadres.member

  condition {
    title       = "only-enlite-ar-db"
    description = "spec 112: Cloud SQL do relatorio de enquadres so na enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

resource "google_secret_manager_secret_iam_member" "reports_enquadres_db_password" {
  project   = var.project_id
  secret_id = module.secret_enlite_ar_db_password.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_reports_enquadres.member
}

resource "google_secret_manager_secret_iam_member" "reports_enquadres_sendgrid" {
  project   = var.project_id
  secret_id = module.secrets_automatic["sendgrid-api-key"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_reports_enquadres.member
}

resource "google_cloud_run_v2_job" "reports_enquadres" {
  project  = var.project_id
  name     = "reports-enquadres"
  location = "southamerica-west1"

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = module.sa_reports_enquadres.email
      max_retries     = 0
      timeout         = "300s"

      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [module.sql_enlite_ar_db.connection_name]
        }
      }

      containers {
        image = "${module.ar_reports.registry_uri}/enquadres:latest"
        args  = ["--enviar"]

        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }

        env {
          name  = "DB_SOCKET_DIR"
          value = "/cloudsql"
        }
        env {
          name  = "REPORT_TO"
          value = "marcel@enlite.health,gabriel.g.stein@gmail.com,javier.bernal@enlite.health,luz.pochettino@enlite.health"
        }
        env {
          name = "DB_PASSWORD"
          value_source {
            secret_key_ref {
              secret  = module.secret_enlite_ar_db_password.secret_id
              version = "latest"
            }
          }
        }
        env {
          name = "SENDGRID_API_KEY"
          value_source {
            secret_key_ref {
              secret  = module.secrets_automatic["sendgrid-api-key"].secret_id
              version = "latest"
            }
          }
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

  depends_on = [
    google_project_iam_member.reports_enquadres_sql_ar_db,
    google_secret_manager_secret_iam_member.reports_enquadres_db_password,
    google_secret_manager_secret_iam_member.reports_enquadres_sendgrid,
  ]
}

# Quem dispara é a própria SA do job, que só tem run.invoker NESTE job (run.invoker inclui run.jobs.run).
resource "google_cloud_run_v2_job_iam_member" "reports_enquadres_invoker" {
  project  = var.project_id
  location = google_cloud_run_v2_job.reports_enquadres.location
  name     = google_cloud_run_v2_job.reports_enquadres.name
  role     = "roles/run.invoker"
  member   = module.sa_reports_enquadres.member
}

resource "google_cloud_scheduler_job" "reports_enquadres" {
  project          = var.project_id
  region           = var.scheduler_region
  name             = "reports-enquadres"
  description      = "Spec 112: relatorio semanal de enquadres por e-mail (Cloud Run Job reports-enquadres). NAO idempotente: cada disparo manda e-mail."
  schedule         = "10 18 * * *"
  time_zone        = "America/Argentina/Buenos_Aires"
  attempt_deadline = "180s"

  retry_config {
    retry_count          = 0
    max_backoff_duration = "3600s"
    max_doublings        = 5
    max_retry_duration   = "0s"
    min_backoff_duration = "5s"
  }

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${google_cloud_run_v2_job.reports_enquadres.location}/jobs/${google_cloud_run_v2_job.reports_enquadres.name}:run"

    oauth_token {
      service_account_email = module.sa_reports_enquadres.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.reports_enquadres_invoker]
}

# Sinal de vida: a última linha de toda execução que mandou os e-mails (print do Python vai para textPayload).
resource "google_logging_metric" "reports_enquadres_run" {
  project     = var.project_id
  name        = "reports_enquadres_run"
  description = "Relatorio diario de enquadres (spec 112): execucao que terminou com os e-mails enviados"
  filter      = "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"reports-enquadres\" AND textPayload:\"[reports/enquadres] done\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_monitoring_alert_policy" "reports_enquadres_run_missing" {
  project      = var.project_id
  display_name = "[ATENÇÃO] Relatório diário de enquadres não executou"
  combiner     = "OR"
  enabled      = true
  severity     = "WARNING"

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    subject   = "Relatório diário de enquadres não saiu"
    content   = "O job reports-enquadres não logou `[reports/enquadres] done` em ~23 h 30 min: o Marcel e o Gabriel não receberam o relatório. Causas prováveis: Scheduler pausado, SendGrid recusando (a execução sai com código ≠ 0 e a linha `ERRO SendGrid: HTTP N`), banco recusando ou imagem quebrada. Conferir: `gcloud run jobs executions list --job=reports-enquadres --region=southamerica-west1 --project=enlite-prd` e os logs do job. Reenviar à mão (manda e-mail de novo): `gcloud run jobs execute reports-enquadres --region=southamerica-west1 --project=enlite-prd --wait`."
  }

  alert_strategy {
    auto_close = "86400s"
  }

  # Mesmos limites do attendance_retention: duration máx. 23h30 (84600s) e alinhamento + ausência ≤ 25 h.
  conditions {
    display_name = "sem [reports/enquadres] done ha 23 h 30 min"
    condition_absent {
      filter   = "metric.type=\"logging.googleapis.com/user/reports_enquadres_run\" AND resource.type=\"cloud_run_job\""
      duration = "84600s"

      aggregations {
        alignment_period     = "5400s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [google_logging_metric.reports_enquadres_run]
}
