# #65 (T231): chave assimétrica que assina o token interno entre serviços (ES256). Só quem assina (o BFF) tem
# `cloudkms.signer`; a chave PÚBLICA é lida por quem verifica, mas hoje nenhum serviço verificador existe/está declarado, então
# nenhum `cloudkms.publicKeyViewer` é dado aqui (cada verificador traz o seu grant no PR dele). NÃO APLICADO.
# Chave assimétrica não tem rotação automática: troca de versão é ato manual. `prevent_destroy`: destruir invalida os tokens em voo.
resource "google_kms_key_ring" "internal_token" {
  project  = var.project_id
  name     = "enlite-internal-token"
  location = "southamerica-west1"
}

resource "google_kms_crypto_key" "internal_token_signing" {
  name     = "internal-token-signing"
  key_ring = google_kms_key_ring.internal_token.id
  purpose  = "ASYMMETRIC_SIGN"

  version_template {
    algorithm        = "EC_SIGN_P256_SHA256"
    protection_level = "SOFTWARE"
  }

  lifecycle {
    prevent_destroy = true
  }
}

# AUTORITATIVO por papel: ninguém além da SA de cada BFF assina (hoje só o backoffice-bff; o mobile-bff fica de fora desta corrida).
resource "google_kms_crypto_key_iam_binding" "internal_token_signer" {
  crypto_key_id = google_kms_crypto_key.internal_token_signing.id
  role          = "roles/cloudkms.signer"
  members       = [module.sa_backoffice_bff.member]
}
