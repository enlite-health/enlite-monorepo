# F2 (T211): os 2 tópicos Pub/Sub vivos que não estavam no HCL (events.tf tem 4 de 6). Sem labels e sem retenção: é o
# que o vivo tem (`gcloud pubsub topics describe`, 08/12/2026). Subscriptions fora do escopo (evidencias/f2-pubsub.md).
resource "google_pubsub_topic" "outbox_enqueued" {
  project = var.project_id
  name    = "outbox-enqueued"
}

resource "google_pubsub_topic" "talentum_prescreening_qualified" {
  project = var.project_id
  name    = "talentum-prescreening-qualified"
}

import {
  to = google_pubsub_topic.outbox_enqueued
  id = "projects/${var.project_id}/topics/outbox-enqueued"
}

import {
  to = google_pubsub_topic.talentum_prescreening_qualified
  id = "projects/${var.project_id}/topics/talentum-prescreening-qualified"
}
