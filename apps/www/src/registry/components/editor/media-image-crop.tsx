'use client';

import { cn } from 'cn';
import type { ImageCrop, ImageFocus } from 'platejs/media';
import * as React from 'react';

export const EMPTY_CROP: ImageCrop = { bottom: 0, left: 0, right: 0, top: 0 };
export const DEFAULT_FOCUS: ImageFocus = { x: 50, y: 50 };
const MIN_CROP_VISIBLE = 10;
export const MIN_IMAGE_WIDTH = 92;

export const hasCustomFocus = (
  focus: ImageFocus | undefined
): focus is ImageFocus =>
  focus !== undefined &&
  (Math.round(focus.x) !== 50 || Math.round(focus.y) !== 50);

type CropHandleDirection = 'e' | 'n' | 'ne' | 'nw' | 's' | 'se' | 'sw' | 'w';

const CROP_HANDLES: ReadonlyArray<{
  className: string;
  direction: CropHandleDirection;
  label: string;
}> = [
  {
    className: 'top-0 left-0 size-4 cursor-nwse-resize border-t-4 border-l-4',
    direction: 'nw',
    label: 'Crop top-left corner',
  },
  {
    className:
      'top-0 left-1/2 h-3 w-8 -translate-x-1/2 cursor-ns-resize border-t-4',
    direction: 'n',
    label: 'Crop top edge',
  },
  {
    className: 'top-0 right-0 size-4 cursor-nesw-resize border-t-4 border-r-4',
    direction: 'ne',
    label: 'Crop top-right corner',
  },
  {
    className:
      'top-1/2 right-0 h-8 w-3 -translate-y-1/2 cursor-ew-resize border-r-4',
    direction: 'e',
    label: 'Crop right edge',
  },
  {
    className:
      'right-0 bottom-0 size-4 cursor-nwse-resize border-r-4 border-b-4',
    direction: 'se',
    label: 'Crop bottom-right corner',
  },
  {
    className:
      'bottom-0 left-1/2 h-3 w-8 -translate-x-1/2 cursor-ns-resize border-b-4',
    direction: 's',
    label: 'Crop bottom edge',
  },
  {
    className:
      'bottom-0 left-0 size-4 cursor-nesw-resize border-b-4 border-l-4',
    direction: 'sw',
    label: 'Crop bottom-left corner',
  },
  {
    className:
      'top-1/2 left-0 h-8 w-3 -translate-y-1/2 cursor-ew-resize border-l-4',
    direction: 'w',
    label: 'Crop left edge',
  },
];

export const hasActiveCrop = (crop: ImageCrop | undefined): crop is ImageCrop =>
  crop !== undefined &&
  (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0);

const getCropVisibleWidth = (crop: ImageCrop | undefined): number =>
  hasActiveCrop(crop) ? Math.max(1, 100 - crop.left - crop.right) : 100;

const parsePixelWidth = (
  width: number | string | undefined
): number | undefined => {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
    return width;
  }

  const trimmed = typeof width === 'string' ? width.trim() : undefined;

  if (trimmed?.endsWith('px')) {
    const px = Number.parseFloat(trimmed);

    if (Number.isFinite(px) && px > 0) return px;
  }

  return undefined;
};

const clampCroppedPixelWidth = (
  px: number,
  maxWidth: number | undefined
): number => {
  const floored = Math.max(MIN_IMAGE_WIDTH, Math.round(px));

  return maxWidth && maxWidth > 0 ? Math.min(maxWidth, floored) : floored;
};

