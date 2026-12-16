// Workers Free allows 50 D1 queries per invocation, waitUntil work included.
// Every request the album uploader makes for a photo must fit on its own.
// Run after `pnpm build`.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { makeSignature } from 'better-auth/crypto';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { applyMigration } from './apply-migration.mjs';
import { jpegFixture } from './image-fixtures.mjs';

const wrapper = `
import app from './index.js';
let calls = 0, proxy;
const native = new WeakMap();
const wrap = (s) => {
  const v = {
    bind: (...a) => wrap(s.bind(...a)),
    all: () => (calls++, s.all()),
    run: () => (calls++, s.run()),
    first: (...a) => (calls++, s.first(...a)),
    raw: (...a) => (calls++, s.raw(...a)),
  };
  native.set(v, s);
  return v;
};
export default { async fetch(request, env, ctx) {
  // One binding for the whole run, as in a real isolate: schema checks are cached on it.
  const db = env.DB;
  proxy ??= {
    prepare: (q) => wrap(db.prepare(q)),
    batch: (list) => (calls++, db.batch(list.map((s) => native.get(s)))),
  };
  calls = 0;
  const bg = [];
  const response = await app.fetch(request, { ...env, DB: proxy },
    { waitUntil: (p) => bg.push(p), passThroughOnException() {} });
  const foreground = calls;
  await Promise.allSettled(bg);
  const copy = new Response(response.body, response);
  copy.headers.set('x-d1', foreground + ' ' + calls);
  return copy;
}};
`;
const baseUrl = 'http://127.0.0.1:8799';
const owner = randomUUID(),
  session = randomUUID(),
  token = randomUUID();
const secret =
  'isolated-upload-queue-synthetic-secret-at-least-forty-characters';
