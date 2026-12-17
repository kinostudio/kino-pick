import { z } from 'zod';
import { uploadRecoverySchema } from '../../../packages/contracts/src/uploads';
import type { SupportedImageType } from './prepare-image';
import { generateBrowserDerivatives } from './browser-image-processing';

export type InitUploadBody = Readonly<{
  workspaceId: string;
  projectId: string;
  albumId: string;
  originalFilename: string;
  expectedBytes: number;
  contentType: SupportedImageType;
  sha256: string;
  requestId: string;
}>;

export type UploadIdentity = Readonly<{
  actorId: string;
  sessionId: string;
}>;
export type UploadCapabilities = Readonly<{
  enabled: boolean;
  browserProcessing?: boolean | undefined;
  maxBrowserBytes: number;
  maxPixels: number;
  maxDimension: number;
}>;

export type UploadAuthorization = Readonly<{
  url: string;
  method: 'PUT';
  contentLength: number;
  expiresAt: string;
  headers: Readonly<Record<string, string>>;
}>;

export type UploadCompletion = Readonly<{
  status: 'completed' | 'needs_review';
  actualBytes: number;
}>;

export class UploadRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = 'UploadRequestError';
  }
}

export class UploadProtocolError extends Error {
  constructor(public readonly retryable = true) {
    super('UPLOAD_RESPONSE_UNCONFIRMED');
    this.name = 'UploadProtocolError';
  }
}

export class DirectUploadResponseError extends Error {
  constructor(public readonly status: number) {
    super('DIRECT_UPLOAD_FAILED');
    this.name = 'DirectUploadResponseError';
  }
}

const capabilitiesSchema = z.object({
  enabled: z.boolean(),
  browserProcessing: z.boolean().optional(),
  maxBrowserBytes: z.number().int().positive().safe(),
  maxPixels: z.number().int().positive().safe(),
  maxDimension: z.number().int().positive().safe(),
});

const uploadIdentityEnvelopeSchema = z.object({
  actor: z.object({ id: z.uuid() }),
  role: z.literal('owner'),
  sessionId: z.string().min(1).max(512),
});
const uploadSessionEnvelopeSchema = z.object({
  uploadSession: z.object({
    id: z.uuid(),
    status: z.enum([
      'reserved',
      'cancelled',
      'expired',
      'completed',
      'needs_review',
    ]),
  }),
});

const authorizationEnvelopeSchema = z.object({
  uploadAuthorization: z.object({
    url: z.string().min(1),
    method: z.literal('PUT'),
    contentLength: z.number().int().positive().safe(),
    expiresAt: z.string().min(1),
    headers: z.record(z.string(), z.string()),
  }),
});

const completionEnvelopeSchema = z.object({
  completion: z.object({
    status: z.enum(['completed', 'needs_review']),
    actualBytes: z.number().int().nonnegative().safe(),
  }),
});

const requestIdBodySchema = z.object({ requestId: z.uuid() });
const apiErrorSchema = z.object({ error: z.object({ code: z.string() }) });

async function readResponseBody(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(body);
    throw new UploadRequestError(
      response.status,
      error.success ? error.data.error.code : 'UNKNOWN_ERROR',
    );
  }
  return body;
}

function parseResponse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new UploadProtocolError();
  return parsed.data;
}

export async function getUploadCapabilities(
  signal?: AbortSignal,
  workspaceId?: string,
): Promise<UploadCapabilities> {
  const path = workspaceId
    ? '/api/v1/workspaces/' +
      encodeURIComponent(z.uuid().parse(workspaceId)) +
      '/upload-capabilities'
    : '/api/v1/uploads/capabilities';
  const response = await fetch(path, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  return parseResponse(capabilitiesSchema, await readResponseBody(response));
}

/**
 * Caps how many requests of one kind are in flight. A 429/503 lowers the cap
 * and a run of successes raises it again, so a struggling service gets fewer
 * requests without the whole queue stopping.
 */
export function createRequestGate(max: number) {
  let limit = max;
  let active = 0;
  let successes = 0;
  const waiting: (() => void)[] = [];
  function pump() {
    while (active < limit && waiting.length) {
      active++;
      waiting.shift()!();
    }
  }
  return {
    async run<T>(work: () => Promise<T>): Promise<T> {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        pump();
      });
      try {
        return await work();
      } finally {
        active--;
        pump();
      }
    },
    busy() {
      limit = Math.max(Math.min(2, max), limit - 1);
      successes = 0;
    },
    ok() {
      if (limit < max && ++successes >= limit) {
        limit++;
        successes = 0;
        pump();
      }
    },
  };
}
type RequestGate = ReturnType<typeof createRequestGate>;

