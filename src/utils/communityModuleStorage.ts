/**
 * Penyimpanan sementara Modul Komunitas di sessionStorage: riwayat chat Asisten Belanja dan
 * draf kurasi ("Pakai usulan"). Kunci selalu memuat ID user agar akun lain yang login di tab
 * yang sama tidak melihat percakapan/usulan akun sebelumnya. Semua kunci dihapus saat logout
 * (authService.logout → clearCommunityModuleStorage).
 *
 * Sengaja tanpa import agar aman dipakai dari authService.
 */

export const ASSISTANT_CHAT_PREFIX = 'lapakq_community_assistant_chat';
export const CURATION_DRAFT_PREFIX = 'lapakq_curation_draft';

const PREFIXES = [ASSISTANT_CHAT_PREFIX, CURATION_DRAFT_PREFIX];

/** Kunci per user, mis. `lapakq_community_assistant_chat:u_123`. Tanpa user → null (tidak disimpan). */
export const userScopedKey = (prefix: string, userId?: string | null): string | null => {
  const id = String(userId || '').trim();
  return id ? `${prefix}:${id}` : null;
};

/** Hapus semua data Modul Komunitas di sessionStorage (termasuk kunci lama tanpa ID user). */
export function clearCommunityModuleStorage(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && PREFIXES.some((p) => k === p || k.startsWith(`${p}:`))) keys.push(k);
    }
    keys.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // sessionStorage tidak tersedia: tidak ada yang perlu dihapus.
  }
}
