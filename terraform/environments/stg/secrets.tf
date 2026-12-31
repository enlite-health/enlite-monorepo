# Estrutura espelhada de prd. Valores são populados separadamente
# (manual ou via pipeline de bootstrap stg).

locals {
  automatic_secrets = [
    "groq-api-key",
    "internal-token-secret",
    "regua-link-hmac-secret", # SUP-17: HMAC do link /regua/acao (env REGUA_LINK_HMAC_SECRET); valor por gcloud, fora do HCL
    "sendgrid-api-key",
    "short-io-api-key",
    "short-io-domain",
    "talentum-api-email",
    "talentum-api-password",
    "anacare-username",
    "anacare-pass",
    "twilio-auth-token",
    "otp-phone-pepper", # HMAC da chave do teto de OTP por telefone (OTP_PHONE_PEPPER); valor por gcloud, fora do HCL
  ]
}

module "secret_enlite_ar_db_password" {
  source                = "../../modules/secret"
  project_id            = var.project_id
  secret_id             = "enlite-ar-db-password"
  replication_locations = ["southamerica-west1"]
}

module "secret_postgres_root_password" {
  source     = "../../modules/secret"
  project_id = var.project_id
  secret_id  = "enlite-postgres-root-password"
}

module "secrets_automatic" {
  source     = "../../modules/secret"
  for_each   = toset(local.automatic_secrets)
  project_id = var.project_id
  secret_id  = each.value
}

# Smoke test pós-deploy: a SA de deploy (GitHub Actions) lê o internal-token-secret
# para chamar /api/internal/vertex-health com o header x-internal-secret. Acesso
# limitado a ESTE secret (não project-wide).
resource "google_secret_manager_secret_iam_member" "github_deploy_internal_token" {
  project   = var.project_id
  secret_id = module.secrets_automatic["internal-token-secret"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_github_deploy.member
}

# Spec 142, DF-11: Maps keys for the stage. The value comes from the key resource in maps.tf (already in state).
module "secret_google_maps_server_api_key" {
  source     = "../../modules/secret"
  project_id = var.project_id
  secret_id  = "google-maps-server-api-key"
}

module "secret_google_maps_browser_api_key" {
  source     = "../../modules/secret"
  project_id = var.project_id
  secret_id  = "google-maps-browser-api-key"
}

resource "google_secret_manager_secret_version" "google_maps_server_api_key" {
  secret      = "projects/${var.project_id}/secrets/${module.secret_google_maps_server_api_key.secret_id}"
  secret_data = google_apikeys_key.maps_server.key_string
}

resource "google_secret_manager_secret_version" "google_maps_browser_api_key" {
  secret      = "projects/${var.project_id}/secrets/${module.secret_google_maps_browser_api_key.secret_id}"
  secret_data = google_apikeys_key.maps_browser.key_string
}

# Spec 142, DF-10: test OTP code (IsTestOtpGuard, E2E_OTP_CODE). Container only: the value is added by hand.
module "secret_e2e_otp_code" {
  source     = "../../modules/secret"
  project_id = var.project_id
  secret_id  = "e2e-otp-code"
}

resource "google_secret_manager_secret_iam_member" "functions_google_maps_server_key" {
  project   = var.project_id
  secret_id = module.secret_google_maps_server_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_enlite_functions.member
}

resource "google_secret_manager_secret_iam_member" "functions_e2e_otp_code" {
  project   = var.project_id
  secret_id = module.secret_e2e_otp_code.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_enlite_functions.member
}

# The frontend build reads the browser key with the deploy SA.
resource "google_secret_manager_secret_iam_member" "github_deploy_google_maps_browser_key" {
  project   = var.project_id
  secret_id = module.secret_google_maps_browser_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_github_deploy.member
}
