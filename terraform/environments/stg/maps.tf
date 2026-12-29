# Spec 142, DF-11: Google Maps for the stage (worker address needs a valid place).
# Both keys already exist in enlite-stg, created by hand on 2026-05-11: they are imported, not recreated.
# Restrictions mirror the live keys (read with `gcloud services api-keys describe`), so the import changes nothing.

resource "google_project_service" "apikeys" {
  project            = var.project_id
  service            = "apikeys.googleapis.com"
  disable_on_destroy = false
}

import {
  to = google_apikeys_key.maps_browser
  id = "projects/enlite-stg/locations/global/keys/4ea12596-f370-444f-baa8-d718a96ea122"
}

import {
  to = google_apikeys_key.maps_server
  id = "projects/enlite-stg/locations/global/keys/c105d526-9b0c-4e5f-be48-f34f3d5d2aa3"
}

resource "google_apikeys_key" "maps_browser" {
  project      = var.project_id
  name         = "4ea12596-f370-444f-baa8-d718a96ea122"
  display_name = "Maps Browser stg"

  restrictions {
    browser_key_restrictions {
      allowed_referrers = [
        "http://localhost:5173/*",
        "https://enlite-frontend-vtf37eainq-tl.a.run.app/*",
        "https://qas.enlite.health/*",
      ]
    }
    api_targets {
      service = "maps-backend.googleapis.com"
    }
    api_targets {
      service = "places-backend.googleapis.com"
    }
    api_targets {
      service = "places.googleapis.com"
    }
    api_targets {
      service = "geocoding-backend.googleapis.com"
    }
    api_targets {
      service = "static-maps-backend.googleapis.com"
    }
    api_targets {
      service = "maps-embed-backend.googleapis.com"
    }
  }

  depends_on = [google_project_service.apikeys]
}

resource "google_apikeys_key" "maps_server" {
  project      = var.project_id
  name         = "c105d526-9b0c-4e5f-be48-f34f3d5d2aa3"
  display_name = "Maps Server stg"

  restrictions {
    api_targets {
      service = "geocoding-backend.googleapis.com"
    }
    api_targets {
      service = "places-backend.googleapis.com"
    }
    api_targets {
      service = "places.googleapis.com"
    }
    api_targets {
      service = "directions-backend.googleapis.com"
    }
    api_targets {
      service = "distance-matrix-backend.googleapis.com"
    }
    api_targets {
      service = "timezone-backend.googleapis.com"
    }
  }

  depends_on = [google_project_service.apikeys]
}

# Daily cap per metric used by the code (same metric/limit ids as prd/google_maps_cost_cap.tf; "/" is "%2F").
locals {
  maps_cap_per_day = "1000"

  maps_daily_quota_caps = {
    "places-legacy"       = { service = "places-backend.googleapis.com", metric = "places-backend.googleapis.com%2Fbillable_default" }
    "maps-js"             = { service = "maps-backend.googleapis.com", metric = "maps-backend.googleapis.com%2Fbillable_default" }
    "geocoding"           = { service = "geocoding-backend.googleapis.com", metric = "geocoding-backend.googleapis.com%2Fbillable_default" }
    "places-autocomplete" = { service = "places.googleapis.com", metric = "places.googleapis.com%2FAutocompletePlacesRequest" }
    "places-getplace"     = { service = "places.googleapis.com", metric = "places.googleapis.com%2FGetPlaceRequest" }
  }
}

resource "google_service_usage_consumer_quota_override" "maps_daily_cap" {
  for_each = local.maps_daily_quota_caps

  provider       = google-beta
  project        = var.project_id
  service        = each.value.service
  metric         = each.value.metric
  limit          = "%2Fd%2Fproject"
  override_value = local.maps_cap_per_day
  force          = true
}
