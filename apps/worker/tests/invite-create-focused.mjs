import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { makeSignature } from 'better-auth/crypto';
import { applyMigration } from './apply-migration.mjs';
import { guestDownloadChecks } from './guest-downloads.mjs';
import { runInviteCreateUiChecks } from './invite-create-ui-browser.mjs';
const base = 'http://127.0.0.1:8798',
  owner = randomUUID(),
  sid = randomUUID(),
  token = randomUUID();
const secret = 'invite-create-isolated-secret-at-least-forty-characters';
const bindings = {
  APP_ENV: 'local',
  ALBUM_ACTIVATION_ENABLED: 'true',
  APP_URL: base,
  REGISTRATION_MODE: 'closed',
  STORAGE_AUTODELETE_ENABLED: 'false',
  STORAGE_RETENTION_DRY_RUN: 'true',
  MULTI_ACCOUNT_STORAGE_ENABLED: 'false',
  DIRECT_UPLOAD_ENABLED: 'true',
  GUEST_EXCHANGE_ENABLED: 'true',
  GUEST_INVITE_ISSUANCE_ENABLED: 'true',
  GUEST_DOWNLOADS_ENABLED: 'false',
  GUEST_SELECTION_ENABLED: 'true',
  PHOTO_VERSIONS_ENABLED: 'true',
  GUEST_FEEDBACK_ENABLED: 'true',
  GUEST_TAGS_ENABLED: 'true',
  GUEST_HISTORY_ENABLED: 'true',
  GUEST_ANNOTATIONS_ENABLED: 'true',
  GUEST_COMMENTS_ENABLED: 'true',
  GUEST_VERSION_COMPARISON_ENABLED: 'true',
  BETTER_AUTH_SECRET: secret,
  R2_ACCOUNT_ID: 'a'.repeat(32),
  R2_ACCESS_KEY_ID: 'synthetic-test-access',
  R2_SECRET_ACCESS_KEY: 'synthetic-test-not-real-secret',
  R2_BUCKET_NAME: 'invite-create-isolated',
};
const worker = (name, exchange) => ({
  name,
  modules: true,
  scriptPath: resolve('.build/index.js'),
  compatibilityDate: '2026-10-23',
  compatibilityFlags: ['nodejs_compat'],
  outboundService: async () =>
    new Response('Outbound blocked', { status: 503 }),
  bindings: { ...bindings, GUEST_EXCHANGE_ENABLED: exchange },
  d1Databases: { DB: 'invite-create-isolated' },
  r2Buckets: { PRIMARY_STORAGE: 'invite-create-isolated' },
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
    workers: [worker('app', 'true'), worker('disabled', 'false')],
  }),
);
try {
  const db = await mf.getD1Database('DB', 'app'),
    storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  const migrationNames = (await readdir('migrations'))
    .filter((x) => /^\d{4}.*\.sql$/.test(x))
    .sort();
  for (const name of migrationNames)
    await applyMigration(db, await readFile('migrations/' + name, 'utf8'));
  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'invite-create-focused')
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
  const request = (path, init = {}) => mf.dispatchFetch(base + path, init);
  const app = await mf.getWorker('app');
  const { fixture } = await guestDownloadChecks({
    db,
    storage,
    worker: app,
    request,
    owner,
    ownerSessionId: sid,
    ownerCookie: cookie,
    base,
    fixtureOnly: true,
  });
  console.log('Invite creation synthetic fixture ready');
  // Use the same-album fixture twice: the new link must not grant changes to the other.
  const api = (path, method, headers, body) =>
    app.fetch(
      new Request(base + path, {
        method,
        headers: {
          Origin: base,
          'Content-Type': 'application/json',
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  for (const enabled of [false, true]) {
    const permissions = Object.fromEntries(
      [
        'view',
        'download_preview',
        'download_original',
        'select',
        'rate',
        'favorite',
        'tag',
        'annotate',
        'comment',
        'submit',
        'view_own_history',
        'compare_versions',
      ].map((x) => [
        'can_' + x,
        x === 'view' || (enabled && (x === 'select' || x === 'submit')),
      ]),
    );
    const pickRange = enabled
      ? { minimum: 2, maximum: 3 }
      : { minimum: 0, maximum: 0 };
    const grant = await api(
      '/api/v1/projects/' + fixture.projectId + '/invites',
      'POST',
      { Cookie: cookie },
      {
        requestId: randomUUID(),
        albumIds: [fixture.albumId],
        permissions,
        pickRange,
        accessMode: 'link_only',
        maxUses: null,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      },
    );
    const issued = await grant.json();
    assert.equal(grant.status, 200, JSON.stringify(issued.error));
    const exchange = await api(
      '/api/guest/exchange',
      'POST',
      { 'CF-Connecting-IP': enabled ? '198.51.100.248' : '198.51.100.249' },
      {
        requestId: randomUUID(),
        token: issued.token,
        displayName: 'Private fixture',
      },
    );
    assert.equal(exchange.status, 200);
    const guestCookie = exchange.headers
      .getSetCookie()
      .find((x) => x.startsWith('kino_guest='))
      ?.split(';')[0];
    assert.ok(guestCookie);
    const guest = { Cookie: guestCookie };
    const selection = '/api/guest/albums/' + fixture.albumId + '/selection';
    const read = await api(selection, 'GET', guest);
    const readBody = await read.json();
    const written = await api(
      '/api/guest/albums/' +
        fixture.albumId +
        '/photos/' +
        fixture.photoId +
        '/selection',
      'PUT',
      guest,
      { requestId: randomUUID(), selected: true, versionId: fixture.versionId },
    );
    if (enabled) {
      assert.equal(read.status, 200);
      const policy = readBody.selectionPolicy;
      assert.equal(policy.source, 'invite');
      assert.equal(policy.minimum, 2);
      assert.equal(policy.maximum, 3);
      assert.equal(written.ok, true);
      const selectionState = await (await api(selection, 'GET', guest)).json();
      assert.equal(selectionState.selectedCount, 1);
      const sub = await api(selection + '/submit', 'POST', guest, {
        requestId: randomUUID(),
        expectedRoundNo: selectionState.roundNo,
        expectedRevision: selectionState.selectionRevision,
      });
      assert.equal((await sub.json()).error?.code, 'SELECTION_MINIMUM_NOT_MET');
    } else {
      assert.equal(read.status, 401);
      assert.equal(readBody.error.code, 'GUEST_ACCESS_REQUIRED');
      assert.equal(written.status, 401);
      assert.equal((await written.json()).error.code, 'GUEST_ACCESS_REQUIRED');
    }
  }
  console.log(
    'Passed real guest 0/0 read/write denial and positive invite policy/minimum.',
  );
  await runInviteCreateUiChecks({
    worker: app,
    verifyDraftActivation: true,
    expectFullAdvancedDefaults: true,
    disabledWorker: await mf.getWorker('disabled'),
    base,
    ownerCookie: cookie.slice('kino-owner.session_token='.length),
    projectId: fixture.projectId,
    albumId: fixture.albumId,
    db,
  });
  assert.deepEqual(
    (await db.prepare('PRAGMA foreign_key_check').all()).results,
    [],
  );
  await writeFile(
    '.local/invite-create-focused-proof.json',
    JSON.stringify({
      status: 'passed_isolated_invite_creation_modal',
      runner: 'runInviteCreateUiChecks',
      schemaMigrations: migrationNames.length,
      pickRange:
        '0/0 denies guest selection; positive range enforced by API and D1',
      scope: 'fresh ephemeral D1/R2 only',
      realOAuth: false,
      remoteProvider: false,
    }) + '\n',
  );
  console.log('passed: isolated invite creation modal browser regression');
} finally {
  await mf.dispose();
}
