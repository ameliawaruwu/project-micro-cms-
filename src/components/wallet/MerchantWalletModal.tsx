import SearchableSelect from '../common/SearchableSelect';
import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  Clock,
  CheckCircle2,
  AlertCircle,
  Building2,
  ChevronDown,
  ShieldCheck,
  FileImage,
  Loader2,
  XCircle,
  ListChecks,
} from 'lucide-react';
import { Store as StoreType, WalletTransaction, WithdrawalRequest } from '../../types';
import { walletService } from '../../services/walletService';
import { formatRupiah } from '../../utils/formatters';
import { useLanguage } from '../../contexts/LanguageContext';

interface MerchantWalletModalProps {
  isOpen: boolean;
  onClose: () => void;
  store: StoreType;
  onBalanceUpdated?: () => void;
}

const POPULAR_BANKS = [
  { id: 'BCA', name: 'BCA (Bank Central Asia)' },
  { id: 'Mandiri', name: 'Bank Mandiri' },
  { id: 'BRI', name: 'BRI (Bank Rakyat Indonesia)' },
  { id: 'BNI', name: 'BNI (Bank Negara Indonesia)' },
  { id: 'BSI', name: 'Bank Syariah Indonesia (BSI)' },
  { id: 'CIMB', name: 'Bank CIMB Niaga' },
  { id: 'Permata', name: 'Bank Permata' },
  { id: 'Danamon', name: 'Bank Danamon' },
  { id: 'Bank Jago', name: 'Bank Jago' },
  { id: 'SeaBank', name: 'SeaBank' },
  { id: 'Blu', name: 'Blu by BCA Digital' },
  { id: 'Allo Bank', name: 'Allo Bank' },
  { id: 'Bank Lainnya', name: 'Bank Lainnya' },
];

type Tab = 'withdraw' | 'payouts' | 'history';

