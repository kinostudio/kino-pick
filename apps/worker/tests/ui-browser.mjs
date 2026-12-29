import { currentContentId } from './current-content-id.mjs';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';

async function createThroughDialog(page, label, name) {
  await page.getByRole('button', { name: new RegExp('建立' + label) }).click();
  const dialog = page.getByRole('dialog', { name: '建立' + label });
  await expect(dialog).toBeVisible();
  const nameInput = dialog.getByLabel(label + '名稱');
  await expect(nameInput).toBeVisible();
  await nameInput.fill(name);
  await dialog
    .getByRole('button', { name: '建立' + label, exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

// Check the public prototype demonstration independently from authenticated state.
async function checkPublicHome(browser, origin) {
  for (const width of [320, 390, 1440]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    try {
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort('blockedbyclient'),
      );
      await page.goto(origin + '/');
      await expect(page.locator('.home-scene')).toBeVisible();
      const form = await page.locator('.home-text form').boundingBox();
      const steps = await page.locator('.home-steps').boundingBox();
      assert.ok(
        form && steps && form.y + form.height <= steps.y + 1,
        'The primary entry form precedes the demo steps',
      );
      const grid = page.locator('.home-demo-grid');
      await expect(grid.getByRole('button')).toHaveCount(17);
      const first = grid.getByRole('button').first();
      await first.click();
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.home-demo-submit')).toContainText('6／30');
      await page.getByRole('button', { name: '送出挑片', exact: true }).click();
      await expect(page.locator('.home-demo-submit')).toContainText(
        '示範已送出',
      );
      await page.getByRole('button', { name: '改看 60 張的樣子' }).click();
      await expect(grid.getByRole('button')).toHaveCount(60);
      for (let i = 0; i < 60; i++) {
        const tile = grid.getByRole('button').nth(i);
        if ((await tile.getAttribute('aria-pressed')) === 'false')
          await tile.click();
        if ((await grid.locator('button[aria-pressed="true"]').count()) === 31)
          break;
      }
      await page.getByRole('button', { name: '送出挑片', exact: true }).click();
      await expect(page.locator('.home-demo-limit')).toContainText(
        '請取消 1 張再送出。',
      );
      const imgs = grid.locator('img');
      // Native lazy images only enter the loader when the viewport remains there
      // for a rendering frame. Assert every visible tile actually decodes before
      // moving on, instead of sweeping past rows between two browser frames.
      for (let i = 0; i < 60; i++) {
        const image = imgs.nth(i);
        await image.scrollIntoViewIfNeeded();
        await expect
          .poll(
            () =>
              image.evaluate((node) => node.complete && node.naturalWidth > 0),
            {
              message:
                'Homepage example thumbnail ' + (i + 1) + ' should decode',
            },
          )
          .toBe(true);
      }
      await page.getByRole('button', { name: '改回一般大小' }).click();
      await expect(page.locator('.home-demo-submit')).toContainText('6／30');
      for (let i = 0; i < 17; i++) await imgs.nth(i).scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          imgs.evaluateAll(
            (nodes) =>
              nodes.filter((n) => n.complete && n.naturalWidth > 0).length,
          ),
        )
        .toBe(17);
      await page
        .locator('#home-link')
        .fill(
          'https://example.invalid/guest/albums/example/enter#token=' +
            'a'.repeat(64),
        );
      await page.getByRole('button', { name: '打開相簿', exact: true }).click();
      await expect(page.locator('#home-error')).toContainText('連結不完整');
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    } finally {
      await context.close();
    }
  }
}

export async function runWorkerUiBrowserChecks({
  worker,
  baseUrl,
  sessionCookie,
  checkStorageCapacity = false,
}) {
  const browser = await chromium.launch({ headless: true });
  const cardLayouts = [];
  let releaseCapacityRefresh;
  let browserOrigin;
  let capacityGate;
  let initialWorkspaceReads = 0;
  const workerOrigin = new URL(baseUrl).origin;
  // Use real loopback HTTP so reloads do not race Playwright route fulfillment.
  const server = createServer(async (incoming, outgoing) => {
    const path = new URL(incoming.url, workerOrigin);
    const method = incoming.method;
    try {
      if (method === 'GET' && path.pathname === '/api/v1/storage/oracle-policy')
        await capacityGate;
      if (method === 'GET' && path.pathname === '/api/v1/workspaces')
        initialWorkspaceReads++;
      const headers = new Headers(incoming.headers);
      for (const name of [
        'host',
        'connection',
        'content-length',
        'transfer-encoding',
        'accept-encoding',
      ])
        headers.delete(name);
      if (headers.get('origin') === browserOrigin)
        headers.set('origin', workerOrigin);
      const chunks = [];
      if (method !== 'GET' && method !== 'HEAD') {
        for await (const chunk of incoming) chunks.push(chunk);
      }
      const response = await worker.fetch(
        new Request(new URL(path.pathname + path.search, workerOrigin), {
          method,
          headers,
          redirect: 'manual',
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        }),
      );
      const responseHeaders = Object.fromEntries(response.headers);
      for (const name of ['connection', 'transfer-encoding'])
        delete responseHeaders[name];
      const body = Buffer.from(await response.arrayBuffer());
      outgoing.writeHead(response.status, responseHeaders);
      outgoing.end(body);
    } catch (error) {
      console.error('Owner browser loopback request failed:', error);
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(502).end();
    }
  });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    browserOrigin = 'http://127.0.0.1:' + server.address().port;
    if (!checkStorageCapacity) await checkPublicHome(browser, browserOrigin);
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: 'kino-owner.session_token',
        value: sessionCookie,
        url: browserOrigin,
        httpOnly: true,
        sameSite: 'Lax',
        secure: false,
      },
    ]);
    const page = await context.newPage();
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === browserOrigin
        ? route.continue()
        : route.abort('blockedbyclient'),
    );
    async function checkCardLayout(kind) {
      await mkdir('.local', { recursive: true });
      for (const width of [375, 913, 1280, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const card = page.locator('.studio-' + kind + '-card').first();
        await expect(card).toBeVisible();
        const metrics = await card.evaluate((element, kind) => {
          const rect = element.getBoundingClientRect();
          const cover = element
            .querySelector('.studio-' + kind + '-cover')
            .getBoundingClientRect();
          return {
            cardWidth: rect.width,
            coverRatio: cover.width / cover.height,
            overflow: document.documentElement.scrollWidth > innerWidth,
          };
        }, kind);
        assert.ok(metrics.cardWidth <= 352.5, kind + ' card stays compact');
        assert.ok(Math.abs(metrics.coverRatio - 4 / 3) < 0.02);
        assert.equal(metrics.overflow, false);
        cardLayouts.push({ kind, viewportWidth: width, ...metrics });
        if (width !== 1920)
          await page.screenshot({
            path: '.local/card-width-' + kind + '-' + width + '.png',
          });
      }
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    const assetCacheHeaders = [];
    page.on('response', async (response) => {
      if (new URL(response.url()).pathname.startsWith('/assets/')) {
        assetCacheHeaders.push(await response.headerValue('cache-control'));
      }
    });
    const document = await page.goto(browserOrigin + '/', {
      waitUntil: 'domcontentloaded',
    });
    assert.equal(document?.status(), 200);
    assert.match(
      document?.headers()['cache-control'] ?? '',
      /private, no-store/,
    );
    await expect(
      page.getByRole('heading', { name: '工作空間', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: '新增工作空間', exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        assetCacheHeaders.some((value) => value?.includes('immutable')),
      )
      .toBe(true);
    // The shell and workspace page each read once; a recreated schema must not loop.
    await page.waitForLoadState('networkidle', { timeout: 10000 });
    assert.equal(
      initialWorkspaceReads,
      2,
      'Owner shell must settle without repeated workspace requests',
    );

    const workspaceName = '瀏覽器驗收 ' + crypto.randomUUID();
    await page
      .getByRole('button', { name: '新增工作空間', exact: true })
      .click();
    await page.getByLabel('工作空間名稱').fill(workspaceName);
    await page.getByRole('button', { name: '建立工作空間' }).click();
    await expect(
      page.getByRole('heading', { name: workspaceName }),
    ).toBeVisible();

    await page
      .getByRole('link', { name: '查看 ' + workspaceName + ' 的專案' })
      .click();
    const projectName = '專案 ' + crypto.randomUUID();
    await createThroughDialog(page, '專案', projectName);
    await checkCardLayout('project');

    await page.getByRole('link', { name: '開啟專案 ' + projectName }).click();
    const albumName = '相簿 ' + crypto.randomUUID();
    await createThroughDialog(page, '相簿', albumName);
    await checkCardLayout('album');

    const otherAlbumName = '精選相簿';
    await createThroughDialog(page, '相簿', otherAlbumName);
    const tabs = page.getByRole('navigation', { name: '切換同專案相簿' });
    const switcher = page.locator('.owner-album-switcher > summary');
    const openTabs = async () => {
      await switcher.click();
      await expect(tabs).toBeVisible();
    };
    const projectUrl = page.url();
    await expect(tabs).toHaveCount(0);
    const openAlbum = () =>
      page
        .getByRole('button', { name: '開啟相簿 ' + albumName, exact: true })
        .click();

    await openAlbum();
    await expect(page.locator('h1')).toHaveText(albumName);
    const albumUrl = page.url();
    assert.match(new URL(albumUrl).pathname, /^\/a\/[0-9a-z]{6,11}$/);
    const albumId = await currentContentId(page, 'album');
    const resolved = await page.request.get(
      new URL(
        '/api/v1/links/album/' + new URL(albumUrl).pathname.split('/').at(-1),
        albumUrl,
      ).href,
    );
    assert.equal(resolved.status(), 200);
    assert.equal((await resolved.json()).albumId, albumId);
    await openTabs();
    await expect(tabs.locator('[aria-current="page"]')).toHaveText(albumName);
    await tabs
      .getByRole('button', { name: otherAlbumName, exact: true })
      .click();
    await expect(page.locator('h1')).toHaveText(otherAlbumName);
    await expect(tabs).toBeHidden();
    assert.notEqual(page.url(), albumUrl);

    await page.goBack();
    await expect(page).toHaveURL(albumUrl);
    await expect(page.locator('h1')).toHaveText(albumName);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toHaveText(albumName);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openTabs();
    const menuBounds = await tabs.boundingBox();
    assert.ok(
      menuBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 375,
    );
    const overflow = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      elements: [...document.querySelectorAll('body *')]
        .filter(
          (element) => element.getBoundingClientRect().right > innerWidth + 1,
        )
        .slice(0, 8)
        .map((element) => element.getAttribute('class') ?? element.tagName),
    }));
    assert.equal(overflow.width, 375, JSON.stringify(overflow));
    await tabs
      .getByRole('button', { name: otherAlbumName, exact: true })
      .press('Enter');
    await expect(page.locator('h1')).toHaveText(otherAlbumName);
    await expect(tabs).toBeHidden();
    await openTabs();
    await tabs
      .getByRole('button', { name: otherAlbumName, exact: true })
      .press('Home');
    await expect(page).toHaveURL(projectUrl);
    await expect(tabs).toHaveCount(0);
    await openAlbum();
    await expect(page.locator('h1')).toHaveText(albumName);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1280, height: 720 });

    const selectedCard = page.locator(
      '.studio-album-selected .studio-album-card',
    );
    await expect(selectedCard).toHaveCount(1);
    await page.getByLabel('更多相簿功能', { exact: true }).click();
    const originalAlbum = page.getByTestId(
      await selectedCard.getAttribute('data-testid'),
    );
    if (
      (await originalAlbum
        .locator('details.studio-album-settings')
        .getAttribute('open')) === null
    )
      await originalAlbum
        .locator('summary')
        .filter({ hasText: '相簿設定' })
        .click();
    await page.getByRole('button', { name: '保護設定 ' + albumName }).click();
    await page.getByLabel('釘選相簿').check();
    await page.getByRole('button', { name: '儲存保護設定' }).click();
    await openTabs();
    await tabs.getByRole('button', { name: '全部相簿', exact: true }).click();
    await expect(page).toHaveURL(projectUrl);
    await expect(
      page.getByRole('heading', { name: projectName, exact: true }),
    ).toBeVisible();
    await expect(page.getByText('已釘選', { exact: true })).toBeVisible();
    await expect(originalAlbum.getByText('草稿', { exact: true })).toHaveCount(
      0,
    );

    if (
      (await originalAlbum
        .locator('details.studio-album-settings')
        .getAttribute('open')) === null
    )
      await originalAlbum
        .locator('summary')
        .filter({ hasText: '相簿設定' })
        .click();

    await page.getByRole('button', { name: '封存相簿 ' + albumName }).click();
    await page.getByLabel('我確認封存此相簿').check();
    await page.getByRole('button', { name: '確認封存相簿' }).click();
    await expect(page.getByText('已封存 · 已釘選')).toBeVisible();
    // A background short-link refresh must not restore the original album URL.
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(projectUrl);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(projectUrl);
    await expect(
      page.getByRole('heading', { name: projectName }),
    ).toBeVisible();
    if (
      (await originalAlbum
        .locator('details.studio-album-settings')
        .getAttribute('open')) === null
    )
      await originalAlbum
        .locator('summary')
        .filter({ hasText: '相簿設定' })
        .click();
    await expect(
      page.getByRole('button', { name: '保護設定 ' + albumName }),
    ).toBeVisible();
    await expect(page.getByText('已封存 · 已釘選')).toBeVisible();

    if (checkStorageCapacity) {
      await page.getByRole('link', { name: '設定', exact: true }).click();
      const r2 = page.getByRole('region', {
        name: 'R2 · 優先儲存',
        exact: true,
      });
      const oracle = page.getByRole('region', {
        name: 'Oracle · 擴充空間',
        exact: true,
      });
      await expect(r2).toContainText('9 GB');
      await expect(oracle).toContainText('30 GB');
      await expect(oracle).toContainText('155.8 GB');
      const quota = page.getByLabel('Oracle 容量上限', { exact: true });
      await quota.fill('42');
      capacityGate = new Promise((resolve) => {
        releaseCapacityRefresh = resolve;
      });
      await page
        .getByRole('button', { name: '重新整理用量', exact: true })
        .click();
      await expect(
        page.getByRole('button', { name: '儲存設定', exact: true }),
      ).toBeDisabled();
      await expect(quota).toBeDisabled();
      releaseCapacityRefresh();
      capacityGate = undefined;
      await expect(
        page.getByText('用量已更新。', { exact: true }),
      ).toBeVisible();
      await expect(quota).toHaveValue('42');
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
          false,
        );
        await page.screenshot({
          path: '.local/storage-capacity-' + width + '.png',
        });
      }
    }
    return { workspaceName, projectName, albumName, cardLayouts };
  } finally {
    releaseCapacityRefresh?.();
    try {
      await browser.close();
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  }
}
