-- ============================================================================
-- MIGRATION: RPC BACA MODUL KOMUNITAS (Kurasi & Portal)
-- Tanggal: 2026-12-17
-- Deskripsi:
--   1. curation_list_products(): daftar produk toko binaan untuk tab Kurasi, disaring,
--      diurutkan, dan dipotong per halaman DI DATABASE (sebelumnya browser memuat semua
--      produk & toko platform lalu menyaring sendiri). Juga mengembalikan ringkasan jumlah
--      per hasil kurasi dan daftar toko untuk filter.
--   2. curation_get_history(): riwayat kurasi satu produk beserta NAMA penilai.
--   3. portal_get_post(): satu postingan Portal (dibuka dari notifikasi).
--
--   Semua hanya membaca, SECURITY DEFINER, dibatasi ke komunitas user sesi
--   (app_private.my_community_id / store_in_my_community), input divalidasi.
--   Kode hasil dikembalikan mentah; teks dua bahasa disusun frontend.
--
-- URUTAN PENERAPAN: setelah 20261214, 20261215, 20261216. Hanya menambah fungsi baru.
-- Frontend yang memakai fungsi ini harus di-deploy SETELAH migrasi ini diterapkan.
-- ============================================================================

-- 1. Daftar produk untuk tab Kurasi ---------------------------------------------
--   p_search   : potongan nama produk / kategori / nama toko (maks 80 karakter)
--   p_store_id : satu toko (opsional)
--   p_status   : all | pending | recommended | needs_improvement | not_recommended | featured
--   p_limit    : 1–100 (default 25), p_offset >= 0
--   p_product_id: satu produk saja (opsional; dipakai saat membuka usulan Asisten Belanja)
CREATE OR REPLACE FUNCTION public.curation_list_products(
  p_search   text DEFAULT NULL,
  p_store_id text DEFAULT NULL,
  p_status   text DEFAULT 'all',
  p_limit    integer DEFAULT 25,
  p_offset   integer DEFAULT 0,
  p_product_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_comm    text := app_private.my_community_id();
  v_status  text := coalesce(nullif(btrim(p_status), ''), 'all');
  v_search  text := nullif(btrim(coalesce(p_search, '')), '');
  v_store   text := nullif(btrim(coalesce(p_store_id, '')), '');
  v_product text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_limit   integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset  integer := greatest(coalesce(p_offset, 0), 0);
  v_like    text;
  v_metrics jsonb;
  v_stores  jsonb;
  v_total   integer;
  v_rows    jsonb;
BEGIN
  IF app_private.session_user_id() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_logged_in');
  END IF;
  IF v_comm IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'no_community');
  END IF;
  IF v_status NOT IN ('all', 'pending', 'recommended', 'needs_improvement', 'not_recommended', 'featured') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_status');
  END IF;
  IF v_search IS NOT NULL AND char_length(v_search) > 80 THEN
    v_search := left(v_search, 80);
  END IF;
  IF v_store IS NOT NULL AND char_length(v_store) > 64 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_store');
  END IF;
  IF v_product IS NOT NULL AND char_length(v_product) > 64 THEN
    RETURN jsonb_build_object('success', false, 'code', 'product_not_found');
  END IF;
  -- Karakter wildcard LIKE dari pengguna diperlakukan sebagai huruf biasa.
  v_like := CASE WHEN v_search IS NULL THEN NULL
                 ELSE '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%' END;

  -- Satu query: cakupan komunitas -> ringkasan, daftar toko, jumlah hasil filter, satu halaman.
  WITH scope AS (
    SELECT p.id, p.name, p.category, p.price, p.stock, p.status, p.description, p.image_url,
           CASE WHEN jsonb_typeof(p.images) = 'array' THEN p.images ELSE '[]'::jsonb END AS images,
           p.store_id, st.name AS store_name, p.created_at,
           c.status AS curation_status, c.note, coalesce(c.is_featured, false) AS is_featured,
           c.curated_at, c.curated_by,
           CASE c.status WHEN 'needs_improvement' THEN 1 WHEN 'not_recommended' THEN 2
                         WHEN 'recommended' THEN 3 ELSE 0 END AS ord
      FROM public.products p
      JOIN public.stores st ON st.id = p.store_id
      LEFT JOIN public.community_product_curations c
             ON c.product_id = p.id AND c.community_id = v_comm
     WHERE st.community_id = v_comm
        OR EXISTS (SELECT 1 FROM public.store_communities sc
                    WHERE sc.store_id = st.id AND sc.community_id = v_comm)
  ),
  filtered AS (
    SELECT * FROM scope x
     WHERE (v_store IS NULL OR x.store_id = v_store)
       AND (v_product IS NULL OR x.id = v_product)
       AND (v_like IS NULL OR x.name ILIKE v_like OR x.category ILIKE v_like OR x.store_name ILIKE v_like)
       AND (v_status = 'all'
            OR (v_status = 'pending' AND x.curation_status IS NULL)
            OR (v_status = 'featured' AND x.is_featured)
            OR x.curation_status = v_status)
  ),
  page AS (
    SELECT * FROM filtered
     ORDER BY ord, created_at DESC NULLS LAST, id
     LIMIT v_limit OFFSET v_offset
  )
  SELECT
    (SELECT jsonb_build_object(
              'total', count(*),
              'pending', count(*) FILTER (WHERE curation_status IS NULL),
              'recommended', count(*) FILTER (WHERE curation_status = 'recommended'),
              'needs_improvement', count(*) FILTER (WHERE curation_status = 'needs_improvement'),
              'not_recommended', count(*) FILTER (WHERE curation_status = 'not_recommended'),
              'featured', count(*) FILTER (WHERE is_featured))
       FROM scope),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.store_id, 'name', s.store_name) ORDER BY s.store_name), '[]'::jsonb)
       FROM (SELECT DISTINCT store_id, store_name FROM scope) s),
    (SELECT count(*) FROM filtered),
    (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', x.id, 'name', x.name, 'category', x.category, 'price', x.price,
              'stock', x.stock, 'status', x.status, 'description', left(x.description, 2000),
              'image_url', x.image_url, 'images', x.images,
              'store_id', x.store_id, 'store_name', x.store_name, 'created_at', x.created_at,
              'curation_status', x.curation_status, 'note', x.note, 'is_featured', x.is_featured,
              'curated_at', x.curated_at,
              'curated_by_name', nullif(btrim(u.name), '')
            ) ORDER BY x.ord, x.created_at DESC NULLS LAST, x.id), '[]'::jsonb)
       FROM page x LEFT JOIN public.users u ON u.id = x.curated_by)
    INTO v_metrics, v_stores, v_total, v_rows;

  RETURN jsonb_build_object(
    'success', true,
    'metrics', v_metrics,
    'stores', v_stores,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'products', v_rows
  );
