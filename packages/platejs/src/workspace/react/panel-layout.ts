import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  computeWorkspacePanelResize,
  type WorkspacePanelSide,
} from '../panel-layout';

export type UseWorkspacePanelResizeHandleOptions = {
  maxSize?: number;
  minSize?: number;
  onResizeEnd?: (finalSize: number) => void;
  onSizeChange: (nextSize: number) => void;
  side: WorkspacePanelSide;
  size: number;
};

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
  const dragOriginRef = useRef({ initialSize: size, initialX: 0 });
  const latestSizeRef = useRef(size);
  const callbacksRef = useRef({ onResizeEnd, onSizeChange });

  useEffect(() => {
    latestSizeRef.current = size;
  }, [size]);

  useEffect(() => {
    callbacksRef.current = { onResizeEnd, onSizeChange };
  }, [onResizeEnd, onSizeChange]);

  const onMouseDown = useCallback((event: React.MouseEvent) => {
    dragOriginRef.current = {
      initialSize: latestSizeRef.current,
      initialX: event.clientX,
    };
    setIsDragging(true);

    if (typeof document !== 'undefined') {
      document.body.style.userSelect = 'none';
      document.body.style.pointerEvents = 'none';
      document.body.style.cursor = 'col-resize';
    }
  }, []);

  useEffect(() => {
    if (!isDragging) return undefined;

    const handleMouseMove = (event: MouseEvent) => {
      const nextSize = computeWorkspacePanelResize({
        deltaX: event.clientX - dragOriginRef.current.initialX,
        initialSize: dragOriginRef.current.initialSize,
        maxSize,
        minSize,
        side,
      });

      latestSizeRef.current = nextSize;
      callbacksRef.current.onSizeChange(nextSize);
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      clearBodyDragStyles();
      callbacksRef.current.onResizeEnd?.(latestSizeRef.current);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      clearBodyDragStyles();
    };
  }, [isDragging, maxSize, minSize, side]);

  return {
    handleProps: { onMouseDown },
    isDragging,
  };
};

export type UseWorkspaceHoverPeekOptions = {
  delayMs?: number;
  enabled: boolean;
};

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
