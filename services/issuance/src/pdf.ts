// A plain one-page certificate with a QR code to the public verify page.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { CertificateStatus } from '@diva/contracts';

export type PdfInput = {
  certificateNumber: string;
  holderName: string;
  courseName: string;
  issuedAt: Date;
  status: CertificateStatus;
  replacedBy?: string | null;
  verifyUrl: string;
};

export async function renderCertificatePdf(input: PdfInput): Promise<Buffer> {
  const qr = await QRCode.toBuffer(input.verifyUrl, { margin: 1, width: 360 });
  const doc = new PDFDocument({ size: 'A4', margin: 56 });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const centre = { align: 'center' as const };
  if (input.status !== 'VALID') {
    const note =
      input.status === 'REPLACED'
        ? `REPLACED - NOT VALID${input.replacedBy ? ` (see ${input.replacedBy})` : ''}`
        : 'CANCELLED - NOT VALID';
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#b00020').text(note, centre).moveDown();
  }
  doc.fillColor('#000000').font('Helvetica-Bold').fontSize(28).text('Certificate', centre).moveDown(2);
  doc.font('Helvetica').fontSize(14).text('This certifies that', centre).moveDown();
  // The built-in PDF fonts cover Latin text only; names in other scripts need an embedded font (not bundled).
  doc.font('Helvetica-Bold').fontSize(22).text(input.holderName, centre).moveDown();
  doc.font('Helvetica').fontSize(14).text('has completed', centre).moveDown();
  doc.font('Helvetica-Bold').fontSize(18).text(input.courseName, centre).moveDown(2);
  doc.font('Helvetica').fontSize(12).text(`Certificate number: ${input.certificateNumber}`, centre);
  doc.text(`Issued: ${input.issuedAt.toISOString().slice(0, 10)}`, centre).moveDown(2);
  const size = 160;
  doc.image(qr, (doc.page.width - size) / 2, doc.y, { width: size });
  doc.y += size + 12;
  doc.fontSize(10).text(`Check the current status: ${input.verifyUrl}`, doc.page.margins.left, doc.y, centre);
  doc.end();
  return done;
}
