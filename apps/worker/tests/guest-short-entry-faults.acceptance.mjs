// Run after pnpm --filter @kino-pic/web build:target-ui. No live records or credentials.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const root = join(dirname(fileURLToPath(import.meta.url)), '../.static');
const mime = {
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.html': 'text/html',
};
const token = 'a'.repeat(64);
const link = {
  albumId: '00000000-0000-4000-8000-000000000001',
  projectId: '00000000-0000-4000-8000-000000000002',
  photoId: null,
  albumLinkId: 1,
  photoLinkId: null,
};
let responses = [];
let lookups = [];
let exchanges = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  function json(status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }
  if (url.pathname.startsWith('/api/')) {
    if (req.url.includes(token) || req.headers.referer?.includes(token)) {
      json(500, { error: { code: 'FIXTURE_LEAK' } });
      return;
    }
    if (
      url.pathname === '/api/guest/short-entry' ||
      url.pathname === '/api/guest/links/album/000001'
    ) {
      lookups.push(req.method);
      const status = responses.shift() ?? 503;
      json(
        status,
        status === 200
          ? link
          : {
              error: {
                code:
                  status >= 500 ? 'SERVICE_NOT_READY' : 'GUEST_ACCESS_REQUIRED',
              },
            },
      );
    } else if (url.pathname === '/api/guest/capabilities')
      json(200, { exchangeEnabled: true });
    else if (url.pathname === '/api/guest/entry-info')
      json(200, { passwordRequired: true });
    else if (url.pathname === '/api/guest/exchange') {
      exchanges++;
      json(401, { error: { code: 'GUEST_ACCESS_REQUIRED' } });
    } else if (url.pathname === '/api/v1/me')
      json(401, { error: { code: 'UNAUTHORIZED' } });
    else json(404, { error: { code: 'NOT_FOUND' } });
    return;
  }
  const asset = /^\/assets\/[\w.\-]+$/.test(url.pathname)
    ? url.pathname
    : '/index.html';
  try {
    const bytes = await readFile(join(root, asset));
    res.writeHead(200, {
      'Content-Type': mime[extname(asset)] ?? 'application/octet-stream',
    });
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
});
try {
  for (const width of [375, 1440]) {
    for (const status of [401, 403, 404]) {
      responses = [status];
      lookups = [];
      const ctx = await browser.newContext({
        viewport: { width, height: 900 },
      });
      try {
        const page = await ctx.newPage();
        await page.goto(base + '/s/000001/');
        await expect(page.getByRole('alert')).toHaveText(
          '無法驗證相簿連結。請確認攝影師傳送的完整連結與密碼。',
        );
        await expect(page.getByLabel('相簿連結')).toBeVisible();
        assert.equal(new URL(page.url()).pathname, '/s/000001');
        assert.deepEqual(lookups, ['GET']);
      } finally {
        await ctx.close();
      }
    }
    responses = [503, 503, 401];
    lookups = [];
    const networkContext = await browser.newContext({
      viewport: { width, height: 900 },
    });
    try {
      const page = await networkContext.newPage();
      await page.goto(base + '/s/000001');
      await expect(page.getByRole('alert')).toHaveText(
        '無法驗證相簿連結。請確認攝影師傳送的完整連結與密碼。',
      );
      assert.deepEqual(lookups, ['GET', 'GET', 'GET']);
      responses = [403];
      lookups = [];
      await page.goto(base + '/s/000001/#token=' + token);
      await expect(page.getByRole('alert')).toHaveText(
        '無法驗證相簿連結。請確認攝影師傳送的完整連結與密碼。',
      );
      await expect(page.getByLabel('相簿連結')).toBeVisible();
      assert.deepEqual(lookups, ['POST']);
      assert.equal(new URL(page.url()).hash, '');
      assert.equal(exchanges, 0);
    } finally {
      await networkContext.close();
    }
    // Pasting an intact invite back into the denial screen for the same route
    // must cause startup to consume the fragment, not merely change the hash.
    responses = [401, 200];
    lookups = [];
    const retryContext = await browser.newContext({
      viewport: { width, height: 900 },
    });
    try {
      const page = await retryContext.newPage();
      await page.goto(base + '/s/000001');
      await expect(page.getByRole('alert')).toHaveText(
        '無法驗證相簿連結。請確認攝影師傳送的完整連結與密碼。',
      );
      await page.getByLabel('相簿連結').fill(base + '/s/000001#token=' + token);
      await page.getByRole('button', { name: '打開相簿' }).click();
      await expect(
        page.getByRole('heading', { name: '開啟受邀相簿' }),
      ).toBeVisible();
      await expect(page.locator('input[type=password]')).toBeVisible();
      assert.equal(new URL(page.url()).hash, '');
      assert.deepEqual(lookups, ['GET', 'POST']);
      assert.equal(exchanges, 0);
    } finally {
      await retryContext.close();
    }
    for (const failForever of [false, true]) {
      responses = failForever ? [503, 503, 503, 503] : [503, 503, 503, 200];
      lookups = [];
      const ctx = await browser.newContext({
        viewport: { width, height: 900 },
      });
      try {
        const page = await ctx.newPage();
        await page.goto(base + '/s/000001/#token=' + token);
        if (failForever)
          await expect(page.getByRole('alert')).toHaveText(
            '相簿暫時無法載入。請稍後重新開啟完整連結。',
            { timeout: 15000 },
          );
        else {
          await expect(
            page.getByRole('heading', { name: '開啟受邀相簿' }),
          ).toBeVisible({ timeout: 15000 });
          await expect(page.locator('input[type=password]')).toBeVisible();
        }
        assert.equal(new URL(page.url()).hash, '');
        assert.equal(new URL(page.url()).pathname, '/s/000001');
        assert.deepEqual(lookups, ['POST', 'POST', 'POST', 'POST']);
        assert.equal(exchanges, 0);
      } finally {
        await ctx.close();
      }
    }
    console.log(
      `${width}px: 401/403/404 denial, 503 recovery and exhaustion, canonical path, same-route repaste, no exchange PASS`,
    );
  }
} finally {
  await browser.close();
  server.close();
}