const mf = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      {
        name: 'app',
        modules: [
          {
            type: 'ESModule',
            path: resolve('.build/measure.js'),
            contents: wrapper,
          },
          {
            type: 'ESModule',
            path: resolve('.build/index.js'),
            contents: await readFile('.build/index.js', 'utf8'),
          },
        ],
        compatibilityDate: '2026-10-23',
        compatibilityFlags: ['nodejs_compat'],
        bindings: {
          APP_ENV: 'local',
          APP_URL: baseUrl,
          REGISTRATION_MODE: 'closed',
          STORAGE_AUTODELETE_ENABLED: 'false',
          STORAGE_RETENTION_DRY_RUN: 'true',
          MULTI_ACCOUNT_STORAGE_ENABLED: 'false',
          DIRECT_UPLOAD_ENABLED: 'true',
          CLOUDFLARE_IMAGE_PROCESSING_ENABLED: 'true',
          PHOTOGRAPHER_RECOMMENDATIONS_ENABLED: 'true',
          BETTER_AUTH_SECRET: secret,
          R2_ACCOUNT_ID: 'a'.repeat(32),
          R2_ACCESS_KEY_ID: 'synthetic-test-access-key',
          R2_SECRET_ACCESS_KEY:
            'synthetic-test-secret-key-never-for-production',
          R2_BUCKET_NAME: 'isolated-upload-queue',
        },
        queueProducers: { IMAGE_PROCESSING_QUEUE: 'q' },
        d1Databases: { DB: 'm' },
        r2Buckets: { PRIMARY_STORAGE: 'm' },
      },
    ],
  }),
);
try {
  const db = await mf.getD1Database('DB', 'app');
  for (const n of (await readdir('migrations'))
    .filter((x) => /^\d{4}.*\.sql$/.test(x))
    .sort())
    await applyMigration(db, await readFile('migrations/' + n, 'utf8'));
  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'm')
    .run();
  const now = Date.now();
  await db
    .prepare(
      'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    )
    .bind(session, token, owner, now + 3600000, now, now)
    .run();
  const cookie =
    'kino-owner.session_token=' +
    encodeURIComponent(token + '.' + (await makeSignature(token, secret)));
  const worker = await mf.getWorker('app');
  const call = async (method, path, body, label, limit = 50) => {
    const r = await worker.fetch(baseUrl + path, {
      method,
      headers: {
        Cookie: cookie,
        Origin: baseUrl,
        'Content-Type': 'application/json',
        'X-Kino-Expected-Actor': owner,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = await r.json();
    if (label) {
      const [fg, all] = r.headers.get('x-d1').split(' ');
      assert.ok(r.ok, `${label}: HTTP ${r.status}`);
      assert.ok(
        Number(all) <= limit,
        `${label}: ${all} D1 queries in one invocation`,
      );
      console.log(
        label.padEnd(22),
        'HTTP',
        r.status,
        ' D1 before response:',
        fg.padStart(3),
        ' D1 whole invocation:',
        all.padStart(3),
      );
    }
    return json;
  };
  const { workspace } = await call('POST', '/api/v1/workspaces', {
    name: 'm',
    requestId: randomUUID(),
  });
  const { project } = await call('POST', '/api/v1/projects', {
    workspaceId: workspace.id,
    name: 'p',
    requestId: randomUUID(),
  });
  const { album } = await call(
    'POST',
    `/api/v1/projects/${project.id}/albums`,
    { name: 'a', requestId: randomUUID() },
  );
  await call(
    'POST',
    `/api/v1/workspaces/${workspace.id}/image-processing-policy`,
    {
      requestId: randomUUID(),
      expectedRevision: 0,
      recipe: 'browser-first-jpeg-82-v1',
    },
  );
  const storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  const bytes = jpegFixture();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await call('GET', '/api/v1/me', null, 'GET /me');
  // The first photo pays the one-time schema checks; later ones are the steady state.
  for (const label of ['cold', 'warm']) {
    const { uploadSession } = await call(
      'POST',
      '/api/v1/uploads/init',
      {
        requestId: randomUUID(),
        workspaceId: workspace.id,
        projectId: project.id,
        albumId: album.id,
        originalFilename: label + '.jpg',
        expectedBytes: bytes.length,
        contentType: 'image/jpeg',
        sha256,
      },
      label + ' init',
    );
    const path = '/api/v1/uploads/' + uploadSession.id;
    await call(
      'POST',
      path + '/authorize',
      { requestId: randomUUID() },
      label + ' authorize',
    );
    const row = await db
      .prepare('SELECT object_key FROM upload_sessions WHERE id=?')
      .bind(uploadSession.id)
      .first();
    await storage.put(row.object_key, bytes, {
      httpMetadata: { contentType: 'image/jpeg' },
      sha256: Buffer.from(sha256, 'hex'),
    });
    await call(
      'POST',
      path + '/complete',
      { requestId: randomUUID() },
      label + ' complete',
      label === 'warm' ? 10 : 50,
    );
  }
  const imported = await db
    .prepare('SELECT count(*) AS n FROM photographer_photo_metadata')
    .first();
  assert.equal(
    imported.n,
    2,
    'both completions must still import photographer metadata',
  );
  // 0074 narrows the capacity view to open reservations; it must count the same rows.
  await call('POST', '/api/v1/uploads/init', {
    requestId: randomUUID(),
    workspaceId: workspace.id,
    projectId: project.id,
    albumId: album.id,
    originalFilename: 'open.jpg',
    expectedBytes: bytes.length,
    contentType: 'image/jpeg',
    sha256,
  });
  const open = `SELECT u.id FROM upload_sessions u WHERE u.status='reserved'
    AND NOT EXISTS(SELECT 1 FROM upload_completions c WHERE c.upload_session_id=u.id)
    AND NOT EXISTS(SELECT 1 FROM upload_version_completions c WHERE c.upload_session_id=u.id)`;
  const ids = async (q) =>
    (await db.prepare(q).all()).results
      .map((r) => r.id ?? r.upload_session_id)
      .sort();
  const expected = await ids(open);
  assert.equal(expected.length, 1, 'one open reservation');
  assert.deepEqual(
    await ids('SELECT upload_session_id FROM upload_open_reservations'),
    expected,
    'open-reservation table matches the original predicate',
  );
  console.log(
    'passed: per-photo upload requests fit the Free plan D1 query budget',
  );

  // The one-query Owner check must admit exactly what Better Auth admits.
  const me = async (value) => {
    const r = await worker.fetch(baseUrl + '/api/v1/me', {
      headers: value === null ? {} : { Cookie: value },
    });
    await r.body?.cancel();
    return [r.status, r.headers.get('x-d1')];
  };
  const signed = async (value, key = secret) =>
    'kino-owner.session_token=' +
    encodeURIComponent(value + '.' + (await makeSignature(value, key)));
  assert.deepEqual(await me(cookie), [200, '1 1'], 'valid Owner: one query');
  const rejected = {
    'no cookie': null,
    'unsigned token': 'kino-owner.session_token=' + token,
    'wrong secret': await signed(token, secret + 'x'),
    'garbage signature': 'kino-owner.session_token=' + token + '.nope',
    'broken encoding': 'kino-owner.session_token=%E0%A4%A',
    'unknown token': await signed(randomUUID()),
    'other cookie name': cookie.replace('kino-owner', 'other'),
  };
  for (const [name, value] of Object.entries(rejected))
    assert.equal((await me(value))[0], 401, name);
  const expired = randomUUID();
  await db
    .prepare(
      'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    )
    .bind(randomUUID(), expired, owner, now - 1000, now, now)
    .run();
  assert.equal((await me(await signed(expired)))[0], 401, 'expired session');
  await db.prepare('UPDATE owners SET enabled=0').run();
  assert.equal((await me(cookie))[0], 403, 'disabled Owner');
  await db.prepare('UPDATE owners SET enabled=1').run();
  const stranger = randomUUID();
  await db
    .prepare(
      'INSERT INTO users(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)',
    )
    .bind(stranger, 'x', stranger + '@example.invalid', now, now)
    .run();
  await db
    .prepare('UPDATE owner_sessions SET userId=? WHERE token=?')
    .bind(stranger, token)
    .run();
  assert.equal((await me(cookie))[0], 403, 'signed-in non-Owner');
  await db
    .prepare('DELETE FROM owner_sessions WHERE token=?')
    .bind(token)
    .run();
  assert.equal((await me(cookie))[0], 401, 'revoked session');
  console.log('passed: one-query Owner check keeps 401 and 403 behaviour');
} finally {
  await mf.dispose();
}
