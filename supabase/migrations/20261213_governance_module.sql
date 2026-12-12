-- =============================================================================
-- MODUL PENGELOLA (TATA KELOLA, ANALITIK, AGEN AI) — 2026-12-13
-- =============================================================================
-- Rencana: docs/RENCANA-FITUR-MODUL-PENGELOLA.md
--
-- 1. public.admin_audit_log      log audit pengelola (append-only: tidak bisa diubah/dihapus).
--    Diisi otomatis oleh trigger pada tabel yang menyimpan keputusan pengelola, jadi keputusan
--    dari tab lama (Domain, Tiket, Pencairan, Toko) maupun Antrean Persetujuan sama-sama tercatat.
--    Pelaku = sesi browser (x-lapakq-session) atau, untuk koneksi server (DATABASE_URL),
--    GUC transaksi `lapakq.actor_id`; alasan dari GUC `lapakq.audit_reason` bila diisi server,
--    selain itu dari kolom catatan baris (admin_notes, admin_note, admin_response, decision_note).
--    Tanpa pelaku = 'system' (webhook gateway, job kedaluwarsa).
-- 2. public.admin_agent_proposals usulan tindakan dari agen AI; hanya dijalankan server
--    setelah pengelola menyetujui (Antrean Persetujuan).
-- 3. app_private.gov_*            fungsi analitik & deteksi anomali berbasis aturan. Hanya
--    untuk koneksi server (tidak di-GRANT ke anon/authenticated); backend menentukan
--    cakupan komunitas dari sesi, bukan dari body.
--
-- Aditif: tabel, fungsi & trigger baru; tidak mengubah data atau fungsi yang sudah ada.
-- Teks dua bahasa disusun di frontend dari kode aksi (action) + data mentah.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Log audit
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id           bigserial PRIMARY KEY,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  actor_id     varchar(64),
  actor_role   varchar(32) NOT NULL DEFAULT 'system',
  action       varchar(64) NOT NULL,
  entity_type  varchar(40) NOT NULL,
  entity_id    varchar(80),
  store_id     varchar(64),
  community_id varchar(64),
  before_data  jsonb,
  after_data   jsonb,
  reason       text,
  source       varchar(16) NOT NULL DEFAULT 'panel'
               CHECK (source IN ('panel', 'queue', 'agent', 'system'))
);
CREATE INDEX IF NOT EXISTS admin_audit_log_occurred_idx  ON public.admin_audit_log (occurred_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_community_idx ON public.admin_audit_log (community_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_store_idx     ON public.admin_audit_log (store_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_action_idx    ON public.admin_audit_log (action);

ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_audit_log TO anon, authenticated;
REVOKE ALL ON SEQUENCE public.admin_audit_log_id_seq FROM PUBLIC, anon, authenticated;

-- Super admin melihat semua; staf komunitas hanya log komunitasnya.
DROP POLICY IF EXISTS admin_audit_log_select ON public.admin_audit_log;
CREATE POLICY admin_audit_log_select ON public.admin_audit_log
  FOR SELECT USING (
    app_private.is_platform_admin()
    OR (app_private.my_community_id() IS NOT NULL AND community_id = app_private.my_community_id())
  );

-- Append-only: UPDATE/DELETE/TRUNCATE ditolak untuk siapa pun, termasuk koneksi server.
CREATE OR REPLACE FUNCTION app_private.audit_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log bersifat append-only (tidak bisa diubah atau dihapus)'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS admin_audit_log_no_update ON public.admin_audit_log;
CREATE TRIGGER admin_audit_log_no_update
  BEFORE UPDATE OR DELETE ON public.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION app_private.audit_log_immutable();
DROP TRIGGER IF EXISTS admin_audit_log_no_truncate ON public.admin_audit_log;
CREATE TRIGGER admin_audit_log_no_truncate
  BEFORE TRUNCATE ON public.admin_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.audit_log_immutable();

-- Tulis satu baris audit. Pelaku/alasan/sumber dari sesi atau GUC transaksi server.
CREATE OR REPLACE FUNCTION app_private.audit_write(
  p_action text, p_entity_type text, p_entity_id text, p_store_id text, p_community_id text,
  p_before jsonb, p_after jsonb, p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_session text := app_private.session_user_id();
  v_actor text := coalesce(v_session, nullif(current_setting('lapakq.actor_id', true), ''));
  v_role text;
  v_source text := nullif(current_setting('lapakq.audit_source', true), '');
  v_reason text := coalesce(nullif(current_setting('lapakq.audit_reason', true), ''), nullif(btrim(coalesce(p_reason, '')), ''));
  v_community text := p_community_id;
BEGIN
  BEGIN
    IF v_actor IS NOT NULL THEN
      SELECT u.role INTO v_role FROM public.users u WHERE u.id = v_actor;
    END IF;
    IF v_source IS NULL OR v_source NOT IN ('panel', 'queue', 'agent', 'system') THEN
      v_source := CASE WHEN v_actor IS NULL THEN 'system' ELSE 'panel' END;
    END IF;
    IF v_community IS NULL AND p_store_id IS NOT NULL THEN
      SELECT s.community_id INTO v_community FROM public.stores s WHERE s.id = p_store_id;
    END IF;
    INSERT INTO public.admin_audit_log
      (actor_id, actor_role, action, entity_type, entity_id, store_id, community_id,
       before_data, after_data, reason, source)
    VALUES
      (v_actor, coalesce(v_role, CASE WHEN v_actor IS NULL THEN 'system' ELSE 'unknown' END),
       left(p_action, 64), left(p_entity_type, 40), left(p_entity_id, 80), p_store_id, v_community,
       jsonb_strip_nulls(p_before), jsonb_strip_nulls(p_after), left(v_reason, 1000), v_source);
  EXCEPTION WHEN others THEN
    -- Audit tidak boleh menggagalkan transaksi bisnis (mis. pelunasan dari gateway).
    RAISE WARNING 'audit_write gagal (%): %', p_action, SQLERRM;
  END;
END;
$$;
REVOKE ALL ON FUNCTION app_private.audit_write(text, text, text, text, text, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1a. Trigger audit per tabel. Data pribadi (rekening, kontak) tidak disalin ke log.
-- -----------------------------------------------------------------------------

-- domain_requests: keputusan permintaan domain & konfirmasi bukti bayar.
CREATE OR REPLACE FUNCTION app_private.trg_audit_domain_requests()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
    PERFORM app_private.audit_write(
      'domain.' || coalesce(NEW.status, 'unknown'), 'domain_request', NEW.id, NEW.store_id, NULL,
      jsonb_build_object('status', OLD.status, 'payment_status', OLD.payment_status, 'price', OLD.tld_price),
      jsonb_build_object('status', NEW.status, 'payment_status', NEW.payment_status, 'price', NEW.tld_price,
                         'domain', NEW.requested_domain || coalesce(NEW.tld, '')),
      NEW.admin_notes);
  ELSIF OLD.payment_proof_url IS NOT NULL AND NEW.payment_proof_url IS NULL THEN
    PERFORM app_private.audit_write(
      'domain.proof_rejected', 'domain_request', NEW.id, NEW.store_id, NULL,
      jsonb_build_object('has_proof', true), jsonb_build_object('has_proof', false,
                         'domain', NEW.requested_domain || coalesce(NEW.tld, '')),
      NEW.admin_notes);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_domain_requests ON public.domain_requests;
CREATE TRIGGER trg_audit_domain_requests
  AFTER UPDATE ON public.domain_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_domain_requests();

-- withdrawals: persetujuan/penolakan pencairan (nomor rekening tidak dicatat).
CREATE OR REPLACE FUNCTION app_private.trg_audit_withdrawals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM app_private.audit_write(
      'withdrawal.' || coalesce(NEW.status, 'unknown'), 'withdrawal', NEW.id, NEW.store_id, NULL,
      jsonb_build_object('status', OLD.status),
      jsonb_build_object('status', NEW.status, 'amount', NEW.amount, 'net_amount', NEW.net_amount,
                         'has_proof', NEW.proof_url IS NOT NULL),
      NEW.admin_note);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_withdrawals ON public.withdrawals;
CREATE TRIGGER trg_audit_withdrawals
  AFTER UPDATE ON public.withdrawals
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_withdrawals();

-- support_tickets: perubahan status tiket.
CREATE OR REPLACE FUNCTION app_private.trg_audit_tickets()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.priority IS DISTINCT FROM OLD.priority THEN
    PERFORM app_private.audit_write(
      CASE WHEN NEW.status IS DISTINCT FROM OLD.status THEN 'ticket.' || NEW.status ELSE 'ticket.priority_changed' END,
      'support_ticket', NEW.id, NEW.store_id, NEW.community_id,
      jsonb_build_object('status', OLD.status, 'priority', OLD.priority),
      jsonb_build_object('status', NEW.status, 'priority', NEW.priority, 'ticket_number', NEW.ticket_number),
      NEW.admin_response);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_tickets ON public.support_tickets;
CREATE TRIGGER trg_audit_tickets
  AFTER UPDATE ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_tickets();

-- community_join_requests: keputusan permintaan gabung (data lama).
CREATE OR REPLACE FUNCTION app_private.trg_audit_join_requests()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM app_private.audit_write(
      'join_request.' || coalesce(NEW.status, 'unknown'), 'join_request', NEW.id, NEW.store_id, NEW.community_id,
      jsonb_build_object('status', OLD.status), jsonb_build_object('status', NEW.status),
      NEW.decision_note);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_join_requests ON public.community_join_requests;
CREATE TRIGGER trg_audit_join_requests
  AFTER UPDATE ON public.community_join_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_join_requests();

-- stores: suspend/aktifkan, paket, komunitas utama, domain kustom.
CREATE OR REPLACE FUNCTION app_private.trg_audit_stores()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF coalesce(NEW.is_suspended, false) IS DISTINCT FROM coalesce(OLD.is_suspended, false) THEN
    PERFORM app_private.audit_write(
      CASE WHEN coalesce(NEW.is_suspended, false) THEN 'store.suspended' ELSE 'store.reactivated' END,
      'store', NEW.id, NEW.id, coalesce(NEW.community_id, OLD.community_id),
      jsonb_build_object('is_suspended', coalesce(OLD.is_suspended, false)),
      jsonb_build_object('is_suspended', coalesce(NEW.is_suspended, false), 'store', NEW.name), NULL);
  END IF;
  IF NEW.plan IS DISTINCT FROM OLD.plan THEN
    PERFORM app_private.audit_write('store.plan_changed', 'store', NEW.id, NEW.id, NEW.community_id,
      jsonb_build_object('plan', OLD.plan), jsonb_build_object('plan', NEW.plan, 'store', NEW.name), NULL);
  END IF;
  IF NEW.community_id IS DISTINCT FROM OLD.community_id THEN
    -- Dicatat untuk komunitas lama & baru agar kedua sub-admin melihatnya.
    IF OLD.community_id IS NOT NULL THEN
      PERFORM app_private.audit_write('store.community_left', 'store', NEW.id, NEW.id, OLD.community_id,
        jsonb_build_object('community_id', OLD.community_id), jsonb_build_object('community_id', NEW.community_id, 'store', NEW.name), NULL);
    END IF;
    IF NEW.community_id IS NOT NULL THEN
      PERFORM app_private.audit_write('store.community_joined', 'store', NEW.id, NEW.id, NEW.community_id,
        jsonb_build_object('community_id', OLD.community_id), jsonb_build_object('community_id', NEW.community_id, 'store', NEW.name), NULL);
    END IF;
  END IF;
  IF NEW.custom_domain IS DISTINCT FROM OLD.custom_domain THEN
    PERFORM app_private.audit_write('store.domain_changed', 'store', NEW.id, NEW.id, NEW.community_id,
      jsonb_build_object('custom_domain', OLD.custom_domain), jsonb_build_object('custom_domain', NEW.custom_domain, 'store', NEW.name), NULL);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_stores ON public.stores;
CREATE TRIGGER trg_audit_stores
  AFTER UPDATE OF is_suspended, plan, community_id, custom_domain ON public.stores
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_stores();

-- store_communities: keanggotaan tambahan.
CREATE OR REPLACE FUNCTION app_private.trg_audit_store_communities()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app_private.audit_write('community.member_added', 'store', NEW.store_id, NEW.store_id, NEW.community_id,
      NULL, jsonb_build_object('source', NEW.source), NULL);
    RETURN NEW;
  END IF;
  PERFORM app_private.audit_write('community.member_removed', 'store', OLD.store_id, OLD.store_id, OLD.community_id,
    jsonb_build_object('source', OLD.source), NULL, NULL);
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_store_communities ON public.store_communities;
CREATE TRIGGER trg_audit_store_communities
  AFTER INSERT OR DELETE ON public.store_communities
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_store_communities();

-- store_subscriptions: status tagihan paket langganan.
CREATE OR REPLACE FUNCTION app_private.trg_audit_subscriptions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM app_private.audit_write('subscription.' || coalesce(NEW.status, 'unknown'), 'subscription', NEW.id, NEW.store_id, NULL,
      jsonb_build_object('status', OLD.status),
      jsonb_build_object('status', NEW.status, 'plan', NEW.plan_name, 'cycle', NEW.cycle, 'amount', NEW.amount), NULL);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_subscriptions ON public.store_subscriptions;
CREATE TRIGGER trg_audit_subscriptions
  AFTER UPDATE ON public.store_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_subscriptions();

-- orders: pelunasan (manual/gateway) & pembalikan status lunas (refund/koreksi).
-- Kedaluwarsa otomatis (unpaid → expired) tidak dicatat agar log tidak banjir.
CREATE OR REPLACE FUNCTION app_private.trg_audit_order_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.payment_status IS DISTINCT FROM OLD.payment_status
     AND (NEW.payment_status = 'paid' OR OLD.payment_status = 'paid') THEN
    PERFORM app_private.audit_write(
      CASE WHEN NEW.payment_status = 'paid' THEN 'order.payment_confirmed' ELSE 'order.payment_reversed' END,
      'order', NEW.id, NEW.store_id, NULL,
      jsonb_build_object('payment_status', OLD.payment_status),
      jsonb_build_object('payment_status', NEW.payment_status, 'order_number', NEW.order_number,
                         'amount', NEW.total_amount, 'has_proof', NEW.payment_proof_url IS NOT NULL), NULL);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_order_payment ON public.orders;
CREATE TRIGGER trg_audit_order_payment
  AFTER UPDATE OF payment_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_order_payment();

-- users: perubahan peran / komunitas staf (hak akses).
CREATE OR REPLACE FUNCTION app_private.trg_audit_users()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role OR NEW.community_id IS DISTINCT FROM OLD.community_id THEN
    PERFORM app_private.audit_write('user.access_changed', 'user', NEW.id, NULL, coalesce(NEW.community_id, OLD.community_id),
      jsonb_build_object('role', OLD.role, 'community_id', OLD.community_id),
      jsonb_build_object('role', NEW.role, 'community_id', NEW.community_id), NULL);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_users ON public.users;
CREATE TRIGGER trg_audit_users
  AFTER UPDATE OF role, community_id ON public.users
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_users();

-- communities: status & persentase biaya.
CREATE OR REPLACE FUNCTION app_private.trg_audit_communities()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.turnover_fee_percent IS DISTINCT FROM OLD.turnover_fee_percent THEN
    PERFORM app_private.audit_write('community.updated', 'community', NEW.id, NULL, NEW.id,
      jsonb_build_object('status', OLD.status, 'fee_percent', OLD.turnover_fee_percent),
      jsonb_build_object('status', NEW.status, 'fee_percent', NEW.turnover_fee_percent, 'name', NEW.name), NULL);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_communities ON public.communities;
CREATE TRIGGER trg_audit_communities
  AFTER UPDATE ON public.communities
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_communities();

-- -----------------------------------------------------------------------------
-- 2. Usulan tindakan agen AI (hanya ditulis server)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_agent_proposals (
  id              varchar(40) PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  requested_by    varchar(64) NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  community_id    varchar(64),
  store_id        varchar(64),
  ticket_id       varchar(64),
  action_type     varchar(32) NOT NULL
                  CHECK (action_type IN ('suspend_store', 'reactivate_store', 'escalate_ticket', 'notify_merchant')),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  rationale       text NOT NULL,
  evidence        jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          varchar(16) NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'executed', 'rejected', 'failed')),
  decided_by      varchar(64),
  decided_at      timestamptz,
  decision_reason text,
  result          jsonb
);
CREATE INDEX IF NOT EXISTS admin_agent_proposals_status_idx ON public.admin_agent_proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_agent_proposals_community_idx ON public.admin_agent_proposals (community_id);

ALTER TABLE public.admin_agent_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_agent_proposals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_agent_proposals TO anon, authenticated;
DROP POLICY IF EXISTS admin_agent_proposals_select ON public.admin_agent_proposals;
CREATE POLICY admin_agent_proposals_select ON public.admin_agent_proposals
  FOR SELECT USING (
    app_private.is_platform_admin()
    OR (app_private.my_community_id() IS NOT NULL AND community_id = app_private.my_community_id())
  );

-- Status hanya boleh maju dari pending; isi usulan tidak boleh diubah; baris tidak dihapus.
CREATE OR REPLACE FUNCTION app_private.guard_agent_proposals()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Usulan agen tidak bisa dihapus' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'Usulan sudah diputuskan' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.action_type IS DISTINCT FROM OLD.action_type OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.store_id IS DISTINCT FROM OLD.store_id OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
     OR NEW.community_id IS DISTINCT FROM OLD.community_id OR NEW.rationale IS DISTINCT FROM OLD.rationale
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Isi usulan tidak bisa diubah' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_agent_proposals ON public.admin_agent_proposals;
CREATE TRIGGER guard_agent_proposals
  BEFORE UPDATE OR DELETE ON public.admin_agent_proposals
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_agent_proposals();

CREATE OR REPLACE FUNCTION app_private.trg_audit_agent_proposals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app_private.audit_write('agent.proposed', 'agent_proposal', NEW.id, NEW.store_id, NEW.community_id,
      NULL, jsonb_build_object('action_type', NEW.action_type, 'ticket_id', NEW.ticket_id, 'status', NEW.status),
      NEW.rationale);
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM app_private.audit_write('agent.proposal_' || NEW.status, 'agent_proposal', NEW.id, NEW.store_id, NEW.community_id,
      jsonb_build_object('status', OLD.status),
      jsonb_build_object('status', NEW.status, 'action_type', NEW.action_type, 'result', NEW.result),
      NEW.decision_reason);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_audit_agent_proposals ON public.admin_agent_proposals;
CREATE TRIGGER trg_audit_agent_proposals
  AFTER INSERT OR UPDATE ON public.admin_agent_proposals
  FOR EACH ROW EXECUTE FUNCTION app_private.trg_audit_agent_proposals();

-- -----------------------------------------------------------------------------
-- 3. Analitik ekosistem (SECURITY INVOKER; hanya koneksi server)
--    p_community NULL = seluruh platform; selain itu satu komunitas (utama atau tambahan).
-- -----------------------------------------------------------------------------

-- Semua pasangan toko–komunitas (utama + store_communities).
CREATE OR REPLACE FUNCTION app_private.gov_memberships()
RETURNS TABLE (store_id varchar, community_id varchar)
LANGUAGE sql
STABLE
AS $$
  SELECT s.id, s.community_id FROM public.stores s WHERE s.community_id IS NOT NULL
  UNION
  SELECT sc.store_id, sc.community_id FROM public.store_communities sc;
$$;

-- Toko dalam cakupan.
CREATE OR REPLACE FUNCTION app_private.gov_scope(p_community text)
RETURNS TABLE (store_id varchar)
LANGUAGE sql
STABLE
AS $$
  SELECT s.id FROM public.stores s WHERE p_community IS NULL
  UNION
  SELECT m.store_id FROM app_private.gov_memberships() m WHERE p_community IS NOT NULL AND m.community_id = p_community;
$$;

-- Pesanan COD tidak melewati gateway; dibedakan agar rekonsiliasi tidak bias.
CREATE OR REPLACE FUNCTION app_private.gov_is_cod(p_method text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT coalesce(p_method, '') ILIKE '%cod%' OR coalesce(p_method, '') ILIKE '%bayar di tempat%';
$$;

-- Ringkasan ekosistem: periode berjalan vs periode sebelumnya.
CREATE OR REPLACE FUNCTION app_private.gov_ecosystem_summary(p_community text, p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  WITH sc AS (SELECT store_id FROM app_private.gov_scope(p_community)),
  d AS (SELECT greatest(1, least(coalesce(p_days, 30), 365)) AS days),
  st AS (SELECT s.* FROM public.stores s JOIN sc ON sc.store_id = s.id),
  o AS (
    SELECT o.*, (o.created_at >= now() - make_interval(days => (SELECT days FROM d))) AS cur
      FROM public.orders o JOIN sc ON sc.store_id = o.store_id
     WHERE o.created_at >= now() - make_interval(days => 2 * (SELECT days FROM d))
  )
  SELECT jsonb_build_object(
    'period_days', (SELECT days FROM d),
    'stores_total', (SELECT count(*) FROM st),
    'stores_published', (SELECT count(*) FROM st WHERE coalesce(is_published, false) AND NOT coalesce(is_suspended, false)),
    'stores_suspended', (SELECT count(*) FROM st WHERE coalesce(is_suspended, false)),
    'stores_active', (SELECT count(DISTINCT store_id) FROM o WHERE cur),
    'orders', (SELECT count(*) FROM o WHERE cur),
    'orders_prev', (SELECT count(*) FROM o WHERE NOT cur),
    'orders_paid', (SELECT count(*) FROM o WHERE cur AND payment_status = 'paid'),
    'orders_cancelled', (SELECT count(*) FROM o WHERE cur AND order_status = 'cancelled'),
    'gmv', (SELECT coalesce(sum(total_amount), 0) FROM o WHERE cur AND payment_status = 'paid'),
    'gmv_prev', (SELECT coalesce(sum(total_amount), 0) FROM o WHERE NOT cur AND payment_status = 'paid'),
    'avg_order_value', (SELECT coalesce(round(avg(total_amount)), 0) FROM o WHERE cur AND payment_status = 'paid'),
    'products_total', (SELECT count(*) FROM public.products p JOIN sc ON sc.store_id = p.store_id),
    'products_out_of_stock', (SELECT count(*) FROM public.products p JOIN sc ON sc.store_id = p.store_id WHERE coalesce(p.stock, 0) <= 0),
    'communities', CASE WHEN p_community IS NULL
                        THEN (SELECT count(*) FROM public.communities WHERE coalesce(status, 'active') = 'active')
                        ELSE 1 END
  );
$$;

-- Tren pesanan & GMV per minggu/bulan.
CREATE OR REPLACE FUNCTION app_private.gov_order_trend(p_community text, p_bucket text DEFAULT 'week', p_periods integer DEFAULT 12)
RETURNS TABLE (period_start date, orders bigint, paid_orders bigint, cancelled_orders bigint, gmv bigint)
LANGUAGE sql
STABLE
AS $$
  WITH cfg AS (
    SELECT CASE WHEN p_bucket = 'month' THEN 'month' ELSE 'week' END AS b,
           greatest(1, least(coalesce(p_periods, 12), 52)) AS n
  ),
  buckets AS (
    SELECT generate_series(
             date_trunc((SELECT b FROM cfg), now()) - ((SELECT n FROM cfg) - 1) * ('1 ' || (SELECT b FROM cfg))::interval,
             date_trunc((SELECT b FROM cfg), now()),
             ('1 ' || (SELECT b FROM cfg))::interval) AS bs
  ),
  o AS (
    SELECT date_trunc((SELECT b FROM cfg), o.created_at) AS bs, o.payment_status, o.order_status, o.total_amount
      FROM public.orders o
      JOIN app_private.gov_scope(p_community) sc ON sc.store_id = o.store_id
     WHERE o.created_at >= (SELECT min(bs) FROM buckets)
  )
  SELECT b.bs::date,
         count(o.bs),
         count(o.bs) FILTER (WHERE o.payment_status = 'paid'),
         count(o.bs) FILTER (WHERE o.order_status = 'cancelled'),
         coalesce(sum(o.total_amount) FILTER (WHERE o.payment_status = 'paid'), 0)::bigint
    FROM buckets b LEFT JOIN o ON o.bs = b.bs
   GROUP BY b.bs
   ORDER BY b.bs;
$$;

-- Perbandingan antarkomunitas (toko tanpa komunitas dikelompokkan sebagai community_id NULL).
CREATE OR REPLACE FUNCTION app_private.gov_community_comparison(p_days integer DEFAULT 30)
RETURNS TABLE (community_id varchar, community_name varchar, stores bigint, active_stores bigint,
               orders bigint, paid_orders bigint, cancelled_orders bigint, expired_payments bigint,
               gmv bigint, open_tickets bigint)
LANGUAGE sql
STABLE
AS $$
  WITH m AS (
    SELECT s.id AS store_id, m.community_id
      FROM public.stores s LEFT JOIN app_private.gov_memberships() m ON m.store_id = s.id
  ),
  o AS (
    SELECT o.store_id, o.payment_status, o.order_status, o.total_amount
      FROM public.orders o
     WHERE o.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
  )
  SELECT m.community_id, coalesce(c.name, NULL),
         count(DISTINCT m.store_id),
         count(DISTINCT o.store_id),
         count(o.store_id),
         count(o.store_id) FILTER (WHERE o.payment_status = 'paid'),
         count(o.store_id) FILTER (WHERE o.order_status = 'cancelled'),
         count(o.store_id) FILTER (WHERE o.payment_status = 'expired'),
         coalesce(sum(o.total_amount) FILTER (WHERE o.payment_status = 'paid'), 0)::bigint,
         (SELECT count(*) FROM public.support_tickets t
           WHERE t.status <> 'resolved'
             AND (t.community_id = m.community_id OR (m.community_id IS NULL AND t.community_id IS NULL)))
    FROM m
    LEFT JOIN o ON o.store_id = m.store_id
    LEFT JOIN public.communities c ON c.id = m.community_id
   GROUP BY m.community_id, c.name
   ORDER BY 9 DESC, 3 DESC;
$$;

-- Toko teratas berdasarkan GMV lunas.
CREATE OR REPLACE FUNCTION app_private.gov_top_stores(p_community text, p_days integer DEFAULT 30, p_limit integer DEFAULT 5)
RETURNS TABLE (store_id varchar, store_name varchar, store_slug varchar, orders bigint, gmv bigint)
LANGUAGE sql
STABLE
AS $$
  SELECT s.id, s.name, s.slug,
         count(o.id) FILTER (WHERE o.payment_status = 'paid'),
         coalesce(sum(o.total_amount) FILTER (WHERE o.payment_status = 'paid'), 0)::bigint
    FROM app_private.gov_scope(p_community) sc
    JOIN public.stores s ON s.id = sc.store_id
    JOIN public.orders o ON o.store_id = s.id
                        AND o.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
   GROUP BY s.id, s.name, s.slug
  HAVING count(o.id) FILTER (WHERE o.payment_status = 'paid') > 0
   ORDER BY 5 DESC, 4 DESC
   LIMIT greatest(1, least(coalesce(p_limit, 5), 50));
$$;

-- Produk teratas berdasarkan jumlah terjual (pesanan lunas).
CREATE OR REPLACE FUNCTION app_private.gov_top_products(p_community text, p_days integer DEFAULT 30, p_limit integer DEFAULT 5)
RETURNS TABLE (product_id varchar, product_name varchar, store_id varchar, store_name varchar, quantity bigint, revenue bigint)
LANGUAGE sql
STABLE
AS $$
  SELECT i.product_id, max(i.product_name)::varchar, o.store_id, max(s.name)::varchar,
         sum(i.quantity)::bigint, coalesce(sum(i.subtotal), 0)::bigint
    FROM public.order_items i
    JOIN public.orders o ON o.id = i.order_id AND o.payment_status = 'paid'
                        AND o.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
    JOIN app_private.gov_scope(p_community) sc ON sc.store_id = o.store_id
    JOIN public.stores s ON s.id = o.store_id
   GROUP BY i.product_id, o.store_id
   ORDER BY 5 DESC, 6 DESC
   LIMIT greatest(1, least(coalesce(p_limit, 5), 50));
$$;

-- Waktu penyelesaian tiket.
CREATE OR REPLACE FUNCTION app_private.gov_ticket_stats(p_community text, p_days integer DEFAULT 90)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  WITH t AS (
    SELECT t.* FROM public.support_tickets t
     WHERE p_community IS NULL
        OR t.community_id = p_community
        OR t.store_id IN (SELECT store_id FROM app_private.gov_scope(p_community))
  ),
  w AS (SELECT * FROM t WHERE created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 90), 365))))
  SELECT jsonb_build_object(
    'period_days', greatest(1, least(coalesce(p_days, 90), 365)),
    'opened', (SELECT count(*) FROM w),
    'resolved', (SELECT count(*) FROM w WHERE status = 'resolved'),
    'open_now', (SELECT count(*) FROM t WHERE status <> 'resolved'),
    'overdue_now', (SELECT count(*) FROM t WHERE status <> 'resolved' AND created_at < now() - interval '72 hours'),
    'avg_resolution_hours', (SELECT round((avg(extract(epoch FROM resolved_at - created_at)) / 3600)::numeric, 1)
                               FROM w WHERE status = 'resolved' AND resolved_at IS NOT NULL),
    'median_resolution_hours', (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM resolved_at - created_at)) / 3600)::numeric, 1)
                                  FROM w WHERE status = 'resolved' AND resolved_at IS NOT NULL)
  );
