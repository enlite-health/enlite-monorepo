# Spec 134 phase 0: fixed Compute Engine VM that runs the chat engine (REST 6060 behind the load balancer, gRPC 16060 private).
# Cloud Run is out: it delivers traffic to one port per service and chat-service needs gRPC too.
# Applied to stage on 24-25/12/2026 with targeted plans; any new apply is a human act (ebrain specs/134-servico-de-chat/evidencias/fase-0-apply.md, apply-2).

locals {
  chat_registry_host = "southamerica-west1-docker.pkg.dev"
  chat_registry      = "${local.chat_registry_host}/${var.project_id}/chat-engine"
  # Pinned by the upstream digest; the images are copied into our registry before apply-2.
  chat_images = {
    tinode = "${local.chat_registry}/tinode@sha256:b6ef0b270010f925daeb73b1c1fee81566e50e842732b0ad96812022c7638f2e"
    proxy  = "${local.chat_registry}/cloud-sql-proxy@sha256:0b4577061002d9326daa1f59ae0e4dff80f06992951e87074fb16e19e23f28fd"
  }
  chat_iap_range = "35.235.240.0/20"
}

# The rendered configuration holds keys and the database password: Secret Manager, never VM metadata.
module "chat_tinode_conf" {
  source                = "../../modules/secret"
  project_id            = var.project_id
  secret_id             = "chat-tinode-conf"
  replication_locations = ["southamerica-west1"]
}

resource "google_secret_manager_secret_version" "chat_tinode_conf" {
  secret = module.chat_tinode_conf.id
  secret_data = templatefile("${path.module}/chat_tinode.conf.tftpl", {
    api_key_salt        = random_bytes.chat_api_key_salt.base64
    auth_token_key      = random_bytes.chat_auth_token_key.base64
    uid_key             = random_bytes.chat_uid_encryption_key.base64
    db_password         = random_password.chat_engine_db.result
    sql_connection_name = module.sql_enlite_chat_db.connection_name
    # The engine takes the credential only inside the URL; user as in the service deploy (ENGINE_AUTH_USER).
    engine_auth_url = "${replace(module.cloud_run_chat_service.uri, "https://", "https://engine:${random_password.chat_engine_auth.result}@")}/internal/engine-auth"
  })
}

resource "google_secret_manager_secret_iam_member" "chat_tinode_conf" {
  project   = var.project_id
  secret_id = module.chat_tinode_conf.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_chat_engine.member
}

resource "google_artifact_registry_repository_iam_member" "chat_engine_pull" {
  project    = var.project_id
  location   = "southamerica-west1"
  repository = "chat-engine"
  role       = "roles/artifactregistry.reader"
  member     = module.sa_chat_engine.member
  depends_on = [module.ar_chat]
}

# SSH and the gRPC tunnel go through IAP; the API was not enabled in stg.
resource "google_project_service" "chat_iap" {
  project            = var.project_id
  service            = "iap.googleapis.com"
  disable_on_destroy = false
}

resource "google_compute_instance" "chat_engine" {
  project                   = var.project_id
  name                      = "chat-engine"
  zone                      = google_compute_instance_group.chat_engine.zone
  machine_type              = "e2-small"
  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "cos-cloud/cos-stable"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.egress.id
    # Ephemeral external IP for outbound only (registry, Cloud SQL, Secret Manager): the subnet has no Cloud NAT.
    # Inbound is closed except for the rules below.
    access_config {}
  }

  service_account {
    email  = module.sa_chat_engine.email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot = true
  }

  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
    startup-script = templatefile("${path.module}/chat_vm_startup.sh.tftpl", {
      project_id          = var.project_id
      registry_host       = local.chat_registry_host
      images              = local.chat_images
      sql_connection_name = module.sql_enlite_chat_db.connection_name
    })
  }

  # The startup script reads all of these on first boot.
  depends_on = [
    google_secret_manager_secret_version.chat,
    google_secret_manager_secret_version.chat_tinode_conf,
    google_secret_manager_secret_iam_member.chat_engine_accessor,
    google_secret_manager_secret_iam_member.chat_tinode_conf,
    google_artifact_registry_repository_iam_member.chat_engine_pull,
    google_project_iam_member.chat_engine_sql,
    google_sql_user.chat_engine,
    google_sql_database.chat_engine_login,
  ]
}

resource "google_compute_instance_group_membership" "chat_engine" {
  project        = var.project_id
  zone           = google_compute_instance_group.chat_engine.zone
  instance_group = google_compute_instance_group.chat_engine.name
  instance       = google_compute_instance.chat_engine.self_link
}

# enlite-vpc is a custom network: everything not allowed here is denied inbound.
resource "google_compute_firewall" "chat_engine_lb" {
  project       = var.project_id
  name          = "chat-engine-lb"
  network       = google_compute_network.egress.id
  source_ranges = ["130.211.0.0/22", "35.191.0.0/16"] # Google load balancer and health checks

  target_service_accounts = [module.sa_chat_engine.email]

  allow {
    protocol = "tcp"
    ports    = ["6060"]
  }
}

resource "google_compute_firewall" "chat_engine_ssh" {
  project       = var.project_id
  name          = "chat-engine-ssh"
  network       = google_compute_network.egress.id
  source_ranges = [local.chat_iap_range]

  target_service_accounts = [module.sa_chat_engine.email]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

# gRPC: the IAP tunnel and callers inside the private subnet (chat-service). Never the internet.
resource "google_compute_firewall" "chat_engine_grpc" {
  project       = var.project_id
  name          = "chat-engine-grpc"
  network       = google_compute_network.egress.id
  source_ranges = [local.chat_iap_range, google_compute_subnetwork.egress.ip_cidr_range]

  target_service_accounts = [module.sa_chat_engine.email]

  allow {
    protocol = "tcp"
    ports    = ["16060"]
  }
}

# Ephemeral internal address: it can change if the VM is replaced, so read it again after any replacement.
output "chat_engine_internal_ip" {
  value = google_compute_instance.chat_engine.network_interface[0].network_ip
}
