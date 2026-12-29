import { currentContentId } from './current-content-id.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

function ownerCookieHeader(ownerCookie) {
  const match = /(?:^|;\s*)kino-owner\.session_token=([^;]+)/.exec(ownerCookie);
  return 'kino-owner.session_token=' + (match?.[1] ?? ownerCookie);
}

async function issueFeedbackInvite({
  worker,
  base,
  ownerCookie,
  projectId,
  albumId,
  canRate,
  canFavorite,
}) {
  const input = {
    requestId: randomUUID(),
    albumIds: [albumId],
    accessMode: 'link_only',
    permissions: {
      can_view: true,
      can_download_preview: false,
      can_download_original: false,
      can_select: false,
      can_rate: canRate,
      can_favorite: canFavorite,
      can_tag: false,
      can_annotate: false,
      can_comment: false,
      can_submit: false,
      can_view_own_history: false,
      can_compare_versions: false,
    },
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    maxUses: 1,
  };
  const response = await worker.fetch(
    new Request(new URL('/api/v1/projects/' + projectId + '/invites', base), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Cookie: ownerCookieHeader(ownerCookie),
        Origin: new URL(base).origin,
        'CF-Connecting-IP': '203.0.113.240',
      },
      body: JSON.stringify(input),
      redirect: 'manual',
    }),
  );
  assert.equal(
    response.status,
    200,
    'synthetic feedback invite issuance succeeds',
  );
  const result = await response.json();
  assert.equal(result.secretAvailable, true);
  assert.equal(typeof result.invite?.inviteId, 'string');
  assert.equal(
    typeof result.token === 'string' && /^[a-f0-9]{64}$/.test(result.token),
    true,
  );
  return { inviteId: result.invite.inviteId, token: result.token };
}

async function exchangeFeedbackInvite({ worker, base, invite, address }) {
  const response = await worker.fetch(
    new Request(new URL('/api/guest/exchange', base), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: new URL(base).origin,
        'CF-Connecting-IP': address,
      },
      body: JSON.stringify({
        requestId: randomUUID(),
        token: invite.token,
        displayName: 'Synthetic feedback visitor',
      }),
      redirect: 'manual',
    }),
  );
  assert.equal(
    response.status,
    200,
    'synthetic feedback Guest exchange succeeds',
  );
  const cookieLines =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') ?? ''];
  const setCookie = cookieLines.find((value) =>
    /(?:^|;\s*)(?:__Host-)?kino_guest=/.test(value),
  );
  assert.ok(setCookie, 'Guest exchange returns a scoped session cookie');
  const match = /(?:^|;\s*)((?:__Host-)?kino_guest)=([^;]+)/.exec(setCookie);
  assert.ok(match, 'Guest session cookie is parseable');
  return {
    cookieName: match[1],
    cookieValue: decodeURIComponent(match[2]),
    secure: /;\s*secure(?:;|$)/i.test(setCookie),
  };
}

