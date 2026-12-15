-- ============================================================================
-- MIGRATION: NOTIFIKASI HASIL KURASI KE MERCHANT (Modul Komunitas)
-- Tanggal: 2026-12-16
-- Deskripsi:
--   Sebelumnya hasil kurasi Sub-Admin Produk hanya terlihat oleh staf komunitas, sehingga
--   catatan "perlu perbaikan" tidak pernah sampai ke pemilik toko. Migrasi ini mengganti
--   public.curate_community_product() (signature & hak akses SAMA dengan 20261214) agar
--   mengirim notifikasi in-app ke pemilik toko lewat tabel notifications yang sudah ada.
--
--   Aturan:
--   - Dikirim saat produk pertama kali dinilai, atau saat hasil, status unggulan, atau
--     catatan berubah. Menyimpan ulang tanpa perubahan tidak mengirim notifikasi lagi.
--   - "Batalkan penilaian" (reset) tidak mengirim notifikasi.
--   - Tipe 'curation_result', link 'produk' (menu Produk merchant), store_id produk.
--     Data mentah di kolom data; teks dua bahasa disusun frontend
--     (src/utils/notificationText.ts: curation_result).
--   - Gagal mengirim notifikasi TIDAK membatalkan penyimpanan kurasi.
--
-- URUTAN PENERAPAN: setelah 20261214_community_product_curation.sql dan 20261116_notifications.sql.
-- Frontend lama tetap berfungsi (tipe notifikasi tak dikenal memakai judul/isi bawaan).
-- ============================================================================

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
  v_prev      public.community_product_curations;
  v_row       public.community_product_curations;
  v_store_id  text;
  v_product   text;
  v_comm_name text;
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

  SELECT * INTO v_prev FROM public.community_product_curations
   WHERE community_id = v_community AND product_id = p_product_id;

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

  -- Notifikasi ke pemilik toko bila ada perubahan yang perlu diketahui merchant.
  IF v_prev.product_id IS NULL
     OR v_prev.status IS DISTINCT FROM v_row.status
     OR v_prev.is_featured IS DISTINCT FROM v_row.is_featured
     OR v_prev.note IS DISTINCT FROM v_row.note THEN
    BEGIN
      SELECT p.store_id, p.name INTO v_store_id, v_product
        FROM public.products p WHERE p.id = p_product_id;
      SELECT c.name INTO v_comm_name FROM public.communities c WHERE c.id = v_community;
      PERFORM app_private.notify_user(
        app_private.store_owner(v_store_id), 'curation_result',
        'Hasil kurasi produk dari komunitas',
        left('"' || coalesce(v_product, '-') || '" dinilai ' ||
             CASE v_row.status
               WHEN 'recommended' THEN 'direkomendasikan'
               WHEN 'needs_improvement' THEN 'perlu perbaikan'
               ELSE 'tidak direkomendasikan'
             END || ' oleh ' || coalesce(v_comm_name, 'komunitas') ||
             coalesce('. Catatan: ' || v_row.note, '.'), 500),
        'produk', v_store_id,
        jsonb_build_object(
          'product', v_product,
          'product_id', p_product_id,
          'status', v_row.status,
          'featured', v_row.is_featured,
          'note', left(v_row.note, 300),
          'community', v_comm_name));
    EXCEPTION WHEN others THEN
      RAISE WARNING 'notify curation_result gagal: %', SQLERRM;
    END;
  END IF;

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

-- Hak akses tetap sama dengan 20261214 (CREATE OR REPLACE mempertahankannya; ditegaskan ulang).
REVOKE ALL ON FUNCTION public.curate_community_product(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.curate_community_product(text, text, text, boolean) TO anon, authenticated;
