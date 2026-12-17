import { z } from 'zod';
import { presignR2Put, type R2SignerCredentials } from './r2-presign';
import { WorkspaceFailure } from './workspaces';

// One batch = up to 20 originals plus the browser's own thumbnail/preview, all
// put straight into private R2, then registered by a single D1 transaction.
export const BATCH_MAX = 20;
const RECIPE = 'browser-first-jpeg-82-v1';
const URL_TTL_MS = 600_000; // presign hard cap (r2-presign)
const ORIGINAL_MAX = 16 * 1024 * 1024; // browser-first source cap (0072)

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const side = (max: number) => z.number().int().min(1).max(max);
const derived = (maxBytes: number, maxSide: number) =>
  z
    .object({
      bytes: z.number().int().min(1).max(maxBytes),
      sha256,
      width: side(maxSide),
      height: side(maxSide),
    })
    .strict();

export const uploadBatchReserveSchema = z
  .object({
    workspaceId: z.uuid(),
    projectId: z.uuid(),
    items: z
      .array(
        z
          .object({
            originalFilename: z
              .string()
              .trim()
              .min(1)
              .max(255)
              .refine((value) => !/[\\/\u0000-\u001f\u007f]/.test(value)),
            bytes: z.number().int().min(1).max(ORIGINAL_MAX),
            contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
            sha256,
            width: side(32768),
            height: side(32768),
            thumbnail: derived(512 * 1024, 320),
            preview: derived(4 * 1024 * 1024, 2048),
          })
          .strict()
          .refine((item) => item.width * item.height <= 80_000_000),
      )
      .min(1)
      .max(BATCH_MAX),
  })
  .strict();

type ReserveItem = z.infer<typeof uploadBatchReserveSchema>['items'][number];
type StoredItem = ReserveItem & {
  photoId: string;
  versionId: string;
  assetId: string;
  thumbnailAssetId: string;
  previewAssetId: string;
};
type BatchRow = {
  id: string;
  actor_id: string;
  workspace_id: string;
  project_id: string;
  album_id: string;
  storage_node_id: string;
  items_json: string;
  status: string;
  committed_count: number;
  committed_bytes: number;
  expires_at_ms: number;
};
export type BatchBucket = {
  head(
    key: string,
  ): Promise<{ size: number; checksums?: { sha256?: ArrayBuffer } } | null>;
  delete(keys: string[]): Promise<void>;
};

const keysFor = (
  b: Pick<BatchRow, 'workspace_id' | 'project_id' | 'album_id'>,
  item: StoredItem,
) => {
  const base = `${b.workspace_id}/${b.project_id}/${b.album_id}/${item.assetId}`;
  return {
    original: `${base}/original`,
    thumbnail: `${base}/derived/${RECIPE}/thumbnail.jpg`,
    preview: `${base}/derived/${RECIPE}/preview.jpg`,
  };
};
const itemBytes = (item: ReserveItem) =>
  item.bytes + item.thumbnail.bytes + item.preview.bytes;
const hex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

function translate(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  for (const [code, status] of [
    ['OWNER_REQUIRED', 403],
    ['NOT_FOUND', 404],
    ['STORAGE_QUOTA_EXCEEDED', 409],
    ['BATCH_UPLOAD_UNAVAILABLE', 409],
    ['ALBUM_DELETION_IN_PROGRESS', 409],
    ['BATCH_SCOPE_MISMATCH', 409],
    ['INVALID_STATE_TRANSITION', 409],
    ['INVALID_INPUT', 400],
  ] as const)
    if (message.includes(code)) throw new WorkspaceFailure(code, status);
  throw error;
}

export class D1UploadBatches {
  constructor(
    private db: D1Database,
    private bucket: BatchBucket,
    private actorId: string | null, // null = system (cron)
    private sessionId: string | null,
  ) {}

