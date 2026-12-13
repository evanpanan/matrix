\set ON_ERROR_STOP on
BEGIN;
INSERT INTO users(id,email,display_name) VALUES
('00000000-0000-4000-8000-0000000000aa','fixture-a@example.invalid','A'),
('00000000-0000-4000-8000-0000000000bb','fixture-b@example.invalid','B');
INSERT INTO social_accounts(id,user_id,platform,display_name,handle,keywords)
VALUES
('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000aa','x','测试账号','one',ARRAY['AI','写作','产品']),
('00000000-0000-4000-8000-0000000000b1','00000000-0000-4000-8000-0000000000bb','x','另一工作台','one',ARRAY['AI','写作','产品']);
INSERT INTO content_drafts(id,user_id,social_account_id,title,media_type)
VALUES ('00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000a1','草稿','text');
INSERT INTO content_revisions(user_id,draft_id,revision,title,body,origin) VALUES
('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000a2',1,'原稿','第一版','ai'),
('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000a2',2,'修订稿','第二版','human');
UPDATE content_drafts SET current_revision=2 WHERE id='00000000-0000-4000-8000-0000000000a2';
INSERT INTO draft_approvals(id,user_id,draft_id,revision,approved_by)
VALUES ('00000000-0000-4000-8000-0000000000a3','00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000a2',1,'00000000-0000-4000-8000-0000000000aa');
INSERT INTO publish_tasks(user_id,draft_id,revision,approval_id,social_account_id,method,idempotency_key)
VALUES ('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000a2',1,'00000000-0000-4000-8000-0000000000a3','00000000-0000-4000-8000-0000000000a1','manual_handoff','smoke-ok');
DO $$
BEGIN
    BEGIN
        INSERT INTO content_drafts(user_id,social_account_id,title,media_type)
        VALUES ('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000b1','越界','text');
        RAISE EXCEPTION 'cross-owner account accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO publish_tasks(user_id,draft_id,revision,approval_id,social_account_id,method,idempotency_key)
        VALUES ('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000a2',2,'00000000-0000-4000-8000-0000000000a3','00000000-0000-4000-8000-0000000000a1','manual_handoff','smoke-invalid');
        RAISE EXCEPTION 'approval for a different revision accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO social_accounts(user_id,platform,display_name,handle,keywords)
        VALUES ('00000000-0000-4000-8000-0000000000aa','x','不合格','two',ARRAY['AI','ai','']);
        RAISE EXCEPTION 'invalid persona keywords accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
