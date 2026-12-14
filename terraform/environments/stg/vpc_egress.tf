# S35.infra.1 (spike 14/12/2026, enlite-stg): rede e subnet para o Direct VPC egress dos CHAMADORES de serviços Cloud Run com
# `ingress = INGRESS_TRAFFIC_INTERNAL_ONLY` (hoje: patient-service; chamador: worker-functions).
# Provado no spike: só `vpc-egress=all-traffic` + `private_ip_google_access=true` alcança a URL `*.run.app` de um serviço interno (200);
# sem VPC, ou com `private-ranges-only`, dá 404. A rede `default` é auto-mode e tem PGA=false: não serve, daí a rede custom.
# Cada chamador consome blocos de IP desta subnet (gcloud cria o endereço `serverless-ipv4-cloudrun-*`): /24 dá folga.
# ATENÇÃO: `all-traffic` manda TAMBÉM a saída para a internet pela VPC; sem Cloud NAT essa saída para (Twilio, Talentum etc.).
# Cloud NAT NÃO está aqui: decisão (e custo) do Gabriel antes de ligar o egress no worker-functions. Ver o doc do spike.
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
