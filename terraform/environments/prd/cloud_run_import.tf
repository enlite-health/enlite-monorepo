# F2 (T205): adoção por bloco `import {}` (nunca `terraform import` de CLI). Só executa no apply do Gabriel (P-2).
import {
  for_each = local.cloud_run_services
  to       = module.cloud_run[each.key].google_cloud_run_v2_service.this
  id       = "projects/${var.project_id}/locations/southamerica-west1/services/${each.key}"
}

import {
  for_each = { for k, v in local.cloud_run_services : k => v if v.allow_all }
  to       = google_cloud_run_v2_service_iam_member.all_users_invoker[each.key]
  id       = "projects/${var.project_id}/locations/southamerica-west1/services/${each.key} roles/run.invoker allUsers"
}
