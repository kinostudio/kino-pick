import { currentContentId } from './current-content-id.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { photoDisplayName } from '../../web/target-ui/photo-filename.ts';

function ownerCookieHeader(ownerCookie) {
  const match = /(?:^|;\s*)kino-owner\.session_token=([^;]+)/.exec(ownerCookie);
  return 'kino-owner.session_token=' + (match?.[1] ?? ownerCookie);
}

function parseJson(bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
}

function readOnlyJson(response) {
  return response.json().catch(() => null);
}

async function makeOwnerBrowser({
  browser,
  worker,
  base,
  ownerCookie,
  albumId,
  photoId,
}) {
  const secure = new URL(base).protocol === 'https:';
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
  });
  await context.addCookies([
    {
      name: 'kino-owner.session_token',
      value: ownerCookieHeader(ownerCookie).slice(
        'kino-owner.session_token='.length,
      ),
      url: base,
      httpOnly: true,
      sameSite: 'Lax',
      secure,
    },
  ]);

  const page = await context.newPage();
  const observations = {
    apiRequests: [],
    capabilityReads: [],
    versionReads: [],
    galleryReads: [],
    mutationAttempts: [],
    pageErrors: [],
    bridgeErrors: [],
  };
  let sequence = 0;
  let dropNextSuccessfulMutationResponse = false;
  let dropNextMutationBeforeWorker = false;
  let return401ForNextMutation = false;
  let versionReadBarrier = null;
  const versionPath = `/api/v1/photos/${photoId}/versions`;
  const mutationPath = `${versionPath}/set-current`;
  const galleryPath = `/api/v1/albums/${albumId}/photos`;

  page.on('pageerror', (error) => observations.pageErrors.push(error.message));
  await page.route('**/*', async (route) => {
    const incoming = route.request();
    const url = new URL(incoming.url());
    if (url.origin !== new URL(base).origin) {
      await route.continue();
      return;
    }

    const method = incoming.method();
    const record = {
      sequence: ++sequence,
      method,
      pathname: url.pathname,
      search: url.search,
      status: 0,
      requestBody: incoming.postData() ?? '',
      responseBody: null,
      dropped: false,
      droppedBeforeWorker: false,
    };
    const isMutation = method === 'POST' && url.pathname === mutationPath;
    if (isMutation) observations.mutationAttempts.push(record);

    if (isMutation && return401ForNextMutation) {
      return401ForNextMutation = false;
      record.status = 401;
      record.responseBody = { error: { code: 'OWNER_REQUIRED' } };
      observations.apiRequests.push(record);
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'private, no-store' },
        body: JSON.stringify(record.responseBody),
      });
      return;
    }

    if (isMutation && dropNextMutationBeforeWorker) {
      dropNextMutationBeforeWorker = false;
      record.droppedBeforeWorker = true;
      observations.apiRequests.push(record);
      await route.abort('failed');
      return;
    }

    const headers = await incoming.allHeaders();
    headers['cf-connecting-ip'] = '198.51.100.95';
    const init = { method, headers, redirect: 'manual' };
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = incoming.postDataBuffer() ?? undefined;
    }

    let response;
    try {
      response = await worker.fetch(new Request(incoming.url(), init));
    } catch (error) {
      observations.bridgeErrors.push(
        error instanceof Error ? error.message : String(error),
      );
      await route.abort('failed');
      return;
    }

    const responseBytes = Buffer.from(await response.arrayBuffer());
    record.status = response.status;
    record.responseBody = parseJson(responseBytes);
    observations.apiRequests.push(record);

    if (
      method === 'GET' &&
      url.pathname === '/api/v1/photo-versions/capabilities'
    ) {
      observations.capabilityReads.push(record);
    }
    if (method === 'GET' && url.pathname === versionPath) {
      observations.versionReads.push(record);
    }
    if (method === 'GET' && url.pathname === galleryPath) {
      observations.galleryReads.push(record);
    }
    if (
      method === 'GET' &&
      url.pathname === versionPath &&
      versionReadBarrier
    ) {
      const barrier = versionReadBarrier;
      versionReadBarrier = null;
      await barrier.promise;
    }

    if (isMutation && dropNextSuccessfulMutationResponse && response.ok) {
      dropNextSuccessfulMutationResponse = false;
      record.dropped = true;
      await route.abort('failed');
      return;
    }

    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: responseBytes,
    });
  });

  return {
    context,
    page,
    observations,
    dropNextSuccessfulMutationResponse() {
      dropNextSuccessfulMutationResponse = true;
    },
    dropNextMutationRequestBeforeWorker() {
      dropNextMutationBeforeWorker = true;
    },
    return401ForNextMutation() {
      return401ForNextMutation = true;
    },
    holdNextVersionRead() {
      let release;
      const promise = new Promise((resolve) => {
        release = resolve;
      });
      const barrier = { promise, release };
      versionReadBarrier = barrier;
      return { release: () => barrier.release() };
    },
    async close() {
      await context.close();
    },
  };
}

