-- =============================================================================
-- PENCAIRAN SALDO MERCHANT (MANUAL OLEH SUPER ADMIN + BUKTI TRANSFER)
-- =============================================================================
-- Pembayaran pembeli kini lewat Kroomoney; saldo toko bertambah otomatis lewat
-- app_private.mark_order_paid. Merchant mengajukan pencairan, super admin
-- mentransfer manual ke rekening merchant lalu mengunggah bukti transfer.
--
-- Perubahan:
--   1. Kolom baru withdrawals: fee_amount, net_amount, proof_url, admin_note, processed_by.
--   2. request_withdrawal: memotong biaya transfer (platform_settings.payout_bank_fee),
--      validasi format rekening, dan hanya boleh satu pengajuan pending per toko.
--      Hak EXECUTE dikembalikan ke anon/authenticated (dicabut di 20261111).
--   3. admin_process_withdrawal(id, approve, proof_url, note): menyetujui WAJIB
--      menyertakan URL bukti transfer (https); menolak WAJIB menyertakan alasan.
--      Penolakan mengembalikan saldo penuh (amount) ke toko.
--
-- Semua nilai uang ditentukan database, bukan browser.
-- =============================================================================

ALTER TABLE public.withdrawals
  ADD COLUMN IF NOT EXISTS fee_amount   bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_amount   bigint,
  ADD COLUMN IF NOT EXISTS proof_url    text,
  ADD COLUMN IF NOT EXISTS admin_note   text,
  ADD COLUMN IF NOT EXISTS processed_by varchar(64);

UPDATE public.withdrawals SET net_amount = amount WHERE net_amount IS NULL;

