import { sessionHeaders } from './supabaseClient';

/** Modul Pengelola: log audit, antrean persetujuan, analitik, anomali, agen AI (/api/governance). */

export class GovernanceError extends Error {
  constructor(public code: string, public status: number, message: string) {
    super(message);
  }
}

async function call<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/governance${path}`, {
    method: init.method || 'GET',
    headers: sessionHeaders(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    // bukan JSON
  }
  if (!res.ok || !json?.success) {
    throw new GovernanceError(json?.code || `http_${res.status}`, res.status, json?.message || `HTTP ${res.status}`);
  }
  return json as T;
}

/** Pesan galat dua bahasa dari kode backend. */
export function governanceErrorText(err: unknown, isEn: boolean): string {
  const code = err instanceof GovernanceError ? err.code : 'network';
  const map: Record<string, [string, string]> = {
    forbidden: ['Anda tidak berwenang untuk tindakan ini.', 'You are not allowed to do this.'],
    reason_required: ['Alasan wajib diisi (minimal 5 karakter).', 'A reason is required (at least 5 characters).'],
    not_pending: ['Item ini sudah diproses oleh pengelola lain.', 'This item was already processed.'],
    gateway_unpaid: ['Payment gateway belum menyatakan tagihan ini lunas.', 'The payment gateway has not marked this invoice as paid.'],
    proof_required: ['Setujui pencairan dari menu Pencairan Dana (wajib unggah bukti transfer).', 'Approve payouts from the Payouts menu (transfer proof required).'],
    community_inactive: ['Komunitas tidak aktif.', 'The community is inactive.'],
    ticket_closed: ['Tiket sudah selesai atau tidak ditemukan.', 'The ticket is closed or missing.'],
    store_not_found: ['Toko tidak ditemukan.', 'Store not found.'],
    rate_limited: ['Terlalu banyak permintaan. Coba lagi sebentar lagi.', 'Too many requests. Please try again shortly.'],
    agent_not_configured: ['Asisten AI belum dikonfigurasi di server (GEMINI_API_KEY).', 'The AI assistant is not configured on the server (GEMINI_API_KEY).'],
    agent_error: ['Asisten AI sedang tidak dapat dihubungi.', 'The AI assistant is currently unreachable.'],
    agent_no_answer: ['Asisten tidak menghasilkan jawaban.', 'The assistant produced no answer.'],
    execution_error: ['Tindakan gagal dijalankan. Keputusan dicatat sebagai gagal.', 'The action failed. The decision was logged as failed.'],
    http_401: ['Sesi login berakhir. Silakan masuk kembali.', 'Your session expired. Please sign in again.'],
  };
  const hit = map[code];
  if (hit) return isEn ? hit[1] : hit[0];
  return isEn ? 'Request failed. Please try again.' : 'Permintaan gagal. Silakan coba lagi.';
}

// ---- Audit -----------------------------------------------------------------
export interface AuditEntry {
  id: string;
  occurredAt: string;
  actorId: string | null;
  actorName: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  storeId: string | null;
  storeName: string | null;
  communityId: string | null;
  communityName: string | null;
  before: Record<string, any> | null;
  after: Record<string, any> | null;
  reason: string | null;
  source: 'panel' | 'queue' | 'agent' | 'system';
}

export interface AuditFilter {
  action?: string;
  source?: string;
  actorRole?: string;
  from?: string;
  to?: string;
  page?: number;
}

// ---- Antrean ---------------------------------------------------------------
export type QueueType = 'domain_request' | 'domain_payment' | 'subscription' | 'ticket' | 'withdrawal' | 'join_request' | 'agent_proposal';
export type QueueAction = 'approve' | 'reject' | 'progress';

export interface QueueItem {
  type: QueueType;
  id: string;
  storeId: string | null;
  storeName: string | null;
  communityId: string | null;
  createdAt: string;
  ageHours: number;
  slaHours: number;
  overdue: boolean;
  actions: QueueAction[];
  link?: string;
  data: Record<string, any>;
}

// ---- Analitik --------------------------------------------------------------
export interface EcosystemSummary {
  period_days: number;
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
  products_total: number;
  products_out_of_stock: number;
  communities: number;
}

export interface TrendPoint {
  periodStart: string;
  orders: number;
  paidOrders: number;
  cancelledOrders: number;
  gmv: number;
}

export interface CommunityRow {
  communityId: string | null;
  communityName: string | null;
  stores: number;
  activeStores: number;
  orders: number;
  paidOrders: number;
  cancelledOrders: number;
  expiredPayments: number;
  gmv: number;
  openTickets: number;
}

export interface PaymentRow {
  storeId: string;
  storeName: string;
  communityId: string | null;
  paid: number;
  awaiting: number;
  expired: number;
  failed: number;
  cancelledAfterPaid: number;
  codUnpaid: number;
  paidAmount: number;
  awaitingAmount: number;
  expiredAmount: number;
}

export interface AnalyticsData {
  scope: { communityId: string | null; platform: boolean };
  days: number;
  bucket: 'week' | 'month';
  summary: EcosystemSummary;
  trend: TrendPoint[];
  communities: CommunityRow[];
  topStores: { storeId: string; storeName: string; slug: string; orders: number; gmv: number }[];
  topProducts: { productId: string; productName: string; storeId: string; storeName: string; quantity: number; revenue: number }[];
  tickets: {
    period_days: number;
    opened: number;
    resolved: number;
    open_now: number;
    overdue_now: number;
    avg_resolution_hours: number | null;
    median_resolution_hours: number | null;
  };
  payments: { totals: Omit<PaymentRow, 'storeId' | 'storeName' | 'communityId'>; stores: PaymentRow[] };
}

export interface Anomaly {
  code: string;
  severity: 'high' | 'medium' | 'low';
  storeId: string | null;
  storeName: string | null;
  communityId: string | null;
  refId: string | null;
  metric: number;
  threshold: number;
  detail: Record<string, any>;
}

// ---- Agen ------------------------------------------------------------------
export interface AgentMessage {
  role: 'user' | 'assistant';
  text: string;
  toolCalls?: { name: string; args: Record<string, unknown>; ok: boolean }[];
  proposals?: { id: string; actionType: string; storeId: string | null; storeName: string | null; ticketId: string | null }[];
}

export const governanceService = {
  async getAudit(filter: AuditFilter = {}): Promise<{ entries: AuditEntry[]; total: number; page: number; pageSize: number }> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== '' && v !== null) q.set(k, String(v));
    return call(`/audit?${q.toString()}`);
  },

  async getApprovals(): Promise<{ items: QueueItem[]; role: { isAdmin: boolean; isLead: boolean } }> {
    return call('/approvals');
  },

  async decide(type: QueueType, id: string, decision: QueueAction, reason: string): Promise<{ status: string; connectDomain?: { storeId: string; hostname: string } }> {
    return call('/approvals/decide', { method: 'POST', body: { type, id, decision, reason } });
  },

  async getAnalytics(days: number, bucket: 'week' | 'month'): Promise<AnalyticsData> {
    return call(`/analytics?days=${days}&bucket=${bucket}`);
  },

  async getAnomalies(idleDays = 30): Promise<{ anomalies: Anomaly[]; idleDays: number }> {
    return call(`/anomalies?idleDays=${idleDays}`);
  },

  async chat(messages: AgentMessage[], language: 'id' | 'en'): Promise<{ reply: string; toolCalls: AgentMessage['toolCalls']; proposals: AgentMessage['proposals']; model: string }> {
    return call('/agent/chat', {
      method: 'POST',
      body: { language, messages: messages.map((m) => ({ role: m.role, text: m.text })) },
    });
  },
};
