/** Keep keyboard focus inside the active photo dialog, including while a
 * previously focused control disappears during a photo or panel change. */
export function containLightboxTab(event: KeyboardEvent, dialog: HTMLElement) {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  const candidates = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, summary, [tabindex], [contenteditable="true"]',
    ),
  ).filter((node) => {
    if (
      node.tabIndex < 0 ||
      node.matches(':disabled') ||
      node.closest('[inert], [hidden], [aria-hidden="true"]') ||
      node.getClientRects().length === 0 ||
      getComputedStyle(node).visibility !== 'visible'
    )
      return false;
    // CSS can override the native display of <details>; its closed contents
    // still aren't keyboard stops.
    for (
      let parent = node.parentElement;
      parent && parent !== dialog;
      parent = parent.parentElement
    ) {
      if (
        parent instanceof HTMLDetailsElement &&
        !parent.open &&
        !parent.querySelector(':scope > summary')?.contains(node)
      )
        return false;
    }
    return true;
  });
  const stops = candidates
    .filter((node) => {
      if (
        !(node instanceof HTMLInputElement) ||
        node.type !== 'radio' ||
        !node.name
      )
        return true;
      const group = candidates.filter(
        (candidate): candidate is HTMLInputElement =>
          candidate instanceof HTMLInputElement &&
          candidate.type === 'radio' &&
          candidate.form === node.form &&
          candidate.name === node.name,
      );
      return node === (group.find((radio) => radio.checked) ?? group[0]);
    })
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
  const active = document.activeElement;
  const offset = stops.indexOf(active as HTMLElement);
  const direction = event.shiftKey ? -1 : 1;
  let next =
    offset < 0
      ? event.shiftKey
        ? stops.length - 1
        : 0
      : (offset + direction + stops.length) % stops.length;
  event.preventDefault();
  for (let attempt = 0; attempt < stops.length; attempt++) {
    const target = stops[next];
    target?.focus();
    if (target && document.activeElement === target) return;
    next = (next + direction + stops.length) % stops.length;
  }
  dialog.focus({ preventScroll: true });
}

export function restoreLostLightboxFocus(
  dialog: HTMLElement | null,
  close: HTMLButtonElement | null,
) {
  if (!dialog || dialog.contains(document.activeElement)) return;
  (close ?? dialog).focus({ preventScroll: true });
  if (!dialog.contains(document.activeElement))
    dialog.focus({ preventScroll: true });
}

/** The dialog is rendered with aria-modal, rather than showModal(). Trap Tab
 * in capture before child widgets can stop propagation. When asynchronous
 * image/tool loading removes a focused node, focus can fall to <body> without
 * a focusin event; observe the dialog's changing controls as well. Keep one
 * guard for the whole open session to avoid restoring the gallery trigger on
 * every photo change. */
export function guardLightboxFocus(
  dialog: HTMLElement,
  getClose: () => HTMLButtonElement | null,
) {
  let disposed = false;
  const anotherModalOwnsFocus = () => {
    const activeModal = document.activeElement?.closest<HTMLElement>(
      'dialog[open], [role="dialog"][aria-modal="true"]',
    );
    return Boolean(
      activeModal &&
      activeModal !== dialog &&
      activeModal.getClientRects().length > 0 &&
      !activeModal.closest('[inert], [hidden], [aria-hidden="true"]'),
    );
  };
  const restore = () => {
    if (!disposed && dialog.isConnected && !anotherModalOwnsFocus())
      restoreLostLightboxFocus(dialog, getClose());
  };
  const onFocusOut = (event: FocusEvent) => {
    // During a real focus transfer, Chromium briefly reports <body> as
    // active between focusout and focusin (including a click on a thumbnail).
    // A repair microtask would steal that intended target. Let focusin enforce
    // the modal boundary; repair only a lost focus with no destination.
    if (event.relatedTarget !== null) return;
    queueMicrotask(restore);
  };
  const onTab = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || !dialog.isConnected || anotherModalOwnsFocus())
      return;
    containLightboxTab(event, dialog);
    // An ancestor's bubble handler must not choose a second destination.
    event.stopPropagation();
    restore();
  };
  const observer = new MutationObserver(restore);
  observer.observe(dialog, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'hidden',
      'inert',
      'disabled',
      'aria-hidden',
      'open',
      'data-lightbox-panel',
      'data-filmstrip-open',
    ],
  });
  document.addEventListener('keydown', onTab, true);
  document.addEventListener('focusin', restore, true);
  dialog.addEventListener('focusout', onFocusOut);
  restore();
  return () => {
    disposed = true;
    observer.disconnect();
    dialog.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('keydown', onTab, true);
    document.removeEventListener('focusin', restore, true);
  };
}
