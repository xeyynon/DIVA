// Offline sample data, used only when the app runs with VITE_FIXTURES=1 (a banner says so on every screen).
// Read-only on purpose: this file does not imitate the services' rules.
import type { AuditEntry, BatchView, CertificateView, Course, JwtClaims, QueueItem, VerifyResult } from '@diva/contracts';
import { DEMO_PASSWORD } from '../demoAccounts';
import { ApiError, type Api } from './client';

const USERS: Record<string, JwtClaims> = {
  'centre.north': { sub: 'sample-centre-north', name: 'Sample Centre North', role: 'CENTRE', district: 'North', centreId: 'C-NORTH-01' },
  'officer.north.1': { sub: 'sample-officer-north-1', name: 'Sample Officer One', role: 'DISTRICT_OFFICER', district: 'North' },
  'officer.north.2': { sub: 'sample-officer-north-2', name: 'Sample Officer Two', role: 'DISTRICT_OFFICER', district: 'North' },
  'state.1': { sub: 'sample-state-1', name: 'Sample State Officer', role: 'STATE_OFFICER' },
};

const COURSES: Course[] = [
  {
    courseId: 'sample-course-electrical',
    name: 'Sample course: Electrical Fitting',
    currentRuleVersion: { ruleVersionId: 'sample-rule-2', version: 2, minAttendancePct: 75, minMarks: 40, createdAt: '2026-11-20T09:15:00.000Z' },
  },
];

const CANDIDATES: BatchView['candidates'] = [
  { candidateId: 'SAMPLE-001', fullName: 'Asha Example', eligible: true, reasons: [] },
  { candidateId: 'SAMPLE-002', fullName: 'Ravi Sample', eligible: false, reasons: ['attendance 62% < 75% (rule v2)'] },
  { candidateId: 'SAMPLE-003', fullName: 'Meena Placeholder', eligible: true, reasons: [] },
];

const batch = (batchId: string, status: BatchView['status'], updatedAt: string): BatchView => ({
  batchId,
  centreId: 'C-NORTH-01',
  district: 'North',
  courseId: 'sample-course-electrical',
  ruleVersion: 2,
  status,
  candidates: CANDIDATES,
  updatedAt,
});

const BATCHES: BatchView[] = [
  batch('sample-batch-submitted', 'SUBMITTED', '2026-11-27T11:40:00.000Z'),
  batch('sample-batch-district', 'DISTRICT_APPROVED', '2026-11-26T15:05:00.000Z'),
  batch('sample-batch-approved', 'STATE_APPROVED', '2026-11-25T10:20:00.000Z'),
];

const queueItem = (batchId: string, stage: QueueItem['stage'], votes: number, submittedAt: string): QueueItem => ({
  batchId,
  district: 'North',
  courseName: COURSES[0]!.name,
  candidates: CANDIDATES.length,
  eligible: CANDIDATES.filter((c) => c.eligible).length,
  stage,
  votes,
  submittedAt,
});

const QUEUE: QueueItem[] = [
  queueItem('sample-batch-submitted', 'DISTRICT', 1, '2026-11-27T11:40:00.000Z'),
  queueItem('sample-batch-district', 'STATE', 0, '2026-11-26T09:30:00.000Z'),
];

const HISTORY: AuditEntry[] = [
  { at: '2026-11-27T11:40:00.000Z', actorId: 'sample-centre-north', action: 'submit', stage: 'DISTRICT', ruleVersion: 2 },
  { at: '2026-11-27T14:02:00.000Z', actorId: 'sample-officer-north-1', action: 'approve', stage: 'DISTRICT', ruleVersion: 2 },
];

const certificate = (n: number, status: CertificateView['status'], holderName: string, replacedBy?: string): CertificateView => ({
  certificateId: `sample-certificate-${n}`,
  certificateNumber: `DIVA-2026-00000${n}`,
  candidateId: `SAMPLE-00${n}`,
  holderName,
  courseName: COURSES[0]!.name,
  batchId: 'sample-batch-approved',
  status,
  delivery: status === 'VALID' ? 'DELIVERED_WHATSAPP' : 'DELIVERED_SMS',
  issuedAt: '2026-11-25T10:21:00.000Z',
  replacedBy,
});

