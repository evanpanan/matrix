CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
    timezone text NOT NULL DEFAULT 'Asia/Shanghai',
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_cf_key ON users (lower(email));

CREATE TABLE llm_configs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scenario text NOT NULL CHECK (scenario IN ('copy','vision','review')),
    base_url text NOT NULL CHECK (length(base_url) BETWEEN 9 AND 512),
    model text NOT NULL CHECK (length(model) BETWEEN 1 AND 120),
    api_key_ciphertext text NOT NULL CHECK (length(api_key_ciphertext) > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id,scenario)
);

CREATE FUNCTION valid_text_list(items text[], max_chars int, distinct_items boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path TO pg_catalog AS $$
  SELECT
    COALESCE(array_ndims(items), 1) = 1
    AND COALESCE(bool_and(value IS NOT NULL AND length(btrim(value)) BETWEEN 1 AND max_chars), true)
    AND (NOT distinct_items OR count(*) = count(DISTINCT lower(btrim(value))))
  FROM unnest(items) AS e(value);
$$;

CREATE TABLE social_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform text NOT NULL CHECK (platform IN ('wechat_mp','wechat_channels','douyin','xiaohongshu','x','youtube','reddit')),
    display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 80),
    handle text NOT NULL CHECK (length(btrim(handle)) BETWEEN 1 AND 100),
    keywords text[] NOT NULL DEFAULT '{}',
    audience text NOT NULL DEFAULT '',
    persona_prompt text NOT NULL DEFAULT '',
    benchmark_accounts text[] NOT NULL DEFAULT '{}',
    auth_status text NOT NULL DEFAULT 'unconnected' CHECK (auth_status IN ('unconnected','connected','expired')),
    platform_account_id text,
    last_auth_check_at timestamptz,
    auth_expires_at timestamptz,
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id,id),
    CHECK (cardinality(keywords) BETWEEN 3 AND 5),
    CHECK (valid_text_list(keywords,40,true)),
    CHECK (cardinality(benchmark_accounts) <= 20),
    CHECK (length(audience) <= 300 AND length(persona_prompt) <= 4000),
    CHECK (valid_text_list(benchmark_accounts,120,false))
);
CREATE UNIQUE INDEX social_accounts_active_handle_key ON social_accounts(user_id,platform,lower(handle)) WHERE archived_at IS NULL;
CREATE INDEX social_accounts_active_user_idx ON social_accounts(user_id,created_at DESC) WHERE archived_at IS NULL;
CREATE INDEX social_accounts_expiry_idx ON social_accounts(auth_expires_at) WHERE archived_at IS NULL AND auth_status='connected';

-- Provider secrets and browser profiles remain outside the business DB. Keep only opaque references.
CREATE TABLE social_authorizations (
    user_id uuid NOT NULL,
    social_account_id uuid NOT NULL,
    method text NOT NULL CHECK (method IN ('oauth','api_key','browser_profile')),
    secret_ref text NOT NULL CHECK (length(secret_ref) BETWEEN 1 AND 512),
    scopes text[] NOT NULL DEFAULT '{}',
    expires_at timestamptz,
    last_verified_at timestamptz,
    revoked_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id,social_account_id),
    FOREIGN KEY (user_id,social_account_id) REFERENCES social_accounts(user_id,id) ON DELETE CASCADE
);

CREATE TABLE viral_topics (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_platform text NOT NULL CHECK (length(source_platform) BETWEEN 1 AND 64),
    source_key text NOT NULL CHECK (length(source_key) BETWEEN 1 AND 512),
    source_url text NOT NULL CHECK (length(source_url) BETWEEN 1 AND 2048),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 600),
    cover_url text,
    source_author text,
    published_at timestamptz,
    captured_at timestamptz NOT NULL DEFAULT now(),
    views bigint CHECK (views >= 0),
    likes bigint CHECK (likes >= 0),
    comments bigint CHECK (comments >= 0),
    shares bigint CHECK (shares >= 0),
    viral_score numeric(7,3) CHECK (viral_score BETWEEN 0 AND 100),
    score_version text,
    matched_keywords text[] NOT NULL DEFAULT '{}',
    source_metadata jsonb NOT NULL DEFAULT '{}',
    CHECK (jsonb_typeof(source_metadata)='object'),
    CHECK ((viral_score IS NULL) = (score_version IS NULL)),
    UNIQUE (user_id,id),
    UNIQUE (user_id,source_platform,source_key)
);
CREATE INDEX viral_topics_rank_idx ON viral_topics(user_id,viral_score DESC NULLS LAST,captured_at DESC);
CREATE INDEX viral_topics_keywords_idx ON viral_topics USING gin(matched_keywords);

