-- Beget administrator accounts are stored independently from Supabase Auth.
-- Keep actor UUIDs for audit/history, but do not require them to exist in auth.users.
BEGIN;

ALTER TABLE public.invitation_tokens
  DROP CONSTRAINT IF EXISTS invitation_tokens_created_by_fkey;

ALTER TABLE public.player_link_requests
  DROP CONSTRAINT IF EXISTS player_link_requests_reviewed_by_fkey;

COMMIT;
