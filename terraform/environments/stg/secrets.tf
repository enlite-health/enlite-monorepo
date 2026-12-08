# Estrutura espelhada de prd. Valores são populados separadamente
# (manual ou via pipeline de bootstrap stg).

# groq-api-key saiu da lista (card #15). ANTES de qualquer `terraform apply` aqui: `terraform state rm 'module.secrets_automatic["groq-api-key"]'`
# (o `removed {}` não aceita chave de instância); sem isso o apply APAGA o secret.
locals {
  automatic_secrets = [
    "internal-token-secret",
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
