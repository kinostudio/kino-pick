import { describe, expect, it } from 'vitest';
import {
  GallerySortSelect,
  sortGalleryPhotos,
} from '../../apps/web/target-ui/gallery-sort';
import type { GalleryPhoto } from '../../packages/contracts/src/gallery';

const photo = (
  filename: string,
  day: number,
  isPinned = false,
): GalleryPhoto => ({
  filename,
  id: filename,
  versionId: filename,
  width: null,
  height: null,
  thumbnailUrl: null,
  previewUrl: null,
  processing: 'succeeded',
  createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
  isPinned,
});

describe('gallery sorting for loaded photos', () => {
  const input = [photo('c3', 2), photo('c12', 1), photo('pinned', 3, true)];
  for (const [sort, expected] of [
    ['filename', ['pinned', 'c3', 'c12']],
    ['filename-desc', ['pinned', 'c12', 'c3']],
    ['oldest', ['pinned', 'c12', 'c3']],
    ['newest', ['pinned', 'c3', 'c12']],
  ] as const) {
    it(sort, () => {
      expect(sortGalleryPhotos(input, sort).map((p) => p.filename)).toEqual(
        expected,
      );
      expect(input[0]?.filename).toBe('c3');
    });
  }
});

describe('gallery sort accessibility', () => {
  it.each([
    [true, '排序已載入照片'],
    [false, '照片排序'],
  ] as const)(
    'keeps the scope in the accessible name only (%s)',
    (hasMore, name) => {
      const select = GallerySortSelect({
        value: 'oldest',
        onChange: () => {},
        hasMore,
      });
      expect(select.type).toBe('select');
      expect(select.props['aria-label']).toBe(name);
      expect(select.props.title).toBeUndefined();
    },
  );
});
