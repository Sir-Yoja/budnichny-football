-- Track whether a game day has been fully entered.
-- A newly created day remains pending until teams, matches and attendance
-- have been saved together through PUT /api/admin/game-days/:id/complete.
BEGIN;

ALTER TABLE public.game_days
  ADD COLUMN IF NOT EXISTS attendance_entry_complete boolean NOT NULL DEFAULT false;

-- Existing days that already contain matches are historical completed days.
-- Empty legacy placeholders at or before the latest completed day are stale;
-- newer empty days remain pending so late data entry cannot create false absences.
UPDATE public.game_days AS gd
SET attendance_entry_complete = true
WHERE EXISTS (
  SELECT 1
  FROM public.games AS g
  WHERE g.game_day_id = gd.id
)
OR gd.game_date <= COALESCE(
  (
    SELECT MAX(complete_day.game_date)
    FROM public.game_days AS complete_day
    WHERE EXISTS (
      SELECT 1
      FROM public.games AS complete_game
      WHERE complete_game.game_day_id = complete_day.id
    )
  ),
  DATE '1900-01-01'
);

COMMIT;
