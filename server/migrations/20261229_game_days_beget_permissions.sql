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

-- The game-day editor writes all parts of a day through the trusted Beget API.
-- Make table and identity-sequence access explicit for its database role.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.players, public.teams, public.games, public.game_day_players, public.game_player_stats
  TO bf_app;

DO $bf_game_day_sequences$
DECLARE
  v_table text;
  v_sequence text;
  v_max_id bigint;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['players','teams','games','game_day_players','game_player_stats'] LOOP
    -- Reuse a sequence already attached to the id column; imported Beget tables
    -- may have lost the IDENTITY/SERIAL default while keeping their data.
    v_sequence := pg_get_serial_sequence(format('%I.%I','public',v_table),'id');

    IF v_sequence IS NULL THEN
      v_sequence := format('%I.%I','public',v_table || '_id_seq');
      EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %s AS bigint',v_sequence);
      EXECUTE format('ALTER SEQUENCE %s OWNED BY %I.%I.id',v_sequence,'public',v_table);
      EXECUTE format(
        'ALTER TABLE %I.%I ALTER COLUMN id SET DEFAULT nextval(%L::regclass)',
        'public',v_table,v_sequence
      );
    END IF;

    -- Never move a sequence backwards: retain the larger of its previous
    -- value and the table's current maximum ID.
    EXECUTE format(
      'SELECT GREATEST(COALESCE(MAX(id),0),COALESCE(pg_sequence_last_value(%L::regclass),0)) FROM %I.%I',
      v_sequence,'public',v_table
    ) INTO v_max_id;
    EXECUTE format('SELECT setval(%L::regclass,$1,false)',v_sequence)
      USING v_max_id + 1;

    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO bf_app',v_sequence);
  END LOOP;
END $bf_game_day_sequences$;

COMMIT;
