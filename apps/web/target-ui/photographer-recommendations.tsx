import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { createPortal } from 'react-dom';
import { StudioIcon } from './studio-icons';
import {
  photographerRecommendationsPageSchema,
  photographerPhotoRecommendationSchema,
  photographerRecommendationPolicyResultSchema,
  setPhotographerPhotoMetadataResultSchema,
  type PhotographerLabelColor,
  type SetPhotographerPhotoMetadata,
} from '../../../packages/contracts/src/photographer-recommendations';
import './photographer-recommendations.css';

const colors: { value: PhotographerLabelColor; label: string }[] = [
  { value: 'red', label: '紅色' },
  { value: 'yellow', label: '黃色' },
  { value: 'green', label: '綠色' },
  { value: 'blue', label: '藍色' },
  { value: 'purple', label: '紫色' },
];
const identitySchema = z.object({
  actor: z.object({ id: z.uuid() }),
  sessionId: z.string().min(1),
  role: z.literal('owner'),
});
class RequestFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
async function readJson(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
  });
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z
      .object({ error: z.object({ code: z.string() }) })
      .safeParse(json);
    throw new RequestFailure(
      response.status,
      error.success ? error.data.error.code : 'SERVICE_UNAVAILABLE',
    );
  }
  return json;
}
type Intent = {
  method: 'PUT' | 'POST';
  url: string;
  body: string;
  actor: string;
  session: string;
};

function usePhotographerResource<T>(
  url: string,
  schema: z.ZodType<T>,
  onPendingChange?: (pending: boolean) => void,
  onSaved?: (value: T) => void,
) {
  const [state, setState] = useState<T | null>(null);
  const [preview, setPreview] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [revision, setRevision] = useState(0);
  const identity = useRef<z.infer<typeof identitySchema> | null>(null);
  const intent = useRef<Intent | null>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    const reload = (event: Event) => {
      // A photo response is already authoritative; the policy itself did not change.
      if (event instanceof CustomEvent && event.detail === 'photo') return;
      if (!intent.current) setRevision((value) => value + 1);
    };
    window.addEventListener('kino-pick:photographer-changed', reload);
    return () =>
      window.removeEventListener('kino-pick:photographer-changed', reload);
  }, []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const changePending = useCallback(
    (pending: boolean) => onPendingChange?.(pending),
    [onPendingChange],
  );
  useEffect(() => {
    const stop = (event: BeforeUnloadEvent) => {
      if (intent.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void (async () => {
      try {
        const capability = z
          .object({ enabled: z.boolean() })
          .strict()
          .parse(
            await readJson(
              '/api/v1/photographer-recommendations/capabilities',
              { signal },
            ),
          );
        if (signal.aborted) return;
        setEnabled(capability.enabled);
        if (!capability.enabled) return;
        const [who, value] = await Promise.all([
          readJson('/api/v1/me', { signal }),
          readJson(url, { signal }),
        ]);
        if (signal.aborted) return;
        identity.current = identitySchema.parse(who);
        setState(schema.parse(value));
        setError('');
      } catch (e) {
        if (signal.aborted) return;
        if (
          e instanceof RequestFailure &&
          (e.status === 401 || e.status === 403)
        ) {
          setState(null);
          identity.current = null;
        }
        setError(
          e instanceof RequestFailure
            ? `無法讀取攝影師推薦（${e.code}）`
            : '無法讀取攝影師推薦，請重新整理。',
        );
      }
    })();
    return () => controller.abort();
  }, [url, schema, revision]);
  const send = async (current: Intent, parse: (json: unknown) => T) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    changePending(true);
    try {
      const json = await readJson(current.url, {
        method: current.method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Kino-Expected-Actor': current.actor,
          'X-Kino-Expected-Session': current.session,
        },
        body: current.body,
      });
      const parsed = parse(json);
      if (!mounted.current) return;
      setUncertain(false);
      setState(parsed);
      onSaved?.(parsed);
      // Dispatch while this resource still owns the intent so it doesn't re-read itself.
      window.dispatchEvent(
        new CustomEvent('kino-pick:photographer-changed', {
          detail: current.url.startsWith('/api/v1/photos/')
            ? 'photo'
            : 'policy',
        }),
      );
      intent.current = null;
      changePending(false);
    } catch (e) {
      if (!mounted.current) return;
      if (
        e instanceof RequestFailure &&
        (e.status === 401 || e.status === 403)
      ) {
        setState(null);
        identity.current = null;
      }
      if (
        !uncertain &&
        e instanceof RequestFailure &&
        [400, 404, 409, 422].includes(e.status)
      ) {
        intent.current = null;
        setUncertain(false);
        changePending(false);
        setError(
          e.status === 409
            ? '資料已變更，請重新整理後再操作。'
            : `未套用此變更（${e.code}）`,
        );
      } else {
        setUncertain(true);
        setError('儲存結果尚未確認；請重試同一操作，暫停其他變更以避免重複。');
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) {
        setPreview(null);
        setBusy(false);
      }
    }
  };
  const mutate = (
    target: string,
    body: Record<string, unknown>,
    parse: (json: unknown) => T,
    method: 'PUT' | 'POST' = 'PUT',
    optimistic: T | null = null,
  ) => {
    if (intent.current || !identity.current || busy) return;
    const current: Intent = {
      url: target,
      method,
      body: JSON.stringify({ ...body, requestId: crypto.randomUUID() }),
      actor: identity.current.actor.id,
      session: identity.current.sessionId,
    };
    intent.current = current;
    setPreview(optimistic);
    void send(current, parse);
  };
  const retry = (parse: (json: unknown) => T) => {
    if (intent.current) void send(intent.current, parse);
  };
  return {
    state,
    preview,
    error,
    enabled,
    busy,
    uncertain,
    mutate,
    retry,
    refresh: () => {
      if (!intent.current) setRevision((x) => x + 1);
    },
  };
}

