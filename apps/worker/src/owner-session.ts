import { configuration, type WorkerEnv } from './config';

/**
 * One-query fast path for the common case: a validly signed Better Auth
 * session cookie whose session is unexpired and belongs to the enabled Owner.
 * It can only admit. Every other outcome returns null, and the caller falls
 * back to Better Auth plus the separate Owner check, which alone decide
 * between 401 and 403.
 */
export async function enabledOwnerSession(
  env: WorkerEnv,
  cookieHeader: string | undefined,
): Promise<{ userId: string; sessionId: string } | null> {
  const secure = configuration(env).APP_ENV !== 'local';
  const prefix = (secure ? '__Secure-' : '') + 'kino-owner.session_token=';
  const cookies = (cookieHeader ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix));
  if (cookies.length !== 1 || !env.BETTER_AUTH_SECRET) return null;
  let value: string;
  try {
    value = decodeURIComponent(cookies[0]!.slice(prefix.length));
  } catch {
    return null;
  }
  const dot = value.lastIndexOf('.');
  const token = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  if (dot < 1 || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return null;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.BETTER_AUTH_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    Uint8Array.from(atob(signature), (char) => char.charCodeAt(0)),
    encoder.encode(token),
  );
  if (!valid) return null;
  return env.DB.prepare(
    `SELECT s.id AS sessionId,s.userId AS userId FROM owner_sessions s
    JOIN users u ON u.id=s.userId
    JOIN owners o ON o.user_id=s.userId AND o.enabled=1
    WHERE s.token=? AND s.expiresAt>?`,
  )
    .bind(token, Date.now())
    .first<{ userId: string; sessionId: string }>();
}
