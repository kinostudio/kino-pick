'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import { Button } from '@kino-pic/ui';

const count = z.number().int().nonnegative().safe();
const deletionStateSchema = z.object({
  album: z.object({ id: z.uuid(), name: z.string(), revision: count }),
  preview: z.object({
    assetCount: count,
    totalBytes: count,
    versionCount: count,
    photoCount: count,
    blockers: z.array(z.string()),
    reviewJobs: count.default(0),
    staleUploads: count.default(0),
  }),
  job: z
    .object({
      id: z.uuid(),
      status: z.enum(['deleting', 'completed']),
      inventoryCount: count,
      bytesBefore: count,
      bytesReclaimed: count,
      pending: count,
      failed: count,
    })
    .nullable(),
});
type DeletionState = z.infer<typeof deletionStateSchema>;
type DeleteIntent = {
  requestId: string;
  expectedRevision: number;
  confirmationName: string;
  inventoryCount: number;
  bytesBefore: number;
  confirmPermanent: true;
};

const messages: Record<string, string> = {
  AUTH_REQUIRED: '登入已失效，請重新登入後檢查刪除進度。',
  OWNER_REQUIRED: '只有工作空間擁有者可以刪除相簿。',
  NOT_FOUND: '目前無法存取此相簿，請返回工作台確認。',
  CONCURRENT_MODIFICATION: '相簿已更新，請重新檢查進度並確認最新內容。',
  DELETION_INVENTORY_CHANGED:
    '照片或版本清單已更新，請重新檢查進度並確認最新內容。',
  DELETION_BLOCKED: '相簿仍有使用中或受保護的內容，請處理後重新檢查進度。',
  DELETION_CONFIRMATION_REQUIRED: '請輸入完整相簿名稱並確認永久刪除。',
  DELETE_CONFIRMATION_REQUIRED: '請輸入完整相簿名稱並確認永久刪除。',
  CONTENT_NOT_EMPTY_OR_IDLE: '相簿仍有使用中或受保護的內容，請先處理後再預覽。',
  REQUEST_ID_CONFLICT: '刪除要求與先前紀錄不同，請重新檢查刪除進度。',
};
const blockerMessages: Record<string, string> = {
  DELETE_PROTECTED: '相簿受保護，或仍有置頂照片；請先明確解除保護。',
  DELETE_CONTENT_BUSY: '專案流程、上傳授權或照片處理仍在進行；完成後才能清理。',
  DELETE_ACTIVE_REVIEW:
    '客戶仍有有效瀏覽工作階段，或最近 15 分鐘有人瀏覽；請稍後再試。',
  DELETE_SHARED_REFERENCE: '照片版本仍被其他相簿或核准流程引用，暫時不能清理。',
};
const bytes = (value: number) => `${value.toLocaleString('zh-TW')} bytes`;

