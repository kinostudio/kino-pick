/** Short, stable navigation aliases. These are not authorization credentials. */
export function contentLinkCode(id: number): string {
  if (!Number.isSafeInteger(id) || id < 1)
    throw new Error('INVALID_CONTENT_LINK');
  return id.toString(36).padStart(6, '0');
}

export function parseContentLinkCode(code: string): number | null {
  if (!/^[0-9a-z]{6,11}$/.test(code)) return null;
  const id = Number.parseInt(code, 36);
  return Number.isSafeInteger(id) && id > 0 && contentLinkCode(id) === code
    ? id
    : null;
}