export function PhotographerRecommendationPolicy({
  albumId,
}: {
  albumId: string;
}) {
  const endpoint = `/api/v1/albums/${encodeURIComponent(albumId)}/photographer-recommendations`;
  const resource = usePhotographerResource(
    endpoint,
    photographerRecommendationsPageSchema,
  );
  const policy = resource.state?.policy;
  const parse = (json: unknown) => {
    const result = photographerRecommendationPolicyResultSchema.parse(json);
    if (result.policy.albumId !== albumId || !resource.state)
      throw new Error('POLICY_SCOPE_CHANGED');
    return { ...resource.state, policy: result.policy };
  };
  const update = (patch: Record<string, unknown>) => {
    if (!policy) return;
    resource.mutate(
      endpoint,
      {
        expectedRevision: policy.revision,
        visible: policy.visible,
        minRating: policy.minRating,
        allowedLabels: policy.allowedLabels,
        ...patch,
      },
      parse,
    );
  };
  if (resource.enabled === false) return null;
  return (
    <details
      className="studio-settings photographer-settings"
      data-testid="photographer-policy"
    >
      <summary>攝影師推薦設定</summary>
      {!policy && !resource.error && <p role="status">正在載入設定…</p>}
      {policy && (
        <fieldset disabled={resource.busy || resource.uncertain}>
          <label>
            <input
              type="checkbox"
              checked={policy.visible}
              onChange={(e) => update({ visible: e.target.checked })}
            />{' '}
            顯示攝影師推薦
          </label>
          <label>
            推薦星等門檻
            <select
              aria-label="推薦星等門檻"
              value={policy.minRating ?? ''}
              onChange={(e) =>
                update({
                  minRating:
                    e.target.value === '' ? null : Number(e.target.value),
                })
              }
            >
              <option value="">不使用星等條件</option>
              {[1, 2, 3, 4, 5].map((value) => (
                <option key={value} value={value}>
                  {value} 星以上
                </option>
              ))}
            </select>
          </label>
          <p>推薦色彩標籤</p>
          <div className="photographer-colors">
            {colors.map((color) => (
              <button
                type="button"
                key={color.value}
                aria-pressed={policy.allowedLabels.includes(color.value)}
                onClick={() =>
                  update({
                    allowedLabels: policy.allowedLabels.includes(color.value)
                      ? policy.allowedLabels.filter(
                          (value) => value !== color.value,
                        )
                      : [...policy.allowedLabels, color.value],
                  })
                }
              >
                <span className={'photographer-dot ' + color.value} />
                {color.label}
              </button>
            ))}
          </div>
          <p className="photographer-help">
            符合任一條件即可推薦。設定即時儲存，與客戶挑片、評分及收藏分開。
          </p>
        </fieldset>
      )}
      {resource.error && <p role="alert">{resource.error}</p>}
      {resource.busy && <p role="status">正在儲存…</p>}
      {resource.uncertain ? (
        <button
          type="button"
          disabled={resource.busy}
          onClick={() => resource.retry(parse)}
        >
          重試同一推薦設定
        </button>
      ) : (
        <button
          type="button"
          disabled={resource.busy}
          onClick={resource.refresh}
        >
          重新整理推薦設定
        </button>
      )}
    </details>
  );
}

