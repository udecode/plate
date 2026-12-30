import React, { type ReactElement } from 'react';

import { isComposingKeyEvent } from '../../../dom';
import { useOptionalEditor } from '../../../react/context';

/** Edge direction along which a resizable container can be dragged. */
export type ResizeDirection = 'bottom' | 'left' | 'right' | 'top';

/** Payload emitted during and at the end of a resize drag gesture. */
export type ResizeEvent = {
  delta: number;
  direction: ResizeDirection;
  finished: boolean;
  initialSize: number;
};

/** Numeric pixel value or CSS length string used for resize bounds and widths. */
export type ResizeLength = number | string;

/** Props for the resizable container wrapper component. */
export type ResizableProps = Omit<
  React.ComponentPropsWithRef<'div'>,
  'onResize'
> & {
  /** A `center` node grows on both sides as it resizes; any other alignment grows on one side. */
  align?: 'center' | 'end' | 'left' | 'right' | 'start';
  maxWidth?: ResizeLength;
  minWidth?: ResizeLength;
  /** Called when a resize finishes. Returning `false` discards the local preview width. */
  onResizeEnd?: (width: ResizeLength) => unknown;
  width?: ResizeLength;
};

/** Props for an interactive drag handle inside a resizable container. */
export type ResizeHandleProps = Omit<
  React.ComponentPropsWithRef<'div'>,
  'onResize'
> & {
  direction?: ResizeDirection;
  initialSize?: number;
  onHover?: () => void;
  onHoverEnd?: () => void;
  onResize?: (event: ResizeEvent) => void;
};

type ResizeContextValue = {
  maxWidth: ResizeLength;
  minWidth: ResizeLength;
  nudgeWidth: (delta: number) => void;
  onResize: (event: ResizeEvent) => void;
  parentWidth: number;
  resetWidth: () => void;
  width: ResizeLength;
};

const ResizeContext = React.createContext<ResizeContextValue | null>(null);

function resizeLengthToStatic(
  length: ResizeLength,
  parentWidth: number
): number {
  if (typeof length === 'number') return Number.isFinite(length) ? length : 0;
  const trimmed = length.trim();
  if (trimmed.endsWith('%')) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.round((pct / 100) * parentWidth) : 0;
  }
  const px = Number.parseFloat(trimmed);
  return Number.isFinite(px) ? px : 0;
}

function resizeLengthToRelative(width: number, parentWidth: number): string {
  if (!parentWidth) return '100%';
  return `${(width / parentWidth) * 100}%`;
}

function resizeLengthClamp(
  value: number,
  parentWidth: number,
  bounds: { max: ResizeLength; min: ResizeLength }
): number {
  const minPx = resizeLengthToStatic(bounds.min, parentWidth);
  const maxPx = resizeLengthToStatic(bounds.max, parentWidth);
  const hi = maxPx > 0 ? Math.max(minPx, maxPx) : Math.max(minPx, value);
  return Math.max(minPx, Math.min(hi, Math.round(value)));
}

