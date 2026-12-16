/**
 * Tes penyamar data pribadi Asisten Belanja Komunitas.
 * Jalankan: npx tsx --test backend/personalDataMask.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPersonalData } from './personalDataMask';

test('email disamarkan', () => {
  const r = maskPersonalData('Kirim ke budi.santoso@gmail.com ya');
  assert.equal(r.text, 'Kirim ke [EMAIL DISAMARKAN] ya');
  assert.equal(r.counts.email, 1);
});

test('nomor HP dengan berbagai format disamarkan', () => {
  for (const hp of ['081234567890', '+6281234567890', '6281234567890', '0812-3456-7890', '0812 3456 7890']) {
    const r = maskPersonalData(`HP saya ${hp}.`);
    assert.equal(r.text, 'HP saya [NOMOR HP DISAMARKAN].', hp);
    assert.equal(r.counts.phone, 1, hp);
  }
});

test('NIK 16 digit disamarkan sebagai NIK, bukan rekening', () => {
  const r = maskPersonalData('NIK 3273012345678901');
  assert.equal(r.text, 'NIK [NIK DISAMARKAN]');
  assert.deepEqual(r.counts, { email: 0, phone: 0, nik: 1, account: 0 });
});

test('nomor rekening/kartu disamarkan', () => {
  const r = maskPersonalData('Rekening BCA 1234567890 dan kartu 4111 1111 1111 1111');
  assert.equal(r.text, 'Rekening BCA [NOMOR REKENING/KARTU DISAMARKAN] dan kartu [NOMOR REKENING/KARTU DISAMARKAN]');
  assert.equal(r.counts.account, 2);
});

test('harga dengan titik ribuan tidak disamarkan', () => {
  const text = 'Paket di bawah Rp1.500.000.000 atau Rp100.000';
  const r = maskPersonalData(text);
  assert.equal(r.text, text);
  assert.deepEqual(r.counts, { email: 0, phone: 0, nik: 0, account: 0 });
});

test('angka pendek dan teks biasa tidak berubah', () => {
  const text = 'Susun 5 produk unggulan di bawah Rp100000 untuk tanggal 2026-12-16.';
  const r = maskPersonalData(text);
  assert.equal(r.text, text);
  assert.deepEqual(r.counts, { email: 0, phone: 0, nik: 0, account: 0 });
});

test('beberapa jenis sekaligus dihitung terpisah', () => {
  const r = maskPersonalData('a@b.co, 081234567890, 3273012345678901');
  assert.deepEqual(r.counts, { email: 1, phone: 1, nik: 1, account: 0 });
});