async function ensureFeedbackBrowserPhotos(db, albumId) {
  const source = await db
    .prepare(
      'SELECT p.workspace_id,p.project_id,p.album_id,v.created_by_actor,' +
        'v.source_hash_sha256,v.byte_size,v.mime,v.width,v.height,v.status,' +
        'a.storage_node_id FROM photos p ' +
        'JOIN photo_versions v ON v.photo_id=p.id AND v.version_no=1 ' +
        "JOIN photo_assets a ON a.version_id=v.id AND a.asset_kind='original' " +
        'WHERE p.album_id=? ORDER BY p.created_at,p.id LIMIT 1',
    )
    .bind(albumId)
    .first();
  assert.ok(
    source,
    'The feedback browser fixture needs one synthetic source photo',
  );
  const countRow = await db
    .prepare(
      "SELECT count(*) AS n FROM photos p JOIN photo_versions v ON v.photo_id=p.id AND v.workspace_id=p.workspace_id AND v.version_no=1 JOIN photo_assets a ON a.photo_id=p.id AND a.version_id=v.id AND a.workspace_id=p.workspace_id AND a.asset_kind='original' WHERE p.album_id=?",
    )
    .bind(albumId)
    .first();
  const extraCount = Math.max(0, 49 - countRow.n);
  const statements = [];
  for (let index = 0; index < extraCount; index += 1) {
    const photoId = randomUUID();
    const versionId = randomUUID();
    const assetId = randomUUID();
    statements.push(
      db
        .prepare(
          'INSERT INTO photos(id,workspace_id,project_id,album_id,original_filename) VALUES(?,?,?,?,?)',
        )
        .bind(
          photoId,
          source.workspace_id,
          source.project_id,
          albumId,
          'feedback-browser-' + (index + 1) + '.jpg',
        ),
      db
        .prepare(
          'INSERT INTO photo_versions(' +
            'id,workspace_id,photo_id,version_no,parent_version_id,created_by_actor,' +
            'source_hash_sha256,byte_size,mime,width,height,status' +
            ') VALUES(?,?,?,1,NULL,?,?,?,?,?,?,?)',
        )
        .bind(
          versionId,
          source.workspace_id,
          photoId,
          source.created_by_actor,
          source.source_hash_sha256,
          source.byte_size,
          source.mime,
          source.width,
          source.height,
          source.status,
        ),
      db
        .prepare(
          'INSERT INTO photo_assets(' +
            'id,workspace_id,photo_id,version_id,storage_node_id,asset_kind,' +
            'object_key,byte_size,mime,checksum_sha256,state' +
            ") VALUES(?,?,?,?,?,'original',?,?,?,?, 'private')",
        )
        .bind(
          assetId,
          source.workspace_id,
          photoId,
          versionId,
          source.storage_node_id,
          source.workspace_id +
            '/' +
            source.project_id +
            '/' +
            albumId +
            '/' +
            photoId +
            '/original.jpg',
          source.byte_size,
          source.mime,
          source.source_hash_sha256,
        ),
    );
  }
  if (statements.length > 0) await db.batch(statements);
  return Number(countRow.n) + extraCount;
}

