import { waitUntilActive } from './guest-read-recovery';

// Wall images and diagnostic/retry GETs share the same admission budget. A
// diagnostic slot covers reading the response body, not retry backoff. Native
// images hold a slot until their load/error event or their owning tile leaves.
const limit = 6;
let active = 0;
type Waiter = { admit: () => void; priority: () => number };
const queue = new Set<Waiter>();

function releaseSlot() {
  active--;
  let next: Waiter | undefined;
  for (const candidate of queue) {
    if (!next || candidate.priority() > next.priority()) next = candidate;
  }
  next?.admit();
}

function acquire(signal: AbortSignal, priority: () => number): Promise<void> {
  signal.throwIfAborted();
  if (active < limit) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      priority,
      admit: () => {
        queue.delete(waiter);
        signal.removeEventListener('abort', abort);
        active++;
        resolve();
      },
    };
    const abort = () => {
      queue.delete(waiter);
      reject(signal.reason);
    };
    queue.add(waiter);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function acquireGuestImageReadSlot(
  signal: AbortSignal,
  priority: () => number = () => 0,
): Promise<() => void> {
  for (;;) {
    await waitUntilActive(0, signal);
    await acquire(signal, priority);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseSlot();
    };
    try {
      signal.throwIfAborted();
      if (navigator.onLine !== false && document.visibilityState !== 'hidden')
        return release;
    } catch (error) {
      release();
      throw error;
    }
    release();
  }
}

export async function withGuestImageReadSlot<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
  priority?: () => number,
): Promise<T> {
  const release = await acquireGuestImageReadSlot(signal, priority);
  try {
    signal.throwIfAborted();
    return await read();
  } finally {
    release();
  }
}
