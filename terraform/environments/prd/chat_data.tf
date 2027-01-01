# Spec 134 phase 0: database, identity and image registry of the chat engine (Tinode). The engine runs on a fixed Compute Engine VM.
# Production: not applied yet; every apply is a human act, with -target per resource (ebrain specs/134-servico-de-chat/fase-11-tarefas.md).

# Dedicated instance. No authorized_networks (module default): access only through the Cloud SQL connector.
# `tinode` is not declared on purpose: the engine's init-db creates it and fails if it already exists empty.
module "sql_enlite_chat_db" {
  source     = "../../modules/cloud-sql"
  project_id = var.project_id
  name       = "enlite-chat-db"
  region     = "southamerica-west1"
  zone       = "southamerica-west1-b"
  tier       = "db-custom-1-3840"
  # One zone, no standby (D1052).
  availability_type = "ZONAL"
  # Point-in-time recovery: transaction logs kept for 7 days (module default).
  point_in_time_recovery_enabled = true
  # IAM database login for the chat-service runtime account (spec 134 phase 1); set at creation to avoid a later restart.
  database_flags = [{ name = "cloudsql.iam_authentication", value = "on" }]
  # D920: AR cell backups stay in a country Argentina considers adequate (Canada).
  backup_location     = "northamerica-northeast2"
  disk_size_gb        = 10
  deletion_protection = true
}

resource "random_password" "chat_engine_db" {
  length  = 32
  special = false # goes into a connection URL without escaping
}

# A user created through the Cloud SQL API is a cloudsqlsuperuser member, which is what lets init-db create the database.
resource "google_sql_user" "chat_engine" {
  project  = var.project_id
  instance = module.sql_enlite_chat_db.name
  name     = "chat_engine"
  password = random_password.chat_engine_db.result
}

# Empty database named after the user. To create `tinode`, the 0.25.5 adapter reconnects without a database name and
# Postgres then falls back to the user name: without this, init-db dies with `database "chat_engine" does not exist`.
resource "google_sql_database" "chat_engine_login" {
  project  = var.project_id
  instance = module.sql_enlite_chat_db.name
  name     = google_sql_user.chat_engine.name
}

module "sa_chat_engine" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-engine"
  display_name = "Chat Engine"
}

module "ar_chat" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "chat-engine"
  location      = "southamerica-west1"
}

# Condition shared by every Cloud SQL grant on this instance. Descriptions stay per grant: changing one replaces the binding.
locals {
  chat_db_only = {
    title      = "only-enlite-chat-db"
    expression = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_chat_db.name}\""
  }
}

# Cloud SQL only on enlite-chat-db (same condition pattern as `patient_sql_ar_db`).
resource "google_project_iam_member" "chat_engine_sql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = module.sa_chat_engine.member
  condition {
    title       = local.chat_db_only.title
    description = "spec 134: chat engine reaches only enlite-chat-db"
    expression  = local.chat_db_only.expression
  }
}
