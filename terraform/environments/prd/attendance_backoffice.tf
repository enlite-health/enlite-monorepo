# BFF do backoffice -> attendance-service (spec 122 fase 10, T1003).
# O attendance-service e adotado por nome (attendance_services.tf): o binding so cria o run.invoker.
# Sem papel KMS para o attendance-sa: o decifrador e so o blockchain-opener-sa (attendance_blockchain.tf).
resource "google_cloud_run_v2_service_iam_member" "backoffice_bff_invoca_attendance" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = "attendance-service"
  role     = "roles/run.invoker"
  member   = module.sa_backoffice_bff.member
}