CREATE TABLE content_drafts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    social_account_id uuid NOT NULL,
    viral_topic_id uuid,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 600),
    media_type text NOT NULL CHECK (media_type IN ('text','image_set','video')),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','generating','needs_review','approved','rejected','failed','archived')),
    current_revision integer CHECK (current_revision > 0),
    persona_snapshot jsonb NOT NULL DEFAULT '{}',
    generation_meta jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id,social_account_id) REFERENCES social_accounts(user_id,id),
    FOREIGN KEY (user_id,viral_topic_id) REFERENCES viral_topics(user_id,id),
    UNIQUE (user_id,id),
    UNIQUE (user_id,id,social_account_id),
    CHECK (jsonb_typeof(persona_snapshot)='object'),
    CHECK (jsonb_typeof(generation_meta)='object')
);
CREATE INDEX content_drafts_recent_idx ON content_drafts(user_id,updated_at DESC);
CREATE INDEX content_drafts_review_idx ON content_drafts(user_id,status,updated_at DESC);

CREATE TABLE content_revisions (
    user_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 600),
    body text NOT NULL DEFAULT '',
    video_script text,
    platform_payload jsonb NOT NULL DEFAULT '{}',
    origin text NOT NULL CHECK (origin IN ('ai','human','human_ai')),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id,draft_id) REFERENCES content_drafts(user_id,id) ON DELETE CASCADE,
    PRIMARY KEY (user_id,draft_id,revision),
    CHECK (jsonb_typeof(platform_payload)='object')
);
ALTER TABLE content_drafts ADD CONSTRAINT content_drafts_revision_fk
    FOREIGN KEY (user_id,id,current_revision)
    REFERENCES content_revisions(user_id,draft_id,revision) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE media_assets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    revision integer NOT NULL,
    kind text NOT NULL CHECK (kind IN ('image','video','audio','subtitle','cover')),
    object_key text NOT NULL CHECK (length(object_key) BETWEEN 1 AND 1024),
    mime_type text NOT NULL,
    sha256 text CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
    width integer CHECK (width > 0),
    height integer CHECK (height > 0),
    duration_ms bigint CHECK (duration_ms > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id,draft_id,revision) REFERENCES content_revisions(user_id,draft_id,revision) ON DELETE CASCADE,
    UNIQUE (user_id,draft_id,revision,kind,position)
);

-- A publish intent can cite only an affirmative human approval for its exact revision.
CREATE TABLE draft_approvals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    revision integer NOT NULL,
    approved_by uuid NOT NULL REFERENCES users(id),
    note text,
    approved_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    FOREIGN KEY (user_id,draft_id,revision) REFERENCES content_revisions(user_id,draft_id,revision),
    UNIQUE (user_id,draft_id,revision,id),
    CHECK (approved_by=user_id)
);
CREATE INDEX draft_approvals_active_idx ON draft_approvals(user_id,draft_id,revision) WHERE revoked_at IS NULL;

