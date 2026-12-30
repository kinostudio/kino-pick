// Run after pnpm --filter @kino-pic/web build:target-ui. No live accounts or data.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';

const staticRoot = new URL('../.static/', import.meta.url);
const demo = new URL(
  '../../web/target-ui/assets/home-demo/demo-01.webp',
  import.meta.url,
);
const jpeg = await sharp(await fs.readFile(demo))
  .resize(320, 213, { fit: 'cover' })
  .jpeg()
  .toBuffer();
const albumId = randomUUID(),
  projectId = randomUUID(),
  session = {
    albumId,
    projectId,
    guestId: randomUUID(),
    inviteId: randomUUID(),
    workspaceId: randomUUID(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    permissions: Object.fromEntries(
      'can_view can_download_preview can_download_original can_select can_rate can_favorite can_tag can_annotate can_comment can_submit can_view_own_history can_compare_versions'
        .split(' ')
        .map((k) => [k, k === 'can_view']),
    ),
  };
const states = [
  'queued',
  'running',
  'retryable',
  'unsupported',
  'needs_review',
  'abandoned',
  'unavailable',
];
const rows = Array.from({ length: 320 }, (_, n) => {
  const id = randomUUID(),
    versionId = randomUUID(),
    base = '/api/guest/photos/' + id + '/versions/' + versionId + '/assets/';
  return {
    id,
    versionId,
    filename: 'KINO_' + String(n).padStart(4, '0') + '.jpg',
    processing: 'succeeded',
    width: 320,
    height: 213,
    createdAt: new Date().toISOString(),
    thumbnailUrl: base + 'thumbnail',
    previewUrl: base + 'preview',
  };
});
async function run(browser, width, mode) {
  const logs = { pages: [], images: {}, preview: 0 },
    errors = [];
  const t0 = Date.now();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost'),
      p = u.pathname;
    const reply = (status, x, type = 'application/json') => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': 'private, no-store',
      });
      res.end(type === 'application/json' ? JSON.stringify(x) : x);
    };
    try {
      if (p === '/s/00000q')
        return reply(
          200,
          await fs.readFile(new URL('index.html', staticRoot)),
          'text/html; charset=utf-8',
        );
      if (p.startsWith('/assets/') && !p.includes('..')) {
        const type = p.endsWith('.js')
          ? 'text/javascript'
          : p.endsWith('.css')
            ? 'text/css'
            : 'image/webp';
        return reply(
          200,
          await fs.readFile(new URL('.' + p, staticRoot)),
          type,
        );
      }
      if (p === '/api/guest/links/album/00000q')
        return reply(200, {
          albumId,
          projectId,
          albumLinkId: 26,
          photoId: null,
          photoLinkId: null,
        });
      if (p.endsWith('/photos')) {
        const start = Number(u.searchParams.get('cursor') || 0),
          changed =
            logs.pages.filter((x) => x.start === start && x.status === 200)
              .length > 0;
        const limit = start && u.searchParams.get('view') === 'wall' ? 320 : 24;
        const retry = logs.pages.filter((x) => x.start === start).length;
        const status =
          start > 0 && mode === 'denied'
            ? 403
            : start > 0 && mode === 'transient' && retry < 2
              ? 503
              : 200;
        logs.pages.push({ start, status, ms: Date.now() - t0 });
        if (status !== 200)
          return reply(status, {
            error: {
              code:
                status === 403 ? 'GUEST_ACCESS_REQUIRED' : 'SERVICE_NOT_READY',
            },
          });
        // Delay second page so first-screen bytes can start before the catalog completes.
        if (start > 0) await new Promise((r) => setTimeout(r, 120));
        const slice = rows.slice(start, start + limit).map((r, i) => {
          const state =
            mode === 'processing' && start + i < 7 ? states[start + i] : null;
          return state && (!changed || start + i > 2)
            ? { ...r, processing: state, thumbnailUrl: null, previewUrl: null }
            : r;
        });
        return reply(200, {
          photos: slice,
          nextCursor:
            start + limit < rows.length ? String(start + limit) : null,
        });
      }
      // The native resolver denies subsequent scoped reads as well after
      // a revoked gallery page. Do not mock an authorized access snapshot
      // or an unrelated 404 as the denied recipient's download state.
      if (
        mode === 'denied' &&
        logs.pages.some(({ status }) => status === 403) &&
        (p.endsWith('/access') || p.endsWith('/downloads'))
      )
        return reply(401, { error: { code: 'GUEST_ACCESS_REQUIRED' } });
      if (p.endsWith('/access')) return reply(200, { access: session });
      if (p.endsWith('/capabilities')) return reply(200, { enabled: false });
      if (p.endsWith('/heading'))
        return reply(200, {
          workspace: 'KINO',
          project: '示範專案',
          album: '測試相簿',
          cover: null,
        });
      if (p.endsWith('/selection'))
        return reply(403, { error: { code: 'FORBIDDEN' } });
      if (p.endsWith('/preview')) {
        logs.preview++;
        return reply(200, jpeg, 'image/jpeg');
      }
      if (p.endsWith('/thumbnail')) {
        const id = p.split('/')[4],
          count = logs.images[id] ?? 0;
        logs.images[id] = count + 1;
        logs.firstThumbnailMs ??= Date.now() - t0;
        if (mode === 'transient' && id === rows[1].id && count < 3)
          return reply(503, { error: { code: 'SERVICE_NOT_READY' } });
        return reply(200, jpeg, 'image/jpeg');
      }
      return reply(404, { error: { code: 'NOT_FOUND' } });
    } catch (e) {
      return reply(500, { error: { code: e.message } });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({
    viewport: { width, height: 820 },
    isMobile: width < 500,
    hasTouch: width < 500,
  });
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:' + server.address().port + '/s/00000q', {
      waitUntil: 'domcontentloaded',
    });
    const wall = page.getByRole('list', { name: '相簿照片列表' }),
      cards = wall.locator('li');
    if (mode === 'denied') {
      await expect(
        page.getByText('此連結目前無法使用，請聯絡攝影師。'),
      ).toBeVisible();
      await expect(cards).toHaveCount(0);
      await expect(
        page.getByRole('heading', { name: 'Kino Pick 相簿連結', exact: true }),
      ).toBeVisible();
      await expect(page.getByTestId('guest-downloads-panel')).toHaveCount(0);
      await expect(page.getByLabel('近期通知')).toHaveCount(0);
      assert.equal(logs.pages.filter((x) => x.status === 403).length, 1);
      return;
    }
    await expect(cards).toHaveCount(320, { timeout: 20000 });
    const allMs = Date.now() - t0;
    await expect(
      page.getByRole('button', { name: /繼續讀取其餘照片|重新載入回饋/ }),
    ).toHaveCount(0);
    if (mode === 'processing') {
      await expect(wall.getByText('照片處理中')).toHaveCount(0, {
        timeout: 19000,
      });
      await expect(wall.getByText('尚無可顯示的預覽')).toHaveCount(4);
    }
    const images = wall.locator('img[data-kino-photo-id]');
    const expected = mode === 'processing' ? 316 : 320;
    await expect(images).toHaveCount(expected);
    if (mode === 'transient')
      await expect
        .poll(() => images.nth(1).evaluate((img) => img.naturalWidth), {
          timeout: 12000,
        })
        .toBe(320);
    for (let n = 0; n < expected; n += 6)
      await images.nth(n).scrollIntoViewIfNeeded();
    const missing = await images.evaluateAll((imgs) =>
      imgs.flatMap((img, i) => (img.naturalWidth ? [] : [i])),
    );
    for (const n of missing) await images.nth(n).scrollIntoViewIfNeeded();
    await expect
      .poll(
        () =>
          images.evaluateAll(
            (imgs) =>
              imgs.filter(
                (img) =>
                  img.complete &&
                  img.naturalWidth === 320 &&
                  img.naturalHeight === 213,
              ).length,
          ),
        { timeout: 18000 },
      )
      .toBe(expected);
    assert.equal(
      logs.preview,
      0,
      'wall must not request full previews as an image fallback',
    );
    assert.equal(Object.keys(logs.images).length, expected);
    assert.deepEqual(errors, []);
    assert.equal(
      logs.pages.filter((x) => x.status === 503).length,
      mode === 'transient' ? 2 : 0,
    );
    if (mode === 'transient') {
      assert.equal(logs.pages.filter((x) => x.status === 200).length, 2);
      assert.equal(logs.images[rows[1].id], 4);
    }
    if (process.env.KINO_PARITY_SCREEN_DIR) {
      await fs.mkdir(process.env.KINO_PARITY_SCREEN_DIR, { recursive: true });
      await cards.first().scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(
          process.env.KINO_PARITY_SCREEN_DIR,
          'guest-wall-' + width + '-' + mode + '.png',
        ),
      });
    }
    console.log(
      JSON.stringify({
        width,
        mode,
        catalog: 320,
        decoded: expected,
        firstThumbMs: logs.firstThumbnailMs,
        allMetadataMs: allMs,
        pages: logs.pages,
        unrequestedPreviews: logs.preview,
      }),
    );
  } finally {
    await page.close();
    await new Promise((r) => server.close(r));
  }
}
const browser = await chromium.launch();
try {
  await run(browser, 1440, 'transient');
  await run(browser, 390, 'processing');
  await run(browser, 390, 'denied');
} finally {
  await browser.close();
}
