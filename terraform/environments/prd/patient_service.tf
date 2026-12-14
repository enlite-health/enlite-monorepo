# #42a (S42.infra.3): patient-service — identidade, repositório de imagens, usuário IAM no Cloud SQL, Cloud Run e acesso.
# NÃO APLICADO: o apply é ato do Gabriel (S42.infra.10), depois do `plan`. Só recurso novo; nenhum existente é tocado.
# Molde: `attendance_services.tf` (SA + usuário IAM + papéis condicionados) e `backoffice_bff.tf` (Cloud Run pelo módulo, imagem
# placeholder + `ignore_changes` do deploy). O serviço só recebe tráfego a partir do S3/S4 (P-3).
#
# Banco: mesma instância `enlite-ar-db` (o DDL das tabelas do paciente segue no worker-functions até o S5; DF-19). Login IAM da SA,
# sem senha e sem secret. As GRANTs da role de runtime (não-dona) dependem do #57 (S57.dba.3), e não estão aqui.
#
# Ingress: `INTERNAL_ONLY` pede o tráfego do worker-functions pela VPC (Direct VPC egress + Private Google Access); hoje prd tem 0
# recursos de VPC (spike S35.infra.1 em aberto). Enquanto isso o serviço não é alcançável pela façade, e só vira alcançável com a
# VPC ou com `INGRESS_TRAFFIC_ALL` + o `run.invoker` abaixo (a barreira passa a ser só o IAM). Quem decide é o S35.infra.1.
module "sa_patient" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "patient-service"
  display_name = "Patient Service"
}

module "ar_patient" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "patient-service"
  location      = "southamerica-west1"
}

# Postgres: o nome é o e-mail da SA SEM o sufixo `.gserviceaccount.com`. Sem `password`.
resource "google_sql_user" "patient_iam" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_patient.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# Cloud SQL só na enlite-ar-db (condição; mesmo padrão de `attendance_sql_ar_db`).
resource "google_project_iam_member" "patient_sql_ar_db" {
  for_each = toset(["roles/cloudsql.client", "roles/cloudsql.instanceUser"])
  project  = var.project_id
  role     = each.value
  member   = module.sa_patient.member
  condition {
    title       = "only-enlite-ar-db"
    description = "#42a: Cloud SQL do patient-service so na enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}

module "cloud_run_patient_service" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "patient-service"
  location              = "southamerica-west1"
  image                 = "us-docker.pkg.dev/cloudrun/container/hello" # só para nascer; o deploy do CI do repo troca (ignore_changes no módulo)
  service_account_email = module.sa_patient.email
  cpu_limit             = "1"
  memory_limit          = "512Mi"
  min_scale             = 1 # DF-12
  max_scale             = 4
  execution_environment = "EXECUTION_ENVIRONMENT_GEN2"
  cloud_sql_instances   = [module.sql_enlite_ar_db.connection_name]
  ingress               = "INGRESS_TRAFFIC_INTERNAL_ONLY"
}

# Só a façade (worker-functions, SA enlite-functions-sa) chama o serviço. Sem allUsers.
resource "google_cloud_run_v2_service_iam_member" "wf_invoca_patient" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_patient_service.name
  role     = "roles/run.invoker"
  member   = module.sa_enlite_functions.member
}
