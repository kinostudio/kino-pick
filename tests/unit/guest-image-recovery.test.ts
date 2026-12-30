import { afterEach, expect, it, vi } from 'vitest';
import {
  acquireGuestImageReadSlot,
  withGuestImageReadSlot,
} from '../../apps/web/target-ui/guest-image-recovery';
import { readGuestWithRecovery } from '../../apps/web/target-ui/guest-read-recovery';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('limits simultaneous reads, cancels queued work and resumes only when online and visible', async () => {
  vi.useFakeTimers();
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const nav = { onLine: true };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', nav);
  const controllers = Array.from({ length: 10 }, () => new AbortController());
  const pending: Array<() => void> = [];
  const seen: number[] = [];
  const all = Promise.allSettled(
    controllers.map((c, i) =>
      withGuestImageReadSlot(c.signal, async () => {
        seen.push(i);
        return new Promise<void>((resolve) => pending.push(resolve));
      }),
    ),
  );
  await vi.advanceTimersByTimeAsync(1);
  expect(seen).toEqual([0, 1, 2, 3, 4, 5]);
  controllers[7]!.abort();
  nav.onLine = false;
  doc.visibilityState = 'hidden';
  pending.splice(0).forEach((release) => release());
  await vi.advanceTimersByTimeAsync(100);
  expect(seen).toHaveLength(6);
  nav.onLine = true;
  win.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(1);
  expect(seen).toHaveLength(6);
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(1);
  expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 9]);
  pending.splice(0).forEach((release) => release());
  expect((await all).filter((r) => r.status === 'rejected')).toHaveLength(1);
});

function fakeVisibleBrowser() {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  );
  vi.stubGlobal('navigator', { onLine: true });
}

it('shares native and diagnostic permits, raises visible priority, and releases only once', async () => {
  fakeVisibleBrowser();
  const active = Array.from({ length: 6 }, () => new AbortController());
  const occupied = Promise.all(
    active.map((c) => acquireGuestImageReadSlot(c.signal)),
  );
  await vi.advanceTimersByTimeAsync(1);
  const releases = await occupied;
  let nearbyPriority = 1;
  const seen: string[] = [];
  const nearby = new AbortController();
  const visible = new AbortController();
  const abandoned = new AbortController();
  const p1 = acquireGuestImageReadSlot(
    nearby.signal,
    () => nearbyPriority,
  ).then((release) => {
    seen.push('nearby');
    return release;
  });
  const p2 = acquireGuestImageReadSlot(visible.signal, () => 2).then(
    (release) => {
      seen.push('visible');
      return release;
    },
  );
  const abortResult = Promise.allSettled([
    acquireGuestImageReadSlot(abandoned.signal, () => 4),
  ]);
  await vi.advanceTimersByTimeAsync(1);
  abandoned.abort();
  expect((await abortResult)[0]?.status).toBe('rejected');
  nearbyPriority = 3;
  releases[0]!();
  releases[0]!();
  const releaseNearby = await p1;
  expect(seen).toEqual(['nearby']);
  releaseNearby();
  const releaseVisible = await p2;
  expect(seen).toEqual(['nearby', 'visible']);
  releaseVisible();
  releases.slice(1).forEach((release) => release());
});

it('honors explicit 429 due and minimum cooldown, then caps thumbnail recovery', async () => {
  fakeVisibleBrowser();
  const controller = new AbortController();
  let attempts = 0;
  const success = readGuestWithRecovery(
    async () => {
      attempts++;
      if (attempts === 1)
        throw Object.assign(new Error('limited'), {
          statusCode: 429,
          retryAfterMs: 45000,
        });
      return 'ok';
    },
    controller.signal,
    undefined,
    3,
  );
  await vi.advanceTimersByTimeAsync(30000);
  expect(attempts).toBe(1);
  await vi.advanceTimersByTimeAsync(14999);
  expect(attempts).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await success).toBe('ok');
  expect(attempts).toBe(2);

  let busy = 0;
  const exhausted = Promise.allSettled([
    readGuestWithRecovery(
      async () => {
        busy++;
        throw Object.assign(new Error('busy'), { statusCode: 503 });
      },
      controller.signal,
      undefined,
      3,
    ),
  ]);
  await vi.advanceTimersByTimeAsync(100000);
  expect((await exhausted)[0]?.status).toBe('rejected');
  expect(busy).toBe(3);
});
