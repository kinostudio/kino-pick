import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
});
try {
  const css = await readFile(
    new URL('../../web/target-ui/album-gallery-view.css', import.meta.url),
    'utf8',
  );
  const focusSource = stripTypeScriptTypes(
    await readFile(
      new URL('../../web/target-ui/optional-control-focus.ts', import.meta.url),
      'utf8',
    ),
  ).replaceAll('export function', 'function');
  for (const width of [390, 1440]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    await p.setContent(
      '<details class="owner-gallery-more" open><summary>更多相簿功能</summary><details class="studio-settings owner-advanced-organization"><summary>進階相簿整理</summary></details><button>其他功能</button></details>',
    );
    await p.addStyleTag({ content: css });
    await p.addScriptTag({
      content:
        focusSource +
        "; monitorAdvancedOrganization(document.querySelector('.owner-advanced-organization'));",
    });
    const d = p.locator('.owner-advanced-organization');
    await expect(d).not.toBeVisible();
    for (const html of [
      '<section role="status">確認中</section>',
      '<section>檔名索引</section>',
      '<section>規則</section>',
      '<section role="alert">讀取失敗</section>',
    ]) {
      await d.evaluate((el, h) => el.insertAdjacentHTML('beforeend', h), html);
      await expect(d).toBeVisible();
      await d.locator('summary').click();
      await expect(d.locator('section')).toBeVisible();
      const elsewhere = html.includes('alert');
      if (elsewhere) await p.getByRole('button', { name: '其他功能' }).focus();
      else await d.locator('summary').focus();
      await d.evaluate((el) => {
        el.open = false;
        el.querySelector('section').remove();
      });
      await expect(d).not.toBeVisible();
      await expect(
        elsewhere
          ? p.getByRole('button', { name: '其他功能' })
          : p.locator('.owner-gallery-more > summary'),
      ).toBeFocused();
    }
    await p.close();
    console.log('PASS advanced disclosure', width);
  }
} finally {
  await browser.close();
}
