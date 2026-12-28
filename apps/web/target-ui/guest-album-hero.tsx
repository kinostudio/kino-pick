import { useEffect, useRef, useState, type ReactNode } from 'react';
import { guestAlbumHeadingSchema } from '../../../packages/contracts/src/guest-heading';
import { guestAlbumPath } from './content-links';
import { StudioIcon } from './studio-icons';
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
  const heroRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (!heroRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => setScrolled(!entry?.isIntersecting),
      { rootMargin: '-56px 0px 0px 0px' },
    );
    observer.observe(heroRef.current);
    return () => observer.disconnect();
  }, []);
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
  const source = chosen ?? fallbackSrc;
  const current = heading?.albums?.find((album) => album.id === albumId);
  const showAlbums = current && (heading?.albums?.length ?? 0) > 1;
  return (
    <>
      <header className={'guest-hero-top' + (scrolled ? ' is-scrolled' : '')}>
        <h1>
          {showAlbums && (
            <a
              className="guest-hero-back"
              href={guestAlbumPath(current.linkId) + '/albums'}
              aria-label="回到所有相簿"
            >
              <StudioIcon
                name="chevronDown"
                className="guest-hero-back-arrow"
              />
              <span>所有相簿</span>
            </a>
          )}
          <span
            className="guest-hero-workspace"
            title={heading?.workspace ?? title}
          >
            {scrolled && heading ? (
              <>
                <span>{heading.project}</span>
                <StudioIcon name="chevronRight" width={16} height={16} />
                <b>{heading.album}</b>
              </>
            ) : showAlbums ? null : (
              (heading?.workspace ?? title)
            )}
          </span>
        </h1>
        <div>{actions}</div>
      </header>
      <section className="guest-hero" ref={heroRef}>
        {source && (
          <img src={source} alt="" onError={() => setCoverFailed(true)} />
        )}
        <div className="guest-hero-title">
          {heading && (
            <>
              <p>{heading.project}</p>
              <h2>{heading.album}</h2>
            </>
          )}
          <div className="guest-hero-meta">{meta}</div>
        </div>
      </section>
    </>
  );
}
