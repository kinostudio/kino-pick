'use client';
import { monitorAdvancedOrganization } from './optional-control-focus';
import { galleryMarkFields } from '../../../packages/contracts/src/gallery';
import { PrototypeSegment } from './prototype-segment';
import {
  currentPhotoId,
  ownerAlbumPath,
  ownerPhotoPath,
  writeContentLink,
} from './content-links';
import { useLightboxFilmstrip } from './lightbox-filmstrip';
import { LightboxFeedback } from './lightbox-feedback';
import { guardLightboxFocus, restoreLostLightboxFocus } from './lightbox-focus';
import type { AlbumReviewSummary } from './album-review-summary';
import { useMasonryGrid } from './masonry-grid';
import {
  galleryViewUrl,
  readGalleryView,
  type GalleryView,
} from './gallery-view';
import { AlbumCoverControl } from './album-cover';
import { StudioIcon } from './studio-icons';
import { PhotoZoom } from './photo-zoom';
import {
  LightboxCommentMarkers,
  linkedOwnerCommentMarkers,
  type OwnerMarkerAnnotations,
  type OwnerMarkerComments,
} from './lightbox-comment-markers';
import {
  GallerySortSelect,
  sortGalleryPhotos,
  type GallerySort,
} from './gallery-sort';
import { photoDisplayName } from './photo-filename';
import {
  PhotographerRecommendationPolicy,
  PhotographerPhotoEditor,
  GalleryMarkControls,
  usePhotoMetadataQueue,
  type PhotoMetadata,
} from './photographer-recommendations';
import './photo-detail.css';
import './album-gallery-view.css';
import {
  ZipDownloadBar,
  type ZipQuality,
  type ZipSource,
} from './zip-download';
import './zip-download.css';
import { MatchingFilenameIndexPanel } from './matching-filename-index';
import { MatchingRuleIndexPanel } from './matching-rule-index';
import { OwnerAnnotationsPanel } from './owner-annotations';
import { OwnerVersionApprovalsPanel } from './version-approvals';
import {
  HumanPhotoViewsProvider,
  TrackedPhotoImage,
} from './human-photo-views';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import { ProcessingReview } from './processing-review';
import { PhotoVersionsPanel } from './photo-versions';
import { OwnerVersionComparisonPanel } from './owner-version-comparison';
import { OwnerCommentsPanel } from './owner-comments';
import { AlbumOwnerFeedback } from './album-owner-feedback';
import { LightboxPhotoFacts } from './capture-metadata';
import { usePhotoFilmstripWindow } from './photo-filmstrip';
import {
  setPhotoPinResultSchema,
  setPhotoPinSchema,
} from '../../../packages/contracts/src/photo-pins';

const photoPathPrefix = '/api/v1/photos/';
const photoPathOrigin = 'https://kino-pic.invalid';

function isProtectedPhotoPath(value: string) {
  if (
    !value.startsWith(photoPathPrefix) ||
    value.startsWith('//') ||
    value.includes('\\') ||
    value.includes('#')
  )
    return false;

  try {
    const url = new URL(value, photoPathOrigin);
    return (
      url.origin === photoPathOrigin && url.pathname.startsWith(photoPathPrefix)
    );
  } catch {
    return false;
  }
}

const privatePhotoPathSchema = z
  .string()
  .min(1)
  .refine(isProtectedPhotoPath, '預覽網址必須使用相簿私有圖片路徑');

const galleryPhotoSchema = z
  .object({
    id: z.string().min(1),
    linkId: z.number().int().positive().safe().optional(),
    versionId: z.string().min(1),
    versionNo: z.number().int().positive().safe().optional(),
    filename: z.string().min(1),
    ...galleryMarkFields,
    photographerRecommended: z.boolean().optional(),
    isPinned: z.boolean().optional(),
    pinRevision: z.number().int().safe().min(0).optional(),
    width: z.number().int().positive().safe().nullable(),
    height: z.number().int().positive().safe().nullable(),
    createdAt: z.iso.datetime({ offset: true }),
    processing: z.enum([
      'queued',
      'running',
      'retryable',
      'needs_review',
      'abandoned',
      'succeeded',
      'unsupported',
      'unavailable',
    ]),
    thumbnailUrl: privatePhotoPathSchema.nullable(),
    previewUrl: privatePhotoPathSchema.nullable(),
  })
  .strict();

const albumPhotosResponseSchema = z
  .object({
    photos: z.array(galleryPhotoSchema),
    nextCursor: z.string().min(1).nullable(),
  })
  .strict();

type GalleryPhoto = z.infer<typeof galleryPhotoSchema>;
type GalleryApiError = {
  status: number | null;
  kind: 'http' | 'protocol' | 'network';
};
type PhotoPinIntent = {
  body: z.infer<typeof setPhotoPinSchema>;
  actor: string;
  session: string;
  uncertain?: boolean;
  desiredSequence: number;
};

type GalleryState = {
  albumId: string;
  photos: GalleryPhoto[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: GalleryApiError | null;
};

function initialGalleryState(albumId: string): GalleryState {
  return {
    albumId,
    photos: [],
    nextCursor: null,
    loading: true,
    loadingMore: false,
    error: null,
  };
}

const processingLabels: Record<GalleryPhoto['processing'], string> = {
  queued: '等待處理',
  running: '正在處理照片',
  retryable: '等待背景重試',
  needs_review: '等待檢查',
  abandoned: '已停止處理，原圖已保留',
  succeeded: '處理完成',
  unsupported: '此檔案格式不支援',
  unavailable: '照片目前無法使用',
};

class GalleryHttpError extends Error {
  constructor(readonly status: number) {
    super('ALBUM_PHOTOS_REQUEST_FAILED');
  }
}

class GalleryProtocolError extends Error {
  constructor() {
    super('ALBUM_PHOTOS_RESPONSE_INVALID');
  }
}

class PinHttpError extends Error {
  constructor(readonly status: number) {
    super('PHOTO_PIN_REQUEST_FAILED');
  }
}

class PinProtocolError extends Error {
  constructor() {
    super('PHOTO_PIN_RESPONSE_INVALID');
  }
}

const ownerIdentitySchema = z
  .object({
    actor: z.object({ id: z.uuid() }).strict(),
    sessionId: z.string().min(1),
    role: z.literal('owner'),
  })
  .strict();

async function readPinJson(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new PinHttpError(response.status);
  return body;
}

export async function fetchAlbumPhotos(
  albumId: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  const query = cursor === null ? '' : '?cursor=' + encodeURIComponent(cursor);
  const response = await fetch(
    '/api/v1/albums/' + encodeURIComponent(albumId) + '/photos' + query,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    },
  );

  if (!response.ok) throw new GalleryHttpError(response.status);

  const body: unknown = await response.json().catch(() => null);
  const result = albumPhotosResponseSchema.safeParse(body);
  if (!result.success || (cursor !== null && result.data.nextCursor === cursor))
    throw new GalleryProtocolError();

  return result.data;
}

function ownerOriginalSource(photo: {
  id: string;
  versionId: string;
  filename: string;
}): ZipSource {
  return {
    url:
      '/api/v1/photos/' +
      encodeURIComponent(photo.id) +
      '/versions/' +
      encodeURIComponent(photo.versionId) +
      '/original',
    filename: photo.filename,
  };
}

function ownerPreviewSource(photo: {
  id: string;
  versionId: string;
  filename: string;
}): ZipSource {
  const extension = photo.filename.lastIndexOf('.');
  const stem =
    extension > 0 ? photo.filename.slice(0, extension) : photo.filename;
  return {
    url:
      '/api/v1/photos/' +
      encodeURIComponent(photo.id) +
      '/versions/' +
      encodeURIComponent(photo.versionId) +
      '/assets/preview',
    filename: stem + '.preview.jpg',
  };
}

function ownerZipSource(
  photo: { id: string; versionId: string; filename: string },
  quality: ZipQuality,
) {
  return quality === 'preview'
    ? ownerPreviewSource(photo)
    : ownerOriginalSource(photo);
}

function deduplicatePhotos(photos: GalleryPhoto[]) {
  const seen = new Set<string>();
  return photos.filter((photo) => {
    if (seen.has(photo.id)) return false;
    seen.add(photo.id);
    return true;
  });
}

function mergePhotos(existing: GalleryPhoto[], incoming: GalleryPhoto[]) {
  const seen = new Set(existing.map((photo) => photo.id));
  const additions = incoming.filter((photo) => {
    if (seen.has(photo.id)) return false;
    seen.add(photo.id);
    return true;
  });
  return [...existing, ...additions];
}

function errorMessage(error: GalleryApiError) {
  if (error.kind === 'http') {
    if (error.status === 401) return '登入狀態已逾期，請重新登入。';
    if (error.status === 403)
      return '目前帳號無法存取這本相簿，請重新登入或確認權限。';
    if (error.status === 404) return '找不到相簿或相簿已無法存取，請重新整理。';
  }
  if (error.kind === 'protocol') return '照片資料格式不正確，請重新整理。';
  return '目前無法載入照片，請檢查連線後重新整理。';
}

function failureFrom(error: unknown): GalleryApiError {
  if (error instanceof GalleryHttpError)
    return { status: error.status, kind: 'http' };
  if (error instanceof GalleryProtocolError)
    return { status: null, kind: 'protocol' };
  return { status: null, kind: 'network' };
}

function canShowThumbnail(photo: GalleryPhoto) {
  return photo.processing === 'succeeded' && photo.thumbnailUrl !== null;
}

function canOpenPreview(photo: GalleryPhoto) {
  return canShowThumbnail(photo) && photo.previewUrl !== null;
}

function thumbnailKey(photo: GalleryPhoto) {
  return photo.id + ':' + photo.versionId + ':' + (photo.thumbnailUrl ?? '');
}

