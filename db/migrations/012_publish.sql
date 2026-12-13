-- Keep the reference opaque; only a context-bound encrypted envelope is persisted.
ALTER TABLE social_authorizations
  ADD COLUMN access_token_ciphertext text,
  ADD COLUMN verified_identity text,
  ADD COLUMN subreddit text CHECK (subreddit ~ '^[A-Za-z0-9_]{2,21}$');
ALTER TABLE publish_tasks
  ADD COLUMN official_confirmed_at timestamptz,
  ADD COLUMN target_snapshot jsonb CHECK (jsonb_typeof(target_snapshot)='object'),
  ADD COLUMN immediate boolean NOT NULL DEFAULT false;
-- A second click with a new request key must not post the same revision twice.
CREATE UNIQUE INDEX publish_one_intent_per_revision
  ON publish_tasks(user_id,draft_id,revision)
  WHERE status IN ('scheduled','queued','running','needs_reconciliation','succeeded');
CREATE INDEX publish_expired_claims ON publish_tasks(user_id,claimed_at) WHERE status='running';
