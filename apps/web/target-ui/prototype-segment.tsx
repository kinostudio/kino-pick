import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** The approved prototype's sliding white selection pill. */
export function PrototypeSegment({
  children,
  label,
  className,
  value,
}: {
  children: ReactNode;
  label: string;
  className: string;
  value: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const move = () => {
      const selected = node.querySelector<HTMLElement>(
        'button[aria-pressed=true]',
      );
      if (!selected) return;
      const bounds = node.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      node.style.setProperty('--pill-x', item.left - bounds.left + 'px');
      node.style.setProperty('--pill-width', item.width + 'px');
      node.style.setProperty('--pill-visible', '1');
    };
    move();
    const observer = new ResizeObserver(move);
    observer.observe(node);
    Array.from(node.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [value]);
  return (
    <div
      ref={ref}
      className={className + ' prototype-segment'}
      role="group"
      aria-label={label}
    >
      {children}
    </div>
  );
}
