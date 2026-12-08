# F2 (T215, borda-e-seguranca-operacao): a API do Cloud Tasks não está habilitada em stg (medido em 08/12/2026:
# `gcloud services list --enabled --project=enlite-stg` não lista cloudtasks.googleapis.com; o IAM já dá
# roles/cloudtasks.enqueuer, iam.tf:19). Aditivo: habilitar não cria fila nem muda serviço.
resource "google_project_service" "cloudtasks" {
  project            = var.project_id
  service            = "cloudtasks.googleapis.com"
  disable_on_destroy = false
}
