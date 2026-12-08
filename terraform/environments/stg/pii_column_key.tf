# ---------------------------------------------------------------------------
# Chave das colunas cifradas (PII) na stage — pré-requisito do flip `USE_KMS_ENCRYPTION=true` (T308, D928)
# ---------------------------------------------------------------------------
# A stage rodava com KMS desligado (testMode) e NÃO tem key ring. Com o flip, o backend usa os defaults do
# KMSEncryptionService.ts: enlite-keyring/worker-data-key em southamerica-west1 do projeto da stage — por isso o MESMO nome de
# prd (nenhuma variável de ambiente nova). Aqui a chave NASCE (em prd ela já existia: prd/pii_column_key.tf). A massa gravada
# antes do flip fica ilegível (D928); a recarga é depois, uma só vez.
resource "google_kms_key_ring" "enlite_keyring" {
  project  = var.project_id
  name     = "enlite-keyring"
  location = "southamerica-west1"
}

resource "google_kms_crypto_key" "pii_column" {
  name            = "worker-data-key"
  key_ring        = google_kms_key_ring.enlite_keyring.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "31536000s"

  lifecycle {
    prevent_destroy = true
  }
}

# Mesmo grant que prd tem à mão: só a conta do backend cifra/decifra, no nível da chave (não no projeto).
resource "google_kms_crypto_key_iam_member" "pii_column_functions_sa" {
  crypto_key_id = google_kms_crypto_key.pii_column.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = module.sa_enlite_functions.member
}
