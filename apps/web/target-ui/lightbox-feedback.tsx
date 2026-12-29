import { useRef, useState, type ReactNode } from 'react';
import { FeedbackInk } from './feedback-ink';
import './feedback-thread.css';
import { StudioIcon } from './studio-icons';

export function LightboxFeedback({
  children,
  drawing,
}: {
  children: ReactNode | ((active: boolean) => ReactNode);
  drawing: (active: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [drawingOpen, setDrawingOpen] = useState(false);
  const [composer, setComposer] = useState<HTMLDivElement | null>(null);
  const [fallback, setFallback] = useState<HTMLDivElement | null>(null);
  const drawingRef = useRef<HTMLDetailsElement>(null);
  return (
    <FeedbackInk.Provider
      value={{
        host: composer ?? fallback,
        setComposer,
        drawingOpen,
        openDrawing: () => {
          if (drawingRef.current) drawingRef.current.open = true;
        },
      }}
    >
      <details
        className="kino-lightbox-tool kino-feedback-root"
        data-lightbox-panel="comments"
        onToggle={(event) => {
          if (event.target === event.currentTarget)
            setOpen(event.currentTarget.open);
        }}
      >
        <summary>
          <StudioIcon name="comment" width={20} height={20} />
          <span>留言與註記</span>
        </summary>
        {typeof children === 'function'
          ? children(open && !drawingOpen)
          : children}
        <div ref={setFallback} className="kino-ink-dock kino-ink-fallback" />
        <details
          ref={drawingRef}
          className="kino-feedback-drawing"
          onToggle={(event) => {
            if (event.target === event.currentTarget)
              setDrawingOpen(event.currentTarget.open);
          }}
        >
          <summary>圈選或手繪</summary>
          {drawing(open && drawingOpen)}
        </details>
      </details>
    </FeedbackInk.Provider>
  );
}