function createFeedbackBrowser({
  browser,
  worker,
  base,
  albumId,
  address,
  cookieName,
  cookieValue,
  cookieSecure,
  dropFirstRatingResponse = false,
  failThirdGalleryPage = false,
}) {
  return (async () => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    await context.addCookies([
      {
        name: cookieName,
        value: cookieValue,
        url: base,
        httpOnly: true,
        sameSite: 'Lax',
        secure: cookieSecure,
      },
    ]);
    const page = await context.newPage();
    const observations = {
      capabilitiesReads: 0,
      accessReads: 0,
      ratingBatches: [],
      staleRatingBatches: 0,
      favoriteBatches: [],
      ratingMutations: [],
      favoriteMutations: [],
      galleryPageSizes: [],
      galleryPhotoIds: [],
      guestId: null,
      droppedRatingResponse: false,
    };
    let galleryFailures = 0;
    let staleRatingBody = null;
    let serveStaleRatingBatch = false;
    let nextRatingResponseGate = null;
    let feedbackCapabilitiesBlocked = false;

    await page.route('**/*', async (route) => {
      const incoming = route.request();
      const url = new URL(incoming.url());
      const method = incoming.method();
      if (
        feedbackCapabilitiesBlocked &&
        url.pathname === '/api/guest/feedback/capabilities' &&
        method === 'GET'
      ) {
        observations.capabilitiesReads += 1;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE' } }),
        });
        return;
      }
      if (
        failThirdGalleryPage &&
        method === 'GET' &&
        url.pathname === '/api/guest/albums/' + albumId + '/photos' &&
        observations.galleryPageSizes.length === 2
      ) {
        if (++galleryFailures === 2) failThirdGalleryPage = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE' } }),
        });
        return;
      }
      const headers = await incoming.allHeaders();
      headers['cf-connecting-ip'] = address;
      const init = { method, headers, redirect: 'manual' };
      if (method !== 'GET' && method !== 'HEAD') {
        init.body = incoming.postDataBuffer() ?? undefined;
      }
      const response = await worker.fetch(new Request(incoming.url(), init));
      // Materialize once before delayed delivery; never share a consumable body
      // between observations, stale-response fixtures and the route response.
      const responseBody = Buffer.from(await response.arrayBuffer());
      const readJsonBody = () => {
        try {
          return JSON.parse(responseBody.toString('utf8'));
        } catch {
          return null;
        }
      };

      if (
        url.pathname === '/api/guest/feedback/capabilities' &&
        method === 'GET'
      ) {
        observations.capabilitiesReads += 1;
      }
      if (
        url.pathname === '/api/guest/albums/' + albumId + '/access' &&
        method === 'GET'
      ) {
        observations.accessReads += 1;
        const access = readJsonBody();
        observations.guestId = access?.access?.guestId ?? null;
      }
      if (
        url.pathname === '/api/guest/albums/' + albumId + '/photos' &&
        method === 'GET' &&
        response.ok
      ) {
        const pageData = readJsonBody();
        if (pageData?.photos) {
          observations.galleryPageSizes.push(pageData.photos.length);
          observations.galleryPhotoIds.push(
            ...pageData.photos.map((photo) => photo.id),
          );
        }
      }
      if (
        url.pathname === '/api/guest/albums/' + albumId + '/ratings' &&
        method === 'GET'
      ) {
        observations.ratingBatches.push(url.searchParams.getAll('photoId'));
        if (staleRatingBody === null && response.ok) {
          staleRatingBody = Buffer.from(responseBody);
        }
        if (serveStaleRatingBatch && staleRatingBody !== null) {
          serveStaleRatingBatch = false;
          observations.staleRatingBatches += 1;
          await route.fulfill({
            status: 200,
            headers: Object.fromEntries(response.headers.entries()),
            body: staleRatingBody,
          });
          return;
        }
      }
      if (
        url.pathname === '/api/guest/albums/' + albumId + '/favorites' &&
        method === 'GET'
      ) {
        observations.favoriteBatches.push(url.searchParams.getAll('photoId'));
      }
      const isRatingMutation =
        method === 'PUT' &&
        url.pathname.startsWith('/api/guest/albums/' + albumId + '/photos/') &&
        url.pathname.endsWith('/rating');
      const isFavoriteMutation =
        method === 'PUT' &&
        url.pathname.startsWith('/api/guest/albums/' + albumId + '/photos/') &&
        url.pathname.endsWith('/favorite');
      if (isRatingMutation) {
        observations.ratingMutations.push({
          pathname: url.pathname,
          body: incoming.postData() ?? '',
          status: response.status,
        });
      }
      if (isFavoriteMutation) {
        observations.favoriteMutations.push({
          pathname: url.pathname,
          body: incoming.postData() ?? '',
          status: response.status,
        });
      }

      if (
        isRatingMutation &&
        dropFirstRatingResponse &&
        !observations.droppedRatingResponse
      ) {
        assert.equal(response.status, 200);
        observations.droppedRatingResponse = true;
        await route.abort('failed');
        return;
      }

      if (isRatingMutation && nextRatingResponseGate) {
        assert.equal(response.status, 200);
        const gate = nextRatingResponseGate;
        nextRatingResponseGate = null;
        gate.signalReady();
        await gate.released;
      }

      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: responseBody,
      });
    });

    return {
      context,
      page,
      observations,
      setFeedbackCapabilitiesBlocked(blocked) {
        feedbackCapabilitiesBlocked = blocked;
      },
      delayNextRatingResponse() {
        let signalReady;
        let release;
        const responseReady = new Promise((resolve) => {
          signalReady = resolve;
        });
        const released = new Promise((resolve) => {
          release = resolve;
        });
        nextRatingResponseGate = { signalReady, released };
        return { responseReady, release };
      },
      serveStaleNextRatingBatch() {
        assert.ok(staleRatingBody, 'Initial rating batch body was captured');
        serveStaleRatingBatch = true;
      },
    };
  })();
}

