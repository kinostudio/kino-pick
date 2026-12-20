import { useEffect, useState, type ReactNode } from 'react';
import { guestAlbumHeadingSchema } from '../../../packages/contracts/src/guest-heading';
import { KinoLogo } from './kino-logo';
import './guest-album-hero.css';

type Heading = ReturnType<typeof guestAlbumHeadingSchema.parse>;

/**
 * Cover picture with the project and album names. It is decoration around the
 * gallery: if the names cannot be read, the photos still work.
 */
export function GuestAlbumHero({
  albumId,
  fallbackSrc,
  actions,
  meta,
  title,
}: {
  albumId: string;
  fallbackSrc: string | null;
  actions: ReactNode;
  meta: ReactNode;
  title: string;
}) {
  const [heading, setHeading] = useState<Heading | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(
      '/api/guest/albums/' + encodeURIComponent(albumId) + '/heading',
      {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        if (!response.ok) return;
        const parsed = guestAlbumHeadingSchema.safeParse(await response.json());
        if (parsed.success) setHeading(parsed.data);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [albumId]);

  const chosen =
    heading?.cover && !coverFailed
      ? `/api/guest/photos/${heading.cover.photoId}/versions/${heading.cover.versionId}/assets/preview`
      : null;
  const source = chosen ?? (heading ? fallbackSrc : null);
  return (
    <header className="guest-hero">
      {source && (
        <img src={source} alt="" onError={() => setCoverFailed(true)} />
      )}
      <div className="guest-hero-top">
        <h1>
          <span aria-hidden="true">
            <KinoLogo className="guest-hero-logo" />
          </span>
          {title}
        </h1>
        <div>{actions}</div>
      </div>
      <div className="guest-hero-title">
        {heading && (
          <>
            <p>{heading.project}</p>
            <h2>{heading.album}</h2>
          </>
        )}
        <div className="guest-hero-meta">{meta}</div>
      </div>
    </header>
  );
}