const formatDate = (iso: string | undefined, isEn: boolean) =>
  iso
    ? new Date(iso).toLocaleDateString(isEn ? 'en-US' : 'id-ID', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '-';

/** Pesan error dua bahasa berdasarkan kode dari RPC request_withdrawal. */
const withdrawErrorText = (code: string | undefined, fallback: string, isEn: boolean, minAmount: number) => {
  switch (code) {
    case 'SESSION':
      return isEn ? 'Your session has ended. Please sign in again.' : 'Sesi berakhir. Silakan masuk ulang.';
    case 'FORBIDDEN':
      return isEn ? 'This store does not belong to your account.' : 'Toko ini bukan milik akun Anda.';
    case 'ACCOUNT_REQUIRED':
      return isEn ? 'Please complete the bank account details.' : 'Data rekening wajib diisi lengkap.';
    case 'ACCOUNT_INVALID':
      return isEn ? 'Invalid account details (account number must be 5-30 digits).' : 'Format rekening tidak valid (nomor rekening 5-30 digit angka).';
    case 'BELOW_MIN':
      return isEn ? `The minimum withdrawal is ${formatRupiah(minAmount)}.` : `Minimal penarikan dana adalah ${formatRupiah(minAmount)}.`;
    case 'BELOW_FEE':
      return isEn ? 'The amount must be greater than the transfer fee.' : 'Nominal penarikan harus lebih besar dari biaya transfer.';
    case 'PENDING_EXISTS':
      return isEn ? 'You still have a payout request being processed.' : 'Masih ada pengajuan pencairan yang sedang diproses.';
    case 'INSUFFICIENT':
      return isEn ? 'Your active balance is not enough for this amount.' : 'Saldo aktif tidak mencukupi untuk nominal penarikan ini.';
    case 'NETWORK':
      return isEn ? 'Cannot reach the server. Please try again shortly.' : 'Tidak dapat terhubung ke server. Coba lagi beberapa saat.';
    default:
      return fallback || (isEn ? 'The payout request failed.' : 'Penarikan dana gagal diajukan.');
  }
};

export const MerchantWalletModal: React.FC<MerchantWalletModalProps> = ({
  isOpen,
  onClose,
  store,
  onBalanceUpdated,
}) => {
  const { isEn } = useLanguage();
  const [activeTab, setActiveTab] = useState<Tab>('withdraw');
  const [bankName, setBankName] = useState('BCA');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState<string>('');

  const [rules, setRules] = useState({ minAmount: 50000, bankFee: 0 });
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadWalletData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [tx, wd, payoutRules] = await Promise.all([
        walletService.fetchTransactions(store.id),
        walletService.fetchWithdrawals(store.id),
        walletService.fetchPayoutRules(),
      ]);
      setTransactions(tx);
      setWithdrawals(wd);
      setRules(payoutRules);
      // Isi otomatis rekening dari pengajuan terakhir supaya merchant tidak mengetik ulang.
      const last = wd[0];
      if (last) {
        setBankName((prev) => prev === 'BCA' ? last.bankName || prev : prev);
        setAccountNumber((prev) => prev || last.accountNumber);
        setAccountHolder((prev) => prev || last.accountHolder);
      }
    } finally {
      setDataLoading(false);
    }
  }, [store.id]);

  useEffect(() => {
    if (isOpen) {
      setFeedback(null);
      void loadWalletData();
    }
  }, [isOpen, loadWalletData]);

  if (!isOpen) return null;

  const availableBalance = store.balance || 0;
  const pendingWithdrawal = withdrawals.find((w) => w.status === 'pending');
  const pendingWithdrawalsAmount = withdrawals
    .filter((w) => w.status === 'pending')
    .reduce((sum, w) => sum + w.amount, 0);
  const amountNum = parseInt(withdrawAmount.replace(/\D/g, ''), 10) || 0;
  const netAmount = Math.max(0, amountNum - rules.bankFee);
  const canWithdraw = availableBalance >= rules.minAmount && !pendingWithdrawal;

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (amountNum < rules.minAmount) {
      setFeedback({ type: 'error', message: withdrawErrorText('BELOW_MIN', '', isEn, rules.minAmount) });
      return;
    }
    if (amountNum <= rules.bankFee) {
      setFeedback({ type: 'error', message: withdrawErrorText('BELOW_FEE', '', isEn, rules.minAmount) });
      return;
    }
    if (amountNum > availableBalance) {
      setFeedback({ type: 'error', message: withdrawErrorText('INSUFFICIENT', '', isEn, rules.minAmount) });
      return;
    }
    if (!/^[0-9]{5,30}$/.test(accountNumber.replace(/[\s-]/g, ''))) {
      setFeedback({ type: 'error', message: withdrawErrorText('ACCOUNT_INVALID', '', isEn, rules.minAmount) });
      return;
    }

    try {
      setLoading(true);
      const res = await walletService.requestWithdrawal({
        storeId: store.id,
        storeName: store.name,
        storeLogo: store.logoUrl,
        amount: amountNum,
        bankName,
        accountNumber,
        accountHolder,
      });

      if (res.success) {
        setFeedback({
          type: 'success',
          message: isEn
            ? 'Payout request submitted. The admin will transfer it manually and attach the transfer proof.'
            : 'Pengajuan pencairan terkirim. Admin akan mentransfer secara manual dan melampirkan bukti transfer.',
        });
        setWithdrawAmount('');
        await loadWalletData();
        if (onBalanceUpdated) onBalanceUpdated();
        setActiveTab('payouts');
      } else {
        setFeedback({ type: 'error', message: withdrawErrorText(res.code, res.message, isEn, rules.minAmount) });
      }
    } catch {
      setFeedback({ type: 'error', message: isEn ? 'Something went wrong while requesting the withdrawal.' : 'Terjadi kesalahan saat mengajukan penarikan dana.' });
    } finally {
      setLoading(false);
    }
  };

  const statusBadge = (status: WithdrawalRequest['status'] | WalletTransaction['status']) => {
    const done = status === 'approved' || status === 'completed';
    return (
      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-semibold border ${
        done
          ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
          : status === 'pending'
          ? 'bg-amber-50 text-amber-700 border-amber-100'
          : 'bg-red-50 text-red-700 border-red-100'
      }`}>
        {done
          ? (isEn ? 'Transferred' : 'Sudah Ditransfer')
          : status === 'pending'
          ? (isEn ? 'Being Processed' : 'Diproses')
          : (isEn ? 'Rejected' : 'Ditolak')}
      </span>
    );
  };

  const tabButton = (tab: Tab, icon: React.ReactNode, label: string) => (
    <button
      type="button"
      onClick={() => setActiveTab(tab)}
      className={`pb-2 text-xs font-semibold transition-all cursor-pointer border-b-2 flex items-center gap-1.5 ${
        activeTab === tab ? 'border-red-600 text-red-600' : 'border-transparent text-gray-500 hover:text-gray-800'
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-gray-900/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white w-full max-w-lg rounded-lg shadow-xl border border-gray-200 overflow-hidden flex flex-col max-h-[90vh] text-left">

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-red-50 text-red-600 flex items-center justify-center font-bold">
              <Wallet className="w-3.5 h-3.5" />
            </div>
            <div>
              <h2 className="font-bold text-sm text-gray-900">{isEn ? 'Store Wallet & Payouts' : 'Dompet Toko & Pencairan Dana'}</h2>
              <p className="text-[11px] text-gray-500">{store.name}</p>
            </div>
          </div>

          <button
            onClick={onClose}
            aria-label={isEn ? 'Close' : 'Tutup'}
            className="p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Balance Card Banner */}
        <div className="p-4 bg-gray-900 text-white">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-[11px] text-gray-400 font-medium block mb-0.5">{isEn ? 'Available Active Balance' : 'Saldo Aktif Tersedia'}</span>
              <p className="text-xl sm:text-2xl font-bold tracking-tight text-white">{formatRupiah(availableBalance)}</p>
              <div className="mt-1 flex items-center gap-1 text-[10px] text-emerald-400">
                <ShieldCheck className="w-3 h-3" />
                <span>{isEn ? 'From paid Kroomoney orders' : 'Dari pesanan lunas via Kroomoney'}</span>
              </div>
            </div>

            <div className="border-l border-gray-800 pl-3 flex flex-col justify-center">
              <span className="text-[11px] text-gray-400 font-medium block mb-0.5">{isEn ? 'In Process' : 'Dalam Proses'}</span>
              <p className="text-base sm:text-lg font-bold text-amber-300">{formatRupiah(pendingWithdrawalsAmount)}</p>
              <div className="mt-1 flex items-center gap-1 text-[10px] text-gray-400">
                <Clock className="w-3 h-3" />
                <span>{isEn ? 'Awaiting admin transfer' : 'Menunggu transfer admin'}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Tab Selection */}
        <div className="flex border-b border-gray-100 px-5 gap-3 pt-2 bg-gray-50/50">
          {tabButton('withdraw', <ArrowUpRight className="w-3.5 h-3.5" />, isEn ? 'Request Payout' : 'Ajukan Pencairan')}
          {tabButton('payouts', <ListChecks className="w-3.5 h-3.5" />, `${isEn ? 'Payouts' : 'Pencairan'} (${withdrawals.length})`)}
          {tabButton('history', <ArrowDownLeft className="w-3.5 h-3.5" />, `${isEn ? 'Ledger' : 'Mutasi'} (${transactions.length})`)}
        </div>

        {/* Feedback Alert */}
        {feedback && (
          <div className={`mx-5 mt-3 p-2.5 rounded-md text-xs font-medium flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-red-50 text-red-800 border-red-200'
          }`}>
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        {/* Modal Body */}
        <div className="p-5 overflow-y-auto space-y-3.5">
          {dataLoading && (
            <div className="flex items-center gap-2 text-[11px] text-gray-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{isEn ? 'Loading wallet data...' : 'Memuat data dompet...'}</span>
            </div>
          )}

          {/* TAB 1: FORM PENGAJUAN PENCAIRAN */}
          {activeTab === 'withdraw' && (
            <form onSubmit={handleWithdrawSubmit} className="space-y-3.5 text-xs">
              {pendingWithdrawal && (
                <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-relaxed">
                  {isEn
                    ? `Your payout of ${formatRupiah(pendingWithdrawal.amount)} is still being processed. You can submit a new request after it is completed.`
                    : `Pencairan ${formatRupiah(pendingWithdrawal.amount)} masih diproses. Pengajuan baru bisa dibuat setelah selesai.`}
                </div>
              )}

              {/* Bank Selection */}
              <div>
                <label className="block text-xs font-semibold text-gray-800 mb-1">{isEn ? 'Choose Destination Bank' : 'Pilih Bank Tujuan'}</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
                    <Building2 className="w-3.5 h-3.5" />
                  </div>
                  <SearchableSelect
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    className="w-full pl-8.5 pr-8 py-2 rounded-md border border-gray-200 bg-white text-xs font-medium text-gray-800 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500 appearance-none transition cursor-pointer shadow-2xs"
                  >
                    {POPULAR_BANKS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {isEn && b.id === 'Bank Lainnya' ? 'Other Bank' : b.name}
                      </option>
                    ))}
                  </SearchableSelect>
                  <div className="absolute inset-y-0 right-0 pr-2.5 flex items-center pointer-events-none text-gray-400">
                    <ChevronDown className="w-3.5 h-3.5" />
                  </div>
                </div>
              </div>

              {/* Account Number & Name */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">{isEn ? 'Account Number' : 'Nomor Rekening'}</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={34}
                    placeholder={isEn ? 'Digits only' : 'Angka saja'}
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border border-gray-200 text-xs text-gray-900 focus:outline-none focus:border-red-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">{isEn ? 'Account Holder Name' : 'Nama Pemilik Rekening'}</label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    placeholder={isEn ? 'As shown on your bank book' : 'Sesuai buku tabungan'}
                    value={accountHolder}
                    onChange={(e) => setAccountHolder(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border border-gray-200 text-xs text-gray-900 focus:outline-none focus:border-red-500"
                  />
                </div>
              </div>

              {/* Amount Input */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-gray-700">{isEn ? 'Payout Amount (Rp)' : 'Nominal Pencairan (Rp)'}</label>
                  <span className="text-[10px] text-gray-400">Min. {formatRupiah(rules.minAmount)}</span>
                </div>

                <input
                  type="number"
                  required
                  min={rules.minAmount}
                  max={availableBalance}
                  value={withdrawAmount}
                  onChange={(e) => setWithdrawAmount(e.target.value)}
                  placeholder={String(rules.minAmount)}
                  className="w-full px-3 py-2 rounded-md border border-gray-200 text-sm font-bold text-gray-900 focus:outline-none focus:border-red-500"
                />

                <div className="flex flex-wrap gap-1 mt-1.5">
                  {[100000, 500000, 1000000].filter((v) => v <= availableBalance).map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setWithdrawAmount(String(val))}
                      className="px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 border border-gray-200 text-[10px] font-medium text-gray-600 transition cursor-pointer"
                    >
                      {formatRupiah(val)}
                    </button>
                  ))}
                  {availableBalance > 0 && (
                    <button
                      type="button"
                      onClick={() => setWithdrawAmount(String(availableBalance))}
                      className="px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 border border-gray-200 text-[10px] font-medium text-gray-600 transition cursor-pointer"
                    >
                      {isEn ? 'Withdraw All' : 'Tarik Semua'}
                    </button>
                  )}
                </div>
              </div>

              {/* Rincian potongan */}
              <div className="p-2.5 rounded-md bg-gray-50 border border-gray-100 space-y-1 text-[11px]">
                <div className="flex justify-between text-gray-600">
                  <span>{isEn ? 'Payout amount' : 'Nominal pencairan'}</span>
                  <span>{formatRupiah(amountNum)}</span>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>{isEn ? 'Bank transfer fee' : 'Biaya transfer bank'}</span>
                  <span>- {formatRupiah(rules.bankFee)}</span>
                </div>
                <div className="flex justify-between font-bold text-gray-900 pt-1 border-t border-gray-200">
                  <span>{isEn ? 'Received in your account' : 'Diterima di rekening'}</span>
                  <span>{formatRupiah(netAmount)}</span>
                </div>
              </div>

              {/* Submit Button */}
              <div className="pt-1">
                <button
                  type="submit"
                  disabled={loading || !canWithdraw}
                  className="w-full py-2.5 rounded-md bg-red-600 hover:bg-red-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white text-xs font-semibold shadow-xs transition cursor-pointer flex items-center justify-center gap-1.5"
                >
                  {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpRight className="w-3.5 h-3.5" />}
                  <span>{loading ? (isEn ? 'Submitting...' : 'Mengajukan...') : (isEn ? 'Request Payout' : 'Ajukan Pencairan Dana')}</span>
                </button>
                <p className="text-[10px] text-center text-gray-400 mt-1.5">
                  {isEn
                    ? 'The admin transfers manually within 1x24 business hours and uploads the transfer proof here.'
                    : 'Admin mentransfer manual dalam 1x24 jam kerja dan mengunggah bukti transfer di sini.'}
                </p>
              </div>
            </form>
          )}

          {/* TAB 2: STATUS PENCAIRAN + BUKTI */}
          {activeTab === 'payouts' && (
            <div className="space-y-2">
              {withdrawals.length === 0 ? (
                <div className="text-center py-6 text-gray-400 text-xs">
                  {isEn ? 'No payout requests yet.' : 'Belum ada pengajuan pencairan.'}
                </div>
              ) : (
                withdrawals.map((w) => (
                  <div key={w.id} className="p-3 rounded-md bg-gray-50/70 border border-gray-100 space-y-1.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-gray-900">{formatRupiah(w.amount)}</p>
                        <p className="text-[10px] text-gray-500">
                          {w.bankName} • {w.accountNumber} • {w.accountHolder}
                        </p>
                      </div>
                      {statusBadge(w.status)}
                    </div>
                    <div className="text-[10px] text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>{isEn ? 'Fee' : 'Biaya'}: {formatRupiah(w.feeAmount || 0)}</span>
                      <span>{isEn ? 'Net' : 'Diterima'}: <strong className="text-gray-800">{formatRupiah(w.netAmount ?? w.amount)}</strong></span>
                      <span>{isEn ? 'Requested' : 'Diajukan'}: {formatDate(w.requestedAt, isEn)}</span>
                      {w.processedAt && <span>{isEn ? 'Processed' : 'Diproses'}: {formatDate(w.processedAt, isEn)}</span>}
                    </div>
                    {w.adminNote && (
                      <p className={`text-[11px] rounded px-2 py-1 border ${w.status === 'rejected' ? 'bg-red-50 border-red-100 text-red-800' : 'bg-white border-gray-100 text-gray-700'}`}>
                        {w.status === 'rejected' ? <XCircle className="w-3 h-3 inline mr-1 -mt-0.5" /> : null}
                        {isEn ? 'Admin note' : 'Catatan admin'}: {w.adminNote}
                      </p>
                    )}
                    {w.proofUrl && (
                      <a
                        href={w.proofUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 hover:underline"
                      >
                        <FileImage className="w-3.5 h-3.5" />
                        <span>{isEn ? 'View transfer proof' : 'Lihat bukti transfer'}</span>
                      </a>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 3: MUTASI DOMPET */}
          {activeTab === 'history' && (
            <div className="space-y-2">
              {transactions.length === 0 ? (
                <div className="text-center py-6 text-gray-400 text-xs">
                  {isEn ? 'No wallet transactions yet.' : 'Belum ada riwayat transaksi dompet.'}
                </div>
              ) : (
                transactions.map((tx) => (
                  <div
                    key={tx.id}
                    className="p-2.5 rounded-md bg-gray-50/70 border border-gray-100 flex items-center justify-between"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className={`w-7 h-7 rounded flex items-center justify-center shrink-0 ${
                        tx.type === 'income' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'
                      }`}>
                        {tx.type === 'income' ? <ArrowDownLeft className="w-3.5 h-3.5" /> : <ArrowUpRight className="w-3.5 h-3.5" />}
                      </div>
                      <div>
                        <p className="font-semibold text-xs text-gray-900 leading-tight">
                          {tx.type === 'income'
                            ? (isEn ? `Sales income ${tx.referenceId || ''}` : `Pemasukan penjualan ${tx.referenceId || ''}`)
                            : (isEn ? 'Balance payout' : 'Pencairan saldo')}
                        </p>
                        <span className="text-[10px] text-gray-400">{formatDate(tx.createdAt, isEn)}</span>
                      </div>
                    </div>

                    <div className="text-right">
                      <p className={`font-bold text-xs ${tx.type === 'income' ? 'text-emerald-700' : 'text-gray-900'}`}>
                        {tx.type === 'income' ? `+${formatRupiah(tx.amount)}` : `-${formatRupiah(tx.amount)}`}
                      </p>
                      {tx.type === 'withdrawal' ? statusBadge(tx.status) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
