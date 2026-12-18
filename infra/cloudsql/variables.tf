variable "project_id" {
  type        = string
  description = "Google Cloud project ID"
}

variable "region" {
  type    = string
  default = "europe-west1"
}

variable "sql_instance_name" {
  type    = string
  default = "medialift-db"
}

variable "database_name" {
  type    = string
  default = "medialift"
}

variable "database_user" {
  type    = string
  default = "medialift"
}

variable "sql_tier" {
  type    = string
  default = "db-f1-micro"
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "runtime_service_account" {
  type        = string
  default     = ""
  description = "Optional Cloud Run runtime service account; empty uses default compute service account"
}