$$;

-- Rekonsiliasi pembayaran per toko (non-COD lewat gateway; COD dipisah).
CREATE OR REPLACE FUNCTION app_private.gov_payment_reconciliation(p_community text, p_days integer DEFAULT 30)
RETURNS TABLE (store_id varchar, store_name varchar, community_id varchar,
               paid bigint, awaiting bigint, expired bigint, failed bigint, cancelled_after_paid bigint, cod_unpaid bigint,
               paid_amount bigint, awaiting_amount bigint, expired_amount bigint)
LANGUAGE sql
STABLE
AS $$
  SELECT s.id, s.name, s.community_id,
         count(*) FILTER (WHERE o.payment_status = 'paid'),
         count(*) FILTER (WHERE o.payment_status = 'unpaid' AND NOT app_private.gov_is_cod(o.payment_method) AND o.order_status <> 'cancelled'),
         count(*) FILTER (WHERE o.payment_status = 'expired'),
         count(*) FILTER (WHERE o.payment_status = 'failed'),
         count(*) FILTER (WHERE o.payment_status = 'paid' AND o.order_status = 'cancelled'),
         count(*) FILTER (WHERE o.payment_status = 'unpaid' AND app_private.gov_is_cod(o.payment_method) AND o.order_status <> 'cancelled'),
         coalesce(sum(o.total_amount) FILTER (WHERE o.payment_status = 'paid'), 0)::bigint,
         coalesce(sum(o.total_amount) FILTER (WHERE o.payment_status = 'unpaid' AND NOT app_private.gov_is_cod(o.payment_method) AND o.order_status <> 'cancelled'), 0)::bigint,
         coalesce(sum(o.total_amount) FILTER (WHERE o.payment_status = 'expired'), 0)::bigint
    FROM app_private.gov_scope(p_community) sc
    JOIN public.stores s ON s.id = sc.store_id
    JOIN public.orders o ON o.store_id = s.id
                        AND o.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
   GROUP BY s.id, s.name, s.community_id
   ORDER BY 6 DESC, 5 DESC;
