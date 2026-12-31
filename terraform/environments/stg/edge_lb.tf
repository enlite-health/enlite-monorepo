# F3 da spec borda-e-seguranca-operacao (T306): borda de TESTE em stg. Prova o LB antes de prd (Passo 0, T309):
# probe de 90 s, TLS 1.1 recusado, SQLi em preview. Host `probe.stg.test` não existe no DNS: o teste usa
# `curl --resolve probe.stg.test:443:<lb_ip>` e certificado auto-assinado (tls provider, só stg).
# Imagem do lb-probe: `gcloud run deploy lb-probe --source scripts/lb-probe` (ato do Gabriel depois do apply; sem --ingress,
# o ingress do terraform é preservado — é o teste (d) do T309). O módulo ignora a imagem, então o plano não briga com o deploy.

resource "tls_private_key" "probe" {
  algorithm = "RSA"
  rsa_bits  = 2048
}

resource "tls_self_signed_cert" "probe" {
  private_key_pem       = tls_private_key.probe.private_key_pem
  dns_names             = ["probe.stg.test"]
  validity_period_hours = 24 * 90
  allowed_uses          = ["key_encipherment", "digital_signature", "server_auth"]

  subject {
    common_name = "probe.stg.test"
  }
}

resource "google_compute_ssl_certificate" "probe" {
  project     = var.project_id
  name_prefix = "lb-probe-"
  private_key = tls_private_key.probe.private_key_pem
  certificate = tls_self_signed_cert.probe.cert_pem

  lifecycle {
    create_before_destroy = true
  }
}

# SA própria (R-D3, guard-sa-per-service): o probe não chama nada do GCP, logo a SA não recebe papel nenhum.
module "sa_lb_probe" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "lb-probe"
  display_name = "LB probe (borda F3, stg)"
}

module "cloud_run_lb_probe" {
  source                = "../../modules/cloud-run"
  project_id            = var.project_id
  name                  = "lb-probe"
  location              = "southamerica-west1"
  image                 = local.placeholder_image
  service_account_email = module.sa_lb_probe.email
  cpu_limit             = "1"
  memory_limit          = "256Mi"
  max_scale             = 1
  min_scale             = 0
  # ingress default do módulo (ALL): o probe testa o caminho do LB e o `run.app` direto (T309 e).
}

resource "google_cloud_run_v2_service_iam_member" "lb_probe_all_users" {
  project  = var.project_id
  location = "southamerica-west1"
  name     = module.cloud_run_lb_probe.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

module "edge_lb" {
  source = "../../modules/edge-lb"

  project_id = var.project_id
  lb_services = {
    "lb-probe" = {
      host              = "probe.stg.test"
      cloud_run_service = module.cloud_run_lb_probe.name
    }
    # backoffice-bff (#67): no host de teste, só o prefixo /bff/* (o certificado auto-assinado não muda).
    "backoffice-bff" = {
      host              = "probe.stg.test"
      cloud_run_service = module.cloud_run_backoffice_bff.name
      path_prefix       = "/bff"
      # spec 142: the session cookie is SameSite=Strict, so the BFF must share the site of qas.enlite.health.
      own_host = "bff-qas.enlite.health"
    }
  }
  # The first certificate is the default; SNI picks the managed one for bff-qas.
  ssl_certificates = [
    google_compute_ssl_certificate.probe.self_link,
    google_compute_managed_ssl_certificate.bff_qas.id,
  ]
  armor_preview = true
}

# Provisions only after the Cloudflare A record `bff-qas` -> lb_ip exists (DNS only, no proxy).
resource "google_compute_managed_ssl_certificate" "bff_qas" {
  project = var.project_id
  name    = "bff-qas-enlite-health"

  managed {
    domains = ["bff-qas.enlite.health"]
  }
}

output "lb_ip" {
  value = module.edge_lb.ip_address
}