export const resolveCroppedWidth = ({
  currentWidth,
  maxWidth,
  naturalWidth,
  nextCrop,
  prevCrop,
  stageWidth,
}: {
  currentWidth: number | string | undefined;
  maxWidth: number | undefined;
  naturalWidth: number | undefined;
  nextCrop: ImageCrop | undefined;
  prevCrop: ImageCrop | undefined;
  stageWidth: number | undefined;
}): number | string | undefined => {
  const prevVisibleWidth = getCropVisibleWidth(prevCrop);
  const nextVisibleWidth = getCropVisibleWidth(nextCrop);

  if (Math.abs(nextVisibleWidth - prevVisibleWidth) < 0.05) {
    return currentWidth;
  }

  const scale = nextVisibleWidth / prevVisibleWidth;
  const currentPx = parsePixelWidth(currentWidth);

  if (currentPx !== undefined) {
    return clampCroppedPixelWidth(currentPx * scale, maxWidth);
  }

  const trimmed =
    typeof currentWidth === 'string' ? currentWidth.trim() : undefined;

  if (trimmed?.endsWith('%')) {
    const pct = Number.parseFloat(trimmed);

    if (Number.isFinite(pct) && pct > 0) {
      if (stageWidth && stageWidth > 0) {
        return clampCroppedPixelWidth(
          stageWidth * (nextVisibleWidth / 100),
          maxWidth
        );
      }

      const scaledPct =
        Math.round(Math.min(100, Math.max(1, pct * scale)) * 10) / 10;

      return `${scaledPct}%`;
    }
  }

  if (stageWidth && stageWidth > 0) {
    return clampCroppedPixelWidth(
      stageWidth * (nextVisibleWidth / 100),
      maxWidth
    );
  }

  if (
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    nextVisibleWidth < 100
  ) {
    return clampCroppedPixelWidth(
      naturalWidth * (nextVisibleWidth / 100),
      maxWidth
    );
  }

  return currentWidth;
};

export const resolveCropStageWidth = (
  baseWidth: number | string | undefined,
  crop: ImageCrop | undefined,
  maxWidth: number | undefined
): number | string | undefined => {
  const visibleWidth = getCropVisibleWidth(crop);

  if (visibleWidth >= 100) return baseWidth;

  const basePx = parsePixelWidth(baseWidth);

  if (basePx !== undefined) {
    return clampCroppedPixelWidth(basePx / (visibleWidth / 100), maxWidth);
  }

  const trimmed = typeof baseWidth === 'string' ? baseWidth.trim() : undefined;

  if (trimmed?.endsWith('%')) {
    const pct = Number.parseFloat(trimmed);

    if (Number.isFinite(pct) && pct > 0) {
      const expanded = Math.min(
        100,
        Math.round((pct / (visibleWidth / 100)) * 10) / 10
      );

      return `${expanded}%`;
    }
  }

  return baseWidth;
};

const clampCropEdge = (value: number, opposite: number) => {
  const maxEdge = Math.max(0, 100 - opposite - MIN_CROP_VISIBLE);

  return Math.round(Math.min(maxEdge, Math.max(0, value)) * 10) / 10;
};

const applyCropHandleDelta = (
  start: ImageCrop,
  direction: CropHandleDirection,
  dxPercent: number,
  dyPercent: number
): ImageCrop => ({
  bottom: direction.includes('s')
    ? clampCropEdge(start.bottom - dyPercent, start.top)
    : start.bottom,
  left: direction.includes('w')
    ? clampCropEdge(start.left + dxPercent, start.right)
    : start.left,
  right: direction.includes('e')
    ? clampCropEdge(start.right - dxPercent, start.left)
    : start.right,
  top: direction.includes('n')
    ? clampCropEdge(start.top + dyPercent, start.bottom)
    : start.top,
});

