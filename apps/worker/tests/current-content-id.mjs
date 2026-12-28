import assert from 'node:assert/strict';

/** Read a browser navigation identity. Short paths must match the resolved ID state. */
export async function currentContentId(page, kind) {
  const { pathname, search, state } = await page.evaluate(() => ({
    pathname: location.pathname,
    search: location.search,
    state: history.state,
  }));
  const short = /^\/(a|p|s(?:\/p)?)\/([0-9a-z]{6,11})(?:\/.*)?$/.exec(pathname);
  const key = kind + 'Id';
  if (!short) return new URLSearchParams(search).get(key);
  assert.equal(search, '', 'Canonical short links carry no legacy query');
  assert.equal(state?.kinoLinkPath, pathname);
  const link = state.kinoContentLink;
  const photoPath = short[1] === 'p' || short[1] === 's/p';
  const numericId = photoPath ? link.photoLinkId : link.albumLinkId;
  assert.ok(Number.isSafeInteger(numericId) && numericId > 0);
  assert.equal(numericId.toString(36).padStart(6, '0'), short[2]);
  assert.match(link.albumId, /^[0-9a-f-]{36}$/i);
  if (photoPath) assert.match(link.photoId, /^[0-9a-f-]{36}$/i);
  else assert.equal(link.photoId, null);
  return link[key];
}
