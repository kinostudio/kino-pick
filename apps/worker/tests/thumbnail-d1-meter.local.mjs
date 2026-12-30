import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { makeSignature } from 'better-auth/crypto';
import ts from 'typescript';
import { applyMigration } from './apply-migration.mjs';
import { guestDownloadChecks } from './guest-downloads.mjs';

function assetSql(text) {
  const source = ts.createSourceFile(
    'guest-gallery.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const declarations = new Map();
  for (const st of source.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name))
          declarations.set(d.name.text, d.initializer);
  function stringValue(n) {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
      return n.text;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.PlusToken
    )
      return stringValue(n.left) + stringValue(n.right);
    if (ts.isIdentifier(n)) return stringValue(declarations.get(n.text));
    throw new Error(
      'unexpected SQL expression ' + n.getText(source).slice(0, 50),
    );
  }
  const repo = source.statements.find(
    (st) =>
      ts.isClassDeclaration(st) && st.name.text === 'D1GuestGalleryRepository',
  );
  const method = repo.members.find(
    (m) => ts.isMethodDeclaration(m) && m.name.getText(source) === 'asset',
  );
  let expression;
  function visit(n) {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === 'prepare'
    )
      expression = n.arguments[0];
    ts.forEachChild(n, visit);
  }
  visit(method);
  return stringValue(expression);
}
const baselineCommit = '781e79ec22fbde3e5793364e1e8ad4909db6343a';
const baseline = assetSql(
  execFileSync(
    'git',
    ['show', baselineCommit + ':apps/worker/src/guest-gallery.ts'],
    { encoding: 'utf8' },
  ),
);
const proposed = assetSql(await readFile('src/guest-gallery.ts', 'utf8'));
const digest = (value) => createHash('sha256').update(value).digest('hex');
console.log(
  JSON.stringify({
    baselineCommit,
    baselineSqlSha256: digest(baseline),
    candidateSqlSha256: digest(proposed),
  }),
);
const base = 'http://127.0.0.1:8793',
  owner = randomUUID(),
  ownerSessionId = randomUUID(),
  ownerToken = randomUUID();
