import { applyMigration } from './apply-migration.mjs';
import { createServer } from 'node:http';
import { chromium, expect } from '@playwright/test';
import { unstable_splitSqlQuery } from 'wrangler';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { makeSignature } from 'better-auth/crypto';
import sharp from 'sharp';
import { D1UploadRepository } from '../src/uploads.ts';
import { R2StorageAdapter } from '../src/r2-storage.ts';
import { D1ImageProcessingRepository } from '../src/processing-jobs.ts';
import { D1ProcessingReviewRepository } from '../src/processing-review.ts';
import { runImageProcessingJob } from '../../../packages/image-processing/src/durable-runner.ts';
import { R2ProcessingObjectStore } from '../../../packages/image-processing/src/r2-processing-store.ts';
import { LocalSharpImageProcessor } from '../../../packages/image-processing/src/local-sharp.ts';
import { CloudflareImagesProcessor } from '../../../packages/image-processing/src/cloudflare-images.ts';
const oldRecipe = 'local-sharp-0.35.5-v1',
  cloudRecipe = 'cloudflare-images-jpeg-82-v1';
const base = 'http://127.0.0.1:8798',
  owner = randomUUID(),
  sid = randomUUID(),
  token = randomUUID();
const secret =
  'processing-recipes-isolated-test-secret-at-least-forty-characters';
const bindings = {
  APP_ENV: 'local',
  APP_URL: base,
  REGISTRATION_MODE: 'closed',
  STORAGE_AUTODELETE_ENABLED: 'false',
  STORAGE_RETENTION_DRY_RUN: 'true',
  MULTI_ACCOUNT_STORAGE_ENABLED: 'false',
  DIRECT_UPLOAD_ENABLED: 'true',
  GUEST_EXCHANGE_ENABLED: 'true',
  GUEST_INVITE_ISSUANCE_ENABLED: 'true',
  GUEST_DOWNLOADS_ENABLED: 'true',
  PHOTO_VERSIONS_ENABLED: 'true',
  PHOTO_VERSION_UPLOADS_ENABLED: 'true',
  BETTER_AUTH_SECRET: secret,
  R2_ACCOUNT_ID: 'a'.repeat(32),
  R2_ACCESS_KEY_ID: 'synthetic-test-access',
  R2_SECRET_ACCESS_KEY: 'synthetic-test-not-real-secret',
  R2_BUCKET_NAME: 'processing-recipes-isolated',
};
const mf = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      {
        name: 'app',
        modules: true,
        scriptPath: resolve('.build/index.js'),
        compatibilityDate: '2026-10-23',
        compatibilityFlags: ['nodejs_compat'],
        bindings,
        d1Databases: { DB: 'processing-recipes-isolated' },
        r2Buckets: { PRIMARY_STORAGE: 'processing-recipes-isolated' },
        assets: {
          directory: resolve('.static'),
          binding: 'ASSETS',
          run_worker_first: true,
          routerConfig: {
            has_user_worker: true,
            invoke_user_worker_ahead_of_assets: true,
          },
        },
      },
    ],
  }),
);
const hash = (x) => createHash('sha256').update(x).digest('hex');
const flat = (s) =>
  s
    .split(/\r?\n/)
    .filter((x) => x.trim() && !x.trim().startsWith('--'))
    .join(' ');
