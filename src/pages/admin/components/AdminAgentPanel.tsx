import React, { useEffect, useRef, useState } from 'react';
import { Bot, Send, Loader2, Database, ClipboardCheck, User as UserIcon, Trash2, ShieldCheck, X, Mail, Bell, MessageSquareReply, Check, FileText, FileSpreadsheet, Download } from 'lucide-react';
import { governanceService, governanceErrorText, AgentMessage, AgentDirectAction } from '../../../services/governanceService';
import { AdminTab } from '../types';
import { PROPOSAL_LABELS, toolLabel } from '../governanceText';
import { downloadReportCsv, downloadReportPdf } from '../../../utils/governanceReportExport';

interface Props {
  isEn: boolean;
  language: 'id' | 'en';
  isSubAdmin: boolean;
  onNavigate: (tab: AdminTab) => void;
  onClose: () => void;
}

const STORAGE_KEY = 'lapakq_gov_agent_chat';

/** Merender teks jawaban: paragraf, poin "- ", dan **tebal**. */
const RichText: React.FC<{ text: string }> = ({ text }) => {
  const inline = (s: string) =>
    s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? (
        <strong key={i}>{part.slice(2, -2)}</strong>
      ) : part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
        <code key={i} className="px-1 rounded bg-gray-100 text-[11px]">{part.slice(1, -1)}</code>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      )
    );
  return (
    <div className="space-y-1">
      {text.split('\n').map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="h-1" />;
        if (/^[-*•]\s+/.test(t)) return <p key={i} className="pl-3 relative before:content-['•'] before:absolute before:left-0">{inline(t.replace(/^[-*•]\s+/, ''))}</p>;
        if (/^#{1,4}\s+/.test(t)) return <p key={i} className="font-semibold">{inline(t.replace(/^#{1,4}\s+/, ''))}</p>;
        return <p key={i}>{inline(t)}</p>;
      })}
    </div>
  );
};

const CHANNEL_LABELS: Record<string, [string, string]> = {
  in_app: ['Notifikasi in-app', 'In-app notification'],
  email: ['Email', 'Email'],
  both: ['Notifikasi in-app + email', 'In-app notification + email'],
};

/** Kartu draf tindakan ringan: dijalankan hanya setelah super admin menekan "Jalankan". */
const DirectActionCard: React.FC<{ action: AgentDirectAction; isEn: boolean; onState: (state: AgentDirectAction['state']) => void }> = ({ action, isEn, onState }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const p = action.preview;
  const isTicket = p.kind === 'reply_ticket';
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      await governanceService.confirmAction(action.token);
      onState('done');
    } catch (err) {
      setError(governanceErrorText(err, isEn));
      if ((err as any)?.code === 'action_expired') onState('failed');
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    onState('cancelled');
    governanceService.cancelAction(action.token).catch(() => {});
  };
  const Icon = isTicket ? MessageSquareReply : p.channel === 'in_app' ? Bell : Mail;
  return (
    <div className="mt-2 text-[11px] bg-white border border-[#66000E]/20 rounded-lg p-2.5 space-y-1.5">
      <p className="font-semibold text-gray-900 flex items-center gap-1.5">
        <Icon className="w-3.5 h-3.5 text-[#66000E]" />
        {isTicket
          ? isEn
            ? `Reply to ticket ${p.ticketNumber || ''}`
            : `Balasan tiket ${p.ticketNumber || ''}`
          : isEn
          ? `Message to ${p.storeName || 'store'}`
          : `Pesan ke ${p.storeName || 'toko'}`}
      </p>
      {!isTicket && p.channel && (
        <p className="text-gray-500">
          {isEn ? 'Channel' : 'Kanal'}: {isEn ? CHANNEL_LABELS[p.channel][1] : CHANNEL_LABELS[p.channel][0]}
        </p>
      )}
      {p.subject && (
        <p>
          <span className="text-gray-500">{isEn ? 'Subject' : 'Subjek'}:</span> {p.subject}
        </p>
      )}
      <p className="whitespace-pre-wrap bg-gray-50 border border-gray-100 rounded p-2 text-gray-800 max-h-48 overflow-y-auto">{p.message}</p>
      {action.state === 'done' ? (
        <p className="text-green-700 font-semibold flex items-center gap-1">
          <Check className="w-3.5 h-3.5" />
          {isEn ? 'Done · recorded in the audit log' : 'Selesai · tercatat di Log Audit'}
        </p>
      ) : action.state === 'cancelled' ? (
        <p className="text-gray-500">{isEn ? 'Cancelled' : 'Dibatalkan'}</p>
      ) : action.state === 'failed' ? (
        <p className="text-red-600">{error || (isEn ? 'Draft expired.' : 'Draf kedaluwarsa.')}</p>
      ) : (
        <>
          {error && <p className="text-red-600">{error}</p>}
          <div className="flex gap-1.5 justify-end">
            <button onClick={cancel} disabled={busy} className="px-2.5 py-1 rounded-md border border-gray-200 text-gray-600 hover:bg-gray-50 cursor-pointer disabled:opacity-50">
              {isEn ? 'Cancel' : 'Batal'}
            </button>
            <button onClick={run} disabled={busy} className="px-2.5 py-1 rounded-md bg-[#66000E] text-white font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50">
              {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
              {isTicket ? (isEn ? 'Send reply' : 'Kirim balasan') : isEn ? 'Send' : 'Kirim'}
            </button>
          </div>
        </>
      )}
    </div>
  );
};

