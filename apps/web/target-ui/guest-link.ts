import { contentLinkCode } from '../../../packages/contracts/src/content-links';
import { z } from 'zod';
import { guestLoginPasswordSchema } from '../../../packages/contracts/src/guest-access';

export type GuestEntryCredential = {
  token: string | null;
  invalid: boolean;
  password?: string;
};

export function parseGuestEntryFragment(
  fragment: string,
): GuestEntryCredential {
  if (!fragment) return { token: null, invalid: false };
  const match =
    /^#(?:token=([a-f0-9]{64})|([A-Za-z0-9_-]{43}))(?:&password=([^&]+))?$/.exec(
      fragment,
    );
  const token = match?.[1] ?? (match?.[2] ? expandGuestToken(match[2]) : null);
  if (!match || !token) return { token: null, invalid: true };
  if (match[3] === undefined) return { token, invalid: false };
  try {
    const password = decodeURIComponent(match[3]);
    if (!guestLoginPasswordSchema.safeParse(password).success)
      return { token: null, invalid: true };
    return { token, invalid: false, password };
  } catch {
    return { token: null, invalid: true };
  }
}

export function isGuestEntryPath(pathname: string): boolean {
  const albumId = /^\/guest\/albums\/([^/]+)\/enter$/.exec(pathname)?.[1];
  return (
    z.uuid().safeParse(albumId).success ||
    /^\/s\/[0-9a-z]{6,11}$/.test(pathname)
  );
}

export function appendGuestLinkPassword(url: string, password: string): string {
  const parsed = new URL(url);
  if (
    !['https:', 'http:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    !isGuestEntryPath(parsed.pathname) ||
    !/^#(?:token=[a-f0-9]{64}|[A-Za-z0-9_-]{43})$/.test(parsed.hash)
  )
    throw new Error('INVALID_SHARE_LINK');
  guestLoginPasswordSchema.parse(password);
  parsed.hash += '&password=' + encodeURIComponent(password);
  return parsed.href;
}

// Base64url shortens the existing 256-bit bearer without reducing entropy.
export function compactGuestToken(token: string): string {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('INVALID_SHARE_LINK');
  return btoa(
    String.fromCharCode(
      ...token.match(/../g)!.map((byte) => Number.parseInt(byte, 16)),
    ),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
function expandGuestToken(compact: string): string | null {
  try {
    const token = Array.from(
      atob(compact.replaceAll('-', '+').replaceAll('_', '/') + '='),
      (char) => char.charCodeAt(0).toString(16).padStart(2, '0'),
    ).join('');
    return token.length === 64 && compactGuestToken(token) === compact
      ? token
      : null;
  } catch {
    return null;
  }
}
export function guestShareUrl(
  origin: string,
  album: { id: string; linkId?: number | undefined },
  token: string,
) {
  if (album.linkId)
    return `${origin}/s/${contentLinkCode(album.linkId)}#${compactGuestToken(token)}`;
  return `${origin}/guest/albums/${album.id}/enter#token=${token}`;
}
