/**
 * Tindakan agen AI pengelola selain membaca data (khusus super admin).
 *
 * Tingkatan otonomi:
 * - Tindakan ringan (pesan in-app/email ke merchant, balas tiket): agen menyiapkan DRAF lewat
 *   tool, server menyimpannya sebagai token sekali pakai (15 menit, terikat ke pengguna), lalu
 *   panel menampilkan kartu konfirmasi. Tindakan baru dijalankan saat super admin menekan
 *   "Kirim" (POST /agent/actions/:token/confirm). Agen tidak pernah bisa mengirim sendiri,
 *   jadi instruksi tersembunyi di data (prompt injection) tidak bisa memicu email.
 * - Laporan: dibuat langsung (hanya membaca); dikirim ke email super admin sendiri.
 * - Tindakan berat (suspend, keputusan antrean, selesaikan tiket): tetap lewat Antrean
 *   Persetujuan (admin_agent_proposals) di backend/governanceAgent.ts.
 *
 * Semua tindakan tercatat di admin_audit_log dengan source = 'agent'.
 */
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { pool, safeIdentifier } from './publicApiController';
import { sendMail, MailerNotConfiguredError, RecipientUndeliverableError } from './mailer';
import {
  requireGovernance,
  fail,
  hitLimit,
  withAuditTx,
  listApprovals,
  getSummary,
  getAnomalies,
  getPaymentReconciliation,
  getTicketStats,
  getTopStores,
  getCommunityComparison,
  type GovScope,
} from './governanceController';
import { reportEmailHtml, reportTitle, type GovernanceReport } from '../src/utils/governanceReport';

const ACTION_TTL_MS = 15 * 60_000;
const EMAILS_PER_HOUR = 20;
const REPORT_EMAILS_PER_HOUR = 5;
const APP_URL = () => (process.env.APP_URL || 'https://lapakq.com').replace(/\/$/, '');

export class ActionError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** Bersihkan teks bebas: buang karakter kontrol, batasi panjang. */
const clean = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

// ---------------------------------------------------------------------------
// Tindakan ringan: draf → konfirmasi satu klik
// ---------------------------------------------------------------------------
export type DirectKind = 'message_merchant' | 'reply_ticket';
export type MessageChannel = 'in_app' | 'email' | 'both';

export type DirectActionPreview = {
  kind: DirectKind;
  storeId: string | null;
  storeName: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
  channel: MessageChannel | null;
  subject: string | null;
  message: string;
};

type PendingAction = { userId: string; preview: DirectActionPreview; expires: number };
const pendingActions = new Map<string, PendingAction>();

function sweepExpired() {
  const now = Date.now();
  for (const [k, v] of pendingActions) if (v.expires < now) pendingActions.delete(k);
}

/** Dipanggil tool agen. Mengembalikan draf + token; belum ada yang dijalankan. */
export async function prepareDirectAction(
  scope: GovScope,
  kind: DirectKind,
  args: Record<string, any>
): Promise<{ token: string; preview: DirectActionPreview } | { error: string }> {
  if (!scope.isAdmin) return { error: 'not_allowed_for_role' };
  if (hitLimit(`agent-prepare:${scope.user.id}`, 40, 3_600_000)) return { error: 'rate_limited' };
  sweepExpired();

  let preview: DirectActionPreview;
  if (kind === 'message_merchant') {
    const storeId = String(args.store_id || '');
    if (!safeIdentifier(storeId)) return { error: 'invalid_store_id' };
    const s = await pool.query(
      `SELECT s.id, s.name, s.user_id, (u.email IS NOT NULL AND u.email <> '') AS has_email
         FROM stores s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = $1`,
      [storeId]
    );
    const store = s.rows[0];
    if (!store?.user_id) return { error: 'store_not_found' };
    const channel: MessageChannel = ['in_app', 'email', 'both'].includes(args.channel) ? args.channel : 'in_app';
    if (channel !== 'in_app' && !store.has_email) return { error: 'merchant_has_no_email' };
    const subject = clean(args.subject, 120);
    const message = clean(args.message, 2000);
    if (message.length < 10) return { error: 'message_required' };
    if (channel !== 'in_app' && subject.length < 3) return { error: 'subject_required' };
    preview = { kind, storeId, storeName: store.name, ticketId: null, ticketNumber: null, channel, subject: subject || null, message };
  } else if (kind === 'reply_ticket') {
    const ticketId = String(args.ticket_id || '');
    if (!safeIdentifier(ticketId)) return { error: 'invalid_ticket_id' };
    const t = await pool.query(`SELECT id, ticket_number, store_id, store_name FROM support_tickets WHERE id = $1 AND status <> 'resolved'`, [ticketId]);
    if (!t.rows[0]) return { error: 'ticket_not_open' };
    const message = clean(args.response, 2000);
    if (message.length < 10) return { error: 'response_required' };
    preview = {
      kind,
      storeId: t.rows[0].store_id || null,
      storeName: t.rows[0].store_name || null,
      ticketId,
      ticketNumber: t.rows[0].ticket_number || null,
      channel: null,
      subject: null,
      message,
    };
  } else {
    return { error: 'invalid_action' };
  }

  const token = crypto.randomBytes(18).toString('base64url');
  pendingActions.set(token, { userId: scope.user.id, preview, expires: Date.now() + ACTION_TTL_MS });
  return { token, preview };
}

