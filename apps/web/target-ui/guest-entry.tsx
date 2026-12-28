import { guestAlbumPath } from './content-links';
import './guest-studio.css';
import './access-page.css';
import { HomePage } from './home-page';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  guestAlbumAccessSchema,
  guestExchangeCapabilitiesSchema,
  guestExchangeRequestSchema,
  guestLoginPasswordSchema,
  guestEntryInfoSchema,
} from '@kino-pic/contracts';
import { Button } from '@kino-pic/ui';
import { KinoLogo } from './kino-logo';
import { StudioIcon } from './studio-icons';
import { z } from 'zod';
import { getGuestDownloadsPage } from './guest-downloads';

import {
  parseGuestEntryFragment,
  type GuestEntryCredential,
} from './guest-link';
export type { GuestEntryCredential } from './guest-link';

const guestExchangeResponseSchema = z
  .object({
    authenticated: z.literal(true),
    expiresAt: z.iso.datetime(),
  })
  .strict();
const guestDeniedResponseSchema = z
  .object({
    error: z.object({ code: z.literal('GUEST_ACCESS_REQUIRED') }).strict(),
  })
  .strict();

/**
 * Consume a bearer token only on the exact Guest entry route.
 *
 * main.tsx calls this once before rendering React. The fragment and any query
 * string are then removed from the address bar before the page can make API
 * requests or load further resources.
 */
export function consumeGuestEntryFragment(): GuestEntryCredential {
  if (typeof window === 'undefined') return { token: null, invalid: false };

  const isExactEntryRoute =
    /^(?:\/guest\/albums\/[^/]+\/enter|\/s\/[0-9a-z]{6,11})$/.test(
      window.location.pathname,
    );
  if (!isExactEntryRoute) return { token: null, invalid: false };

  const credential = parseGuestEntryFragment(window.location.hash);
  window.history.replaceState(null, '', window.location.pathname);
  return credential;
}

const guestDeniedMessage =
  '無法驗證目前提供的資訊。請確認完整連結與密碼，或向攝影師索取新的連結。';

type CapabilityState = 'loading' | 'enabled' | 'disabled' | 'unavailable';
type AttemptState = 'idle' | 'pending' | 'unknown' | 'denied' | 'success';
type AccessCheckState = 'idle' | 'checking' | 'denied' | 'failed';

