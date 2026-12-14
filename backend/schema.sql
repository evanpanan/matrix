BEGIN;
CREATE TYPE platform AS ENUM ('wechat','channels','douyin','xiaohongshu','x','youtube','reddit');
CREATE TABLE users(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text UNIQUE NOT NULL, display_name text NOT NULL, password_hash text,
 timezone text NOT NULL DEFAULT 'Asia/Shanghai', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE llm_configs(
 user_id uuid PRIMARY KEY REFERENCES users, base_url text NOT NULL, key_cipher bytea,
 copy_model text NOT NULL, vision_model text NOT NULL, review_model text NOT NULL,
 tts_provider text NOT NULL DEFAULT 'edge-tts', image_url text, image_model text, image_key_cipher bytea,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE social_accounts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users,
 platform platform NOT NULL, name text NOT NULL, handle text NOT NULL, avatar_url text,
 keywords text[] NOT NULL CHECK(cardinality(keywords) BETWEEN 3 AND 5),
 audience text NOT NULL, persona text NOT NULL, benchmarks text[] NOT NULL DEFAULT '{}',
 auth_status text NOT NULL DEFAULT 'unbound' CHECK(auth_status IN ('unbound','active','expired','revoked')),
 expires_at timestamptz, checked_at timestamptz, followers bigint CHECK(followers>=0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 archived_at timestamptz, UNIQUE(user_id,id)
);
CREATE UNIQUE INDEX active_handle ON social_accounts(user_id,platform,lower(handle)) WHERE archived_at IS NULL;
CREATE TABLE account_credentials(
 account_id uuid PRIMARY KEY REFERENCES social_accounts, method text NOT NULL CHECK(method IN ('oauth','api_key','browser')),
 secret_cipher bytea, profile_dir text UNIQUE, scopes text[], updated_at timestamptz DEFAULT now(),
 CHECK(CASE WHEN method='browser' THEN profile_dir IS NOT NULL ELSE secret_cipher IS NOT NULL END)
);
CREATE TABLE viral_topics(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), platform platform NOT NULL, external_id text NOT NULL,
 title text NOT NULL, url text NOT NULL, cover_url text, body text, author text, keywords text[],
 views bigint CHECK(views>=0), likes bigint CHECK(likes>=0), comments bigint CHECK(comments>=0), saves bigint CHECK(saves>=0),
 viral_score numeric GENERATED ALWAYS AS (100.0*(coalesce(likes,0)+coalesce(comments,0)+coalesce(saves,0))/nullif(views,0)) STORED,
 published_at timestamptz, fetched_at timestamptz NOT NULL DEFAULT now(), UNIQUE(platform,external_id)
);
CREATE INDEX radar ON viral_topics(platform,published_at DESC,viral_score DESC);
CREATE INDEX topic_keywords ON viral_topics USING gin(keywords);
CREATE TABLE topic_matches(
 account_id uuid REFERENCES social_accounts, topic_id uuid REFERENCES viral_topics,
 matched_keywords text[], selected_at timestamptz, PRIMARY KEY(account_id,topic_id)
);
CREATE TABLE content_drafts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES social_accounts,
 topic_id uuid REFERENCES viral_topics, batch_id uuid, format text NOT NULL CHECK(format IN ('text','cards','video','thread')),
 title text, body text, tags text[], breakdown jsonb, script jsonb, generation_config jsonb,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','generating','review','approved','rejected','failed')),
 revision int NOT NULL DEFAULT 1, reviewed_by uuid REFERENCES users, reviewed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status!='approved' OR (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL))
);
CREATE INDEX draft_queue ON content_drafts(account_id,status,created_at DESC);
CREATE TABLE media_assets(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), draft_id uuid NOT NULL REFERENCES content_drafts,
 kind text NOT NULL CHECK(kind IN ('cover','image','audio','subtitle','video','background')),
 uri text NOT NULL, position int DEFAULT 0, metadata jsonb, created_at timestamptz DEFAULT now()
);
CREATE TABLE publish_tasks(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), draft_id uuid NOT NULL REFERENCES content_drafts,
 revision int NOT NULL, payload jsonb NOT NULL, scheduled_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','running','published','failed','cancelled','unknown')),
 attempts int DEFAULT 0, next_retry_at timestamptz, last_error text, remote_id text, post_url text,
 published_at timestamptz, created_at timestamptz DEFAULT now(), UNIQUE(draft_id,revision),
 CHECK(status!='published' OR published_at IS NOT NULL)
);
CREATE FUNCTION require_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM content_drafts WHERE id=NEW.draft_id AND revision=NEW.revision AND status='approved' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'approval required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER approval BEFORE INSERT OR UPDATE OF draft_id,revision ON publish_tasks FOR EACH ROW EXECUTE FUNCTION require_review();
CREATE INDEX due_tasks ON publish_tasks(scheduled_at) WHERE status='scheduled';
CREATE TABLE publish_logs(
 id bigserial PRIMARY KEY, task_id uuid NOT NULL REFERENCES publish_tasks, step text NOT NULL,
 message text, screenshot_uri text, created_at timestamptz DEFAULT now()
);
CREATE TABLE post_metrics(
 task_id uuid REFERENCES publish_tasks, window_hours int CHECK(window_hours>0),
 captured_at timestamptz NOT NULL DEFAULT now(), impressions bigint, views bigint, likes bigint, saves bigint,
 comments bigint, shares bigint, followers_delta bigint, completion_rate numeric CHECK(completion_rate BETWEEN 0 AND 1),
 PRIMARY KEY(task_id,window_hours)
);
CREATE TABLE account_daily(
 account_id uuid REFERENCES social_accounts, day date, followers bigint, views bigint, engagements bigint,
 PRIMARY KEY(account_id,day)
);
CREATE TABLE ai_reviews(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users, account_id uuid,
 batch_id uuid, period_start date NOT NULL, period_end date NOT NULL CHECK(period_end>=period_start),
 model text NOT NULL, evidence jsonb, strengths jsonb NOT NULL, diagnoses jsonb NOT NULL,
 suggestions jsonb NOT NULL, suggested_keywords text[], applied_at timestamptz, created_at timestamptz DEFAULT now(),
 FOREIGN KEY(user_id,account_id) REFERENCES social_accounts(user_id,id)
);
COMMIT;
