# Spec 134 phase 0: public edge of the chat engine. Own load balancer because module `edge-lb` cannot block a path.
# Production: not applied yet; every apply is a human act, with -target per resource (ebrain specs/134-servico-de-chat/fase-11-tarefas.md).

resource "google_compute_global_address" "chat" {
  project = var.project_id
  name    = "chat-edge-ip"
}

# Created empty: the VM joins it through google_compute_instance_group_membership (task T010d).
resource "google_compute_instance_group" "chat_engine" {
  project = var.project_id
  name    = "chat-engine"
  zone    = "southamerica-west1-b"
  network = google_compute_network.egress.id

  named_port {
    name = "http"
    port = 6060
  }
}

resource "google_compute_health_check" "chat_engine" {
  project = var.project_id
  name    = "chat-engine"

  tcp_health_check {
    port = 6060
  }
}

resource "google_compute_security_policy" "chat" {
  project = var.project_id
  name    = "chat-edge"

  # Lower number wins: the path block is evaluated before the throttle, whose conform action ends evaluation.
  rule {
    priority    = 1000
    action      = "deny(403)"
    description = "attachments only through chat-service (spec 9.6 E3)"
    match {
      expr {
        expression = "request.path.startsWith('/v0/file')"
      }
    }
  }

  rule {
    priority    = 2000
    action      = "throttle"
    description = "100 requests per minute per client IP"
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
    rate_limit_options {
      conform_action = "allow"
      exceed_action  = "deny(429)"
      enforce_on_key = "IP"
      rate_limit_threshold {
        count        = 100
        interval_sec = 60
      }
    }
  }

  rule {
    priority    = 2147483647
    action      = "allow"
    description = "default"
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
  }
}

resource "google_compute_backend_service" "chat" {
  project               = var.project_id
  name                  = "chat-engine"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTP"
  port_name             = "http"
  # Also the maximum lifetime of a WebSocket on this load balancer.
  timeout_sec     = 3600
  health_checks   = [google_compute_health_check.chat_engine.id]
  security_policy = google_compute_security_policy.chat.id

  backend {
    group = google_compute_instance_group.chat_engine.self_link
  }
}

resource "google_compute_region_network_endpoint_group" "chat_service" {
  project               = var.project_id
  name                  = "chat-service"
  region                = "southamerica-west1"
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = module.cloud_run_chat_service.name
  }
}

# Serverless backend: no health check, port name or timeout.
resource "google_compute_backend_service" "chat_service" {
  project               = var.project_id
  name                  = "chat-service"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  security_policy       = google_compute_security_policy.chat.id

  backend {
    group = google_compute_region_network_endpoint_group.chat_service.id
  }

  log_config {
    enable      = true
    sample_rate = 1.0
  }
}

# Only the client routes reach chat-service; everything else, including its job and engine routes, stays on the engine.
resource "google_compute_url_map" "chat" {
  project         = var.project_id
  name            = "chat-edge"
  default_service = google_compute_backend_service.chat.id

  host_rule {
    hosts        = ["*"]
    path_matcher = "chat"
  }

  path_matcher {
    name            = "chat"
    default_service = google_compute_backend_service.chat.id

    path_rule {
      paths   = ["/v1/me/*"]
      service = google_compute_backend_service.chat_service.id
    }
  }
}

resource "google_compute_ssl_policy" "chat" {
  project         = var.project_id
  name            = "chat-edge"
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_compute_managed_ssl_certificate" "chat" {
  project = var.project_id
  name    = "chat-edge"

  managed {
    # The DNS A record is created by hand on Cloudflare, without proxy, pointing to google_compute_global_address.chat.
    domains = ["chat.enlite.health"]
  }
}

resource "google_compute_target_https_proxy" "chat" {
  project          = var.project_id
  name             = "chat-edge"
  url_map          = google_compute_url_map.chat.id
  ssl_certificates = [google_compute_managed_ssl_certificate.chat.id]
  ssl_policy       = google_compute_ssl_policy.chat.id
}

resource "google_compute_global_forwarding_rule" "chat" {
  project               = var.project_id
  name                  = "chat-edge"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.chat.id
  port_range            = "443"
  target                = google_compute_target_https_proxy.chat.id
}

output "chat_host" {
  value = google_compute_managed_ssl_certificate.chat.managed[0].domains[0]
}