async function projectAndAlbumNames(db, albumId) {
  const row = await db
    .prepare(
      'SELECT a.name AS album_name,p.name AS project_name,p.id AS project_id FROM albums a JOIN projects p ON p.id=a.project_id WHERE a.id=?',
    )
    .bind(albumId)
    .first();
  assert.ok(row?.album_name, 'The isolated album should exist');
  assert.ok(row?.project_name, 'The isolated project should exist');
  assert.ok(row?.project_id, 'The isolated project id should exist');
  return {
    albumName: row.album_name,
    projectName: row.project_name,
    projectId: row.project_id,
  };
}

function versionCard(panel, versionNo) {
  const heading = panel.getByRole('button', {
    name: new RegExp(`^V${versionNo}(?:\\s|$)`),
  });
  return heading.locator('..');
}

async function openVersionCard(panel, versionNo) {
  const card = versionCard(panel, versionNo);
  await expect(card).toHaveCount(1);
  const heading = card.locator('.kino-version-card-heading');
  if ((await heading.getAttribute('aria-expanded')) !== 'true')
    await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
  return card;
}

async function openPhoto({
  page,
  base,
  projectId,
  projectName,
  albumName,
  filename,
}) {
  const document = await page.goto(
    `${base}/dashboard/projects/${encodeURIComponent(projectId)}`,
    { waitUntil: 'domcontentloaded' },
  );
  assert.equal(document?.status(), 200);
  await expect(
    page.getByRole('heading', { name: projectName, exact: true }),
  ).toBeVisible();
  const openGallery = page.getByRole('button', {
    name: '開啟相簿 ' + albumName,
    exact: true,
  });
  await expect(openGallery).toBeVisible();
  const cardTestId = await openGallery
    .locator('xpath=ancestor::li[1]')
    .getAttribute('data-testid');
  assert.ok(cardTestId?.startsWith('album-card-'));
  await openGallery.click();
  assert.equal(
    await currentContentId(page, 'album'),
    cardTestId.slice('album-card-'.length),
  );
  const openPreview = page.getByRole('button', {
    name: '開啟照片預覽：' + filename,
    exact: true,
  });
  await expect(openPreview).toBeVisible();
  await openPreview.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleName(filename);
  await expect(
    dialog.getByRole('heading', {
      name: filename,
      level: 2,
      exact: true,
      includeHidden: true,
    }),
  ).toHaveText(photoDisplayName(filename));
  await dialog
    .getByRole('group', { name: '照片操作' })
    .getByRole('button', { name: '版本', exact: true })
    .click();
  await expect(
    dialog.getByRole('button', { name: '關閉', exact: true }),
  ).toBeVisible();
  return dialog;
}

async function assertNoHorizontalOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    dimensions.scrollWidth <= dimensions.clientWidth,
    `${label} overflows the 375px viewport (${dimensions.scrollWidth} > ${dimensions.clientWidth})`,
  );
}

async function currentHead(db, photoId) {
  return db
    .prepare(
      'SELECT version_id,revision FROM photo_version_heads WHERE photo_id=?',
    )
    .bind(photoId)
    .first();
}

async function switchCurrentFromNode({
  worker,
  base,
  ownerCookie,
  photoId,
  expectedRevision,
  expectedCurrentVersionId,
  versionId,
}) {
  const intent = {
    requestId: randomUUID(),
    expectedRevision,
    expectedCurrentVersionId,
    versionId,
    confirm: true,
  };
  const response = await worker.fetch(
    new Request(
      new URL(`/api/v1/photos/${photoId}/versions/set-current`, base),
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Cookie: ownerCookieHeader(ownerCookie),
          Origin: new URL(base).origin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(intent),
        redirect: 'manual',
      },
    ),
  );
  const body = await readOnlyJson(response);
  return { response, body, intent };
}

