# ---------------------------------------------------------------------------
# CMEK do bucket de fotos do paciente (T308). Espelhado em stg/phi_storage_sa.tf.
# ---------------------------------------------------------------------------
# O bucket mora em SOUTHAMERICA-WEST1 e CMEK exige a chave NA MESMA localização do dado (doc do Google, "Customer-managed
# encryption keys": "The key ring must be in the same location as the data you intend to encrypt"). Por isso a chave das
# fotos NÃO é a `storage-key` de Toronto (phi.tf): é esta, em southamerica-west1. Recriar o bucket em Toronto destruiria o
# bucket (proibido); quando a célula migrar (D920, #73) o bucket novo nasce em Toronto com a `storage-key`.
resource "google_kms_key_ring" "phi_buckets_sa" {
  project  = var.project_id
  name     = "enlite-phi-bucket-keys"
  location = "southamerica-west1"
}

resource "google_kms_crypto_key" "patient_photos" {
  name            = "patient-photos-key"
  key_ring        = google_kms_key_ring.phi_buckets_sa.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "31536000s" # anual, como a storage-key

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_kms_crypto_key_iam_member" "patient_photos_gcs_agent" {
  crypto_key_id = google_kms_crypto_key.patient_photos.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${data.google_storage_project_service_account.phi_gcs.email_address}"
}