type GalleryPatch =
  | { field: 'rating'; value: number | null }
  | { field: 'label'; value: PhotographerLabelColor | null };
export type PhotoMetadataPatch = Partial<
  Pick<SetPhotographerPhotoMetadata, 'rating' | 'label' | 'decision'>
>;
export type PhotoMetadata = z.infer<
  typeof photographerPhotoRecommendationSchema
>;

export function applyMetadataPatch(
  photo: PhotoMetadata,
  patch: PhotoMetadataPatch,
): PhotoMetadata {
  const rating = patch.rating;
  const label = patch.label;
  return {
    ...photo,
    rating: {
      ...photo.rating,
      ...(rating && {
        manual:
          rating.state === 'set'
            ? rating
            : { state: rating.state, value: null },
        effective:
          rating.state === 'set'
            ? rating.value
            : rating.state === 'clear'
              ? null
              : photo.rating.imported.state === 'imported' &&
                  photo.rating.imported.field.status === 'value'
                ? photo.rating.imported.field.value
                : null,
      }),
    },
    label: {
      ...photo.label,
      ...(label && {
        manual:
          label.state === 'set' ? label : { state: label.state, value: null },
        effective:
          label.state === 'set'
            ? label.value
            : label.state === 'clear'
              ? null
              : photo.label.imported.state === 'imported' &&
                  photo.label.imported.field.status === 'value'
                ? photo.label.imported.field.value
                : null,
      }),
    },
    decision: {
      ...photo.decision,
      ...(patch.decision && {
        manual: patch.decision,
        recommended:
          patch.decision === 'recommend'
            ? true
            : patch.decision === 'exclude'
              ? false
              : photo.decision.recommended,
      }),
    },
  };
}

type MetadataJob = {
  photoId: string;
  versionId: string;
  queued: PhotoMetadataPatch;
  active: PhotoMetadataPatch;
  confirmed?: PhotoMetadata;
  identity?: z.infer<typeof identitySchema>;
  intent?: Intent;
  running: boolean;
  uncertain?: boolean;
  error?: string;
};
const metadataKey = (photoId: string, versionId: string) =>
  photoId + ':' + versionId;

