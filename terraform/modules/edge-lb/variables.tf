variable "project_id" {
  type = string
}

variable "name" {
  type        = string
  default     = "edge"
  description = "Prefixo dos recursos do LB (um LB por ambiente)"
}

variable "region" {
  type        = string
  default     = "southamerica-west1"
  description = "Região dos Cloud Run atrás dos serverless NEGs"
}

variable "lb_services" {
  type = map(object({
    host              = string # host público que o url_map roteia para este serviço
    auth_paths_regex  = optional(string)
    path_prefix       = optional(string) # ex. "/bff": o serviço atende host + prefixo (sem DNS/certificado novo, salvo own_host); o host é o de outro serviço
    own_host          = optional(string) # só com path_prefix: host próprio além do prefixo; TODO o host vai ao serviço, sem rewrite
    cloud_run_service = string           # nome do Cloud Run (a chave do mapa é só o rótulo do recurso)
  }))
  description = "Serviços atrás do LB. auth_paths_regex (RE2 sobre request.path) liga a regra rate_based_ban de login/OTP; null = sem a regra."

  validation {
    condition = alltrue([
      for s in values(var.lb_services) : s.path_prefix == null || (
        startswith(s.path_prefix, "/") && !endswith(s.path_prefix, "/") &&
        length([for o in values(var.lb_services) : o if o.path_prefix == null && o.host == s.host]) == 1
      )
    ])
    error_message = "path_prefix começa com / e não termina com /, e o host dele precisa ser de exatamente 1 serviço sem path_prefix."
  }

  # own_host é host DNS puro: minúsculas, dígitos, ponto e hífen (sem esquema, barra, caixa alta nem vazio).
  validation {
    condition     = alltrue([for s in values(var.lb_services) : s.own_host == null || can(regex("^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$", s.own_host))])
    error_message = "own_host deve ser só host (minúsculas, dígitos, ponto e hífen; sem esquema, barra ou vazio)."
  }

  # own_host só em serviço com path_prefix (os sem prefixo já são donos do host) e nunca repete um host já declarado.
  validation {
    condition = alltrue([
      for s in values(var.lb_services) : s.own_host == null || (
        s.path_prefix != null &&
        length([for o in values(var.lb_services) : o if o.host == s.own_host || o.own_host == s.own_host]) == 1
      )
    ])
    error_message = "own_host exige path_prefix e não pode repetir host/own_host de outro serviço."
  }

  # O Cloud Armor recusa grupo de captura em request.path.matches ("Capture Groups"); só o apply em prd acusava.
  validation {
    condition     = alltrue([for s in values(var.lb_services) : s.auth_paths_regex == null || length(regexall("\\([^?]", s.auth_paths_regex)) == 0])
    error_message = "auth_paths_regex não pode ter grupo de captura: use (?:...) — o Cloud Armor recusa ( ... )."
  }
}

variable "certificate_map" {
  type        = string
  default     = null
  description = "ID do Certificate Manager certificate map (prd). Exclusivo com ssl_certificates."
}

variable "ssl_certificates" {
  type        = list(string)
  default     = []
  description = "self_links de google_compute_ssl_certificate (stg, auto-assinado). Exclusivo com certificate_map."
}

variable "armor_preview" {
  type        = bool
  default     = true
  description = "true = regras do Cloud Armor só registram (previewSecurityPolicy) e não bloqueiam. Virar false é PR próprio (F3 T321)."
}

variable "auth_rate_limit" {
  type = object({
    count            = number
    interval_sec     = number
    ban_count        = number
    ban_interval_sec = number
    ban_duration_sec = number
  })
  default = {
    count            = 60
    interval_sec     = 60
    ban_count        = 300
    ban_interval_sec = 600
    ban_duration_sec = 300
  }
  description = "Limiares por IP da regra de login/OTP. Valores iniciais SEM medição (só preview): calibrar com o log de 7 dias antes do enforce."
}
