import { isAnimatedOrMultiImage } from '../../../packages/image-processing/src/image-container';
import {
  artifactDimensionsMatch,
  jpegExifOrientation,
} from '../../../packages/image-processing/src/browser-first';
import {
  inspectImageHeader,
  MAX_IMAGE_HEADER_BYTES,
} from '../../../packages/contracts/src/image-metadata';
import { z } from 'zod';
import {
  D1ImageProcessingRepository,
  ProcessingFailure,
} from './processing-jobs';
import { R2ProcessingObjectStore } from '../../../packages/image-processing/src/r2-processing-store';
import {
  runImageProcessingJob,
  type ProcessingJobClaim,
} from '../../../packages/image-processing/src/durable-runner';
import { browserFirstProcessor } from './browser-processing';
import { WorkspaceFailure } from './workspaces';
import { privateJpeg } from '../../../packages/image-processing/src/cloudflare-images';

const recipe = 'browser-first-jpeg-82-v1';
const inputSchema = z
  .object({
    expectedLeaseEpoch: z
      .number()
      .int()
      .min(3)
      .max(Number.MAX_SAFE_INTEGER - 1),
    confirmRecovery: z.literal(true),
  })
  .strict();
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
const hash = async (bytes: Uint8Array) =>
  hex(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
const bad = () => new WorkspaceFailure('PROCESSING_RECOVERY_UNAVAILABLE', 409);
type Target = {
  id: string;
  status: string;
  recipe: string;
  reason_code: string;
  lease_epoch: number;
  storage_node_id: string;
  workspace_id: string;
  project_id: string;
  album_id: string;
  source_key: string;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
  byte_size: number;
  checksum_sha256: string;
  expected_epoch: number | null;
  abandoned_intent: number;
  reserved_bytes: number;
};
const targetSql =
  "SELECT j.id,j.status,j.recipe,j.reason_code,j.lease_epoch,a.storage_node_id,p.workspace_id,p.project_id,p.album_id,a.object_key AS source_key,a.mime,a.byte_size,a.checksum_sha256,v.width,v.height,rc.expected_epoch,j.reserved_bytes,EXISTS(SELECT 1 FROM owner_external_intents i WHERE i.job_id=j.id AND i.operation='processing.abandoned') AS abandoned_intent FROM image_processing_jobs j JOIN photo_assets a ON a.id=j.id AND a.asset_kind='original' AND a.state='private' JOIN photo_versions v ON v.id=a.version_id AND a.checksum_sha256=v.source_hash_sha256 AND a.byte_size=v.byte_size AND a.mime=v.mime JOIN photos p ON p.id=a.photo_id JOIN albums al ON al.id=p.album_id AND al.workspace_id=p.workspace_id AND al.project_id=p.project_id JOIN projects pr ON pr.id=p.project_id AND pr.workspace_id=p.workspace_id JOIN storage_nodes n ON n.id=a.storage_node_id AND n.id='primary' AND n.provider='r2' AND n.bucket_name='PRIMARY_STORAGE' AND n.credential_ref='binding:PRIMARY_STORAGE' AND n.status='active' JOIN photo_version_heads h ON h.photo_id=p.id AND h.version_id=a.version_id JOIN workspaces w ON w.id=p.workspace_id JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1 JOIN owner_sessions s ON s.userId=o.user_id AND s.id=? AND s.expiresAt>unixepoch('subsec')*1000 LEFT JOIN processing_recovery_commands rc ON rc.job_id=j.id WHERE p.id=? AND a.version_id=? AND o.user_id=? AND al.state NOT IN('archived','deleting','deleted') AND pr.status NOT IN('archived','deleting','deleted')";

/** Settle only exact expired recovery leases. No R2 write and no new attempt. */
export async function settleExpiredProcessingRecovery(
  db: D1Database,
  jobId?: string,
) {
  await db
    .prepare(
      "UPDATE image_processing_jobs SET status='needs_review',lease_token=NULL,lease_until_ms=NULL,reason_code='PROCESSING_IO_UNCERTAIN',updated_at_ms=CAST(unixepoch('subsec')*1000 AS INTEGER),transition_id=replace(transition_id,'processing-recovery-start:','processing-recovery-expired:') WHERE id IN(SELECT id FROM image_processing_jobs WHERE status='running' AND lease_until_ms<=unixepoch('subsec')*1000 AND transition_id LIKE 'processing-recovery-start:%' AND (? IS NULL OR id=?) LIMIT 25)",
    )
    .bind(jobId ?? null, jobId ?? null)
    .run();
}

export class D1ProcessingRecoveryRepository {
  constructor(
    private db: D1Database,
    private bucket: R2Bucket,
    private images: ImagesBinding,
    private actor: string,
    private session: string,
    private pilotJobId?: string,
  ) {}
  private async target(photoId: string, versionId: string) {
    const row = await this.db
      .prepare(targetSql)
      .bind(
        this.session,
        z.uuid().parse(photoId),
        z.uuid().parse(versionId),
        this.actor,
      )
      .first<Target>();
    if (!row || (this.pilotJobId && row.id !== this.pilotJobId))
      throw new WorkspaceFailure('NOT_FOUND', 404);
    return row;
  }
  async available(photoId: string, versionId: string) {
    let row: Target;
    try {
      row = await this.target(photoId, versionId);
    } catch {
      return false;
    }
    return (
      row.status === 'needs_review' &&
      row.recipe === recipe &&
      row.reason_code === 'PROCESSING_IO_UNCERTAIN' &&
      row.storage_node_id === 'primary' &&
      row.expected_epoch === null &&
      row.reserved_bytes === 16777216 &&
      !row.abandoned_intent &&
      row.lease_epoch >= 3
    );
  }
  async recover(photoId: string, versionId: string, input: unknown) {
    const value = inputSchema.parse(input),
      row = await this.target(photoId, versionId);
    const receipt = async () => {
      const current = await this.target(photoId, versionId);
      if (current.expected_epoch !== value.expectedLeaseEpoch) throw bad();
      return {
        jobId: current.id,
        status: current.status,
        leaseEpoch: current.lease_epoch,
        originalRetained: true as const,
      };
    };
    if (row.expected_epoch !== null) {
      if (row.expected_epoch !== value.expectedLeaseEpoch) throw bad();
      await settleExpiredProcessingRecovery(this.db, row.id);
      return receipt();
    }
    if (
      row.status !== 'needs_review' ||
      row.reserved_bytes !== 16777216 ||
      !!row.abandoned_intent ||
      row.recipe !== recipe ||
      row.reason_code !== 'PROCESSING_IO_UNCERTAIN' ||
      row.storage_node_id !== 'primary' ||
      row.lease_epoch !== value.expectedLeaseEpoch
    )
      throw bad();
    const slots = (
      await this.db
        .prepare(
          'SELECT kind,object_key,max_bytes FROM image_processing_outputs WHERE job_id=? ORDER BY kind',
        )
        .bind(row.id)
        .all<{ kind: string; object_key: string; max_bytes: number }>()
    ).results;
    const scope = {
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      albumId: row.album_id,
    };
    const prefix =
      Object.values(scope).join('/') +
      '/' +
      row.id +
      '/derived/' +
      recipe +
      '/';
    if (
      slots.length !== 2 ||
      !slots.every(
        (s) =>
          ['thumbnail', 'preview'].includes(s.kind) &&
          s.object_key === prefix + s.kind + '.jpg' &&
          s.max_bytes === 8388608,
      )
    )
      throw bad();
    const base = new R2ProcessingObjectStore(this.bucket);
    let sourceWidth = row.width,
      sourceHeight = row.height;
    const decodedChecks = new Map<string, string>();
    const strictRead = async (key: string, max: number) => {
      if (key !== row.source_key && !slots.some((s) => s.object_key === key))
        throw bad();
      const head = await this.bucket.head(key);
      if (!head) throw new Error('PROCESSING_OBJECT_MISSING');
      if (
        !head.checksums.sha256 ||
        head.size < 1 ||
        head.size > max ||
        head.httpMetadata?.contentType !==
          (key === row.source_key ? row.mime : 'image/jpeg')
      )
        throw bad();
      const bytes = await base.read(scope, key, max);
      const checksum = await hash(bytes);
      if (
        bytes.length !== head.size ||
        checksum !== hex(head.checksums.sha256) ||
        (key === row.source_key && checksum !== row.checksum_sha256)
      )
        throw bad();
      if (key === row.source_key) {
        const header = inspectImageHeader(
          bytes.subarray(0, MAX_IMAGE_HEADER_BYTES),
          row.mime,
          bytes.length,
        );
        if (
          bytes.length !== row.byte_size ||
          header.width !== row.width ||
          header.height !== row.height ||
          isAnimatedOrMultiImage(bytes, row.mime)
        )
          throw bad();
        const orientation =
          row.mime === 'image/jpeg' ? jpegExifOrientation(bytes) : 1;
        sourceWidth =
          orientation >= 5 && orientation <= 8 ? row.height : row.width;
        sourceHeight =
          orientation >= 5 && orientation <= 8 ? row.width : row.height;
      } else {
        const header = inspectImageHeader(
          bytes.subarray(0, MAX_IMAGE_HEADER_BYTES),
          'image/jpeg',
          bytes.length,
        );
        const edge = key.endsWith('/thumbnail.jpg') ? 320 : 2048;
        if (
          !artifactDimensionsMatch(
            header.width,
            header.height,
            sourceWidth,
            sourceHeight,
            edge,
          )
        )
          throw bad();
        if ((await hash(privateJpeg(new Uint8Array(bytes)))) !== checksum)
          throw bad();
      }
      if (decodedChecks.get(key) === checksum) return bytes;
      // Force actual image decode of the original and occupied slots, not merely header inspection.
      const decoded = await this.images
        .input(new Blob([new Uint8Array(bytes)]).stream())
        .transform({ width: 1, height: 1, fit: 'scale-down' })
        .output({ format: 'image/jpeg', quality: 82, anim: false });
      const response = decoded.response();
      if (!response.ok || !response.body) throw bad();
      const reader = response.body.getReader();
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 65536) throw bad();
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      if (!size) throw bad();
      decodedChecks.set(key, checksum);
      return bytes;
    };
    // Confirm source/object integrity before consuming the one-shot command; never modify either.
    try {
      await strictRead(row.source_key, row.byte_size);
      for (const slot of slots) {
        try {
          await strictRead(slot.object_key, slot.max_bytes);
        } catch (e) {
          if (
            !(e instanceof Error) ||
            e.message !== 'PROCESSING_OBJECT_MISSING'
          )
            throw e;
        }
      }
    } catch {
      throw bad();
    }
    const token = crypto.randomUUID();
    try {
      await this.db
        .prepare(
          "INSERT INTO processing_recovery_commands(job_id,actor_id,session_id,photo_id,version_id,expected_epoch,lease_token,lease_until_ms,created_at_ms) VALUES(?,?,?,?,?,?,?,CAST(unixepoch('subsec')*1000 AS INTEGER)+30000,CAST(unixepoch('subsec')*1000 AS INTEGER))",
        )
        .bind(
          row.id,
          this.actor,
          this.session,
          photoId,
          versionId,
          value.expectedLeaseEpoch,
          token,
        )
        .run();
    } catch {
      // Lost acknowledgement can only execute if this invocation owns the exact live token.
      const existing = await this.db
        .prepare(
          'SELECT lease_token FROM processing_recovery_commands WHERE job_id=? AND actor_id=? AND expected_epoch=?',
        )
        .bind(row.id, this.actor, value.expectedLeaseEpoch)
        .first<{ lease_token: string }>();
      if (!existing) throw bad();
      if (existing.lease_token !== token) return receipt();
    }
    const repo = new D1ImageProcessingRepository(this.db, {
      processorVersion: recipe,
    });
    const claim = await repo.readClaim(row.id, token);
    if (!claim) {
      await settleExpiredProcessingRecovery(this.db, row.id);
      return receipt();
    }
    const assertLease = async (c: ProcessingJobClaim) => {
      const check = await this.db
        .prepare(
          "SELECT 1 FROM processing_recovery_commands rc JOIN image_processing_jobs j ON j.id=rc.job_id AND j.status='running' AND j.lease_token=rc.lease_token AND j.lease_epoch=rc.expected_epoch+1 AND j.lease_until_ms>unixepoch('subsec')*1000 JOIN photo_assets a ON a.id=rc.job_id AND a.asset_kind='original' AND a.state='private' JOIN photo_version_heads h ON h.photo_id=rc.photo_id AND h.version_id=rc.version_id JOIN photos p ON p.id=a.photo_id JOIN albums al ON al.id=p.album_id AND al.workspace_id=p.workspace_id AND al.project_id=p.project_id JOIN projects pr ON pr.id=p.project_id AND pr.workspace_id=p.workspace_id JOIN workspaces w ON w.id=p.workspace_id JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1 AND o.user_id=rc.actor_id JOIN storage_nodes n ON n.id=a.storage_node_id AND n.id='primary' AND n.provider='r2' AND n.bucket_name='PRIMARY_STORAGE' AND n.credential_ref='binding:PRIMARY_STORAGE' AND n.status='active' WHERE rc.job_id=? AND rc.lease_token=? AND rc.expected_epoch+1=? AND a.photo_id=rc.photo_id AND a.version_id=rc.version_id AND al.state NOT IN('archived','deleting','deleted') AND pr.status NOT IN('archived','deleting','deleted')",
        )
        .bind(c.jobId, c.leaseToken, c.leaseEpoch)
        .first();
      if (!check) throw new ProcessingFailure('PROCESSING_LEASE_LOST');
    };
    const objects = {
      read: (_scope: typeof scope, key: string, max: number) =>
        strictRead(key, max),
      putIfAbsent: async (
        _scope: typeof scope,
        key: string,
        bytes: Uint8Array,
        mime: 'image/jpeg',
      ) => {
        await assertLease(claim);
        if (!slots.some((s) => s.object_key === key)) throw bad();
        return base.putIfAbsent(scope, key, bytes, mime);
      },
    };
    let acquired = false;
    await runImageProcessingJob({
      jobId: row.id,
      singleAttempt: true,
      objects,
      processor: browserFirstProcessor(this.db, this.images, row.id, objects),
      jobs: {
        claim: async (id) => {
          if (acquired || id !== claim.jobId) return null;
          acquired = true;
          return claim;
        },
        assertLease,
        complete: async (c, outputs) => {
          await assertLease(c);
          return repo.complete(c, outputs);
        },
        fail: (c, reason) => repo.fail(c, reason, true),
      },
    });
    await settleExpiredProcessingRecovery(this.db, row.id);
    return receipt();
  }
}
