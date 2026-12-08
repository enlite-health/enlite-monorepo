output "ip_address" {
  value = google_compute_global_address.this.address
}

output "ssl_policy_id" {
  value = google_compute_ssl_policy.this.id
}

output "security_policy_ids" {
  value = { for k, v in google_compute_security_policy.this : k => v.id }
}

output "backend_service_ids" {
  value = { for k, v in google_compute_backend_service.this : k => v.id }
}
