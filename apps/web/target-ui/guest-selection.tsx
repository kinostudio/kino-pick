'use client';
import { restoreHiddenControlFocus } from './optional-control-focus';
import { PrototypeSegment } from './prototype-segment';
import {
  currentContentLink,
  currentPhotoId,
  guestAlbumPath,
  guestPhotoPath,
  writeContentLink,
} from './content-links';
import { useLightboxFilmstrip } from './lightbox-filmstrip';
import {
  GallerySortSelect,
  sortGalleryPhotos,
  type GallerySort,
} from './gallery-sort';

import { LightboxFeedback } from './lightbox-feedback';
import { guardLightboxFocus, restoreLostLightboxFocus } from './lightbox-focus';
import { useMasonryGrid } from './masonry-grid';
import { readGalleryView, type GalleryView } from './gallery-view';
import { readGuestWithRecovery, waitUntilActive } from './guest-read-recovery';
import { StudioIcon } from './studio-icons';
import { PhotoZoom } from './photo-zoom';
import {
  LightboxCommentMarkers,
  linkedGuestCommentMarkers,
  type GuestMarkerAnnotations,
  type GuestMarkerComments,
} from './lightbox-comment-markers';
import { photoDisplayName } from './photo-filename';
import { AlbumOwnerFeedback } from './album-owner-feedback';
import { GuestDeliveryNotifications } from './delivery-notifications';
import './album-gallery-view.css';
import './guest-gallery-view.css';

import { KinoLogo } from './kino-logo';
import { GuestAlbumHero } from './guest-album-hero';
import {
  GuestPhotoFilters,
  matchesPhotoFilter,
  type PhotoFilter,
} from './guest-photo-filters';
import { GuestExpiry, useGuestAlbumAccess } from './guest-expiry';
import { ClientActivityTracker } from './client-activity';
import { GuestAnnotationsPanel } from './guest-annotations';
import {
  GuestCommentsPanel,
  GuestBatchCommentComposer,
} from './guest-comments';

import { GuestVersionComparison } from './guest-version-comparison';
import type { CompareMode } from './version-comparison-canvas';
import { GuestVersionComparisonButton } from './guest-version-entry';
import { GuestVersionCards } from './guest-version-cards';

import { GuestHistoryLink } from './guest-history';
import {
  GuestTagsProvider,
  GuestTagControls,
  GuestBatchTagControls,
} from './guest-tags';

import { GuestSharedReviewLinks } from './shared-review-guest';
import {
  downloadHref,
  GuestDownloadsPanel,
  GuestZipDownloads,
} from './guest-downloads';
import type { ZipQuality } from './zip-download';
import { GuestDeliveryPanel } from './approved-deliveries';
import {
  GuestVersionApprovalsPanel,
  guestApprovalAccessScope,
} from './version-approvals';
import { LightboxPhotoFacts } from './capture-metadata';
import { usePhotoFilmstripWindow } from './photo-filmstrip';
import {
  HumanPhotoViewsProvider,
  TrackedPhotoImage,
} from './human-photo-views';

import {
  GuestFavoriteIds,
  GuestRatingBadge,
  GuestFeedbackProvider,
  GuestFeedbackControls,
  GuestFeedbackReadStatus,
} from './guest-feedback';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import { planSelectionBatch } from '../../../packages/domain/src/selection-bounds';
import { Button } from '@kino-pic/ui';
import {
  guestWallPageSchema,
  type GalleryPhoto,
} from '../../../packages/contracts/src/gallery';
import {
  guestSelectionPageSchema,
  guestSelectionResultSchema,
  guestSelectionSubmissionResultSchema,
  type GuestSelectionPage,
} from '../../../packages/contracts/src/guest-actions';

type LoadState<T> =
  | { status: 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'error'; statusCode: number; code: string };

type GalleryPage = z.infer<typeof guestWallPageSchema>;
function writeGuestPhotoUrl(photo: GalleryPhoto, push: boolean) {
  const link = currentContentLink();
  if (link && photo.linkId) {
    writeContentLink(
      guestPhotoPath(photo.linkId),
      { ...link, photoId: photo.id, photoLinkId: photo.linkId },
      push,
      { kinoGuestLightbox: true },
    );
  } else {
    const url = new URL(window.location.href);
    url.searchParams.set('photoId', photo.id);
    const state = { ...window.history.state, kinoGuestLightbox: true };
    if (push) window.history.pushState(state, '', url);
    else window.history.replaceState(state, '', url);
  }
}

type GuestSelectionSnapshot = {
  page: GuestSelectionPage;
  selectedMap: Map<string, string>;
};

class ApiFailure extends Error {
  constructor(
    public statusCode: number,
    public code: string,
  ) {
    super(code);
  }
}

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      Accept: 'application/json',
      ...init?.headers,
    },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = z
      .object({ error: z.object({ code: z.string() }) })
      .safeParse(body);
    throw new ApiFailure(
      response.status,
      parsed.success ? parsed.data.error.code : 'SERVICE_UNAVAILABLE',
    );
  }
  return schema.parse(body);
}

function hasSameSelectionSummary(
  left: GuestSelectionPage,
  right: GuestSelectionPage,
) {
  return (
    left.selectedCount === right.selectedCount &&
    left.roundNo === right.roundNo &&
    left.selectionRevision === right.selectionRevision &&
    left.roundStatus === right.roundStatus &&
    left.submittedAt === right.submittedAt &&
    left.canSubmit === right.canSubmit &&
    left.selectionPolicy.revision === right.selectionPolicy.revision &&
    left.selectionPolicy.minimum === right.selectionPolicy.minimum &&
    left.selectionPolicy.maximum === right.selectionPolicy.maximum &&
    left.selectionPolicy.mode === right.selectionPolicy.mode &&
    left.selectionPolicy.source === right.selectionPolicy.source &&
    left.selectionPolicy.albumRevision ===
      right.selectionPolicy.albumRevision &&
    (left.selectionPolicy.source === 'album' ||
      left.selectionPolicy.projectRevision ===
        right.selectionPolicy.projectRevision)
  );
}

async function loadGuestSelectionSnapshot(
  albumId: string,
): Promise<GuestSelectionSnapshot> {
  let lastError: unknown = new ApiFailure(409, 'SELECTION_CHANGED');

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const selectedMap = new Map<string, string>();
    const seenCursors = new Set<string>();
    let firstPage: GuestSelectionPage | null = null;
    let cursor: string | null = null;

    try {
      while (true) {
        const query: string = cursor
          ? `?cursor=${encodeURIComponent(cursor)}`
          : '';
        const page: GuestSelectionPage = await requestJson<GuestSelectionPage>(
          `/api/guest/albums/${albumId}/selection${query}`,
          guestSelectionPageSchema,
        );

        if (firstPage && !hasSameSelectionSummary(firstPage, page)) {
          throw new ApiFailure(409, 'SELECTION_CHANGED');
        }
        firstPage ??= page;

        for (const item of page.items) {
          if (selectedMap.has(item.photoId)) {
            throw new ApiFailure(409, 'SELECTION_CHANGED');
          }
          selectedMap.set(item.photoId, item.versionId);
        }

        cursor = page.nextCursor;
        if (!cursor) break;
        if (seenCursors.has(cursor)) {
          throw new ApiFailure(409, 'SELECTION_CHANGED');
        }
        seenCursors.add(cursor);
      }

      if (!firstPage || selectedMap.size !== firstPage.selectedCount) {
        throw new ApiFailure(409, 'SELECTION_CHANGED');
      }

      if (seenCursors.size === 0) return { page: firstPage, selectedMap };

      // Confirm the cursor walk still matches the current first-page revision.
      const confirmedPage = await requestJson(
        `/api/guest/albums/${albumId}/selection`,
        guestSelectionPageSchema,
      );
      if (
        !hasSameSelectionSummary(firstPage, confirmedPage) ||
        selectedMap.size !== confirmedPage.selectedCount
      ) {
        throw new ApiFailure(409, 'SELECTION_CHANGED');
      }

      return { page: confirmedPage, selectedMap };
    } catch (error) {
      lastError = error;
      if (
        attempt === 2 ||
        !(error instanceof ApiFailure && error.statusCode === 409)
      ) {
        throw error;
      }
    }
  }

  throw lastError;
}

export function GuestAlbumPage({ albumId }: { albumId: string }) {
  return <GuestAlbumPageContent key={albumId} albumId={albumId} />;
}

function GuestRestrictedAlbum({
  albumId,
  loggingOut,
  logoutError,
  onLogout,
}: {
  albumId: string;
  loggingOut: boolean;
  logoutError: string | null;
  onLogout: () => void;
}) {
  const [downloads, setDownloads] = useState<
    'loading' | 'hidden' | 'error' | 'ready'
  >('loading');
  const [delivery, setDelivery] = useState<
    'loading' | 'denied' | 'present' | 'empty' | 'transient'
  >('loading');

  // A denied gallery read does not prove that a separate download grant was
  // denied. Do not present a download title or a stale gallery expiry until
  // the independently scoped recipient panels have confirmed their own access.
  const downloadsAllowed = downloads === 'ready';
  const deliveryAllowed = delivery === 'present';
  const permitted = downloadsAllowed || deliveryAllowed;
  const notificationsAllowed = permitted || delivery === 'empty';
  const denied = downloads === 'hidden' && delivery === 'denied';
  const heading = downloadsAllowed
    ? '照片下載'
    : deliveryAllowed
      ? '成品交付'
      : '相簿連結';
  const subtitle = downloadsAllowed
    ? '相簿目前版本下載'
    : deliveryAllowed
      ? '已確認版本交付'
      : '相簿目前無法瀏覽';

  return (
    <div className="guest-studio guest-gallery-page guest-download-only min-h-screen bg-stone-50 text-stone-900">
      <header className="guest-album-header sticky top-0 z-20 border-b border-stone-200 bg-white/95 backdrop-blur">
        <div className="guest-album-header-inner mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="guest-album-brand-group">
            <span aria-hidden="true" className="guest-album-logo-wrap">
              <KinoLogo className="guest-album-logo" />
            </span>
            <div>
              <h1 className="guest-album-brand text-lg font-semibold sm:text-xl">
                Kino Pick{' '}
                <span className="font-normal text-stone-500">{heading}</span>
              </h1>
              <p className="guest-album-context text-xs text-stone-500 sm:text-sm">
                {subtitle}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {notificationsAllowed && (
              <GuestDeliveryNotifications albumId={albumId} />
            )}
            <Button
              type="button"
              variant="outline"
              disabled={loggingOut}
              onClick={onLogout}
              aria-label="離開相簿"
            >
              {loggingOut ? '登出中…' : '登出'}
            </Button>
          </div>
        </div>
      </header>
      {logoutError && (
        <div
          role="alert"
          className="mx-auto mt-4 max-w-6xl px-4 text-sm text-red-800 sm:px-6"
        >
          {logoutError}
        </div>
      )}
      <main className="guest-gallery-content mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <p role="status" className="text-sm text-stone-600">
          {denied
            ? '此連結目前無法使用，請聯絡攝影師。'
            : permitted
              ? '相簿目前無法瀏覽；已開放的下載或交付顯示於下方。'
              : '相簿目前無法瀏覽；如有開放下載或交付，內容會顯示於下方。'}
        </p>
        <button
          type="button"
          className="mt-4 min-h-11 rounded-md border border-stone-300 px-3 text-sm"
          onClick={() => window.location.reload()}
        >
          重新載入
        </button>
        <GuestDownloadsPanel
          albumId={albumId}
          viewable={false}
          onAvailable={setDownloads}
        />
        <GuestDeliveryPanel
          albumId={albumId}
          refreshViaPage
          onAvailable={setDelivery}
        />
      </main>
    </div>
  );
}

