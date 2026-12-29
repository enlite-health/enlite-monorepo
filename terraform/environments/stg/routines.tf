# Spec 142 (T023): the internal routines approved for stage. Same shape as prd/events.tf (PT contact reminders),
# prd/attendance_blockchain.tf and prd/attendance_retention.tf. No alert policies and no log metrics.
# The two jobs are created with the placeholder image and the image is ignored afterwards: the stg deploy of
# attendance-service updates both.
# By hand after the attendance migrations, on database enlite_ar as enlite_app (grant-runtime only grants attendance_runtime):
#   GRANT attendance_retention TO "attendance-retention-sa@enlite-stg.iam";
#   GRANT blockchain_opener TO "blockchain-opener-sa@enlite-stg.iam";
# NOT APPLIED: apply is a human gate.

locals {
  routines_scheduler_region = "southamerica-east1" # same default as prd var.scheduler_region
}

# ---------------------------------------------------------------------------
# Therapeutic project contact reminders: in-app notice only, on worker-functions
# ---------------------------------------------------------------------------
data "google_secret_manager_secret_version" "internal_token" {
  project = var.project_id
  secret  = "internal-token-secret"
}

resource "google_cloud_scheduler_job" "pt_contact_reminders_sweep" {
  project          = var.project_id
  region           = local.routines_scheduler_region
  name             = "pt-contact-reminders-sweep"
  schedule         = "0 12 * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"

  retry_config {
    retry_count          = 2
    max_backoff_duration = "3600s"
    max_doublings        = 5
    max_retry_duration   = "0s"
    min_backoff_duration = "5s"
  }

  http_target {
    http_method = "POST"
    # URL local, not the module output: a reference would pull worker-functions into a targeted apply.
    uri  = "${local.prescreening_events_target_url}/api/internal/therapeutic-projects/contact-reminders/sweep?limit=50"
    body = base64encode("{}")
    headers = {
      "Content-Type"      = "application/json"
      "X-Internal-Secret" = data.google_secret_manager_secret_version.internal_token.secret_data
    }
  }
}

# ---------------------------------------------------------------------------
# Blockchain sweep: hourly call to attendance-service; only hashes leave (OpenTimestamps)
# ---------------------------------------------------------------------------
module "sa_blockchain_sweep" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "blockchain-sweep-sa"
  display_name = "Blockchain sweep (hourly attendance routine)"
}

resource "google_cloud_run_v2_service_iam_member" "blockchain_sweep_invokes_attendance" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_attendance_service.name
  role     = "roles/run.invoker"
  member   = module.sa_blockchain_sweep.member
}

resource "google_cloud_scheduler_job" "blockchain_sweep" {
  project          = var.project_id
  region           = local.routines_scheduler_region
  name             = "blockchain-sweep"
  description      = "Spec 142: stamps and confirms attendance records. Idempotent."
  schedule         = "0 * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"
  paused           = false

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = "${module.cloud_run_attendance_service.uri}/internal/v1/blockchain/sweep"
    body        = base64encode("{}")
    headers = {
      "Content-Type" = "application/json"
    }

    oidc_token {
      service_account_email = module.sa_blockchain_sweep.email
      audience              = module.cloud_run_attendance_service.uri
    }
  }

  depends_on = [google_cloud_run_v2_service_iam_member.blockchain_sweep_invokes_attendance]
}

# ---------------------------------------------------------------------------
# Blockchain verify: manual job; the only identity that decrypts with the stage seal key
# ---------------------------------------------------------------------------
module "sa_blockchain_opener" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "blockchain-opener-sa"
  display_name = "Blockchain opener (signature verification)"
}

resource "google_kms_crypto_key_iam_member" "blockchain_opener_decrypter" {
  crypto_key_id = google_kms_crypto_key.attendance_blockchain.id
  role          = "roles/cloudkms.cryptoKeyDecrypter"
  member        = module.sa_blockchain_opener.member
}

resource "google_sql_user" "blockchain_opener_iam" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_blockchain_opener.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

resource "google_project_iam_member" "blockchain_opener_sql_ar_db" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.value
  member   = module.sa_blockchain_opener.member

  condition {
    title       = "only-enlite-ar-db"
    description = "spec 142: blockchain-opener reaches only enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

resource "google_cloud_run_v2_job" "blockchain_verify" {
  project  = var.project_id
  name     = "blockchain-verify"
  location = "southamerica-west1"

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = module.sa_blockchain_opener.email
      max_retries     = 0
      timeout         = "300s"

      containers {
        image   = local.placeholder_image
        command = ["node"]
        args    = ["dist/scripts/blockchain-verify.js"]

        env {
          name  = "NODE_ENV"
          value = "production"
        }
        env {
          name  = "INSTANCE_CONNECTION_NAME"
          value = module.sql_enlite_ar_db.connection_name
        }
        env {
          name  = "DB_NAME"
          value = "enlite_ar"
        }
        env {
          name  = "DB_USER"
          value = google_sql_user.blockchain_opener_iam.name
        }
        env {
          name  = "RECORD_OPEN_KEY"
          value = google_kms_crypto_key.attendance_blockchain.id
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
}

# ---------------------------------------------------------------------------
# Attendance retention: daily job that purges coordinates older than 90 days
# ---------------------------------------------------------------------------
module "sa_attendance_retention" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "attendance-retention-sa"
  display_name = "Attendance retention job"
}

resource "google_sql_user" "attendance_retention_iam" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_attendance_retention.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

resource "google_project_iam_member" "attendance_retention_sql_ar_db" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.value
  member   = module.sa_attendance_retention.member

  condition {
    title       = "only-enlite-ar-db"
    description = "spec 142: retention job reaches only enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

resource "google_cloud_run_v2_job" "attendance_retention" {
  project  = var.project_id
  name     = "attendance-retention"
  location = "southamerica-west1"

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = module.sa_attendance_retention.email
      max_retries     = 1
      timeout         = "600s"

      containers {
        image   = local.placeholder_image
        command = ["node"]
        args    = ["dist/scripts/retention.js"]

        env {
          name  = "NODE_ENV"
          value = "production"
        }
        env {
          name  = "INSTANCE_CONNECTION_NAME"
          value = module.sql_enlite_ar_db.connection_name
        }
        env {
          name  = "DB_NAME"
          value = "enlite_ar"
        }
        env {
          name  = "DB_USER"
          value = google_sql_user.attendance_retention_iam.name
        }
        env {
          name  = "DELETION_STALE_HOURS"
          value = "72"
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
}

resource "google_cloud_run_v2_job_iam_member" "attendance_retention_invoker" {
  project  = var.project_id
  location = google_cloud_run_v2_job.attendance_retention.location
  name     = google_cloud_run_v2_job.attendance_retention.name
  role     = "roles/run.invoker"
  member   = module.sa_attendance_retention.member
}

resource "google_cloud_scheduler_job" "attendance_retention" {
  project          = var.project_id
  region           = local.routines_scheduler_region
  name             = "attendance-retention"
  description      = "Spec 142: 90-day retention of attendance coordinates. Idempotent."
  schedule         = "0 3 * * *"
  time_zone        = "America/Argentina/Buenos_Aires"
  attempt_deadline = "180s"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${google_cloud_run_v2_job.attendance_retention.location}/jobs/${google_cloud_run_v2_job.attendance_retention.name}:run"

    oauth_token {
      service_account_email = module.sa_attendance_retention.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.attendance_retention_invoker]
}
