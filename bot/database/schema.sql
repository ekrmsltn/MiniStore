CREATE TABLE IF NOT EXISTS ministore_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ministore_users (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'user:%'),
  telegram_id BIGINT NOT NULL UNIQUE CHECK (telegram_id > 0),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS ministore_folders (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'folder:%'),
  parent_id TEXT REFERENCES ministore_folders(entity_id) DEFERRABLE INITIALLY DEFERRED,
  is_deleted BOOLEAN NOT NULL,
  deleted_at TIMESTAMPTZ,
  deletion_batch_id TEXT,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ministore_folders_parent_idx ON ministore_folders(parent_id);

CREATE TABLE IF NOT EXISTS ministore_resources (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'resource:%'),
  folder_id TEXT REFERENCES ministore_folders(entity_id) DEFERRABLE INITIALLY DEFERRED,
  storage_file_id TEXT NOT NULL,
  is_deleted BOOLEAN NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ministore_resources_folder_idx ON ministore_resources(folder_id);
CREATE INDEX IF NOT EXISTS ministore_resources_storage_file_idx ON ministore_resources(storage_file_id);

CREATE TABLE IF NOT EXISTS ministore_resource_versions (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'resource_version:%'),
  resource_id TEXT NOT NULL REFERENCES ministore_resources(entity_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  version INTEGER NOT NULL CHECK (version > 0),
  storage_file_id TEXT NOT NULL,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (resource_id, version)
);
CREATE INDEX IF NOT EXISTS ministore_resource_versions_storage_file_idx
  ON ministore_resource_versions(storage_file_id);

CREATE TABLE IF NOT EXISTS ministore_audits (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'audit:%'),
  actor_id BIGINT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ministore_audits_occurred_at_idx
  ON ministore_audits(occurred_at DESC);
CREATE INDEX IF NOT EXISTS ministore_audits_target_idx ON ministore_audits(target_id);

CREATE TABLE IF NOT EXISTS ministore_assistant_usage (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'assistant_usage:%'),
  telegram_id BIGINT NOT NULL UNIQUE CHECK (telegram_id > 0),
  window_started_at TIMESTAMPTZ,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS ministore_legacy_sessions (
  entity_id TEXT PRIMARY KEY CHECK (entity_id LIKE 'session:%'),
  telegram_id BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked BOOLEAN NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

INSERT INTO ministore_schema_migrations (version)
VALUES (1)
ON CONFLICT (version) DO NOTHING;
