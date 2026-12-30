// Restore only focus lost with an optional control. Never override another
// active widget, modal, or background tab.
export function restoreHiddenControlFocus(
  previous: HTMLElement | null,
  fallback: HTMLElement | null,
) {
  if (
    !previous ||
    !fallback ||
    !document.hasFocus() ||
    !fallback.checkVisibility() ||
    (previous.isConnected && previous.checkVisibility()) ||
    (document.activeElement !== document.body &&
      document.activeElement !== previous) ||
    Array.from(
      document.querySelectorAll<HTMLElement>(
        'dialog[open], [aria-modal="true"]',
      ),
    ).some((dialog) => dialog.checkVisibility() && !dialog.contains(fallback))
  )
    return;
  fallback.focus({ preventScroll: true });
}

// The two optional matching panels render null independently. They can finish
// after focus has already reached the disclosure summary.
export function monitorAdvancedOrganization(
  element: HTMLDetailsElement | null,
) {
  if (!element) return;
  let previous: HTMLElement | null = null;
  const track = (e: FocusEvent) => {
    if (e.target instanceof HTMLElement) previous = e.target;
  };
  const observer = new MutationObserver(() => {
    if (!element.matches(':not(:has(> :not(summary)))')) return;
    const more = element.closest<HTMLDetailsElement>(
      'details.owner-gallery-more',
    );
    if (more?.open)
      restoreHiddenControlFocus(
        previous,
        more.querySelector(':scope > summary'),
      );
    previous = null;
  });
  element.addEventListener('focusin', track);
  observer.observe(element, { childList: true });
  return () => {
    observer.disconnect();
    element.removeEventListener('focusin', track);
  };
}
