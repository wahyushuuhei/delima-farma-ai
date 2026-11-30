-- ============================================================================
-- Migration 001 — otorisasi staf berbasis tabel `staff`
--
-- Tujuan:
--   1. Role staf TIDAK lagi diturunkan dari "sudah login" (role Postgres
--      `authenticated`). Akun hasil signup publik tidak punya akses apa pun.
--   2. Role disimpan di tabel `staff` yang hanya bisa diubah lewat SQL Editor /
--      service role — pengguna tidak bisa mengubah role-nya sendiri
--      (berbeda dengan auth user_metadata yang bisa diubah via updateUser()).
--   3. Data konsultasi pasien hanya untuk apoteker & dokter aktif.
--   4. Insert anon dipersempit: hanya status awal, tanpa jawaban/reviewer,
--      panjang teks dibatasi. Anon tidak lagi bisa menulis consultation_messages.
--
-- JANGAN dijalankan ke database production tanpa persetujuan Owner.
-- Urutan go-live ada di docs/SECURITY-RLS.md.
-- ============================================================================

-- --- tabel staff -----------------------------------------------------------
create table if not exists public.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('apoteker', 'dokter', 'owner')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.staff enable row level security;
revoke all on public.staff from anon, authenticated;
grant select on public.staff to authenticated;

drop policy if exists "staff read own row" on public.staff;
create policy "staff read own row"
  on public.staff for select
  to authenticated
  using (user_id = auth.uid());
-- Sengaja tidak ada policy insert/update/delete: perubahan role hanya lewat
-- SQL Editor (role postgres) atau service role di sisi server.

create or replace function public.current_staff_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.staff
  where user_id = auth.uid() and active
  limit 1;
$$;

revoke all on function public.current_staff_role() from public;
grant execute on function public.current_staff_role() to authenticated;

-- --- consultations ---------------------------------------------------------
drop policy if exists "staff full access consultations" on consultations;
drop policy if exists "clinical staff read consultations" on consultations;
drop policy if exists "clinical staff update consultations" on consultations;

create policy "clinical staff read consultations"
  on consultations for select
  to authenticated
  using (public.current_staff_role() in ('apoteker', 'dokter'));

create policy "clinical staff update consultations"
  on consultations for update
  to authenticated
  using (public.current_staff_role() in ('apoteker', 'dokter'))
  with check (public.current_staff_role() in ('apoteker', 'dokter'));
-- Tidak ada policy DELETE: data rekam konsultasi tidak dihapus lewat API.

drop policy if exists "anon can insert consultation" on consultations;
create policy "anon can insert consultation"
  on consultations for insert
  to anon
  with check (
    status in ('baru', 'red_flag_darurat')
    and reviewed_by is null
    and jawaban is null
    and reviewed_at is null
    and char_length(access_token) between 32 and 128
    and char_length(keluhan_utama) between 1 and 2000
    and char_length(coalesce(nama_pasien, '')) <= 120
    and char_length(coalesce(no_hp_pasien, '')) <= 32
    and char_length(coalesce(durasi_keluhan, '')) <= 200
    and char_length(coalesce(gejala_penyerta, '')) <= 2000
    and char_length(coalesce(red_flag_reason, '')) <= 500
  );

-- --- consultation_messages -------------------------------------------------
drop policy if exists "anon can insert message" on consultation_messages;
drop policy if exists "staff full access messages" on consultation_messages;
drop policy if exists "clinical staff read messages" on consultation_messages;
drop policy if exists "clinical staff write messages" on consultation_messages;

create policy "clinical staff read messages"
  on consultation_messages for select
  to authenticated
  using (public.current_staff_role() in ('apoteker', 'dokter'));

create policy "clinical staff write messages"
  on consultation_messages for insert
  to authenticated
  with check (
    public.current_staff_role() in ('apoteker', 'dokter')
    and sender in ('apoteker', 'dokter', 'sistem')
  );

-- --- red_flag_rules --------------------------------------------------------
-- Anon tetap boleh membaca rule aktif (dipakai deteksi di browser).
drop policy if exists "staff full access rules" on red_flag_rules;
drop policy if exists "clinical staff read rules" on red_flag_rules;
drop policy if exists "doctor manage rules" on red_flag_rules;

create policy "clinical staff read rules"
  on red_flag_rules for select
  to authenticated
  using (public.current_staff_role() in ('apoteker', 'dokter'));

-- Daftar red flag adalah materi klinis: hanya dokter yang boleh mengubah.
create policy "doctor manage rules"
  on red_flag_rules for all
  to authenticated
  using (public.current_staff_role() = 'dokter')
  with check (public.current_staff_role() = 'dokter');
