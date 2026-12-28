import { useState, useSyncExternalStore } from 'react';

const narrowQuery = '(max-width: 860px)';
function subscribe(callback: () => void) {
  const media = window.matchMedia(narrowQuery);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}
function getNarrow() {
  return window.matchMedia(narrowQuery).matches;
}

// Desktop prioritizes fast selection; phone prioritizes the full-size image.
// Keep the photographer's manual choice separate on each layout.
export function useLightboxFilmstrip() {
  const narrow = useSyncExternalStore(subscribe, getNarrow, () => false);
  const [desktopOpen, setDesktopOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const open = narrow ? mobileOpen : desktopOpen;
  const toggle = () => {
    if (narrow) setMobileOpen((value) => !value);
    else setDesktopOpen((value) => !value);
  };
  return [open, toggle] as const;
}
