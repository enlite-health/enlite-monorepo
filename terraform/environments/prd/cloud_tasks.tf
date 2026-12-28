# F2 (T209): as 3 filas Cloud Tasks de prd (criadas à mão) passam a ter dono no terraform.
# Valores = `gcloud tasks queues describe` de 08/12/2026, em southamerica-east1 (fato atual; as filas migram para
# northamerica-northeast2 com a célula AR, D920 — fora desta fase). NÃO renomear, NÃO mudar taxa: os valores abaixo
# são os vivos. whatsapp-paced: 0,5/s, 1 concorrente, maxAttempts 3, backoff 30-600 s.
# Adoção por `import {}` (só executa no apply do Gabriel, P-2).
locals {
  cloud_tasks_queues = {
    "admission-reminders" = {
      max_dispatches_per_second = 500
      max_concurrent_dispatches = 1000
      max_attempts              = 100
      min_backoff               = "0.100s"
      max_backoff               = "3600s"
      max_doublings             = 16
      adopt                     = true
    }
    "interview-reminders" = {
      max_dispatches_per_second = 5
      max_concurrent_dispatches = 2
      max_attempts              = 3
      min_backoff               = "60s"
      max_backoff               = "3600s"
      max_doublings             = 16
      adopt                     = true
    }
    # Spec 123 (régua): um passo = uma task `regua-<stepId>` com scheduleTime = due_at. 1 disparo/s, 5 tentativas (§9.2).
    # Fila NOVA (não existe viva): o `import {}` abaixo falharia nela, por isso `adopt = false` a exclui do import (ver for_each).
    "regua-steps" = {
      max_dispatches_per_second = 1
      max_concurrent_dispatches = 2
      max_attempts              = 5
      min_backoff               = "60s"
      max_backoff               = "3600s"
      max_doublings             = 16
      adopt                     = false
    }
    # One task per blocked login (worker-functions, CloudTasksRelinkCheckScheduler), 24 h later. NEW queue: `adopt = false`.
    "worker-relink-checks" = {
      max_dispatches_per_second = 1
      max_concurrent_dispatches = 2
      max_attempts              = 5
      min_backoff               = "60s"
      max_backoff               = "3600s"
      max_doublings             = 16
      adopt                     = false
    }
    "whatsapp-paced" = {
      max_dispatches_per_second = 0.5
      max_concurrent_dispatches = 1
      max_attempts              = 3
      min_backoff               = "30s"
      max_backoff               = "600s"
      max_doublings             = 16
      adopt                     = true
    }
  }
}

resource "google_cloud_tasks_queue" "this" {
  for_each = local.cloud_tasks_queues

  project  = var.project_id
  location = "southamerica-east1"
  name     = each.key

  rate_limits {
    max_dispatches_per_second = each.value.max_dispatches_per_second
    max_concurrent_dispatches = each.value.max_concurrent_dispatches
  }

  retry_config {
    max_attempts  = each.value.max_attempts
    min_backoff   = each.value.min_backoff
    max_backoff   = each.value.max_backoff
    max_doublings = each.value.max_doublings
  }
}

import {
  for_each = { for k, v in local.cloud_tasks_queues : k => v if v.adopt }
  to       = google_cloud_tasks_queue.this[each.key]
  id       = "projects/${var.project_id}/locations/southamerica-east1/queues/${each.key}"
}