function assertInitialReads(
  observations,
  { canRate, canFavorite, readsPerLoad },
) {
  // React may commit more than one gallery page together. Access is checked
  // before feedback capabilities; browse-only guests skip the latter entirely.
  // Expiry and background activity read access eagerly. Downloads are now
  // mounted only after opening the download panel, not on album entry.
  const hydrations = observations.accessReads - 2;
  assert.ok(
    hydrations >= (canRate && canFavorite ? 2 : 1) &&
      hydrations <= readsPerLoad,
  );
  assert.equal(
    observations.capabilitiesReads,
    canRate || canFavorite ? hydrations : 0,
  );
  assert.equal(observations.ratingBatches.length, canRate ? readsPerLoad : 0);
  assert.equal(
    observations.favoriteBatches.length,
    canFavorite ? readsPerLoad : 0,
  );
  for (const batch of observations.ratingBatches) {
    assert.ok(batch.length >= 1 && batch.length <= 24);
    assert.equal(new Set(batch).size, batch.length);
  }
  for (const batch of observations.favoriteBatches) {
    assert.ok(batch.length >= 1 && batch.length <= 24);
    assert.equal(new Set(batch).size, batch.length);
  }
  for (const [enabled, batches] of [
    [canRate, observations.ratingBatches],
    [canFavorite, observations.favoriteBatches],
  ]) {
    const ids = batches.flat();
    assert.deepEqual(
      new Set(ids),
      enabled ? new Set(observations.galleryPhotoIds) : new Set(),
      'Every displayed photo is hydrated when permitted',
    );
    assert.equal(
      new Set(ids).size,
      ids.length,
      'Loaded photos are not read again on append',
    );
  }
}

async function assertNoMobileOverflow(page) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    dimensions.scrollWidth <= dimensions.clientWidth,
    'Feedback controls overflow the 375px viewport',
  );
}

