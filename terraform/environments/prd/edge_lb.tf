# F3 da spec borda-e-seguranca-operacao (T311): borda HTTPS em PARALELO ao acesso atual. Só cria recursos novos:
# nenhum Cloud Run muda (o `ingress` fica em INGRESS_TRAFFIC_ALL, T319) e o DNS de `api.enlite.health` NÃO é tocado (T316).
# Ordem de apply: `terraform apply` (Gabriel) -> CNAME de validação do certificado no Cloudflare (P-3) -> certificado ACTIVE
# -> `curl --resolve` contra `lb_ip` (T314) -> só então o flip do DNS.
# Armor nasce em preview (log only); virar enforce é PR próprio, depois de 7 dias de log (T321).

resource "google_project_service" "certificatemanager" {
  project            = var.project_id
  service            = "certificatemanager.googleapis.com"
  disable_on_destroy = false
}

locals {
  edge_lb_services = {
    "worker-functions" = {
      host              = "api.enlite.health"
      cloud_run_service = module.cloud_run["worker-functions"].name
      # Rotas de login/OTP/verificação de worker-functions (evidencias/rotas-auth.md, T105).
      auth_paths_regex = "^/api/(?:workers/init|auth/claim/(?:start|confirm)|workers/me/phone-verification/(?:start|confirm))$"
      path_prefix      = null
      own_host         = null
    }
    # backoffice-bff (#67): prefixo /bff/* no host da API (o A da API NÃO muda) e, desde a spec 114, host próprio
    # `bff.enlite.health` (tudo vai ao BFF, sem rewrite) para não depender da virada de `api.enlite.health`.
    "backoffice-bff" = {
      host              = "api.enlite.health"
      cloud_run_service = module.cloud_run_backoffice_bff.name
      auth_paths_regex  = null
      path_prefix       = "/bff"
      own_host          = "bff.enlite.health"
    }
  }

  # Certificado e autorização de DNS são por HOST: serviço com path_prefix usa os do dono do host, e o own_host ganha os seus.
  # As chaves não colidem: own_host só existe em serviço com path_prefix (validação do módulo).
  edge_lb_hosts = merge(
    { for k, v in local.edge_lb_services : k => v.host if v.path_prefix == null },
    { for k, v in local.edge_lb_services : k => v.own_host if v.own_host != null },
  )
}

resource "google_certificate_manager_dns_authorization" "edge" {
  for_each = local.edge_lb_hosts

  project    = var.project_id
  name       = "edge-${each.key}-dnsauth"
  domain     = each.value
  depends_on = [google_project_service.certificatemanager]
}

resource "google_certificate_manager_certificate" "edge" {
  for_each = local.edge_lb_hosts

  project = var.project_id
  name    = "edge-${each.key}-cert"
  managed {
    domains            = [each.value]
    dns_authorizations = [google_certificate_manager_dns_authorization.edge[each.key].id]
  }
}

resource "google_certificate_manager_certificate_map" "edge" {
  project    = var.project_id
  name       = "edge-certmap"
  depends_on = [google_project_service.certificatemanager]
}

resource "google_certificate_manager_certificate_map_entry" "edge" {
  for_each = local.edge_lb_hosts

  project      = var.project_id
  name         = "edge-${each.key}-entry"
  map          = google_certificate_manager_certificate_map.edge.name
  hostname     = each.value
  certificates = [google_certificate_manager_certificate.edge[each.key].id]
}

module "edge_lb" {
  source = "../../modules/edge-lb"

  project_id      = var.project_id
  lb_services     = local.edge_lb_services
  certificate_map = "//certificatemanager.googleapis.com/${google_certificate_manager_certificate_map.edge.id}"
  armor_preview   = true

  depends_on = [google_certificate_manager_certificate_map_entry.edge]
}

output "lb_ip" {
  description = "IP global do LB (A do `api.enlite.health` no flip, T316; o A de `bff.enlite.health` aponta para o mesmo IP)"
  value       = module.edge_lb.ip_address
}

output "dns_authorization_record" {
  description = "CNAME de validação do certificado, por host (ato do Gabriel no Cloudflare, P-3)"
  value = {
    for k, v in google_certificate_manager_dns_authorization.edge : k => {
      name = v.dns_resource_record[0].name
      type = v.dns_resource_record[0].type
      data = v.dns_resource_record[0].data
    }
  }
}
