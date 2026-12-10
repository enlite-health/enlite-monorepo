# #67 (T244): backoffice-bff — identidade, repositório de imagens, Cloud Run e acesso. A entrada é pelo LB da borda, no host próprio
# `bff.enlite.health` (a rota `/bff` em `api.enlite.health` segue declarada, sem uso até o DNS de `api` virar); `run.app` direto é negado
# pelo ingress. Recursos já aplicados em prd.
# O BFF nasce com 0 rotas de negócio (D935): nenhum `run.invoker` BFF -> serviço é declarado ainda (cada MS novo traz o seu).

# Papel mínimo do BFF: ler o usuário (checkRevoked) e criar o cookie de sessão (POST /session). `roles/firebaseauth.viewer`
# não tem `createSession` (medido em stg: 401 com auth/insufficient-permission); `firebaseauth.admin` daria 11+ permissões.
resource "google_project_iam_custom_role" "backoffice_bff_session" {
  project     = var.project_id
  role_id     = "backofficeBffSession"
  title       = "Backoffice BFF Session"
  description = "firebaseauth.users.get (checkRevoked) + firebaseauth.users.createSession (cookie de sessao)"
  permissions = ["firebaseauth.users.get", "firebaseauth.users.createSession"]
  stage       = "GA"
}

module "sa_backoffice_bff" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "backoffice-bff"
  display_name = "Backoffice BFF"
  project_roles = [
    # get (checkRevoked) + createSession (POST /session). Montado de role_id (conhecido no plan): `.name` só existe depois do apply e o for_each do módulo exige chave conhecida.
    "projects/${var.project_id}/roles/${google_project_iam_custom_role.backoffice_bff_session.role_id}",
  ]
}

module "ar_backoffice_bff" {
  source        = "../../modules/artifact-registry"
  project_id    = var.project_id
  repository_id = "backoffice-bff"
  location      = "southamerica-west1"
}

# A SA assina o token interno (internal_token_key.tf). Sem Cloud SQL: o BFF não tem banco.
module "cloud_run_backoffice_bff" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "backoffice-bff"
  location              = "southamerica-west1"
  image                 = "us-docker.pkg.dev/cloudrun/container/hello" # só para nascer; o deploy do CI do repo troca (ignore_changes no módulo)
  service_account_email = module.sa_backoffice_bff.email
  cpu_limit             = "1"
  memory_limit          = "512Mi"
  min_scale             = 0
  max_scale             = 10
  execution_environment = "EXECUTION_ENVIRONMENT_GEN2"
  # Só o LB entra. Quem chega pelo LB não leva identidade IAM, por isso o invoker abaixo é allUsers: a barreira é a SESSÃO na aplicação.
  ingress = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
}

resource "google_cloud_run_v2_service_iam_member" "backoffice_bff_all_users" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_backoffice_bff.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
