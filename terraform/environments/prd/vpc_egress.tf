# S35.infra.1 (spike 14/12/2026, enlite-stg): rede e subnet para o Direct VPC egress dos CHAMADORES de serviços Cloud Run com
# `ingress = INGRESS_TRAFFIC_INTERNAL_ONLY` (hoje: patient-service; chamador: worker-functions).
# Provado nos spikes: `private_ip_google_access=true` + `vpc-egress=private-ranges-only` + zona DNS privada `run.app.` (dns_run_app.tf)
# alcança a URL `*.run.app` de um serviço interno (200) e mantém a saída pública sem Cloud NAT. Sem a zona, `private-ranges-only` dá 404.
# `all-traffic` (spike 1) também alcançaria, mas sem Cloud NAT cortaria a saída do worker-functions: descartado.
# A rede `default` é auto-mode e tem PGA=false: não serve, daí a rede custom.
# Cada chamador consome blocos de IP desta subnet (gcloud cria o endereço `serverless-ipv4-cloudrun-*`): /24 dá folga.
# NÃO APLICADO: o apply é ato do Gabriel.
resource "google_compute_network" "egress" {
  project                 = var.project_id
  name                    = "enlite-vpc"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "egress" {
  project                  = var.project_id
  name                     = "enlite-egress-southamerica-west1"
  region                   = "southamerica-west1"
  network                  = google_compute_network.egress.id
  ip_cidr_range            = "10.210.0.0/24"
  private_ip_google_access = true
}