// Separate gates: photos already in R2 must be able to register even while
// new reservations are slow.
const admissionGate = createRequestGate(10);
const completionGate = createRequestGate(4);
// The same photo retries with the same request ID. Waits are per photo and
// hold no gate slot, so other photos keep moving.
const transientRetryDelaysMs = [1000, 2000, 4000, 8000, 15_000];

async function postJson(
  path: string,
  body: unknown,
  expectedActorId?: string,
  preferBrowser = false,
  gate?: RequestGate,
  timeoutMs?: number,
) {
  const request: RequestInit = {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(preferBrowser ? { 'X-Kino-Browser-Processing': '1' } : {}),
      ...(expectedActorId
        ? { 'X-Kino-Expected-Actor': z.uuid().parse(expectedActorId) }
        : {}),
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  };
  const send = () =>
    fetch(
      path,
      timeoutMs
        ? { ...request, signal: AbortSignal.timeout(timeoutMs) }
        : request,
    );
  if (!gate) return readResponseBody(await send());
  for (let attempt = 0; ; attempt++) {
    const base = transientRetryDelaysMs[attempt];
    const outcome = await gate.run(async () => {
      let response: Response;
      try {
        response = await send();
      } catch (error) {
        if (base === undefined) throw error;
        return null;
      }
      if ([429, 503].includes(response.status)) gate.busy();
      else if (response.ok) gate.ok();
      if (
        base === undefined ||
        ![429, 500, 502, 503, 504].includes(response.status)
      )
        return { body: await readResponseBody(response) };
      await response.body?.cancel().catch(() => undefined);
      return null;
    });
    if (outcome) return outcome.body;
    // Jitter keeps photos that failed together from retrying together.
    await waitForRetry(base! * (0.75 + Math.random() / 2));
  }
}

// One photo per request. On the Free plan every Worker invocation has its own
// 10 ms CPU budget and 50 D1 queries; a completion alone (with its EXIF import)
// uses about 26 queries, so grouping photos into one request exceeds both.
export async function reserveUpload(
  body: InitUploadBody,
  expectedActorId?: string,
) {
  return parseResponse(
    uploadSessionEnvelopeSchema,
    await postJson(
      '/api/v1/uploads/init',
      body,
      expectedActorId,
      false,
      admissionGate,
    ),
  ).uploadSession;
}

export async function authorizeUpload(
  uploadSessionId: string,
  body: { requestId: string },
  expectedActorId?: string,
) {
  requestIdBodySchema.parse(body);
  return parseResponse(
    authorizationEnvelopeSchema,
    await postJson(
      `/api/v1/uploads/${encodeURIComponent(uploadSessionId)}/authorize`,
      body,
      expectedActorId,
      false,
      admissionGate,
    ),
  ).uploadAuthorization;
}

export async function completeUpload(
  uploadSessionId: string,
  body: { requestId: string },
  expectedActorId?: string,
  file?: Blob,
  processInBackground?: (process: () => Promise<void>) => Promise<void>,
) {
  requestIdBodySchema.parse(body);
  const { completion } = parseResponse(
    completionEnvelopeSchema,
    await postJson(
      `/api/v1/uploads/${encodeURIComponent(uploadSessionId)}/complete`,
      body,
      expectedActorId,
      !!file,
      completionGate,
      30_000,
    ),
  );
  if (file && completion.status === 'completed') {
    const process = () =>
      finishBrowserUpload(uploadSessionId, file, expectedActorId);
    await (processInBackground ? processInBackground(process) : process());
  }
  return completion;
}

