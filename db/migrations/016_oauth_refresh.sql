-- Old/manual connections stay access-only until an explicit new OAuth consent.
ALTER TABLE social_oauth_states
  ADD COLUMN offline_access boolean NOT NULL DEFAULT false,
  ADD COLUMN client_fingerprint text;
ALTER TABLE social_authorizations
  ADD COLUMN refresh_token_ciphertext text,
  ADD COLUMN refresh_expires_at timestamptz,
  ADD COLUMN refresh_client_fingerprint text,
  ADD COLUMN refresh_lease uuid,
  ADD COLUMN refresh_started_at timestamptz,
  ADD CONSTRAINT refresh_lease_pair CHECK ((refresh_lease IS NULL)=(refresh_started_at IS NULL)),
  ADD CONSTRAINT refresh_credentials_pair CHECK (
    (refresh_token_ciphertext IS NULL AND refresh_client_fingerprint IS NULL
       AND refresh_expires_at IS NULL AND refresh_lease IS NULL)
    OR (refresh_token_ciphertext IS NOT NULL AND method='oauth'
        AND refresh_client_fingerprint IS NOT NULL AND access_token_ciphertext IS NOT NULL)
  );
