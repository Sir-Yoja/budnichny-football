-- Keep Beget PostgreSQL aligned with the player debuff fields used by the API.
ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS debuff_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS debuff_amount numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancelled_absence_dates date[] NOT NULL DEFAULT '{}'::date[];

ALTER TABLE public.players
  DROP CONSTRAINT IF EXISTS players_debuff_amount_check;

ALTER TABLE public.players
  ADD CONSTRAINT players_debuff_amount_check
  CHECK (debuff_amount >= 0 AND debuff_amount <= 10);
