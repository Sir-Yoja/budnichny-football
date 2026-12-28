-- Link the single active Beget administrator to the existing owner player account.
-- This does not alter or reassign the existing public.user_profiles row.
BEGIN;

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS linked_auth_user_id uuid
  REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS admin_users_linked_auth_user_uidx
  ON public.admin_users(linked_auth_user_id)
  WHERE linked_auth_user_id IS NOT NULL;

-- Only perform the owner mapping when there is exactly one active admin
-- and exactly one existing auth account linked to player card 7.
DO $$
DECLARE
  active_admin_count integer;
  owner_account_count integer;
BEGIN
  SELECT count(*) INTO active_admin_count
  FROM public.admin_users
  WHERE is_active = true;

  SELECT count(*) INTO owner_account_count
  FROM public.user_profiles
  WHERE linked_player_id = 7;

  IF active_admin_count = 1 AND owner_account_count = 1 THEN
    UPDATE public.admin_users
    SET linked_auth_user_id = (
      SELECT user_id
      FROM public.user_profiles
      WHERE linked_player_id = 7
      LIMIT 1
    ),
    updated_at = now()
    WHERE is_active = true
      AND linked_auth_user_id IS NULL;
  ELSE
    RAISE NOTICE 'Owner account mapping skipped: active admins %, player-7 linked accounts %',
      active_admin_count, owner_account_count;
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_users TO bf_app;

COMMIT;
