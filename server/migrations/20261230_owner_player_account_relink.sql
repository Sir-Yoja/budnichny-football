-- Reconnect the sole active site owner to their own player card (player id 7).
-- Prefer the exact pre-reset identity backup; fall back only to a unique matching
-- admin email or account name. Refuse ambiguous candidates rather than mis-linking.
BEGIN;

DO $bf_owner_player_relink$
DECLARE
  v_admin_id uuid;
  v_admin_email text;
  v_admin_link uuid;
  v_player_name text;
  v_auth_id uuid;
  v_candidates uuid[];
  v_other_player_id bigint;
  v_other_owner_count integer;
  v_previous_user_ids uuid[];
BEGIN
  IF (SELECT count(*) FROM public.admin_users WHERE is_active=true) <> 1 THEN
    RAISE EXCEPTION USING MESSAGE='owner_relink_requires_exactly_one_active_admin';
  END IF;

  SELECT id,email,linked_auth_user_id
    INTO v_admin_id,v_admin_email,v_admin_link
  FROM public.admin_users
  WHERE is_active=true
  LIMIT 1;

  SELECT name INTO v_player_name
  FROM public.players
  WHERE id=7
    AND name ILIKE '%Сергеев%'
    AND name ILIKE '%Сергей%';

  IF v_player_name IS NULL THEN
    RAISE EXCEPTION USING MESSAGE='owner_player_card_7_not_identified_as_sergeev_sergey';
  END IF;

  SELECT array_agg(DISTINCT candidate.user_id)
    INTO v_candidates
  FROM (
    SELECT backup.user_id
    FROM public.account_player_link_reset_backup backup
    JOIN public.account_link_reset_batches batch ON batch.id=backup.batch_id
    JOIN auth.users u ON u.id=backup.user_id
    WHERE batch.reset_key='20261229_global_player_account_rebind_v1'
      AND backup.linked_player_id=7

    UNION

    SELECT backup.linked_auth_user_id AS user_id
    FROM public.account_admin_link_reset_backup backup
    JOIN public.account_link_reset_batches batch ON batch.id=backup.batch_id
    JOIN auth.users u ON u.id=backup.linked_auth_user_id
    WHERE batch.reset_key='20261229_global_player_account_rebind_v1'
      AND backup.admin_user_id=v_admin_id

    UNION

    SELECT u.id AS user_id
    FROM auth.users u
    WHERE lower(u.email)=lower(v_admin_email)

    UNION

    SELECT u.id AS user_id
    FROM auth.users u
    WHERE concat_ws(' ',
      COALESCE(u.raw_user_meta_data->>'last_name',''),
      COALESCE(u.raw_user_meta_data->>'first_name','')
    ) ILIKE '%Сергеев Сергей%'
       OR COALESCE(u.raw_user_meta_data->>'full_name',
                   u.raw_user_meta_data->>'name',
                   u.raw_user_meta_data->>'display_name','')
          ILIKE '%Сергеев Сергей%'

    UNION

    SELECT u.id AS user_id
    FROM auth.users u
    WHERE v_admin_link IS NOT NULL AND u.id=v_admin_link
  ) AS candidate;

  IF COALESCE(cardinality(v_candidates),0) <> 1 THEN
    RAISE EXCEPTION USING MESSAGE='owner_auth_account_not_unique_or_not_found';
  END IF;
  v_auth_id := v_candidates[1];

  SELECT linked_player_id INTO v_other_player_id
  FROM public.user_profiles
  WHERE user_id=v_auth_id;

  IF v_other_player_id IS NOT NULL AND v_other_player_id <> 7 THEN
    RAISE EXCEPTION USING MESSAGE='owner_account_already_linked_to_another_player';
  END IF;

  SELECT count(*) INTO v_other_owner_count
  FROM public.user_profiles
  WHERE linked_player_id=7 AND user_id<>v_auth_id;

  IF v_other_owner_count <> 0 THEN
    RAISE EXCEPTION USING MESSAGE='owner_player_card_already_linked_to_another_account';
  END IF;

  IF v_admin_link IS NOT NULL AND v_admin_link<>v_auth_id THEN
    RAISE EXCEPTION USING MESSAGE='active_admin_already_linked_to_a_different_auth_account';
  END IF;

  INSERT INTO public.user_profiles(user_id,role,linked_player_id)
  VALUES(v_auth_id,'participant',7)
  ON CONFLICT(user_id) DO UPDATE
    SET role='participant',linked_player_id=7,updated_at=NOW();

  UPDATE public.admin_users
  SET linked_auth_user_id=v_auth_id,updated_at=NOW()
  WHERE id=v_admin_id AND is_active=true;

  SELECT array_agg(DISTINCT backup.user_id)
    INTO v_previous_user_ids
  FROM public.account_player_link_reset_backup backup
  JOIN public.account_link_reset_batches batch ON batch.id=backup.batch_id
  WHERE batch.reset_key='20261229_global_player_account_rebind_v1'
    AND backup.linked_player_id=7;

  IF COALESCE(cardinality(v_previous_user_ids),0)>0 THEN
    UPDATE public.game_player_stats
    SET submitted_by=v_auth_id
    WHERE player_id=7 AND submitted_by=ANY(v_previous_user_ids);

    UPDATE public.game_player_stat_submissions
    SET submitted_by=v_auth_id
    WHERE player_id=7 AND submitted_by=ANY(v_previous_user_ids);
  END IF;

  RAISE NOTICE 'OWNER_PLAYER_RELINK_OK admin_id=%, auth_user_id=%, player_id=7, player_name=%',
    v_admin_id,v_auth_id,v_player_name;
END $bf_owner_player_relink$;

COMMIT;
