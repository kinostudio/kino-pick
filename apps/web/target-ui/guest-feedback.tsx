'use client';

import { StudioIcon } from './studio-icons';
import './guest-feedback-compact.css';

import { readGuestWithRecovery } from './guest-read-recovery';
import { fetchGuestMetadataRead } from './guest-metadata-read';

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { z } from 'zod';
import type { GalleryPhoto } from '../../../packages/contracts/src/gallery';
import { guestAlbumAccessSchema } from '../../../packages/contracts/src/guest-access';
import {
  guestFeedbackBatchLimit,
  guestFavoritePageSchema,
  guestFavoriteRequestSchema,
  guestFavoriteResultSchema,
  guestFeedbackCapabilitiesSchema,
  guestRatingPageSchema,
  guestRatingRequestSchema,
  guestRatingResultSchema,
  type GuestFavoriteState,
  type GuestRatingState,
} from '../../../packages/contracts/src/guest-feedback';

type FeedbackKind = 'rating' | 'favorite';
type SnapshotStatus = 'loading' | 'error' | 'ready';

type FeedbackSnapshot = {
  feedbackScope?: string;
  key: string;
  generation: number;
  status: SnapshotStatus;
  enabled: boolean;
  canRate: boolean;
  canFavorite: boolean;
  ratingStatus: SnapshotStatus;
  favoriteStatus: SnapshotStatus;
  ratings: ReadonlyMap<string, GuestRatingState>;
  favorites: ReadonlyMap<string, GuestFavoriteState>;
};

type RatingBody = z.infer<typeof guestRatingRequestSchema>;
type FavoriteBody = z.infer<typeof guestFavoriteRequestSchema>;

type RatingCommand = {
  kind: 'rating';
  albumId: string;
  photoId: string;
  versionId: string;
  url: string;
  body: RatingBody;
  bodyJson: string;
};

type FavoriteCommand = {
  kind: 'favorite';
  albumId: string;
  photoId: string;
  versionId: string;
  url: string;
  body: FavoriteBody;
  bodyJson: string;
};

type FeedbackCommand = RatingCommand | FavoriteCommand;

type OperationState =
  | {
      phase: 'pending' | 'uncertain' | 'syncing';
      command: FeedbackCommand;
    }
  | {
      phase: 'denied' | 'sync-error' | 'refreshing' | 'refresh-error';
      kind: FeedbackKind;
    };

class FeedbackApiFailure extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly apiCode?: unknown,
  ) {
    super('Guest feedback request failed');
  }
}

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  // Background hydration already owns its backoff. Never layer immediate retries on it.
  const read = init?.signal ? fetch : fetchGuestMetadataRead;
  const response = await read(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
    headers: {
      Accept: 'application/json',
      ...init?.headers,
    },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new FeedbackApiFailure(
      response.status,
      z.object({ error: z.object({ code: z.string() }) }).safeParse(body).data
        ?.error.code,
    );
  return schema.parse(body);
}

function operationKey(photoId: string, kind: FeedbackKind) {
  return photoId + ':' + kind;
}

function operationIsGuarded(operation: OperationState | undefined) {
  return Boolean(
    operation &&
    (operation.phase === 'pending' ||
      operation.phase === 'uncertain' ||
      operation.phase === 'syncing' ||
      operation.phase === 'refreshing'),
  );
}

function emptySnapshot(
  key: string,
  generation: number,
  status: SnapshotStatus,
): FeedbackSnapshot {
  return {
    key,
    generation,
    status,
    enabled: false,
    canRate: false,
    canFavorite: false,
    ratingStatus: 'ready',
    favoriteStatus: 'ready',
    ratings: new Map(),
    favorites: new Map(),
  };
}

function pagePhotoIdsFromKey(key: string) {
  const identity = JSON.parse(key) as [string, Array<[string, string]>];
  return Array.from(new Set(identity[1].map(([photoId]) => photoId)));
}

function feedbackReadPath(
  albumId: string,
  kind: FeedbackKind,
  photoIds: string[],
) {
  const query = new URLSearchParams();
  for (const photoId of photoIds) query.append('photoId', photoId);
  const collection = kind === 'rating' ? 'ratings' : 'favorites';
  return (
    '/api/guest/albums/' +
    encodeURIComponent(albumId) +
    '/' +
    collection +
    '?' +
    query.toString()
  );
}

function indexRequestedStates<T extends { photoId: string }>(
  photoIds: string[],
  items: T[],
) {
  const expected = new Set(photoIds);
  const indexed = new Map<string, T>();
  if (items.length !== expected.size) {
    throw new Error('Incomplete Guest feedback state');
  }
  for (const item of items) {
    if (!expected.has(item.photoId) || indexed.has(item.photoId)) {
      throw new Error('Invalid Guest feedback state');
    }
    indexed.set(item.photoId, item);
  }
  if (indexed.size !== expected.size) {
    throw new Error('Incomplete Guest feedback state');
  }
  return indexed;
}

// Bound each request; do not retry mutations.
async function readInChunks<T>(
  photoIds: string[],
  read: (ids: string[]) => Promise<Map<string, T>>,
) {
  const states = new Map<string, T>();
  for (let start = 0; start < photoIds.length; start += guestFeedbackBatchLimit)
    for (const [id, state] of await read(
      photoIds.slice(start, start + guestFeedbackBatchLimit),
    ))
      states.set(id, state);
  return states;
}

async function readRatingStates(
  albumId: string,
  photoIds: string[],
  signal?: AbortSignal,
) {
  return readInChunks(photoIds, async (ids) => {
    const page = await requestJson(
      feedbackReadPath(albumId, 'rating', ids),
      guestRatingPageSchema,
      signal ? { signal } : undefined,
    );
    return indexRequestedStates(ids, page.items);
  });
}

