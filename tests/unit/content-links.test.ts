import { describe, expect, it } from 'vitest';
import {
  contentLinkCode,
  parseContentLinkCode,
} from '../../packages/contracts/src/content-links';
import {
  compactGuestToken,
  guestShareUrl,
  parseGuestEntryFragment,
  appendGuestLinkPassword,
  isGuestEntryPath,
} from '../../apps/web/target-ui/guest-link';

describe('short navigation links', () => {
  it('encodes stable numeric locators without ambiguity and grows when needed', () => {
    for (const id of [1, 99, 100_000, 36 ** 6, Number.MAX_SAFE_INTEGER]) {
      const code = contentLinkCode(id);
      expect(parseContentLinkCode(code)).toBe(id);
      expect(code).toMatch(/^[0-9a-z]{6,11}$/);
    }
    for (const code of [
      '000000',
      '1',
      '0000011!',
      '00001A',
      '0000001',
      'zzzzzzzzzzz',
    ])
      expect(parseContentLinkCode(code)).toBeNull();
  });
  it('shortens the address while preserving all 256 bearer bits and password handling', () => {
    const token = '0123456789abcdef'.repeat(4);
    const compact = compactGuestToken(token);
    expect(compact).toHaveLength(43);
    const url = new URL(
      guestShareUrl(
        'https://pick.kinostudio.tw',
        { id: 'unused', linkId: 19 },
        token,
      ),
    );
    expect(url.pathname).toBe('/s/00000j');
    expect(isGuestEntryPath(url.pathname)).toBe(true);
    expect(parseGuestEntryFragment(url.hash)).toEqual({
      token,
      invalid: false,
    });
    expect(
      parseGuestEntryFragment(
        new URL(appendGuestLinkPassword(url.href, '12345')).hash,
      ),
    ).toEqual({ token, password: '12345', invalid: false });
    expect(parseGuestEntryFragment('#' + compact.slice(1)).invalid).toBe(true);
  });
});
