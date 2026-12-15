import { afterEach, expect, it, vi } from 'vitest';
import {
  authorizeUpload,
  completeUpload,
  reserveUpload,
} from '../../apps/web/target-ui/upload-client';

const actor = '11111111-1111-4111-8111-111111111111';
const ids = Array.from(
  { length: 4 },
  (_, index) => `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
);
const requestId = '33333333-3333-4333-8333-333333333333';
const authorization = {
  url: 'https://example.com/upload',
  method: 'PUT',
  contentLength: 8,
  expiresAt: '2030-01-01T00:00:00Z',
  headers: {},
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The Free plan budgets CPU and D1 queries per invocation, so photos that
// start together must not be grouped into one request.
it('sends one request per photo for every control step', async () => {
  const paths: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      paths.push(url);
      return Response.json(
        url.endsWith('/init')
          ? { uploadSession: { id: ids[0], status: 'reserved' } }
          : url.endsWith('/authorize')
            ? { uploadAuthorization: authorization }
            : { completion: { status: 'completed', actualBytes: 8 } },
      );
    }),
  );
  await Promise.all(
    ids.flatMap((id) => [
      reserveUpload(
        {
          workspaceId: actor,
          projectId: actor,
          albumId: actor,
          originalFilename: 'a.jpg',
          expectedBytes: 8,
          contentType: 'image/jpeg',
          sha256: 'a'.repeat(64),
          requestId,
        },
        actor,
      ),
      authorizeUpload(id, { requestId }, actor),
      completeUpload(id, { requestId }, actor),
    ]),
  );
  expect(paths.sort()).toEqual(
    ids
      .flatMap((id) => [
        '/api/v1/uploads/init',
        `/api/v1/uploads/${id}/authorize`,
        `/api/v1/uploads/${id}/complete`,
      ])
      .sort(),
  );
});

it('retries a 503 with its original request id', async () => {
  vi.useFakeTimers();
  const bodies: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return bodies.length === 1
        ? Response.json(
            { error: { code: 'SERVICE_NOT_READY' } },
            { status: 503 },
          )
        : Response.json({ uploadAuthorization: authorization });
    }),
  );
  const busy = vi.fn();
  const upload = authorizeUpload(ids[0]!, { requestId }, actor, busy);
  await vi.advanceTimersByTimeAsync(2100);
  await expect(upload).resolves.toMatchObject({ method: 'PUT' });
  expect(bodies).toEqual([
    JSON.stringify({ requestId }),
    JSON.stringify({ requestId }),
  ]);
  expect(busy).toHaveBeenCalledWith(2000);
});
