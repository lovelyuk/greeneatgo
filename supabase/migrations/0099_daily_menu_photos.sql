-- 0099 Several photos for one day's buffet menu (up to five).
--
-- merchant_daily_menus.image_url stays and always holds the FIRST photo, so app versions that
-- know one photo keep showing it. image_urls holds every photo in order.
-- Additive only. Safe to run twice. Safe to run before or after the server deploy.

alter table public.merchant_daily_menus
  add column if not exists image_urls text[] not null default '{}';

-- Menus saved before this change: their one photo becomes the first of the list.
update public.merchant_daily_menus
   set image_urls = array[image_url]
 where image_url is not null and btrim(image_url) <> '' and cardinality(image_urls) = 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'merchant_daily_menus_image_urls_max') then
    alter table public.merchant_daily_menus
      add constraint merchant_daily_menus_image_urls_max check (cardinality(image_urls) <= 5);
  end if;
end $$;

notify pgrst, 'reload schema';