function merchantEmailHtml(storeName: string, subject: string, message: string) {
  const body = esc(message).replace(/\n/g, '<br/>');
  return `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#1f1f1f">
    <h2 style="font-size:17px;margin:0 0 12px">${esc(subject)}</h2>
    <p style="font-size:12px;color:#6b7280;margin:0 0 16px">Untuk / To: ${esc(storeName)}</p>
    <div style="font-size:14px;line-height:1.6">${body}</div>
    <p style="font-size:12px;margin-top:24px">Salam,<br/>Tim Pengelola LapakQ</p>
    <p style="font-size:11px;color:#9ca3af"><a href="${esc(APP_URL())}/dashboard" style="color:#66000E">${esc(APP_URL())}</a></p>
  </div>`;
}

/** Jalankan draf yang sudah dikonfirmasi super admin (token sekali pakai). */
export async function confirmDirectAction(scope: GovScope, token: string): Promise<{ status: string; emailed?: boolean; notified?: boolean }> {
  const entry = pendingActions.get(token);
  if (!entry || entry.expires < Date.now() || entry.userId !== scope.user.id) {
    throw new ActionError(404, 'action_expired', 'Draf tindakan sudah kedaluwarsa atau tidak ditemukan.');
  }
  if (!scope.isAdmin) throw new ActionError(403, 'forbidden', 'Hanya super admin.');
  pendingActions.delete(token);
  const p = entry.preview;
  const actor = scope.user.id;
  const reason = 'Dikonfirmasi dari Asisten AI';

  if (p.kind === 'message_merchant') {
    const owner = await pool.query(
      'SELECT s.name, s.user_id, u.email FROM stores s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = $1',
      [p.storeId]
    );
    const row = owner.rows[0];
    if (!row?.user_id) throw new ActionError(404, 'store_not_found', 'Toko tidak ditemukan.');
    let emailed = false;
    if (p.channel === 'email' || p.channel === 'both') {
      if (!row.email) throw new ActionError(409, 'merchant_has_no_email', 'Merchant tidak punya email.');
      if (hitLimit(`agent-mail:${actor}`, EMAILS_PER_HOUR, 3_600_000)) throw new ActionError(429, 'rate_limited', 'Batas email per jam tercapai.');
      try {
        await sendMail(row.email, `[LapakQ] ${p.subject || 'Pesan dari pengelola'}`, merchantEmailHtml(row.name || '-', p.subject || '', p.message));
        emailed = true;
      } catch (err: any) {
        if (err instanceof MailerNotConfiguredError) throw new ActionError(503, 'mailer_not_configured', 'SMTP belum dikonfigurasi.');
        if (err instanceof RecipientUndeliverableError) throw new ActionError(422, 'email_undeliverable', 'Alamat email merchant tidak bisa menerima email.');
        console.error('[agent action] email gagal:', err?.message);
        throw new ActionError(502, 'email_failed', 'Email gagal dikirim.');
      }
    }
    const notify = p.channel === 'in_app' || p.channel === 'both';
    await withAuditTx(actor, reason, 'agent', async (c) => {
      if (notify) {
        await c.query(
          `SELECT app_private.notify_user($1, 'governance_notice', 'Pesan dari pengelola', $2, 'beranda', $3, $4::jsonb)`,
          [row.user_id, p.message.slice(0, 500), p.storeId, JSON.stringify({ message: p.message.slice(0, 500), store: row.name })]
        );
      }
      // Isi pesan tidak disalin ke log (cukup kanal, subjek, panjang).
      await c.query('SELECT app_private.audit_write($1, $2, $3, $4, NULL, NULL, $5::jsonb, NULL)', [
        'agent.message_sent', 'store', p.storeId, p.storeId,
        JSON.stringify({ channel: p.channel, subject: p.subject, length: p.message.length, emailed, notified: notify }),
      ]);
    });
    return { status: 'sent', emailed, notified: notify };
  }

  if (p.kind === 'reply_ticket') {
    const handler = await pool.query('SELECT coalesce(name, email) AS n FROM users WHERE id = $1', [actor]);
    await withAuditTx(actor, reason, 'agent', async (c) => {
      const r = await c.query(
        `UPDATE support_tickets
            SET admin_response = $2, handled_by = $3,
                status = CASE WHEN status = 'pending' THEN 'in_progress' ELSE status END
          WHERE id = $1 AND status <> 'resolved' RETURNING id`,
        [p.ticketId, p.message, handler.rows[0]?.n || 'Super Admin']
      );
      if (!r.rows[0]) throw new ActionError(409, 'ticket_closed', 'Tiket sudah selesai atau tidak ditemukan.');
    });
    return { status: 'replied' };
  }

  throw new ActionError(400, 'invalid_action', 'Jenis tindakan tidak dikenal.');
}

