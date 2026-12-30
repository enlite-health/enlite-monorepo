# Spec 134 D3: the identity worker-functions uses to give orders to chat-service. The general runtime account is not in
# chat-service's `allowed_service_callers`; worker-functions mints an ID token as this account only for those calls.
# This account holds nothing besides invoking chat-service.

module "sa_chat_orders" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "chat-orders"
  display_name = "Chat orders (worker-functions to chat-service)"
}

resource "google_cloud_run_v2_service_iam_member" "chat_orders_invoker" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_chat_service.name
  role     = "roles/run.invoker"
  member   = module.sa_chat_orders.member
}

# ID tokens only: no access token, no signing as this account.
resource "google_service_account_iam_member" "chat_orders_id_token" {
  service_account_id = module.sa_chat_orders.name
  role               = "roles/iam.serviceAccountOpenIdTokenCreator"
  member             = module.sa_enlite_functions.member
}
