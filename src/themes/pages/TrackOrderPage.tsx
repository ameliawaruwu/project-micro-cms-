import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Mail,
  Package,
  Search,
  Truck,
  XCircle,
} from 'lucide-react';
import { ThemeSchema } from '../schema';
import { HeaderSection } from '../sections/HeaderSection';
import { FooterSection } from '../sections/FooterSection';
import { ThemeRegistry } from '../ThemeRegistry';
import { useStoreChromeOptions } from './storeChrome';
import { orderService, TrackedOrder } from '../../services/orderService';
import { formatDateIndo, formatRupiah, generateTrackingLink } from '../../utils/formatters';
import { isCodMethod } from '../../utils/orderFlow';
import { getPaymentDeadline, PAYMENT_WINDOW_HOURS } from '../../utils/orderPaymentDeadline';
import { isManualTransferMethod } from '../../utils/manualPayment';
import { ManualPaymentDetails } from './ManualPaymentDetails';
import { PaymentProofUpload } from './PaymentProofUpload';
import { KroomoneyPayPanel } from '../../components/payment/KroomoneyPayment';
import type { Order, StorePaymentConfig } from '../../types';
import { useLanguage } from '../../contexts/LanguageContext';

interface TrackOrderPageProps {
  themeData?: ThemeSchema;
  themeId?: string;
  store?: any;
  onNavigate?: (pageId: string) => void;
  deviceMode?: 'desktop' | 'tablet' | 'mobile';
}

const NOT_FOUND_MESSAGES: Record<'not_found' | 'locked' | 'invalid', { id: string; en: string }> = {
  not_found: {
    id: 'Pesanan tidak ditemukan. Periksa kembali nomor pesanan dan nomor WhatsApp yang dipakai saat checkout.',
    en: 'Order not found. Please double-check the order number and the WhatsApp number used at checkout.',
  },
  locked: {
    id: 'Terlalu banyak percobaan untuk nomor pesanan ini. Silakan coba lagi dalam 1 jam.',
    en: 'Too many attempts for this order number. Please try again in 1 hour.',
  },
  invalid: {
    id: 'Isi nomor pesanan (contoh: KB-1A2B3C4D5E) dan nomor WhatsApp yang valid.',
    en: 'Enter a valid order number (e.g. KB-1A2B3C4D5E) and WhatsApp number.',
  },
};

/** Tanggal + jam sesuai bahasa aktif. */
const formatDateLang = (dateStr: string | undefined | null, isEn: boolean): string => {
  if (!isEn) return formatDateIndo(dateStr);
  if (!dateStr) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(dateStr));
  } catch {
    return dateStr;
  }
};

type StepState = 'done' | 'current' | 'upcoming';

interface TrackStep {
  key: string;
  label: string;
  detail?: string;
  state: StepState;
}

