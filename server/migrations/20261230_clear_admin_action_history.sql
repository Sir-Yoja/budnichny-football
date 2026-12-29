-- One-time cleanup of stale administrator activity-log entries.
-- The marker ensures future deploys preserve newly created history.
BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_history_cleanup_migrations (
  reset_key text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now(),
  deleted_rows integer NOT NULL DEFAULT 0
);

DO $bf_clear_admin_history$
DECLARE
  v_applied text;
  v_deleted integer := 0;
BEGIN
  INSERT INTO public.admin_history_cleanup_migrations(reset_key)
  VALUES ('20261230_clear_legacy_admin_history_v1')
  ON CONFLICT (reset_key) DO NOTHING
  RETURNING reset_key INTO v_applied;

  IF v_applied IS NOT NULL THEN
    DELETE FROM public.admin_action_history;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    UPDATE public.admin_history_cleanup_migrations
    SET deleted_rows = v_deleted
    WHERE reset_key = v_applied;

    RAISE NOTICE 'ADMIN_HISTORY_CLEARED deleted_rows=%', v_deleted;
  ELSE
    RAISE NOTICE 'ADMIN_HISTORY_CLEANUP_ALREADY_APPLIED';
  END IF;
END $bf_clear_admin_history$;

COMMIT;
