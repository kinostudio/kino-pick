import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

// Run after pnpm --filter @kino-pic/web build:target-ui. Every request,
// including the application HTML, is fulfilled locally. No production data.
const dist = fileURLToPath(new URL('../.static/', import.meta.url));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [album, project, invite, photo, version, delivery] = [
  1, 2, 3, 4, 5, 6,
].map(id);
const now = '2026-12-29T00:00:00.000Z',
  until = '2027-01-12T00:00:00.000Z';
const permissionNames =
  'can_view can_download_preview can_download_original can_select can_rate can_favorite can_tag can_annotate can_comment can_submit can_view_own_history can_compare_versions'.split(
    ' ',
  );
const item = {
  photoId: photo,
  versionId: version,
  versionNo: 1,
  asset: {
    id: id(7),
    assetKind: 'delivery',
    filename: 'scope-test.jpg',
    byteSize: 123,
    mime: 'image/jpeg',
    checksumSha256: '0'.repeat(64),
    verification: { state: 'verified', verifiedAt: now },
  },
};
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
});
try {
  for (const width of [390, 1440]) {
    for (const mode of [
      'disabled',
      'empty',
      'specific-view',
      'specific-download',
      'inconsistent-access',
      'refresh-error',
      'first-error',
      'refresh-denied',
      'refresh-empty',
      'focus-elsewhere',
      'changed-scope',
      'wrong-invite',
      'regular',
      'page-recovery',
    ]) {
      const context = await browser.newContext({
        viewport: { width, height: 860 },
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      let galleryDenied = mode === 'page-recovery';
      let scopedReads = 0,
        failedReads = 0,
        failTransient = mode === 'first-error';
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const access = {
        guestId: id(8),
        inviteId: invite,
        albumId: album,
        projectId: project,
        workspaceId: id(9),
        expiresAt: until,
        permissions: Object.fromEntries(
          permissionNames.map((p) => [
            p,
            p === 'can_view' ||
              (mode === 'regular' && p === 'can_download_preview') ||
              (mode === 'specific-download' && p === 'can_download_original'),
          ]),
        ),
      };
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        const json = (body, status = 200) =>
          route.fulfill({ json: body, status });
        if (path === `/guest/albums/${album}`)
          return route.fulfill({
            contentType: 'text/html',
            body: await readFile(resolve(dist, 'index.html')),
          });
        if (path.startsWith('/assets/')) {
          const suffix = extname(path);
          return route.fulfill({
            contentType:
              {
                '.js': 'text/javascript',
                '.css': 'text/css',
                '.svg': 'image/svg+xml',
                '.webp': 'image/webp',
              }[suffix] || 'application/octet-stream',
            body: await readFile(resolve(dist, '.' + path)),
          });
        }
        if (path === `/api/guest/albums/${album}/photos`)
          return galleryDenied
            ? json({ error: { code: 'UNAUTHENTICATED' } }, 401)
            : json({ photos: [], nextCursor: null });
        if (path === `/api/guest/albums/${album}/access`)
          return json({ access });
        if (path === '/api/guest/deliveries/capabilities')
          return json({ enabled: mode !== 'disabled' });
        if (path === `/api/guest/albums/${album}/deliveries`) {
          scopedReads++;
          const refresh =
            mode.startsWith('refresh') ||
            mode === 'changed-scope' ||
            mode === 'focus-elsewhere';
          if (failTransient) {
            failedReads++;
            await new Promise((r) => setTimeout(r, 100));
            return json({ error: { code: 'SERVICE_NOT_READY' } }, 503);
          }
          if (refresh && scopedReads === 2) {
            await new Promise((resolve) => setTimeout(resolve, 350));
            if (mode === 'refresh-empty' || mode === 'focus-elsewhere')
              return json({ deliveries: [], nextCursor: null });
            if (mode === 'refresh-denied')
              return json({ error: { code: 'FORBIDDEN' } }, 403);
          }
          const specific =
            mode.startsWith('specific') ||
            mode === 'wrong-invite' ||
            mode === 'inconsistent-access' ||
            mode === 'first-error' ||
            mode === 'page-recovery' ||
            refresh;
          return json({
            deliveries: specific
              ? [
                  {
                    access: {
                      deliveryId: delivery,
                      inviteId:
                        mode === 'wrong-invite' ||
                        (mode === 'changed-scope' && scopedReads >= 2)
                          ? id(10)
                          : invite,
                      expiresAt: until,
                      permissions: {
                        can_view_delivery: true,
                        can_download_delivery:
                          mode === 'specific-download' ||
                          mode === 'inconsistent-access',
                      },
                    },
                    delivery: {
                      id: delivery,
                      projectId: project,
                      albumId: album,
                      status: 'published',
                      publishedAt: now,
                      expiresAt: until,
                      items: [item],
                    },
                  },
                ]
              : [],
            nextCursor: null,
          });
        }
        return json({ error: { code: 'FORBIDDEN' } }, 403);
      });
      await page.goto('https://fixture.test/guest/albums/' + album, {
        waitUntil: 'networkidle',
      });
      if (mode === 'page-recovery') {
        const reload = page.getByRole('button', {
          name: '重新載入',
          exact: true,
        });
        const panel = page.getByTestId('approved-delivery-guest');
        await expect(
          panel.getByText('scope-test', { exact: true }),
        ).toBeVisible();
        await expect(reload).toHaveCount(1);
        await expect(reload).toBeEnabled();
        await expect(
          panel.getByRole('button', { name: '重新載入' }),
        ).toHaveCount(0);
        galleryDenied = false;
        await reload.click();
        await expect(page.locator('.guest-hero-top h1')).toBeVisible();
        await expect(
          page.getByRole('button', { name: '下載', exact: true }),
        ).toBeVisible();
        assert.equal(errors.length, 0, errors.join('\n'));
        console.log('PASS', width, mode);
        await context.close();
        continue;
      }
      await expect(
        page.getByRole('button', { name: '更多功能', exact: true }),
      ).toBeVisible();
      const button = page.getByRole('button', { name: '下載', exact: true });
      if (
        mode.startsWith('refresh') ||
        mode === 'first-error' ||
        mode === 'changed-scope' ||
        mode === 'focus-elsewhere'
      ) {
        await button.click();
        const panel = page.getByTestId('approved-delivery-guest');
        const reload = panel.getByRole('button', { name: '重新載入' });
        if (mode === 'first-error') {
          await expect(panel.getByRole('alert')).toBeVisible({
            timeout: 12000,
          });
          failTransient = false;
          await reload.click();
          await expect(
            panel.getByText('scope-test', { exact: true }),
          ).toBeVisible();
        } else {
          await expect(
            panel.getByText('scope-test', { exact: true }),
          ).toBeVisible();
          failTransient = mode === 'refresh-error';
          await reload.click();
          await expect(panel).toHaveAttribute('aria-busy', 'true');
          await expect(reload).toBeFocused();
          await expect(
            panel.getByText('scope-test', { exact: true }),
          ).toHaveCount(0);
          if (mode === 'focus-elsewhere')
            await page.getByRole('combobox', { name: '照片排序' }).focus();
          if (mode === 'refresh-error') {
            await expect(panel.getByRole('alert')).toBeVisible({
              timeout: 12000,
            });
            failTransient = false;
            await expect(reload).toBeFocused();
            await reload.click();
            await expect(
              panel.getByText('scope-test', { exact: true }),
            ).toBeVisible();
          } else {
            await expect(button).toHaveCount(0);
            await expect(
              mode === 'focus-elsewhere'
                ? page.getByRole('combobox', { name: '照片排序' })
                : page.getByRole('button', { name: '更多功能', exact: true }),
            ).toBeFocused();
            await expect(
              page.getByText('scope-test', { exact: true }),
            ).toHaveCount(0);
          }
        }
      } else if (mode === 'regular' || mode.startsWith('specific')) {
        await expect(button).toBeVisible();
        await button.click();
        if (mode.startsWith('specific')) {
          await expect(
            page.getByText('scope-test', { exact: true }),
          ).toBeVisible();
          const file = page.locator('a[href*="/deliveries/"]');
          assert.equal(
            await file.count(),
            Number(mode === 'specific-download'),
          );
        }
      } else {
        await expect(button).toHaveCount(0);
        assert.equal(
          await page.getByText('scope-test', { exact: true }).count(),
          0,
        );
      }
      assert.equal(errors.length, 0, errors.join('\n'));
      await expect
        .poll(() => scopedReads - failedReads)
        .toBe(
          mode === 'disabled'
            ? 0
            : mode === 'refresh-error'
              ? 2
              : [
                    'refresh-denied',
                    'refresh-empty',
                    'changed-scope',
                    'focus-elsewhere',
                  ].includes(mode)
                ? 2
                : 1,
        );
      console.log('PASS', width, mode);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
