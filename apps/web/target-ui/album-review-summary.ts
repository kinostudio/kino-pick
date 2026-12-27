import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';

const reviewSummaryPage = z.object({
  hasSubmission: z.boolean(),
  hasShare: z.boolean(),
  photos: z.record(
    z.uuid(),
    z.object({
      selected: z.boolean(),
      commentCount: z.number().int().nonnegative(),
      delivered: z.boolean(),
    }),
  ),
  nextCursor: z.uuid().nullable(),
});

type ReviewSummaryPage = z.infer<typeof reviewSummaryPage>;
export type AlbumReviewSummary = Omit<ReviewSummaryPage, 'nextCursor'>;

export function useAlbumReviewSummary(albumId: string, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<{
    albumId: string;
    data: AlbumReviewSummary | null;
    failed: boolean;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  const requestKey = `${albumId}:${enabled}:${revision}`;
  const [previousRequestKey, setPreviousRequestKey] = useState(requestKey);
  if (previousRequestKey !== requestKey) {
    setPreviousRequestKey(requestKey);
    if (enabled && snapshot)
      setSnapshot(
        snapshot.albumId === albumId ? { ...snapshot, failed: false } : null,
      );
  }

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const photos: AlbumReviewSummary['photos'] = {};
        const seen = new Set<string>();
        let cursor: string | null = null;
        let page: ReviewSummaryPage;
        do {
          const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
          const response = await fetch(
            '/api/v1/albums/' +
              encodeURIComponent(albumId) +
              '/review-summary' +
              query,
            { cache: 'no-store', signal: controller.signal },
          );
          if (!response.ok) throw new Error('Review summary unavailable');
          page = reviewSummaryPage.parse(await response.json());
          Object.assign(photos, page.photos);
          cursor = page.nextCursor;
          if (cursor !== null) {
            if (seen.has(cursor))
              throw new Error('Repeated review summary cursor');
            seen.add(cursor);
          }
        } while (cursor !== null);
        if (!controller.signal.aborted)
          setSnapshot({
            albumId,
            data: {
              photos,
              hasShare: page.hasShare,
              hasSubmission: page.hasSubmission,
            },
            failed: false,
          });
      } catch {
        if (!controller.signal.aborted)
          setSnapshot((current) => ({
            albumId,
            data: current?.albumId === albumId ? current.data : null,
            failed: true,
          }));
      }
    })();
    return () => controller.abort();
  }, [albumId, enabled, revision]);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('focus', reload);
    window.addEventListener('kino-pic:refresh', reload);
    return () => {
      window.removeEventListener('focus', reload);
      window.removeEventListener('kino-pic:refresh', reload);
    };
  }, [enabled, reload]);

  return {
    data: enabled && snapshot?.albumId === albumId ? snapshot.data : null,
    failed: enabled && snapshot?.albumId === albumId && snapshot.failed,
    reload,
  };
}