async function readFavoriteStates(
  albumId: string,
  photoIds: string[],
  signal?: AbortSignal,
) {
  return readInChunks(photoIds, async (ids) => {
    const page = await requestJson(
      feedbackReadPath(albumId, 'favorite', ids),
      guestFavoritePageSchema,
      signal ? { signal } : undefined,
    );
    return indexRequestedStates(ids, page.items);
  });
}

async function readOneRating(albumId: string, photoId: string) {
  const states = await readRatingStates(albumId, [photoId]);
  const state = states.get(photoId);
  if (!state) throw new Error('Guest rating state unavailable');
  return state;
}

async function readOneFavorite(albumId: string, photoId: string) {
  const states = await readFavoriteStates(albumId, [photoId]);
  const state = states.get(photoId);
  if (!state) throw new Error('Guest favorite state unavailable');
  return state;
}

type LoadedFeedback = {
  feedbackScope?: string;
  guestId: string | null;
  status: 'ready';
  enabled: boolean;
  canRate: boolean;
  canFavorite: boolean;
  ratingStatus: SnapshotStatus;
  favoriteStatus: SnapshotStatus;
  ratings: ReadonlyMap<string, GuestRatingState>;
  favorites: ReadonlyMap<string, GuestFavoriteState>;
};

function unavailableFeedback(guestId: string | null): LoadedFeedback {
  return {
    status: 'ready',
    guestId,
    enabled: false,
    canRate: false,
    canFavorite: false,
    ratingStatus: 'ready',
    favoriteStatus: 'ready',
    ratings: new Map(),
    favorites: new Map(),
  };
}

// Session-scoped only: an album/version replacement discards both pending and
// completed reads. Appended gallery pages share the exact per-photo promises.
type ReadSet<T> = Map<string, Promise<Map<string, T>>>;
type FeedbackReads = {
  controller: AbortController;
  access?: Promise<z.infer<typeof guestAlbumAccessSchema> | null>;
  accessSerial: number;
  batchLimit: number;
  scopeController?: AbortController;
  scope?: string;
  capabilities?: Promise<z.infer<typeof guestFeedbackCapabilitiesSchema>>;
  ratings: ReadSet<GuestRatingState>;
  favorites: ReadSet<GuestFavoriteState>;
};

function createFeedbackReads(): FeedbackReads {
  return {
    controller: new AbortController(),
    accessSerial: 0,
    batchLimit: guestFeedbackBatchLimit,
    ratings: new Map(),
    favorites: new Map(),
  };
}

function isDenied(error: unknown) {
  return (
    error instanceof FeedbackApiFailure && [401, 403].includes(error.statusCode)
  );
}

