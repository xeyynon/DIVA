// Typed calls for the contract in packages/contracts/src/http.ts.
import type {
  AuditEntry,
  BatchView,
  CertificatePublicView,
  CertificateView,
  WithheldView,
  Course,
  DecisionBody,
  ErrorCode,
  JwtClaims,
  QueueItem,
  VerifyResult,
  WorkflowView,
} from '@diva/contracts';

export type Decision = ReturnType<(typeof DecisionBody)['parse']>;
export type LoginResult = { token: string; user: JwtClaims };

export interface Api {
  login(username: string, password: string): Promise<LoginResult>;
  courses(): Promise<Course[]>;
  uploadBatch(courseId: string, file: File): Promise<BatchView>;
  /** Every batch the signed-in user may see. */
  batches(): Promise<BatchView[]>;
  batch(batchId: string): Promise<BatchView>;
  submitBatch(batchId: string): Promise<BatchView>;
  queue(): Promise<QueueItem[]>;
  decide(batchId: string, decision: Decision): Promise<WorkflowView>;
  history(batchId: string): Promise<AuditEntry[]>;
  certificates(batchId: string): Promise<CertificateView[]>;
  cancelCertificate(certificateId: string, reason: string): Promise<CertificateView>;
  /** Queues a failed delivery again; 409 unless the certificate is valid and its delivery failed. */
  resendCertificate(certificateId: string): Promise<CertificateView>;
  /** Eligible candidates of an approved batch who got no certificate. */
  withheld(batchId: string): Promise<WithheldView[]>;
  verify(certificateNumber: string): Promise<VerifyResult>;
  /** The holder's own page; `linkToken` is the private token from their message. */
  certificatePage(certificateNumber: string, linkToken: string): Promise<CertificatePublicView>;
}

/** Every failed call ends up as one of these. status 0 = no answer at all. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Path prefixes the web server forwards to each service (see vite.config.ts).
const PREFIXES = {
  identity: '/api/identity',
  batch: '/api/batch',
  workflow: '/api/workflow',
  issuance: '/api/issuance',
  verification: '/api/verify',
} as const;
type Service = keyof typeof PREFIXES;

type HttpOptions = {
  getToken: () => string | undefined;
  /** Called when a signed-in call comes back 401. */
  onSessionExpired: () => void;
  fetchFn?: typeof fetch;
};

type RequestOptions = { json?: unknown; form?: FormData; post?: boolean; anonymous?: boolean; timeoutMs?: number };

const STATUS_CODES: Record<number, ErrorCode> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'TOO_MANY_ITEMS',
  422: 'VALIDATION_FAILED',
  429: 'RATE_LIMITED',
};

function contractError(body: unknown): { code: ErrorCode; message: string; details?: unknown } | undefined {
  const error = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined)?.error;
  if (typeof error?.code !== 'string' || typeof error.message !== 'string') return undefined;
  return { code: error.code as ErrorCode, message: error.message, details: error.details };
}

export function createHttpApi({ getToken, onSessionExpired, fetchFn }: HttpOptions): Api {
  async function request<T>(service: Service, path: string, options: RequestOptions = {}): Promise<T> {
    const { json, form, anonymous, timeoutMs = 15_000 } = options;
    const token = anonymous ? undefined : getToken();
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (json !== undefined) headers['content-type'] = 'application/json';
    const noAnswer = `The ${service} service isn't answering. Try again in a moment.`;

    let response: Response;
    try {
      response = await (fetchFn ?? fetch)(`${PREFIXES[service]}${path}`, {
        method: options.post || json !== undefined || form ? 'POST' : 'GET',
        headers,
        body: form ?? (json !== undefined ? JSON.stringify(json) : undefined),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ApiError(0, 'UNAVAILABLE', noAnswer);
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) {
      if (body === undefined) throw new ApiError(response.status, 'UNAVAILABLE', noAnswer);
      return body as T;
    }
    // Only end the session that actually sent this request.
    if (response.status === 401 && token && token === getToken()) onSessionExpired();
    const error = contractError(body);
    if (error) throw new ApiError(response.status, error.code, error.message, error.details);
    // No contract error body: usually the proxy answering for a service that is down.
    if (response.status >= 500) throw new ApiError(response.status, 'UNAVAILABLE', noAnswer);
    throw new ApiError(
      response.status,
      STATUS_CODES[response.status] ?? 'VALIDATION_FAILED',
      `The ${service} service refused the request (HTTP ${response.status}).`,
    );
  }

  const id = encodeURIComponent;

  return {
    login: (username, password) => request('identity', '/auth/login', { json: { username, password }, anonymous: true }),
    courses: () => request('batch', '/courses'),
    uploadBatch: (courseId, file) => {
      const form = new FormData();
      form.append('courseId', courseId); // text fields before the file, so the server has them while reading it
      form.append('file', file);
      return request('batch', '/batches', { form, timeoutMs: 60_000 });
    },
    batches: () => request('batch', '/batches'),
    batch: (batchId) => request('batch', `/batches/${id(batchId)}`),
    submitBatch: (batchId) => request('batch', `/batches/${id(batchId)}/submit`, { post: true }),
    queue: () => request('workflow', '/queue'),
    decide: (batchId, decision) => request('workflow', `/batches/${id(batchId)}/decision`, { json: decision }),
    history: (batchId) => request('workflow', `/batches/${id(batchId)}/history`),
    certificates: (batchId) => request('issuance', `/certificates?batchId=${id(batchId)}`),
    cancelCertificate: (certificateId, reason) =>
      request('issuance', `/certificates/${id(certificateId)}/cancel`, { json: { reason } }),
    withheld: async (batchId) => {
      try {
        return await request<WithheldView[]>('issuance', `/certificates/withheld?batchId=${id(batchId)}`);
      } catch (cause) {
        // 404: a service without this route has none to report. 403: not for this viewer. Either way, nothing to show.
        if (cause instanceof ApiError && (cause.status === 404 || cause.status === 403)) return [];
        throw cause;
      }
    },
    resendCertificate: (certificateId) => request('issuance', `/certificates/${id(certificateId)}/resend`, { post: true }),
    verify: (number) => request('verification', `/verify/${id(number)}`, { anonymous: true }),
    certificatePage: (number, linkToken) =>
      request('issuance', `/certificates/${id(number)}/view?t=${id(linkToken)}`, { anonymous: true }),
  };
}
