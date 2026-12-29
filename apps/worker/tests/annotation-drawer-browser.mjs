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
    // The temporary disclosure can disappear after authorization hydrates
    // the composer. Re-resolve the real visible entry on every attempt rather
    // than letting a single click retry an obsolete (but still attached) node.
    const candidates = requireTool ? [tool] : [tool, disclosure];
    await expect
      .poll(
        async () => {
          if ((await drawer.getAttribute('open')) !== null) return true;
          for (const entry of candidates) {
            if (!(await entry.isVisible()) || !(await entry.isEnabled()))
              continue;
            try {
              await entry.click({ timeout: 350 });
            } catch (error) {
              if (!(error instanceof Error) || error.name !== 'TimeoutError')
                throw error;
            }
            if ((await drawer.getAttribute('open')) !== null) return true;
          }
          return false;
        },
        {
          timeout: 15000,
          message: 'An authorized annotation drawer entry opens',
        },
      )
      .toBe(true);
  }
  await expect(drawer).toHaveAttribute('open', '');
}
