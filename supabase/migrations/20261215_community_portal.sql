-- ============================================================================
-- MIGRATION: PORTAL INTERAKSI KOMUNITAS (Modul Komunitas)
-- Tanggal: 2026-12-15
-- Deskripsi:
--   Ruang komunikasi internal staf komunitas: Sub-Admin Utama (sub_admin / sub_admin_umum)
--   dan Sub-Admin Produk (community_admin / sub_admin_produk) dalam SATU komunitas.
--   Merchant dan super admin tidak termasuk.
--
--   Jenis postingan & siapa yang boleh menulis:
--     announcement     : Sub-Admin Utama (pengumuman resmi)
--     discussion       : keduanya
--     tip              : Sub-Admin Produk (tips kualitas produk)
--     curation_report  : Sub-Admin Produk (laporan hasil kurasi)
--   Sematkan (pin, maks 5 per komunitas) & moderasi (hapus postingan/komentar orang lain):
--   hanya Sub-Admin Utama. Edit: hanya penulis. Hapus = soft delete (tercatat pelakunya).
--
--   1. Tabel community_portal_posts & community_portal_comments: RLS aktif, TIDAK ada hak
--      baca/tulis langsung dari browser; semua lewat RPC portal_* yang memeriksa sesi,
--      peran, komunitas, dan input.
--   2. Notifikasi (tabel notifications yang sudah ada): postingan baru ke staf komunitas
--      lain, komentar baru ke penulis postingan. Data mentah di kolom data; teks dua bahasa
--      disusun frontend (src/utils/notificationText.ts: portal_post_new, portal_comment_new).
--
-- URUTAN PENERAPAN: terapkan SEBELUM frontend dengan menu Portal Komunitas di-deploy.
-- Prasyarat: 20261110_security_* (sesi & my_community_id), 20261116_notifications.
-- Migrasi hanya menambah objek baru.
-- ============================================================================

-- 1. Tabel ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.community_portal_posts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id varchar NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  author_id    varchar REFERENCES public.users(id) ON DELETE SET NULL,
  kind         text NOT NULL CHECK (kind IN ('announcement', 'discussion', 'tip', 'curation_report')),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 5 AND 3000),
  is_pinned    boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  edited_at    timestamptz,
  deleted_at   timestamptz,
  deleted_by   varchar REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS community_portal_posts_feed_idx
  ON public.community_portal_posts (community_id, is_pinned DESC, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.community_portal_comments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id      uuid NOT NULL REFERENCES public.community_portal_posts(id) ON DELETE CASCADE,
  community_id varchar NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  author_id    varchar REFERENCES public.users(id) ON DELETE SET NULL,
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  deleted_by   varchar REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS community_portal_comments_post_idx
  ON public.community_portal_comments (post_id, created_at)
  WHERE deleted_at IS NULL;

ALTER TABLE public.community_portal_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_portal_comments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_portal_posts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.community_portal_comments FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.community_portal_posts TO service_role;
GRANT ALL ON public.community_portal_comments TO service_role;

-- 2. Helper ---------------------------------------------------------------------
-- Kelompok peran user sesi di portal: 'lead' (Sub-Admin Utama), 'product' (Sub-Admin Produk),
-- atau NULL (bukan staf komunitas / belum terhubung ke komunitas).
CREATE OR REPLACE FUNCTION app_private.portal_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN app_private.my_community_id() IS NULL THEN NULL
    WHEN app_private.session_role() IN ('sub_admin', 'sub_admin_umum') THEN 'lead'
    WHEN app_private.session_role() IN ('community_admin', 'sub_admin_produk') THEN 'product'
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION app_private.portal_role() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.portal_role_group(p_role text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_role IN ('sub_admin', 'sub_admin_umum') THEN 'lead'
    WHEN p_role IN ('community_admin', 'sub_admin_produk') THEN 'product'
    ELSE 'other'
  END;
$$;

REVOKE ALL ON FUNCTION app_private.portal_role_group(text) FROM PUBLIC, anon, authenticated;

-- 3. Baca -----------------------------------------------------------------------
-- Daftar postingan komunitas (tersemat dulu, lalu terbaru). p_before untuk halaman berikutnya
-- (hanya postingan tidak tersemat yang lebih lama dari waktu itu).
CREATE OR REPLACE FUNCTION public.portal_list_posts(
  p_kind   text DEFAULT NULL,
  p_limit  integer DEFAULT 30,
  p_before timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role  text := app_private.portal_role();
  v_comm  text := app_private.my_community_id();
  v_me    text := app_private.session_user_id();
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_posts jsonb;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('announcement', 'discussion', 'tip', 'curation_report') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_kind');
  END IF;

  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'is_pinned')::boolean DESC, x->>'created_at' DESC), '[]'::jsonb)
    INTO v_posts
    FROM (
      SELECT jsonb_build_object(
               'id', p.id,
               'kind', p.kind,
               'title', p.title,
               'body', p.body,
               'is_pinned', p.is_pinned,
               'created_at', p.created_at,
               'edited_at', p.edited_at,
               'author_id', p.author_id,
               'author_name', coalesce(u.name, ''),
               'author_role', app_private.portal_role_group(u.role),
               'comment_count', (SELECT count(*) FROM community_portal_comments c
                                  WHERE c.post_id = p.id AND c.deleted_at IS NULL),
               'can_edit', p.author_id = v_me,
               'can_delete', p.author_id = v_me OR v_role = 'lead'
             ) AS x
        FROM community_portal_posts p
        LEFT JOIN users u ON u.id = p.author_id
       WHERE p.community_id = v_comm
         AND p.deleted_at IS NULL
         AND (p_kind IS NULL OR p.kind = p_kind)
         AND (p_before IS NULL OR (NOT p.is_pinned AND p.created_at < p_before))
       ORDER BY p.is_pinned DESC, p.created_at DESC
       LIMIT v_limit
    ) s;

  RETURN jsonb_build_object('success', true, 'role', v_role, 'user_id', v_me, 'posts', v_posts);
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_list_comments(p_post_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role text := app_private.portal_role();
  v_comm text := app_private.my_community_id();
  v_me   text := app_private.session_user_id();
  v_rows jsonb;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_portal_posts
                  WHERE id = p_post_id AND community_id = v_comm AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('success', false, 'code', 'post_not_found');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id,
           'body', c.body,
           'created_at', c.created_at,
           'author_id', c.author_id,
           'author_name', coalesce(u.name, ''),
           'author_role', app_private.portal_role_group(u.role),
           'can_delete', c.author_id = v_me OR v_role = 'lead'
         ) ORDER BY c.created_at), '[]'::jsonb)
    INTO v_rows
    FROM community_portal_comments c
    LEFT JOIN users u ON u.id = c.author_id
   WHERE c.post_id = p_post_id AND c.deleted_at IS NULL;

  RETURN jsonb_build_object('success', true, 'comments', v_rows);