/** The full image under draggable crop edges and an optional focal point. */
export function ImageCropStage({
  alt,
  crop,
  focus,
  height,
  onCropChange,
  onFocusChange,
  onLoad,
  placingFocus,
  ref,
  url,
  width,
}: {
  alt: string | undefined;
  crop: ImageCrop;
  focus: ImageFocus;
  height: number | undefined;
  onCropChange: (crop: ImageCrop) => void;
  onFocusChange: (focus: ImageFocus) => void;
  onLoad: React.ReactEventHandler<HTMLImageElement>;
  placingFocus: boolean;
  ref: React.Ref<HTMLDivElement>;
  url: string;
  width: number | undefined;
}) {
  const startCropHandleDrag = (
    direction: CropHandleDirection,
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    // native-override: Drag crop handles without starting native text selection or image drag.
    event.preventDefault();
    event.stopPropagation();

    const stage = event.currentTarget.closest<HTMLElement>(
      '[data-slot="image-crop-stage"]'
    );

    if (!stage) return;

    stage.focus({ preventScroll: true });

    const rect = stage.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const win = stage.ownerDocument.defaultView ?? window;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dxPercent = ((moveEvent.clientX - startX) / rect.width) * 100;
      const dyPercent = ((moveEvent.clientY - startY) / rect.height) * 100;

      onCropChange(applyCropHandleDelta(crop, direction, dxPercent, dyPercent));
    };

    const stop = () => {
      win.removeEventListener('pointermove', onPointerMove);
      win.removeEventListener('pointerup', stop);
      win.removeEventListener('pointercancel', stop);
    };

    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', stop);
    win.addEventListener('pointercancel', stop);
  };

  const nudgeCropHandle = (
    direction: CropHandleDirection,
    event: React.KeyboardEvent<HTMLButtonElement>
  ) => {
    const step = event.shiftKey ? 5 : 2;
    let dx = 0;
    let dy = 0;

    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;

    // native-override: Nudge focused crop handle bounds with arrow keys.
    event.preventDefault();
    event.stopPropagation();
    onCropChange(applyCropHandleDelta(crop, direction, dx, dy));
  };

  const updateFocusFromPointer = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!placingFocus) return;
    const rect = event.currentTarget.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) return;

    // native-override: Place focal point coordinates directly on the crop preview.
    event.preventDefault();
    event.stopPropagation();
    const x = Math.round(
      Math.max(
        0,
        Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)
      )
    );
    const y = Math.round(
      Math.max(
        0,
        Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)
      )
    );

    onFocusChange({ x, y });
  };

  return (
    <div
      ref={ref}
      className={cn(
        'relative overflow-hidden rounded-sm select-none focus:outline-none',
        placingFocus && 'cursor-crosshair'
      )}
      data-editor-prevent-deselect=""
      data-slot="image-crop-stage"
      onPointerDown={updateFocusFromPointer}
      tabIndex={-1}
    >
      {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Crop preview renders the document-owned full source image underneath interactive crop handles. */}
      <img
        alt={alt}
        className="block h-auto w-full max-w-full px-0"
        draggable={false}
        height={height}
        src={url}
        width={width}
        onLoad={onLoad}
      />
      <div
        className="pointer-events-none absolute border border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.48)]"
        data-slot="image-crop-box"
        style={{
          bottom: `${crop.bottom}%`,
          left: `${crop.left}%`,
          right: `${crop.right}%`,
          top: `${crop.top}%`,
        }}
      >
        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
          <div className="border-r border-b border-white/35" />
          <div className="border-r border-b border-white/35" />
          <div className="border-b border-white/35" />
          <div className="border-r border-b border-white/35" />
          <div className="border-r border-b border-white/35" />
          <div className="border-b border-white/35" />
          <div className="border-r border-white/35" />
          <div className="border-r border-white/35" />
          <div />
        </div>

        {CROP_HANDLES.map((handle) => (
          <button
            key={handle.direction}
            aria-label={handle.label}
            className={cn(
              'pointer-events-auto absolute z-10 border-white bg-transparent p-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] focus-visible:outline-2 focus-visible:outline-ring',
              handle.className
            )}
            data-crop-handle={handle.direction}
            data-editor-prevent-deselect=""
            type="button"
            onKeyDown={(event) => nudgeCropHandle(handle.direction, event)}
            onPointerDown={(event) =>
              startCropHandleDrag(handle.direction, event)
            }
          />
        ))}
      </div>
      {(placingFocus || hasCustomFocus(focus)) && (
        <div
          aria-hidden
          className="pointer-events-none absolute z-20 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-black/45 shadow-md"
          data-slot="image-focal-dot"
          style={{ left: `${focus.x}%`, top: `${focus.y}%` }}
        >
          <span className="size-1.5 rounded-full bg-white" />
        </div>
      )}
    </div>
  );
}
