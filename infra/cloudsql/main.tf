terraform {
  required_version = ">= 1.5.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 5.30, < 8.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.6, < 4.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_project_service" "apis" {
  for_each = toset(["sqladmin.googleapis.com", "secretmanager.googleapis.com", "iam.googleapis.com"])
  project  = var.project_id
  service  = each.value
  disable_on_destroy = false
}

resource "google_sql_database_instance" "medialift" {
  name             = var.sql_instance_name
  project          = var.project_id
  region           = var.region
  database_version = "POSTGRES_16"
  deletion_protection = var.deletion_protection

  settings {
    tier              = var.sql_tier
    availability_type = "ZONAL"
    disk_type         = "PD_SSD"
    disk_size         = 10
    disk_autoresize   = true

    backup_configuration {
      enabled    = true
      start_time = "03:00"
    point_in_time_recovery_enabled = false
    }

    ip_configuration {
      ipv4_enabled = true
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_sql_database" "medialift" {
  name      = var.database_name
  project   = var.project_id
  instance  = google_sql_database_instance.medialift.name
  charset   = "UTF8"
  collation = "C"
}

resource "random_password" "database" {
  length           = 32
  special          = true
  override_special = "!#$%&()*+,-.:;<=>?@[]^_{|}~"
}

resource "google_sql_user" "medialift" {
  name     = var.database_user
  project  = var.project_id
  instance = google_sql_database_instance.medialift.name
  password = random_password.database.result
}

resource "google_secret_manager_secret" "database_url" {
  project   = var.project_id
  secret_id = "DATABASE_URL"

  replication {
    auto {}
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "database_url" {
  secret      = google_secret_manager_secret.database_url.id
  secret_data = "postgresql://${var.database_user}:${urlencode(random_password.database.result)}@/${var.database_name}?host=/cloudsql/${google_sql_database_instance.medialift.connection_name}"
}

resource "random_password" "client_hash_salt" {
  length  = 64
  special = false
}

resource "google_secret_manager_secret" "client_hash_salt" {
  project   = var.project_id
  secret_id = "CLIENT_HASH_SALT"

  replication {
    auto {}
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "client_hash_salt" {
  secret      = google_secret_manager_secret.client_hash_salt.id
  secret_data = random_password.client_hash_salt.result
}

data "google_project" "current" {
  project_id = var.project_id
}

locals {
  default_cloud_run_service_account = "${data.google_project.current.number}-compute@developer.gserviceaccount.com"
  runtime_service_account = var.runtime_service_account == "" ? local.default_cloud_run_service_account : var.runtime_service_account
}

resource "google_project_iam_member" "cloud_sql_client" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${local.runtime_service_account}"
}

resource "google_secret_manager_secret_iam_member" "database_url_accessor" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.database_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.runtime_service_account}"
}

resource "google_secret_manager_secret_iam_member" "salt_accessor" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.client_hash_salt.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.runtime_service_account}"
}
