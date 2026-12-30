import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { makeSignature } from 'better-auth/crypto';
import { applyMigration } from './apply-migration.mjs';
import { guestDownloadChecks } from './guest-downloads.mjs';
import { guestVersionChecks } from './guest-versions.mjs';
const base = 'http://127.0.0.1:8793',
  owner = randomUUID(),
  ownerSessionId = randomUUID(),
  ownerToken = randomUUID();
const secret = 'thumbnail-d1-meter-synthetic-secret-at-least-forty-characters';
const flags = {
  GUEST_EXCHANGE_ENABLED: 'true',
  GUEST_SELECTION_ENABLED: 'true',
  GUEST_FEEDBACK_ENABLED: 'true',
  GUEST_TAGS_ENABLED: 'true',
  GUEST_HISTORY_ENABLED: 'true',
  PHOTO_VERSIONS_ENABLED: 'true',
};
const workerConfig = (name, flags = {}) => ({
  name,
  modules: true,
  scriptPath: resolve('.build/index.js'),
  compatibilityDate: '2026-10-23',
  compatibilityFlags: ['nodejs_compat'],
  outboundService: async () =>
    new Response('Outbound disabled', { status: 503 }),
  bindings: {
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
    R2_ACCOUNT_ID: 'a'.repeat(32),
    R2_ACCESS_KEY_ID: 'synthetic-thumbnail-key',
    R2_SECRET_ACCESS_KEY: 'synthetic-thumbnail-secret',
    R2_BUCKET_NAME: 'thumb-meter',
    BETTER_AUTH_SECRET: secret,
    ...flags,
  },
  d1Databases: { DB: 'thumb-meter' },
  r2Buckets: { PRIMARY_STORAGE: 'thumb-meter' },
  assets: {
    directory: resolve('.static'),
    binding: 'ASSETS',
    run_worker_first: true,
    routerConfig: {
      has_user_worker: true,
      invoke_user_worker_ahead_of_assets: true,
    },
  },
});
const mf = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      workerConfig('app'),
      workerConfig('photo-versions-test', flags),
      workerConfig('guest-version-comparison-test', {
        ...flags,
        GUEST_VERSION_COMPARISON_ENABLED: 'true',
        PHOTO_VERSION_UPLOADS_ENABLED: 'true',
        PROJECT_VERSIONING_CONFIGURATION_ENABLED: 'true',
        PHOTO_VERSION_MATCHING_ENABLED: 'true',
      }),
    ],
  }),
);
let total = 0;
const check = async (name, fn) => {
  await fn();
  total++;
  console.log('PASS', name);
};
try {
  const db = await mf.getD1Database('DB', 'app'),
    worker = await mf.getWorker('app'),
    storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  for (const n of (await readdir('migrations'))
    .filter((n) => /^\d{4}.*\.sql$/.test(n))
    .sort())
    await applyMigration(db, await readFile('migrations/' + n, 'utf8'));
  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'thumbnail-meter')
    .run();
  const now = Date.now();
  await db
    .prepare(
      'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    )
    .bind(ownerSessionId, ownerToken, owner, now + 3600000, now, now)
    .run();
  const ownerCookie =
    'kino-owner.session_token=' +
    encodeURIComponent(
      ownerToken + '.' + (await makeSignature(ownerToken, secret)),
    );
  const request = (path, init = {}) => mf.dispatchFetch(base + path, init);
  const { fixture } = await guestDownloadChecks({
    db,
    worker,
    storage,
    request,
    owner,
    ownerSessionId,
    ownerCookie,
    base,
    fixtureOnly: true,
  });
  const gf = await guestVersionChecks({
    db,
    mf,
    check,
    owner,
    base,
    cookies: { headers: () => ownerCookie },
    galleryFixture: { context: { workspace: { id: fixture.workspaceId } } },
    request,
  });
  const guestWorker = await mf.getWorker(gf.workerName);
  const route = (photo, version, kind, secret = gf.secretCompare) =>
    guestWorker.fetch(
      new Request(
        `${base}/api/guest/photos/${photo}/versions/${version}/assets/${kind}`,
        { headers: { Cookie: `kino_guest=${secret}` } },
      ),
    );
  const assertAsset = async (photo, version, kind, secret) => {
    const record = await db
      .prepare(
        'SELECT object_key,byte_size,checksum_sha256 FROM photo_assets WHERE photo_id=? AND version_id=? AND asset_kind=?',
      )
      .bind(photo, version, kind)
      .first();
    assert.ok(record);
    const obj = await storage.get(record.object_key);
    const actual = await route(photo, version, kind, secret);
    assert.equal(actual.status, 200);
    assert.equal(actual.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(actual.headers.get('Content-Type'), 'image/jpeg');
    const bytes = Buffer.from(await actual.arrayBuffer());
    assert.equal(bytes.length, record.byte_size);
    assert.deepEqual(bytes, Buffer.from(await obj.arrayBuffer()));
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      record.checksum_sha256,
    );
  };
  await check(
    'Native thumbnail and preview bytes equal exact D1 + R2 private records',
    async () => {
      for (const kind of ['thumbnail', 'preview']) {
        await assertAsset(
          gf.photoId,
          gf.currentVersionId,
          kind,
          gf.secretCompare,
        );
        await assertAsset(
          gf.photoId,
          gf.currentVersionId,
          kind,
          gf.secretViewOnly,
        );
        await assertAsset(
          gf.photoId,
          gf.latestVersionId,
          kind,
          gf.secretCompare,
        );
      }
    },
  );
  await check(
    'Native wrong secret, version, sibling grant, unrelated photo and historical view-only deny both asset kinds',
    async () => {
      for (const kind of ['thumbnail', 'preview'])
        for (const [p, v, s] of [
          [gf.photoId, gf.currentVersionId, 'not-a-valid-secret'],
          [gf.photoId, randomUUID(), gf.secretCompare],
          [fixture.photoId, fixture.versionId, gf.secretCompare],
          [gf.photoId, gf.currentVersionId, fixture.viewGuest.cookie],
          [gf.neighborPhotoId, gf.currentVersionId, gf.secretCompare],
          [gf.photoId, gf.latestVersionId, gf.secretViewOnly],
          [gf.photoId, gf.unpublishedVersionId, gf.secretCompare],
        ]) {
          const r = await route(p, v, kind, s);
          assert.equal(r.status, 401);
          assert.equal((await r.json()).error.code, 'GUEST_ACCESS_REQUIRED');
        }
    },
  );
  await check(
    'Native missing, wrong MIME, bytes or hash fail closed for both kinds',
    async () => {
      for (const kind of ['thumbnail', 'preview']) {
        const rec = await db
          .prepare(
            'SELECT * FROM photo_assets WHERE photo_id=? AND version_id=? AND asset_kind=?',
          )
          .bind(gf.photoId, gf.currentVersionId, kind)
          .first();
        const obj = await storage.get(rec.object_key),
          bytes = Buffer.from(await obj.arrayBuffer());
        const deny = async () =>
          assert.notEqual(
            (await route(gf.photoId, gf.currentVersionId, kind)).status,
            200,
          );
        const put = async (value, mime = 'image/jpeg') =>
          storage.put(rec.object_key, value, {
            httpMetadata: { contentType: mime },
            sha256: createHash('sha256').update(value).digest(),
          });
        await storage.delete(rec.object_key);
        await deny();
        await put(bytes, 'application/octet-stream');
        await deny();
        const different = Buffer.from(bytes);
        different[0] ^= 1;
        await put(different);
        await deny();
        await put(bytes.subarray(0, bytes.length - 1));
        await deny();
        await put(bytes);
        await assertAsset(
          gf.photoId,
          gf.currentVersionId,
          kind,
          gf.secretCompare,
        );
      }
    },
  );
  await check(
    'Native non-ready photo with a pending original denies both derivatives',
    async () => {
      const src = await db
        .prepare(
          "SELECT v.*,a.storage_node_id FROM photo_versions v JOIN photo_assets a ON a.version_id=v.id AND a.asset_kind='original' WHERE v.id=?",
        )
        .bind(gf.currentVersionId)
        .first();
      const photoId = randomUUID(),
        versionId = randomUUID(),
        assetId = randomUUID();
      await db.batch([
        db
          .prepare(
            'INSERT INTO photos(id,workspace_id,project_id,album_id,original_filename) VALUES(?,?,?,?,?)',
          )
          .bind(
            photoId,
            gf.workspaceId,
            gf.projectId,
            gf.albumId,
            'not-ready.jpg',
          ),
        db
          .prepare(
            "INSERT INTO photo_versions(id,workspace_id,photo_id,version_no,parent_version_id,created_by_actor,source_hash_sha256,byte_size,mime,width,height,status) VALUES(?,?,?,1,NULL,?,?,?,?,?,?,'private')",
          )
          .bind(
            versionId,
            gf.workspaceId,
            photoId,
            src.created_by_actor,
            src.source_hash_sha256,
            src.byte_size,
            src.mime,
            src.width,
            src.height,
          ),
        db
          .prepare(
            "INSERT INTO photo_assets(id,workspace_id,photo_id,version_id,storage_node_id,asset_kind,object_key,byte_size,mime,checksum_sha256,state) VALUES(?,?,?,?,?,'original',?,?,?,?,'private')",
          )
          .bind(
            assetId,
            gf.workspaceId,
            photoId,
            versionId,
            src.storage_node_id,
            gf.workspaceId +
              '/' +
              gf.projectId +
              '/' +
              gf.albumId +
              '/' +
              photoId +
              '/original.png',
            src.byte_size,
            src.mime,
            src.source_hash_sha256,
          ),
      ]);
      assert.equal(
        (
          await db
            .prepare('SELECT status FROM image_processing_jobs WHERE id=?')
            .bind(assetId)
            .first()
        ).status,
        'queued',
      );
      for (const kind of ['thumbnail', 'preview'])
        assert.equal((await route(photoId, versionId, kind)).status, 401);
    },
  );
  await check(
    'Native revocation immediately rejects both thumbnail and preview',
    async () => {
      await gf.revokeCompareAccess();
      for (const kind of ['thumbnail', 'preview'])
        assert.equal(
          (await route(gf.photoId, gf.currentVersionId, kind)).status,
          401,
        );
    },
  );
  console.log('PASS checks', total);
} finally {
  await mf.dispose();
}
