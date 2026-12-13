import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { BellRing, Loader2, Send, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { pushService, PushDeviceState, PushError, NotificationSettings } from '../../services/pushService';
import { notificationTypeLabel } from '../../utils/notificationTypeLabels';

interface Props {
  open: boolean;
  onClose: () => void;
}

const errorText = (code: string, isEn: boolean) => {
  switch (code) {
    case 'denied':
      return isEn
        ? 'Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.'
        : 'Notifikasi diblokir untuk situs ini. Izinkan lewat pengaturan situs di browser, lalu coba lagi.';
    case 'dismissed':
      return isEn ? 'Permission was not granted.' : 'Izin tidak diberikan.';
    case 'unsupported':
      return isEn ? 'This browser does not support push notifications.' : 'Browser ini tidak mendukung notifikasi push.';
    case 'push_not_configured':
      return isEn ? 'Browser notifications are not configured on the server yet.' : 'Notifikasi browser belum dikonfigurasi di server.';
    case 'no_device':
      return isEn ? 'No device is registered yet.' : 'Belum ada perangkat yang terdaftar.';
    case 'rate_limited':
      return isEn ? 'Too many requests. Try again in a minute.' : 'Terlalu banyak permintaan. Coba lagi sebentar lagi.';
    default:
      return isEn ? 'Something went wrong. Please try again.' : 'Terjadi kesalahan. Silakan coba lagi.';
  }
};

const Toggle: React.FC<{ checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string }> = ({
  checked,
  disabled,
  onChange,
  label,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    title={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative w-8 h-[18px] rounded-full transition shrink-0 ${
      disabled ? 'bg-gray-100 cursor-not-allowed' : checked ? 'bg-[#66000E] cursor-pointer' : 'bg-gray-300 cursor-pointer'
    }`}
  >
    <span
      className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white shadow transition-all ${checked ? 'left-[16px]' : 'left-[2px]'}`}
    />
  </button>
);

export const NotificationSettingsModal: React.FC<Props> = ({ open, onClose }) => {
  const { isEn, language } = useLanguage();
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [device, setDevice] = useState<PushDeviceState>('off');
  const [busy, setBusy] = useState<'' | 'device' | 'save' | 'test'>('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setLoadError(false);
    pushService.getSettings().then(setSettings).catch(() => setLoadError(true));
    pushService.deviceState().then(setDevice);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const lang = language === 'en' ? 'en' : 'id';
  const showError = (err: unknown) =>
    setMessage({ kind: 'error', text: errorText(err instanceof PushError ? err.code : '', isEn) });

  const toggleDevice = async () => {
    if (!settings) return;
    setBusy('device');
    setMessage(null);
    try {
      if (device === 'on') {
        await pushService.disable();
      } else {
        if (!settings.push.enabled || !settings.push.publicKey) throw new PushError('push_not_configured');
        await pushService.enable(settings.push.publicKey, lang);
        setMessage({ kind: 'ok', text: isEn ? 'Browser notifications are on for this device.' : 'Notifikasi browser aktif di perangkat ini.' });
      }
      setDevice(await pushService.deviceState());
      setSettings(await pushService.getSettings());
    } catch (err) {
      showError(err);
      setDevice(await pushService.deviceState());
    } finally {
      setBusy('');
    }
  };

  const sendTest = async () => {
    setBusy('test');
    setMessage(null);
    try {
      const sent = await pushService.sendTest();
      setMessage(
        sent > 0
          ? { kind: 'ok', text: isEn ? 'Test notification sent. It should appear in a few seconds.' : 'Notifikasi uji terkirim. Seharusnya muncul dalam beberapa detik.' }
          : { kind: 'error', text: isEn ? 'The test could not be delivered to any device.' : 'Notifikasi uji tidak terkirim ke perangkat mana pun.' }
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusy('');
    }
  };

  const update = async (type: string, channel: 'all' | 'push', on: boolean) => {
    if (!settings) return;
    const muted = new Set(settings.mutedTypes);
    const mutedPush = new Set(settings.mutedPush);
    const target = channel === 'all' ? muted : mutedPush;
    if (on) target.delete(type);
    else target.add(type);
    const prev = settings;
    setSettings({ ...settings, mutedTypes: [...muted], mutedPush: [...mutedPush] });
    setBusy('save');
    try {
      setSettings(await pushService.saveSettings([...muted], [...mutedPush]));
    } catch (err) {
      setSettings(prev);
      showError(err);
    } finally {
      setBusy('');
    }
  };

  const deviceStatus: Record<PushDeviceState, string> = {
    unsupported: isEn
      ? 'Not supported in this browser. On iPhone/iPad, add LapakQ to the Home Screen first.'
      : 'Tidak didukung browser ini. Di iPhone/iPad, tambahkan LapakQ ke Layar Utama terlebih dahulu.',
    denied: errorText('denied', isEn),
    off: isEn ? 'Off on this device.' : 'Belum aktif di perangkat ini.',
    on: isEn ? 'On for this device.' : 'Aktif di perangkat ini.',
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Notification settings' : 'Pengaturan notifikasi'}
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/40 font-poppins"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-[#E5E0DD]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-[#E5E0DD]">
          <div>
            <h3 className="text-sm font-bold text-[#241A1A]">{isEn ? 'Notification settings' : 'Pengaturan notifikasi'}</h3>
            <p className="text-[11px] text-[#706866] mt-0.5">
              {isEn ? 'Choose what you are notified about and where.' : 'Pilih notifikasi yang ingin diterima dan salurannya.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-[#706866] hover:bg-gray-50 cursor-pointer"
            aria-label={isEn ? 'Close' : 'Tutup'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 space-y-4">
          {/* Perangkat ini */}
          <section className="rounded-xl border border-[#E5E0DD] p-3.5">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-[#66000E]/10 text-[#66000E] flex items-center justify-center shrink-0">
                <BellRing className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-[#241A1A]">{isEn ? 'Browser notifications' : 'Notifikasi browser'}</p>
                <p className="text-[11px] text-[#706866] mt-0.5 leading-snug">
                  {isEn
                    ? 'Get alerts on this computer or phone even when the LapakQ tab is closed.'
                    : 'Terima pemberitahuan di komputer atau HP ini walau tab LapakQ ditutup.'}
                </p>
                <p className={`text-[11px] mt-1.5 font-medium ${device === 'on' ? 'text-emerald-700' : 'text-[#706866]'}`}>
                  {deviceStatus[device]}
                </p>
                {settings && settings.devices > 0 && (
                  <p className="text-[10px] text-[#A39C9A] mt-0.5">
                    {isEn ? `${settings.devices} device(s) registered to your account.` : `${settings.devices} perangkat terdaftar di akun Anda.`}
                  </p>
                )}
              </div>
            </div>
            {device !== 'unsupported' && (
              <div className="flex flex-wrap gap-2 mt-3">
                <button
                  type="button"
                  onClick={toggleDevice}
                  disabled={!!busy || !settings || (device === 'denied')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed ${
                    device === 'on' ? 'border border-[#E5E0DD] text-[#241A1A] hover:bg-gray-50' : 'bg-[#66000E] text-white hover:bg-[#4d000a]'
                  }`}
                >
                  {busy === 'device' && <Loader2 className="w-3 h-3 animate-spin" />}
                  {device === 'on'
                    ? isEn ? 'Turn off on this device' : 'Matikan di perangkat ini'
                    : isEn ? 'Turn on for this device' : 'Aktifkan di perangkat ini'}
                </button>
                {device === 'on' && (
                  <button
                    type="button"
                    onClick={sendTest}
                    disabled={!!busy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold border border-[#E5E0DD] text-[#241A1A] hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
                  >
                    {busy === 'test' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                    {isEn ? 'Send test' : 'Kirim uji coba'}
                  </button>
                )}
              </div>
            )}
          </section>

          {message && (
            <p
              role="status"
              className={`text-[11px] rounded-lg px-3 py-2 ${message.kind === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}
            >
              {message.text}
            </p>
          )}

          {/* Jenis notifikasi */}
          <section>
            <div className="flex items-center justify-between gap-2 px-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#A39C9A]">
              <span>{isEn ? 'Notification type' : 'Jenis notifikasi'}</span>
              <span className="flex gap-4 pr-0.5">
                <span className="w-8 text-center">{isEn ? 'On' : 'Aktif'}</span>
                <span className="w-8 text-center">Push</span>
              </span>
            </div>
            {loadError ? (
              <p className="text-[11px] text-red-700 px-1 py-4">{errorText('', isEn)}</p>
            ) : !settings ? (
              <p className="text-[11px] text-[#706866] px-1 py-4">{isEn ? 'Loading…' : 'Memuat…'}</p>
            ) : (
              <ul className="divide-y divide-[#F2EEEC] border border-[#E5E0DD] rounded-xl">
                {settings.types.map((type) => {
                  const active = !settings.mutedTypes.includes(type);
                  const push = active && !settings.mutedPush.includes(type);
                  const label = notificationTypeLabel(type, isEn);
                  return (
                    <li key={type} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className={`text-[11px] ${active ? 'text-[#241A1A]' : 'text-[#A39C9A]'}`}>{label}</span>
                      <span className="flex gap-4">
                        <Toggle
                          checked={active}
                          disabled={busy === 'save'}
                          onChange={(v) => update(type, 'all', v)}
                          label={isEn ? `${label}: notifications` : `${label}: notifikasi`}
                        />
                        <Toggle
                          checked={push}
                          disabled={!active || busy === 'save'}
                          onChange={(v) => update(type, 'push', v)}
                          label={isEn ? `${label}: browser push` : `${label}: push browser`}
                        />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="text-[10px] text-[#A39C9A] mt-2 px-1 leading-snug">
              {isEn
                ? '“On” shows it in the bell; “Push” also sends it to devices with browser notifications turned on.'
                : '“Aktif” menampilkannya di lonceng; “Push” juga mengirimnya ke perangkat yang mengaktifkan notifikasi browser.'}
            </p>
          </section>
        </div>
      </div>
    </div>,
    document.body
  );
};
