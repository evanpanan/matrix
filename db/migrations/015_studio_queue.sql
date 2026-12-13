CREATE TABLE studio_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed')),
    result jsonb,
    public_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    claimed_at timestamptz,
    completed_at timestamptz,
    FOREIGN KEY (user_id,draft_id) REFERENCES content_drafts(user_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX studio_jobs_active_draft ON studio_jobs(user_id,draft_id)
  WHERE status IN ('queued','running');
CREATE INDEX studio_jobs_due ON studio_jobs(user_id,created_at,id) WHERE status='queued';
