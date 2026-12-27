import { useCallback, useEffect, useRef, useState } from 'react';
import {
  guestPhotoVersionsPageSchema,
  type GuestPhotoVersion,
  type GuestPhotoVersionsPage,
} from '../../../packages/contracts/src/guest-versions';
import { mergeGuestPhotoVersions } from './guest-version-comparison-model';
import './photo-versions.css';

type State =
  | { status: 'loading' | 'denied' | 'error' }
  | {
      status: 'ready';
      page: GuestPhotoVersionsPage;
      versions: GuestPhotoVersion[];
      cursor: string | null;
      loadingMore: boolean;
      moreError: boolean;
    };

/** The server remains the authority on which historical versions this guest can see. */
export function GuestVersionCards({
  albumId,
  photoId,
  onPreviewVersion,
}: {
  albumId: string;
  photoId: string;
  onPreviewVersion?: (version: GuestPhotoVersion) => void;
}) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [expanded, setExpanded] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const seenCursors = useRef(new Set<string>());

  const load = useCallback(
    (cursor: string | null, previous?: Extract<State, { status: 'ready' }>) => {
      if (controllerRef.current) return;
      const controller = new AbortController();
      controllerRef.current = controller;

      const url =
        `/api/guest/albums/${encodeURIComponent(albumId)}/photos/${encodeURIComponent(photoId)}/versions` +
        (cursor ? `?cursor=${encodeURIComponent(cursor)}` : '');
      void fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
        .then(async (response) => {
          if (controller.signal.aborted) return;
          if (
            response.status === 401 ||
            response.status === 403 ||
            response.status === 404
          ) {
            setState({ status: 'denied' });
            return;
          }
          if (!response.ok) throw new Error('版本載入失敗');
          const result = guestPhotoVersionsPageSchema.safeParse(
            await response.json(),
          );
          if (controller.signal.aborted) return;
          if (
            !result.success ||
            result.data.albumId !== albumId ||
            result.data.photoId !== photoId
          )
            throw new Error('版本資料不符');
          const page = result.data;
          if (
            previous &&
            (previous.page.head.versionId !== page.head.versionId ||
              previous.page.head.revision !== page.head.revision)
          ) {
            setState({ status: 'error' });
            return;
          }
          const versions = mergeGuestPhotoVersions(page.currentVersion, [
            ...(previous?.versions ?? []),
            ...page.versions,
          ]);
          if (
            !versions ||
            (page.nextCursor &&
              (page.nextCursor === cursor ||
                seenCursors.current.has(page.nextCursor)))
          )
            throw new Error('版本資料不完整');
          if (cursor) seenCursors.current.add(cursor);
          setState({
            status: 'ready',
            page,
            versions,
            cursor: page.nextCursor,
            loadingMore: false,
            moreError: false,
          });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setState(
              previous
                ? { ...previous, loadingMore: false, moreError: true }
                : { status: 'error' },
            );
        })
        .finally(() => {
          if (controllerRef.current === controller)
            controllerRef.current = null;
        });
    },
    [albumId, photoId],
  );

  useEffect(() => {
    void load(null);
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [load]);

  if (state.status === 'denied') return null;
  return (
    <section
      className="kino-version-panel kino-guest-version-cards"
      aria-label="所有版本"
      data-compare-available={
        state.status === 'ready' &&
        (state.versions.length > 1 || state.cursor !== null)
      }
    >
      <h2 className="text-base font-semibold">所有版本</h2>
      {state.status === 'loading' && <p role="status">正在載入版本…</p>}
      {state.status === 'error' && (
        <p role="status">目前無法載入版本，請重新開啟此面板。</p>
      )}
      {state.status === 'ready' && (
        <>
          {state.versions.length === 0 && <p>目前沒有可顯示的版本。</p>}
          <ol className="kino-version-list">
            {state.versions.map((version) => {
              const isExpanded =
                (expanded ?? state.page.head.versionId) === version.versionId;
              return (
                <li
                  key={version.versionId}
                  className={`kino-version-card ${isExpanded ? 'is-expanded' : ''}`}
                >
                  <button
                    type="button"
                    className="kino-version-card-heading"
                    aria-expanded={isExpanded}
                    onClick={() => {
                      setExpanded(version.versionId);
                      onPreviewVersion?.(version);
                    }}
                  >
                    <span>
                      <strong>V{version.versionNo}</strong>
                      {version.isCurrent && (
                        <span className="kino-version-current">目前版本</span>
                      )}
                    </span>
                    <time dateTime={version.createdAt}>
                      {new Intl.DateTimeFormat('zh-TW', {
                        dateStyle: 'medium',
                      }).format(new Date(version.createdAt))}
                    </time>
                  </button>
                  {isExpanded && (
                    <div className="kino-version-card-body">
                      <img
                        className="kino-version-preview"
                        src={version.thumbnailUrl}
                        alt={`第 ${version.versionNo} 版預覽`}
                        loading="lazy"
                      />
                      {version.labels.length > 0 && (
                        <p>標籤：{version.labels.join('、')}</p>
                      )}
                      <p>
                        {version.createdByLabel}上傳
                        {version.width && version.height
                          ? ` · ${version.width} × ${version.height} px`
                          : ''}
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {state.moreError && <p role="alert">無法載入更多版本，請重試。</p>}
          {state.cursor && (
            <button
              type="button"
              disabled={state.loadingMore}
              onClick={() => {
                if (controllerRef.current) return;
                setState({ ...state, loadingMore: true, moreError: false });
                void load(state.cursor, state);
              }}
            >
              {state.loadingMore ? '正在載入…' : '載入更多版本'}
            </button>
          )}
        </>
      )}
    </section>
  );
}