function PhotoStatusTile({
  photo,
  thumbnailFailed,
  imageKey,
  retryThumbnail,
}: {
  photo: GalleryPhoto;
  thumbnailFailed: boolean;
  imageKey: string;
  retryThumbnail: (key: string) => void;
}) {
  const [showOriginal, setShowOriginal] = useState(false);
  const [originalFailed, setOriginalFailed] = useState(false);
  useEffect(() => {
    if (!thumbnailFailed || showOriginal) return;
    const timer = window.setTimeout(() => retryThumbnail(imageKey), 12_000);
    return () => window.clearTimeout(timer);
  }, [thumbnailFailed, showOriginal, imageKey, retryThumbnail]);
  const originalUrl = ownerOriginalSource(photo).url + '?view=1';
  const message = thumbnailFailed
    ? '縮圖目前無法載入'
    : photo.processing === 'succeeded'
      ? '縮圖尚未提供'
      : processingLabels[photo.processing];

  return (
    <div className="flex aspect-[4/3] min-w-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-t-md bg-stone-100 text-center">
      {showOriginal && !originalFailed ? (
        <a
          href={originalUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={'開啟原圖：' + photoDisplayName(photo.filename)}
          className="h-full w-full"
        >
          <img
            src={originalUrl}
            alt={photoDisplayName(photo.filename)}
            className="h-full w-full object-contain"
            onError={() => setOriginalFailed(true)}
          />
        </a>
      ) : (
        <>
          <p className="px-3 text-sm text-stone-600" role="status">
            {originalFailed ? '原圖目前無法載入' : message}
          </p>
          {!originalFailed && (
            <button
              type="button"
              className="rounded border border-stone-300 bg-white px-3 py-2 text-sm"
              onClick={() => setShowOriginal(true)}
            >
              查看原圖
            </button>
          )}
        </>
      )}
    </div>
  );
}

function PhotoPinButton({
  photo,
  pending,
  retryTarget,
  onClick,
  compact = false,
  badge = false,
}: {
  photo: GalleryPhoto;
  pending: boolean;
  retryTarget: boolean | undefined;
  onClick: () => void;
  compact?: boolean;
  badge?: boolean;
}) {
  if (photo.isPinned === undefined || photo.pinRevision === undefined)
    return null;
  const target = retryTarget ?? !photo.isPinned;
  const actionLabel =
    retryTarget !== undefined
      ? target
        ? '重試置頂'
        : '重試取消置頂'
      : photo.isPinned
        ? '取消置頂'
        : '置頂';

  return (
    <button
      type="button"
      className={
        badge
          ? 'gallery-pin-badge-button'
          : `gallery-photo-pin-button${compact ? ' gallery-photo-pin-button-detail' : ''}`
      }
      aria-label={`${actionLabel}：${photo.filename}`}
      aria-pressed={photo.isPinned}
      title={`${actionLabel}：${photoDisplayName(photo.filename)}`}
      aria-busy={pending}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path
          d="M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v6"
          fill={photo.isPinned && !badge ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.6"
        />
      </svg>
      {compact && <span>{actionLabel}</span>}
      {badge && <span>置頂</span>}
    </button>
  );
}

type OwnerPhotoFilter = 'all' | 'selected' | 'comments' | 'recommended';

const ownerPhotoFilters = [
  { id: 'all', label: '全部' },
  { id: 'selected', label: '客戶已選' },
  { id: 'comments', label: '有留言' },
  { id: 'recommended', label: '推薦' },
] as const satisfies readonly { id: OwnerPhotoFilter; label: string }[];

export function AlbumGallery({
  albumId,
  albumLinkId,
  projectId,
  albumName = 'album',
  photoCount,
  onPhotoPresenceChange,
  reviewSummary,
  submissionNotice,
  reviewSummaryFailed,
  refreshReviewSummary,
  uploadContext,
  onUpload,
  utilities,
  albumSettings,
}: {
  albumId: string;
  albumLinkId?: number | undefined;
  projectId?: string;
  albumName?: string;
  photoCount: number | null;
  onPhotoPresenceChange: (hasPhotos: boolean) => void;
  reviewSummary: AlbumReviewSummary | null;
  submissionNotice?: React.ReactNode;
  reviewSummaryFailed: boolean;
  refreshReviewSummary: () => void;
  onUpload?: (() => void) | undefined;
  utilities?: React.ReactNode;
  albumSettings?: React.ReactNode;
  uploadContext?: {
    workspaceId: string;
    projectId: string;
    versioningMode: 'off' | 'manual' | 'auto_filename' | 'assisted';
  };
}) {
  // ZIP downloads: an explicit pick mode adds a tick box to ready photos.
  const ownerMoreRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const more = ownerMoreRef.current;
      if (
        more?.open &&
        event.target instanceof Node &&
        !more.contains(event.target)
      )
        more.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      const more = ownerMoreRef.current;
      if (more?.open && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        more.open = false;
        more.querySelector('summary')?.focus();
      }
    };
    const alignMenu = () => {
      const more = ownerMoreRef.current;
      const trigger = more?.querySelector('summary');
      if (!more?.open || !trigger) return;
      const rect = trigger.getBoundingClientRect();
      const top = Math.max(8, rect.bottom + 6);
      if (rect.bottom < 0 || top >= window.innerHeight - 44) {
        more.open = false;
        return;
      }
      more.style.setProperty('--kino-more-top', top + 'px');
      const uploadTop = document
        .querySelector('.kino-upload-window')
        ?.getBoundingClientRect().top;
      const limit =
        uploadTop && uploadTop > top + 132
          ? uploadTop - 8
          : window.innerHeight - 8;
      more.style.setProperty(
        '--kino-more-height',
        Math.max(44, limit - top) + 'px',
      );
    };
    window.addEventListener('pointerdown', closeOutside);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', alignMenu);
    window.addEventListener('scroll', alignMenu, true);
    document.addEventListener('toggle', alignMenu, true);
    return () => {
      window.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', alignMenu);
      window.removeEventListener('scroll', alignMenu, true);
      document.removeEventListener('toggle', alignMenu, true);
    };
  }, []);
  const [pickMode, setPickMode] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const loadAllForQuality = useCallback(
    async (quality: ZipQuality, signal: AbortSignal): Promise<ZipSource[]> => {
      const sources: ZipSource[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 200; page += 1) {
        const result = await fetchAlbumPhotos(albumId, cursor, signal);
        for (const photo of result.photos)
          if (photo.processing === 'succeeded')
            sources.push(ownerZipSource(photo, quality));
        cursor = result.nextCursor;
        if (cursor === null) return sources;
      }
      throw new Error('TOO_MANY');
    },
    [albumId],
  );
  const [recommendationPending, setRecommendationPending] = useState(false);
  const recommendationPendingRef = useRef(false);
  const onRecommendationPendingChange = useCallback((pending: boolean) => {
    recommendationPendingRef.current = pending;
    setRecommendationPending(pending);
  }, []);
  const [versionPending, setVersionPending] = useState(false);
  const [deliveryPending, setDeliveryPending] = useState(false);
  const deliveryPendingRef = useRef(false);
  const [commentPending, setCommentPending] = useState(false);
  const [pinPendingPhotoIds, setPinPendingPhotoIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [pinPreview, setPinPreview] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const pinDesired = useRef(new Map<string, boolean>());
  const pinDesiredSequence = useRef(new Map<string, number>());
  const pinRefreshPendingRef = useRef(false);
  const [pinErrors, setPinErrors] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [pinRetryTargets, setPinRetryTargets] = useState<
    ReadonlyMap<string, boolean>
  >(() => new Map());
  const pinPendingRef = useRef(new Set<string>());
  const pinIntentsRef = useRef(new Map<string, PhotoPinIntent>());
  const commentPendingRef = useRef(false);
  const [albumCommentPending, setAlbumCommentPending] = useState(false);
  const [albumCommentDisclosureOpen, setAlbumCommentDisclosureOpen] =
    useState(false);
  const albumCommentPendingRef = useRef(false);
  const [albumAnnotationPending, setAlbumAnnotationPending] = useState(false);
  const albumAnnotationPendingRef = useRef(false);
  const onAlbumCommentPendingChange = useCallback(
    (pending: boolean) => {
      if (albumCommentPendingRef.current && !pending) refreshReviewSummary();
      albumCommentPendingRef.current = pending;
      setAlbumCommentPending(pending);
      if (pending) setAlbumCommentDisclosureOpen(true);
    },
    [refreshReviewSummary],
  );
  const onAlbumAnnotationPendingChange = useCallback((pending: boolean) => {
    albumAnnotationPendingRef.current = pending;
    setAlbumAnnotationPending(pending);
  }, []);
  const [ownerAnnotationPending, setOwnerAnnotationPending] = useState(false);
  const ownerAnnotationPendingRef = useRef(false);
  const [ownerAnnotationUnsaved, setOwnerAnnotationUnsaved] = useState(false);
  const [clientAnnotationScope, setClientAnnotationScope] = useState<
    string | null
  >(null);
  const onCommentPendingChange = useCallback(
    (pending: boolean) => {
      if (commentPendingRef.current && !pending) refreshReviewSummary();
      commentPendingRef.current = pending;
      setCommentPending(pending);
    },
    [refreshReviewSummary],
  );
  const onOwnerAnnotationPendingChange = useCallback((pending: boolean) => {
    ownerAnnotationPendingRef.current = pending;
    setOwnerAnnotationPending(pending);
  }, []);
  const feedbackPending =
    commentPending ||
    albumCommentPending ||
    albumAnnotationPending ||
    ownerAnnotationPending;
  const otherPending = deliveryPending || recommendationPending;
  const anyPending = feedbackPending || versionPending || otherPending;
  const versionPendingRef = useRef(false);
  const onVersionPendingChange = useCallback((pending: boolean) => {
    versionPendingRef.current = pending;
    setVersionPending(pending);
  }, []);
  const onDeliveryPendingChange = useCallback(
    (pending: boolean) => {
      if (deliveryPendingRef.current && !pending) refreshReviewSummary();
      deliveryPendingRef.current = pending;
      setDeliveryPending(pending);
    },
    [refreshReviewSummary],
  );
  const [gallery, setGallery] = useState<GalleryState>(() =>
    initialGalleryState(albumId),
  );
  const [galleryView, setGalleryView] = useState<GalleryView>(() =>
    readGalleryView(window.location.search),
  );
  const [masonryList, setMasonryList] = useState<HTMLUListElement | null>(null);
  const changeGalleryView = (view: GalleryView) => {
    window.history.replaceState(
      window.history.state,
      '',
      galleryViewUrl(new URL(window.location.href), view),
    );
    setGalleryView(view);
  };
  useMasonryGrid(masonryList, galleryView === 'masonry', 290);
  const galleryRef = useRef(gallery);
  const changeSequence = useRef(0);
  const confirmedMarks = useRef(
    new Map<
      string,
      {
        sequence: number;
        patch: Pick<
          GalleryPhoto,
          'photographerRating' | 'photographerLabel' | 'photographerRecommended'
        >;
      }
    >(),
  );
  const confirmedPins = useRef(
    new Map<
      string,
      {
        sequence: number;
        patch: Pick<GalleryPhoto, 'isPinned' | 'pinRevision'>;
      }
    >(),
  );
  // An older gallery GET can finish after a mutation; do not let it undo
  // confirmed edits. Later reads still use the server's current values.
  const preserveNewerEdits = useCallback(
    (photos: GalleryPhoto[], started: number) =>
      photos.map((photo) => {
        const mark = confirmedMarks.current.get(
          photo.id + ':' + photo.versionId,
        );
        const pin = confirmedPins.current.get(photo.id);
        if (
          (!mark || mark.sequence <= started) &&
          (!pin || pin.sequence <= started)
        )
          return photo;
        return {
          ...photo,
          ...(mark && mark.sequence > started && mark.patch),
          ...(pin && pin.sequence > started && pin.patch),
        };
      }),
    [],
  );
  const markSaved = useCallback((photo: PhotoMetadata) => {
    confirmedMarks.current.set(photo.photoId + ':' + photo.versionId, {
      sequence: ++changeSequence.current,
      patch: {
        photographerRating: photo.rating.effective,
        photographerLabel: photo.label.effective,
        photographerRecommended: photo.decision.recommended,
      },
    });
    const current = galleryRef.current;
    const next = {
      ...current,
      photos: current.photos.map((p) =>
        p.id === photo.photoId && p.versionId === photo.versionId
          ? {
              ...p,
              photographerRating: photo.rating.effective,
              photographerLabel: photo.label.effective,
              photographerRecommended: photo.decision.recommended,
            }
          : p,
      ),
    };
    galleryRef.current = next;
    setGallery(next);
  }, []);
  const metadataQueue = usePhotoMetadataQueue(markSaved);
  const galleryForRender = useMemo(() => {
    if (gallery.albumId !== albumId) return initialGalleryState(albumId);
    if (!metadataQueue.patches.size && !pinPreview.size) return gallery;
    return {
      ...gallery,
      photos: gallery.photos.map((photo) => {
        const patch = metadataQueue.patches.get(
          photo.id + ':' + photo.versionId,
        );
        const pinned = pinPreview.get(photo.id);
        if (!patch && pinned === undefined) return photo;
        return {
          ...photo,
          ...(pinned !== undefined && { isPinned: pinned }),
          ...(patch?.rating &&
            patch.rating.state !== 'inherit' && {
              photographerRating:
                patch.rating.state === 'set' ? patch.rating.value : null,
            }),
          ...(patch?.label &&
            patch.label.state !== 'inherit' && {
              photographerLabel:
                patch.label.state === 'set' ? patch.label.value : null,
            }),
          ...(patch?.decision &&
            patch.decision !== 'inherit' && {
              photographerRecommended: patch.decision === 'recommend',
            }),
        };
      }),
    };
  }, [albumId, gallery, metadataQueue.patches, pinPreview]);
  const [gallerySort, setGallerySort] = useState<GallerySort>('newest');
  const sortedPhotos = useMemo(
    () => sortGalleryPhotos(galleryForRender.photos, gallerySort),
    [galleryForRender.photos, gallerySort],
  );
  const allPhotosLoaded =
    galleryForRender.nextCursor === null &&
    !galleryForRender.loading &&
    !galleryForRender.error;
  const loadedCount = galleryForRender.photos.length;
  const hasLoadedPhotos = loadedCount > 0;
  useEffect(() => {
    if (hasLoadedPhotos || allPhotosLoaded)
      onPhotoPresenceChange(hasLoadedPhotos);
  }, [allPhotosLoaded, hasLoadedPhotos, onPhotoPresenceChange]);
  const reviewFilterCounts = useMemo(() => {
    if (!reviewSummary) return null;
    let selected = 0;
    let comments = 0;
    for (const photo of Object.values(reviewSummary.photos)) {
      if (photo.selected) selected++;
      if (photo.commentCount > 0) comments++;
    }
    return { selected, comments };
  }, [reviewSummary]);
  const filterCounts: Record<OwnerPhotoFilter, number | null> = {
    all: allPhotosLoaded
      ? loadedCount
      : photoCount !== null && photoCount >= loadedCount
        ? photoCount
        : null,
    selected: reviewFilterCounts?.selected ?? null,
    comments: reviewFilterCounts?.comments ?? null,
    recommended: allPhotosLoaded
      ? galleryForRender.photos.filter((photo) => photo.photographerRecommended)
          .length
      : null,
  };
  const [photoFilter, setPhotoFilter] = useState<OwnerPhotoFilter>('all');
  const visiblePhotos = useMemo(
    () =>
      photoFilter === 'all'
        ? sortedPhotos
        : sortedPhotos.filter((photo) => {
            const summary = reviewSummary?.photos[photo.id];
            if (photoFilter === 'selected') return summary?.selected;
            if (photoFilter === 'comments')
              return (summary?.commentCount ?? 0) > 0;
            return photo.photographerRecommended;
          }),
    [photoFilter, reviewSummary, sortedPhotos],
  );
  const downloadableVisibleIds = useMemo(
    () =>
      visiblePhotos
        .filter((photo) => photo.processing === 'succeeded')
        .map((photo) => photo.id),
    [visiblePhotos],
  );
  const requestSequence = useRef(0);
  const requestController = useRef<AbortController | null>(null);
  const photoSelectionGeneration = useRef(0);
  const advancePhotoSelectionGeneration = useCallback(() => {
    photoSelectionGeneration.current++;
  }, []);
  const [activePhotoSelection, setActivePhotoSelection] = useState<{
    albumId: string;
    photoId: string;
    generation: number;
  } | null>(null);
  const activePhotoId =
    activePhotoSelection?.albumId === albumId
      ? activePhotoSelection.photoId
      : null;
  const readyPhotos = useMemo(() => {
    const visible = visiblePhotos.filter(canOpenPreview);
    if (
      activePhotoId === null ||
      visible.some((photo) => photo.id === activePhotoId)
    )
      return visible;
    const active = sortedPhotos.find((photo) => photo.id === activePhotoId);
    return active && canOpenPreview(active) ? [...visible, active] : visible;
  }, [activePhotoId, sortedPhotos, visiblePhotos]);
  const activePhotoIdRef = useRef(activePhotoId);
  const pendingBoundaryNext = useRef<{
    albumId: string;
    photoId: string;
    generation: number;
  } | null>(null);
  const openedLightboxHistoryRef = useRef(false);
  useEffect(() => {
    activePhotoIdRef.current = activePhotoId;
  }, [activePhotoId]);
  const writePhotoUrl = useCallback(
    (photoId: string | null, push: boolean) => {
      const photo = galleryRef.current.photos.find(
        (item) => item.id === photoId,
      );
      if (albumLinkId && projectId && (!photoId || photo?.linkId)) {
        writeContentLink(
          photoId && photo?.linkId
            ? ownerPhotoPath(photo.linkId)
            : ownerAlbumPath(albumLinkId),
          {
            projectId,
            albumId,
            photoId,
            albumLinkId,
            photoLinkId: photo?.linkId ?? null,
          },
          push,
          { kinoPickPhoto: photoId !== null },
        );
        return;
      }
      const url = new URL(window.location.href);
      if (photoId) {
        url.searchParams.set('photoId', photoId);
        url.searchParams.set('albumId', albumId);
      } else {
        url.searchParams.delete('photoId');
      }
      if (push) window.history.pushState({ kinoPickPhoto: true }, '', url);
      else
        window.history.replaceState(
          { kinoPickPhoto: photoId !== null },
          '',
          url,
        );
    },
    [albumId, albumLinkId, projectId],
  );
  const [failedThumbnails, setFailedThumbnails] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const retriedThumbnails = useRef(new Set<string>());
  const retryThumbnail = useCallback((key: string) => {
    if (retriedThumbnails.current.has(key)) return;
    retriedThumbnails.current.add(key);
    setFailedThumbnails((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }, []);
  const [failedPreviewKey, setFailedPreviewKey] = useState<string | null>(null);
  const [annotationCanvasHost, setAnnotationCanvasHost] =
    useState<HTMLDivElement | null>(null);
  const [annotationCanvasPortalActive, setAnnotationCanvasPortalActive] =
    useState(false);
  const setAnnotationCanvasHostRef = useCallback(
    (host: HTMLDivElement | null) => {
      setAnnotationCanvasHost(host);
    },
    [],
  );
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const photosTitleRef = useRef<HTMLHeadingElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const instanceId = useId();
  const titleId = instanceId + '-lightbox-title';
  const photoToolsId = instanceId + '-photo-tools';
  const [lightboxPanel, setLightboxPanel] = useState<
    'info' | 'comments' | 'versions' | null
  >(() =>
    typeof window !== 'undefined' && window.innerWidth > 1100 ? 'info' : null,
  );
  const photoToolsOpen = lightboxPanel !== null;
  const [comparisonShortcut, setComparisonShortcut] = useState<{
    photoId: string;
    generation: number;
    request: number;
  } | null>(null);
  const lightboxShortcutRef = useRef<(key: string) => void>(() => {});
  const [markerAnnotations, setMarkerAnnotations] =
    useState<OwnerMarkerAnnotations | null>(null);
  const [markerComments, setMarkerComments] =
    useState<OwnerMarkerComments | null>(null);
  const [lightboxFilmstripOpen, toggleLightboxFilmstrip] =
    useLightboxFilmstrip();
  const [photographerToolbar, setPhotographerToolbar] =
    useState<HTMLElement | null>(null);
  const [zoomToolbar, setZoomToolbar] = useState<HTMLElement | null>(null);
  const [comparisonCanvasHost, setComparisonCanvasHost] =
    useState<HTMLDivElement | null>(null);
  const [versionPreviewRequest, setVersionPreviewRequest] = useState(0);
  const [versionPreview, setVersionPreview] = useState<{
    photoId: string;
    headVersionId: string;
    versionId: string;
    versionNo: number;
    url: string;
  } | null>(null);
  function isLightboxPanelBlocked(panel: 'info' | 'comments' | 'versions') {
    // Recovery must remain reachable without unlocking other pending operations.
    return (
      otherPending ||
      (versionPending &&
        (panel !== 'versions' || lightboxPanel === 'versions')) ||
      (feedbackPending &&
        (panel !== 'comments' || lightboxPanel === 'comments'))
    );
  }
  function showLightboxPanel(panel: 'info' | 'comments' | 'versions') {
    if (isLightboxPanelBlocked(panel)) return;
    const next = lightboxPanel === panel ? null : panel;
    if (next !== 'versions' || lightboxPanel !== 'versions')
      setVersionPreview(null);
    setLightboxPanel(next);
    if (next === 'comments') {
      requestAnimationFrame(() => {
        const target = dialogRef.current?.querySelector<HTMLDetailsElement>(
          'details[data-lightbox-panel="comments"]',
        );
        if (target) target.open = true;
      });
    }
  }

  const commitGallery = useCallback((next: GalleryState) => {
    galleryRef.current = next;
    setGallery(next);
  }, []);

  useEffect(() => {
    const syncFromUrl = () => {
      const photoId = currentPhotoId();
      if (!photoId) {
        openedLightboxHistoryRef.current = false;
        activePhotoIdRef.current = null;
        advancePhotoSelectionGeneration();
        setActivePhotoSelection(null);
        return;
      }
      const photo = galleryRef.current.photos.find(
        (item) => item.id === photoId,
      );
      if (!photo || !canOpenPreview(photo)) return;
      openedLightboxHistoryRef.current =
        window.history.state?.kinoPickPhoto === true;
      advancePhotoSelectionGeneration();
      activePhotoIdRef.current = photo.id;
      setActivePhotoSelection({
        albumId,
        photoId: photo.id,
        generation: photoSelectionGeneration.current,
      });
    };
    window.addEventListener('popstate', syncFromUrl);
    syncFromUrl();
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [albumId, advancePhotoSelectionGeneration]);

  useEffect(() => {
    if (galleryForRender.loading || galleryForRender.albumId !== albumId)
      return;
    const photoId = currentPhotoId();
    if (!photoId || activePhotoIdRef.current === photoId) return;
    const photo = galleryForRender.photos.find((item) => item.id === photoId);
    if (!photo || !canOpenPreview(photo)) return;
    openedLightboxHistoryRef.current =
      window.history.state?.kinoPickPhoto === true;
    advancePhotoSelectionGeneration();
    activePhotoIdRef.current = photo.id;
    setActivePhotoSelection({
      albumId,
      photoId: photo.id,
      generation: photoSelectionGeneration.current,
    });
  }, [albumId, advancePhotoSelectionGeneration, galleryForRender]);

  const loadFirstPage = useCallback(async () => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const generation = ++requestSequence.current;
    const started = changeSequence.current;
    advancePhotoSelectionGeneration();
    activePhotoIdRef.current = null;
    setActivePhotoSelection(null);
    setFailedPreviewKey(null);
    commitGallery({
      albumId,
      photos: [],
      nextCursor: null,
      loading: true,
      loadingMore: false,
      error: null,
    });
    retriedThumbnails.current.clear();
    setFailedThumbnails(new Set());

    try {
      const result = await fetchAlbumPhotos(albumId, null, controller.signal);
      if (controller.signal.aborted || generation !== requestSequence.current)
        return;
      commitGallery({
        albumId,
        photos: deduplicatePhotos(preserveNewerEdits(result.photos, started)),
        nextCursor: result.nextCursor,
        loading: false,
        loadingMore: false,
        error: null,
      });
    } catch (error) {
      if (controller.signal.aborted || generation !== requestSequence.current)
        return;
      commitGallery({
        albumId,
        photos: [],
        nextCursor: null,
        loading: false,
        loadingMore: false,
        error: failureFrom(error),
      });
    } finally {
      if (generation === requestSequence.current)
        requestController.current = null;
    }
  }, [
    advancePhotoSelectionGeneration,
    albumId,
    commitGallery,
    preserveNewerEdits,
  ]);

  const loadNextPage = useCallback(async () => {
    const current = galleryRef.current;
    if (
      current.albumId !== albumId ||
      current.loading ||
      current.loadingMore ||
      current.nextCursor === null ||
      requestController.current !== null
    )
      return;

    const cursor = current.nextCursor;
    const controller = new AbortController();
    requestController.current = controller;
    const generation = ++requestSequence.current;
    const started = changeSequence.current;
    commitGallery({ ...current, loadingMore: true, error: null });

    try {
      const result = await fetchAlbumPhotos(albumId, cursor, controller.signal);
      if (controller.signal.aborted || generation !== requestSequence.current)
        return;
      const latest = galleryRef.current;
      commitGallery({
        ...latest,
        photos: mergePhotos(
          latest.photos,
          preserveNewerEdits(result.photos, started),
        ),
        nextCursor: result.nextCursor,
        loading: false,
        loadingMore: false,
        error: null,
      });
    } catch (error) {
      if (controller.signal.aborted || generation !== requestSequence.current)
        return;
      commitGallery({
        ...galleryRef.current,
        loading: false,
        loadingMore: false,
        error: failureFrom(error),
      });
    } finally {
      if (generation === requestSequence.current)
        requestController.current = null;
    }
  }, [albumId, commitGallery, preserveNewerEdits]);

  // A matching photo may be beyond the first page. Fetch further pages while the
  // summary says that the active review filter still has unseen matches.
  const reviewFilterTotal =
    photoFilter === 'selected' || photoFilter === 'comments'
      ? filterCounts[photoFilter]
      : null;
  const mayFindMore =
    reviewFilterTotal === null || visiblePhotos.length < reviewFilterTotal;
  useEffect(() => {
    const linkedPhotoId = currentPhotoId();
    const needsLinkedPhoto =
      linkedPhotoId !== null &&
      !galleryForRender.photos.some((photo) => photo.id === linkedPhotoId);
    if (
      (needsLinkedPhoto || (reviewFilterTotal !== null && mayFindMore)) &&
      activePhotoId === null &&
      !galleryForRender.loading &&
      !galleryForRender.loadingMore &&
      !galleryForRender.error &&
      galleryForRender.nextCursor !== null
    ) {
      void loadNextPage();
    }
  }, [
    activePhotoId,
    galleryForRender,
    loadNextPage,
    mayFindMore,
    reviewFilterTotal,
  ]);

  const nextPageSentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sentinel = nextPageSentinelRef.current;
    if (!sentinel || activePhotoId || galleryForRender.loadingMore) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void loadNextPage();
      },
      { rootMargin: '0px 0px 160px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activePhotoId,
    galleryForRender.nextCursor,
    galleryForRender.loading,
    galleryForRender.loadingMore,
    galleryForRender.error,
    loadNextPage,
    mayFindMore,
  ]);

  const refreshFirstPagePreservingPhoto = useCallback(
    async (keepLoadedPages = false, refreshLoadedPages = false) => {
      const current = galleryRef.current;
      if (current.albumId !== albumId) return;
      const preservePhotoId = activePhotoIdRef.current;
      requestController.current?.abort();
      const controller = new AbortController();
      requestController.current = controller;
      const generation = ++requestSequence.current;
      const started = changeSequence.current;
      commitGallery({
        ...current,
        loading: current.photos.length === 0,
        loadingMore: false,
        error: null,
      });

      try {
        const result = await fetchAlbumPhotos(albumId, null, controller.signal);
        let photos = result.photos;
        let nextCursor = result.nextCursor;
        // Policy changes affect every loaded photo, not just the first page.
        if (refreshLoadedPages) {
          const seen = new Set<string>();
          while (nextCursor !== null && photos.length < current.photos.length) {
            if (seen.has(nextCursor)) throw new GalleryProtocolError();
            seen.add(nextCursor);
            const page = await fetchAlbumPhotos(
              albumId,
              nextCursor,
              controller.signal,
            );
            photos = mergePhotos(photos, page.photos);
            nextCursor = page.nextCursor;
          }
        }
        if (controller.signal.aborted || generation !== requestSequence.current)
          return;
        const latest = galleryRef.current;
        const preserve = latest.photos.find(
          (photo) => photo.id === preservePhotoId,
        );
        commitGallery({
          albumId,
          photos: deduplicatePhotos([
            ...preserveNewerEdits(photos, started),
            ...(keepLoadedPages &&
            !refreshLoadedPages &&
            latest.photos.length > 24
              ? latest.photos
              : preserve
                ? [preserve]
                : []),
          ]),
          nextCursor:
            keepLoadedPages && !refreshLoadedPages && latest.photos.length > 24
              ? latest.nextCursor
              : nextCursor,
          loading: false,
          loadingMore: false,
          error: null,
        });
      } catch (error) {
        if (controller.signal.aborted || generation !== requestSequence.current)
          return;
        commitGallery({
          ...galleryRef.current,
          loading: false,
          loadingMore: false,
          error: failureFrom(error),
        });
      } finally {
        if (generation === requestSequence.current)
          requestController.current = null;
      }
    },
    [albumId, commitGallery, preserveNewerEdits],
  );

  const setPhotoPinned = useCallback(
    async (photo: GalleryPhoto) => {
      if (
        !uploadContext ||
        photo.isPinned === undefined ||
        photo.pinRevision === undefined
      )
        return;
      const id = photo.id;
      const retry = pinIntentsRef.current.get(id);
      let commandIdentity = retry
        ? { actor: retry.actor, session: retry.session }
        : undefined;
      if (!retry || pinPendingRef.current.has(id)) {
        const target = !(pinDesired.current.get(id) ?? photo.isPinned);
        pinDesired.current.set(id, target);
        pinDesiredSequence.current.set(
          id,
          (pinDesiredSequence.current.get(id) ?? 0) + 1,
        );
        setPinPreview(new Map(pinDesired.current));
      }
      if (pinPendingRef.current.has(id)) return;
      pinPendingRef.current.add(id);
      setPinPendingPhotoIds(new Set(pinPendingRef.current));
      setPinErrors((old) => {
        const next = new Map(old);
        next.delete(id);
        return next;
      });
      setPinRetryTargets((old) => {
        const next = new Map(old);
        next.delete(id);
        return next;
      });
      let confirmed =
        galleryRef.current.photos.find((item) => item.id === id) ?? photo;
      const readCurrentPin = async () => {
        const signal = new AbortController().signal;
        const seen = new Set<string>();
        let cursor: string | null = null;
        do {
          const page = await fetchAlbumPhotos(albumId, cursor, signal);
          const fresh = page.photos.find((item) => item.id === id);
          if (fresh?.isPinned !== undefined && fresh.pinRevision !== undefined)
            return { isPinned: fresh.isPinned, pinRevision: fresh.pinRevision };
          cursor = page.nextCursor;
          if (cursor !== null) {
            if (seen.has(cursor)) throw new PinProtocolError();
            seen.add(cursor);
          }
        } while (cursor !== null);
        throw new PinProtocolError();
      };
      const applyConfirmed = (isPinned: boolean, pinRevision: number) => {
        confirmedPins.current.set(id, {
          sequence: ++changeSequence.current,
          patch: { isPinned, pinRevision },
        });
        confirmed = { ...confirmed, isPinned, pinRevision };
        const current = galleryRef.current;
        if (current.albumId === albumId)
          commitGallery({
            ...current,
            photos: current.photos.map((item) =>
              item.id === id ? { ...item, isPinned, pinRevision } : item,
            ),
          });
      };
      try {
        while (
          pinIntentsRef.current.has(id) ||
          pinDesired.current.get(id) !== confirmed.isPinned
        ) {
          let intent = pinIntentsRef.current.get(id);
          if (!intent) {
            if (!commandIdentity) {
              const identity = ownerIdentitySchema.parse(
                await readPinJson('/api/v1/me', {
                  headers: { Accept: 'application/json' },
                }),
              );
              commandIdentity = {
                actor: identity.actor.id,
                session: identity.sessionId,
              };
            }
            const target = pinDesired.current.get(id);
            if (target === undefined || target === confirmed.isPinned) break;
            const body = setPhotoPinSchema.parse({
              requestId: crypto.randomUUID(),
              expectedRevision: confirmed.pinRevision,
              isPinned: target,
            });
            intent = {
              body,
              actor: commandIdentity.actor,
              session: commandIdentity.session,
              desiredSequence: pinDesiredSequence.current.get(id) ?? 0,
            };
            pinIntentsRef.current.set(id, intent);
          }
          const response = setPhotoPinResultSchema.parse(
            await readPinJson(
              '/api/v1/photos/' + encodeURIComponent(id) + '/pin',
              {
                method: 'PUT',
                headers: {
                  Accept: 'application/json',
                  'Content-Type': 'application/json',
                  'X-Kino-Expected-Actor': intent.actor,
                  'X-Kino-Expected-Session': intent.session,
                },
                body: JSON.stringify(intent.body),
              },
            ),
          );
          if (
            response.photo.photoId !== id ||
            response.photo.albumId !== albumId ||
            response.photo.isPinned !== intent.body.isPinned ||
            response.photo.revision !==
              intent.body.expectedRevision + Number(response.changed)
          )
            throw new PinProtocolError();
          // Replayed acknowledgements describe the original operation, not
          // necessarily the current pin after another tab's edits.
          if (intent.uncertain) {
            const fresh = await readCurrentPin();
            applyConfirmed(fresh.isPinned, fresh.pinRevision);
            if (pinDesiredSequence.current.get(id) === intent.desiredSequence)
              pinDesired.current.set(id, fresh.isPinned);
          } else {
            applyConfirmed(response.photo.isPinned, response.photo.revision);
          }
          pinIntentsRef.current.delete(id);
        }
        pinDesired.current.delete(id);
        pinDesiredSequence.current.delete(id);
        // Refresh once all active pin edits have settled (server cursor has pinned order).
        pinRefreshPendingRef.current = true;
      } catch (error) {
        const definite =
          error instanceof PinHttpError &&
          [400, 401, 403, 404, 409, 422].includes(error.status);
        const intent = pinIntentsRef.current.get(id);
        if (!intent || (definite && !intent.uncertain)) {
          if (error instanceof PinHttpError && error.status === 409) {
            try {
              const fresh = await readCurrentPin();
              applyConfirmed(fresh.isPinned, fresh.pinRevision);
            } catch {
              // Keep the explicit rollback warning if the refresh is unavailable.
            }
            pinRefreshPendingRef.current = true;
          }
          pinIntentsRef.current.delete(id);
          pinDesired.current.delete(id);
          pinDesiredSequence.current.delete(id);
          setPinErrors((old) =>
            new Map(old).set(
              id,
              error instanceof PinHttpError && error.status === 409
                ? '置頂資料已變更，尚未儲存的操作已取消，請重新確認。'
                : '置頂未儲存（含尚未送出的變更），請重新操作。',
            ),
          );
        } else {
          // Auth failure on a replay does not settle the original uncertain PUT.
          intent.uncertain = true;
          setPinRetryTargets((old) =>
            new Map(old).set(id, intent.body.isPinned),
          );
          setPinErrors((old) =>
            new Map(old).set(id, '置頂儲存結果尚未確認，請重試原操作。'),
          );
        }
      } finally {
        pinPendingRef.current.delete(id);
        setPinPendingPhotoIds(new Set(pinPendingRef.current));
        setPinPreview(new Map(pinDesired.current));
        if (
          !pinPendingRef.current.size &&
          !pinIntentsRef.current.size &&
          pinRefreshPendingRef.current &&
          !activePhotoIdRef.current
        ) {
          pinRefreshPendingRef.current = false;
          void refreshFirstPagePreservingPhoto(true, true);
        }
      }
    },
    [albumId, commitGallery, refreshFirstPagePreservingPhoto, uploadContext],
  );

  useEffect(() => {
    const stop = (event: BeforeUnloadEvent) => {
      if (pinPendingRef.current.size > 0 || pinIntentsRef.current.size > 0) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, []);

  useEffect(() => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const generation = ++requestSequence.current;
    const started = changeSequence.current;

    void fetchAlbumPhotos(albumId, null, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || generation !== requestSequence.current)
          return;
        commitGallery({
          albumId,
          photos: deduplicatePhotos(preserveNewerEdits(result.photos, started)),
          nextCursor: result.nextCursor,
          loading: false,
          loadingMore: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || generation !== requestSequence.current)
          return;
        commitGallery({
          albumId,
          photos: [],
          nextCursor: null,
          loading: false,
          loadingMore: false,
          error: failureFrom(error),
        });
      })
      .finally(() => {
        if (generation === requestSequence.current)
          requestController.current = null;
      });

    return () => {
      requestSequence.current += 1;
      requestController.current?.abort();
      requestController.current = null;
    };
  }, [albumId, commitGallery, preserveNewerEdits]);

  const activePhoto =
    activePhotoId === null
      ? undefined
      : readyPhotos.find((photo) => photo.id === activePhotoId);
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
  const activePhotoSelectionGeneration = activePhotoSelection?.generation ?? 0;
  const activePhotoIndex = activePhoto
    ? readyPhotos.findIndex((photo) => photo.id === activePhoto.id)
    : -1;
  const lightboxOpen = activePhoto !== undefined;
  lightboxShortcutRef.current = (key: string) => {
    if (key.toLowerCase() === 'i') {
      showLightboxPanel('info');
      return;
    }
    if (!activePhoto || !uploadContext) return;
    if (lightboxPanel !== 'versions') {
      if (isLightboxPanelBlocked('versions')) return;
      showLightboxPanel('versions');
    } else if (anyPending) return;
    setComparisonShortcut((old) => ({
      photoId: activePhoto.id,
      generation: activePhotoSelectionGeneration,
      request: (old?.request ?? 0) + 1,
    }));
  };

  useEffect(() => {
    if (lightboxPanel !== 'comments' || !activePhoto?.id) return;
    const frame = requestAnimationFrame(() => {
      const target = dialogRef.current?.querySelector<HTMLDetailsElement>(
        'details[data-lightbox-panel="comments"]',
      );
      if (target) target.open = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [lightboxPanel, activePhoto?.id]);

  const { navRef: photoFilmstripRef, items: photoFilmstripItems } =
    usePhotoFilmstripWindow(readyPhotos, activePhotoIndex);

  useEffect(() => {
    if (
      !pinRefreshPendingRef.current ||
      lightboxOpen ||
      pinPendingRef.current.size ||
      pinIntentsRef.current.size
    )
      return;
    pinRefreshPendingRef.current = false;
    void refreshFirstPagePreservingPhoto(true, true);
  }, [lightboxOpen, refreshFirstPagePreservingPhoto]);

  useEffect(() => {
    const eventName = 'kino-pic:album-uploaded:' + albumId;
    let timer: number | undefined;
    const refresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (!activePhotoIdRef.current && !requestController.current)
          void refreshFirstPagePreservingPhoto(true);
      }, 5000);
    };
    window.addEventListener(eventName, refresh);
    return () => {
      window.removeEventListener(eventName, refresh);
      window.clearTimeout(timer);
    };
  }, [albumId, refreshFirstPagePreservingPhoto]);

  const pendingProcessing = gallery.photos.some(
    (photo) =>
      photo.processing === 'queued' ||
      photo.processing === 'running' ||
      photo.processing === 'retryable',
  );
  useEffect(() => {
    if (!pendingProcessing || lightboxOpen) return;
    let delay = 3500;
    let timer: number;
    let cancelled = false;
    const schedule = () => {
      timer = window.setTimeout(async () => {
        if (
          document.visibilityState === 'visible' &&
          !requestController.current
        ) {
          await refreshFirstPagePreservingPhoto(true);
          delay = Math.min(15000, delay + 1500);
        }
        if (!cancelled) schedule();
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pendingProcessing, lightboxOpen, refreshFirstPagePreservingPhoto]);

  useEffect(() => {
    const refreshRecommendations = (event: Event) => {
      void refreshFirstPagePreservingPhoto(
        true,
        event instanceof CustomEvent && event.detail === 'policy',
      );
    };
    window.addEventListener(
      'kino-pick:photographer-changed',
      refreshRecommendations,
    );
    return () =>
      window.removeEventListener(
        'kino-pick:photographer-changed',
        refreshRecommendations,
      );
  }, [refreshFirstPagePreservingPhoto]);

  const deferredCloseRef = useRef(false);
  const [closeRequest, setCloseRequest] = useState(0);
  const closeLightbox = useCallback(() => {
    if (
      versionPendingRef.current ||
      deliveryPendingRef.current ||
      commentPendingRef.current ||
      albumCommentPendingRef.current ||
      albumAnnotationPendingRef.current ||
      ownerAnnotationPendingRef.current ||
      recommendationPendingRef.current
    )
      return false;
    const linkedPhotoId = currentPhotoId();
    if (linkedPhotoId && openedLightboxHistoryRef.current) {
      openedLightboxHistoryRef.current = false;
      window.history.back();
      return true;
    }
    if (linkedPhotoId) writePhotoUrl(null, false);
    advancePhotoSelectionGeneration();
    activePhotoIdRef.current = null;
    setActivePhotoSelection(null);
    return true;
  }, [advancePhotoSelectionGeneration, writePhotoUrl]);

  useEffect(() => {
    if (!anyPending && lightboxOpen && deferredCloseRef.current) {
      if (closeLightbox()) deferredCloseRef.current = false;
    }
    if (!lightboxOpen) deferredCloseRef.current = false;
  }, [anyPending, closeLightbox, lightboxOpen, closeRequest]);

  const moveLightbox = useCallback(
    (direction: -1 | 1) => {
      if (
        versionPendingRef.current ||
        deliveryPendingRef.current ||
        commentPendingRef.current ||
        albumCommentPendingRef.current ||
        albumAnnotationPendingRef.current ||
        ownerAnnotationPendingRef.current ||
        recommendationPendingRef.current
      )
        return;
      const photos = readyPhotos;
      const currentIndex = photos.findIndex(
        (photo) => photo.id === activePhotoIdRef.current,
      );
      const nextIndex = currentIndex + direction;
      if (currentIndex < 0 || nextIndex < 0) return;
      if (nextIndex >= photos.length) {
        const current = galleryRef.current;
        const photoId = activePhotoIdRef.current;
        if (
          direction === 1 &&
          mayFindMore &&
          photoId &&
          current.albumId === albumId &&
          current.nextCursor !== null &&
          !current.loading &&
          !current.loadingMore &&
          !requestController.current
        ) {
          pendingBoundaryNext.current = {
            albumId,
            photoId,
            generation: photoSelectionGeneration.current,
          };
          void loadNextPage();
        }
        return;
      }
      const nextPhoto = photos[nextIndex];
      if (!nextPhoto) return;
      writePhotoUrl(nextPhoto.id, false);
      advancePhotoSelectionGeneration();
      activePhotoIdRef.current = nextPhoto.id;
      setActivePhotoSelection({
        albumId,
        photoId: nextPhoto.id,
        generation: photoSelectionGeneration.current,
      });
    },
    [
      advancePhotoSelectionGeneration,
      albumId,
      loadNextPage,
      mayFindMore,
      readyPhotos,
      writePhotoUrl,
    ],
  );
  // A user-initiated boundary read must never reopen or move a different photo.
  // If another page has no matching next preview, leave the next control usable.
  useEffect(() => {
    const pending = pendingBoundaryNext.current;
    if (!pending) return;
    if (
      pending.albumId !== albumId ||
      pending.photoId !== activePhotoIdRef.current ||
      pending.generation !== photoSelectionGeneration.current
    ) {
      pendingBoundaryNext.current = null;
      return;
    }
    if (galleryForRender.loadingMore) return;
    pendingBoundaryNext.current = null;
    if (galleryForRender.error) return;
    const index = readyPhotos.findIndex(
      (photo) => photo.id === pending.photoId,
    );
    if (index >= 0 && index < readyPhotos.length - 1) moveLightbox(1);
  }, [
    albumId,
    activePhotoId,
    galleryForRender.error,
    galleryForRender.loadingMore,
    moveLightbox,
    readyPhotos,
  ]);
  const moveLightboxRef = useRef(moveLightbox);
  useLayoutEffect(() => {
    moveLightboxRef.current = moveLightbox;
  }, [moveLightbox]);
  const onOwnerAnnotationUnauthorized = useCallback(
    (
      sourceAlbumId: string,
      sourcePhotoId: string,
      sourceSelectionGeneration: number,
      status: 401 | 403,
    ) => {
      if (
        sourceAlbumId !== albumId ||
        galleryRef.current.albumId !== sourceAlbumId ||
        activePhotoIdRef.current !== sourcePhotoId ||
        photoSelectionGeneration.current !== sourceSelectionGeneration
      )
        return;

      returnFocusRef.current = photosTitleRef.current;
      requestSequence.current++;
      requestController.current?.abort();
      requestController.current = null;
      advancePhotoSelectionGeneration();
      activePhotoIdRef.current = null;
      ownerAnnotationPendingRef.current = false;
      setOwnerAnnotationPending(false);
      setActivePhotoSelection(null);
      setFailedPreviewKey(null);
      retriedThumbnails.current.clear();
      setFailedThumbnails(new Set());
      commitGallery({
        albumId: sourceAlbumId,
        photos: [],
        nextCursor: null,
        loading: false,
        loadingMore: false,
        error: { status, kind: 'http' },
      });
      // Revalidate the enclosing Owner page as well, including separately loaded album covers.
      window.dispatchEvent(new Event('kino-pic:refresh'));
    },
    [advancePhotoSelectionGeneration, albumId, commitGallery],
  );

  useLayoutEffect(() => {
    if (!lightboxOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const cleanupFocus = dialogRef.current
      ? guardLightboxFocus(dialogRef.current, () => closeButtonRef.current)
      : undefined;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key.toLowerCase() === 'i' || event.key === '\\') {
        if (
          event.repeat ||
          event.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          (event.target instanceof Element &&
            event.target.closest(
              'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
            ))
        )
          return;
        event.preventDefault();
        lightboxShortcutRef.current(event.key);
        return;
      }
      if (
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        event.target instanceof Element &&
        event.target.closest(
          '[data-photo-version-panel], input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLightbox();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        moveLightboxRef.current(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        moveLightboxRef.current(1);
        return;
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      cleanupFocus?.();
      document.body.style.overflow = previousOverflow;
      const returnTarget = returnFocusRef.current;
      if (returnTarget?.isConnected) returnTarget.focus();
      returnFocusRef.current = null;
    };
  }, [closeLightbox, lightboxOpen]);

  const activeLightboxPhotoId = activePhoto?.id;
  useLayoutEffect(() => {
    if (activeLightboxPhotoId)
      restoreLostLightboxFocus(dialogRef.current, closeButtonRef.current);
  }, [activeLightboxPhotoId]);

  const formattedDate = useCallback((value: string) => {
    return new Intl.DateTimeFormat('zh-TW', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Taipei',
    }).format(new Date(value));
  }, []);

  const shouldOfferSignIn =
    galleryForRender.error?.kind === 'http' &&
    (galleryForRender.error.status === 401 ||
      galleryForRender.error.status === 403);

  const downloadControls = (
    <ZipDownloadBar
      triggerLabel="下載照片"
      className={
        pickMode
          ? 'owner-gallery-download is-picking'
          : 'owner-gallery-download'
      }
      albumName={albumName}
      loadAll={loadAllForQuality}
      qualities={['preview', 'original']}
      selectionMode={{
        active: pickMode,
        onStart: () => {
          setPicked(new Set());
          setPickMode(true);
          if (ownerMoreRef.current) ownerMoreRef.current.open = false;
        },
        onCancel: () => {
          setPicked(new Set());
          setPickMode(false);
        },
      }}
      selected={{
        count: pickMode
          ? galleryForRender.photos.filter(
              (photo) =>
                picked.has(photo.id) && photo.processing === 'succeeded',
            ).length
          : 0,
        load: async (quality) =>
          galleryForRender.photos
            .filter(
              (photo) =>
                pickMode &&
                picked.has(photo.id) &&
                photo.processing === 'succeeded',
            )
            .map((photo) => ownerZipSource(photo, quality)),
      }}
    />
  );
  return (
    <HumanPhotoViewsProvider
      key={'owner-views:' + albumId}
      mode="owner"
      albumId={albumId}
    >
      <section
        aria-labelledby={instanceId + '-photos-title'}
        aria-busy={galleryForRender.loading || galleryForRender.loadingMore}
        className="owner-album-gallery min-w-0"
      >
        <div className="owner-gallery-toolbar">
          <div className="min-w-0">
            <h4
              ref={photosTitleRef}
              tabIndex={-1}
              id={instanceId + '-photos-title'}
              className="sr-only"
            >
              照片
            </h4>
            <PrototypeSegment
              className="owner-gallery-filters"
              label="照片篩選"
              value={photoFilter}
            >
              {ownerPhotoFilters.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-describedby={
                    filterCounts[id] === null
                      ? undefined
                      : instanceId + '-filter-count-' + id
                  }
                  aria-pressed={photoFilter === id}
                  disabled={
                    (id === 'selected' || id === 'comments') && !reviewSummary
                  }
                  onClick={() => setPhotoFilter(id)}
                >
                  {label}
                  {filterCounts[id] !== null && (
                    <span
                      id={instanceId + '-filter-count-' + id}
                      className="owner-gallery-filter-count"
                    >
                      {filterCounts[id]}
                      <span className="sr-only"> 張照片</span>
                    </span>
                  )}
                </button>
              ))}
            </PrototypeSegment>
          </div>
          <div className="owner-gallery-tools">
            <GallerySortSelect
              value={gallerySort}
              onChange={setGallerySort}
              hasMore={galleryForRender.nextCursor !== null}
            />
            <PrototypeSegment
              className="gallery-view-switch"
              label="圖庫顯示方式"
              value={galleryView}
            >
              <button
                type="button"
                aria-label="瀑布流"
                title="瀑布流"
                aria-pressed={galleryView === 'masonry'}
                onClick={() => changeGalleryView('masonry')}
              >
                <StudioIcon name="wall" width={20} height={20} />
              </button>
              <button
                type="button"
                aria-label="圖片清單"
                title="圖片清單"
                aria-pressed={galleryView === 'list'}
                onClick={() => changeGalleryView('list')}
              >
                <StudioIcon name="list" width={20} height={20} />
              </button>
              <button
                type="button"
                aria-label="大圖"
                title="大圖"
                aria-pressed={galleryView === 'large'}
                onClick={() => changeGalleryView('large')}
              >
                <StudioIcon name="big" width={20} height={20} />
              </button>
            </PrototypeSegment>
            <details
              ref={ownerMoreRef}
              name="kino-album-actions"
              className="owner-gallery-more"
            >
              <summary aria-label="更多相簿功能" title="更多相簿功能">
                <StudioIcon name="more" width={20} height={20} />
              </summary>
              <div className="owner-gallery-more-panel">
                {galleryForRender.photos.some(
                  (p) => p.processing === 'succeeded',
                ) && (
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(new Set());
                      setPickMode(!pickMode);
                      if (ownerMoreRef.current)
                        ownerMoreRef.current.open = false;
                    }}
                  >
                    {pickMode ? '結束多選' : '多選照片'}
                  </button>
                )}
                {!pickMode &&
                  galleryForRender.photos.length > 0 &&
                  downloadControls}
                {utilities}
                {uploadContext && (
                  <>
                    <PhotographerRecommendationPolicy
                      key={albumId}
                      albumId={albumId}
                    />
                  </>
                )}
                {albumSettings}
                {uploadContext && (
                  <>
                    <details
                      ref={monitorAdvancedOrganization}
                      className="studio-settings owner-advanced-organization"
                    >
                      <summary>進階相簿整理</summary>
                      <MatchingFilenameIndexPanel
                        workspaceId={uploadContext.workspaceId}
                        projectId={uploadContext.projectId}
                        albumId={albumId}
                      />
                      <MatchingRuleIndexPanel
                        key={'rule-index:' + albumId}
                        albumId={albumId}
                      />
                    </details>
                  </>
                )}
                <button
                  type="button"
                  aria-label={galleryForRender.loading ? '載入中…' : '重新整理'}
                  title={galleryForRender.loading ? '載入中…' : '重新整理'}
                  className="min-h-10 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                  disabled={galleryForRender.loading}
                  onClick={() => {
                    void loadFirstPage();
                    refreshReviewSummary();
                  }}
                >
                  <StudioIcon name="refresh" width={18} height={18} />
                  重新整理
                </button>
              </div>
            </details>
          </div>
        </div>

        {galleryForRender.nextCursor !== null && (
          <p
            className="mt-2 text-sm text-stone-600"
            data-testid="owner-gallery-loaded-scope"
          >
            已載入 {loadedCount}
            {photoCount !== null && photoCount >= loadedCount
              ? ` / ${photoCount}`
              : ''}{' '}
            張照片 · 排序限已載入照片
          </p>
        )}

        {Array.from(metadataQueue.errors, ([key, message]) => (
          <p key={key} role="alert">
            {galleryForRender.photos.find(
              (photo) => photo.id + ':' + photo.versionId === key,
            )?.filename ?? '照片'}
            ：{message}{' '}
            <button type="button" onClick={() => metadataQueue.retry(key)}>
              {metadataQueue.patches.has(key) ? '重試原操作' : '知道了'}
            </button>
          </p>
        ))}
        {pickMode && (
          <div className="owner-multi-tray" aria-label="多選操作">
            <button
              type="button"
              title="限目前篩選且可下載的已載入照片"
              disabled={downloadableVisibleIds.length === 0}
              onClick={() =>
                setPicked((current) => {
                  const ids = downloadableVisibleIds;
                  const next = new Set(current);
                  if (ids.every((id) => next.has(id)))
                    ids.forEach((id) => next.delete(id));
                  else ids.forEach((id) => next.add(id));
                  return next;
                })
              }
            >
              {downloadableVisibleIds.length > 0 &&
              downloadableVisibleIds.every((id) => picked.has(id))
                ? galleryForRender.nextCursor !== null
                  ? '取消已載入全選'
                  : '全部取消'
                : galleryForRender.nextCursor !== null
                  ? '全選已載入'
                  : '全選'}
            </button>{' '}
            {galleryForRender.photos.length > 0 && downloadControls}
          </div>
        )}
        {submissionNotice}

        {reviewSummaryFailed && (
          <p className="owner-gallery-review-status" role="status">
            {reviewSummary
              ? '暫時無法更新挑片、留言與交付狀態。'
              : '無法載入挑片、留言與交付狀態。'}
            <button type="button" onClick={refreshReviewSummary}>
              重試
            </button>
          </p>
        )}

        {Array.from(pinErrors, ([id, message]) => (
          <p key={id} className="mt-3 text-sm text-rose-700" role="alert">
            {galleryForRender.photos.find((photo) => photo.id === id)
              ?.filename ?? '照片'}
            ：{message}
          </p>
        ))}

        {galleryForRender.loading && (
          <p className="mt-5 text-sm text-stone-600" role="status">
            正在載入照片…
          </p>
        )}

        {galleryForRender.error && (
          <div
            className="mt-5 rounded-md border border-amber-300 bg-amber-50 p-4"
            role="alert"
          >
            <p className="text-sm text-stone-800">
              {errorMessage(galleryForRender.error)}
            </p>
            <div className="mt-3 flex flex-wrap gap-4 text-sm">
              {shouldOfferSignIn && (
                <a className="underline" href="/">
                  重新登入
                </a>
              )}
              <button
                type="button"
                className="underline"
                onClick={() =>
                  void (galleryForRender.photos.length > 0 &&
                  galleryForRender.nextCursor !== null
                    ? loadNextPage()
                    : loadFirstPage())
                }
              >
                {galleryForRender.photos.length > 0 &&
                galleryForRender.nextCursor !== null
                  ? '重試載入下一頁'
                  : '重新載入'}
              </button>
            </div>
          </div>
        )}

        {!galleryForRender.loading &&
          !galleryForRender.error &&
          galleryForRender.photos.length === 0 && (
            <div className="owner-album-empty">
              <StudioIcon name="image" width={28} height={28} />
              <h5>此相簿目前沒有照片。</h5>
              {onUpload && (
                <>
                  <p>
                    可以一次選取多張照片，也可以在上傳視窗拖入照片或資料夾。
                  </p>
                  <button
                    type="button"
                    className="owner-album-empty-upload"
                    onClick={onUpload}
                  >
                    選擇照片
                  </button>
                </>
              )}
            </div>
          )}

        {!galleryForRender.loading &&
          !galleryForRender.error &&
          (galleryForRender.nextCursor === null || !mayFindMore) &&
          galleryForRender.photos.length > 0 &&
          visiblePhotos.length === 0 && (
            <div className="owner-gallery-filter-empty">
              <p role="status">
                <strong>這裡還沒有照片</strong>
              </p>
              <p>換一個篩選條件看看。</p>
              <button type="button" onClick={() => setPhotoFilter('all')}>
                看全部照片
              </button>
            </div>
          )}

        {visiblePhotos.length > 0 && (
          <ul
            ref={setMasonryList}
            className={`owner-gallery-photos min-w-0 ${pickMode ? 'is-multi ' : ''}${galleryView === 'masonry' ? 'gallery-masonry' : galleryView === 'list' ? 'gallery-list' : 'gallery-large'}`}
            data-testid="owner-gallery-photos"
            data-gallery-view={galleryView}
          >
            {visiblePhotos.map((photo) => {
              const review = reviewSummary?.photos[photo.id];
              const displayFilename = photoDisplayName(photo.filename);
              const rating = photo.photographerRating ?? null;
              const label = photo.photographerLabel ?? null;
              const imageKey = thumbnailKey(photo);
              const thumbnailFailed = failedThumbnails.has(imageKey);
              const showThumbnail = canShowThumbnail(photo) && !thumbnailFailed;

              return (
                <li
                  key={photo.id}
                  className={`gallery-photo-card min-w-0 overflow-hidden rounded bg-white${pickMode && picked.has(photo.id) ? ' is-picked' : ''}${photo.processing === 'needs_review' ? ' gallery-photo-card--wide' : ''}`}
                >
                  {pickMode && photo.processing === 'succeeded' && (
                    <label
                      className="kino-pick-check"
                      data-selected={picked.has(photo.id)}
                      title={picked.has(photo.id) ? '取消勾選' : '勾選'}
                    >
                      <input
                        type="checkbox"
                        checked={picked.has(photo.id)}
                        onChange={() =>
                          setPicked((current) => {
                            const next = new Set(current);
                            if (next.has(photo.id)) next.delete(photo.id);
                            else next.add(photo.id);
                            return next;
                          })
                        }
                        aria-label={'勾選下載 ' + photo.filename}
                      />
                      <StudioIcon name="check" width={18} height={18} />
                    </label>
                  )}
                  {showThumbnail ? (
                    canOpenPreview(photo) ? (
                      <button
                        type="button"
                        aria-label={
                          (pickMode ? '勾選：' : '開啟照片預覽：') +
                          photo.filename
                        }
                        aria-pressed={
                          pickMode ? picked.has(photo.id) : undefined
                        }
                        className="group gallery-photo-open block w-full min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-stone-700"
                        onClick={(event) => {
                          if (pickMode) {
                            if (photo.processing === 'succeeded')
                              setPicked((current) => {
                                const next = new Set(current);
                                if (next.has(photo.id)) next.delete(photo.id);
                                else next.add(photo.id);
                                return next;
                              });
                            return;
                          }
                          returnFocusRef.current = event.currentTarget;
                          setFailedPreviewKey(null);
                          advancePhotoSelectionGeneration();
                          writePhotoUrl(photo.id, true);
                          openedLightboxHistoryRef.current = true;
                          activePhotoIdRef.current = photo.id;
                          setActivePhotoSelection({
                            albumId,
                            photoId: photo.id,
                            generation: photoSelectionGeneration.current,
                          });
                        }}
                      >
                        <span
                          className="gallery-photo-thumbnail flex min-w-0 items-center justify-center overflow-hidden bg-stone-100"
                          style={{
                            aspectRatio:
                              (galleryView === 'masonry' ||
                                galleryView === 'large') &&
                              photo.width !== null &&
                              photo.height !== null
                                ? `${photo.width} / ${photo.height}`
                                : '4 / 3',
                          }}
                        >
                          <TrackedPhotoImage
                            photoId={photo.id}
                            versionId={photo.versionId}
                            // The 320px thumbnail is blurry at this size.
                            src={
                              (galleryView === 'large'
                                ? photo.previewUrl
                                : photo.thumbnailUrl) ?? undefined
                            }
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className={`h-full w-full ${galleryView === 'large' ? 'object-contain' : 'object-cover'}`}
                            onError={() =>
                              setFailedThumbnails((current) =>
                                new Set(current).add(imageKey),
                              )
                            }
                          />
                        </span>
                        <span className="gallery-photo-filename block min-w-0 break-all px-2 py-2 text-sm font-medium">
                          {displayFilename}
                        </span>
                      </button>
                    ) : (
                      <div className="gallery-photo-unavailable min-w-0">
                        <span
                          className="gallery-photo-thumbnail flex aspect-[4/3] min-w-0 items-center justify-center overflow-hidden bg-stone-100"
                          style={
                            galleryView === 'large' &&
                            photo.width !== null &&
                            photo.height !== null
                              ? {
                                  aspectRatio: `${photo.width} / ${photo.height}`,
                                }
                              : undefined
                          }
                        >
                          <TrackedPhotoImage
                            photoId={photo.id}
                            versionId={photo.versionId}
                            src={photo.thumbnailUrl ?? undefined}
                            alt={photo.filename}
                            loading="lazy"
                            decoding="async"
                            className={`h-full w-full ${galleryView === 'large' ? 'object-contain' : 'object-cover'}`}
                            onError={() =>
                              setFailedThumbnails((current) =>
                                new Set(current).add(imageKey),
                              )
                            }
                          />
                        </span>
                        <p className="gallery-photo-filename break-all px-2 py-2 text-sm font-medium">
                          {displayFilename}
                        </p>
                        <p className="gallery-photo-date px-2 pb-2 pt-1 text-xs text-stone-600">
                          大圖預覽尚未提供
                        </p>
                      </div>
                    )
                  ) : (
                    <div className="gallery-photo-unavailable min-w-0">
                      <PhotoStatusTile
                        key={photo.versionId}
                        photo={photo}
                        thumbnailFailed={thumbnailFailed}
                        imageKey={imageKey}
                        retryThumbnail={retryThumbnail}
                      />
                      <p className="gallery-photo-filename break-all px-2 py-2 text-sm font-medium">
                        {displayFilename}
                      </p>
                      {galleryView !== 'masonry' && (
                        <time
                          className="gallery-photo-date block px-2 pb-2 pt-1 text-xs text-stone-600"
                          dateTime={photo.createdAt}
                        >
                          {formattedDate(photo.createdAt)}
                        </time>
                      )}
                    </div>
                  )}
                  {review?.selected && galleryView !== 'list' && (
                    <span className="owner-photo-review-selected">
                      <StudioIcon
                        name="check"
                        width={18}
                        height={18}
                        strokeWidth={3}
                      />
                      <span className="sr-only">客戶已選</span>
                    </span>
                  )}
                  {galleryView !== 'masonry' &&
                    uploadContext &&
                    photo.processing === 'succeeded' &&
                    photo.photographerRecommended !== undefined && (
                      <GalleryMarkControls
                        rating={rating}
                        label={label}
                        disabled={pickMode || anyPending}
                        onChange={(patch) => {
                          if (patch.field === 'rating')
                            metadataQueue.enqueue(photo.id, photo.versionId, {
                              rating:
                                patch.value === null
                                  ? { state: 'clear' }
                                  : { state: 'set', value: patch.value },
                            });
                          else
                            metadataQueue.enqueue(photo.id, photo.versionId, {
                              label:
                                patch.value === null
                                  ? { state: 'clear' }
                                  : { state: 'set', value: patch.value },
                            });
                        }}
                      />
                    )}
                  {(galleryView === 'list' ||
                    (photo.versionNo ?? 1) > 1 ||
                    photo.isPinned ||
                    (uploadContext &&
                      galleryView === 'masonry' &&
                      !pickMode &&
                      photo.isPinned !== undefined &&
                      photo.pinRevision !== undefined) ||
                    (galleryView === 'masonry' && (rating || label)) ||
                    photo.photographerRecommended ||
                    (review &&
                      (review.commentCount > 0 || review.delivered))) && (
                    <div className="owner-photo-review-badges">
                      {uploadContext &&
                      galleryView === 'masonry' &&
                      !pickMode &&
                      photo.isPinned !== undefined &&
                      photo.pinRevision !== undefined ? (
                        <PhotoPinButton
                          photo={photo}
                          pending={pinPendingPhotoIds.has(photo.id)}
                          retryTarget={pinRetryTargets.get(photo.id)}
                          onClick={() => void setPhotoPinned(photo)}
                          badge
                        />
                      ) : photo.isPinned ? (
                        <span>
                          <StudioIcon name="pin" width={14} height={14} />
                          置頂
                        </span>
                      ) : null}
                      {(photo.versionNo ?? 1) > 1 && (
                        <span>V{photo.versionNo}</span>
                      )}
                      {photo.photographerRecommended && <span>推薦</span>}
                      {galleryView === 'masonry' && rating && (
                        <span>
                          <i
                            className="gallery-badge-stars"
                            aria-label={rating + ' 星'}
                          >
                            {'★'.repeat(rating)}
                          </i>
                        </span>
                      )}
                      {galleryView === 'masonry' && label && (
                        <span>
                          <i
                            className={
                              'gallery-badge-dot gallery-color-' + label
                            }
                            aria-label="色標"
                          />
                        </span>
                      )}
                      {review && review.commentCount > 0 && (
                        <span>
                          <StudioIcon name="comment" width={14} height={14} />
                          {review.commentCount}
                          <span className="sr-only"> 則留言</span>
                        </span>
                      )}
                      {review?.delivered && (
                        <span className="owner-photo-review-delivered">
                          成品<span className="sr-only">已交付</span>
                        </span>
                      )}
                      {galleryView === 'list' && review?.selected && (
                        <span className="owner-photo-selected-tag">
                          客戶已選
                        </span>
                      )}
                    </div>
                  )}
                  {photo.processing === 'retryable' && uploadContext && (
                    <ProcessingReview
                      key={`${photo.id}:${photo.versionId}:retry`}
                      photoId={photo.id}
                      versionId={photo.versionId}
                      retryOnly
                      onResolved={() => void loadFirstPage()}
                    />
                  )}
                  {photo.processing === 'needs_review' && (
                    <ProcessingReview
                      key={`${photo.id}:${photo.versionId}`}
                      photoId={photo.id}
                      versionId={photo.versionId}
                      onResolved={() => void loadFirstPage()}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!galleryForRender.loading &&
          !galleryForRender.error &&
          mayFindMore &&
          galleryForRender.nextCursor !== null && (
            <div
              ref={nextPageSentinelRef}
              data-testid="gallery-next-page"
              className="h-px"
            />
          )}

        {galleryForRender.loadingMore && (
          <p className="mt-3 text-center text-sm text-stone-600" role="status">
            正在載入更多照片…
          </p>
        )}

        {lightboxOpen && activePhoto && (
          <div className="kino-photo-detail-overlay">
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              data-lightbox-panel={lightboxPanel ?? 'closed'}
              data-filmstrip-open={lightboxFilmstripOpen}
              aria-labelledby={titleId}
              tabIndex={-1}
              className={
                photoToolsOpen
                  ? 'kino-photo-detail-dialog kino-redesign-lightbox'
                  : 'kino-photo-detail-dialog kino-redesign-lightbox kino-photo-detail-dialog--tools-collapsed'
              }
            >
              <div className="kino-photo-detail-header">
                <div className="min-w-0">
                  <p className="kino-photo-detail-eyebrow">PHOTO / DETAIL</p>
                  <h2
                    id={titleId}
                    className="kino-photo-detail-title"
                    aria-label={activePhoto.filename}
                  >
                    {photoDisplayName(activePhoto.filename)}
                  </h2>
                  <p
                    className="kino-photo-detail-index"
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    {activePhotoIndex + 1} / {readyPhotos.length}
                    {galleryForRender.nextCursor !== null &&
                      mayFindMore &&
                      '（已載入可檢視）'}
                  </p>
                  {galleryForRender.loadingMore && (
                    <p role="status" className="text-xs">
                      載入後續照片中…
                    </p>
                  )}
                  {galleryForRender.error &&
                    galleryForRender.nextCursor !== null && (
                      <p role="alert" className="text-xs">
                        載入後續照片失敗。{errorMessage(galleryForRender.error)}
                        可按下一張重試。
                      </p>
                    )}
                </div>
                <div className="kino-photo-detail-header-actions">
                  <div
                    className="kino-lightbox-zoom-toolbar"
                    ref={setZoomToolbar}
                  />
                  <button
                    type="button"
                    className="kino-lightbox-info"
                    aria-label="資訊"
                    title="資訊"
                    aria-pressed={lightboxPanel === 'info'}
                    disabled={anyPending}
                    onClick={() => showLightboxPanel('info')}
                  >
                    <StudioIcon name="info" width={20} height={20} />
                  </button>
                  <button
                    ref={closeButtonRef}
                    aria-disabled={anyPending}
                    type="button"
                    className="kino-photo-detail-close"
                    aria-label="關閉"
                    title="返回相簿"
                    onClick={() => {
                      deferredCloseRef.current = true;
                      setCloseRequest((request) => request + 1);
                    }}
                  >
                    <StudioIcon name="close" width={22} height={22} />{' '}
                    <span className="sr-only">返回相簿</span>
                  </button>
                </div>
              </div>

              <div className="kino-photo-detail-stage">
                {historicalPreview && (
                  <p role="status" className="kino-version-preview-label">
                    正在查看第 {historicalPreview.versionNo} 版
                  </p>
                )}
                {activePhoto.photographerRecommended && (
                  <span className="kino-photo-detail-recommendation">
                    <StudioIcon
                      name="star"
                      width={20}
                      height={20}
                      fill="currentColor"
                    />{' '}
                    攝影師推薦
                  </span>
                )}
                {Array.from(
                  metadataQueue.errors,
                  ([key, message]) =>
                    key === activePhoto.id + ':' + activePhoto.versionId && (
                      <p
                        className="kino-photo-detail-pin-error"
                        role="alert"
                        key={key}
                      >
                        {message}{' '}
                        <button
                          type="button"
                          onClick={() => metadataQueue.retry(key)}
                        >
                          {metadataQueue.patches.has(key)
                            ? '重試原操作'
                            : '知道了'}
                        </button>
                      </p>
                    ),
                )}
                {pinErrors.has(activePhoto.id) && (
                  <p className="kino-photo-detail-pin-error" role="alert">
                    {pinErrors.get(activePhoto.id)}
                  </p>
                )}
                {!annotationCanvasPortalActive &&
                  (!historicalPreview &&
                  failedPreviewKey === thumbnailKey(activePhoto) ? (
                    <p className="kino-photo-detail-error">
                      大圖目前無法載入，請稍後重新整理相簿。
                    </p>
                  ) : (
                    <PhotoZoom
                      photoKey={`${activePhoto.id}:${historicalPreview?.versionId ?? activePhoto.versionId}`}
                      toolbarTarget={zoomToolbar}
                      downloads={
                        historicalPreview
                          ? {}
                          : {
                              original: ownerOriginalSource(activePhoto).url,
                              preview: ownerPreviewSource(activePhoto).url,
                            }
                      }
                    >
                      <TrackedPhotoImage
                        photoId={activePhoto.id}
                        versionId={
                          historicalPreview?.versionId ?? activePhoto.versionId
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
                        decoding="async"
                        fetchPriority="high"
                        className="kino-photo-detail-image"
                        onError={() => {
                          if (!historicalPreview)
                            setFailedPreviewKey(thumbnailKey(activePhoto));
                        }}
                      />
                      {!historicalPreview && (
                        <LightboxCommentMarkers
                          markers={linkedOwnerCommentMarkers(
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
                                  dialogRef.current?.querySelector<HTMLElement>(
                                    `[data-testid="owner-comment-item-${commentId}"]`,
                                  );
                                const detail = item?.closest('details');
                                if (detail) detail.open = true;
                                item?.scrollIntoView({ block: 'center' });
                                item?.focus({ preventScroll: true });
                              }),
                            );
                          }}
                        />
                      )}
                    </PhotoZoom>
                  ))}
                <div
                  ref={setComparisonCanvasHost}
                  className="kino-owner-comparison-stage"
                  data-photo-version-panel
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
                className="kino-photo-detail-tools"
                onClickCapture={(event) => {
                  const trigger =
                    event.target instanceof Element
                      ? event.target.closest(
                          '[data-testid="owner-version-comparison-entry"]',
                        )
                      : null;
                  if (trigger?.getAttribute('aria-expanded') === 'false') {
                    const area = event.currentTarget;
                    window.requestAnimationFrame(() =>
                      area.scrollTo({ top: 0, behavior: 'auto' }),
                    );
                  }
                }}
              >
                <div className="kino-lightbox-panel-header">
                  <PrototypeSegment
                    className="kino-lightbox-panel-tabs"
                    label="照片詳細分類"
                    value={lightboxPanel ?? 'closed'}
                  >
                    {(['info', 'comments', 'versions'] as const).map(
                      (panel) => (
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
                      ),
                    )}
                  </PrototypeSegment>
                  <button
                    type="button"
                    className="kino-lightbox-panel-close"
                    aria-label="收起詳細"
                    onClick={() => setLightboxPanel(null)}
                    disabled={anyPending}
                  >
                    <StudioIcon name="close" width={20} height={20} />
                  </button>
                </div>
                <div
                  data-photo-version-panel
                  className="kino-photo-detail-panels"
                >
                  {uploadContext && (
                    <section
                      data-lightbox-panel="info"
                      className="kino-info-section"
                    >
                      <PhotographerPhotoEditor
                        key={
                          'photographer:' +
                          activePhoto.id +
                          ':' +
                          activePhoto.versionId
                        }
                        photoId={activePhoto.id}
                        versionId={activePhoto.versionId}
                        toolbarTarget={photographerToolbar}
                        onPendingChange={onRecommendationPendingChange}
                        onSaved={markSaved}
                        initialMarks={
                          activePhoto.photographerRecommended === undefined
                            ? undefined
                            : {
                                rating: activePhoto.photographerRating ?? null,
                                label: activePhoto.photographerLabel ?? null,
                                recommended:
                                  activePhoto.photographerRecommended,
                              }
                        }
                        savedPhoto={metadataQueue.confirmed.get(
                          activePhoto.id + ':' + activePhoto.versionId,
                        )}
                        pendingPatch={metadataQueue.patches.get(
                          activePhoto.id + ':' + activePhoto.versionId,
                        )}
                        onChange={(patch) =>
                          metadataQueue.enqueue(
                            activePhoto.id,
                            activePhoto.versionId,
                            patch,
                          )
                        }
                      />
                    </section>
                  )}
                  {lightboxPanel === 'info' && (
                    <LightboxPhotoFacts
                      key={`${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
                      filename={activePhoto.filename}
                      width={activePhoto.width}
                      height={activePhoto.height}
                      url={`/api/v1/photos/${encodeURIComponent(activePhoto.id)}/versions/${encodeURIComponent(activePhoto.versionId)}/capture-metadata`}
                    />
                  )}
                  <section
                    data-lightbox-panel="info"
                    className="kino-info-section"
                  >
                    <h3>封面</h3>
                    <AlbumCoverControl
                      key={'cover:' + albumId + ':' + activePhoto.id}
                      albumId={albumId}
                      photoId={activePhoto.id}
                    />
                  </section>
                  <section
                    className="kino-info-section kino-owner-compare-block"
                    data-lightbox-panel="versions"
                  >
                    <OwnerVersionComparisonPanel
                      previewRequest={versionPreviewRequest}
                      toolbar={zoomToolbar}
                      key={
                        'owner-version-comparison:' +
                        albumId +
                        ':' +
                        activePhoto.id +
                        ':' +
                        activePhoto.versionId +
                        ':' +
                        activePhotoSelectionGeneration
                      }
                      albumId={albumId}
                      photoId={activePhoto.id}
                      filename={activePhoto.filename}
                      expectedCurrentVersionId={activePhoto.versionId}
                      openRequest={
                        comparisonShortcut?.photoId === activePhoto.id &&
                        comparisonShortcut.generation ===
                          activePhotoSelectionGeneration
                          ? comparisonShortcut.request
                          : 0
                      }
                      canvasTarget={
                        lightboxPanel === 'versions'
                          ? comparisonCanvasHost
                          : null
                      }
                      onUnauthorized={(status) =>
                        onOwnerAnnotationUnauthorized(
                          albumId,
                          activePhoto.id,
                          activePhotoSelectionGeneration,
                          status,
                        )
                      }
                      onHeadChanged={() => {
                        returnFocusRef.current = photosTitleRef.current;
                        void loadFirstPage();
                      }}
                      onGateHidden={() => closeButtonRef.current?.focus()}
                    />
                  </section>
                  <section
                    data-lightbox-panel="versions"
                    className="kino-info-section"
                  >
                    <PhotoVersionsPanel
                      photoId={activePhoto.id}
                      onPreviewVersion={(version) => {
                        setVersionPreviewRequest((request) => request + 1);
                        setVersionPreview(
                          version.processing === 'succeeded' &&
                            version.previewUrl
                            ? {
                                photoId: activePhoto.id,
                                headVersionId: activePhoto.versionId,
                                versionId: version.id,
                                versionNo: version.versionNo,
                                url: version.previewUrl,
                              }
                            : null,
                        );
                      }}
                      {...(uploadContext
                        ? { uploadContext: { ...uploadContext, albumId } }
                        : {})}
                      onPendingChange={onVersionPendingChange}
                      onCurrentChanged={() => {
                        returnFocusRef.current = photosTitleRef.current;
                        void loadFirstPage();
                      }}
                    />
                  </section>
                  {uploadContext && (
                    <details
                      data-lightbox-panel="versions"
                      className="kino-lightbox-tool"
                    >
                      <summary>
                        <StudioIcon name="check" width={20} height={20} />
                        <span>確認與交付</span>
                      </summary>
                      <OwnerVersionApprovalsPanel
                        key={
                          'version-approvals:' +
                          albumId +
                          ':' +
                          activePhoto.id +
                          ':' +
                          activePhoto.versionId
                        }
                        workspaceId={uploadContext.workspaceId}
                        projectId={uploadContext.projectId}
                        albumId={albumId}
                        photoId={activePhoto.id}
                        filename={activePhoto.filename}
                        onPendingChange={onDeliveryPendingChange}
                      />
                    </details>
                  )}
                  {uploadContext && (
                    <LightboxFeedback
                      drawing={(drawingActive) => (
                        <>
                          {clientAnnotationScope !==
                            `${activePhoto.id}:${activePhoto.versionId}` && (
                            <AlbumOwnerFeedback
                              key={`owner-annotation:${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
                              role="owner"
                              kind="annotation"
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
                              onPendingChange={onAlbumAnnotationPendingChange}
                              onUnauthorized={(status) =>
                                onOwnerAnnotationUnauthorized(
                                  albumId,
                                  activePhoto.id,
                                  activePhotoSelectionGeneration,
                                  status,
                                )
                              }
                            />
                          )}
                          <details
                            key={`client-annotations:${activePhoto.id}:${activePhoto.versionId}`}
                            className="kino-client-feedback-history"
                            onToggle={(event) => {
                              const scope = `${activePhoto.id}:${activePhoto.versionId}`;
                              if (event.currentTarget.open)
                                setClientAnnotationScope(scope);
                              else
                                setClientAnnotationScope((current) =>
                                  current === scope ? null : current,
                                );
                            }}
                          >
                            <summary
                              onClick={(event) => {
                                if (
                                  albumAnnotationPending ||
                                  (ownerAnnotationPending &&
                                    event.currentTarget.parentElement?.hasAttribute(
                                      'open',
                                    ))
                                )
                                  event.preventDefault();
                              }}
                            >
                              客戶註記
                            </summary>
                            <OwnerAnnotationsPanel
                              key={'annotations:' + activePhoto.id}
                              albumId={albumId}
                              projectId={uploadContext.projectId}
                              photoId={activePhoto.id}
                              currentVersionId={activePhoto.versionId}
                              filename={activePhoto.filename}
                              canvasContainer={
                                drawingActive ? annotationCanvasHost : null
                              }
                              onCanvasPortalActiveChange={
                                setAnnotationCanvasPortalActive
                              }
                              onPendingChange={onOwnerAnnotationPendingChange}
                              onUnsavedChange={setOwnerAnnotationUnsaved}
                              onMarkerSnapshot={setMarkerAnnotations}
                              onUnauthorized={(status) =>
                                onOwnerAnnotationUnauthorized(
                                  albumId,
                                  activePhoto.id,
                                  activePhotoSelectionGeneration,
                                  status,
                                )
                              }
                            />
                          </details>
                        </>
                      )}
                    >
                      <details className="kino-client-feedback-history" open>
                        <summary>客戶回覆</summary>
                        <OwnerCommentsPanel
                          key={activePhoto.id}
                          albumId={albumId}
                          projectId={uploadContext.projectId}
                          photoId={activePhoto.id}
                          currentVersionId={activePhoto.versionId}
                          filename={activePhoto.filename}
                          onPendingChange={onCommentPendingChange}
                          onMarkerSnapshot={setMarkerComments}
                        />
                      </details>
                      <details
                        className="kino-client-feedback-history"
                        open={albumCommentDisclosureOpen || albumCommentPending}
                        onToggle={(event) =>
                          setAlbumCommentDisclosureOpen(
                            event.currentTarget.open,
                          )
                        }
                      >
                        <summary
                          onClick={(event) => {
                            if (
                              albumCommentPending &&
                              event.currentTarget.parentElement?.hasAttribute(
                                'open',
                              )
                            )
                              event.preventDefault();
                          }}
                        >
                          攝影師意見
                        </summary>
                        <AlbumOwnerFeedback
                          key={`owner-comment:${albumId}:${activePhoto.id}:${activePhoto.versionId}`}
                          role="owner"
                          kind="comment"
                          albumId={albumId}
                          photoId={activePhoto.id}
                          versionId={activePhoto.versionId}
                          filename={activePhoto.filename}
                          previewUrl={activePhoto.previewUrl}
                          onPendingChange={onAlbumCommentPendingChange}
                          onUnauthorized={(status) =>
                            onOwnerAnnotationUnauthorized(
                              albumId,
                              activePhoto.id,
                              activePhotoSelectionGeneration,
                              status,
                            )
                          }
                        />
                      </details>
                    </LightboxFeedback>
                  )}
                </div>
                {(albumCommentPending || albumAnnotationPending) && (
                  <p role="status" className="kino-photo-detail-pending">
                    請先儲存或取消攝影師意見草稿。
                  </p>
                )}
                {commentPending && (
                  <p role="status" className="kino-photo-detail-pending">
                    留言操作結果尚待確認，請先重試原操作或明確放棄本機恢復紀錄。
                  </p>
                )}
                {ownerAnnotationUnsaved && (
                  <p role="status" className="kino-photo-detail-pending">
                    請先儲存、重試或取消這筆註記。
                  </p>
                )}
                {versionPending && (
                  <p role="status" className="kino-photo-detail-pending">
                    版本操作結果尚待確認，請先完成或重試此操作。
                  </p>
                )}
                {deliveryPending && (
                  <p role="status" className="kino-photo-detail-pending">
                    成品交付操作尚待核對，請先完成或重試原操作。
                  </p>
                )}
              </aside>
              <div
                className="kino-lightbox-actions"
                role="group"
                aria-label="照片操作"
              >
                <div
                  className="kino-photographer-toolbar"
                  ref={setPhotographerToolbar}
                />
                {uploadContext &&
                  activePhoto.isPinned !== undefined &&
                  activePhoto.pinRevision !== undefined && (
                    <PhotoPinButton
                      compact
                      photo={activePhoto}
                      pending={pinPendingPhotoIds.has(activePhoto.id)}
                      retryTarget={pinRetryTargets.get(activePhoto.id)}
                      onClick={() => void setPhotoPinned(activePhoto)}
                    />
                  )}
                {(['comments', 'versions'] as const).map((panel) => (
                  <button
                    key={panel}
                    type="button"
                    disabled={isLightboxPanelBlocked(panel)}
                    aria-label={panel === 'comments' ? '留言' : '版本'}
                    aria-description={
                      panel === 'comments' &&
                      (reviewSummary?.photos[activePhoto.id]?.commentCount ??
                        0) > 0
                        ? `${reviewSummary?.photos[activePhoto.id]?.commentCount} 則留言`
                        : undefined
                    }
                    aria-pressed={lightboxPanel === panel}
                    onClick={() => showLightboxPanel(panel)}
                  >
                    <StudioIcon
                      name={panel === 'comments' ? 'comment' : 'version'}
                      width={20}
                      height={20}
                    />
                    <span className="kino-lightbox-action-label">
                      {panel === 'comments' ? '留言' : '版本'}
                    </span>
                    {panel === 'comments' &&
                      (reviewSummary?.photos[activePhoto.id]?.commentCount ??
                        0) > 0 && (
                        <span aria-label="留言數">
                          {reviewSummary?.photos[activePhoto.id]?.commentCount}
                        </span>
                      )}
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
                  title={lightboxFilmstripOpen ? '收起縮圖列' : '顯示縮圖列'}
                  aria-expanded={lightboxFilmstripOpen}
                  onClick={toggleLightboxFilmstrip}
                >
                  <StudioIcon name="image" width={20} height={20} />
                </button>
              </div>
              <div className="kino-photo-detail-navigation">
                <button
                  type="button"
                  className="kino-photo-detail-step"
                  aria-label="上一張"
                  title="上一張照片"
                  disabled={anyPending || activePhotoIndex <= 0}
                  onClick={() => moveLightbox(-1)}
                >
                  <StudioIcon
                    name="chevronDown"
                    width={20}
                    height={20}
                    style={{ transform: 'rotate(90deg)' }}
                  />
                </button>
                <button
                  type="button"
                  className="kino-photo-detail-step"
                  aria-label="下一張"
                  title="下一張照片"
                  disabled={
                    anyPending ||
                    activePhotoIndex < 0 ||
                    (activePhotoIndex >= readyPhotos.length - 1 &&
                      (galleryForRender.nextCursor === null || !mayFindMore))
                  }
                  aria-disabled={
                    activePhotoIndex >= readyPhotos.length - 1 &&
                    galleryForRender.loadingMore
                  }
                  onClick={() => moveLightbox(1)}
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
                    aria-label={`切換至第 ${index + 1} 張：${photo.filename}`}
                    title={`${index + 1}. ${photoDisplayName(photo.filename)}`}
                    data-picked={
                      reviewSummary?.photos[photo.id]?.selected || undefined
                    }
                    aria-current={
                      photo.id === activePhoto.id ? 'true' : undefined
                    }
                    onClick={() => {
                      if (anyPending || photo.id === activePhoto.id) return;
                      writePhotoUrl(photo.id, false);
                      advancePhotoSelectionGeneration();
                      activePhotoIdRef.current = photo.id;
                      setFailedPreviewKey(null);
                      setActivePhotoSelection({
                        albumId,
                        photoId: photo.id,
                        generation: photoSelectionGeneration.current,
                      });
                    }}
                  >
                    {canShowThumbnail(photo) ? (
                      <TrackedPhotoImage
                        photoId={photo.id}
                        versionId={photo.versionId}
                        src={photo.thumbnailUrl ?? undefined}
                        alt=""
                        loading="eager"
                        decoding="async"
                        className="kino-photo-detail-thumbnail-image"
                      />
                    ) : (
                      <span className="kino-photo-detail-thumbnail-placeholder">
                        {index + 1}
                      </span>
                    )}
                  </button>
                ))}
              </nav>
            </div>
          </div>
        )}
      </section>
    </HumanPhotoViewsProvider>
  );
}
