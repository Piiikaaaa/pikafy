-- Pikafy: guarda tus listas y favoritos en tu cuenta (ejecútalo una sola vez en Supabase > SQL Editor)
create table if not exists public.user_data (
  owner uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint user_data_tamano check (pg_column_size(data) < 8000000)
);
alter table public.user_data enable row level security;
grant select, insert, update, delete on public.user_data to authenticated;

drop policy if exists "user_data ver" on public.user_data;
drop policy if exists "user_data crear" on public.user_data;
drop policy if exists "user_data cambiar" on public.user_data;
drop policy if exists "user_data borrar" on public.user_data;
create policy "user_data ver" on public.user_data for select to authenticated using (owner = auth.uid());
create policy "user_data crear" on public.user_data for insert to authenticated with check (owner = auth.uid());
create policy "user_data cambiar" on public.user_data for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
create policy "user_data borrar" on public.user_data for delete to authenticated using (owner = auth.uid());
