-- Give the Beget API role the privileges required to create game days.
-- The application performs admin authorization in Express before this table is written.
BEGIN;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.game_days TO bf_app;

DO $$
DECLARE
  sequence_name text;
BEGIN
  sequence_name := pg_get_serial_sequence('public.game_days', 'id');
  IF sequence_name IS NOT NULL THEN
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO bf_app', sequence_name);
  END IF;
END $$;

COMMIT;
