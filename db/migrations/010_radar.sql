-- Public, allowlisted feed definitions. No cookies, bearer tokens or YouTube keys here.
CREATE TABLE radar_sources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
    kind text NOT NULL CHECK (kind IN ('rss','json','youtube')),
    url text NOT NULL CHECK (length(url) BETWEEN 1 AND 2048 AND url LIKE 'https://%'),
    source_platform text NOT NULL CHECK (length(btrim(source_platform)) BETWEEN 1 AND 64),
    enabled boolean NOT NULL DEFAULT true,
    interval_minutes integer NOT NULL DEFAULT 60 CHECK (interval_minutes BETWEEN 15 AND 10080),
    next_fetch_at timestamptz NOT NULL DEFAULT now(),
    last_fetched_at timestamptz,
    last_error text,
    lease_token uuid,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
    UNIQUE (user_id,url)
);
CREATE INDEX radar_sources_due_idx ON radar_sources (next_fetch_at,id) WHERE enabled;
-- One live generation intent for a selected {account, topic, format}. Archived
-- drafts do not block a new attempt, and existing drafts are never overwritten.
CREATE UNIQUE INDEX radar_draft_selection_idx
  ON content_drafts(user_id,viral_topic_id,social_account_id,media_type)
  WHERE viral_topic_id IS NOT NULL AND status <> 'archived'
    AND generation_meta->>'origin' = 'radar';
CREATE INDEX viral_topics_recent_idx ON viral_topics(user_id,published_at DESC,captured_at DESC);
