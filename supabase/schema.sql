-- Island Sholat: database untuk task dan notes yang tersinkron antara laptop dan HP.
-- Jalankan sekali di Supabase: SQL Editor > New query > tempel semua isi file ini > Run.

-- ---------- Tabel ----------

create table if not exists public.tasks (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text        text not null check (char_length(text) between 1 and 200),
  date        date not null,
  block       text not null check (block in ('subuh', 'dzuhur', 'ashar', 'maghrib', 'isya', 'any')),
  done        boolean not null default false,
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Prioritas task (ditambahkan Desember 2026): 3 tinggi, 2 sedang, 1 rendah, 0 tanpa.
alter table public.tasks add column if not exists priority smallint not null default 0;
alter table public.tasks drop constraint if exists tasks_priority_check;
alter table public.tasks add constraint tasks_priority_check check (priority between 0 and 3);

create table if not exists public.notes (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null default '' check (char_length(title) <= 200),
  body        text not null default '' check (char_length(body) <= 20000),
  folder      text not null default '' check (char_length(folder) <= 60),
  pinned      boolean not null default false,
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Jadwal sholat bulanan dari laptop (Kemenag via myQuran), supaya HP memakai jadwal yang sama.
create table if not exists public.schedule (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  month       text not null check (month ~ '^\d{4}-\d{2}$'),
  place       text not null default '',
  days        jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (user_id, month)
);

create index if not exists tasks_user_updated on public.tasks (user_id, updated_at);
create index if not exists notes_user_updated on public.notes (user_id, updated_at);

-- ---------- Akses lewat API hanya untuk pengguna yang sudah login ----------
-- Ditulis eksplisit, supaya tetap jalan walau "Grant API access to new tables automatically" tidak dicentang.

revoke all on public.tasks, public.notes, public.schedule from anon;
grant select, insert, update, delete on public.tasks, public.notes, public.schedule to authenticated;

-- ---------- Hanya pemilik yang bisa membaca dan mengubah datanya ----------

alter table public.tasks enable row level security;
alter table public.notes enable row level security;
alter table public.schedule enable row level security;

drop policy if exists "pemilik" on public.tasks;
create policy "pemilik" on public.tasks
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "pemilik" on public.notes;
create policy "pemilik" on public.notes
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "pemilik" on public.schedule;
create policy "pemilik" on public.schedule
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------- Perubahan terbaru yang menang ----------
-- Kalau laptop dan HP mengubah hal yang sama saat salah satunya offline,
-- perubahan dengan updated_at lebih lama diabaikan, bukan menimpa yang lebih baru.

create or replace function public.keep_newest()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.updated_at < old.updated_at then
    return old;
  end if;
  new.user_id := old.user_id;
  return new;
end;
$$;

drop trigger if exists keep_newest on public.tasks;
create trigger keep_newest before update on public.tasks
  for each row execute function public.keep_newest();

drop trigger if exists keep_newest on public.notes;
create trigger keep_newest before update on public.notes
  for each row execute function public.keep_newest();

-- ---------- Realtime: perubahan langsung dikirim ke perangkat lain ----------

do $$
begin
  alter publication supabase_realtime add table public.tasks;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.notes;
exception when duplicate_object then null;
end $$;
