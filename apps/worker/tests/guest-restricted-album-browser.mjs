import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { makeSignature } from 'better-auth/crypto';
import { chromium, expect } from '@playwright/test';
import { applyMigration } from './apply-migration.mjs';
import { guestDownloadChecks } from './guest-downloads.mjs';

// Run from apps/worker after pnpm build. Real local D1/R2 and the built app,
// plus a simulated temporary response. No public or hosted requests.
const base = 'http://127.0.0.1:8799';
const owner = randomUUID(),
  ownerSessionId = randomUUID(),
  ownerToken = randomUUID();
const secret =
  'restricted-album-browser-isolated-secret-at-least-forty-characters';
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
          new Response('Outbound blocked', { status: 503 }),
        bindings: {
          APP_ENV: 'local',
          APP_URL: base,
          REGISTRATION_MODE: 'closed',
          STORAGE_AUTODELETE_ENABLED: 'false',
          STORAGE_RETENTION_DRY_RUN: 'true',
          MULTI_ACCOUNT_STORAGE_ENABLED: 'false',
          DIRECT_UPLOAD_ENABLED: 'true',
          PHOTO_VERSIONS_ENABLED: 'true',
          GUEST_INVITE_ISSUANCE_ENABLED: 'true',
          GUEST_EXCHANGE_ENABLED: 'true',
          GUEST_SELECTION_ENABLED: 'true',
          GUEST_DOWNLOADS_ENABLED: 'true',
          APPROVED_DELIVERIES_ENABLED: 'false',
          BETTER_AUTH_SECRET: secret,
          R2_ACCOUNT_ID: 'a'.repeat(32),
          R2_ACCESS_KEY_ID: 'restricted-album-synthetic-key',
          R2_SECRET_ACCESS_KEY: 'restricted-album-synthetic-secret',
          R2_BUCKET_NAME: 'restricted-album-isolated',
        },
        d1Databases: { DB: 'restricted-album-isolated' },
        r2Buckets: { PRIMARY_STORAGE: 'restricted-album-isolated' },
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
let browser;
try {
  const db = await mf.getD1Database('DB', 'app'),
    worker = await mf.getWorker('app'),
    storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  const migrations = (await readdir('migrations'))
    .filter((name) => /^\d{4}.*\.sql$/.test(name))
    .sort();
  for (const name of migrations)
    await applyMigration(db, await readFile('migrations/' + name, 'utf8'));
  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'restricted-album-fixture')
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
  const expiredCookie = randomBytes(32).toString('hex');
  const expiredHash = createHash('sha256')
    .update('kino-pic:guest-session:v1:' + expiredCookie)
    .digest('hex');
  const expiresAt = Date.now() + 5000;
  await db
    .prepare(
      'INSERT INTO guest_sessions(id,invite_id,guest_id,secret_hash,expires_at_ms) VALUES(?,?,?,?,?)',
    )
    .bind(
      randomUUID(),
      fixture.viewGuest.inviteId,
      fixture.viewGuest.guestId,
      expiredHash,
      expiresAt,
    )
    .run();
  assert.equal(
    (
      await worker.fetch(
        new Request(base + '/api/guest/albums/' + fixture.albumId + '/access', {
          headers: { Cookie: 'kino_guest=' + expiredCookie },
        }),
      )
    ).status,
    200,
    'The short-lived session must initially be valid.',
  );
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, expiresAt - Date.now() + 100)),
  );

  browser = await chromium.launch({ headless: true });
  const invalidMessage = '此連結目前無法使用，請聯絡攝影師。';
  const availableMessage = '相簿目前無法瀏覽；已開放的下載或交付顯示於下方。';
  const unknownMessage =
    '相簿目前無法瀏覽；如有開放下載或交付，內容會顯示於下方。';
  const originalHref =
    '/api/guest/photos/' +
    fixture.photoId +
    '/versions/' +
    fixture.versionId +
    '/downloads/original';
  for (const width of [320, 390, 1440]) {
    for (const mode of [
      'forbidden',
      'download-only',
      'expired',
      'malformed',
      'transient-download',
      'transient-gallery',
    ]) {
      const context = await browser.newContext({
        viewport: { width, height: 850 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      const cookie =
        mode === 'expired'
          ? expiredCookie
          : mode === 'download-only' || mode === 'transient-download'
            ? fixture.downloadGuest.cookie
            : fixture.viewGuest.cookie;
      const albumId =
        mode === 'forbidden'
          ? fixture.unsharedAlbumId
          : mode === 'malformed'
            ? 'not-a-uuid'
            : fixture.albumId;
      await context.addCookies([
        {
          name: 'kino_guest',
          value: cookie,
          url: base,
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);
      const page = await context.newPage();
      const errors = [],
        reads = [];
      let blockDownloads = mode === 'transient-download';
      let galleryReads = 0;
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', async (route) => {
        const incoming = route.request(),
          url = new URL(incoming.url());
        if (url.origin !== base) return route.abort('blockedbyclient');
        const path = url.pathname;
        const group = '/api/guest/albums/' + albumId;
        const isApi = path.startsWith('/api/');
        if (path === group + '/photos') galleryReads++;
        if (
          (blockDownloads && path === group + '/downloads') ||
          (mode === 'transient-gallery' &&
            path === group + '/photos' &&
            galleryReads === 1)
        ) {
          reads.push({ path, status: 503, method: incoming.method() });
          return route.fulfill({
            status: 503,
            json: { error: { code: 'SERVICE_NOT_READY' } },
          });
        }
        const method = incoming.method();
        const response = await worker.fetch(
          new Request(incoming.url(), {
            method,
            headers: await incoming.allHeaders(),
            redirect: 'manual',
            ...(method === 'GET' || method === 'HEAD'
              ? {}
              : { body: incoming.postDataBuffer() ?? undefined }),
          }),
        );
        if (isApi) reads.push({ path, status: response.status, method });
        return route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      try {
        await page.goto(base + '/guest/albums/' + albumId, {
          waitUntil: 'domcontentloaded',
        });
        const restrictedHeading = page.getByRole('heading', {
          level: 1,
          name: 'Kino Pick 相簿連結',
          exact: true,
        });
        const downloadHeading = page.getByRole('heading', {
          level: 1,
          name: 'Kino Pick 照片下載',
          exact: true,
        });
        const downloadPanel = page.getByTestId('guest-downloads-panel');
        if (mode === 'malformed') {
          await expect(
            page.getByText('找不到這個頁面。可能是網址少了幾個字。', {
              exact: true,
            }),
          ).toBeVisible();
          assert.equal(
            reads.filter(({ path }) => path.startsWith('/api/guest/albums/'))
              .length,
            0,
          );
          await expect(downloadHeading).toHaveCount(0);
        } else if (mode === 'transient-gallery') {
          await expect(
            page.getByRole('list', { name: '相簿照片列表' }),
          ).toBeVisible({ timeout: 10000 });
          await expect(
            page.getByText(invalidMessage, { exact: true }),
          ).toHaveCount(0);
          await expect(restrictedHeading).toHaveCount(0);
          assert.equal(galleryReads, 2);
        } else if (mode === 'download-only' || mode === 'transient-download') {
          if (mode === 'transient-download') {
            await expect(downloadPanel.getByRole('alert')).toBeVisible({
              timeout: 12000,
            });
            await expect(restrictedHeading).toBeVisible();
            await expect(downloadHeading).toHaveCount(0);
            await expect(
              page.getByText(unknownMessage, { exact: true }),
            ).toBeVisible();
            await expect(
              page.getByText(invalidMessage, { exact: true }),
            ).toHaveCount(0);
            await expect(
              downloadPanel.locator('a[href*="/downloads/"]'),
            ).toHaveCount(0);
            blockDownloads = false;
            await downloadPanel
              .getByRole('button', { name: '重試', exact: true })
              .click();
          }
          await expect(downloadHeading).toBeVisible({ timeout: 10000 });
          await expect(
            page.getByText(availableMessage, { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByText(invalidMessage, { exact: true }),
          ).toHaveCount(0);
          await expect(
            downloadPanel.getByRole('link', { name: /下載原圖/ }),
          ).toHaveAttribute('href', originalHref);
          await expect(
            downloadPanel.getByRole('link', { name: /下載預覽/ }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('list', { name: '相簿照片列表' }),
          ).toHaveCount(0);
          assert.ok(
            reads.some(
              ({ path, status }) => path.endsWith('/photos') && status === 401,
            ),
          );
          assert.ok(
            reads.some(
              ({ path, status }) => path.endsWith('/access') && status === 401,
            ),
          );
          assert.ok(
            reads.some(
              ({ path, status }) =>
                path.endsWith('/downloads') && status === 200,
            ),
          );
        } else {
          await expect(
            page.getByText(invalidMessage, { exact: true }),
          ).toBeVisible({ timeout: 10000 });
          await expect(restrictedHeading).toBeVisible();
          await expect(downloadHeading).toHaveCount(0);
          await expect(downloadPanel).toHaveCount(0);
          await expect(page.getByTestId('approved-delivery-guest')).toHaveCount(
            0,
          );
          await expect(
            page.getByRole('list', { name: '相簿照片列表' }),
          ).toHaveCount(0);
          await expect(page.getByLabel('近期通知')).toHaveCount(0);
          await expect(page.locator('.guest-share-expiry')).toHaveCount(0);
          await expect(page.locator('a[href*="/downloads/"]')).toHaveCount(0);
          await expect(page.locator('img')).toHaveCount(1); // logo only
          for (const endpoint of ['access', 'photos', 'selection', 'downloads'])
            assert.ok(
              reads.some(
                ({ path, status }) =>
                  path.endsWith('/' + endpoint) && status === 401,
              ),
              endpoint,
            );
        }
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                document.documentElement.scrollWidth <=
                document.documentElement.clientWidth,
            ),
          )
          .toBe(true);
        assert.equal(errors.length, 0, errors.join('\n'));
        assert.ok(
          reads.every(({ method }) => method === 'GET' || method === 'HEAD'),
          'Rendering fallback must not issue mutations.',
        );
        console.log('PASS', width, mode);
      } finally {
        await context.close();
      }
    }
  }
  assert.deepEqual(
    (await db.prepare('PRAGMA foreign_key_check').all()).results,
    [],
  );
  console.log(
    'PASS: all 18 restricted-album cases (three widths, native and simulated temporary responses).',
  );
} finally {
  if (browser) await browser.close();
  await mf.dispose();
}
