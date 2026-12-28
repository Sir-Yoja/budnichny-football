-- Minimal Beget-native account invitation and player-link tables.
-- These tables intentionally do not depend on Supabase Auth.
BEGIN;

CREATE TABLE IF NOT EXISTS public.user_profiles (
  user_id uuid PRIMARY KEY,
  role text NOT NULL DEFAULT 'guest' CHECK (role IN ('guest','participant')),
  linked_player_id bigint UNIQUE REFERENCES public.players(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_user_id_fkey;

CREATE TABLE IF NOT EXISTS public.invitation_tokens (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL,
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 10),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.invitation_tokens
  DROP CONSTRAINT IF EXISTS invitation_tokens_created_by_fkey;

CREATE TABLE IF NOT EXISTS public.player_link_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  player_id bigint NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','needs_correction')),
  note text,
  review_note text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.player_link_requests
  DROP CONSTRAINT IF EXISTS player_link_requests_user_id_fkey;
ALTER TABLE public.player_link_requests
  DROP CONSTRAINT IF EXISTS player_link_requests_reviewed_by_fkey;
ALTER TABLE public.player_link_requests
  ADD COLUMN IF NOT EXISTS review_note text;

CREATE UNIQUE INDEX IF NOT EXISTS player_link_requests_one_pending_per_player
  ON public.player_link_requests(player_id) WHERE status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS player_link_requests_one_pending_per_user
  ON public.player_link_requests(user_id) WHERE status='pending';

-- Beget's trusted API enforces authentication and authorization in Express.
-- Supabase RLS policies target Supabase roles and would otherwise reject bf_app.
ALTER TABLE public.user_profiles DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitation_tokens DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_link_requests DISABLE ROW LEVEL SECURITY;

-- The API connects as bf_app; migrations run as postgres.
-- Explicitly grant row operations and identity-sequence access.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.user_profiles, public.invitation_tokens, public.player_link_requests
  TO bf_app;

GRANT USAGE, SELECT
  ON SEQUENCE public.invitation_tokens_id_seq, public.player_link_requests_id_seq
  TO bf_app;

COMMIT;
