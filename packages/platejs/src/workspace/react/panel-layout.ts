import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  computeWorkspacePanelResize,
  type WorkspacePanelSide,
} from '../app/panel-layout';

/** Panel bounds, side, and callbacks configuring mouse drag resizing for a workspace panel handle. */
export type UseWorkspacePanelResizeHandleOptions = {
  maxSize?: number;
  minSize?: number;
  onResizeEnd?: (finalSize: number) => void;
  onSizeChange: (nextSize: number) => void;
  side: WorkspacePanelSide;
  size: number;
};

/** Mouse-down handler props and active drag flag returned by `useWorkspacePanelResizeHandle`. */
export type UseWorkspacePanelResizeHandleResult = {
  handleProps: {
    onMouseDown: (event: React.MouseEvent) => void;
  };
  isDragging: boolean;
};

const clearBodyDragStyles = () => {
  if (typeof document === 'undefined') return;

  document.body.style.userSelect = '';
  document.body.style.pointerEvents = '';
  document.body.style.cursor = '';
};

/**
 * Manages mouse drag-to-resize for a workspace left or right panel handle,
 * clamping sizes cleanly and always restoring `document.body` cursor/pointer
 * styles on mouseup or unmount.
 */
export const useWorkspacePanelResizeHandle = ({
  maxSize,
  minSize,
  onResizeEnd,
  onSizeChange,
  side,
  size,
}: UseWorkspacePanelResizeHandleOptions): UseWorkspacePanelResizeHandleResult => {
  const [isDragging, setIsDragging] = useState(false);
  const latestSizeRef = useRef(size);
  const configRef = useRef({
    maxSize,
    minSize,
    onResizeEnd,
    onSizeChange,
    side,
  });
  const stopDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    latestSizeRef.current = size;
  }, [size]);

  useEffect(() => {
    configRef.current = { maxSize, minSize, onResizeEnd, onSizeChange, side };
  }, [maxSize, minSize, onResizeEnd, onSizeChange, side]);

  useEffect(
    () => () => {
      stopDragRef.current?.();
    },
    []
  );

  const onMouseDown = useCallback((event: React.MouseEvent) => {
    stopDragRef.current?.();

    const initialSize = latestSizeRef.current;
    const initialX = event.clientX;
    let moved = false;

    setIsDragging(true);

    if (typeof document !== 'undefined') {
      document.body.style.userSelect = 'none';
      document.body.style.pointerEvents = 'none';
      document.body.style.cursor = 'col-resize';
    }

    const handleMouseMove = (moveEvent: MouseEvent) => {
      moved = true;
      const cfg = configRef.current;
      const nextSize = computeWorkspacePanelResize({
        deltaX: moveEvent.clientX - initialX,
        initialSize,
        maxSize: cfg.maxSize,
        minSize: cfg.minSize,
        side: cfg.side,
      });

      latestSizeRef.current = nextSize;
      cfg.onSizeChange(nextSize);
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      clearBodyDragStyles();
      stopDragRef.current = null;
    };

    const handleMouseUp = () => {
      cleanup();
      setIsDragging(false);
      if (moved) {
        configRef.current.onResizeEnd?.(latestSizeRef.current);
      }
    };

    stopDragRef.current = cleanup;
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, []);

  return {
    handleProps: { onMouseDown },
    isDragging,
  };
};

/** Enablement flag and close debounce delay configuring collapsed-sidebar hover peeking. */
export type UseWorkspaceHoverPeekOptions = {
  delayMs?: number;
  enabled: boolean;
};

/** Hover-peek visibility state and timer controls for opening, closing, or delaying sidebar dismissal. */
export type UseWorkspaceHoverPeekResult = {
  cancelClosePeek: () => void;
  closePeek: () => void;
  openPeek: () => void;
  peeking: boolean;
  scheduleClosePeek: () => void;
};

/**
 * Manages desktop collapsed-sidebar hover peek with a debounced close timer
 * that automatically resets whenever the sidebar docks or hides on mobile.
 */
export const useWorkspaceHoverPeek = ({
  delayMs = 180,
  enabled,
}: UseWorkspaceHoverPeekOptions): UseWorkspaceHoverPeekResult => {
  const [peeking, setPeeking] = useState(false);
  const [prevEnabled, setPrevEnabled] = useState(enabled);
  const closeTimerRef = useRef<number | null>(null);

  if (prevEnabled !== enabled) {
    setPrevEnabled(enabled);
    if (!enabled) {
      setPeeking(false);
    }
  }

  const cancelClosePeek = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openPeek = useCallback(() => {
    if (!enabled) return;

    cancelClosePeek();
    setPeeking(true);
  }, [cancelClosePeek, enabled]);

  const closePeek = useCallback(() => {
    cancelClosePeek();
    setPeeking(false);
  }, [cancelClosePeek]);

  const scheduleClosePeek = useCallback(() => {
    cancelClosePeek();
    closeTimerRef.current = window.setTimeout(() => {
      setPeeking(false);
      closeTimerRef.current = null;
    }, delayMs);
  }, [cancelClosePeek, delayMs]);

  useEffect(() => {
    if (!enabled) {
      cancelClosePeek();
    }
  }, [cancelClosePeek, enabled]);

  useEffect(() => () => cancelClosePeek(), [cancelClosePeek]);

  return {
    cancelClosePeek,
    closePeek,
    openPeek,
    peeking: enabled && peeking,
    scheduleClosePeek,
  };
};

/** Options controlling Escape-key dismissal and optional editor blur for an open mobile workspace sheet. */
export type UseWorkspaceSheetEscapeOptions = {
  blurActiveElement?: boolean;
  enabled: boolean;
  onClose: () => void;
  respectDefaultPrevented?: boolean;
};

/**
 * Dismisses an open mobile workspace sheet on Escape (optionally blurring any
 * active underlying editor input when the sheet opens).
 */
export const useWorkspaceSheetEscape = ({
  blurActiveElement = false,
  enabled,
  onClose,
  respectDefaultPrevented = true,
}: UseWorkspaceSheetEscapeOptions): void => {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!enabled) return undefined;

    if (
      blurActiveElement &&
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        (!respectDefaultPrevented || !event.defaultPrevented)
      ) {
        onCloseRef.current();
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [blurActiveElement, enabled, respectDefaultPrevented]);
};
