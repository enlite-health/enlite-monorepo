# Logins de runtime que NÃO são dono (DEC PR-2E, card #57, S57.infra.1).
#
# Hoje o serviço conecta por usuário+senha (enlite_runtime / enlite_system; em prd ainda enlite_app, que é
# DONO das tabelas e membro de cloudsqlsuperuser). Aqui nascem os logins IAM que vão substituí-los, sem
# senha no state e sem posse: a migration 614 só os coloca em app_runtime / app_system (worker-functions)
# e enlite_mcp_ro (MCP). NADA troca de DB_USER aqui — a troca é ato do Gabriel (S57.infra.4).
#
# Nome do usuário IAM do Postgres = e-mail da SA SEM `.gserviceaccount.com` (padrão de attendance_services.tf).
#
# ⚠️ worker-functions e worker-functions-mcp rodam HOJE na MESMA SA (enlite-functions-sa). Um usuário IAM
# por SA => para o MCP ter identidade de banco própria (só leitura) ele precisa de SA própria. A SA nasce
# aqui, mínima (só Cloud SQL); trocar a SA do Cloud Run do MCP e o secretAccessor/Vertex que o MCP usa
# via enlite-functions-sa é do S57.infra.4, não desta change.

module "sa_enlite_mcp" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "enlite-mcp-sa"
  display_name = "worker-functions-mcp (login de banco somente-leitura)"
}

resource "google_sql_user" "runtime_iam_functions" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_enlite_functions.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

resource "google_sql_user" "runtime_iam_mcp" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_enlite_mcp.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# enlite-functions-sa já tem cloudsql.client no projeto (iam.tf): falta só instanceUser (login IAM).
# A SA do MCP recebe os dois. Só na enlite-ar-db (mesma condição de attendance_services.tf).
resource "google_project_iam_member" "runtime_iam_sql_ar_db" {
  for_each = {
    functions_instance_user = { role = "roles/cloudsql.instanceUser", member = module.sa_enlite_functions.member }
    mcp_instance_user       = { role = "roles/cloudsql.instanceUser", member = module.sa_enlite_mcp.member }
    mcp_client              = { role = "roles/cloudsql.client", member = module.sa_enlite_mcp.member }
  }
  project = var.project_id
  role    = each.value.role
  member  = each.value.member

  condition {
    title       = "only-enlite-ar-db-${replace(each.key, "_", "-")}"
    description = "card 57: login IAM de runtime so na enlite-ar-db"
    expression  = "resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${var.project_id}/instances/${module.sql_enlite_ar_db.name}\""
  }
}
