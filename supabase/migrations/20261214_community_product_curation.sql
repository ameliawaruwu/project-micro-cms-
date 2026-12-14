-- ============================================================================
-- MIGRATION: KURASI PRODUK KOMUNITAS (Modul Komunitas)
-- Tanggal: 2026-12-14
-- Deskripsi:
--   Sub-Admin Produk (community_admin / sub_admin_produk) menilai produk toko binaan
--   komunitasnya: "layak direkomendasikan", "perlu perbaikan", atau "tidak
--   direkomendasikan", dengan catatan, dan menandai produk unggulan komunitas.
--   Sub-Admin Utama (sub_admin / sub_admin_umum) hanya membaca hasilnya (ringkasan).
--
--   Kurasi adalah PENILAIAN & REKOMENDASI di tingkat komunitas, bukan penentu produk
--   tayang: tidak mengubah tabel products, storefront, maupun halaman merchant.
--   Penilaian dicatat per (komunitas, produk) karena satu toko bisa menjadi anggota
--   beberapa komunitas.
--
--   1. Tabel community_product_curations (penilaian terkini) + riwayat append-only.
--   2. RLS: hanya staf komunitas itu yang bisa membaca; tidak ada tulis langsung.
--   3. RPC curate_community_product() & reset_community_product_curation(): satu-satunya
--      jalur tulis, memvalidasi peran, komunitas, kepemilikan produk, dan input.
--
--   Kode hasil (success / code) dikembalikan mentah; teks dua bahasa disusun di
--   frontend (src/services/curationService.ts).
--
-- URUTAN PENERAPAN: terapkan SEBELUM frontend yang memakai menu Kurasi di-deploy.
-- Migrasi hanya menambah objek baru; tidak ada tabel lama yang diubah.
-- ============================================================================

-- 1. Tabel penilaian terkini ----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.community_product_curations (
  community_id varchar NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  product_id   varchar NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  status       text NOT NULL CHECK (status IN ('recommended', 'needs_improvement', 'not_recommended')),
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  is_featured  boolean NOT NULL DEFAULT false,
  curated_by   varchar REFERENCES public.users(id) ON DELETE SET NULL,
  curated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, product_id),
  -- Unggulan hanya untuk produk yang layak direkomendasikan.
  CONSTRAINT community_product_curations_featured_check CHECK (NOT is_featured OR status = 'recommended')
);

CREATE INDEX IF NOT EXISTS community_product_curations_product_idx
  ON public.community_product_curations (product_id);
CREATE INDEX IF NOT EXISTS community_product_curations_featured_idx
  ON public.community_product_curations (community_id) WHERE is_featured;

