# Spec 134 phase 0: chat engine secrets. Every value is generated here; none is typed by hand.
# random_bytes and not random_id: random_id uses the value itself as `id`, which apply prints in clear text.

resource "random_bytes" "chat_auth_token_key" {
  length = 32
}

resource "random_bytes" "chat_api_key_salt" {
  length = 32
}

resource "random_bytes" "chat_uid_encryption_key" {
  length = 16
}

resource "random_password" "chat_stub_secret" {
  length  = 32
  special = false
}

resource "random_password" "chat_root_password" {
  length  = 32
  special = false
}

locals {
  chat_secret_values = {
    "chat-auth-token-key"     = random_bytes.chat_auth_token_key.base64
    "chat-api-key-salt"       = random_bytes.chat_api_key_salt.base64
    "chat-uid-encryption-key" = random_bytes.chat_uid_encryption_key.base64
    "chat-db-password"        = random_password.chat_engine_db.result
    "chat-stub-secret"        = random_password.chat_stub_secret.result
    "chat-root-password"      = random_password.chat_root_password.result
  }
  # for_each rejects sensitive values, so the names are listed apart from the values.
  chat_secret_ids = toset([
    "chat-auth-token-key",
    "chat-api-key-salt",
    "chat-uid-encryption-key",
    "chat-db-password",
    "chat-stub-secret",
    "chat-root-password",
  ])
}

module "chat_secrets" {
  source                = "../../modules/secret"
  for_each              = local.chat_secret_ids
  project_id            = var.project_id
  secret_id             = each.key
  replication_locations = ["southamerica-west1"]
}

resource "google_secret_manager_secret_version" "chat" {
  for_each    = local.chat_secret_ids
  secret      = module.chat_secrets[each.key].id
  secret_data = local.chat_secret_values[each.key]
}

resource "google_secret_manager_secret_iam_member" "chat_engine_accessor" {
  for_each  = local.chat_secret_ids
  project   = var.project_id
  secret_id = module.chat_secrets[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_chat_engine.member
}
