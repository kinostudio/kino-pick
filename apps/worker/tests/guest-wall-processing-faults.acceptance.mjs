// Optional acceptance against the isolated 320-photo reviewer fixture; never run on production.
// First: pnpm build. Start the local tools/studio-review-server.mjs with
// KINO_REVIEW_LARGE_WALL=1 and KINO_STUDIO_REVIEW_PROOF pointing at
// apps/worker/.local/wall320-proof.json, then run this file with Node.
import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const seed = JSON.parse(
  await readFile(
    new URL('../.local/wall320-proof.json', import.meta.url),
    'utf8',
  ),
);
const origin = new URL(seed.origin);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(seed.status, 'passed_isolated_real_api_seed');
assert.equal(seed.outbound, false);
assert.equal(seed.remoteCredentials, false);
assert.equal(seed.photos, 320);
(async () => {
  const b = await chromium.launch();
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.request.get(seed.origin + '/__review/guest', { maxRedirects: 0 });
    const page = await ctx.newPage();
    const per = new Map(),
      planned = new Map(),
      seen = new Map(),
      states = Array.from({ length: 43 }, (_, i) =>
        i < 10
          ? 'queued'
          : i < 20
            ? 'running'
            : i < 30
              ? 'retryable'
              : i < 34
                ? 'unsupported'
                : i < 38
                  ? 'needs_review'
                  : i < 41
                    ? 'abandoned'
                    : 'unavailable',
      );
    let rows = 0,
      access = 0,
      preview = 0,
      original = 0;
    const mediaStatuses = [503, 401, 403, 404];
    let affected = [];
    await page.route('**/api/**', async (r) => {
      const u = new URL(r.request().url()),
        p = u.pathname;
      if (u.origin !== seed.origin || r.request().method() !== 'GET')
        return r.abort();
      if (p.endsWith('/photos') && p.includes('/guest/albums/')) {
        const key = u.searchParams.get('cursor') || 'first';
        const pass = per.get(key) || 0;
        per.set(key, pass + 1);
        const resp = await r.fetch();
        const json = await resp.json();
        for (const f of json.photos || []) {
          if (!planned.has(f.id)) {
            planned.set(f.id, states[rows] || 'ready');
            if (rows >= 43 && rows < 47) affected.push(f.id);
            rows++;
          }
          const state = planned.get(f.id);
          if (
            state === 'ready' ||
            (pass > 0 && ['queued', 'running', 'retryable'].includes(state))
          )
            continue;
          f.processing = state;
          f.thumbnailUrl = null;
          f.previewUrl = null;
        }
        return r.fulfill({ response: resp, json });
      }
      if (p.endsWith('/access') && access++ < 2)
        return r.fulfill({
          status: 503,
          json: { error: { code: 'SERVICE_NOT_READY' } },
        });
      if (p.endsWith('/original')) original++;
      if (p.endsWith('/preview')) preview++;
      if (p.endsWith('/thumbnail')) {
        const id = p.split('/')[4],
          n = seen.get(id) || 0;
        seen.set(id, n + 1);
        const i = affected.indexOf(id);
        if (i >= 0 && (i > 0 || n < 2))
          return r.fulfill({
            status: mediaStatuses[i],
            json: { error: { code: 'MEDIA_FAILURE' } },
          });
      }
      return r.continue();
    });
    const url = seed.origin + '/guest/albums/' + seed.albumId;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const wall = page.getByRole('list', { name: '相簿照片列表' }),
      card = wall.locator('li');
    await expect(card).toHaveCount(320, { timeout: 18000 });
    const samplePending = await wall
        .getByText('照片處理中', { exact: true })
        .count(),
      sampleTerminal = await wall
        .getByText('尚無可顯示的預覽', { exact: true })
        .count();
    for (let i = 0; i < 320; i += 6) await card.nth(i).scrollIntoViewIfNeeded();
    await expect(wall.getByText('照片處理中', { exact: true })).toHaveCount(0, {
      timeout: 30000,
    });
    await expect(
      wall.getByText('尚無可顯示的預覽', { exact: true }),
    ).toHaveCount(13);
    for (let i = 0; i < 320; i += 6) await card.nth(i).scrollIntoViewIfNeeded();
    const imgs = wall.locator('img[data-kino-photo-id]');
    await Promise.all(
      affected.map(async (id) => {
        const el = wall.locator('img[data-kino-photo-id="' + id + '"]');
        if (await el.count())
          await el
            .first()
            .scrollIntoViewIfNeeded()
            .catch(() => {});
      }),
    );
    await expect(wall.getByText('無法顯示這張照片', { exact: true }))
      .toHaveCount(3, { timeout: 4500 })
      .catch(async (e) => {
        console.log(
          JSON.stringify({
            affected: affected.map((id) => ({ id, n: seen.get(id) })),
            current: await wall
              .locator('li')
              .evaluateAll((xs) =>
                xs
                  .slice(41, 50)
                  .map((x) => [
                    x.innerText,
                    x.querySelector('img')?.currentSrc,
                    x.querySelector('img')?.naturalWidth,
                  ]),
              ),
            globalFail: await page
              .getByText('無法顯示這張照片', { exact: true })
              .count(),
            samples: [samplePending, sampleTerminal],
            access,
          }),
        );
        throw e;
      });
    await expect
      .poll(
        () =>
          imgs.evaluateAll(
            (es) => es.filter((e) => e.complete && e.naturalWidth > 0).length,
          ),
        { timeout: 18000 },
      )
      .toBe(304);
    assert.equal(affected.length, 4);
    assert.equal(samplePending, 30);
    assert.equal(sampleTerminal, 13);
    assert.deepEqual(
      [...per.values()],
      [2, 2],
      'only pages containing active processing jobs should be refreshed once',
    );
    assert.deepEqual(
      affected.map((id) => seen.get(id)),
      [3, 2, 2, 2],
    );
    assert.equal(original, 0);
    assert.equal(preview, 0);
    console.log(
      JSON.stringify({
        realWorkerFixture: true,
        faultInjection: true,
        total: 320,
        processingInjected: 43,
        samplePending,
        sampleTerminal,
        finalPending: 0,
        terminalJobs: 13,
        terminalImagePlaceholders: 3,
        decoded: 304,
        thumbnailRequestsByFault: affected.map((id) => seen.get(id)),
        overriddenHTTP: [503, 401, 403, 404],
        galleryPageFetches: [...per.values()],
        accessCalls: access,
        original,
        preview,
      }),
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(String(e));
  process.exitCode = 1;
});
