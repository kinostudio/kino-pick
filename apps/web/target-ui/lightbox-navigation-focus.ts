// The browser blurs a focused native button when a photo-specific request
// temporarily disables it. Restore only that lost focus, not a later user choice.
export function preserveLightboxNavigationFocus(dialog: HTMLElement) {
  const document = dialog.ownerDocument;
  let lost: HTMLButtonElement | null = null;
  const clear = () => {
    lost = null;
  };
  const onFocusOut = (event: FocusEvent) => {
    const button = event.target;
    if (
      button instanceof HTMLButtonElement &&
      button.matches('.kino-photo-detail-step:disabled') &&
      event.relatedTarget === null
    ) {
      lost = button;
    }
  };
  const observer = new MutationObserver(() => {
    if (!lost || lost.disabled) return;
    const button = lost;
    clear();
    if (button.isConnected && document.activeElement === document.body) {
      button.focus({ preventScroll: true });
    }
  });
  observer.observe(dialog, {
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled'],
  });
  dialog.addEventListener('focusout', onFocusOut);
  document.addEventListener('focusin', clear);
  document.addEventListener('pointerdown', clear, true);
  document.addEventListener('keydown', clear, true);
  return () => {
    observer.disconnect();
    dialog.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('focusin', clear);
    document.removeEventListener('pointerdown', clear, true);
    document.removeEventListener('keydown', clear, true);
  };
}
