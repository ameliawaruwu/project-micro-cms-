import { formatRupiah } from './formatters';
import { anomalyTitle, QUEUE_TYPE_LABELS } from '../pages/admin/governanceText';

/**
 * Laporan ringkasan tata kelola (GET /api/governance/report).
 * Struktur ini dipakai bersama oleh email laporan (server), ekspor PDF, dan ekspor CSV/Excel,
 * sehingga isi laporan selalu sama di semua format. Teks disusun per bahasa di sini.
 */
export interface GovernanceReport {
  generatedAt: string;
  days: number;
  scope: { communityId: string | null; platform: boolean };
  summary: {
    stores_total: number;
    stores_published: number;
    stores_suspended: number;
    stores_active: number;
    orders: number;
    orders_prev: number;
    orders_paid: number;
    orders_cancelled: number;
    gmv: number;
    gmv_prev: number;
    avg_order_value: number;
    products_out_of_stock: number;
  };
  anomalies: {
    total: number;
    high: number;
    medium: number;
    low: number;
    top: { code: string; severity: string; storeName: string | null }[];
  };
  approvals: { total: number; overdue: number; byType: Record<string, number> };
  payments: { paid: number; awaiting: number; expired: number; failed: number; codUnpaid: number; paidAmount: number; awaitingAmount: number };
  tickets: { opened: number; resolved: number; open_now: number; overdue_now: number; median_resolution_hours: number | null };
  topStores: { storeName: string; orders: number; gmv: number }[];
  communities: { communityName: string | null; stores: number; activeStores: number; orders: number; gmv: number; expiredPayments: number }[];
}

export type ReportSection = { title: string; head?: string[]; rows: (string | number)[][] };

const n = (v: unknown) => Number(v) || 0;

function change(cur: number, prev: number, isEn: boolean): string {
  if (!prev) return cur ? (isEn ? 'new' : 'baru') : '0%';
  const pct = Math.round(((cur - prev) / prev) * 100);
  return `${pct > 0 ? '+' : ''}${pct}%`;
}

export function reportTitle(r: GovernanceReport, isEn: boolean): string {
  return isEn ? `LapakQ Governance Report · last ${r.days} days` : `Laporan Tata Kelola LapakQ · ${r.days} hari terakhir`;
}

export function reportDateText(r: GovernanceReport, isEn: boolean): string {
  const d = new Date(r.generatedAt);
  return d.toLocaleString(isEn ? 'en-US' : 'id-ID', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) + ' WIB';
}

