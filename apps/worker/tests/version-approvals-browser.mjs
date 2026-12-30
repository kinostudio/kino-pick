import { currentContentId } from './current-content-id.mjs';
import { applyMigration } from './apply-migration.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeSignature } from 'better-auth/crypto';
import { chromium, expect } from '@playwright/test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { photoDisplayName } from '../../web/target-ui/photo-filename.ts';
import { guestDownloadChecks } from './guest-downloads.mjs';

const temporary = await mkdtemp(
  join(tmpdir(), 'kino-version-approvals-browser-'),
);
const authSecret =
  'version-approvals-browser-isolated-secret-at-least-forty-characters';
const owner = randomUUID();
const ownerSessionId = randomUUID();
const ownerToken = randomUUID();
const bridgeErrors = [];
const deliveryResponses = [];
const zipResponses = [];
let worker;
let mf;

const server = createServer(async (incoming, outgoing) => {
  try {
    if (!worker) throw new Error('Isolated Miniflare Worker is not ready');
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (
        value !== undefined &&
        !['connection', 'content-length', 'host'].includes(name.toLowerCase())
      )
        headers.set(name, Array.isArray(value) ? value.join(',') : value);
    }
    headers.set('CF-Connecting-IP', '198.51.100.97');
    const method = incoming.method ?? 'GET';
    const url = new URL(incoming.url ?? '/', base);
    const response = await worker.fetch(
      new Request(url, {
        method,
        headers,
        redirect: 'manual',
        ...(method === 'GET' || method === 'HEAD'
          ? {}
          : { body: Buffer.concat(chunks) }),
      }),
    );
    const body = Buffer.from(await response.arrayBuffer());
    if (
      url.pathname.startsWith('/api/guest/albums/') &&
      url.pathname.includes('/deliveries/') &&
      url.pathname.includes('/assets/') &&
      url.pathname.endsWith('/download')
    ) {
      deliveryResponses.push({
        url: url.pathname + url.search,
        status: response.status,
        size: body.byteLength,
        sha256: createHash('sha256').update(body).digest('hex'),
        contentType: response.headers.get('content-type'),
        contentDisposition: response.headers.get('content-disposition'),
      });
    }
    if (
      url.pathname.startsWith('/api/guest/albums/') &&
      url.pathname.includes('/delivery-zips/') &&
      url.pathname.endsWith('/download')
    ) {
      zipResponses.push({
        path: url.pathname,
        status: response.status,
        size: body.byteLength,
        sha256: createHash('sha256').update(body).digest('hex'),
        contentType: response.headers.get('content-type'),
        contentDisposition: response.headers.get('content-disposition'),
      });
    }
    const responseHeaders = new Headers(response.headers);
    for (const name of [
      'connection',
      'content-length',
      'keep-alive',
      'transfer-encoding',
      'upgrade',
    ])
      responseHeaders.delete(name);
    outgoing.writeHead(
      response.status,
      Object.fromEntries(responseHeaders.entries()),
    );
    outgoing.end(body);
  } catch (error) {
    bridgeErrors.push(error instanceof Error ? error.message : String(error));
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.end();
  }
});

const port = await new Promise((resolvePort, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') {
      reject(new Error('Loopback browser bridge did not receive a TCP port'));
      return;
    }
    resolvePort(address.port);
  });
});
const base = 'http://127.0.0.1:' + port;
const migrationDirectory = resolve('migrations');
const appBindings = {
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
  GUEST_FEEDBACK_ENABLED: 'true',
  GUEST_SHARED_SELECTION_ENABLED: 'true',
  VERSION_APPROVALS_ENABLED: 'true',
  BETTER_AUTH_SECRET: authSecret,
  R2_ACCOUNT_ID: 'c'.repeat(32),
  R2_ACCESS_KEY_ID: 'synthetic-version-approvals-browser-access-key',
  R2_SECRET_ACCESS_KEY: 'synthetic-test-secret-never-for-production',
  R2_BUCKET_NAME: 'kino-version-approvals-browser-private',
};

