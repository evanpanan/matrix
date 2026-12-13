\set ON_ERROR_STOP on
INSERT INTO users (id,email,display_name)
VALUES (:'bootstrap_user_id',('local-owner+' || :'bootstrap_user_id' || '@example.invalid'),'本地工作台')
ON CONFLICT (id) DO NOTHING;
