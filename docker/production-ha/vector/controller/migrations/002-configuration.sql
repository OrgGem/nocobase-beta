CREATE TABLE IF NOT EXISTS vector_config_revisions (
  request_id UUID PRIMARY KEY,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL,
  base_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  yaml TEXT NOT NULL,
  previous_yaml TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS vector_config_revisions_time ON vector_config_revisions(created_at DESC);
