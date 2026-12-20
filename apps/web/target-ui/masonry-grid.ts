import { useEffect, useLayoutEffect } from 'react';

/** Grid row unit in px; must match `grid-auto-rows` on `.gallery-masonry`. */
const MASONRY_ROW_PX = 4;

/**
 * Packs a `.gallery-masonry` grid. The column count comes from CSS
 * (`repeat(auto-fill, minmax(...))`), so it follows the container width; this
 * hook only sets each card's row span from its measured height (plus its
 * bottom margin as the vertical gap). DOM order stays the photo order.
 */
export function useMasonryGrid(list: HTMLElement | null, enabled: boolean) {
  useLayoutEffect(() => {
    if (!list || !enabled || typeof ResizeObserver === 'undefined') return;
    const place = (item: HTMLElement) => {
      const gap = parseFloat(getComputedStyle(item).marginBottom) || 0;
      const height = item.getBoundingClientRect().height;
      item.style.gridRowEnd = `span ${Math.max(1, Math.ceil((height + gap) / MASONRY_ROW_PX))}`;
    };
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) place(entry.target as HTMLElement);
    });
    const observeAll = () => {
      for (const child of Array.from(list.children)) {
        if (child instanceof HTMLElement) {
          place(child);
          resize.observe(child);
        }
      }
    };
    observeAll();
    const mutations = new MutationObserver(() => {
      resize.disconnect();
      observeAll();
    });
    mutations.observe(list, { childList: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
      for (const child of Array.from(list.children))
        if (child instanceof HTMLElement) child.style.gridRowEnd = '';
    };
  }, [list, enabled]);
  useEffect(() => {
    if (!list || !enabled) return;
    return peekNameOnLongPress(list);
  }, [list, enabled]);
}

/** Touch: holding a photo shows its name instead of opening it. */
function peekNameOnLongPress(list: HTMLElement) {
  let timer = 0;
  let card: HTMLElement | null = null;
  let peekEndedAt = -Infinity;
  const photoOf = (event: Event) =>
    event.target instanceof Element
      ? event.target.closest('.gallery-photo-open, .guest-photo-preview')
      : null;
  const end = () => {
    window.clearTimeout(timer);
    if (!card) return;
    delete card.dataset.namePeek;
    card = null;
    peekEndedAt = performance.now();
  };
  const start = (event: TouchEvent) => {
    end();
    const pressed = photoOf(event)?.closest('li');
    if (!pressed || event.touches.length !== 1) return;
    timer = window.setTimeout(() => {
      card = pressed;
      card.dataset.namePeek = '';
    }, 400);
  };
  // Keep the phone's own image menu from covering the name.
  const menu = (event: MouseEvent) => {
    if ((event as PointerEvent).pointerType === 'touch' && photoOf(event))
      event.preventDefault();
  };
  const click = (event: MouseEvent) => {
    if (performance.now() - peekEndedAt > 400 || !photoOf(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  // A scroll ends the press with touchcancel.
  list.addEventListener('touchstart', start, { passive: true });
  list.addEventListener('touchend', end);
  list.addEventListener('touchcancel', end);
  list.addEventListener('contextmenu', menu);
  list.addEventListener('click', click, true);
  return () => {
    end();
    list.removeEventListener('touchstart', start);
    list.removeEventListener('touchend', end);
    list.removeEventListener('touchcancel', end);
    list.removeEventListener('contextmenu', menu);
    list.removeEventListener('click', click, true);
  };
}
