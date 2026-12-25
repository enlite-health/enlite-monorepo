# Spec 134 phase 7: chat attachments, uploaded and downloaded by signed URL.
# Applied to stage on 24-25/12/2026 with targeted plans.
module "chat_attachments_bucket" {
  source                      = "../../modules/storage"
  name                        = "enlite-stg-chat-attachments"
  location                    = "SOUTHAMERICA-WEST1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  soft_delete_retention_days  = 0 # "deleted" must mean deleted
  force_destroy               = false

  # Same origin as allowed_origins in chat_tinode.conf.tftpl.
  cors = [{
    origins          = ["https://qas.enlite.health"]
    methods          = ["GET", "PUT"]
    response_headers = ["Content-Type", "x-goog-content-length-range", "x-goog-if-generation-match"]
    max_age_seconds  = 3600
  }]
}

resource "google_storage_bucket_iam_member" "chat_attachments" {
  bucket = module.chat_attachments_bucket.name
  role   = "roles/storage.objectUser"
  member = module.sa_chat_service.member
}

# Signed URLs without a downloaded key: the service identity signs as itself.
resource "google_service_account_iam_member" "chat_service_signs_itself" {
  service_account_id = module.sa_chat_service.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = module.sa_chat_service.member
}
