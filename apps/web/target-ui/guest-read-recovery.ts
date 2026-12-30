// Guest startup reads only. Mutations must never be replayed by this helper.
export function waitUntilActive(
  delay: number,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const ready = () =>
      navigator.onLine !== false && document.visibilityState !== 'hidden';
    let elapsed = false;
    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
      signal.removeEventListener('abort', abort);
    }
    function resume() {
      if (elapsed && ready()) {
        cleanup();
        resolve();
      }
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      elapsed = true;
      resume();
    }, delay);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function readGuestWithRecovery<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
  onStalled?: () => void,
  maxAttempts = Infinity,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      const status =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? Number(error.statusCode)
          : 0;
      if (
        !(error instanceof TypeError) &&
        ![408, 429, 500, 502, 503, 504].includes(status)
      )
        throw error;
      if (attempt + 1 >= maxAttempts) throw error;
      if (attempt === 2) onStalled?.();
      const delay = [350, 1000, 3000, 10000, 30000][attempt] ?? 60000;
      const retryAfter =
        status === 429 &&
        typeof error === 'object' &&
        error !== null &&
        'retryAfterMs' in error
          ? Number(error.retryAfterMs)
          : 0;
      // Do not overflow browser timers or run before an explicit retry due.
      if (!Number.isFinite(retryAfter) || retryAfter > 2147483647) throw error;
      await waitUntilActive(
        status === 429 ? Math.max(30000, delay, retryAfter) : delay,
        signal,
      );
    }
  }
}
