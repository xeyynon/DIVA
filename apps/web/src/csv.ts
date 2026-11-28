import type { CertificateView } from '@diva/contracts';
import { deliveryText } from './batchText';

const STATUS: Record<CertificateView['status'], string> = { VALID: 'Valid', CANCELLED: 'Cancelled', REPLACED: 'Replaced' };

// Names come from uploaded sheets. A cell starting like a formula is quoted as text, so a spreadsheet never runs it.
function cell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** The certificate list as it appears on screen. Private links are left out on purpose. */
export function certificatesCsv(list: CertificateView[]) {
  const rows = [
    ['Number', 'Holder', 'Status', 'Delivery', 'Issued'],
    ...list.map((c) => [c.certificateNumber, c.holderName, STATUS[c.status] ?? c.status, deliveryText(c), c.issuedAt]),
  ];
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function downloadText(text: string, fileName: string, type: string) {
  const link = document.createElement('a');
  // The byte order mark makes spreadsheet programs read the file as UTF-8.
  link.href = URL.createObjectURL(new Blob(['﻿', text], { type }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
