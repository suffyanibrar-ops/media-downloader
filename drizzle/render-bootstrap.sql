-- Idempotent initial schema for Render's managed PostgreSQL.
-- Safe to execute on every container start: no DROP or destructive ALTER.
CREATE TABLE IF NOT EXISTS media_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  access_token_hash text NOT NULL,
  client_hash text NOT NULL,
  source_url text NOT NULL,
  normalized_url text NOT NULL,
  platform text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  stage text,
  media jsonb,
  selected_format jsonb,
  progress jsonb,
  error_code text,
  error_message text,
  error_detail text,
  file_name text,
  stored_path text,
  file_size integer,
  mime_type text,
  output_info jsonb,
  attempts integer NOT NULL DEFAULT 0,
  worker_id text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz,
  cancelled_at timestamptz,
  cleaned_at timestamptz
);
CREATE TABLE IF NOT EXISTS platform_health_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform text NOT NULL,
  operation text NOT NULL,
  outcome text NOT NULL,
  error_code text,
  duration_ms integer,
  queue_delay_ms integer,
  extractor_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_jobs_status_idx ON media_jobs (status);
CREATE INDEX IF NOT EXISTS media_jobs_client_created_idx ON media_jobs (client_hash, created_at);
CREATE INDEX IF NOT EXISTS media_jobs_expires_idx ON media_jobs (expires_at);
CREATE INDEX IF NOT EXISTS media_jobs_created_idx ON media_jobs (created_at);
CREATE INDEX IF NOT EXISTS platform_health_created_idx ON platform_health_events (created_at);
CREATE INDEX IF NOT EXISTS platform_health_lookup_idx ON platform_health_events (platform, operation, outcome);
