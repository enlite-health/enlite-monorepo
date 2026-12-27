# spec 077 FND-5: WIF do GitHub em prd, criado à mão (gcloud) e adotado pelo HCL por import (executa só no apply).
# Um dono só: esta lista gera a attribute_condition do provider E os bindings workloadIdentityUser da github-deploy-sa.
# Repo novo com deploy em prd = 1 linha aqui; a ordem importa (a condição viva é a junção nesta ordem).
locals {
  github_wif_repos = [
    "enlite-health/enlite-monorepo",
    "enlite-health/triage-service",
    "enlite-health/assistants-service",
    "enlite-health/attendance-service",
    "enlite-health/mobile-bff",
    "enlite-health/backoffice-bff",
    "enlite-health/prescreening-service",
    "enlite-health/patient-service",
    "enlite-health/chat-service",
  ]
  # Repos que nasceram no HCL (sem binding à mão para importar): `import` de objeto inexistente derruba o plan.
  github_wif_repos_novos = ["enlite-health/backoffice-bff", "enlite-health/prescreening-service", "enlite-health/patient-service", "enlite-health/chat-service"]
  # Repos SEM a github-deploy-sa: a condicao aceita deles SO o workflow_ref exato (repo => workflow_ref), cada um com a
  # sua SA de minimo. Nunca repetir aqui um repo de github_wif_repos (precondition do e2e_ks_wif em e2e_ks.tf; DT-09).
  # Vem depois das clausulas de deploy: o prefixo da condicao viva nao muda.
  # Cada repo pode ter mais de um workflow aceito; a ordem da lista e a ordem das clausulas na condicao viva
  # (o e2e-ks vem primeiro para o prefixo nao mudar). android-release: publicacao no Play (play_publisher.tf).
  github_wif_workflows = {
    "enlite-health/enlite-app" = [
      "enlite-health/enlite-app/.github/workflows/e2e-ks.yml@refs/heads/main",
      "enlite-health/enlite-app/.github/workflows/android-release.yml@refs/heads/main",
    ]
  }
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github-pool"
  display_name              = "GitHub Pool"
  # D716: trava contra destroy; derrubar o pool/provider quebra o deploy dos repos e o id fica preso ~30 dias.
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-provider"
  display_name                       = "GitHub Provider"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.actor"      = "assertion.actor"
    "attribute.repository" = "assertion.repository"
    # binding por workflow (play-publisher so para o android-release, play_publisher.tf), nao pelo repo inteiro
    "attribute.workflow_ref" = "assertion.workflow_ref"
  }
  attribute_condition = join(" || ", concat(
    [for r in local.github_wif_repos : "(assertion.repository == '${r}' && assertion.ref == 'refs/heads/main')"],
    flatten([for r, ws in local.github_wif_workflows : [for w in ws : "(assertion.repository == '${r}' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref == '${w}' && assertion.event_name in ['push', 'workflow_dispatch'])"]]),
  ))
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
  # D716: trava contra destroy; derrubar o pool/provider quebra o deploy dos repos e o id fica preso ~30 dias.
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_service_account_iam_member" "github_deploy_wif" {
  for_each           = toset(local.github_wif_repos)
  service_account_id = module.sa_github_deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${each.value}"
}

import {
  to = google_iam_workload_identity_pool.github
  id = "projects/enlite-prd/locations/global/workloadIdentityPools/github-pool"
}

import {
  to = google_iam_workload_identity_pool_provider.github
  id = "projects/enlite-prd/locations/global/workloadIdentityPools/github-pool/providers/github-provider"
}

import {
  for_each = toset([for r in local.github_wif_repos : r if !contains(local.github_wif_repos_novos, r)])
  to       = google_service_account_iam_member.github_deploy_wif[each.value]
  id       = "projects/enlite-prd/serviceAccounts/github-deploy-sa@enlite-prd.iam.gserviceaccount.com roles/iam.workloadIdentityUser principalSet://iam.googleapis.com/projects/121472682203/locations/global/workloadIdentityPools/github-pool/attribute.repository/${each.value}"
}
