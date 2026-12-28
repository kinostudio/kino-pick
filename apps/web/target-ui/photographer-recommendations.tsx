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
export type GalleryMarkChange = {
  photoId: string;
  versionId: string;
} & GalleryPatch;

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

/** Only the clicked row fetches a current revision; idle rows never fetch an editor. */
export function GalleryMarkSave({
  change,
  onSaved,
  onFailure,
}: {
  change: GalleryMarkChange;
  onSaved: (
    photo: z.infer<typeof photographerPhotoRecommendationSchema>,
  ) => void;
  onFailure: (reason: string) => void;
}) {
  const { photoId, versionId } = change;
  const endpoint = `/api/v1/photos/${encodeURIComponent(photoId)}/photographer-metadata`;
  const resource = usePhotographerResource(
    `${endpoint}?versionId=${encodeURIComponent(versionId)}`,
    photographerPhotoRecommendationSchema,
  );
  const sent = useRef(false);
  const confirmation = useRef<z.infer<
    typeof photographerPhotoRecommendationSchema
  > | null>(null);
  const parse = (json: unknown) => {
    const { photo } = setPhotographerPhotoMetadataResultSchema.parse(json);
    if (photo.photoId !== photoId || photo.versionId !== versionId)
      throw new Error('PHOTO_SCOPE_CHANGED');
    confirmation.current = photo;
    return photo;
  };
  useEffect(() => {
    if (confirmation.current) {
      onSaved(confirmation.current);
      return;
    }
    if (resource.enabled === false) {
      onFailure('攝影師標記尚未開放，未變更。');
      return;
    }
    if (resource.error && !resource.uncertain && !resource.busy) {
      onFailure(resource.error);
      return;
    }
    const p = resource.state;
    if (!p || sent.current) return;
    if (
      p.photoId !== photoId ||
      p.versionId !== versionId ||
      !p.isCurrentHead
    ) {
      onFailure('照片版本已變更，請重新整理。');
      return;
    }
    sent.current = true;
    resource.mutate(
      endpoint,
      {
        versionId,
        expectedRevision: p.revision,
        expectedHeadRevision: p.headRevision,
        decision: p.decision.manual,
        rating:
          p.rating.manual.state === 'set'
            ? p.rating.manual
            : { state: p.rating.manual.state },
        label:
          p.label.manual.state === 'set'
            ? p.label.manual
            : { state: p.label.manual.state },
        [change.field]:
          change.value === null
            ? { state: 'clear' }
            : { state: 'set', value: change.value },
      },
      parse,
    );
  });
  return resource.uncertain ? (
    <p role="alert">
      {resource.error}{' '}
      <button
        type="button"
        disabled={resource.busy}
        onClick={() => resource.retry(parse)}
      >
        重試同一操作
      </button>
    </p>
  ) : null;
}

export function PhotographerPhotoEditor({
  photoId,
  versionId,
  onPendingChange,
  onSaved,
  toolbarTarget,
}: {
  photoId: string;
  versionId: string;
  onPendingChange: (pending: boolean) => void;
  onSaved: (
    photo: z.infer<typeof photographerPhotoRecommendationSchema>,
  ) => void;
  toolbarTarget?: HTMLElement | null;
}) {
  const endpoint = `/api/v1/photos/${encodeURIComponent(photoId)}/photographer-metadata`;
  const resource = usePhotographerResource(
    `${endpoint}?versionId=${encodeURIComponent(versionId)}`,
    photographerPhotoRecommendationSchema,
    onPendingChange,
    onSaved,
  );
  const photo = resource.preview ?? resource.state;
  const parse = (json: unknown) => {
    const result = setPhotographerPhotoMetadataResultSchema.parse(json);
    if (
      result.photo.photoId !== photoId ||
      result.photo.versionId !== versionId
    )
      throw new Error('PHOTO_SCOPE_CHANGED');
    return result.photo;
  };
  const update = (
    patch: Partial<
      Pick<SetPhotographerPhotoMetadata, 'rating' | 'label' | 'decision'>
    >,
  ) => {
    const saved = resource.state;
    if (!saved) return;
    const rating =
      saved.rating.manual.state === 'set'
        ? { state: 'set', value: saved.rating.manual.value }
        : { state: saved.rating.manual.state };
    const label =
      saved.label.manual.state === 'set'
        ? { state: 'set', value: saved.label.manual.value }
        : { state: saved.label.manual.state };
    const optimistic = {
      ...saved,
      rating: {
        ...saved.rating,
        effective:
          patch.rating?.state === 'set'
            ? patch.rating.value
            : patch.rating?.state === 'clear'
              ? null
              : saved.rating.effective,
      },
      label: {
        ...saved.label,
        effective:
          patch.label?.state === 'set'
            ? patch.label.value
            : patch.label?.state === 'clear'
              ? null
              : saved.label.effective,
      },
      decision: {
        ...saved.decision,
        recommended:
          patch.decision === 'recommend'
            ? true
            : patch.decision === 'exclude'
              ? false
              : saved.decision.recommended,
      },
    };
    resource.mutate(
      endpoint,
      {
        versionId,
        expectedRevision: saved.revision,
        expectedHeadRevision: saved.headRevision,
        rating,
        label,
        decision: saved.decision.manual,
        ...patch,
      },
      parse,
      'PUT',
      optimistic,
    );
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
            {photo && (
              <fieldset
                className="kino-photographer-actions"
                aria-label="攝影師評等與推薦"
                aria-busy={resource.busy}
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
                      title={`${value} 星`}
                      onClick={() =>
                        update({
                          rating:
                            photo.rating.effective === value
                              ? { state: 'clear' }
                              : { state: 'set', value },
                        })
                      }
                    >
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className={
                          value <= (photo.rating.effective ?? 0)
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
                      aria-pressed={photo.label.effective === color.value}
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
                  aria-pressed={photo.decision.recommended}
                  onClick={() =>
                    update({
                      decision: photo.decision.recommended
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
                  {photo.decision.recommended ? '已推薦' : '推薦'}
                </button>
              </fieldset>
            )}
            {(resource.busy || resource.error) && (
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
