import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasPotentialAlbumRecovery } from '../../apps/web/target-ui/owner-journal-recovery.ts';

const album = 'album';
const prefix = 'kino-pic:owner-comments:v1:';
const matches = (scope: string) => scope.endsWith(':' + album);
function storage(keys: string[]) {
  vi.stubGlobal('window', {
    sessionStorage: {
      length: keys.length,
      key: (index: number) => keys[index] ?? null,
      getItem: () => {
        throw new Error('must not read payload');
      },
    },
  });
}
afterEach(() => vi.unstubAllGlobals());

describe('possible owner journal recovery before identity hydration', () => {
  it('does not block normal album reads with no recovery key', () => {
    storage([prefix + 'owner:other-album', 'unrelated:owner:album']);
    expect(hasPotentialAlbumRecovery(album, prefix, new Map(), matches)).toBe(
      false,
    );
  });
  it('blocks a persisted key for the current album without reading payload', () => {
    storage([prefix + 'owner:' + album]);
    expect(hasPotentialAlbumRecovery(album, prefix, new Map(), matches)).toBe(
      true,
    );
  });
  it('blocks possible in-memory recovery and inaccessible storage', () => {
    storage([]);
    expect(
      hasPotentialAlbumRecovery(
        album,
        prefix,
        new Map([['owner:album', { kind: 'blocked' }]]),
        matches,
      ),
    ).toBe(true);
    vi.stubGlobal('window', {
      get sessionStorage() {
        throw new Error('denied');
      },
    });
    expect(hasPotentialAlbumRecovery(album, prefix, new Map(), matches)).toBe(
      true,
    );
  });
});
