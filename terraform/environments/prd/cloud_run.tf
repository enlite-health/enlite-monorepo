# F2 da spec borda-e-seguranca-operacao: os 11 Cloud Run de prd (criados à mão / por CI) passam a ter dono no terraform.
# Ordem: desarmar (modules/cloud-run/main.tf: ignore_changes do que o CI possui) -> importar (cloud_run_import.tf)
# -> alinhar (evidencias/f2-alinhamento.md no ebrain). NÃO muda o serviço vivo: imagem, env, secrets, labels e
# annotations de deploy continuam do CI (backend-prd.yml etc.) ou do `gcloud run deploy` (elio, gbrain, propagador).
# Fonte dos valores: `gcloud run services describe` de 08/12/2026 (evidencias/cloud-run-vivo.md).
# `ingress` fica no default do módulo (INGRESS_TRAFFIC_ALL, = 11/11 vivos); a F3 o muda para o LB.

# data.google_project.this (número do projeto, para a SA padrão do Compute) vem de google_maps_cost_cap.tf.

locals {
  cloud_run_sql = "enlite-prd:southamerica-west1"

  # allow_all = `allUsers` com roles/run.invoker (9 de 11; attendance-service e elio não têm).
  cloud_run_services = {
    "assistants-service" = {
      sa        = "assistants-service-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "512Mi"
      min       = 0
      max       = 10
      sql       = ["${local.cloud_run_sql}:assistants-db"]
      allow_all = true
      gen2      = true
    }
    "attendance-service" = {
      sa        = "attendance-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "512Mi"
      min       = 0
      max       = 4
      sql       = ["${local.cloud_run_sql}:enlite-ar-db"]
      allow_all = false
      gen2      = true
    }
    "elio" = {
      sa           = "elio-run@${var.project_id}.iam.gserviceaccount.com"
      cpu          = "1"
      memory       = "1Gi"
      min          = 0
      max          = 1
      sql          = []
      allow_all    = false
      cpu_throttle = false # vivo: run.googleapis.com/cpu-throttling=false (CPU sempre alocada)
    }
    "enlite-frontend" = {
      sa        = "${data.google_project.this.number}-compute@developer.gserviceaccount.com"
      cpu       = "1"
      memory    = "512Mi"
      min       = 1
      max       = 10
      sql       = []
      allow_all = true
    }
    "gbrain" = {
      sa        = "gbrain-run@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "1Gi"
      min       = 0
      max       = 2
      sql       = ["${local.cloud_run_sql}:gbrain-db"]
      allow_all = true
    }
    "mobile-bff" = {
      sa        = "mobile-bff-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "512Mi"
      min       = 0
      max       = 10
      sql       = []
      allow_all = true
      gen2      = true
    }
    "mobile-bff-ks" = {
      sa        = "mobile-bff-ks-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "512Mi"
      min       = 0
      max       = 1
      sql       = []
      allow_all = true
      gen2      = true
    }
    "propagador" = {
      sa        = "gbrain-run@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1000m" # vivo guarda "1000m" (não "1")
      memory    = "1Gi"
      min       = 0
      max       = 20
      sql       = []
      allow_all = true
    }
    "triage-service" = {
      sa        = "triage-service-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "512Mi"
      min       = 0
      max       = 10
      sql       = ["${local.cloud_run_sql}:luz-memory"]
      allow_all = true
      gen2      = true
    }
    "worker-functions" = {
      sa        = "enlite-functions-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "2"
      memory    = "1Gi"
      min       = 1
      max       = 6
      sql       = ["${local.cloud_run_sql}:enlite-ar-db"]
      allow_all = true
    }
    "worker-functions-mcp" = {
      sa        = "enlite-functions-sa@${var.project_id}.iam.gserviceaccount.com"
      cpu       = "1"
      memory    = "1Gi"
      min       = 0
      max       = 5
      sql       = ["${local.cloud_run_sql}:enlite-ar-db"]
      allow_all = true
    }
  }
}

module "cloud_run" {
  for_each = local.cloud_run_services
  source   = "../../modules/cloud-run"

  project_id            = var.project_id
  name                  = each.key
  location              = "southamerica-west1"
  image                 = "placeholder" # ignorado pelo módulo (ignore_changes): quem manda é o CI
  service_account_email = each.value.sa
  cpu_limit             = each.value.cpu
  memory_limit          = each.value.memory
  min_scale             = each.value.min
  max_scale             = each.value.max
  cloud_sql_instances   = each.value.sql
  cpu_throttling        = try(each.value.cpu_throttle, true)
  execution_environment = try(each.value.gen2, false) ? "EXECUTION_ENVIRONMENT_GEN2" : null
}

resource "google_cloud_run_v2_service_iam_member" "all_users_invoker" {
  for_each = { for k, v in local.cloud_run_services : k => v if v.allow_all }

  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run[each.key].name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