async function loadFeedback(
  albumId: string,
  photoIds: string[],
  reads: FeedbackReads,
  publish: (loaded: LoadedFeedback) => void,
): Promise<LoadedFeedback> {
  const { signal } = reads.controller;
  if (!photoIds.length) return unavailableFeedback(null);
  // A transient access outage must not create one retry loop per gallery page.
  const accessRead = (reads.access ??= readGuestWithRecovery(
    () =>
      requestJson(
        '/api/guest/albums/' + encodeURIComponent(albumId) + '/access',
        z.object({ access: guestAlbumAccessSchema }).strict(),
        { signal },
      ),
    signal,
  )
    .then((result) => result.access)
    .catch((error: unknown) => {
      if (isDenied(error)) return null;
      throw error;
    }));
  let access;
  try {
    access = await accessRead;
  } finally {
    if (reads.access === accessRead) delete reads.access;
  }
  signal.throwIfAborted();
  if (access && access.albumId !== albumId)
    throw new Error('Guest album access scope mismatch');
  const canRate = Boolean(
    access?.permissions.can_view && access.permissions.can_rate,
  );
  const canFavorite = Boolean(
    access?.permissions.can_view && access.permissions.can_favorite,
  );
  const scope = JSON.stringify([
    albumId,
    access?.inviteId,
    access?.guestId,
    canRate,
    canFavorite,
  ]);
  if (reads.scope !== scope) {
    reads.scopeController?.abort();
    reads.scopeController = new AbortController();
    reads.scope = scope;
    reads.accessSerial++;
    delete reads.capabilities;
    reads.ratings = new Map();
    reads.favorites = new Map();
  }
  if (!access || (!canRate && !canFavorite))
    return unavailableFeedback(access?.guestId ?? null);
  const serial = reads.accessSerial;
  const scopeSignal = AbortSignal.any([signal, reads.scopeController!.signal]);
  const current = () => !signal.aborted && reads.accessSerial === serial;
  const capabilitiesRead = (reads.capabilities ??= readGuestWithRecovery(
    () =>
      requestJson(
        '/api/guest/feedback/capabilities',
        guestFeedbackCapabilitiesSchema,
        { signal: scopeSignal },
      ),
    scopeSignal,
  ));
  let caps;
  try {
    caps = await capabilitiesRead;
  } catch (error) {
    if (isDenied(error) || !current())
      return unavailableFeedback(access.guestId);
    throw error;
  } finally {
    if (reads.capabilities === capabilitiesRead) delete reads.capabilities;
  }
  if (!current() || !caps.enabled) return unavailableFeedback(access.guestId);
  const ratings = new Map<string, GuestRatingState>();
  const favorites = new Map<string, GuestFavoriteState>();
  const loaded: LoadedFeedback = {
    status: 'ready',
    guestId: access.guestId,
    feedbackScope: scope,
    enabled: true,
    canRate,
    canFavorite,
    ratingStatus: canRate ? 'loading' : 'ready',
    favoriteStatus: canFavorite ? 'loading' : 'ready',
    ratings,
    favorites,
  };
  const notify = () => {
    if (current()) publish(loaded);
  };
  async function collect<T>(
    cache: ReadSet<T>,
    sink: Map<string, T>,
    key: 'ratingStatus' | 'favoriteStatus',
    read: (
      album: string,
      ids: string[],
      signal?: AbortSignal,
    ) => Promise<Map<string, T>>,
  ) {
    let next = 0;
    let failed = false;
    // At most two batches per kind. One unavailable page does not hide a known
    // favorite or block every other photo; overlapping appends reuse promises.
    async function lane() {
      while (next < photoIds.length && current()) {
        // Do not hold the first screen hostage to a larger continuation batch.
        const size = next === 0 ? 24 : reads.batchLimit;
        const start = next;
        next += size;
        const ids = photoIds.slice(start, next);
        const missing = ids.filter((id) => !cache.has(id));
        if (missing.length) {
          async function getBatch(batch: string[]) {
            return readGuestWithRecovery(
              () => read(albumId, batch, scopeSignal),
              scopeSignal,
            );
          }
          const pending = (async () => {
            try {
              return await getBatch(missing);
            } catch (error) {
              if (!(
                missing.length > 24 &&
                error instanceof FeedbackApiFailure &&
                error.statusCode === 400 &&
                error.apiCode === 'INVALID_INPUT'
              ))
                throw error;
              // A rolling deploy can briefly leave a new client on a 24-ID Worker.
              // Only retry schema rejection, not permission/transport errors.
              reads.batchLimit = 24;
              const compatible = new Map<string, T>();
              for (let start = 0; start < missing.length; start += 24)
                for (const [id, value] of await getBatch(
                  missing.slice(start, start + 24),
                ))
                  compatible.set(id, value);
              return compatible;
            }
          })();
          for (const id of missing) cache.set(id, pending);
        }
        try {
          for (const chunk of await Promise.all(
            new Set(ids.map((id) => cache.get(id)!)),
          )) {
            for (const [id, value] of chunk) sink.set(id, value);
          }
          notify();
        } catch (error) {
          signal.throwIfAborted();
          if (!current()) return;
          if (isDenied(error)) {
            if (current()) {
              reads.accessSerial++;
              reads.scopeController?.abort();
              delete reads.scope;
              publish(unavailableFeedback(null));
            }
            return;
          }
          failed = true;
        }
      }
    }
    await Promise.all([lane(), lane()]);
    loaded[key] = failed ? 'error' : 'ready';
    notify();
  }
  await Promise.all([
    canRate &&
      collect(reads.ratings, ratings, 'ratingStatus', readRatingStates),
    canFavorite &&
      collect(reads.favorites, favorites, 'favoriteStatus', readFavoriteStates),
  ]);
  return current() ? loaded : unavailableFeedback(null);
}

type HydrationRequest = {
  promise: Promise<LoadedFeedback>;
  reconciliationSequence: number;
  reads: FeedbackReads;
  notify?: (loaded: LoadedFeedback) => void;
};

type ReconciledFeedbackState =
  | {
      kind: 'rating';
      feedbackScope: string;
      albumId: string;
      photoId: string;
      versionId: string;
      sequence: number;
      value: GuestRatingState;
    }
  | {
      kind: 'favorite';
      feedbackScope: string;
      albumId: string;
      photoId: string;
      versionId: string;
      sequence: number;
      value: GuestFavoriteState;
    };

type FeedbackContextValue = {
  snapshot: FeedbackSnapshot;
  operations: ReadonlyMap<string, OperationState>;
  setRating: (photo: GalleryPhoto, stars: number | null) => void;
  setFavorite: (photo: GalleryPhoto, favored: boolean) => void;
  retryMutation: (photo: GalleryPhoto, kind: FeedbackKind) => void;
  refreshState: (photo: GalleryPhoto, kind: FeedbackKind) => void;
};

const GuestFeedbackContext = createContext<FeedbackContextValue | null>(null);

