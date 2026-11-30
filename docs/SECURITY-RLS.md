# Otorisasi staf konsultasi — panduan penerapan

Perubahan: `supabase/migrations/001_staff_role_rls.sql`. Tes: `tests/rls/` (PGlite, tanpa koneksi ke Supabase).

```bash
cd tests/rls && npm install && npm test
```

## Model akses

| Peran | consultations | consultation_messages | red_flag_rules | staff |
|---|---|---|---|---|
| anon (pasien) | insert status awal saja; baca lewat `get_consultation_status(token)` | — | baca rule aktif | — |
| authenticated tanpa baris `staff` (mis. hasil signup) | — | — | — | — |
| `apoteker` aktif | baca, update | baca, tulis | baca | baca baris sendiri |
| `dokter` aktif | baca, update | baca, tulis | baca, kelola | baca baris sendiri |
| `owner` | — (bukan data bisnis) | — | — | baca baris sendiri |

Role disimpan di tabel `staff`, bukan `user_metadata`, sehingga pengguna tidak bisa mengubah role sendiri. Baris `staff` hanya diubah lewat SQL Editor atau service role.

## Urutan penerapan (butuh persetujuan Owner — jangan lewati)

1. Supabase Dashboard → Authentication → Sign In / Providers: **matikan "Allow new users to sign up"**. Langkah ini aman dilakukan lebih dulu dan tidak mengganggu login staf yang sudah ada.
2. Uji migrasi di project/branch non-produksi: jalankan `schema.sql` lalu `migrations/001_staff_role_rls.sql`, buat akun uji per role, cek `admin.html`.
3. Di produksi, **sebelum** migrasi: siapkan baris `staff` untuk setiap apoteker/dokter yang sah (`insert into staff (user_id, role) values ('<uuid dari auth.users>', 'apoteker');`). Tanpa langkah ini, dashboard staf akan kosong setelah migrasi.
4. Jalankan migrasi di SQL Editor produksi.
5. Verifikasi: login apoteker melihat antrean; kirim konsultasi uji dari `index.html`; cek status lewat link token.
6. Audit: Authentication → Users — hapus atau nonaktifkan akun yang bukan staf.

Rollback: policy lama ada di `schema.sql`; menjalankan ulang bagian RLS `schema.sql` mengembalikan perilaku sebelumnya (tidak disarankan — membuka kembali akses).
