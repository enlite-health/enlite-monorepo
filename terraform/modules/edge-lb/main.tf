# F3 da spec borda-e-seguranca-operacao: LB HTTPS global + serverless NEG por serviço + Cloud Armor Standard + TLS >= 1.2.
# Cria a borda EM PARALELO ao acesso atual (run.app e domínios): nenhum Cloud Run é tocado aqui, o DNS e o `ingress`
# dos serviços ficam em PRs/atos seguintes (spec F3 T313..T320).
# Por que não há timeout no backend_service: com serverless NEG o timeout é fixo e não configurável (doc oficial D-5).
# Guard: scripts/guard-borda.sh reprova proxy sem ssl_policy e backend sem security_policy.

locals {
  # Serviço com path_prefix não é dono do host: entra como path_rule no matcher do serviço dono (own_host, se houver, ganha host_rule à parte).
  host_services = { for k, v in var.lb_services : k => v if v.path_prefix == null }
  hosts         = { for k, v in local.host_services : k => v.host }
  prefixed_by_host = {
    for k, v in local.host_services : k => { for pk, pv in var.lb_services : pk => pv if pv.path_prefix != null && pv.host == v.host }
  }
  own_hosts = { for k, v in var.lb_services : k => v.own_host if v.own_host != null }
}

resource "google_compute_global_address" "this" {
  project = var.project_id
  name    = "${var.name}-lb-ip"
}

# D922: perfil MODERN, mínimo TLS 1.2 (RESTRICTED recusado: risco para Twilio/Periskope/Talentum/ktor não medido).
resource "google_compute_ssl_policy" "this" {
  project         = var.project_id
  name            = "${var.name}-modern-tls12"
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_compute_region_network_endpoint_group" "this" {
  for_each = var.lb_services

  project               = var.project_id
  name                  = "${var.name}-${each.key}-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = each.value.cloud_run_service
  }
}

# Cloud Armor Standard, 1 política por backend (DF-5). Tudo em preview até a PR de enforce (T321).
resource "google_compute_security_policy" "this" {
  for_each = var.lb_services

  project     = var.project_id
  name        = "${var.name}-${each.key}-armor"
  description = "BSO F3: WAF + rate limit de login/OTP; preview=${var.armor_preview}"

  dynamic "rule" {
    for_each = {
      1000 = "sqli-v33-stable"
      1100 = "xss-v33-stable"
    }
    content {
      priority    = tonumber(rule.key)
      action      = "deny(403)"
      preview     = var.armor_preview
      description = "WAF ${rule.value} (sensibilidade 1)"
      match {
        expr {
          expression = "evaluatePreconfiguredWaf('${rule.value}', {'sensitivity': 1})"
        }
      }
    }
  }

  rule {
    priority    = 1200
    action      = "deny(403)"
    preview     = var.armor_preview
    description = "WAF lfi + rce (sensibilidade 1)"
    match {
      expr {
        expression = "evaluatePreconfiguredWaf('lfi-v33-stable', {'sensitivity': 1}) || evaluatePreconfiguredWaf('rce-v33-stable', {'sensitivity': 1})"
      }
    }
  }

  dynamic "rule" {
    for_each = each.value.auth_paths_regex == null ? [] : [each.value.auth_paths_regex]
    content {
      priority    = 1300
      action      = "rate_based_ban"
      preview     = var.armor_preview
      description = "login/OTP: ban por IP (evidencias/rotas-auth.md)"
      match {
        expr {
          expression = "request.path.matches('${rule.value}')"
        }
      }
      rate_limit_options {
        conform_action = "allow"
        exceed_action  = "deny(429)"
        enforce_on_key = "IP"
        rate_limit_threshold {
          count        = var.auth_rate_limit.count
          interval_sec = var.auth_rate_limit.interval_sec
        }
        ban_threshold {
          count        = var.auth_rate_limit.ban_count
          interval_sec = var.auth_rate_limit.ban_interval_sec
        }
        ban_duration_sec = var.auth_rate_limit.ban_duration_sec
      }
    }
  }

  rule {
    priority    = 2147483647
    action      = "allow"
    description = "default allow"
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
  }
}

