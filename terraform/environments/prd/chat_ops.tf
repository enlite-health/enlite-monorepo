# Spec 134 phase 10: end-to-end probe and chat alerts, on the existing production alert channel.

# ---- Probe: a Cloud Run job running the chat-service image ----

module "sa_chat_probe" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-probe"
  display_name = "Chat Probe"
}

resource "random_password" "chat_probe" {
  length  = 32
  special = false
}

module "chat_probe_secret" {
  source                = "../../modules/secret"
  project_id            = var.project_id
  secret_id             = "chat-probe-password"
  replication_locations = ["southamerica-west1"]
}

resource "google_secret_manager_secret_version" "chat_probe" {
  secret      = module.chat_probe_secret.id
  secret_data = random_password.chat_probe.result
}

locals {
  # env name => secret read by the probe
  chat_probe_secrets = {
    PROBE_PASSWORD = module.chat_probe_secret.secret_id
    API_KEY_SALT   = module.chat_secrets["chat-api-key-salt"].secret_id
  }
  chat_probe_env = {
    PROBE_HOST            = google_compute_managed_ssl_certificate.chat.managed[0].domains[0]
    PROBE_CONVERSATION_ID = var.chat_probe_conversation_id
    PROBE_EMAIL_A         = "qa.chat-probe-a@enlite.test"
    PROBE_EMAIL_B         = "qa.chat-probe-b@enlite.test"
    FIREBASE_WEB_API_KEY  = var.chat_probe_firebase_web_api_key
  }
}

resource "google_secret_manager_secret_iam_member" "chat_probe_accessor" {
  for_each  = local.chat_probe_secrets
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_chat_probe.member
}

data "google_cloud_run_v2_service" "chat_service" {
  project  = var.project_id
  name     = module.cloud_run_chat_service.name
  location = "southamerica-west1"
  # Without it every full plan fails until the service exists.
  depends_on = [module.cloud_run_chat_service]
}

