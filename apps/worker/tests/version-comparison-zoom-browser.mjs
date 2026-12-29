import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

// Run through the visible lightbox for both roles, not a detached component.
export async function assertComparisonZoom(page, prefix) {
  const canvas = page.getByTestId(prefix + '-canvas');
  const controls = page
    .getByRole('dialog')
    .getByRole('group', { name: '照片縮放' });
  const reset = controls.getByRole('button', { name: '重設照片縮放' });
  const plus = controls.getByRole('button', { name: '放大照片' });
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0);
  // Avoid the divider, navigation arrows, floating toolbar and version badges.
  const point = { x: box.width * 0.25, y: box.height * 0.4 };
  await canvas.click({ position: point });
  await expect(reset).toHaveText('300%');
  for (const step of [350, 400, 450, 500]) {
    await plus.click();
    await expect(reset).toHaveText(step + '%');
  }
  await expect(plus).toBeDisabled();
  await page.mouse.move(box.x + point.x, box.y + point.y);
  await page.mouse.down();
  await page.mouse.move(box.x + point.x + 20, box.y + point.y, { steps: 5 });
  await page.mouse.up();
  await expect(reset).toHaveText('500%');
  await expect(canvas.locator('img').first()).toHaveAttribute(
    'style',
    /translate\((?!0%, 0%)/,
  );
  await canvas.click({ position: point });
  await expect(reset).toHaveText('100%');
}
