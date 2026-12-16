import { supabase } from './supabaseClient';

/**
 * Portal Interaksi Komunitas (Modul Komunitas): ruang komunikasi Sub-Admin Utama &
 * Sub-Admin Produk dalam satu komunitas. Semua baca/tulis lewat RPC `portal_*` yang memeriksa
 * sesi, peran, komunitas, dan input (supabase/migrations/20261215_community_portal.sql).
 */

export type PortalPostKind = 'announcement' | 'discussion' | 'tip' | 'curation_report';
export type PortalRole = 'lead' | 'product';

export interface PortalPost {
  id: string;
  kind: PortalPostKind;
  title: string;
  body: string;
  isPinned: boolean;
  createdAt: string;
  editedAt?: string;
  authorId?: string;
  authorName: string;
  authorRole: PortalRole | 'other';
  commentCount: number;
  canEdit: boolean;
  canDelete: boolean;
}

export interface PortalComment {
  id: string;
  body: string;
  createdAt: string;
  authorId?: string;
  authorName: string;
  authorRole: PortalRole | 'other';
  canDelete: boolean;
}

export type PortalErrorCode =
  | 'forbidden'
  | 'invalid_kind'
  | 'kind_not_allowed'
  | 'invalid_title'
  | 'invalid_body'
  | 'invalid_comment'
  | 'post_not_found'
  | 'comment_not_found'
  | 'not_author'
  | 'pin_limit'
  | 'rate_limited'
  | 'unknown';

const KNOWN: PortalErrorCode[] = [
  'forbidden',
  'invalid_kind',
  'kind_not_allowed',
  'invalid_title',
  'invalid_body',
  'invalid_comment',
  'post_not_found',
  'comment_not_found',
  'not_author',
  'pin_limit',
  'rate_limited',
];

export class PortalError extends Error {
  code: PortalErrorCode;
  constructor(code: PortalErrorCode) {
    super(code);
    this.code = code;
  }
}

export const PORTAL_TITLE_MIN = 3;
export const PORTAL_TITLE_MAX = 120;
export const PORTAL_BODY_MIN = 5;
export const PORTAL_BODY_MAX = 3000;
export const PORTAL_COMMENT_MAX = 1000;

/** Jenis postingan yang boleh dibuat tiap kelompok peran (sama dengan aturan di database). */
export const PORTAL_KINDS_BY_ROLE: Record<PortalRole, PortalPostKind[]> = {
  lead: ['announcement', 'discussion'],
  product: ['tip', 'curation_report', 'discussion'],
};

export const portalKindLabel = (kind: PortalPostKind, isEn: boolean): string => {
  switch (kind) {
    case 'announcement':
      return isEn ? 'Announcement' : 'Pengumuman';
    case 'tip':
      return isEn ? 'Product tip' : 'Tips produk';
    case 'curation_report':
      return isEn ? 'Curation report' : 'Laporan kurasi';
    default:
      return isEn ? 'Discussion' : 'Diskusi';
  }
};

export const portalRoleLabel = (role: PortalRole | 'other', isEn: boolean): string => {
  if (role === 'lead') return isEn ? 'General Admin' : 'Admin Umum';
  if (role === 'product') return isEn ? 'Product Admin' : 'Admin Produk';
  return isEn ? 'Staff' : 'Staf';
};

/** `context: 'comment'` memakai kalimat untuk komentar (mis. batas laju komentar). */
export const portalErrorText = (code: PortalErrorCode, isEn: boolean, context: 'post' | 'comment' = 'post'): string => {
  if (code === 'rate_limited' && context === 'comment') {
    return isEn ? 'Too many comments. Please try again later.' : 'Terlalu banyak komentar. Coba lagi nanti.';
  }
  switch (code) {
    case 'forbidden':
      return isEn ? 'You are not allowed to do this.' : 'Anda tidak berwenang melakukan tindakan ini.';
    case 'invalid_kind':
    case 'kind_not_allowed':
      return isEn ? 'Your role cannot create this type of post.' : 'Peran Anda tidak dapat membuat jenis postingan ini.';
    case 'invalid_title':
      return isEn
        ? `Title must be ${PORTAL_TITLE_MIN}–${PORTAL_TITLE_MAX} characters.`
        : `Judul harus ${PORTAL_TITLE_MIN}–${PORTAL_TITLE_MAX} karakter.`;
    case 'invalid_body':
      return isEn
        ? `Content must be ${PORTAL_BODY_MIN}–${PORTAL_BODY_MAX} characters.`
        : `Isi harus ${PORTAL_BODY_MIN}–${PORTAL_BODY_MAX} karakter.`;
    case 'invalid_comment':
      return isEn ? `Comments must be 1–${PORTAL_COMMENT_MAX} characters.` : `Komentar harus 1–${PORTAL_COMMENT_MAX} karakter.`;
    case 'post_not_found':
      return isEn ? 'This post no longer exists.' : 'Postingan ini sudah tidak ada.';
    case 'comment_not_found':
      return isEn ? 'This comment no longer exists.' : 'Komentar ini sudah tidak ada.';
    case 'not_author':
      return isEn ? 'Only the author can edit this post.' : 'Hanya penulis yang dapat mengubah postingan ini.';
    case 'pin_limit':
      return isEn ? 'Up to 5 posts can be pinned. Unpin one first.' : 'Maksimal 5 postingan tersemat. Lepas salah satu dulu.';
    case 'rate_limited':
      return isEn ? 'Too many posts. Please try again later.' : 'Terlalu banyak postingan. Coba lagi nanti.';
    default:
      return isEn ? 'Request failed. Please try again.' : 'Permintaan gagal. Silakan coba lagi.';
  }
};

