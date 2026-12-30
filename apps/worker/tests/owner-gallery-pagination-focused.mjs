import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { makeSignature } from 'better-auth/crypto';
import { applyMigration } from './apply-migration.mjs';
import { guestDownloadChecks } from './guest-downloads.mjs';
import { chromium, expect } from '@playwright/test';
const base = 'http://127.0.0.1:8796',
  owner = randomUUID(),
  sid = randomUUID(),
  token = randomUUID();
const secret = 'guest-entry-isolated-secret-at-least-forty-characters';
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
  GUEST_SELECTION_ENABLED: 'true',
  BETTER_AUTH_SECRET: secret,
  R2_ACCOUNT_ID: 'a'.repeat(32),
  R2_ACCESS_KEY_ID: 'synthetic-test-access',
  R2_SECRET_ACCESS_KEY: 'synthetic-test-not-real-secret',
  R2_BUCKET_NAME: 'guest-entry-isolated',
};
const worker = (name, exchange) => ({
  name,
  modules: true,
  scriptPath: resolve('.build/index.js'),
  outboundService: async () =>
    new Response('Outbound blocked', { status: 503 }),
  compatibilityDate: '2026-10-23',
  compatibilityFlags: ['nodejs_compat'],
  bindings: {
    ...bindings,
    GUEST_EXCHANGE_ENABLED: exchange,
    GUEST_FEEDBACK_ENABLED: name === 'guest-feedback-test' ? 'true' : 'false',
  },
  d1Databases: { DB: 'guest-entry-isolated' },
  r2Buckets: { PRIMARY_STORAGE: 'guest-entry-isolated' },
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
    workers: [worker('app', 'true')],
  }),
);
try {
  const db = await mf.getD1Database('DB', 'app'),
    storage = await mf.getR2Bucket('PRIMARY_STORAGE', 'app');
  for (const name of (await readdir('migrations'))
    .filter((x) => /^\d{4}.*\.sql$/.test(x))
    .sort())
    await applyMigration(db, await readFile('migrations/' + name, 'utf8'));
  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'guest-entry-focused')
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

  const api = `/api/v1/albums/${fixture.albumId}/photos`;
  const initial = await app.fetch(
    new Request(base + api, { headers: { Cookie: cookie } }),
  );
  assert.equal(initial.status, 200);
  const nativePhoto = (await initial.json()).photos[0];
  const jpeg = await readFile('../web/target-ui/assets/home-demo/demo-01.webp');
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [total, width] of [
      [255, 1440],
      [1000, 390],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height: 760 },
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      await context.addCookies([
        {
          name: 'kino-owner.session_token',
          value: cookie.split('=')[1],
          url: base,
        },
      ]);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const reads = [];
      let failNext = false;
      let holdNext;
      let releaseNext;
      let thumbnail = 0;
      let preview = 0;
      const photos = Array.from({ length: total }, (_, n) => ({
        ...nativePhoto,
        id: id(n + 100),
        versionId: id(n + 10100),
        linkId: 10000 + n,
        filename: `KINO_${String(n + 1).padStart(4, '0')}.jpg`,
        processing: 'succeeded',
        width: 320,
        height: 213,
        createdAt: new Date(now - n * 1000).toISOString(),
        thumbnailUrl: `/api/v1/photos/${id(n + 100)}/thumbnail`,
        previewUrl: `/api/v1/photos/${id(n + 100)}/preview`,
      }));
      await page.route('**/*', async (route) => {
        const r = route.request(),
          url = new URL(r.url());
        if (url.origin !== base)
          return route.fulfill({ status: 404, body: 'Outbound blocked' });
        if (url.pathname === api) {
          const start = Number(url.searchParams.get('cursor') || 0);
          reads.push(start);
          if (start && failNext) {
            failNext = false;
            return route.fulfill({
              status: 503,
              json: { error: { code: 'SERVICE_NOT_READY' } },
            });
          }
          if (start === 48 && holdNext) await holdNext;
          return route.fulfill({
            json: {
              photos: photos.slice(start, start + 24),
              nextCursor: start + 24 < total ? String(start + 24) : null,
            },
          });
        }
        if (
          url.pathname === `/api/v1/projects/${fixture.projectId}/album-counts`
        )
          return route.fulfill({
            json: { counts: [{ id: fixture.albumId, photos: total }] },
          });
        if (
          /^\/api\/v1\/photos\/[^/]+\/(thumbnail|preview)$/.test(url.pathname)
        ) {
          if (url.pathname.endsWith('/thumbnail')) thumbnail++;
          else preview++;
          return route.fulfill({ contentType: 'image/webp', body: jpeg });
        }
        if (r.method() !== 'GET' && r.method() !== 'HEAD')
          return route.fulfill({
            status: 403,
            json: { error: { code: 'LOCAL_WRITE_BLOCKED' } },
          });
        try {
          const resp = await app.fetch(
            new Request(r.url(), {
              method: r.method(),
              headers: await r.allHeaders(),
              redirect: 'manual',
            }),
          );
          return await route.fulfill({
            status: resp.status,
            headers: Object.fromEntries(resp.headers.entries()),
            body: Buffer.from(await resp.arrayBuffer()),
          });
        } catch {
          if (!page.isClosed()) await route.abort('failed').catch(() => {});
        }
      });
      await page.goto(base + '/dashboard/projects/' + fixture.projectId, {
        waitUntil: 'domcontentloaded',
      });
      await page
        .getByTestId('album-card-' + fixture.albumId)
        .getByRole('button', { name: /開啟相簿/ })
        .click();
      const cards = page
        .getByTestId('owner-gallery-photos')
        .locator('li.gallery-photo-card');
      await expect(cards).toHaveCount(24);
      const sort = page.locator('select.gallery-sort-select');
      await expect(sort).toHaveAttribute('aria-label', '排序已載入照片');
      const sortText = await sort.locator('option:checked').innerText();
      await expect(
        page.getByTestId('owner-gallery-loaded-scope'),
      ).toContainText(`已載入 24 / ${total} 張照片 · 排序限已載入照片`);
      // Opening first card while sentinel remains well below viewport ensures next page stays untouched.
      await cards
        .first()
        .locator('button')
        .filter({ has: page.locator('img') })
        .first()
        .click();
      const dialog = page.locator('.kino-photo-detail-dialog');
      await expect(dialog).toBeVisible();
      const next = dialog.locator('button[aria-label="下一張"]');
      for (let i = 0; i < 23; i++) await page.keyboard.press('ArrowRight');
      const index = dialog.locator('.kino-photo-detail-index');
      await expect(index).toContainText('24 / 24');
      {
        await expect(next).toBeEnabled();
        failNext = true;
        await next.click();
        await expect(dialog.getByText(/載入後續照片失敗/)).toBeVisible();
        await expect(index).toContainText('24 / 24');
        await next.click();
        await expect(index).toContainText('25 / 48');
        await expect(cards).toHaveCount(48);
      }
      assert.deepEqual(
        reads.filter((n) => n > 0),
        [24, 24],
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      console.log(
        JSON.stringify({
          total,
          width,
          index: await index.innerText(),
          nextEnabled: await next.isEnabled(),
          sortText,
          reads,
          preview,
          thumbnail,
          errors,
        }),
      );
      let selectedCount = 48;
      if (total === 255) {
        for (let i = 0; i < 23; i++) await page.keyboard.press('ArrowRight');
        await expect(index).toContainText('48 / 48');
        holdNext = new Promise((resolve) => {
          releaseNext = resolve;
        });
        await next.click();
        await expect.poll(() => reads.filter((n) => n === 48).length).toBe(1);
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        releaseNext();
        await expect(cards).toHaveCount(72);
        await expect(dialog).toBeHidden();
        assert.equal(reads.filter((n) => n === 48).length, 1);
        selectedCount = 72;
      } else {
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      }
      // Enter multi-select from download menu; no download committed.
      await page.locator('.owner-gallery-more > summary').click();
      await page.getByRole('button', { name: '多選照片', exact: true }).click();
      const tray = page.locator('.owner-multi-tray');
      await expect(tray).toBeVisible();
      const pickAll = tray.getByRole('button', { name: /全選/ });
      const pickLabel = await pickAll.innerText();
      await pickAll.click();
      console.log(
        JSON.stringify({
          total,
          width,
          pickLabel,
          tray: await tray.innerText(),
          currentlyLoaded: await cards.count(),
          reads,
        }),
      );
      assert.match(pickLabel, /已載入/);
      await expect(tray).toContainText(`已勾選 ${selectedCount} 張`);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      assert.equal(errors.length, 0);
      await context.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await mf.dispose();
}
