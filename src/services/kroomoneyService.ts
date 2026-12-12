// Pembayaran online lewat Kroomoney (payment gateway platform LapakQ).
// Browser hanya mengirim ID tagihan & kode metode; nominal, tanda tangan, dan status lunas
// ditangani server (/api/kroomoney/*). Kredensial Kroomoney tidak pernah ada di frontend.
import { getApiEndpoint } from '../utils/apiConfig';

export interface KroomoneyMethod {
  code: string;
  name: string;
  image: string | null;
  group: string | null;
  fee: number;
  totalAmount: number;
}

export interface KroomoneyMethodList {
  provider: string;
  sandbox: boolean;
  billAmount: number;
  methodRequired: boolean;
  methods: KroomoneyMethod[];
}

export interface KroomoneyPayment {
  id: string;
  paymentUrl: string;
  reference: string | null;
  paymentMethod: string | null;
  paymentMethodName: string | null;
  billAmount: number;
  feeAmount: number;
  totalAmount: number;
  expiresAt: string | null;
  sandbox: boolean;
}

export class KroomoneyError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = '', status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function post<T = any>(path: string, body: unknown): Promise<T> {
  const res = await fetch(getApiEndpoint(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.success === false) {
    throw new KroomoneyError(String(data?.message || `HTTP ${res.status}`), String(data?.code || ''), res.status);
  }
  return data as T;
}

const ATTEMPT_KEY = 'lapakq_kroomoney_attempts';

function readAttempts(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ATTEMPT_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAttempt(baseId: string, externalId: string | null) {
  try {
    const all = readAttempts();
    if (externalId) all[baseId] = externalId;
    else delete all[baseId];
    const entries = Object.entries(all).slice(-30);
    localStorage.setItem(ATTEMPT_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

const newAttemptId = (baseId: string) => `${baseId}-${Date.now().toString(36)}`.slice(0, 64);

/**
 * Buka tab kosong secara sinkron di dalam handler klik (agar tidak diblokir popup blocker),
 * lalu arahkan ke URL pembayaran setelah tagihan dibuat. Bila tab tidak bisa dibuka,
 * halaman ini yang diarahkan ke URL pembayaran.
 */
export function openPaymentTab(): Window | null {
  try {
    const w = window.open('', '_blank');
    if (w) {
      w.document.title = 'Kroomoney';
      w.document.body.innerHTML =
        '<p style="font-family:sans-serif;padding:24px;color:#444">Menyiapkan halaman pembayaran… / Preparing payment page…</p>';
    }
    return w;
  } catch {
    return null;
  }
}

export function navigateToPayment(url: string, tab: Window | null) {
  if (tab && !tab.closed) {
    try {
      tab.location.href = url;
      return;
    } catch {}
  }
  window.location.href = url;
}

class KroomoneyService {
  /** Metode & biaya. Dengan `id` nominal diambil dari tagihan di database. */
  async getMethods(params: { id?: string; amount?: number }): Promise<KroomoneyMethodList> {
    const data = await post<any>('/api/kroomoney/methods', params.id ? { id: params.id } : { amount: Math.round(params.amount || 0) });
    return {
      provider: String(data.provider || ''),
      sandbox: data.sandbox === true,
      billAmount: Number(data.billAmount) || 0,
      methodRequired: data.methodRequired === true,
      methods: Array.isArray(data.methods) ? data.methods : [],
    };
  }

  /** ID percobaan bayar terakhir untuk tagihan ini (disimpan di perangkat untuk cek status). */
  getAttemptId(baseId: string): string | null {
    return readAttempts()[baseId] || null;
  }

  /**
   * Buat (atau pakai ulang) tagihan untuk `baseId` (nomor pesanan / ID langganan / DOM-<id>).
   * Percobaan sebelumnya dipakai ulang; bila sudah tidak bisa dibayar, dibuat ID percobaan baru.
   * `exactId` dipakai bila ID transaksi harus persis (mis. langganan yang order_id-nya sudah ditetapkan).
   */
  async createPayment(params: {
    baseId: string;
    paymentMethod?: string;
    returnUrl?: string;
    exactId?: boolean;
  }): Promise<KroomoneyPayment> {
    const returnUrl = params.returnUrl || (typeof window !== 'undefined' ? window.location.href : undefined);
    const attempt = async (id: string) =>
      post<any>('/api/kroomoney/create', { id, paymentMethod: params.paymentMethod || undefined, returnUrl });

    let id = params.exactId ? params.baseId : this.getAttemptId(params.baseId) || newAttemptId(params.baseId);
    let data: any;
    try {
      data = await attempt(id);
    } catch (err) {
      const retryable =
        !params.exactId &&
        err instanceof KroomoneyError &&
        ['TRANSACTION_NOT_PAYABLE', 'PAYMENT_METHOD_UNAVAILABLE', 'AMOUNT_MISMATCH'].includes(err.code) &&
        id !== params.baseId;
      if (!retryable) throw err;
      id = newAttemptId(params.baseId);
      data = await attempt(id);
    }
    if (!params.exactId) writeAttempt(params.baseId, id);
    return {
      id: String(data.id || id),
      paymentUrl: String(data.paymentUrl),
      reference: data.reference ?? null,
      paymentMethod: data.paymentMethod ?? null,
      paymentMethodName: data.paymentMethodName ?? null,
      billAmount: Number(data.billAmount) || 0,
      feeAmount: Number(data.feeAmount) || 0,
      totalAmount: Number(data.totalAmount) || 0,
      expiresAt: data.expiresAt ?? null,
      sandbox: data.sandbox === true,
    };
  }

  /** Server menanyakan status ke Kroomoney dan mencatat lunas bila sudah dibayar. */
  async checkStatus(externalId: string): Promise<{ paid: boolean; status: string }> {
    const data = await post<any>('/api/kroomoney/status', { id: externalId });
    return { paid: data.paid === true, status: String(data.status || (data.paid ? 'paid' : 'pending')) };
  }

  /** Cek status percobaan terakhir untuk tagihan ini (false bila belum pernah dibayar dari perangkat ini). */
  async checkLatest(baseId: string): Promise<{ paid: boolean; status: string; id: string | null }> {
    const id = this.getAttemptId(baseId);
    if (!id) return { paid: false, status: 'none', id: null };
    const res = await this.checkStatus(id);
    return { ...res, id };
  }
}

export const kroomoneyService = new KroomoneyService();