$$;

-- Metrik satu toko (tanpa data pribadi pembeli/pemilik).
CREATE OR REPLACE FUNCTION app_private.gov_store_metrics(p_store_id text, p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  WITH d AS (SELECT greatest(1, least(coalesce(p_days, 30), 365)) AS days),
  s AS (SELECT * FROM public.stores WHERE id = p_store_id),
  o AS (SELECT * FROM public.orders WHERE store_id = p_store_id
          AND created_at >= now() - make_interval(days => (SELECT days FROM d)))
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM s) THEN NULL ELSE jsonb_build_object(
    'store_id', (SELECT id FROM s),
    'store_name', (SELECT name FROM s),
    'slug', (SELECT slug FROM s),
    'community_id', (SELECT community_id FROM s),
    'plan', (SELECT plan FROM s),
    'is_published', (SELECT coalesce(is_published, false) FROM s),
    'is_suspended', (SELECT coalesce(is_suspended, false) FROM s),
    'created_at', (SELECT created_at FROM s),
    'period_days', (SELECT days FROM d),
    'orders', (SELECT count(*) FROM o),
    'orders_paid', (SELECT count(*) FROM o WHERE payment_status = 'paid'),
    'orders_cancelled', (SELECT count(*) FROM o WHERE order_status = 'cancelled'),
    'payments_expired', (SELECT count(*) FROM o WHERE payment_status = 'expired'),
    'gmv', (SELECT coalesce(sum(total_amount), 0) FROM o WHERE payment_status = 'paid'),
    'last_order_at', (SELECT max(created_at) FROM public.orders WHERE store_id = p_store_id),
    'products_total', (SELECT count(*) FROM public.products WHERE store_id = p_store_id),
    'products_out_of_stock', (SELECT count(*) FROM public.products WHERE store_id = p_store_id AND coalesce(stock, 0) <= 0),
    'open_tickets', (SELECT count(*) FROM public.support_tickets WHERE store_id = p_store_id AND status <> 'resolved'),
    'pending_withdrawals', (SELECT count(*) FROM public.withdrawals WHERE store_id = p_store_id AND status = 'pending')
  ) END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Deteksi anomali berbasis aturan