const checks = [];
async function check(label, run) {
  await run();
  checks.push(label);
  console.log('passed: ' + label);
}
try {
  const db = await mf.getD1Database('DB', 'app'),
    storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  for (const name of (await readdir('migrations'))
    .filter((x) => /^\d{4}.*\.sql$/.test(x) && x < '0055')
    .sort())
    await db.exec(flat(await readFile('migrations/' + name, 'utf8')));
  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'processing-recipes-test')
    .run();
  const now = Date.now();
  await db
    .prepare(
      'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    )
    .bind(sid, token, owner, now + 3600000, now, now)
    .run();
  const cookie =
    'kino-owner.session_token=' +
    encodeURIComponent(token + '.' + (await makeSignature(token, secret)));
  const headers = {
    Cookie: cookie,
    Origin: base,
    'Content-Type': 'application/json',
    'X-Kino-Expected-Actor': owner,
  };
  const request = (path, init = {}) => mf.dispatchFetch(base + path, init);
  const post = async (path, body, status = 200) => {
    const response = await request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const { workspace } = await post(
    '/api/v1/workspaces',
    {
      name: 'Recipe upgrade fixture',
      requestId: randomUUID(),
    },
    201,
  );
  const { project } = await post(
    '/api/v1/projects',
    {
      workspaceId: workspace.id,
      name: 'Recipe upgrade fixture',
      requestId: randomUUID(),
    },
    201,
  );
  const fixture = {
    workspaceId: workspace.id,
    projectId: project.id,
    albumId: randomUUID(),
  };
  await db
    .prepare(
      "INSERT INTO albums(id,workspace_id,project_id,name,state) VALUES(?,?,?,?,'active')",
    )
    .bind(
      fixture.albumId,
      fixture.workspaceId,
      fixture.projectId,
      'Recipe upgrade album',
    )
    .run();
  // Seed schema54 through its primary-only repository; current HTTP admission requires schema65.
  let seedingSchema54 = true;
  const legacyUploads = new D1UploadRepository(
    db,
    owner,
    sid,
    new R2StorageAdapter(storage),
  );
  const source = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: '#28647a' },
  })
    .png()
    .toBuffer();
  async function init(expectedBytes = source.length) {
    const body = {
      workspaceId: fixture.workspaceId,
      projectId: fixture.projectId,
      albumId: fixture.albumId,
      originalFilename: randomUUID() + '.png',
      expectedBytes,
      contentType: 'image/png',
      sha256: hash(source),
      requestId: randomUUID(),
    };
    if (seedingSchema54) return legacyUploads.reserve(body);
    return (await post('/api/v1/uploads/init', body, 201)).uploadSession;
  }
  async function upload() {
    const session = await init();
    await post('/api/v1/uploads/' + session.id + '/authorize', {
      requestId: randomUUID(),
    });
    const row = await db
      .prepare('SELECT object_key FROM upload_sessions WHERE id=?')
      .bind(session.id)
      .first();
    await storage.put(row.object_key, source, {
      onlyIf: { etagDoesNotMatch: '*' },
      httpMetadata: { contentType: 'image/png' },
      sha256: hash(source),
    });
    await post('/api/v1/uploads/' + session.id + '/complete', {
      requestId: randomUUID(),
    });
    return db
      .prepare(
        "SELECT a.id,a.photo_id,a.version_id FROM photo_assets a WHERE a.object_key=? AND a.asset_kind='original'",
      )
      .bind(row.object_key)
      .first();
  }
  const jobs = new D1ImageProcessingRepository(db);
  const review = await upload();
  const claim = await jobs.claim(review.id);
  await jobs.fail(claim, 'PROCESSING_CONTENT_INVALID', true);
  await post(
    `/api/v1/photos/${review.photo_id}/versions/${review.version_id}/processing-review/abandon`,
    {
      expectedLeaseEpoch: claim.leaseEpoch,
      confirmAbandon: true,
      requestId: randomUUID(),
    },
  );
  const queued = await upload();
  const tables = (
    await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
      )
      .all()
  ).results.map((x) => x.name);
  async function snapshot() {
    const rows = {};
    for (const name of tables) {
      const values = (await db.prepare('SELECT * FROM "' + name + '"').all())
        .results;
      rows[name] = hash(
        JSON.stringify(values.map((x) => JSON.stringify(x)).sort()),
      );
    }
    return rows;
  }
  const before = await snapshot();
  const triggers = (
    await db
      .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'")
      .all()
  ).results;
  const migration = await readFile(
    'migrations/0055_processing_recipes.sql',
    'utf8',
  );
  await check(
    'populated native D1 upgrade preserves every existing table row and FK',
    async () => {
      for (const table of [
        'processing_review_commands',
        'owner_external_intents',
      ])
        assert.ok(
          (await db.prepare('SELECT count(*) n FROM ' + table).first()).n > 0,
          table + ' populated',
        );
      const statements = unstable_splitSqlQuery(migration);
      await assert.rejects(
        db.batch([
          ...statements.map((sql) => db.prepare(sql)),
          db.prepare('SELECT * FROM intentionally_missing_migration_table'),
        ]),
      );
      assert.deepEqual(await snapshot(), before);
      assert.equal(
        await db
          .prepare(
            "SELECT name FROM sqlite_master WHERE name='workspace_image_processing_policies'",
          )
          .first(),
        null,
      );
      await applyMigration(db, migration);
      assert.deepEqual(await snapshot(), before);
      assert.deepEqual(
        (await db.prepare('PRAGMA foreign_key_check').all()).results,
        [],
      );
      const after = new Map(
        (
          await db
            .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'")
            .all()
        ).results.map((x) => [x.name, x.sql]),
      );
      for (const t of triggers)
        if (
          ![
            'processing_original_outbox',
            'processing_job_insert_guard',
          ].includes(t.name)
        )
          assert.equal(
            flat(after.get(t.name) ?? '')
              .replace(/\s+/g, ' ')
              .trim(),
            t.sql.replace(/\s+/g, ' ').trim(),
            t.name,
          );
      for (const view of [
        'guest_comment_eligible_versions',
        'guest_annotation_eligible_versions',
      ])
        await db.prepare('SELECT count(*) n FROM ' + view).first();
    },
  );
  const namespaceMigration = await readFile(
    'migrations/0056_processing_policy_and_retry_guards.sql',
    'utf8',
  );
  await applyMigration(db, namespaceMigration);
  for (const name of (await readdir('migrations'))
    .filter(
      (name) => /^\d{4}.*\.sql$/.test(name) && Number(name.slice(0, 4)) > 56,
    )
    .sort())
    await applyMigration(db, await readFile('migrations/' + name, 'utf8'));
  seedingSchema54 = false;
  assert.ok(
    await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name='storage_pending_derivative_capacity'",
      )
      .first(),
  );

  const policyPath =
    '/api/v1/workspaces/' + fixture.workspaceId + '/image-processing-policy';
  const change = (recipe, revision, requestId = randomUUID(), status = 200) =>
    post(policyPath, { recipe, expectedRevision: revision, requestId }, status);
  await check(
    'default Sharp survives upgrade and finishes existing queued work',
    async () => {
      const r = await request(policyPath, { headers });
      assert.equal(r.status, 200);
      assert.equal((await r.json()).recipe, oldRecipe);
      const caps = await request(
        '/api/v1/workspaces/' + fixture.workspaceId + '/upload-capabilities',
        { headers },
      );
      assert.equal(caps.status, 200);
      assert.equal((await caps.json()).maxBrowserBytes, 64 * 1024 * 1024);

      assert.equal(
        (
          await runImageProcessingJob({
            jobId: queued.id,
            jobs,
            objects: new R2ProcessingObjectStore(storage),
            processor: new LocalSharpImageProcessor(),
          })
        ).status,
        'succeeded',
      );
    },
  );
  const policyId = randomUUID();
  await check(
    'authorized policy is revisioned, replay stable and tenant scoped',
    async () => {
      const receipt = await change(cloudRecipe, 0, policyId);
      assert.equal(receipt.revision, 1);
      const capsPath =
        '/api/v1/workspaces/' + fixture.workspaceId + '/upload-capabilities';
      const caps = await request(capsPath, { headers });
      assert.equal(caps.status, 200);
      assert.equal(caps.headers.get('cache-control'), 'private, no-store');
      const capValue = await caps.json();
      assert.equal(capValue.maxBrowserBytes, 16 * 1024 * 1024);
      assert.equal(capValue.enabled, false); // Native fixture intentionally has cloud processing OFF.
      assert.equal((await request(capsPath)).status, 401);
      assert.equal(
        (
          await request(
            '/api/v1/workspaces/' + randomUUID() + '/upload-capabilities',
            { headers },
          )
        ).status,
        404,
      );
      assert.equal(
        (
          await request(capsPath + '?workspaceId=' + fixture.workspaceId, {
            headers,
          })
        ).status,
        400,
      );
      assert.equal(
        (await request(capsPath + '?unexpected=1', { headers })).status,
        400,
      );
      const legacyCaps = await request('/api/v1/uploads/capabilities', {
        headers,
      });
      assert.equal((await legacyCaps.json()).maxBrowserBytes, 64 * 1024 * 1024);

      const oldId = (
        await db
          .prepare(
            'SELECT request_id FROM workspace_commands WHERE actor_id=? LIMIT 1',
          )
          .bind(owner)
          .first()
      ).request_id;
      assert.equal(
        (await change(cloudRecipe, receipt.revision, oldId, 409)).error.code,
        'REQUEST_ID_CONFLICT',
      );
      assert.equal(
        (
          await post(
            '/api/v1/workspaces',
            { name: 'Blocked duplicate request', requestId: policyId },
            409,
          )
        ).error.code,
        'REQUEST_ID_CONFLICT',
      );

      assert.deepEqual(await change(cloudRecipe, 0, policyId), receipt);
      await change(oldRecipe, 0, randomUUID(), 409);
      await change(oldRecipe, 0, policyId, 409);
      const foreign = await request(
        '/api/v1/workspaces/' + randomUUID() + '/image-processing-policy',
        { headers },
      );
      assert.equal(foreign.status, 404);
      const anonymous = await request(policyPath);
      assert.equal(anonymous.status, 401);
    },
  );
  await check(
    'Cloudflare admission rejects over16MiB without reserving quota',
    async () => {
      const beforeUsage = await db
        .prepare(
          'SELECT used_bytes,reserved_bytes FROM workspace_storage_usage WHERE workspace_id=?',
        )
        .bind(fixture.workspaceId)
        .first();
      await post(
        '/api/v1/uploads/init',
        {
          workspaceId: fixture.workspaceId,
          projectId: fixture.projectId,
          albumId: fixture.albumId,
          originalFilename: 'large.png',
          expectedBytes: 16777217,
          contentType: 'image/png',
          sha256: hash(source),
          requestId: randomUUID(),
        },
        409,
      );
      assert.deepEqual(
        await db
          .prepare(
            'SELECT used_bytes,reserved_bytes FROM workspace_storage_usage WHERE workspace_id=?',
          )
          .bind(fixture.workspaceId)
          .first(),
        beforeUsage,
      );
    },
  );
  await check(
    'in-flight reservations prevent recipe switch; receipts remain immutable',
    async () => {
      const session = await init();
      await change(oldRecipe, 1, randomUUID(), 409);
      await post('/api/v1/uploads/' + session.id + '/cancel', {
        requestId: randomUUID(),
      });
      await change(oldRecipe, 1);
      await change(cloudRecipe, 2);
      const replay = await change(cloudRecipe, 0, policyId);
      assert.equal(replay.revision, 1);
      await assert.rejects(
        db
          .prepare(
            'UPDATE workspace_image_processing_policy_commands SET recipe=? WHERE actor_id=? AND request_id=?',
          )
          .bind(oldRecipe, owner, policyId)
          .run(),
        /IMMUTABLE_PROCESSING_POLICY_COMMAND/,
      );
      await assert.rejects(
        db
          .prepare(
            "INSERT INTO audit_events(event_id,actor_type,action,request_id) VALUES('forged','system','image_processing.policy_changed','forged')",
          )
          .run(),
        /PROCESSING_POLICY_AUDIT_INVALID/,
      );
    },
  );
  const cloud = await upload();
  await check(
    'new Cloudflare recipe and canonical slots preserve historical recipes',
    async () => {
      const record = await db
        .prepare('SELECT recipe FROM image_processing_jobs WHERE id=?')
        .bind(cloud.id)
        .first();
      assert.equal(record.recipe, cloudRecipe);
      const slots = (
        await db
          .prepare(
            'SELECT object_key FROM image_processing_outputs WHERE job_id=?',
          )
          .bind(cloud.id)
          .all()
      ).results;
      assert.equal(slots.length, 2);
      assert.ok(
        slots.every((x) =>
          x.object_key.includes('/derived/' + cloudRecipe + '/'),
        ),
      );
      assert.equal(
        (
          await db
            .prepare('SELECT recipe FROM image_processing_jobs WHERE id=?')
            .bind(queued.id)
            .first()
        ).recipe,
        oldRecipe,
      );
      assert.equal(await jobs.claim(cloud.id), null);
    },
  );
  // Provider is explicitly mocked in this native-D1 flow. Real binding proof is separate.
  const images = {
    async info(stream) {
      const bytes = Buffer.from(await new Response(stream).arrayBuffer());
      const m = await sharp(bytes).metadata();
      return {
        format: 'image/' + m.format,
        fileSize: bytes.length,
        width: m.width,
        height: m.height,
      };
    },
    input(stream) {
      return {
        transform(options) {
          return {
            async output() {
              const bytes = await sharp(
                Buffer.from(await new Response(stream).arrayBuffer()),
              )
                .rotate()
                .resize(options.width, options.height, {
                  fit: 'inside',
                  withoutEnlargement: true,
                })
                .jpeg({ quality: 82 })
                .toBuffer();
              return {
                response: () =>
                  new Response(bytes, {
                    headers: { 'Content-Type': 'image/jpeg' },
                  }),
              };
            },
          };
        },
      };
    },
  };
  const cfJobs = new D1ImageProcessingRepository(db, {
    processorVersion: cloudRecipe,
  });
  await check(
    'Cloudflare adapter durable finalization publishes both private derivatives and gallery',
    async () => {
      const outcome = await runImageProcessingJob({
        jobId: cloud.id,
        jobs: cfJobs,
        objects: new R2ProcessingObjectStore(storage),
        processor: new CloudflareImagesProcessor(images),
      });
      assert.equal(outcome.status, 'succeeded');
      const response = await request(
        '/api/v1/albums/' + fixture.albumId + '/photos',
        { headers },
      );
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json();
      assert.ok(JSON.stringify(body).includes(cloud.photo_id));
      assert.ok(!JSON.stringify(body).includes('/derived/'));
      const slots = (
        await db
          .prepare(
            'SELECT object_key FROM image_processing_outputs WHERE job_id=?',
          )
          .bind(cloud.id)
          .all()
      ).results;
      for (const slot of slots) {
        const obj = await storage.get(slot.object_key);
        assert.ok(obj);
        await sharp(Buffer.from(await obj.arrayBuffer()))
          .raw()
          .toBuffer();
      }
      await assert.rejects(
        db
          .prepare('UPDATE image_processing_jobs SET recipe=? WHERE id=?')
          .bind(oldRecipe, cloud.id)
          .run(),
        /IMMUTABLE|INVALID|PROCESSING/,
      );
      assert.deepEqual(
        (await db.prepare('PRAGMA foreign_key_check').all()).results,
        [],
      );
    },
  );
  await check(
    'Cloudflare review abandonment fences the immutable recipe-specific slots',
    async () => {
      const item = await upload();
      const claimed = await cfJobs.claim(item.id);
      assert.ok(claimed);
      await cfJobs.fail(claimed, 'PROCESSING_CONTENT_INVALID', true);
      await post(
        `/api/v1/photos/${item.photo_id}/versions/${item.version_id}/processing-review/abandon`,
        {
          expectedLeaseEpoch: claimed.leaseEpoch,
          confirmAbandon: true,
          requestId: randomUUID(),
        },
      );
      assert.equal(
        (
          await db
            .prepare('SELECT status FROM image_processing_jobs WHERE id=?')
            .bind(item.id)
            .first()
        ).status,
        'abandoned',
      );
      for (const slot of (
        await db
          .prepare(
            'SELECT object_key FROM image_processing_outputs WHERE job_id=?',
          )
          .bind(item.id)
          .all()
      ).results) {
        assert.ok(slot.object_key.includes('/' + cloudRecipe + '/'));
        const fence = await storage.head(slot.object_key);
        assert.equal(fence.size, 0);
        assert.equal(
          fence.httpMetadata.contentType,
          'application/x-kino-pic-processing-fence',
        );
      }
    },
  );
  await check(
    'three transient Cloudflare failures retain quota and enter review instead of blocking forever',
    async () => {
      const item = await upload();
      const objects = new R2ProcessingObjectStore(storage);
      const retries = new D1ProcessingReviewRepository(db, {}, owner, sid);
      for (const status of ['retryable', 'retryable', 'needs_review']) {
        assert.equal(
          (
            await runImageProcessingJob({
              jobId: item.id,
              jobs: cfJobs,
              objects,
              maxTransientAttempts: 3,
              processor: {
                async process() {
                  throw new Error('synthetic temporary provider failure');
                },
              },
            })
          ).status,
          status,
        );
        if (status === 'retryable') {
          assert.deepEqual(
            await retries.retryTarget(item.photo_id, item.version_id),
            {
              jobId: item.id,
              workspaceId: fixture.workspaceId,
            },
          );
          await assert.rejects(
            new D1ProcessingReviewRepository(
              db,
              {},
              randomUUID(),
              sid,
            ).retryTarget(item.photo_id, item.version_id),
            { code: 'NOT_FOUND' },
          );
          await assert.rejects(
            retries.retryTarget(item.photo_id, randomUUID()),
            { code: 'NOT_FOUND' },
          );
        }
      }
      await assert.rejects(
        retries.retryTarget(item.photo_id, item.version_id),
        {
          code: 'PROCESSING_RETRY_UNAVAILABLE',
        },
      );
      const row = await db
        .prepare(
          'SELECT status,reserved_bytes,reason_code,attempts FROM image_processing_jobs WHERE id=?',
        )
        .bind(item.id)
        .first();
      assert.deepEqual(row, {
        status: 'needs_review',
        reserved_bytes: 16777216,
        reason_code: 'PROCESSING_IO_UNCERTAIN',
        attempts: 3,
      });
    },
  );
  await check(
    '375px Owner policy UI shows the current recipe and available browser option',
    async () => {
      const server = createServer(async (req, res) => {
        try {
          const parts = [];
          for await (const part of req) parts.push(part);
          const method = req.method ?? 'GET';
          const response = await request(req.url ?? '/', {
            method,
            headers: req.headers,
            ...(method === 'GET' || method === 'HEAD'
              ? {}
              : { body: Buffer.concat(parts) }),
          });
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch {
          res.writeHead(503);
          res.end('test bridge unavailable');
        }
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(8798, '127.0.0.1', resolve);
      });
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext({
          viewport: { width: 375, height: 900 },
        });
        await context.addCookies([
          {
            name: 'kino-owner.session_token',
            value: cookie.split('=').slice(1).join('='),
            url: base,
          },
        ]);
        const page = await context.newPage();
        await page.goto(
          base + '/dashboard/workspaces/' + fixture.workspaceId + '/settings',
        );
        const panel = page.getByRole('region', {
          name: '縮圖處理方式',
          exact: true,
        });
        await expect(
          panel.getByText(/目前使用：Cloudflare 優先/),
        ).toBeVisible();
        await expect(panel.locator('[role="status"]')).toBeVisible();
        await expect(
          panel.getByRole('button', { name: '切換至本機處理' }),
        ).toBeDisabled();
        await expect(
          panel.locator('input[value="local-sharp-0.35.5-v1"]'),
        ).toHaveCount(0);
        await panel.getByText('版本資訊', { exact: true }).click();
        await expect(panel.getByText(/修訂 3/)).toBeVisible();
        await page.screenshot({
          path: '.local/processing-policy-mobile.png',
          fullPage: true,
        });
        await context.close();
      } finally {
        await browser.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
  await check(
    'recovery candidate native D1 one-shot epoch9 proof and immutable R2 reuse',
    async () => {
      const recipe = 'browser-first-jpeg-82-v1';
      await change(recipe, 3);
      const repo = new D1ImageProcessingRepository(db, {
        processorVersion: recipe,
      });
      const objects = new R2ProcessingObjectStore(storage);
      const { browserFirstProcessor } =
        await import('../src/browser-processing.ts');
      async function terminal(epoch, reason = 'PROCESSING_IO_UNCERTAIN') {
        const item = await upload();
        let last;
        for (let i = 1; i <= epoch; i++) {
          last = await repo.claim(item.id);
          assert.equal(last.leaseEpoch, i);
          await repo.fail(last, reason, i === epoch);
        }
        return { item, last };
      }
      const command = (
        item,
        epoch,
        actor = owner,
        session = sid,
        leaseMs = 30000,
        token = randomUUID(),
      ) =>
        db
          .prepare(
            "INSERT INTO processing_recovery_commands(job_id,actor_id,session_id,photo_id,version_id,expected_epoch,lease_token,lease_until_ms,created_at_ms) VALUES(?,?,?,?,?,?,?,CAST(unixepoch('subsec')*1000 AS INTEGER)+?,CAST(unixepoch('subsec')*1000 AS INTEGER))",
          )
          .bind(
            item.id,
            actor,
            session,
            item.photo_id,
            item.version_id,
            epoch,
            token,
            leaseMs,
          )
          .run();
      const usage = () =>
        db
          .prepare(
            'SELECT used_bytes,reserved_bytes FROM workspace_storage_usage WHERE workspace_id=?',
          )
          .bind(fixture.workspaceId)
          .first();
      const current = (id) =>
        db
          .prepare(' SELECT * FROM image_processing_jobs WHERE id=? ')
          .bind(id)
          .first();
      const original = await terminal(9);
      const thumbSlot = original.last.outputs.find(
        (s) => s.kind === 'thumbnail',
      );
      const previewSlot = original.last.outputs.find(
        (s) => s.kind === 'preview',
      );
      const thumb = await sharp(source)
        .resize({
          width: 320,
          height: 320,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 82 })
        .toBuffer();
      assert.equal(
        await objects.putIfAbsent(
          original.last.scope,
          thumbSlot.key,
          new Uint8Array(thumb),
          'image/jpeg',
        ),
        'created',
      );
      assert.equal(await storage.head(previewSlot.key), null);
      const originalSHA = hash(
        Buffer.from(
          await (await storage.get(original.last.sourceKey)).arrayBuffer(),
        ),
      );
      const before = await usage();
      await assert.rejects(
        command(original.item, 8),
        /RECOVERY_TARGET_UNAVAILABLE/,
      );
      await assert.rejects(
        command(original.item, 9, randomUUID()),
        /RECOVERY_TARGET_UNAVAILABLE/,
      );
      await assert.rejects(
        command(original.item, 9, owner, randomUUID()),
        /RECOVERY_TARGET_UNAVAILABLE/,
      );
      const token = randomUUID();
      await command(original.item, 9, owner, sid, 30000, token);
      assert.deepEqual(await usage(), before);
      const active = await current(original.item.id);
      assert.equal(active.status, 'running');
      assert.equal(active.lease_epoch, 10);
      assert.equal(active.attempts, 10);
      await assert.rejects(
        command(original.item, 9),
        /RECOVERY_TARGET_UNAVAILABLE|UNIQUE/,
      );
      assert.equal(await repo.claim(original.item.id), null);
      await assert.rejects(
        repo.assertLease(original.last),
        /PROCESSING_LEASE_LOST/,
      );
      const claim = { ...original.last, leaseEpoch: 10, leaseToken: token };
      const once = {
        claim: async (id) => (id === claim.jobId ? claim : null),
        assertLease: (c) => repo.assertLease(c),
        complete: (c, o) => repo.complete(c, o),
        fail: (c, r, v) => repo.fail(c, r, v),
      };
      const result = await runImageProcessingJob({
        jobId: claim.jobId,
        jobs: once,
        objects,
        processor: browserFirstProcessor(db, images, claim.jobId, objects),
        maxTransientAttempts: 10,
      });
      assert.equal(result.status, 'succeeded');
      const after = await usage(),
        previewBytes = Buffer.from(
          await (await storage.get(previewSlot.key)).arrayBuffer(),
        );
      assert.equal(
        originalSHA,
        hash(
          Buffer.from(await (await storage.get(claim.sourceKey)).arrayBuffer()),
        ),
      );
      assert.equal(
        hash(thumb),
        hash(
          Buffer.from(await (await storage.get(thumbSlot.key)).arrayBuffer()),
        ),
      );
      await sharp(previewBytes).raw().toBuffer();
      assert.equal(after.reserved_bytes, before.reserved_bytes - 16777216);
      assert.equal(
        after.used_bytes,
        before.used_bytes + thumb.length + previewBytes.length,
      );
      assert.equal(
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM photo_assets WHERE version_id=? AND asset_kind IN('thumbnail','preview')",
            )
            .bind(claim.versionId)
            .first()
        ).n,
        2,
      );
      assert.equal((await current(claim.jobId)).status, 'succeeded');
      const audit = await db
        .prepare(
          'SELECT actor_id,session_id FROM audit_events WHERE event_id=?',
        )
        .bind('processing-recovery-authorization:' + claim.jobId)
        .first();
      assert.equal(audit.actor_id, owner);
      assert.equal(audit.session_id, sid);
      const {
        D1ProcessingRecoveryRepository,
        settleExpiredProcessingRecovery,
      } = await import('../src/processing-recovery.ts');
      const recovery = new D1ProcessingRecoveryRepository(
        db,
        storage,
        images,
        owner,
        sid,
      );
      const higher = await terminal(11);
      const higherThumb = higher.last.outputs.find(
        (s) => s.kind === 'thumbnail',
      );
      await objects.putIfAbsent(
        higher.last.scope,
        higherThumb.key,
        new Uint8Array(thumb),
        'image/jpeg',
      );
      const value = { expectedLeaseEpoch: 11, confirmRecovery: true };
      assert.equal(
        await recovery.available(higher.item.photo_id, higher.item.version_id),
        true,
      );
      const route =
        '/api/v1/photos/' +
        higher.item.photo_id +
        '/versions/' +
        higher.item.version_id +
        '/processing-review/recover';
      await post(route, value, 503); // Default OFF, owner route is fail-closed.
      assert.equal(
        (
          await request(route, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(value),
          })
        ).status,
        401,
      );
      await assert.rejects(
        recovery.recover(higher.item.photo_id, higher.item.version_id, {
          ...value,
          expectedLeaseEpoch: 10,
        }),
        { code: 'PROCESSING_RECOVERY_UNAVAILABLE' },
      );
      await assert.rejects(
        new D1ProcessingRecoveryRepository(
          db,
          storage,
          images,
          randomUUID(),
          sid,
        ).recover(higher.item.photo_id, higher.item.version_id, value),
        { code: 'NOT_FOUND' },
      );
      const higherBefore = await usage();
      const result2 = await recovery.recover(
        higher.item.photo_id,
        higher.item.version_id,
        value,
      );
      assert.equal(result2.status, 'succeeded');
      assert.equal(result2.leaseEpoch, 12);
      const higherAfter = await usage();
      assert.equal(
        higherAfter.reserved_bytes,
        higherBefore.reserved_bytes - 16777216,
      );
      assert.deepEqual(
        await recovery.recover(
          higher.item.photo_id,
          higher.item.version_id,
          value,
        ),
        result2,
      );
      assert.deepEqual(await usage(), higherAfter);
      assert.equal(
        hash(
          Buffer.from(await (await storage.get(higherThumb.key)).arrayBuffer()),
        ),
        hash(thumb),
      );
      const { guestPermissionNames } =
        await import('../../../packages/contracts/src/guest-access.ts');
      const issued = await post(
        '/api/v1/projects/' + fixture.projectId + '/invites',
        {
          requestId: randomUUID(),
          albumIds: [fixture.albumId],
          accessMode: 'link_only',
          permissions: Object.fromEntries(
            guestPermissionNames.map((n) => [n, n === 'can_view']),
          ),
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          maxUses: 1,
        },
      );
      assert.ok(issued.invite?.inviteId && issued.token);
      const exchange = await request('/api/guest/exchange', {
        method: 'POST',
        headers: { Origin: base, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: randomUUID(),
          token: issued.token,
          displayName: 'Recovery guest fixture',
        }),
      });
      assert.equal(exchange.status, 200, await exchange.clone().text());
      const guestCookie = exchange.headers.get('set-cookie').split(';')[0];
      const guestHeaders = { Cookie: guestCookie };
      const page = await request(
        '/api/guest/albums/' + fixture.albumId + '/photos',
        { headers: guestHeaders },
      );
      assert.equal(page.status, 200, await page.clone().text());
      const photos = (await page.json()).photos;
      const selected = photos.find((p) => p.id === higher.item.photo_id);
      assert.ok(selected);
      assert.equal(selected.processing, 'succeeded');
      for (const url of [selected.thumbnailUrl, selected.previewUrl]) {
        const media = await request(url, { headers: guestHeaders });
        assert.equal(media.status, 200);
        await sharp(Buffer.from(await media.arrayBuffer()))
          .raw()
          .toBuffer();
        assert.equal((await request(url)).status, 401);
      }
      const corrupt = await terminal(4),
        corruptThumb = corrupt.last.outputs.find((s) => s.kind === 'thumbnail');
      const junk = Uint8Array.of(1, 2, 3, 4);
      await objects.putIfAbsent(
        corrupt.last.scope,
        corruptThumb.key,
        junk,
        'image/jpeg',
      );
      await assert.rejects(
        recovery.recover(corrupt.item.photo_id, corrupt.item.version_id, {
          expectedLeaseEpoch: 4,
          confirmRecovery: true,
        }),
        { code: 'PROCESSING_RECOVERY_UNAVAILABLE' },
      );
      assert.equal((await current(corrupt.item.id)).status, 'needs_review');
      assert.equal((await current(corrupt.item.id)).lease_epoch, 4);
      assert.equal(
        hash(
          Buffer.from(
            await (await storage.get(corruptThumb.key)).arrayBuffer(),
          ),
        ),
        hash(junk),
      );
      assert.equal(
        await storage.head(
          corrupt.last.outputs.find((s) => s.kind === 'preview').key,
        ),
        null,
      );
      const expiredSid = randomUUID();
      await db
        .prepare(
          'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
        )
        .bind(
          expiredSid,
          randomUUID(),
          owner,
          Date.now() - 1000,
          Date.now() - 2000,
          Date.now() - 2000,
        )
        .run();
      await assert.rejects(
        new D1ProcessingRecoveryRepository(
          db,
          storage,
          images,
          owner,
          expiredSid,
        ).recover(corrupt.item.photo_id, corrupt.item.version_id, {
          expectedLeaseEpoch: 4,
          confirmRecovery: true,
        }),
        { code: 'NOT_FOUND' },
      );
      const fenced = await terminal(4);
      const { R2ProcessingReviewStore } =
        await import('../src/processing-review-storage.ts');
      const fenceStore = new R2ProcessingReviewStore(storage);
      const fenceSlot = fenced.last.outputs.find((s) => s.kind === 'thumbnail');
      await fenceStore.fence({
        jobId: fenced.item.id,
        ...fenced.last.scope,
        recipe,
        kind: 'thumbnail',
        key: fenceSlot.key,
      });
      await assert.rejects(
        recovery.recover(fenced.item.photo_id, fenced.item.version_id, {
          expectedLeaseEpoch: 4,
          confirmRecovery: true,
        }),
        { code: 'PROCESSING_RECOVERY_UNAVAILABLE' },
      );
      assert.equal((await storage.head(fenceSlot.key)).size, 0);
      assert.equal((await current(fenced.item.id)).lease_epoch, 4);
      const intentItem = await terminal(4);
      const { D1OwnerExternalIntentStore } =
        await import('../src/owner-external-intents.ts');
      const intents = new D1OwnerExternalIntentStore(db, owner, sid);
      await intents.claimProcessingAbandonment({
        jobId: intentItem.item.id,
        photoId: intentItem.item.photo_id,
        versionId: intentItem.item.version_id,
        expectedEpoch: 4,
        requestId: randomUUID(),
      });
      await assert.rejects(
        command(intentItem.item, 4),
        /RECOVERY_TARGET_UNAVAILABLE/,
      );
      assert.equal((await current(intentItem.item.id)).lease_epoch, 4);
      assert.equal(await storage.head(intentItem.last.outputs[0].key), null);
      const headItem = await terminal(4);
      const headBase = '/api/v1/photos/' + headItem.item.photo_id + '/versions';
      const v2 = await post(
        headBase + '/init',
        {
          requestId: randomUUID(),
          originalFilename: 'recovery-head-v2.png',
          expectedBytes: source.length,
          contentType: 'image/png',
          sha256: hash(source),
          expectedRevision: 0,
          expectedCurrentVersionId: headItem.item.version_id,
          changeType: 'replace_current',
          changeNote: 'Recovery stale head fixture',
          labels: [],
          confirm: true,
        },
        201,
      );
      const v2Upload = v2.uploadSession.id;
      await post('/api/v1/uploads/' + v2Upload + '/authorize', {
        requestId: randomUUID(),
      });
      const v2Key = (
        await db
          .prepare('SELECT object_key FROM upload_sessions WHERE id=?')
          .bind(v2Upload)
          .first()
      ).object_key;
      await storage.put(v2Key, source, {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'image/png' },
        sha256: hash(source),
      });
      const v2Complete = await post(headBase + '/' + v2Upload + '/complete', {
        requestId: randomUUID(),
      });
      assert.equal(
        (
          await runImageProcessingJob({
            jobId: v2Complete.assetId,
            jobs: repo,
            objects,
            processor: browserFirstProcessor(
              db,
              images,
              v2Complete.assetId,
              objects,
            ),
          })
        ).status,
        'succeeded',
      );
      const headToken = randomUUID();
      await command(headItem.item, 4, owner, sid, 30000, headToken);
      await post(headBase + '/set-current', {
        requestId: randomUUID(),
        expectedRevision: 0,
        expectedCurrentVersionId: headItem.item.version_id,
        versionId: v2Complete.versionId,
        confirm: true,
      });
      const oldClaim = {
        ...headItem.last,
        leaseToken: headToken,
        leaseEpoch: 5,
      };
      // Even a stale old-token finalization with plausible result cannot publish after head change.
      await assert.rejects(
        repo.complete(oldClaim, [
          {
            kind: 'thumbnail',
            mime: 'image/jpeg',
            bytes: thumb.length,
            sha256: hash(thumb),
            width: 320,
            height: 213,
          },
          {
            kind: 'preview',
            mime: 'image/jpeg',
            bytes: previewBytes.length,
            sha256: hash(previewBytes),
            width: 1200,
            height: 800,
          },
        ]),
        /RECOVERY_SCOPE_CHANGED/,
      );
      assert.equal((await current(headItem.item.id)).status, 'running');
      assert.equal(
        await recovery.available(
          headItem.item.photo_id,
          headItem.item.version_id,
        ),
        false,
      );
      assert.equal(
        (
          await db
            .prepare(
              "SELECT COUNT(*) AS n FROM photo_assets WHERE version_id=? AND asset_kind IN('thumbnail','preview')",
            )
            .bind(headItem.item.version_id)
            .first()
        ).n,
        0,
      );
      assert.equal(await storage.head(headItem.last.outputs[0].key), null);
      const invalid = await terminal(1, 'PROCESSING_CONTENT_INVALID');
      await assert.rejects(
        command(invalid.item, 3),
        /RECOVERY_TARGET_UNAVAILABLE/,
      );
      const exp = await terminal(4),
        expt = randomUUID();
      const reserveBeforeExpiry = await usage();
      await command(exp.item, 4, owner, sid, 250, expt);
      // While the recovery command owns the lease, abandonment cannot initiate fences.
      await assert.rejects(
        intents.claimProcessingAbandonment({
          jobId: exp.item.id,
          photoId: exp.item.photo_id,
          versionId: exp.item.version_id,
          expectedEpoch: 5,
          requestId: randomUUID(),
        }),
      );
      await new Promise((r) => setTimeout(r, 350));
      assert.equal(await repo.claim(exp.item.id), null);
      assert.deepEqual(
        await repo.pending(1, fixture.workspaceId, exp.item.id),
        [],
      );
      const { consumeImageProcessingQueue } =
        await import('../src/cloudflare-processing.ts');
      let ack = 0,
        retry = 0;
      await consumeImageProcessingQueue(
        {
          messages: [
            {
              body: { jobId: exp.item.id, workspaceId: fixture.workspaceId },
              ack: () => ack++,
              retry: () => retry++,
            },
          ],
        },
        { DB: db },
      );
      assert.equal(ack, 1);
      assert.equal(retry, 0);
      await db
        .prepare('UPDATE owners SET enabled=0 WHERE user_id=?')
        .bind(owner)
        .run();
      try {
        await settleExpiredProcessingRecovery(db, exp.item.id);
      } finally {
        await db
          .prepare('UPDATE owners SET enabled=1 WHERE user_id=?')
          .bind(owner)
          .run();
      }
      assert.equal((await current(exp.item.id)).lease_epoch, 5);
      assert.equal((await current(exp.item.id)).status, 'needs_review');
      assert.deepEqual(await usage(), reserveBeforeExpiry);
      await assert.rejects(command(exp.item, 5), /UNIQUE/);
      await assert.rejects(
        repo.assertLease({ ...exp.last, leaseToken: expt, leaseEpoch: 5 }),
        /PROCESSING_LEASE_LOST/,
      );
      assert.deepEqual(
        (await db.prepare('PRAGMA foreign_key_check').all()).results,
        [],
      );
      await mkdir('.local', { recursive: true });
      await writeFile(
        '.local/recovery-native-proof.json',
        JSON.stringify(
          {
            status: 'local-only',
            oldEpoch: 9,
            newEpoch: 10,
            originalSHA,
            thumbnailSHA: hash(thumb),
            previewSHA: hash(previewBytes),
            previewBytes: previewBytes.length,
            before,
            after,
            expiredEpoch: 5,
            checks: [
              'foreign',
              'stale',
              'revoked',
              'duplicate',
              'invalid reason',
              'no generic reclaim',
              'immutable original/thumbnail',
              'preview decode',
              'atomic quota ledger',
              'expiry same epoch',
              'fK',
              'product epoch11→12 and exact replay',
              'guest authenticated media decode and anonymous deny',
              'corrupt/fenced preflight',
              'actual expired session',
              'abandon intent before and after permit',
              'old queue ack without retry',
              'owner-disabled expiry',
              'active recovery lease cannot finalize after authoritative head change',
            ],
          },
          null,
          2,
        ),
      );
    },
  );
  await writeFile(
    '.local/processing-recipes-native-proof.json',
    JSON.stringify(
      {
        status: 'passed_isolated_native_d1',
        checks,
        migrationSha256: hash(migration),
        namespaceMigrationSha256: hash(namespaceMigration),
        preservedTables: tables.length,
        fixtureAdmission:
          'schema54 repository primary-only; runtime HTTP after full migration chain',
        provider: 'mock Sharp-backed binding; not hosted Images acceptance',
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    JSON.stringify({
      status: 'passed_isolated_native_d1',
      checks: checks.length,
    }),
  );
} finally {
  await mf.dispose();
}