/** Langkah status pesanan dari sudut pandang pembeli. */
function buildSteps(order: TrackedOrder, isEn: boolean): TrackStep[] {
  const isCod = isCodMethod(order.paymentMethod);
  const progress = { pending: 0, processing: 1, shipped: 2, delivered: 3, cancelled: -1 }[order.orderStatus];
  const stateFor = (doneWhen: boolean, currentWhen: boolean): StepState =>
    doneWhen ? 'done' : currentWhen ? 'current' : 'upcoming';

  // Langkah kedua: COD menunggu konfirmasi penjual; metode lain menunggu pembayaran dicek penjual.
  let secondStep: TrackStep;
  if (isCod) {
    const confirmed = progress >= 1;
    secondStep = {
      key: 'confirmed',
      label: isEn ? 'Confirmed by Seller' : 'Dikonfirmasi Penjual',
      detail: order.isPaid
        ? (isEn ? 'Paid' : 'Lunas')
        : confirmed
          ? (isEn ? 'Pay cash when the package arrives (COD)' : 'Bayar tunai saat paket tiba (COD)')
          : (isEn ? 'Waiting for seller confirmation' : 'Menunggu konfirmasi penjual'),
      state: stateFor(confirmed, !confirmed),
    };
  } else {
    const paidLabel = isEn ? 'Paid' : 'Lunas';
    let detail = isEn ? 'Waiting for payment' : 'Menunggu pembayaran';
    if (order.isPaid) detail = order.paidAt ? `${paidLabel} · ${formatDateLang(order.paidAt, isEn)}` : paidLabel;
    else if (order.paymentConfirmedAt) detail = isEn ? 'Payment proof sent, waiting for the seller to check' : 'Bukti bayar dikirim, menunggu dicek penjual';
    secondStep = { key: 'payment', label: isEn ? 'Payment' : 'Pembayaran', detail, state: stateFor(order.isPaid, !order.isPaid) };
  }
  const readyToPack = secondStep.state === 'done';

  return [
    { key: 'created', label: isEn ? 'Order Placed' : 'Pesanan Dibuat', detail: formatDateLang(order.createdAt, isEn), state: 'done' },
    secondStep,
    { key: 'processing', label: isEn ? 'Packed by Seller' : 'Dikemas Penjual', state: stateFor(progress >= 2, readyToPack && progress <= 1) },
    {
      key: 'shipped',
      label: isEn ? 'Shipped' : 'Dikirim',
      detail: order.shippedAt ? formatDateLang(order.shippedAt, isEn) : undefined,
      state: stateFor(progress >= 3, progress === 2),
    },
    { key: 'delivered', label: isEn ? 'Order Completed' : 'Pesanan Selesai', state: stateFor(progress >= 3, false) },
  ];
}

