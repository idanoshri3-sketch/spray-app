-- Users and manager approval. Run once in Supabase → SQL Editor.
-- After this, only logged-in users that a manager approved can read or change data.
-- The first user who registers becomes an approved manager automatically.

create table if not exists public.members (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique,
  worker text,
  role text not null default 'member' check (role in ('member', 'manager')),
  approved boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.members enable row level security;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from members where id = auth.uid() and approved) $$;

create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from members where id = auth.uid() and approved and role = 'manager') $$;

-- called by the app right after sign-up; the first user ever becomes the manager
create or replace function public.register_member(p_username text) returns public.members
language plpgsql security definer set search_path = public as $$
declare r members; is_first boolean;
begin
  if auth.uid() is null then raise exception 'not logged in'; end if;
  select * into r from members where id = auth.uid();
  if found then return r; end if;
  perform pg_advisory_xact_lock(4242);
  is_first := not exists (select 1 from members where approved);
  insert into members (id, username, worker, role, approved)
  values (auth.uid(), left(trim(p_username), 32), case when is_first then left(trim(p_username), 32) end,
          case when is_first then 'manager' else 'member' end, is_first)
  returning * into r;
  return r;
end $$;

-- only a manager may approve users or change roles
create or replace function public.guard_members() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_manager() then
    new.approved := old.approved; new.role := old.role; new.id := old.id; new.username := old.username;
  end if;
  return new;
end $$;
drop trigger if exists guard_members on public.members;
create trigger guard_members before update on public.members for each row execute function public.guard_members();

drop policy if exists "read" on public.members;
drop policy if exists "update" on public.members;
drop policy if exists "delete" on public.members;
create policy "read" on public.members for select to authenticated using (id = auth.uid() or is_member());
create policy "update" on public.members for update to authenticated using (is_manager() or id = auth.uid());
create policy "delete" on public.members for delete to authenticated using (is_manager() and id <> auth.uid());
revoke all on public.members from anon;
grant select, update, delete on public.members to authenticated;
revoke all on function public.register_member(text) from public, anon;
grant execute on function public.register_member(text) to authenticated;

-- app data: approved users only (replaces the old open "team" policy)
drop policy if exists "team" on public.items;
drop policy if exists "members" on public.items;
create policy "members" on public.items for all to authenticated using (is_member()) with check (is_member());
revoke all on public.items from anon;
grant select, insert, update, delete on public.items to authenticated;

-- the server function (notify) reads and writes with the service role
grant select, insert, update, delete on public.items, public.members to service_role;
