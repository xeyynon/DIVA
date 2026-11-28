// The certificate as a one-page landscape A4 PDF with a QR code to the public verify page.
// Every block has a fixed place and a fixed box, so no name or course title can push onto a second page.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { CertificateStatus } from '@diva/contracts';

export type PdfInput = {
  certificateNumber: string;
  holderName: string;
  courseName: string;
  issuerName: string;
  issuedAt: Date;
  status: CertificateStatus;
  replacedBy?: string | null;
  verifyUrl: string;
};

const INK = '#14213d';
const GOLD = '#a8874a';
const MUTED = '#5b6475';
const ALERT = '#b00020';
const SIDE = 70; // distance of the content from the left and right page edges

type Doc = InstanceType<typeof PDFDocument>;

// The characters the built-in PDF fonts can draw (Windows-1252). Anything else would come out as wrong letters;
// names in other scripts need an embedded font, which is not bundled.
const DRAWABLE = /^[\x20-\x7e\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;

/** The text as the PDF can print it, or a plain statement that it cannot: never wrong letters. */
export function printable(text: string, what: 'Name' | 'Course' | 'Issuer'): string {
  const clean = text.normalize('NFC').replace(/\s+/g, ' ');
  return DRAWABLE.test(clean) ? clean : `[${what} not printable here: see the online certificate]`;
}

/**
 * Centres `text` in the box. It shrinks to stay on one line down to `oneLineMin`, then wraps and keeps shrinking
 * to `min` until it fits the box height.
 */
function fitted(
  doc: Doc,
  text: string,
  style: { font: string; max: number; oneLineMin: number; min: number; color: string },
  box: { y: number; height: number },
) {
  const width = doc.page.width - SIDE * 2;
  doc.font(style.font).fillColor(style.color);
  let size = style.max;
  while (size > style.oneLineMin && doc.fontSize(size).widthOfString(text) > width) size -= 1;
  while (size > style.min && doc.fontSize(size).heightOfString(text, { width, align: 'center' }) > box.height) size -= 1;
  const height = Math.min(box.height, doc.fontSize(size).heightOfString(text, { width, align: 'center' }));
  doc.text(text, SIDE, box.y + (box.height - height) / 2, { width, height: box.height, align: 'center', ellipsis: true });
}

function line(doc: Doc, text: string, font: string, size: number, color: string, y: number, spacing = 0) {
  doc
    .font(font)
    .fontSize(size)
    .fillColor(color)
    .text(text, SIDE, y, { width: doc.page.width - SIDE * 2, align: 'center', characterSpacing: spacing, lineBreak: false });
}

function rule(doc: Doc, y: number, width: number, color: string, thickness: number) {
  const x = (doc.page.width - width) / 2;
  doc.moveTo(x, y).lineTo(x + width, y).lineWidth(thickness).strokeColor(color).stroke();
}

function field(doc: Doc, label: string, value: string, y: number) {
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), SIDE, y, { characterSpacing: 1, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(value, SIDE, y + 13, { lineBreak: false });
}

export async function renderCertificatePdf(input: PdfInput): Promise<Buffer> {
  const qr = await QRCode.toBuffer(input.verifyUrl, { margin: 1, width: 360 });
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 0,
    info: { Title: `Certificate ${input.certificateNumber}` },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const { width: W, height: H } = doc.page;

  // ruled border: a heavy outer line and a fine inner one
  doc.rect(22, 22, W - 44, H - 44).lineWidth(3).strokeColor(INK).stroke();
  doc.rect(32, 32, W - 64, H - 64).lineWidth(0.75).strokeColor(GOLD).stroke();

  fitted(
    doc,
    printable(input.issuerName, 'Issuer').toUpperCase(),
    { font: 'Helvetica-Bold', max: 13, oneLineMin: 9, min: 8, color: MUTED },
    { y: 74, height: 22 },
  );
  line(doc, 'Certificate of Completion', 'Times-Bold', 36, INK, 106);
  rule(doc, 156, 150, GOLD, 1.5);
  line(doc, 'This certifies that', 'Times-Italic', 15, MUTED, 172);
  fitted(
    doc,
    printable(input.holderName, 'Name'),
    { font: 'Times-Bold', max: 42, oneLineMin: 24, min: 12, color: INK },
    { y: 194, height: 72 },
  );
  rule(doc, 274, 420, GOLD, 0.75);
  line(doc, 'has successfully completed', 'Times-Italic', 15, MUTED, 290);
  fitted(
    doc,
    printable(input.courseName, 'Course'),
    { font: 'Helvetica-Bold', max: 22, oneLineMin: 16, min: 11, color: INK },
    { y: 314, height: 54 },
  );

  field(doc, 'Date of issue', input.issuedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }), 430);
  field(doc, 'Certificate number', input.certificateNumber, 478);

  const qrSize = 108;
  const qrX = W - SIDE - qrSize;
  doc.image(qr, qrX, 392, { width: qrSize });
  doc.link(qrX, 392, qrSize, qrSize, input.verifyUrl);
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(MUTED)
    .text(`Verify at ${input.verifyUrl}`, W - SIDE - 380, 508, { width: 380, height: 36, align: 'right', link: input.verifyUrl });

  // Drawn last, over everything: a certificate that is no longer valid must not pass as one.
  if (input.status !== 'VALID') {
    const note =
      input.status === 'REPLACED'
        ? `REPLACED - NOT VALID${input.replacedBy ? ` (see ${input.replacedBy})` : ''}`
        : 'CANCELLED - NOT VALID';
    doc.save();
    doc.rotate(-24, { origin: [W / 2, H / 2] }).fillOpacity(0.16);
    doc.font('Helvetica-Bold').fontSize(104).fillColor(ALERT);
    doc.text('NOT VALID', 0, H / 2 - 56, { width: W, align: 'center', lineBreak: false });
    doc.restore();
    doc.rect(SIDE, 42, W - SIDE * 2, 26).fill(ALERT);
    line(doc, note, 'Helvetica-Bold', 14, '#ffffff', 49);
  }

  doc.end();
  return done;
}
