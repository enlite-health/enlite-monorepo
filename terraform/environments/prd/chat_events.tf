# Spec 134 phases 2 and 6: events topic, job schedules and the production proof identity of chat-service.
# Production: not applied yet; every apply is a human act, with -target per resource (ebrain specs/134-servico-de-chat/fase-11-tarefas.md).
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
  region    = var.scheduler_region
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

# Production proofs only, removed from the caller lists afterwards: a person impersonates this account to call the service. No project role.
module "sa_chat_prd_tester" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-prd-tester"
  display_name = "Chat Production Tester"
}

resource "google_service_account_iam_member" "chat_prd_tester_token_creator" {
  service_account_id = module.sa_chat_prd_tester.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = var.chat_prd_tester_member
}
