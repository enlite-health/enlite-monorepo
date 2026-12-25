# Spec 134 phases 2 and 6: events topic, job schedules and the stage proof identity of chat-service.
# NOT APPLIED: apply is a human act, with -target per resource (ebrain specs/134-servico-de-chat/evidencias/fase-1-apply.md).
resource "google_project_service" "chat_scheduler" {
  project            = var.project_id
  service            = "cloudscheduler.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_service" "chat_pubsub" {
  project            = var.project_id
  service            = "pubsub.googleapis.com"
  disable_on_destroy = false
}

# No subscription yet: no consumer. The name is the one the service's deploy passes in EVENTS_TOPIC.
resource "google_pubsub_topic" "chat_events" {
  project = var.project_id
  name    = "chat-events"

  depends_on = [google_project_service.chat_pubsub]
}

resource "google_pubsub_topic_iam_member" "chat_service_publisher" {
  project = var.project_id
  topic   = google_pubsub_topic.chat_events.name
  role    = "roles/pubsub.publisher"
  member  = module.sa_chat_service.member
}

# Identity of the schedules. No project role: the service's guard checks its OIDC token (ALLOWED_SERVICE_CALLERS).
module "sa_chat_scheduler" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-scheduler"
  display_name = "Chat Scheduler"
}

# Cloud Scheduler has no southamerica-west1 location, hence southamerica-east1.
resource "google_cloud_scheduler_job" "chat_publish_pending_events" {
  project   = var.project_id
  region    = "southamerica-east1"
  name      = "chat-publish-pending-events"
  schedule  = "* * * * *"
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "${module.cloud_run_chat_service.uri}/internal/jobs/publish-pending-events"

    oidc_token {
      service_account_email = module.sa_chat_scheduler.email
      audience              = module.cloud_run_chat_service.uri
    }
  }

  depends_on = [google_project_service.chat_scheduler]
}

resource "google_cloud_scheduler_job" "chat_reconcile_membership" {
  project   = var.project_id
  region    = "southamerica-east1"
  name      = "chat-reconcile-membership"
  schedule  = "*/5 * * * *"
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "${module.cloud_run_chat_service.uri}/internal/jobs/reconcile-membership"

    oidc_token {
      service_account_email = module.sa_chat_scheduler.email
      audience              = module.cloud_run_chat_service.uri
    }
  }

  depends_on = [google_project_service.chat_scheduler]
}

resource "google_cloud_scheduler_job" "chat_request_pending_pushes" {
  project   = var.project_id
  region    = "southamerica-east1"
  name      = "chat-request-pending-pushes"
  schedule  = "* * * * *"
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "${module.cloud_run_chat_service.uri}/internal/jobs/request-pending-pushes"

    oidc_token {
      service_account_email = module.sa_chat_scheduler.email
      audience              = module.cloud_run_chat_service.uri
    }
  }

  depends_on = [google_project_service.chat_scheduler]
}

# Stage proofs only: a person impersonates this account to call the service. No project role.
module "sa_chat_stage_tester" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-stage-tester"
  display_name = "Chat Stage Tester"
}

resource "google_service_account_iam_member" "chat_stage_tester_token_creator" {
  service_account_id = module.sa_chat_stage_tester.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = var.chat_stage_tester_member
}