export function GuestFeedbackProvider({
  albumId,
  photos,
  children,
}: {
  albumId: string;
  photos: GalleryPhoto[];
  children: ReactNode;
}) {
  const generationKey = JSON.stringify([
    albumId,
    photos.map((photo) => [photo.id, photo.versionId]),
  ]);
  const [snapshot, setSnapshot] = useState<FeedbackSnapshot>(() =>
    emptySnapshot(generationKey, 0, 'loading'),
  );
  const [operations, setOperations] = useState<
    ReadonlyMap<string, OperationState>
  >(() => new Map());
  const hydrationRequestsRef = useRef(new Map<string, HydrationRequest>());
  const lastHydrationRef = useRef<{
    key: string;
    request: HydrationRequest;
  } | null>(null);
  const reconciliationSequenceRef = useRef(0);
  const reconciledStatesRef = useRef(
    new Map<string, ReconciledFeedbackState>(),
  );
  const generationSequenceRef = useRef(0);
  const activeGenerationRef = useRef(0);
  const activeKeyRef = useRef<string | null>(null);
  const operationsRef = useRef(new Map<string, OperationState>());
  const inFlightRef = useRef(new Set<string>());
  const guardedOperationsRef = useRef(new Set<string>());

  useEffect(() => {
    const generation = generationSequenceRef.current + 1;
    generationSequenceRef.current = generation;
    activeGenerationRef.current = generation;
    activeKeyRef.current = generationKey;

    let hydrationRequest = hydrationRequestsRef.current.get(generationKey);
    if (!hydrationRequest) {
      const last = lastHydrationRef.current;
      const [currentAlbum, currentPhotos] = JSON.parse(generationKey) as [
        string,
        [string, string][],
      ];
      const [priorAlbum, priorPhotos] = last
        ? (JSON.parse(last.key) as [string, [string, string][]])
        : ['', []];
      const append =
        last &&
        priorAlbum === currentAlbum &&
        priorPhotos.length < currentPhotos.length &&
        priorPhotos.every(
          ([id, version], index) =>
            id === currentPhotos[index]?.[0] &&
            version === currentPhotos[index]?.[1],
        );
      if (!append) last?.request.reads.controller.abort();
      const reads = append ? last.request.reads : createFeedbackReads();
      const request: HydrationRequest = {
        promise: loadFeedback(
          albumId,
          pagePhotoIdsFromKey(generationKey),
          reads,
          (loaded) => request.notify?.(loaded),
        ),
        reads,
        reconciliationSequence: append
          ? last.request.reconciliationSequence
          : reconciliationSequenceRef.current,
      };
      hydrationRequest = request;
      lastHydrationRef.current = {
        key: generationKey,
        request: hydrationRequest,
      };
      hydrationRequestsRef.current.set(generationKey, hydrationRequest);
      const requestForCleanup = hydrationRequest;
      void requestForCleanup.promise.then(
        () => {
          if (
            hydrationRequestsRef.current.get(generationKey) ===
            requestForCleanup
          ) {
            hydrationRequestsRef.current.delete(generationKey);
          }
        },
        () => {
          if (
            hydrationRequestsRef.current.get(generationKey) ===
            requestForCleanup
          ) {
            hydrationRequestsRef.current.delete(generationKey);
          }
        },
      );
    }

    const onLoaded = (loaded: LoadedFeedback) => {
      if (
        activeGenerationRef.current !== generation ||
        activeKeyRef.current !== generationKey
      ) {
        return;
      }
      const identity = JSON.parse(generationKey) as [
        string,
        Array<[string, string]>,
      ];
      const ratings = new Map(loaded.ratings);
      const favorites = new Map(loaded.favorites);
      const ratingStatus = loaded.ratingStatus;
      const favoriteStatus = loaded.favoriteStatus;
      for (const [photoId, versionId] of identity[1]) {
        const latestRating = reconciledStatesRef.current.get(
          operationKey(photoId, 'rating'),
        );
        if (
          loaded.canRate &&
          latestRating?.kind === 'rating' &&
          latestRating.feedbackScope === loaded.feedbackScope &&
          latestRating.albumId === identity[0] &&
          latestRating.versionId === versionId &&
          latestRating.sequence > hydrationRequest.reconciliationSequence
        ) {
          ratings.set(photoId, latestRating.value);
        }

        const latestFavorite = reconciledStatesRef.current.get(
          operationKey(photoId, 'favorite'),
        );
        if (
          loaded.canFavorite &&
          latestFavorite?.kind === 'favorite' &&
          latestFavorite.feedbackScope === loaded.feedbackScope &&
          latestFavorite.albumId === identity[0] &&
          latestFavorite.versionId === versionId &&
          latestFavorite.sequence > hydrationRequest.reconciliationSequence
        ) {
          favorites.set(photoId, latestFavorite.value);
        }
      }
      setSnapshot({
        ...loaded,
        key: generationKey,
        generation,
        ratingStatus,
        favoriteStatus,
        ratings,
        favorites,
      });
    };
    hydrationRequest.notify = onLoaded;
    void hydrationRequest.promise.then(onLoaded, () => {
      if (
        activeGenerationRef.current !== generation ||
        activeKeyRef.current !== generationKey
      ) {
        return;
      }
      setSnapshot(emptySnapshot(generationKey, generation, 'error'));
    });

    return () => {
      if (
        activeGenerationRef.current === generation &&
        activeKeyRef.current === generationKey
      ) {
        activeGenerationRef.current = 0;
        activeKeyRef.current = null;
        // StrictMode effect replay and append happen synchronously before this.
        queueMicrotask(() => {
          if (activeKeyRef.current === null)
            lastHydrationRef.current?.request.reads.controller.abort();
        });
      }
    };
  }, [albumId, generationKey]);

  useEffect(() => {
    const guardBeforeUnload = (event: BeforeUnloadEvent) => {
      if (guardedOperationsRef.current.size === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guardBeforeUnload);
    return () => window.removeEventListener('beforeunload', guardBeforeUnload);
  }, []);

  function updateOperation(key: string, operation: OperationState | null) {
    const next = new Map(operationsRef.current);
    if (operation) next.set(key, operation);
    else next.delete(key);
    operationsRef.current = next;
    setOperations(next);

    if (operationIsGuarded(operation ?? undefined)) {
      guardedOperationsRef.current.add(key);
    } else {
      guardedOperationsRef.current.delete(key);
    }
  }

  function applyRating(
    key: string,
    generation: number,
    photoId: string,
    value: GuestRatingState,
  ) {
    setSnapshot((current) => {
      if (
        current.status !== 'ready' ||
        current.key !== key ||
        current.generation !== generation
      ) {
        return current;
      }
      const ratings = new Map(current.ratings);
      ratings.set(photoId, value);
      return { ...current, ratings };
    });
  }

  function applyFavorite(
    key: string,
    generation: number,
    photoId: string,
    value: GuestFavoriteState,
  ) {
    setSnapshot((current) => {
      if (
        current.status !== 'ready' ||
        current.key !== key ||
        current.generation !== generation
      ) {
        return current;
      }
      const favorites = new Map(current.favorites);
      favorites.set(photoId, value);
      return { ...current, favorites };
    });
  }

  function currentGenerationForPhoto(
    targetAlbumId: string,
    photoId: string,
    versionId: string,
  ) {
    const key = activeKeyRef.current;
    const generation = activeGenerationRef.current;
    if (!key || generation === 0) return null;
    const identity = JSON.parse(key) as [string, Array<[string, string]>];
    if (
      identity[0] !== targetAlbumId ||
      !identity[1].some(
        ([currentPhotoId, currentVersionId]) =>
          currentPhotoId === photoId && currentVersionId === versionId,
      )
    ) {
      return null;
    }
    return { key, generation };
  }

  function reconcileRatingRead(
    targetAlbumId: string,
    photoId: string,
    versionId: string,
    value: GuestRatingState,
  ) {
    const feedbackScope = snapshot.feedbackScope;
    if (
      !feedbackScope ||
      lastHydrationRef.current?.request.reads.scope !== feedbackScope
    )
      return false;
    const sequence = reconciliationSequenceRef.current + 1;
    reconciliationSequenceRef.current = sequence;
    reconciledStatesRef.current.set(operationKey(photoId, 'rating'), {
      kind: 'rating',
      feedbackScope,
      albumId: targetAlbumId,
      photoId,
      versionId,
      sequence,
      value,
    });
    const target = currentGenerationForPhoto(targetAlbumId, photoId, versionId);
    if (!target) return false;
    applyRating(target.key, target.generation, photoId, value);
    return true;
  }

  function reconcileFavoriteRead(
    targetAlbumId: string,
    photoId: string,
    versionId: string,
    value: GuestFavoriteState,
  ) {
    const feedbackScope = snapshot.feedbackScope;
    if (
      !feedbackScope ||
      lastHydrationRef.current?.request.reads.scope !== feedbackScope
    )
      return false;
    const sequence = reconciliationSequenceRef.current + 1;
    reconciliationSequenceRef.current = sequence;
    reconciledStatesRef.current.set(operationKey(photoId, 'favorite'), {
      kind: 'favorite',
      feedbackScope,
      albumId: targetAlbumId,
      photoId,
      versionId,
      sequence,
      value,
    });
    const target = currentGenerationForPhoto(targetAlbumId, photoId, versionId);
    if (!target) return false;
    applyFavorite(target.key, target.generation, photoId, value);
    return true;
  }

  async function refreshOne(photo: GalleryPhoto, kind: FeedbackKind) {
    const keyForOperation = operationKey(photo.id, kind);
    const existing = operationsRef.current.get(keyForOperation);
    if (
      inFlightRef.current.has(keyForOperation) ||
      (existing &&
        (existing.phase === 'pending' ||
          existing.phase === 'uncertain' ||
          existing.phase === 'syncing' ||
          existing.phase === 'refreshing'))
    ) {
      return;
    }

    inFlightRef.current.add(keyForOperation);
    updateOperation(keyForOperation, { phase: 'refreshing', kind });
    try {
      const reconciled =
        kind === 'rating'
          ? reconcileRatingRead(
              albumId,
              photo.id,
              photo.versionId,
              await readOneRating(albumId, photo.id),
            )
          : reconcileFavoriteRead(
              albumId,
              photo.id,
              photo.versionId,
              await readOneFavorite(albumId, photo.id),
            );
      updateOperation(
        keyForOperation,
        reconciled ? null : { phase: 'refresh-error', kind },
      );
    } catch {
      updateOperation(keyForOperation, { phase: 'refresh-error', kind });
    } finally {
      inFlightRef.current.delete(keyForOperation);
    }
  }

  async function executeMutation(command: FeedbackCommand) {
    const keyForOperation = operationKey(command.photoId, command.kind);
    if (inFlightRef.current.has(keyForOperation)) return;
    const existing = operationsRef.current.get(keyForOperation);
    const retryingUncertain = existing?.phase === 'uncertain';
    if (
      existing &&
      existing.phase !== 'uncertain' &&
      existing.phase !== 'denied' &&
      existing.phase !== 'sync-error' &&
      existing.phase !== 'refresh-error'
    ) {
      return;
    }

    inFlightRef.current.add(keyForOperation);
    updateOperation(keyForOperation, { phase: 'pending', command });

    try {
      if (command.kind === 'rating') {
        const result = await requestJson(command.url, guestRatingResultSchema, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: command.bodyJson,
        });
        if (result.photoId !== command.photoId) {
          throw new Error('Guest rating result scope mismatch');
        }
      } else {
        const result = await requestJson(
          command.url,
          guestFavoriteResultSchema,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: command.bodyJson,
          },
        );
        if (result.photoId !== command.photoId) {
          throw new Error('Guest favorite result scope mismatch');
        }
      }
    } catch (error) {
      if (
        !retryingUncertain &&
        error instanceof FeedbackApiFailure &&
        error.statusCode >= 400 &&
        error.statusCode < 500
      ) {
        updateOperation(keyForOperation, {
          phase: 'denied',
          kind: command.kind,
        });
      } else {
        updateOperation(keyForOperation, {
          phase: 'uncertain',
          command,
        });
      }
      inFlightRef.current.delete(keyForOperation);
      return;
    }

    updateOperation(keyForOperation, { phase: 'syncing', command });
    try {
      const reconciled =
        command.kind === 'rating'
          ? reconcileRatingRead(
              command.albumId,
              command.photoId,
              command.versionId,
              await readOneRating(command.albumId, command.photoId),
            )
          : reconcileFavoriteRead(
              command.albumId,
              command.photoId,
              command.versionId,
              await readOneFavorite(command.albumId, command.photoId),
            );
      updateOperation(
        keyForOperation,
        reconciled ? null : { phase: 'sync-error', kind: command.kind },
      );
    } catch {
      updateOperation(keyForOperation, {
        phase: 'sync-error',
        kind: command.kind,
      });
    } finally {
      inFlightRef.current.delete(keyForOperation);
    }
  }

  function setRating(photo: GalleryPhoto, stars: number | null) {
    if (
      snapshot.status !== 'ready' ||
      snapshot.key !== generationKey ||
      !snapshot.canRate ||
      !snapshot.ratings.has(photo.id)
    ) {
      return;
    }
    const photoState = snapshot.ratings.get(photo.id);
    const keyForOperation = operationKey(photo.id, 'rating');
    const existing = operationsRef.current.get(keyForOperation);
    if (
      inFlightRef.current.has(keyForOperation) ||
      (existing && existing.phase !== 'denied')
    ) {
      return;
    }
    if (photoState?.stars === stars) return;

    const body = guestRatingRequestSchema.parse({
      requestId: globalThis.crypto.randomUUID(),
      versionId: photo.versionId,
      stars,
    });
    const command: RatingCommand = {
      kind: 'rating',
      albumId,
      photoId: photo.id,
      versionId: photo.versionId,
      url:
        '/api/guest/albums/' +
        encodeURIComponent(albumId) +
        '/photos/' +
        encodeURIComponent(photo.id) +
        '/rating',
      body,
      bodyJson: JSON.stringify(body),
    };
    void executeMutation(command);
  }

  function setFavorite(photo: GalleryPhoto, favored: boolean) {
    if (
      snapshot.status !== 'ready' ||
      snapshot.key !== generationKey ||
      !snapshot.canFavorite ||
      !snapshot.favorites.has(photo.id)
    ) {
      return;
    }
    const photoState = snapshot.favorites.get(photo.id);
    const keyForOperation = operationKey(photo.id, 'favorite');
    const existing = operationsRef.current.get(keyForOperation);
    if (
      inFlightRef.current.has(keyForOperation) ||
      (existing && existing.phase !== 'denied')
    ) {
      return;
    }
    if (photoState?.favored === favored) return;

    const body = guestFavoriteRequestSchema.parse({
      requestId: globalThis.crypto.randomUUID(),
      versionId: photo.versionId,
      favored,
    });
    const command: FavoriteCommand = {
      kind: 'favorite',
      albumId,
      photoId: photo.id,
      versionId: photo.versionId,
      url:
        '/api/guest/albums/' +
        encodeURIComponent(albumId) +
        '/photos/' +
        encodeURIComponent(photo.id) +
        '/favorite',
      body,
      bodyJson: JSON.stringify(body),
    };
    void executeMutation(command);
  }

  function retryMutation(photo: GalleryPhoto, kind: FeedbackKind) {
    const existing = operationsRef.current.get(operationKey(photo.id, kind));
    if (!existing || existing.phase !== 'uncertain') return;
    void executeMutation(existing.command);
  }

  function refreshState(photo: GalleryPhoto, kind: FeedbackKind) {
    if (
      snapshot.status !== 'ready' ||
      snapshot.key !== generationKey ||
      (kind === 'rating' && !snapshot.canRate) ||
      (kind === 'favorite' && !snapshot.canFavorite)
    ) {
      return;
    }
    void refreshOne(photo, kind);
  }

  const activeSnapshot =
    snapshot.key === generationKey
      ? snapshot
      : emptySnapshot(generationKey, 0, 'loading');
  const contextValue: FeedbackContextValue = {
    snapshot: activeSnapshot,
    operations,
    setRating,
    setFavorite,
    retryMutation,
    refreshState,
  };

  return (
    <GuestFeedbackContext.Provider value={contextValue}>
      {children}
    </GuestFeedbackContext.Provider>
  );
}