const toCode = (raw: unknown): PortalErrorCode => (KNOWN.includes(raw as PortalErrorCode) ? (raw as PortalErrorCode) : 'unknown');

async function rpc<T = any>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new PortalError('unknown');
  if (!data?.success) throw new PortalError(toCode(data?.code));
  return data as T;
}

const roleOf = (r: unknown): PortalRole | 'other' => (r === 'lead' || r === 'product' ? r : 'other');

const mapPost = (r: any): PortalPost => ({
  id: String(r.id),
  kind: r.kind,
  title: String(r.title || ''),
  body: String(r.body || ''),
  isPinned: !!r.is_pinned,
  createdAt: r.created_at,
  editedAt: r.edited_at || undefined,
  authorId: r.author_id || undefined,
  authorName: String(r.author_name || ''),
  authorRole: roleOf(r.author_role),
  commentCount: Number(r.comment_count || 0),
  canEdit: !!r.can_edit,
  canDelete: !!r.can_delete,
});

const mapComment = (r: any): PortalComment => ({
  id: String(r.id),
  body: String(r.body || ''),
  createdAt: r.created_at,
  authorId: r.author_id || undefined,
  authorName: String(r.author_name || ''),
  authorRole: roleOf(r.author_role),
  canDelete: !!r.can_delete,
});

export const portalService = {
  async listPosts(opts: { kind?: PortalPostKind; before?: string; limit?: number } = {}): Promise<{
    role: PortalRole;
    userId: string;
    posts: PortalPost[];
  }> {
    const data = await rpc('portal_list_posts', {
      p_kind: opts.kind ?? null,
      p_limit: opts.limit ?? 30,
      p_before: opts.before ?? null,
    });
    return {
      role: data.role === 'lead' ? 'lead' : 'product',
      userId: String(data.user_id || ''),
      posts: (data.posts || []).map(mapPost),
    };
  },

  /** Satu postingan (mis. dibuka dari notifikasi). Melempar PortalError('post_not_found') bila sudah tidak ada. */
  async getPost(postId: string): Promise<PortalPost> {
    const data = await rpc('portal_get_post', { p_post_id: postId });
    return mapPost(data.post);
  },

  async listComments(postId: string): Promise<PortalComment[]> {
    const data = await rpc('portal_list_comments', { p_post_id: postId });
    return (data.comments || []).map(mapComment);
  },

  async createPost(kind: PortalPostKind, title: string, body: string): Promise<string> {
    const data = await rpc('portal_create_post', { p_kind: kind, p_title: title.trim(), p_body: body.trim() });
    return String(data.id);
  },

  async updatePost(postId: string, title: string, body: string): Promise<void> {
    await rpc('portal_update_post', { p_post_id: postId, p_title: title.trim(), p_body: body.trim() });
  },

  async deletePost(postId: string): Promise<void> {
    await rpc('portal_delete_post', { p_post_id: postId });
  },

  async setPinned(postId: string, pinned: boolean): Promise<void> {
    await rpc('portal_set_pin', { p_post_id: postId, p_pinned: pinned });
  },

  async createComment(postId: string, body: string): Promise<string> {
    const data = await rpc('portal_create_comment', { p_post_id: postId, p_body: body.trim() });
    return String(data.id);
  },

  async deleteComment(commentId: string): Promise<void> {
    await rpc('portal_delete_comment', { p_comment_id: commentId });
  },
};