export function cancelDirectAction(scope: GovScope, token: string): boolean {
  const entry = pendingActions.get(token);
  if (!entry || entry.userId !== scope.user.id) return false;
  pendingActions.delete(token);
  return true;
}

// ---------------------------------------------------------------------------
// Laporan ringkasan
// ---------------------------------------------------------------------------
export async function buildGovernanceReport(scope: GovScope, days: number): Promise<GovernanceReport> {
  const community = scope.communityId;
  const [summary, anomalies, approvals, payments, tickets, topStores, communities] = await Promise.all([
    getSummary(community, days),
    getAnomalies(community),
    listApprovals(scope),
    getPaymentReconciliation(community, days),
    getTicketStats(community, days),
    getTopStores(community, days, 5),
    getCommunityComparison(scope, days),
  ]);
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const byType: Record<string, number> = {};
  for (const i of approvals) byType[i.type] = (byType[i.type] || 0) + 1;
  const t = payments.totals as any;
  return {
    generatedAt: new Date().toISOString(),
    days,
    scope: { communityId: community, platform: !community },
    summary: summary as any,
    anomalies: {
      total: anomalies.length,
      high: anomalies.filter((a) => a.severity === 'high').length,
      medium: anomalies.filter((a) => a.severity === 'medium').length,
      low: anomalies.filter((a) => a.severity === 'low').length,
      top: [...anomalies]
        .sort((a, b) => rank[a.severity] - rank[b.severity])
        .slice(0, 8)
        .map((a) => ({ code: a.code, severity: a.severity, storeName: a.storeName })),
    },
    approvals: { total: approvals.length, overdue: approvals.filter((i) => i.overdue).length, byType },
    payments: {
      paid: Number(t?.paid) || 0,
      awaiting: Number(t?.awaiting) || 0,
      expired: Number(t?.expired) || 0,
      failed: Number(t?.failed) || 0,
      codUnpaid: Number(t?.codUnpaid) || 0,
      paidAmount: Number(t?.paidAmount) || 0,
      awaitingAmount: Number(t?.awaitingAmount) || 0,
    },
    tickets: {
      opened: Number(tickets?.opened) || 0,
      resolved: Number(tickets?.resolved) || 0,
      open_now: Number(tickets?.open_now) || 0,
      overdue_now: Number(tickets?.overdue_now) || 0,
      median_resolution_hours: tickets?.median_resolution_hours ?? null,
    },
    topStores: topStores.map((s) => ({ storeName: s.storeName, orders: s.orders, gmv: s.gmv })),
    communities: communities.map((c) => ({
      communityName: c.communityName,
      stores: c.stores,
      activeStores: c.activeStores,
      orders: c.orders,
      gmv: c.gmv,
      expiredPayments: c.expiredPayments,
    })),
  };
}

