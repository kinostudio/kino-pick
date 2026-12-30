import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from 'react';
import { guestAlbumHeadingSchema } from '../../../packages/contracts/src/guest-heading';
import { guestAlbumPath } from './content-links';
import { StudioIcon } from './studio-icons';
import { useGuestWallImageAdmission } from './guest-wall-image-admission';
import './guest-album-hero.css';

type Heading = ReturnType<typeof guestAlbumHeadingSchema.parse>;

// The wall hero may reuse the first card's private thumbnail. Give both
// consumers a permit so a timed-out card cannot free a slot while its hero
// consumer still holds the native request. This decorative image is not view
// telemetry and falls back via the existing cover error callback.
function AdmittedGuestWallHero({
  source,
  onImageError,
}: {
  source: string;
  onImageError?: (() => void) | undefined;
}) {
  const [decoded, setDecoded] = useState(false);
  const [failed, setFailed] = useState(false);
  const timedOut = useRef(false);
  const timedOutHandler = useCallback(() => {
    timedOut.current = true;
    setFailed(true);
    onImageError?.();
  }, [onImageError]);
  const { admitted, setElement, complete } = useGuestWallImageAdmission(
    true,
    true,
    timedOutHandler,
  );
  if (failed) return null;
  return (
    <img
      src={admitted ? source : undefined}
      alt=""
      style={decoded ? undefined : { opacity: 0 }}
      ref={setElement}
      onLoad={(event) => {
        complete();
        if (event.currentTarget.naturalWidth > 0) setDecoded(true);
      }}
      onError={() => {
        if (timedOut.current) return;
        complete();
        setFailed(true);
        onImageError?.();
      }}
    />
  );
}
/** Both project and album shares use the same cover, scrim and title geometry. */
export function GuestHeroCover({
  source,
  eyebrow,
  heading,
  meta,
  sectionRef,
  onImageError,
  admitGuestWall = false,
  titleAs: Title = 'h2',
}: {
  source: string | null;
  eyebrow?: string | undefined;
  heading?: string | undefined;
  meta: ReactNode;
  titleAs?: 'h1' | 'h2';
  sectionRef?: Ref<HTMLElement>;
  onImageError?: (() => void) | undefined;
  admitGuestWall?: boolean;
}) {
  return (
    <section className="guest-hero" ref={sectionRef}>
      {source &&
        (admitGuestWall &&
        /^\/api\/guest\/photos\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/assets\/(thumbnail|preview)$/i.test(
          source,
        ) ? (
          <AdmittedGuestWallHero
            key={source}
            source={source}
            onImageError={onImageError}
          />
        ) : (
          <img src={source} alt="" onError={onImageError} />
        ))}
      <div className="guest-hero-title">
        {eyebrow && <p>{eyebrow}</p>}
        {heading && <Title>{heading}</Title>}
        <div className="guest-hero-meta">{meta}</div>
      </div>
    </section>
  );
}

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
            ) : (
              (heading?.workspace ?? title)
            )}
          </span>
        </h1>
        <div>{actions}</div>
      </header>
      <GuestHeroCover
        sectionRef={heroRef}
        admitGuestWall
        source={source}
        onImageError={() => setCoverFailed(true)}
        eyebrow={heading?.project}
        heading={heading?.album}
        meta={meta}
      />
    </>
  );
}
