import { jsPDF } from 'jspdf';
import { GovernanceReport, reportCsv, reportDateText, reportSections, reportTitle } from './governanceReport';

const fileStem = (r: GovernanceReport) => `laporan-tata-kelola-${r.days}h-${r.generatedAt.slice(0, 10)}`;

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Unduh laporan sebagai CSV (dibuka langsung oleh Excel). */
export function downloadReportCsv(r: GovernanceReport, isEn: boolean) {
  download(new Blob([reportCsv(r, isEn)], { type: 'text/csv;charset=utf-8' }), `${fileStem(r)}.csv`);
}

/** Unduh laporan sebagai PDF (A4, tabel sederhana per bagian). */
export function downloadReportPdf(r: GovernanceReport, isEn: boolean) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 40;
  let y = M;

  const ensure = (need: number) => {
    if (y + need > H - M) {
      doc.addPage();
      y = M;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(102, 0, 14);
  doc.text(reportTitle(r, isEn), M, y);
  y += 16;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(110, 110, 110);
  doc.text(reportDateText(r, isEn), M, y);
  y += 22;

  for (const sec of reportSections(r, isEn)) {
    ensure(64);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(102, 0, 14);
    doc.text(sec.title, M, y);
    y += 14;

    const cols = Math.max(sec.head?.length || 0, ...sec.rows.map((row) => row.length), 1);
    // Kolom pertama lebih lebar; sisanya dibagi rata.
    const first = cols === 1 ? W - 2 * M : (W - 2 * M) * (cols > 3 ? 0.34 : 0.44);
    const rest = cols === 1 ? 0 : (W - 2 * M - first) / (cols - 1);
    const xAt = (i: number) => M + (i === 0 ? 0 : first + rest * (i - 1));
    const widthAt = (i: number) => (i === 0 ? first : rest) - 6;

    const drawRow = (cells: (string | number)[], bold: boolean) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(bold ? 110 : 30, bold ? 110 : 30, bold ? 110 : 30);
      const wrapped = cells.map((c, i) => doc.splitTextToSize(String(c ?? ''), widthAt(i)) as string[]);
      const lines = Math.max(...wrapped.map((w) => w.length), 1);
      const h = lines * 11 + 4;
      ensure(h);
      wrapped.forEach((w, i) => doc.text(w, xAt(i), y + 9));
      y += h;
      doc.setDrawColor(235, 235, 235);
      doc.line(M, y - 1, W - M, y - 1);
    };

    if (sec.head) drawRow(sec.head, true);
    for (const row of sec.rows) drawRow(row, false);
    y += 12;
  }

  doc.save(`${fileStem(r)}.pdf`);
}
