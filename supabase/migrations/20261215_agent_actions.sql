-- =============================================================================
-- Agen AI pengelola: jenis usulan baru "queue_decision".
--
-- Usulan ini berisi keputusan atas item Antrean Persetujuan yang disiapkan agen
-- (setujui/tolak permintaan domain, setujui/tolak permintaan gabung komunitas,
-- tolak pencairan dana, selesaikan tiket dengan tanggapan). Keputusan baru
-- dijalankan server setelah super admin menyetujui usulannya; logika eksekusinya
-- sama dengan tombol di Antrean Persetujuan (backend/governanceController.ts).
--
-- Tindakan ringan (pesan/email ke merchant, balas tiket, laporan) tidak memakai
-- tabel ini: dijalankan setelah konfirmasi satu klik di panel agen dan dicatat di
-- admin_audit_log dengan source = 'agent'.
-- =============================================================================

ALTER TABLE public.admin_agent_proposals
  DROP CONSTRAINT IF EXISTS admin_agent_proposals_action_type_check;

ALTER TABLE public.admin_agent_proposals
  ADD CONSTRAINT admin_agent_proposals_action_type_check
  CHECK (action_type IN ('suspend_store', 'reactivate_store', 'escalate_ticket', 'notify_merchant', 'queue_decision'));
