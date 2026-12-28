-- One-time reset of player-account links while preserving accounts and history.
-- Original mappings and pending requests are backed up for recovery.
BEGIN;

CREATE TABLE IF NOT EXISTS public.account_link_reset_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reset_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.account_player_link_reset_backup (
  batch_id uuid NOT NULL,
  user_id uuid NOT NULL,
  linked_player_id bigint NOT NULL,
  previous_role text,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.account_admin_link_reset_backup (
  batch_id uuid NOT NULL,
  admin_user_id uuid NOT NULL,
  linked_auth_user_id uuid NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, admin_user_id)
);

CREATE TABLE IF NOT EXISTS public.account_pending_link_requests_reset_backup (
  batch_id uuid NOT NULL,
  request_id bigint NOT NULL,
  user_id uuid NOT NULL,
  player_id bigint NOT NULL,
  note text,
  review_note text,
  created_at timestamptz,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, request_id)
);

DO $$
DECLARE
  v_batch_id uuid;
  v_linked_profiles integer := 0;
  v_admin_links integer := 0;
  v_pending_requests integer := 0;
BEGIN
  -- The deployment workflow runs migrations repeatedly. This reset must run once only.
  IF EXISTS (
    SELECT 1 FROM public.account_link_reset_batches
    WHERE reset_key = '20261229_global_player_account_rebind_v1'
  ) THEN
    RAISE NOTICE 'Global player-account link reset already applied; skipping.';
    RETURN;
  END IF;

  INSERT INTO public.account_link_reset_batches(reset_key)
  VALUES ('20261229_global_player_account_rebind_v1')
  RETURNING id INTO v_batch_id;

  INSERT INTO public.account_player_link_reset_backup
    (batch_id, user_id, linked_player_id, previous_role)
  SELECT v_batch_id, user_id, linked_player_id, role
  FROM public.user_profiles
  WHERE linked_player_id IS NOT NULL;
  GET DIAGNOSTICS v_linked_profiles = ROW_COUNT;

  INSERT INTO public.account_admin_link_reset_backup
    (batch_id, admin_user_id, linked_auth_user_id)
  SELECT v_batch_id, id, linked_auth_user_id
  FROM public.admin_users
  WHERE linked_auth_user_id IS NOT NULL;
  GET DIAGNOSTICS v_admin_links = ROW_COUNT;

  INSERT INTO public.account_pending_link_requests_reset_backup
    (batch_id, request_id, user_id, player_id, note, review_note, created_at)
  SELECT v_batch_id, id, user_id, player_id, note, review_note, created_at
  FROM public.player_link_requests
  WHERE status = 'pending';
  GET DIAGNOSTICS v_pending_requests = ROW_COUNT;

  UPDATE public.user_profiles
  SET linked_player_id = NULL,
      role = 'guest',
      updated_at = now()
  WHERE linked_player_id IS NOT NULL;

  UPDATE public.admin_users
  SET linked_auth_user_id = NULL,
      updated_at = now()
  WHERE linked_auth_user_id IS NOT NULL;

  DELETE FROM public.player_link_requests
  WHERE status = 'pending';

  RAISE NOTICE 'Global relink reset complete. Player links backed up: %, admin links backed up: %, pending requests archived: %.',
    v_linked_profiles, v_admin_links, v_pending_requests;
END $$;

GRANT SELECT ON public.account_link_reset_batches,
  public.account_player_link_reset_backup,
  public.account_admin_link_reset_backup,
  public.account_pending_link_requests_reset_backup
  TO bf_app;

GRANT UPDATE (submitted_by) ON public.game_player_stats,
  public.game_player_stat_submissions
  TO bf_app;

COMMIT;
