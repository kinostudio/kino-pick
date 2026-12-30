// Isolated HTTP/2 browser regression. Run after build; openssl creates a disposable test-only certificate.
// HTTP/1's six browser connections would hide a real multiplexed thumbnail over-admission.
import http2 from 'node:http2';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';
const staticRoot = fileURLToPath(new URL('../.static/', import.meta.url));
const tlsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kino-wall-h2-'));
try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      path.join(tlsDir, 'key.pem'),
      '-out',
      path.join(tlsDir, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  const key = await fs.readFile(path.join(tlsDir, 'key.pem')),
    cert = await fs.readFile(path.join(tlsDir, 'cert.pem'));
  const jpeg = await sharp(
    await fs.readFile(
      new URL(
        '../../web/target-ui/assets/home-demo/demo-01.webp',
        import.meta.url,
      ),
    ),
  )
    .resize(320, 213)
    .jpeg()
    .toBuffer();
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const browser = await chromium.launch({ headless: true }),
    results = [];
  async function run(mode, width) {
    const t0 = Date.now(),
      total = 120,
      rows = Array.from({ length: total }, (_, n) => {
        const id = randomUUID(),
          versionId = randomUUID(),
          b = '/api/guest/photos/' + id + '/versions/' + versionId + '/assets/';
        return {
          id,
          versionId,
          filename: 'KINO_' + String(n).padStart(4, '0') + '.jpg',
          processing: 'succeeded',
          width: 320,
          height: 213,
          createdAt: new Date(Date.now() - n * 1000).toISOString(),
          thumbnailUrl: b + 'thumbnail',
          previewUrl: b + 'preview',
        };
      });
    const byId = new Map(rows.map((r, i) => [r.id, i]));
    const albumId = randomUUID(),
      projectId = randomUUID(),
      access = {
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
    const logs = [],
      errors = [],
      sessions = new Set(),
      attempts = new Map();
    let active = 0,
      peak = 0;
    const server = http2.createSecureServer({
      key,
      cert,
      allowHTTP1: false,
      settings: { maxConcurrentStreams: 100 },
    });
    server.on('session', (s) => {
      sessions.add(s);
      s.on('close', () => sessions.delete(s));
    });
    server.on('request', async (req, res) => {
      const u = new URL(req.url, 'https://localhost'),
        p = u.pathname;
      function reply(status, data, type) {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(status, {
            'content-type': type,
            'cache-control': 'private,no-store',
          });
          res.end(data);
        }
      }
      const json = (status, x) =>
        reply(status, JSON.stringify(x), 'application/json');
      try {
        if (p === '/s/00000q')
          return reply(
            200,
            await fs.readFile(path.join(staticRoot, 'index.html')),
            'text/html; charset=utf-8',
          );
        if (p.startsWith('/assets/') && !p.includes('..'))
          return reply(
            200,
            await fs.readFile(path.join(staticRoot, p.substring(1))),
            p.endsWith('.js')
              ? 'text/javascript'
              : p.endsWith('.css')
                ? 'text/css'
                : p.endsWith('.svg')
                  ? 'image/svg+xml'
                  : 'image/webp',
          );
        if (p === '/api/guest/links/album/00000q')
          return json(200, {
            albumId,
            projectId,
            albumLinkId: 26,
            photoId: null,
            photoLinkId: null,
          });
        if (p.endsWith('/photos')) {
          const start = Number(u.searchParams.get('cursor') || 0),
            limit = start ? 80 : 24;
          return json(200, {
            photos: rows.slice(start, start + limit),
            nextCursor: start + limit < total ? String(start + limit) : null,
          });
        }
        if (p.endsWith('/access')) return json(200, { access });
        if (p.endsWith('/capabilities')) return json(200, { enabled: false });
        if (p.endsWith('/heading'))
          return json(200, {
            workspace: 'KINO',
            project: 'fixture',
            album: 'held fixture',
            cover: null,
          });
        if (p.endsWith('/selection'))
          return json(403, { error: { code: 'FORBIDDEN' } });
        if (
          p.includes('/assets/') &&
          (p.endsWith('/thumbnail') ||
            p.endsWith('/preview') ||
            p.endsWith('/original'))
        ) {
          const id = p.split('/')[4],
            idx = byId.get(id),
            kind =
              req.headers['sec-fetch-dest'] === 'image' ? 'native' : 'recovery',
            resource = p.split('/').at(-1),
            n = (attempts.get(p) || 0) + 1;
          attempts.set(p, n);
          const entry = {
            idx,
            kind,
            resource,
            n,
            start: Date.now() - t0,
            held: false,
            closed: false,
            cancelled: false,
            end: null,
            status: null,
          };
          logs.push(entry);
          active++;
          peak = Math.max(peak, active);
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            active--;
            entry.end = Date.now() - t0;
            entry.closed = true;
            entry.cancelled = !res.writableEnded;
          };
          res.on('close', release);
          res.on('finish', release);
          if (resource === 'original') {
            entry.status = 403;
            return json(403, { error: { code: 'FORBIDDEN' } });
          }
          if (resource === 'thumbnail' && idx < 6) {
            if (mode === 'mode-switch' && kind === 'native') {
              entry.held = true;
              return;
            }
            if (mode === 'wrong-content' && n === 1) {
              await delay(50);
              entry.status = 503;
              return json(503, { error: { code: 'D1_RESOURCE_LIMIT' } });
            }
            if (mode === 'wrong-content' && kind === 'recovery') {
              entry.held = true;
              entry.status = 200;
              res.writeHead(200, {
                'content-type': 'text/html',
                'cache-control': 'no-store',
              });
              res.write('not-image');
              return;
            }
          }
          await delay(90);
          entry.status = 200;
          return reply(200, jpeg, 'image/jpeg');
        }
        return json(404, { error: { code: 'NOT_FOUND' } });
      } catch (e) {
        if (!res.destroyed && !res.writableEnded)
          json(500, { error: { code: 'FIXTURE', message: String(e.message) } });
      }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const origin = 'https://127.0.0.1:' + server.address().port;
    const ctx = await browser.newContext({
      viewport: { width, height: 820 },
      ignoreHTTPSErrors: true,
      isMobile: width < 500,
      hasTouch: width < 500,
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin
        ? r.continue()
        : r.abort('blockedbyclient'),
    );
    const wall = page.getByRole('list', { name: '相簿照片列表' }),
      cards = wall.locator('li');
    try {
      await page.goto(origin + '/s/00000q', { waitUntil: 'domcontentloaded' });
      await expect(cards).toHaveCount(total);
      const queued = await wall
        .locator('img[data-kino-photo-id]:not([src])')
        .count();

      if (mode === 'wrong-content') {
        await expect
          .poll(() => logs.filter((x) => x.held && x.cancelled).length, {
            timeout: 8000,
          })
          .toBeGreaterThanOrEqual(4);
      } else
        await expect
          .poll(() => logs.filter((x) => x.held && !x.closed).length, {
            timeout: 10000,
          })
          .toBeGreaterThanOrEqual(4);
      const before = logs.filter((x) => x.held).length;
      if (mode === 'mode-switch') {
        await page.getByRole('button', { name: '大圖', exact: true }).click();
        await expect
          .poll(
            () =>
              logs.filter(
                (x) => x.resource === 'thumbnail' && x.held && x.cancelled,
              ).length,
            { timeout: 8000 },
          )
          .toBeGreaterThanOrEqual(3);
        const preview = cards.nth(0).locator('img[data-kino-photo-id]');
        await expect
          .poll(() => preview.evaluate((i) => i.naturalWidth > 0), {
            timeout: 12000,
          })
          .toBe(true);
      } else {
        await cards.nth(60).scrollIntoViewIfNeeded();
        const target = cards.nth(60).locator('img[data-kino-photo-id]');
        await expect
          .poll(() => target.evaluate((i) => i.naturalWidth > 0), {
            timeout: 12000,
          })
          .toBe(true);
        await expect
          .poll(() => logs.filter((x) => x.held && x.cancelled).length, {
            timeout: 8000,
          })
          .toBeGreaterThanOrEqual(Math.min(before, 4));
      }
      assert.ok(
        peak <= 6,
        'native or diagnostic held streams exceeded cap: ' + peak,
      );
      assert.ok(queued > 0, 'offscreen native sources must remain unadmitted');
      assert.equal(logs.filter((x) => x.resource === 'original').length, 0);
      assert.equal(errors.length, 0);
      results.push({
        mode,
        width,
        pass: true,
        peak,
        held: logs.filter((x) => x.held).length,
        cancelledHeld: logs.filter((x) => x.held && x.cancelled).length,
        queued,
        errors,
        originalRequests: 0,
        t: Date.now() - t0,
      });
    } catch (e) {
      results.push({
        mode,
        width,
        pass: false,
        peak,
        error: e.message,
        held: logs.filter((x) => x.held).length,
        cancelledHeld: logs.filter((x) => x.held && x.cancelled).length,
        errors,
        body: await page
          .locator('body')
          .innerText()
          .then((x) => x.slice(0, 250))
          .catch(() => null),
      });
    } finally {
      console.log(JSON.stringify(results.at(-1)));
      await ctx.close();
      for (const session of sessions) session.destroy();
      await new Promise((r) => server.close(r));
    }
  }
  try {
    for (const [mode, width] of [
      ['wrong-content', 1440],
      ['mode-switch', 390],
    ])
      await run(mode, width);
  } finally {
    await browser.close();
  }
  assert.ok(
    results.every((r) => r.pass),
    JSON.stringify(results.filter((r) => !r.pass)),
  );
  console.log(
    'SUMMARY',
    results.filter((r) => r.pass).length,
    '/',
    results.length,
  );
} finally {
  await fs.rm(tlsDir, { recursive: true, force: true });
}
