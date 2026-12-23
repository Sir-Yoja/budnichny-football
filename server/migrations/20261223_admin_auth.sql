-- Independent administrator authentication for Beget.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS public.admin_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_salt text,
  password_hash text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  password_changed_at timestamptz
);
CREATE TABLE IF NOT EXISTS public.admin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES public.admin_users(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS admin_sessions_active_idx
  ON public.admin_sessions(token_hash, expires_at) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS public.admin_login_codes (
  id bigserial PRIMARY KEY,
  admin_user_id uuid NOT NULL REFERENCES public.admin_users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  code_hash char(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_login_codes_lookup_idx
  ON public.admin_login_codes(admin_user_id, session_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_users, public.admin_sessions, public.admin_login_codes TO bf_app;
GRANT USAGE, SELECT ON SEQUENCE public.admin_login_codes_id_seq TO bf_app;

ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS totp_secret_enc text,
  ADD COLUMN IF NOT EXISTS totp_pending_secret_enc text,
  ADD COLUMN IF NOT EXISTS backup_codes jsonb NOT NULL DEFAULT '[]'::jsonb;
