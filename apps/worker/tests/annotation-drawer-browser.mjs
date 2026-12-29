import { expect } from '@playwright/test';

// The prototype opens annotation tools from the real point button next to the
// comment composer. An accessible disclosure remains for read-only, loading,
// or journal-blocked states, where the authoring toolbar cannot be used.
export async function openAnnotationDrawer(
  dialog,
  { requireTool = false } = {},
) {
  const drawer = dialog.locator('.kino-feedback-drawing');
  await expect(drawer).toHaveCount(1);
  if ((await drawer.getAttribute('open')) === null) {
    const tool = dialog.locator(
      '.kino-ink-dock .kino-ink-segment button[aria-label="點標記"]:enabled:visible',
    );
    const disclosure = drawer.locator('summary').filter({ visible: true });
    if (requireTool) {
      await expect(tool).toBeVisible();
      await tool.click();
    } else {
      await tool.or(disclosure).first().click();
    }
  }
  await expect(drawer).toHaveAttribute('open', '');
}