export const TrackOrderPage: React.FC<TrackOrderPageProps> = ({
  themeData,
  themeId: propThemeId,
  store,
  onNavigate,
}) => {
  const { isEn } = useLanguage();
  const activeThemeId = propThemeId || themeData?.themeId || store?.layoutSettings?.activeThemeId || 'minimalist';
  const settings = themeData?.settings || {
    backgroundColor: '#FFFFFF',
    textColor: '#1A1A1A',
    primaryColor: '#1A1A1A',
    fontFamily: 'sans-serif',
  };
  const sections = themeData?.sections || {};
  const headerSection = Object.values(sections).find((s) => s.type === 'Header');
  const footerSection = Object.values(sections).find((s) => s.type === 'Footer');
  const { navbarOptions, footerOptions, isStickyHeader } = useStoreChromeOptions({}, {});
  const CustomNavbar = ThemeRegistry[activeThemeId as keyof typeof ThemeRegistry]?.Navbar;
  const CustomFooter = ThemeRegistry[activeThemeId as keyof typeof ThemeRegistry]?.Footer;

  const storeId: string = store?.id || '';
  // Nomor pesanan hanya huruf/angka/tanda hubung; nomor WhatsApp hanya angka
  // ("+62 812-3456" dari autofill menjadi "628123456").
  const cleanOrderNumber = (value: string) => value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 32);
  const cleanPhone = (value: string) => value.replace(/\D/g, '').slice(0, 15);
  const [orderNumber, setOrderNumber] = useState(
    () => cleanOrderNumber(new URLSearchParams(window.location.search).get('no') || ''),
  );
  const [phone, setPhone] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [tracked, setTracked] = useState<TrackedOrder | null>(null);
  const [localOrders, setLocalOrders] = useState<Order[]>([]);
  // Nomor HP yang terbukti cocok saat pelacakan terakhir (dipakai untuk meminta pembatalan).
  const [trackedPhone, setTrackedPhone] = useState('');
  const [isCancelOpen, setIsCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  // Nomor pesanan yang permintaan pembatalannya sudah terkirim ke email penjual.
  const [cancelRequestedFor, setCancelRequestedFor] = useState('');

  /** Salinan lokal pesanan yang dibuat dari perangkat ini (berisi id untuk konfirmasi bayar). */
  const findLocalOrder = (number: string): Order | undefined =>
    orderService.getLocalOrders(storeId).find((o) => o.orderNumber === number);

  const runTrack = async (number: string, phoneNumber: string) => {
    if (!storeId) return;
    setIsLoading(true);
    setErrorMessage('');
    setTracked(null);
    try {
      const result = await orderService.trackOrder(storeId, number, phoneNumber);
      if (result.status === 'found') {
        setTracked(result.order);
        setTrackedPhone(phoneNumber);
        setIsCancelOpen(false);
        setCancelReason('');
        setCancelError('');
        setLocalOrders(orderService.getLocalOrders(storeId).slice(0, 5));
      } else {
        setErrorMessage(NOT_FOUND_MESSAGES[result.status][isEn ? 'en' : 'id']);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || (isEn ? 'Failed to load order status. Please try again.' : 'Gagal memuat status pesanan. Silakan coba lagi.'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runTrack(orderNumber.trim(), phone.trim());
  };

  const handlePickLocal = (order: Order) => {
    setOrderNumber(order.orderNumber);
    setPhone(cleanPhone(order.customerPhone || ''));
    runTrack(order.orderNumber, order.customerPhone || '');
  };

  // Dibuka dari tautan ?no= (mis. halaman checkout yang di-refresh): bila pesanan itu dibuat
  // dari perangkat ini, langsung tampilkan statusnya tanpa perlu mengetik nomor WhatsApp.
  useEffect(() => {
    setLocalOrders(orderService.getLocalOrders(storeId).slice(0, 5));
    const linked = orderNumber.trim() ? findLocalOrder(orderNumber.trim()) : undefined;
    if (linked?.customerPhone) handlePickLocal(linked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  const handleProofSubmitted = (orderNumberSent: string, paymentConfirmedAt: string) => {
    setTracked((current) =>
      current?.orderNumber === orderNumberSent ? { ...current, paymentConfirmedAt } : current,
    );
  };

  const CANCEL_ERRORS: Record<string, { id: string; en: string }> = {
    reason_required: { id: 'Tuliskan alasan pembatalan (minimal 5 karakter).', en: 'Please write a reason (at least 5 characters).' },
    already_requested: {
      id: 'Permintaan pembatalan sudah dikirim ke penjual. Tunggu balasan penjual.',
      en: 'Your cancellation request has already been sent to the seller. Please wait for their reply.',
    },
    locked: { id: 'Terlalu banyak percobaan. Coba lagi dalam 1 jam.', en: 'Too many attempts. Please try again in 1 hour.' },
    rate_limited: { id: 'Terlalu banyak permintaan. Coba lagi sebentar.', en: 'Too many requests. Please try again shortly.' },
    email_failed: {
      id: 'Permintaan belum bisa dikirim ke penjual. Silakan coba lagi nanti.',
      en: 'The request could not be sent to the seller yet. Please try again later.',
    },
  };

  /** Kirim permintaan pembatalan ke email penjual (status pesanan tidak berubah sampai penjual membatalkan). */
  const handleRequestCancel = async (order: TrackedOrder) => {
    if (!storeId || isCancelling) return;
    const reason = cancelReason.trim();
    if (reason.length < 5) {
      setCancelError(CANCEL_ERRORS.reason_required[isEn ? 'en' : 'id']);
      return;
    }
    setIsCancelling(true);
    setCancelError('');
    const result = await orderService.requestCancellation(storeId, order.orderNumber, trackedPhone, reason);
    setIsCancelling(false);
    if (result.success || result.code === 'already_requested') {
      setCancelRequestedFor(order.orderNumber);
      setIsCancelOpen(false);
      setCancelReason('');
      return;
    }
    if (result.code === 'already_cancelled' || result.code === 'shipped') {
      // Status sudah berubah: muat ulang agar tampilan sesuai.
      await runTrack(order.orderNumber, trackedPhone);
      return;
    }
    const known = result.code ? CANCEL_ERRORS[result.code] : undefined;
    setCancelError(
      known
        ? known[isEn ? 'en' : 'id']
        : isEn
          ? 'Failed to send the request. Please try again.'
          : 'Gagal mengirim permintaan. Silakan coba lagi.',
    );
  };

  /** Pembatalan hanya oleh penjual: pembeli mengajukan permintaan yang dikirim ke email penjual. */
  const renderCancelAction = (order: TrackedOrder) => {
    if (order.orderStatus !== 'pending' && order.orderStatus !== 'processing') return null;

    if (cancelRequestedFor === order.orderNumber) {
      return (
        <div className="flex items-start gap-2.5 p-3 rounded-[var(--sf-radius)] border border-[var(--sf-border)] bg-[var(--sf-subtle)]">
          <Mail className="w-5 h-5 shrink-0 text-[var(--sf-primary)]" />
          <p className="text-xs text-[var(--sf-text)] leading-relaxed">
            {isEn
              ? 'Your cancellation request has been emailed to the seller. The order is only cancelled once the seller approves it, and the seller will contact you.'
              : 'Permintaan pembatalan sudah dikirim ke email penjual. Pesanan baru dibatalkan setelah penjual menyetujuinya, dan penjual akan menghubungi Anda.'}
          </p>
        </div>
      );
    }

    if (!isCancelOpen || !trackedPhone) {
      return (
        <div className="text-center space-y-1">
          <p className="text-xs text-[var(--sf-muted)]">
            {isEn
              ? 'Need to cancel? Orders can only be cancelled by the seller.'
              : 'Ingin membatalkan? Pesanan hanya bisa dibatalkan oleh penjual.'}
          </p>
          {trackedPhone && (
            <button
              type="button"
              onClick={() => setIsCancelOpen(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 hover:text-red-700 hover:underline cursor-pointer"
            >
              <Mail className="w-4 h-4" />
              <span>{isEn ? 'Email the Seller to Cancel' : 'Minta Pembatalan ke Penjual via Email'}</span>
            </button>
          )}
        </div>
      );
    }

    return (
      <div className="p-4 rounded-[var(--sf-radius)] border border-red-200 bg-red-50 space-y-3">
        <div>
          <p className="text-sm font-bold text-red-800">{isEn ? 'Request cancellation' : 'Minta pembatalan pesanan'}</p>
          <p className="text-xs text-red-700 leading-relaxed mt-0.5">
            {isEn
              ? 'Your request and reason will be emailed to the seller. The order stays active until the seller cancels it.'
              : 'Permintaan dan alasan Anda akan dikirim ke email penjual. Pesanan tetap berjalan sampai penjual membatalkannya.'}
          </p>
        </div>
        <label className="block">
          <span className="block text-xs font-semibold text-red-800 mb-1">{isEn ? 'Reason' : 'Alasan'}</span>
          <textarea
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value.slice(0, 300))}
            rows={2}
            maxLength={300}
            placeholder={isEn ? 'e.g. Wrong item or address' : 'Mis. salah pilih barang atau alamat'}
            className="w-full px-3 py-2 rounded-[var(--sf-radius)] border border-red-200 bg-white text-sm text-[var(--sf-text)] placeholder:text-[var(--sf-muted)] focus:outline-none focus:ring-2 focus:ring-red-300 resize-none"
          />
        </label>
        {cancelError && <p className="text-xs font-semibold text-red-700">{cancelError}</p>}
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <button
            type="button"
            disabled={isCancelling}
            onClick={() => {
              setIsCancelOpen(false);
              setCancelError('');
            }}
            className="px-4 py-2 rounded-[var(--sf-radius)] border border-[var(--sf-border)] bg-white text-xs font-semibold text-[var(--sf-text)] hover:bg-[var(--sf-subtle)] cursor-pointer disabled:opacity-60"
          >
            {isEn ? 'Back' : 'Kembali'}
          </button>
          <button
            type="button"
            disabled={isCancelling}
            onClick={() => handleRequestCancel(order)}
            className="px-4 py-2 rounded-[var(--sf-radius)] bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-70"
          >
            {isCancelling ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
            <span>{isEn ? 'Send Request to Seller' : 'Kirim Permintaan ke Penjual'}</span>
          </button>
        </div>
      </div>
    );
  };

  const inputClass =
    'w-full px-3.5 py-2.5 rounded-[var(--sf-radius)] border border-[var(--sf-border)] bg-[var(--sf-page)] text-sm text-[var(--sf-text)] placeholder:text-[var(--sf-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--sf-primary)]/30';
  const cardClass = 'rounded-[var(--sf-radius)] border border-[var(--sf-border)] bg-[var(--sf-subtle)] p-5';

  /** Instruksi bayar & unggah bukti transfer untuk pesanan QRIS/transfer yang belum lunas. */
  const renderPaymentAction = (order: TrackedOrder) => {
    // Pesanan Kroomoney yang belum lunas: pembeli bisa membuka ulang halaman bayar dari sini.
    if (!order.isPaid && order.orderStatus !== 'cancelled' && /^kroomoney/i.test(order.paymentMethod || '')) {
      return (
        <KroomoneyPayPanel
          baseId={order.orderNumber}
          amount={order.totalAmount}
          allowMethodChoice
          onPaid={() => setTracked((current) => (current && current.orderNumber === order.orderNumber ? { ...current, isPaid: true } : current))}
        />
      );
    }
    if (order.isPaid || !isManualTransferMethod(order.paymentMethod)) return null;

    if (order.paymentConfirmedAt) {
      return (
        <div className="p-4 rounded-[var(--sf-radius)] bg-emerald-50 border border-emerald-200 flex items-start gap-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="text-sm font-bold text-emerald-900">{isEn ? 'Payment proof sent' : 'Bukti pembayaran terkirim'}</p>
            <p className="text-xs text-emerald-800 leading-relaxed">
              {isEn
                ? 'The seller will check your payment. Your order will be processed once the payment is confirmed.'
                : 'Penjual akan memeriksa pembayaran Anda. Pesanan diproses setelah pembayaran dinyatakan lunas.'}
            </p>
          </div>
        </div>
      );
    }

    const paymentConfig: StorePaymentConfig | undefined = store?.paymentConfig;
    // Kirim bukti butuh id pesanan, yang hanya ada di perangkat tempat pesanan dibuat.
    const localOrderId = findLocalOrder(order.orderNumber)?.id;

    const deadline = getPaymentDeadline({
      createdAt: order.createdAt,
      paymentMethod: order.paymentMethod,
      paymentStatus: 'Belum Dibayar',
      paymentConfirmedAt: order.paymentConfirmedAt,
      shippingStatus: order.orderStatus === 'pending' ? 'Baru' : 'Diproses',
    });
    if (deadline && deadline.getTime() <= Date.now()) {
      return (
        <div className="p-4 rounded-[var(--sf-radius)] bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
          {isEn
            ? `The ${PAYMENT_WINDOW_HOURS}-hour payment deadline for this order has passed. The order will be cancelled automatically.`
            : `Batas waktu pembayaran ${PAYMENT_WINDOW_HOURS} jam untuk pesanan ini sudah habis. Pesanan akan dibatalkan otomatis.`}
        </div>
      );
    }

    return (
      <div className="space-y-2.5">
        {deadline && (
          <p className="p-3 rounded-[var(--sf-radius)] bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium leading-relaxed">
            {isEn
              ? `Please pay before ${new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(deadline)}. Unpaid orders are cancelled automatically after ${PAYMENT_WINDOW_HOURS} hours.`
              : `Selesaikan pembayaran sebelum ${formatDateIndo(deadline.toISOString())}. Pesanan yang tidak dibayar dalam ${PAYMENT_WINDOW_HOURS} jam dibatalkan otomatis.`}
          </p>
        )}
        {paymentConfig && <ManualPaymentDetails paymentConfig={paymentConfig} total={order.totalAmount} storeId={store?.id} />}
        {localOrderId ? (
          <PaymentProofUpload
            orderId={localOrderId}
            orderNumber={order.orderNumber}
            storeId={storeId}
            total={order.totalAmount}
            onSubmitted={({ paymentConfirmedAt }) => handleProofSubmitted(order.orderNumber, paymentConfirmedAt)}
          />
        ) : (
          <p className="text-xs text-[var(--sf-muted)]">
            {isEn
              ? 'Payment proof can only be sent from the device used at checkout.'
              : 'Bukti pembayaran hanya bisa dikirim dari perangkat yang dipakai saat checkout.'}
          </p>
        )}
      </div>
    );
  };

  const renderResult = (order: TrackedOrder) => {
    const steps = buildSteps(order, isEn);
    const isCancelled = order.orderStatus === 'cancelled';
    const trackingLink = order.trackingNumber
      ? generateTrackingLink(order.courier, encodeURIComponent(order.trackingNumber))
      : null;

    return (
      <div className="space-y-4">
        <div className={cardClass}>
          <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--sf-muted)]">{isEn ? 'Order Number' : 'Nomor Pesanan'}</p>
              <p className="text-lg font-bold text-[var(--sf-text)]">{order.orderNumber}</p>
            </div>
            <div className="text-right">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--sf-muted)]">Total</p>
              <p className="text-lg font-bold text-[var(--sf-text)]">{formatRupiah(order.totalAmount)}</p>
            </div>
          </div>

          {isCancelled ? (
            <div className="flex items-start gap-2.5 p-3 rounded-[var(--sf-radius)] border border-red-200 bg-red-50 text-red-700">
              <XCircle className="w-5 h-5 shrink-0" />
              <div className="space-y-1 min-w-0">
                <p className="text-sm font-semibold">
                  {order.cancelledBy === 'buyer'
                    ? (isEn ? 'You cancelled this order.' : 'Pesanan ini sudah Anda batalkan.')
                    : order.cancelledBy === 'merchant'
                      ? (isEn ? 'This order was cancelled by the seller.' : 'Pesanan ini dibatalkan oleh penjual.')
                      : order.cancelledBy === 'system'
                      ? (isEn ? `This order was cancelled automatically because it was not paid within ${PAYMENT_WINDOW_HOURS} hours.` : `Pesanan ini dibatalkan otomatis karena tidak dibayar dalam ${PAYMENT_WINDOW_HOURS} jam.`)
                      : (isEn ? 'This order has been cancelled. Contact the seller if you have any questions.' : 'Pesanan ini dibatalkan. Hubungi penjual bila ada pertanyaan.')}
                </p>
                {order.cancelReason && order.cancelledBy !== 'system' && (
                  <p className="text-xs break-words">
                    <span className="font-semibold">{isEn ? 'Reason:' : 'Alasan:'}</span> {order.cancelReason}
                  </p>
                )}
                {order.isPaid && (
                  <p className="text-xs">
                    {isEn ? 'The seller will contact you about the refund.' : 'Penjual akan menghubungi Anda untuk pengembalian dana.'}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <ol className="space-y-3">
              {steps.map((step) => (
                <li key={step.key} className="flex items-start gap-3">
                  {step.state === 'done' ? (
                    <CheckCircle2 className="w-5 h-5 shrink-0 text-[var(--sf-primary)]" />
                  ) : step.state === 'current' ? (
                    <Clock className="w-5 h-5 shrink-0 text-amber-500" />
                  ) : (
                    <span className="w-5 h-5 shrink-0 rounded-full border-2 border-[var(--sf-border)]" />
                  )}
                  <div>
                    <p
                      className={`text-sm font-semibold ${
                        step.state === 'upcoming' ? 'text-[var(--sf-muted)]' : 'text-[var(--sf-text)]'
                      }`}
                    >
                      {step.label}
                    </p>
                    {step.detail && <p className="text-xs text-[var(--sf-muted)]">{step.detail}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

        {!isCancelled && renderPaymentAction(order)}

        {!isCancelled && renderCancelAction(order)}

        <div className={`${cardClass} grid gap-4 sm:grid-cols-2`}>
          <div className="flex items-start gap-2.5">
            <CreditCard className="w-4 h-4 mt-0.5 shrink-0 text-[var(--sf-muted)]" />
            <div>
              <p className="text-xs text-[var(--sf-muted)]">{isEn ? 'Payment Method' : 'Metode Pembayaran'}</p>
              <p className="text-sm font-semibold text-[var(--sf-text)]">{order.paymentMethod || '-'}</p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Truck className="w-4 h-4 mt-0.5 shrink-0 text-[var(--sf-muted)]" />
            <div className="min-w-0">
              <p className="text-xs text-[var(--sf-muted)]">{isEn ? 'Shipping' : 'Pengiriman'}</p>
              <p className="text-sm font-semibold text-[var(--sf-text)]">
                {[order.courier, order.courierService].filter(Boolean).join(' · ') || '-'}
                {order.shippingCity ? ` → ${order.shippingCity}` : ''}
              </p>
              {order.trackingNumber ? (
                <a
                  href={trackingLink || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 mt-1 text-xs font-semibold text-[var(--sf-primary)] hover:underline break-all"
                >
                  {isEn ? 'Tracking' : 'Resi'} {order.trackingNumber}
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              ) : (
                <p className="text-xs text-[var(--sf-muted)] mt-1">{isEn ? 'The tracking number appears once the package is shipped.' : 'Nomor resi muncul setelah paket dikirim.'}</p>
              )}
            </div>
          </div>
        </div>

        {order.items.length > 0 && (
          <div className={cardClass}>
            <p className="text-sm font-bold text-[var(--sf-text)] mb-3">{isEn ? 'Order Items' : 'Isi Pesanan'}</p>
            <ul className="divide-y divide-[var(--sf-border)]">
              {order.items.map((item, i) => (
                <li key={`${item.name}-${i}`} className="flex items-center gap-3 py-2.5">
                  {item.image ? (
                    <img src={item.image} alt="" className="w-12 h-12 rounded-md object-cover bg-[var(--sf-page)]" />
                  ) : (
                    <span className="w-12 h-12 rounded-md bg-[var(--sf-page)] flex items-center justify-center">
                      <Package className="w-5 h-5 text-[var(--sf-muted)]" />
                    </span>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-[var(--sf-text)] truncate">{item.name}</p>
                    <p className="text-xs text-[var(--sf-muted)]">
                      {item.variant ? `${item.variant} · ` : ''}
                      {item.quantity} × {formatRupiah(item.price)}
                    </p>
                  </div>
                  <p className="text-sm font-semibold text-[var(--sf-text)]">{formatRupiah(item.subtotal)}</p>
                </li>
              ))}
            </ul>
            <div className="flex justify-between pt-3 mt-1 border-t border-[var(--sf-border)] text-xs text-[var(--sf-muted)]">
              <span>{isEn ? 'Shipping cost' : 'Ongkos kirim'}</span>
              <span>{formatRupiah(order.shippingCost)}</span>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderContent = () => (
    <div className="pt-24 pb-28 bg-[var(--sf-page)] text-[var(--sf-text)] min-h-screen font-sans antialiased">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 space-y-5">
        <div>
          <button
            type="button"
            onClick={() => onNavigate?.('homepage')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--sf-muted)] hover:text-[var(--sf-text)] transition cursor-pointer mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{isEn ? 'Back to Store' : 'Kembali ke Toko'}</span>
          </button>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">{isEn ? 'Track Order' : 'Lacak Pesanan'}</h1>
          <p className="text-xs text-[var(--sf-muted)] mt-1">
            {isEn
              ? 'Enter the order number and the WhatsApp number you used at checkout. No login needed.'
              : 'Masukkan nomor pesanan dan nomor WhatsApp yang Anda isi saat checkout. Tidak perlu login.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className={`${cardClass} space-y-3`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="block text-xs font-semibold mb-1">{isEn ? 'Order Number' : 'Nomor Pesanan'}</span>
              <input
                value={orderNumber}
                onChange={(e) => setOrderNumber(cleanOrderNumber(e.target.value))}
                placeholder="KB-1A2B3C4D5E"
                maxLength={32}
                autoComplete="off"
                required
                className={inputClass}
              />
            </label>
            <label className="block">
              <span className="block text-xs font-semibold mb-1">{isEn ? 'WhatsApp Number' : 'Nomor WhatsApp'}</span>
              <input
                value={phone}
                onChange={(e) => setPhone(cleanPhone(e.target.value))}
                placeholder="08xxxxxxxxxx"
                type="tel"
                inputMode="numeric"
                pattern="[0-9]{9,15}"
                maxLength={15}
                autoComplete="tel"
                required
                className={inputClass}
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={isLoading || !storeId}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[var(--sf-radius)] bg-[var(--sf-primary)] text-white text-sm font-bold transition hover:opacity-90 disabled:opacity-60 cursor-pointer"
          >
            {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            <span>{isLoading ? (isEn ? 'Searching...' : 'Mencari...') : (isEn ? 'Track Order' : 'Lacak Pesanan')}</span>
          </button>
          {errorMessage && <p className="text-xs font-semibold text-red-600">{errorMessage}</p>}
        </form>

        {tracked && renderResult(tracked)}

        {!tracked && localOrders.length > 0 && (
          <div className={cardClass}>
            <p className="text-sm font-bold mb-1">{isEn ? 'Orders from this device' : 'Pesanan dari perangkat ini'}</p>
            <p className="text-xs text-[var(--sf-muted)] mb-3">{isEn ? 'Select one to see its latest status.' : 'Pilih untuk melihat status terbarunya.'}</p>
            <ul className="divide-y divide-[var(--sf-border)]">
              {localOrders.map((order) => (
                <li key={order.id}>
                  <button
                    type="button"
                    onClick={() => handlePickLocal(order)}
                    disabled={isLoading}
                    className="w-full flex items-center justify-between gap-3 py-2.5 text-left cursor-pointer hover:opacity-80 disabled:opacity-60"
                  >
                    <span>
                      <span className="block text-sm font-semibold">{order.orderNumber}</span>
                      <span className="block text-xs text-[var(--sf-muted)]">{formatDateLang(order.createdAt, isEn)}</span>
                    </span>
                    <span className="text-sm font-semibold">{formatRupiah(order.grandTotal)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

      </div>
    </div>
  );

  return (
    <div className="flex flex-col w-full min-h-screen bg-[var(--sf-page)] text-[var(--sf-text)]">
      {CustomNavbar ? (
        <div className={isStickyHeader ? 'sticky top-0 z-50' : undefined}>
          <CustomNavbar sectionOptions={navbarOptions} />
        </div>
      ) : headerSection && (
        <HeaderSection settings={headerSection.settings} themeSettings={settings} themeId={activeThemeId} />
      )}

      <div className="flex-1">{renderContent()}</div>

      {CustomFooter ? <CustomFooter sectionOptions={footerOptions} /> : footerSection && (
        <FooterSection settings={footerSection.settings} themeSettings={settings} themeId={activeThemeId} />
      )}
    </div>
  );
};
