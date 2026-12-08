-- App Store Guideline 1.2 (user-generated content): users can report a review and block its author.
-- Adds two tables only; no existing data changes. The API uses the service role.

create table if not exists public.review_reports (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews(id) on delete cascade,
  reporter_id uuid not null references public.app_users(id) on delete cascade,
  reason text not null check (char_length(reason) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (review_id, reporter_id)
);
create index if not exists idx_review_reports_review on public.review_reports(review_id);

create table if not exists public.user_blocks (
  blocker_id uuid not null references public.app_users(id) on delete cascade,
  blocked_id uuid not null references public.app_users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

alter table public.review_reports enable row level security;
alter table public.user_blocks enable row level security;
revoke all on public.review_reports, public.user_blocks from anon, authenticated;
grant select, insert, update, delete on public.review_reports, public.user_blocks to service_role;
