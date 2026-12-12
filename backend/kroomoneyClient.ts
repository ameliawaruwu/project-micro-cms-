/**
 * Klien Kroomoney API v1 (server saja). Secret hanya dibaca dari environment variable:
 *   KROOMONEY_BASE_URL, KROOMONEY_API_KEY, KROOMONEY_API_SECRET, KROOMONEY_CALLBACK_SECRET
 * Env dibaca saat dipanggil (bukan saat modul dimuat) karena urutan import vs dotenv.config().
 */
import crypto from 'crypto';

const DEFAULT_BASE_URL = 'https://kroomoney.kroombox.com/api/v1';

const env = (key: string) => String(process.env[key] || '').replace(/^["']|["']$/g, '').trim();

export const kroomoneyBaseUrl = () => (env('KROOMONEY_BASE_URL') || DEFAULT_BASE_URL).replace(/\/$/, '');

export const isKroomoneyConfigured = () => Boolean(env('KROOMONEY_API_KEY') && env('KROOMONEY_API_SECRET'));

export class KroomoneyNotConfiguredError extends Error {
  constructor() {
    super('Kroomoney belum dikonfigurasi (KROOMONEY_API_KEY / KROOMONEY_API_SECRET kosong).');
  }
}

/** Header tanda tangan untuk rawBody (string JSON yang persis dikirim). Skema 4.1 dengan anti-replay. */
export function signKroomoneyHeaders(
  rawBody: string,
  secret: string = env('KROOMONEY_API_SECRET'),
  timestamp: string = String(Date.now()),
  nonce: string = crypto.randomUUID()
): { 'X-Timestamp': string; 'X-Nonce': string; 'X-Signature': string } {
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${nonce}.${rawBody}`).digest('hex');
  return { 'X-Timestamp': timestamp, 'X-Nonce': nonce, 'X-Signature': signature };
}

/** Verifikasi X-Callback-Signature atas body mentah (perbandingan waktu-konstan). */
export function verifyKroomoneyCallback(rawBody: Buffer | string, signatureHeader: unknown): boolean {
  const secret = env('KROOMONEY_CALLBACK_SECRET') || env('KROOMONEY_API_SECRET');
  if (!secret) return false;
  const given = String(signatureHeader || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

let cachedToken: { token: string; exp: number } | null = null;
let tokenPromise: Promise<string> | null = null;

async function fetchToken(): Promise<string> {
  const res = await fetch(`${kroomoneyBaseUrl()}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: env('KROOMONEY_API_KEY'), api_secret: env('KROOMONEY_API_SECRET') }),
    signal: AbortSignal.timeout(15_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || !json?.data?.token) {
    throw new Error(`Kroomoney auth gagal: HTTP ${res.status} ${json?.code || ''}`.trim());
  }
  const exp = Date.parse(json.data.expires_at) || Date.now() + 23 * 60 * 60 * 1000;
  cachedToken = { token: String(json.data.token), exp };
  return cachedToken.token;
}

/** Token di-cache sampai 5 menit sebelum kedaluwarsa (auth dibatasi 15 req / 15 menit per IP). */
async function getToken(force = false): Promise<string> {
  if (!isKroomoneyConfigured()) throw new KroomoneyNotConfiguredError();
  if (!force && cachedToken && cachedToken.exp - Date.now() > 5 * 60 * 1000) return cachedToken.token;
  if (!tokenPromise) {
    tokenPromise = fetchToken().finally(() => {
      tokenPromise = null;
    });
  }
  return tokenPromise;
}

export type KroomoneyResponse = { status: number; body: any };

/**
 * Panggil Kroomoney API. POST/PUT ditandatangani (nonce & signature baru di setiap percobaan).
 * Mengembalikan { status, body } tanpa melempar untuk status non-2xx.
 */
export async function kroomoney(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
  opts: { idempotencyKey?: string } = {},
  retried = false
): Promise<KroomoneyResponse> {
  const rawBody = method === 'GET' ? undefined : JSON.stringify(body ?? {});
  const headers: Record<string, string> = { Authorization: `Bearer ${await getToken(retried)}` };
  if (rawBody !== undefined) {
    Object.assign(headers, { 'Content-Type': 'application/json' }, signKroomoneyHeaders(rawBody));
  }
  if (opts.idempotencyKey) headers['X-Idempotency-Key'] = opts.idempotencyKey.slice(0, 100);
  const res = await fetch(`${kroomoneyBaseUrl()}${path}`, {
    method,
    headers,
    body: rawBody,
    signal: AbortSignal.timeout(30_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (res.status === 401 && !retried && ['TOKEN_EXPIRED', 'TOKEN_INVALID'].includes(json?.code)) {
    return kroomoney(method, path, body, opts, true);
  }
  return { status: res.status, body: json };
}

/** Status pembayaran gateway; `paid` hanya true bila Kroomoney menyatakan lunas. */
export async function fetchKroomoneyPaymentStatus(
  externalId: string,
  refresh = true
): Promise<{ found: boolean; paid: boolean; billAmount: number; transactionStatus: string; raw: any }> {
  const r = await kroomoney(
    'GET',
    `/payments/gateway/status/${encodeURIComponent(externalId)}${refresh ? '?refresh=1' : ''}`
  );
  if (r.status === 404) return { found: false, paid: false, billAmount: 0, transactionStatus: '', raw: r.body };
  if (r.status < 200 || r.status >= 300) {
    throw new Error(`Kroomoney status HTTP ${r.status} ${r.body?.code || ''}`.trim());
  }
  const data = r.body?.data || {};
  const payments: any[] = Array.isArray(data.payments) ? data.payments : [];
  const paidPayment = [data.latest_payment, ...payments].find((p) => p && p.status === 'paid');
  const billAmount = Math.round(Number(paidPayment?.bill_amount ?? data.latest_payment?.bill_amount ?? 0));
  return {
    found: true,
    paid: data.paid === true,
    billAmount: Number.isFinite(billAmount) ? billAmount : 0,
    transactionStatus: String(data.transaction_status || ''),
    raw: data,
  };
}
