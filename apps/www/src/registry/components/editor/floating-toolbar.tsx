'use client';

import {
  flip,
  offset,
  shift,
  useDismiss,
  useInteractions,
} from '@floating-ui/react';
import {
  type RangeGeometry,
  useComposedRef,
  useEditableRef,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useSelectionGeometry,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Toolbar } from '@/registry/components/editor/toolbar';
import {
  useCoarsePointer,
  useFloatingToolbarYielded,
  useToolbarKeyboardShortcut,
} from '@/registry/components/editor/toolbar-overlay';
import { useFloatingRect } from '@/registry/hooks/use-floating-rect';

export function FloatingToolbar({
  children,
  showInReadOnly = false,
}: {
  children: React.ReactNode;
  showInReadOnly?: boolean;
}) {
  const editableRef = useEditableRef();
  const [editableElement, setEditableElement] =
    React.useState<HTMLElement | null>(null);
  const hasNodeSelection = useEditorSelector(
    (editor) => editor.read.selection.nodes().length > 0,
    { dependsOn: 'selection' }
  );

  useIsomorphicLayoutEffect(() => {
    const { current } = editableRef;

    if (current !== editableElement) setEditableElement(current);
  });

  const touch = useCoarsePointer(editableElement?.ownerDocument);

  if (hasNodeSelection) return null;

  return touch ? (
    <KeyboardToolbar
      editableElement={editableElement}
      showInReadOnly={showInReadOnly}
    >
      {children}
    </KeyboardToolbar>
  ) : (
    <TextFloatingToolbar
      editableElement={editableElement}
      showInReadOnly={showInReadOnly}
    >
      {children}
    </TextFloatingToolbar>
  );
}

