# Spec 134 phases 2 and 6: events topic, job schedules and the stage proof identity of chat-service.
# Applied to stage on 24-25/12/2026 with targeted plans; any new apply is a human act, with -target per resource (ebrain specs/134-servico-de-chat/evidencias/fase-1-apply.md).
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
locals {
  chat_scheduler_jobs = {
    "publish-pending-events" = "* * * * *"
    "reconcile-membership"   = "*/5 * * * *"
    "request-pending-pushes" = "* * * * *"
  }
}

resource "google_cloud_scheduler_job" "chat_jobs" {
  for_each  = local.chat_scheduler_jobs
  project   = var.project_id
  region    = "southamerica-east1"
  name      = "chat-${each.key}"
  schedule  = each.value
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "${module.cloud_run_chat_service.uri}/internal/jobs/${each.key}"

    oidc_token {
      service_account_email = module.sa_chat_scheduler.email
      audience              = module.cloud_run_chat_service.uri
    }
  }

  depends_on = [google_project_service.chat_scheduler]
}

moved {
  from = google_cloud_scheduler_job.chat_publish_pending_events
  to   = google_cloud_scheduler_job.chat_jobs["publish-pending-events"]
}

moved {
  from = google_cloud_scheduler_job.chat_reconcile_membership
  to   = google_cloud_scheduler_job.chat_jobs["reconcile-membership"]
}

moved {
  from = google_cloud_scheduler_job.chat_request_pending_pushes
  to   = google_cloud_scheduler_job.chat_jobs["request-pending-pushes"]
}

# Spec 148 (DF-8): drains patient_chat.sync_requested in worker-functions. Audience = CLOUD_RUN_SERVICE_URL of that service (F38).
# Read as data, not module.cloud_run_worker_functions: the deploy sets that service's VPC egress and HCL does not,
# so a -target apply through the module would strip it.
data "google_cloud_run_v2_service" "worker_functions" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = "worker-functions"
}

resource "google_cloud_scheduler_job" "events_sweep_chat" {
  project   = var.project_id
  region    = "southamerica-east1"
  name      = "events-sweep-chat"
  schedule  = "*/10 * * * *"
  time_zone = "Etc/UTC"

  http_target {
    http_method = "POST"
    uri         = "${data.google_cloud_run_v2_service.worker_functions.uri}/api/internal/events/sweep-chat"

    oidc_token {
      service_account_email = module.sa_chat_scheduler.email
      audience              = data.google_cloud_run_v2_service.worker_functions.uri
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
