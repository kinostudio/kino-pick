import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canonicalizeShortContentLocation,
  guestLinkFailureNotice,
  navigateGuestLinkTarget,
  normalizeShortContentPath,
  readGuestLinkLookup,
} from '../../apps/web/target-ui/guest-short-entry';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function prepare() {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  );
  vi.stubGlobal('window', new EventTarget());
  return new AbortController();
}

describe('short guest link recovery', () => {
  it('retries an idempotent lookup three times and resolves on the fourth', async () => {
    const controller = prepare();
    const lookup = vi.fn(async () => new Response(null, { status: 503 }));
    lookup.mockResolvedValueOnce(new Response(null, { status: 503 }));
    lookup.mockResolvedValueOnce(new Response(null, { status: 503 }));
    lookup.mockResolvedValueOnce(new Response(null, { status: 503 }));
    lookup.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const result = readGuestLinkLookup(lookup, controller.signal);
    await vi.runAllTimersAsync();
    expect((await result).status).toBe(200);
    expect(lookup).toHaveBeenCalledTimes(4);
  });
  it('stops on repeated outage without false 404', async () => {
    const controller = prepare();
    const lookup = vi.fn(async () => new Response(null, { status: 503 }));
    const result = expect(
      readGuestLinkLookup(lookup, controller.signal),
    ).rejects.toMatchObject({ statusCode: 503 });
    await vi.runAllTimersAsync();
    await result;
    expect(lookup).toHaveBeenCalledTimes(4);
    expect(guestLinkFailureNotice(503)).toContain('暫時無法載入');
  });
  it.each([400, 401, 403, 404])(
    'does not retry or disclose invite validity for %s',
    async (status) => {
      const controller = prepare();
      const lookup = vi.fn(async () => new Response(null, { status }));
      expect(
        (await readGuestLinkLookup(lookup, controller.signal)).status,
      ).toBe(status);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(guestLinkFailureNotice(status)).toBe(guestLinkFailureNotice(401));
    },
  );
  it('does not repeat server rate limits', async () => {
    const controller = prepare();
    const response = new Response(null, {
      status: 429,
      headers: { 'Retry-After': '120' },
    });
    const lookup = vi.fn(async () => response);
    expect(await readGuestLinkLookup(lookup, controller.signal)).toBe(response);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(guestLinkFailureNotice(429)).toContain('稍後');
  });
  it('expires a lookup that never returns headers', async () => {
    const controller = new AbortController();
    const lookup = vi.fn(
      (signal: AbortSignal) =>
        new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    await expect(
      readGuestLinkLookup(lookup, controller.signal, 15),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(lookup).toHaveBeenCalledTimes(1);
  });
  it('honors cancellation even if the lookup returns after abort', async () => {
    const controller = new AbortController();
    const lookup = vi.fn(async () => {
      controller.abort();
      return new Response('{}');
    });
    await expect(
      readGuestLinkLookup(lookup, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(lookup).toHaveBeenCalledTimes(1);
  });
  it('preserves owner query and guest fragment during canonicalization until startup consumes the latter', () => {
    const history = { replaceState: vi.fn() };
    canonicalizeShortContentLocation(
      { pathname: '/a/000001/', search: '?view=grid', hash: '#section' },
      history,
    );
    expect(history.replaceState).toHaveBeenLastCalledWith(
      null,
      '',
      '/a/000001?view=grid#section',
    );
    canonicalizeShortContentLocation(
      { pathname: '/s/000001/', search: '', hash: '#token=' + 'a'.repeat(64) },
      history,
    );
    expect(history.replaceState).toHaveBeenLastCalledWith(
      null,
      '',
      '/s/000001#token=' + 'a'.repeat(64),
    );
  });
  it('aborts before another lookup', async () => {
    const controller = prepare();
    const lookup = vi.fn(async () => new Response(null, { status: 503 }));
    const result = expect(
      readGuestLinkLookup(lookup, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await result;
    await vi.runAllTimersAsync();
    expect(lookup).toHaveBeenCalledTimes(1);
  });
  it('restarts document startup for a corrected invite pasted on the same short route', () => {
    const href = 'https://pick.example/s/000001';
    const fresh = href + '#token=' + 'a'.repeat(64);
    const location = { href, assign: vi.fn(), reload: vi.fn() };
    const history = { replaceState: vi.fn() };
    navigateGuestLinkTarget(fresh, location, history);
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      '',
      fresh,
    );
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(location.assign).not.toHaveBeenCalled();
    expect(history.replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      location.reload.mock.invocationCallOrder[0]!,
    );
  });
  it('normal navigation for a different path, never off-site', () => {
    const location = {
      href: 'https://pick.example/',
      assign: vi.fn(),
      reload: vi.fn(),
    };
    const history = { replaceState: vi.fn() };
    const fresh = 'https://pick.example/s/000001#token=' + 'a'.repeat(64);
    navigateGuestLinkTarget(fresh, location, history);
    expect(location.assign).toHaveBeenCalledExactlyOnceWith(fresh);
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(location.reload).not.toHaveBeenCalled();
    expect(() =>
      navigateGuestLinkTarget(
        fresh.replace('pick.example', 'other.example'),
        location,
        history,
      ),
    ).toThrow('INVALID_SHARE_LINK');
    expect(location.assign).toHaveBeenCalledTimes(1);
  });
  it('canonicalizes only supported content routes with trailing slash', () => {
    for (const path of [
      '/a/000001',
      '/p/000001',
      '/s/000001',
      '/s/p/000001',
      '/s/000001/history',
      '/s/000001/albums',
      '/s/000001/shared/00000000-0000-4000-8000-000000000001',
    ]) {
      expect(normalizeShortContentPath(path + '/')).toBe(path);
    }
    for (const path of [
      '/s/123/',
      '/s/000001//',
      '/s/p/000001/history/',
      '/dashboard/',
      '/api/guest/links/album/000001/',
    ]) {
      expect(normalizeShortContentPath(path)).toBe(path);
    }
  });
});
