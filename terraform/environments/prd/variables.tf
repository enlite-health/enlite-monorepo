variable "project_id" {
  type        = string
  description = "GCP project ID"
}

variable "region" {
  type        = string
  description = "Default GCP region for regional resources"
}

variable "chat_prd_tester_member" {
  type        = string
  description = "IAM member (user:<email>) allowed to impersonate chat-prd-tester. No default: it is a person's e-mail."
}

variable "chat_probe_conversation_id" {
  type        = string
  description = "Conversation the chat probe writes to (printed by the probe account setup script). Empty means the probe has no conversation yet."
  default     = ""
}

variable "chat_probe_firebase_web_api_key" {
  type        = string
  description = "Public Firebase web API key of the project, used by the chat probe to sign in. Empty means the probe has no conversation yet."
  default     = ""
}
