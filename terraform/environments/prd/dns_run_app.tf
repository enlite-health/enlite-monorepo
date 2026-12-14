# S42.infra.3 (spike 2, 14/12/2026): Direct VPC egress com `private-ranges-only` + zona Cloud DNS PRIVADA `run.app.`
# na rede do egress. A zona faz `*.run.app` resolver para private.googleapis.com (199.36.153.8/30), que roteia pela VPC
# e alcança serviço Cloud Run com `ingress = INTERNAL_ONLY`; a internet pública continua saindo direto, sem Cloud NAT.
# Medido em enlite-stg: serviço interno 200 com token, 403 sem token; google.com e api.twilio.com 200 sem NAT.
# RISCO: a zona vale para TODO `*.run.app` visto por esta rede; chamada a serviço `*.run.app` de TERCEIRO passa a ir por
# private.googleapis.com (não medido). Ver o doc do spike (seção "Ato do Gabriel em prd").
# NÃO APLICADO: o apply é ato do Gabriel.
resource "google_project_service" "dns" {
  project            = var.project_id
  service            = "dns.googleapis.com"
  disable_on_destroy = false
}

resource "google_dns_managed_zone" "run_app" {
  project    = var.project_id
  name       = "run-app-private"
  dns_name   = "run.app."
  visibility = "private"

  private_visibility_config {
    networks {
      network_url = google_compute_network.egress.id
    }
  }

  depends_on = [google_project_service.dns]
}

resource "google_dns_record_set" "run_app_wildcard" {
  project      = var.project_id
  managed_zone = google_dns_managed_zone.run_app.name
  name         = "*.run.app."
  type         = "A"
  ttl          = 300
  rrdatas      = ["199.36.153.8", "199.36.153.9", "199.36.153.10", "199.36.153.11"]
}

resource "google_dns_record_set" "run_app_apex" {
  project      = var.project_id
  managed_zone = google_dns_managed_zone.run_app.name
  name         = "run.app."
  type         = "A"
  ttl          = 300
  rrdatas      = ["199.36.153.8", "199.36.153.9", "199.36.153.10", "199.36.153.11"]
}