END;
$$;

-- 2. Riwayat kurasi satu produk dengan nama penilai -------------------------------
CREATE OR REPLACE FUNCTION public.curation_get_history(p_product_id text, p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_comm  text := app_private.my_community_id();
  v_store text;
  v_rows  jsonb;
BEGIN
  IF v_comm IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'no_community');
  END IF;
  IF p_product_id IS NULL OR char_length(p_product_id) > 64 THEN
    RETURN jsonb_build_object('success', false, 'code', 'product_not_found');
  END IF;
  SELECT store_id INTO v_store FROM public.products WHERE id = p_product_id;
  IF v_store IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'product_not_found');
  END IF;
  IF NOT app_private.store_in_my_community(v_store) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_in_community');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', h.id, 'product_id', h.product_id, 'status', h.status, 'note', h.note,
           'is_featured', h.is_featured, 'created_at', h.created_at,
           'curated_by_name', nullif(btrim(u.name), '')
         ) ORDER BY h.created_at DESC), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT * FROM public.community_product_curation_history
           WHERE community_id = v_comm AND product_id = p_product_id
           ORDER BY created_at DESC
           LIMIT least(greatest(coalesce(p_limit, 20), 1), 50)) h
    LEFT JOIN public.users u ON u.id = h.curated_by;

  RETURN jsonb_build_object('success', true, 'history', v_rows);
END;
$$;

-- 3. Satu postingan Portal (bentuk sama dengan item portal_list_posts) -------------
CREATE OR REPLACE FUNCTION public.portal_get_post(p_post_id uuid)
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
  v_post jsonb;
BEGIN
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'forbidden');
  END IF;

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
           'can_delete', p.author_id = v_me OR v_role = 'lead')
    INTO v_post
    FROM community_portal_posts p
    LEFT JOIN users u ON u.id = p.author_id
   WHERE p.id = p_post_id AND p.community_id = v_comm AND p.deleted_at IS NULL;

  IF v_post IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'post_not_found');
  END IF;
  RETURN jsonb_build_object('success', true, 'post', v_post);
END;
$$;

REVOKE ALL ON FUNCTION public.curation_list_products(text, text, text, integer, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.curation_get_history(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portal_get_post(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.curation_list_products(text, text, text, integer, integer, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.curation_get_history(text, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_get_post(uuid) TO anon, authenticated;
