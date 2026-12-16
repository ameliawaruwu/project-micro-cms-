import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessagesSquare,
  Plus,
  Pin,
  PinOff,
  Pencil,
  Trash2,
  MessageCircle,
  Send,
  Loader2,
  X,
  RotateCcw,
  Megaphone,
  Lightbulb,
  ClipboardList,
} from 'lucide-react';
import { User } from '../../../types';
import {
  portalService,
  portalErrorText,
  portalKindLabel,
  portalRoleLabel,
  PortalError,
  PortalComment,
  PortalPost,
  PortalPostKind,
  PortalRole,
  PORTAL_KINDS_BY_ROLE,
  PORTAL_TITLE_MAX,
  PORTAL_TITLE_MIN,
  PORTAL_BODY_MAX,
  PORTAL_BODY_MIN,
  PORTAL_COMMENT_MAX,
} from '../../../services/portalService';
import { curationService, curationErrorText, CurationError } from '../../../services/curationService';

interface Props {
  currentUser?: User | null;
  language?: string;
  onShowToast?: (msg: string) => void;
  /** Postingan yang dibuka dari notifikasi: digulir, disorot, dan komentarnya dibuka. */
  focusPostId?: string | null;
  /** Dipanggil setelah focusPostId diproses agar tidak diulang. */
  onFocusHandled?: () => void;
}

type KindFilter = 'all' | PortalPostKind;

const PAGE_SIZE = 20;
/** Jeda pengecekan postingan baru. */
const PORTAL_REFRESH_MS = 60_000;

const KIND_STYLE: Record<PortalPostKind, { badge: string; icon: typeof Megaphone }> = {
  announcement: { badge: 'bg-[#66000E]/10 text-[#66000E] border-[#66000E]/20', icon: Megaphone },
  discussion: { badge: 'bg-gray-100 text-gray-700 border-gray-200', icon: MessagesSquare },
  tip: { badge: 'bg-amber-50 text-amber-700 border-amber-200', icon: Lightbulb },
  curation_report: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', icon: ClipboardList },
};

const errCode = (err: unknown) => (err instanceof PortalError ? err.code : 'unknown');

