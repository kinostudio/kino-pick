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
}
