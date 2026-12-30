import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { activateDraftAlbumFixture } from './activate-album-fixture.mjs';
import { chromium, expect } from '@playwright/test';

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

async function addOwnerCookie(context, base, ownerCookie) {
  await context.addCookies([
    {
      name: 'kino-owner.session_token',
      value: ownerCookie,
      url: base,
      httpOnly: true,
      sameSite: 'Lax',
      secure: false,
    },
  ]);
}

async function requestInit(incoming) {
  const method = incoming.method();
  const init = {
    method,
    headers: await incoming.allHeaders(),
    redirect: 'manual',
  };
  if (method !== 'GET' && method !== 'HEAD')
    init.body = incoming.postDataBuffer() ?? undefined;
  return init;
}

async function routeWorker(page, worker, onRequest = () => {}) {
  await page.route('**/*', async (route) => {
    const incoming = route.request();
    onRequest(incoming);
    const response = await worker.fetch(
      new Request(incoming.url(), await requestInit(incoming)),
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
}

async function openInviteForm(page, base, projectId) {
  await page.goto(`${base}/dashboard/projects/${projectId}`, {
    waitUntil: 'domcontentloaded',
  });
  const launcher = page.getByTestId('invite-create-launcher');
  await expect(launcher).toBeVisible();
  await launcher.getByRole('button', { name: '建立邀請', exact: true }).click();
  const dialog = page.getByTestId('invite-create-dialog');
  await expect(dialog).toBeVisible();
  const create = dialog.getByRole('button', {
    name: /^(建立分享連結|建立連結)$/,
    exact: true,
  });
  await expect(create).toBeVisible();
  return create;
}

async function openInviteFormFromAlbum(page, base, projectId, albumId) {
  await page.goto(
    base + '/dashboard/projects/' + encodeURIComponent(projectId),
    { waitUntil: 'domcontentloaded' },
  );
  const entry = page.getByTestId('invite-from-album-' + albumId);
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(
    page.getByTestId('invite-preselected-album-' + albumId),
  ).toBeVisible();
  const dialog = page.getByTestId('invite-create-dialog');
  await expect(dialog).toBeVisible();
  const create = dialog.getByRole('button', {
    name: /^(建立分享連結|建立連結)$/,
    exact: true,
  });
  await expect(create).toBeVisible();
  return create;
}

async function createDecoyAlbum({
  active = true,
  worker,
  base,
  ownerCookie,
  projectId,
  db,
}) {
  const origin = new URL(base).origin;
  const response = await worker.fetch(
    new Request(
      new URL(
        '/api/v1/projects/' + encodeURIComponent(projectId) + '/albums',
        base,
      ),
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Cookie: 'kino-owner.session_token=' + ownerCookie,
          Origin: origin,
        },
        body: JSON.stringify({
          name: 'Invite scope decoy ' + randomUUID(),
          requestId: randomUUID(),
        }),
      },
    ),
  );
  assert.equal(response.status, 201, 'synthetic decoy album is created');
  const result = await response.json();
  const decoy = result.album;
  assert.equal(decoy.projectId, projectId);
  if (active) {
    const activation = await activateDraftAlbumFixture(db, decoy.id);
    assert.equal(activation.commandCount, 1);
  }
  return decoy.id;
}

async function verifyDraftShare({
  worker,
  browser,
  base,
  ownerCookie,
  projectId,
  db,
}) {
  const albumId = await createDecoyAlbum({
    worker,
    base,
    ownerCookie,
    projectId,
    db,
    active: false,
  });
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
  });
  await addOwnerCookie(context, base, ownerCookie);
  const page = await context.newPage();
  const commands = [],
    inviteBodies = [];
  try {
    await page.route('**/*', async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      const res = await worker.fetch(
        new Request(req.url(), await requestInit(req)),
      );
      if (req.method() === 'POST' && path.endsWith('/activate')) {
        assert.equal(path, '/api/v1/albums/' + albumId + '/activate');
        assert.ok(
          res.ok,
          'activation status ' +
            res.status +
            ' ' +
            (res.ok ? '' : await res.clone().text()),
        );
        commands.push(req.postData());
        if (commands.length === 1) {
          const data = await res.json();
          data.album.workspaceId = randomUUID();
          return route.fulfill({ status: 200, json: data });
        }
      }
      if (req.method() === 'POST' && path.endsWith('/invites'))
        inviteBodies.push(req.postDataJSON());
      await route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: Buffer.from(await res.arrayBuffer()),
      });
    });
    const button = await openInviteFormFromAlbum(
      page,
      base,
      projectId,
      albumId,
    );
    const dialog = page.getByTestId('invite-create-dialog');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toBeHidden();
    assert.deepEqual([commands.length, inviteBodies.length], [0, 0]);
    assert.equal(
      (
        await db
          .prepare('SELECT state FROM albums WHERE id=?')
          .bind(albumId)
          .first()
      ).state,
      'draft',
    );
    await page.getByTestId('invite-from-album-' + albumId).click();
    await expect(dialog).toBeVisible();
    await expect(button).toBeEnabled();
    await button.click();
    const retry = dialog.getByRole('button', { name: /重試同一/ });
    await expect(retry).toBeEnabled();
    assert.equal(commands.length, 1);
    assert.equal(
      inviteBodies.length,
      0,
      'incorrect workspace receipt cannot issue a grant',
    );
    await retry.click();
    await expect(dialog.getByTestId('invite-secret-result')).toBeVisible();
    assert.deepEqual(
      commands,
      [commands[0], commands[0]],
      'retry must use the exact original activation intent',
    );
    assert.equal(inviteBodies.length, 1);
    assert.deepEqual(inviteBodies[0].albumIds, [albumId]);
    assert.equal(
      (
        await db
          .prepare(
            'SELECT count(*) AS n FROM album_activation_commands WHERE album_id=?',
          )
          .bind(albumId)
          .first()
      ).n,
      1,
    );
  } finally {
    await context.close();
  }
}

