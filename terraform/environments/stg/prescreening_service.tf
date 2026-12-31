# Spec 142: prescreening-service on stg. Same shape as prd/prescreening_service.tf, with these differences:
#   - no own instance and no CMEK: database `prescreening` on the existing `enlite-ar-db` (DF-12);
#   - no alert policies and no DLQ pull subscription (it only feeds the prd alert);
#   - the Cloud Run service is declared here with a placeholder image (deploy swaps it; the module ignores it),
#     so the invoker bindings apply before the first deploy.
# NOT APPLIED: apply is a human gate.

locals {
  prescreening_labels = { service = "prescreening-service", setor = "recrutamento" }
  # Same value as `CLOUD_RUN_SERVICE_URL` of the stg worker-functions: it is the OIDC audience the internal routes check.
  prescreening_events_target_url = "https://worker-functions-vtf37eainq-tl.a.run.app"
  prescreening_pubsub_agent      = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

module "sa_prescreening" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "prescreening-sa"
  display_name = "Prescreening Service"
  project_roles = [
    "roles/aiplatform.user", # scoring engine (Vertex)
  ]
}

# Identity of the mobile BFF. Declared here because the service below grants it run.invoker; its own roles come with it.
module "sa_mobile_bff" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "mobile-bff-sa"
  display_name = "Mobile BFF"
}

# The deploy workflow only creates the repository if missing, and the deploy SA cannot create repositories.
module "ar_prescreening" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "prescreening-service"
  location      = "southamerica-west1"
}

# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------
resource "google_sql_database" "prescreening" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = "prescreening"
}

# Runtime login: IAM, no password. GRANTs come from the service's `grant-runtime` step.
resource "google_sql_user" "prescreening_iam" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_prescreening.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# Migration user (the migration runs CREATE ROLE: a built-in user created through the API gets CREATEROLE).
# Only the deploy's migrate job logs in with it; the password goes to the GitHub environment secret by hand.
resource "random_password" "prescreening_owner_db" {
  length  = 32
  special = false # goes into a connection URL without escaping
}

resource "google_sql_user" "prescreening_owner" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = "prescreening_owner"
  password = random_password.prescreening_owner_db.result
}

module "prescreening_db_owner_secret" {
  source                = "../../modules/secret"
  project_id            = var.project_id
  secret_id             = "prescreening-db-owner-password"
  replication_locations = ["southamerica-west1"]
}

resource "google_secret_manager_secret_version" "prescreening_db_owner" {
  secret      = module.prescreening_db_owner_secret.id
  secret_data = random_password.prescreening_owner_db.result
}