const CERTIFICATES: CertificateView[] = [
  certificate(1, 'VALID', 'Asha Example'),
  certificate(2, 'CANCELLED', 'Ravi Sample'),
  certificate(3, 'REPLACED', 'Meena Placehlder', 'DIVA-2026-000004'),
  { ...certificate(4, 'VALID', 'Meena Placeholder'), delivery: 'FAILED' },
];

// Masked by hand: masking is the verification service's job.
const MASKED: Record<string, string> = {
  'DIVA-2026-000001': 'A*** E***',
  'DIVA-2026-000002': 'R*** S***',
  'DIVA-2026-000003': 'M*** P***',
  'DIVA-2026-000004': 'M*** P***',
};

// A drawing, not a real QR code: the issuance service makes the real one.
const SAMPLE_QR = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="160" height="160"><rect x="2" y="2" width="96" height="96" fill="none" stroke="black" stroke-dasharray="6 5" stroke-width="2"/><text x="50" y="46" font-family="sans-serif" font-size="14" text-anchor="middle">SAMPLE</text><text x="50" y="66" font-family="sans-serif" font-size="12" text-anchor="middle">no QR</text></svg>',
)}`;

export const SAMPLE_LINK_TOKEN = 'sample-link';

function found<T>(value: T | undefined): T {
  if (value === undefined) throw new ApiError(404, 'NOT_FOUND', 'Not in the sample data.');
  return value;
}

export function createFixtureApi(getUser: () => JwtClaims | undefined): Api {
  const readOnly = async (): Promise<never> => {
    throw new ApiError(403, 'FORBIDDEN', 'Sample data is read-only. Run the app against the services to change anything.');
  };

  return {
    login: async (username, password) => {
      const user = Object.hasOwn(USERS, username) ? USERS[username] : undefined;
      if (!user || password !== DEMO_PASSWORD) throw new ApiError(401, 'UNAUTHENTICATED', 'Wrong username or password.');
      return { token: 'sample-token', user };
    },
    courses: async () => COURSES,
    uploadBatch: readOnly,
    batches: async () => BATCHES,
    batch: async (batchId) => found(BATCHES.find((b) => b.batchId === batchId)),
    submitBatch: readOnly,
    queue: async () => {
      const stage = getUser()?.role === 'STATE_OFFICER' ? 'STATE' : 'DISTRICT';
      return QUEUE.filter((item) => item.stage === stage);
    },
    decide: readOnly,
    history: async (batchId) => (batchId === 'sample-batch-submitted' ? HISTORY : []),
    certificates: async (batchId) =>
      CERTIFICATES.filter((c) => c.batchId === batchId).map((c) =>
        getUser()?.role === 'STATE_OFFICER' ? { ...c, candidateUrl: `/certificate/${c.certificateNumber}?t=${SAMPLE_LINK_TOKEN}` } : c,
      ),
    certificatePage: async (certificateNumber, linkToken) => {
      const match = found(CERTIFICATES.find((c) => c.certificateNumber === certificateNumber && linkToken === SAMPLE_LINK_TOKEN));
      const { holderName, courseName, issuedAt, status, replacedBy } = match;
      return {
        certificateNumber,
        holderName,
        courseName,
        issuerName: 'DIVA Skills Programme (sample issuer)',
        issuedAt,
        status,
        replacedBy,
        verifyUrl: `/verify/${certificateNumber}`,
        pdfUrl: '',
        qrDataUrl: SAMPLE_QR,
      };
    },
    cancelCertificate: readOnly,
    resendCertificate: readOnly,
    withheld: async (batchId) =>
      batchId === 'sample-batch-approved'
        ? [
            {
              batchId,
              candidateId: 'SAMPLE-001',
              fullName: 'Sample Other Person',
              existingCertificateNumber: 'DIVA-2026-000001',
              existingHolderName: 'Asha Example',
              recordedAt: '2026-11-25T10:21:00.000Z',
            },
          ]
        : [],
    verify: async (certificateNumber): Promise<VerifyResult> => {
      const checkedAt = new Date().toISOString();
      if (certificateNumber === 'DIVA-2026-000005') return { certificateNumber, status: 'INVALID', checkedAt };
      const match = CERTIFICATES.find((c) => c.certificateNumber === certificateNumber);
      if (!match) return { certificateNumber, status: 'NOT_FOUND', checkedAt };
      const { status, courseName, issuedAt, replacedBy } = match;
      return { certificateNumber, status, holderNameMasked: MASKED[certificateNumber], courseName, issuedAt, replacedBy, checkedAt };
    },
  };
}
