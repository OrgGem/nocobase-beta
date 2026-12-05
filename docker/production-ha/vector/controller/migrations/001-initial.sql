CREATE TABLE IF NOT EXISTS vector_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  timestamp TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  container TEXT NOT NULL,
  service TEXT NOT NULL,
  level TEXT NOT NULL,
  stream TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS vector_logs_time ON vector_logs(timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS vector_logs_received ON vector_logs(received_at);
CREATE INDEX IF NOT EXISTS vector_logs_service_time ON vector_logs(service, timestamp DESC);
CREATE INDEX IF NOT EXISTS vector_logs_level_time ON vector_logs(level, timestamp DESC);

CREATE TABLE IF NOT EXISTS vector_control_audit (
  request_id UUID PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS vector_control_audit_time ON vector_control_audit(created_at DESC);
