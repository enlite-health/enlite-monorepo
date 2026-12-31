# Publisher of the EnLite STG app (health.enlite.mobile.stg) to the Play internal testing track (spec 142).
# Separate from play-publisher@enlite-prd on purpose: this account has no access to the production app.
# Play access is granted in Play Console, per app, not in GCP IAM. No JSON key: used only by impersonation.
resource "google_project_service" "androidpublisher" {
  project            = var.project_id
  service            = "androidpublisher.googleapis.com"
  disable_on_destroy = false
}

module "sa_play_stg_publisher" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "play-stg-publisher"
  display_name = "Enlite Play publisher (stage app only)"
}

resource "google_service_account_iam_member" "play_stg_publisher_token_creator_gabriel" {
  service_account_id = module.sa_play_stg_publisher.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "user:gabriel.g.stein@gmail.com"
}