export function DeleteAlbumForm({
  albumId,
  onDeleted,
}: {
  albumId: string;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DeletionState | null>(null);
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [captured, setCaptured] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const mounted = useRef(true);
  const intent = useRef<DeleteIntent | null>(null);
  const rejected = useRef(false);
  const completed = useRef(false);
  const base = `/api/v1/albums/${albumId}`;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (holdTimer.current) clearTimeout(holdTimer.current);
    };
  }, []);

  async function request(url: string, method = 'GET', body?: unknown) {
    if (method === 'DELETE') rejected.current = false;
    // D1 can briefly refuse work (503/429); every call here is safe to repeat.
    let response: Response | null = null;
    for (const wait of [0, 2000, 4000, 8000, 15000]) {
      if (wait) await new Promise((done) => setTimeout(done, wait));
      try {
        response = await fetch(url, {
          method,
          ...(body === undefined
            ? {}
            : {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              }),
        });
      } catch {
        response = null;
        continue;
      }
      if (response.status !== 503 && response.status !== 429) break;
    }
    if (!response) throw new Error('網路中斷，請檢查進度後重試。');
    const result: unknown = await response.json();
    if (!response.ok) {
      const parsed = z
        .object({ error: z.object({ code: z.string() }) })
        .safeParse(result);
      if (
        method === 'DELETE' &&
        response.status === 409 &&
        parsed.success &&
        [
          'DELETION_INVENTORY_CHANGED',
          'CONCURRENT_MODIFICATION',
          'DELETION_BLOCKED',
          'DELETION_CONFIRMATION_REQUIRED',
        ].includes(parsed.data.error.code)
      )
        rejected.current = true;
      throw new Error(
        parsed.success
          ? (messages[parsed.data.error.code] ??
              '刪除尚未完成，請檢查進度後重試。')
          : '無法確認刪除結果，請重試原要求。',
      );
    }
    const next = deletionStateSchema.parse(result);
    if (next.album.id !== albumId)
      throw new Error('相簿資料不一致，已停止操作。');
    return next;
  }

  function accept(next: DeletionState) {
    if (!mounted.current) return;
    setState(next);
    if (next.job?.status === 'completed' && !completed.current) {
      completed.current = true;
      intent.current = null;
      setCaptured(false);
      onDeleted?.();
      router.refresh();
    }
  }

  async function perform(work: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setPending(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error
            ? failure.message
            : '無法確認刪除結果，請重試原要求。',
        );
    } finally {
      active.current = false;
      if (mounted.current) setPending(false);
    }
  }

  async function continueJob(first: DeletionState) {
    let current = first;
    accept(current);
    while (
      mounted.current &&
      current.job &&
      ((current.job.status === 'deleting' && current.job.failed === 0) ||
        current.preview.staleUploads > 0)
    ) {
      const previous = current;
      current = await request(base + '/deletion/retry', 'POST', {
        jobId: previous.job!.id,
      });
      accept(current);
      // Stop when a round made no progress; the user can retry manually.
      if (
        current.job?.pending === previous.job!.pending &&
        current.job?.bytesReclaimed === previous.job!.bytesReclaimed &&
        current.preview.staleUploads === previous.preview.staleUploads
      )
        break;
    }
  }

  async function preview() {
    setOpen(true);
    await perform(async () => {
      const next = await request(base + '/deletion');
      if (mounted.current && !next.job && rejected.current) {
        intent.current = null;
        rejected.current = false;
        setCaptured(false);
      }
      accept(next);
    });
  }

  async function submit() {
    if (!state || state.job || state.preview.blockers.length) return;
    if (!intent.current) {
      // The 1.5 s press-and-hold is the explicit confirmation.
      intent.current = {
        requestId: crypto.randomUUID(),
        expectedRevision: state.album.revision,
        confirmationName: state.album.name,
        inventoryCount: state.preview.assetCount,
        bytesBefore: state.preview.totalBytes,
        confirmPermanent: true,
      };
      setCaptured(true);
    }
    await perform(async () => {
      let next = await request(base, 'DELETE', intent.current);
      // The server first stops failed thumbnails a few at a time.
      while (mounted.current && !next.job && next.preview.reviewJobs > 0) {
        accept(next);
        const before = next.preview.reviewJobs;
        next = await request(base, 'DELETE', intent.current);
        if (!next.job && next.preview.reviewJobs >= before) break;
      }
      await continueJob(next);
    });
  }

  function startHold() {
    if (pending || holdTimer.current) return;
    setHolding(true);
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      setHolding(false);
      void submit();
    }, 1500);
  }
  function stopHold() {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    setHolding(false);
  }

  if (!open)
    return (
      <Button type="button" variant="outline" onClick={() => void preview()}>
        刪除相簿與照片
      </Button>
    );
  return (
    <section
      aria-label="相簿儲存清理"
      className="mt-4 space-y-3 rounded-lg border border-stone-300 p-4"
      aria-busy={pending}
    >
      <h3 className="font-semibold">永久刪除相簿與照片</h3>
      {state && (
        <>
          <p className="break-words">{state.album.name}</p>
          <p className="text-sm text-stone-600">
            {state.preview.photoCount} 張照片、{state.preview.versionCount}{' '}
            個版本、{state.preview.assetCount}{' '}
            個檔案。包含原圖、歷史版本與縮圖／預覽。
          </p>
          <p className="text-sm">
            預計清理 {bytes(state.job?.bytesBefore ?? state.preview.totalBytes)}
            ；審計與刪除紀錄保留。
          </p>
          {state.job ? (
            <div role="status" className="space-y-2 text-sm">
              <p>
                {state.job.status === 'completed' ? '清理完成' : '清理尚未完成'}
                ，已確認釋放 {bytes(state.job.bytesReclaimed)}。
              </p>
              {state.job.status === 'deleting' && (
                <>
                  <p>
                    剩餘 {state.job.pending} 個檔案，失敗 {state.job.failed}{' '}
                    個；完成前不會再提供此相簿的照片。
                  </p>
                  <Button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      void perform(async () => {
                        const next = await request(
                          base + '/deletion/retry',
                          'POST',
                          { jobId: state.job!.id },
                        );
                        await continueJob(next);
                      })
                    }
                  >
                    {pending
                      ? '清理中…'
                      : state.job.failed
                        ? '重試清理'
                        : '繼續清理'}
                  </Button>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {state.preview.blockers.length > 0 && (
                <div role="alert">
                  <p>目前無法刪除：</p>
                  <ul className="list-inside list-disc">
                    {state.preview.blockers.map((reason) => (
                      <li key={reason}>
                        {blockerMessages[reason] ??
                          '尚有未滿足的刪除安全條件，請先處理後再試。'}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-sm text-stone-600">
                刪除後無法復原。按住按鈕 1.5 秒即刪除。
              </p>
              <button
                type="button"
                disabled={pending || !!state.preview.blockers.length}
                onPointerDown={startHold}
                onPointerUp={stopHold}
                onPointerLeave={stopHold}
                onPointerCancel={stopHold}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                    e.preventDefault();
                    startHold();
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') stopHold();
                }}
                className="relative w-full touch-none select-none overflow-hidden rounded-md bg-red-700 px-4 py-3 font-semibold text-white disabled:opacity-50"
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 bg-red-900"
                  style={{
                    width: holding ? '100%' : '0%',
                    transition: holding ? 'width 1.5s linear' : 'none',
                  }}
                />
                <span className="relative">
                  {pending
                    ? state.preview.reviewJobs > 0
                      ? `清理失敗的縮圖…（剩 ${state.preview.reviewJobs}）`
                      : '刪除中…'
                    : captured
                      ? '按住重試刪除'
                      : holding
                        ? '繼續按住…'
                        : '按住刪除相簿'}
                </span>
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => void preview()}
        >
          {state ? '重新檢查進度' : '重試載入預覽'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => setOpen(false)}
        >
          {state?.job || captured ? '收起進度' : '取消'}
        </Button>
      </div>
    </section>
  );
}