/** Original completion is authoritative; derivative failures leave the durable fallback job. */
export async function finishBrowserUpload(
  uploadSessionId: string,
  file: Blob,
  expectedActorId?: string,
) {
  let identity: UploadIdentity | undefined;
  const path = `/api/v1/uploads/${encodeURIComponent(uploadSessionId)}/browser-derivatives`;
  try {
    identity = await getUploadIdentity();
    if (expectedActorId && identity.actorId !== expectedActorId) return;
    const derivatives = await generateBrowserDerivatives(file);
    const form = new FormData();
    const sourceSha256 = Array.from(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
      ),
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join('');
    form.set('sourceSha256', sourceSha256);
    form.set('thumbnail', derivatives.thumbnail, 'thumbnail.jpg');
    form.set('preview', derivatives.preview, 'preview.jpg');
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(45_000),
      headers: {
        'X-Kino-Expected-Actor': identity.actorId,
        'X-Kino-Expected-Session': identity.sessionId,
      },
      body: form,
    });
    await response.body?.cancel();
    if (response.ok || [401, 403, 404, 409].includes(response.status)) return;
  } catch {
    // Unsupported browser/decoding/network errors use the existing server processor.
  }
  if (!identity || (expectedActorId && identity.actorId !== expectedActorId))
    return;
  try {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      headers: {
        'Content-Type': 'application/json',
        'X-Kino-Expected-Actor': identity.actorId,
        'X-Kino-Expected-Session': identity.sessionId,
      },
      body: JSON.stringify({ fallback: true }),
    });
    await response.body?.cancel();
  } catch {
    // Cron recovers queued work if the tab closes or both requests lose connectivity.
  }
}

export async function cancelUpload(
  uploadSessionId: string,
  body: { requestId: string },
  expectedActorId?: string,
) {
  requestIdBodySchema.parse(body);
  const result = parseResponse(
    uploadSessionEnvelopeSchema,
    await postJson(
      `/api/v1/uploads/${encodeURIComponent(uploadSessionId)}/cancel`,
      body,
      expectedActorId,
    ),
  );
  return result.uploadSession;
}

