# ---------------------------------------------------------------------------
# PHI na Cloud Healthcare API (spec phi-para-cloud-healthcare-api, F3 / PR-B): chaves, dataset, FHIR store, identidade e auditoria
# ---------------------------------------------------------------------------
# Região: `northamerica-northeast2` (Toronto, D920) — key ring, dataset e FHIR store na MESMA localização (exigência do Google:
# a chave de um dataset tem de estar na localização dele). O dataset nasce VAZIO (o backfill é a F5).
# Ordem (desarmar → importar → alinhar): nada vivo é recriado; tudo aqui é NOVO. `prevent_destroy` em tudo que guarda ou
# cifra PHI. Este arquivo é espelhado em `terraform/environments/stg/phi.tf` (só muda o projeto, via var.project_id).
# ⚠️ NÃO APLICADO: o apply de prd é ato do Gabriel (tf-admin), depois do gate.
locals {
  phi_region = "northamerica-northeast2"
}

resource "google_project_service" "healthcare" {
  project            = var.project_id
  service            = "healthcare.googleapis.com"
  disable_on_destroy = false
}

# O agente de serviço do Healthcare só existe depois que a API é ligada; é ele quem usa a chave do dataset.
resource "google_project_service_identity" "healthcare" {
  provider = google-beta
  project  = var.project_id
  service  = "healthcare.googleapis.com"

  depends_on = [google_project_service.healthcare]
}

resource "google_kms_key_ring" "phi" {
  project  = var.project_id
  name     = "enlite-phi-keys"
  location = local.phi_region
}

# Cifra o dataset/FHIR store. Rotação de 90 dias (DF-8).
resource "google_kms_crypto_key" "healthcare" {
  name            = "healthcare-key"
  key_ring        = google_kms_key_ring.phi.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "7776000s"

  lifecycle {
    prevent_destroy = true
  }
}

# Chave de bucket em Toronto (export do FHIR, F7/T600a e os buckets da célula quando migrarem). Rotação de 365 dias.
# O bucket de fotos de HOJE fica em southamerica-west1 e usa a chave de `phi_storage_sa.tf` (CMEK exige a mesma localização).
resource "google_kms_crypto_key" "storage" {
  name            = "storage-key"
  key_ring        = google_kms_key_ring.phi.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "31536000s"

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_kms_crypto_key_iam_member" "healthcare_agent" {
  crypto_key_id = google_kms_crypto_key.healthcare.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${google_project_service_identity.healthcare.email}"
}

# Agente de serviço do Cloud Storage (o mesmo de `admission.tf`); dado próprio para o arquivo valer igual em stg.
data "google_storage_project_service_account" "phi_gcs" {
  project = var.project_id
}

resource "google_kms_crypto_key_iam_member" "storage_gcs_agent" {
  crypto_key_id = google_kms_crypto_key.storage.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${data.google_storage_project_service_account.phi_gcs.email_address}"
}

# CMEK desde o nascimento: o dataset só nasce depois do grant da chave ao agente de serviço.
resource "google_healthcare_dataset" "phi" {
  project  = var.project_id
  name     = "enlite-phi"
  location = local.phi_region

  encryption_spec {
    kms_key_name = google_kms_crypto_key.healthcare.id
  }

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_kms_crypto_key_iam_member.healthcare_agent]
}

resource "google_healthcare_fhir_store" "r4" {
  name    = "fhir-r4"
  dataset = google_healthcare_dataset.phi.id
  version = "R4"

  # Escrita só cria o que existe por referência; sem upsert por ID inventado (plan.md DS-6).
  enable_update_create          = false
  disable_referential_integrity = false

  lifecycle {
    prevent_destroy = true
  }
}

# Identidade do phi-service (R-8). SEM papel de projeto: o único papel `healthcare.*` do projeto é o do store, abaixo.
module "sa_phi_service" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "phi-service"
  display_name = "PHI Service (FHIR)"
}

# AUTORITATIVO por papel no store: ninguém além do phi-service tem `roles/healthcare.fhirResourceEditor` nele.
resource "google_healthcare_fhir_store_iam_binding" "phi_service_editor" {
  fhir_store_id = google_healthcare_fhir_store.r4.id
  role          = "roles/healthcare.fhirResourceEditor"
  members       = [module.sa_phi_service.member]
}

# Auditoria de acesso a dado: AUTORITATIVA por serviço; `healthcare.googleapis.com` não tinha config (API desligada).
resource "google_project_iam_audit_config" "healthcare" {
  project = var.project_id
  service = "healthcare.googleapis.com"

  audit_log_config {
    log_type = "DATA_READ"
  }
  audit_log_config {
    log_type = "DATA_WRITE"
  }
  audit_log_config {
    log_type = "ADMIN_READ"
  }
}
