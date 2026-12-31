-- Immutable point-in-time copies of the public player rating table.
BEGIN;

CREATE TABLE IF NOT EXISTS public.rating_archives (
  archive_key text PRIMARY KEY,
  title text NOT NULL,
  snapshot jsonb NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT NOW(),
  captured_by text
);

GRANT SELECT ON public.rating_archives TO bf_app;
GRANT INSERT, UPDATE ON public.rating_archives TO bf_app;

COMMIT;
