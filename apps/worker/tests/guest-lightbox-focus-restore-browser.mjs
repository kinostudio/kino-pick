// Real target UI with isolated read-only fixture. Run after build:target-ui.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
const dist = fileURLToPath(new URL('../.static/', import.meta.url));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [albumId, projectId, inviteId, guestId, workspaceId] = [
  1, 2, 3, 4, 5,
].map(id);
const start = '/guest/albums/' + albumId;
const permissions = Object.fromEntries(
  'can_view can_download_preview can_download_original can_select can_rate can_favorite can_tag can_annotate can_comment can_submit can_view_own_history can_compare_versions'
    .split(' ')
    .map((p) => [p, p === 'can_view']),
);
const photos = [1, 2, 3].map((n) => ({
  id: id(10 + n),
  versionId: id(20 + n),
  linkId: n,
  filename: `focus-${n}.jpg`,
  width: 640,
  height: 480,
  createdAt: `2026-12-29T00:00:0${n}.000Z`,
  processing: 'succeeded',
  thumbnailUrl: null,
  previewUrl: null,
}));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
});
try {
  for (const width of [390, 1440]) {
    for (const trigger of [
      'pointer',
      'keyboard',
      'history',
      'close-button',
      'switch-photo',
    ]) {
      const context = await browser.newContext({
        viewport: { width, height: 860 },
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      let writes = 0;
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        const json = (body, status = 200) =>
          route.fulfill({ json: body, status });
        if (route.request().method() !== 'GET') {
          writes++;
          return json({ error: { code: 'FORBIDDEN' } }, 403);
        }
        if (path === start)
          return route.fulfill({
            contentType: 'text/html',
            body: await readFile(resolve(dist, 'index.html')),
          });
        if (path.startsWith('/assets/'))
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
        if (path === `/api/guest/albums/${albumId}/photos`)
          return json({ photos, nextCursor: null });
        if (path === `/api/guest/albums/${albumId}/access`)
          return json({
            access: {
              guestId,
              inviteId,
              albumId,
              projectId,
              workspaceId,
              expiresAt: '2027-01-12T00:00:00.000Z',
              permissions,
            },
          });
        if (path === '/api/guest/deliveries/capabilities')
          return json({ enabled: false });
        return json({ error: { code: 'FORBIDDEN' } }, 403);
      });
      await page.goto('https://fixture.test' + start);
      const photo = page.getByRole('button', {
        name: '檢視大圖 focus-2.jpg',
        exact: true,
      });
      await expect(photo).toBeVisible();
      if (trigger === 'keyboard') {
        await photo.focus();
        await page.keyboard.press('Enter');
      } else await photo.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Tab');
        assert(
          await dialog.evaluate((d) => d.contains(document.activeElement)),
        );
      }
      if (trigger === 'history') await page.goBack();
      else if (trigger === 'close-button')
        await dialog.getByRole('button', { name: '關閉預覽' }).click();
      else {
        if (trigger === 'switch-photo') {
          await dialog.getByRole('button', { name: '關閉預覽' }).focus();
          await page.keyboard.press('ArrowRight');
          await expect(
            dialog.getByRole('heading', { name: 'focus-1.jpg' }),
          ).toBeVisible();
        }
        await page.keyboard.press('Escape');
      }
      await expect(dialog).toHaveCount(0);
      await expect(photo).toBeFocused({ timeout: 2500 });
      assert.equal(writes, 0);
      console.log(
        `PASS ${width}px ${trigger} restores actual thumbnail and retains modal tab boundary`,
      );
      await context.close();
    }
  }
} finally {
  await browser.close();
}