export function GuestEntryPage({
  albumId,
  albumLinkId,
  credential,
}: {
  albumId: string;
  albumLinkId?: number;
  credential: GuestEntryCredential;
}) {
  const titleId = useId();
  const passwordId = useId();
  const albumIdIsValid = z.uuid().safeParse(albumId).success;
  const [capability, setCapability] = useState<CapabilityState>(
    albumIdIsValid ? 'loading' : 'unavailable',
  );
  const [retryKey, setRetryKey] = useState(0);
  const [entryResult, setEntryInfo] = useState<
    | { albumId: string; token: string; status: 'unavailable' | 'failed' }
    | {
        albumId: string;
        token: string;
        status: 'ready';
        passwordRequired: boolean;
      }
    | null
  >(null);
  const entryInfo =
    entryResult?.albumId === albumId && entryResult.token === credential.token
      ? entryResult
      : ({ status: 'loading' } as const);
  const submitLock = useRef(false);
  const allowNavigation = useRef(false);
  const beforeUnloadHandler = useRef<
    ((event: BeforeUnloadEvent) => void) | null
  >(null);
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState(credential.password ?? '');
  const [attemptState, setAttemptState] = useState<AttemptState>('idle');
  const [attemptMessage, setAttemptMessage] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [accessCheckState, setAccessCheckState] =
    useState<AccessCheckState>('idle');
  const [accessMessage, setAccessMessage] = useState('');

  useEffect(() => {
    if (!albumIdIsValid) return;

    const controller = new AbortController();
    void fetch('/api/guest/capabilities', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('CAPABILITIES_UNAVAILABLE');
        const body: unknown = await response.json();
        const parsed = guestExchangeCapabilitiesSchema.safeParse(body);
        if (!parsed.success) throw new Error('CAPABILITIES_UNAVAILABLE');
        if (controller.signal.aborted) return;
        setCapability(parsed.data.exchangeEnabled ? 'enabled' : 'disabled');
      })
      .catch(() => {
        if (!controller.signal.aborted) setCapability('unavailable');
      });
    return () => controller.abort();
  }, [albumIdIsValid, retryKey]);

  useEffect(() => {
    if (
      !albumIdIsValid ||
      !credential.token ||
      credential.invalid ||
      capability !== 'enabled'
    )
      return;
    const controller = new AbortController();
    const token = credential.token;
    void fetch('/api/guest/entry-info', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ albumId, token: credential.token }),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status >= 400 && response.status < 500) {
          if (!controller.signal.aborted)
            setEntryInfo({ albumId, token, status: 'unavailable' });
          return;
        }
        if (!response.ok) throw new Error('ENTRY_UNAVAILABLE');
        const info = guestEntryInfoSchema.parse(await response.json());
        if (!controller.signal.aborted)
          setEntryInfo({ albumId, token, status: 'ready', ...info });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setEntryInfo({ albumId, token, status: 'failed' });
      });
    return () => controller.abort();
  }, [
    albumId,
    albumIdIsValid,
    capability,
    credential.token,
    credential.invalid,
    retryKey,
  ]);

  useEffect(() => {
    if (attemptState !== 'pending' && attemptState !== 'unknown') return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (allowNavigation.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    beforeUnloadHandler.current = warnBeforeLeaving;
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => {
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      if (beforeUnloadHandler.current === warnBeforeLeaving)
        beforeUnloadHandler.current = null;
    };
  }, [attemptState]);

  function navigateToAuthorizedAlbum() {
    allowNavigation.current = true;
    const handler = beforeUnloadHandler.current;
    if (handler !== null) {
      window.removeEventListener('beforeunload', handler);
      beforeUnloadHandler.current = null;
    }
    window.location.replace(
      albumLinkId
        ? guestAlbumPath(albumLinkId)
        : '/guest/albums/' + encodeURIComponent(albumId),
    );
  }

  async function submitExchange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !albumIdIsValid ||
      credential.invalid ||
      !credential.token ||
      capability !== 'enabled' ||
      entryInfo.status !== 'ready' ||
      attemptState === 'pending' ||
      attemptState === 'unknown' ||
      attemptState === 'success' ||
      submitLock.current
    ) {
      return;
    }

    setFormMessage('');
    setAttemptMessage('');
    if (
      password.length > 0 &&
      !guestLoginPasswordSchema.safeParse(password).success
    ) {
      setFormMessage('密碼長度或格式不符合要求，請確認後再送出。');
      return;
    }

    let requestId: string;
    try {
      requestId = crypto.randomUUID();
    } catch {
      setFormMessage('目前無法建立安全的登入要求，請重新載入後再試。');
      return;
    }

    const candidate = {
      requestId,
      token: credential.token,
      ...(entryInfo.passwordRequired && password.length > 0
        ? { password }
        : {}),
    };
    const parsedRequest = guestExchangeRequestSchema.safeParse(candidate);
    if (!parsedRequest.success) {
      setFormMessage('目前無法準備登入，請重新開啟分享連結。');
      return;
    }

    submitLock.current = true;
    setAttemptState('pending');
    try {
      const response = await fetch('/api/guest/exchange', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(parsedRequest.data),
      });

      if (response.status === 401) {
        const body: unknown = await response.json().catch(() => null);
        if (guestDeniedResponseSchema.safeParse(body).success) {
          submitLock.current = false;
          setPassword('');
          setAttemptState('denied');
          setAttemptMessage(guestDeniedMessage);
          return;
        }
        setAttemptState('unknown');
        setAttemptMessage('登入結果尚未確認，請先按「確認登入狀態」。');
        return;
      }

      if (response.status >= 500) {
        setAttemptState('unknown');
        setAttemptMessage('登入結果尚未確認，請先按「確認登入狀態」。');
        return;
      }

      if (response.status >= 400 && response.status < 500) {
        submitLock.current = false;
        setPassword('');
        setAttemptState('denied');
        setAttemptMessage(guestDeniedMessage);
        return;
      }

      if (response.status !== 200) {
        setAttemptState('unknown');
        setAttemptMessage('登入結果尚未確認，請先按「確認登入狀態」。');
        return;
      }

      const body: unknown = await response.json().catch(() => null);
      const parsedResponse = guestExchangeResponseSchema.safeParse(body);
      if (!parsedResponse.success) {
        setAttemptState('unknown');
        setAttemptMessage('登入結果尚未確認，請先按「確認登入狀態」。');
        return;
      }

      setPassword('');
      setAttemptState('success');
      navigateToAuthorizedAlbum();
    } catch {
      setAttemptState('unknown');
      setAttemptMessage('登入結果尚未確認，請先按「確認登入狀態」。');
    }
  }

  async function checkCurrentAccess() {
    if (
      !albumIdIsValid ||
      accessCheckState === 'checking' ||
      attemptState === 'success'
    ) {
      return;
    }
    setAccessCheckState('checking');
    setAccessMessage('');
    try {
      const response = await fetch(
        '/api/guest/albums/' + encodeURIComponent(albumId) + '/access',
        {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: { Accept: 'application/json' },
        },
      );
      if (response.status === 401) {
        try {
          const downloads = await getGuestDownloadsPage(albumId);
          const hasDownloadPermission =
            downloads.access.permissions.can_download_preview ||
            downloads.access.permissions.can_download_original;
          if (
            hasDownloadPermission &&
            Date.parse(downloads.access.expiresAt) > Date.now()
          ) {
            setPassword('');
            setAttemptState('success');
            navigateToAuthorizedAlbum();
            return;
          }
        } catch {
          // The download catalogue is an independent optional authorization path.
          // Keep the existing access-denied recovery when it is unavailable.
        }
        setAccessCheckState('denied');
        setAccessMessage(
          '請重新開啟攝影師提供的完整連結；若仍無法進入，請聯絡攝影師。',
        );
        return;
      }
      if (!response.ok) throw new Error('ACCESS_CHECK_UNAVAILABLE');

      const body: unknown = await response.json();
      const parsed = z
        .object({ access: guestAlbumAccessSchema })
        .strict()
        .safeParse(body);
      if (
        !parsed.success ||
        parsed.data.access.albumId !== albumId ||
        parsed.data.access.permissions.can_view !== true
      ) {
        throw new Error('ACCESS_CHECK_UNAVAILABLE');
      }

      setPassword('');
      setAttemptState('success');
      navigateToAuthorizedAlbum();
    } catch {
      setAccessCheckState('failed');
      setAccessMessage('暫時無法確認登入狀態，請稍後再試。');
    } finally {
      setAccessCheckState((current) =>
        current === 'checking' ? 'idle' : current,
      );
    }
  }

  const hasCredential = credential.token !== null && !credential.invalid;
  const canSubmit =
    albumIdIsValid &&
    hasCredential &&
    capability === 'enabled' &&
    entryInfo.status === 'ready' &&
    attemptState !== 'pending' &&
    attemptState !== 'unknown' &&
    attemptState !== 'success';
  const showAccessCheck =
    !credential.token || credential.invalid || attemptState === 'unknown';

  function retryEntry() {
    setCapability('loading');
    setEntryInfo(null);
    setRetryKey((key) => key + 1);
  }
  if (
    hasCredential &&
    capability === 'enabled' &&
    entryInfo.status === 'unavailable'
  )
    return <HomePage notice={guestDeniedMessage} />;

  return (
    <main className="guest-studio guest-entry kino-access-page">
      <section
        aria-labelledby={titleId}
        className="guest-entry-card kino-access-card"
      >
        <div className="kino-access-brand">
          <KinoLogo className="kino-access-logo" /> <span>Kino Pick</span>
        </div>
        <h1 id={titleId} className="kino-access-title">
          開啟受邀相簿
        </h1>
        <p className="kino-access-lead">
          使用攝影師提供的分享連結進入。不用註冊，即可挑選與查看照片。
        </p>

        {!albumIdIsValid && (
          <p
            role="alert"
            className="mt-5 rounded-md bg-amber-50 p-3 text-sm text-amber-900"
          >
            找不到這個相簿入口。請重新開啟攝影師提供的連結。
          </p>
        )}

        {credential.invalid && (
          <p
            role="alert"
            className="mt-5 rounded-md bg-amber-50 p-3 text-sm text-amber-900"
          >
            邀請連結格式無法辨識。請重新開啟攝影師提供的完整邀請連結。
          </p>
        )}

        {!credential.token && !credential.invalid && (
          <p
            role="status"
            className="mt-5 rounded-md bg-stone-100 p-3 text-sm leading-6 text-stone-700"
          >
            請開啟攝影師提供的完整連結，或按「確認登入狀態」繼續。
          </p>
        )}

        {hasCredential && capability === 'loading' && (
          <p role="status" className="mt-5 text-sm text-stone-600">
            正在確認訪客入口…
          </p>
        )}

        {capability === 'disabled' && (
          <p
            role="alert"
            className="mt-5 rounded-md bg-amber-50 p-3 text-sm leading-6 text-amber-900"
          >
            此連結目前無法使用，請稍後再試或聯絡攝影師。
          </p>
        )}

        {capability === 'unavailable' && albumIdIsValid && (
          <p
            role="alert"
            className="mt-5 rounded-md bg-amber-50 p-3 text-sm leading-6 text-amber-900"
          >
            目前無法確認訪客入口是否可用，請稍後再試。
            <button
              type="button"
              className="kino-access-back"
              onClick={retryEntry}
            >
              再試一次
            </button>
          </p>
        )}

        {hasCredential &&
          capability === 'enabled' &&
          entryInfo.status === 'loading' && (
            <p role="status" className="mt-5 text-sm text-stone-600">
              正在準備相簿…
            </p>
          )}
        {hasCredential &&
          capability === 'enabled' &&
          entryInfo.status === 'failed' && (
            <div role="alert" className="kino-access-error">
              <p>暫時無法連線。請再試一次。</p>
              <Button type="button" variant="outline" onClick={retryEntry}>
                再試一次
              </Button>
            </div>
          )}
        {hasCredential &&
          capability === 'enabled' &&
          entryInfo.status === 'ready' && (
            <form
              className="guest-entry-form mt-6 space-y-4"
              onSubmit={submitExchange}
            >
              {entryInfo.passwordRequired && (
                <div>
                  <label
                    htmlFor={passwordId}
                    className="mb-1.5 block text-sm font-medium text-stone-800"
                  >
                    邀請密碼
                  </label>
                  <div className="kino-access-password">
                    <input
                      id={passwordId}
                      type={showPassword ? 'text' : 'password'}
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      value={password}
                      required
                      autoComplete="off"
                      disabled={!canSubmit}
                      onChange={(event) =>
                        setPassword(event.currentTarget.value)
                      }
                      className="min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-base text-stone-900 shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-amber-700 disabled:bg-stone-100"
                      aria-describedby="guest-entry-password-help"
                    />
                    <button
                      type="button"
                      className="kino-access-password-toggle"
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((value) => !value)}
                    >
                      <StudioIcon name="eye" width={16} height={16} />
                      {showPassword ? '隱藏密碼' : '顯示密碼'}
                    </button>
                  </div>
                  <p
                    id="guest-entry-password-help"
                    className="mt-1 text-xs leading-5 text-stone-500"
                  >
                    輸入攝影師提供的密碼。
                  </p>
                </div>
              )}

              {formMessage && (
                <p role="alert" className="text-sm text-red-800">
                  {formMessage}
                </p>
              )}

              {attemptMessage && (
                <p
                  role="alert"
                  className={
                    attemptState === 'unknown'
                      ? 'rounded-md bg-amber-50 p-3 text-sm leading-6 text-amber-950'
                      : 'rounded-md bg-red-50 p-3 text-sm leading-6 text-red-900'
                  }
                >
                  {attemptMessage}
                </p>
              )}

              <Button
                type="submit"
                disabled={!canSubmit}
                className="guest-primary-action w-full"
              >
                {attemptState === 'pending' ? '正在確認…' : '進入相簿'}
              </Button>

              {attemptState === 'unknown' && (
                <p className="text-sm leading-6 text-stone-700">
                  請先確認登入狀態，避免重複登入。
                </p>
              )}
            </form>
          )}

        {attemptMessage && !hasCredential && (
          <p
            role="alert"
            className="mt-5 rounded-md bg-amber-50 p-3 text-sm leading-6 text-amber-950"
          >
            {attemptMessage}
          </p>
        )}

        {showAccessCheck && albumIdIsValid && (
          <div className="mt-6 border-t border-stone-200 pt-5">
            {accessMessage && (
              <p
                role={accessCheckState === 'denied' ? 'alert' : 'status'}
                className="mb-3 rounded-md bg-stone-100 p-3 text-sm leading-6 text-stone-700"
              >
                {accessMessage}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={accessCheckState === 'checking'}
              onClick={() => void checkCurrentAccess()}
            >
              {accessCheckState === 'checking' ? '正在檢查…' : '確認登入狀態'}
            </Button>
          </div>
        )}
        {attemptState !== 'pending' && attemptState !== 'unknown' && (
          <a className="kino-access-back" href="/">
            重新輸入相簿連結
          </a>
        )}
      </section>
    </main>
  );
}