function operationMessage(operation: OperationState | undefined) {
  if (!operation) return null;
  if (operation.phase === 'pending') return '正在儲存…';
  if (operation.phase === 'uncertain') {
    return '儲存結果尚未確認，請重試相同操作。';
  }
  if (operation.phase === 'syncing') return '正在確認最新狀態…';
  if (operation.phase === 'refreshing') return '正在重新載入狀態…';
  if (operation.phase === 'sync-error') {
    return '無法同步目前狀態，請重新載入。';
  }
  if (operation.phase === 'refresh-error') {
    return '目前狀態無法載入，請再試一次。';
  }
  return '無法儲存這項回饋，請稍後再試。';
}

function operationBlocksControls(operation: OperationState | undefined) {
  return Boolean(operation && operation.phase !== 'denied');
}

function canRetryRead(operation: OperationState | undefined) {
  return Boolean(
    operation &&
    (operation.phase === 'sync-error' || operation.phase === 'refresh-error'),
  );
}

function RatingControls({
  photo,
  compact,
  value,
  readFailed,
  operation,
  context,
  groupId,
}: {
  photo: GalleryPhoto;
  compact: boolean;
  value: GuestRatingState | undefined;
  readFailed: boolean;
  operation: OperationState | undefined;
  context: FeedbackContextValue;
  groupId: string;
}) {
  if (!value || readFailed) {
    const refreshing = operation?.phase === 'refreshing';
    return (
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <span role="status" className="text-stone-600">
          {operationMessage(operation) ?? '評分暫時無法載入。'}
        </span>
        {operation?.phase !== 'uncertain' &&
          operation?.phase !== 'pending' &&
          operation?.phase !== 'syncing' && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => context.refreshState(photo, 'rating')}
              className="rounded border border-stone-300 px-1.5 py-1 text-stone-700 hover:bg-stone-100 disabled:opacity-50"
            >
              重新載入評分
            </button>
          )}
        {operation?.phase === 'uncertain' && (
          <button
            type="button"
            onClick={() => context.retryMutation(photo, 'rating')}
            className="rounded border border-amber-500 px-1.5 py-1 text-amber-900 hover:bg-amber-50"
          >
            重試相同評分操作
          </button>
        )}
      </div>
    );
  }

  const locked = operationBlocksControls(operation);
  const sizeClass = compact ? 'h-7 w-7' : 'h-8 w-8';
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <fieldset
        disabled={!compact && locked}
        aria-disabled={locked}
        className="min-w-0 border-0 p-0"
        aria-label="照片評分"
      >
        <legend className="sr-only">照片評分</legend>
        <div role="radiogroup" aria-label="評分" className="flex items-center">
          {[1, 2, 3, 4, 5].map((stars) => (
            <label
              key={stars}
              className={
                'relative inline-flex cursor-pointer items-center justify-center rounded focus-within:outline-none ' +
                sizeClass
              }
            >
              <input
                type="radio"
                name={groupId}
                value={stars}
                aria-label={stars + ' 星'}
                aria-disabled={locked}
                checked={value.stars === stars}
                onKeyDown={(event) => {
                  if (locked && event.key.startsWith('Arrow')) {
                    event.preventDefault();
                    return;
                  }
                  if (compact && (event.key === ' ' || event.key === 'Enter')) {
                    if (locked || value.stars === stars) {
                      event.preventDefault();
                      if (!locked) context.setRating(photo, null);
                    }
                  }
                }}
                onClick={(event) => {
                  if (locked) {
                    event.preventDefault();
                    return;
                  }
                  if (compact && value.stars === stars)
                    context.setRating(photo, null);
                }}
                onChange={() => {
                  if (!locked) context.setRating(photo, stars);
                }}
                className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
              />
              <span
                aria-hidden="true"
                className={
                  'pointer-events-none grid h-full w-full place-items-center rounded text-lg leading-none peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-amber-700 ' +
                  (value.stars !== null && value.stars >= stars
                    ? 'text-amber-500'
                    : 'text-stone-300')
                }
              >
                <StudioIcon
                  name="star"
                  width={20}
                  height={20}
                  fill={
                    value.stars !== null && value.stars >= stars
                      ? 'currentColor'
                      : 'none'
                  }
                />
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {!compact && (
        <button
          type="button"
          disabled={locked || value.stars === null}
          onClick={() => context.setRating(photo, null)}
          aria-label="清除評分"
          className="rounded border border-stone-300 px-1.5 py-1 text-xs text-stone-700 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          清除
        </button>
      )}
      {operation?.phase === 'uncertain' && (
        <button
          type="button"
          onClick={() => context.retryMutation(photo, 'rating')}
          className="rounded border border-amber-500 px-1.5 py-1 text-xs text-amber-900 hover:bg-amber-50"
        >
          重試相同評分操作
        </button>
      )}
      {canRetryRead(operation) && (
        <button
          type="button"
          onClick={() => context.refreshState(photo, 'rating')}
          className="rounded border border-stone-300 px-1.5 py-1 text-xs text-stone-700 hover:bg-stone-100"
        >
          重新載入評分
        </button>
      )}
      {operation && (
        <span role="status" className="basis-full text-xs text-stone-600">
          {operationMessage(operation)}
        </span>
      )}
    </div>
  );
}

function FavoriteControls({
  photo,
  compact,
  value,
  readFailed,
  operation,
  context,
}: {
  photo: GalleryPhoto;
  compact: boolean;
  value: GuestFavoriteState | undefined;
  readFailed: boolean;
  operation: OperationState | undefined;
  context: FeedbackContextValue;
}) {
  if (!value || readFailed) {
    const refreshing = operation?.phase === 'refreshing';
    return (
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <span role="status" className="text-stone-600">
          {operationMessage(operation) ?? '收藏狀態暫時無法載入。'}
        </span>
        {operation?.phase !== 'uncertain' &&
          operation?.phase !== 'pending' &&
          operation?.phase !== 'syncing' && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => context.refreshState(photo, 'favorite')}
              className="rounded border border-stone-300 px-1.5 py-1 text-stone-700 hover:bg-stone-100 disabled:opacity-50"
            >
              重新載入收藏
            </button>
          )}
        {operation?.phase === 'uncertain' && (
          <button
            type="button"
            onClick={() => context.retryMutation(photo, 'favorite')}
            className="rounded border border-amber-500 px-1.5 py-1 text-amber-900 hover:bg-amber-50"
          >
            重試相同收藏操作
          </button>
        )}
      </div>
    );
  }

  const locked = operationBlocksControls(operation);
  const label = value.favored ? '移除收藏' : '加入收藏';
  return (
    <div className="flex flex-wrap items-center gap-1">
      <button
        type="button"
        aria-pressed={value.favored}
        aria-label={label}
        title={compact ? label : undefined}
        disabled={locked}
        onClick={() => context.setFavorite(photo, !value.favored)}
        className={
          (compact ? 'kino-guest-favorite-compact ' : '') +
          'inline-flex items-center justify-center gap-1 rounded border px-2 py-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 disabled:cursor-not-allowed disabled:opacity-50 ' +
          (value.favored
            ? 'border-rose-300 bg-rose-50 text-rose-800'
            : 'border-stone-300 text-stone-700 hover:bg-stone-100') +
          (compact ? ' min-h-7' : ' min-h-8')
        }
      >
        <StudioIcon
          name="heart"
          width={20}
          height={20}
          fill={value.favored ? 'currentColor' : 'none'}
        />
        {!compact && <span>{label}</span>}
      </button>
      {operation?.phase === 'uncertain' && (
        <button
          type="button"
          onClick={() => context.retryMutation(photo, 'favorite')}
          className="rounded border border-amber-500 px-1.5 py-1 text-xs text-amber-900 hover:bg-amber-50"
        >
          重試相同收藏操作
        </button>
      )}
      {canRetryRead(operation) && (
        <button
          type="button"
          onClick={() => context.refreshState(photo, 'favorite')}
          className="rounded border border-stone-300 px-1.5 py-1 text-xs text-stone-700 hover:bg-stone-100"
        >
          重新載入收藏
        </button>
      )}
      {operation && (
        <span role="status" className="basis-full text-xs text-stone-600">
          {operationMessage(operation)}
        </span>
      )}
    </div>
  );
}

