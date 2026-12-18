# MediaLift Cloud SQL Terraform setup

This folder provisions Cloud SQL PostgreSQL 16, the medialift database and user, Secret Manager DATABASE_URL and CLIENT_HASH_SALT, and IAM access for the Cloud Run runtime service account. It does not deploy the app or apply the Drizzle schema.

## Apply

1. Ensure Google Cloud project billing is enabled and Terraform 1.5+ and gcloud are installed.
2. Authenticate: `gcloud auth login` and `gcloud auth application-default login`.
3. From repo root: `cd infra/cloudsql && cp terraform.tfvars.example terraform.tfvars`; edit project_id to your actual project.
4. Run `terraform init`, `terraform plan`, review the plan and costs, then `terraform apply`.
5. Get the SQL connection name: `terraform output -raw cloud_sql_connection_name`. Use it as Cloud Build substitution `_SQL_INSTANCE`; region must match Cloud Run.
6. Run Cloud SQL Auth Proxy locally and apply existing Drizzle schema as documented in `docs/GOOGLE_CLOUD_RUN.md` section 7; then redeploy Cloud Run.

Cloud SQL is a paid resource. Terraform state contains sensitive generated credentials—never commit state or real tfvars. Keep deletion protection enabled.

Never put database passwords or DATABASE_URL in GitHub source files.
