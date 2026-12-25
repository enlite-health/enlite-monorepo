# Spec 134 phase 3: key that wraps the conversation keys. Chat only, apart from the provider data keys.
# Applied to stage on 24-25/12/2026 with targeted plans. Old versions keep opening what they wrapped, so rotation does not touch the database.
resource "google_kms_key_ring" "chat" {
  project  = var.project_id
  name     = "enlite-chat"
  location = "southamerica-west1"
}

resource "google_kms_crypto_key" "chat_conversation" {
  name            = "conversation-key"
  key_ring        = google_kms_key_ring.chat.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "7776000s"

  lifecycle {
    prevent_destroy = true
  }
}

# AUTHORITATIVE for the role: nobody but the chat-service identity gets it on this key.
resource "google_kms_crypto_key_iam_binding" "chat_conversation" {
  crypto_key_id = google_kms_crypto_key.chat_conversation.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  members       = [module.sa_chat_service.member]
}