--    code          : idle_store | cancellation_spike | stale_pending_payment | payment_expiry_spike
--                    | mass_out_of_stock | ticket_overdue | withdrawal_overdue | domain_unpaid_long
--                    | amount_mismatch
--    severity      : high | medium | low
--    metric/threshold numerik; detail jsonb untuk teks dua bahasa di frontend.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.gov_anomalies(p_community text, p_idle_days integer DEFAULT 30)
RETURNS TABLE (code text, severity text, store_id varchar, store_name varchar, community_id varchar,
               ref_id varchar, metric numeric, threshold numeric, detail jsonb)
LANGUAGE sql
STABLE
AS $$
  WITH sc AS (SELECT store_id FROM app_private.gov_scope(p_community)),
  st AS (SELECT s.* FROM public.stores s JOIN sc ON sc.store_id = s.id),
  idle AS (SELECT greatest(7, least(coalesce(p_idle_days, 30), 365)) AS days)

  -- Toko terbit tanpa pesanan selama N hari.
  SELECT 'idle_store'::text, 'low'::text, s.id, s.name, s.community_id, NULL::varchar,
         round(extract(epoch FROM now() - coalesce(lo.last_at, s.created_at)) / 86400)::numeric,
         (SELECT days FROM idle)::numeric,
         jsonb_build_object('last_order_at', lo.last_at)
    FROM st s
    LEFT JOIN LATERAL (SELECT max(o.created_at) AS last_at FROM public.orders o WHERE o.store_id = s.id) lo ON true
   WHERE coalesce(s.is_published, false) AND NOT coalesce(s.is_suspended, false)
     AND s.created_at < now() - make_interval(days => (SELECT days FROM idle))
     AND coalesce(lo.last_at, '-infinity'::timestamptz) < now() - make_interval(days => (SELECT days FROM idle))

  UNION ALL
  -- Lonjakan pembatalan 7 hari: >= 3 batal dan >= 40% pesanan.
  SELECT 'cancellation_spike', 'high', s.id, s.name, s.community_id, NULL,
         round(x.cancelled::numeric / x.total, 2), 0.4,
         jsonb_build_object('cancelled', x.cancelled, 'total', x.total, 'days', 7)
    FROM st s
    JOIN LATERAL (
      SELECT count(*) AS total, count(*) FILTER (WHERE o.order_status = 'cancelled' AND o.payment_status <> 'expired') AS cancelled
        FROM public.orders o WHERE o.store_id = s.id AND o.created_at >= now() - interval '7 days'
    ) x ON true
   WHERE x.cancelled >= 3 AND x.cancelled::numeric / greatest(x.total, 1) >= 0.4

  UNION ALL
  -- Pembayaran gateway tertunda > 24 jam tetapi belum kedaluwarsa (job kedaluwarsa bermasalah?).
  SELECT 'stale_pending_payment', 'medium', s.id, s.name, s.community_id, NULL,
         x.n::numeric, 24,
         jsonb_build_object('orders', x.n, 'oldest_at', x.oldest, 'amount', x.amount)
    FROM st s
    JOIN LATERAL (
      SELECT count(*) AS n, min(o.created_at) AS oldest, coalesce(sum(o.total_amount), 0) AS amount
        FROM public.orders o
       WHERE o.store_id = s.id AND o.payment_status = 'unpaid' AND o.order_status <> 'cancelled'
         AND NOT app_private.gov_is_cod(o.payment_method) AND o.created_at < now() - interval '24 hours'
    ) x ON true
   WHERE x.n > 0

  UNION ALL
  -- Banyak pembayaran kedaluwarsa 30 hari: >= 5 dan >= 50% pesanan non-COD.
  SELECT 'payment_expiry_spike', 'medium', s.id, s.name, s.community_id, NULL,
         round(x.expired::numeric / greatest(x.total, 1), 2), 0.5,
         jsonb_build_object('expired', x.expired, 'total', x.total, 'days', 30)
    FROM st s
    JOIN LATERAL (
      SELECT count(*) AS total, count(*) FILTER (WHERE o.payment_status = 'expired') AS expired
        FROM public.orders o
       WHERE o.store_id = s.id AND NOT app_private.gov_is_cod(o.payment_method)
         AND o.created_at >= now() - interval '30 days'
    ) x ON true
   WHERE x.expired >= 5 AND x.expired::numeric / greatest(x.total, 1) >= 0.5

  UNION ALL
  -- Stok habis massal: >= 3 produk dan >= 80% stok 0.
  SELECT 'mass_out_of_stock', 'medium', s.id, s.name, s.community_id, NULL,
         round(x.empty::numeric / x.total, 2), 0.8,
         jsonb_build_object('out_of_stock', x.empty, 'total', x.total)
    FROM st s
    JOIN LATERAL (
      SELECT count(*) AS total, count(*) FILTER (WHERE coalesce(p.stock, 0) <= 0) AS empty
        FROM public.products p WHERE p.store_id = s.id
    ) x ON true
   WHERE NOT coalesce(s.is_suspended, false) AND x.total >= 3 AND x.empty::numeric / x.total >= 0.8

  UNION ALL
  -- Tiket terbuka > 72 jam (tinggi bila > 7 hari).
  SELECT 'ticket_overdue', CASE WHEN t.created_at < now() - interval '7 days' THEN 'high' ELSE 'medium' END,
         t.store_id, s.name, coalesce(t.community_id, s.community_id), t.id,
         round(extract(epoch FROM now() - t.created_at) / 3600)::numeric, 72,
         jsonb_build_object('ticket_number', t.ticket_number, 'status', t.status, 'priority', t.priority, 'category', t.category)
    FROM public.support_tickets t
    LEFT JOIN public.stores s ON s.id = t.store_id
   WHERE t.status <> 'resolved' AND t.created_at < now() - interval '72 hours'
     AND (p_community IS NULL OR t.community_id = p_community OR t.store_id IN (SELECT store_id FROM sc))

  UNION ALL
  -- Pencairan menunggu > 3 hari.
  SELECT 'withdrawal_overdue', 'high', s.id, s.name, s.community_id, w.id,
         round(extract(epoch FROM now() - w.requested_at) / 86400)::numeric, 3,
         jsonb_build_object('amount', w.amount, 'requested_at', w.requested_at)
    FROM public.withdrawals w JOIN st s ON s.id = w.store_id
   WHERE w.status = 'pending' AND w.requested_at < now() - interval '3 days'

  UNION ALL
  -- Tagihan domain disetujui tetapi belum dibayar > 7 hari.
  SELECT 'domain_unpaid_long', 'low', s.id, s.name, s.community_id, d.id,
         round(extract(epoch FROM now() - coalesce(d.approved_at, d.updated_at)) / 86400)::numeric, 7,
         jsonb_build_object('domain', d.requested_domain || coalesce(d.tld, ''), 'has_proof', d.payment_proof_url IS NOT NULL)
    FROM public.domain_requests d JOIN st s ON s.id = d.store_id
   WHERE d.status = 'approved' AND coalesce(d.payment_status, 'unpaid') <> 'paid'
     AND coalesce(d.approved_at, d.updated_at) < now() - interval '7 days'

  UNION ALL
  -- Nominal pesanan lunas tidak cocok dengan rincian (subtotal item + ongkir - diskon), 90 hari.
  SELECT 'amount_mismatch', 'high', s.id, s.name, s.community_id, o.id,
         (o.total_amount - (coalesce(i.items, 0) + coalesce(o.shipping_cost, 0) - coalesce(o.discount_amount, 0)))::numeric, 0,
         jsonb_build_object('order_number', o.order_number, 'total', o.total_amount,
                            'expected', coalesce(i.items, 0) + coalesce(o.shipping_cost, 0) - coalesce(o.discount_amount, 0))
    FROM public.orders o
    JOIN st s ON s.id = o.store_id
    LEFT JOIN LATERAL (SELECT sum(oi.subtotal) AS items FROM public.order_items oi WHERE oi.order_id = o.id) i ON true
   WHERE o.payment_status = 'paid' AND o.created_at >= now() - interval '90 days'
     AND o.total_amount <> coalesce(i.items, 0) + coalesce(o.shipping_cost, 0) - coalesce(o.discount_amount, 0);
$$;

-- Hanya koneksi server (postgres) yang memanggil fungsi gov_*.
REVOKE ALL ON FUNCTION app_private.gov_memberships() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_scope(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_is_cod(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_ecosystem_summary(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_order_trend(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_community_comparison(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_top_stores(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_top_products(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_ticket_stats(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_payment_reconciliation(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_store_metrics(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.gov_anomalies(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.audit_log_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.guard_agent_proposals() FROM PUBLIC, anon, authenticated;