export function GuestFeedbackControls({
  photo,
  compact = false,
  favoriteOnly = false,
}: {
  photo: GalleryPhoto;
  compact?: boolean;
  favoriteOnly?: boolean;
}) {
  const context = useContext(GuestFeedbackContext);
  const radioName = useId();
  if (!context) return null;

  const snapshot = context.snapshot;
  if (snapshot.status !== 'ready') return null;
  if (
    !snapshot.enabled ||
    ((!snapshot.canRate || favoriteOnly) && !snapshot.canFavorite)
  ) {
    return null;
  }

  const ratingOperation = context.operations.get(
    operationKey(photo.id, 'rating'),
  );
  const favoriteOperation = context.operations.get(
    operationKey(photo.id, 'favorite'),
  );
  const showRating =
    !favoriteOnly &&
    snapshot.canRate &&
    (snapshot.ratings.has(photo.id) || Boolean(ratingOperation));
  const showFavorite =
    snapshot.canFavorite &&
    (snapshot.favorites.has(photo.id) || Boolean(favoriteOperation));
  if (!showRating && !showFavorite) return null;

  return (
    <div
      role="group"
      aria-label="訪客回饋"
      aria-busy={
        ratingOperation?.phase === 'pending' ||
        ratingOperation?.phase === 'syncing' ||
        ratingOperation?.phase === 'refreshing' ||
        favoriteOperation?.phase === 'pending' ||
        favoriteOperation?.phase === 'syncing' ||
        favoriteOperation?.phase === 'refreshing'
      }
      className={
        'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ' +
        (compact ? 'text-xs' : 'text-sm')
      }
    >
      {showRating && (
        <RatingControls
          photo={photo}
          compact={compact}
          value={snapshot.ratings.get(photo.id)}
          readFailed={!snapshot.ratings.has(photo.id)}
          operation={ratingOperation}
          context={context}
          groupId={radioName}
        />
      )}
      {showFavorite && (
        <FavoriteControls
          photo={photo}
          compact={compact}
          value={snapshot.favorites.get(photo.id)}
          readFailed={!snapshot.favorites.has(photo.id)}
          operation={favoriteOperation}
          context={context}
        />
      )}
    </div>
  );
}

