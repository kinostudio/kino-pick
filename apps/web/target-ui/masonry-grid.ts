import { useEffect, useLayoutEffect } from 'react';

/** Grid row unit in px; must match `grid-auto-rows` on `.gallery-masonry`. */
const MASONRY_ROW_PX = 4;

/**
 * Packs a `.gallery-masonry` grid. The column count comes from CSS
 * (`repeat(auto-fill, minmax(...))`), so it follows the container width; this
 * hook only sets each card's row span from its measured height (plus its
 * bottom margin as the vertical gap). DOM order stays the photo order.
 */
export function useMasonryGrid(
  list: HTMLElement | null,
  enabled: boolean,
  columnTargetPx?: number,
) {
  useLayoutEffect(() => {
    if (!list || !enabled || typeof ResizeObserver === 'undefined') return;
    if (columnTargetPx) return placePrototypeWall(list, columnTargetPx);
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
  }, [list, enabled, columnTargetPx]);
  useEffect(() => {
    if (!list || !enabled) return;
    return peekNameOnLongPress(list);
  }, [list, enabled]);
}

/** Same shortest-column placement as album-pages.html. Measure the real
 * card, rather than guessing a height for processing/error controls. */
function placePrototypeWall(list: HTMLElement, columnTargetPx: number) {
  let frame = 0;
  const cards = () =>
    Array.from(list.children).filter(
      (n): n is HTMLElement => n instanceof HTMLElement,
    );
  const layout = () => {
    frame = 0;
    const width = list.clientWidth;
    if (!width) return;
    const items = cards().filter((item) => !item.hidden);
    const gap = window.innerWidth <= 480 ? 6 : 10;
    const n = Math.max(2, Math.round(width / columnTargetPx));
    const cw = (width - gap * (n - 1)) / n;
    const heights = Array<number>(n).fill(0);
    list.dataset.prototypeWall = '';
    for (const item of items)
      item.style.width =
        (item.classList.contains('gallery-photo-card--wide') ? width : cw) +
        'px';
    const size = items.map((item) => item.getBoundingClientRect().height);
    items.forEach((item, i) => {
      const wide = item.classList.contains('gallery-photo-card--wide');
      const c = wide ? 0 : heights.indexOf(Math.min(...heights));
      const y = wide ? Math.max(...heights) : heights[c]!;
      item.style.left = c * (cw + gap) + 'px';
      item.style.top = y + 'px';
      if (wide) heights.fill(y + size[i]! + gap);
      else heights[c] = y + size[i]! + gap;
    });
    list.style.height = Math.max(...heights) + 'px';
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(layout);
  };
  const observer = new ResizeObserver(schedule);
  const watch = () => {
    observer.disconnect();
    observer.observe(list);
    for (const item of cards()) observer.observe(item);
    layout();
  };
  const changes = new MutationObserver(watch);
  changes.observe(list, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden'],
  });
  watch();
  return () => {
    cancelAnimationFrame(frame);
    changes.disconnect();
    observer.disconnect();
    delete list.dataset.prototypeWall;
    list.style.height = '';
    for (const item of cards()) {
      item.style.width = '';
      item.style.left = '';
      item.style.top = '';
    }
  };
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
