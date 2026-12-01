import { Product, ProductStatus } from '../types';
import { calculateProductStatus } from '../utils/formatters';
import { supabase } from './supabaseClient';
import { idService } from './idService';
import { isDataImageUrl, mediaService } from './mediaService';

// ============================================================
// MERCHANT DATA ISOLATION: localStorage di-partisi per storeId
// Key format: microcms_products_v2_{storeId}
// ============================================================
const PRODUCTS_KEY_PREFIX = 'microcms_products_v2_';
// Hapus key global lama agar tidak bocor antar merchant
if (typeof window !== 'undefined') {
  try {
    localStorage.removeItem('microcms_products_v1');
    localStorage.removeItem('microcms_products');
    localStorage.removeItem('microcms_products_clean_v1');
  } catch {
    // ignore
  }
}

function mapSupabaseRowToProduct(row: any): Product {
  let originalPrice = row.original_price ? Number(row.original_price) : undefined;
  let description = row.description || '';
  const match = description.match(/<!--orig_price:(\d+(?:\.\d+)?)-->/);
  if (match) {
    if (!originalPrice) {
      originalPrice = Number(match[1]);
    }
    description = description.replace(/\s*<!--orig_price:\d+(?:\.\d+)?-->/g, '').trim();
  }

  return {
    id: row.id,
    storeId: row.store_id,
    name: row.name,
    slug: row.slug,
    description: description,
    price: Number(row.price),
    originalPrice: originalPrice,
    stock: Number(row.stock),
    category: row.category || 'Umum',
    imageUrl: row.image_url || '',
    images: row.images || [],
    status: row.status || calculateProductStatus(Number(row.stock)),
    sku: row.sku || '',
    weightGrams: row.weight_grams ? Number(row.weight_grams) : 250,
    variants: row.variants || [],
    dimensions: row.dimensions || { length: 10, width: 10, height: 10 },
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    isFeatured: Boolean(row.is_featured),
    salesCount: row.sales_count ? Number(row.sales_count) : 0,
    createdAt: row.created_at || new Date().toISOString(),
  };
}

class ProductService {
  // ============================================================
  // localStorage dipartisi per storeId untuk isolasi data merchant
  // ============================================================
  private storeKey(storeId: string): string {
    return `${PRODUCTS_KEY_PREFIX}${storeId}`;
  }

