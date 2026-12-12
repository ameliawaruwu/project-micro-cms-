import { Store, WithdrawalRequest, AdminPlatformStats, Order, PlatformSettings } from '../types';
import { withExtraMemberships } from '../utils/communityMembership';
import { supabase } from './supabaseClient';
import { storeService } from './storeService';
import { authService } from './authService';
import { getPlatformLogo, loadPlatformLogo, setPlatformLogo } from './platformLogoService';

const WITHDRAWALS_KEY = 'microcms_admin_withdrawals_v2';
/** Kunci lama: status suspend dulu disimpan di browser. Kini hanya dibersihkan. */
const LEGACY_STORE_SUSPENSIONS_KEY = 'microcms_admin_suspended_stores_v1';
const STORES_CACHE_KEY = 'microcms_admin_stores_v2';
const ORDERS_CACHE_KEY = 'microcms_admin_orders_v2';
const SETTINGS_KEY = 'microcms_admin_settings_v1';

/** Kolom platform_settings yang boleh dibaca browser (tanpa kunci rahasia). */
const PUBLIC_SETTINGS_COLUMNS =
  'id, midtrans_environment, midtrans_merchant_id, midtrans_client_key, biteship_enabled, biteship_origin_city, ' +
  'wa_gateway_enabled, wa_sender_phone, platform_fee_percent, payout_min_amount, payout_bank_fee, ' +
  'auto_approve_payout_under, maintenance_mode, updated_at, payment_gateway_enabled';