  async reserve(
    albumId: string,
    input: unknown,
    credentials: R2SignerCredentials,
    nowMs = Date.now(),
  ) {
    if (!this.actorId || !this.sessionId)
      throw new WorkspaceFailure('OWNER_REQUIRED', 403);
    const value = uploadBatchReserveSchema.parse(input);
    const id = z.uuid().parse(albumId);
    const items: StoredItem[] = value.items.map((item) => ({
      ...item,
      photoId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      assetId: crypto.randomUUID(),
      thumbnailAssetId: crypto.randomUUID(),
      previewAssetId: crypto.randomUUID(),
    }));
    const batch = {
      id: crypto.randomUUID(),
      workspace_id: value.workspaceId,
      project_id: value.projectId,
      album_id: id,
    };
    const signedAtMs = Math.floor(nowMs / 1000) * 1000;
    const expiresAtMs = signedAtMs + URL_TTL_MS;
    try {
      await this.db
        .prepare(
          `INSERT INTO upload_batches(id,actor_id,session_id,workspace_id,project_id,album_id,storage_node_id,items_json,photo_count,reserved_bytes,status,created_at_ms,expires_at_ms)
           VALUES(?,?,?,?,?,?,'primary',?,?,?,'reserved',?,?)`,
        )
        .bind(
          batch.id,
          this.actorId,
          this.sessionId,
          batch.workspace_id,
          batch.project_id,
          batch.album_id,
          JSON.stringify(items),
          items.length,
          items.reduce((sum, item) => sum + itemBytes(item), 0),
          signedAtMs,
          expiresAtMs,
        )
        .run();
    } catch (error) {
      translate(error);
    }
    const sign = (
      objectKey: string,
      bytes: number,
      contentType: string,
      sha: string,
    ) =>
      presignR2Put(credentials, {
        objectKey,
        bytes,
        contentType,
        sha256Hex: sha,
        signedAtMs,
        expiresAtMs,
      });
    return {
      batchId: batch.id,
      expiresAt: new Date(expiresAtMs).toISOString(),
      items: await Promise.all(
        items.map(async (item) => {
          const keys = keysFor(batch, item);
          return {
            photoId: item.photoId,
            original: await sign(
              keys.original,
              item.bytes,
              item.contentType,
              item.sha256,
            ),
            thumbnail: await sign(
              keys.thumbnail,
              item.thumbnail.bytes,
              'image/jpeg',
              item.thumbnail.sha256,
            ),
            preview: await sign(
              keys.preview,
              item.preview.bytes,
              'image/jpeg',
              item.preview.sha256,
            ),
          };
        }),
      ),
    };
  }

