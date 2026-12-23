-- The API's player update statement assigns all editable fields in one UPDATE.
-- PostgreSQL checks UPDATE privileges for every column in the SET list,
-- even when a field is assigned its existing value.
GRANT UPDATE (
  name,
  position,
  is_goalkeeper,
  debuff_enabled,
  debuff_amount,
  cancelled_absence_dates
)
ON TABLE public.players TO bf_app;
