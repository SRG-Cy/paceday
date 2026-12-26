-- Paceday sync: run this once in your Supabase project (SQL Editor -> New query -> paste -> Run).
-- It is safe to run again. Your budget data is stored encrypted in your browser before it gets here;
-- this table only ever holds scrambled text, a version number and a timestamp.

create table if not exists public.states (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  version    integer not null check (version >= 1),
  blob       text not null check (char_length(blob) <= 8388608 and blob ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$'),
  updated_at timestamptz not null default now()
);

alter table public.states enable row level security;
alter table public.states force row level security;

-- Each person can see and change only their own row, and only when signed in.
drop policy if exists "own row: read"   on public.states;
drop policy if exists "own row: insert" on public.states;
drop policy if exists "own row: update" on public.states;
create policy "own row: read"   on public.states for select to authenticated using      ((select auth.uid()) = user_id);
create policy "own row: insert" on public.states for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own row: update" on public.states for update to authenticated using      ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- No delete policy on purpose: a row goes away only with the whole account (below).

revoke all on public.states from anon, public;
grant select, insert, update on public.states to authenticated;

-- "Delete my account": removes the signed-in person's login and, through the cascade, their saved copy.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
