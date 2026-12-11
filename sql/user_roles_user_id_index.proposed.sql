-- QA review artifact only. No role/ACL change, no uniqueness enforcement.
-- Fail on preexisting name; never silently accept a mismatched index.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
CREATE INDEX idx_user_roles_user_id ON public.user_roles USING btree (user_id);
COMMIT;
