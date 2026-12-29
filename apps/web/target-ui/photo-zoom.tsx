import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { StudioIcon } from './studio-icons';
import { preserveLightboxNavigationFocus } from './lightbox-navigation-focus';

const minimumZoom = 50;
const defaultZoom = 100;
const zoomStep = 50;
// Guard browser layout coordinate overflow only; normal zoom has no preset maximum.
const safeLayoutExtent = 16_000_000;

export function photoZoomLevelAfterWheel(level: number, deltaY: number) {
  return Math.max(
    minimumZoom,
    level + (deltaY < 0 ? zoomStep : deltaY > 0 ? -zoomStep : 0),
  );
}

export function photoZoomAnchoredOffset(
  scrollOffset: number,
  pointerOffset: number,
  previousExtent: number,
  nextExtent: number,
  viewportExtent = 0,
) {
  if (previousExtent <= 0 || nextExtent <= viewportExtent) return 0;
  const previousOrigin = Math.max(0, (viewportExtent - previousExtent) / 2);
  return Math.max(
    0,
    ((scrollOffset + pointerOffset - previousOrigin) * nextExtent) /
      previousExtent -
      pointerOffset,
  );
}

export function PhotoZoom({
  children,
  downloads,
  toolbarTarget,
  photoKey,
}: {
  children: ReactNode;
  downloads?: { preview?: string | undefined; original?: string | undefined };
  toolbarTarget?: HTMLElement | null;
  photoKey?: string;
}) {
  const [downloadOpen, setDownloadOpen] = useState(false);
  const mayDownload = Boolean(downloads?.preview || downloads?.original);
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null);
  const openedByHold = useRef(false);
  const pan = useRef<{
    pointerId: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const didPan = useRef(false);
  const endPan = () => {
    pan.current = null;
  };
  const cancelHold = useCallback(() => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  }, []);
  useEffect(() => cancelHold, [cancelHold]);

  const [level, setLevel] = useState(defaultZoom);
  const [previousPhotoKey, setPreviousPhotoKey] = useState(photoKey);
  if (previousPhotoKey !== photoKey) {
    setPreviousPhotoKey(photoKey);
    setDownloadOpen(false);
    setLevel(defaultZoom);
  }
  const levelRef = useRef(defaultZoom);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = scrollRef.current?.closest<HTMLElement>(
      '.kino-redesign-lightbox',
    );
    if (dialog) return preserveLightboxNavigationFocus(dialog);
  }, []);
  // Idle chrome only fades; controls, focus, and layout stay mounted while changing photos.
  useEffect(() => {
    const dialog = scrollRef.current?.closest<HTMLElement>(
      '.kino-redesign-lightbox',
    );
    if (!dialog || !window.matchMedia('(hover: hover)').matches) return;
    let timer: number;
    const wake = () => {
      dialog.removeAttribute('data-chrome-idle');
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => dialog.setAttribute('data-chrome-idle', ''),
        3000,
      );
    };
    const events = [
      'pointermove',
      'pointerdown',
      'keydown',
      'focusin',
    ] as const;
    for (const event of events)
      dialog.addEventListener(event, wake, { passive: true });
    wake();
    return () => {
      for (const event of events) dialog.removeEventListener(event, wake);
      window.clearTimeout(timer);
      dialog.removeAttribute('data-chrome-idle');
    };
  }, []);
  const imageRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  // Reset the photo-specific view without remounting the toolbar and controls.
  useLayoutEffect(() => {
    cancelHold();
    openedByHold.current = false;
    pan.current = null;
    didPan.current = false;
    anchorRef.current = null;
    levelRef.current = defaultZoom;
    scrollRef.current?.scrollTo(0, 0);
  }, [photoKey, cancelHold]);
  const changeZoom = useCallback(
    (next: number, clientX?: number, clientY?: number) => {
      const scroll = scrollRef.current;
      const extent = Math.max(
        1,
        scroll?.clientWidth ?? 0,
        scroll?.clientHeight ?? 0,
      );
      const layoutLimit = Math.max(
        defaultZoom,
        Math.floor((safeLayoutExtent * 100) / extent / zoomStep) * zoomStep,
      );
      next = Math.min(layoutLimit, Math.max(minimumZoom, next));
      if (next === levelRef.current) return;
      const image = imageRef.current;
      if (scroll && image) {
        const bounds = scroll.getBoundingClientRect();
        anchorRef.current = {
          x: Math.max(
            0,
            Math.min(
              scroll.clientWidth,
              clientX === undefined
                ? scroll.clientWidth / 2
                : clientX - bounds.left - scroll.clientLeft,
            ),
          ),
          y: Math.max(
            0,
            Math.min(
              scroll.clientHeight,
              clientY === undefined
                ? scroll.clientHeight / 2
                : clientY - bounds.top - scroll.clientTop,
            ),
          ),
          left: scroll.scrollLeft,
          top: scroll.scrollTop,
          width: image.offsetWidth,
          height: image.offsetHeight,
        };
      }
      levelRef.current = next;
      setLevel(next);
    },
    [],
  );
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const scroll = scrollRef.current;
    const image = imageRef.current;
    anchorRef.current = null;
    if (!anchor || !scroll || !image) return;
    scroll.scrollLeft = photoZoomAnchoredOffset(
      anchor.left,
      anchor.x,
      anchor.width,
      image.offsetWidth,
      scroll.clientWidth,
    );
    scroll.scrollTop = photoZoomAnchoredOffset(
      anchor.top,
      anchor.y,
      anchor.height,
      image.offsetHeight,
      scroll.clientHeight,
    );
  }, [level]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      changeZoom(
        photoZoomLevelAfterWheel(levelRef.current, event.deltaY),
        event.clientX,
        event.clientY,
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [changeZoom]);
  return (
    <div className="kino-photo-zoom">
      <div
        ref={scrollRef}
        className="kino-photo-zoom-scroll"
        data-zoomed={level > defaultZoom}
      >
        <div
          ref={imageRef}
          className="kino-photo-zoom-image"
          style={{
            width: `${level}%`,
            height: `${level}%`,
          }}
          onPointerDown={(event) => {
            cancelHold();
            openedByHold.current = false;
            didPan.current = false;
            pan.current = null;
            const scroll = scrollRef.current;
            if (
              scroll &&
              levelRef.current > defaultZoom &&
              event.pointerType !== 'touch' &&
              event.isPrimary &&
              event.button === 0 &&
              event.target instanceof HTMLImageElement
            ) {
              pan.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                left: scroll.scrollLeft,
                top: scroll.scrollTop,
              };
            }
            if (
              !mayDownload ||
              event.pointerType !== 'touch' ||
              !event.isPrimary ||
              !(event.target instanceof HTMLImageElement)
            )
              return;
            hold.current = {
              x: event.clientX,
              y: event.clientY,
              timer: window.setTimeout(() => {
                hold.current = null;
                openedByHold.current = true;
                setDownloadOpen(true);
              }, 500),
            };
          }}
          onPointerMove={(event) => {
            const drag = pan.current;
            const scroll = scrollRef.current;
            if (drag && scroll && drag.pointerId === event.pointerId) {
              const dx = event.clientX - drag.x;
              const dy = event.clientY - drag.y;
              if (didPan.current || Math.hypot(dx, dy) > 4) {
                if (!didPan.current) {
                  didPan.current = true;
                  event.currentTarget.setPointerCapture(event.pointerId);
                }
                event.preventDefault();
                scroll.scrollLeft = drag.left - dx;
                scroll.scrollTop = drag.top - dy;
              }
            }
            if (
              hold.current &&
              Math.hypot(
                event.clientX - hold.current.x,
                event.clientY - hold.current.y,
              ) > 10
            )
              cancelHold();
          }}
          onPointerCancel={() => {
            cancelHold();
            endPan();
          }}
          onPointerUp={() => {
            cancelHold();
            endPan();
          }}
          onPointerLeave={() => {
            cancelHold();
            if (!didPan.current) endPan();
          }}
          onLostPointerCapture={endPan}
          onDragStart={(event) => {
            if (event.target instanceof HTMLImageElement)
              event.preventDefault();
          }}
          onContextMenu={(event) => {
            if (!(event.target instanceof HTMLImageElement)) return;
            event.preventDefault();
            if (mayDownload) {
              cancelHold();
              openedByHold.current = true;
              setDownloadOpen(true);
            }
          }}
          onClick={(event) => {
            if (didPan.current) {
              didPan.current = false;
              return;
            }
            if (openedByHold.current) {
              openedByHold.current = false;
              return;
            }
            if (event.target instanceof HTMLImageElement)
              changeZoom(
                levelRef.current > defaultZoom
                  ? defaultZoom
                  : levelRef.current + zoomStep,
                event.clientX,
                event.clientY,
              );
          }}
        >
          {children}
        </div>
      </div>
      {toolbarTarget ? (
        createPortal(
          <>
            <div
              className="kino-photo-zoom-controls"
              role="group"
              aria-label="照片縮放"
            >
              <button
                type="button"
                aria-label="縮小照片"
                title="縮小照片"
                disabled={level === minimumZoom}
                onClick={() => changeZoom(levelRef.current - zoomStep)}
              >
                −
              </button>
              <button
                type="button"
                aria-label="重設照片縮放"
                title="重設照片縮放"
                onClick={() => changeZoom(defaultZoom)}
              >
                {level}%
              </button>
              <button
                type="button"
                aria-label="放大照片"
                title="放大照片"
                onClick={() => changeZoom(levelRef.current + zoomStep)}
              >
                ＋
              </button>
            </div>
            {mayDownload && (
              <div className="kino-photo-download">
                <button
                  type="button"
                  aria-label="下載這張照片"
                  title="下載這張照片"
                  aria-expanded={downloadOpen}
                  onClick={() => setDownloadOpen((open) => !open)}
                >
                  <StudioIcon name="download" width={21} height={21} />
                </button>
                {downloadOpen && (
                  <div
                    className="kino-photo-download-options"
                    role="group"
                    aria-label="下載畫質"
                  >
                    {downloads?.preview && (
                      <a
                        download
                        href={downloads.preview}
                        onClick={() => setDownloadOpen(false)}
                      >
                        縮圖
                      </a>
                    )}
                    {downloads?.original && (
                      <a
                        download
                        href={downloads.original}
                        onClick={() => setDownloadOpen(false)}
                      >
                        原始畫質
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}
          </>,
          toolbarTarget,
        )
      ) : (
        <>
          {mayDownload && (
            <div className="kino-photo-download">
              <button
                type="button"
                aria-label="下載這張照片"
                title="下載這張照片"
                aria-expanded={downloadOpen}
                onClick={() => setDownloadOpen((open) => !open)}
              >
                <StudioIcon name="download" width={21} height={21} />
              </button>
              {downloadOpen && (
                <div
                  className="kino-photo-download-options"
                  role="group"
                  aria-label="下載畫質"
                >
                  {downloads?.preview && (
                    <a
                      download
                      href={downloads.preview}
                      onClick={() => setDownloadOpen(false)}
                    >
                      縮圖
                    </a>
                  )}
                  {downloads?.original && (
                    <a
                      download
                      href={downloads.original}
                      onClick={() => setDownloadOpen(false)}
                    >
                      原始畫質
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
          <div
            className="kino-photo-zoom-controls"
            role="group"
            aria-label="照片縮放"
          >
            <button
              type="button"
              aria-label="縮小照片"
              title="縮小照片"
              disabled={level === minimumZoom}
              onClick={() => changeZoom(levelRef.current - zoomStep)}
            >
              −
            </button>
            <button
              type="button"
              aria-label="重設照片縮放"
              title="重設照片縮放"
              onClick={() => changeZoom(defaultZoom)}
            >
              {level}%
            </button>
            <button
              type="button"
              aria-label="放大照片"
              title="放大照片"
              onClick={() => changeZoom(levelRef.current + zoomStep)}
            >
              ＋
            </button>
          </div>
        </>
      )}
    </div>
  );
}
