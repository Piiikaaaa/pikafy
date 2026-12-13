-- Pikafy 1.12: actividad de amigos (qué escuchan quienes sigues y quienes te siguen).
-- Ejecútalo una sola vez en Supabase > SQL Editor.
create table if not exists public.listening (
  owner uuid primary key references auth.users(id) on delete cascade,
  track jsonb not null,
  updated_at timestamptz not null default now(),
  constraint listening_tamano check (pg_column_size(track) < 20000)
);
alter table public.listening enable row level security;
grant select, insert, update, delete on public.listening to authenticated;

drop policy if exists "listening ver" on public.listening;
drop policy if exists "listening crear" on public.listening;
drop policy if exists "listening cambiar" on public.listening;
drop policy if exists "listening borrar" on public.listening;
-- Solo lo ves tú, la gente a la que sigues y la gente que te sigue.
create policy "listening ver" on public.listening for select to authenticated using (
  owner = auth.uid()
  or exists (select 1 from public.follows f where (f.follower = auth.uid() and f.followee = owner) or (f.followee = auth.uid() and f.follower = owner))
);
create policy "listening crear" on public.listening for insert to authenticated with check (owner = auth.uid());
create policy "listening cambiar" on public.listening for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
create policy "listening borrar" on public.listening for delete to authenticated using (owner = auth.uid());