const secret = 'thumbnail-d1-meter-synthetic-secret-at-least-forty-characters';
const mf = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      {
        name: 'app',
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
          PHOTO_VERSIONS_ENABLED: 'true',
          GUEST_EXCHANGE_ENABLED: 'true',
          GUEST_INVITE_ISSUANCE_ENABLED: 'true',
          GUEST_DOWNLOADS_ENABLED: 'true',
          R2_ACCOUNT_ID: 'a'.repeat(32),
          R2_ACCESS_KEY_ID: 'synthetic-thumbnail-key',
          R2_SECRET_ACCESS_KEY: 'synthetic-thumbnail-secret',
          R2_BUCKET_NAME: 'thumb-meter',
          BETTER_AUTH_SECRET: secret,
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
      },
    ],
  }),
);
try {
  const db = await mf.getD1Database('DB', 'app'),
    worker = await mf.getWorker('app'),
    storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  const names = (await readdir('migrations'))
    .filter((n) => /^\d{4}.*\.sql$/.test(n))
    .sort();
  for (const n of names)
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
  const { fixture } = await guestDownloadChecks({
    db,
    worker,
    storage,
    request: (path, init = {}) => mf.dispatchFetch(base + path, init),
    owner,
    ownerSessionId,
    ownerCookie,
    base,
    fixtureOnly: true,
  });
  const src = await db
    .prepare(
      "SELECT p.workspace_id,p.project_id,p.album_id,v.*,a.storage_node_id,j.result_json FROM photos p JOIN photo_versions v ON v.photo_id=p.id AND v.workspace_id=p.workspace_id JOIN photo_assets a ON a.version_id=v.id AND a.asset_kind='original' JOIN image_processing_jobs j ON j.id=a.id WHERE p.id=? AND v.id=?",
    )
    .bind(fixture.photoId, fixture.versionId)
    .first();
  assert.ok(src.result_json);
  const photos = [{ photoId: fixture.photoId, versionId: fixture.versionId }];
  const proposals = [];
  const hash = fixture.viewGuest.secretHash;
  function args(row, kind = 'thumbnail', secretHash = hash) {
    return [secretHash, 1, 1, row.photoId, row.versionId, kind, 2048, 2048];
  }
  async function addRows(target, album = fixture.albumId) {
    while (photos.length < target) {
      const b = [];
      for (let n = 0; n < Math.min(10, target - photos.length); n++) {
        const photoId = randomUUID(),
          versionId = randomUUID(),
          assetId = randomUUID();
        photos.push({ photoId, versionId });
        b.push(
          db
            .prepare(
              'INSERT INTO photos(id,workspace_id,project_id,album_id,original_filename) VALUES(?,?,?,?,?)',
            )
            .bind(
              photoId,
              src.workspace_id,
              src.project_id,
              album,
              'thumbnail-meter.jpg',
            ),
          db
            .prepare(
              "INSERT INTO photo_versions(id,workspace_id,photo_id,version_no,parent_version_id,created_by_actor,source_hash_sha256,byte_size,mime,width,height,status) VALUES(?,?,?,1,NULL,?,?,?,?,?,?,'private')",
            )
            .bind(
              versionId,
              src.workspace_id,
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
              src.workspace_id,
              photoId,
              versionId,
              src.storage_node_id,
              src.workspace_id +
                '/' +
                src.project_id +
                '/' +
                album +
                '/' +
                photoId +
                '/original.png',
              src.byte_size,
              src.mime,
              src.source_hash_sha256,
            ),
          db
            .prepare(
              "UPDATE image_processing_jobs SET status='running',reserved_bytes=16777216,lease_token=?,lease_epoch=lease_epoch+1,attempts=attempts+1,lease_until_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)+120000,reason_code=NULL,updated_at_ms=CAST(unixepoch('subsec')*1000 AS INTEGER),transition_id=? WHERE id=?",
            )
            .bind(randomUUID(), randomUUID(), assetId),
          db
            .prepare(
              "UPDATE image_processing_jobs SET status='succeeded',reserved_bytes=0,lease_token=NULL,lease_until_ms=NULL,result_json=?,reason_code=NULL,transition_id=?,updated_at_ms=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=?",
            )
            .bind(src.result_json, randomUUID(), assetId),
        );
      }
      await db.batch(b);
    }
  }
  async function compare(n) {
    const baselines = [],
      candidates = [],
      plans = {};
    for (const item of photos.slice(0, n)) {
      const [a, b] = await db.batch([
        db.prepare(baseline).bind(...args(item)),
        db.prepare(proposed).bind(...args(item)),
      ]);
      assert.deepEqual(b.results, a.results);
      assert.equal(a.results.length, 1);
      assert.ok(
        b.meta.rows_read <= 30,
        `asset query used ${b.meta.rows_read} rows`,
      );
      baselines.push(a.meta.rows_read);
      candidates.push(b.meta.rows_read);
    }
    for (const [name, sql] of Object.entries({ baseline, proposed })) {
      const d = await db
        .prepare('EXPLAIN QUERY PLAN ' + sql)
        .bind(...args(photos.at(-1)))
        .all();
      plans[name] = d.results.map((r) => r.detail);
    }
    const sum = (a) => ({
      min: Math.min(...a),
      max: Math.max(...a),
      sum: a.reduce((x, y) => x + y, 0),
      average: a.reduce((x, y) => x + y, 0) / a.length,
    });
    const s = { n, baseline: sum(baselines), proposed: sum(candidates), plans };
    console.log(
      JSON.stringify({ n, baseline: s.baseline, proposed: s.proposed }),
    );
    proposals.push(s);
  }
  await compare(1);
  await addRows(255);
  await compare(255);
  await addRows(1000);
  await compare(1000);
  // Verify true denied guest, missing IDs, and both derivative kinds.
  for (const [row, kind, key] of [
    [photos[0], 'preview', hash],
    [photos[0], 'thumbnail', fixture.downloadGuest.secretHash],
    [{ photoId: randomUUID(), versionId: randomUUID() }, 'thumbnail', hash],
  ]) {
    const [a, b] = await db.batch([
      db.prepare(baseline).bind(...args(row, kind, key)),
      db.prepare(proposed).bind(...args(row, kind, key)),
    ]);
    assert.deepEqual(a.results, b.results);
    assert.equal(a.results.length, kind === 'preview' ? 1 : 0);
  }
  await db
    .prepare(
      'INSERT INTO guest_session_revocations(session_id,secret_hash) VALUES(?,?)',
    )
    .bind(fixture.viewGuest.sessionId, hash)
    .run();
  for (const sql of [baseline, proposed])
    assert.equal(
      (
        await db
          .prepare(sql)
          .bind(...args(photos[0]))
          .all()
      ).results.length,
      0,
    );
  assert.deepEqual(
    (await db.prepare('PRAGMA foreign_key_check').all()).results,
    [],
  );
  await mkdir('.local', { recursive: true });
  await writeFile(
    '.local/thumbnail-query-benchmark.json',
    JSON.stringify(
      {
        baselineCommit,
        baselineSqlSha256: digest(baseline),
        candidateSqlSha256: digest(proposed),
        migrations: names.length,
        proposals,
      },
      null,
      2,
    ),
  );
  console.log('PASS baseline/proposed exact rows and denial checks');
} finally {
  await mf.dispose();
}
