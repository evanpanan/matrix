CREATE TABLE social_oauth_states (
  state_digest bytea PRIMARY KEY CHECK (octet_length(state_digest)=32),
  user_id uuid NOT NULL,
  social_account_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('x','reddit','youtube')),
  code_verifier text NOT NULL CHECK (length(code_verifier) BETWEEN 0 AND 128),
  subreddit text,
  redirect_uri text NOT NULL,
  expected_account_updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,social_account_id) REFERENCES social_accounts(user_id,id) ON DELETE CASCADE,
  UNIQUE (user_id,social_account_id)
);
CREATE INDEX social_oauth_states_expiry ON social_oauth_states(expires_at);
