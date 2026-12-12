import React, { useEffect, useState } from 'react';
import { AlertTriangle, ShieldCheck, Loader2, ChevronRight } from 'lucide-react';
import { governanceService, governanceErrorText, Anomaly } from '../../../services/governanceService';
import { anomalyDetail, anomalyTitle, SEVERITY_LABELS, SEVERITY_STYLES } from '../governanceText';

interface Props {
  isEn: boolean;
  /** Tampilkan ringkas (mis. di Dashboard) dengan batas jumlah baris. */
  limit?: number;
  onOpenAll?: () => void;
}

/** Panel peringatan dari deteksi anomali berbasis aturan (app_private.gov_anomalies). */
export const GovernanceAnomalyPanel: React.FC<Props> = ({ isEn, limit, onOpenAll }) => {
  const [items, setItems] = useState<Anomaly[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [severity, setSeverity] = useState<'all' | 'high' | 'medium' | 'low'>('all');

  useEffect(() => {
    let alive = true;
    governanceService
      .getAnomalies()
      .then((r) => alive && setItems(r.anomalies))
      .catch((err) => alive && setError(governanceErrorText(err, isEn)));
    return () => {
      alive = false;
    };
  }, [isEn]);

  const filtered = (items || []).filter((a) => severity === 'all' || a.severity === severity);
  const shown = limit ? filtered.slice(0, limit) : filtered;
  const count = (s: string) => (items || []).filter((a) => a.severity === s).length;

  return (
    <div className="bg-white rounded-lg border border-gray-200 shadow-xs">
      <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            {isEn ? 'Early warnings (anomaly detection)' : 'Peringatan dini (deteksi anomali)'}
          </h2>
          <p className="text-[11px] text-gray-500">
            {isEn ? 'Rule-based checks computed on the server from live data.' : 'Pemeriksaan berbasis aturan yang dihitung server dari data terkini.'}
          </p>
        </div>
        {!limit && items && (
          <div className="flex gap-1">
            {(['all', 'high', 'medium', 'low'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setSeverity(s)}
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border cursor-pointer ${
                  severity === s ? 'bg-[#66000E] text-white border-[#66000E]' : 'bg-white text-gray-600 border-gray-200'
                }`}
              >
                {s === 'all' ? (isEn ? 'All' : 'Semua') : isEn ? SEVERITY_LABELS[s][1] : SEVERITY_LABELS[s][0]} ({s === 'all' ? items.length : count(s)})
              </button>
            ))}
          </div>
        )}
        {limit && onOpenAll && (
          <button onClick={onOpenAll} className="text-xs font-semibold text-[#66000E] flex items-center gap-0.5 cursor-pointer">
            {isEn ? 'View all' : 'Lihat semua'} <ChevronRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {error ? (
        <p className="p-4 text-xs text-rose-700">{error}</p>
      ) : items === null ? (
        <p className="p-4 text-xs text-gray-500 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {isEn ? 'Checking…' : 'Memeriksa…'}
        </p>
      ) : shown.length === 0 ? (
        <p className="p-4 text-xs text-emerald-700 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" />
          {isEn ? 'No anomalies detected.' : 'Tidak ada anomali terdeteksi.'}
        </p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {shown.map((a, idx) => (
            <li key={`${a.code}-${a.storeId}-${a.refId}-${idx}`} className="px-4 py-2.5 flex items-start gap-3">
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0 mt-0.5 ${SEVERITY_STYLES[a.severity]}`}>
                {isEn ? SEVERITY_LABELS[a.severity][1] : SEVERITY_LABELS[a.severity][0]}
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-gray-900">
                  {anomalyTitle(a.code, isEn)}
                  {a.storeName ? <span className="font-normal text-gray-500"> · {a.storeName}</span> : null}
                </p>
                <p className="text-[11px] text-gray-600">{anomalyDetail(a, isEn)}</p>
              </div>
            </li>
          ))}
          {limit && filtered.length > limit && (
            <li className="px-4 py-2 text-[11px] text-gray-500">
              {isEn ? `+${filtered.length - limit} more` : `+${filtered.length - limit} lainnya`}
            </li>
          )}
        </ul>
      )}
    </div>
  );
};
