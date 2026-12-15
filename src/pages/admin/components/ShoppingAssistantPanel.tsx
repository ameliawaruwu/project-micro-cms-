import React, { useEffect, useRef } from 'react';
import { ShoppingBag, X, Trash2, Maximize2 } from 'lucide-react';
import { AdminTab } from '../types';
import { ShoppingAssistantChat } from './ShoppingAssistantChat';

interface Props {
  open: boolean;
  onClose: () => void;
  isEn: boolean;
  language: 'id' | 'en';
  canCurate: boolean;
  /** ID user sesi: kunci riwayat chat di sessionStorage (tidak terlihat akun lain). */
  userId?: string;
  communityName?: string;
  onNavigate: (tab: AdminTab) => void;
}

/**
 * Asisten Belanja sebagai panel geser dari kanan (slide-over), bisa dibuka dari halaman
 * sub-admin mana pun tanpa meninggalkan halaman. Riwayat chat sama dengan halaman penuh.
 */
export const ShoppingAssistantPanel: React.FC<Props> = ({ open, onClose, isEn, language, canCurate, userId, communityName, onNavigate }) => {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    panelRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-gray-900/30 backdrop-blur-xs" onClick={onClose} role="presentation" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shopping-assistant-panel-title"
        className="relative h-full w-full sm:w-[440px] bg-white shadow-2xl border-l border-gray-200 flex flex-col animate-in slide-in-from-right duration-200"
      >
        <ShoppingAssistantChat
          isEn={isEn}
          language={language}
          canCurate={canCurate}
          userId={userId}
          onNavigate={onNavigate}
          variant="panel"
          onProposalApplied={onClose}
          renderToolbar={({ hasMessages, clear }) => (
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#E5E0DD] shrink-0">
              <div className="min-w-0">
                <h2 id="shopping-assistant-panel-title" className="text-sm font-semibold text-[#1F1F1F] flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-[#66000E] shrink-0" />
                  <span className="truncate">{isEn ? 'Shopping Assistant' : 'Asisten Belanja'}</span>
                </h2>
                {communityName && <p className="text-[11px] text-gray-400 truncate">{communityName}</p>}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {hasMessages && (
                  <button
                    onClick={clear}
                    className="p-1.5 rounded-md text-gray-500 hover:text-gray-800 hover:bg-gray-100 cursor-pointer"
                    title={isEn ? 'Clear chat' : 'Hapus percakapan'}
                    aria-label={isEn ? 'Clear chat' : 'Hapus percakapan'}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
                <button
                  onClick={() => {
                    onNavigate('shopping-assistant');
                    onClose();
                  }}
                  className="p-1.5 rounded-md text-gray-500 hover:text-gray-800 hover:bg-gray-100 cursor-pointer"
                  title={isEn ? 'Open full page' : 'Buka halaman penuh'}
                  aria-label={isEn ? 'Open full page' : 'Buka halaman penuh'}
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
                <button
                  onClick={onClose}
                  className="p-1.5 rounded-md text-gray-500 hover:text-gray-800 hover:bg-gray-100 cursor-pointer"
                  title={isEn ? 'Close' : 'Tutup'}
                  aria-label={isEn ? 'Close' : 'Tutup'}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
};
