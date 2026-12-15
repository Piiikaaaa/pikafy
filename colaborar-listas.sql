-- Pikafy 1.19: listas colaborativas entre amigos.
-- Ejecútalo una sola vez en Supabase > SQL Editor (después de nube-listas.sql y de tener la tabla follows).
create table if not exists public.collab_lists (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  descr text not null default '' check (char_length(descr) <= 300),
  cover text,
  tracks jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  unique (id, owner),
  constraint collab_tamano check (pg_column_size(tracks) < 2000000 and (cover is null or char_length(cover) < 149000))
);
create table if not exists public.collab_members (
  list uuid not null,
  owner uuid not null,
  member uuid not null references auth.users(id) on delete cascade,
  primary key (list, member),
  -- el dueño indicado tiene que ser el dueño real de la lista
  foreign key (list, owner) references public.collab_lists(id, owner) on delete cascade
);
alter table public.collab_lists enable row level security;
alter table public.collab_members enable row level security;
grant select, insert, delete on public.collab_lists to authenticated;
revoke update on public.collab_lists from authenticated;
grant update (name, descr, cover, tracks) on public.collab_lists to authenticated;
grant select, insert, delete on public.collab_members to authenticated;

create or replace function public.collab_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists collab_touch on public.collab_lists;
create trigger collab_touch before update on public.collab_lists for each row execute function public.collab_touch();

drop policy if exists "collab_lists ver" on public.collab_lists;
drop policy if exists "collab_lists crear" on public.collab_lists;
drop policy if exists "collab_lists cambiar" on public.collab_lists;
drop policy if exists "collab_lists borrar" on public.collab_lists;
create policy "collab_lists ver" on public.collab_lists for select to authenticated using (
  owner = auth.uid() or exists (select 1 from public.collab_members m where m.list = collab_lists.id and m.member = auth.uid()));
create policy "collab_lists crear" on public.collab_lists for insert to authenticated with check (owner = auth.uid());
create policy "collab_lists cambiar" on public.collab_lists for update to authenticated
  using (owner = auth.uid() or exists (select 1 from public.collab_members m where m.list = collab_lists.id and m.member = auth.uid()))
  with check (owner = auth.uid() or exists (select 1 from public.collab_members m where m.list = collab_lists.id and m.member = auth.uid()));
create policy "collab_lists borrar" on public.collab_lists for delete to authenticated using (owner = auth.uid());

drop policy if exists "collab_members ver" on public.collab_members;
drop policy if exists "collab_members invitar" on public.collab_members;
drop policy if exists "collab_members quitar" on public.collab_members;
create policy "collab_members ver" on public.collab_members for select to authenticated using (owner = auth.uid() or member = auth.uid());
-- Solo puedes invitar a gente con la que tengas amistad (la sigues o te sigue).
create policy "collab_members invitar" on public.collab_members for insert to authenticated with check (
  owner = auth.uid() and member <> auth.uid()
  and exists (select 1 from public.follows f where (f.follower = auth.uid() and f.followee = member) or (f.followee = auth.uid() and f.follower = member)));
create policy "collab_members quitar" on public.collab_members for delete to authenticated using (owner = auth.uid() or member = auth.uid());