/** Kartu laporan: unduh PDF / Excel (CSV) atau kirim ke email super admin. */
const ReportCard: React.FC<{ days: number; isEn: boolean; language: 'id' | 'en' }> = ({ days, isEn, language }) => {
  const [busy, setBusy] = useState<'' | 'pdf' | 'csv' | 'email'>('');
  const [msg, setMsg] = useState('');
  const run = async (kind: 'pdf' | 'csv' | 'email') => {
    setBusy(kind);
    setMsg('');
    try {
      if (kind === 'email') {
        await governanceService.emailReport(days, language);
        setMsg(isEn ? 'Report sent to your email.' : 'Laporan dikirim ke email Anda.');
      } else {
        const report = await governanceService.getReport(days);
        if (kind === 'pdf') downloadReportPdf(report, isEn);
        else downloadReportCsv(report, isEn);
      }
    } catch (err) {
      setMsg(governanceErrorText(err, isEn));
    } finally {
      setBusy('');
    }
  };
  const btn = 'px-2 py-1 rounded-md border border-gray-200 hover:bg-gray-50 flex items-center gap-1 cursor-pointer disabled:opacity-50';
  return (
    <div className="mt-2 text-[11px] bg-white border border-gray-200 rounded-lg p-2.5 space-y-1.5">
      <p className="font-semibold text-gray-900 flex items-center gap-1.5">
        <FileText className="w-3.5 h-3.5 text-[#66000E]" />
        {isEn ? `Governance report · last ${days} days` : `Laporan tata kelola · ${days} hari terakhir`}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button onClick={() => run('pdf')} disabled={!!busy} className={btn}>
          {busy === 'pdf' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
          PDF
        </button>
        <button onClick={() => run('csv')} disabled={!!busy} className={btn}>
          {busy === 'csv' ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSpreadsheet className="w-3 h-3" />}
          Excel (CSV)
        </button>
        <button onClick={() => run('email')} disabled={!!busy} className={btn}>
          {busy === 'email' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Mail className="w-3 h-3" />}
          {isEn ? 'Email me' : 'Kirim ke email saya'}
        </button>
      </div>
      {msg && <p className="text-gray-600">{msg}</p>}
    </div>
  );
};

/** Asisten AI Pengelola sebagai panel kanan (bisa dibuka/ditutup dari header admin). */
export const AdminAgentPanel: React.FC<Props> = ({ isEn, language, isSubAdmin, onNavigate, onClose }) => {
  const [messages, setMessages] = useState<AgentMessage[]>(() => {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(-30) : [];
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
    } catch {}
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const suggestions = isSubAdmin
    ? isEn
      ? ['How is my community doing this month?', 'Which member stores need attention?', 'Show expired payments by store this month.']
      : ['Bagaimana kondisi komunitas saya bulan ini?', 'Toko binaan mana yang perlu perhatian?', 'Tampilkan pembayaran kedaluwarsa per toko bulan ini.']
    : isEn
    ? [
        'Summarise the ecosystem and its anomalies.',
        'What is waiting in the approval queue and what is overdue?',
        'Draft a reminder email to stores with many expired payments.',
        'Make this week’s report.',
      ]
    : [
        'Ringkas kondisi ekosistem beserta anomalinya.',
        'Apa saja yang menunggu di antrean persetujuan dan mana yang terlambat?',
        'Buat draf email pengingat ke toko yang banyak pembayaran kedaluwarsa.',
        'Buatkan laporan minggu ini.',
      ];

  const setActionState = (msgIndex: number, token: string, state: AgentDirectAction['state']) =>
    setMessages((all) =>
      all.map((m, i) => (i === msgIndex && m.actions ? { ...m, actions: m.actions.map((a) => (a.token === token ? { ...a, state } : a)) } : m))
    );

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    const next: AgentMessage[] = [...messages, { role: 'user', text: q.slice(0, 2000) }];
    setMessages(next);
    setInput('');
    setBusy(true);
    try {
      const res = await governanceService.chat(next, language);
      setMessages((m) => [
        ...m,
        { role: 'assistant', text: res.reply, toolCalls: res.toolCalls, proposals: res.proposals, actions: res.actions || [], reports: res.reports || [] },
      ]);
    } catch (err) {
      setMessages((m) => [...m, { role: 'assistant', text: `⚠️ ${governanceErrorText(err, isEn)}` }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 font-poppins">
      <div className="shrink-0 px-4 py-3 border-b border-gray-200 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#1F1F1F] flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#66000E]" />
            <span>{isEn ? 'AI Governance Assistant' : 'Asisten AI Pengelola'}</span>
          </h2>
          <p className="text-[10px] text-gray-500 mt-0.5 flex items-start gap-1 leading-snug">
            <ShieldCheck className="w-3 h-3 shrink-0 mt-px" />
            {isSubAdmin
              ? isEn
                ? 'Reads role-filtered data and can only propose actions; you approve them in the Approval Queue.'
                : 'Membaca data sesuai peran dan hanya bisa mengusulkan tindakan; Anda yang menyetujui di Antrean Persetujuan.'
              : isEn
              ? 'Drafts messages & ticket replies (you click Send), builds reports, and proposes heavy actions for the Approval Queue.'
              : 'Menyiapkan draf pesan & balasan tiket (Anda yang menekan Kirim), membuat laporan, dan mengusulkan tindakan berat ke Antrean Persetujuan.'}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {messages.length > 0 && (
            <button
              onClick={() => setMessages([])}
              className="p-1.5 rounded-lg text-gray-500 hover:text-[#66000E] hover:bg-gray-50 cursor-pointer"
              aria-label={isEn ? 'Clear chat' : 'Hapus percakapan'}
              title={isEn ? 'Clear chat' : 'Hapus percakapan'}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-500 hover:text-[#66000E] hover:bg-gray-50 cursor-pointer"
            aria-label={isEn ? 'Close AI Assistant' : 'Tutup Asisten AI'}
            title={isEn ? 'Close AI Assistant' : 'Tutup Asisten AI'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 p-4 space-y-4 overflow-y-auto">
          {messages.length === 0 && (
            <div className="text-center py-8 space-y-3">
              <Bot className="w-8 h-8 text-[#66000E] mx-auto" />
              <p className="text-sm text-gray-600">{isEn ? 'Ask about the ecosystem. Try:' : 'Tanyakan kondisi ekosistem. Coba:'}</p>
              <div className="flex flex-col items-stretch gap-2">
                {suggestions.map((s) => (
                  <button key={s} onClick={() => send(s)} className="text-xs px-3 py-1.5 rounded-xl border border-gray-200 hover:bg-gray-50 text-gray-700 cursor-pointer text-left">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`flex gap-2.5 ${m.role === 'user' ? 'justify-end' : ''}`}>
              {m.role === 'assistant' && (
                <div className="w-7 h-7 rounded-full bg-[#66000E] text-white flex items-center justify-center shrink-0">
                  <Bot className="w-4 h-4" />
                </div>
              )}
              <div
                className={`max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                  m.role === 'user' ? 'bg-[#66000E] text-white' : 'bg-gray-50 border border-gray-100 text-gray-800'
                }`}
              >
                {m.role === 'user' ? <p className="whitespace-pre-wrap">{m.text}</p> : <RichText text={m.text} />}
                {m.toolCalls && m.toolCalls.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-gray-200 flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-gray-500 flex items-center gap-1">
                      <Database className="w-3 h-3" />
                      {isEn ? 'Data sources:' : 'Sumber data:'}
                    </span>
                    {Array.from(new Set(m.toolCalls.map((t) => t.name))).map((n) => (
                      <span key={n} className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-gray-200 text-gray-600" title={n}>
                        {toolLabel(n, isEn)}
                      </span>
                    ))}
                  </div>
                )}
                {m.actions?.map((a) => (
                  <DirectActionCard key={a.token} action={a} isEn={isEn} onState={(st) => setActionState(i, a.token, st)} />
                ))}
                {m.reports?.map((r) => (
                  <ReportCard key={r.days} days={r.days} isEn={isEn} language={language} />
                ))}
                {m.proposals && m.proposals.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {m.proposals.map((p) => (
                      <div key={p.id} className="flex items-center justify-between gap-2 text-[11px] bg-amber-50 border border-amber-200 rounded p-2">
                        <span>
                          <strong>{isEn ? 'Proposal awaiting approval' : 'Usulan menunggu persetujuan'}:</strong>{' '}
                          {isEn ? PROPOSAL_LABELS[p.actionType]?.[1] : PROPOSAL_LABELS[p.actionType]?.[0]}
                          {p.storeName ? ` · ${p.storeName}` : ''}
                        </span>
                        <button onClick={() => onNavigate('approvals')} className="font-semibold text-[#66000E] flex items-center gap-1 shrink-0 cursor-pointer">
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          {isEn ? 'Review' : 'Tinjau'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {m.role === 'user' && (
                <div className="w-7 h-7 rounded-full bg-gray-200 text-gray-600 flex items-center justify-center shrink-0">
                  <UserIcon className="w-4 h-4" />
                </div>
              )}
            </div>
          ))}
          {busy && (
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              {isEn ? 'The agent is querying data…' : 'Agen sedang mengambil data…'}
            </div>
          )}
          <div ref={endRef} />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
          className="shrink-0 border-t border-gray-100 p-3 flex gap-2"
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={2}
            maxLength={2000}
            placeholder={isEn ? 'Ask about trends, anomalies, payments, or a store…' : 'Tanyakan tren, anomali, pembayaran, atau toko tertentu…'}
            className="flex-1 text-xs border border-gray-200 rounded-lg p-2 resize-none focus:outline-none focus:ring-2 focus:ring-[#66000E]/20"
            aria-label={isEn ? 'Question for the assistant' : 'Pertanyaan untuk asisten'}
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="px-3 bg-[#66000E] text-white rounded-lg disabled:opacity-50 flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {isEn ? 'Send' : 'Kirim'}
          </button>
        </form>
      </div>
    </div>
  );
};
