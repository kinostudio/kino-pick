import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const dist = fileURLToPath(new URL('../.static/', import.meta.url)),
  origin = 'https://fixture.test',
  id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  w = {
    id: id(1),
    ownerUserId: id(2),
    name: '測試工作空間',
    role: 'workspace_owner',
    createdAt: '2026-12-29T00:00:00Z',
    quotaBytes: 10000000,
  };
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
});
try {
  for (const width of [390, 1440]) {
    const ctx = await browser.newContext({
        viewport: { width, height: 900 },
        serviceWorkers: 'block',
      }),
      page = await ctx.newPage();
    let mode = 'fresh',
      failProvider = false,
      errors = [],
      signOutFails = false,
      postStatuses = [],
      getMeResults = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname,
        json = (body, status = 200) => route.fulfill({ json: body, status });
      if (path.startsWith('/assets/')) {
        try {
          return route.fulfill({
            contentType:
              {
                '.js': 'text/javascript',
                '.css': 'text/css',
                '.svg': 'image/svg+xml',
                '.webp': 'image/webp',
              }[extname(path)] || 'application/octet-stream',
            body: await readFile(resolve(dist, '.' + path)),
          });
        } catch {
          return route.fulfill({ status: 404 });
        }
      }
      if (path === '/api/auth/sign-out') {
        const status = signOutFails ? 503 : 200;
        postStatuses.push(status);
        if (!signOutFails) mode = 'denied';
        return signOutFails
          ? json({ error: { code: 'SERVICE_NOT_READY' } }, 503)
          : json({ success: true });
      }
      if (path === '/api/v1/me') {
        getMeResults.push(mode === 'denied' ? 401 : 200);
        return mode === 'denied'
          ? json({ error: { code: 'AUTH_REQUIRED' } }, 401)
          : json({
              actor: { id: id(2) },
              role: 'owner',
              sessionId: 'synthetic',
            });
      }
      if (path === '/api/v1/workspaces')
        return json({
          workspaces: mode === 'empty' ? [] : [w],
          nextCursor: null,
        });
      if (path === '/api/v1/projects')
        return json({ workspace: w, projects: [], nextCursor: null });
      if (path === '/api/auth/get-session')
        return json({
          user: { name: 'Fixture Owner', email: 'owner@fixture.test' },
          session: { expiresAt: '2027-01-01T00:00:00Z' },
        });
      if (path === '/api/v1/account/providers')
        return failProvider
          ? json({ error: { code: 'SERVICE_NOT_READY' } }, 503)
          : json({
              fresh: mode !== 'stale',
              providers: [
                {
                  provider: 'google',
                  configured: true,
                  linked: true,
                  accountHint: '1234',
                  canUnlink: false,
                },
                {
                  provider: 'github',
                  configured: true,
                  linked: false,
                  canUnlink: false,
                },
              ],
            });
      if (path === '/api/oauth/providers')
        return json({ providers: ['google', 'github'] });
      if (path.startsWith('/api/'))
        return json({ error: { code: 'NOT_FOUND' } }, 404);
      return route.fulfill({
        contentType: 'text/html',
        body: await readFile(resolve(dist, 'index.html')),
      });
    });
    for (const fail of [false, true]) {
      mode = 'fresh';
      signOutFails = fail;
      postStatuses = [];
      getMeResults = [];
      await page.goto(origin + '/dashboard/account');
      await expect(
        page.getByRole('heading', { name: '帳號與登入' }),
      ).toBeVisible();
      await expect(page.getByText('Fixture Owner')).toBeVisible();
      if (width < 861) {
        await page.getByRole('button', { name: '切換工作台選單' }).click();
        await expect(
          page.getByRole('dialog', { name: '工作台導覽' }),
        ).toBeVisible();
      }
      const signOut = page.getByRole('button', { name: '登出', exact: true });
      const before = getMeResults.length;
      await signOut.click();
      if (fail) {
        await expect(page.getByRole('alert')).toHaveText(
          '無法確認登出完成，請再試一次。',
        );
        await expect(page).toHaveURL(origin + '/dashboard/account');
        await expect(signOut).toBeEnabled();
        assert.deepEqual(postStatuses, [503]);
        assert.equal(getMeResults.length, before);
        assert.equal(getMeResults.at(-1), 200);
        signOutFails = false;
        await signOut.click();
      }
      await expect(page).toHaveURL(origin + '/');
      await expect(
        page.getByRole('heading', { name: /打開連結，\s*直接挑照片。/ }),
      ).toBeVisible();
      assert.equal(getMeResults.at(-1), 401);
      assert.deepEqual(postStatuses, fail ? [503, 200] : [200]);
      console.log(
        'PASS',
        width,
        fail
          ? '503 retains page and unlocks explicit retry; 200 then redirects'
          : '200 redirects and me401 confirms signout',
      );
    }
    assert.equal(errors.length, 0, errors.join('\n'));
    await ctx.close();
  }
} finally {
  await browser.close();
}
