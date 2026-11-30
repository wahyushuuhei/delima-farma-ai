// Tes akses lintas role untuk RLS konsultasi (Project B).
// Menjalankan supabase/schema.sql + supabase/migrations/*.sql di PGlite
// (Postgres in-process) dengan emulasi minimal Supabase: role anon &
// authenticated, schema auth, dan auth.uid() dari klaim JWT.
// Tidak ada koneksi ke Supabase mana pun.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const root = fileURLToPath(new URL('../../supabase/', import.meta.url));
const ids = {
  apoteker: '00000000-0000-0000-0000-00000000000a',
  dokter: '00000000-0000-0000-0000-00000000000d',
  owner: '00000000-0000-0000-0000-00000000000f',
  publik: '00000000-0000-0000-0000-000000000099', // akun hasil signup publik
  nonaktif: '00000000-0000-0000-0000-000000000098',
};
const TOKEN = 'a'.repeat(32);
let db;

async function as(role, uid, fn) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? '']);
  await db.exec(`set role ${role}`);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const rows = async (role, uid, sql, params) => (await as(role, uid, () => db.query(sql, params))).rows;
const denied = (role, uid, sql, params) =>
  assert.rejects(as(role, uid, () => db.query(sql, params)), /row-level security|permission denied/);

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
  `);
  await db.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
  for (const f of readdirSync(join(root, 'migrations')).sort())
    await db.exec(readFileSync(join(root, 'migrations', f), 'utf8'));
  for (const id of Object.values(ids)) await db.query('insert into auth.users values ($1)', [id]);
  await db.exec(`
    insert into staff (user_id, role) values
      ('${ids.apoteker}', 'apoteker'), ('${ids.dokter}', 'dokter'), ('${ids.owner}', 'owner');
    insert into staff (user_id, role, active) values ('${ids.nonaktif}', 'apoteker', false);
    insert into consultations (access_token, keluhan_utama, no_hp_pasien)
      values ('${TOKEN}', 'batuk tiga hari', '0800');
  `);
});

const insertConsult = (fields = {}) => {
  const row = { access_token: 'b'.repeat(32), keluhan_utama: 'pilek', status: 'baru', ...fields };
  const cols = Object.keys(row);
  return [`insert into consultations (${cols}) values (${cols.map((_, i) => '$' + (i + 1))})`, Object.values(row)];
};

test('anon tidak bisa membaca tabel consultations', async () => {
  assert.equal((await rows('anon', null, 'select * from consultations')).length, 0);
});

test('anon bisa mengirim konsultasi baru dengan status awal', async () => {
  await as('anon', null, () => db.query(...insertConsult()));
});

test('anon tidak bisa memalsukan status, jawaban, atau reviewer', async () => {
  await denied('anon', null, ...insertConsult({ access_token: 'c'.repeat(32), status: 'selesai' }));
  await denied('anon', null, ...insertConsult({ access_token: 'd'.repeat(32), jawaban: 'palsu' }));
  await denied('anon', null, ...insertConsult({ access_token: 'e'.repeat(32), reviewed_by: 'dokter' }));
});

test('anon ditolak untuk teks berlebihan dan token pendek', async () => {
  await denied('anon', null, ...insertConsult({ access_token: 'f'.repeat(32), keluhan_utama: 'x'.repeat(2001) }));
  await denied('anon', null, ...insertConsult({ access_token: 'short' }));
});

test('anon tidak bisa menulis consultation_messages', async () => {
  const [{ id }] = (await db.query('select id from consultations limit 1')).rows;
  await denied('anon', null,
    "insert into consultation_messages (consultation_id, sender, message) values ($1, 'pasien', 'hai')", [id]);
});

test('pasien membaca status sendiri hanya lewat token', async () => {
  const hit = await rows('anon', null, 'select * from get_consultation_status($1)', [TOKEN]);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].status, 'baru');
  assert.equal(Object.hasOwn(hit[0], 'no_hp_pasien'), false);
  assert.equal((await rows('anon', null, 'select * from get_consultation_status($1)', ['salah'])).length, 0);
});

test('akun signup publik (bukan staf) tidak melihat atau mengubah konsultasi', async () => {
  assert.equal((await rows('authenticated', ids.publik, 'select * from consultations')).length, 0);
  const res = await as('authenticated', ids.publik, () =>
    db.query("update consultations set jawaban = 'x'"));
  assert.equal(res.affectedRows, 0);
});

test('staf nonaktif dan owner tidak melihat data pasien', async () => {
  assert.equal((await rows('authenticated', ids.nonaktif, 'select * from consultations')).length, 0);
  assert.equal((await rows('authenticated', ids.owner, 'select * from consultations')).length, 0);
});

test('apoteker dan dokter aktif membaca dan menjawab konsultasi', async () => {
  for (const uid of [ids.apoteker, ids.dokter]) {
    assert.ok((await rows('authenticated', uid, 'select * from consultations')).length >= 1);
  }
  const res = await as('authenticated', ids.apoteker, () =>
    db.query("update consultations set jawaban = 'minum air', status = 'selesai' where access_token = $1", [TOKEN]));
  assert.equal(res.affectedRows, 1);
});

test('tidak ada yang bisa menghapus konsultasi lewat API', async () => {
  const res = await as('authenticated', ids.dokter, () => db.query('delete from consultations'));
  assert.equal(res.affectedRows, 0);
});

test('pengguna tidak bisa menaikkan role-nya sendiri', async () => {
  await denied('authenticated', ids.publik,
    "insert into staff (user_id, role) values ($1, 'dokter')", [ids.publik]);
  await denied('authenticated', ids.apoteker, "update staff set role = 'dokter'");
  const own = await rows('authenticated', ids.apoteker, 'select * from staff');
  assert.equal(own.length, 1, 'staf hanya melihat barisnya sendiri');
});

test('hanya dokter yang boleh mengubah daftar red flag', async () => {
  await denied('authenticated', ids.apoteker,
    "insert into red_flag_rules (keyword) values ('uji apoteker')");
  await as('authenticated', ids.dokter, () =>
    db.query("insert into red_flag_rules (keyword) values ('uji dokter')"));
  assert.ok((await rows('anon', null, 'select * from red_flag_rules')).length > 0, 'anon tetap membaca rule aktif');
});