resource "google_compute_backend_service" "this" {
  for_each = var.lb_services

  project               = var.project_id
  name                  = "${var.name}-${each.key}-be"
  protocol              = "HTTPS"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  security_policy       = google_compute_security_policy.this[each.key].id

  backend {
    group = google_compute_region_network_endpoint_group.this[each.key].id
  }

  log_config {
    enable      = true
    sample_rate = 1.0
  }
}

resource "google_compute_url_map" "https" {
  project = var.project_id
  name    = "${var.name}-https"

  # Host desconhecido nunca chega a um backend: redireciona para o primeiro host declarado.
  default_url_redirect {
    host_redirect  = values(local.hosts)[0]
    strip_query    = true
    https_redirect = true
  }

  dynamic "host_rule" {
    for_each = local.hosts
    content {
      hosts        = [host_rule.value]
      path_matcher = host_rule.key
    }
  }

  dynamic "path_matcher" {
    for_each = local.host_services
    content {
      name            = path_matcher.key
      default_service = google_compute_backend_service.this[path_matcher.key].id

      # O prefixo é tirado antes de chegar ao Cloud Run: o serviço vê `/health`, não `/bff/health`.
      dynamic "path_rule" {
        for_each = local.prefixed_by_host[path_matcher.key]
        content {
          paths = [path_rule.value.path_prefix, "${path_rule.value.path_prefix}/*"]
          route_action {
            url_rewrite {
              path_prefix_rewrite = "/"
            }
            weighted_backend_services {
              backend_service = google_compute_backend_service.this[path_rule.key].id
              weight          = 100
            }
          }
        }
      }
    }
  }

  # own_host: host próprio de um serviço com prefixo; tudo vai ao backend dele, sem rewrite (fora de local.hosts para não mexer no redirect padrão).
  dynamic "host_rule" {
    for_each = local.own_hosts
    content {
      hosts        = [host_rule.value]
      path_matcher = "${host_rule.key}-own"
    }
  }

  dynamic "path_matcher" {
    for_each = local.own_hosts
    content {
      name            = "${path_matcher.key}-own"
      default_service = google_compute_backend_service.this[path_matcher.key].id
    }
  }
}

resource "google_compute_url_map" "http_redirect" {
  project = var.project_id
  name    = "${var.name}-http-redirect"

  default_url_redirect {
    https_redirect         = true
    redirect_response_code = "MOVED_PERMANENTLY_DEFAULT"
    strip_query            = false
  }
}

resource "google_compute_target_https_proxy" "this" {
  project          = var.project_id
  name             = "${var.name}-https-proxy"
  url_map          = google_compute_url_map.https.id
  ssl_policy       = google_compute_ssl_policy.this.id
  certificate_map  = var.certificate_map
  ssl_certificates = length(var.ssl_certificates) == 0 ? null : var.ssl_certificates

  lifecycle {
    precondition {
      condition     = (var.certificate_map == null) != (length(var.ssl_certificates) == 0)
      error_message = "Informe certificate_map OU ssl_certificates (exatamente um)."
    }
  }
}

resource "google_compute_target_http_proxy" "redirect" {
  project = var.project_id
  name    = "${var.name}-http-proxy"
  url_map = google_compute_url_map.http_redirect.id
}

resource "google_compute_global_forwarding_rule" "https" {
  project               = var.project_id
  name                  = "${var.name}-https-fr"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_protocol           = "TCP"
  port_range            = "443"
  ip_address            = google_compute_global_address.this.id
  target                = google_compute_target_https_proxy.this.id
}

resource "google_compute_global_forwarding_rule" "http" {
  project               = var.project_id
  name                  = "${var.name}-http-fr"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_protocol           = "TCP"
  port_range            = "80"
  ip_address            = google_compute_global_address.this.id
  target                = google_compute_target_http_proxy.redirect.id
}