  /** Registers every photo whose three files arrived. Before the URLs expire all must be present. */
  /** partial: the client has given up on the missing items, so register what arrived now. */
  async commit(batchId: string, nowMs = Date.now(), partial = false) {
    const batch = await this.db
      .prepare('SELECT * FROM upload_batches WHERE id=?')
      .bind(z.uuid().parse(batchId))
      .first<BatchRow>();
    if (!batch || (this.actorId && batch.actor_id !== this.actorId))
      throw new WorkspaceFailure('NOT_FOUND', 404);
    if (batch.status !== 'reserved') return this.result(batch);
    const items = JSON.parse(batch.items_json) as StoredItem[];
    const present = await Promise.all(
      items.map(async (item) => {
        const keys = keysFor(batch, item);
        const checks = [
          [keys.original, item.bytes, item.sha256],
          [keys.thumbnail, item.thumbnail.bytes, item.thumbnail.sha256],
          [keys.preview, item.preview.bytes, item.preview.sha256],
        ] as const;
        const heads = await Promise.all(
          checks.map(([key]) => this.bucket.head(key)),
        );
        return heads.every((head, i) => {
          const [, bytes, sha] = checks[i]!;
          const digest = head?.checksums?.sha256;
          return head?.size === bytes && (!digest || hex(digest) === sha);
        });
      }),
    );
    const done = items.filter((_, i) => present[i]);
    // shortcut: a PUT the client abandoned could still land after a partial commit and
    // leave an unregistered object until URL expiry; add an orphan sweep if that shows up.
    const expired = nowMs > batch.expires_at_ms;
    if (done.length < items.length && !expired && !partial)
      throw new WorkspaceFailure('UPLOAD_BATCH_INCOMPLETE', 409);
    // Past URL expiry nothing can be re-uploaded, so partial files are safe to remove.
    const missing = items.filter((_, i) => !present[i]);
    try {
      if (done.length)
        await this.db.batch(this.commitStatements(batch, done, nowMs));
      else await this.expire(batch, nowMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (
        !(expired || partial) ||
        !/BATCH_SCOPE_MISMATCH|ALBUM_DELETION_IN_PROGRESS/.test(message)
      )
        translate(error); // transient failures keep the batch for the next cron run
      // Album archived/deleted meanwhile: drop everything and release the reservation.
      await this.bucket.delete(
        items.flatMap((item) => Object.values(keysFor(batch, item))),
      );
      await this.expire(batch, nowMs);
      return this.reload(batch.id);
    }
    if (missing.length)
      await this.bucket.delete(
        missing.flatMap((item) => Object.values(keysFor(batch, item))),
      );
    return this.reload(batch.id);
  }

  private expire(batch: BatchRow, nowMs: number) {
    return this.db
      .prepare(
        "UPDATE upload_batches SET status='expired',finished_session_id=?,finished_at_ms=? WHERE id=? AND status='reserved'",
      )
      .bind(this.sessionId, nowMs, batch.id)
      .run();
  }

  private commitStatements(batch: BatchRow, done: StoredItem[], nowMs: number) {
    const db = this.db;
    const s: D1PreparedStatement[] = [
      // Fails (and rolls back everything) unless the batch is still reserved.
      db
        .prepare("UPDATE upload_batches SET status='committing' WHERE id=?")
        .bind(batch.id),
    ];
    let bytes = 0;
    for (const item of done) {
      const keys = keysFor(batch, item);
      bytes += itemBytes(item);
      s.push(
        db
          .prepare(
            'INSERT INTO photos(id,workspace_id,project_id,album_id,original_filename) VALUES(?,?,?,?,?)',
          )
          .bind(
            item.photoId,
            batch.workspace_id,
            batch.project_id,
            batch.album_id,
            item.originalFilename,
          ),
        db
          .prepare(
            "INSERT INTO photo_versions(id,workspace_id,photo_id,version_no,created_by_actor,source_hash_sha256,byte_size,mime,width,height,status) VALUES(?,?,?,1,?,?,?,?,?,?,'private')",
          )
          .bind(
            item.versionId,
            batch.workspace_id,
            item.photoId,
            batch.actor_id,
            item.sha256,
            item.bytes,
            item.contentType,
            item.width,
            item.height,
          ),
        db
          .prepare(
            "INSERT INTO photo_assets(id,workspace_id,photo_id,version_id,storage_node_id,asset_kind,object_key,byte_size,mime,checksum_sha256,state) VALUES(?,?,?,?,?,'original',?,?,?,?,'private')",
          )
          .bind(
            item.assetId,
            batch.workspace_id,
            item.photoId,
            item.versionId,
            batch.storage_node_id,
            keys.original,
            item.bytes,
            item.contentType,
            item.sha256,
          ),
        db
          .prepare(
            "INSERT INTO image_processing_jobs(id,recipe,status,reserved_bytes,lease_epoch,attempts,result_json,transition_id,created_at_ms,updated_at_ms) VALUES(?,?,'succeeded',0,1,1,?,?,?,?)",
          )
          .bind(
            item.assetId,
            RECIPE,
            JSON.stringify(
              (['thumbnail', 'preview'] as const).map((kind) => ({
                kind,
                bytes: item[kind].bytes,
                mime: 'image/jpeg',
                width: item[kind].width,
                height: item[kind].height,
                sha256: item[kind].sha256,
              })),
            ),
            batch.id,
            nowMs,
            nowMs,
          ),
      );
      for (const kind of ['thumbnail', 'preview'] as const) {
        const assetId =
          kind === 'thumbnail' ? item.thumbnailAssetId : item.previewAssetId;
        s.push(
          db
            .prepare(
              'INSERT INTO image_processing_outputs(job_id,kind,asset_id,object_key,max_bytes) VALUES(?,?,?,?,8388608)',
            )
            .bind(item.assetId, kind, assetId, keys[kind]),
          db
            .prepare(
              "INSERT INTO photo_assets(id,workspace_id,photo_id,version_id,storage_node_id,asset_kind,object_key,byte_size,mime,checksum_sha256,state) VALUES(?,?,?,?,?,?,?,?,'image/jpeg',?,'private')",
            )
            .bind(
              assetId,
              batch.workspace_id,
              item.photoId,
              item.versionId,
              batch.storage_node_id,
              kind,
              keys[kind],
              item[kind].bytes,
              item[kind].sha256,
            ),
        );
      }
    }
    s.push(
      // One matching-watermark bump per batch; readers only use MAX(sequence).
      db
        .prepare(
          "INSERT INTO album_matching_changes(workspace_id,project_id,album_id,kind,source_id,source_revision,source_state) VALUES(?,?,?,'photo',?,0,'')",
        )
        .bind(
          batch.workspace_id,
          batch.project_id,
          batch.album_id,
          done[0]!.photoId,
        ),
      db
        .prepare(
          "UPDATE upload_batches SET status='committed',committed_count=?,committed_bytes=?,finished_session_id=?,finished_at_ms=? WHERE id=?",
        )
        .bind(done.length, bytes, this.sessionId, nowMs, batch.id),
    );
    return s;
  }

  private async reload(id: string) {
    return this.result(
      (await this.db
        .prepare('SELECT * FROM upload_batches WHERE id=?')
        .bind(id)
        .first<BatchRow>())!,
    );
  }

  private result(batch: BatchRow) {
    return {
      batchId: batch.id,
      status: batch.status,
      committedCount: batch.committed_count,
    };
  }
}

/** Cron: settle batches whose upload URLs have expired (register arrived photos, drop the rest). */
export async function settleExpiredUploadBatches(
  db: D1Database,
  bucket: BatchBucket,
  nowMs = Date.now(),
) {
  const rows = await db
    .prepare(
      "SELECT id FROM upload_batches WHERE status='reserved' AND expires_at_ms<? ORDER BY expires_at_ms LIMIT 2",
    )
    .bind(nowMs)
    .all<{ id: string }>();
  for (const row of rows.results)
    await new D1UploadBatches(db, bucket, null, null).commit(row.id, nowMs);
}