  private getStoredProducts(storeId?: string): Product[] {
    if (storeId) {
      // Partisi per toko — ini yang benar untuk isolasi
      const data = localStorage.getItem(this.storeKey(storeId));
      if (!data) return [];
      try {
        const parsed: Product[] = JSON.parse(data);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
          (p) => p && p.id && !p.id.startsWith('pro_p') && !p.id.startsWith('mock-')
        );
      } catch {
        return [];
      }
    }
    return [];
  }

  /**
   * Simpan cache produk toko ke localStorage.
   * `notify: false` dipakai saat hanya MEMBACA dari database: event `microcms_products_updated`
   * membuat App memuat ulang produk, sehingga bila dikirim dari pembacaan terjadi loop tanpa henti
   * (fetch → simpan → event → fetch …) yang menghabiskan kuota request/egress Supabase.
   */
  private saveProducts(storeId: string, productsToSave: Product[], options: { notify?: boolean } = {}) {
    const notify = options.notify !== false;
    // Sanitize to remove any mock/dummy items
    const cleanProductsToSave = productsToSave.filter(
      (p) => p && p.id && !p.id.startsWith('pro_p') && !p.id.startsWith('mock-')
    );
    
    try {
      localStorage.setItem(this.storeKey(storeId), JSON.stringify(cleanProductsToSave));
    } catch (quotaError: any) {
      console.warn('[productService] LocalStorage quota exceeded, optimizing image payloads...');
      // Strip heavy data:image base64 for local storage caching so UI never breaks
      const cleanProducts = cleanProductsToSave.map((p) => {
        const isDataUrl = p.imageUrl?.startsWith('data:');
        return {
          ...p,
          imageUrl: isDataUrl ? '' : p.imageUrl,
          images: (p.images || []).map((img) => (img.startsWith('data:') ? '' : img)),
        };
      });
      try {
        localStorage.setItem(this.storeKey(storeId), JSON.stringify(cleanProducts));
      } catch (inner) {
        console.error('[productService] Critical localStorage error:', inner);
      }
    }

    const finalProducts = cleanProductsToSave;

    if (typeof window !== 'undefined') {
      if (notify) {
        window.dispatchEvent(new CustomEvent('microcms_products_updated', { detail: finalProducts }));
      }
      window.dispatchEvent(new Event('cms_draft_updated'));
    }
  }

  /** Foto produk baru (data URL) diunggah ke CDN; URL yang sudah ada dibiarkan apa adanya. */
  async uploadImageToStorage(storeId: string, dataUrlOrUrl: string): Promise<string> {
    if (!isDataImageUrl(dataUrlOrUrl)) {
      return dataUrlOrUrl;
    }
    return mediaService.uploadImage(dataUrlOrUrl, 'product', storeId);
  }

  async getProductsByStore(storeId: string): Promise<Product[]> {
    const localProducts = this.getStoredProducts(storeId);

    // 1. Try fetching from Supabase Database (selalu filter by store_id)
    try {
      const { data, error } = await supabase
        .from('products')
        .select('*')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false });

      if (!error && data) {
        const dbProducts = data
          .map(mapSupabaseRowToProduct)
          .filter((p) => !p.id.startsWith('pro_p') && !p.id.startsWith('mock-'));

        // If Supabase query succeeded, database is source of truth for this store
        // Hanya membaca: perbarui cache tanpa event "produk berubah" (cegah loop fetch).
        this.saveProducts(storeId, dbProducts, { notify: false });
        return dbProducts;
      }
    } catch (err: any) {
      console.warn('[Supabase Database] Offline fallback for products:', err?.message || err);
    }

    // 2. Fallback ke LocalStorage (only when network/offline error)
    return localProducts;
  }

  /**
   * Ambil produk berdasarkan ID.
   * storeId WAJIB disertakan untuk memvalidasi kepemilikan — mencegah merchant lain
   * mengakses produk bukan miliknya via manipulasi ID.
   */
  async getProductById(id: string, storeId: string): Promise<Product | undefined> {
    if (!storeId) {
      console.warn('[productService] getProductById dipanggil tanpa storeId — akses ditolak.');
      return undefined;
    }
    try {
      const { data, error } = await supabase
        .from('products')
        .select('*')
        .eq('id', id)
        .eq('store_id', storeId) // ownership check: only the store's products
        .maybeSingle();

      if (!error && data) {
        return mapSupabaseRowToProduct(data);
      }
    } catch {
      // fallback to local cache (same isolation: per storeId)
    }

    return this.getStoredProducts(storeId).find((p) => p.id === id);
  }

  async createProduct(
    storeId: string,
    data: Omit<Product, 'id' | 'storeId' | 'status' | 'createdAt' | 'slug'>
  ): Promise<{ product: Product; syncedToCloud: boolean; cloudError?: string }> {
    const products = this.getStoredProducts(storeId);
    const slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Foto baru (data URL) diunggah ke CDNKroombox; URL yang sudah ada dipakai apa adanya
    let rawImages = data.images && data.images.length > 0 ? data.images : (data.imageUrl ? [data.imageUrl] : []);
    let finalImages: string[] = [];
    if (rawImages.length > 0) {
      finalImages = await Promise.all(
        rawImages.map((img) => this.uploadImageToStorage(storeId, img))
      );
    }
    const finalImageUrl = finalImages[0] || '';
    const productId = await idService.generateNextId('products');

    const newProduct: Product = {
      ...data,
      id: productId,
      storeId,
      imageUrl: finalImageUrl,
      images: finalImages,
      slug: `${slug || 'produk'}-${productId.toLowerCase()}`,
      status: calculateProductStatus(data.stock),
      createdAt: new Date().toISOString(),
    };

    // 1. Always persist to LocalStorage first for instant UI update & zero blocking
    products.unshift(newProduct);
    this.saveProducts(storeId, products);

    // 2. Sync to Supabase Cloud Database (include user_id for ownership tracking)
    let syncedToCloud = false;
    let cloudError: string | undefined;

    try {
      let cloudDesc = (newProduct.description || '').replace(/\s*<!--orig_price:\d+(?:\.\d+)?-->/g, '').trim();
      if (newProduct.originalPrice && newProduct.originalPrice > newProduct.price) {
        cloudDesc = `${cloudDesc} <!--orig_price:${newProduct.originalPrice}-->`.trim();
      }

      const { error } = await supabase.from('products').insert({
        id: newProduct.id,
        store_id: storeId,
        user_id: (newProduct as any).merchantId || (data as any).merchantId || null, // ownership column
        name: newProduct.name,
        category: newProduct.category,
        price: newProduct.price,
        stock: newProduct.stock,
        weight_grams: newProduct.weightGrams || 250,
        description: cloudDesc,
        image_url: newProduct.imageUrl || '',
        images: newProduct.images || [],
        status: newProduct.status,
        slug: newProduct.slug,
      });

      if (error) {
        cloudError = `${error.message} (Code: ${error.code})`;
        console.warn('[Supabase Database]:', cloudError);
      } else {
        syncedToCloud = true;
        console.log(`[Supabase Database] Produk "${newProduct.name}" tersinkron ke cloud!`);
      }
    } catch (err: any) {
      cloudError = err?.message || 'Koneksi ke Supabase gagal';
      console.warn('[Supabase Database] Gagal sinkron ke cloud:', err);
    }

    return { product: newProduct, syncedToCloud, cloudError };
  }

  async updateProduct(id: string, updates: Partial<Product>): Promise<Product> {
    // Dapatkan storeId dari updates atau dari localStorage
    const storeId = updates.storeId || this._findStoreIdForProduct(id);
    const products = this.getStoredProducts(storeId);
    const index = products.findIndex((p) => p.id === id);
    if (index === -1) throw new Error('Produk tidak ditemukan');

    if (updates.images && updates.images.length > 0) {
      updates.images = await Promise.all(
        updates.images.map((img) => this.uploadImageToStorage(storeId, img))
      );
      updates.imageUrl = updates.images[0];
    } else if (updates.imageUrl && updates.imageUrl.startsWith('data:image')) {
      updates.imageUrl = await this.uploadImageToStorage(storeId, updates.imageUrl);
      updates.images = [updates.imageUrl];
    }

    const newStock = updates.stock !== undefined ? updates.stock : products[index].stock;
    const newStatus = calculateProductStatus(newStock);

    const updatedProduct: Product = {
      ...products[index],
      ...updates,
      status: updates.status || newStatus,
    };

    // 1. Persist locally first
    products[index] = updatedProduct;
    this.saveProducts(storeId, products);

    // 2. Sync to Supabase Cloud Database — update divalidasi dengan store_id (ownership)
    try {
      const dbPayload: any = {};
      if (updates.name !== undefined) dbPayload.name = updates.name;
      if (updates.category !== undefined) dbPayload.category = updates.category;
      if (updates.price !== undefined) dbPayload.price = updates.price;
      if (updates.stock !== undefined) dbPayload.stock = updates.stock;
      if (updates.weightGrams !== undefined) dbPayload.weight_grams = updates.weightGrams;
      if (updates.imageUrl !== undefined) dbPayload.image_url = updates.imageUrl;
      if (updates.images !== undefined) dbPayload.images = updates.images;
      if (updates.status !== undefined) dbPayload.status = updates.status;

      // Encode originalPrice safely into description tag so it persists in cloud without schema cache errors
      const effectiveOriginalPrice = updates.originalPrice !== undefined ? updates.originalPrice : products[index].originalPrice;
      const effectivePrice = updates.price !== undefined ? updates.price : products[index].price;
      const baseDesc = updates.description !== undefined ? updates.description : (products[index].description || '');
      let cleanDesc = baseDesc.replace(/\s*<!--orig_price:\d+(?:\.\d+)?-->/g, '').trim();

      if (effectiveOriginalPrice && effectiveOriginalPrice > effectivePrice) {
        dbPayload.description = `${cleanDesc} <!--orig_price:${effectiveOriginalPrice}-->`.trim();
      } else {
        dbPayload.description = cleanDesc;
      }

      // Validasi ownership: hanya update produk yang store_id-nya cocok
      let updateQuery = supabase.from('products').update(dbPayload).eq('id', id).eq('store_id', storeId);
      const { error } = await updateQuery;
      if (error) {
        console.warn('[Supabase Database Update]:', error.message);
      } else {
        console.log(`[Supabase Database] Produk "${id}" berhasil diperbarui di cloud!`);
      }
    } catch (err: any) {
      console.warn('[Supabase Database] Gagal update ke cloud:', err);
    }

    return updatedProduct;
  }

  /**
   * Nonaktifkan / aktifkan kembali produk langsung di database (dipakai panel admin).
   * Hak akses dijaga RLS products_update_manager (pemilik, admin, atau Sub-Admin Produk komunitasnya).
   * Saat diaktifkan, status dihitung ulang dari stok di database, bukan dari browser.
   */
  async setProductActive(id: string, storeId: string, active: boolean): Promise<ProductStatus> {
    let status: ProductStatus = 'Nonaktif';
    if (active) {
      const { data: row, error: readError } = await supabase
        .from('products')
        .select('stock')
        .eq('id', id)
        .eq('store_id', storeId)
        .maybeSingle();
      if (readError || !row) throw new Error(readError?.message || 'Produk tidak ditemukan');
      status = calculateProductStatus(Number(row.stock) || 0);
    }
    const { data, error } = await supabase
      .from('products')
      .update({ status })
      .eq('id', id)
      .eq('store_id', storeId)
      .select('id');
    if (error) throw new Error(error.message);
    // RLS menolak tanpa error: 0 baris berarti tidak berhak.
    if (!data || data.length === 0) throw new Error('Tidak berhak mengubah produk ini');

    const products = this.getStoredProducts(storeId);
    const idx = products.findIndex((p) => p.id === id);
    if (idx !== -1) {
      products[idx] = { ...products[idx], status };
      this.saveProducts(storeId, products);
    }
    return status;
  }

  /** Helper: cari storeId dari produk di localStorage (semua partisi) */
  private _findStoreIdForProduct(productId: string): string {
    // Cari di semua partisi yang ada
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PRODUCTS_KEY_PREFIX)) {
        try {
          const items: Product[] = JSON.parse(localStorage.getItem(key) || '[]');
          if (Array.isArray(items) && items.find((p) => p.id === productId)) {
            return key.replace(PRODUCTS_KEY_PREFIX, '');
          }
        } catch { /* ignore */ }
      }
    }
    return '';
  }

  async updateStock(id: string, newStock: number): Promise<Product> {
    return this.updateProduct(id, {
      stock: Math.max(0, newStock),
      status: calculateProductStatus(newStock),
    });
  }

  /**
   * Menghapus produk dari database lalu dari cache lokal.
   * `requireDatabase: true` (dipakai panel admin) membuat penghapusan gagal dengan error
   * bila database menolak atau tidak ada baris yang terhapus, sehingga produk tidak
   * "hilang" di layar padahal masih ada di database.
   */
  async deleteProduct(id: string, storeId?: string, options: { requireDatabase?: boolean } = {}): Promise<void> {
    // Temukan storeId yang tepat untuk isolasi
    const resolvedStoreId = storeId || this._findStoreIdForProduct(id);

    // 1. Sync delete ke Supabase terlebih dahulu — validasi ownership dengan store_id
    try {
      let query = supabase.from('products').delete().eq('id', id);
      if (resolvedStoreId) {
        query = query.eq('store_id', resolvedStoreId); // <- ownership check
      }
      const { data, error } = await query.select('id');
      if (error) {
        throw new Error(error.message || 'Gagal menghapus produk dari database.');
      }
      if (options.requireDatabase && (!data || data.length === 0)) {
        throw new Error('Produk tidak dapat dihapus. Produk tidak ditemukan atau Anda tidak berwenang.');
      }
    } catch (err: any) {
      if (options.requireDatabase) throw err;
      console.warn('[Supabase Database] Gagal hapus dari cloud:', err);
    }

    // 2. Delete from localStorage (partisi per toko)
    let remaining: Product[] = [];
    if (resolvedStoreId) {
      const current = this.getStoredProducts(resolvedStoreId);
      remaining = current.filter((p) => p.id !== id);
      this.saveProducts(resolvedStoreId, remaining);
    }

    // 3. Bersihkan dari CMS storage dan beri tahu subscriber
    if (typeof window !== 'undefined') {
      try {
        const saved = sessionStorage.getItem('microcms_cms_products') || localStorage.getItem('microcms_cms_products');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) {
            const next = parsed.filter((p: any) => p.id !== id);
            sessionStorage.setItem('microcms_cms_products', JSON.stringify(next));
            localStorage.setItem('microcms_cms_products', JSON.stringify(next));
          }
        }
      } catch (e) {}

      window.dispatchEvent(new CustomEvent('microcms_products_updated', { detail: remaining }));
      window.dispatchEvent(new Event('cms_draft_updated'));
    }
  }

  async getCategories(storeId: string): Promise<string[]> {
    const products = await this.getProductsByStore(storeId);
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set);
  }

  // Sinkronisasi manual/otomatis seluruh produk lokal ke Supabase
  async syncAllLocalToCloud(storeId: string): Promise<{ success: boolean; count: number; error?: string }> {
    const local = this.getStoredProducts(storeId);
    if (local.length === 0) {
      return { success: true, count: 0 };
    }

    let syncedCount = 0;
    for (const prod of local) {
      try {
        let cleanDesc = (prod.description || '').replace(/\s*<!--orig_price:\d+(?:\.\d+)?-->/g, '').trim();
        if (prod.originalPrice && prod.originalPrice > prod.price) {
          cleanDesc = `${cleanDesc} <!--orig_price:${prod.originalPrice}-->`.trim();
        }

        const { error } = await supabase.from('products').upsert({
          id: prod.id,
          store_id: storeId,
          name: prod.name,
          category: prod.category,
          price: prod.price,
          stock: prod.stock,
          sku: prod.sku || '',
          weight_grams: prod.weightGrams || 250,
          description: cleanDesc,
          image_url: prod.imageUrl || '',
          images: prod.images || [],
          status: prod.status,
          slug: prod.slug,
        });

        if (error) {
          return { success: false, count: syncedCount, error: `${error.message} (Code: ${error.code})` };
        }
        syncedCount++;
      } catch (err: any) {
        return { success: false, count: syncedCount, error: err?.message || 'Gagal tersambung ke Supabase' };
      }
    }

    return { success: true, count: syncedCount };
  }

  /**
   * Mengambil semua produk lintas toko untuk Admin dan Sub Admin Umum.
   */
  async getAllProducts(): Promise<Product[]> {
    try {
      const { data, error } = await supabase
        .from('products')
        .select('*')
        .order('created_at', { ascending: false });

      if (!error && data) {
        return data.map(mapSupabaseRowToProduct);
      }
    } catch (err: any) {
      console.warn('[productService] Error fetching all products from Supabase:', err);
    }

    // Fallback: pindai seluruh partisi produk di localStorage
    const allProducts: Product[] = [];
    if (typeof window !== 'undefined') {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith(PRODUCTS_KEY_PREFIX)) {
            const raw = localStorage.getItem(key);
            if (raw) {
              const parsed: Product[] = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                allProducts.push(...parsed.filter((p) => p && p.id));
              }
            }
          }
        }
      } catch (e) {
        console.warn('[productService] Error parsing local products:', e);
      }
    }
    return allProducts;
  }
}

export const productService = new ProductService();