export const AdminPortalTab: React.FC<Props> = ({ currentUser, language = 'id', onShowToast, focusPostId, onFocusHandled }) => {
  const isEn = language === 'en';
  const locale = isEn ? 'en-US' : 'id-ID';
  const notify = (msg: string) => onShowToast?.(msg);
  const communityName = (currentUser?.communityName || '').trim();

  const [role, setRole] = useState<PortalRole | null>(null);
  const [posts, setPosts] = useState<PortalPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');

  // Form buat / ubah postingan
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PortalPost | null>(null);
  const [formKind, setFormKind] = useState<PortalPostKind>('discussion');
  const [formTitle, setFormTitle] = useState('');
  const [formBody, setFormBody] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Komentar per postingan
  const [openThreads, setOpenThreads] = useState<Record<string, boolean>>({});
  const [comments, setComments] = useState<Record<string, PortalComment[]>>({});
  const [threadLoading, setThreadLoading] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sendingComment, setSendingComment] = useState<string | null>(null);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busyPost, setBusyPost] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  const allowedKinds = role ? PORTAL_KINDS_BY_ROLE[role] : [];

  const load = async (kind: KindFilter = kindFilter) => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await portalService.listPosts({ kind: kind === 'all' ? undefined : kind, limit: PAGE_SIZE });
      setRole(res.role);
      setPosts(res.posts);
      setHasMore(res.posts.length >= PAGE_SIZE);
      setNewCount(0);
    } catch (err) {
      console.error('[AdminPortalTab] load error:', err);
      const code = errCode(err);
      setLoadError(code === 'unknown' ? (isEn ? 'Failed to load the portal.' : 'Gagal memuat portal.') : portalErrorText(code, isEn));
    } finally {
      setLoading(false);
    }
  };

  // Cek postingan baru berkala (tanpa mengganti daftar yang sedang dibaca): tampilkan
  // penanda "N postingan baru" yang bisa diklik. Berhenti saat tab browser tersembunyi
  // atau form terbuka; juga dicek saat jendela kembali difokuskan.
  const [newCount, setNewCount] = useState(0);
  const postsRef = useRef<PortalPost[]>([]);
  postsRef.current = posts;
  useEffect(() => {
    if (loading || loadError) return;
    let stopped = false;
    const check = async () => {
      if (stopped || document.hidden || formOpen) return;
      try {
        const res = await portalService.listPosts({ kind: kindFilter === 'all' ? undefined : kindFilter, limit: PAGE_SIZE });
        if (stopped) return;
        const known = new Set(postsRef.current.map((p) => p.id));
        const newest = postsRef.current.reduce((max, p) => (p.createdAt > max ? p.createdAt : max), '');
        setNewCount(res.posts.filter((p) => !known.has(p.id) && p.createdAt > newest).length);
      } catch {
        // Diam saja: pengecekan berikutnya akan mencoba lagi.
      }
    };
    const timer = window.setInterval(check, PORTAL_REFRESH_MS);
    window.addEventListener('focus', check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [loading, loadError, kindFilter, formOpen]);

  useEffect(() => {
    load(kindFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kindFilter]);

  const loadMore = async () => {
    const oldest = [...posts].filter((p) => !p.isPinned).pop();
    if (!oldest) return;
    setLoadingMore(true);
    try {
      const res = await portalService.listPosts({
        kind: kindFilter === 'all' ? undefined : kindFilter,
        before: oldest.createdAt,
        limit: PAGE_SIZE,
      });
      setPosts((prev) => [...prev, ...res.posts.filter((p) => !prev.some((x) => x.id === p.id))]);
      setHasMore(res.posts.length >= PAGE_SIZE);
    } catch (err) {
      notify(portalErrorText(errCode(err), isEn));
    } finally {
      setLoadingMore(false);
    }
  };

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  // ---- Form postingan ----
  const openCreate = () => {
    setEditing(null);
    setFormKind(role === 'lead' ? 'announcement' : 'tip');
    setFormTitle('');
    setFormBody('');
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (p: PortalPost) => {
    setEditing(p);
    setFormKind(p.kind);
    setFormTitle(p.title);
    setFormBody(p.body);
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    if (saving) return;
    setFormOpen(false);
  };

  useEffect(() => {
    if (!formOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeForm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen, saving]);

  const submitForm = async () => {
    const title = formTitle.trim();
    const body = formBody.trim();
    if (title.length < PORTAL_TITLE_MIN || title.length > PORTAL_TITLE_MAX) {
      setFormError(portalErrorText('invalid_title', isEn));
      return;
    }
    if (body.length < PORTAL_BODY_MIN || body.length > PORTAL_BODY_MAX) {
      setFormError(portalErrorText('invalid_body', isEn));
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      if (editing) {
        await portalService.updatePost(editing.id, title, body);
        notify(isEn ? 'Post updated.' : 'Postingan diperbarui.');
      } else {
        await portalService.createPost(formKind, title, body);
        notify(isEn ? 'Post published to the portal.' : 'Postingan diterbitkan di portal.');
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      setFormError(portalErrorText(errCode(err), isEn));
    } finally {
      setSaving(false);
    }
  };

  // Laporan kurasi: isi judul & isi dari ringkasan kurasi komunitas (data dari database).
  // Teks menjadi isi postingan biasa yang masih bisa diedit sebelum diterbitkan.
  const [fillingReport, setFillingReport] = useState(false);
  const fillFromCurationSummary = async () => {
    if (formBody.trim() && !window.confirm(isEn ? 'Replace the current content with the curation summary?' : 'Ganti isi saat ini dengan ringkasan kurasi?')) {
      return;
    }
    setFillingReport(true);
    setFormError('');
    try {
      const { metrics: m } = await curationService.listProducts({ limit: 1 });
      const assessed = m.total - m.pending;
      const pct = m.total ? Math.round((assessed / m.total) * 100) : 0;
      const date = new Date().toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
      const n = (v: number) => v.toLocaleString(locale);
      if (isEn) {
        setFormTitle(`Curation report — ${date}`.slice(0, PORTAL_TITLE_MAX));
        setFormBody(
          [
            `Product curation progress${communityName ? ` for ${communityName}` : ''}: ${n(assessed)} of ${n(m.total)} products assessed (${pct}%).`,
            '',
            `- Recommended: ${n(m.recommended)} (community picks: ${n(m.featured)})`,
            `- Needs improvement: ${n(m.needs_improvement)}`,
            `- Not recommended: ${n(m.not_recommended)}`,
            `- Not assessed yet: ${n(m.pending)}`,
            '',
            'Next steps: ',
          ].join('\n')
        );
      } else {
        setFormTitle(`Laporan kurasi — ${date}`.slice(0, PORTAL_TITLE_MAX));
        setFormBody(
          [
            `Perkembangan kurasi produk${communityName ? ` ${communityName}` : ''}: ${n(assessed)} dari ${n(m.total)} produk sudah dinilai (${pct}%).`,
            '',
            `- Direkomendasikan: ${n(m.recommended)} (unggulan komunitas: ${n(m.featured)})`,
            `- Perlu perbaikan: ${n(m.needs_improvement)}`,
            `- Tidak direkomendasikan: ${n(m.not_recommended)}`,
            `- Belum dinilai: ${n(m.pending)}`,
            '',
            'Langkah berikutnya: ',
          ].join('\n')
        );
      }
    } catch (err) {
      setFormError(curationErrorText(err instanceof CurationError ? err.code : 'unknown', isEn));
    } finally {
      setFillingReport(false);
    }
  };

  // ---- Aksi postingan ----
  const togglePin = async (p: PortalPost) => {
    setBusyPost(p.id);
    try {
      await portalService.setPinned(p.id, !p.isPinned);
      notify(p.isPinned ? (isEn ? 'Post unpinned.' : 'Sematan dilepas.') : (isEn ? 'Post pinned.' : 'Postingan disematkan.'));
      await load();
    } catch (err) {
      notify(portalErrorText(errCode(err), isEn));
    } finally {
      setBusyPost(null);
    }
  };

  const deletePost = async (p: PortalPost) => {
    setBusyPost(p.id);
    try {
      await portalService.deletePost(p.id);
      setPosts((prev) => prev.filter((x) => x.id !== p.id));
      notify(isEn ? 'Post deleted.' : 'Postingan dihapus.');
    } catch (err) {
      notify(portalErrorText(errCode(err), isEn));
    } finally {
      setBusyPost(null);
      setConfirmDelete(null);
    }
  };

  // ---- Komentar ----
  const loadThread = async (postId: string) => {
    setThreadLoading((m) => ({ ...m, [postId]: true }));
    try {
      const list = await portalService.listComments(postId);
      setComments((m) => ({ ...m, [postId]: list }));
      setPosts((prev) => prev.map((p) => (p.id === postId ? { ...p, commentCount: list.length } : p)));
    } catch (err) {
      notify(portalErrorText(errCode(err), isEn));
    } finally {
      setThreadLoading((m) => ({ ...m, [postId]: false }));
    }
  };

  const toggleThread = (postId: string) => {
    const open = !openThreads[postId];
    setOpenThreads((m) => ({ ...m, [postId]: open }));
    if (open) loadThread(postId);
  };

  const sendComment = async (postId: string) => {
    const body = (drafts[postId] || '').trim();
    if (!body) return;
    setSendingComment(postId);
    try {
      await portalService.createComment(postId, body);
      setDrafts((m) => ({ ...m, [postId]: '' }));
      await loadThread(postId);
    } catch (err) {
      notify(portalErrorText(errCode(err), isEn, 'comment'));
    } finally {
      setSendingComment(null);
    }
  };

  const deleteComment = async (postId: string, commentId: string) => {
    try {
      await portalService.deleteComment(commentId);
      await loadThread(postId);
    } catch (err) {
      notify(portalErrorText(errCode(err), isEn));
    }
  };

  // Dibuka dari notifikasi: tampilkan postingan itu (ambil dari server bila belum dimuat).
  useEffect(() => {
    if (!focusPostId || loading) return;
    const id = focusPostId;
    onFocusHandled?.();
    (async () => {
      if (!posts.some((p) => p.id === id)) {
        try {
          const post = await portalService.getPost(id);
          setPosts((prev) => (prev.some((x) => x.id === id) ? prev : [post, ...prev]));
        } catch (err) {
          notify(portalErrorText(errCode(err), isEn));
          return;
        }
      }
      setExpanded((m) => ({ ...m, [id]: true }));
      setOpenThreads((m) => ({ ...m, [id]: true }));
      loadThread(id);
      setHighlightId(id);
      window.setTimeout(() => {
        document.getElementById(`portal-post-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
      window.setTimeout(() => setHighlightId((cur) => (cur === id ? null : cur)), 4000);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPostId, loading]);

  const filters: { key: KindFilter; label: string }[] = useMemo(
    () => [
      { key: 'all', label: isEn ? 'All' : 'Semua' },
      { key: 'announcement', label: portalKindLabel('announcement', isEn) },
      { key: 'discussion', label: portalKindLabel('discussion', isEn) },
      { key: 'tip', label: portalKindLabel('tip', isEn) },
      { key: 'curation_report', label: portalKindLabel('curation_report', isEn) },
    ],
    [isEn]
  );

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-gray-200 shadow-xs">
        <div className="flex items-center gap-2">
          <div className="p-2 bg-[#66000E]/10 rounded-lg text-[#66000E]">
            <MessagesSquare className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-gray-900">
              {isEn ? 'Community Portal' : 'Portal Komunitas'}
              {communityName ? ` — ${communityName}` : ''}
            </h1>
            <p className="text-xs text-gray-500">
              {isEn
                ? 'A shared space for the General Admin and Product Admin: announcements, discussions, product tips, and curation reports.'
                : 'Ruang bersama Admin Umum dan Admin Produk: pengumuman, diskusi, tips produk, dan laporan kurasi.'}
            </p>
          </div>
        </div>
        {role && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-[#66000E] hover:bg-[#4d000a] text-white text-xs font-semibold rounded-lg shadow-xs transition cursor-pointer self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            {isEn ? 'New post' : 'Buat postingan'}
          </button>
        )}
      </div>

      {/* Filter jenis */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label={isEn ? 'Post type' : 'Jenis postingan'}>
        {filters.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={kindFilter === f.key}
            onClick={() => setKindFilter(f.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition cursor-pointer ${
              kindFilter === f.key ? 'bg-[#66000E] text-white border-[#66000E]' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {newCount > 0 && !loading && (
        <button
          type="button"
          onClick={() => load()}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[#66000E]/20 bg-[#66000E]/5 text-xs font-semibold text-[#66000E] hover:bg-[#66000E]/10 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          {isEn
            ? `${newCount} new post${newCount > 1 ? 's' : ''}. Show`
            : `${newCount} postingan baru. Tampilkan`}
        </button>
      )}

      {/* Daftar postingan */}
      {loading ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs py-16 flex flex-col items-center justify-center text-gray-400 gap-2">
          <Loader2 className="w-6 h-6 animate-spin text-[#66000E]" />
          <span className="text-xs">{isEn ? 'Loading posts…' : 'Memuat postingan…'}</span>
        </div>
      ) : loadError ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs py-16 text-center">
          <p className="text-sm font-medium text-gray-700">{loadError}</p>
          <button
            type="button"
            onClick={() => load()}
            className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {isEn ? 'Try again' : 'Coba lagi'}
          </button>
        </div>
      ) : posts.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs py-16 text-center text-gray-400">
          <MessagesSquare className="w-10 h-10 mx-auto stroke-1 mb-2 opacity-60" />
          <p className="text-sm font-medium text-gray-600">
            {kindFilter === 'all'
              ? (isEn ? 'No posts yet. Start the conversation.' : 'Belum ada postingan. Mulai percakapan pertama.')
              : (isEn ? 'No posts of this type yet.' : 'Belum ada postingan jenis ini.')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {posts.map((p) => {
            const style = KIND_STYLE[p.kind] || KIND_STYLE.discussion;
            const KindIcon = style.icon;
            const long = p.body.length > 400;
            const showFull = expanded[p.id] || !long;
            const threadOpen = !!openThreads[p.id];
            const thread = comments[p.id] || [];
            return (
              <article
                key={p.id}
                id={`portal-post-${p.id}`}
                className={`bg-white rounded-xl border shadow-xs scroll-mt-4 transition-shadow ${
                  highlightId === p.id
                    ? 'border-[#66000E] ring-2 ring-[#66000E]/20'
                    : p.isPinned
                      ? 'border-[#66000E]/30'
                      : 'border-gray-200'
                }`}
              >
                <div className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${style.badge}`}>
                          <KindIcon className="w-3 h-3" />
                          {portalKindLabel(p.kind, isEn)}
                        </span>
                        {p.isPinned && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#66000E]">
                            <Pin className="w-3 h-3" />
                            {isEn ? 'Pinned' : 'Disematkan'}
                          </span>
                        )}
                      </div>
                      <h2 className="text-sm font-bold text-gray-900 break-words">{p.title}</h2>
                      <p className="text-[11px] text-gray-500">
                        {p.authorName || portalRoleLabel(p.authorRole, isEn)} · {portalRoleLabel(p.authorRole, isEn)} · {formatDate(p.createdAt)}
                        {p.editedAt ? (isEn ? ' · edited' : ' · diubah') : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      {role === 'lead' && (
                        <button
                          type="button"
                          onClick={() => togglePin(p)}
                          disabled={busyPost === p.id}
                          className="p-1.5 rounded-md text-gray-500 hover:text-[#66000E] hover:bg-gray-100 cursor-pointer disabled:opacity-50"
                          title={p.isPinned ? (isEn ? 'Unpin' : 'Lepas sematan') : (isEn ? 'Pin' : 'Sematkan')}
                          aria-label={p.isPinned ? (isEn ? 'Unpin' : 'Lepas sematan') : (isEn ? 'Pin' : 'Sematkan')}
                        >
                          {p.isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      {p.canEdit && (
                        <button
                          type="button"
                          onClick={() => openEdit(p)}
                          className="p-1.5 rounded-md text-gray-500 hover:text-gray-800 hover:bg-gray-100 cursor-pointer"
                          title={isEn ? 'Edit' : 'Ubah'}
                          aria-label={isEn ? 'Edit' : 'Ubah'}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {p.canDelete && (
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(p.id)}
                          className="p-1.5 rounded-md text-gray-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                          title={isEn ? 'Delete' : 'Hapus'}
                          aria-label={isEn ? 'Delete' : 'Hapus'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-gray-700 whitespace-pre-line break-words leading-relaxed">
                    {showFull ? p.body : `${p.body.slice(0, 400).trimEnd()}…`}
                  </p>
                  {long && (
                    <button
                      type="button"
                      onClick={() => setExpanded((m) => ({ ...m, [p.id]: !m[p.id] }))}
                      className="text-[11px] font-semibold text-[#66000E] cursor-pointer"
                    >
                      {showFull ? (isEn ? 'Show less' : 'Tampilkan lebih sedikit') : (isEn ? 'Read more' : 'Selengkapnya')}
                    </button>
                  )}

                  {confirmDelete === p.id && (
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-red-50 border border-red-100 rounded-lg px-3 py-2 text-xs">
                      <span className="text-red-700">
                        {p.canEdit
                          ? (isEn ? 'Delete this post and its comments?' : 'Hapus postingan ini beserta komentarnya?')
                          : (isEn ? 'Remove this post as a moderator?' : 'Hapus postingan ini sebagai moderator?')}
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(null)}
                          className="px-2.5 py-1 rounded-md border border-gray-200 bg-white font-semibold cursor-pointer"
                        >
                          {isEn ? 'Cancel' : 'Batal'}
                        </button>
                        <button
                          type="button"
                          onClick={() => deletePost(p)}
                          disabled={busyPost === p.id}
                          className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {isEn ? 'Delete' : 'Hapus'}
                        </button>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => toggleThread(p.id)}
                    aria-expanded={threadOpen}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-gray-600 hover:text-[#66000E] cursor-pointer"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    {isEn ? `${p.commentCount} comment${p.commentCount === 1 ? '' : 's'}` : `${p.commentCount} komentar`}
                  </button>
                </div>

                {threadOpen && (
                  <div className="border-t border-gray-100 bg-gray-50/60 px-4 py-3 space-y-2.5 rounded-b-xl">
                    {threadLoading[p.id] && thread.length === 0 ? (
                      <p className="text-[11px] text-gray-400">{isEn ? 'Loading comments…' : 'Memuat komentar…'}</p>
                    ) : thread.length === 0 ? (
                      <p className="text-[11px] text-gray-400">{isEn ? 'No comments yet.' : 'Belum ada komentar.'}</p>
                    ) : (
                      <ul className="space-y-2">
                        {thread.map((c) => (
                          <li key={c.id} className="flex items-start justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <p className="text-[11px] text-gray-500">
                                <span className="font-semibold text-gray-800">{c.authorName || portalRoleLabel(c.authorRole, isEn)}</span>
                                {' · '}
                                {portalRoleLabel(c.authorRole, isEn)} · {formatDate(c.createdAt)}
                              </p>
                              <p className="text-gray-700 whitespace-pre-line break-words">{c.body}</p>
                            </div>
                            {c.canDelete && (
                              <button
                                type="button"
                                onClick={() => deleteComment(p.id, c.id)}
                                className="p-1 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                                title={isEn ? 'Delete comment' : 'Hapus komentar'}
                                aria-label={isEn ? 'Delete comment' : 'Hapus komentar'}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        sendComment(p.id);
                      }}
                      className="flex gap-2"
                    >
                      <input
                        type="text"
                        value={drafts[p.id] || ''}
                        onChange={(e) => setDrafts((m) => ({ ...m, [p.id]: e.target.value.slice(0, PORTAL_COMMENT_MAX) }))}
                        placeholder={isEn ? 'Write a comment…' : 'Tulis komentar…'}
                        aria-label={isEn ? 'Comment' : 'Komentar'}
                        className="flex-1 px-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:border-[#66000E]"
                      />
                      <button
                        type="submit"
                        disabled={sendingComment === p.id || !(drafts[p.id] || '').trim()}
                        className="px-3 bg-[#66000E] text-white rounded-lg disabled:opacity-50 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                      >
                        {sendingComment === p.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                        {isEn ? 'Send' : 'Kirim'}
                      </button>
                    </form>
                  </div>
                )}
              </article>
            );
          })}

          {hasMore && (
            <div className="text-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-200 bg-white hover:bg-gray-50 cursor-pointer disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isEn ? 'Load older posts' : 'Muat postingan lama'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Modal buat / ubah postingan */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900/40 backdrop-blur-xs"
          onClick={closeForm}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="portal-form-title"
            className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 p-4 border-b border-gray-100">
              <h2 id="portal-form-title" className="text-base font-bold text-gray-900">
                {editing ? (isEn ? 'Edit post' : 'Ubah postingan') : (isEn ? 'New post' : 'Buat postingan')}
              </h2>
              <button
                type="button"
                onClick={closeForm}
                className="p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
                aria-label={isEn ? 'Close' : 'Tutup'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              {!editing && (
                <fieldset>
                  <legend className="text-xs font-semibold text-gray-700 mb-1.5">{isEn ? 'Type' : 'Jenis'}</legend>
                  <div className="flex flex-wrap gap-2">
                    {allowedKinds.map((k) => {
                      const Icon = KIND_STYLE[k].icon;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setFormKind(k)}
                          aria-pressed={formKind === k}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition ${
                            formKind === k ? 'border-[#66000E] bg-[#66000E]/5 text-[#66000E]' : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {portalKindLabel(k, isEn)}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              )}
              <div>
                <label htmlFor="portal-title" className="text-xs font-semibold text-gray-700">
                  {isEn ? 'Title' : 'Judul'}
                </label>
                <input
                  id="portal-title"
                  type="text"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value.slice(0, PORTAL_TITLE_MAX))}
                  placeholder={
                    formKind === 'announcement'
                      ? (isEn ? 'e.g. Curation schedule this week' : 'Misal: Jadwal kurasi minggu ini')
                      : (isEn ? 'e.g. Tips for better product photos' : 'Misal: Tips foto produk yang lebih menarik')
                  }
                  className="mt-1 w-full px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:border-[#66000E] focus:bg-white"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="portal-body" className="text-xs font-semibold text-gray-700">
                    {isEn ? 'Content' : 'Isi'}
                  </label>
                  {!editing && formKind === 'curation_report' && (
                    <button
                      type="button"
                      onClick={fillFromCurationSummary}
                      disabled={fillingReport}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#66000E] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      {fillingReport ? <Loader2 className="w-3 h-3 animate-spin" /> : <ClipboardList className="w-3 h-3" />}
                      {isEn ? 'Fill from curation summary' : 'Isi dari ringkasan kurasi'}
                    </button>
                  )}
                </div>
                <textarea
                  id="portal-body"
                  value={formBody}
                  onChange={(e) => setFormBody(e.target.value.slice(0, PORTAL_BODY_MAX))}
                  rows={7}
                  placeholder={isEn ? 'Write your message…' : 'Tulis pesan Anda…'}
                  className="mt-1 w-full px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:border-[#66000E] focus:bg-white"
                />
                <p className="text-[10px] text-gray-400 text-right">
                  {formBody.trim().length}/{PORTAL_BODY_MAX}
                </p>
              </div>
              {formError && (
                <p role="alert" className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                  {formError}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 p-4 border-t border-gray-100">
              <button
                type="button"
                onClick={closeForm}
                disabled={saving}
                className="px-3 py-2 text-xs font-semibold rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer disabled:opacity-50"
              >
                {isEn ? 'Cancel' : 'Batal'}
              </button>
              <button
                type="button"
                onClick={submitForm}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-[#66000E] hover:bg-[#4d000a] text-white cursor-pointer disabled:opacity-50"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {editing ? (isEn ? 'Save changes' : 'Simpan perubahan') : (isEn ? 'Publish' : 'Terbitkan')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