async function assertNoBrowserSecretStorage(page, secrets) {
  const leak = await page.evaluate((values) => {
    const stored = [
      ...Object.values(localStorage),
      ...Object.values(sessionStorage),
    ].join('\n');
    const currentUrl = window.location.href;
    return values.some(
      (value) =>
        value &&
        [value, encodeURIComponent(value)].some(
          (candidate) =>
            stored.includes(candidate) || currentUrl.includes(candidate),
        ),
    );
  }, secrets);
  ensure(
    !leak,
    'A one-time invite secret was persisted in browser storage or the current URL.',
  );
}

async function commandCount(db, requestId) {
  const row = await db
    .prepare(
      'SELECT count(*) AS n FROM invite_creation_commands WHERE request_id=?',
    )
    .bind(requestId)
    .first();
  return row.n;
}

export async function runInviteCreateUiChecks({
  worker,
  disabledWorker,
  verifyDraftActivation = false,
  expectFullAdvancedDefaults = false,
  base,
  ownerCookie,
  projectId,
  albumId,
  db,
}) {
  const browser = await chromium.launch({ headless: true });
  const attempts = [];
  const recoveryIds = [];
  let dropInviteResponse = false;
  let failNextInviteRetry = false;
  let capabilities;
  const preExistingGrants = (
    await db
      .prepare(
        'SELECT id,permissions_mask AS mask FROM guest_invites ORDER BY id',
      )
      .all()
  ).results;
  try {
    if (verifyDraftActivation)
      await verifyDraftShare({
        worker,
        browser,
        base,
        ownerCookie,
        projectId,
        db,
      });
    const decoyAlbumId = await createDecoyAlbum({
      worker,
      base,
      ownerCookie,
      projectId,
      db,
    });
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    await addOwnerCookie(context, base, ownerCookie);
    const page = await context.newPage();
    await page.route('**/*', async (route) => {
      const incoming = route.request();
      const url = new URL(incoming.url());
      const method = incoming.method();
      const isCreate =
        method === 'POST' &&
        url.pathname === `/api/v1/projects/${projectId}/invites`;
      const isRecovery =
        method === 'GET' &&
        url.pathname.startsWith('/api/v1/invites/creation/');
      if (isRecovery) recoveryIds.push(url.pathname.split('/').at(-1));

      if (isCreate) {
        const attempt = { body: incoming.postData() ?? '', requestId: '' };
        attempts.push(attempt);
        try {
          attempt.requestId = JSON.parse(attempt.body).requestId;
        } catch {
          throw new Error('The invite form sent an unreadable request body.');
        }
        if (failNextInviteRetry) {
          failNextInviteRetry = false;
          await route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'OWNER_REQUIRED' } }),
          });
          return;
        }
      }
      const response = await worker.fetch(
        new Request(incoming.url(), await requestInit(incoming)),
      );
      if (
        method === 'GET' &&
        url.pathname === '/api/v1/invites/capabilities' &&
        response.ok
      ) {
        capabilities = await response.clone().json();
      }
      if (isCreate) {
        if (dropInviteResponse) {
          dropInviteResponse = false;
          ensure(
            response.status === 200,
            'The synthetic invite response could not be dropped after commit.',
          );
          await route.abort('failed');
          return;
        }
      }
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });

    const create = await openInviteFormFromAlbum(
      page,
      base,
      projectId,
      albumId,
    );
    const inviteDialog = page.getByTestId('invite-create-dialog');
    await expect(inviteDialog).toBeVisible();
    const inviteForm = page.locator('section[aria-label="建立客戶邀請"]');
    await expect(inviteForm).toHaveCount(1);
    await expect(page.getByTestId('invite-album-' + albumId)).toBeChecked();
    await expect(
      page.getByTestId('invite-album-' + decoyAlbumId),
    ).not.toBeChecked();
    const initiallyCheckedAlbumIds = await page
      .locator('input[data-testid^="invite-album-"]:checked')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          node.getAttribute('data-testid')?.replace('invite-album-', ''),
        ),
      );
    ensure(
      initiallyCheckedAlbumIds.length === 1 &&
        initiallyCheckedAlbumIds[0] === albumId,
      'Opening invite creation from an album must preselect only that album.',
    );
    await mkdir('.local', { recursive: true });
    await page.screenshot({
      path: '.local/invite-create-mobile.png',
      fullPage: true,
    });

    if (process.env.KINO_SHARE_PARITY_SHOTS === '1') {
      const prototype = await context.newPage();
      // Only the local checked-in prototype and synthetic owner fixture are captured.
      await prototype.goto(
        new URL('../../../prototypes/album-pages.html#owner', import.meta.url)
          .href,
      );
      await prototype.locator('#act').click();
      const reference = prototype.locator('#sh');
      await expect(reference).toBeVisible();
      for (const [name, width, height] of [
        ['mobile', 375, 812],
        ['desktop', 1280, 900],
      ]) {
        await page.setViewportSize({ width, height });
        await prototype.setViewportSize({ width, height });
        await inviteDialog.screenshot({
          path: `.local/share-${name}-candidate.png`,
          animations: 'disabled',
        });
        await reference.screenshot({
          path: `.local/share-${name}-prototype.png`,
          animations: 'disabled',
        });
      }
      const topPositions = async (dialog, selectors) =>
        dialog.evaluate(
          (node, selectors) =>
            selectors.map((sel) => {
              const el = node.querySelector(sel);
              return (
                el.getBoundingClientRect().top -
                node.getBoundingClientRect().top
              );
            }),
          selectors,
        );
      const actual = await topPositions(inviteDialog, [
        'h3',
        '.share-invite-subtitle',
        'legend',
        '.prototype-share-seg',
        'small',
        '.prototype-share-range input',
        '.share-recipient-label',
        '.prototype-share-password-note',
        '.share-invite-permission-set',
        '.share-invite-submit-row',
      ]);
      const expected = await topPositions(reference, [
        'h2',
        'p',
        'legend',
        '#sc',
        '#sn',
        '#mn',
        'label[for=wh]',
        '#pn',
        'details',
        '.act',
      ]);
      for (let i = 0; i < expected.length; i++)
        assert.ok(
          Math.abs(actual[i] - expected[i]) <= 1,
          'Share modal prototype vertical alignment at control ' + i,
        );
      await prototype.close();
      await page.setViewportSize({ width: 375, height: 812 });
    }

    const advancedPermissions = page.getByTestId('invite-advanced-permissions');
    ensure(
      !(await advancedPermissions.evaluate((node) => node.open)),
      'Advanced invite permissions must be collapsed by default.',
    );
    await expect(page.getByTestId('invite-basic-permissions')).toBeHidden();
    await inviteDialog.getByText('客戶可以做什麼', { exact: true }).click();
    await expect(page.getByTestId('invite-basic-permissions')).toBeVisible();
    await expect(page.getByTestId('invite-permission-can_rate')).toBeHidden();
    ensure(capabilities, 'The invite capabilities must be loaded.');
    const defaultOn = [
      ['can_rate', capabilities.feedbackEnabled],
      ['can_favorite', capabilities.feedbackEnabled],
      ['can_tag', capabilities.tagsEnabled],
      ['can_annotate', capabilities.annotationsEnabled],
      ['can_comment', capabilities.commentsEnabled],
      ['can_view_own_history', capabilities.historyEnabled],
      ['can_compare_versions', capabilities.versionComparisonEnabled],
    ]
      .filter(
        ([permission, available]) =>
          available &&
          (!capabilities.validationScope ||
            (
              capabilities.validationScope.permissionNames ?? [
                'can_view',
                'can_select',
                'can_submit',
              ]
            ).includes(permission)),
      )
      .map(([permission]) => permission);
    if (expectFullAdvancedDefaults) assert.equal(defaultOn.length, 7);
    const permissionState = await page
      .locator('[data-testid^="invite-permission-"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => ({
          name: node
            .getAttribute('data-testid')
            ?.replace('invite-permission-', ''),
          checked: node.checked,
        })),
      );
    assert.deepEqual(
      permissionState.map((permission) => permission.name).sort(),
      [
        'can_download_preview',
        'can_download_original',
        'can_select',
        'can_submit',
        'can_rate',
        'can_favorite',
        'can_tag',
        'can_annotate',
        'can_comment',
        'can_view_own_history',
        'can_compare_versions',
      ].sort(),
      'The invite form must expose every independent optional permission.',
    );
    assert.deepEqual(
      permissionState
        .filter((permission) => permission.checked)
        .map((permission) => permission.name)
        .sort(),
      [...defaultOn].sort(),
      'The invite form must default to all available advanced permissions, never the basic optional permissions.',
    );
    await expect(advancedPermissions.locator('summary')).toContainText(
      `已開啟 ${defaultOn.length} 項`,
    );
    await advancedPermissions.locator('summary').click();
    for (const permission of [
      'can_rate',
      'can_favorite',
      'can_tag',
      'can_annotate',
      'can_comment',
      'can_view_own_history',
      'can_compare_versions',
    ]) {
      await expect(
        page.getByTestId('invite-permission-' + permission),
      ).toBeVisible();
    }
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const checked = await page
        .locator('[data-testid^="invite-permission-"]:checked')
        .evaluateAll((nodes) =>
          nodes.map((node) =>
            node.getAttribute('data-testid')?.replace('invite-permission-', ''),
          ),
        );
      assert.deepEqual(checked.sort(), [...defaultOn].sort());
      await expect(advancedPermissions.locator('summary')).toBeVisible();
    }
    await page.setViewportSize({ width: 375, height: 812 });
    const ratePermission = page.getByTestId('invite-permission-can_rate');
    const permissionTag = ratePermission.locator('..');
    const tagGeometry = await permissionTag.evaluate((node) => {
      const input = node.querySelector('input');
      const chip = node.getBoundingClientRect();
      const control = input.getBoundingClientRect();
      return {
        chipHeight: chip.height,
        controlWidth: control.width,
        chipWidth: chip.width,
        opacity: getComputedStyle(input).opacity,
        background: getComputedStyle(node).backgroundColor,
      };
    });
    ensure(
      tagGeometry.chipHeight >= 44 &&
        tagGeometry.controlWidth >= tagGeometry.chipWidth - 2 &&
        tagGeometry.opacity === '0',
      'The checkbox must visually disappear and its full tag must remain tappable.',
    );
    const initiallyRated = defaultOn.includes('can_rate');
    await permissionTag.click({ position: { x: 8, y: 10 } });
    await expect(ratePermission).toBeChecked({ checked: !initiallyRated });
    ensure(
      (await permissionTag.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      )) !== tagGeometry.background,
      'Selected permissions must change the entire tag appearance.',
    );
    await ratePermission.focus();
    await ratePermission.press('Space');
    await expect(ratePermission).toBeChecked({ checked: initiallyRated });
    await ratePermission.press('Space');
    await expect(ratePermission).toBeChecked({ checked: !initiallyRated });
    if (initiallyRated) await ratePermission.press('Space');
    await expect(ratePermission).toBeChecked();
    await expect(
      page.getByText('下載預覽（尚未可用）', { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId('invite-permission-can_view')).toHaveCount(0);
    const submitPermission = page.getByTestId('invite-permission-can_submit');
    const selectPermission = page.getByTestId('invite-permission-can_select');
    ensure(
      !(await submitPermission.isChecked()) &&
        !(await selectPermission.isChecked()),
      'Selection and submission permissions must default to disabled.',
    );
    // Single album: limits control the pick workflow, and 0/0 must not grant it.
    const minimum = inviteDialog.getByRole('spinbutton', {
      name: '最少送出幾張',
    });
    const maximum = inviteDialog.getByRole('spinbutton', {
      name: '最多送出幾張',
    });
    await expect(minimum).toHaveValue('0');
    await expect(maximum).toHaveValue('0');
    await expect(selectPermission).toBeDisabled();
    await expect(submitPermission).toBeDisabled();
    await minimum.fill('3');
    await maximum.fill('2');
    await expect(create).toBeDisabled();
    await maximum.fill('5');
    await expect(selectPermission).toBeChecked();
    await expect(submitPermission).toBeChecked();
    await expect(create).toBeEnabled();
    // Custom album sets retain the existing independent permission controls.
    await inviteDialog
      .getByRole('button', { name: '自己選', exact: true })
      .click();
    await expect(minimum).toHaveCount(0);
    await expect(selectPermission).not.toBeChecked();
    await submitPermission.check();
    ensure(
      !(await selectPermission.isChecked()),
      'Submitting permission must not implicitly enable selection permission.',
    );
    const previewPermission = page.getByTestId(
      'invite-permission-can_download_preview',
    );
    await previewPermission.locator('..').click({ position: { x: 8, y: 10 } });
    await expect(previewPermission).toBeChecked();
    await expect(
      page.getByTestId('invite-permission-can_download_original'),
    ).not.toBeChecked();
    await expect(page.getByTestId(`invite-album-${albumId}`)).toBeChecked();
    await expect(create).toBeEnabled();
    await expect(
      page.getByTestId('invite-mode-generated_password'),
    ).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('invite-mode-link_only').click();
    await create.click();
    await expect(page.getByTestId('invite-secret-result')).toBeVisible();
    const linkOnlyBody = JSON.parse(attempts.at(-1).body);
    assert.deepEqual(
      linkOnlyBody.albumIds,
      [albumId],
      'the real invite POST must contain only the entry album',
    );
    ensure(
      linkOnlyBody.accessMode === 'link_only',
      'The default access mode must be link only.',
    );
    ensure(
      linkOnlyBody.permissions.can_view &&
        linkOnlyBody.permissions.can_submit &&
        !linkOnlyBody.permissions.can_select &&
        linkOnlyBody.permissions.can_download_preview &&
        linkOnlyBody.permissions.can_rate &&
        linkOnlyBody.permissions.can_favorite ===
          defaultOn.includes('can_favorite') &&
        linkOnlyBody.permissions.can_tag === defaultOn.includes('can_tag') &&
        linkOnlyBody.permissions.can_annotate ===
          defaultOn.includes('can_annotate') &&
        linkOnlyBody.permissions.can_comment ===
          defaultOn.includes('can_comment') &&
        linkOnlyBody.permissions.can_view_own_history ===
          defaultOn.includes('can_view_own_history') &&
        linkOnlyBody.permissions.can_compare_versions ===
          defaultOn.includes('can_compare_versions'),
      'Independent basic and advanced permission choices were not preserved in the request.',
    );
    const linkOnlyId = attempts.at(-1).requestId;
    ensure(
      (await commandCount(db, linkOnlyId)) === 1,
      'The link-only invite must commit once.',
    );
    const linkOnlyRow = await db
      .prepare(
        `SELECT i.permissions_mask AS permissionsMask,i.access_mode AS accessMode,i.max_uses AS maxUses
         FROM guest_invites i JOIN invite_creation_commands c ON c.invite_id=i.id
         WHERE c.request_id=?`,
      )
      .bind(linkOnlyId)
      .first();
    const defaultMask =
      (defaultOn.includes('can_favorite') ? 32 : 0) +
      (defaultOn.includes('can_tag') ? 64 : 0) +
      (defaultOn.includes('can_annotate') ? 128 : 0) +
      (defaultOn.includes('can_comment') ? 256 : 0) +
      (defaultOn.includes('can_view_own_history') ? 1024 : 0) +
      (defaultOn.includes('can_compare_versions') ? 2048 : 0);
    ensure(
      linkOnlyRow?.permissionsMask === 531 + defaultMask &&
        linkOnlyRow.accessMode === 'link_only' &&
        linkOnlyRow.maxUses === null,
      'The link-only invite did not preserve independent permissions and unlimited uses.',
    );
    const shareHref = await page
      .getByTestId('invite-share-link-0')
      .getAttribute('href');
    ensure(!!shareHref, 'The winning invocation must show one share URL.');
    const shareUrl = new URL(shareHref);
    const { id: linkId } = await db
      .prepare(
        "SELECT id FROM content_link_ids WHERE kind='album' AND resource_id=?",
      )
      .bind(albumId)
      .first();
    const expectedPath = '/s/' + linkId.toString(36).padStart(6, '0');
    ensure(
      shareUrl.origin === new URL(base).origin &&
        shareUrl.pathname === expectedPath &&
        shareUrl.search === '' &&
        /^#[A-Za-z0-9_-]{43}$/.test(shareUrl.hash),
      'The share token must be placed only in the URL fragment.',
    );
    const linkToken = shareUrl.hash.slice(1);
    const linkBearer = Buffer.from(linkToken, 'base64url').toString('hex');
    assert.equal(
      Buffer.from(linkBearer, 'hex').toString('base64url'),
      linkToken,
    );
    const tokenHash = (bearer) =>
      createHash('sha256')
        .update('kino-pic:guest-invite-token:v1:' + bearer)
        .digest('hex');
    const checkToken = async (id, bearer) => {
      assert.match(bearer, /^[a-f0-9]{64}$/);
      const invite = await db
        .prepare(
          'SELECT i.token_hash AS hash FROM guest_invites i JOIN invite_creation_commands c ON c.invite_id=i.id WHERE c.request_id=?',
        )
        .bind(id)
        .first();
      assert.equal(tokenHash(bearer), invite.hash);
    };
    await checkToken(linkOnlyId, linkBearer);
    ensure(
      (await page.getByTestId('invite-generated-password').count()) === 0,
      'Link-only mode must not display a generated password.',
    );
    await assertNoBrowserSecretStorage(page, [linkToken, linkBearer]);
    ensure(
      (await page.evaluate(
        (tokens) =>
          tokens.some((token) => document.body.innerText.includes(token)),
        [linkToken, linkBearer],
      )) === false,
      'The token must not be printed as page text.',
    );
    await page.getByRole('button', { name: '再建立一筆邀請' }).click();
    ensure(
      !(await advancedPermissions.evaluate((node) => node.open)) &&
        (await page.getByTestId('invite-permission-can_rate').isChecked()) ===
          defaultOn.includes('can_rate'),
      'A new invite must reset advanced permissions and collapse their section.',
    );
    const resetChecked = await page
      .locator('[data-testid^="invite-permission-"]:checked')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          node.getAttribute('data-testid')?.replace('invite-permission-', ''),
        ),
      );
    assert.deepEqual(resetChecked.sort(), [...defaultOn].sort());
    await page.getByTestId(`invite-album-${albumId}`).check();
    await page.getByTestId('invite-mode-generated_password').click();
    await create.click();
    await expect(page.getByTestId('invite-secret-result')).toBeVisible();
    const generatedBody = JSON.parse(attempts.at(-1).body);
    assert.deepEqual(
      generatedBody.albumIds,
      [albumId],
      'the generated-password POST must retain only the entry album',
    );
    ensure(
      generatedBody.accessMode === 'generated_password' &&
        !Object.hasOwn(generatedBody, 'password'),
      'Generated-password mode must not submit a caller password.',
    );
    const generatedRequestId = attempts.at(-1).requestId;
    assert.deepEqual(
      Object.keys(generatedBody.permissions)
        .filter((name) => generatedBody.permissions[name])
        .sort(),
      ['can_view', ...defaultOn].sort(),
      'Fresh invitation must retain all available advanced defaults and no basic optional grants.',
    );
    ensure(
      (await commandCount(db, generatedRequestId)) === 1,
      'The generated-password invite must commit once.',
    );
    const generatedPassword = await page
      .getByTestId('invite-generated-password')
      .innerText();
    ensure(
      /^[0-9]{5}$/.test(generatedPassword),
      'Generated-password mode must display its one-time generated password.',
    );
    const generatedLink = page.getByTestId('invite-share-link-0');
    const generatedShareHref = await generatedLink.getAttribute('href');
    ensure(
      !!generatedShareHref,
      'Generated-password mode must show a share URL.',
    );
    const generatedUrl = new URL(generatedShareHref);
    assert.equal(generatedUrl.pathname, expectedPath);
    assert.equal(generatedUrl.search, '');
    assert.equal(
      new URLSearchParams(generatedUrl.hash.slice(1)).get('password'),
      generatedPassword,
      'A new password-protected share should include its password by default.',
    );
    const generatedToken = generatedUrl.hash.slice(1).split('&', 1)[0];
    assert.match(generatedToken, /^[A-Za-z0-9_-]{43}$/);
    const generatedBearer = Buffer.from(generatedToken, 'base64url').toString(
      'hex',
    );
    assert.equal(
      Buffer.from(generatedBearer, 'hex').toString('base64url'),
      generatedToken,
    );
    await checkToken(generatedRequestId, generatedBearer);
    const passwordLinkToggle = page.getByRole('checkbox', {
      name: '密碼加入連結',
    });
    await expect(passwordLinkToggle).toBeChecked();
    const copyLink = page.getByRole('button', {
      name: '複製分享連結',
      exact: true,
    });
    const qr = page.getByRole('img', { name: /分享 QR Code/ });
    await expect(copyLink).toBeVisible();
    await expect(qr).toBeVisible();
    ensure(
      await qr.evaluate((node) => !node.closest('details, button')),
      'The QR code must be directly visible, not an expandable button.',
    );
    const qrWithPassword = await qr.innerHTML();
    for (const [layout, viewport] of [
      ['mobile', { width: 375, height: 812 }],
      ['desktop', { width: 1440, height: 900 }],
    ]) {
      await page.setViewportSize(viewport);
      await inviteDialog.evaluate((node) => (node.scrollTop = 0));
      const successGeometry = await page
        .getByTestId('invite-secret-result')
        .evaluate((node) => {
          const bounds = (selector) =>
            node.querySelector(selector).getBoundingClientRect();
          const dialog = node.closest('dialog');
          const qrBounds = bounds('.share-invite-qr svg');
          const resultBounds = node.getBoundingClientRect();
          return {
            dialogWidth: dialog.getBoundingClientRect().width,
            album: bounds('.share-invite-result-album-name').top,
            link: bounds('.share-invite-link-box').top,
            linkHeight: bounds('.share-invite-link-box').height,
            copyWidth: bounds('.share-invite-copy-icon > button').width,
            copyHeight: bounds('.share-invite-copy-icon > button').height,
            qrTop: qrBounds.top,
            qrBottom: qrBounds.bottom,
            qrWidth: qrBounds.width,
            qrCenterOffset: Math.abs(
              qrBounds.left +
                qrBounds.width / 2 -
                (resultBounds.left + resultBounds.width / 2),
            ),
            tagTop: bounds('.share-invite-password-options label').top,
            tagBottom: bounds('.share-invite-password-options label').bottom,
            passwordTop: bounds('.share-invite-login-password').top,
            noOverflow: dialog.scrollWidth <= dialog.clientWidth,
          };
        });
      ensure(
        successGeometry.album < successGeometry.link &&
          successGeometry.link < successGeometry.qrTop &&
          successGeometry.qrBottom < successGeometry.tagTop &&
          successGeometry.tagBottom < successGeometry.passwordTop &&
          successGeometry.linkHeight >= 44 &&
          successGeometry.copyWidth >= 44 &&
          successGeometry.copyHeight >= 44 &&
          successGeometry.qrWidth >= 100 &&
          successGeometry.qrWidth <= 144 &&
          successGeometry.qrCenterOffset <= 1 &&
          successGeometry.noOverflow,
        `The ${layout} success layout must follow the approved order and sizes: ${JSON.stringify(successGeometry)}`,
      );
      if (process.env.KINO_INVITE_LAYOUT_PROOF === '1') {
        await inviteDialog.screenshot({
          path: `.local/invite-success-${layout}.png`,
          animations: 'disabled',
        });
        console.log('Invite success layout', layout, successGeometry);
      }
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await passwordLinkToggle.uncheck();
    const tokenOnly = await generatedLink.getAttribute('href');
    assert.equal(
      new URL(tokenOnly).hash,
      `#${generatedToken}`,
      'Turning the tag off must restore the token-only link.',
    );
    ensure(
      (await qr.innerHTML()) !== qrWithPassword,
      'The directly visible QR code must update with the password tag.',
    );
    await passwordLinkToggle.check();
    assert.equal(await generatedLink.getAttribute('href'), generatedShareHref);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.syntheticClipboardText = text;
          },
        },
      });
    });
    await copyLink.click();
    await expect(page.getByText('已複製', { exact: true })).toBeVisible();
    assert.equal(
      await page.evaluate(() => window.syntheticClipboardText),
      generatedShareHref,
      'The copy icon must use the same password-included URL as the link and QR.',
    );
    await page
      .getByRole('button', { name: '複製系統密碼', exact: true })
      .click();
    assert.equal(
      await page.evaluate(() => window.syntheticClipboardText),
      generatedPassword,
    );
    await page.evaluate(() => {
      delete window.syntheticClipboardText;
      delete navigator.clipboard;
    });
    await assertNoBrowserSecretStorage(page, [
      generatedToken,
      generatedBearer,
      generatedPassword,
    ]);
    const generatedLeaks = await page.evaluate(
      ({ tokens, password }) => ({
        tokenInText: tokens.some((token) =>
          document.body.innerText.includes(token),
        ),
        tokenInUrl: tokens.some((token) =>
          window.location.href.includes(token),
        ),
        passwordInStorage: [
          ...Object.values(localStorage),
          ...Object.values(sessionStorage),
        ].some((value) => value.includes(password)),
      }),
      {
        tokens: [generatedToken, generatedBearer],
        password: generatedPassword,
      },
    );
    ensure(
      !generatedLeaks.tokenInText &&
        !generatedLeaks.tokenInUrl &&
        !generatedLeaks.passwordInStorage,
      'A generated secret leaked into page text, the current URL, or browser storage.',
    );

    await page.getByRole('button', { name: '再建立一筆邀請' }).click();
    const closeDialogForPendingEntry = inviteDialog.getByRole('button', {
      name: '取消',
      exact: true,
    });
    await expect(closeDialogForPendingEntry).toBeEnabled();
    await closeDialogForPendingEntry.click();
    await expect(inviteDialog).not.toBeVisible();
    const targetEntryForPending = page.getByTestId(
      'invite-from-album-' + albumId,
    );
    await expect(targetEntryForPending).toBeEnabled();
    await targetEntryForPending.click();
    await expect(inviteDialog).toBeVisible();
    const currentPreselectedSummary = page.getByTestId(
      'invite-preselected-album-' + albumId,
    );
    await expect(currentPreselectedSummary).toBeVisible();
    await expect(inviteForm).toHaveCount(1);
    const originalPreselectedSummary =
      await currentPreselectedSummary.elementHandle();
    const currentInviteForm = inviteDialog.getByTestId('invite-create');
    await expect(currentInviteForm).toHaveCount(1);
    const originalInviteForm = await currentInviteForm.elementHandle();
    const pendingCreate = currentInviteForm.getByRole('button', {
      name: /^(建立分享連結|建立連結)$/,
      exact: true,
    });
    assert.ok(originalPreselectedSummary);
    assert.ok(originalInviteForm);
    await expect(page.getByTestId('invite-album-' + albumId)).toBeChecked();
    await expect(
      page.getByTestId('invite-album-' + decoyAlbumId),
    ).not.toBeChecked();
    await page.getByTestId('invite-mode-custom_password').click();
    const customPassword = '  exact custom-📷 secret  ';
    await page.getByTestId('invite-custom-password').fill(customPassword);
    dropInviteResponse = true;
    await pendingCreate.click();
    await expect(page.getByTestId('invite-uncertain-status')).toBeVisible();
    ensure(
      (await page.getByTestId('invite-secret-result').count()) === 0,
      'The UI must not show secrets before the creation result is confirmed.',
    );
    const pendingPasswordTextLeak = await page.evaluate(
      (password) => document.body.innerText.includes(password),
      customPassword,
    );
    ensure(
      !pendingPasswordTextLeak,
      'The one-time password must not appear as page text while the outcome is unknown.',
    );
    await assertNoBrowserSecretStorage(page, [customPassword]);
    const decoyEntry = page.getByTestId('invite-from-album-' + decoyAlbumId);
    await expect(decoyEntry).toBeEnabled();
    const closeInviteDialog = inviteDialog.getByRole('button', {
      name: '取消',
      exact: true,
    });
    await expect(closeInviteDialog).toBeEnabled();
    const attemptsBeforeEntrySwitch = attempts.length;
    const requestIdBeforeEntrySwitch = attempts.at(-1).requestId;
    await closeInviteDialog.click();
    await expect(inviteDialog).not.toBeVisible();
    await decoyEntry.click();
    await expect(inviteDialog).toBeVisible();
    ensure(
      attempts.length === attemptsBeforeEntrySwitch &&
        attempts.at(-1).requestId === requestIdBeforeEntrySwitch,
      'Switching album entries must not submit another invite or replace its pending request ID.',
    );
    ensure(
      await originalInviteForm.evaluate((node) => node.isConnected),
      'Switching album entries must not unmount the pending invite form.',
    );
    ensure(
      await originalPreselectedSummary.evaluate((node) => node.isConnected),
      'Switching album entries must keep the original preselection mounted.',
    );
    await expect(inviteForm).toHaveCount(1);
    await expect(currentInviteForm).toHaveCount(1);
    await expect(
      currentInviteForm.getByRole('heading', { name: '分享相簿', exact: true }),
    ).toBeVisible();
    await expect(
      currentInviteForm.getByTestId('invite-uncertain-status'),
    ).toBeVisible();
    await expect(
      currentInviteForm.getByTestId('invite-preselected-album-' + albumId),
    ).toBeVisible();
    await expect(
      currentInviteForm.getByTestId('invite-album-' + albumId),
    ).toBeChecked();
    await expect(
      currentInviteForm.getByTestId('invite-album-' + decoyAlbumId),
    ).not.toBeChecked();
    const passwordAfterEntrySwitch = await page.evaluate(
      (password) => document.body.innerText.includes(password),
      customPassword,
    );
    ensure(
      !passwordAfterEntrySwitch,
      'Switching the album entry must not expose a pending one-time password.',
    );
    await assertNoBrowserSecretStorage(page, [customPassword]);
    const customFirstAttempt = attempts.at(-1);
    ensure(
      customFirstAttempt.requestId === requestIdBeforeEntrySwitch,
      'Reopening the invite modal must retain the pending request ID.',
    );
    const customPayload = JSON.parse(customFirstAttempt.body);
    assert.deepEqual(customPayload.pickRange, { minimum: 0, maximum: 0 });
    assert.deepEqual(
      Object.keys(customPayload.permissions)
        .filter((name) => customPayload.permissions[name])
        .sort(),
      ['can_view', ...defaultOn].sort(),
    );
    assert.deepEqual(
      customPayload.albumIds,
      [albumId],
      'the pending invite intent must retain only its original target album',
    );
    ensure(
      customPayload.accessMode === 'custom_password' &&
        customPayload.password === customPassword,
      'Custom-password bytes must be preserved exactly in the submitted intent.',
    );
    ensure(
      attempts.filter(
        (attempt) => attempt.requestId === customFirstAttempt.requestId,
      ).length === 1,
      'Changing the album entry must not submit or replace the pending invite.',
    );
    failNextInviteRetry = true;
    await page.getByRole('button', { name: '重試同一邀請' }).click();
    await expect(
      page.getByText(
        '這次重試未通過，但先前結果仍未確認。原操作已保留；請查詢建立結果或重試同一邀請。',
      ),
    ).toBeVisible();
    await expect(pendingCreate).toBeDisabled();
    const retryPasswordTextLeak = await page.evaluate(
      (password) => document.body.innerText.includes(password),
      customPassword,
    );
    ensure(
      !retryPasswordTextLeak,
      'The one-time password must remain hidden after an unsuccessful retry.',
    );
    await assertNoBrowserSecretStorage(page, [customPassword]);
    ensure(
      (await page.getByRole('button', { name: '再建立一筆邀請' }).count()) ===
        0,
      'A failed retry after an unknown outcome must not offer a new invite intent.',
    );
    const customRetryAttempts = attempts.filter(
      (attempt) => attempt.requestId === customFirstAttempt.requestId,
    );
    ensure(
      customRetryAttempts.length === 2 &&
        customRetryAttempts[0].body === customRetryAttempts[1].body,
      'A retry after an unknown outcome must retain the original request ID and body.',
    );
    ensure(
      (await commandCount(db, customFirstAttempt.requestId)) === 1,
      'A synthetic authorization failure must not create a second invite command.',
    );
    await page.getByRole('button', { name: '查詢建立結果' }).click();
    await expect(page.getByTestId('invite-metadata-result')).toBeVisible();
    ensure(
      recoveryIds.includes(customFirstAttempt.requestId),
      'Metadata recovery must use the original request ID after a retry authorization error.',
    );
    ensure(
      (await commandCount(db, customFirstAttempt.requestId)) === 1,
      'Retry after a committed lost response must not create a duplicate invite.',
    );
    ensure(
      (await page.getByTestId('invite-share-link-0').count()) === 0 &&
        (await page.getByTestId('invite-generated-password').count()) === 0,
      'Metadata-only replay must not return or display one-time secrets.',
    );
    const customFieldValue = await page
      .getByTestId('invite-custom-password')
      .inputValue();
    ensure(
      customFieldValue === '',
      'The custom password field must clear after resolution.',
    );
    const customVisible = await page.evaluate(
      (password) => document.body.innerText.includes(password),
      customPassword,
    );
    ensure(
      !customVisible,
      'The custom password must never be echoed in the UI.',
    );
    await assertNoBrowserSecretStorage(page, [customPassword]);

    await page.getByRole('button', { name: '再建立一筆邀請' }).click();
    await page.getByTestId(`invite-album-${albumId}`).check();
    await page.getByTestId('invite-mode-generated_password').click();
    if (defaultOn.includes('can_rate')) {
      const allPermissions = page.locator(
        'details.share-invite-permission-set',
      );
      if (!(await allPermissions.evaluate((node) => node.open)))
        await allPermissions.locator(':scope > summary').click();
      if (!(await advancedPermissions.evaluate((node) => node.open)))
        await advancedPermissions.locator(':scope > summary').click();
      await expect(ratePermission).toBeChecked();
      await ratePermission.locator('..').click({ position: { x: 8, y: 10 } });
      await expect(ratePermission).not.toBeChecked();
    }
    dropInviteResponse = true;
    await create.click();
    await expect(page.getByTestId('invite-uncertain-status')).toBeVisible();
    const recoveryAttempt = attempts.at(-1);
    const recoveryPayload = JSON.parse(recoveryAttempt.body);
    assert.equal(
      recoveryPayload.pickRange,
      undefined,
      'Project-scoped creation must not invent a single-album pick range.',
    );
    assert.deepEqual(
      Object.keys(recoveryPayload.permissions)
        .filter((name) => recoveryPayload.permissions[name])
        .sort(),
      ['can_view', ...defaultOn.filter((name) => name !== 'can_rate')].sort(),
      'An explicit OFF choice must override the rating default without changing other grants.',
    );
    await page.getByRole('button', { name: '查詢建立結果' }).click();
    await expect(page.getByTestId('invite-metadata-result')).toBeVisible();
    ensure(
      recoveryIds.includes(recoveryAttempt.requestId),
      'Recovery must query metadata using the original request ID.',
    );
    ensure(
      (await commandCount(db, recoveryAttempt.requestId)) === 1,
      'Recovery after a committed lost response must not create a duplicate invite.',
    );
    const recoveredGrant = await db
      .prepare(
        `SELECT i.permissions_mask AS permissionsMask
         FROM guest_invites i JOIN invite_creation_commands c ON c.invite_id=i.id
         WHERE c.request_id=?`,
      )
      .bind(recoveryAttempt.requestId)
      .first();
    assert.equal(
      recoveredGrant?.permissionsMask,
      1 + defaultMask,
      'The committed invitation must preserve rating OFF and the other available advanced default grants.',
    );
    ensure(
      (await page.getByTestId('invite-share-link-0').count()) === 0 &&
        (await page.getByTestId('invite-generated-password').count()) === 0,
      'Recovery must remain metadata-only after a lost one-time response.',
    );

    const mobileWidth = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    ensure(mobileWidth, 'Invite creation UI overflows horizontally at 375px.');

    const beforeDisabled = await db
      .prepare('SELECT count(*) AS n FROM invite_creation_commands')
      .first();
    const disabledContext = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    await addOwnerCookie(disabledContext, base, ownerCookie);
    const disabledPage = await disabledContext.newPage();
    let disabledCreateAttempts = 0;
    await routeWorker(disabledPage, disabledWorker, (incoming) => {
      const url = new URL(incoming.url());
      if (
        incoming.method() === 'POST' &&
        url.pathname === `/api/v1/projects/${projectId}/invites`
      )
        disabledCreateAttempts += 1;
    });
    const disabledCreate = await openInviteForm(disabledPage, base, projectId);
    await expect(disabledCreate).toBeDisabled();
    await expect(
      disabledPage.getByText(/尚未開放建立新邀請|訪客登入尚未啟用/),
    ).toBeVisible();
    ensure(
      disabledCreateAttempts === 0,
      'Disabled capability must not submit an invite.',
    );
    const afterDisabled = await db
      .prepare('SELECT count(*) AS n FROM invite_creation_commands')
      .first();
    assert.equal(afterDisabled.n, beforeDisabled.n);
    const currentGrants = new Map(
      (
        await db
          .prepare('SELECT id,permissions_mask AS mask FROM guest_invites')
          .all()
      ).results.map(({ id, mask }) => [id, mask]),
    );
    for (const { id, mask } of preExistingGrants)
      assert.equal(
        currentGrants.get(id),
        mask,
        'Existing invitation grant changed.',
      );
    await disabledContext.close();
    await context.close();
  } finally {
    await browser.close();
  }
}
