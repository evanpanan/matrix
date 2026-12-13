-- A report slot is claimed before an unattended external model request.
-- Interactive reviews intentionally have no such restriction.
ALTER TABLE ai_reviews ADD COLUMN weekly_period date;
CREATE UNIQUE INDEX ai_reviews_weekly_slot
  ON ai_reviews(user_id,social_account_id,weekly_period) WHERE weekly_period IS NOT NULL;
CREATE INDEX analytics_published_idx
  ON publish_tasks(user_id,published_at DESC,social_account_id)
  WHERE status='succeeded';

-- Leases live separately from real observations: failed calls are never counted
-- as zero traffic, nor do they create/falsify a measurement.
CREATE TABLE metric_polls (
  user_id uuid NOT NULL,
  publish_task_id uuid NOT NULL,
  window_hours smallint NOT NULL CHECK (window_hours IN (24,72)),
  attempts smallint NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 4),
  lease_id uuid NOT NULL DEFAULT gen_random_uuid(),
  next_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  outcome text NOT NULL DEFAULT 'running'
    CHECK (outcome IN ('running','unavailable','captured','manual')),
  PRIMARY KEY(user_id,publish_task_id,window_hours),
  FOREIGN KEY(user_id,publish_task_id) REFERENCES publish_tasks(user_id,id) ON DELETE CASCADE
);
