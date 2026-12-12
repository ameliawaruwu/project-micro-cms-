import { WithdrawalRequest, WalletTransaction } from '../types';
import { adminService } from './adminService';
import { storeService } from './storeService';
import { supabase } from './supabaseClient';

// ============================================================
// MERCHANT DATA ISOLATION: localStorage dipartisi per storeId
// Key format: microcms_wallet_v2_{storeId}
// ============================================================
const TRANSACTIONS_KEY_PREFIX = 'microcms_wallet_v2_';
// Hapus key global lama
if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem('microcms_wallet_transactions_v1');
  } catch { /* ignore */ }
}

class WalletService {
  private storeKey(storeId: string): string {
    return `${TRANSACTIONS_KEY_PREFIX}${storeId}`;
  }

  private getStoredTransactions(storeId: string): WalletTransaction[] {
    const raw = localStorage.getItem(this.storeKey(storeId));
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private saveTransactions(storeId: string, list: WalletTransaction[]) {
    localStorage.setItem(this.storeKey(storeId), JSON.stringify(list));
  }

  getTransactions(storeId: string): WalletTransaction[] {
    return this.getStoredTransactions(storeId);
  }

  getWithdrawalRequests(storeId: string): WithdrawalRequest[] {
    const all = adminService.getWithdrawals();
    return all.filter((w) => w.storeId === storeId);
  }

  /** Riwayat dompet dari database (RLS: hanya pemilik toko / super admin). */
  async fetchTransactions(storeId: string): Promise<WalletTransaction[]> {
    const { data, error } = await supabase
      .from('wallet_transactions')
      .select('id, store_id, type, title, amount, reference_id, status, created_at')
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) return this.getStoredTransactions(storeId);
    const list: WalletTransaction[] = (data || []).map((r: any) => ({
      id: r.id,
      storeId: r.store_id,
      type: r.type === 'withdrawal' ? 'withdrawal' : 'income',
      title: r.title || '',
      amount: Number(r.amount || 0),
      referenceId: r.reference_id || undefined,
      status: r.status === 'pending' || r.status === 'rejected' ? r.status : 'completed',
      createdAt: r.created_at,
    }));
    this.saveTransactions(storeId, list);
    return list;
  }

  /** Pengajuan pencairan toko dari database, termasuk bukti transfer dari admin. */
  async fetchWithdrawals(storeId: string): Promise<WithdrawalRequest[]> {
    const { data, error } = await supabase
      .from('withdrawals')
      .select('*')
      .eq('store_id', storeId)
      .order('requested_at', { ascending: false })
      .limit(50);
    if (error) return this.getWithdrawalRequests(storeId);
    return (data || []).map((r: any) => ({
      id: r.id,
      storeId: r.store_id,
      storeName: r.store_name,
      storeLogo: r.store_logo || '',
      amount: Number(r.amount || 0),
      bankName: r.bank_name || '',
      accountNumber: r.account_number || '',
      accountHolder: r.account_holder || '',
      status: r.status,
      requestedAt: r.requested_at,
      processedAt: r.processed_at || undefined,
      feeAmount: Number(r.fee_amount || 0),
      netAmount: r.net_amount == null ? Number(r.amount || 0) : Number(r.net_amount),
      proofUrl: r.proof_url || undefined,
      adminNote: r.admin_note || undefined,
    }));
  }

  /** Batas minimal & biaya transfer dari pengaturan platform (nilai final tetap dicek database). */
  async fetchPayoutRules(): Promise<{ minAmount: number; bankFee: number }> {
    try {
      const s = await adminService.fetchPlatformSettingsFromDatabase();
      return { minAmount: Number(s.payoutMinAmount) || 50000, bankFee: Math.max(0, Number(s.payoutBankFee) || 0) };
    } catch {
      return { minAmount: 50000, bankFee: 0 };
    }
  }

  async requestWithdrawal(params: {
    storeId: string;
    storeName: string;
    storeLogo?: string;
    amount: number;
    bankName: string;
    accountNumber: string;
    accountHolder: string;
  }): Promise<{ success: boolean; message: string; code?: string }> {
    const { storeId, storeName, storeLogo, amount, bankName, accountNumber, accountHolder } = params;

    // Batas minimal, biaya transfer, dan saldo dicek ulang oleh database.
    // 2. Saldo dicek & dikurangi secara atomik oleh database (bukan oleh browser), lalu penarikan
    //    dan riwayat wallet dicatat dalam satu transaksi. Wajib sesi login pemilik toko.
    const { data, error } = await supabase.rpc('request_withdrawal', {
      p_store_id: storeId,
      p_amount: Math.round(amount),
      p_bank_name: bankName,
      p_account_number: accountNumber,
      p_account_holder: accountHolder,
    });
    if (error) {
      return { success: false, code: 'NETWORK', message: 'Tidak dapat terhubung ke server. Coba lagi beberapa saat.' };
    }
    if (!data?.success) {
      return { success: false, code: data?.code, message: data?.message || 'Penarikan dana gagal diajukan.' };
    }

    // 3. Perbarui cache lokal untuk tampilan (sumber kebenaran tetap database)
    const requestedAt = new Date().toISOString();
    const newWithdrawal: WithdrawalRequest = {
      id: data.withdrawal_id,
      storeId,
      storeName,
      storeLogo,
      amount,
      bankName,
      accountNumber,
      accountHolder,
      status: 'pending',
      requestedAt,
      feeAmount: Number(data.fee_amount || 0),
      netAmount: Number(data.net_amount ?? amount),
    };
    localStorage.setItem('microcms_admin_withdrawals_v1', JSON.stringify([newWithdrawal, ...adminService.getWithdrawals()]));
    const newTx: WalletTransaction = {
      id: data.transaction_id,
      storeId,
      type: 'withdrawal',
      title: `Penarikan Dana ke ${bankName} (${accountNumber})`,
      amount,
      referenceId: data.withdrawal_id,
      status: 'pending',
      createdAt: requestedAt,
    };
    this.saveTransactions(storeId, [newTx, ...this.getStoredTransactions(storeId)]);
    try {
      const current = await storeService.getStoreById(storeId);
      if (current) await storeService.updateStore(storeId, { balance: Number(data.balance ?? current.balance) });
    } catch { /* tampilan saja */ }

    return { success: true, message: 'Permohonan penarikan dana berhasil diajukan dan sedang diproses admin!' };
  }
}

export const walletService = new WalletService();