async function runRightsScenario({
  browser,
  worker,
  base,
  ownerCookie,
  projectId,
  albumId,
  address,
  canRate,
  canFavorite,
  dropFirstRatingResponse = false,
  photoCount,
  db,
}) {
  const invite = await issueFeedbackInvite({
    worker,
    base,
    ownerCookie,
    projectId,
    albumId,
    canRate,
    canFavorite,
  });
  const guest = await exchangeFeedbackInvite({
    worker,
    base,
    invite,
    address,
  });
  const browserState = await createFeedbackBrowser({
    browser,
    worker,
    base,
    albumId,
    address,
    cookieName: guest.cookieName,
    cookieValue: guest.cookieValue,
    cookieSecure: guest.secure,
    dropFirstRatingResponse,
    failThirdGalleryPage: canRate && canFavorite,
  });

  try {
    await browserState.page.goto(base + '/guest/albums/' + albumId, {
      waitUntil: 'networkidle',
    });
    await expect(browserState.page.locator('.guest-hero-top h1')).toBeVisible();
    // Prototype: the wall shows favorites; inline rating is in list and large views.
    await browserState.page
      .getByRole('button', { name: '圖片清單', exact: true })
      .click();
    const photoList = browserState.page.getByRole('list', {
      name: '相簿照片列表',
    });
    if (canRate && canFavorite) {
      await expect(
        browserState.page.getByRole('button', { name: '繼續讀取其餘照片' }),
      ).toBeVisible();
      await expect(photoList.locator('li')).toHaveCount(48);
      const secondPageCard = photoList.locator('li').nth(24);
      await secondPageCard.hover();
      await expect(
        secondPageCard.getByRole('radio', { name: '4 星' }),
      ).toBeEnabled();
      await expect(
        secondPageCard.getByRole('button', { name: '加入收藏' }),
      ).toBeEnabled();
      await browserState.page
        .getByRole('button', { name: '繼續讀取其餘照片', exact: true })
        .click();
      await browserState.page.waitForLoadState('networkidle');
    }
    await expect(photoList.locator('li')).toHaveCount(photoCount);
    const readsPerLoad = Math.ceil(photoCount / 24);
    // Page DOM commits before its asynchronous feedback hydration. Wait for
    // the full authorized ID coverage rather than the previous page's idle state.
    await expect
      .poll(() => browserState.observations.ratingBatches.flat().length)
      .toBe(canRate ? photoCount : 0);
    await expect
      .poll(() => browserState.observations.favoriteBatches.flat().length)
      .toBe(canFavorite ? photoCount : 0);
    const lastCard = photoList.locator('li').last();
    await lastCard.hover();
    if (canRate)
      await expect(lastCard.getByRole('radio', { name: '4 星' })).toBeEnabled();
    if (canFavorite)
      await expect(
        lastCard.getByRole('button', { name: '加入收藏' }),
      ).toBeEnabled();
    assertInitialReads(browserState.observations, {
      canRate,
      canFavorite,
      readsPerLoad,
    });
    assert.equal(browserState.observations.galleryPageSizes[0], 24);
    await expect(
      browserState.page.getByText(
        '目前未開放挑片。您可以繼續瀏覽照片，並使用畫面提供的其他功能。',
      ),
    ).toHaveCount(0);
    await expect(browserState.page.getByLabel('選片統計與送出列')).toHaveCount(
      0,
    );
    await expect(
      browserState.page.getByRole('checkbox', { name: /選取/ }),
    ).toHaveCount(0);
    await expect(browserState.page.getByText(/選片狀態無法同步/)).toHaveCount(
      0,
    );
    await expect(
      browserState.page.getByText('訪客回饋暫時無法載入。', { exact: true }),
    ).toHaveCount(0);
    await expect(
      browserState.page.getByRole('button', { name: '重新載入回饋功能' }),
    ).toHaveCount(0);
    const firstCard = photoList.locator('li').first();
    await firstCard.hover();

    if (canRate) {
      const ratingGroup = firstCard.getByRole('radiogroup', { name: '評分' });
      await expect(ratingGroup).toBeVisible();
      await expect(
        ratingGroup.getByRole('radio', { name: '1 星' }),
      ).toBeVisible();
    } else {
      await expect(firstCard.getByRole('radiogroup')).toHaveCount(0);
    }
    if (canFavorite) {
      await expect(
        firstCard.getByRole('button', { name: '加入收藏', exact: true }),
      ).toBeVisible();
    } else {
      await expect(firstCard.getByRole('button', { name: /收藏/ })).toHaveCount(
        0,
      );
    }

    if (canRate && canFavorite) {
      const row = await db
        .prepare(
          "SELECT p.id FROM photos p JOIN photo_versions v ON v.photo_id=p.id AND v.workspace_id=p.workspace_id AND v.version_no=1 JOIN photo_assets a ON a.photo_id=p.id AND a.version_id=v.id AND a.workspace_id=p.workspace_id AND a.asset_kind='original' WHERE p.album_id=? ORDER BY p.created_at DESC,p.id DESC LIMIT 1",
        )
        .bind(albumId)
        .first();
      assert.ok(row);
      const beforeEvents = await db
        .prepare(
          "SELECT count(*) AS n FROM audit_events WHERE actor_type='guest' AND actor_id=? AND album_id=? AND photo_id=? AND action='rating.set'",
        )
        .bind(browserState.observations.guestId, albumId, row.id)
        .first();
      const ratingThree = firstCard.getByRole('radio', { name: '3 星' });
      await ratingThree.click();
      await expect(
        firstCard.getByText('儲存結果尚未確認，請重試相同操作。'),
      ).toBeVisible();
      assert.equal(browserState.observations.droppedRatingResponse, true);
      await firstCard.getByRole('button', { name: '重試相同評分操作' }).click();
      await expect(ratingThree).toBeChecked();
      assert.equal(browserState.observations.ratingMutations.length, 2);
      assert.equal(
        browserState.observations.ratingMutations[0].body,
        browserState.observations.ratingMutations[1].body,
      );
      assert.equal(browserState.observations.ratingMutations[0].status, 200);
      assert.equal(browserState.observations.ratingMutations[1].status, 200);
      const firstBody = JSON.parse(
        browserState.observations.ratingMutations[0].body,
      );
      assert.match(
        firstBody.requestId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      const afterEvents = await db
        .prepare(
          "SELECT count(*) AS n FROM audit_events WHERE actor_type='guest' AND actor_id=? AND album_id=? AND photo_id=? AND action='rating.set'",
        )
        .bind(browserState.observations.guestId, albumId, row.id)
        .first();
      assert.equal(afterEvents.n, beforeEvents.n + 1);

      const fourStars = firstCard.getByRole('radio', { name: '4 星' });
      await fourStars.click();
      await expect(fourStars).toBeChecked();

      await firstCard.getByRole('button', { name: /檢視大圖/ }).click();
      const dialog = browserState.page.getByRole('dialog').last();
      const photoUrl = browserState.page.url();
      assert.equal(await currentContentId(browserState.page, 'photo'), row.id);
      await browserState.page.goBack();
      await expect(dialog).toHaveCount(0);
      assert.equal(await currentContentId(browserState.page, 'photo'), null);
      await browserState.page.goForward();
      await expect(browserState.page).toHaveURL(photoUrl);
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: '關閉預覽' }),
      ).toBeFocused();
      const feedbackTool = dialog.getByRole('group', { name: '訪客回饋' });
      await expect(feedbackTool).toBeVisible();
      await expect(
        dialog.getByRole('radiogroup', { name: '評分' }).getByRole('radio', {
          name: '4 星',
        }),
      ).toBeChecked();
      await dialog
        .getByRole('radiogroup', { name: '評分' })
        .getByRole('radio', { name: '5 星' })
        .click();
      await expect(
        dialog
          .getByRole('radiogroup', { name: '評分' })
          .getByRole('radio', { name: '5 星' }),
      ).toBeChecked();
      await expect(
        dialog.getByRole('button', { name: '清除評分' }),
      ).toHaveCount(0);
      await expect(feedbackTool).toHaveAttribute('aria-busy', 'false');
      await dialog
        .getByRole('radiogroup', { name: '評分' })
        .getByRole('radio', { name: '5 星' })
        .click();
      await expect(
        dialog
          .getByRole('radiogroup', { name: '評分' })
          .getByRole('radio', { name: '5 星' }),
      ).not.toBeChecked();
      await expect(feedbackTool).toHaveAttribute('aria-busy', 'false');
      const lightboxFiveStars = feedbackTool.getByRole('radio', {
        name: '5 星',
      });
      await lightboxFiveStars.focus();
      await lightboxFiveStars.press('Space');
      await expect(lightboxFiveStars).toBeChecked();
      await expect(feedbackTool).toHaveAttribute('aria-busy', 'false');
      await lightboxFiveStars.press('Space');
      await expect(lightboxFiveStars).not.toBeChecked();
      await expect(feedbackTool).toHaveAttribute('aria-busy', 'false');
      await expect(dialog.getByRole('button', { name: '加入收藏' })).toHaveText(
        '',
      );
      await dialog.getByRole('button', { name: '加入收藏' }).click();
      await expect(
        dialog.getByRole('button', { name: '移除收藏' }),
      ).toHaveAttribute('aria-pressed', 'true');
      await dialog.getByRole('button', { name: '移除收藏' }).click();
      await expect(
        dialog.getByRole('button', { name: '加入收藏' }),
      ).toHaveAttribute('aria-pressed', 'false');
      await dialog.getByRole('button', { name: '關閉預覽' }).click();
      await expect(browserState.page.getByRole('dialog')).toHaveCount(0);
      await firstCard.hover();
      await firstCard.getByRole('radio', { name: '2 星' }).click();
      await expect(
        firstCard.getByRole('radio', { name: '2 星' }),
      ).toBeChecked();
      await firstCard.getByRole('button', { name: '加入收藏' }).click();
      await expect(
        firstCard.getByRole('button', { name: '移除收藏' }),
      ).toHaveAttribute('aria-pressed', 'true');
    } else if (canRate) {
      await firstCard.getByRole('radio', { name: '4 星' }).click();
      await expect(
        firstCard.getByRole('radio', { name: '4 星' }),
      ).toBeChecked();
      await firstCard.getByRole('radio', { name: '4 星' }).click();
      await expect(
        firstCard.getByRole('radio', { name: '4 星' }),
      ).not.toBeChecked();
    } else if (canFavorite) {
      await firstCard.getByRole('button', { name: '加入收藏' }).click();
      await expect(
        firstCard.getByRole('button', { name: '移除收藏' }),
      ).toHaveAttribute('aria-pressed', 'true');
      await firstCard.getByRole('button', { name: '移除收藏' }).click();
      await expect(
        firstCard.getByRole('button', { name: '加入收藏' }),
      ).toHaveAttribute('aria-pressed', 'false');
    }

    await assertNoMobileOverflow(browserState.page);
    if (canRate && canFavorite) {
      await firstCard.scrollIntoViewIfNeeded();
      await browserState.page.screenshot({
        path: '.local/guest-feedback-mobile.png',
      });
    }
    const countsBeforeReload = {
      rating: browserState.observations.ratingBatches.length,
      favorite: browserState.observations.favoriteBatches.length,
    };
    await browserState.page.reload({ waitUntil: 'networkidle' });
    await expect(browserState.page.locator('.guest-hero-top h1')).toBeVisible();
    await expect(photoList.locator('li')).toHaveCount(photoCount);
    await expect
      .poll(() => browserState.observations.ratingBatches.length)
      .toBe(countsBeforeReload.rating + (canRate ? readsPerLoad : 0));
    await expect
      .poll(() => browserState.observations.favoriteBatches.length)
      .toBe(countsBeforeReload.favorite + (canFavorite ? readsPerLoad : 0));
    const reloadedFirstCard = photoList.locator('li').first();
    await reloadedFirstCard.hover();
    if (canRate) {
      if (canFavorite) {
        await expect(
          reloadedFirstCard.getByRole('radio', { name: '2 星' }),
        ).toBeChecked();
      } else {
        await expect(
          reloadedFirstCard.getByRole('radio', { name: '1 星' }),
        ).not.toBeChecked();
      }
      assert.equal(
        browserState.observations.ratingBatches.length,
        countsBeforeReload.rating + readsPerLoad,
      );
    }
    if (canFavorite) {
      if (canRate) {
        await expect(
          reloadedFirstCard.getByRole('button', { name: '移除收藏' }),
        ).toHaveAttribute('aria-pressed', 'true');
      } else {
        await expect(
          reloadedFirstCard.getByRole('button', { name: '加入收藏' }),
        ).toHaveAttribute('aria-pressed', 'false');
      }
      assert.equal(
        browserState.observations.favoriteBatches.length,
        countsBeforeReload.favorite + readsPerLoad,
      );
    }

    if (canFavorite && !canRate) {
      browserState.setFeedbackCapabilitiesBlocked(true);
      await browserState.page.reload({ waitUntil: 'networkidle' });
      await expect(photoList.locator('li')).toHaveCount(photoCount);
      const retryFeedback = browserState.page.getByRole('button', {
        name: '重新載入回饋功能',
      });
      await expect(retryFeedback).toHaveCount(1);
      await expect(retryFeedback).toBeVisible();
      await expect(
        browserState.page.getByText('訪客回饋暫時無法載入。', { exact: true }),
      ).toHaveCount(0);
      await expect(
        photoList.getByRole('button', { name: '加入收藏' }),
      ).toHaveCount(0);
      browserState.setFeedbackCapabilitiesBlocked(false);
      await retryFeedback.click();
      await expect(retryFeedback).toHaveCount(0);
      const recoveredFavorite = photoList
        .locator('li')
        .first()
        .getByRole('button', {
          name: '加入收藏',
        });
      await expect(recoveredFavorite).toBeEnabled();
      await recoveredFavorite.click();
      await expect(
        photoList
          .locator('li')
          .first()
          .getByRole('button', { name: '移除收藏' }),
      ).toHaveAttribute('aria-pressed', 'true');
    }
    await assertNoMobileOverflow(browserState.page);
  } finally {
    await browserState.context.close();
  }
}

