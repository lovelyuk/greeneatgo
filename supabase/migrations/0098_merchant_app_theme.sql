-- 0098: the look of the customer app that a restaurant chooses for its customers.
-- A customer whose app is set to "선택 안 함" sees this look; NULL means the app's own default (노랑).
-- Additive and safe to run twice. Nothing reads the column until it exists.

alter table public.merchants
  add column if not exists app_theme text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'merchants_app_theme_known' and conrelid = 'public.merchants'::regclass
  ) then
    alter table public.merchants
      add constraint merchants_app_theme_known
      check (app_theme is null or app_theme in ('sunny', 'green', 'ticket', 'lemon', 'dark'));
  end if;
end $$;

comment on column public.merchants.app_theme is
  'Customer-app look chosen by the restaurant (sunny, green, ticket, lemon, dark). NULL = app default.';
