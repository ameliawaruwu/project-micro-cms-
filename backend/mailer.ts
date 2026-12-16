import nodemailer from 'nodemailer';
import dns from 'dns';

export class MailerNotConfiguredError extends Error {}

/** Domain penerima tidak punya mail server (tidak ada record MX), jadi email pasti terpental. */
export class RecipientUndeliverableError extends Error {}

const MX_TTL_MS = 60 * 60 * 1000;
const mxCache = new Map<string, { ok: boolean; at: number }>();

/**
 * Cek apakah domain penerima bisa menerima email (punya record MX yang valid).
 * Hanya jawaban DNS yang pasti (ENODATA/ENOTFOUND/MX kosong/null MX) yang dianggap tidak bisa;
 * gangguan DNS sementara tidak memblokir pengiriman.
 */
export async function canReceiveMail(address: string): Promise<boolean> {
  const domain = address.split('@').pop()?.trim().toLowerCase() || '';
  if (!domain) return false;
  const cached = mxCache.get(domain);
  if (cached && Date.now() - cached.at < MX_TTL_MS) return cached.ok;
  let ok = true;
  try {
    const records = await dns.promises.resolveMx(domain);
    ok = records.some((r) => r.exchange && r.exchange !== '.');
  } catch (err: any) {
    if (err?.code === 'ENODATA' || err?.code === 'ENOTFOUND') ok = false;
    else return true; // DNS sedang bermasalah: jangan blokir, jangan cache
  }
  mxCache.set(domain, { ok, at: Date.now() });
  return ok;
}

/**
 * Kirim email lewat SMTP (.env: SMTP_EMAIL, SMTP_PASSWORD).
 *
 * Nodemailer v10 melakukan resolusi DNS sendiri (resolve4 + resolve6) lalu memilih alamat secara
 * ACAK, sehingga opsi `family: 4` diabaikan. Di jaringan yang IPv6-nya tidak ter-route keluar, ini
 * menyebabkan "ENETUNREACH". Karena itu IPv4 di-resolve manual dan disambungkan langsung, dengan
 * `servername` asli agar verifikasi sertifikat TLS tetap cocok.
 */
export async function sendMail(
  to: string,
  subject: string,
  html: string,
  options: { replyTo?: string } = {}
): Promise<string> {
  const smtpEmail = process.env.SMTP_EMAIL;
  const smtpPassword = process.env.SMTP_PASSWORD;
  if (!smtpEmail || !smtpPassword) {
    throw new MailerNotConfiguredError('Konfigurasi SMTP server belum tersedia');
  }

  if (!(await canReceiveMail(to))) {
    throw new RecipientUndeliverableError('Domain penerima tidak punya mail server');
  }

  const isGmail = smtpEmail.toLowerCase().includes('@gmail.com');
  const smtpHostname = isGmail ? 'smtp.gmail.com' : 'smtp.ethereal.email';

  const smtpHostIpv4: string = await new Promise((resolve, reject) => {
    dns.resolve4(smtpHostname, (err, addresses) => {
      if (err || !addresses || !addresses.length) {
        return reject(err || new Error(`Gagal resolve alamat IPv4 untuk ${smtpHostname}`));
      }
      resolve(addresses[0]);
    });
  });

  const transporter = nodemailer.createTransport({
    host: smtpHostIpv4,
    port: 587,
    secure: false,
    requireTLS: true,
    tls: { servername: smtpHostname },
    auth: { user: smtpEmail, pass: smtpPassword },
  });

  const info = await transporter.sendMail({
    from: `"LapakQ" <${smtpEmail}>`,
    to,
    subject,
    html,
    ...(options.replyTo ? { replyTo: options.replyTo } : {}),
  });
  return info.messageId;
}