resource "google_cloud_run_v2_job" "chat_probe" {
  project  = var.project_id
  name     = "chat-probe"
  location = "southamerica-west1"

  template {
    task_count  = 1
    parallelism = 1
    template {
      service_account = module.sa_chat_probe.email
      max_retries     = 0
      timeout         = "60s"

      containers {
        image   = data.google_cloud_run_v2_service.chat_service.template[0].containers[0].image
        command = ["node"]
        args    = ["--experimental-websocket", "dist/scripts/probe.js"]

        dynamic "env" {
          for_each = local.chat_probe_env
          content {
            name  = env.key
            value = env.value
          }
        }

        dynamic "env" {
          for_each = local.chat_probe_secrets
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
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

  # The image follows the service deploy (`gcloud run jobs update` in chat-service).
  lifecycle {
    ignore_changes = [
      template[0].template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    google_secret_manager_secret_version.chat_probe,
    google_secret_manager_secret_iam_member.chat_probe_accessor,
  ]
}

resource "google_cloud_run_v2_job_iam_member" "chat_probe_scheduler" {
  project  = var.project_id
  location = google_cloud_run_v2_job.chat_probe.location
  name     = google_cloud_run_v2_job.chat_probe.name
  role     = "roles/run.invoker"
  member   = module.sa_chat_scheduler.member
}

resource "google_cloud_scheduler_job" "chat_probe" {
  project   = var.project_id
  region    = var.scheduler_region
  name      = "chat-probe"
  schedule  = "*/5 * * * *"
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${google_cloud_run_v2_job.chat_probe.location}/jobs/${google_cloud_run_v2_job.chat_probe.name}:run"

    oauth_token {
      service_account_email = module.sa_chat_scheduler.email
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.chat_probe_scheduler]
}

# ---- Signals: log metrics and public uptime checks ----

locals {
  chat_service_logs = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"chat-service\""

  chat_log_metrics = {
    chat_probe_ok = {
      filter     = "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"chat-probe\" AND textPayload:\"chat probe ok\""
      extractors = {}
    }
    chat_kms_failed = {
      filter     = "${local.chat_service_logs} AND textPayload=~\"kms \\w+ failed status=\""
      extractors = {}
    }
    chat_notice_unrecorded = {
      filter     = "${local.chat_service_logs} AND textPayload:\"engine notice not recorded\""
      extractors = {}
    }
    chat_operational_alert = {
      filter     = "${local.chat_service_logs} AND textPayload:\"operational alert code=\""
      extractors = { code = "REGEXP_EXTRACT(textPayload, \"operational alert code=([a-z_]+)\")" }
    }
  }

  # The edge sends /v1/me/* to the service (401 without a token) and the rest to the engine.
  chat_uptime_checks = {
    engine  = { path = "/", status = 200 }
    service = { path = "/v1/me/conversations/x/key", status = 401 }
  }
}

resource "google_logging_metric" "chat" {
  for_each = local.chat_log_metrics
  project  = var.project_id
  name     = each.key
  filter   = each.value.filter

  label_extractors = each.value.extractors

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"

    dynamic "labels" {
      for_each = each.value.extractors
      content {
        key        = labels.key
        value_type = "STRING"
      }
    }
  }
}

resource "google_monitoring_uptime_check_config" "chat" {
  for_each     = local.chat_uptime_checks
  project      = var.project_id
  display_name = "chat-${each.key}"
  timeout      = "10s"
  period       = "60s"

  http_check {
    path         = each.value.path
    port         = 443
    use_ssl      = true
    validate_ssl = true

    accepted_response_status_codes {
      status_value = each.value.status
    }
  }

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = google_compute_managed_ssl_certificate.chat.managed[0].domains[0]
    }
  }
}

# ---- Alert policies ----

locals {
  # One shape per signal: `absent` (no success), `uptime` (check failing), `count` (1+ log lines in 5 min),
  # `persistent` (log lines in every 5 min window for 15 min).
  chat_alerts = merge(
    {
      probe_silent = {
        kind  = "absent"
        title = "Chat: probe without success for 15 min"
        query = "metric.type=\"logging.googleapis.com/user/chat_probe_ok\" AND resource.type=\"cloud_run_job\""
        group = []
        what  = "Read the last `chat-probe` job executions: the line says which step failed."
      }
      kms_denied = {
        kind  = "count"
        title = "Chat: KMS refusing"
        query = "metric.type=\"logging.googleapis.com/user/chat_kms_failed\" AND resource.type=\"cloud_run_revision\""
        group = []
        what  = "Check the IAM of the `conversation-key` KMS key and the status in the chat-service log."
      }
      # The service retries a notice every 30 s at most, so a permanent failure fills every window.
      notice_stuck = {
        kind  = "persistent"
        title = "Chat: engine notice failing for 15 min"
        query = "metric.type=\"logging.googleapis.com/user/chat_notice_unrecorded\" AND resource.type=\"cloud_run_revision\""
        group = []
        what  = "A message notice from the engine is not being recorded and no retry succeeds. Read the reason in the `engine notice not recorded` line of the chat-service log."
      }
      operational = {
        kind  = "count"
        title = "Chat: operational alarm"
        query = "metric.type=\"logging.googleapis.com/user/chat_operational_alert\" AND resource.type=\"cloud_run_revision\""
        group = ["metric.label.code"]
        what  = "Read the `code` label (`events_backlog`: event queue growing, check Pub/Sub publishing)."
      }
    },
    {
      for name, check in local.chat_uptime_checks : "${name}_down" => {
        kind  = "uptime"
        title = "Chat: ${name} down"
        query = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND metric.label.check_id=\"${google_monitoring_uptime_check_config.chat[name].uptime_check_id}\""
        group = ["resource.label.host"]
        what  = "The public check of the ${name} is failing: check its instance and the load balancer backend."
      }
    },
  )
}

resource "google_monitoring_alert_policy" "chat" {
  for_each     = local.chat_alerts
  project      = var.project_id
  display_name = each.value.title
  combiner     = "OR"
  enabled      = true

  notification_channels = [var.events_notification_channel]

  documentation {
    mime_type = "text/markdown"
    content   = "${each.value.what}\n\nRunbook: ebrain `docs/funcionalidades/servico-de-chat/runbook-operacao.md`."
  }

  conditions {
    display_name = each.value.title

    dynamic "condition_absent" {
      for_each = each.value.kind == "absent" ? [each.value] : []
      content {
        filter   = condition_absent.value.query
        duration = "900s"

        aggregations {
          alignment_period     = "300s"
          per_series_aligner   = "ALIGN_DELTA"
          cross_series_reducer = "REDUCE_SUM"
        }
      }
    }

    dynamic "condition_threshold" {
      for_each = each.value.kind == "absent" ? [] : [each.value]
      content {
        filter     = condition_threshold.value.query
        comparison = "COMPARISON_GT"
        # uptime counts failing regions (2+ fire); count fires on the first line; persistent only after 15 min of lines
        threshold_value = condition_threshold.value.kind == "uptime" ? 1 : 0
        duration        = lookup({ uptime = "60s", persistent = "900s" }, condition_threshold.value.kind, "0s")

        aggregations {
          alignment_period     = "300s"
          per_series_aligner   = condition_threshold.value.kind == "uptime" ? "ALIGN_NEXT_OLDER" : "ALIGN_DELTA"
          cross_series_reducer = condition_threshold.value.kind == "uptime" ? "REDUCE_COUNT_FALSE" : "REDUCE_SUM"
          group_by_fields      = condition_threshold.value.group
        }
      }
    }
  }

  depends_on = [google_logging_metric.chat]
}
