import { sessionHeaders } from './supabaseClient';

/**
 * Web Push di browser: daftar/lepas perangkat dan pengaturan notifikasi per pengguna.
 * Kunci publik VAPID diambil dari server (GET /api/notifications/settings), bukan dari env frontend.
 * Service worker: public/push-sw.js (hanya push & klik notifikasi, tanpa cache).
 */
const SW_URL = '/push-sw.js';
/** Diisi saat pengguna sendiri mematikan push di pengaturan; aktivasi otomatis lalu dilewati. */
const OPT_OUT_KEY = 'lapakq_push_opt_out';

const optedOut = () => {
  try {
    return localStorage.getItem(OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
};
const setOptOut = (v: boolean) => {
  try {
    if (v) localStorage.setItem(OPT_OUT_KEY, '1');
    else localStorage.removeItem(OPT_OUT_KEY);
  } catch {
    /* abaikan */
  }
};

export interface NotificationSettings {
  types: string[];
  mutedTypes: string[];
  mutedPush: string[];
  devices: number;
  push: { enabled: boolean; publicKey: string | null };
}

export type PushDeviceState =
  | 'unsupported' // browser tidak mendukung Web Push (mis. iOS di luar aplikasi layar utama)
  | 'denied' // izin notifikasi diblokir pengguna
  | 'off' // belum diaktifkan di perangkat ini
  | 'on';

export class PushError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/notifications${path}`, {
    ...init,
    headers: sessionHeaders({ 'Content-Type': 'application/json' }),
  });
  let body: any = {};
  try {
    body = await res.json();
  } catch {
    /* abaikan */
  }
  if (!res.ok || body?.success === false) throw new PushError(String(body?.code || `http_${res.status}`));
  return body as T;
}

const supported = () =>
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window &&
  window.isSecureContext;

const b64ToBytes = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration(SW_URL);
  return reg ? reg.pushManager.getSubscription() : null;
}

async function register(sub: PushSubscription, language: 'id' | 'en') {
  const json = sub.toJSON();
  await api('/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, language }),
  });
}

export const pushService = {
  isSupported: supported,

  async getSettings(): Promise<NotificationSettings> {
    return api<NotificationSettings>('/settings');
  },

  async saveSettings(mutedTypes: string[], mutedPush: string[]): Promise<NotificationSettings> {
    return api<NotificationSettings>('/settings', { method: 'PUT', body: JSON.stringify({ mutedTypes, mutedPush }) });
  },

  async deviceState(): Promise<PushDeviceState> {
    if (!supported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    const sub = await currentSubscription().catch(() => null);
    return sub && Notification.permission === 'granted' ? 'on' : 'off';
  },

  /** Minta izin, daftarkan service worker, lalu simpan perangkat di server. */
  async enable(publicKey: string, language: 'id' | 'en'): Promise<void> {
    if (!supported()) throw new PushError('unsupported');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new PushError(permission === 'denied' ? 'denied' : 'dismissed');
    const reg = await navigator.serviceWorker.register(SW_URL);
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const key = b64ToBytes(publicKey);
    const sameKey = (() => {
      const current = sub?.options?.applicationServerKey;
      if (!sub || !current) return false;
      const a = new Uint8Array(current);
      return a.length === key.length && a.every((v, i) => v === key[i]);
    })();
    if (sub && !sameKey) {
      await sub.unsubscribe().catch(() => undefined);
      sub = null;
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await register(sub, language);
    setOptOut(false);
  },

  /**
   * Aktifkan push otomatis setelah login (tanpa langkah manual).
   * - Izin sudah diberikan → perangkat langsung didaftarkan tanpa dialog.
   * - Izin belum ditentukan → dialog izin browser diminta; bila browser mewajibkan interaksi
   *   pengguna, hasilnya 'needs_gesture' dan pemanggil memintanya lagi pada ketukan pertama.
   * - Diblokir, tidak didukung, atau pengguna mematikannya di pengaturan → dilewati.
   */
  async autoEnable(language: 'id' | 'en'): Promise<'on' | 'skip' | 'needs_gesture'> {
    if (!supported() || optedOut() || Notification.permission === 'denied') return 'skip';
    if ((await this.deviceState()) === 'on') {
      await this.sync(language);
      return 'on';
    }
    const settings = await this.getSettings().catch(() => null);
    const key = settings?.push.enabled ? settings.push.publicKey : null;
    if (!key) return 'skip';
    try {
      await this.enable(key, language);
      return 'on';
    } catch (err) {
      // Dialog tidak tampil/ditutup tanpa memilih (mis. Firefox/Safari tanpa ketukan pengguna).
      if (err instanceof PushError && err.code === 'dismissed') return 'needs_gesture';
      return 'skip';
    }
  },

  /** Matikan atas pilihan pengguna (diingat agar tidak diaktifkan otomatis lagi). */
  async turnOff(): Promise<void> {
    setOptOut(true);
    await this.disable();
  },

  async disable(): Promise<void> {
    const sub = await currentSubscription().catch(() => null);
    if (!sub) return;
    await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  },

  /** Perbarui bahasa/pemilik perangkat yang sudah aktif (dipanggil saat login & ganti bahasa). */
  async sync(language: 'id' | 'en'): Promise<void> {
    if (!supported() || Notification.permission !== 'granted') return;
    const sub = await currentSubscription().catch(() => null);
    if (sub) await register(sub, language).catch(() => undefined);
  },

  async sendTest(): Promise<number> {
    const r = await api<{ sent: number }>('/push/test', { method: 'POST', body: '{}' });
    return r.sent;
  },

  /** Saat logout: lepas perangkat dari akun ini agar push tidak sampai ke pengguna berikutnya. */
  async detachOnLogout(): Promise<void> {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 2500));
    await Promise.race([this.disable().catch(() => undefined), timeout]);
  },
};