END;
$$;

-- 4. Tulis ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.portal_create_post(p_kind text, p_title text, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role  text := app_private.portal_role();
  v_comm  text := app_private.my_community_id();
  v_me    text := app_private.session_user_id();
  v_title text := btrim(coalesce(p_title, ''));
  v_body  text := btrim(coalesce(p_body, ''));
  v_id    uuid;
  v_name  text;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('announcement', 'discussion', 'tip', 'curation_report') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_kind');
  END IF;
  IF (p_kind = 'announcement' AND v_role <> 'lead')
     OR (p_kind IN ('tip', 'curation_report') AND v_role <> 'product') THEN
    RETURN jsonb_build_object('success', false, 'code', 'kind_not_allowed');
  END IF;
  IF char_length(v_title) < 3 OR char_length(v_title) > 120 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_title');
  END IF;
  IF char_length(v_body) < 5 OR char_length(v_body) > 3000 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_body');
  END IF;
  IF (SELECT count(*) FROM community_portal_posts
       WHERE author_id = v_me AND created_at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('success', false, 'code', 'rate_limited');
  END IF;

  INSERT INTO community_portal_posts (community_id, author_id, kind, title, body)
  VALUES (v_comm, v_me, p_kind, v_title, v_body)
  RETURNING id INTO v_id;

  SELECT name INTO v_name FROM users WHERE id = v_me;
  PERFORM app_private.notify_roles(
    ARRAY['sub_admin', 'sub_admin_umum', 'community_admin', 'sub_admin_produk'], v_comm,
    'portal_post_new',
    'Postingan baru di Portal Komunitas',
    left(coalesce(v_name, 'Staf') || ': ' || v_title, 500),
    'portal', NULL,
    jsonb_build_object('post_id', v_id, 'kind', p_kind, 'title', v_title, 'author', v_name));

  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_update_post(p_post_id uuid, p_title text, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role  text := app_private.portal_role();
  v_comm  text := app_private.my_community_id();
  v_me    text := app_private.session_user_id();
  v_title text := btrim(coalesce(p_title, ''));
  v_body  text := btrim(coalesce(p_body, ''));
  v_post  community_portal_posts;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  SELECT * INTO v_post FROM community_portal_posts
   WHERE id = p_post_id AND community_id = v_comm AND deleted_at IS NULL;
  IF v_post.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'post_not_found');
  END IF;
  IF v_post.author_id IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_author');
  END IF;
  IF char_length(v_title) < 3 OR char_length(v_title) > 120 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_title');
  END IF;
  IF char_length(v_body) < 5 OR char_length(v_body) > 3000 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_body');
  END IF;

  UPDATE community_portal_posts
     SET title = v_title, body = v_body, edited_at = now()
   WHERE id = v_post.id;
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_delete_post(p_post_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role text := app_private.portal_role();
  v_comm text := app_private.my_community_id();
  v_me   text := app_private.session_user_id();
  v_post community_portal_posts;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  SELECT * INTO v_post FROM community_portal_posts
   WHERE id = p_post_id AND community_id = v_comm AND deleted_at IS NULL;
  IF v_post.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'post_not_found');
  END IF;
  IF v_post.author_id IS DISTINCT FROM v_me AND v_role <> 'lead' THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;

  UPDATE community_portal_posts
     SET deleted_at = now(), deleted_by = v_me, is_pinned = false
   WHERE id = v_post.id;
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_set_pin(p_post_id uuid, p_pinned boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role text := app_private.portal_role();
  v_comm text := app_private.my_community_id();
BEGIN
  IF v_role IS DISTINCT FROM 'lead' THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_portal_posts
                  WHERE id = p_post_id AND community_id = v_comm AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('success', false, 'code', 'post_not_found');
  END IF;
  IF coalesce(p_pinned, false) AND (
       SELECT count(*) FROM community_portal_posts
        WHERE community_id = v_comm AND is_pinned AND deleted_at IS NULL AND id <> p_post_id) >= 5 THEN
    RETURN jsonb_build_object('success', false, 'code', 'pin_limit');
  END IF;

  UPDATE community_portal_posts SET is_pinned = coalesce(p_pinned, false) WHERE id = p_post_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_create_comment(p_post_id uuid, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role text := app_private.portal_role();
  v_comm text := app_private.my_community_id();
  v_me   text := app_private.session_user_id();
  v_body text := btrim(coalesce(p_body, ''));
  v_post community_portal_posts;
  v_id   uuid;
  v_name text;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  SELECT * INTO v_post FROM community_portal_posts
   WHERE id = p_post_id AND community_id = v_comm AND deleted_at IS NULL;
  IF v_post.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'post_not_found');
  END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_comment');
  END IF;
  IF (SELECT count(*) FROM community_portal_comments
       WHERE author_id = v_me AND created_at > now() - interval '1 hour') >= 60 THEN
    RETURN jsonb_build_object('success', false, 'code', 'rate_limited');
  END IF;

  INSERT INTO community_portal_comments (post_id, community_id, author_id, body)
  VALUES (v_post.id, v_comm, v_me, v_body)
  RETURNING id INTO v_id;

  SELECT name INTO v_name FROM users WHERE id = v_me;
  PERFORM app_private.notify_user(
    v_post.author_id, 'portal_comment_new',
    'Komentar baru di Portal Komunitas',
    left(coalesce(v_name, 'Staf') || ' mengomentari: ' || v_post.title, 500),
    'portal', NULL,
    jsonb_build_object('post_id', v_post.id, 'title', v_post.title, 'author', v_name));

  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_delete_comment(p_comment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role    text := app_private.portal_role();
  v_comm    text := app_private.my_community_id();
  v_me      text := app_private.session_user_id();
  v_comment community_portal_comments;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;
  SELECT * INTO v_comment FROM community_portal_comments
   WHERE id = p_comment_id AND community_id = v_comm AND deleted_at IS NULL;
  IF v_comment.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'comment_not_found');
  END IF;
  IF v_comment.author_id IS DISTINCT FROM v_me AND v_role <> 'lead' THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;

  UPDATE community_portal_comments SET deleted_at = now(), deleted_by = v_me WHERE id = v_comment.id;
  RETURN jsonb_build_object('success', true);
END;
$$;

-- 5. Hak eksekusi ---------------------------------------------------------------
REVOKE ALL ON FUNCTION public.portal_list_posts(text, integer, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_list_comments(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_create_post(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_update_post(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_delete_post(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_set_pin(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_create_comment(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_delete_comment(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.portal_list_posts(text, integer, timestamptz) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_list_comments(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_create_post(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_update_post(uuid, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_delete_post(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_set_pin(uuid, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_create_comment(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_delete_comment(uuid) TO anon, authenticated;