/** Container component supporting interactive width resizing with alignment and bounds. */
export function Resizable({
  align = 'center',
  children,
  maxWidth = '100%',
  minWidth = 0,
  onResizeEnd,
  ref,
  style,
  width: nodeWidth = '100%',
  ...props
}: ResizableProps): ReactElement {
  const [preview, setPreview] = React.useState<{
    source: ResizeLength;
    value: ResizeLength;
  } | null>(null);

  if (preview && preview.source !== nodeWidth) setPreview(null);
  const width = preview?.source === nodeWidth ? preview.value : nodeWidth;
  const wrapperRef = React.useRef<HTMLDivElement | null>(null);
  const [parentWidth, setParentWidth] = React.useState(0);

  const measureWrapper = React.useCallback((element: HTMLDivElement | null) => {
    wrapperRef.current = element;
    if (element) setParentWidth(element.offsetWidth);
  }, []);

  React.useLayoutEffect(() => {
    const element = wrapperRef.current;
    if (!element) return undefined;
    const Observer = element.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return undefined;
    const observer = new Observer(() => setParentWidth(element.offsetWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const setWidth = React.useCallback(
    (value: ResizeLength) => {
      setPreview({ source: nodeWidth, value });
    },
    [nodeWidth]
  );

  const commitWidth = React.useCallback(
    (nextWidth: ResizeLength) => {
      if (onResizeEnd?.(nextWidth) === false) {
        setPreview(null);
        return;
      }
      setWidth(nextWidth);
    },
    [onResizeEnd, setWidth]
  );

  const resetWidth = React.useCallback(
    () => setWidth(nodeWidth),
    [nodeWidth, setWidth]
  );

  const nudgeWidth = React.useCallback(
    (delta: number) => {
      const wrapperWidth = wrapperRef.current?.offsetWidth;
      if (!wrapperWidth) return;
      setParentWidth(wrapperWidth);

      const nextWidth = resizeLengthClamp(
        resizeLengthToStatic(width, wrapperWidth) + delta,
        wrapperWidth,
        { max: maxWidth, min: minWidth }
      );

      commitWidth(
        typeof width === 'string' && width.trim().endsWith('%')
          ? resizeLengthToRelative(nextWidth, wrapperWidth)
          : typeof width === 'string'
            ? `${nextWidth}px`
            : nextWidth
      );
    },
    [commitWidth, maxWidth, minWidth, width]
  );

  const onResize = React.useCallback(
    ({ delta, direction, finished, initialSize }: ResizeEvent) => {
      const wrapperWidth = wrapperRef.current?.offsetWidth;
      if (!wrapperWidth) return;
      setParentWidth(wrapperWidth);

      const deltaFactor =
        (align === 'center' ? 2 : 1) * (direction === 'left' ? -1 : 1);
      const nextWidth = resizeLengthClamp(
        initialSize + delta * deltaFactor,
        wrapperWidth,
        { max: maxWidth, min: minWidth }
      );

      if (finished) commitWidth(nextWidth);
      else setWidth(nextWidth);
    },
    [align, commitWidth, maxWidth, minWidth, setWidth]
  );

  const context = React.useMemo<ResizeContextValue>(
    () => ({
      maxWidth,
      minWidth,
      nudgeWidth,
      onResize,
      parentWidth,
      resetWidth,
      width,
    }),
    [maxWidth, minWidth, nudgeWidth, onResize, parentWidth, resetWidth, width]
  );

  return React.createElement(
    ResizeContext.Provider,
    { value: context },
    React.createElement(
      'div',
      { ref: measureWrapper, style: { position: 'relative' } },
      React.createElement(
        'div',
        {
          ...props,
          'data-resizable': 'true',
          ref,
          style: {
            maxWidth,
            minWidth,
            position: 'relative',
            width,
            ...style,
          },
        },
        children
      )
    )
  );
}

/** Pointer and keyboard drag handle for resizing a parent Resizable container. */
export function ResizeHandle({
  direction = 'left',
  initialSize: initialSizeProp,
  onBlur,
  onFocus,
  onHover,
  onHoverEnd,
  onKeyDown,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  onResize: onResizeProp,
  style,
  ...props
}: ResizeHandleProps): ReactElement | null {
  const context = React.useContext(ResizeContext);
  if (!context) {
    throw new Error('ResizeHandle must be rendered inside Resizable');
  }

  const editor = useOptionalEditor();
  const readOnly = React.useSyncExternalStore(
    React.useCallback(
      (listener) => {
        if (!editor) return () => {};
        const unsubEdit = editor.subscribe(() => listener());
        const unsubCfg = editor.onConfigure(() => listener());
        return () => {
          unsubEdit();
          unsubCfg();
        };
      },
      [editor]
    ),
    () => editor?.readOnly ?? false,
    () => editor?.readOnly ?? false
  );
  const onResize = onResizeProp ?? context.onResize;
  const [isResizing, setIsResizing] = React.useState(false);
  const cancelRef = React.useRef<(() => void) | null>(null);
  const isHorizontal = direction === 'left' || direction === 'right';

  React.useLayoutEffect(
    () => () => cancelRef.current?.(),
    [direction, initialSizeProp, onResize, readOnly, context.resetWidth]
  );

  if (readOnly) return null;

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const parent = handle.parentElement;
    const ownerWindow = handle.ownerDocument.defaultView;
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !parent?.isConnected ||
      !ownerWindow
    ) {
      return;
    }
    cancelRef.current?.();
    const initialPosition = isHorizontal ? event.clientX : event.clientY;
    const initialSize =
      initialSizeProp ??
      (isHorizontal ? parent.offsetWidth : parent.offsetHeight);
    const { pointerId } = event;

    const publish = (pointer: PointerEvent, finished: boolean) =>
      onResize({
        delta:
          (isHorizontal ? pointer.clientX : pointer.clientY) - initialPosition,
        direction,
        finished,
        initialSize,
      });

    const ac = new AbortController();
    const { signal } = ac;
    const cleanup = () => {
      ac.abort();
      cancelRef.current = null;
    };
    const handleEnd = (pointer: PointerEvent | null) => {
      cleanup();
      setIsResizing(false);
      try {
        if (pointer) publish(pointer, true);
        else context.resetWidth();
      } finally {
        onHoverEnd?.();
      }
    };
    ownerWindow.addEventListener('blur', () => handleEnd(null), { signal });
    ownerWindow.addEventListener(
      'pointermove',
      (p) => {
        if (p.pointerId !== pointerId) return;
        if (!handle.isConnected || handle.parentElement !== parent) cleanup();
        else publish(p, false);
      },
      { signal }
    );
    ownerWindow.addEventListener(
      'pointerup',
      (p) => p.pointerId === pointerId && handleEnd(p),
      { signal }
    );
    ownerWindow.addEventListener(
      'pointercancel',
      (p) => p.pointerId === pointerId && handleEnd(null),
      { signal }
    );
    cancelRef.current = cleanup;

    // native-override: prevent native drag selection while dragging resize handle
    event.preventDefault();
    event.stopPropagation();
    setIsResizing(true);
  };

  const width = resizeLengthClamp(
    resizeLengthToStatic(context.width, context.parentWidth),
    context.parentWidth,
    { max: context.maxWidth, min: context.minWidth }
  );
  const unit =
    typeof context.width === 'string' && context.width.trim().endsWith('%')
      ? '%'
      : 'px';

  return React.createElement('div', {
    'aria-label': 'Resize',
    ...props,
    'aria-orientation': isHorizontal ? 'horizontal' : 'vertical',
    'aria-valuemax': resizeLengthToStatic(
      context.maxWidth,
      context.parentWidth
    ),
    'aria-valuemin': resizeLengthToStatic(
      context.minWidth,
      context.parentWidth
    ),
    'aria-valuenow': width,
    'aria-valuetext':
      unit === '%' && context.parentWidth
        ? resizeLengthToRelative(width, context.parentWidth)
        : `${width}px`,
    'data-resize-handle': 'true',
    'data-resizing': isResizing || undefined,
    onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
      if (!isResizing) onHoverEnd?.();
      onBlur?.(event);
    },
    onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
      onHover?.();
      onFocus?.(event);
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      if (
        event.defaultPrevented ||
        isComposingKeyEvent(event) ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      const rtl =
        event.currentTarget.ownerDocument.defaultView?.getComputedStyle(
          event.currentTarget
        ).direction === 'rtl';
      const step = event.shiftKey ? 50 : 10;
      const delta =
        event.key === 'ArrowUp'
          ? 1
          : event.key === 'ArrowDown'
            ? -1
            : event.key === 'ArrowRight'
              ? rtl
                ? -1
                : 1
              : event.key === 'ArrowLeft'
                ? rtl
                  ? 1
                  : -1
                : 0;
      if (delta !== 0) {
        // native-override: prevent arrow keys from scrolling while nudging resize slider
        event.preventDefault();
        context.nudgeWidth(delta * step);
      }
    },
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      onPointerDown?.(event);
      if (!event.defaultPrevented) startResize(event);
    },
    onPointerEnter: (event: React.PointerEvent<HTMLDivElement>) => {
      onHover?.();
      onPointerEnter?.(event);
    },
    onPointerLeave: (event: React.PointerEvent<HTMLDivElement>) => {
      if (!isResizing) onHoverEnd?.();
      onPointerLeave?.(event);
    },
    role: 'slider',
    style: { touchAction: 'none', ...style },
    tabIndex: 0,
  });
}
