-- ============================================================================
-- MIGRATION: NOTIFIKASI WEB PUSH + PREFERENSI + JENIS NOTIFIKASI BARU
-- Tanggal: 2026-12-14
-- Deskripsi:
--   1. Web Push: tabel push_subscriptions (perangkat/browser per pengguna) dan
--      kolom notifications.push_state sebagai antrean kirim. Pengiriman dilakukan
--      backend (backend/notificationPush.ts) dengan kunci VAPID di env server.
--   2. Preferensi per pengguna: jenis notifikasi yang dimatikan seluruhnya
--      (muted_types) dan yang tidak dikirim sebagai push (muted_push).
--   3. Jenis notifikasi baru:
--        Merchant        : order_cancelled, stock_low, stock_out,
--                          subscription_expiring (job backend)
--        Admin komunitas : community_order_paid, community_ticket_new,
--                          community_anomaly (job backend)
--        Super admin     : agent_proposal_new, approval_overdue & anomaly_high (job backend)
--   Dua bahasa: tetap type + data mentah; teks disusun di src/utils/notificationText.ts
--   (dipakai frontend dan backend push).
-- Keamanan: tabel baru RLS aktif tanpa hak klien (hanya backend/trigger). Klien tetap
--   hanya boleh mengubah notifications.read_at, jadi push_state tidak bisa diubah klien.
--   Kegagalan notifikasi tidak pernah menggagalkan transaksi utama.
-- Aditif: tidak mengubah data yang ada.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Antrean push di tabel notifications
--    NULL  = baris lama (sebelum migrasi), tidak dikirim
--    pending → sending → sent | failed ; none = tidak ada perangkat / push dimatikan
-- ---------------------------------------------------------------------------
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS push_state VARCHAR(12);
ALTER TABLE public.notifications ALTER COLUMN push_state SET DEFAULT 'none';

CREATE INDEX IF NOT EXISTS notifications_push_pending_idx
  ON public.notifications (id) WHERE push_state = 'pending';

-- ---------------------------------------------------------------------------
-- 2. Perangkat Web Push
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          VARCHAR NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  endpoint         TEXT NOT NULL UNIQUE CHECK (length(endpoint) BETWEEN 20 AND 1000),
  p256dh           VARCHAR(200) NOT NULL,
  auth             VARCHAR(100) NOT NULL,
  language         VARCHAR(2) NOT NULL DEFAULT 'id' CHECK (language IN ('id', 'en')),
  user_agent       VARCHAR(200),
  failure_count    INT NOT NULL DEFAULT 0,
  last_success_at  TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions (user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_subscriptions FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Preferensi notifikasi
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id      VARCHAR PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  muted_types  TEXT[] NOT NULL DEFAULT '{}',
  muted_push   TEXT[] NOT NULL DEFAULT '{}',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (cardinality(muted_types) <= 80 AND cardinality(muted_push) <= 80)
);

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_preferences FROM PUBLIC, anon, authenticated;