export async function runPhotoVersionHeadsBrowserChecks({
  worker,
  disabledWorker,
  base,
  ownerCookie,
  albumId,
  photoId,
  neighborPhotoId,
  neighborVersionId,
  version1Id,
  version2Id,
  currentRevision,
  db,
}) {
  assert.ok(ownerCookie, 'The photo-version browser check requires Owner');
  assert.ok(
    neighborPhotoId && neighborVersionId,
    'A ready neighbor photo is required',
  );
  const { albumName, projectName, projectId } = await projectAndAlbumNames(
    db,
    albumId,
  );
  const beforeBrowser = await currentHead(db, photoId);
  assert.equal(beforeBrowser.version_id, version2Id);
  assert.equal(beforeBrowser.revision, currentRevision);

  const browser = await chromium.launch({ headless: true });
  try {
    const disabled = await makeOwnerBrowser({
      browser,
      worker: disabledWorker,
      base,
      ownerCookie,
      albumId,
      photoId,
    });
    try {
      const { page, observations } = disabled;
      await openPhoto({
        page,
        base,
        projectId,
        projectName,
        albumName,
        filename: 'versioned-fixture.jpg',
      });
      const panel = page.locator('section[aria-label="照片版本管理"]');
      await expect(panel).toBeVisible();
      await expect(panel.getByText('版本管理目前尚未開放。')).toBeVisible();
      await expect(
        panel.getByRole('button', { name: '設為目前版本' }),
      ).toHaveCount(0);
      await expect
        .poll(() => observations.capabilityReads.length)
        .toBeGreaterThan(0);
      assert.deepEqual(observations.capabilityReads[0]?.responseBody, {
        enabled: false,
      });
      assert.equal(observations.versionReads.length, 0);
      await assertNoHorizontalOverflow(page, 'Disabled version panel');
    } finally {
      await disabled.close();
    }

    const enabled = await makeOwnerBrowser({
      browser,
      worker,
      base,
      ownerCookie,
      albumId,
      photoId,
    });
    try {
      const { page, observations } = enabled;
      await openPhoto({
        page,
        base,
        projectId,
        projectName,
        albumName,
        filename: 'versioned-fixture.jpg',
      });
      const dialog = page.getByRole('dialog');
      const panel = page.locator('section[aria-label="照片版本管理"]');
      await expect(
        panel.getByRole('heading', { name: '所有版本' }),
      ).toBeVisible();
      await expect
        .poll(() => observations.versionReads.length)
        .toBeGreaterThan(0);

      const firstCapability = observations.capabilityReads[0];
      const firstVersionRead = observations.versionReads[0];
      assert.ok(firstCapability);
      assert.ok(firstVersionRead);
      assert.equal(firstCapability.responseBody?.enabled, true);
      assert.ok(
        firstCapability.sequence < firstVersionRead.sequence,
        'The feature capability is checked before Owner version data',
      );
      assert.equal(firstVersionRead.status, 200);
      assert.equal(
        firstVersionRead.responseBody?.current?.versionId,
        version2Id,
      );
      assert.equal(
        firstVersionRead.responseBody?.current?.revision,
        currentRevision,
      );
      assert.equal(firstVersionRead.responseBody?.versions?.length, 24);
      assert.ok(firstVersionRead.responseBody?.nextCursor);

      const galleryBefore = observations.galleryReads.length;
      const galleryBody = observations.galleryReads[0]?.responseBody;
      assert.ok(
        galleryBody?.photos?.some((photo) => photo.id === neighborPhotoId),
      );
      const neighbor = galleryBody?.photos?.find(
        (photo) => photo.id === neighborPhotoId,
      );
      assert.equal(neighbor?.versionId, neighborVersionId);
      assert.ok(
        galleryBefore > 0,
        'The isolated album gallery should be loaded before opening the lightbox',
      );

      await mkdir('.local', { recursive: true });
      await page.screenshot({
        path: '.local/photo-version-heads-mobile.png',
        fullPage: true,
      });
      await assertNoHorizontalOverflow(page, 'Enabled version history');

      await panel.getByRole('button', { name: '載入更多版本' }).click();
      await expect
        .poll(() => observations.versionReads.length)
        .toBeGreaterThan(1);
      await expect(versionCard(panel, 1)).toBeVisible();
      await expect(versionCard(panel, 2)).toBeVisible();
      const secondVersionRead = observations.versionReads.find(
        (entry) =>
          entry.status === 200 &&
          new URLSearchParams(entry.search).has('cursor'),
      );
      assert.ok(secondVersionRead);
      assert.ok(
        observations.capabilityReads.some(
          (entry) =>
            entry.sequence > firstVersionRead.sequence &&
            entry.sequence < secondVersionRead.sequence,
        ),
        'Load more checks capability before fetching the next page',
      );
      assert.equal(
        secondVersionRead.responseBody?.current?.versionId,
        version2Id,
      );
      assert.equal(
        secondVersionRead.responseBody?.current?.revision,
        currentRevision,
      );
      assert.equal(
        secondVersionRead.responseBody?.versions?.length,
        3,
        'The second cursor page contains the remaining three versions',
      );
      for (const versionId of [version1Id, version2Id]) {
        const item = secondVersionRead.responseBody?.versions?.find(
          (version) => version.id === versionId,
        );
        assert.equal(item?.processing, 'succeeded');
        assert.ok(item?.thumbnailUrl);
        assert.ok(item?.previewUrl);
      }

      const version1Card = await openVersionCard(panel, 1);
      await expect(
        version1Card.getByRole('img', { name: '第 1 版預覽' }),
      ).toBeVisible();
      const version2Card = versionCard(panel, 2);
      await expect(
        version2Card.getByText('目前版本', { exact: true }),
      ).toBeVisible();
      await expect(
        panel.getByRole('button', { name: /上傳|比較/ }),
      ).toHaveCount(0);

      const previousButton = dialog.getByRole('button', {
        name: '上一張',
        exact: true,
        includeHidden: true,
      });
      const nextButton = dialog.getByRole('button', {
        name: '下一張',
        exact: true,
        includeHidden: true,
      });
      const closeButton = dialog.getByRole('button', { name: '關閉' });
      await expect(previousButton).toHaveAttribute('title', '上一張照片');
      await expect(nextButton).toHaveAttribute('title', '下一張照片');
      await expect(previousButton.locator('svg')).toHaveCount(1);
      await expect(nextButton.locator('svg')).toHaveCount(1);
      const thumbnailRail = dialog.getByRole('navigation', {
        name: '相簿照片縮圖列',
      });
      const tools = dialog.locator('.kino-photo-detail-tools');
      const inspectRail = () =>
        thumbnailRail.evaluate((rail) => {
          const dialog = rail.closest('.kino-photo-detail-dialog');
          const stage = dialog?.querySelector('.kino-photo-detail-stage');
          if (
            !(stage instanceof HTMLElement) ||
            !(dialog instanceof HTMLElement)
          )
            throw new Error('Photo filmstrip is missing its lightbox stage');
          const railBounds = rail.getBoundingClientRect();
          const stageBounds = stage.getBoundingClientRect();
          const style = getComputedStyle(rail);
          const number = (value) => Number.parseFloat(value) || 0;
          const contentLeft =
            railBounds.left +
            number(style.borderLeftWidth) +
            number(style.paddingLeft);
          const contentRight =
            railBounds.right -
            number(style.borderRightWidth) -
            number(style.paddingRight);
          const thumbnails = Array.from(rail.querySelectorAll('button')).map(
            (button) => {
              const bounds = button.getBoundingClientRect();
              return {
                left: bounds.left,
                right: bounds.right,
                top: bounds.top,
                bottom: bounds.bottom,
              };
            },
          );
          const selected = rail.querySelector('button[aria-current="true"]');
          const selectedBounds = selected?.getBoundingClientRect();
          return {
            noOverlap: stageBounds.bottom <= railBounds.top + 1,
            railInDialog:
              railBounds.bottom <= dialog.getBoundingClientRect().bottom + 1,
            rail: {
              top: railBounds.top,
              bottom: railBounds.bottom,
              height: railBounds.height,
              contentLeft,
              contentRight,
            },
            stage: {
              top: stageBounds.top,
              bottom: stageBounds.bottom,
              height: stageBounds.height,
            },
            thumbnailCount: thumbnails.length,
            thumbnailsFit: thumbnails.every(
              (bounds) =>
                bounds.left >= contentLeft - 1 &&
                bounds.right <= contentRight + 1,
            ),
            selectedVisible:
              selectedBounds !== undefined &&
              selectedBounds.left >= contentLeft - 1 &&
              selectedBounds.right <= contentRight + 1 &&
              selectedBounds.top >= railBounds.top - 1 &&
              selectedBounds.top < railBounds.bottom &&
              selectedBounds.bottom > railBounds.top,
            selectedRing: selected
              ? getComputedStyle(selected).boxShadow
              : null,
            selectedSize: selectedBounds
              ? [selectedBounds.width, selectedBounds.height]
              : null,
          };
        });
      const assertRailLayout = (layout, label) => {
        assert.equal(
          layout.noOverlap,
          true,
          label + ' keeps photo and rail separate',
        );
        assert.equal(
          layout.thumbnailsFit,
          true,
          label + ' fits thumbnails in rail width',
        );
        assert.equal(
          layout.selectedVisible,
          true,
          label + ' keeps selection visible',
        );
      };
      // The approved filmstrip is responsive and explicit. Pointer motion may
      // highlight thumbnails but must never resize the photo or the rail.
      const railToggle = dialog.locator('.kino-filmstrip-toggle');
      const detailsClose = dialog.getByRole('button', {
        name: '收起詳細',
        exact: true,
      });
      if (await detailsClose.isVisible()) await detailsClose.click();
      await page.setViewportSize({ width: 375, height: 812 });
      await expect(railToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(thumbnailRail).toBeHidden();
      await page.setViewportSize({ width: 1280, height: 812 });
      await expect(railToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(thumbnailRail).toBeVisible();
      await expect
        .poll(async () => (await inspectRail()).thumbnailsFit)
        .toBe(true);
      // Responsive drawer tracks animate after viewport changes. Measure the
      // settled geometry before asserting that pointer motion cannot resize it.
      const waitForDrawerMotion = () =>
        dialog.evaluate(async (element) => {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          await Promise.allSettled(
            element
              .getAnimations({ subtree: true })
              .filter((animation) => animation instanceof CSSTransition)
              .map((animation) => animation.finished),
          );
        });
      await waitForDrawerMotion();
      const desktopRail = await inspectRail();
      assertRailLayout(desktopRail, 'desktop default filmstrip');
      assert.equal(desktopRail.rail.height, 66);
      assert.deepEqual(desktopRail.selectedSize, [76, 54]);
      assert.equal(
        desktopRail.selectedRing,
        'rgb(255, 255, 255) 0px 0px 0px 2px',
      );
      await thumbnailRail.hover({ position: { x: 20, y: 10 } });
      await dialog.locator('.kino-photo-detail-header').hover();
      const afterHover = await inspectRail();
      assert.equal(afterHover.rail.height, desktopRail.rail.height);
      assert.equal(afterHover.stage.height, desktopRail.stage.height);
      await railToggle.click();
      await expect(thumbnailRail).toBeHidden();
      const visibleFocusables = dialog.locator(
        'button:not([disabled]):visible, a[href]:visible, input:not([disabled]):visible, select:not([disabled]):visible, textarea:not([disabled]):visible, [tabindex="0"]:visible',
      );
      const firstFocusable = visibleFocusables.first();
      const lastFocusable = visibleFocusables.last();
      await lastFocusable.focus();
      await page.keyboard.press('Tab');
      await expect(firstFocusable).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(lastFocusable).toBeFocused();
      await waitForDrawerMotion();
      const collapsedStage = await dialog
        .locator('.kino-photo-detail-stage')
        .boundingBox();
      assert.ok(
        collapsedStage.height > desktopRail.stage.height,
        'Explicit collapse gives the main image more space',
      );
      await railToggle.click();
      await expect(thumbnailRail).toBeVisible();
      await page.setViewportSize({ width: 375, height: 812 });
      await expect(railToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(thumbnailRail).toBeHidden();
      await waitForDrawerMotion();
      const mobileCollapsedStage = await dialog
        .locator('.kino-photo-detail-stage')
        .boundingBox();
      await railToggle.click();
      await expect(thumbnailRail).toBeVisible();
      await expect
        .poll(async () => {
          const layout = await inspectRail();
          return (
            layout.thumbnailsFit &&
            layout.railInDialog &&
            layout.stage.height < mobileCollapsedStage.height
          );
        })
        .toBe(true);
      await waitForDrawerMotion();
      const expandedNarrowRail = await inspectRail();
      assertRailLayout(expandedNarrowRail, 'mobile expanded filmstrip');
      assert.ok(
        expandedNarrowRail.rail.height >= 44,
        'The phone shows full reachable thumbnails, not a clipped strip',
      );
      const selectedThumbnail = thumbnailRail.locator(
        'button[aria-current="true"]',
      );
      await selectedThumbnail.click();
      await dialog.locator('.kino-photo-detail-header').hover();
      await expect(thumbnailRail).toBeVisible();
      const clickThenLeave = await inspectRail();
      assert.equal(
        clickThenLeave.stage.height,
        expandedNarrowRail.stage.height,
      );
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(selectedThumbnail).toBeFocused();
      await expect(thumbnailRail.locator('button:focus-visible')).toHaveCount(
        1,
      );
      assertRailLayout(await inspectRail(), 'keyboard-focused filmstrip');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(thumbnailRail).toHaveCSS('opacity', '1');
      assert.equal(
        await thumbnailRail.evaluate(
          (element) => getComputedStyle(element).transitionDuration,
        ),
        '0s',
      );
      await dialog
        .getByRole('group', { name: '照片操作' })
        .getByRole('button', { name: '版本', exact: true })
        .click();
      await expect(tools).toBeVisible();
      assert.equal(await closeButton.isEnabled(), true);
      const navigationBefore = [
        await previousButton.isEnabled(),
        await nextButton.isEnabled(),
      ];
      assert.ok(
        navigationBefore.some(Boolean),
        'The ready neighbor makes at least one navigation direction available before the switch',
      );

      await openVersionCard(panel, 1);
      const setVersion1 = version1Card.getByRole('button', {
        name: '設為目前版本',
      });
      await expect(setVersion1).toBeEnabled();

      // Escape and the explicit return button both cancel before any mutation.
      await setVersion1.click();
      await expect(
        version1Card.getByRole('button', { name: '確認切換' }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(
        version1Card.getByRole('button', { name: '確認切換' }),
      ).toHaveCount(0);
      await expect(dialog).toBeVisible();
      assert.equal(observations.mutationAttempts.length, 0);

      await version1Card.getByRole('button', { name: '設為目前版本' }).click();
      await version1Card.getByRole('button', { name: '返回' }).click();
      await expect(
        version1Card.getByRole('button', { name: '確認切換' }),
      ).toHaveCount(0);
      assert.equal(observations.mutationAttempts.length, 0);

      await version1Card.getByRole('button', { name: '設為目前版本' }).click();
      const confirmSwitch = version1Card.getByRole('button', {
        name: '確認切換',
      });
      await expect(confirmSwitch).toBeVisible();
      const titleBeforePending = await dialog
        .locator('h2.kino-photo-detail-title')
        .textContent();
      assert.equal(
        titleBeforePending,
        photoDisplayName('versioned-fixture.jpg'),
      );
      enabled.dropNextSuccessfulMutationResponse();
      await confirmSwitch.click();
      await expect(
        panel.getByRole('button', { name: '重試同一操作' }),
      ).toBeVisible();

      assert.equal(observations.mutationAttempts.length, 1);
      const firstAttempt = observations.mutationAttempts[0];
      assert.ok(firstAttempt);
      assert.equal(firstAttempt.status, 200);
      assert.equal(firstAttempt.dropped, true);
      const exactBody = firstAttempt.requestBody;
      const firstIntent = JSON.parse(exactBody);
      assert.match(
        firstIntent.requestId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      assert.equal(firstIntent.expectedRevision, currentRevision);
      assert.equal(firstIntent.expectedCurrentVersionId, version2Id);
      assert.equal(firstIntent.versionId, version1Id);
      assert.equal(firstIntent.confirm, true);

      await expect(closeButton).toBeDisabled();
      await expect(previousButton).toBeDisabled();
      await expect(nextButton).toBeDisabled();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowLeft');
      await expect(dialog.locator('h2.kino-photo-detail-title')).toHaveText(
        titleBeforePending,
      );

      // A retry that returns 401 must retain the same complete request body.
      enabled.return401ForNextMutation();
      await panel.getByRole('button', { name: '重試同一操作' }).click();
      await expect(panel.getByText(/重新登入後請重試同一操作/)).toBeVisible();
      assert.equal(observations.mutationAttempts.length, 2);
      const unauthorizedRetry = observations.mutationAttempts[1];
      assert.ok(unauthorizedRetry);
      assert.equal(unauthorizedRetry.status, 401);
      assert.equal(unauthorizedRetry.requestBody, exactBody);
      await expect(closeButton).toBeDisabled();
      await expect(previousButton).toBeDisabled();
      await expect(nextButton).toBeDisabled();

      // Change the current head after the first commit, so the browser retry
      // receives an old idempotent result and must trust the fresh GET instead.
      const committedHead = await currentHead(db, photoId);
      assert.equal(committedHead.version_id, version1Id);
      assert.equal(committedHead.revision, currentRevision + 1);
      const intervening = await switchCurrentFromNode({
        worker,
        base,
        ownerCookie,
        photoId,
        expectedRevision: committedHead.revision,
        expectedCurrentVersionId: committedHead.version_id,
        versionId: version2Id,
      });
      assert.equal(intervening.response.status, 200);
      assert.equal(intervening.body?.changed, true);
      assert.equal(intervening.body?.current?.versionId, version2Id);
      assert.equal(intervening.body?.current?.revision, currentRevision + 2);

      await panel.getByRole('button', { name: '重試同一操作' }).click();
      await expect.poll(() => observations.mutationAttempts.length).toBe(3);
      await expect
        .poll(() => observations.mutationAttempts[2]?.status)
        .toBe(200);
      const replay = observations.mutationAttempts[2];
      assert.ok(replay);
      assert.equal(replay.status, 200);
      assert.equal(replay.requestBody, exactBody);
      assert.equal(replay.responseBody?.current?.versionId, version1Id);
      assert.equal(replay.responseBody?.current?.revision, currentRevision + 1);

      // Reconcile gallery state while preserving the active photo detail.
      await expect(dialog).toBeVisible();
      await expect
        .poll(() => observations.galleryReads.length)
        .toBeGreaterThan(galleryBefore);
      const freshReads = observations.versionReads.filter(
        (entry) => entry.sequence > replay.sequence && entry.search === '',
      );
      assert.ok(
        freshReads.length > 0,
        'A fresh first-page read follows the replay',
      );
      const freshRead = freshReads[freshReads.length - 1];
      assert.equal(freshRead?.status, 200);
      assert.equal(freshRead?.responseBody?.current?.versionId, version2Id);
      assert.equal(
        freshRead?.responseBody?.current?.revision,
        currentRevision + 2,
      );
      const freshCapability = observations.capabilityReads.find(
        (entry) =>
          entry.sequence > replay.sequence &&
          entry.sequence < (freshRead?.sequence ?? 0),
      );
      assert.ok(
        freshCapability,
        'Reconciliation checks capability before current state',
      );
      const refreshedGallery = observations.galleryReads.at(-1)?.responseBody;
      const refreshedPhoto = refreshedGallery?.photos?.find(
        (photo) => photo.id === photoId,
      );
      assert.equal(refreshedPhoto?.versionId, version2Id);
      assert.deepEqual(observations.bridgeErrors, []);
      assert.deepEqual(observations.pageErrors, []);
      await assertNoHorizontalOverflow(page, 'Reconciled Owner gallery');

      // The lightbox remains open after version reconciliation; close it before
      // opening the next gallery item for the conflict scenario.
      await dialog.getByRole('button', { name: '關閉', exact: true }).click();
      await expect(dialog).toHaveCount(0);

      // This request never reaches the Worker. A different Owner changes the
      // head before the exact retry, which must be treated as a definite CAS
      // rejection instead of an unresolved mutation.
      await page
        .getByRole('button', {
          name: '開啟照片預覽：versioned-fixture.jpg',
          exact: true,
        })
        .click();
      const conflictDialog = page.getByRole('dialog');
      if (
        (await conflictDialog.getAttribute('data-lightbox-panel')) !==
        'versions'
      ) {
        const detailTabs = conflictDialog.getByRole('group', {
          name: '照片詳細分類',
        });
        const controls = (await detailTabs.isVisible())
          ? detailTabs
          : conflictDialog.getByRole('group', { name: '照片操作' });
        await controls
          .getByRole('button', { name: '版本', exact: true })
          .click();
      }
      await expect(conflictDialog).toHaveAttribute(
        'data-lightbox-panel',
        'versions',
      );
      const conflictPanel = page.locator('section[aria-label="照片版本管理"]');
      await expect(
        conflictPanel.getByRole('heading', { name: '所有版本' }),
      ).toBeVisible();
      const versionReadsBeforeConflict = observations.versionReads.length;
      await conflictPanel.getByRole('button', { name: '載入更多版本' }).click();
      await expect
        .poll(() => observations.versionReads.length)
        .toBeGreaterThan(versionReadsBeforeConflict);
      const conflictV1Card = await openVersionCard(conflictPanel, 1);
      await expect(
        conflictV1Card.getByRole('button', { name: '設為目前版本' }),
      ).toBeEnabled();
      await conflictV1Card
        .getByRole('button', { name: '設為目前版本' })
        .click();
      const conflictConfirm = conflictV1Card.getByRole('button', {
        name: '確認切換',
      });
      await expect(conflictConfirm).toBeVisible();

      const pendingHead = await currentHead(db, photoId);
      assert.equal(pendingHead.version_id, version2Id);
      assert.equal(pendingHead.revision, currentRevision + 2);
      const conflictAttemptStart = observations.mutationAttempts.length;
      enabled.dropNextMutationRequestBeforeWorker();
      await conflictConfirm.click();
      await expect(
        conflictPanel.getByRole('button', { name: '重試同一操作' }),
      ).toBeVisible();
      const droppedBeforeCommit =
        observations.mutationAttempts[conflictAttemptStart];
      assert.ok(droppedBeforeCommit);
      assert.equal(droppedBeforeCommit.status, 0);
      assert.equal(droppedBeforeCommit.droppedBeforeWorker, true);
      const conflictExactBody = droppedBeforeCommit.requestBody;
      const conflictIntent = JSON.parse(conflictExactBody);
      assert.equal(conflictIntent.expectedRevision, currentRevision + 2);
      assert.equal(conflictIntent.expectedCurrentVersionId, version2Id);
      assert.equal(conflictIntent.versionId, version1Id);
      assert.equal(conflictIntent.confirm, true);

      const conflictPrevious = conflictDialog.getByRole('button', {
        name: '上一張',
        exact: true,
        includeHidden: true,
      });
      const conflictNext = conflictDialog.getByRole('button', {
        name: '下一張',
        exact: true,
        includeHidden: true,
      });
      const conflictClose = conflictDialog.getByRole('button', {
        name: '關閉',
      });
      await expect(conflictClose).toBeDisabled();
      await expect(conflictPrevious).toBeDisabled();
      await expect(conflictNext).toBeDisabled();

      const changedByOtherOwner = await switchCurrentFromNode({
        worker,
        base,
        ownerCookie,
        photoId,
        expectedRevision: pendingHead.revision,
        expectedCurrentVersionId: pendingHead.version_id,
        versionId: version1Id,
      });
      assert.equal(changedByOtherOwner.response.status, 200);
      assert.equal(changedByOtherOwner.body?.changed, true);
      assert.equal(changedByOtherOwner.body?.current?.versionId, version1Id);
      assert.equal(
        changedByOtherOwner.body?.current?.revision,
        currentRevision + 3,
      );

      const galleryBeforeConflictReconcile = observations.galleryReads.length;
      const heldRead = enabled.holdNextVersionRead();
      let casConflictAttempt;
      try {
        await conflictPanel
          .getByRole('button', { name: '重試同一操作' })
          .click();
        await expect
          .poll(() => observations.mutationAttempts.length)
          .toBe(conflictAttemptStart + 2);
        casConflictAttempt =
          observations.mutationAttempts[conflictAttemptStart + 1];
        assert.ok(casConflictAttempt);
        await expect.poll(() => casConflictAttempt.status).toBe(409);
        assert.equal(casConflictAttempt.status, 409);
        assert.equal(
          casConflictAttempt.responseBody?.error?.code,
          'PHOTO_VERSION_REVISION_CONFLICT',
        );
        assert.equal(casConflictAttempt.requestBody, conflictExactBody);
        await expect
          .poll(() =>
            observations.versionReads.some(
              (entry) =>
                entry.sequence > casConflictAttempt.sequence &&
                entry.search === '',
            ),
          )
          .toBe(true);
        const freshReadHeld = observations.versionReads.find(
          (entry) =>
            entry.sequence > casConflictAttempt.sequence && entry.search === '',
        );
        assert.equal(
          freshReadHeld?.responseBody?.current?.versionId,
          version1Id,
        );
        assert.equal(
          freshReadHeld?.responseBody?.current?.revision,
          currentRevision + 3,
        );
        await expect(
          conflictPanel.getByText(
            '操作未套用：目前版本已變更。正在重新讀取目前狀態。',
          ),
        ).toBeVisible();
        await expect(
          conflictPanel.getByRole('button', { name: '重試同一操作' }),
        ).toHaveCount(0);
        await expect(conflictClose).toBeDisabled();
        await expect(conflictPrevious).toBeDisabled();
        await expect(conflictNext).toBeDisabled();
      } finally {
        heldRead.release();
      }

      // Reconcile gallery state while preserving the active photo detail.
      await expect(dialog).toBeVisible();
      await expect(conflictClose).toBeEnabled();
      await conflictClose.click();
      await expect(dialog).toHaveCount(0);
      await expect
        .poll(() => observations.galleryReads.length)
        .toBeGreaterThan(galleryBeforeConflictReconcile);
      const conflictFreshRead = observations.versionReads.find(
        (entry) =>
          entry.sequence > (casConflictAttempt?.sequence ?? 0) &&
          entry.search === '',
      );
      assert.equal(
        conflictFreshRead?.responseBody?.current?.versionId,
        version1Id,
      );
      assert.equal(
        conflictFreshRead?.responseBody?.current?.revision,
        currentRevision + 3,
      );
      const conflictFreshGallery =
        observations.galleryReads.at(-1)?.responseBody;
      const conflictFreshPhoto = conflictFreshGallery?.photos?.find(
        (photo) => photo.id === photoId,
      );
      assert.equal(conflictFreshPhoto?.versionId, version1Id);

      await page
        .getByRole('button', {
          name: '開啟照片預覽：versioned-fixture.jpg',
          exact: true,
        })
        .click();
      const unlockedDialog = page.getByRole('dialog');
      await expect(unlockedDialog).toBeVisible();
      await expect(
        unlockedDialog.getByRole('button', { name: '關閉' }),
      ).toBeEnabled();
      await unlockedDialog.getByRole('button', { name: '關閉' }).click();
      await expect(unlockedDialog).toHaveCount(0);
      assert.deepEqual(observations.bridgeErrors, []);
      assert.deepEqual(observations.pageErrors, []);
      await assertNoHorizontalOverflow(page, 'CAS conflict reconciliation');
    } finally {
      await enabled.close();
    }
  } finally {
    await browser.close();
  }
}
