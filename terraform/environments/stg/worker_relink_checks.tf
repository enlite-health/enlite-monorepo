# Same shape as prd (cloud_tasks.tf): one task per blocked login, 24 h later. No alert policy in stg.
resource "google_cloud_tasks_queue" "worker_relink_checks" {
  project  = var.project_id
  location = "southamerica-east1"
  name     = "worker-relink-checks"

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
