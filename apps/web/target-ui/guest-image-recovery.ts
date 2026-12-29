import { waitUntilActive } from './guest-read-recovery';

// Limit only diagnostic/retry GETs, not native thumbnail loads. A slot covers
// reading the body, not the backoff between attempts.
const limit = 6;
let active = 0;
const queue = new Set<() => void>();

function acquire(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (active < limit) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      queue.delete(admit);
      reject(signal.reason);
    };
    const admit = () => {
      queue.delete(admit);
      signal.removeEventListener('abort', abort);
      active++;
      resolve();
    };
    queue.add(admit);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function withGuestImageReadSlot<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  for (;;) {
    await waitUntilActive(0, signal);
    await acquire(signal);
    try {
      signal.throwIfAborted();
      // The tab may have been backgrounded while waiting in line.
      if (navigator.onLine !== false && document.visibilityState !== 'hidden')
        return await read();
    } finally {
      active--;
      queue.values().next().value?.();
    }
  }
}
