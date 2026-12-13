\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(459753090248470112::bigint);
CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=1) AS migration_one \gset
\if :migration_one
\ir migrations/001_initial.sql
INSERT INTO schema_migrations(version) VALUES (1);
\endif
\ir migrations/002_bootstrap.sql
COMMIT;
