import { describe, expect, it } from 'vitest';
import { guestLinkTarget } from '../../apps/web/target-ui/home-page';

const origin = 'https://pick.kinostudio.tw';
const link = `${origin}/guest/albums/a1/enter#token=${'a'.repeat(64)}`;

describe('guestLinkTarget', () => {
  it('accepts a full link from this site and adds the password', () => {
    expect(guestLinkTarget(` ${link} `, '', origin)).toBe(link);
    expect(guestLinkTarget(link, '12345', origin)).toBe(
      link + '&password=12345',
    );
  });
  it('rejects other sites, truncated links and plain text', () => {
    for (const bad of [
      link.replace('kinostudio', 'example'),
      link.slice(0, -10),
      `${origin}/dashboard`,
      '482913',
      '',
    ])
      expect(() => guestLinkTarget(bad, '', origin)).toThrow();
  });
});