function subscribeViewport(view: Window | null, onChange: () => void) {
  if (!view) return () => {};

  const viewport = view.visualViewport;
  const resized = viewport ?? view;

  resized.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);

  return () => {
    resized.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

function readViewportBottom(view: Window | null) {
  if (!view) return 0;

  const viewport = view.visualViewport;

  return viewport ? viewport.offsetTop + viewport.height : view.innerHeight;
}

// A page cannot move the phone's own selection menu, which opens above the selection, and iOS gives it no way to hide it, so touch screens dock the toolbar above the keyboard.
function KeyboardToolbar({
  children,
  editableElement,
  showInReadOnly,
}: {
  children: React.ReactNode;
  editableElement: HTMLElement | null;
  showInReadOnly: boolean;
}) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const editorFocused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const { yielded } = useFloatingToolbarYielded('keyboard');
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const [barFocused, setBarFocused] = React.useState(false);
  const barRef = React.useRef<HTMLDivElement>(null);
  const ownerDoc =
    editableElement?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  const ownerView = ownerDoc?.defaultView ?? null;
  const trackReadOnlySelection = readOnly && showInReadOnly;
  const readOnlyHasSelection = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!trackReadOnlySelection || !ownerDoc) return () => {};

        ownerDoc.addEventListener('selectionchange', onChange);

        return () => {
          ownerDoc.removeEventListener('selectionchange', onChange);
        };
      },
      [ownerDoc, trackReadOnlySelection]
    ),
    () => {
      if (!trackReadOnlySelection || !editableElement || !ownerDoc) {
        return false;
      }

      const root = editableElement.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in root ? root.getSelection() : ownerDoc.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

      return Boolean(
        range &&
        !range.collapsed &&
        selection?.toString() &&
        editableElement.contains(range.startContainer) &&
        editableElement.contains(range.endContainer)
      );
    },
    () => false
  );

  const open =
    !yielded &&
    (!readOnly || showInReadOnly) &&
    (editorFocused ||
      barFocused ||
      ownedOverlayOpen ||
      (trackReadOnlySelection && readOnlyHasSelection));
  const viewportBottom = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => subscribeViewport(ownerView, onChange),
      [ownerView]
    ),
    () => readViewportBottom(ownerView),
    () => 0
  );

  React.useEffect(() => {
    const doc = ownerDoc;

    if (!doc) return undefined;

    const NodeCtor = doc.defaultView?.Node ?? Node;
    // When the browser itself moves focus, React renders the editor's blur before the button's focus arrives. That blur names the button as its relatedTarget, and the document hears it before React does.
    const trackFocus = (event: FocusEvent) => {
      const next =
        event.type === 'focusin' ? event.target : event.relatedTarget;

      setBarFocused(
        next instanceof NodeCtor && !!barRef.current?.contains(next)
      );
    };

    doc.addEventListener('focusin', trackFocus, true);
    doc.addEventListener('focusout', trackFocus, true);

    return () => {
      doc.removeEventListener('focusin', trackFocus, true);
      doc.removeEventListener('focusout', trackFocus, true);
    };
  }, [ownerDoc]);

  React.useEffect(() => {
    const bar = barRef.current;

    if (!open || !bar) return undefined;

    const { style } = bar.ownerDocument.documentElement;
    const previous = style.scrollPaddingBottom;
    const reserve = () => {
      style.scrollPaddingBottom = `${bar.getBoundingClientRect().height}px`;
    };
    const observer = new ResizeObserver(reserve);

    reserve();
    observer.observe(bar);

    return () => {
      observer.disconnect();
      style.scrollPaddingBottom = previous;
    };
  }, [open]);

  React.useEffect(() => {
    const bar = barRef.current;
    const doc = bar?.ownerDocument;
    const view = doc?.defaultView;
    const viewport = view?.visualViewport;

    if (!open || !bar || !doc || !view || !viewport) return undefined;

    let cancelReveal: (() => void) | undefined;
    let revealTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let lastHeight = viewport.height;
    let shrinkSettlingUntil = 0;
    let shrinkHeight = viewport.height;
    const reveal = () => {
      cancelReveal?.();
      const focus = editor.read.selection()?.focus;

      cancelReveal = focus && editor.api.dom.scrollIntoView(focus);
    };
    const scheduleReveal = (delay: number) => {
      globalThis.clearTimeout(revealTimer);
      revealTimer = globalThis.setTimeout(() => {
        revealTimer = undefined;
        reveal();
      }, delay);
    };
    // Chrome reports client rects against the layout viewport and Safari against the visual one; clamping pageTop - scrollY to [0, offsetTop] matches the visible top in both.
    const isCaretWithinPreviousViewportHeight = (height: number) => {
      const selection = doc.getSelection();

      if (
        !selection?.focusNode ||
        !editableRef.current?.contains(selection.focusNode)
      ) {
        return false;
      }

      const { focusNode, focusOffset } = selection;
      const caret = doc.createRange();

      caret.setStart(focusNode, focusOffset);

      const rangeRect = caret.getClientRects()[0];
      const rect =
        rangeRect &&
        (rangeRect.height > 0 ||
          rangeRect.width > 0 ||
          rangeRect.top !== 0 ||
          rangeRect.bottom !== 0)
          ? rangeRect
          : (focusNode.nodeType === 1
              ? (focusNode as Element)
              : focusNode.parentElement
            )?.getBoundingClientRect();

      if (!rect) return false;

      const visibleTop = Math.min(
        Math.max(0, viewport.pageTop - view.scrollY),
        Math.max(0, viewport.offsetTop)
      );

      return rect.bottom > visibleTop && rect.top < visibleTop + height;
    };
    // Both Chrome and Safari animate their own keyboard-open scroll after visualViewport shrinks; waiting until viewport scroll and resize settle avoids double-scrolling on iOS and prevents Chrome's pan animation from overwriting the reveal.
    const onViewportScroll = () => {
      if (
        revealTimer !== undefined ||
        (Date.now() < shrinkSettlingUntil &&
          isCaretWithinPreviousViewportHeight(shrinkHeight))
      ) {
        scheduleReveal(200);
      }
    };
    const onResize = () => {
      const previousHeight = lastHeight;

      lastHeight = viewport.height;
      if (
        viewport.height < previousHeight &&
        isCaretWithinPreviousViewportHeight(previousHeight)
      ) {
        shrinkHeight = previousHeight;
        shrinkSettlingUntil = Date.now() + 1200;
        scheduleReveal(500);
      } else if (viewport.height > previousHeight) {
        shrinkSettlingUntil = 0;
        if (revealTimer !== undefined) {
          scheduleReveal(200);
        }
      } else if (revealTimer !== undefined) {
        scheduleReveal(200);
      }
    };

    if (viewport.height < view.innerHeight - 100) {
      shrinkHeight = view.innerHeight;
      shrinkSettlingUntil = Date.now() + 1200;
      scheduleReveal(500);
    } else {
      reveal();
    }
    viewport.addEventListener('scroll', onViewportScroll);
    viewport.addEventListener('resize', onResize);

    return () => {
      globalThis.clearTimeout(revealTimer);
      cancelReveal?.();
      viewport.removeEventListener('scroll', onViewportScroll);
      viewport.removeEventListener('resize', onResize);
    };
  }, [editableRef, editor, open]);

  if (!open || !ownerDoc?.body) return null;

  return createPortal(
    <Toolbar
      ref={barRef}
      aria-label="Formatting toolbar"
      data-editor-keep-selection-visible=""
      data-slot="keyboard-toolbar"
      onOverlayOpenChange={setOwnedOverlayOpen}
      style={{ top: viewportBottom }}
      className="fixed inset-x-0 z-50 no-scrollbar -translate-y-full overflow-x-auto border-t bg-popover p-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] whitespace-nowrap [scrollbar-width:none] print:hidden [&::-webkit-scrollbar]:hidden"
    >
      {children}
    </Toolbar>,
    ownerDoc.body
  );
}