/** Isi laporan sebagai bagian-bagian tabel. */
export function reportSections(r: GovernanceReport, isEn: boolean): ReportSection[] {
  const s = r.summary;
  const L = (id: string, en: string) => (isEn ? en : id);
  const sections: ReportSection[] = [
    {
      title: L('Ringkasan', 'Summary'),
      head: [L('Metrik', 'Metric'), L('Nilai', 'Value'), L('vs periode lalu', 'vs previous period')],
      rows: [
        [L('GMV lunas', 'Paid GMV'), formatRupiah(n(s.gmv)), change(n(s.gmv), n(s.gmv_prev), isEn)],
        [L('Pesanan', 'Orders'), n(s.orders), change(n(s.orders), n(s.orders_prev), isEn)],
        [L('Pesanan lunas', 'Paid orders'), n(s.orders_paid), ''],
        [L('Pesanan dibatalkan', 'Cancelled orders'), n(s.orders_cancelled), ''],
        [L('Rata-rata nilai pesanan', 'Average order value'), formatRupiah(n(s.avg_order_value)), ''],
        [L('Toko aktif bertransaksi / total', 'Transacting stores / total'), `${n(s.stores_active)} / ${n(s.stores_total)}`, ''],
        [L('Toko terbit / disuspend', 'Published / suspended stores'), `${n(s.stores_published)} / ${n(s.stores_suspended)}`, ''],
        [L('Produk stok habis', 'Out-of-stock products'), n(s.products_out_of_stock), ''],
      ],
    },
    {
      title: L('Peringatan dini (anomali)', 'Early warnings (anomalies)'),
      head: [L('Tingkat', 'Severity'), L('Peringatan', 'Warning'), L('Toko', 'Store')],
      rows: [
        [L('Ringkasan', 'Overview'), L(`${r.anomalies.total} temuan`, `${r.anomalies.total} findings`), L(`tinggi ${r.anomalies.high} · sedang ${r.anomalies.medium} · rendah ${r.anomalies.low}`, `high ${r.anomalies.high} · medium ${r.anomalies.medium} · low ${r.anomalies.low}`)],
        ...r.anomalies.top.map((a) => [
          a.severity === 'high' ? L('Tinggi', 'High') : a.severity === 'medium' ? L('Sedang', 'Medium') : L('Rendah', 'Low'),
          anomalyTitle(a.code, isEn),
          a.storeName || '-',
        ]),
      ],
    },
    {
      title: L('Antrean persetujuan', 'Approval queue'),
      head: [L('Jenis', 'Type'), L('Jumlah', 'Count')],
      rows: [
        [L('Total menunggu', 'Total waiting'), r.approvals.total],
        [L('Melewati SLA', 'Past SLA'), r.approvals.overdue],
        ...Object.entries(r.approvals.byType).map(([t, c]) => {
          const pair = (QUEUE_TYPE_LABELS as Record<string, [string, string] | undefined>)[t];
          return [pair ? (isEn ? pair[1] : pair[0]) : t, c];
        }),
      ],
    },
    {
      title: L('Rekonsiliasi pembayaran', 'Payment reconciliation'),
      head: [L('Status', 'Status'), L('Jumlah', 'Count'), L('Nominal', 'Amount')],
      rows: [
        [L('Lunas', 'Paid'), n(r.payments.paid), formatRupiah(n(r.payments.paidAmount))],
        [L('Menunggu pembayaran', 'Awaiting payment'), n(r.payments.awaiting), formatRupiah(n(r.payments.awaitingAmount))],
        [L('Kedaluwarsa', 'Expired'), n(r.payments.expired), ''],
        [L('Gagal', 'Failed'), n(r.payments.failed), ''],
        [L('COD belum dibayar', 'Unpaid COD'), n(r.payments.codUnpaid), ''],
      ],
    },
    {
      title: L('Tiket bantuan', 'Support tickets'),
      head: [L('Metrik', 'Metric'), L('Nilai', 'Value')],
      rows: [
        [L('Dibuka', 'Opened'), n(r.tickets.opened)],
        [L('Selesai', 'Resolved'), n(r.tickets.resolved)],
        [L('Masih terbuka', 'Still open'), n(r.tickets.open_now)],
        [L('Terlambat (>72 jam)', 'Overdue (>72 h)'), n(r.tickets.overdue_now)],
        [L('Median waktu selesai', 'Median resolution time'), r.tickets.median_resolution_hours == null ? '-' : L(`${r.tickets.median_resolution_hours} jam`, `${r.tickets.median_resolution_hours} h`)],
      ],
    },
  ];
  if (r.topStores.length) {
    sections.push({
      title: L('Toko teratas (GMV lunas)', 'Top stores (paid GMV)'),
      head: [L('Toko', 'Store'), L('Pesanan', 'Orders'), 'GMV'],
      rows: r.topStores.map((t) => [t.storeName, n(t.orders), formatRupiah(n(t.gmv))]),
    });
  }
  if (r.communities.length > 1) {
    sections.push({
      title: L('Perbandingan komunitas', 'Community comparison'),
      head: [L('Komunitas', 'Community'), L('Toko aktif / total', 'Active / total stores'), L('Pesanan', 'Orders'), 'GMV', L('Bayar kedaluwarsa', 'Expired payments')],
      rows: r.communities.map((c) => [c.communityName || L('Toko mandiri', 'Independent stores'), `${n(c.activeStores)} / ${n(c.stores)}`, n(c.orders), formatRupiah(n(c.gmv)), n(c.expiredPayments)]),
    });
  }
  return sections;
}

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Badan email HTML laporan (nilai di-escape; nama toko adalah data pengguna). */
export function reportEmailHtml(r: GovernanceReport, isEn: boolean, appUrl: string): string {
  const sections = reportSections(r, isEn)
    .map(
      (sec) => `
      <h3 style="margin:20px 0 8px;font-size:14px;color:#66000E">${esc(sec.title)}</h3>
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        ${sec.head ? `<tr>${sec.head.map((h) => `<th style="text-align:left;padding:6px;border-bottom:1px solid #e5e7eb;color:#6b7280">${esc(h)}</th>`).join('')}</tr>` : ''}
        ${sec.rows.map((row) => `<tr>${row.map((c) => `<td style="padding:6px;border-bottom:1px solid #f3f4f6">${esc(c)}</td>`).join('')}</tr>`).join('')}
      </table>`
    )
    .join('');
  return `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1f1f1f">
    <h2 style="font-size:18px;margin:0 0 4px">${esc(reportTitle(r, isEn))}</h2>
    <p style="font-size:12px;color:#6b7280;margin:0">${esc(reportDateText(r, isEn))}</p>
    ${sections}
    <p style="font-size:12px;margin-top:24px"><a href="${esc(appUrl)}/admin" style="color:#66000E">${isEn ? 'Open the LapakQ admin dashboard' : 'Buka dashboard admin LapakQ'}</a></p>
    <p style="font-size:11px;color:#9ca3af">${
      isEn
        ? 'Sent automatically by the LapakQ governance assistant. You can turn off this report in notification settings.'
        : 'Dikirim otomatis oleh asisten pengelola LapakQ. Laporan ini bisa dimatikan di pengaturan notifikasi.'
    }</p>
  </div>`;
}

/** CSV (dibuka langsung oleh Excel; BOM agar huruf non-ASCII terbaca). */
export function reportCsv(r: GovernanceReport, isEn: boolean): string {
  const cell = (v: unknown) => {
    const s = String(v ?? '');
    // Cegah formula injection di Excel.
    const safe = /^(?:[=+@\t\r]|-(?!\d))/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines: string[] = [cell(reportTitle(r, isEn)), cell(reportDateText(r, isEn)), ''];
  for (const sec of reportSections(r, isEn)) {
    lines.push(cell(sec.title));
    if (sec.head) lines.push(sec.head.map(cell).join(';'));
    for (const row of sec.rows) lines.push(row.map(cell).join(';'));
    lines.push('');
  }
  return '﻿' + lines.join('\r\n');
}
