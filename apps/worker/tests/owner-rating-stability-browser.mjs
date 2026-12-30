import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

// Focus/mouse sequence from the owner lightbox at desktop width. Load the
// production stylesheet, not a replacement rule or a JS pointer workaround.
const css = await readFile(
  new URL('../../web/target-ui/lightbox-workspace.css', import.meta.url),
  'utf8',
);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const stars = Array.from(
    { length: 5 },
    (_, i) =>
      '<button aria-label="攝影師 ' +
      (i + 1) +
      ' 星"><svg width="22" height="22"></svg></button>',
  ).join('');
  await page.setContent(
    '<div class="kino-photo-detail-overlay"><div class="kino-photo-detail-dialog kino-redesign-lightbox" data-lightbox-panel="closed"><header class="kino-photo-detail-header"><button>關閉</button></header><div class="kino-lightbox-actions"><div class="kino-photographer-toolbar"><fieldset class="kino-photographer-actions"><div class="photographer-stars">' +
      stars +
      '</div></fieldset></div><button class="gallery-photo-pin-button gallery-photo-pin-button-detail"><svg width="22" height="22"></svg><span>取消置頂</span></button></div></div></div>',
  );
  await page.addStyleTag({ content: css });
  await page.getByRole('button', { name: '關閉' }).focus();
  const star = page.getByRole('button', { name: '攝影師 5 星' }),
    pin = page.locator('.gallery-photo-pin-button-detail > span');
  await star.evaluate((e) =>
    e.addEventListener('click', () => e.setAttribute('data-hit', 'yes')),
  );
  const before = await star.boundingBox();
  assert(before);
  assert(await pin.isVisible());
  const x = before.x + before.width / 2,
    y = before.y + before.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert(await star.evaluate((e) => e === document.activeElement));
  assert(await pin.isVisible());
  const after = await star.boundingBox();
  assert(
    after &&
      Math.abs(before.x - after.x) < 1 &&
      Math.abs(before.y - after.y) < 1,
  );
  await page.mouse.up();
  assert.equal(await star.getAttribute('data-hit'), 'yes');
  console.log('PASS desktop rating stable from pointerdown through click');
} finally {
  await browser.close();
}
