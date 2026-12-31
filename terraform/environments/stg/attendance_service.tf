# Spec 142: attendance-service on stg. Same shape as prd/attendance_services.tf and the key part of
# prd/attendance_blockchain.tf, with these differences:
#   - the Cloud Run service is declared here with a placeholder image (deploy swaps it; the module ignores it),
#     so the invoker bindings apply before the first deploy;
#   - database `enlite_ar` already exists and its migrations run as the existing owner `enlite_app` (they create roles
#     and two schemas); the password goes to the GitHub environment secret by hand;
#   - the deploy SA already reaches enlite-ar-db (prescreening_sql["deploy_client"]);
#   - own seal key, nothing copied from prd. Jobs, schedulers, opener identity and alerts are not declared here.
# NOT APPLIED: apply is a human gate.

module "sa_attendance" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "attendance-sa"
  display_name = "Attendance Service"
  project_roles = [
    "roles/firebaseauth.viewer", # checkRevoked reads the user in Firebase Auth
  ]
}

module "ar_attendance" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "attendance-service"
  location      = "southamerica-west1"
}

# Runtime login: IAM, no password. GRANTs come from the service's `grant-runtime` step.
resource "google_sql_user" "attendance_iam" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_attendance.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# Cloud SQL access of the spec 142 service accounts, each restricted to enlite-ar-db.
locals {
  ar_db_sql_accounts = {
    attendance = {
      member      = module.sa_attendance.member
      title       = "attendance-only-enlite-ar-db"
      description = "spec 142: attendance-service reaches only enlite-ar-db"
    }
    blockchain_opener = {
      member      = module.sa_blockchain_opener.member
      title       = "only-enlite-ar-db"
      description = "spec 142: blockchain-opener reaches only enlite-ar-db"
    }
    attendance_retention = {
      member      = module.sa_attendance_retention.member
      title       = "only-enlite-ar-db"
      description = "spec 142: retention job reaches only enlite-ar-db"
    }
  }
  ar_db_sql_bindings = {
    for pair in setproduct(keys(local.ar_db_sql_accounts), ["roles/cloudsql.client", "roles/cloudsql.instanceUser"]) :
    "${pair[0]}/${pair[1]}" => merge(local.ar_db_sql_accounts[pair[0]], { role = pair[1] })
  }
}

resource "google_project_iam_member" "sql_ar_db" {
  for_each = local.ar_db_sql_bindings
  project  = var.project_id
  role     = each.value.role
  member   = each.value.member

  condition {
    title       = each.value.title
    description = each.value.description
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

moved {
  from = google_project_iam_member.attendance_sql_ar_db["roles/cloudsql.client"]
  to   = google_project_iam_member.sql_ar_db["attendance/roles/cloudsql.client"]
}

moved {
  from = google_project_iam_member.attendance_sql_ar_db["roles/cloudsql.instanceUser"]
  to   = google_project_iam_member.sql_ar_db["attendance/roles/cloudsql.instanceUser"]
}

moved {
  from = google_project_iam_member.blockchain_opener_sql_ar_db["roles/cloudsql.client"]
  to   = google_project_iam_member.sql_ar_db["blockchain_opener/roles/cloudsql.client"]
}

moved {
  from = google_project_iam_member.blockchain_opener_sql_ar_db["roles/cloudsql.instanceUser"]
  to   = google_project_iam_member.sql_ar_db["blockchain_opener/roles/cloudsql.instanceUser"]
}

moved {
  from = google_project_iam_member.attendance_retention_sql_ar_db["roles/cloudsql.client"]
  to   = google_project_iam_member.sql_ar_db["attendance_retention/roles/cloudsql.client"]
}

moved {
  from = google_project_iam_member.attendance_retention_sql_ar_db["roles/cloudsql.instanceUser"]
  to   = google_project_iam_member.sql_ar_db["attendance_retention/roles/cloudsql.instanceUser"]
}

# ---------------------------------------------------------------------------
# Seal key: the service seals with the PUBLIC key (deploy env RECORD_SEAL_PUBLIC_KEY), so attendance-sa gets no KMS role.
# ---------------------------------------------------------------------------
resource "google_kms_key_ring" "attendance_blockchain" {
  project  = var.project_id
  name     = "attendance-blockchain"
  location = "southamerica-west1"
}

resource "google_kms_crypto_key" "attendance_blockchain" {
  name     = "attendance-blockchain"
  key_ring = google_kms_key_ring.attendance_blockchain.id
  purpose  = "ASYMMETRIC_DECRYPT"

  version_template {
    algorithm        = "RSA_DECRYPT_OAEP_3072_SHA256"
    protection_level = "SOFTWARE"
  }

  lifecycle {
    prevent_destroy = true # destroying it makes every sealed record unreadable
  }
}

# The stg deploy of attendance-service reads both PUBLIC keys (`get-public-key`) to write its env file.
resource "google_kms_crypto_key_iam_member" "github_deploy_reads_seal_public_key" {
  crypto_key_id = google_kms_crypto_key.attendance_blockchain.id
  role          = "roles/cloudkms.publicKeyViewer"
  member        = module.sa_github_deploy.member
}

resource "google_kms_crypto_key_iam_member" "github_deploy_reads_internal_token_public_key" {
  crypto_key_id = google_kms_crypto_key.internal_token_signing.id
  role          = "roles/cloudkms.publicKeyViewer"
  member        = module.sa_github_deploy.member
}

# ---------------------------------------------------------------------------
# Cloud Run and who may call it (no allUsers)
# ---------------------------------------------------------------------------
module "cloud_run_attendance_service" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "attendance-service"
  location              = local.spec142_run.location
  image                 = local.placeholder_image
  service_account_email = module.sa_attendance.email
  cpu_limit             = local.spec142_run.cpu_limit
  memory_limit          = local.spec142_run.memory_limit
  min_scale             = local.spec142_run.min_scale
  max_scale             = local.spec142_run.max_scale
  execution_environment = local.spec142_run.execution_environment
  cloud_sql_instances   = [module.sql_enlite_ar_db.connection_name]
}

resource "google_cloud_run_v2_service_iam_member" "attendance_invokers" {
  for_each = {
    mobile_bff       = module.sa_mobile_bff.member
    backoffice_bff   = module.sa_backoffice_bff.member
    worker_functions = module.sa_enlite_functions.member # HttpPresenceReader
  }
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_attendance_service.name
  role     = "roles/run.invoker"
  member   = each.value
}
