import { useRef, useState } from 'react';
import { z } from 'zod';
import { StudioIcon } from './studio-icons';
import {
  processingReviewPreviewSchema,
  type ProcessingReviewPreview,
  abandonedProcessingSchema,
} from '../../../packages/contracts/src/processing-review';

const processingRetryResultSchema = z
  .object({
    status: z.literal('checked'),
    processed: z.union([z.literal(0), z.literal(1)]),
  })
  .strict();

const labels = {
  missing: '尚無輸出',
  fenced: '已封鎖寫入',
  occupied: '檔案已存在，等待確認',
  unknown: '暫時無法確認檔案狀態',
};
export function ProcessingReview({
  photoId,
  versionId,
  onResolved,
  retryOnly = false,
}: {
  photoId: string;
  versionId: string;
  onResolved: () => void;
  retryOnly?: boolean;
}) {
  const [preview, setPreview] = useState<ProcessingReviewPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);
  const operation = useRef<{ requestId: string; epoch: number } | null>(null);
  const retryPending = useRef(false);
  async function retry() {
    if (retryPending.current) return;
    retryPending.current = true;
    setPending(true);
    setError('');
    try {
      const response = await fetch(
        `/api/v1/photos/${encodeURIComponent(photoId)}/versions/${encodeURIComponent(versionId)}/processing-retry`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        },
      );
      if (!response.ok) throw new Error();
      processingRetryResultSchema.parse(await response.json());
      onResolved();
    } catch {
      setError('目前無法確認重試結果，原圖已保留。請稍後重新整理。');
    } finally {
      retryPending.current = false;
      setPending(false);
    }
  }
  async function recover() {
    if (
      !preview ||
      !preview.recoveryAvailable ||
      !recoveryConfirmed ||
      pending ||
      retryPending.current
    )
      return;
    retryPending.current = true;
    setPending(true);
    setError('');
    try {
      const response = await fetch(
        `/api/v1/photos/${encodeURIComponent(photoId)}/versions/${encodeURIComponent(versionId)}/processing-review/recover`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedLeaseEpoch: preview.leaseEpoch,
            confirmRecovery: true,
          }),
        },
      );
      if (!response.ok) throw new Error();
      const result = z
        .object({
          jobId: z.uuid(),
          leaseEpoch: z.number().int(),
          status: z.enum(['succeeded', 'needs_review', 'running', 'abandoned']),
          originalRetained: z.literal(true),
        })
        .strict()
        .parse(await response.json());
      if (
        result.jobId !== preview.jobId ||
        result.leaseEpoch !== preview.leaseEpoch + 1
      )
        throw new Error();
      onResolved();
    } catch {
      setError('未能確認復原結果；原圖及既有輸出保留。請勿重複開啟復原。');
    } finally {
      retryPending.current = false;
      setPending(false);
    }
  }
  async function abandon() {
    if (!preview || !confirmed || pending || retryPending.current) return;
    retryPending.current = true;
    const attempt = operation.current ?? {
      requestId: crypto.randomUUID(),
      epoch: preview.leaseEpoch,
    };
    operation.current = attempt;
    setPending(true);
    setError('');
    try {
      const response = await fetch(
        `/api/v1/photos/${encodeURIComponent(photoId)}/versions/${encodeURIComponent(versionId)}/processing-review/abandon`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: attempt.requestId,
            expectedLeaseEpoch: attempt.epoch,
            confirmAbandon: true,
          }),
        },
      );
      if (!response.ok) {
        if (response.status === 409) {
          operation.current = null;
          setConfirmed(false);
          setError('狀態已變更或輸出位置已有檔案，請重新檢查處理結果。');
        } else setError('尚無法確認處理結果，請用相同操作重試。');
        return;
      }
      const result = abandonedProcessingSchema.parse(await response.json());
      if (result.jobId !== preview.jobId || result.leaseEpoch !== attempt.epoch)
        throw new Error('尚無法確認處理結果，請用相同操作重試。');
      onResolved();
    } catch {
      setError('尚無法確認處理結果，請用相同操作重試。');
    } finally {
      retryPending.current = false;
      setPending(false);
    }
  }
  async function inspect() {
    if (retryPending.current) return;
    retryPending.current = true;
    setRecoveryConfirmed(false);
    setConfirmed(false);
    setPending(true);
    setError('');
    if (!operation.current) setPreview(null);
    try {
      const response = await fetch(
        `/api/v1/photos/${encodeURIComponent(photoId)}/versions/${encodeURIComponent(versionId)}/processing-review`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      if (!response.ok)
        throw new Error('目前無法取得審查資訊，請重新整理相簿後再試。');
      const result = processingReviewPreviewSchema.parse(await response.json());
      if (result.photoId !== photoId || result.versionId !== versionId)
        throw new Error('照片資訊已變更，請重新整理相簿。');
      setPreview(result);
    } catch (failure) {
      setError(
        failure instanceof Error && !(failure.name === 'ZodError')
          ? failure.message
          : '審查資訊無法驗證，請稍後重試。',
      );
    } finally {
      retryPending.current = false;
      setPending(false);
    }
  }
  if (retryOnly)
    return (
      <div className="border-t border-stone-200 p-2 text-xs text-stone-700">
        <button
          type="button"
          disabled={pending}
          onClick={() => void retry()}
          className="inline-flex min-h-11 items-center gap-2 rounded border border-stone-300 px-2 py-1 disabled:opacity-50"
        >
          <StudioIcon name="refresh" className="h-4 w-4" />
          {pending ? '處理中…' : '重試縮圖'}
        </button>
        {error && (
          <p role="alert" className="mt-2">
            {error}
          </p>
        )}
      </div>
    );
  return (
    <div className="border-t border-stone-200 p-2 text-xs text-stone-700">
      <button
        type="button"
        disabled={pending}
        onClick={() => void inspect()}
        className="min-h-11 rounded border border-stone-300 px-2 py-1 disabled:opacity-50"
      >
        {pending ? '檢查中…' : '檢視處理問題'}
      </button>
      {error && (
        <p role="alert" className="mt-2">
          {error}
        </p>
      )}
      {preview && (
        <div role="status" className="mt-2 space-y-2">
          <p>原圖已保留，仍可查看原圖。</p>
          <p>
            縮圖與預覽暫保留約 {(preview.heldBytes / 1_000_000).toFixed(1)} MB。
          </p>
          <ul>
            {preview.outputs.map((output) => (
              <li key={output.kind}>
                {output.kind === 'thumbnail' ? '縮圖' : '預覽圖'}：
                {labels[output.state]}
              </li>
            ))}
          </ul>
          <p>
            {preview.potentialReleaseBytes
              ? '若不再需要縮圖與預覽，可在下方確認釋放預留空間。'
              : '檔案狀態確認前，系統會保留預留空間。'}
          </p>

          {preview.recoveryAvailable && (
            <div className="mt-2 rounded border border-stone-300 p-2">
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  checked={recoveryConfirmed}
                  disabled={pending}
                  onChange={(e) => setRecoveryConfirmed(e.target.checked)}
                />
                確認復原一次，保留原圖及已存在的有效輸出。
              </label>
              <button
                type="button"
                disabled={pending || !recoveryConfirmed}
                onClick={() => void recover()}
                className="min-h-11 rounded border border-stone-300 px-2 disabled:opacity-50"
              >
                一次性復原預覽
              </button>
            </div>
          )}
          {preview.potentialReleaseBytes > 0 && (
            <div className="space-y-2 border-t border-stone-200 pt-2">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={pending}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                我確認永久停止這次縮圖與預覽處理；保留原圖並封鎖兩個輸出位置後，釋放
                約 {(preview.potentialReleaseBytes / 1_000_000).toFixed(1)} MB
                預留空間。
              </label>
              <button
                type="button"
                disabled={!confirmed || pending}
                onClick={() => void abandon()}
                className="min-h-11 rounded border border-stone-300 px-2 py-1 disabled:opacity-50"
              >
                {pending ? '確認中…' : '停止處理並釋放預留容量'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
