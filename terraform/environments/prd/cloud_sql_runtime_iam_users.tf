# Login de runtime que NÃO é dono (DEC PR-2E, card #57, S57.infra.1).
#
# Hoje o serviço conecta por usuário+senha (enlite_runtime / enlite_system; em prd ainda enlite_app, que é
# DONO das tabelas e membro de cloudsqlsuperuser). Aqui nasce o login IAM que vai substituir o de request,
# sem senha no state e sem posse: a migration 614 o coloca SÓ em app_runtime (NÃO em app_system — o pool de
# sistema segue em enlite_system por enquanto). NADA troca de DB_USER aqui — a troca é ato do Gabriel (S57.infra.4).
#
# Nome do usuário IAM do Postgres = e-mail da SA SEM `.gserviceaccount.com` (padrão de attendance_services.tf).
#
# O MCP saiu desta change por decisão do Gabriel de 14/12/2026 (o desenho do MCP será repensado): aqui não há
# SA, usuário nem membership dele.

resource "google_sql_user" "runtime_iam_functions" {
  project  = var.project_id
  instance = module.sql_enlite_ar_db.name
  name     = trimsuffix(module.sa_enlite_functions.email, ".gserviceaccount.com")
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# enlite-functions-sa já tem cloudsql.client no projeto (iam.tf): falta só instanceUser (login IAM).
# Só na enlite-ar-db (mesma condição de attendance_services.tf).
resource "google_project_iam_member" "runtime_iam_sql_ar_db" {
  for_each = {
    functions_instance_user = { role = "roles/cloudsql.instanceUser", member = module.sa_enlite_functions.member }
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
