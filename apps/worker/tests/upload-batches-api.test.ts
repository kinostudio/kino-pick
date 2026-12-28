import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { test } from 'vitest';
import { D1ContentRepository } from '../src/content';
import { D1GalleryRepository } from '../src/gallery';
import { D1WorkspaceRepository } from '../src/workspaces';
import {
  D1UploadBatches,
  settleExpiredUploadBatches,
} from '../src/upload-batches';

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('batch upload: 20 photos in one commit, cron settles a half-finished batch', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'upload-batches',
          modules: true,
          script:
            'export default {fetch(){return new Response(null,{status:404})}}',
          compatibilityDate: '2026-10-23',
          compatibilityFlags: ['nodejs_compat'],
          d1Databases: { DB: 'upload-batches' },
          r2Buckets: { BUCKET: 'upload-batches' },
        },
      ],
    }),
  );
  try {
    const raw = await mf.getD1Database('DB', 'upload-batches');
    const bucket = (await mf.getR2Bucket(
      'BUCKET',
      'upload-batches',
    )) as unknown as R2Bucket;
    const files = (await readdir(resolve('apps/worker/migrations')))
      .filter((f) => /^\d{4}_.+\.sql$/u.test(f))
      .sort();
    assert.ok(files.includes('0076_batch_uploads.sql'));
    for (const file of files)
      await raw.batch(
        unstable_splitSqlQuery(
          await readFile(resolve('apps/worker/migrations', file), 'utf8'),
        ).map((s) => raw.prepare(s)),
      );

    // Count every row the code under test writes.
    let written = 0;
    const real = new WeakMap<object, D1PreparedStatement>();
    const counted = (statement: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(statement, {
        get(target, key) {
          if (key === 'bind')
            return (...values: unknown[]) => {
              const bound = target.bind(...values);
              const wrapped = counted(bound);
              real.set(wrapped, bound);
              return wrapped;
            };
          if (key === 'run')
            return async () => {
              const r = await target.run();
              written += r.meta.rows_written ?? 0;
              return r;
            };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    const db = new Proxy(raw, {
      get(target, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(
              statements.map((s) => real.get(s) ?? s),
            );
            for (const r of results) written += r.meta.rows_written ?? 0;
            return results;
          };
        if (key === 'prepare')
          return (query: string) => counted(target.prepare(query));
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const actor = randomUUID(),
      session = randomUUID();
    await raw
      .prepare(
        'INSERT INTO owner_bootstrap(id,user_id,github_subject) VALUES(1,?,?)',
      )
      .bind(actor, randomUUID())
      .run();
    await raw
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
    const workspace = await new D1WorkspaceRepository(
      raw,
      actor,
      session,
    ).create({ name: '批次上傳', requestId: randomUUID() }, true);
    const content = new D1ContentRepository(raw, actor, session);
    const project = await content.createProject({
      workspaceId: workspace.id,
      name: '批次',
      requestId: randomUUID(),
    });
    const album = await content.createAlbum(project.id, {
      name: '二十張',
      requestId: randomUUID(),
    });
    const batches = new D1UploadBatches(db, bucket, actor, session);
    const credentials = {
      accountId: 'a'.repeat(32),
      accessKeyId: 'synthetic-only',
      secretAccessKey: 'synthetic-only-secret',
      bucketName: 'upload-batches',
    };
    const makeItem = (n: number) => {
      const original = randomBytes(2000 + n),
        thumbnail = randomBytes(300 + n),
        preview = randomBytes(900 + n);
      return {
        files: { original, thumbnail, preview },
        body: {
          originalFilename: `IMG_${String(n).padStart(4, '0')}.jpg`,
          bytes: original.length,
          contentType: 'image/jpeg' as const,
          sha256: sha(original),
          width: 6000,
          height: 4000,
          thumbnail: {
            bytes: thumbnail.length,
            sha256: sha(thumbnail),
            width: 320,
            height: 213,
          },
          preview: {
            bytes: preview.length,
            sha256: sha(preview),
            width: 2048,
            height: 1365,
          },
        },
      };
    };
    const keyOf = (url: string) =>
      decodeURIComponent(new URL(url).pathname.split('/').slice(2).join('/'));
    type Reserved = Awaited<ReturnType<typeof batches.reserve>>;
    const put = async (
      reserved: Reserved['items'][number],
      files: ReturnType<typeof makeItem>['files'],
    ) => {
      for (const kind of ['original', 'thumbnail', 'preview'] as const)
        await bucket.put(keyOf(reserved[kind].url), files[kind], {
          sha256: Buffer.from(sha(files[kind]), 'hex'),
        });
    };
    const usage = () =>
      raw
        .prepare(
          'SELECT used_bytes,reserved_bytes FROM workspace_storage_usage WHERE workspace_id=?',
        )
        .bind(workspace.id)
        .first<{ used_bytes: number; reserved_bytes: number }>();

    // 1. Reserve 20, upload 19, commit refuses while URLs are still valid.
    const items = Array.from({ length: 20 }, (_, i) => makeItem(i));
    const total = items.reduce(
      (s, i) =>
        s +
        i.files.original.length +
        i.files.thumbnail.length +
        i.files.preview.length,
      0,
    );
    written = 0;
    const reserved = await batches.reserve(
      album.id,
      {
        workspaceId: workspace.id,
        projectId: project.id,
        items: items.map((i) => i.body),
      },
      credentials,
    );
    const reserveRows = written;
    assert.equal(reserved.items.length, 20);
    assert.equal((await usage())!.reserved_bytes, total);
    for (const [i, item] of items.entries())
      if (i < 19) await put(reserved.items[i]!, item.files);
    await assert.rejects(
      batches.commit(reserved.batchId),
      /UPLOAD_BATCH_INCOMPLETE/,
    );

    // 2. The last file arrives; one commit registers all 20.
    await put(reserved.items[19]!, items[19]!.files);
    written = 0;
    const committed = await batches.commit(reserved.batchId);
    const commitRows = written;
    assert.deepEqual(committed, {
      batchId: reserved.batchId,
      status: 'committed',
      committedCount: 20,
    });
    assert.deepEqual(await usage(), { used_bytes: total, reserved_bytes: 0 });
    // Replaying the commit is a no-op.
    assert.equal((await batches.commit(reserved.batchId)).committedCount, 20);

    // 3. The existing gallery reads them as finished photos with thumbnails.
    const gallery = new D1GalleryRepository(raw, actor, session);
    const listed = (await gallery.list(album.id)) as unknown as {
      photos: Array<{
        id: string;
        versionId: string;
        thumbnailUrl: string | null;
      }>;
    };
    assert.equal(listed.photos.length, 20);
    assert.ok(listed.photos.every((p) => p.thumbnailUrl));
    const locators: Array<{ id: number; resource_id: string }> = (
      await raw
        .prepare(
          "SELECT l.id, l.resource_id FROM content_link_ids l JOIN photos p ON p.id=l.resource_id WHERE l.kind='photo' AND p.album_id=?",
        )
        .bind(album.id)
        .all<{ id: number; resource_id: string }>()
    ).results;
    assert.equal(locators.length, 20);
    assert.equal(new Set(locators.map((l) => l.id)).size, 20);
    assert.deepEqual(
      locators.map((l) => l.resource_id).sort(),
      listed.photos.map((p) => p.id).sort(),
    );
    const first = listed.photos[0]!;
    const thumb = await gallery.asset(first.id, first.versionId, 'thumbnail');
    assert.ok(await bucket.head(thumb.object_key));
    assert.equal(
      (await raw
        .prepare(
          "SELECT count(*) n FROM audit_events WHERE action='upload.batch_committed'",
        )
        .first<{ n: number }>())!.n,
      1,
    );

    // 4. A half-finished batch: cron registers the arrived photo after expiry
    //    and removes the partial one.
    const pair = [makeItem(100), makeItem(101)];
    const second = await batches.reserve(
      album.id,
      {
        workspaceId: workspace.id,
        projectId: project.id,
        items: pair.map((i) => i.body),
      },
      credentials,
    );
    await put(second.items[0]!, pair[0]!.files);
    const partialKey = keyOf(second.items[1]!.original.url);
    await bucket.put(partialKey, pair[1]!.files.original, {
      sha256: Buffer.from(sha(pair[1]!.files.original), 'hex'),
    });
    await settleExpiredUploadBatches(raw, bucket, Date.now() + 11 * 60_000);
    const settled = await raw
      .prepare('SELECT status,committed_count FROM upload_batches WHERE id=?')
      .bind(second.batchId)
      .first<{ status: string; committed_count: number }>();
    assert.deepEqual(settled, { status: 'committed', committed_count: 1 });
    assert.equal(await bucket.head(partialKey), null);
    const pairBytes = (f: ReturnType<typeof makeItem>['files']) =>
      f.original.length + f.thumbnail.length + f.preview.length;
    assert.deepEqual(await usage(), {
      used_bytes: total + pairBytes(pair[0]!.files),
      reserved_bytes: 0,
    });

    // 4b. The browser gives up on a failed photo: partial commit registers the
    //     arrived one immediately instead of waiting for URL expiry.
    const third = [makeItem(200), makeItem(201)];
    const thirdBatch = await batches.reserve(
      album.id,
      {
        workspaceId: workspace.id,
        projectId: project.id,
        items: third.map((i) => i.body),
      },
      credentials,
    );
    await put(thirdBatch.items[0]!, third[0]!.files);
    assert.deepEqual(
      await batches.commit(thirdBatch.batchId, Date.now(), true),
      { batchId: thirdBatch.batchId, status: 'committed', committedCount: 1 },
    );
    assert.deepEqual(await usage(), {
      used_bytes:
        total + pairBytes(pair[0]!.files) + pairBytes(third[0]!.files),
      reserved_bytes: 0,
    });

    // 5. Another owner cannot commit someone else's batch.
    await assert.rejects(
      new D1UploadBatches(raw, bucket, randomUUID(), session).commit(
        second.batchId,
      ),
      /NOT_FOUND/,
    );
    assert.equal(
      (await raw.prepare('PRAGMA foreign_key_check').all()).results.length,
      0,
    );
    const report = `reserve=${reserveRows} commit=${commitRows} perPhoto=${((reserveRows + commitRows) / 20).toFixed(1)}`;
    if (process.env.MEASURE_OUT)
      await writeFile(process.env.MEASURE_OUT, report);
    // The verified pre-0077 batch used reserve=5, commit=940. The new
    // immutable locator adds exactly three writes per photo (table, unique
    // index and AUTOINCREMENT sequence). Retain the original budget and
    // additionally cap total writes at that measured baseline + locator cost.
    const locatorWrites = locators.length * 3;
    assert.ok((reserveRows + commitRows - locatorWrites) / 20 < 50, report);
    assert.ok(reserveRows + commitRows <= 945 + locatorWrites, report);
  } finally {
    await mf.dispose();
  }
}, 120000);
