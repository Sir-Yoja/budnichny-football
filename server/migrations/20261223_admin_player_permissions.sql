-- Grant the Beget API role the minimum write access required for admin debuff edits.
GRANT UPDATE (debuff_enabled, debuff_amount, cancelled_absence_dates)
ON TABLE public.players TO bf_app;
