import { afterEach, expect, it, vi } from 'vitest';
import {
  authorizeUpload,
  UploadRequestError,
} from '../../apps/web/target-ui/upload-client';

const actor = '11111111-1111-4111-8111-111111111111';
const ids = Array.from(
  { length: 5 },
  (_, index) => `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
);
const requestId = '33333333-3333-4333-8333-333333333333';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('sends at most four items per request and reports each item separately', async () => {
  vi.stubGlobal('window', globalThis);
  const requests: Array<{ items: Array<{ uploadSessionId: string }> }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      return Response.json({
        results: body.items.map(
          ({ uploadSessionId }: { uploadSessionId: string }) =>
            uploadSessionId === ids[1]
              ? { ok: false, status: 409, code: 'UPLOAD_SESSION_EXPIRED' }
              : {
                  ok: true,
                  value: {
                    url: 'https://example.com/upload',
                    method: 'PUT',
                    contentLength: 8,
                    expiresAt: '2030-01-01T00:00:00Z',
                    headers: {},
                  },
                },
        ),
      });
    }),
  );
  const results = await Promise.allSettled(
    ids.map((id) => authorizeUpload(id, { requestId }, actor, undefined, true)),
  );
  expect(requests.map((request) => request.items.length)).toEqual([4, 1]);
  expect(results[0]?.status).toBe('fulfilled');
  expect(results[1]?.status).toBe('rejected');
  if (results[1]?.status === 'rejected') {
    expect(results[1].reason).toBeInstanceOf(UploadRequestError);
    expect(results[1].reason.code).toBe('UPLOAD_SESSION_EXPIRED');
  }
  expect(results[4]?.status).toBe('fulfilled');
});

it('retries only the rate-limited item with its original request id', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  const batches: Array<{ items: Array<{ body: { requestId: string } }> }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      batches.push(body);
      return Response.json({
        results: body.items.map(() =>
          batches.length === 1
            ? { ok: false, status: 503, code: 'UPLOAD_SERVICE_UNAVAILABLE' }
            : {
                ok: true,
                value: {
                  url: 'https://example.com/upload',
                  method: 'PUT',
                  contentLength: 8,
                  expiresAt: '2030-01-01T00:00:00Z',
                  headers: {},
                },
              },
        ),
      });
    }),
  );
  const busy = vi.fn();
  const upload = authorizeUpload(ids[0]!, { requestId }, actor, busy, true);
  await vi.advanceTimersByTimeAsync(2100);
  await vi.advanceTimersByTimeAsync(100);
  await expect(upload).resolves.toMatchObject({ method: 'PUT' });
  expect(batches).toHaveLength(2);
  expect(batches[0]!.items[0]!.body.requestId).toBe(requestId);
  expect(batches[1]!.items[0]!.body.requestId).toBe(requestId);
  expect(busy).toHaveBeenCalledWith(2000);
});
