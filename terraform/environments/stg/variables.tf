variable "project_id" {
  type        = string
  description = "GCP project ID"
}

variable "region" {
  type        = string
  description = "Default GCP region for regional resources"
}

variable "chat_stage_tester_member" {
  type        = string
  description = "IAM member (user:<email>) allowed to impersonate chat-stage-tester. No default: it is a person's e-mail."
}