-- Penanda job terjadwal agar notifikasi yang sama tidak dikirim berulang.
CREATE TABLE IF NOT EXISTS app_private.notification_job_marks (
  key         VARCHAR(200) PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON app_private.notification_job_marks FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 4. notify_user: hormati preferensi + tandai antrean push
--    (signature sama; semua trigger lama otomatis ikut)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.notify_user(
  p_user_id text, p_type text, p_title text, p_body text, p_link text,
  p_store_id text DEFAULT NULL, p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_pref record;
  v_push text := 'none';
BEGIN
  IF p_user_id IS NULL OR p_user_id = app_private.session_user_id() THEN
    RETURN;
  END IF;

  SELECT np.muted_types, np.muted_push INTO v_pref
    FROM public.notification_preferences np WHERE np.user_id = p_user_id;
  IF v_pref IS NOT NULL AND p_type = ANY (v_pref.muted_types) THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = p_user_id)
     AND (v_pref IS NULL OR NOT (p_type = ANY (v_pref.muted_push))) THEN
    v_push := 'pending';
  END IF;

  INSERT INTO public.notifications (user_id, type, title, body, link, store_id, data, push_state)
  VALUES (p_user_id, left(p_type, 48), left(p_title, 160), left(p_body, 500), left(p_link, 48), p_store_id,
          jsonb_strip_nulls(coalesce(p_data, '{}'::jsonb)), v_push);
  -- Retensi 90 hari per pengguna.
  DELETE FROM public.notifications
   WHERE user_id = p_user_id AND created_at < now() - interval '90 days';
END;
$$;

REVOKE ALL ON FUNCTION app_private.notify_user(text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- Staf komunitas tempat sebuah toko bernaung (komunitas utama + keanggotaan tambahan).
CREATE OR REPLACE FUNCTION app_private.store_community_ids(p_store_id text)
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT s.community_id FROM public.stores s WHERE s.id = p_store_id AND s.community_id IS NOT NULL
  UNION
  SELECT sc.community_id FROM public.store_communities sc WHERE sc.store_id = p_store_id AND sc.community_id IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION app_private.store_community_ids(text) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 5. Pesanan: dibatalkan → merchant; lunas → staf komunitas toko
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.trg_notify_order_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_store record;
  v_cid text;
  v_data jsonb;
  v_paid_now boolean;
BEGIN
  BEGIN
    SELECT s.user_id, s.name INTO v_store FROM public.stores s WHERE s.id = NEW.store_id;
    v_data := jsonb_build_object('order_number', NEW.order_number, 'amount', NEW.total_amount, 'store', v_store.name);

    IF TG_OP = 'UPDATE' AND NEW.order_status = 'cancelled' AND OLD.order_status IS DISTINCT FROM 'cancelled' THEN
      PERFORM app_private.notify_user(v_store.user_id, 'order_cancelled',
        'Pesanan dibatalkan ' || coalesce(NEW.order_number, ''),
        'Pesanan sebesar ' || app_private.fmt_rupiah(NEW.total_amount) || ' dibatalkan.',
        'pesanan', NEW.store_id,
        v_data || jsonb_build_object('expired', NEW.payment_status = 'expired'));
    END IF;

    v_paid_now := NEW.payment_status = 'paid'
      AND (TG_OP = 'INSERT' OR OLD.payment_status IS DISTINCT FROM 'paid');
    IF v_paid_now THEN
      FOR v_cid IN SELECT app_private.store_community_ids(NEW.store_id) LOOP
        PERFORM app_private.notify_roles(
          ARRAY['sub_admin', 'sub_admin_umum', 'community_admin', 'sub_admin_produk'], v_cid,
          'community_order_paid',
          'Pesanan lunas di toko binaan',
          coalesce(v_store.name, '-') || ' · ' || coalesce(NEW.order_number, '') || ' · ' || app_private.fmt_rupiah(NEW.total_amount),
          'analytics', NEW.store_id, v_data);
      END LOOP;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'notify order events gagal: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_order_events ON public.orders;
CREATE TRIGGER trg_notify_order_events
  AFTER INSERT OR UPDATE OF order_status, payment_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_notify_order_events();

-- ---------------------------------------------------------------------------
-- 6. Stok produk melewati ambang (≤ 5 = hampir habis, ≤ 0 = habis) → merchant
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.trg_notify_product_stock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_owner text;
  v_low CONSTANT int := 5;
BEGIN
  BEGIN
    IF NEW.stock IS NULL OR OLD.stock IS NULL OR NEW.stock >= OLD.stock THEN
      RETURN NEW;
    END IF;
    v_owner := app_private.store_owner(NEW.store_id);
    IF NEW.stock <= 0 AND OLD.stock > 0 THEN
      PERFORM app_private.notify_user(v_owner, 'stock_out',
        'Stok habis', '"' || coalesce(NEW.name, '-') || '" kehabisan stok.',
        'produk', NEW.store_id, jsonb_build_object('product', NEW.name, 'stock', 0));
    ELSIF NEW.stock <= v_low AND OLD.stock > v_low THEN
      PERFORM app_private.notify_user(v_owner, 'stock_low',
        'Stok hampir habis', '"' || coalesce(NEW.name, '-') || '" tersisa ' || NEW.stock || '.',
        'produk', NEW.store_id, jsonb_build_object('product', NEW.name, 'stock', NEW.stock));
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'notify product stock gagal: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_product_stock ON public.products;
CREATE TRIGGER trg_notify_product_stock
  AFTER UPDATE OF stock ON public.products
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_notify_product_stock();

-- ---------------------------------------------------------------------------
-- 7. Tiket baru dari toko binaan → Sub-Admin Utama komunitas (informasi)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.trg_notify_tickets_community()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_cid text;
  v_store text;
BEGIN
  BEGIN
    IF NEW.store_id IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT s.name INTO v_store FROM public.stores s WHERE s.id = NEW.store_id;
    FOR v_cid IN SELECT app_private.store_community_ids(NEW.store_id) LOOP
      PERFORM app_private.notify_roles(ARRAY['sub_admin', 'sub_admin_umum'], v_cid,
        'community_ticket_new',
        'Tiket baru dari toko binaan ' || coalesce(NEW.ticket_number, ''),
        coalesce(v_store, '-') || ': ' || coalesce(NEW.subject, '-'),
        'stores', NEW.store_id,
        jsonb_build_object('ticket_number', NEW.ticket_number, 'store', v_store,
                           'subject', left(NEW.subject, 200)));
    END LOOP;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'notify tickets community gagal: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_tickets_community ON public.support_tickets;
CREATE TRIGGER trg_notify_tickets_community
  AFTER INSERT ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_notify_tickets_community();

-- ---------------------------------------------------------------------------
-- 8. Usulan baru dari Asisten AI → super admin + Sub-Admin Utama komunitasnya
--    (kecuali pengguna yang memicu usulan)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.trg_notify_agent_proposals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r record;
  v_store text;
BEGIN
  BEGIN
    IF NEW.status <> 'pending' THEN
      RETURN NEW;
    END IF;
    SELECT s.name INTO v_store FROM public.stores s WHERE s.id = NEW.store_id;
    FOR r IN
      SELECT u.id FROM public.users u
       WHERE u.id IS DISTINCT FROM NEW.requested_by
         AND (u.role = 'admin'
              OR (NEW.community_id IS NOT NULL AND u.role IN ('sub_admin', 'sub_admin_umum')
                  AND u.community_id = NEW.community_id))
    LOOP
      PERFORM app_private.notify_user(r.id, 'agent_proposal_new',
        'Usulan tindakan baru dari Asisten AI',
        NEW.action_type || coalesce(' · ' || v_store, ''),
        'approvals', NEW.store_id,
        jsonb_build_object('action_type', NEW.action_type, 'store', v_store, 'proposal_id', NEW.id));
    END LOOP;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'notify agent proposals gagal: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_agent_proposals ON public.admin_agent_proposals;
CREATE TRIGGER trg_notify_agent_proposals
  AFTER INSERT ON public.admin_agent_proposals
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_notify_agent_proposals();

REVOKE ALL ON FUNCTION app_private.trg_notify_order_events() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.trg_notify_product_stock() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.trg_notify_tickets_community() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.trg_notify_agent_proposals() FROM PUBLIC;