// A failed album-level read is surfaced once, not in every tile. It remains
// distinguishable from confirmed empty feedback and from unavailable rights.
export function GuestFeedbackReadStatus() {
  const snapshot = useContext(GuestFeedbackContext)?.snapshot;
  if (
    !snapshot ||
    ![snapshot.status, snapshot.ratingStatus, snapshot.favoriteStatus].includes(
      'error',
    )
  )
    return null;
  return (
    <span role="status" className="text-xs text-stone-600">
      部分回饋尚未同步。
    </span>
  );
}

export function GuestFavoriteBadge({ photo }: { photo: GalleryPhoto }) {
  const context = useContext(GuestFeedbackContext);
  if (!context) return null;

  const { snapshot } = context;
  const favorite = snapshot.favorites.get(photo.id);
  if (
    snapshot.status !== 'ready' ||
    !snapshot.enabled ||
    !snapshot.canFavorite ||
    !favorite?.favored ||
    favorite.versionId !== photo.versionId
  ) {
    return null;
  }

  return (
    <span className="guest-photo-favorite-badge" role="img" aria-label="已收藏">
      <StudioIcon name="heart" width={18} height={18} fill="currentColor" />
    </span>
  );
}

/** Photos the Guest has favorited, or null while favorites are unavailable. */
export function GuestFavoriteIds({
  children,
}: {
  children: (ids: ReadonlySet<string> | null) => ReactNode;
}) {
  const snapshot = useContext(GuestFeedbackContext)?.snapshot;
  if (
    snapshot?.status !== 'ready' ||
    !snapshot.enabled ||
    !snapshot.canFavorite ||
    snapshot.favoriteStatus !== 'ready'
  )
    return children(null);
  return children(
    new Set(
      [...snapshot.favorites]
        .filter(([, state]) => state.favored)
        .map(([photoId]) => photoId),
    ),
  );
}

export function GuestRatingBadge({ photo }: { photo: GalleryPhoto }) {
  const snapshot = useContext(GuestFeedbackContext)?.snapshot;
  if (snapshot?.status !== 'ready' || !snapshot.canRate) return null;
  const rating = snapshot.ratings.get(photo.id);
  if (!rating?.stars || rating.versionId !== photo.versionId) return null;
  return (
    <span role="img" aria-label={`我的評等 ${rating.stars} 星`}>
      {'★'.repeat(rating.stars)}
    </span>
  );
}
