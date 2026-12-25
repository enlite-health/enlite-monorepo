# Spec 134 phase 1: chat-service (the NestJS service the chat engine calls to authenticate logins). Own identity, image
# registry, database and secrets on the chat instance of phase 0 (chat_data.tf).
# NOT APPLIED: apply is a human act, with -target per resource (ebrain specs/134-servico-de-chat/evidencias/fase-1-apply.md).
# Same mold as patient_service.tf. Env vars and secret mounts are written by the service's deploy (module ignore_changes).

module "sa_chat_service" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-service"
  display_name = "Chat Service"
}

module "ar_chat_service" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "chat-service"
  location      = "southamerica-west1"
}

resource "google_sql_database" "chat_service" {
  project  = var.project_id
  instance = module.sql_enlite_chat_db.name
  name     = "chat_service"
}

# Schema owner: only the deploy's migrate job logs in with it. The running service never does.
resource "random_password" "chat_service_owner_db" {
  length  = 32
  special = false # goes into a connection URL without escaping
}

resource "google_sql_user" "chat_service_owner" {
  project  = var.project_id
  instance = module.sql_enlite_chat_db.name
  name     = "chat_service_owner"
  password = random_password.chat_service_owner_db.result
}

# Runtime database login: IAM, no password. The Postgres name is the SA email without `.gserviceaccount.com`.
resource "google_sql_user" "chat_service_iam" {
  project  = var.project_id
  instance = module.sql_enlite_chat_db.name
  name     = trimsuffix(module.sa_chat_service.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# Password of the basic credential the engine presents to the service (it travels in the URL of the engine config).
resource "random_password" "chat_engine_auth" {
  length  = 32
  special = false
}

# Kept apart from `chat_secrets` (chat_secrets.tf): that map also grants every entry to the engine's service account.
locals {
  chat_service_secret_values = {
    "chat-service-db-owner-password" = random_password.chat_service_owner_db.result
    "chat-engine-auth-password"      = random_password.chat_engine_auth.result
  }
}

module "chat_service_secrets" {
  source                = "../../modules/secret"
  for_each              = toset(["chat-service-db-owner-password", "chat-engine-auth-password"])
  project_id            = var.project_id
  secret_id             = each.key
  replication_locations = ["southamerica-west1"]
}

resource "google_secret_manager_secret_version" "chat_service" {
  for_each    = toset(["chat-service-db-owner-password", "chat-engine-auth-password"])
  secret      = module.chat_service_secrets[each.key].id
  secret_data = local.chat_service_secret_values[each.key]
}

# The service reads exactly these, one by one. It does not read the owner password.
resource "google_secret_manager_secret_iam_member" "chat_service_accessor" {
  for_each = toset([
    "chat-auth-token-key",
    "chat-api-key-salt",
    "chat-uid-encryption-key",
    "chat-root-password",
    "chat-engine-auth-password",
  ])
  project   = var.project_id
  secret_id = merge(module.chat_secrets, module.chat_service_secrets)[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_chat_service.member
}

# The deploy SA reads only the owner password (migrate job).
resource "google_secret_manager_secret_iam_member" "github_deploy_chat_owner_password" {
  project   = var.project_id
  secret_id = module.chat_service_secrets["chat-service-db-owner-password"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_github_deploy.member
}

# Cloud SQL only on enlite-chat-db: the service (IAM login) and the deploy SA (proxy of the migrate job).
resource "google_project_iam_member" "chat_service_sql" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.value
  member   = module.sa_chat_service.member
  condition {
    title       = "only-enlite-chat-db"
    description = "spec 134: chat-service reaches only enlite-chat-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_chat_db.name}\""
  }
}

resource "google_project_iam_member" "github_deploy_chat_sql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = module.sa_github_deploy.member
  condition {
    title       = "only-enlite-chat-db"
    description = "spec 134: chat-service migrations reach only enlite-chat-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_chat_db.name}\""
  }
}

# Token revocation check reads the user in Firebase Auth.
resource "google_project_iam_member" "chat_service_firebase" {
  project = var.project_id
  role    = "roles/firebaseauth.viewer"
  member  = module.sa_chat_service.member
}

module "cloud_run_chat_service" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "chat-service"
  location              = "southamerica-west1"
  image                 = "us-docker.pkg.dev/cloudrun/container/hello" # placeholder; the service's deploy replaces it
  service_account_email = module.sa_chat_service.email
  cpu_limit             = "1"
  memory_limit          = "512Mi"
  min_scale             = 1
  max_scale             = 1 # one fixed instance (spec 134 phase 1)
  execution_environment = "EXECUTION_ENVIRONMENT_GEN2"
  cloud_sql_instances   = [module.sql_enlite_chat_db.connection_name]
  ingress               = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  # Same values as the service's deploy workflow; undeclared, an apply would remove them.
  vpc_access = { network = "enlite-vpc", subnetwork = "enlite-egress-southamerica-west1" }
}

# allUsers on purpose: the chat engine is a plain HTTP client that mints no Google identity token. The barriers are the
# restricted ingress (internal and load balancer only), the single path on the load balancer and the service's guard.
resource "google_cloud_run_v2_service_iam_member" "chat_service_all_users" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_chat_service.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

output "chat_service_url" {
  value = module.cloud_run_chat_service.uri
}
