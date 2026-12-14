# D941: identidade de CI separada da github-deploy-sa. E2E entre repos puxa imagem por commit do Artifact Registry
# a partir de PR (nao so da main), entao NAO pode reusar o github-provider (so refs/heads/main -> github-deploy-sa,
# run.admin). Aqui: provider proprio (github-ci), SA propria (ci-images) e writer SO no repo AR ci-images.
# Um dono so: esta lista gera a attribute_condition do github-ci E os bindings workloadIdentityUser da ci-images.
# Repo novo (MS futuro) com e2e cross-repo = 1 linha aqui (mesmo padrao de github_wif_repos em wif_github.tf).
locals {
  ci_images_repos = [
    "enlite-health/enlite-monorepo",
    "enlite-health/prescreening-service",
    "enlite-health/backoffice-bff",
  ]
}

# Imagem de teste nao acumula custo: tudo com mais de 14 dias sai (ANY cobre tag e untagged).
resource "google_artifact_registry_repository" "ci_images" {
  project       = var.project_id
  repository_id = "ci-images"
  location      = "southamerica-west1"
  format        = "DOCKER"
  description   = "D941: imagens por commit para E2E entre repos; apagadas apos 14 dias"

  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "delete-older-than-14d"
    action = "DELETE"
    condition {
      tag_state  = "ANY"
      older_than = "1209600s" # 14d
    }
  }
}

# Sem project_roles de proposito: nenhuma role em nivel de projeto. O unico acesso e o binding no repo abaixo.
module "sa_ci_images" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "ci-images"
  display_name = "CI images (E2E cross-repo)"
  description  = "D941: so escreve no repo AR ci-images; alcancavel so pelo provider WIF github-ci"
}

resource "google_artifact_registry_repository_iam_member" "ci_images_writer" {
  project    = var.project_id
  location   = google_artifact_registry_repository.ci_images.location
  repository = google_artifact_registry_repository.ci_images.repository_id
  role       = "roles/artifactregistry.writer"
  member     = module.sa_ci_images.member
}

resource "google_iam_workload_identity_pool_provider" "github_ci" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-ci"
  display_name                       = "GitHub CI (PR e push)"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.actor"      = "assertion.actor"
    "attribute.repository" = "assertion.repository"
    # O principalSet e do POOL: attribute.repository/X casaria tambem token do github-provider (main -> deploy).
    # attribute.ci_repo SO existe aqui; o github-provider nao a mapeia, entao nunca casa com o binding da ci-images.
    "attribute.ci_repo" = "'ci-' + assertion.repository"
  }
  attribute_condition = "(${join(" || ", [for r in local.ci_images_repos : "assertion.repository == '${r}'"])}) && assertion.event_name in ['pull_request', 'push']"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
  # D716: mesma trava do github-provider.
  lifecycle {
    prevent_destroy = true
  }
}

# principalSet por attribute.ci_repo (nao attribute.repository): so tokens emitidos pelo github-ci chegam na ci-images.
resource "google_service_account_iam_member" "ci_images_wif" {
  for_each           = toset(local.ci_images_repos)
  service_account_id = module.sa_ci_images.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.ci_repo/ci-${each.value}"
}