/** Lives at album level: photo navigation never unmounts a save. One writer per photo/version. */
export function usePhotoMetadataQueue(onSaved: (photo: PhotoMetadata) => void) {
  const jobs = useRef(new Map<string, MetadataJob>());
  const [patches, setPatches] = useState<
    ReadonlyMap<string, PhotoMetadataPatch>
  >(() => new Map());
  const [confirmed, setConfirmed] = useState<
    ReadonlyMap<string, PhotoMetadata>
  >(() => new Map());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const publish = () => {
    setPatches(
      new Map(
        Array.from(jobs.current, ([key, job]) => [
          key,
          { ...job.active, ...job.queued },
        ]),
      ),
    );
  };
  const clearError = (key: string) =>
    setErrors((old) => {
      const next = new Map(old);
      next.delete(key);
      return next;
    });
  const drain = async (key: string, job: MetadataJob) => {
    if (job.running) return;
    job.running = true;
    delete job.error;
    clearError(key);
    try {
      const endpoint =
        '/api/v1/photos/' +
        encodeURIComponent(job.photoId) +
        '/photographer-metadata';
      const readEndpoint =
        endpoint + '?versionId=' + encodeURIComponent(job.versionId);
      if (!job.confirmed || !job.identity) {
        const [who, value] = await Promise.all([
          readJson('/api/v1/me'),
          readJson(readEndpoint),
        ]);
        job.identity = identitySchema.parse(who);
        job.confirmed = photographerPhotoRecommendationSchema.parse(value);
      }
      while (job.intent || Object.keys(job.queued).length) {
        if (!job.intent) {
          const photo: PhotoMetadata = job.confirmed;
          if (
            !photo.isCurrentHead ||
            photo.photoId !== job.photoId ||
            photo.versionId !== job.versionId
          )
            throw new RequestFailure(409, 'PHOTO_SCOPE_CHANGED');
          job.active = job.queued;
          job.queued = {};
          const body: SetPhotographerPhotoMetadata = {
            requestId: crypto.randomUUID(),
            versionId: job.versionId,
            expectedRevision: photo.revision,
            expectedHeadRevision: photo.headRevision,
            rating:
              photo.rating.manual.state === 'set'
                ? photo.rating.manual
                : { state: photo.rating.manual.state },
            label:
              photo.label.manual.state === 'set'
                ? photo.label.manual
                : { state: photo.label.manual.state },
            decision: photo.decision.manual,
            ...job.active,
          };
          job.intent = {
            url: endpoint,
            method: 'PUT',
            body: JSON.stringify(body),
            actor: job.identity.actor.id,
            session: job.identity.sessionId,
          };
        }
        const intent: Intent = job.intent;
        const replay = job.uncertain;
        let response: PhotoMetadata =
          setPhotographerPhotoMetadataResultSchema.parse(
            await readJson(intent.url, {
              method: intent.method,
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Kino-Expected-Actor': intent.actor,
                'X-Kino-Expected-Session': intent.session,
              },
              body: intent.body,
            }),
          ).photo;
        if (
          response.photoId !== job.photoId ||
          response.versionId !== job.versionId
        )
          throw new Error('PHOTO_SCOPE_CHANGED');
        // A replay acknowledges the original command, not necessarily the latest
        // state: another tab may have edited the photo since it was committed.
        if (replay) {
          const fresh = photographerPhotoRecommendationSchema.parse(
            await readJson(readEndpoint),
          );
          if (
            fresh.photoId !== job.photoId ||
            fresh.versionId !== job.versionId
          )
            throw new Error('PHOTO_SCOPE_CHANGED');
          response = fresh;
        }
        job.confirmed = response;
        job.uncertain = false;
        setConfirmed((old) => new Map(old).set(key, response));
        onSaved(response);
        delete job.intent;
        job.active = {};
        publish();
      }
      jobs.current.delete(key);
    } catch (e) {
      if (
        !job.intent ||
        (!job.uncertain &&
          e instanceof RequestFailure &&
          [400, 401, 403, 404, 409, 422].includes(e.status))
      ) {
        // A rejected command cannot be silently rebased over another editor.
        // Roll back any remaining clicks explicitly and refresh authoritative state.
        if (e instanceof RequestFailure && e.status === 409) {
          try {
            const fresh = photographerPhotoRecommendationSchema.parse(
              await readJson(
                '/api/v1/photos/' +
                  encodeURIComponent(job.photoId) +
                  '/photographer-metadata?versionId=' +
                  encodeURIComponent(job.versionId),
              ),
            );
            if (
              fresh.photoId === job.photoId &&
              fresh.versionId === job.versionId
            ) {
              setConfirmed((old) => new Map(old).set(key, fresh));
              onSaved(fresh);
            }
          } catch {
            // The alert makes clear that the rejected edits were not saved.
          }
          window.dispatchEvent(
            new CustomEvent('kino-pick:photographer-changed', {
              detail: 'photo',
            }),
          );
        }
        jobs.current.delete(key);
        setErrors((old) =>
          new Map(old).set(
            key,
            '照片標記未儲存（含尚未送出的變更），請重新確認後再操作。',
          ),
        );
      } else {
        // A later authentication failure does not prove the first PUT failed.
        job.uncertain = true;
        job.error = '照片標記儲存結果尚未確認，請重試原操作。';
        setErrors((old) => new Map(old).set(key, job.error!));
      }
    } finally {
      job.running = false;
      publish();
    }
  };
  function enqueue(
    photoId: string,
    versionId: string,
    patch: PhotoMetadataPatch,
  ) {
    const key = metadataKey(photoId, versionId);
    const job = jobs.current.get(key) ?? {
      photoId,
      versionId,
      queued: {},
      active: {},
      running: false,
    };
    job.queued = { ...job.queued, ...patch };
    jobs.current.set(key, job);
    publish();
    if (!job.error) void drain(key, job);
  }
  function retry(key: string) {
    const job = jobs.current.get(key);
    if (job) void drain(key, job);
    else clearError(key);
  }
  useEffect(() => {
    const stop = (event: BeforeUnloadEvent) => {
      if (jobs.current.size) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, []);
  return { patches, confirmed, errors, enqueue, retry };
}

export function GalleryMarkControls({
  rating,
  label,
  disabled,
  onChange,
}: {
  rating: number | null;
  label: PhotographerLabelColor | null;
  disabled: boolean;
  onChange: (patch: GalleryPatch) => void;
}) {
  return (
    <fieldset
      className="gallery-mark-controls"
      disabled={disabled}
      aria-label="攝影師標記"
    >
      <span className="gallery-mark-stars" role="group" aria-label="攝影師評等">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            type="button"
            key={n}
            aria-label={n + ' 星' + (rating === n ? '，再按一次清除' : '')}
            aria-pressed={rating === n}
            className={n <= (rating ?? 0) ? 'lit' : undefined}
            onClick={() =>
              onChange({ field: 'rating', value: rating === n ? null : n })
            }
          >
            <StudioIcon name="star" width={22} height={22} />
          </button>
        ))}
      </span>
      <span className="gallery-mark-colors" role="group" aria-label="色標">
        {colors.map((c) => (
          <button
            type="button"
            title={c.label}
            key={c.value}
            aria-label={c.label + '標'}
            aria-pressed={label === c.value}
            onClick={() =>
              onChange({
                field: 'label',
                value: label === c.value ? null : c.value,
              })
            }
          >
            <i className={'gallery-color-' + c.value} />
          </button>
        ))}
      </span>
    </fieldset>
  );
}

