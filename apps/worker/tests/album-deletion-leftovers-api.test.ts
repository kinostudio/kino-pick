import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { test } from 'vitest';
import { D1ContentRepository } from '../src/content';
import { D1UploadRepository } from '../src/uploads';
import { R2StorageAdapter } from '../src/r2-storage';
import {
  advanceDeletingAlbum,
  D1ManualAlbumDeletion,
} from '../src/manual-album-deletion';
import { D1ImageProcessingRepository } from '../src/processing-jobs';
import { D1ProcessingReviewRepository } from '../src/processing-review';
import { R2ProcessingReviewStore } from '../src/processing-review-storage';
import { R2ProcessingObjectStore } from '../../../packages/image-processing/src/r2-processing-store';
import { LocalSharpImageProcessor } from '../../../packages/image-processing/src/local-sharp';
import { runImageProcessingJob } from '../../../packages/image-processing/src/durable-runner';
// @ts-expect-error untyped shared .mjs fixture
import { pngWithDimensions } from './image-fixtures.mjs';

test('0075 deletes an album left with a failed thumbnail and a dead upload, releasing their space', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'deletion-leftovers',
          modules: true,
          script:
            'export default {fetch(){return new Response(null,{status:404})}}',
          compatibilityDate: '2026-10-23',
          compatibilityFlags: ['nodejs_compat'],
          d1Databases: { DB: 'deletion-leftovers' },
          r2Buckets: { BUCKET: 'deletion-leftovers' },
        },
      ],
    }),
  );
  try {
    const db = await mf.getD1Database('DB', 'deletion-leftovers');
    const bucket = (await mf.getR2Bucket(
      'BUCKET',
      'deletion-leftovers',
    )) as unknown as R2Bucket;
    const files = (await readdir(resolve('apps/worker/migrations')))
      .filter((f) => /^\d{4}_.+\.sql$/u.test(f))
      .sort();
    assert.ok(files.includes('0075_album_deletion_leftovers.sql'));
    for (const file of files)
      await db.batch(
        unstable_splitSqlQuery(
          await readFile(resolve('apps/worker/migrations', file), 'utf8'),
        ).map((s) => db.prepare(s)),
      );
    const actor = randomUUID(),
      session = randomUUID(),
      workspace = randomUUID();
    await db
      .prepare(
        'INSERT INTO owner_bootstrap(id,user_id,github_subject) VALUES(1,?,?)',
      )
      .bind(actor, randomUUID())
      .run();
    await db
      .prepare(
        'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
      )
      .bind(
        session,
        randomUUID(),
        actor,
        Date.now() + 3600000,
        Date.now(),
        Date.now(),
      )
      .run();
    await db
      .prepare(
        'INSERT INTO workspace_commands(actor_id,request_id,session_id,name,workspace_id) VALUES(?,?,?,?,?)',
      )
      .bind(actor, randomUUID(), session, '刪除殘留驗收', workspace)
      .run();
    const content = new D1ContentRepository(db, actor, session);
    const project = await content.createProject({
      workspaceId: workspace,
      name: '殘留',
      requestId: randomUUID(),
    });
    const album = await content.createAlbum(project.id, {
      name: '失敗縮圖與斷線上傳',
      requestId: randomUUID(),
    });
    const storage = new R2StorageAdapter(bucket);
    const uploads = new D1UploadRepository(db, actor, session, storage);
    const deletion = new D1ManualAlbumDeletion(
      db,
      storage,
      actor,
      session,
      new D1ProcessingReviewRepository(
        db,
        () => new R2ProcessingReviewStore(bucket),
        actor,
        session,
      ),
    );
    const credentials = {
      accountId: 'a'.repeat(32),
      accessKeyId: 'synthetic-only',
      secretAccessKey: 'synthetic-only-secret',
      bucketName: 'deletion-leftovers',
    };
    const put = async (id: string, bytes: Buffer, digest: string) => {
      await uploads.authorize(id, { requestId: randomUUID() }, credentials);
      const row = await db
        .prepare('SELECT object_key FROM upload_sessions WHERE id=?')
        .bind(id)
        .first<{ object_key: string }>();
      assert.ok(
        await bucket.put(row!.object_key, bytes, {
          httpMetadata: { contentType: 'image/png' },
          sha256: Buffer.from(digest, 'hex'),
        }),
      );
      return row!.object_key;
    };
    const reserve = async (name: string, bytes: Buffer) => {
      const digest = createHash('sha256').update(bytes).digest('hex');
      const session = await uploads.reserve({
        workspaceId: workspace,
        projectId: project.id,
        albumId: album.id,
        originalFilename: name,
        expectedBytes: bytes.length,
        contentType: 'image/png',
        sha256: digest,
        requestId: randomUUID(),
      });
      return { id: session.id, digest };
    };
    const usage = async () =>
      db
        .prepare(
          'SELECT used_bytes,reserved_bytes FROM workspace_storage_usage WHERE workspace_id=?',
        )
        .bind(workspace)
        .first<{ used_bytes: number; reserved_bytes: number }>();

    // 1. A photo whose thumbnail fails for good: needs_review holds 16 MiB.
    const corrupt: Buffer = pngWithDimensions(48, 24);
    const failed = await reserve('corrupt.png', corrupt);
    await put(failed.id, corrupt, failed.digest);
    const completed = (await uploads.complete(failed.id, {
      requestId: randomUUID(),
    })) as { assetId: string };
    assert.equal(
      (
        await runImageProcessingJob({
          jobId: completed.assetId,
          jobs: new D1ImageProcessingRepository(db),
          objects: new R2ProcessingObjectStore(bucket),
          processor: new LocalSharpImageProcessor(),
        })
      ).status,
      'needs_review',
    );

    // 2. An upload whose file reached storage but whose completion never
    // arrived; it expired over an hour ago, so the old rule blocked forever.
    const dead = await reserve('dead.png', corrupt);
    const deadKey = await put(dead.id, corrupt, dead.digest);
    const past = Date.now() - 2 * 3600000;
    // shortcut: test fixture lifts two immutability guards only to backdate
    // the deadlines (real rows in production expired a day ago), then restores them.
    const guards = (
      await db
        .prepare(
          "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name IN('upload_sessions','upload_authorizations') AND sql LIKE '%BEFORE UPDATE%'",
        )
        .all<{ name: string; sql: string }>()
    ).results;
    assert.ok(guards.length >= 2);
    await db.batch([
      ...guards.map((g: { name: string; sql: string }) =>
        db.prepare(`DROP TRIGGER "${g.name}"`),
      ),
      db
        .prepare(
          'UPDATE upload_sessions SET created_at_ms=?1-900000,expires_at_ms=?1 WHERE id=?2',
        )
        .bind(past, dead.id),
      db
        .prepare(
          'UPDATE upload_authorizations SET expires_at_ms=? WHERE upload_session_id IN(?,?)',
        )
        .bind(past, dead.id, failed.id),
      ...guards.map((g: { name: string; sql: string }) => db.prepare(g.sql)),
    ]);
    // The scheduled sweep cannot fence it: the object is occupied.
    assert.equal(
      await storage.fenceIfAbsent(
        {
          workspaceId: workspace,
          projectId: project.id,
          albumId: album.id,
        },
        deadKey,
        dead.id,
      ),
      'occupied',
    );

    const before = await deletion.preview(album.id);
    assert.deepEqual(before.preview.blockers, []);
    assert.equal(before.preview.reviewJobs, 1);
    assert.equal(before.preview.staleUploads, 1);
    const reservedBefore = (await usage())!.reserved_bytes;

    const intent = {
      requestId: randomUUID(),
      expectedRevision: before.album.revision,
      confirmationName: before.album.name,
      inventoryCount: before.preview.assetCount,
      bytesBefore: before.preview.totalBytes,
      confirmPermanent: true as const,
    };
    let state = await deletion.start(album.id, intent);
    for (let round = 0; !state.job && round < 5; round++)
      state = await deletion.start(album.id, intent);
    // The user leaves; the cron finishes the job under the starting session.
    for (
      let round = 0;
      state.job?.status !== 'completed' && round < 5;
      round++
    ) {
      await advanceDeletingAlbum(db, () => storage);
      state = await deletion.preview(album.id);
    }
    assert.equal(state.job?.status, 'completed');
    assert.equal(state.preview.reviewJobs, 0);
    assert.equal(state.preview.staleUploads, 0);

    const job = await db
      .prepare(
        'SELECT status,reserved_bytes FROM image_processing_jobs WHERE id=?',
      )
      .bind(completed.assetId)
      .first<{ status: string; reserved_bytes: number }>();
    assert.deepEqual(job, { status: 'abandoned', reserved_bytes: 0 });
    assert.equal(
      (
        await db
          .prepare('SELECT status FROM upload_sessions WHERE id=?')
          .bind(dead.id)
          .first<{ status: string }>()
      )?.status,
      'expired',
    );
    const deadObject = await bucket.head(deadKey);
    assert.equal(deadObject?.size, 0);
    assert.equal(deadObject?.customMetadata?.kinoUploadFence, dead.id);
    const after = (await usage())!;
    assert.equal(after.used_bytes, 0);
    // Releases the dead upload reservation plus the 16 MiB thumbnail hold.
    assert.equal(
      reservedBefore - after.reserved_bytes,
      corrupt.length + 16777216,
    );
    assert.equal(
      (await db.prepare('PRAGMA foreign_key_check').all()).results.length,
      0,
    );
  } finally {
    await mf.dispose();
  }
}, 120000);