-- -----------------------------------------------------------------------------
-- 2. Pengajuan pencairan oleh merchant
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_withdrawal(
  p_store_id text, p_amount bigint, p_bank_name text, p_account_number text, p_account_holder text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store public.stores;
  v_min bigint;
  v_fee bigint;
  v_bank text := btrim(coalesce(p_bank_name, ''));
  v_acc text := regexp_replace(coalesce(p_account_number, ''), '[\s-]', '', 'g');
  v_holder text := btrim(coalesce(p_account_holder, ''));
  v_wd_id text;
  v_tx_id text;
BEGIN
  IF app_private.session_user_id() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'SESSION', 'message', 'Sesi berakhir. Silakan masuk ulang.');
  END IF;
  IF p_store_id IS NULL OR NOT app_private.owns_store(p_store_id) THEN
    RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Toko ini bukan milik akun Anda.');
  END IF;
  IF v_bank = '' OR v_acc = '' OR v_holder = '' THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACCOUNT_REQUIRED', 'message', 'Data rekening wajib diisi lengkap.');
  END IF;
  IF length(v_bank) > 60 OR length(v_holder) > 100 OR v_acc !~ '^[0-9]{5,30}$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACCOUNT_INVALID',
      'message', 'Format rekening tidak valid (nomor rekening 5-30 digit angka).');
  END IF;

  SELECT coalesce(nullif(payout_min_amount, 0), 50000), greatest(coalesce(payout_bank_fee, 0), 0)
    INTO v_min, v_fee
    FROM public.platform_settings ORDER BY id LIMIT 1;
  v_min := coalesce(v_min, 50000);
  v_fee := coalesce(v_fee, 0);

  IF p_amount IS NULL OR p_amount < v_min THEN
    RETURN jsonb_build_object('success', false, 'code', 'BELOW_MIN', 'min_amount', v_min,
      'message', 'Minimal penarikan dana adalah Rp ' || to_char(v_min, 'FM999G999G999'));
  END IF;
  IF p_amount <= v_fee THEN
    RETURN jsonb_build_object('success', false, 'code', 'BELOW_FEE', 'fee_amount', v_fee,
      'message', 'Nominal penarikan harus lebih besar dari biaya transfer.');
  END IF;

  -- Satu pengajuan aktif per toko, supaya admin tidak mentransfer dua kali.
  IF EXISTS (SELECT 1 FROM public.withdrawals WHERE store_id = p_store_id AND status = 'pending') THEN
    RETURN jsonb_build_object('success', false, 'code', 'PENDING_EXISTS',
      'message', 'Masih ada pengajuan pencairan yang sedang diproses.');
  END IF;

  -- Kurangi saldo secara atomik: gagal bila saldo tidak cukup (aman dari klik ganda).
  UPDATE public.stores SET balance = balance - p_amount, updated_at = now()
   WHERE id = p_store_id AND balance >= p_amount
  RETURNING * INTO v_store;
  IF v_store.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'INSUFFICIENT', 'message', 'Saldo aktif tidak mencukupi untuk nominal penarikan ini');
  END IF;

  v_wd_id := public.get_next_id('withdrawals');
  INSERT INTO public.withdrawals (id, store_id, store_name, store_logo, amount, fee_amount, net_amount,
                                  bank_name, account_number, account_holder, status, requested_at)
  VALUES (v_wd_id, v_store.id, v_store.name, v_store.logo_url, p_amount, v_fee, p_amount - v_fee,
          v_bank, v_acc, v_holder, 'pending', now());

  v_tx_id := public.get_next_id('wallet_transactions');
  INSERT INTO public.wallet_transactions (id, store_id, type, title, amount, reference_id, status, created_at)
  VALUES (v_tx_id, v_store.id, 'withdrawal',
          'Penarikan Dana ke ' || v_bank || ' (' || v_acc || ')',
          p_amount, v_wd_id, 'pending', now());

  RETURN jsonb_build_object('success', true, 'withdrawal_id', v_wd_id, 'transaction_id', v_tx_id,
                            'balance', v_store.balance, 'fee_amount', v_fee, 'net_amount', p_amount - v_fee);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.request_withdrawal(text, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_withdrawal(text, bigint, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Pemrosesan oleh super admin (dengan bukti transfer)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.admin_process_withdrawal(text, boolean);

CREATE OR REPLACE FUNCTION public.admin_process_withdrawal(
  p_withdrawal_id text, p_approve boolean, p_proof_url text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_wd public.withdrawals;
  v_proof text := nullif(btrim(coalesce(p_proof_url, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF NOT app_private.is_platform_admin() THEN
    RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Hanya super admin yang dapat memproses penarikan.');
  END IF;
  IF p_withdrawal_id IS NULL OR p_approve IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID', 'message', 'Data tidak lengkap.');
  END IF;
  IF v_note IS NOT NULL AND length(v_note) > 500 THEN
    RETURN jsonb_build_object('success', false, 'code', 'NOTE_TOO_LONG', 'message', 'Catatan maksimal 500 karakter.');
  END IF;
  IF p_approve THEN
    IF v_proof IS NULL OR v_proof !~ '^https://[^\s"''<>]+$' OR length(v_proof) > 500 THEN
      RETURN jsonb_build_object('success', false, 'code', 'PROOF_REQUIRED', 'message', 'Unggah bukti transfer sebelum menyetujui.');
    END IF;
  ELSIF v_note IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'NOTE_REQUIRED', 'message', 'Tulis alasan penolakan.');
  END IF;

  -- Hanya penarikan berstatus pending yang bisa diproses (aman dari proses ganda).
  UPDATE public.withdrawals
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         processed_at = now(),
         processed_by = app_private.session_user_id(),
         proof_url = CASE WHEN p_approve THEN v_proof ELSE NULL END,
         admin_note = v_note
   WHERE id = p_withdrawal_id AND status = 'pending'
  RETURNING * INTO v_wd;
  IF v_wd.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'NOT_PENDING', 'message', 'Penarikan tidak ditemukan atau sudah diproses.');
  END IF;

  UPDATE public.wallet_transactions
     SET status = CASE WHEN p_approve THEN 'completed' ELSE 'rejected' END
   WHERE reference_id = v_wd.id AND type = 'withdrawal';
  IF NOT p_approve THEN
    UPDATE public.stores SET balance = balance + v_wd.amount, updated_at = now() WHERE id = v_wd.store_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'status', v_wd.status);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.admin_process_withdrawal(text, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_process_withdrawal(text, boolean, text, text) TO anon, authenticated;