function sameRange(a: Range | null, b: Range | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}

function TextFloatingToolbar({
  children,
  editableElement,
  showInReadOnly,
}: {
  children: React.ReactNode;
  editableElement: HTMLElement | null;
  showInReadOnly: boolean;
}) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const editorFocused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const yieldState = useFloatingToolbarYielded('desktop');
  const [selectionRange, setSelectionRange] = React.useState<Range | null>(
    null
  );
  const latestSelectionRef = React.useRef<Range | null>(null);
  const lastNonNullSelectionRef = React.useRef<Range | null>(null);
  const [dismissed, setDismissed] = React.useState(false);
  const dismissedRangeRef = React.useRef<Range | null>(null);
  const suppressDismissResetRef = React.useRef(false);
  const suppressTimerRef = React.useRef<
    ReturnType<typeof globalThis.setTimeout> | undefined
  >(undefined);
  const lastDismissSeqRef = React.useRef(yieldState.dismissSeq);
  const [mouseDownOpen, setMouseDownOpen] = React.useState<boolean | null>(
    null
  );
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const [barFocused, setBarFocused] = React.useState(false);
  const barRef = React.useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    if (yieldState.dismissSeq !== lastDismissSeqRef.current) {
      lastDismissSeqRef.current = yieldState.dismissSeq;
      const rangeToDismiss =
        latestSelectionRef.current ?? lastNonNullSelectionRef.current;

      if (rangeToDismiss) {
        dismissedRangeRef.current = rangeToDismiss.cloneRange();
        setDismissed(true);
      }
    }
  }, [yieldState.dismissSeq]);

  React.useEffect(
    () => () => {
      globalThis.clearTimeout(suppressTimerRef.current);
    },
    []
  );

  const ownerDoc =
    editableElement?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);

  // WebKit clears the DOM selection when an owned overlay takes focus, so the overlay or focused bar holds the toolbar.
  const open =
    !yieldState.yielded &&
    (!readOnly || showInReadOnly) &&
    mouseDownOpen !== false &&
    (ownedOverlayOpen ||
      barFocused ||
      (selectionRange !== null && (editorFocused || readOnly) && !dismissed));
  const openStateRef = React.useRef(open);
  const holdSelectionRef = React.useRef(
    barFocused || ownedOverlayOpen || yieldState.dismissActive
  );

  React.useEffect(() => {
    openStateRef.current = open;
  }, [open]);

  useIsomorphicLayoutEffect(() => {
    holdSelectionRef.current =
      barFocused || ownedOverlayOpen || yieldState.dismissActive;
  }, [barFocused, ownedOverlayOpen, yieldState.dismissActive]);

  React.useEffect(() => {
    const doc = ownerDoc;

    if (!doc) return undefined;

    const NodeCtor = doc.defaultView?.Node ?? Node;
    const trackFocus = (event: FocusEvent) => {
      const next =
        event.type === 'focusin' ? event.target : event.relatedTarget;

      setBarFocused(
        next instanceof NodeCtor && !!barRef.current?.contains(next)
      );
    };

    doc.addEventListener('focusin', trackFocus, true);
    doc.addEventListener('focusout', trackFocus, true);

    return () => {
      doc.removeEventListener('focusin', trackFocus, true);
      doc.removeEventListener('focusout', trackFocus, true);
    };
  }, [ownerDoc]);

  React.useEffect(() => {
    const editable = editableElement ?? editableRef.current;
    const doc = editable?.ownerDocument;

    if (!editable || !doc) return undefined;

    const readSelection = () => {
      const root = editable.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in root ? root.getSelection() : doc.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const next =
        range &&
        !range.collapsed &&
        selection?.toString() &&
        editable.contains(range.startContainer) &&
        editable.contains(range.endContainer)
          ? range
          : null;
      const same =
        latestSelectionRef.current === null
          ? next === null
          : sameRange(latestSelectionRef.current, next);

      if (!same) {
        const cloned = next ? next.cloneRange() : null;

        latestSelectionRef.current = cloned;
        if (cloned) {
          lastNonNullSelectionRef.current = cloned;
        } else if (
          !holdSelectionRef.current &&
          !suppressDismissResetRef.current
        ) {
          lastNonNullSelectionRef.current = null;
        }
        setSelectionRange(cloned);

        if (suppressDismissResetRef.current) {
          if (cloned) {
            dismissedRangeRef.current = cloned;
          }
        } else if (!cloned || !sameRange(dismissedRangeRef.current, cloned)) {
          dismissedRangeRef.current = null;
          setDismissed(false);
        }
      }
    };
    const onMouseUp = () => {
      readSelection();
      setMouseDownOpen(null);
    };
    const onMouseDown = () => {
      setMouseDownOpen(openStateRef.current);
      if (!latestSelectionRef.current && !suppressDismissResetRef.current) {
        dismissedRangeRef.current = null;
        setDismissed(false);
      }
    };

    doc.addEventListener('mouseup', onMouseUp);
    doc.addEventListener('mousedown', onMouseDown);
    doc.addEventListener('selectionchange', readSelection);
    readSelection();

    return () => {
      doc.removeEventListener('mouseup', onMouseUp);
      doc.removeEventListener('mousedown', onMouseDown);
      doc.removeEventListener('selectionchange', readSelection);
    };
  }, [editableElement, editableRef]);

  if (!open) return null;

  return (
    <PositionedFloatingToolbar
      barFocused={barFocused}
      barRef={barRef}
      ownedOverlayOpen={ownedOverlayOpen}
      ownerDoc={ownerDoc}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          const el = barRef.current;
          const doc = el?.ownerDocument;
          const NodeCtor = doc?.defaultView?.Node ?? Node;
          const returningFocus =
            !!el &&
            !!doc &&
            doc.activeElement instanceof NodeCtor &&
            el.contains(doc.activeElement);

          dismissedRangeRef.current =
            latestSelectionRef.current?.cloneRange() ??
            selectionRange?.cloneRange() ??
            lastNonNullSelectionRef.current?.cloneRange() ??
            null;
          setDismissed(true);
          setBarFocused(false);

          if (returningFocus) {
            // Focus restoration re-exports the editor selection synchronously or on the next selectionchange tick.
            suppressDismissResetRef.current = true;
            globalThis.clearTimeout(suppressTimerRef.current);
            editor.api.dom.focus();
            suppressTimerRef.current = globalThis.setTimeout(() => {
              suppressDismissResetRef.current = false;
              suppressTimerRef.current = undefined;
            }, 0);
          }

          return;
        }

        suppressDismissResetRef.current = false;
        dismissedRangeRef.current = null;
        setDismissed(false);
      }}
      onOverlayOpenChange={setOwnedOverlayOpen}
    >
      {children}
    </PositionedFloatingToolbar>
  );
}

