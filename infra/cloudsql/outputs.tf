output "cloud_sql_connection_name" { value = google_sql_database_instance.medialift.connection_name }
output "database_name" { value = google_sql_database.medialift.name }
output "database_user" { value = google_sql_user.medialift.name }
output "cloud_run_runtime_service_account" { value = local.runtime_service_account }
