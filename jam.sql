-- Pikafy 1.20: modo Jam (cola compartida en tiempo real con amigos).
-- Ejecútalo una sola vez en Supabase > SQL Editor (necesita la tabla follows).
create table if not exists public.jams (
  id uuid primary key,
  host uuid not null references auth.users(id) on delete cascade,
  code text not null unique check (code ~ '^[A-Z2-9]{6}$'),
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (id, host),
  constraint jams_tamano check (pg_column_size(state) < 400000)
);
create table if not exists public.jam_members (
  jam uuid not null,
  host uuid not null,
  member uuid not null references auth.users(id) on delete cascade,
  primary key (jam, member),
  foreign key (jam, host) references public.jams(id, host) on delete cascade
);
create table if not exists public.jam_adds (
  id bigint generated always as identity primary key,
  jam uuid not null references public.jams(id) on delete cascade,
  by uuid not null references auth.users(id) on delete cascade,
  track jsonb not null check (pg_column_size(track) < 20000),
  at timestamptz not null default now()
);
alter table public.jams enable row level security;
alter table public.jam_members enable row level security;
alter table public.jam_adds enable row level security;
grant select, insert, delete on public.jams to authenticated;
revoke update on public.jams from authenticated;
grant update (state) on public.jams to authenticated;
grant select, delete on public.jam_members to authenticated;
grant select, insert, delete on public.jam_adds to authenticated;

create or replace function public.jam_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists jam_touch on public.jams;
create trigger jam_touch before update on public.jams for each row execute function public.jam_touch();

drop policy if exists "jams ver" on public.jams;
drop policy if exists "jams crear" on public.jams;
drop policy if exists "jams cambiar" on public.jams;
drop policy if exists "jams borrar" on public.jams;
create policy "jams ver" on public.jams for select to authenticated using (
  host = auth.uid() or exists (select 1 from public.jam_members m where m.jam = jams.id and m.member = auth.uid()));
create policy "jams crear" on public.jams for insert to authenticated with check (host = auth.uid());
create policy "jams cambiar" on public.jams for update to authenticated using (host = auth.uid()) with check (host = auth.uid());
create policy "jams borrar" on public.jams for delete to authenticated using (host = auth.uid());

drop policy if exists "jam_members ver" on public.jam_members;
drop policy if exists "jam_members quitar" on public.jam_members;
create policy "jam_members ver" on public.jam_members for select to authenticated using (host = auth.uid() or member = auth.uid());
create policy "jam_members quitar" on public.jam_members for delete to authenticated using (host = auth.uid() or member = auth.uid());

drop policy if exists "jam_adds ver" on public.jam_adds;
drop policy if exists "jam_adds crear" on public.jam_adds;
drop policy if exists "jam_adds borrar" on public.jam_adds;
create policy "jam_adds ver" on public.jam_adds for select to authenticated using (
  by = auth.uid() or exists (select 1 from public.jams j where j.id = jam_adds.jam and j.host = auth.uid()));
create policy "jam_adds crear" on public.jam_adds for insert to authenticated with check (
  by = auth.uid() and exists (select 1 from public.jam_members m where m.jam = jam_adds.jam and m.member = auth.uid()));
create policy "jam_adds borrar" on public.jam_adds for delete to authenticated using (
  exists (select 1 from public.jams j where j.id = jam_adds.jam and j.host = auth.uid()));

-- Unirse con el código: solo amigos del anfitrión (lo sigues o te sigue), máximo 20 personas.
create or replace function public.jam_join(p_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare j public.jams;
begin
  select * into j from public.jams where code = upper(trim(p_code));
  if not found then raise exception 'Ese código no existe o la Jam ya terminó.'; end if;
  if j.host = auth.uid() then return j.id; end if;
  if not exists (select 1 from public.follows f where (f.follower = auth.uid() and f.followee = j.host) or (f.followee = auth.uid() and f.follower = j.host)) then
    raise exception 'Solo los amigos del anfitrión pueden unirse (sígueles primero).';
  end if;
  if (select count(*) from public.jam_members where jam = j.id) >= 20 then raise exception 'La Jam está llena.'; end if;
  insert into public.jam_members (jam, host, member) values (j.id, j.host, auth.uid()) on conflict do nothing;
  return j.id;
end $$;
revoke all on function public.jam_join(text) from public;
grant execute on function public.jam_join(text) to authenticated;
