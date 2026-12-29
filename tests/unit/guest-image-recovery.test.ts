import { afterEach, expect, it, vi } from 'vitest';
import { withGuestImageReadSlot } from '../../apps/web/target-ui/guest-image-recovery';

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
