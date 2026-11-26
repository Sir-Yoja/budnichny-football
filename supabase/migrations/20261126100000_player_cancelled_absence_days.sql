-- Per-player cancelled session markers pause absence/debuff day counting without resetting attendance streaks.
alter table public.players
  add column if not exists cancelled_absence_dates date[] not null default '{}'::date[];
