module "bucket_worker_documents" {
  source                      = "../../modules/storage"
  name                        = "enlite-worker-documents-stg"
  location                    = "SOUTHAMERICA-EAST1"
  uniform_bucket_level_access = true

  # Domínio de QAS: qas.enlite.health (Firebase Hosting site enlite-stg → Cloud Run)
  cors = [{
    origins = [
      "https://enlite-frontend-vtf37eainq-tl.a.run.app",
      "https://enlite-frontend-823776126002.southamerica-west1.run.app",
      "https://qas.enlite.health",
      "http://localhost:3000",
      "http://localhost:5173",
    ]
    methods          = ["GET", "PUT", "POST", "OPTIONS"]
    response_headers = ["Content-Type", "Content-Length", "x-goog-resumable"]
    max_age_seconds  = 3600
  }]
}

# spec 018, PR-4 (US-9, lex-pr4-foto.md #1-12): foto de perfil do paciente. SEPARADO do
# enlite-worker-documents (region diferente: WEST1 vs EAST1 do prestador; sem CORS — upload/leitura
# sempre pelo servidor, nunca URL assinada de escrita no navegador). soft_delete_retention_days=0
# para a revogação apagar de verdade (o módulo usa 7 por default). IAM: só a SA do Cloud Run da
# API, roles/storage.objectAdmin NESTE bucket — sem allUsers/allAuthenticatedUsers.
module "bucket_patient_photos" {
  source                      = "../../modules/storage"
  name                        = "enlite-patient-photos-stg"
  location                    = "SOUTHAMERICA-WEST1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  soft_delete_retention_days  = 0
  default_kms_key_name        = google_kms_crypto_key.patient_photos.id

  # Objetos antigos só ganham a chave com reescrita (ato do apply); o grant do agente tem de existir antes.
  depends_on = [google_kms_crypto_key_iam_member.patient_photos_gcs_agent]
}

resource "google_storage_bucket_iam_member" "patient_photos_functions_sa" {
  bucket = module.bucket_patient_photos.name
  role   = "roles/storage.objectAdmin"
  member = module.sa_enlite_functions.member
}

# spec 022 (chat interno por paciente), Bloco 3 — anexos de mensagem, agora também na stage (spec 035,
# sync main → stage, resposta 1 do Gabriel em 01/10/2026). Mesmo desenho do bloco de prd
# (`terraform/environments/prd/storage.tf`): SOUTHAMERICA-WEST1, sem CORS, acesso público bloqueado,
# soft_delete_retention_days=0, force_destroy=false. Mesmo endereço e mesmo nome do bloco da spec 018
# que `0b045728` tirou daqui SEM `apply`: o bucket (criado em 14/09) e o IAM member continuam no state
# da stg (`gs://enlite-tf-state/stg`, serial 36, medido em 01/10) — por isso não há bloco `import`.
# A diferença viva × HCL é o CORS (GET/HEAD) que o bucket ainda tem; `plan`/`apply` só na F4 da 035.
module "bucket_patient_documents" {
  source                      = "../../modules/storage"
  name                        = "enlite-patient-documents-stg"
  location                    = "SOUTHAMERICA-WEST1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  soft_delete_retention_days  = 0
  force_destroy               = false
}

resource "google_storage_bucket_iam_member" "patient_documents_functions_sa" {
  bucket = module.bucket_patient_documents.name
  role   = "roles/storage.objectAdmin"
  member = module.sa_enlite_functions.member
}
