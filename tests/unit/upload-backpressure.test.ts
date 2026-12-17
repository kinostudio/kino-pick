import { expect, test, vi } from 'vitest';
import type { WorkerEnv } from '../../apps/worker/src/config';
import { consumeImageProcessingQueue } from '../../apps/worker/src/cloudflare-processing';
import { expireRecentReservations } from '../../apps/worker/src/uploads';

test('interactive expiry scans only the recent range or the exact upload, and writes only when due', async () => {
  const run = vi.fn();
  const first = vi
    .fn()
    .mockResolvedValueOnce({ due: 1 })
    .mockResolvedValue(null);
  const bind = vi.fn(() => ({ run, first }));
  const prepare = vi.fn(() => ({ bind }));
  const db = { prepare } as unknown as D1Database;
  const now = 7_200_000;

  await expireRecentReservations(db, now);
  expect(prepare).toHaveBeenLastCalledWith(
    expect.stringMatching(/^UPDATE .*expires_at_ms>\?/),
  );
  expect(bind).toHaveBeenLastCalledWith(now, now, 3_600_000);

  // Nothing due: one read, no write (D1 writes cost a serialized commit).
  await expireRecentReservations(db, now, 'specific-upload');
  expect(prepare).toHaveBeenLastCalledWith(
    expect.stringMatching(/^SELECT .*AND id=\?/),
  );
  expect(bind).toHaveBeenLastCalledWith(now, 'specific-upload');
  expect(run).toHaveBeenCalledTimes(1);
});

test.each([
  { workspaceId: crypto.randomUUID(), jobId: crypto.randomUUID() },
  { kind: 'original', actorId: 'owner', uploadSessionId: crypto.randomUUID() },
])(
  'the queue retries D1 overload for both job and completion messages',
  async (body) => {
    const retry = vi.fn();
    const ack = vi.fn();
    const batch = {
      messages: [
        {
          body,
          retry,
          ack,
        },
      ],
    } as unknown as MessageBatch<unknown>;
    const first = vi
      .fn()
      .mockRejectedValue(
        new Error(
          'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
        ),
      );
    const env = {
      DB: { prepare: () => ({ bind: () => ({ first }) }) },
    } as unknown as WorkerEnv;

    await consumeImageProcessingQueue(batch, env);

    expect(first).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 12 });
    expect(ack).not.toHaveBeenCalled();
  },
);
