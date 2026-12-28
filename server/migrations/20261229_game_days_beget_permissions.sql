-- Give the Beget API role the privileges required to create game days.
-- The imported game_days table had a NOT NULL id without an automatic default.
-- Restore sequence-backed IDs before the API inserts any new rows.
BEGIN;

CREATE SEQUENCE IF NOT EXISTS public.game_days_id_seq AS bigint;

ALTER SEQUENCE public.game_days_id_seq
  OWNED BY public.game_days.id;

ALTER TABLE public.game_days
  ALTER COLUMN id SET DEFAULT nextval('public.game_days_id_seq'::regclass);

SELECT setval(
  'public.game_days_id_seq'::regclass,
  COALESCE((SELECT MAX(id)::bigint FROM public.game_days), 0) + 1,
  false
);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.game_days TO bf_app;
GRANT USAGE, SELECT
  ON SEQUENCE public.game_days_id_seq TO bf_app;

COMMIT;
