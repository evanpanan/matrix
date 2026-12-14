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
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=10) AS apply_10 \gset
\if :apply_10
\ir migrations/010_radar.sql
INSERT INTO schema_migrations(version) VALUES (10);
\endif
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=12) AS apply_12 \gset
\if :apply_12
\ir migrations/012_publish.sql
INSERT INTO schema_migrations(version) VALUES (12);
\endif
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=13) AS apply_13 \gset
\if :apply_13
\ir migrations/013_analytics.sql
INSERT INTO schema_migrations(version) VALUES (13);
\endif
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=14) AS apply_14 \gset
\if :apply_14
\ir migrations/014_oauth.sql
INSERT INTO schema_migrations(version) VALUES (14);
\endif
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=15) AS apply_15 \gset
\if :apply_15
\ir migrations/015_studio_queue.sql
INSERT INTO schema_migrations(version) VALUES (15);
\endif
SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version=16) AS apply_16 \gset
\if :apply_16
\ir migrations/016_oauth_refresh.sql
INSERT INTO schema_migrations(version) VALUES (16);
\endif
COMMIT;
