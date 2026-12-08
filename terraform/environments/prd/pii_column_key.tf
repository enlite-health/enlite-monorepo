# ---------------------------------------------------------------------------
# Chave das colunas cifradas (PII) — T304: importar para o terraform + rotação de 365 dias
# ---------------------------------------------------------------------------
# A spec chama esta chave de `pii-column-key`. ELA NÃO EXISTE: `gcloud kms keys describe pii-column-key` → NOT_FOUND em
# enlite-prd (08/12/2026). A chave viva que o backend usa é `enlite-keyring/worker-data-key` (KMSEncryptionService.ts: defaults
# KMS_KEYRING=enlite-keyring, KMS_KEY_NAME=worker-data-key, GCP_REGION=southamerica-west1), criada à mão, SEM rotação. É ela que
# entra aqui. Ordem desarmar → importar → alinhar:
# - desarmar: prevent_destroy (a chave cifra PII viva; destruir = perder o dado);
# - importar: bloco `import` abaixo (o key ring NÃO é gerenciado aqui — só referenciado pelo id);
# - alinhar: a única diferença esperada no plan é `rotation_period` (de vazio para 365 d) — medido no plan do PR.
# O grant `cryptoKeyEncrypterDecrypter` da enlite-functions-sa nesta chave também existe à mão e fica FORA deste arquivo.
# Rotação não re-cifra nada: o ciphertext do KMS simétrico carrega a versão da chave, e o decrypt escolhe a versão pelo
# próprio ciphertext (as versões antigas continuam ENABLED).
import {
  to = google_kms_crypto_key.pii_column
  id = "projects/${var.project_id}/locations/southamerica-west1/keyRings/enlite-keyring/cryptoKeys/worker-data-key"
}

resource "google_kms_crypto_key" "pii_column" {
  name            = "worker-data-key"
  key_ring        = "projects/${var.project_id}/locations/southamerica-west1/keyRings/enlite-keyring"
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "31536000s"

  lifecycle {
    prevent_destroy = true
  }
}