export function PhotographerPhotoEditor({
  photoId,
  versionId,
  onPendingChange,
  onSaved,
  toolbarTarget,
  savedPhoto,
  pendingPatch,
  initialMarks,
  onChange,
}: {
  photoId: string;
  versionId: string;
  onPendingChange: (pending: boolean) => void;
  onSaved: (
    photo: z.infer<typeof photographerPhotoRecommendationSchema>,
  ) => void;
  toolbarTarget?: HTMLElement | null;
  savedPhoto?: PhotoMetadata | undefined;
  pendingPatch?: PhotoMetadataPatch | undefined;
  initialMarks?:
    | {
        rating: number | null;
        label: PhotographerLabelColor | null;
        recommended: boolean;
      }
    | undefined;
  onChange: (patch: PhotoMetadataPatch) => void;
}) {
  const endpoint = `/api/v1/photos/${encodeURIComponent(photoId)}/photographer-metadata`;
  const resource = usePhotographerResource(
    `${endpoint}?versionId=${encodeURIComponent(versionId)}`,
    photographerPhotoRecommendationSchema,
    onPendingChange,
    onSaved,
  );
  const basePhoto =
    savedPhoto &&
    (!resource.state || savedPhoto.revision > resource.state.revision)
      ? savedPhoto
      : resource.state;
  const photo =
    basePhoto && pendingPatch
      ? applyMetadataPatch(basePhoto, pendingPatch)
      : (resource.preview ?? basePhoto);
  const parse = (json: unknown) => {
    const result = setPhotographerPhotoMetadataResultSchema.parse(json);
    if (
      result.photo.photoId !== photoId ||
      result.photo.versionId !== versionId
    )
      throw new Error('PHOTO_SCOPE_CHANGED');
    return result.photo;
  };
  const toolbarPhoto =
    photo ??
    (initialMarks
      ? {
          isCurrentHead: true,
          rating: { effective: initialMarks.rating },
          label: { effective: initialMarks.label },
          decision: { recommended: initialMarks.recommended },
        }
      : null);
  const update = (patch: PhotoMetadataPatch) => {
    if (toolbarPhoto?.isCurrentHead && !resource.busy && !resource.uncertain)
      onChange(patch);
  };
  if (resource.enabled === false) return null;
  if (photo && (photo.photoId !== photoId || photo.versionId !== versionId))
    return <p role="alert">攝影師標記的照片版本不符，請重新開啟照片。</p>;
  return (
    <section
      className="photographer-editor"
      aria-label="攝影師推薦與評等"
      data-testid="photographer-editor"
    >
      {toolbarTarget &&
        createPortal(
          <>
            {toolbarPhoto && (
              <fieldset
                className="kino-photographer-actions"
                aria-label="攝影師評等與推薦"
                aria-busy={resource.busy || Boolean(pendingPatch)}
                disabled={
                  resource.busy ||
                  resource.uncertain ||
                  !toolbarPhoto.isCurrentHead
                }
              >
                <div className="photographer-stars" aria-label="攝影師評等">
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      type="button"
                      key={value}
                      aria-label={`攝影師 ${value} 星`}
                      aria-pressed={toolbarPhoto.rating.effective === value}
                      title={`${value} 星`}
                      onClick={() =>
                        update({
                          rating:
                            toolbarPhoto.rating.effective === value
                              ? { state: 'clear' }
                              : { state: 'set', value },
                        })
                      }
                    >
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className={
                          value <= (toolbarPhoto.rating.effective ?? 0)
                            ? 'is-lit'
                            : undefined
                        }
                      >
                        <path d="M12 4l2.5 5.2 5.5.7-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.5-.7z" />
                      </svg>
                    </button>
                  ))}
                </div>
                <div className="photographer-colors">
                  {colors.map((color) => (
                    <button
                      type="button"
                      key={color.value}
                      aria-label={color.label}
                      title={color.label}
                      aria-pressed={
                        toolbarPhoto.label.effective === color.value
                      }
                      onClick={() =>
                        update({ label: { state: 'set', value: color.value } })
                      }
                    >
                      <span className={'photographer-dot ' + color.value} />
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="kino-lightbox-recommend"
                  aria-pressed={toolbarPhoto.decision.recommended}
                  onClick={() =>
                    update({
                      decision: toolbarPhoto.decision.recommended
                        ? 'exclude'
                        : 'recommend',
                    })
                  }
                >
                  <StudioIcon
                    name="star"
                    width={18}
                    height={18}
                    aria-hidden="true"
                  />
                  {toolbarPhoto.decision.recommended ? '已推薦' : '推薦'}
                </button>
              </fieldset>
            )}
            {resource.error && (
              <div
                className="kino-photographer-save-status"
                role={resource.error ? 'alert' : 'status'}
              >
                {resource.error || '儲存中…'}
                {resource.error && !resource.busy && (
                  <button
                    type="button"
                    onClick={() =>
                      resource.uncertain
                        ? resource.retry(parse)
                        : resource.refresh()
                    }
                  >
                    {resource.uncertain ? '重試同一操作' : '重新整理'}
                  </button>
                )}
              </div>
            )}
          </>,
          toolbarTarget,
        )}
      <h3>評等與推薦</h3>
      {!photo && !resource.error && <p role="status">正在載入攝影師標記…</p>}
      {photo && (
        <>
          <p className="kino-panel-note" role="status">
            照片檔案評等：
            {photo.rating.imported.state === 'imported' &&
            photo.rating.imported.field.status === 'value'
              ? photo.rating.imported.field.value + ' 星'
              : '沒有'}{' '}
            ·{' '}
            {photo.decision.recommended
              ? photo.decision.manual === 'recommend'
                ? '手動推薦'
                : '符合推薦條件'
              : '沒有推薦'}
          </p>
          <button
            type="button"
            className="kino-panel-action"
            disabled={
              resource.busy || resource.uncertain || !photo.isCurrentHead
            }
            onClick={() =>
              update({
                rating: { state: 'inherit' },
                label: { state: 'inherit' },
                decision: 'inherit',
              })
            }
          >
            還原檔案資訊
          </button>
          <details className="kino-info-disclosure">
            <summary>更多評等與推薦</summary>
            <fieldset
              disabled={
                resource.busy || resource.uncertain || !photo.isCurrentHead
              }
            >
              <div className="photographer-stars" aria-label="攝影師評等">
                {[1, 2, 3, 4, 5].map((value) => (
                  <button
                    type="button"
                    key={value}
                    aria-label={`攝影師 ${value} 星`}
                    aria-pressed={photo.rating.effective === value}
                    onClick={() =>
                      update({
                        rating:
                          photo.rating.effective === value
                            ? { state: 'clear' }
                            : { state: 'set', value },
                      })
                    }
                  >
                    {value <= (photo.rating.effective ?? 0) ? '★' : '☆'}
                  </button>
                ))}
              </div>
              <div className="photographer-colors">
                {colors.map((color) => (
                  <button
                    type="button"
                    key={color.value}
                    aria-pressed={photo.label.effective === color.value}
                    onClick={() =>
                      update({ label: { state: 'set', value: color.value } })
                    }
                  >
                    <span className={'photographer-dot ' + color.value} />
                    {color.label}
                  </button>
                ))}
              </div>
              <div className="photographer-actions">
                <button
                  type="button"
                  onClick={() =>
                    update({
                      rating: { state: 'clear' },
                      label: { state: 'clear' },
                      decision: 'inherit',
                    })
                  }
                >
                  清除攝影師標記
                </button>
              </div>
              <label>
                個別推薦
                <select
                  aria-label="個別推薦"
                  value={photo.decision.manual}
                  onChange={(e) =>
                    update({
                      decision: e.target
                        .value as SetPhotographerPhotoMetadata['decision'],
                    })
                  }
                >
                  <option value="inherit">依相簿門檻</option>
                  <option value="recommend">手動推薦</option>
                  <option value="exclude">不推薦</option>
                </select>
              </label>
              <p className="photographer-help">
                評等、色標與推薦即時儲存；與客戶選片分開，僅編輯目前版本。
              </p>
              <p className="photographer-help">
                檔案資訊：
                {photo.rating.imported.state === 'not_imported'
                  ? '尚未讀取'
                  : '已讀取固定版本原圖'}
                。手動清除保留原始資訊，還原後重新採用。
              </p>
              <p className="photographer-help">
                原圖評等：
                {photo.rating.imported.state === 'imported' &&
                photo.rating.imported.field.status === 'value'
                  ? `${photo.rating.imported.field.value} 星`
                  : '未取得有效星等'}
                ； 原圖色標：
                {photo.label.imported.state === 'imported' &&
                photo.label.imported.field.status === 'value'
                  ? colors.find(
                      (color) =>
                        photo.label.imported.state === 'imported' &&
                        photo.label.imported.field.status === 'value' &&
                        color.value === photo.label.imported.field.value,
                    )?.label
                  : '未取得有效色標'}
              </p>
              <button
                type="button"
                disabled={Boolean(pendingPatch)}
                onClick={() =>
                  resource.mutate(
                    endpoint + '/import',
                    { versionId, expectedRevision: photo.revision },
                    parse,
                    'POST',
                  )
                }
              >
                重新讀取原圖資訊
              </button>
            </fieldset>
            {!resource.uncertain && !resource.error && (
              <button
                type="button"
                disabled={resource.busy}
                onClick={resource.refresh}
              >
                重新整理標記
              </button>
            )}
          </details>
        </>
      )}
      {resource.error && <p role="alert">{resource.error}</p>}
      {resource.busy && <p role="status">正在儲存…</p>}
      {resource.uncertain ? (
        <button
          type="button"
          disabled={resource.busy}
          onClick={() => resource.retry(parse)}
        >
          重試同一攝影師操作
        </button>
      ) : resource.error ? (
        <button
          type="button"
          disabled={resource.busy}
          onClick={resource.refresh}
        >
          重新整理標記
        </button>
      ) : null}
    </section>
  );
}
