-- Separate username/password administrator login. Existing admin account names
-- are migrated from the old email field, so current credentials remain usable.
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS username text;
UPDATE public.admin_users SET username=lower(email) WHERE username IS NULL OR btrim(username)='';
CREATE UNIQUE INDEX IF NOT EXISTS admin_users_username_lower_uidx ON public.admin_users(lower(username));
ALTER TABLE public.admin_users ALTER COLUMN username SET NOT NULL;
