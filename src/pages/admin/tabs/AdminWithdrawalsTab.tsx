import React, { useState } from 'react';
import {
  Wallet,
  Clock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileImage,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import { WithdrawalRequest } from '../../../types';
import { formatRupiah } from '../../../utils/formatters';
import { mediaService, MAX_IMAGE_BYTES } from '../../../services/mediaService';

import { Breadcrumb } from '../../../components/common/Breadcrumb';

interface AdminWithdrawalsTabProps {
  withdrawals: WithdrawalRequest[];
  withdrawalTab: 'pending' | 'approved';
  setWithdrawalTab: (tab: 'pending' | 'approved') => void;
  withdrawalPage: number;
  setWithdrawalPage: React.Dispatch<React.SetStateAction<number>>;
  /** Setujui setelah transfer manual; bukti transfer wajib. Mengembalikan true bila berhasil. */
  handleApproveWithdrawal: (id: string, storeName: string, proofUrl: string, note?: string) => Promise<boolean>;
  /** Tolak dengan alasan; saldo dikembalikan ke toko. */
  handleRejectWithdrawal: (id: string, storeName: string, note: string) => Promise<boolean>;
  isEn: boolean;
  onNavigateOverview?: () => void;
}

export const AdminWithdrawalsTab: React.FC<AdminWithdrawalsTabProps> = ({
  withdrawals,
  withdrawalTab,
  setWithdrawalTab,
  withdrawalPage,
  setWithdrawalPage,
  handleApproveWithdrawal,
  handleRejectWithdrawal,
  isEn,
  onNavigateOverview,
}) => {
  const [dialog, setDialog] = useState<{ req: WithdrawalRequest; mode: 'approve' | 'reject' } | null>(null);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState<string>('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [copiedId, setCopiedId] = useState('');

  const openDialog = (req: WithdrawalRequest, mode: 'approve' | 'reject') => {
    setDialog({ req, mode });
    setProofFile(null);
    setProofPreview('');
    setNote('');
    setDialogError('');
  };

  const closeDialog = () => {
    if (submitting) return;
    if (proofPreview) URL.revokeObjectURL(proofPreview);
    setDialog(null);
  };

  const handlePickProof = (file: File | undefined) => {
    setDialogError('');
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      setDialogError(isEn ? 'Proof must be a JPG, PNG, WEBP, or GIF image.' : 'Bukti harus berupa gambar JPG, PNG, WEBP, atau GIF.');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setDialogError(isEn ? 'Maximum image size is 5MB.' : 'Ukuran gambar maksimal 5MB.');
      return;
    }
    if (proofPreview) URL.revokeObjectURL(proofPreview);
    setProofFile(file);
    setProofPreview(URL.createObjectURL(file));
  };

  const handleSubmitDialog = async () => {
    if (!dialog) return;
    setDialogError('');
    if (dialog.mode === 'approve' && !proofFile) {
      setDialogError(isEn ? 'Upload the transfer proof first.' : 'Unggah bukti transfer terlebih dahulu.');
      return;
    }
    if (dialog.mode === 'reject' && !note.trim()) {
      setDialogError(isEn ? 'Write the reason for rejection.' : 'Tulis alasan penolakan.');
      return;
    }
    setSubmitting(true);
    try {
      let ok: boolean;
      if (dialog.mode === 'approve') {
        const proofUrl = await mediaService.uploadImage(proofFile as File, 'withdrawal_proof');
        ok = await handleApproveWithdrawal(dialog.req.id, dialog.req.storeName, proofUrl, note.trim() || undefined);
      } else {
        ok = await handleRejectWithdrawal(dialog.req.id, dialog.req.storeName, note.trim());
      }
      if (ok) {
        if (proofPreview) URL.revokeObjectURL(proofPreview);
        setDialog(null);
      }
    } catch (err: any) {
      setDialogError(err?.message || (isEn ? 'Failed to upload the proof.' : 'Gagal mengunggah bukti.'));
    } finally {
      setSubmitting(false);
    }
  };

  const copyText = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1500);
    }).catch(() => {});
  };

  const pendingList = withdrawals.filter((w) => w.status === 'pending');
  const approvedList = withdrawals.filter((w) => w.status === 'approved' || w.status === 'rejected');
  const currentList = withdrawalTab === 'pending' ? pendingList : approvedList;

  const WITHDRAWALS_PER_PAGE = 10;
  const totalPages = Math.ceil(currentList.length / WITHDRAWALS_PER_PAGE) || 1;
  const currentPage = Math.min(withdrawalPage, totalPages);
  const startIndex = (currentPage - 1) * WITHDRAWALS_PER_PAGE;
  const endIndex = Math.min(startIndex + WITHDRAWALS_PER_PAGE, currentList.length);
  const paginatedList = currentList.slice(startIndex, endIndex);

  const totalPendingAmount = pendingList.reduce((acc, w) => acc + w.amount, 0);
  const totalApprovedAmount = approvedList
    .filter((w) => w.status === 'approved')
    .reduce((acc, w) => acc + w.amount, 0);

  return (
    <div className="space-y-4">
      {/* Breadcrumb Navigation */}
      <Breadcrumb
        items={[
          { label: isEn ? 'Dashboard' : 'Beranda', onClick: onNavigateOverview },
          { label: isEn ? 'Payouts' : 'Pencairan Dana', isActive: true },
        ]}
      />

      {/* Page Header */}
      <div className="pb-3 border-b border-[#E5E0DD] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-semibold text-[#1F1F1F] tracking-tight flex items-center gap-2.5">
            <Wallet className="w-5 h-5 text-[#66000E]" />
            <span>{isEn ? 'Store Payout Requests' : 'Pencairan Dana Toko'}</span>
          </h1>
        </div>

        {/* 2 Tabs: Butuh Approval & Selesai (Paid) */}
        <div className="flex bg-gray-100 p-1 rounded-lg text-xs font-semibold self-start sm:self-auto shrink-0 border border-gray-200">
          <button
            type="button"
            onClick={() => {
              setWithdrawalTab('pending');
              setWithdrawalPage(1);
            }}
            className={`px-3.5 py-1.5 rounded-md transition flex items-center gap-1.5 cursor-pointer ${
              withdrawalTab === 'pending'
                ? 'bg-white text-gray-900 shadow-2xs font-bold'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <Clock className="w-3.5 h-3.5 text-amber-600" />
            <span>{isEn ? 'Needs Approval' : 'Butuh Approval'}</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${
              pendingList.length > 0 ? 'bg-red-600 text-white' : 'bg-gray-200 text-gray-600'
            }`}>
              {pendingList.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setWithdrawalTab('approved');
              setWithdrawalPage(1);
            }}
            className={`px-3.5 py-1.5 rounded-md transition flex items-center gap-1.5 cursor-pointer ${
              withdrawalTab === 'approved'
                ? 'bg-white text-gray-900 shadow-2xs font-bold'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            <span>{isEn ? 'Approved (Paid)' : 'Berhasil Approval (Paid)'}</span>
            <span className="px-1.5 py-0.2 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">
              {approvedList.length}
            </span>
          </button>
        </div>
      </div>

      {/* Quick Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white p-3.5 rounded-xl border border-gray-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-medium text-gray-500">
              {isEn ? 'Awaiting Approval' : 'Menunggu Approval'}
            </span>
            <p className="text-base font-extrabold text-amber-600 mt-0.5">
              {pendingList.length} {isEn ? 'Requests' : 'Pengajuan'}
            </p>
            <span className="text-[11px] font-bold text-gray-700">
              {formatRupiah(totalPendingAmount)}
            </span>
          </div>
          <div className="w-9 h-9 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
            <Clock className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-xl border border-gray-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-medium text-gray-500">
              {isEn ? 'Approved (Paid)' : 'Berhasil Disetujui (Paid)'}
            </span>
            <p className="text-base font-extrabold text-emerald-600 mt-0.5">
              {approvedList.filter((w) => w.status === 'approved').length} {isEn ? 'Completed' : 'Selesai'}
            </p>
            <span className="text-[11px] font-bold text-gray-700">
              {formatRupiah(totalApprovedAmount)}
            </span>
          </div>
          <div className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-xl border border-gray-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-medium text-gray-500">
              {isEn ? 'Platform Balance Processed' : 'Total Dana Diproses'}
            </span>
            <p className="text-base font-extrabold text-gray-900 mt-0.5">
              {formatRupiah(totalPendingAmount + totalApprovedAmount)}
            </p>
            <span className="text-[10px] text-gray-400">
              {withdrawals.length} {isEn ? 'total submissions' : 'total pengajuan'}
            </span>
          </div>
          <div className="w-9 h-9 rounded-lg bg-gray-100 text-gray-600 flex items-center justify-center">
            <Wallet className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Vertical List View (Maksimal 10 Item per Halaman) */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-xs">
        <div className="p-3.5 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider">
              {withdrawalTab === 'pending'
                ? (isEn ? 'Pending Approval Requests' : 'Daftar Pengajuan Butuh Approval')
                : (isEn ? 'Completed Payout History (Paid)' : 'Riwayat Pencairan Dana Selesai (Paid)')}
            </h3>
            <p className="text-[11px] text-gray-500">
              {withdrawalTab === 'pending'
                ? (isEn ? 'Review and approve store balance withdrawals before sending funds' : 'Tinjau dan setujui penarikan saldo toko sebelum ditransfer ke rekening tujuan')
                : (isEn ? 'List of withdrawal transactions that have been approved or processed by admin' : 'Daftar transaksi penarikan dana yang telah disetujui atau diproses admin')}
            </p>
          </div>
          <span className="text-xs font-semibold text-gray-700">
            Total: {currentList.length} {isEn ? 'Requests' : 'Pengajuan'}
          </span>
        </div>

        {paginatedList.length === 0 ? (
          <div className="py-12 text-center text-gray-400 space-y-2">
            <Wallet className="w-8 h-8 mx-auto text-gray-300" />
            <p className="text-xs font-medium">
              {withdrawalTab === 'pending'
                ? (isEn ? 'No payout requests awaiting approval.' : 'Tidak ada pengajuan penarikan dana yang menunggu persetujuan.')
                : (isEn ? 'No completed payout history yet.' : 'Belum ada riwayat penarikan dana yang selesai / disetujui.')}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {paginatedList.map((req) => (
              <div
                key={req.id}
                className="p-4 hover:bg-gray-50/60 transition flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                {/* Info Toko & Bank */}
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-100 flex items-center justify-center text-red-700 font-extrabold text-xs shrink-0 shadow-2xs">
                    {req.bankName}
                  </div>

                  <div className="space-y-1 text-left">
                    <div className="flex items-center gap-2">
                      <h4 className="font-bold text-sm text-gray-900 leading-tight">
                        {req.storeName}
                      </h4>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-gray-100 text-gray-600">
                        {req.id}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
                      <span className="font-semibold text-gray-800 inline-flex items-center gap-1">
                        {req.bankName} • {req.accountNumber}
                        <button
                          type="button"
                          onClick={() => copyText(req.id, req.accountNumber)}
                          title={isEn ? 'Copy account number' : 'Salin nomor rekening'}
                          aria-label={isEn ? 'Copy account number' : 'Salin nomor rekening'}
                          className="p-0.5 rounded hover:bg-gray-200 text-gray-500 cursor-pointer"
                        >
                          {copiedId === req.id ? <CheckCircle2 className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        </button>
                      </span>
                      <span>a.n. <strong className="text-gray-900">{req.accountHolder}</strong></span>
                      <span className="text-gray-400 text-[11px]">
                        {isEn ? 'Requested:' : 'Diajukan:'} {new Date(req.requestedAt).toLocaleDateString(isEn ? 'en-US' : 'id-ID', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                    {req.adminNote && (
                      <p className="text-[11px] text-gray-500">
                        {isEn ? 'Note' : 'Catatan'}: {req.adminNote}
                      </p>
                    )}
                    {req.proofUrl && (
                      <a
                        href={req.proofUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 hover:underline"
                      >
                        <FileImage className="w-3.5 h-3.5" />
                        <span>{isEn ? 'Transfer proof' : 'Bukti transfer'}</span>
                      </a>
                    )}
                  </div>
                </div>

                {/* Nominal, Status, & Aksi */}
                <div className="flex items-center justify-between md:justify-end gap-4 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-gray-100">
                  <div className="text-left md:text-right">
                    <span className="text-[10px] font-medium text-gray-400 block">
                      {isEn ? 'Withdrawal Amount' : 'Nominal Penarikan'}
                    </span>
                    <span className="text-base font-extrabold text-gray-900">
                      {formatRupiah(req.amount)}
                    </span>
                    <span className="text-[10px] text-gray-500 block">
                      {isEn ? 'Transfer' : 'Transfer'}: <strong className="text-gray-800">{formatRupiah(req.netAmount ?? req.amount)}</strong>
                      {req.feeAmount ? ` (${isEn ? 'fee' : 'biaya'} ${formatRupiah(req.feeAmount)})` : ''}
                    </span>
                  </div>

                  {req.status === 'pending' ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openDialog(req, 'reject')}
                        className="px-3 py-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-red-700 text-xs font-semibold transition cursor-pointer"
                      >
                        {isEn ? 'Reject' : 'Tolak'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openDialog(req, 'approve')}
                        className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition shadow-xs cursor-pointer flex items-center gap-1.5 active:scale-95"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{isEn ? 'Mark Transferred' : 'Tandai Sudah Ditransfer'}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="text-left md:text-right space-y-1">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border inline-block ${
                        req.status === 'approved'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-red-50 text-red-700 border-red-200'
                      }`}>
                        {req.status === 'approved' ? (isEn ? 'COMPLETED (PAID)' : 'SELESAI (PAID)') : (isEn ? 'REJECTED' : 'DITOLAK')}
                      </span>
                      {req.processedAt && (
                        <span className="text-[10px] text-gray-400 block">
                          {isEn ? 'Processed:' : 'Diproses:'} {new Date(req.processedAt).toLocaleDateString(isEn ? 'en-US' : 'id-ID', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Pagination Bar */}
        {currentList.length > 0 && (
          <div className="p-3 border-t border-gray-100 bg-gray-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-gray-600">
            <div>
              {isEn ? (
                <>Showing <strong className="text-gray-900">{startIndex + 1}</strong> - <strong className="text-gray-900">{endIndex}</strong> of <strong className="text-gray-900">{currentList.length}</strong> entries</>
              ) : (
                <>Menampilkan <strong className="text-gray-900">{startIndex + 1}</strong> - <strong className="text-gray-900">{endIndex}</strong> dari <strong className="text-gray-900">{currentList.length}</strong> data</>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setWithdrawalPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded-md border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center gap-1 cursor-pointer font-medium"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>{isEn ? 'Previous' : 'Sebelumnya'}</span>
              </button>

              <span className="px-2.5 py-1 font-semibold text-gray-800">
                {currentPage} / {totalPages}
              </span>

              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setWithdrawalPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded-md border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center gap-1 cursor-pointer font-medium"
              >
                <span>{isEn ? 'Next' : 'Berikutnya'}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Dialog proses pencairan */}
      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-gray-900/40 backdrop-blur-xs">
          <div className="bg-white w-full max-w-md rounded-xl shadow-xl border border-gray-200 overflow-hidden text-left">
            <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-gray-900">
                {dialog.mode === 'approve'
                  ? (isEn ? 'Confirm Manual Transfer' : 'Konfirmasi Transfer Manual')
                  : (isEn ? 'Reject Payout' : 'Tolak Pencairan')}
              </h3>
              <button
                type="button"
                onClick={closeDialog}
                aria-label={isEn ? 'Close' : 'Tutup'}
                className="p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-gray-50 border border-gray-100 space-y-1">
                <p className="font-bold text-gray-900">{dialog.req.storeName}</p>
                <p className="text-gray-700">
                  {dialog.req.bankName} • <span className="font-mono">{dialog.req.accountNumber}</span> • {dialog.req.accountHolder}
                </p>
                <p className="text-gray-700">
                  {isEn ? 'Transfer amount' : 'Nominal ditransfer'}:{' '}
                  <strong className="text-gray-900">{formatRupiah(dialog.req.netAmount ?? dialog.req.amount)}</strong>
                </p>
              </div>

              {dialog.mode === 'approve' ? (
                <>
                  <p className="text-gray-600 leading-relaxed">
                    {isEn
                      ? 'Transfer the amount above manually to the merchant account, then upload the transfer receipt as proof.'
                      : 'Transfer nominal di atas secara manual ke rekening merchant, lalu unggah struk/screenshot transfer sebagai bukti.'}
                  </p>
                  <label className="block">
                    <span className="block font-semibold text-gray-800 mb-1">{isEn ? 'Transfer proof (required)' : 'Bukti transfer (wajib)'}</span>
                    <div className="border border-dashed border-gray-300 rounded-lg p-3 flex flex-col items-center gap-2 cursor-pointer hover:bg-gray-50">
                      {proofPreview ? (
                        <img src={proofPreview} alt={isEn ? 'Transfer proof preview' : 'Pratinjau bukti transfer'} className="max-h-40 object-contain rounded" />
                      ) : (
                        <>
                          <Upload className="w-5 h-5 text-gray-400" />
                          <span className="text-gray-500">{isEn ? 'Choose image (JPG/PNG/WEBP, max 5MB)' : 'Pilih gambar (JPG/PNG/WEBP, maks 5MB)'}</span>
                        </>
                      )}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={(e) => handlePickProof(e.target.files?.[0])}
                      />
                    </div>
                  </label>
                </>
              ) : (
                <p className="text-gray-600 leading-relaxed">
                  {isEn
                    ? 'The full amount will be returned to the store balance. The reason is shown to the merchant.'
                    : 'Nominal penuh dikembalikan ke saldo toko. Alasan akan ditampilkan ke merchant.'}
                </p>
              )}

              <label className="block">
                <span className="block font-semibold text-gray-800 mb-1">
                  {dialog.mode === 'approve'
                    ? (isEn ? 'Note (optional)' : 'Catatan (opsional)')
                    : (isEn ? 'Rejection reason (required)' : 'Alasan penolakan (wajib)')}
                </span>
                <textarea
                  value={note}
                  maxLength={500}
                  rows={3}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={dialog.mode === 'approve'
                    ? (isEn ? 'e.g. transfer reference number' : 'Contoh: nomor referensi transfer')
                    : (isEn ? 'e.g. account name does not match' : 'Contoh: nama rekening tidak sesuai')}
                  className="w-full px-3 py-2 rounded-md border border-gray-200 text-xs text-gray-900 focus:outline-none focus:border-red-500"
                />
              </label>

              {dialogError && (
                <p className="p-2 rounded-md bg-red-50 border border-red-200 text-red-800">{dialogError}</p>
              )}
            </div>

            <div className="px-4 py-3 border-t border-gray-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeDialog}
                disabled={submitting}
                className="px-3 py-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {isEn ? 'Cancel' : 'Batal'}
              </button>
              <button
                type="button"
                onClick={() => void handleSubmitDialog()}
                disabled={submitting}
                className={`px-3.5 py-1.5 rounded-lg text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-60 ${
                  dialog.mode === 'approve' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {dialog.mode === 'approve'
                    ? (isEn ? 'Save & Mark Transferred' : 'Simpan & Tandai Ditransfer')
                    : (isEn ? 'Reject & Refund Balance' : 'Tolak & Kembalikan Saldo')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
