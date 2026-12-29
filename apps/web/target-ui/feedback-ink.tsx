import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const FeedbackInk = createContext<{
  host: HTMLDivElement | null;
  setComposer: (node: HTMLDivElement | null) => void;
  openDrawing: () => void;
  drawingOpen: boolean;
} | null>(null);

export function ComposerInkDock() {
  const ink = useContext(FeedbackInk);
  const setComposer = ink?.setComposer;
  if (!setComposer) return null;
  return <div ref={setComposer} className="kino-ink-dock" />;
}

/** The real, permission-checked drawing buttons, not proxy controls. */
export function FeedbackInkControls({
  children,
  scopeLabel,
}: {
  children: ReactNode;
  scopeLabel?: string;
}) {
  const ink = useContext(FeedbackInk);
  const controls = (
    <div
      className="kino-ink-controls"
      onClickCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('button:not(:disabled)')
        )
          ink?.openDrawing();
      }}
      data-drawing-active={!ink || ink.drawingOpen}
    >
      {scopeLabel && <span className="kino-ink-scope">{scopeLabel}</span>}
      {children}
    </div>
  );
  return ink?.host && !ink.drawingOpen
    ? createPortal(controls, ink.host)
    : controls;
}

export function InkIcon({
  tool,
}: {
  tool: 'point' | 'rectangle' | 'freehand';
}) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {tool === 'point' ? (
        <>
          <path d="M12 21c4-4.500 6.500-7.500 6.500-11a6.500 6.500 0 0 0-13 0c0 3.500 2.500 6.500 6.500 11z" />
          <circle cx="12" cy="10" r="2" />
        </>
      ) : tool === 'rectangle' ? (
        <>
          <path d="M7 5h10M7 19h10M5 7v10M19 7v10" />
          <path d="M3 3h4v4H3zM17 3h4v4h-4zM3 17h4v4H3zM17 17h4v4h-4z" />
        </>
      ) : (
        <path d="M4 20l1-4.500L16 4.500a2 2 0 0 1 3 0l.500.500a2 2 0 0 1 0 3L8.500 19zM14 6.500l3.500 3.500" />
      )}
    </svg>
  );
}