/** Kirim laporan ke email pengguna sendiri (alamat diambil dari database, bukan dari browser). */
export async function emailReportToUser(userId: string, report: GovernanceReport, isEn: boolean): Promise<void> {
  const u = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
  const email = u.rows[0]?.email;
  if (!email) throw new ActionError(409, 'no_email', 'Akun tidak punya email.');
  try {
    await sendMail(email, `[LapakQ] ${reportTitle(report, isEn)}`, reportEmailHtml(report, isEn, APP_URL()));
  } catch (err: any) {
    if (err instanceof MailerNotConfiguredError) throw new ActionError(503, 'mailer_not_configured', 'SMTP belum dikonfigurasi.');
    if (err instanceof RecipientUndeliverableError) throw new ActionError(422, 'email_undeliverable', 'Alamat email akun tidak bisa menerima email.');
    console.error('[report] email gagal:', err?.message);
    throw new ActionError(502, 'email_failed', 'Email gagal dikirim.');
  }
}

const clampDays = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : 7;
};

// ---------------------------------------------------------------------------
// Router (dipasang di /api/governance)
// ---------------------------------------------------------------------------
export function createAgentActionsRouter() {
  const router = Router();
  const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

  const handleError = (res: Response, err: any, label: string) => {
    if (err instanceof ActionError) return fail(res, err.status, err.code, err.message);
    console.error(`[governance ${label}]`, err?.message);
    return fail(res, 500, 'server_error', 'Permintaan gagal.');
  };

  router.post('/agent/actions/:token/confirm', async (req: Request, res: Response) => {
    const scope = await requireGovernance(req, res);
    if (!scope) return;
    if (hitLimit(`agent-confirm:${scope.user.id}`, 30)) return fail(res, 429, 'rate_limited', 'Terlalu banyak permintaan.');
    const token = String(req.params.token || '');
    if (!TOKEN_RE.test(token)) return fail(res, 400, 'invalid_input', 'Token tidak valid.');
    try {
      return res.json({ success: true, ...(await confirmDirectAction(scope, token)) });
    } catch (err) {
      return handleError(res, err, 'agent confirm');
    }
  });

  router.post('/agent/actions/:token/cancel', async (req: Request, res: Response) => {
    const scope = await requireGovernance(req, res);
    if (!scope) return;
    const token = String(req.params.token || '');
    if (!TOKEN_RE.test(token)) return fail(res, 400, 'invalid_input', 'Token tidak valid.');
    cancelDirectAction(scope, token);
    return res.json({ success: true });
  });

  router.get('/report', async (req: Request, res: Response) => {
    const scope = await requireGovernance(req, res);
    if (!scope) return;
    if (!scope.isAdmin) return fail(res, 403, 'forbidden', 'Hanya super admin.');
    if (hitLimit(`report:${scope.user.id}`, 20)) return fail(res, 429, 'rate_limited', 'Terlalu banyak permintaan.');
    try {
      return res.json({ success: true, report: await buildGovernanceReport(scope, clampDays(req.query.days)) });
    } catch (err) {
      return handleError(res, err, 'GET /report');
    }
  });

  router.post('/report/email', async (req: Request, res: Response) => {
    const scope = await requireGovernance(req, res);
    if (!scope) return;
    if (!scope.isAdmin) return fail(res, 403, 'forbidden', 'Hanya super admin.');
    if (hitLimit(`report-mail:${scope.user.id}`, REPORT_EMAILS_PER_HOUR, 3_600_000)) return fail(res, 429, 'rate_limited', 'Batas email laporan per jam tercapai.');
    try {
      const report = await buildGovernanceReport(scope, clampDays(req.body?.days));
      await emailReportToUser(scope.user.id, report, req.body?.language === 'en');
      return res.json({ success: true });
    } catch (err) {
      return handleError(res, err, 'POST /report/email');
    }
  });

  return router;
}