class AdminService {
  private getStoredWithdrawals(): WithdrawalRequest[] {
    const raw = localStorage.getItem(WITHDRAWALS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private saveWithdrawals(list: WithdrawalRequest[]) {
    localStorage.setItem(WITHDRAWALS_KEY, JSON.stringify(list));
  }

  /**
   * Menangguhkan (suspend = true) atau mengaktifkan kembali toko. Status hanya
   * disimpan di kolom stores.is_suspended; RLS & trigger database yang menentukan
   * siapa yang boleh mengubahnya. Melempar error bila ditolak atau toko tidak ada.
   */
  async setStoreSuspension(storeId: string, suspend: boolean): Promise<void> {
    const { data, error } = await supabase
      .from('stores')
      .update({ is_suspended: suspend })
      .eq('id', storeId)
      .select('id, is_suspended');

    if (error) {
      throw new Error(error.message || 'Gagal memperbarui status toko.');
    }
    if (!data || data.length === 0) {
      throw new Error('Status toko tidak dapat diubah. Pastikan Anda berwenang mengelola toko ini.');
    }
  }

  getAllStores(): Store[] {
    const raw = localStorage.getItem(STORES_CACHE_KEY);
    if (!raw) return [];
    try {
      const parsed: Store[] = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async fetchStoresFromDatabase(): Promise<Store[]> {
    try {
      const { data, error } = await supabase
        .from('stores')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('Supabase fetch stores error:', error.message);
        return this.getAllStores();
      }

      const mapped: Store[] = (data || []).map((s: any) => ({
        id: s.id,
        merchantId: s.user_id,
        name: s.name,
        slug: s.slug,
        tagline: s.tagline || '',
        description: s.description || '',
        logoUrl: s.logo_url || '',
        bannerUrl: s.banner_url || '',
        phoneWhatsApp: s.phone_whatsapp || '',
        address: s.address || '',
        addressDetail: s.address_detail || '',
        city: s.city || '',
        province: s.province || '',
        district: s.district || '',
        subdistrict: s.subdistrict || '',
        village: s.village || '',
        postalCode: s.postal_code || '',
        category: s.category || '',
        currency: 'IDR',
        balance: Number(s.balance || 0),
        plan: s.plan || 'free',
        communityId: s.community_id || s.theme_settings?.communityId || undefined,
        communityName: s.community_name || s.theme_settings?.communityName || undefined,
        isPublished: Boolean(s.is_published),
        isSuspended: Boolean(s.is_suspended),
        onboarding: {
          storeNameSet: Boolean(s.name),
          productUploaded: false,
          paymentConnected: true,
        },
        createdAt: s.created_at || new Date().toISOString(),
      }));

      localStorage.removeItem(LEGACY_STORE_SUSPENSIONS_KEY);

      const withMemberships = await withExtraMemberships(mapped);
      localStorage.setItem(STORES_CACHE_KEY, JSON.stringify(withMemberships));
      return withMemberships;
    } catch (err) {
      console.warn('Network error fetching stores:', err);
      return this.getAllStores();
    }
  }

  getWithdrawals(): WithdrawalRequest[] {
    return this.getStoredWithdrawals();
  }

  async fetchWithdrawalsFromDatabase(): Promise<WithdrawalRequest[]> {
    try {
      const { data, error } = await supabase
        .from('withdrawals')
        .select('*')
        .order('requested_at', { ascending: false });

      if (error) {
        console.warn('Supabase fetch withdrawals error:', error.message);
        return this.getWithdrawals();
      }

      const mapped: WithdrawalRequest[] = (data || []).map((r: any) => ({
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
        processedAt: r.processed_at,
        feeAmount: Number(r.fee_amount || 0),
        netAmount: r.net_amount == null ? Number(r.amount || 0) : Number(r.net_amount),
        proofUrl: r.proof_url || undefined,
        adminNote: r.admin_note || undefined,
      }));

      this.saveWithdrawals(mapped);
      return mapped;
    } catch (err) {
      console.warn('Network error fetching withdrawals:', err);
      return this.getWithdrawals();
    }
  }

  /**
   * Proses penarikan oleh super admin lewat RPC (database memverifikasi sesi admin, mengubah status
   * secara atomik, dan mengembalikan saldo toko bila ditolak).
   */
  private async processWithdrawal(id: string, approve: boolean, proofUrl?: string, note?: string): Promise<boolean> {
    const { data, error } = await supabase.rpc('admin_process_withdrawal', {
      p_withdrawal_id: id,
      p_approve: approve,
      p_proof_url: proofUrl || null,
      p_note: note || null,
    });
    if (error || !data?.success) {
      const err = new Error(data?.message || 'Gagal memproses penarikan dana. Coba lagi.') as Error & { code?: string };
      err.code = data?.code || (error ? 'NETWORK' : undefined);
      throw err;
    }
    const list = this.getStoredWithdrawals();
    const target = list.find((w) => w.id === id);
    if (target) {
      target.status = approve ? 'approved' : 'rejected';
      target.processedAt = new Date().toISOString();
      target.proofUrl = approve ? proofUrl : undefined;
      target.adminNote = note || undefined;
      this.saveWithdrawals(list);
    }
    return true;
  }

  /** Setujui pencairan: super admin sudah mentransfer manual dan wajib melampirkan bukti transfer. */
  async approveWithdrawal(id: string, proofUrl: string, note?: string): Promise<boolean> {
    return this.processWithdrawal(id, true, proofUrl, note);
  }

  /** Tolak pencairan: saldo dikembalikan ke toko; alasan wajib diisi. */
  async rejectWithdrawal(id: string, note: string): Promise<boolean> {
    return this.processWithdrawal(id, false, undefined, note);
  }

  async updateStorePlan(storeId: string, newPlan: string): Promise<boolean> {
    const cached = this.getAllStores();
    const target = cached.find((s) => s.id === storeId);
    if (target) {
      target.plan = newPlan;
      localStorage.setItem(STORES_CACHE_KEY, JSON.stringify(cached));
    }

    try {
      await supabase
        .from('stores')
        .update({ plan: newPlan })
        .eq('id', storeId);
      return true;
    } catch (err) {
      console.warn('Failed to update store plan in Supabase:', err);
      return false;
    }
  }

  getAllOrders(): Order[] {
    const raw = localStorage.getItem(ORDERS_CACHE_KEY);
    if (!raw) return [];
    try {
      const parsed: Order[] = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async fetchOrdersFromDatabase(): Promise<Order[]> {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select('*, order_items(*)')
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('Supabase fetch admin orders error:', error.message);
        return this.getAllOrders();
      }

      const mapped: Order[] = (data || []).map((row: any) => {
        const items = Array.isArray(row.order_items)
          ? row.order_items.map((it: any) => ({
              productId: it.product_id || '',
              productName: it.product_name || 'Produk',
              productImage: it.product_image || '',
              price: Number(it.price || 0),
              quantity: Number(it.quantity || 1),
              subtotal: Number(it.subtotal || 0),
              variantName: it.variant_info || undefined,
            }))
          : [];

        let shippingStatus = 'Baru';
        if (row.order_status === 'shipped') shippingStatus = 'Dikirim';
        else if (row.order_status === 'delivered') shippingStatus = 'Selesai';
        else if (row.order_status === 'cancelled') shippingStatus = 'Dibatalkan';
        else if (row.order_status === 'processing') shippingStatus = 'Diproses';

        let paymentStatus = 'Belum Dibayar';
        if (row.payment_status === 'paid') paymentStatus = 'Sudah Dibayar';
        else if (row.payment_status === 'expired' || row.payment_status === 'refunded') paymentStatus = 'Gagal';

        const subtotal = items.reduce((acc, it) => acc + it.subtotal, 0) || Number(row.total_amount || 0);

        return {
          id: row.id,
          storeId: row.store_id,
          orderNumber: row.order_number,
          customerName: row.customer_name,
          customerPhone: row.customer_phone,
          customerEmail: row.customer_email || undefined,
          customerAddress: row.shipping_address || row.destination_address || '',
          customerCity: row.shipping_city || '',
          customerPostalCode: row.destination_postal_code || undefined,
          items,
          subtotal,
          shippingCost: Number(row.shipping_cost || 0),
          discount: 0,
          grandTotal: Number(row.total_amount || subtotal),
          paymentMethod: row.payment_method || 'Manual',
          paymentStatus: paymentStatus as any,
          courier: row.shipping_courier || 'J&T',
          courierCode: row.courier_code || undefined,
          courierService: row.shipping_service || row.courier_service || undefined,
          resiNumber: row.tracking_number || undefined,
          trackingNumber: row.tracking_number || undefined,
          shippingStatus: shippingStatus as any,
          createdAt: row.created_at || new Date().toISOString(),
          shippedAt: row.shipped_at || undefined,
          notes: row.notes || undefined,
          shippingLabelUrl: row.shipping_label_url || undefined,
          shippingMethod: row.shipping_method || undefined,
        };
      });

      localStorage.setItem(ORDERS_CACHE_KEY, JSON.stringify(mapped));
      return mapped;
    } catch (err) {
      console.warn('Network error fetching admin orders:', err);
      return this.getAllOrders();
    }
  }

  getPlatformSettings(): PlatformSettings {
    const defaultSettings: PlatformSettings = {
      midtransEnvironment: ((import.meta as any).env?.VITE_MIDTRANS_ENV as any) || 'sandbox',
      midtransMerchantId: (import.meta as any).env?.VITE_MIDTRANS_MERCHANT_ID || '',
      midtransClientKey: (import.meta as any).env?.VITE_MIDTRANS_CLIENT_KEY || '',
      midtransServerKey: '',
      duitkuEnvironment: ((import.meta as any).env?.VITE_DUITKU_ENV as any) || 'sandbox',
      duitkuMerchantCode: (import.meta as any).env?.VITE_DUITKU_MERCHANT_CODE || (import.meta as any).env?.DUITKU_MERCHANT_CODE || '',
      duitkuApiKey: '',
      biteshipEnabled: true,
      biteshipApiKey: '',
      biteshipOriginCity: 'Jakarta Selatan',
      waGatewayEnabled: false,
      waGatewayApiKey: (import.meta as any).env?.VITE_FONNTE_TOKEN || '',
      waSenderPhone: '',
      platformFeePercent: 1.5,
      payoutMinAmount: 50000,
      payoutBankFee: 2500,
      autoApprovePayoutUnder: 500000,
      maintenanceMode: false,
      paymentGatewayEnabled: true,
      ...getPlatformLogo(),
    };

    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaultSettings;
    try {
      // Logo selalu dari cache logo agar simpan pengaturan tidak menimpa logo dengan nilai usang.
      return { ...defaultSettings, ...JSON.parse(raw), ...getPlatformLogo() };
    } catch {
      return defaultSettings;
    }
  }

  async fetchPlatformSettingsFromDatabase(): Promise<PlatformSettings> {
    const current = this.getPlatformSettings();
    try {
      // Hanya kolom publik: kunci rahasia (midtrans_server_key, dsb.) hanya bisa dibaca server.
      const { data: rawData, error } = await supabase
        .from('platform_settings')
        .select(PUBLIC_SETTINGS_COLUMNS)
        .limit(1)
        .maybeSingle();
      const data: any = rawData;

      // Logo dibaca terpisah agar pengaturan lain tetap termuat walau kolom logo belum dimigrasi.
      const logo = await loadPlatformLogo(true);
      // QRIS domain juga dibaca terpisah (kolom dari migrasi 20261113).
      const { data: qrisRow } = await supabase
        .from('platform_settings')
        .select('domain_qris_url')
        .limit(1)
        .maybeSingle();
      const domainQrisUrl = String((qrisRow as any)?.domain_qris_url || current.domainQrisUrl || '');

      if (error || !data) {
        return { ...current, ...logo, domainQrisUrl };
      }

      const mapped: PlatformSettings = {
        midtransEnvironment: (data.midtrans_environment as any) || current.midtransEnvironment,
        midtransMerchantId: data.midtrans_merchant_id || current.midtransMerchantId,
        midtransClientKey: data.midtrans_client_key || current.midtransClientKey,
        // Kunci rahasia tidak pernah dikirim ke browser.
        midtransServerKey: '',
        duitkuEnvironment: current.duitkuEnvironment,
        duitkuMerchantCode: current.duitkuMerchantCode,
        duitkuApiKey: '',
        biteshipEnabled: data.biteship_enabled ?? current.biteshipEnabled,
        biteshipApiKey: current.biteshipApiKey,
        biteshipOriginCity: data.biteship_origin_city || current.biteshipOriginCity,
        waGatewayEnabled: data.wa_gateway_enabled ?? current.waGatewayEnabled,
        waGatewayApiKey: current.waGatewayApiKey,
        waSenderPhone: data.wa_sender_phone || current.waSenderPhone,
        platformFeePercent: Number(data.platform_fee_percent || current.platformFeePercent),
        payoutMinAmount: Number(data.payout_min_amount || current.payoutMinAmount),
        payoutBankFee: Number(data.payout_bank_fee || current.payoutBankFee),
        autoApprovePayoutUnder: Number(data.auto_approve_payout_under || current.autoApprovePayoutUnder),
        maintenanceMode: Boolean(data.maintenance_mode),
        paymentGatewayEnabled: data.payment_gateway_enabled !== undefined ? Boolean(data.payment_gateway_enabled) : (current.paymentGatewayEnabled ?? true),
        logoUrl: logo.logoUrl,
        logoIconUrl: logo.logoIconUrl,
        domainQrisUrl,
      };

      localStorage.setItem(SETTINGS_KEY, JSON.stringify(mapped));
      return mapped;
    } catch (err) {
      console.warn('Network error fetching platform settings:', err);
      return current;
    }
  }

  async savePlatformSettings(settings: PlatformSettings): Promise<void> {
    const sanitized = { ...settings, midtransServerKey: '', duitkuApiKey: '', biteshipApiKey: '' };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(sanitized));

    try {
      const updatePayload: any = {
        payment_gateway_enabled: settings.paymentGatewayEnabled ?? true,
        platform_fee_percent: settings.platformFeePercent,
        payout_min_amount: settings.payoutMinAmount,
        payout_bank_fee: settings.payoutBankFee,
        auto_approve_payout_under: settings.autoApprovePayoutUnder,
        maintenance_mode: settings.maintenanceMode,
        biteship_enabled: settings.biteshipEnabled,
        biteship_origin_city: settings.biteshipOriginCity,
        wa_gateway_enabled: settings.waGatewayEnabled,
        wa_sender_phone: settings.waSenderPhone,
        midtrans_environment: settings.midtransEnvironment,
        midtrans_merchant_id: settings.midtransMerchantId,
        midtrans_client_key: settings.midtransClientKey,
        // String kosong = kembali ke logo bawaan.
        logo_url: settings.logoUrl || '',
        logo_icon_url: settings.logoIconUrl || '',
        domain_qris_url: settings.domainQrisUrl || '',
        updated_at: new Date().toISOString(),
      };
      // Kunci rahasia hanya dikirim bila super admin mengisinya (untuk mengganti kunci).
      if (settings.midtransServerKey && settings.midtransServerKey.trim()) {
        updatePayload.midtrans_server_key = settings.midtransServerKey.trim();
      }
      if (settings.waGatewayApiKey && settings.waGatewayApiKey.trim()) {
        updatePayload.wa_gateway_api_key = settings.waGatewayApiKey.trim();
      }
      delete updatePayload.updated_at;
      // Ditulis lewat RPC yang memverifikasi super admin (tabel tidak bisa diubah langsung).
      // Sesi login super admin sudah cukup; password di memori hanya cadangan dan hilang saat reload.
      const admin = authService.peekAdminCredential();
      const { data: res, error } = await supabase.rpc('admin_update_platform_settings', {
        p_admin_email: admin?.email || '',
        p_admin_password: admin?.password || '',
        p_settings: updatePayload,
      });

      if (error || !res?.success) {
        const message = res?.message || error?.message || 'Gagal menyimpan pengaturan platform.';
        console.error('Failed to sync platform settings to Supabase:', message);
        throw new Error(message);
      }
      setPlatformLogo({ logoUrl: settings.logoUrl || '', logoIconUrl: settings.logoIconUrl || '' });
    } catch (err) {
      console.warn('Failed to sync platform settings to Supabase:', err);
      throw err;
    }
  }

  getPlatformStats(stores?: Store[], withdrawals?: WithdrawalRequest[], orders?: Order[]): AdminPlatformStats {
    const currentStores = stores || this.getAllStores();
    const currentWithdrawals = withdrawals || this.getStoredWithdrawals();
    const currentOrders = orders || this.getAllOrders();
    const activeStores = currentStores.filter((s) => !s.isSuspended).length;
    const proSubscribers = currentStores.filter((s) => s.plan && s.plan !== 'free').length;

    // GMV from real paid orders, or aggregate balance of real stores
    const paidOrdersTotal = currentOrders
      .filter((o) => o.paymentStatus === 'Sudah Dibayar')
      .reduce((acc, o) => acc + o.grandTotal, 0);

    const totalBalance = currentStores.reduce((acc, s) => acc + (s.balance || 0), 0);
    const totalGmv = paidOrdersTotal > 0 ? paidOrdersTotal : totalBalance;

    const settings = this.getPlatformSettings();
    const feePercent = (settings.platformFeePercent || 1.5) / 100;
    const totalRevenueFee = Math.round(totalGmv * feePercent);

    const pendingWithdrawals = currentWithdrawals.filter((w) => w.status === 'pending');
    const pendingWithdrawalsCount = pendingWithdrawals.length;
    const pendingWithdrawalsAmount = pendingWithdrawals.reduce((acc, w) => acc + w.amount, 0);

    return {
      totalStores: currentStores.length,
      activeStores,
      totalGmv,
      totalRevenueFee,
      proSubscribers,
      pendingWithdrawalsCount,
      pendingWithdrawalsAmount,
    };
  }
}

export const adminService = new AdminService();