export async function runGuestFeedbackBrowserChecks({
  worker,
  disabledWorker,
  base,
  ownerCookie,
  projectId,
  albumId,
  db,
}) {
  const photoCount = await ensureFeedbackBrowserPhotos(db, albumId);
  const browser = await chromium.launch({ headless: true });
  try {
    await runRightsScenario({
      browser,
      worker,
      base,
      ownerCookie,
      projectId,
      albumId,
      address: '198.51.100.70',
      canRate: false,
      canFavorite: false,
      photoCount,
      db,
    });
    await runRightsScenario({
      browser,
      worker,
      base,
      ownerCookie,
      projectId,
      albumId,
      address: '198.51.100.71',
      canRate: true,
      canFavorite: false,
      photoCount,
      db,
    });
    await runRightsScenario({
      browser,
      worker,
      base,
      ownerCookie,
      projectId,
      albumId,
      address: '198.51.100.72',
      canRate: false,
      canFavorite: true,
      photoCount,
      db,
    });
    await runRightsScenario({
      browser,
      worker,
      base,
      ownerCookie,
      projectId,
      albumId,
      address: '198.51.100.73',
      canRate: true,
      canFavorite: true,
      dropFirstRatingResponse: true,
      photoCount,
      db,
    });

    const disabledInvite = await issueFeedbackInvite({
      worker,
      base,
      ownerCookie,
      projectId,
      albumId,
      canRate: true,
      canFavorite: true,
    });
    const disabledGuest = await exchangeFeedbackInvite({
      worker,
      base,
      invite: disabledInvite,
      address: '198.51.100.74',
    });
    const disabledState = await createFeedbackBrowser({
      browser,
      worker: disabledWorker,
      base,
      albumId,
      address: '198.51.100.74',
      cookieName: disabledGuest.cookieName,
      cookieValue: disabledGuest.cookieValue,
      cookieSecure: disabledGuest.secure,
    });
    try {
      await disabledState.page.goto(base + '/guest/albums/' + albumId, {
        waitUntil: 'networkidle',
      });
      await expect(
        disabledState.page.locator('.guest-hero-top h1'),
      ).toBeVisible();
      await expect(
        disabledState.page
          .getByRole('list', { name: '相簿照片列表' })
          .locator('li'),
      ).toHaveCount(photoCount);
      // 分頁時仍驗證能力，停用時不讀評分或收藏。
      assert.ok(
        disabledState.observations.capabilitiesReads >= 1 &&
          disabledState.observations.capabilitiesReads <=
            Math.ceil(photoCount / 24),
      );
      assert.equal(disabledState.observations.ratingBatches.length, 0);
      assert.equal(disabledState.observations.favoriteBatches.length, 0);
      const firstCard = disabledState.page
        .getByRole('list', { name: '相簿照片列表' })
        .locator('li')
        .first();
      await expect(firstCard.getByRole('radiogroup')).toHaveCount(0);
      await expect(firstCard.getByRole('button', { name: /收藏/ })).toHaveCount(
        0,
      );
      await assertNoMobileOverflow(disabledState.page);
    } finally {
      await disabledState.context.close();
    }
  } finally {
    await browser.close();
  }
}
