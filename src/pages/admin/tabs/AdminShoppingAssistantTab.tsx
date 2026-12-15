import React from 'react';
import { ShieldCheck, ShoppingBag, Trash2 } from 'lucide-react';
import { AdminTab } from '../types';
import { ShoppingAssistantChat } from '../components/ShoppingAssistantChat';

interface Props {
  isEn: boolean;
  language: 'id' | 'en';
  /** Sub-Admin Produk: bantuan kurasi + usulan. Sub-Admin Utama: rekomendasi belanja. */
  canCurate: boolean;
  /** ID user sesi: kunci riwayat chat di sessionStorage (tidak terlihat akun lain). */
  userId?: string;
  communityName?: string;
  onNavigate: (tab: AdminTab) => void;
}

/** Halaman penuh Asisten Belanja Komunitas (menu sidebar sub-admin). */
export const AdminShoppingAssistantTab: React.FC<Props> = ({ isEn, language, canCurate, userId, communityName, onNavigate }) => (
  <div className="space-y-4 flex flex-col">
    <ShoppingAssistantChat
      isEn={isEn}
      language={language}
      canCurate={canCurate}
      userId={userId}
      onNavigate={onNavigate}
      renderToolbar={({ hasMessages, clear }) => (
        <div className="pb-3 border-b border-[#E5E0DD] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-semibold text-[#1F1F1F] tracking-tight flex items-center gap-2.5">
              <ShoppingBag className="w-5 h-5 text-[#66000E]" />
              <span>
                {isEn ? 'Community Shopping Assistant' : 'Asisten Belanja Komunitas'}
                {communityName ? <span className="text-gray-400 font-normal"> · {communityName}</span> : null}
              </span>
            </h1>
            <p className="text-xs text-gray-500 mt-0.5 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 shrink-0" />
              {canCurate
                ? isEn
                  ? 'The agent reads member-store products and only proposes curation results; you review and save them in Product Curation.'
                  : 'Agen membaca produk toko binaan dan hanya mengusulkan hasil kurasi; Anda yang meninjau dan menyimpannya di Kurasi Produk.'
                : isEn
                ? 'The agent builds shopping recommendations from member-store products. Prices and stock come from the database.'
                : 'Agen menyusun rekomendasi belanja dari produk toko binaan. Harga dan stok diambil dari database.'}
            </p>
          </div>
          {hasMessages && (
            <button
              onClick={clear}
              className="px-3 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {isEn ? 'Clear chat' : 'Hapus percakapan'}
            </button>
          )}
        </div>
      )}
    />
  </div>
);
