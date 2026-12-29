# #42a (S42.infra.4): WIF do GitHub em stg. O pool/provider e os 2 bindings já existem vivos (criados à mão); o HCL os ADOTA por `import`
# (executa só no apply do Gabriel) e passa a ser o dono. Ordem: desarmar (prevent_destroy) -> importar (blocos abaixo) -> alinhar
# (o HCL reproduz a attribute_condition VIVA exatamente, medida em 14/12/2026 com `gcloud iam workload-identity-pools providers describe`;
# o `plan` não pode propor mudança nela nem nos mapeamentos). Só então entra o repo novo.
# Diferenças deliberadas contra prd/wif_github.tf: o stg casa o ref de cada repo (enlite-monorepo=stage, triage-service=staging), não
# só `main`; e o provider vivo NÃO mapeia `attribute.workflow_ref` (não acrescentar sem necessidade: seria mudança no provider vivo).
# Repo novo com deploy em stg = 1 linha aqui; a ordem importa (a condição viva é a junção nesta ordem).
locals {
  # Lista (não mapa): o terraform ordena chaves de mapa e a condição viva é a junção NESTA ordem.
  github_wif_repos = [
    { repo = "enlite-health/enlite-monorepo", ref = "refs/heads/stage" },
    { repo = "enlite-health/triage-service", ref = "refs/heads/staging" },
    # patient-service: o deploy-stg.yml do repo roda em push na `main` (mesmo ref do deploy de prd; não há branch `staging` no repo).
    { repo = "enlite-health/patient-service", ref = "refs/heads/main" },
    # chat-service (spec 134): its deploy.yml runs on push to `main`.
    { repo = "enlite-health/chat-service", ref = "refs/heads/main" },
    # spec 142: these four deploy to stg on push to `main`. New entries go last: the live condition is this join order.
    { repo = "enlite-health/prescreening-service", ref = "refs/heads/main" },
    { repo = "enlite-health/attendance-service", ref = "refs/heads/main" },
    { repo = "enlite-health/mobile-bff", ref = "refs/heads/main" },
    { repo = "enlite-health/backoffice-bff", ref = "refs/heads/main" },
  ]
  # Repos que nasceram no HCL (sem binding à mão para importar): `import` de objeto inexistente derruba o plan.
  github_wif_repos_novos = [
    "enlite-health/patient-service", "enlite-health/chat-service", "enlite-health/prescreening-service",
    "enlite-health/attendance-service", "enlite-health/mobile-bff", "enlite-health/backoffice-bff",
  ]
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github-pool"
  display_name              = "GitHub Actions Pool" # vivo
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-provider"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.actor"      = "assertion.actor"
    "attribute.repository" = "assertion.repository"
  }
  attribute_condition = join(" || ", [for e in local.github_wif_repos : "(assertion.repository == '${e.repo}' && assertion.ref == '${e.ref}')"])
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_service_account_iam_member" "github_deploy_wif" {
  for_each           = toset([for e in local.github_wif_repos : e.repo])
  service_account_id = module.sa_github_deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${each.value}"
}

import {
  to = google_iam_workload_identity_pool.github
  id = "projects/enlite-stg/locations/global/workloadIdentityPools/github-pool"
}

import {
  to = google_iam_workload_identity_pool_provider.github
  id = "projects/enlite-stg/locations/global/workloadIdentityPools/github-pool/providers/github-provider"
}

import {
  for_each = toset([for e in local.github_wif_repos : e.repo if !contains(local.github_wif_repos_novos, e.repo)])
  to       = google_service_account_iam_member.github_deploy_wif[each.value]
  id       = "projects/enlite-stg/serviceAccounts/github-deploy-sa@enlite-stg.iam.gserviceaccount.com roles/iam.workloadIdentityUser principalSet://iam.googleapis.com/projects/823776126002/locations/global/workloadIdentityPools/github-pool/attribute.repository/${each.value}"
}