-- Riwayat setiap keputusan kurasi (append-only, hanya ditulis lewat RPC).
CREATE TABLE IF NOT EXISTS public.community_product_curation_history (
  id           bigserial PRIMARY KEY,
  community_id varchar NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  product_id   varchar NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  status       text NOT NULL CHECK (status IN ('recommended', 'needs_improvement', 'not_recommended', 'reset')),
  note         text CHECK (note IS NULL OR char_length(note) <= 500),
  is_featured  boolean NOT NULL DEFAULT false,
  curated_by   varchar REFERENCES public.users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS community_product_curation_history_lookup_idx
  ON public.community_product_curation_history (community_id, product_id, created_at DESC);

-- 2. Hak akses -------------------------------------------------------------------
-- Baca: staf komunitas (keempat peran sub-admin) untuk komunitasnya sendiri.
-- Tulis: TIDAK ada hak langsung; semua perubahan lewat RPC di bawah.
ALTER TABLE public.community_product_curations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_product_curation_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.community_product_curations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.community_product_curation_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.community_product_curations TO anon, authenticated;
GRANT SELECT ON public.community_product_curation_history TO anon, authenticated;
GRANT ALL ON public.community_product_curations TO service_role;
GRANT ALL ON public.community_product_curation_history TO service_role;
REVOKE ALL ON SEQUENCE public.community_product_curation_history_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON SEQUENCE public.community_product_curation_history_id_seq TO service_role;

DROP POLICY IF EXISTS community_product_curations_staff_read ON public.community_product_curations;
CREATE POLICY community_product_curations_staff_read ON public.community_product_curations
  FOR SELECT
  USING (app_private.my_community_id() IS NOT NULL AND community_id = app_private.my_community_id());

DROP POLICY IF EXISTS community_product_curation_history_staff_read ON public.community_product_curation_history;
CREATE POLICY community_product_curation_history_staff_read ON public.community_product_curation_history
  FOR SELECT
  USING (app_private.my_community_id() IS NOT NULL AND community_id = app_private.my_community_id());

-- 3. Jalur tulis -----------------------------------------------------------------
-- Pemeriksaan bersama: peran Sub-Admin Produk + produk milik toko binaan komunitasnya.
-- Mengembalikan kode penolakan, atau NULL bila boleh.
CREATE OR REPLACE FUNCTION app_private.curation_reject_reason(p_product_id text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_store_id text;
BEGIN
  IF app_private.session_user_id() IS NULL THEN
    RETURN 'not_logged_in';
  END IF;
  IF coalesce(app_private.session_role(), '') NOT IN ('community_admin', 'sub_admin_produk') THEN
    RETURN 'forbidden';
  END IF;
  IF app_private.my_community_id() IS NULL THEN
    RETURN 'no_community';
  END IF;
  IF p_product_id IS NULL OR char_length(p_product_id) > 64 THEN
    RETURN 'product_not_found';
  END IF;
  SELECT p.store_id INTO v_store_id FROM public.products p WHERE p.id = p_product_id;
  IF v_store_id IS NULL THEN
    RETURN 'product_not_found';
  END IF;
  IF NOT app_private.store_in_my_community(v_store_id) THEN
    RETURN 'not_in_community';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.curation_reject_reason(text) FROM PUBLIC, anon, authenticated;

-- Simpan / perbarui penilaian sebuah produk.
--   p_status   : recommended | needs_improvement | not_recommended
--   p_note     : wajib (min. 5 karakter) untuk needs_improvement & not_recommended; maks. 500
--   p_featured : hanya boleh true bila p_status = recommended
CREATE OR REPLACE FUNCTION public.curate_community_product(
  p_product_id text,
  p_status     text,
  p_note       text DEFAULT NULL,
  p_featured   boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_reason    text := app_private.curation_reject_reason(p_product_id);
  v_community text;
  v_user      text;
  v_note      text := nullif(btrim(coalesce(p_note, '')), '');
  v_featured  boolean := coalesce(p_featured, false);
  v_row       public.community_product_curations;
BEGIN
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'code', v_reason);
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('recommended', 'needs_improvement', 'not_recommended') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_status');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RETURN jsonb_build_object('success', false, 'code', 'note_too_long');
  END IF;
  IF p_status <> 'recommended' AND (v_note IS NULL OR char_length(v_note) < 5) THEN
    RETURN jsonb_build_object('success', false, 'code', 'note_required');
  END IF;
  IF v_featured AND p_status <> 'recommended' THEN
    RETURN jsonb_build_object('success', false, 'code', 'featured_requires_recommended');
  END IF;

  v_community := app_private.my_community_id();
  v_user := app_private.session_user_id();

  INSERT INTO public.community_product_curations
    (community_id, product_id, status, note, is_featured, curated_by, curated_at)
  VALUES (v_community, p_product_id, p_status, v_note, v_featured, v_user, now())
  ON CONFLICT (community_id, product_id) DO UPDATE
    SET status = EXCLUDED.status,
        note = EXCLUDED.note,
        is_featured = EXCLUDED.is_featured,
        curated_by = EXCLUDED.curated_by,
        curated_at = EXCLUDED.curated_at
  RETURNING * INTO v_row;

  INSERT INTO public.community_product_curation_history
    (community_id, product_id, status, note, is_featured, curated_by)
  VALUES (v_community, p_product_id, p_status, v_note, v_featured, v_user);

  RETURN jsonb_build_object(
    'success', true,
    'curation', jsonb_build_object(
      'community_id', v_row.community_id,
      'product_id', v_row.product_id,
      'status', v_row.status,
      'note', v_row.note,
      'is_featured', v_row.is_featured,
      'curated_by', v_row.curated_by,
      'curated_at', v_row.curated_at
    )
  );
END;
$$;

-- Batalkan penilaian: produk kembali ke status "belum dinilai".
CREATE OR REPLACE FUNCTION public.reset_community_product_curation(p_product_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_reason    text := app_private.curation_reject_reason(p_product_id);
  v_community text;
BEGIN
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'code', v_reason);
  END IF;
  v_community := app_private.my_community_id();

  DELETE FROM public.community_product_curations
   WHERE community_id = v_community AND product_id = p_product_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_curated');
  END IF;

  INSERT INTO public.community_product_curation_history
    (community_id, product_id, status, note, is_featured, curated_by)
  VALUES (v_community, p_product_id, 'reset', NULL, false, app_private.session_user_id());

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.curate_community_product(text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reset_community_product_curation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.curate_community_product(text, text, text, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_community_product_curation(text) TO anon, authenticated;