function GuestAlbumPageContent({ albumId }: { albumId: string }) {
  const albumAccess = useGuestAlbumAccess(albumId);
  const [gallerySort, setGallerySort] = useState<GallerySort>('newest');
  const [photoFilter, setPhotoFilter] = useState<PhotoFilter>('all');
  const [openPanel, setOpenPanel] = useState<'download' | 'more' | null>(null);
  const moreAnchorRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (openPanel !== 'more') return;
    function outside(e: PointerEvent) {
      if (
        e.target instanceof Node &&
        !moreAnchorRef.current?.contains(e.target)
      )
        setOpenPanel(null);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpenPanel(null);
      moreButtonRef.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [openPanel]);
  const [visitedPanels, setVisitedPanels] = useState({
    download: false,
    more: false,
  });
  const togglePanel = (panel: 'download' | 'more') => {
    setVisitedPanels((old) => (old[panel] ? old : { ...old, [panel]: true }));
    setOpenPanel((old) => (old === panel ? null : panel));
  };
  const [galleryView, setGalleryView] = useState<GalleryView>(() => {
    const fallback = readGalleryView(window.location.search);
    try {
      const saved = window.sessionStorage.getItem('kino:guest:gallery-view');
      return saved === 'large' || saved === 'list' || saved === 'masonry'
        ? saved
        : fallback;
    } catch {
      return fallback;
    }
  });
  const [masonryList, setMasonryList] = useState<HTMLUListElement | null>(null);
  const changeGalleryView = (view: GalleryView) => {
    setGalleryView(view);
    // A presentation preference is not part of a shared photo/album URL.
    try {
      window.sessionStorage.setItem('kino:guest:gallery-view', view);
    } catch {
      /* storage can be disabled */
    }
  };
  useMasonryGrid(masonryList, galleryView === 'masonry', 310);
  const [photosState, setPhotosState] = useState<LoadState<GalleryPage[]>>({
    status: 'loading',
  });
  const [selectionState, setSelectionState] = useState<
    LoadState<GuestSelectionPage>
  >({ status: 'loading' });

  const [selectedMap, setSelectedMap] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [downloadQualities, setDownloadQualities] = useState<ZipQuality[]>([]);
  const deliveryScope = albumAccess
    ? guestApprovalAccessScope(albumAccess)
    : null;
  const [deliveryEntry, setDeliveryEntry] = useState({
    scope: deliveryScope,
    visible: false,
  });
  if (deliveryEntry.scope !== deliveryScope) {
    setDeliveryEntry({ scope: deliveryScope, visible: false });
  }
  const reportDeliveryAvailable = useCallback(
    (state: 'loading' | 'denied' | 'present' | 'empty' | 'transient') => {
      setDeliveryEntry((previous) => {
        if (previous.scope !== deliveryScope || state === 'loading')
          return previous;
        const visible = state === 'present' || state === 'transient';
        return visible === previous.visible
          ? previous
          : { scope: deliveryScope, visible };
      });
    },
    [deliveryScope],
  );
  const hasPhotoDownloads = Boolean(
    albumAccess?.permissions.can_download_preview ||
    albumAccess?.permissions.can_download_original,
  );
  const hasGuestDownloadTools =
    hasPhotoDownloads ||
    Boolean(
      deliveryScope &&
      deliveryEntry.scope === deliveryScope &&
      deliveryEntry.visible,
    );
  if (!hasGuestDownloadTools && openPanel === 'download') setOpenPanel(null);
  const lastDownloadFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (hasGuestDownloadTools) return;
    restoreHiddenControlFocus(lastDownloadFocus.current, moreButtonRef.current);
    lastDownloadFocus.current = null;
  }, [hasGuestDownloadTools]);
  const trackDownloadFocus = (event: React.FocusEvent<HTMLElement>) => {
    if (event.target instanceof HTMLElement)
      lastDownloadFocus.current = event.target;
  };
  const [downloadSelectionMode, setDownloadSelectionMode] = useState(false);
  const [downloadSelectedPhotoIds, setDownloadSelectedPhotoIds] = useState<
    Set<string>
  >(() => new Set());
  const [selectedCount, setSelectedCount] = useState(0);
  const [roundNo, setRoundNo] = useState(1);
  const [selectionRevision, setSelectionRevision] = useState(0);
  const [roundStatus, setRoundStatus] = useState<'open' | 'submitted'>('open');
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [galleryPageError, setGalleryPageError] = useState<string | null>(null);
  const [selectionRefreshing, setSelectionRefreshing] = useState(false);

  const [mutatingPhotoId, setMutatingPhotoId] = useState<string | null>(null);
  const [batchMutating, setBatchMutating] = useState(false);
  const [activePhoto, setActivePhoto] = useState<GalleryPhoto | null>(null);
  const initialPhotoIdRef = useRef(currentPhotoId());
  const [annotationCanvasHost, setAnnotationCanvasHost] =
    useState<HTMLDivElement | null>(null);
  const [annotationCanvasPortalActive, setAnnotationCanvasPortalActive] =
    useState(false);
  const [ownerFeedbackCanvasActive, setOwnerFeedbackCanvasActive] =
    useState(false);
  const setAnnotationCanvasHostRef = useCallback(
    (host: HTMLDivElement | null) => {
      setAnnotationCanvasHost(host);
    },
    [],
  );
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [comparisonStage, setComparisonStage] = useState<HTMLDivElement | null>(
    null,
  );
  const [comparisonStartMode, setComparisonStartMode] =
    useState<CompareMode>('slider');
  const [annotationPending, setAnnotationPending] = useState(false);
  const annotationPendingRef = useRef(false);
  const onAnnotationPendingChange = useCallback((pending: boolean) => {
    annotationPendingRef.current = pending;
    setAnnotationPending(pending);
  }, []);
  const restoreComparisonFocusRef = useRef(false);
  const allowedCompareEntryRef = useRef<HTMLButtonElement | null>(null);
  const infoEntryRef = useRef<HTMLButtonElement | null>(null);
  const comparisonButtonRef = useCallback(
    (button: HTMLButtonElement | null) => {
      allowedCompareEntryRef.current = button;
      if (button && restoreComparisonFocusRef.current) {
        restoreComparisonFocusRef.current = false;
        button.focus();
      }
    },
    [],
  );
  const closeComparison = useCallback(() => {
    restoreComparisonFocusRef.current = true;
    setComparisonOpen(false);
    requestAnimationFrame(() => {
      if (restoreComparisonFocusRef.current)
        lightboxRef.current
          ?.querySelector<HTMLButtonElement>(
            '[aria-label="照片操作"] [aria-label="版本"]',
          )
          ?.focus();
    });
  }, []);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const lightboxCloseRef = useRef<HTMLButtonElement | null>(null);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  const lightboxTitleId = useId();
  const photoToolsId = lightboxTitleId + '-photo-tools';
  const [lightboxPanel, setLightboxPanel] = useState<
    'info' | 'comments' | 'versions' | null
  >(() =>
    typeof window !== 'undefined' && window.innerWidth > 1100 ? 'info' : null,
  );
  const photoToolsOpen = lightboxPanel !== null;
  const [markerAnnotations, setMarkerAnnotations] =
    useState<GuestMarkerAnnotations | null>(null);
  const [markerComments, setMarkerComments] =
    useState<GuestMarkerComments | null>(null);
  const updateWallCommentCount = useCallback(
    (id: string, versionId: string, count: number) => {
      setPhotosState((state) => {
        if (state.status !== 'ready') return state;
        const needsUpdate = (photo: GalleryPhoto) =>
          photo.id === id &&
          photo.versionId === versionId &&
          photo.visibleCommentCount !== undefined &&
          photo.visibleCommentCount !== count;
        if (!state.value.some((page) => page.photos.some(needsUpdate)))
          return state;
        return {
          ...state,
          value: state.value.map((page) => ({
            ...page,
            photos: page.photos.map((photo) =>
              needsUpdate(photo)
                ? { ...photo, visibleCommentCount: count }
                : photo,
            ),
          })),
        };
      });
    },
    [],
  );
  const [zoomToolbar, setZoomToolbar] = useState<HTMLElement | null>(null);
  const [versionPreview, setVersionPreview] = useState<{
    photoId: string;
    headVersionId: string;
    versionId: string;
    versionNo: number;
    url: string;
  } | null>(null);
  const historicalPreview =
    lightboxPanel === 'versions' &&
    activePhoto &&
    versionPreview?.photoId === activePhoto.id &&
    versionPreview.headVersionId === activePhoto.versionId &&
    versionPreview.versionId !== activePhoto.versionId
      ? versionPreview
      : null;
  if (
    versionPreview &&
    (versionPreview.photoId !== activePhoto?.id ||
      versionPreview.headVersionId !== activePhoto?.versionId)
  ) {
    setVersionPreview(null);
  }
  const [lightboxFilmstripOpen, toggleLightboxFilmstrip] =
    useLightboxFilmstrip();
  const showGuestComments = Boolean(
    annotationPending ||
    (albumAccess?.permissions.can_view &&
      (albumAccess.permissions.can_comment ||
        albumAccess.permissions.can_annotate)),
  );
  const canCompareVersions = Boolean(
    albumAccess?.permissions.can_view &&
    albumAccess.permissions.can_compare_versions,
  );
  const approvalAccessScope = albumAccess?.permissions.can_view
    ? guestApprovalAccessScope(albumAccess)
    : '';
  const approvalVisibilityScope =
    approvalAccessScope && activePhoto
      ? JSON.stringify([
          approvalAccessScope,
          activePhoto.id,
          activePhoto.versionId,
        ])
      : '';
  // Approval presence is a scoped observation, not a capability. Reset
  // on render when the route, photo, head, or identity changes so a stale
  // callback (including close/reopen of the same photo) cannot grant a tab.
  const [approvalAvailability, setApprovalAvailability] = useState({
    scope: approvalVisibilityScope,
    available: false,
  });
  if (approvalAvailability.scope !== approvalVisibilityScope) {
    setApprovalAvailability({
      scope: approvalVisibilityScope,
      available: false,
    });
  }
  const onApprovalAvailabilityChange = useCallback(
    (scope: string, available: boolean) => {
      setApprovalAvailability((current) =>
        current.scope === scope && current.available !== available
          ? { scope, available }
          : current,
      );
    },
    [],
  );
  const showGuestVersions =
    canCompareVersions ||
    Boolean(
      approvalVisibilityScope &&
      approvalAvailability.scope === approvalVisibilityScope &&
      approvalAvailability.available,
    );
  if (!canCompareVersions && comparisonOpen) setComparisonOpen(false);
  if (lightboxPanel === 'versions' && !showGuestVersions) {
    setLightboxPanel(null);
    setVersionPreview(null);
  }
  function lightboxPanelAvailable(panel: 'info' | 'comments' | 'versions') {
    return (
      panel === 'info' ||
      (panel === 'comments' ? showGuestComments : showGuestVersions)
    );
  }
  function isLightboxPanelBlocked(panel: 'info' | 'comments' | 'versions') {
    if (!lightboxPanelAvailable(panel) || (annotationPending && comparisonOpen))
      return true;
    // A recovered or corrupt annotation journal must be visible for recovery.
    // Allow only entering feedback, never closing it or switching away while pending.
    return (
      annotationPending &&
      (panel !== 'comments' || lightboxPanel === 'comments')
    );
  }
  function showLightboxPanel(panel: 'info' | 'comments' | 'versions') {
    if (isLightboxPanelBlocked(panel)) return;
    const next = lightboxPanel === panel ? null : panel;
    if (next !== 'versions') setComparisonOpen(false);
    if (next !== 'versions' || lightboxPanel !== 'versions')
      setVersionPreview(null);
    setLightboxPanel(next);
    if (next === 'comments') {
      requestAnimationFrame(() => {
        const target = lightboxRef.current?.querySelector<HTMLDetailsElement>(
          'details[data-lightbox-panel="comments"]',
        );
        if (target) target.open = true;
      });
    }
  }

  useEffect(() => {
    if (lightboxPanel !== 'comments' || !activePhoto?.id) return;
    const frame = requestAnimationFrame(() => {
      const target = lightboxRef.current?.querySelector<HTMLDetailsElement>(
        'details[data-lightbox-panel="comments"]',
      );
      if (target) target.open = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [lightboxPanel, activePhoto?.id]);

  useEffect(() => {
    if (lightboxPanel !== 'versions' || !activePhoto?.id) return;
    const frame = requestAnimationFrame(() => {
      const target = lightboxRef.current?.querySelector<HTMLDetailsElement>(
        'details[data-lightbox-panel="versions"]',
      );
      if (target) target.open = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [lightboxPanel, activePhoto?.id]);

  const confirmTitleId = useId();
  const confirmDescId = useId();
  const lastActiveElementRef = useRef<HTMLElement | null>(null);
  const lightboxWasOpenRef = useRef(false);
  const lastOpenedPhotoIdRef = useRef<string | null>(null);
  const submitButtonRef = useRef<HTMLButtonElement | null>(null);
  const submitDialogRef = useRef<HTMLDivElement | null>(null);
  const submitSuccessRef = useRef<HTMLDivElement | null>(null);
  const confirmDialogWasOpenRef = useRef(false);
  const logoutRequestIdRef = useRef<string | null>(null);
  const selectionRequestGenerationRef = useRef(0);
  const galleryRead = useRef<AbortController | null>(null);
  const onAnnotationsUnauthorized = useCallback(() => {
    galleryRead.current?.abort();
    // A current Guest 401 invalidates the shared gallery identity, including
    // the Lightbox preview outside the annotations panel. Keep recovery storage.
    selectionRequestGenerationRef.current++;
    annotationPendingRef.current = false;
    setAnnotationPending(false);
    setActivePhoto(null);
    setComparisonOpen(false);
    setConfirmSubmitOpen(false);
    setSelectedMap(new Map());
    setDownloadSelectionMode(false);
    setDownloadSelectedPhotoIds(new Set());
    setSelectedCount(0);
    setSubmittedAt(null);
    setPhotosState({
      status: 'error',
      statusCode: 401,
      code: 'GUEST_ACCESS_REQUIRED',
    });
    setSelectionState({
      status: 'error',
      statusCode: 401,
      code: 'GUEST_ACCESS_REQUIRED',
    });
  }, [
    setAnnotationPending,
    setActivePhoto,
    setComparisonOpen,
    setConfirmSubmitOpen,
    setSelectedMap,
    setDownloadSelectionMode,
    setDownloadSelectedPhotoIds,
    setSelectedCount,
    setSubmittedAt,
    setPhotosState,
    setSelectionState,
  ]);

  const selectionPolicy =
    selectionState.status === 'ready'
      ? selectionState.value.selectionPolicy
      : null;

  const selectionAtMaximum =
    selectionPolicy?.maximum != null &&
    selectedCount >= selectionPolicy.maximum;
  const canSubmit =
    selectionState.status === 'ready' && selectionState.value.canSubmit;
  const selectionWithinBounds =
    selectionPolicy !== null &&
    selectedCount >= selectionPolicy.minimum &&
    (selectionPolicy.maximum === null ||
      selectedCount <= selectionPolicy.maximum);

  const refreshSelection = useCallback(
    async (showLoading: boolean) => {
      const generation = ++selectionRequestGenerationRef.current;
      if (showLoading) setSelectionState({ status: 'loading' });
      setSelectionRefreshing(true);

      try {
        const snapshot = await loadGuestSelectionSnapshot(albumId);
        if (generation !== selectionRequestGenerationRef.current) return false;
        setSelectionState({ status: 'ready', value: snapshot.page });
        setSelectedMap(snapshot.selectedMap);
        setSelectedCount(snapshot.page.selectedCount);
        setRoundNo(snapshot.page.roundNo);
        setSelectionRevision(snapshot.page.selectionRevision);
        setRoundStatus(snapshot.page.roundStatus);
        setSubmittedAt(snapshot.page.submittedAt);
        return true;
      } catch (err) {
        if (generation !== selectionRequestGenerationRef.current) return false;
        const fail =
          err instanceof ApiFailure
            ? err
            : new ApiFailure(503, 'SERVICE_UNAVAILABLE');
        setSelectionState({
          status: 'error',
          statusCode: fail.statusCode,
          code: fail.code,
        });
        return false;
      } finally {
        if (generation === selectionRequestGenerationRef.current) {
          setSelectionRefreshing(false);
        }
      }
    },
    [albumId],
  );

  // Keep the transport paginated, but publish a stable catalog instead of
  // re-sorting, hydrating feedback and laying out the wall on every response.
  const [readAttempt, setReadAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    galleryRead.current = controller;
    const read = async () => {
      const pages: GalleryPage[] = [];
      let cursor: string | null = null;
      const seen = new Set<string>();
      let compactWall = true;
      const fetchPage = async (token: string | null): Promise<GalleryPage> => {
        const path = `/api/guest/albums/${albumId}/photos`;
        const cursorQuery = token ? '?cursor=' + encodeURIComponent(token) : '';
        if (compactWall) {
          try {
            return await requestJson(
              path + cursorQuery + (token ? '&view=wall' : '?view=wall'),
              guestWallPageSchema,
              { signal },
            );
          } catch (error) {
            // Rolling updates can briefly pair new JS with a 24-only Worker.
            // Only downgrade the optional view; keep the same session and cursor.
            if (!(
              error instanceof ApiFailure &&
              error.statusCode === 400 &&
              error.code === 'INVALID_INPUT'
            ))
              throw error;
            compactWall = false;
          }
        }
        return requestJson(path + cursorQuery, guestWallPageSchema, { signal });
      };
      const readPage = (token: string | null) =>
        readGuestWithRecovery(
          () => fetchPage(token),
          signal,
          () => {
            if (pages.length)
              setPhotosState({ status: 'ready', value: [...pages] });
            setGalleryPageError('RECONNECTING');
          },
        );
      try {
        do {
          const page: GalleryPage = await readPage(cursor);
          signal.throwIfAborted();
          if (page.nextCursor && seen.has(page.nextCursor))
            throw new ApiFailure(409, 'CURSOR_REPEATED');
          if (pages.length === 0 && page.nextCursor) {
            // Real first-screen images start now. Keep these DOM nodes mounted;
            // a separate image preload could fetch protected no-store URLs twice.
            setPhotosState({ status: 'ready', value: [page] });
          }
          pages.push(page);
          if (page.nextCursor) seen.add(page.nextCursor);
          cursor = page.nextCursor;
        } while (cursor);
        setGalleryPageError(null);
        setPhotosState({ status: 'ready', value: [...pages] });
        // Only re-read pages with derivatives actually still in progress.
        // Don't ask guests to reload, or repeatedly fetch a terminal job.
        const pending = (page: GalleryPage) =>
          page.photos.some((photo) =>
            ['queued', 'running', 'retryable'].includes(photo.processing),
          );
        let delay = 5000;
        while (pages.some(pending)) {
          await waitUntilActive(delay, signal);
          delay = Math.min(delay * 2, 60000);
          for (let i = 0; i < pages.length; i++) {
            const prior = pages[i]!;
            if (!pending(prior)) continue;
            const updated = await readPage(i ? pages[i - 1]!.nextCursor : null);
            signal.throwIfAborted();
            if (
              updated.nextCursor !== prior.nextCursor ||
              prior.photos.length !== updated.photos.length ||
              updated.photos.some((p, j) => prior.photos[j]?.id !== p.id)
            ) {
              // A concurrent catalog edit invalidated the surrounding cursor chain.
              setReadAttempt((n) => n + 1);
              return;
            }
            pages[i] = updated;
            setGalleryPageError(null);
            setPhotosState({ status: 'ready', value: [...pages] });
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        const fail =
          error instanceof ApiFailure
            ? error
            : new ApiFailure(503, 'SERVICE_UNAVAILABLE');
        if (fail.statusCode === 401 || fail.statusCode === 403) {
          onAnnotationsUnauthorized();
        } else if (pages.length) {
          setPhotosState({ status: 'ready', value: pages });
          setGalleryPageError(fail.code);
        } else {
          setPhotosState({
            status: 'error',
            statusCode: fail.statusCode,
            code: fail.code,
          });
        }
      }
    };
    void read();
    return () => {
      controller.abort();
      if (galleryRead.current === controller) galleryRead.current = null;
    };
  }, [albumId, readAttempt, onAnnotationsUnauthorized]);
  const nextCursor =
    photosState.status === 'ready'
      ? (photosState.value.at(-1)?.nextCursor ?? null)
      : null;

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void refreshSelection(true);
    });
    return () => {
      active = false;
      selectionRequestGenerationRef.current += 1;
    };
  }, [refreshSelection]);

  const applySelectionResult = (
    photoId: string,
    result: z.infer<typeof guestSelectionResultSchema>,
  ) => {
    setSelectedMap((previous) => {
      const next = new Map(previous);
      if (result.selected && result.selectedVersionId) {
        next.set(photoId, result.selectedVersionId);
      } else {
        next.delete(photoId);
      }
      return next;
    });
    setSelectedCount(result.selectedCount);
    if (result.roundNo !== undefined) setRoundNo(result.roundNo);
    if (result.selectionRevision !== undefined)
      setSelectionRevision(result.selectionRevision);
    if (result.roundStatus !== undefined) setRoundStatus(result.roundStatus);
  };

  const toggleSelection = async (photo: GalleryPhoto) => {
    if (
      roundStatus === 'submitted' ||
      mutatingPhotoId ||
      batchMutating ||
      selectionRefreshing
    ) {
      return;
    }
    const isSelected = selectedMap.has(photo.id);
    const nextSelected = !isSelected;
    if (nextSelected && selectionAtMaximum) {
      setSubmitError('已達挑片上限，請先取消一張照片再改選。');
      return;
    }
    setMutatingPhotoId(photo.id);
    setSubmitError(null);

    const requestId = crypto.randomUUID();
    try {
      const result = await requestJson(
        `/api/guest/albums/${albumId}/photos/${photo.id}/selection`,
        guestSelectionResultSchema,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId,
            selected: nextSelected,
            versionId: photo.versionId,
          }),
        },
      );
      applySelectionResult(photo.id, result);
    } catch (err) {
      const code = err instanceof ApiFailure ? err.code : 'SERVICE_UNAVAILABLE';
      if (code === 'SELECTION_CHANGED' || code === 'REQUEST_ID_CONFLICT') {
        setSubmitError('選片狀態已變更，正在重新載入最新狀態。');
      } else if (code === 'SELECTION_LIMIT_REACHED') {
        setSubmitError('已達目前挑片上限，正在同步最新狀態。');
      } else {
        setSubmitError(`選片更新失敗 (${code})，請重試。`);
      }
    } finally {
      await refreshSelection(false);
      setMutatingPhotoId(null);
    }
  };

  const toggleDownloadSelection = (photoId: string) => {
    setDownloadSelectedPhotoIds((previous) => {
      const next = new Set(previous);
      if (next.has(photoId)) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
  };

  const cancelDownloadSelection = () => {
    setDownloadSelectionMode(false);
    setDownloadSelectedPhotoIds(new Set());
  };

  const selectDisplayedPage = async (photos: GalleryPhoto[]) => {
    if (
      roundStatus === 'submitted' ||
      mutatingPhotoId ||
      batchMutating ||
      selectionRefreshing
    ) {
      return;
    }

    const pendingPhotos = planSelectionBatch(
      photos,
      selectedMap,
      selectedCount,
      selectionPolicy?.maximum ?? null,
    );
    if (pendingPhotos.length === 0) return;

    setBatchMutating(true);
    setSubmitError(null);
    let completed = 0;
    let failureCode: string | null = null;

    try {
      for (const photo of pendingPhotos) {
        try {
          const result = await requestJson(
            `/api/guest/albums/${albumId}/photos/${photo.id}/selection`,
            guestSelectionResultSchema,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                requestId: crypto.randomUUID(),
                selected: true,
                versionId: photo.versionId,
              }),
            },
          );
          applySelectionResult(photo.id, result);
          completed += 1;
        } catch (err) {
          failureCode =
            err instanceof ApiFailure ? err.code : 'SERVICE_UNAVAILABLE';
          break;
        }
      }
    } finally {
      const refreshed = await refreshSelection(false);
      setBatchMutating(false);
      if (failureCode) {
        const skipped = pendingPhotos.length - completed - 1;
        setSubmitError(
          `已完成選取 ${completed} 張，第 ${completed + 1} 張失敗 (${failureCode})，${skipped} 張尚未處理。${refreshed ? '已重新同步選片狀態。' : '請重新載入選片狀態。'}`,
        );
      } else if (!refreshed) {
        setSubmitError(
          '本頁選取已送出，但無法確認最新狀態，請重新載入選片狀態。',
        );
      }
    }
  };

  const submitSelection = async () => {
    if (
      submitting ||
      roundStatus === 'submitted' ||
      mutatingPhotoId ||
      batchMutating ||
      selectionRefreshing
    ) {
      return;
    }
    if (!canSubmit) return;
    if (!selectionWithinBounds) {
      setSubmitError('挑片張數尚未符合目前範圍，請依畫面提示調整。');
      setConfirmSubmitOpen(false);
      return;
    }
    if (selectedCount === 0) {
      setSubmitError('請至少選取一張照片後再送出挑片。');
      setConfirmSubmitOpen(false);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);

    const requestId = crypto.randomUUID();
    try {
      const result = await requestJson(
        `/api/guest/albums/${albumId}/selection/submit`,
        guestSelectionSubmissionResultSchema,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId,
            expectedRoundNo: roundNo,
            expectedRevision: selectionRevision,
          }),
        },
      );

      setRoundStatus('submitted');
      setSubmittedAt(result.submittedAt);
      setSelectedCount(result.selectedCount);
      setSelectionRevision(result.selectionRevision);
      setSubmitSuccess(true);
      setConfirmSubmitOpen(false);
    } catch (err) {
      const code = err instanceof ApiFailure ? err.code : 'SERVICE_UNAVAILABLE';
      if (
        code === 'SELECTION_LIMIT_REACHED' ||
        code === 'SELECTION_MINIMUM_NOT_MET'
      ) {
        await refreshSelection(false);
        setSubmitError('挑片範圍已變更，請依最新提示調整後重新送出。');
      } else if (code === 'EMPTY_SELECTION') {
        setSubmitError('請至少選取一張照片後再送出挑片。');
      } else if (
        code === 'ROUND_ALREADY_SUBMITTED' ||
        code === 'SELECTION_REVISION_MISMATCH' ||
        code === 'SELECTION_ROUND_MISMATCH'
      ) {
        await refreshSelection(false);
        setSubmitError('本輪選片狀態已提交或已變更，已重新載入最新狀態。');
      } else {
        setSubmitError(`送出挑片失敗 (${code})，請重試。`);
      }
      setConfirmSubmitOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError(null);
    const requestId = logoutRequestIdRef.current ?? crypto.randomUUID();
    logoutRequestIdRef.current = requestId;
    try {
      const response = await fetch('/api/guest/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId }),
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        const parsed = z
          .object({ error: z.object({ code: z.string() }) })
          .safeParse(body);
        const code = parsed.success
          ? parsed.data.error.code
          : 'SERVICE_UNAVAILABLE';
        throw new ApiFailure(response.status, code);
      }
      setLoggedOut(true);
      logoutRequestIdRef.current = null;
    } catch (err) {
      const code = err instanceof ApiFailure ? err.code : 'SERVICE_UNAVAILABLE';
      setLogoutError(`登出失敗 (${code})，此頁面仍保留；請使用相同請求重試。`);
    } finally {
      setLoggingOut(false);
    }
  };

  const openLightbox = (photo: GalleryPhoto, trigger: HTMLButtonElement) => {
    lastActiveElementRef.current = trigger;
    lastOpenedPhotoIdRef.current = photo.id;
    writeGuestPhotoUrl(photo, true);
    restoreComparisonFocusRef.current = false;
    setComparisonOpen(false);
    setActivePhoto(photo);
    requestAnimationFrame(() => lightboxCloseRef.current?.focus());
  };

  const closeLightbox = () => {
    if (annotationPendingRef.current) return;
    if (window.history.state?.kinoGuestLightbox) window.history.back();
    restoreComparisonFocusRef.current = false;
    setComparisonOpen(false);
    setActivePhoto(null);
  };

  useEffect(() => {
    const onHistoryChange = () => {
      if (activePhoto && annotationPendingRef.current) {
        writeGuestPhotoUrl(activePhoto, true);
        return;
      }
      const photoId = currentPhotoId();
      const photo =
        photoId && photosState.status === 'ready'
          ? photosState.value
              .flatMap((page) => page.photos)
              .find((item) => item.id === photoId)
          : undefined;
      if (!activePhoto && !photo) return;
      restoreComparisonFocusRef.current = false;
      setComparisonOpen(false);
      if (photo) {
        if (!activePhoto) {
          lastActiveElementRef.current = null;
          lastOpenedPhotoIdRef.current = photo.id;
        }
        setActivePhoto(photo);
        requestAnimationFrame(() => lightboxCloseRef.current?.focus());
      } else {
        setActivePhoto(null);
      }
    };
    window.addEventListener('popstate', onHistoryChange);
    return () => window.removeEventListener('popstate', onHistoryChange);
  }, [activePhoto, photosState]);

  const activeLightboxPhotoId = activePhoto?.id;
  const lightboxOpen = activeLightboxPhotoId !== undefined;
  useLayoutEffect(() => {
    if (lightboxOpen && lightboxRef.current) {
      lightboxWasOpenRef.current = true;
      return guardLightboxFocus(
        lightboxRef.current,
        () => lightboxCloseRef.current,
      );
    }
    if (!lightboxWasOpenRef.current) return;
    lightboxWasOpenRef.current = false;
    const opener = lastActiveElementRef.current;
    const photoId = lastOpenedPhotoIdRef.current;
    lastActiveElementRef.current = null;
    lastOpenedPhotoIdRef.current = null;
    // The modal and its focus guard must both be gone before restoring focus.
    // Direct/back-forward entry can have no live opener, so use the gallery card.
    const target = opener?.isConnected
      ? opener
      : photoId
        ? document.querySelector<HTMLButtonElement>(
            `[data-guest-photo-trigger="${photoId}"]`,
          )
        : null;
    if (
      target?.getClientRects().length &&
      !target.closest('[hidden], [inert], [aria-hidden="true"]')
    )
      target.focus({ preventScroll: true });
  }, [lightboxOpen]);
  useLayoutEffect(() => {
    if (activeLightboxPhotoId) {
      lastOpenedPhotoIdRef.current ??= activeLightboxPhotoId;
      restoreLostLightboxFocus(lightboxRef.current, lightboxCloseRef.current);
    }
  }, [activeLightboxPhotoId]);

  // Keyboard navigation for Lightbox
  useLayoutEffect(() => {
    if (!activePhoto || photosState.status !== 'ready') return;
    const photos = sortGalleryPhotos(
      photosState.value.flatMap((page) => page.photos),
      gallerySort,
    );
    const currentIndex = photos.findIndex((p) => p.id === activePhoto.id);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (
        annotationPendingRef.current &&
        ['Escape', 'ArrowLeft', 'ArrowRight'].includes(e.key)
      ) {
        e.preventDefault();
        return;
      }
      if (
        e.key !== 'Escape' &&
        e.target instanceof Element &&
        e.target.closest(
          '[data-testid="guest-annotations-panel"], [data-testid="annotation-canvas"]',
        )
      )
        return;
      if (e.key === 'Escape') {
        if (comparisonOpen) {
          closeComparison();
          e.preventDefault();
        } else closeLightbox();
      } else if (
        e.target instanceof HTMLElement &&
        (e.target.matches('input, select, textarea') ||
          e.target.isContentEditable)
      ) {
        return;
      } else if (e.key.toLowerCase() === 'i' || e.key === '\\') {
        if (
          e.isComposing ||
          e.keyCode === 229 ||
          e.ctrlKey ||
          e.altKey ||
          e.metaKey ||
          (e.shiftKey && e.key.toLowerCase() !== 'i') ||
          e.repeat ||
          annotationPendingRef.current
        )
          return;
        const target =
          e.key === '\\'
            ? allowedCompareEntryRef.current
            : infoEntryRef.current;
        if (!target || target.disabled) return;
        e.preventDefault();
        target.click();
      } else if (e.key === 'ArrowRight' && currentIndex < photos.length - 1) {
        const next = photos[currentIndex + 1];
        if (next) {
          setComparisonOpen(false);
          setActivePhoto(next);
        }
      } else if (e.key === 'ArrowLeft' && currentIndex > 0) {
        const prev = photos[currentIndex - 1];
        if (prev) {
          setComparisonOpen(false);
          setActivePhoto(prev);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activePhoto, comparisonOpen, closeComparison, gallerySort, photosState]);

  useEffect(() => {
    if (!confirmSubmitOpen) {
      if (confirmDialogWasOpenRef.current) {
        confirmDialogWasOpenRef.current = false;
        window.requestAnimationFrame(() => {
          const submitButton = submitButtonRef.current;
          if (submitButton?.isConnected && !submitButton.disabled) {
            submitButton.focus();
          } else {
            submitSuccessRef.current?.focus();
          }
        });
      }
      return;
    }

    confirmDialogWasOpenRef.current = true;
    const dialog = submitDialogRef.current;
    if (!dialog) return;

    const getDialogButtons = () =>
      Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).filter(
        (button) => !button.disabled && button.getClientRects().length > 0,
      );
    const firstButton = getDialogButtons()[0];
    if (firstButton) firstButton.focus();
    else dialog.focus();

    const handleDialogKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!submitting) {
          event.preventDefault();
          setConfirmSubmitOpen(false);
        }
        return;
      }

      if (event.key !== 'Tab') return;
      const buttons = getDialogButtons();
      const first = buttons[0];
      const last = buttons.at(-1);
      if (!first || !last) {
        event.preventDefault();
      } else if (
        (event.shiftKey &&
          (document.activeElement === first ||
            !dialog.contains(document.activeElement))) ||
        (!event.shiftKey &&
          (document.activeElement === last ||
            !dialog.contains(document.activeElement)))
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };

    document.addEventListener('keydown', handleDialogKeyDown);
    return () => document.removeEventListener('keydown', handleDialogKeyDown);
  }, [confirmSubmitOpen, submitting]);

  const loadedPhotos = useMemo(
    () =>
      photosState.status === 'ready'
        ? photosState.value.flatMap((page) => page.photos)
        : [],
    [photosState],
  );
  const photos = useMemo(
    () => sortGalleryPhotos(loadedPhotos, gallerySort),
    [loadedPhotos, gallerySort],
  );

  useEffect(() => {
    const photoId = initialPhotoIdRef.current;
    if (!photoId || photosState.status !== 'ready') return;
    const photo = photosState.value
      .flatMap((page) => page.photos)
      .find((item) => item.id === photoId);
    if (!photo) return;
    initialPhotoIdRef.current = null;
    const link = currentContentLink();
    if (link && photo.linkId) {
      writeContentLink(
        guestAlbumPath(link.albumLinkId),
        { ...link, photoId: null, photoLinkId: null },
        false,
      );
      writeGuestPhotoUrl(photo, true);
    } else {
      const albumUrl = new URL(window.location.href);
      albumUrl.searchParams.delete('photoId');
      window.history.replaceState(window.history.state, '', albumUrl);
      writeGuestPhotoUrl(photo, true);
    }
    setActivePhoto(photo);
  }, [photosState]);

  useEffect(() => {
    if (!activePhoto || !window.history.state?.kinoGuestLightbox) return;
    writeGuestPhotoUrl(activePhoto, false);
  }, [activePhoto]);

  const activePhotoIndex = photos.findIndex(
    (photo) => photo.id === activePhoto?.id,
  );
  const { navRef: photoFilmstripRef, items: photoFilmstripItems } =
    usePhotoFilmstripWindow(photos, activePhotoIndex);

  if (loggedOut) {
    return (
      <main className="guest-studio guest-state-page mx-auto max-w-xl px-6 py-16 text-center">
        <h1 className="text-2xl font-semibold text-stone-900">
          您已登出訪客選片
        </h1>
        <p className="mt-4 text-stone-600">
          如需再次存取此相簿，請重新點擊攝影師提供的專屬邀請連結。
        </p>
      </main>
    );
  }

  if (photosState.status === 'loading') {
    return (
      <main
        className="guest-studio guest-state-page mx-auto max-w-4xl px-6 py-16 text-center"
        role="status"
      >
        {galleryPageError === 'RECONNECTING' ? (
          '相簿連線暫時中斷，恢復後會自動顯示。'
        ) : (
          <span className="sr-only">正在準備相簿</span>
        )}
      </main>
    );
  }

  if (photosState.status === 'error') {
    if (photosState.statusCode === 401) {
      return (
        <GuestRestrictedAlbum
          albumId={albumId}
          loggingOut={loggingOut}
          logoutError={logoutError}
          onLogout={() => void handleLogout()}
        />
      );
    }
    return (
      <main className="guest-studio guest-state-page mx-auto mt-12 max-w-xl px-6">
        <section
          role="alert"
          className="guest-state-card rounded-lg border border-amber-300 bg-amber-50 p-6 text-stone-900"
        >
          <h2 className="text-lg font-semibold">目前無法開啟相簿</h2>
          <button
            type="button"
            className="mt-2 min-h-11 underline"
            onClick={() => {
              setPhotosState({ status: 'loading' });
              setReadAttempt((n) => n + 1);
            }}
          >
            重新讀取相簿
          </button>
        </section>
      </main>
    );
  }

  const navigatePreview = (photo: GalleryPhoto | undefined) => {
    if (!photo || annotationPendingRef.current) return;
    setComparisonOpen(false);
    setActivePhoto(photo);
  };

  // Album-wide photographer notes remain read-only in browse-only links;
  // never add them to an invitation's private conversation.
  const photographerFeedback = (active: boolean) =>
    activePhoto && (
      <details className="kino-client-feedback-history">
        <summary>
          <StudioIcon name="comment" width={20} height={20} />
          <span>攝影師意見</span>
        </summary>
        <AlbumOwnerFeedback
          hideEmpty
          key={`owner-feedback:${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
          role="guest"
          kind="all"
          albumId={albumId}
          photoId={activePhoto.id}
          versionId={activePhoto.versionId}
          filename={activePhoto.filename}
          previewUrl={activePhoto.previewUrl}
          canvasContainer={active ? annotationCanvasHost : null}
          onCanvasPortalActiveChange={setOwnerFeedbackCanvasActive}
          canvasSuppressed={annotationCanvasPortalActive}
          onUnauthorized={onAnnotationsUnauthorized}
        />
      </details>
    );
  const canSelect = selectionState.status === 'ready';
  const selectionBusy =
    selectionRefreshing || batchMutating || mutatingPhotoId !== null;

  return (
    <HumanPhotoViewsProvider
      key={'guest-views:' + albumId}
      mode="guest"
      albumId={albumId}
    >
      <GuestTagsProvider
        albumId={albumId}
        photoIds={loadedPhotos.map((photo) => photo.id)}
      >
        <GuestFeedbackProvider albumId={albumId} photos={loadedPhotos}>
          <div className="guest-studio guest-gallery-page min-h-screen bg-stone-50 pb-28 text-stone-900">
            <ClientActivityTracker albumId={albumId} />
            {logoutError && (
              <div
                role="alert"
                className="mx-auto mt-4 max-w-6xl px-4 text-sm text-red-800 sm:px-6"
              >
                {logoutError}
              </div>
            )}

            <GuestAlbumHero
              key={'hero:' + albumId}
              albumId={albumId}
              title={canSelect ? 'Kino Pick 線上挑片' : 'Kino Pick 相簿'}
              fallbackSrc={
                photos.find((photo) => photo.thumbnailUrl)?.thumbnailUrl ?? null
              }
              actions={
                <>
                  <GuestDeliveryNotifications
                    albumId={albumId}
                    onOpen={() => setOpenPanel(null)}
                    anotherPanelOpen={openPanel !== null}
                  />
                  {hasGuestDownloadTools && (
                    <button
                      type="button"
                      className="guest-hero-button"
                      onFocusCapture={trackDownloadFocus}
                      aria-label="下載"
                      title="下載"
                      aria-expanded={openPanel === 'download'}
                      onClick={() => togglePanel('download')}
                    >
                      <StudioIcon name="download" width={20} height={20} />
                    </button>
                  )}
                  <div className="guest-more-anchor" ref={moreAnchorRef}>
                    <button
                      type="button"
                      className="guest-hero-button"
                      ref={moreButtonRef}
                      aria-label="更多功能"
                      title="更多功能"
                      aria-expanded={openPanel === 'more'}
                      aria-controls={
                        openPanel === 'more'
                          ? 'guest-album-more-menu'
                          : undefined
                      }
                      onClick={() => togglePanel('more')}
                    >
                      <StudioIcon name="more" width={22} height={22} />
                    </button>
                    {visitedPanels.more && (
                      <div
                        className="guest-more-menu"
                        hidden={openPanel !== 'more'}
                        id="guest-album-more-menu"
                        aria-label="更多功能選項"
                        role="region"
                      >
                        {downloadQualities.length > 0 && photos.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (downloadSelectionMode)
                                cancelDownloadSelection();
                              else setDownloadSelectionMode(true);
                              setOpenPanel(null);
                            }}
                          >
                            {downloadSelectionMode ? '結束多選' : '多選照片'}
                          </button>
                        )}
                        <GuestHistoryLink albumId={albumId} />
                        <Button
                          type="button"
                          variant="outline"
                          disabled={loggingOut}
                          onClick={() => void handleLogout()}
                          aria-label="登出相簿"
                        >
                          {loggingOut ? '登出中…' : '登出相簿'}
                        </Button>
                        {(canSelect ||
                          albumAccess?.permissions.can_comment ||
                          albumAccess?.permissions.can_tag) && (
                          <details className="guest-more-extra">
                            <summary>更多挑片工具</summary>
                            {canSelect && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={
                                  photoFilter !== 'all' ||
                                  Boolean(nextCursor) ||
                                  roundStatus === 'submitted' ||
                                  selectionBusy ||
                                  photos.length === 0 ||
                                  planSelectionBatch(
                                    photos,
                                    selectedMap,
                                    selectedCount,
                                    selectionPolicy?.maximum ?? null,
                                  ).length === 0
                                }
                                onClick={() => void selectDisplayedPage(photos)}
                              >
                                {photos.length > 0 &&
                                photos.every(
                                  (photo) =>
                                    selectedMap.get(photo.id) ===
                                    photo.versionId,
                                )
                                  ? '已全數選取'
                                  : '選取全部照片'}
                              </Button>
                            )}
                            {canSelect && (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={selectionRefreshing || selectionBusy}
                                onClick={() => void refreshSelection(true)}
                                aria-label="重新整理挑片狀態與政策"
                              >
                                {selectionRefreshing
                                  ? '重新整理中…'
                                  : '重新整理挑片狀態'}
                              </Button>
                            )}
                            {visitedPanels.more && (
                              <div className="guest-album-utilities">
                                <GuestBatchCommentComposer
                                  albumId={albumId}
                                  photos={photos}
                                  onUnauthorized={onAnnotationsUnauthorized}
                                />
                                <GuestBatchTagControls
                                  photos={photos}
                                  selectedPhotoIds={[...selectedMap.keys()]}
                                />
                              </div>
                            )}
                          </details>
                        )}
                      </div>
                    )}
                  </div>
                </>
              }
              meta={
                <>
                  {!nextCursor && <span>{photos.length} 張照片</span>}
                  {canSelect && (
                    <span>
                      第 {roundNo} 輪挑片
                      {roundStatus === 'submitted' && '・已送出凍結'}
                    </span>
                  )}
                  <GuestExpiry expiry={albumAccess?.inviteExpiresAt} />
                </>
              }
            />

            <main className="guest-gallery-content mx-auto max-w-6xl px-4 py-6 sm:px-6">
              <header className="guest-gallery-intro sr-only">
                <h2>相簿照片</h2>
              </header>
              <GuestSharedReviewLinks albumId={albumId} />

              {submitSuccess && (
                <div
                  role="status"
                  ref={submitSuccessRef}
                  tabIndex={-1}
                  className="guest-submission-success mb-6 rounded-md border border-emerald-300 bg-emerald-50 p-4 text-emerald-900"
                >
                  <p className="font-semibold">✓ 挑片已成功送出！</p>
                  <p className="mt-1 text-sm text-emerald-800">
                    您的選片結果已永久封存送交攝影師，本輪選片已鎖定。星等與收藏的後續變更不會改寫此快照。
                  </p>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="guest-submission-error mb-6 rounded-md border border-red-300 bg-red-50 p-4 text-red-900"
                >
                  <p className="text-sm font-medium">{submitError}</p>
                </div>
              )}

              {selectionState.status === 'error' &&
                selectionState.statusCode !== 401 &&
                selectionState.code !== 'GUEST_SELECTION_DISABLED' && (
                  <div
                    role="alert"
                    className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-950"
                  >
                    <p className="text-sm">
                      選片狀態無法同步 ({selectionState.code}
                      )。請重新載入後再繼續。
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={selectionRefreshing}
                      onClick={() => void refreshSelection(true)}
                    >
                      {selectionRefreshing ? '重新載入中…' : '重新載入選片狀態'}
                    </Button>
                  </div>
                )}

              <div
                role="navigation"
                aria-label="相簿分頁"
                className="guest-gallery-toolbar mb-4 flex flex-wrap items-center justify-between gap-3"
              >
                <GuestFavoriteIds>
                  {(favorites) => (
                    <GuestPhotoFilters
                      value={photoFilter}
                      onChange={setPhotoFilter}
                      counts={{
                        all: photos.length,
                        selected: canSelect
                          ? photos.filter((photo) => selectedMap.has(photo.id))
                              .length
                          : null,
                        favorite: favorites
                          ? photos.filter((photo) => favorites.has(photo.id))
                              .length
                          : null,
                        recommended: photos.filter(
                          (photo) => photo.photographerRecommended,
                        ).length,
                      }}
                    />
                  )}
                </GuestFavoriteIds>
                <div className="flex flex-wrap items-center gap-2">
                  <GuestFeedbackReadStatus />
                  <GallerySortSelect
                    value={gallerySort}
                    onChange={setGallerySort}
                    hasMore={nextCursor !== null}
                  />
                  <PrototypeSegment
                    className="gallery-view-switch"
                    label="圖庫顯示方式"
                    value={galleryView}
                  >
                    <button
                      type="button"
                      aria-pressed={galleryView === 'masonry'}
                      title="瀑布流"
                      onClick={() => changeGalleryView('masonry')}
                    >
                      <StudioIcon name="wall" width={20} height={20} />
                      <span className="sr-only">瀑布流</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={galleryView === 'list'}
                      title="圖片清單"
                      onClick={() => changeGalleryView('list')}
                    >
                      <StudioIcon name="list" width={20} height={20} />
                      <span className="sr-only">圖片清單</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={galleryView === 'large'}
                      title="大圖"
                      onClick={() => changeGalleryView('large')}
                    >
                      <StudioIcon name="big" width={20} height={20} />
                      <span className="sr-only">大圖</span>
                    </button>
                  </PrototypeSegment>
                </div>
              </div>

              {galleryPageError && (
                <p role="status" className="mb-4 text-sm text-stone-600">
                  {galleryPageError === 'RECONNECTING'
                    ? '連線不穩，已顯示可用照片。'
                    : '部分照片資料無法讀取，請聯絡攝影師。'}
                </p>
              )}

              <div
                className="guest-panel"
                onFocusCapture={trackDownloadFocus}
                aria-label="下載選項"
                role="region"
                hidden={
                  !hasGuestDownloadTools ||
                  (openPanel !== 'download' && !downloadSelectionMode)
                }
              >
                <GuestZipDownloads
                  albumId={albumId}
                  albumName="Kino-Pick-相簿"
                  downloadSelectedPhotoIds={[...downloadSelectedPhotoIds]}
                  onQualitiesChange={setDownloadQualities}
                  selectionMode={{
                    active: downloadSelectionMode,
                    onStart: () => setDownloadSelectionMode(true),
                    onCancel: cancelDownloadSelection,
                  }}
                />
                <div className="guest-album-utilities">
                  {visitedPanels.download && hasPhotoDownloads && (
                    <GuestDownloadsPanel
                      albumId={albumId}
                      compact
                      onViewAccessLost={onAnnotationsUnauthorized}
                    />
                  )}
                  {deliveryScope &&
                    (visitedPanels.download || !hasPhotoDownloads) && (
                      <GuestDeliveryPanel
                        key={deliveryScope}
                        albumId={albumId}
                        {...(albumAccess && { expectedAccess: albumAccess })}
                        onAvailable={reportDeliveryAvailable}
                      />
                    )}
                </div>
              </div>

              {photos.length === 0 ? (
                <div className="rounded-lg border border-dashed border-stone-300 py-16 text-center text-stone-500">
                  此相簿目前沒有照片。
                </div>
              ) : (
                <GuestFavoriteIds>
                  {(favorites) => (
                    <>
                      <ul
                        ref={setMasonryList}
                        data-multi={downloadSelectionMode || undefined}
                        data-locked={roundStatus === 'submitted' || undefined}
                        className={
                          'guest-photo-grid ' +
                          (galleryView === 'masonry'
                            ? 'gallery-masonry'
                            : galleryView === 'list'
                              ? 'gallery-list'
                              : 'gallery-large')
                        }
                        aria-label="相簿照片列表"
                      >
                        {photos.map((photo, photoIndex) => {
                          const isSelected = selectedMap.has(photo.id);
                          const isDownloadSelected =
                            downloadSelectedPhotoIds.has(photo.id);
                          return (
                            <li
                              key={photo.id}
                              className="guest-photo-card group relative"
                              hidden={
                                !matchesPhotoFilter(photoFilter, {
                                  selected: isSelected,
                                  favorite: favorites?.has(photo.id) ?? false,
                                  recommended: Boolean(
                                    photo.photographerRecommended,
                                  ),
                                })
                              }
                              data-picked={isSelected || undefined}
                              data-download-picked={
                                isDownloadSelected || undefined
                              }
                            >
                              <button
                                type="button"
                                data-guest-photo-trigger={photo.id}
                                onClick={(event) =>
                                  downloadSelectionMode
                                    ? toggleDownloadSelection(photo.id)
                                    : openLightbox(photo, event.currentTarget)
                                }
                                aria-pressed={
                                  downloadSelectionMode
                                    ? isDownloadSelected
                                    : undefined
                                }
                                style={{
                                  aspectRatio:
                                    galleryView === 'list'
                                      ? '4 / 3'
                                      : photo.width && photo.height
                                        ? `${photo.width} / ${photo.height}`
                                        : '4 / 3',
                                }}
                                className="guest-photo-preview w-full overflow-hidden bg-stone-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-700"
                                aria-label={`${downloadSelectionMode ? '勾選下載' : '檢視大圖'} ${photo.filename}`}
                              >
                                {photo.thumbnailUrl ? (
                                  <TrackedPhotoImage
                                    photoId={photo.id}
                                    versionId={photo.versionId}
                                    // The 320px thumbnail is blurry at this size.
                                    src={
                                      galleryView === 'large' &&
                                      photo.previewUrl
                                        ? photo.previewUrl
                                        : photo.thumbnailUrl
                                    }
                                    alt={photo.filename}
                                    guestWallAdmission
                                    loading={photoIndex < 4 ? 'eager' : 'lazy'}
                                    fetchPriority={
                                      photoIndex === 0 ? 'high' : 'auto'
                                    }
                                    decoding="async"
                                    className={
                                      galleryView === 'large'
                                        ? 'guest-photo-image h-full w-full object-contain'
                                        : 'guest-photo-image h-full w-full object-cover'
                                    }
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-xs text-stone-400">
                                    {[
                                      'queued',
                                      'running',
                                      'retryable',
                                    ].includes(photo.processing)
                                      ? '照片處理中'
                                      : '尚無可顯示的預覽'}
                                  </div>
                                )}
                              </button>
                              <span className="guest-photo-marks">
                                {photo.isPinned && (
                                  <span>
                                    <StudioIcon
                                      name="pin"
                                      width={14}
                                      height={14}
                                    />
                                    置頂
                                  </span>
                                )}
                                {(photo.versionNo ?? 1) > 1 && (
                                  <span>V{photo.versionNo}</span>
                                )}
                                {photo.photographerRecommended && (
                                  <span>攝影師推薦</span>
                                )}
                                {(photo.visibleCommentCount ?? 0) > 0 && (
                                  <span>
                                    <StudioIcon
                                      name="comment"
                                      width={14}
                                      height={14}
                                    />
                                    {photo.visibleCommentCount}
                                    <span className="sr-only"> 則留言</span>
                                  </span>
                                )}
                                {galleryView === 'masonry' && (
                                  <GuestRatingBadge photo={photo} />
                                )}
                              </span>
                              {canSelect && !downloadSelectionMode && (
                                <label
                                  className="guest-pick-control"
                                  data-selected={isSelected}
                                  title={isSelected ? '取消選取' : '選取照片'}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    disabled={
                                      roundStatus === 'submitted' ||
                                      selectionBusy ||
                                      (!isSelected && selectionAtMaximum)
                                    }
                                    onChange={() => void toggleSelection(photo)}
                                    aria-label={`選取 ${photo.filename}`}
                                    className="guest-photo-select-input"
                                  />
                                  <i aria-hidden="true">
                                    <StudioIcon
                                      name="check"
                                      width={18}
                                      height={18}
                                    />
                                  </i>
                                </label>
                              )}

                              <div className="guest-photo-caption">
                                <span
                                  className="min-w-0 truncate text-xs text-stone-600"
                                  title={photoDisplayName(photo.filename)}
                                >
                                  <span className="guest-gallery-name">
                                    {photoDisplayName(photo.filename)}
                                  </span>
                                </span>
                              </div>
                              {downloadSelectionMode && (
                                <label className="guest-download-choice">
                                  <input
                                    type="checkbox"
                                    checked={isDownloadSelected}
                                    onChange={() =>
                                      toggleDownloadSelection(photo.id)
                                    }
                                    aria-label={`選取下載 ${photo.filename}`}
                                  />
                                  <i aria-hidden="true">
                                    <StudioIcon
                                      name="check"
                                      width={18}
                                      height={18}
                                    />
                                  </i>
                                </label>
                              )}
                              <div className="guest-tile-controls">
                                <GuestFeedbackControls
                                  photo={photo}
                                  compact
                                  favoriteOnly={galleryView === 'masonry'}
                                />
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="guest-filter-empty">
                        <b>這裡還沒有照片</b>
                        <p>
                          {photoFilter === 'selected'
                            ? '回到全部照片，點右下角的圓圈就能選。'
                            : photoFilter === 'favorite'
                              ? '點照片上的愛心就會收在這裡。'
                              : '換一個篩選條件看看。'}
                        </p>
                        <button
                          type="button"
                          onClick={() => setPhotoFilter('all')}
                        >
                          看全部照片
                        </button>
                      </div>
                    </>
                  )}
                </GuestFavoriteIds>
              )}
            </main>

            {/* Floating Bottom Selection Bar */}
            {canSelect && (
              <aside
                aria-label="選片統計與送出列"
                className="guest-selection-bar fixed bottom-0 left-0 right-0 z-30 border-t border-stone-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur sm:px-6"
              >
                <div className="guest-selection-bar-content mx-auto flex max-w-6xl items-center justify-between gap-4">
                  <div>
                    <p className="text-base font-semibold text-stone-900">
                      已選 {selectedCount}
                      {selectionPolicy?.maximum != null &&
                        ` / ${selectionPolicy.maximum}`}{' '}
                      張
                    </p>
                    {roundStatus === 'submitted' && (
                      <p className="text-xs text-stone-500">
                        本輪挑片已於{' '}
                        {submittedAt
                          ? new Date(submittedAt).toLocaleString()
                          : '已完成'}{' '}
                        送出凍結
                      </p>
                    )}
                    {selectionPolicy && (
                      <p
                        role="status"
                        data-testid="guest-effective-selection-policy"
                        className="text-xs text-stone-500"
                      >
                        {roundStatus === 'open' &&
                          selectionPolicy.maximum !== null &&
                          (selectionAtMaximum
                            ? '已達上限，取消一張後即可改選。'
                            : `還能選 ${selectionPolicy.maximum - selectedCount} 張。`)}
                        本次挑片：至少 {selectionPolicy.minimum} 張 ·{' '}
                        {selectionPolicy.maximum === null
                          ? '不設上限'
                          : `最多 ${selectionPolicy.maximum} 張`}
                        。
                      </p>
                    )}
                  </div>

                  <div>
                    {roundStatus === 'open' && canSubmit ? (
                      <Button
                        type="button"
                        ref={submitButtonRef}
                        disabled={
                          !selectionWithinBounds || submitting || selectionBusy
                        }
                        onClick={() => setConfirmSubmitOpen(true)}
                        aria-label="送出挑片"
                        className="guest-submit-button"
                      >
                        {submitting ? '送出中…' : '送出挑片'}
                      </Button>
                    ) : roundStatus !== 'open' ? (
                      <span className="inline-flex items-center rounded-md bg-stone-100 px-3 py-1.5 text-xs font-semibold text-stone-700">
                        已完成提交
                      </span>
                    ) : null}
                  </div>
                </div>
              </aside>
            )}

            {/* Confirmation Dialog */}
            {confirmSubmitOpen && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={confirmTitleId}
                aria-describedby={confirmDescId}
                ref={submitDialogRef}
                tabIndex={-1}
                className="guest-confirm-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
              >
                <div className="guest-confirm-card w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
                  <h2
                    id={confirmTitleId}
                    className="text-lg font-semibold text-stone-900"
                  >
                    確認送出挑片？
                  </h2>
                  <p id={confirmDescId} className="mt-2 text-sm text-stone-600">
                    您目前共選取了{' '}
                    <strong className="text-stone-900">{selectedCount}</strong>{' '}
                    張照片。 送出挑片後，本輪選片將會
                    <strong>凍結並永久封存</strong>
                    送交攝影師，您將無法再修改本輪的選取結果。
                  </p>

                  <div className="guest-confirm-actions mt-6 flex justify-end gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => setConfirmSubmitOpen(false)}
                    >
                      返回修改
                    </Button>
                    <Button
                      type="button"
                      disabled={submitting}
                      onClick={() => void submitSelection()}
                      aria-label="確認送出本輪挑片"
                      className="guest-submit-button"
                    >
                      {submitting ? '送出中…' : '確認送出'}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Lightbox Modal */}
            {activePhoto && (
              <div className="kino-photo-detail-overlay guest-photo-detail-overlay">
                <div
                  ref={lightboxRef}
                  role="dialog"
                  aria-modal="true"
                  data-lightbox-panel={lightboxPanel ?? 'closed'}
                  data-filmstrip-open={lightboxFilmstripOpen}
                  aria-labelledby={lightboxTitleId}
                  className={
                    photoToolsOpen
                      ? 'kino-photo-detail-dialog kino-redesign-lightbox guest-photo-detail-dialog'
                      : 'kino-photo-detail-dialog kino-redesign-lightbox guest-photo-detail-dialog kino-photo-detail-dialog--tools-collapsed'
                  }
                  tabIndex={-1}
                >
                  <div className="kino-photo-detail-header guest-photo-detail-header">
                    <div className="min-w-0">
                      <p className="kino-photo-detail-eyebrow">
                        GUEST / PHOTO DETAIL
                      </p>
                      <h2
                        id={lightboxTitleId}
                        className="kino-photo-detail-title"
                        aria-label={activePhoto.filename}
                      >
                        {photoDisplayName(activePhoto.filename)}
                      </h2>
                      <p className="kino-photo-detail-index">
                        {activePhotoIndex + 1} / {photos.length}
                      </p>
                    </div>
                    <div className="guest-photo-detail-actions">
                      <div
                        className="kino-lightbox-zoom-toolbar"
                        ref={setZoomToolbar}
                      />
                      <button
                        type="button"
                        className="kino-lightbox-info"
                        ref={infoEntryRef}
                        aria-keyshortcuts="I"
                        aria-label="資訊"
                        title="資訊"
                        aria-pressed={lightboxPanel === 'info'}
                        disabled={annotationPending}
                        onClick={() => showLightboxPanel('info')}
                      >
                        <StudioIcon name="info" width={20} height={20} />
                      </button>
                      <Button
                        disabled={annotationPending}
                        ref={lightboxCloseRef}
                        type="button"
                        variant="outline"
                        onClick={closeLightbox}
                        aria-label="關閉預覽"
                        className="kino-photo-detail-close guest-photo-detail-close"
                      >
                        <StudioIcon name="close" width={22} height={22} />{' '}
                        <span className="sr-only">返回相簿</span>
                      </Button>
                    </div>
                  </div>

                  <div className="guest-photo-pane">
                    <div className="kino-photo-detail-stage guest-photo-stage">
                      {!comparisonOpen && historicalPreview && (
                        <p role="status" className="kino-version-preview-label">
                          正在查看第 {historicalPreview.versionNo} 版
                        </p>
                      )}
                      {!comparisonOpen &&
                        !annotationCanvasPortalActive &&
                        !ownerFeedbackCanvasActive &&
                        (historicalPreview?.url || activePhoto.previewUrl ? (
                          <PhotoZoom
                            photoKey={`${activePhoto.id}:${historicalPreview?.versionId ?? activePhoto.versionId}`}
                            toolbarTarget={zoomToolbar}
                            downloads={
                              historicalPreview
                                ? {}
                                : {
                                    preview: downloadQualities.includes(
                                      'preview',
                                    )
                                      ? downloadHref(
                                          activePhoto.id,
                                          activePhoto.versionId,
                                          'preview',
                                        )
                                      : undefined,
                                    original: downloadQualities.includes(
                                      'original',
                                    )
                                      ? downloadHref(
                                          activePhoto.id,
                                          activePhoto.versionId,
                                          'original',
                                        )
                                      : undefined,
                                  }
                            }
                          >
                            <TrackedPhotoImage
                              photoId={activePhoto.id}
                              versionId={
                                historicalPreview?.versionId ??
                                activePhoto.versionId
                              }
                              src={
                                historicalPreview?.url ??
                                activePhoto.previewUrl ??
                                undefined
                              }
                              alt={
                                historicalPreview
                                  ? `${activePhoto.filename}，第 ${historicalPreview.versionNo} 版`
                                  : activePhoto.filename
                              }
                              fetchPriority="high"
                              decoding="async"
                              className="kino-photo-detail-image guest-photo-detail-image"
                            />
                            {!historicalPreview && (
                              <LightboxCommentMarkers
                                markers={linkedGuestCommentMarkers(
                                  markerAnnotations,
                                  markerComments,
                                  activePhoto.id,
                                  activePhoto.versionId,
                                )}
                                onActivate={(commentId) => {
                                  setLightboxPanel('comments');
                                  requestAnimationFrame(() =>
                                    requestAnimationFrame(() => {
                                      const item =
                                        lightboxRef.current?.querySelector<HTMLElement>(
                                          `[data-testid="comment-item-${commentId}"]`,
                                        );
                                      item?.scrollIntoView({
                                        block: 'center',
                                      });
                                      item?.focus({ preventScroll: true });
                                    }),
                                  );
                                }}
                              />
                            )}
                          </PhotoZoom>
                        ) : (
                          <p role="status" className="kino-photo-detail-error">
                            大圖預覽處理中…
                          </p>
                        ))}
                      <div
                        ref={setComparisonStage}
                        className="kino-guest-comparison-stage"
                      />
                      <div
                        ref={setAnnotationCanvasHostRef}
                        className="kino-photo-detail-canvas-host"
                      />
                    </div>
                    <aside
                      id={photoToolsId}
                      hidden={!photoToolsOpen}
                      inert={!photoToolsOpen}
                      className="kino-photo-detail-tools guest-photo-tools"
                    >
                      <div className="kino-lightbox-panel-header">
                        <PrototypeSegment
                          className="kino-lightbox-panel-tabs"
                          label="照片詳細分類"
                          value={lightboxPanel ?? 'closed'}
                        >
                          {(['info', 'comments', 'versions'] as const)
                            .filter(lightboxPanelAvailable)
                            .map((panel) => (
                              <button
                                key={panel}
                                type="button"
                                disabled={isLightboxPanelBlocked(panel)}
                                aria-pressed={lightboxPanel === panel}
                                onClick={() => {
                                  if (lightboxPanel !== panel)
                                    showLightboxPanel(panel);
                                }}
                              >
                                {panel === 'info'
                                  ? '資訊'
                                  : panel === 'comments'
                                    ? '留言'
                                    : '版本'}
                              </button>
                            ))}
                        </PrototypeSegment>
                        <button
                          type="button"
                          className="kino-lightbox-panel-close"
                          aria-label="收起詳細"
                          onClick={() => {
                            setComparisonOpen(false);
                            setLightboxPanel(null);
                          }}
                          disabled={annotationPending}
                        >
                          <StudioIcon name="close" width={20} height={20} />
                        </button>
                      </div>
                      {activePhoto.photographerRecommended &&
                        lightboxPanel === 'info' && (
                          <p className="guest-photographer-badge">
                            <StudioIcon
                              name="star"
                              width={20}
                              height={20}
                              fill="currentColor"
                            />{' '}
                            攝影師推薦
                          </p>
                        )}
                      {lightboxPanel === 'info' && (
                        <LightboxPhotoFacts
                          key={`${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
                          filename={activePhoto.filename}
                          width={activePhoto.width}
                          height={activePhoto.height}
                          url={`/api/guest/photos/${encodeURIComponent(activePhoto.id)}/versions/${encodeURIComponent(activePhoto.versionId)}/capture-metadata`}
                        />
                      )}
                      <details
                        data-lightbox-panel="info"
                        className="kino-lightbox-tool kino-info-disclosure"
                        open
                      >
                        <summary>
                          <span>我的標籤</span>
                        </summary>
                        <GuestTagControls
                          photoId={activePhoto.id}
                          versionId={activePhoto.versionId}
                          compact
                        />
                      </details>
                      {!showGuestComments &&
                        albumAccess?.permissions.can_view &&
                        lightboxPanel === 'info' &&
                        photographerFeedback(true)}
                      {!comparisonOpen && showGuestComments && (
                        <LightboxFeedback
                          key={activePhoto.id + ':' + activePhoto.versionId}
                          drawing={(drawingActive) => (
                            <GuestAnnotationsPanel
                              key={
                                'annotations:' +
                                albumId +
                                ':' +
                                activePhoto.id +
                                ':' +
                                activePhoto.versionId
                              }
                              albumId={albumId}
                              photoId={activePhoto.id}
                              versionId={activePhoto.versionId}
                              filename={activePhoto.filename}
                              previewUrl={activePhoto.previewUrl}
                              canvasContainer={
                                drawingActive ? annotationCanvasHost : null
                              }
                              onCanvasPortalActiveChange={
                                setAnnotationCanvasPortalActive
                              }
                              isCurrentVersion={true}
                              freehandReadCapability={true}
                              onPendingChange={onAnnotationPendingChange}
                              onUnauthorized={onAnnotationsUnauthorized}
                              onMarkerSnapshot={setMarkerAnnotations}
                              linkableComments={markerComments}
                            />
                          )}
                        >
                          {(feedbackActive) => (
                            <>
                              <GuestCommentsPanel
                                key={`${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
                                albumId={albumId}
                                photoId={activePhoto.id}
                                versionId={activePhoto.versionId}
                                filename={activePhoto.filename}
                                onUnauthorized={onAnnotationsUnauthorized}
                                onMarkerSnapshot={setMarkerComments}
                                extraHistory={photographerFeedback(
                                  feedbackActive,
                                )}
                                onVisibleCommentCount={updateWallCommentCount}
                              />
                              {!albumAccess?.permissions.can_comment &&
                                photographerFeedback(feedbackActive)}
                            </>
                          )}
                        </LightboxFeedback>
                      )}
                      <section
                        data-lightbox-panel="versions"
                        className="kino-info-section"
                      >
                        {canCompareVersions && comparisonOpen && (
                          <GuestVersionComparison
                            key={`${albumId}:${activePhoto.id}`}
                            albumId={albumId}
                            photoId={activePhoto.id}
                            filename={activePhoto.filename}
                            initialMode={comparisonStartMode}
                            canvasTarget={comparisonStage}
                            toolbar={zoomToolbar}
                            onPendingChange={onAnnotationPendingChange}
                            onUnauthorized={onAnnotationsUnauthorized}
                            onClose={() => {
                              if (annotationPendingRef.current) return;
                              closeComparison();
                            }}
                          />
                        )}
                        {canCompareVersions &&
                          !annotationPending &&
                          !comparisonOpen && (
                            <GuestVersionComparisonButton
                              key={`${albumId}:${activePhoto.id}`}
                              albumId={albumId}
                              photoId={activePhoto.id}
                              opened={comparisonOpen}
                              buttonRef={comparisonButtonRef}
                              onOpen={(mode) => {
                                if (!annotationPendingRef.current) {
                                  setLightboxPanel('versions');
                                  setComparisonStartMode(mode);
                                  setComparisonOpen(true);
                                }
                              }}
                              onClose={() => {
                                closeComparison();
                              }}
                            />
                          )}
                        {canCompareVersions && lightboxPanel === 'versions' && (
                          <GuestVersionCards
                            key={`${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
                            albumId={albumId}
                            photoId={activePhoto.id}
                            onPreviewVersion={(version) => {
                              setComparisonOpen(false);
                              setVersionPreview({
                                photoId: activePhoto.id,
                                headVersionId: activePhoto.versionId,
                                versionId: version.versionId,
                                versionNo: version.versionNo,
                                url: version.previewUrl,
                              });
                            }}
                          />
                        )}
                        {approvalVisibilityScope && (
                          <GuestVersionApprovalsPanel
                            key={approvalVisibilityScope}
                            albumId={albumId}
                            photoId={activePhoto.id}
                            filename={activePhoto.filename}
                            accessScope={approvalAccessScope}
                            visibilityScope={approvalVisibilityScope}
                            onAvailabilityChange={onApprovalAvailabilityChange}
                          />
                        )}
                      </section>
                    </aside>
                  </div>
                  <div
                    className="kino-lightbox-actions"
                    role="group"
                    aria-label="照片操作"
                  >
                    <div className="kino-guest-feedback-row">
                      <GuestFeedbackControls photo={activePhoto} compact />
                    </div>
                    <div className="kino-guest-action-row">
                      {canSelect && (
                        <label
                          className="guest-photo-selection flex cursor-pointer items-center gap-1.5 text-sm"
                          data-selected={selectedMap.has(activePhoto.id)}
                        >
                          <input
                            type="checkbox"
                            checked={selectedMap.has(activePhoto.id)}
                            disabled={
                              roundStatus === 'submitted' ||
                              selectionBusy ||
                              (!selectedMap.has(activePhoto.id) &&
                                selectionAtMaximum)
                            }
                            onChange={() => void toggleSelection(activePhoto)}
                            aria-label="選這張"
                            className="guest-photo-selection-input"
                          />
                          {selectedMap.has(activePhoto.id) && (
                            <StudioIcon
                              name="check"
                              width={18}
                              height={18}
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {selectedMap.has(activePhoto.id)
                              ? '已選'
                              : '選這張'}
                          </span>
                        </label>
                      )}
                      {(['comments', 'versions'] as const)
                        .filter(lightboxPanelAvailable)
                        .map((panel) => (
                          <button
                            key={panel}
                            type="button"
                            disabled={isLightboxPanelBlocked(panel)}
                            aria-label={panel === 'comments' ? '留言' : '版本'}
                            aria-pressed={lightboxPanel === panel}
                            onClick={() => showLightboxPanel(panel)}
                          >
                            <StudioIcon
                              name={
                                panel === 'comments' ? 'comment' : 'version'
                              }
                              width={20}
                              height={20}
                            />
                            <span className="kino-lightbox-action-label">
                              {panel === 'comments' ? '留言' : '版本'}
                            </span>
                          </button>
                        ))}
                      <button
                        type="button"
                        className="kino-filmstrip-toggle"
                        aria-label={
                          lightboxFilmstripOpen
                            ? '收起相簿照片縮圖列'
                            : '顯示相簿照片縮圖列'
                        }
                        title={
                          lightboxFilmstripOpen ? '收起縮圖列' : '顯示縮圖列'
                        }
                        aria-expanded={lightboxFilmstripOpen}
                        onClick={toggleLightboxFilmstrip}
                      >
                        <StudioIcon name="image" width={20} height={20} />
                      </button>
                    </div>
                  </div>
                  <div className="kino-photo-detail-navigation">
                    <button
                      type="button"
                      className="kino-photo-detail-step"
                      aria-label="上一張照片"
                      title="上一張照片"
                      disabled={annotationPending || activePhotoIndex <= 0}
                      onClick={() =>
                        navigatePreview(photos[activePhotoIndex - 1])
                      }
                    >
                      <StudioIcon
                        name="chevronDown"
                        width={20}
                        height={20}
                        style={{ transform: 'rotate(90deg)' }}
                      />
                    </button>
                    <span className="kino-photo-detail-index">
                      {activePhotoIndex + 1} / {photos.length}
                    </span>
                    <button
                      type="button"
                      className="kino-photo-detail-step"
                      aria-label="下一張照片"
                      title="下一張照片"
                      disabled={
                        annotationPending ||
                        activePhotoIndex >= photos.length - 1
                      }
                      onClick={() =>
                        navigatePreview(photos[activePhotoIndex + 1])
                      }
                    >
                      <StudioIcon
                        name="chevronDown"
                        width={20}
                        height={20}
                        style={{ transform: 'rotate(-90deg)' }}
                      />
                    </button>
                  </div>
                  <nav
                    ref={photoFilmstripRef}
                    className="kino-photo-detail-thumbnails"
                    aria-label="相簿照片縮圖列"
                  >
                    {photoFilmstripItems.map(({ photo, index }) => (
                      <button
                        key={photo.id}
                        type="button"
                        className="kino-photo-detail-thumbnail"
                        aria-label={`切換至第 ${index + 1} 張：${photo.filename}`}
                        title={`${index + 1}. ${photoDisplayName(photo.filename)}`}
                        data-picked={
                          (canSelect && selectedMap.has(photo.id)) || undefined
                        }
                        aria-current={
                          photo.id === activePhoto.id ? 'true' : undefined
                        }
                        disabled={annotationPending}
                        onClick={() => navigatePreview(photo)}
                      >
                        {photo.thumbnailUrl ? (
                          <img
                            src={photo.thumbnailUrl}
                            className="kino-photo-detail-thumbnail-image"
                            alt=""
                            loading="eager"
                            draggable={false}
                            onContextMenu={(event) => event.preventDefault()}
                          />
                        ) : (
                          index + 1
                        )}
                      </button>
                    ))}
                  </nav>
                </div>
              </div>
            )}
          </div>
        </GuestFeedbackProvider>
      </GuestTagsProvider>
    </HumanPhotoViewsProvider>
  );
}
