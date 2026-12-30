import { readGuestWithRecovery } from './guest-read-recovery';

// These lookups only resolve an invite or existing session. Never pass the
// guest exchange or another mutation to this helper.
export async function readGuestLinkLookup(
  lookup: (signal: AbortSignal) => Promise<Response>,
  signal: AbortSignal,
  timeoutMs = 12000,
): Promise<Response> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  return readGuestWithRecovery(
    async () => {
      const response = await lookup(deadline);
      deadline.throwIfAborted();
      // Honor server rate limits: never replay a 429 at this entry point.
      if ([408, 500, 502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        throw Object.assign(new Error('SERVICE_UNAVAILABLE'), {
          statusCode: response.status,
        });
      }
      return response;
    },
    deadline,
    undefined,
    4,
  );
}

// Do not distinguish missing, expired, invalid or unauthorized invitations.
export function guestLinkFailureNotice(status: number): string {
  if (status === 429) return '目前請求較多。請稍後重新開啟完整連結。';
  return status >= 400 && status < 500 && status !== 408 && status !== 429
    ? '無法驗證相簿連結。請確認攝影師傳送的完整連結與密碼。'
    : '相簿暫時無法載入。請稍後重新開啟完整連結。';
}

export function normalizeShortContentPath(path: string): string {
  return /^(?:\/(?:a|p)\/[0-9a-z]{6,11}|\/s\/(?:p\/[0-9a-z]{6,11}|[0-9a-z]{6,11}(?:\/(?:albums|history|shared\/[0-9a-f-]{36}))?))\/$/.test(
    path,
  )
    ? path.slice(0, -1)
    : path;
}

export function canonicalizeShortContentLocation(
  location: Pick<Location, 'pathname' | 'search' | 'hash'> = window.location,
  history: Pick<History, 'replaceState'> = window.history,
): void {
  const path = normalizeShortContentPath(location.pathname);
  if (path !== location.pathname)
    history.replaceState(null, '', path + location.search + location.hash);
}

/** A same-document hash navigation cannot run startup's fragment consumer. */
export function navigateGuestLinkTarget(
  target: string,
  location: Pick<Location, 'href' | 'assign' | 'reload'> = window.location,
  history: Pick<History, 'replaceState'> = window.history,
): void {
  const next = new URL(target);
  const current = new URL(location.href);
  if (next.origin !== current.origin) throw new Error('INVALID_SHARE_LINK');
  if (next.pathname === current.pathname && next.search === current.search) {
    // Set the validated fragment synchronously, then force document startup to
    // consume and remove it. Tokens remain fragments, not request URLs.
    history.replaceState(null, '', next.href);
    location.reload();
  } else {
    location.assign(next.href);
  }
}