function miniflareOptions(versionApprovalsEnabled, stateName) {
  return convertV4MiniflareOptions({
    workers: [
      {
        name: 'app',
        modules: true,
        scriptPath: resolve('.build/index.js'),
        compatibilityDate: '2026-10-23',
        compatibilityFlags: ['nodejs_compat'],
        bindings: {
          ...appBindings,
          VERSION_APPROVALS_ENABLED: versionApprovalsEnabled ? 'true' : 'false',
          APPROVED_DELIVERIES_ENABLED: versionApprovalsEnabled
            ? 'true'
            : 'false',
          DELIVERY_ZIP_ENABLED: versionApprovalsEnabled ? 'true' : 'false',
        },
        d1Databases: { DB: 'version-approvals-browser-isolated' },
        r2Buckets: { PRIMARY_STORAGE: 'version-approvals-browser-isolated' },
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
    d1Persist: join(temporary, 'd1-' + stateName),
    r2Persist: join(temporary, 'r2-' + stateName),
  });
}

function cookieParts(cookie) {
  const split = cookie.indexOf('=');
  assert.ok(split > 0);
  return { name: cookie.slice(0, split), value: cookie.slice(split + 1) };
}

async function openGuestDownloads(page) {
  const toggle = page.locator('button.guest-hero-button[aria-label="下載"]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
}

async function browserContext(browser, cookie) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    acceptDownloads: true,
  });
  const { name, value } = cookieParts(cookie);
  await context.addCookies([
    {
      name,
      value,
      url: base,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  const page = await context.newPage();
  return { context, page };
}

async function openOwnerLightbox(page, fixture) {
  const document = await page.goto(
    base + '/dashboard/projects/' + encodeURIComponent(fixture.projectId),
    { waitUntil: 'domcontentloaded' },
  );
  assert.equal(document?.status(), 200);
  await expect(
    page.getByRole('heading', {
      name: 'Guest download fixture',
      exact: true,
    }),
  ).toBeVisible();
  const openAlbum = page
    .getByTestId('album-card-' + fixture.albumId)
    .getByRole('button', {
      name: '開啟相簿 Guest download album',
      exact: true,
    });
  await openAlbum.click();
  assert.equal(await currentContentId(page, 'album'), fixture.albumId);
  await page
    .getByRole('button', {
      name: '開啟照片預覽：' + fixture.sourceFilename,
      exact: true,
    })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleName(fixture.sourceFilename);
  await expect(
    dialog.getByRole('heading', {
      name: fixture.sourceFilename,
      exact: true,
      level: 2,
      includeHidden: true,
    }),
  ).toHaveText(photoDisplayName(fixture.sourceFilename));
  await expect(
    dialog.getByRole('button', { name: '關閉', exact: true }),
  ).toBeVisible();
  return dialog;
}

async function openGuestLightbox(page, fixture, navigate = true) {
  if (navigate) {
    const document = await page.goto(
      base + '/guest/albums/' + encodeURIComponent(fixture.albumId),
      { waitUntil: 'domcontentloaded' },
    );
    assert.equal(document?.status(), 200);
  }
  await page
    .getByRole('button', {
      name: '檢視大圖 ' + fixture.sourceFilename,
      exact: true,
    })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('h2').first()).toHaveText(
    photoDisplayName(fixture.sourceFilename),
  );
  return dialog;
}

async function expectRecentNotification(page, text) {
  const notifications = page.locator('details.delivery-notifications');
  const summary = notifications.locator('summary');
  if (await notifications.evaluate((element) => element.open))
    await summary.click();
  await summary.click();
  await expect(
    notifications.locator('.delivery-notifications__panel'),
  ).toContainText(text);
  await summary.click();
}

async function closeQuietly(value) {
  if (value) await value.close();
}

try {
  mf = new Miniflare(miniflareOptions(true, 'on'));
  const db = await mf.getD1Database('DB', 'app');
  const migrationFiles = (await readdir(migrationDirectory))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  assert.ok(migrationFiles.includes('0054_version_approvals.sql'));
  for (const file of migrationFiles) {
    await applyMigration(
      db,
      (await readFile(join(migrationDirectory, file), 'utf8'))
        .split(/\r?\n/u)
        .filter((line) => line.trim() && !line.trim().startsWith('--'))
        .join(' '),
    );
  }

  await db
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'version-approvals-browser-isolated-owner')
    .run();
  const now = Date.now();
  await db
    .prepare(
      'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    )
    .bind(ownerSessionId, ownerToken, owner, now + 3_600_000, now, now)
    .run();
  const ownerCookie =
    'kino-owner.session_token=' +
    encodeURIComponent(
      ownerToken + '.' + (await makeSignature(ownerToken, authSecret)),
    );
  worker = await mf.getWorker('app');
  const request = (path, init = {}) => mf.dispatchFetch(base + path, init);
  const fixtureResult = await guestDownloadChecks({
    db,
    worker,
    request,
    owner,
    ownerSessionId,
    ownerCookie,
    base,
    storage: await mf.getR2Bucket('PRIMARY_STORAGE', 'app'),
    fixtureOnly: true,
  });
  const fixture = fixtureResult.fixture;
  const headResponse = await request(
    '/api/v1/photos/' + fixture.photoId + '/versions',
    { headers: { Cookie: ownerCookie } },
  );
  const headPayload = await headResponse.json();
  assert.equal(
    headResponse.status,
    200,
    'Owner photo-version head API: ' + JSON.stringify(headPayload),
  );
  assert.equal(headPayload.photoId, fixture.photoId);
  assert.equal(headPayload.current.versionId, fixture.versionId);
  process.stdout.write(
    'passed: Owner photo-version head API returns the fixture current version\n',
  );
  const authorizedGuest = await fixture.createGuest(5);
  const originalAsset = await db
    .prepare(
      "SELECT id,byte_size,mime,checksum_sha256 FROM photo_assets WHERE version_id=? AND asset_kind='original'",
    )
    .bind(fixture.versionId)
    .first();
  assert.ok(originalAsset?.id && originalAsset.checksum_sha256);
  const pageErrors = [];

  const browser = await chromium.launch({ headless: true });
  let ownerContext;
  let guestContext;
  let nonrecipientContext;
  try {
    const ownerSession = await browserContext(browser, ownerCookie);
    ownerContext = ownerSession.context;
    const ownerPage = ownerSession.page;
    ownerPage.on('pageerror', (error) => pageErrors.push(error.message));
    const ownerDialog = await openOwnerLightbox(ownerPage, fixture);
    await ownerDialog
      .getByRole('group', { name: '照片操作' })
      .getByRole('button', { name: '版本', exact: true })
      .click();
    await ownerDialog
      .locator('summary')
      .filter({ hasText: '確認與交付' })
      .click();
    const ownerPanel = ownerPage.getByTestId('version-approvals-owner');
    await expect(ownerPanel).toBeVisible();
    await expect(ownerPanel).toContainText('選擇適用此相簿的有效邀請');
    const selectedInviteLabel = ownerPanel.locator('label').filter({
      hasText:
        '邀請 ' +
        authorizedGuest.inviteId.slice(0, 8) +
        '…' +
        authorizedGuest.inviteId.slice(-4),
    });
    await expect(selectedInviteLabel).toHaveCount(1);
    await selectedInviteLabel.getByRole('checkbox').check();
    await ownerPanel.getByLabel(/我確認要為/u).check();
    const createButton = ownerPanel.getByRole('button', {
      name: '建立確認請求',
      exact: true,
    });
    await expect(createButton).toBeEnabled();
    await createButton.click();
    await expect(
      ownerPanel.getByRole('status').filter({ hasText: '確認請求已建立' }),
    ).toBeVisible();

    const requestRow = await db
      .prepare(
        'SELECT id,version_id,head_revision FROM version_approval_requests WHERE photo_id=?',
      )
      .bind(fixture.photoId)
      .first();
    assert.ok(requestRow?.id);
    assert.equal(requestRow.version_id, fixture.versionId);
    assert.equal(requestRow.head_revision, 0);
    const requestMember = await db
      .prepare(
        'SELECT invite_id FROM version_approval_request_invites WHERE approval_request_id=?',
      )
      .bind(requestRow.id)
      .first();
    assert.equal(requestMember?.invite_id, authorizedGuest.inviteId);
    process.stdout.write(
      'passed: Owner Lightbox pins the current version to the selected invitation\n',
    );

    const guestSession = await browserContext(
      browser,
      'kino_guest=' + authorizedGuest.cookie,
    );
    guestContext = guestSession.context;
    const guestPage = guestSession.page;
    guestPage.on('pageerror', (error) => pageErrors.push(error.message));
    const approvalPath =
      '/api/guest/albums/' +
      fixture.albumId +
      '/photos/' +
      fixture.photoId +
      '/version-approvals';
    const approvalReads = [];
    guestPage.on('request', (request) => {
      if (
        new URL(request.url()).pathname === approvalPath &&
        request.method() === 'GET'
      )
        approvalReads.push(request.url());
    });
    const initialReadPaths = [
      '/api/guest/feedback/capabilities',
      '/api/guest/albums/' + fixture.albumId + '/downloads',
      '/api/guest/albums/' + fixture.albumId + '/deliveries',
    ];
    const initialReadAttempts = new Map(
      initialReadPaths.map((path) => [path, 0]),
    );
    for (const path of initialReadPaths) {
      await guestPage.route(base + path, async (route) => {
        const attempt = initialReadAttempts.get(path) + 1;
        initialReadAttempts.set(path, attempt);
        if (attempt === 1) {
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'SERVICE_NOT_READY' } }),
          });
        } else await route.continue();
      });
    }
    const guestDocument = await guestPage.goto(
      base + '/guest/albums/' + encodeURIComponent(fixture.albumId),
      { waitUntil: 'domcontentloaded' },
    );
    assert.equal(guestDocument?.status(), 200);
    // No feedback rights: no capability read. The lightweight ZIP metadata
    // retries immediately; the full download and delivery panels load on demand.
    await expect
      .poll(() => [...initialReadAttempts.values()])
      .toEqual([0, 2, 0]);
    const downloadToggle = guestPage.locator(
      'button.guest-hero-button[aria-label="下載"]',
    );
    await downloadToggle.click();
    await expect
      .poll(() => [...initialReadAttempts.values()])
      .toEqual([0, 3, 2]);
    await expect(
      guestPage.getByTestId('guest-download-photo').first(),
    ).toBeAttached();
    await expect(
      guestPage.getByTestId('approved-delivery-guest'),
    ).toContainText('目前沒有提供給此邀請的成品交付。');
    await expect(
      guestPage.getByText('訪客回饋暫時無法載入。', { exact: true }),
    ).toHaveCount(0);
    for (const path of initialReadPaths) await guestPage.unroute(base + path);
    await downloadToggle.click();
    assert.equal(
      approvalReads.length,
      0,
      'No per-photo approval reads on the gallery or downloads panel',
    );
    const guestDialog = await openGuestLightbox(guestPage, fixture, false);
    process.stdout.write(
      'passed: Guest metadata reads recover once from transient503 without manual reload\n',
    );

    await guestPage
      .getByRole('dialog')
      .getByRole('group', { name: '照片操作' })
      .getByRole('button', { name: '版本', exact: true })
      .click();
    const guestPanel = guestPage.getByTestId('version-approvals-guest');
    await expect(guestPanel).toBeVisible();
    const guestItem = guestPanel.getByTestId('version-approvals-guest-item');
    await expect(guestItem).toHaveCount(1);
    assert.equal(
      approvalReads.length,
      1,
      'Lightbox opens with the same single scoped read used by approval panel',
    );
    // 5 = view + download original, explicitly not history comparison.
    // A pinned approval gives access only to the assigned version.
    await expect(guestDialog.getByTestId('guest-compare-open')).toHaveCount(0);
    await expect(
      guestDialog.getByRole('region', { name: '所有版本' }),
    ).toHaveCount(0);
    await guestPage.keyboard.press('Backslash');
    await expect(guestDialog.getByTestId('compare-canvas')).toHaveCount(0);
    await expect(guestItem).toBeVisible();
    // An already-authorized approval-only tab must retain recovery after a
    // transient failure without showing stale protected approval data.
    await guestPage.route(
      base + approvalPath,
      async (route) => {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'SERVICE_NOT_READY' } }),
        });
      },
      { times: 1 },
    );
    await guestPanel
      .getByRole('button', { name: '重新載入', exact: true })
      .click();
    await expect(guestPanel.getByRole('alert')).toBeVisible();
    await expect(guestItem).toHaveCount(0);
    await guestPage.unroute(base + approvalPath);
    await guestPanel
      .getByRole('button', { name: '重新載入', exact: true })
      .click();
    await expect(guestItem).toHaveCount(1);
    await expect(guestItem).toContainText('版本 1');
    await expect(guestItem).toContainText('目前版本');
    const previewDisclosure = guestItem.locator('summary');
    await expect(previewDisclosure).toHaveText('查看指定版本預覽');
    await previewDisclosure.click();
    const versionPreview = guestItem.getByRole('img', {
      name: fixture.sourceFilename + '，版本 1',
      exact: true,
    });
    await expect(versionPreview).toBeVisible();
    await expect
      .poll(
        () =>
          versionPreview.evaluate((image) => {
            const element = image;
            return element.complete && element.naturalWidth > 0;
          }),
        { timeout: 15000 },
      )
      .toBe(true);
    const previewUrl = await versionPreview.getAttribute('src');
    assert.ok(previewUrl);
    assert.ok(
      new URL(previewUrl, base).pathname
        .toLowerCase()
        .includes('/versions/' + fixture.versionId.toLowerCase() + '/'),
      'Guest preview URL must name the request pinned version',
    );
    await guestItem
      .getByRole('checkbox', {
        name: '我已查看指定的第 1 版。',
        exact: true,
      })
      .check();
    const confirmButton = guestItem.getByRole('button', {
      name: '確認此固定版本',
      exact: true,
    });
    await expect(confirmButton).toBeEnabled();
    await confirmButton.click();
    await expect(guestPanel.getByRole('status')).toContainText(
      '固定版本的確認已記錄',
    );
    await expect(guestItem).toContainText('已有受邀訪客完成確認');

    const receipt = await db
      .prepare(
        'SELECT count(*) AS count FROM version_approval_receipts WHERE approval_request_id=?',
      )
      .bind(requestRow.id)
      .first();
    assert.equal(Number(receipt?.count), 1);
    const audit = await db
      .prepare(
        "SELECT count(*) AS count FROM audit_events WHERE action='version_approval.confirmed' AND actor_id=?",
      )
      .bind(authorizedGuest.guestId)
      .first();
    assert.equal(Number(audit?.count), 1);

    const ownerNotificationPage = await ownerContext.newPage();
    ownerNotificationPage.on('pageerror', (error) =>
      pageErrors.push(error.message),
    );
    const ownerNotificationDocument = await ownerNotificationPage.goto(
      base + '/dashboard/projects/' + encodeURIComponent(fixture.projectId),
      { waitUntil: 'networkidle' },
    );
    assert.equal(ownerNotificationDocument?.status(), 200);
    await expect(
      ownerNotificationPage.locator('details.delivery-notifications'),
    ).toBeVisible();
    await expectRecentNotification(ownerNotificationPage, '客戶已確認版本');
    process.stdout.write(
      'passed: Owner header shows the Guest version confirmation notification\n',
    );

    let failDeliveryReadOnce = true;
    await ownerPage.route('**/api/v1/albums/**', async (route) => {
      if (
        failDeliveryReadOnce &&
        route.request().method() === 'GET' &&
        new URL(route.request().url()).pathname.endsWith('/deliveries')
      ) {
        failDeliveryReadOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'DELIVERY_UNAVAILABLE' } }),
        });
        return;
      }
      await route.continue();
    });
    const deliveryCapability = ownerPage.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === '/api/v1/deliveries/capabilities'
      );
    });
    await ownerPanel
      .getByRole('button', { name: '重新載入', exact: true })
      .click();
    await expect(
      ownerPanel.getByText('已有受邀訪客完成確認', { exact: false }),
    ).toBeVisible();
    assert.deepEqual(await (await deliveryCapability).json(), {
      enabled: true,
    });
    await expect(
      ownerPage.getByRole('button', { name: '重新載入交付狀態', exact: true }),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: '關閉', exact: true }),
    ).toBeEnabled();
    await expect(
      ownerPage.getByText('操作待確認', { exact: true }),
    ).toHaveCount(0);
    await ownerPage
      .getByRole('button', { name: '重新載入交付狀態', exact: true })
      .click();
    const ownerDeliveryPanel = ownerPage.getByTestId('approved-delivery-owner');
    await expect(ownerDeliveryPanel).toBeVisible();
    const deliveryRecipient = ownerDeliveryPanel.getByRole('checkbox').first();
    await expect(deliveryRecipient).toBeChecked();
    await deliveryRecipient.uncheck();
    await deliveryRecipient.check();
    await ownerDeliveryPanel
      .getByLabel(/將此已確認版本交付給本次指定客戶/u)
      .check();
    const publishDelivery = ownerDeliveryPanel.getByRole('button', {
      name: '交付已確認版本',
      exact: true,
    });
    await expect(publishDelivery).toBeEnabled();
    let failRecipientsOnce = true;
    await ownerPage.route('**/version-approvals/*/delivery', async (route) => {
      if (failRecipientsOnce && route.request().method() === 'POST') {
        failRecipientsOnce = false;
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'INVALID_DELIVERY_RECIPIENTS' },
          }),
        });
        return;
      }
      await route.continue();
    });
    await publishDelivery.click();
    await expect(
      ownerDeliveryPanel
        .getByRole('status')
        .filter({ hasText: '指定邀請已失效或不適用' }),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: '關閉', exact: true }),
    ).toBeEnabled();
    await expect(deliveryRecipient).toBeEnabled();
    assert.equal(
      (
        await db
          .prepare(
            "SELECT count(*) n FROM audit_events WHERE action='delivery.published'",
          )
          .first()
      ).n,
      0,
    );
    await deliveryRecipient.uncheck();
    await deliveryRecipient.check();
    await ownerDeliveryPanel
      .getByLabel(/將此已確認版本交付給本次指定客戶/u)
      .check();
    await expect(publishDelivery).toBeEnabled();
    await publishDelivery.click();
    await expect(ownerDeliveryPanel.getByRole('status')).toContainText(
      '已交付固定確認版本。',
    );
    await expect(ownerDeliveryPanel).toContainText('已交付');
    await ownerDeliveryPanel.screenshot({
      path: resolve(
        '.local/approved-delivery-owner-mobile-zip-notifications-complete.png',
      ),
    });

    const publication = await db
      .prepare(
        "SELECT event_id,after_json FROM audit_events WHERE action='delivery.published' AND actor_id=? AND photo_id=?",
      )
      .bind(owner, fixture.photoId)
      .first();
    assert.ok(publication?.event_id);
    const publishedManifest = JSON.parse(publication.after_json);
    assert.deepEqual(publishedManifest.inviteIds, [authorizedGuest.inviteId]);
    assert.equal(publishedManifest.item.asset.id, originalAsset.id);
    await expectRecentNotification(ownerNotificationPage, '成品交付已發布');

    await guestDialog.getByRole('button', { name: '關閉預覽' }).click();
    await guestPage.reload({ waitUntil: 'networkidle' });
    const guestAccessReads = [];
    guestPage.on('request', (request) => {
      const url = new URL(request.url());
      if (
        request.method() === 'GET' &&
        url.pathname === '/api/guest/albums/' + fixture.albumId + '/access'
      )
        guestAccessReads.push(url.pathname);
    });
    await openGuestDownloads(guestPage);
    const guestDeliveryPanel = guestPage.getByTestId('approved-delivery-guest');
    await expect(guestDeliveryPanel).toBeVisible();
    await expect(guestDeliveryPanel).toContainText('成品交付');
    await expect(guestDeliveryPanel).toContainText(fixture.sourceFilename);
    await expect(guestDeliveryPanel).toContainText('固定版本 1');
    await expectRecentNotification(guestPage, '有新的成品已發布');
    await openGuestDownloads(guestPage);

    const nonrecipientSession = await browserContext(
      browser,
      'kino_guest=' + fixture.viewGuest.cookie,
    );
    nonrecipientContext = nonrecipientSession.context;
    const nonrecipientPage = nonrecipientSession.page;
    const nonrecipientAccessReads = [];
    nonrecipientPage.on('pageerror', (error) => pageErrors.push(error.message));
    nonrecipientPage.on('request', (request) => {
      const url = new URL(request.url());
      if (
        request.method() === 'GET' &&
        url.pathname === '/api/guest/albums/' + fixture.albumId + '/access'
      )
        nonrecipientAccessReads.push(url.pathname);
    });
    const nonrecipientDeliveryRead = nonrecipientPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          '/api/guest/albums/' + fixture.albumId + '/deliveries' &&
        response.request().method() === 'GET',
    );
    const nonrecipientDocument = await nonrecipientPage.goto(
      base + '/guest/albums/' + encodeURIComponent(fixture.albumId),
      { waitUntil: 'networkidle' },
    );
    assert.equal(nonrecipientDocument?.status(), 200);
    // View-only nonrecipient sees the same photo, but not a versions tab.
    // Wait for the scoped approval list to actually return empty so this
    // assertion cannot accidentally pass before hydration or loading.
    const nonrecipientApprovals = nonrecipientPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === approvalPath &&
        response.request().method() === 'GET',
    );
    const nonrecipientDialog = await openGuestLightbox(
      nonrecipientPage,
      fixture,
      false,
    );
    const nonrecipientApprovalResponse = await nonrecipientApprovals;
    assert.equal(nonrecipientApprovalResponse.status(), 200);
    assert.deepEqual((await nonrecipientApprovalResponse.json()).requests, []);
    await expect(
      nonrecipientDialog.getByRole('button', { name: '版本', exact: true }),
    ).toHaveCount(0);
    await nonrecipientPage.keyboard.press('Backslash');
    await expect(nonrecipientDialog.getByTestId('compare-canvas')).toHaveCount(
      0,
    );
    await expect(
      nonrecipientDialog.getByTestId('version-approvals-guest'),
    ).toHaveCount(0);
    await nonrecipientDialog.getByRole('button', { name: '關閉預覽' }).click();
    // A view-only nonrecipient can discover scoped viewable deliveries without
    // advertising an unusable download action. Prove the native response is empty
    // before checking that the optional download surface stays hidden.
    const nonrecipientDeliveryResponse = await nonrecipientDeliveryRead;
    assert.equal(nonrecipientDeliveryResponse.status(), 200);
    assert.deepEqual(
      (await nonrecipientDeliveryResponse.json()).deliveries,
      [],
    );
    await expect(
      nonrecipientPage.getByRole('button', { name: '下載', exact: true }),
    ).toHaveCount(0);
    await expect(
      nonrecipientPage.getByTestId('approved-delivery-guest'),
    ).toBeHidden();
    await expect(nonrecipientPage.getByTestId('delivery-zip')).toHaveCount(0);
    const nonrecipientAccessBaseline = nonrecipientAccessReads.length;
    await expectRecentNotification(nonrecipientPage, '目前沒有近期通知。');
    assert.equal(
      nonrecipientAccessReads.length,
      nonrecipientAccessBaseline,
      'nonrecipient notification read does not add Guest access reads',
    );
    process.stdout.write(
      'passed: nonrecipient Guest sees no delivery notice or ZIP control and receives no extra access read\n',
    );

    const zipPanel = guestDeliveryPanel.getByTestId('delivery-zip');
    await expect(zipPanel).toBeVisible();
    await zipPanel.locator('summary').click();
    await expect(zipPanel).toContainText('已選 1 張');
    await expect(zipPanel.getByRole('checkbox')).toBeChecked();
    const zipAccessBaseline = guestAccessReads.length;
    await zipPanel
      .getByRole('button', { name: '準備下載', exact: true })
      .click();
    const zipLink = zipPanel.getByRole('link', {
      name: '下載 ZIP（1張）',
      exact: true,
    });
    await expect(zipLink).toBeVisible();
    assert.equal(
      guestAccessReads.length,
      zipAccessBaseline + 2,
      'ZIP preparation checks Guest identity before and after ticket creation',
    );
    const zipHref = await zipLink.getAttribute('href');
    assert.ok(zipHref);
    const zipUrl = new URL(zipHref, base);
    assert.equal(zipUrl.origin, base);
    const zipPrefix =
      '/api/guest/albums/' + fixture.albumId + '/delivery-zips/';
    assert.ok(zipUrl.pathname.startsWith(zipPrefix));
    assert.ok(zipUrl.pathname.endsWith('/download'));
    const zipTicketId = zipUrl.pathname.slice(
      zipPrefix.length,
      -'/download'.length,
    );
    assert.match(
      zipTicketId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    assert.match(
      zipUrl.searchParams.get('requestId') ?? '',
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const previousZipCount = zipResponses.length;
    const [nativeZipDownload] = await Promise.all([
      guestPage.waitForEvent('download'),
      zipLink.click(),
    ]);
    assert.equal(nativeZipDownload.suggestedFilename(), 'Kino-Pick.zip');
    const nativeZipPath = await nativeZipDownload.path();
    assert.ok(nativeZipPath, 'Chromium saved the generated ZIP attachment');
    const nativeZipBytes = await readFile(nativeZipPath);
    assert.equal(zipResponses.length, previousZipCount + 1);
    const nativeZipResponse = zipResponses.at(-1);
    assert.deepEqual(
      {
        path: nativeZipResponse.path,
        status: nativeZipResponse.status,
        size: nativeZipResponse.size,
        sha256: nativeZipResponse.sha256,
        contentType: nativeZipResponse.contentType,
      },
      {
        path: zipUrl.pathname,
        status: 200,
        size: nativeZipBytes.byteLength,
        sha256: createHash('sha256').update(nativeZipBytes).digest('hex'),
        contentType: 'application/zip',
      },
    );
    assert.match(nativeZipResponse.contentDisposition ?? '', /^attachment;/i);
    const python =
      process.env.PYTHON ??
      (process.platform === 'win32' ? 'python' : 'python3');
    const pythonArguments = [
      '-c',
      "import hashlib,json,sys,zipfile; archive=zipfile.ZipFile(sys.argv[1]); names=archive.namelist(); assert len(names)==1; entry=archive.read(names[0]); print(json.dumps({'names':names,'size':len(entry),'sha256':hashlib.sha256(entry).hexdigest()}))",
      nativeZipPath,
    ];
    const zipEntry = JSON.parse(
      execFileSync(python, pythonArguments, { encoding: 'utf8' }),
    );
    assert.equal(zipEntry.names.length, 1);
    assert.ok(zipEntry.names[0].endsWith(fixture.sourceFilename));
    assert.equal(zipEntry.size, publishedManifest.item.asset.byteSize);
    assert.equal(zipEntry.sha256, publishedManifest.item.asset.checksumSha256);
    process.stdout.write(
      'passed: Guest saves a one-file native ZIP whose Python-extracted bytes match the fixed delivery\n',
    );
    const downloadLink = guestDeliveryPanel.getByRole('link', {
      name: '下載成品',
      exact: true,
    });
    const downloadHref = await downloadLink.getAttribute('href');
    assert.ok(downloadHref);
    const downloadUrl = new URL(downloadHref, base);
    assert.equal(downloadUrl.origin, base);
    assert.equal(
      downloadUrl.pathname,
      '/api/guest/albums/' +
        fixture.albumId +
        '/deliveries/' +
        publication.event_id +
        '/assets/' +
        originalAsset.id +
        '/download',
    );
    assert.match(
      downloadUrl.searchParams.get('requestId') ?? '',
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const previousDownloadCount = deliveryResponses.length;
    const [nativeDownload] = await Promise.all([
      guestPage.waitForEvent('download'),
      downloadLink.click(),
    ]);
    assert.equal(nativeDownload.suggestedFilename(), fixture.sourceFilename);
    const downloadedPath = await nativeDownload.path();
    assert.ok(downloadedPath, 'Chromium saved the delivered original file');
    const downloadedBytes = await readFile(downloadedPath);
    const downloadedSha = createHash('sha256')
      .update(downloadedBytes)
      .digest('hex');
    assert.equal(downloadedBytes.byteLength, originalAsset.byte_size);
    assert.equal(downloadedSha, originalAsset.checksum_sha256);
    assert.equal(deliveryResponses.length, previousDownloadCount + 1);
    const nativeResponse = deliveryResponses.at(-1);
    const nativeResponseUrl = new URL(nativeResponse.url, base);
    assert.equal(nativeResponseUrl.origin, base);
    assert.equal(nativeResponseUrl.pathname, downloadUrl.pathname);
    assert.match(
      nativeResponseUrl.searchParams.get('requestId') ?? '',
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    assert.deepEqual(
      {
        status: nativeResponse.status,
        size: nativeResponse.size,
        sha256: nativeResponse.sha256,
        contentType: nativeResponse.contentType,
      },
      {
        status: 200,
        size: originalAsset.byte_size,
        sha256: originalAsset.checksum_sha256,
        contentType: originalAsset.mime,
      },
    );
    assert.equal(nativeResponse.sha256, downloadedSha);
    assert.match(nativeResponse.contentDisposition ?? '', /^attachment;/i);
    const revokeDelivery = ownerDeliveryPanel.getByRole('button', {
      name: '撤銷交付',
      exact: true,
    });
    await expect(revokeDelivery).toBeVisible();
    await revokeDelivery.click();
    await ownerDeliveryPanel
      .getByRole('button', { name: '確認撤銷', exact: true })
      .click();
    await expect(ownerDeliveryPanel.getByRole('status')).toContainText(
      '已撤銷此成品交付。',
    );
    await expectRecentNotification(ownerNotificationPage, '一份成品交付已撤回');

    await guestPage.reload({ waitUntil: 'networkidle' });
    await openGuestDownloads(guestPage);
    await expect(guestDeliveryPanel).toContainText(
      '目前沒有提供給此邀請的成品交付。',
    );
    await expect(guestDeliveryPanel.getByTestId('delivery-zip')).toHaveCount(0);
    const revokedGuestAccessBaseline = guestAccessReads.length;
    await expectRecentNotification(guestPage, '一份成品交付已撤回');
    assert.equal(
      guestAccessReads.length,
      revokedGuestAccessBaseline,
      'revoked Guest notification read does not add Guest access reads',
    );
    await expectRecentNotification(nonrecipientPage, '目前沒有近期通知。');
    assert.equal(
      nonrecipientAccessReads.length,
      nonrecipientAccessBaseline,
      'revocation notification remains private without extra Guest access reads',
    );
    process.stdout.write(
      'passed: Owner and recipient Guest see withdrawal; nonrecipient Guest sees no delivery notifications\n',
    );
    process.stdout.write(
      'passed: Owner publishes from the approved-delivery panel; Guest reloads and saves the exact original bytes\n',
    );
    process.stdout.write(
      'passed: Guest Lightbox views the pinned preview and confirms it; Owner sees confirmed\n',
    );
    await ownerDialog
      .getByRole('button', { name: '關閉', exact: true })
      .click();
  } finally {
    await closeQuietly(guestContext);
    await closeQuietly(nonrecipientContext);
    await closeQuietly(ownerContext);
    await browser.close();
  }

  await mf.dispose();
  mf = new Miniflare(miniflareOptions(false, 'off'));
  worker = await mf.getWorker('app');
  const offDb = await mf.getD1Database('DB', 'app');
  for (const file of migrationFiles) {
    await applyMigration(
      offDb,
      await readFile(join(migrationDirectory, file), 'utf8'),
    );
  }
  await offDb
    .prepare(
      'INSERT INTO owner_bootstrap(id,user_id,google_subject) VALUES(1,?,?)',
    )
    .bind(owner, 'version-approvals-browser-isolated-owner')
    .run();
  const offNow = Date.now();
  await offDb
    .prepare(
      'INSERT INTO owner_sessions(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    )
    .bind(ownerSessionId, ownerToken, owner, offNow + 3_600_000, offNow, offNow)
    .run();
  const offFixtureResult = await guestDownloadChecks({
    db: offDb,
    worker,
    request: (path, init = {}) => mf.dispatchFetch(base + path, init),
    owner,
    ownerSessionId,
    ownerCookie,
    base,
    storage: await mf.getR2Bucket('PRIMARY_STORAGE', 'app'),
    fixtureOnly: true,
  });
  const offFixture = offFixtureResult.fixture;
  const offGuest = offFixture.viewGuest;

  const offBrowser = await chromium.launch({ headless: true });
  let offOwnerContext;
  let offGuestContext;
  try {
    const ownerSession = await browserContext(offBrowser, ownerCookie);
    offOwnerContext = ownerSession.context;
    const ownerPage = ownerSession.page;
    ownerPage.on('pageerror', (error) => pageErrors.push(error.message));
    const ownerCapability = ownerPage.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/version-approvals/capabilities';
    });
    await openOwnerLightbox(ownerPage, offFixture);
    const ownerCapabilityResponse = await ownerCapability;
    assert.deepEqual(await ownerCapabilityResponse.json(), { enabled: false });
    await expect(ownerPage.getByTestId('version-approvals-owner')).toHaveCount(
      0,
    );

    const guestSession = await browserContext(
      offBrowser,
      'kino_guest=' + offGuest.cookie,
    );
    offGuestContext = guestSession.context;
    const guestPage = guestSession.page;
    const offGuestAccessReads = [];
    const offGuestTransferReads = [];
    guestPage.on('pageerror', (error) => pageErrors.push(error.message));
    guestPage.on('request', (request) => {
      const url = new URL(request.url());
      if (
        request.method() === 'GET' &&
        url.pathname === '/api/guest/albums/' + offFixture.albumId + '/access'
      )
        offGuestAccessReads.push(url.pathname);
      if (
        url.pathname.startsWith('/api/guest/albums/' + offFixture.albumId) &&
        /\/(?:downloads|deliveries)(?:\/|$)/.test(url.pathname)
      )
        offGuestTransferReads.push(url.pathname);
    });
    const deliveryCapability = guestPage.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname ===
        '/api/guest/deliveries/capabilities'
      );
    });
    const guestCapability = guestPage.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/guest/version-approvals/capabilities';
    });
    const offGuestDocument = await guestPage.goto(
      base + '/guest/albums/' + encodeURIComponent(offFixture.albumId),
      { waitUntil: 'networkidle' },
    );
    assert.equal(offGuestDocument?.status(), 200);
    await expect(guestPage.getByTestId('approved-delivery-guest')).toHaveCount(
      0,
    );
    assert.deepEqual(await (await deliveryCapability).json(), {
      enabled: false,
    });
    await expect(
      guestPage.getByRole('button', { name: '下載', exact: true }),
    ).toHaveCount(0);
    await openGuestLightbox(guestPage, offFixture, false);
    const guestCapabilityResponse = await guestCapability;
    assert.deepEqual(await guestCapabilityResponse.json(), { enabled: false });
    await expect(guestPage.getByTestId('version-approvals-guest')).toHaveCount(
      0,
    );
    await expect(guestPage.getByTestId('approved-delivery-guest')).toHaveCount(
      0,
    );
    await expect(guestPage.getByTestId('delivery-zip')).toHaveCount(0);
    assert.equal(
      offGuestAccessReads.length,
      3,
      'delivery and ZIP OFF no longer opens a redundant download catalogue or adds its access read',
    );
    assert.deepEqual(
      offGuestTransferReads,
      ['/api/guest/albums/' + offFixture.albumId + '/downloads'],
      'only the existing lightweight ZIP metadata check is made; no delivery or repeated catalogue read',
    );
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(bridgeErrors, []);
    process.stdout.write(
      'passed: local OFF hides Owner and Guest approval panels while capability reports disabled\n',
    );
  } finally {
    await closeQuietly(offGuestContext);
    await closeQuietly(offOwnerContext);
    await offBrowser.close();
  }
  process.stdout.write(
    'Version approval focused browser checks passed, including ZIP and notification UI\n',
  );
} finally {
  worker = undefined;
  if (mf) await mf.dispose();
  server.closeAllConnections?.();
  await new Promise((resolveClose) => server.close(resolveClose));
  const tempRoot = resolve(tmpdir());
  const tempPath = resolve(temporary);
  assert.ok(
    tempPath.startsWith(tempRoot + '\\') || tempPath.startsWith(tempRoot + '/'),
    'refusing to remove an isolated path outside the OS temp directory',
  );
  await rm(temporary, { recursive: true, force: true });
}