export async function getUploadSession(uploadSessionId: string) {
  const response = await fetch(
    `/api/v1/uploads/${encodeURIComponent(uploadSessionId)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    },
  );
  const result = parseResponse(
    uploadSessionEnvelopeSchema,
    await readResponseBody(response),
  );
  return result.uploadSession;
}
// D1 rejects bursts per 10-second window, so the retries must span past it.
const identityRetryDelaysMs = [2000, 9000] as const;
const transientIdentityStatuses = new Set([502, 503, 504]);

function waitForRetry(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * The identity read is a side-effect-free GET that runs before every upload
 * step, so it is the request most often hit by transient Worker/D1 503s.
 * Retry it with backoff (same request, never other routes) instead of
 * failing the whole upload step; any non-transient answer is returned as is.
 */
export async function fetchCurrentIdentity(init: RequestInit) {
  for (let attempt = 0; ; attempt += 1) {
    const delay = identityRetryDelaysMs[attempt];
    let response: Response;
    try {
      response = await fetch('/api/v1/me', init);
    } catch (error) {
      if (
        !(error instanceof TypeError) ||
        init.signal?.aborted ||
        delay === undefined
      )
        throw error;
      await waitForRetry(delay, init.signal ?? undefined);
      continue;
    }
    if (
      !transientIdentityStatuses.has(response.status) ||
      init.signal?.aborted ||
      delay === undefined
    )
      return response;
    try {
      await response.body?.cancel();
    } catch {
      // Retry even if the failed body could not be released.
    }
    await waitForRetry(delay, init.signal ?? undefined);
  }
}

export async function getUploadOwner(signal?: AbortSignal) {
  const response = await fetchCurrentIdentity({
    credentials: 'same-origin',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  return parseResponse(
    z.object({ actor: z.object({ id: z.uuid() }) }),
    await readResponseBody(response),
  ).actor.id;
}
export async function getUploadIdentity(
  signal?: AbortSignal,
): Promise<UploadIdentity> {
  const response = await fetchCurrentIdentity({
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  const identity = parseResponse(
    uploadIdentityEnvelopeSchema,
    await readResponseBody(response),
  );
  return { actorId: identity.actor.id, sessionId: identity.sessionId };
}
export async function getUploadRecovery(requestId: string) {
  const response = await fetch(
    `/api/v1/uploads/recovery/${encodeURIComponent(z.uuid().parse(requestId))}`,
    { credentials: 'same-origin', cache: 'no-store' },
  );
  return parseResponse(uploadRecoverySchema, await readResponseBody(response));
}

function isLoopbackHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const parts = host.split('.');
  if (parts.length !== 4 || parts[0] !== '127') return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}

function isAllowedUploadUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  if (
    url.protocol === 'https:' &&
    !url.port &&
    /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(url.hostname)
  )
    return true;
  const oracleBucketPath = '/kino-pick-overflow/';
  if (
    url.protocol === 'https:' &&
    !url.port &&
    url.hostname === 'drive.kinostudio.tw' &&
    url.pathname.startsWith(oracleBucketPath) &&
    url.pathname.length > oracleBucketPath.length
  )
    return true;
  const appIsLoopback = isLoopbackHostname(window.location.hostname);
  return (
    appIsLoopback &&
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    isLoopbackHostname(url.hostname)
  );
}

export async function putUploadFile(
  file: Blob,
  contentType: string,
  authorization: UploadAuthorization,
  signal?: AbortSignal,
) {
  // An interrupted PUT has an unknown server outcome. Callers must retain
  // their fixed upload intent and reconcile it before attempting new work.
  if (signal?.aborted)
    throw signal.reason ?? new DOMException('Upload interrupted', 'AbortError');
  if (
    !isAllowedUploadUrl(authorization.url) ||
    authorization.method !== 'PUT' ||
    authorization.contentLength !== file.size
  )
    throw new UploadProtocolError(false);
  const expiresAt = Date.parse(authorization.expiresAt);
  if (!Number.isFinite(expiresAt)) throw new UploadProtocolError(false);
  if (expiresAt <= Date.now())
    throw new UploadRequestError(409, 'UPLOAD_AUTHORIZATION_EXPIRED');

  const headers = new Headers();
  for (const [name, value] of Object.entries(authorization.headers)) {
    const normalized = name.toLowerCase();
    if (normalized === 'content-length') continue;
    if (
      normalized === 'cookie' ||
      normalized === 'authorization' ||
      normalized === 'origin' ||
      normalized === 'host'
    )
      continue;
    headers.set(name, value);
  }
  if (headers.get('Content-Type') !== contentType)
    throw new UploadProtocolError(false);

  const response = await fetch(authorization.url, {
    method: 'PUT',
    headers,
    body: file,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new DirectUploadResponseError(response.status);
}

const batchGrantSchema = z
  .object({
    url: z.string().min(1),
    expiresAt: z.string().min(1),
    contentLength: z.number().int().positive().safe(),
    headers: z.record(z.string(), z.string()),
  })
  .transform((grant): UploadAuthorization => ({ ...grant, method: 'PUT' }));
const uploadBatchSchema = z.object({
  batchId: z.uuid(),
  items: z.array(
    z.object({
      photoId: z.uuid(),
      original: batchGrantSchema,
      thumbnail: batchGrantSchema,
      preview: batchGrantSchema,
    }),
  ),
});
const uploadBatchResultSchema = z.object({
  status: z.enum(['reserved', 'committing', 'committed', 'expired']),
  committedCount: z.number().int().nonnegative(),
});

type BatchFileInfo = Readonly<{
  bytes: number;
  sha256: string;
  width: number;
  height: number;
}>;
export type UploadBatchItemBody = BatchFileInfo &
  Readonly<{
    originalFilename: string;
    contentType: string;
    thumbnail: BatchFileInfo;
    preview: BatchFileInfo;
  }>;

/** Reserves up to 20 photos with one D1 write; the files then go straight to R2. */
export async function reserveUploadBatch(
  albumId: string,
  body: Readonly<{
    workspaceId: string;
    projectId: string;
    items: readonly UploadBatchItemBody[];
  }>,
) {
  return parseResponse(
    uploadBatchSchema,
    await postJson(
      `/api/v1/albums/${encodeURIComponent(albumId)}/upload-batches`,
      body,
      undefined,
      false,
      admissionGate,
    ),
  );
}

/** partial: give up on items that did not arrive and register the rest now. */
export async function commitUploadBatch(batchId: string, partial: boolean) {
  return parseResponse(
    uploadBatchResultSchema,
    await postJson(
      `/api/v1/upload-batches/${encodeURIComponent(batchId)}/commit${partial ? '?partial=1' : ''}`,
      {},
      undefined,
      false,
      completionGate,
      30_000,
    ),
  );
}