// The bar renders in the body, so only this box keeps it off a sidebar or
// drawer beside the editor. The viewport still bounds it vertically.
function readCanvasBoundary(canvas: HTMLElement) {
  const view = canvas.ownerDocument.defaultView;

  if (!view) return undefined;

  const { left, right } = canvas.getBoundingClientRect();
  const x = Math.max(0, left);

  return {
    height: view.innerHeight,
    width: Math.max(0, Math.min(view.innerWidth, right) - x),
    x,
    y: 0,
  };
}

function PositionedFloatingToolbar({
  barFocused,
  barRef,
  children,
  onOpenChange,
  onOverlayOpenChange,
  ownedOverlayOpen,
  ownerDoc,
}: {
  barFocused: boolean;
  barRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
  onOpenChange: (open: boolean) => void;
  onOverlayOpenChange: (open: boolean) => void;
  ownedOverlayOpen: boolean;
  ownerDoc: Document | null;
}) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const [floatingEl, setFloatingEl] = React.useState<HTMLElement | null>(null);
  const [canvasEl, setCanvasEl] = React.useState<HTMLElement | null>(null);
  const [canvasWidth, setCanvasWidth] = React.useState<number | null>(null);
  const geometry = useSelectionGeometry({ editableRef });
  const lastGeometryRef = React.useRef<RangeGeometry | null>(null);
  const [heldGeometry, setHeldGeometry] = React.useState<RangeGeometry | null>(
    null
  );
  const holdPosition = ownedOverlayOpen || barFocused;

  useIsomorphicLayoutEffect(() => {
    if (geometry) {
      lastGeometryRef.current = geometry;
    }
    if (holdPosition) {
      const next = geometry ?? lastGeometryRef.current;

      setHeldGeometry((prev) => (prev === next ? prev : next));
    } else {
      setHeldGeometry((prev) => (prev === null ? prev : null));
    }
  }, [geometry, holdPosition]);

  useIsomorphicLayoutEffect(() => {
    const editable = editableRef.current;
    const next =
      editable?.closest<HTMLElement>('[data-slot="editor-container"]') ??
      editable;

    if (next !== canvasEl) setCanvasEl(next);
  });

  const activeGeometry = geometry ?? (holdPosition ? heldGeometry : null);
  const floating = useFloatingRect(activeGeometry, {
    hideWhenClipped: !holdPosition,
    open: true,
    middleware: [
      offset(8),
      flip({ fallbackPlacements: ['bottom'], padding: 12 }),
      shift(
        () => ({
          boundary: canvasEl ? readCanvasBoundary(canvasEl) : undefined,
          crossAxis: true,
          padding: 8,
        }),
        [canvasEl]
      ),
    ],
    placement: 'top',
    strategy: 'fixed',
    onOpenChange,
  });
  const { update } = floating;

  // Opening or closing a sidebar or drawer resizes the canvas while the text
  // stays put, so the bar is placed again inside the new canvas.
  React.useEffect(() => {
    const view = canvasEl?.ownerDocument.defaultView;

    if (!canvasEl || !view?.ResizeObserver) return undefined;

    const observer = new view.ResizeObserver(() => {
      setCanvasWidth(readCanvasBoundary(canvasEl)?.width ?? null);
      update();
    });

    observer.observe(canvasEl);

    return () => observer.disconnect();
  }, [canvasEl, update]);
  const dismiss = useDismiss(floating.context, {
    escapeKey: !ownedOverlayOpen,
    outsidePress: (event) => {
      const ElementCtor =
        floating.elements.floating?.ownerDocument.defaultView?.Element;
      return (
        !ElementCtor ||
        !(event.target instanceof ElementCtor) ||
        !event.target.closest('[class~="ignore-click-outside/toolbar"]')
      );
    },
  });
  const { getFloatingProps } = useInteractions([dismiss]);
  const ref = useComposedRef(floating.refs.setFloating, setFloatingEl, barRef);

  useToolbarKeyboardShortcut(floatingEl, 'floating', {
    onEscape: () => onOpenChange(false),
    overlayOpen: ownedOverlayOpen,
  });

  useIsomorphicLayoutEffect(() => {
    const el = floatingEl;

    if (!el) return undefined;

    return () => {
      const doc = el.ownerDocument;
      const NodeCtor = doc.defaultView?.Node ?? Node;

      if (
        doc.activeElement instanceof NodeCtor &&
        el.contains(doc.activeElement)
      ) {
        editor.api.dom.focus();
      }
    };
  }, [editor, floatingEl]);

  if (!ownerDoc?.body) return null;

  // A scrolling editor container clips absolute descendants, so the bar renders in the body.
  return createPortal(
    <Toolbar
      {...getFloatingProps()}
      ref={ref}
      aria-label="Formatting toolbar"
      data-editor-keep-selection-visible=""
      data-slot="floating-toolbar"
      onOverlayOpenChange={onOverlayOpenChange}
      style={{
        ...floating.style,
        maxWidth:
          canvasWidth === null
            ? undefined
            : `min(${Math.max(0, canvasWidth - 16)}px, calc(100vw - 1rem))`,
      }}
      className="fixed z-50 no-scrollbar flex w-fit max-w-[calc(100vw-1rem)] animate-none items-center overflow-x-auto rounded-lg border border-border bg-popover p-1 whitespace-nowrap opacity-100 shadow-md transition-none [scrollbar-width:none] print:hidden [&::-webkit-scrollbar]:hidden"
    >
      {children}
    </Toolbar>,
    ownerDoc.body
  );
}