CREATE TABLE publish_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    draft_id uuid NOT NULL,
    revision integer NOT NULL,
    approval_id uuid NOT NULL,
    social_account_id uuid NOT NULL,
    method text NOT NULL CHECK (method IN ('official_api','authorized_browser','manual_handoff')),
    status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','queued','running','succeeded','failed','cancelled','needs_reconciliation')),
    scheduled_at timestamptz NOT NULL DEFAULT now(),
    available_at timestamptz NOT NULL DEFAULT now(),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    claim_token uuid,
    claimed_at timestamptz,
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
    external_post_id text,
    external_post_url text,
    published_at timestamptz,
    last_error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id,draft_id,social_account_id) REFERENCES content_drafts(user_id,id,social_account_id),
    FOREIGN KEY (user_id,draft_id,revision,approval_id) REFERENCES draft_approvals(user_id,draft_id,revision,id),
    UNIQUE (user_id,id),
    UNIQUE (user_id,idempotency_key),
    CHECK (status <> 'succeeded' OR (external_post_id IS NOT NULL AND published_at IS NOT NULL))
);
CREATE UNIQUE INDEX publish_tasks_external_key ON publish_tasks(user_id,social_account_id,external_post_id) WHERE external_post_id IS NOT NULL;
CREATE INDEX publish_tasks_due_idx ON publish_tasks(available_at,scheduled_at,id) WHERE status IN ('queued','scheduled');
CREATE INDEX publish_tasks_calendar_idx ON publish_tasks(user_id,scheduled_at);
CREATE INDEX publish_tasks_revision_idx ON publish_tasks(user_id,draft_id,revision);

CREATE TABLE publish_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    task_id uuid NOT NULL,
    attempt_no smallint NOT NULL CHECK (attempt_no > 0),
    state text NOT NULL CHECK (state IN ('started','succeeded','failed_safe','unknown_outcome','manual_action')),
    provider_request_id text,
    sanitized_error_code text,
    sanitized_evidence_ref text,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    FOREIGN KEY (user_id,task_id) REFERENCES publish_tasks(user_id,id) ON DELETE CASCADE,
    UNIQUE (user_id,task_id,attempt_no)
);

CREATE TABLE post_metrics (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    publish_task_id uuid NOT NULL,
    window_hours smallint NOT NULL CHECK (window_hours IN (24,72)),
    capture_status text NOT NULL DEFAULT 'ok' CHECK (capture_status IN ('ok','partial','unavailable')),
    captured_at timestamptz NOT NULL DEFAULT now(),
    impressions bigint CHECK (impressions >= 0),
    views bigint CHECK (views >= 0),
    likes bigint CHECK (likes >= 0),
    saves bigint CHECK (saves >= 0),
    comments bigint CHECK (comments >= 0),
    shares bigint CHECK (shares >= 0),
    followers_gained bigint CHECK (followers_gained >= 0),
    completion_rate numeric(6,5) CHECK (completion_rate BETWEEN 0 AND 1),
    provider_meta jsonb NOT NULL DEFAULT '{}',
    FOREIGN KEY (user_id,publish_task_id) REFERENCES publish_tasks(user_id,id) ON DELETE CASCADE,
    UNIQUE (user_id,publish_task_id,window_hours),
    CHECK (jsonb_typeof(provider_meta)='object')
);
CREATE INDEX post_metrics_time_idx ON post_metrics(user_id,captured_at DESC);

CREATE TABLE ai_reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    social_account_id uuid,
    range_start timestamptz NOT NULL,
    range_end timestamptz NOT NULL CHECK (range_end > range_start),
    model text NOT NULL,
    prompt_version text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','succeeded','failed')),
    dataset_summary jsonb NOT NULL DEFAULT '{}',
    insights jsonb NOT NULL DEFAULT '{}',
    suggested_keywords text[] NOT NULL DEFAULT '{}',
    applied_at timestamptz,
    applied_by uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id,social_account_id) REFERENCES social_accounts(user_id,id),
    CHECK (jsonb_typeof(dataset_summary)='object' AND jsonb_typeof(insights)='object'),
    CHECK ((applied_at IS NULL)=(applied_by IS NULL)),
    CHECK (applied_by IS NULL OR (applied_by=user_id AND social_account_id IS NOT NULL))
);
CREATE INDEX ai_reviews_range_idx ON ai_reviews(user_id,range_end DESC);

-- Future queue delivery: commit mutations and their events before asking a broker to deliver work.
CREATE TABLE outbox_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    aggregate_kind text NOT NULL CHECK (aggregate_kind IN ('draft','publish_task','metrics','review')),
    aggregate_id uuid NOT NULL,
    event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 100),
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
    payload jsonb NOT NULL DEFAULT '{}',
    available_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz,
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id,idempotency_key),
    CHECK (jsonb_typeof(payload)='object')
);
CREATE INDEX outbox_due_idx ON outbox_events(available_at,id) WHERE dispatched_at IS NULL;
