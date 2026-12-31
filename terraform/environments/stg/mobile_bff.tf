# Spec 142: mobile-bff on stg. The SA is declared in prescreening_service.tf and its invoker bindings live with each
# called service (attendance_service.tf, prescreening_service.tf). In prd the Cloud Run service is created by the deploy
# workflow; here it is born with a placeholder image so the public binding applies before the first deploy.
# NOT APPLIED: apply is a human gate.

resource "google_project_iam_member" "mobile_bff_firebase_viewer" {
  project = var.project_id
  role    = "roles/firebaseauth.viewer" # checkRevoked reads the user in Firebase Auth
  member  = module.sa_mobile_bff.member
}

resource "google_secret_manager_secret_iam_member" "mobile_bff_google_maps_server_key" {
  project   = var.project_id
  secret_id = module.secret_google_maps_server_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_mobile_bff.member
}

module "ar_mobile_bff" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "mobile-bff"
  location      = "southamerica-west1"
}

module "cloud_run_mobile_bff" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "mobile-bff"
  location              = local.spec142_run.location
  image                 = local.placeholder_image
  service_account_email = module.sa_mobile_bff.email
  cpu_limit             = local.spec142_run.cpu_limit
  memory_limit          = local.spec142_run.memory_limit
  min_scale             = local.spec142_run.min_scale
  max_scale             = local.spec142_run.max_scale
  execution_environment = local.spec142_run.execution_environment
}

# Public like prd (--allow-unauthenticated, ingress all): the app calls it; the barrier is the user token.
resource "google_cloud_run_v2_service_iam_member" "mobile_bff_all_users" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_mobile_bff.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# mobile-bff requires an App Check token on the app routes; the debug provider exchanges its token through this API.
# The debug token itself is registered by hand (Firebase console): declaring it would put the token in the repo or state.
resource "google_project_service" "firebaseappcheck" {
  project            = var.project_id
  service            = "firebaseappcheck.googleapis.com"
  disable_on_destroy = false
}

# Android app of the `stg` variant. No certificate hashes yet (the stg signing key does not exist) and no Play Integrity
# config: the APK is installed outside Play and uses the App Check debug provider, whose token never enters the repo.
resource "google_firebase_android_app" "enlite_mobile_stg" {
  provider     = google-beta
  project      = var.project_id
  display_name = "Enlite (stage)"
  package_name = "health.enlite.mobile.stg"
}