# Cloud SQL only on enlite-ar-db: the service (IAM login) and the deploy SA (proxy of the migrate job).
resource "google_project_iam_member" "prescreening_sql" {
  for_each = {
    runtime_client        = { role = "roles/cloudsql.client", member = module.sa_prescreening.member }
    runtime_instance_user = { role = "roles/cloudsql.instanceUser", member = module.sa_prescreening.member }
    deploy_client         = { role = "roles/cloudsql.client", member = module.sa_github_deploy.member }
  }
  project = var.project_id
  role    = each.value.role
  member  = each.value.member

  condition {
    title       = "prescreening-only-enlite-ar-db"
    description = "spec 142: prescreening-service reaches only enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

# ---------------------------------------------------------------------------
# Events service -> monolith: topic + push + DLQ. The message carries only the outbox event id.
# ---------------------------------------------------------------------------
resource "google_pubsub_topic" "prescreening_events" {
  project = var.project_id
  name    = "prescreening-events"
  labels  = local.prescreening_labels

  depends_on = [google_project_service.chat_pubsub]
}

resource "google_pubsub_topic" "prescreening_events_dlq" {
  project = var.project_id
  name    = "prescreening-events-dlq"
  labels  = local.prescreening_labels

  depends_on = [google_project_service.chat_pubsub]
}

resource "google_pubsub_subscription" "prescreening_events_push" {
  project = var.project_id
  name    = "prescreening-events-push"
  topic   = google_pubsub_topic.prescreening_events.id

  ack_deadline_seconds       = 60
  message_retention_duration = "604800s"

  expiration_policy {
    ttl = "2678400s"
  }

  push_config {
    push_endpoint = "${local.prescreening_events_target_url}/api/internal/prescreening/events"
    oidc_token {
      service_account_email = module.sa_pubsub_invoker.email
      audience              = local.prescreening_events_target_url
    }
  }

  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.prescreening_events_dlq.id
    max_delivery_attempts = 5
  }
}

# Dead-lettering needs the Pub/Sub agent publishing to the DLQ and acking the source subscription.
resource "google_pubsub_topic_iam_member" "prescreening_events_dlq_publisher" {
  project = var.project_id
  topic   = google_pubsub_topic.prescreening_events_dlq.name
  role    = "roles/pubsub.publisher"
  member  = local.prescreening_pubsub_agent
}

resource "google_pubsub_subscription_iam_member" "prescreening_events_push_subscriber" {
  project      = var.project_id
  subscription = google_pubsub_subscription.prescreening_events_push.name
  role         = "roles/pubsub.subscriber"
  member       = local.prescreening_pubsub_agent
}

resource "google_pubsub_topic_iam_member" "prescreening_events_publisher" {
  project = var.project_id
  topic   = google_pubsub_topic.prescreening_events.name
  role    = "roles/pubsub.publisher"
  member  = module.sa_prescreening.member
}

# ---------------------------------------------------------------------------
# Expiration queue (Cloud Tasks): the service schedules it and the queue calls the service back.
# ---------------------------------------------------------------------------
resource "google_cloud_tasks_queue" "prescreening_expiration" {
  project  = var.project_id
  location = "southamerica-east1" # Cloud Tasks does not exist in southamerica-west1
  name     = "prescreening-expiration"

  rate_limits {
    max_dispatches_per_second = 5
    max_concurrent_dispatches = 5
  }

  retry_config {
    max_attempts  = 5
    min_backoff   = "30s"
    max_backoff   = "600s"
    max_doublings = 4
  }

  depends_on = [google_project_service.cloudtasks]
}

resource "google_cloud_tasks_queue_iam_member" "prescreening_enqueuer" {
  project  = var.project_id
  location = google_cloud_tasks_queue.prescreening_expiration.location
  name     = google_cloud_tasks_queue.prescreening_expiration.name
  role     = "roles/cloudtasks.enqueuer"
  member   = module.sa_prescreening.member
}

resource "google_service_account_iam_member" "prescreening_acts_as_self" {
  service_account_id = module.sa_prescreening.name
  role               = "roles/iam.serviceAccountUser"
  member             = module.sa_prescreening.member
}

# The service verifies the internal token (ES256) with the public key.
resource "google_kms_crypto_key_iam_member" "prescreening_verifies_internal_token" {
  crypto_key_id = google_kms_crypto_key.internal_token_signing.id
  role          = "roles/cloudkms.publicKeyViewer"
  member        = module.sa_prescreening.member
}

# ---------------------------------------------------------------------------
# Cloud Run and who may call it (no allUsers)
# ---------------------------------------------------------------------------
module "cloud_run_prescreening_service" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "prescreening-service"
  location              = local.spec142_run.location
  image                 = local.placeholder_image
  service_account_email = module.sa_prescreening.email
  cpu_limit             = local.spec142_run.cpu_limit
  memory_limit          = local.spec142_run.memory_limit
  min_scale             = local.spec142_run.min_scale
  max_scale             = local.spec142_run.max_scale
  execution_environment = local.spec142_run.execution_environment
  cloud_sql_instances   = [module.sql_enlite_ar_db.connection_name]
}

resource "google_cloud_run_v2_service_iam_member" "prescreening_invokers" {
  for_each = {
    worker_functions = module.sa_enlite_functions.member
    backoffice_bff   = module.sa_backoffice_bff.member
    mobile_bff       = module.sa_mobile_bff.member
    expiration_task  = module.sa_prescreening.member # Cloud Tasks calls with the service's own OIDC
  }
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_prescreening_service.name
  role     = "roles/run.invoker"
  member   = each.value
}
