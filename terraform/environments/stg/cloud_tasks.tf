# F2 (T215, borda-e-seguranca-operacao): a API do Cloud Tasks não está habilitada em stg (medido em 08/12/2026:
# `gcloud services list --enabled --project=enlite-stg` não lista cloudtasks.googleapis.com; o IAM já dá
# roles/cloudtasks.enqueuer, iam.tf:19). Aditivo: habilitar não cria fila nem muda serviço.
resource "google_project_service" "cloudtasks" {
  project            = var.project_id
  service            = "cloudtasks.googleapis.com"
  disable_on_destroy = false
}

# Spec 123 (régua): fila NOVA, mesma forma de prd (um passo = uma task `regua-<stepId>`, 1/s, 5 tentativas).
resource "google_cloud_tasks_queue" "regua_steps" {
  project  = var.project_id
  location = "southamerica-east1"
  name     = "regua-steps"

  rate_limits {
    max_dispatches_per_second = 1
    max_concurrent_dispatches = 2
  }

  retry_config {
    max_attempts  = 5
    min_backoff   = "60s"
    max_backoff   = "3600s"
    max_doublings = 16
  }

  depends_on = [google_project_service.cloudtasks]
}
