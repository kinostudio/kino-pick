import { readGuestWithRecovery } from './guest-read-recovery';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { guestAlbumAccessSchema } from '@kino-pic/contracts';

const responseSchema = z.object({ access: guestAlbumAccessSchema }).strict();

// The expiry and available lightbox panels use the same invitation read.
export function useGuestAlbumAccess(albumId: string) {
  const [value, setValue] = useState<z.infer<
    typeof guestAlbumAccessSchema
  > | null>(null);
  useEffect(() => {
    const controller = new AbortController(),
      { signal } = controller;
    void readGuestWithRecovery(async () => {
      const response = await fetch(
        '/api/guest/albums/' + encodeURIComponent(albumId) + '/access',
        { credentials: 'same-origin', cache: 'no-store', signal },
      );
      if (!response.ok)
        throw Object.assign(new Error('Access unavailable'), {
          statusCode: response.status,
        });
      return responseSchema.parse(await response.json()).access;
    }, signal)
      .then((access) => {
        if (!signal.aborted && access.albumId === albumId) setValue(access);
      })
      .catch(() => {
        if (!signal.aborted) setValue(null);
      });
    return () => controller.abort();
  }, [albumId]);
  return value?.albumId === albumId ? value : null;
}

export function GuestExpiry({ expiry }: { expiry: string | null | undefined }) {
  if (!expiry) return null;
  return (
    <p className="guest-share-expiry text-xs text-stone-600">
      有效至{' '}
      <time dateTime={expiry}>
        {new Intl.DateTimeFormat('zh-TW', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(expiry))}
      </time>
    </p>
  );
}
