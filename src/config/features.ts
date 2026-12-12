/**
 * Saklar fitur yang sengaja dimatikan sementara.
 *
 * WALLET_ENABLED: Dompet toko & pencairan saldo. Aktif sejak pembayaran pembeli lewat Kroomoney
 * (saldo bertambah otomatis saat pesanan lunas). Butuh migrasi 20261212_withdrawal_payout_proof.sql
 * (mengembalikan izin request_withdrawal & menambah bukti transfer).
 */
export const WALLET_ENABLED = true;
