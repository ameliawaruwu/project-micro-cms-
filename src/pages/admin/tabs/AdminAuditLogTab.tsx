import React, { useCallback, useEffect, useState } from 'react';
import { History, RefreshCw, Loader2, Lock, ChevronLeft, ChevronRight } from 'lucide-react';
import { governanceService, governanceErrorText, AuditEntry, AuditFilter } from '../../../services/governanceService';
import { ACTION_GROUPS, actionLabel, auditChanges, roleLabel, sourceLabel } from '../governanceText';

interface Props {
  isEn: boolean;
  isSubAdmin: boolean;
  communityName?: string;
}

const SOURCE_STYLES: Record<string, string> = {
  panel: 'bg-slate-50 text-slate-700 border-slate-200',
  queue: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  agent: 'bg-amber-50 text-amber-700 border-amber-200',
  system: 'bg-gray-50 text-gray-500 border-gray-200',
};

export const AdminAuditLogTab: React.FC<Props> = ({ isEn, isSubAdmin, communityName }) => {
  const [filter, setFilter] = useState<AuditFilter>({ page: 1 });
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await governanceService.getAudit(filter);
      setEntries(res.entries);
      setTotal(res.total);
      setPageSize(res.pageSize);
    } catch (err) {
      setError(governanceErrorText(err, isEn));
    } finally {
      setLoading(false);
    }
  }, [filter, isEn]);

  useEffect(() => {
    load();
  }, [load]);

  const set = (patch: Partial<AuditFilter>) => setFilter((f) => ({ ...f, ...patch, page: patch.page ?? 1 }));
  const page = filter.page || 1;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const fmtDate = (iso: string) =>
    new Date(iso).toLocaleString(isEn ? 'en-US' : 'id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const selectCls = 'text-xs border border-gray-200 rounded-lg px-2 py-1.5 bg-white';

  return (
    <div className="space-y-4">
      <div className="pb-3 border-b border-[#E5E0DD] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-semibold text-[#1F1F1F] tracking-tight flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#66000E]" />
            <span>{isEn ? 'Audit Log' : 'Log Audit'}</span>
          </h1>
          <p className="text-xs text-gray-500 mt-0.5 flex items-center gap-1">
            <Lock className="w-3 h-3" />
            {isSubAdmin
              ? isEn
                ? `Decisions affecting ${communityName || 'your community'}. Entries cannot be edited or deleted.`
                : `Keputusan yang menyangkut ${communityName || 'komunitas Anda'}. Catatan tidak bisa diubah atau dihapus.`
              : isEn
              ? 'Every governance decision across the platform: who, role, what, before/after, reason. Entries cannot be edited or deleted.'
              : 'Setiap keputusan pengelola di seluruh platform: siapa, peran, apa, sebelum/sesudah, alasan. Catatan tidak bisa diubah atau dihapus.'}
          </p>
        </div>
        <button onClick={load} className="px-3 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {isEn ? 'Refresh' : 'Muat ulang'}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2 bg-white border border-gray-200 rounded-lg p-3">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold text-gray-500 uppercase">{isEn ? 'Activity' : 'Aktivitas'}</span>
          <select className={selectCls} value={filter.action || ''} onChange={(e) => set({ action: e.target.value })}>
            <option value="">{isEn ? 'All activities' : 'Semua aktivitas'}</option>
            {ACTION_GROUPS.map((g) => (
              <option key={g.value} value={g.value}>
                {isEn ? g.label[1] : g.label[0]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold text-gray-500 uppercase">{isEn ? 'Source' : 'Sumber'}</span>
          <select className={selectCls} value={filter.source || ''} onChange={(e) => set({ source: e.target.value })}>
            <option value="">{isEn ? 'All sources' : 'Semua sumber'}</option>
            {['panel', 'queue', 'agent', 'system'].map((s) => (
              <option key={s} value={s}>
                {sourceLabel(s, isEn)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold text-gray-500 uppercase">{isEn ? 'Actor role' : 'Peran pelaku'}</span>
          <select className={selectCls} value={filter.actorRole || ''} onChange={(e) => set({ actorRole: e.target.value })}>
            <option value="">{isEn ? 'All roles' : 'Semua peran'}</option>
            {['admin', 'sub_admin_umum', 'community_admin', 'merchant', 'system'].map((r) => (
              <option key={r} value={r}>
                {roleLabel(r, isEn)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold text-gray-500 uppercase">{isEn ? 'From' : 'Dari'}</span>
          <input type="date" className={selectCls} value={filter.from || ''} onChange={(e) => set({ from: e.target.value })} aria-label={isEn ? 'From date' : 'Dari tanggal'} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold text-gray-500 uppercase">{isEn ? 'To' : 'Sampai'}</span>
          <input type="date" className={selectCls} value={filter.to || ''} onChange={(e) => set({ to: e.target.value })} aria-label={isEn ? 'To date' : 'Sampai tanggal'} />
        </label>
        {(filter.action || filter.source || filter.actorRole || filter.from || filter.to) && (
          <button onClick={() => setFilter({ page: 1 })} className="text-xs font-semibold text-[#66000E] px-2 py-1.5 cursor-pointer">
            {isEn ? 'Reset filters' : 'Atur ulang filter'}
          </button>
        )}
        <span className="ml-auto text-[11px] text-gray-500">{isEn ? `${total} entries` : `${total} catatan`}</span>
      </div>

      {error && <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg p-3">{error}</div>}

      <div className="bg-white rounded-lg border border-gray-200 shadow-xs overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-gray-50 text-gray-500 text-[10px] uppercase">
            <tr>
              <th className="text-left font-semibold px-3 py-2 whitespace-nowrap">{isEn ? 'Time' : 'Waktu'}</th>
              <th className="text-left font-semibold px-3 py-2">{isEn ? 'Actor' : 'Pelaku'}</th>
              <th className="text-left font-semibold px-3 py-2">{isEn ? 'Activity' : 'Aktivitas'}</th>
              <th className="text-left font-semibold px-3 py-2">{isEn ? 'Object' : 'Objek'}</th>
              <th className="text-left font-semibold px-3 py-2">{isEn ? 'Change' : 'Perubahan'}</th>
              <th className="text-left font-semibold px-3 py-2">{isEn ? 'Reason' : 'Alasan'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading && !entries.length ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-gray-500">
                  <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                  {isEn ? 'Loading…' : 'Memuat…'}
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-8 text-center text-gray-500">
                  {isEn ? 'No audit entries match these filters.' : 'Belum ada catatan audit yang cocok dengan filter.'}
                </td>
              </tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id} className="align-top hover:bg-gray-50/60">
                  <td className="px-3 py-2 whitespace-nowrap text-gray-600">{fmtDate(e.occurredAt)}</td>
                  <td className="px-3 py-2">
                    <p className="font-semibold text-gray-900">{e.actorName || (e.actorId ? e.actorId : sourceLabel('system', isEn))}</p>
                    <p className="text-[10px] text-gray-500">{roleLabel(e.actorRole, isEn)}</p>
                    <span className={`inline-block mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border ${SOURCE_STYLES[e.source] || SOURCE_STYLES.system}`}>
                      {sourceLabel(e.source, isEn)}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-medium text-gray-900">{actionLabel(e.action, isEn)}</td>
                  <td className="px-3 py-2 text-gray-700">
                    <p>{e.storeName || e.entityId || '—'}</p>
                    <p className="text-[10px] text-gray-400 font-mono">{e.entityId}</p>
                    {e.communityName && <p className="text-[10px] text-gray-500">{e.communityName}</p>}
                  </td>
                  <td className="px-3 py-2 text-gray-600">
                    {auditChanges(e, isEn).map((line, idx) => (
                      <p key={idx} className="whitespace-nowrap">
                        {line}
                      </p>
                    ))}
                  </td>
                  <td className="px-3 py-2 text-gray-700 max-w-[260px]">{e.reason || <span className="text-gray-400">—</span>}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-end gap-2 text-xs">
        <button
          disabled={page <= 1}
          onClick={() => set({ page: page - 1 })}
          className="p-1.5 rounded border border-gray-200 bg-white disabled:opacity-40 cursor-pointer"
          aria-label={isEn ? 'Previous page' : 'Halaman sebelumnya'}
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
        <span className="text-gray-600">{isEn ? `Page ${page} of ${pages}` : `Halaman ${page} dari ${pages}`}</span>
        <button
          disabled={page >= pages}
          onClick={() => set({ page: page + 1 })}
          className="p-1.5 rounded border border-gray-200 bg-white disabled:opacity-40 cursor-pointer"
          aria-label={isEn ? 'Next page' : 'Halaman berikutnya'}
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
