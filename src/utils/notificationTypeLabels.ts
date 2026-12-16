/** Nama jenis notifikasi (dua bahasa) untuk halaman pengaturan notifikasi. */
type Label = { id: string; en: string };

export const NOTIFICATION_TYPE_LABELS: Record<string, Label> = {
  order_new: { id: 'Pesanan baru', en: 'New order' },
  order_paid: { id: 'Pembayaran pesanan diterima', en: 'Order payment received' },
  order_cancelled: { id: 'Pesanan dibatalkan / kedaluwarsa', en: 'Order cancelled / expired' },
  stock_low: { id: 'Stok hampir habis', en: 'Low stock' },
  stock_out: { id: 'Stok habis', en: 'Out of stock' },
  subscription_expiring: { id: 'Paket langganan segera berakhir', en: 'Plan about to expire' },
  product_added: { id: 'Produk ditambahkan pengelola', en: 'Product added by a manager' },
  store_message: { id: 'Pesan untuk toko', en: 'Messages for your store' },
  community_joined: { id: 'Toko masuk komunitas', en: 'Store joined a community' },
  community_removed: { id: 'Toko dikeluarkan dari komunitas', en: 'Store removed from a community' },
  store_suspended: { id: 'Toko ditangguhkan', en: 'Store suspended' },
  store_unsuspended: { id: 'Toko diaktifkan kembali', en: 'Store reactivated' },
  governance_notice: { id: 'Pesan dari pengelola', en: 'Messages from your manager' },
  join_request_rejected: { id: 'Permintaan gabung ditolak', en: 'Join request rejected' },
  ticket_update: { id: 'Pembaruan tiket bantuan', en: 'Support ticket updates' },
  domain_status: { id: 'Status domain', en: 'Domain status' },
  withdrawal_status: { id: 'Status pencairan dana', en: 'Withdrawal status' },
  community_order_paid: { id: 'Pesanan lunas di toko binaan', en: 'Paid orders at member stores' },
  community_ticket_new: { id: 'Tiket baru dari toko binaan', en: 'New tickets from member stores' },
  community_anomaly: { id: 'Peringatan tata kelola komunitas', en: 'Community governance alerts' },
  community_store_added: { id: 'Toko binaan baru', en: 'New member store' },
  community_invoice_new: { id: 'Tagihan komunitas baru', en: 'New community invoice' },
  join_request_new: { id: 'Permintaan gabung komunitas', en: 'Community join requests' },
  agent_proposal_new: { id: 'Usulan baru dari Asisten AI', en: 'New AI Assistant proposals' },
  user_new: { id: 'Pengguna / merchant baru', en: 'New users / merchants' },
  ticket_new: { id: 'Tiket bantuan baru', en: 'New support tickets' },
  domain_request_new: { id: 'Pengajuan domain baru', en: 'New domain requests' },
  domain_payment_proof: { id: 'Bukti bayar domain', en: 'Domain payment proofs' },
  withdrawal_new: { id: 'Pengajuan pencairan dana', en: 'Withdrawal requests' },
  community_invoice_paid: { id: 'Tagihan komunitas lunas', en: 'Community invoice paid' },
  approval_overdue: { id: 'Antrean melewati batas waktu (SLA)', en: 'Overdue approval items (SLA)' },
  daily_report: { id: 'Laporan harian (07.00 WIB, in-app + email)', en: 'Daily report (07:00 WIB, in-app + email)' },
  anomaly_high: { id: 'Anomali tingkat tinggi', en: 'High-severity anomalies' },
  // Modul Komunitas
  portal_post_new: { id: 'Postingan baru di Portal Komunitas', en: 'New Community Portal posts' },
  portal_comment_new: { id: 'Komentar di postingan Portal Anda', en: 'Comments on your Portal posts' },
  curation_result: { id: 'Hasil kurasi produk dari komunitas', en: 'Product curation results from your community' },
};

export const notificationTypeLabel = (type: string, isEn: boolean) => {
  const l = NOTIFICATION_TYPE_LABELS[type];
  return l ? (isEn ? l.en : l.id) : type;
};
