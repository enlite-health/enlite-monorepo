module "ar_worker_functions" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "worker-functions"
  location      = "southamerica-west1"
}

module "ar_enlite_frontend" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "enlite-frontend"
  location      = "us-central1"
}

# Repos auto-criados pelo Google (NÃO declarados aqui):
# - cloud-run-source-deploy: criado pelo `gcloud run deploy --source`
# - gcr.io: legacy Container Registry (deprecated, manter até zerar uso)

# Spec 077 F1 (T294): repositórios do attendance-service e do mobile-bff.
module "ar_attendance_service" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "attendance-service"
  location      = "southamerica-west1"
}

module "ar_mobile_bff" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "mobile-bff"
  location      = "southamerica-west1"
}

# Spec 112 (RF-6): imagens dos relatórios agendados (Cloud Run Job reports-enquadres). Publica: reports-enquadres.yml.
module "ar_reports" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "reports"
  location      = "southamerica-west1"
}

# Spec 114: imagem do prescreening-service. Publica: deploy.yml do repo prescreening-service (o job build confere que este repo existe).
module "ar_prescreening_service" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "prescreening-service"
  location      = "southamerica-west1"
}
