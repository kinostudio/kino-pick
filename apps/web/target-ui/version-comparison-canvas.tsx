'use client';

import { createPortal } from 'react-dom';
import { PhotoZoomControls, photoZoomLevelAfterWheel } from './photo-zoom';
import {
  useEffect,
  useId,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

export type CompareMode = 'slider' | 'side' | 'overlay';
export type ManualOverlayMode = 'before' | 'after' | null;

export type VersionComparisonCanvasImage = {
  id: string;
  src: string;
  alt: string;
  caption: string;
  label: string;
  retryKey: string | number;
  badge?: string;
};

export type VersionComparisonCanvasProps = {
  scopeKey: string;
  mode: CompareMode;
  before: VersionComparisonCanvasImage;
  after: VersionComparisonCanvasImage;
  splitPosition: number;
  onSplitPositionChange: (value: number) => void;
  zoom: number;
  panX: number;
  panY: number;
  opacity: number;
  ratio?: number | undefined;
  toolbar: HTMLElement | null;
  onZoom: (zoom: number) => void;
  onPan: (x: number, y: number) => void;
  onOpacityChange: (opacity: number) => void;
  manualOverlayMode: ManualOverlayMode;
  onManualOverlayModeChange: (mode: ManualOverlayMode) => void;
  onImageError: (id: string) => void;
  testIdPrefix?: string;
  ariaLabel?: string;
  maxWidthClassName?: string;
};

export function VersionComparisonCanvas({
  scopeKey,
  mode,
  before,
  after,
  splitPosition,
  onSplitPositionChange,
  zoom,
  panX,
  panY,
  opacity,
  ratio = 4 / 3,
  onOpacityChange,
  toolbar,
  onZoom,
  onPan,
  manualOverlayMode,
  onManualOverlayModeChange,
  onImageError,
  testIdPrefix = 'compare',
  ariaLabel = '版本比較畫布',
}: VersionComparisonCanvasProps) {
  const sliderId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
    action: 'split' | 'pan' | 'tap';
    moved: boolean;
  } | null>(null);
  const clamp = (n: number, min: number, max: number) =>
    Math.min(max, Math.max(min, n));
  useEffect(() => {
    pointer.current = null;
  }, [scopeKey, mode]);
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const wheel = (e: WheelEvent) => {
      if (
        e.ctrlKey ||
        !e.deltaY ||
        (e.target instanceof Element && e.target.closest('input,button'))
      )
        return;
      e.preventDefault();
      onZoom(photoZoomLevelAfterWheel(zoom * 100, e.deltaY) / 100);
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [zoom, onZoom]);
  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (
      !e.isPrimary ||
      e.button !== 0 ||
      (e.target instanceof Element && e.target.closest('input,button'))
    )
      return;
    const r = e.currentTarget.getBoundingClientRect(),
      x = e.clientX - r.left;
    const nearSplit =
      mode === 'slider' && Math.abs(x - (r.width * splitPosition) / 100) <= 24;
    pointer.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      panX,
      panY,
      moved: false,
      action: nearSplit
        ? 'split'
        : zoom > 1
          ? 'pan'
          : mode === 'slider'
            ? 'split'
            : 'tap',
    };
    (
      e.currentTarget.querySelector('.kino-compare-split') ?? e.currentTarget
    ).setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = pointer.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = true;
    const r = e.currentTarget.getBoundingClientRect();
    if (d.action === 'split')
      onSplitPositionChange(
        Math.round(clamp(((e.clientX - r.left) / r.width) * 100, 0, 100)),
      );
    if (d.action === 'pan') {
      const limit = (zoom - 1) * 50;
      onPan(
        clamp(
          d.panX + (dx * (mode === 'side' ? 200 : 100)) / r.width,
          -limit,
          limit,
        ),
        clamp(d.panY + (dy * 100) / r.height, -limit, limit),
      );
    }
  };
  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = pointer.current;
    if (!d || d.id !== e.pointerId) return;
    pointer.current = null;
    if (!d.moved) onZoom(zoom > 1 ? 1 : 3);
  };
  const handleSplitKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      !event.shiftKey ||
      (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
    ) {
      return;
    }
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 10 : -10;
    onSplitPositionChange(Math.max(0, Math.min(100, splitPosition + delta)));
  };

  const photoRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 4 / 3;
  const frameStyle = {
    '--compare-ratio': photoRatio,
    '--compare-width': mode === 'side' ? photoRatio * 2 : photoRatio,
  } as CSSProperties;
  const transform =
    'translate(' + panX + '%, ' + panY + '%) scale(' + zoom + ')';
  const beforeImageKey =
    scopeKey +
    ':' +
    before.id +
    ':' +
    String(before.retryKey) +
    ':' +
    before.src;
  const afterImageKey =
    scopeKey + ':' + after.id + ':' + String(after.retryKey) + ':' + after.src;

  const photo = (
    asset: VersionComparisonCanvasImage,
    key: string,
    alpha?: number,
  ) => (
    <img
      key={key}
      src={asset.src}
      alt={asset.alt}
      draggable={false}
      onError={() => onImageError(asset.id)}
      style={{ transform, opacity: alpha }}
    />
  );
  const badge = (asset: VersionComparisonCanvasImage, side: string) => (
    <span className={'kino-compare-badge ' + side} aria-hidden="true">
      {asset.badge ?? asset.caption}
    </span>
  );
  return (
    <div
      ref={frame}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => {
        pointer.current = null;
      }}
      onLostPointerCapture={() => {
        pointer.current = null;
      }}
      data-testid={testIdPrefix + '-canvas'}
      role="group"
      className="kino-compare-frame"
      data-mode={mode}
      style={frameStyle}
      aria-label={ariaLabel}
    >
      {toolbar &&
        createPortal(
          <PhotoZoomControls
            comparison
            level={zoom * 100}
            onChange={(n) => onZoom(n / 100)}
          />,
          toolbar,
        )}
      {mode === 'side' ? (
        <>
          <div className="kino-compare-cell">
            {photo(before, beforeImageKey)}
            {badge(before, 'left')}
          </div>
          <div className="kino-compare-cell">
            {photo(after, afterImageKey)}
            {badge(after, 'left')}
          </div>
        </>
      ) : mode === 'slider' ? (
        <div
          data-testid={testIdPrefix + '-slider-stage'}
          data-hint-active="false"
          className="kino-compare-split"
          style={{ '--compare-split': splitPosition + '%' } as CSSProperties}
        >
          {photo(before, beforeImageKey)}
          <div
            className="kino-compare-reveal"
            style={{ clipPath: 'inset(0 0 0 ' + splitPosition + '%)' }}
          >
            {photo(after, afterImageKey)}
          </div>
          {badge(before, 'left')}
          {badge(after, 'right')}
          <input
            id={sliderId}
            className="kino-compare-keyrange"
            data-testid={testIdPrefix + '-slider'}
            type="range"
            min={0}
            max={100}
            step={1}
            value={splitPosition}
            aria-label="比較分隔位置"
            aria-valuetext={splitPosition + '%'}
            onChange={(e) =>
              onSplitPositionChange(e.currentTarget.valueAsNumber)
            }
            onKeyDown={handleSplitKeyDown}
          />
          <div
            className="kino-compare-line"
            data-testid={testIdPrefix + '-split-divider'}
            aria-hidden="true"
          >
            <span
              className="kino-compare-grip"
              data-testid={testIdPrefix + '-drag-handle'}
              data-hint-active="false"
            >
              <i />
              <i />
            </span>
          </div>
        </div>
      ) : (
        <>
          {photo(before, beforeImageKey, manualOverlayMode === 'after' ? 0 : 1)}
          {photo(
            after,
            afterImageKey,
            manualOverlayMode === 'before'
              ? 0
              : manualOverlayMode === 'after'
                ? 1
                : opacity / 100,
          )}
          <button
            type="button"
            data-testid={testIdPrefix + '-overlay-toggle'}
            className="kino-compare-blink"
            aria-label={
              manualOverlayMode === null
                ? '點擊切換至' + after.label
                : manualOverlayMode === 'after'
                  ? '點擊切換至' + before.label
                  : '恢復透明重疊'
            }
            onClick={() =>
              onManualOverlayModeChange(
                manualOverlayMode === null
                  ? 'after'
                  : manualOverlayMode === 'after'
                    ? 'before'
                    : null,
              )
            }
          >
            切換版本
          </button>
          {badge(before, 'left')}
          {badge(after, 'right')}
          <input
            data-testid={testIdPrefix + '-overlay-opacity'}
            className="kino-compare-opacity"
            type="range"
            min="0"
            max="100"
            value={opacity}
            aria-label="重疊透明度"
            onChange={(e) => onOpacityChange(e.currentTarget.valueAsNumber)}
          />
        </>
      )}
    </div>
  );
}
