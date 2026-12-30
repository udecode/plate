'use client';

import {
  type FlipOptions,
  type Middleware,
  type UseFloatingOptions,
  type UseFloatingReturn,
  type VirtualElement,
  detectOverflow,
  flip,
  getOverflowAncestors,
  shift,
  size,
  useFloating,
} from '@floating-ui/react';
import { getEditableElement } from 'platejs/dom';
import { type RangeGeometry, useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import {
  resolveOverlayPortalContainer,
  softKeyboardUp,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import { observeResize } from '@/registry/lib/resize-observer';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export const VISUAL_VIEWPORT_PADDING_PX = 16;

export function readEditorMobileInsetBottom(
  doc: Document | null | undefined
): number {
  const view = doc?.defaultView;
  const root = doc?.documentElement;

  if (!view || !root) return 0;

  const raw = view
    .getComputedStyle(root)
    .getPropertyValue('--editor-mobile-inset-bottom')
    .trim();

  if (!raw) return 0;

  const parsed = Number.parseFloat(raw);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function visualViewportClampMiddleware({
  enabled = true,
  padding = VISUAL_VIEWPORT_PADDING_PX,
}: {
  enabled?: boolean;
  padding?: number;
} = {}): Middleware {
  return {
    fn: async (state) => {
      if (!enabled) {
        return { data: { clampedDeltaY: 0 } };
      }

      const doc = state.elements.floating.ownerDocument;
      const mobileInsetBottom = readEditorMobileInsetBottom(doc);

      if (!softKeyboardUp(doc) && mobileInsetBottom <= 0) {
        return { data: { clampedDeltaY: 0 } };
      }

      const overflow = await detectOverflow(state, {
        padding: {
          bottom: padding + mobileInsetBottom,
          left: padding,
          right: padding,
          top: padding,
        },
        rootBoundary: 'viewport',
      });
      let nextY = state.y;

      if (overflow.bottom > 0) {
        nextY -= overflow.bottom;
      }
      if (overflow.top > 0) {
        nextY += overflow.top;
      }

      const minY = state.y + overflow.top;

      if (nextY < minY) {
        nextY = minY;
      }

      return {
        data: { clampedDeltaY: state.y - nextY },
        y: nextY,
      };
    },
    name: 'visualViewportClamp',
  };
}

export type UseFloatingRectOptions = Omit<
  UseFloatingOptions,
  'elements' | 'whileElementsMounted'
> & {
  /** Anchor element used for cross-realm portal resolution, canvas lookup, and Floating UI contextElement. Defaults to the mounted editable. */
  anchor?: Element | null;
  /** Keep the popup clear of the mobile on-screen keyboard and publish `--floating-available-height`. Default: false. */
  avoidKeyboard?: boolean;
  /** Clamp horizontal shift and maxWidth to the editor container ('canvas') or leave unbounded ('viewport'). Default: 'viewport'. */
  boundary?: 'canvas' | 'viewport';
  /** Optional editor container override when boundary is 'canvas'. */
  canvas?: HTMLElement | null;
  /** Hide the popup while none of its text is in view. Default: true. */
  hideWhenClipped?: boolean;
  /** Allow cross-axis shifting when boundary is 'canvas'. Default: false. */
  shiftCrossAxis?: boolean;
};

export type UseFloatingRectReturn = Omit<
  UseFloatingReturn<VirtualElement>,
  'floatingStyles' | 'isPositioned'
> & {
  /** Resolved ShadowRoot, modal dialog, or ownerDocument.body portal target (null during SSR). */
  portalRoot: Element | DocumentFragment | null;
  shown: boolean;
  style: React.CSSProperties;
};

const HIDDEN_RECT = Object.freeze({
  bottom: -9999,
  height: 0,
  left: -9999,
  right: -9999,
  top: -9999,
  width: 0,
  x: -9999,
  y: -9999,
});

const canvasTokens = new WeakMap<Element, number>();
let nextCanvasToken = 1;

function getCanvasToken(canvas: Element | null): number | null {
  if (!canvas) return null;

  let token = canvasTokens.get(canvas);

  if (token === undefined) {
    token = nextCanvasToken;
    nextCanvasToken += 1;
    canvasTokens.set(canvas, token);
  }

  return token;
}

function getFlatTreeParent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;

  const root = element.getRootNode();
  const view = element.ownerDocument?.defaultView;

  if (view && root instanceof view.ShadowRoot) return root.host;
  if (root && root.nodeType === 11 && 'host' in root) {
    return (root as ShadowRoot).host;
  }

  return null;
}

function findEditorCanvas(anchor: Element | null): HTMLElement | null {
  if (!anchor) return null;

  const view = anchor.ownerDocument?.defaultView;
  let current: Element | null = anchor;

  while (current) {
    if (current.matches('[data-slot="editor-container"]')) {
      return current as HTMLElement;
    }

    current = getFlatTreeParent(current);
  }

  return view && anchor instanceof view.HTMLElement
    ? anchor
    : anchor.nodeType === 1
      ? (anchor as HTMLElement)
      : null;
}

function isVerticalClipContainer(view: Window, el: HTMLElement): boolean {
  const { overflowY } = view.getComputedStyle(el);

  return (
    overflowY === 'auto' ||
    overflowY === 'scroll' ||
    overflowY === 'overlay' ||
    overflowY === 'hidden' ||
    overflowY === 'clip'
  );
}

function findVerticalClipAncestor(
  view: Window & typeof globalThis,
  el: HTMLElement
): HTMLElement | null {
  let current = getFlatTreeParent(el);

  while (
    current &&
    current !== el.ownerDocument.documentElement &&
    current !== el.ownerDocument.body
  ) {
    if (
      current instanceof view.HTMLElement &&
      isVerticalClipContainer(view, current)
    ) {
      return current;
    }

    current = getFlatTreeParent(current);
  }

  return null;
}

// Body-portaled overlays need the editor container's visible bounds below any
// fixed toolbar so they stay off sidebars, drawers, and top toolbar controls.
// An overflow-visible editor container or a compact composer without an
// editor-container inherits its enclosing vertical clip host so top-placed
// overlays use open room above line 1 instead of flipping downward out of view.
function readCanvasBoundary(canvas: HTMLElement) {
  const view = canvas.ownerDocument?.defaultView;

  if (!view) return undefined;

  const {
    bottom,
    left,
    right,
    top: canvasTop,
  } = canvas.getBoundingClientRect();
  const x = Math.max(0, left);
  const width = Math.max(0, Math.min(view.innerWidth, right) - x);
  const isEditorContainer = canvas.matches('[data-slot="editor-container"]');
  const verticalClip =
    !isEditorContainer || view.getComputedStyle(canvas).overflowY === 'visible'
      ? findVerticalClipAncestor(view, canvas)
      : canvas;
  const clipRect =
    verticalClip && verticalClip !== canvas
      ? verticalClip.getBoundingClientRect()
      : null;
  let y =
    verticalClip === canvas
      ? Math.max(0, canvasTop)
      : clipRect
        ? Math.max(0, clipRect.top)
        : 0;
  const clipBottom = clipRect
    ? Math.min(view.innerHeight, clipRect.bottom)
    : view.innerHeight;

  // Also clear a sticky/top-pinned FixedToolbar nested inside the clip root.
  const innerFixedToolbar = (verticalClip ?? canvas).querySelector<HTMLElement>(
    '[data-slot="fixed-toolbar"]'
  );

  if (innerFixedToolbar) {
    const toolbarRect = innerFixedToolbar.getBoundingClientRect();

    if (
      toolbarRect.height > 0 &&
      toolbarRect.bottom > y &&
      toolbarRect.top <= y + 8 &&
      toolbarRect.bottom < Math.max(bottom, clipBottom)
    ) {
      y = Math.min(view.innerHeight, toolbarRect.bottom);
    }
  }

  return {
    height: Math.max(0, clipBottom - y),
    width,
    x,
    y,
  };
}

export function resolveKeyboardAwareAvailableHeight(
  doc: Document | null | undefined,
  availableHeight: number,
  {
    minHeight = 0,
    minVisualHeight = 120,
    paddingMultiplier = 1,
  }: {
    minHeight?: number;
    minVisualHeight?: number;
    paddingMultiplier?: number;
  } = {}
): number {
  const mobileInsetBottom = readEditorMobileInsetBottom(doc);
  const rawViewportHeight =
    doc?.defaultView?.visualViewport?.height ?? doc?.defaultView?.innerHeight;
  const viewportHeight = rawViewportHeight
    ? Math.max(0, rawViewportHeight - mobileInsetBottom)
    : 0;
  const visualMax = viewportHeight
    ? Math.max(
        minVisualHeight,
        Math.floor(
          viewportHeight - VISUAL_VIEWPORT_PADDING_PX * paddingMultiplier
        )
      )
    : 0;
  const resolved =
    visualMax > 0 && (softKeyboardUp(doc ?? undefined) || mobileInsetBottom > 0)
      ? availableHeight > 0
        ? Math.min(availableHeight, visualMax)
        : visualMax
      : availableHeight;

  return Math.max(minHeight, resolved);
}

/**
 * Dynamic canvas-bounded flip, shift, mobile viewport clamp, and size
 * middleware for range/trigger popovers that stay below topbars and fixed
 * toolbars.
 */
export function createCanvasPopoverMiddleware({
  anchor,
  cssVar = '--popover-available-height',
  padding = 8,
  sizeApply,
}: {
  anchor: Element | null | (() => Element | null);
  cssVar?: string;
  padding?: number;
  sizeApply?: (args: {
    availableHeight: number;
    elements: { floating: HTMLElement };
  }) => void;
}): Middleware[] {
  const resolveCanvas = () =>
    findEditorCanvas(typeof anchor === 'function' ? anchor() : anchor);
  const canvasToken =
    typeof anchor === 'function' ? null : getCanvasToken(resolveCanvas());
  const readBoundary = () => {
    const canvas = resolveCanvas();

    if (!canvas) return undefined;

    const boundary = readCanvasBoundary(canvas);

    return boundary && boundary.width > 0 && boundary.height > 0
      ? boundary
      : undefined;
  };
  const applySize =
    sizeApply ??
    (({
      availableHeight,
      elements,
    }: {
      availableHeight: number;
      elements: { floating: HTMLElement };
    }) => {
      const resolvedHeight = resolveKeyboardAwareAvailableHeight(
        elements.floating.ownerDocument,
        availableHeight
      );

      elements.floating.style.setProperty(cssVar, `${resolvedHeight}px`);
    });

  return [
    flip(
      () => ({
        boundary: readBoundary(),
        padding,
      }),
      [canvasToken, padding]
    ),
    shift(
      () => ({
        boundary: readBoundary(),
        padding,
      }),
      [canvasToken, padding]
    ),
    visualViewportClampMiddleware({ padding }),
    size(
      () => ({
        apply: applySize,
        boundary: readBoundary(),
        padding,
      }),
      [canvasToken, padding]
    ),
  ];
}

/** Position copied UI beside one range. */
export function useFloatingRect(
  geometry: RangeGeometry | null,
  {
    anchor,
    avoidKeyboard = false,
    boundary = 'viewport',
    canvas,
    hideWhenClipped = true,
    middleware,
    shiftCrossAxis = false,
    strategy = 'fixed',
    ...options
  }: UseFloatingRectOptions = {}
): UseFloatingRectReturn {
  const editor = useOptionalEditor();
  const [anchorEl, setAnchorEl] = React.useState<Element | null>(null);
  const [canvasWidth, setCanvasWidth] = React.useState<number | null>(null);

  useIsomorphicLayoutEffect(() => {
    const next = anchor ?? (editor ? getEditableElement(editor) : null);

    if (next !== anchorEl) setAnchorEl(next);
  });

  const resolvedAnchor = anchor ?? anchorEl;
  const canvasEl =
    boundary === 'canvas' ? (canvas ?? findEditorCanvas(resolvedAnchor)) : null;
  const canvasElRef = React.useRef<HTMLElement | null>(canvasEl);

  useIsomorphicLayoutEffect(() => {
    canvasElRef.current = canvasEl;
    if (boundary !== 'canvas' || !canvasEl) {
      setCanvasWidth((prev) => (prev === null ? prev : null));

      return;
    }

    const nextWidth = readCanvasBoundary(canvasEl)?.width ?? null;

    setCanvasWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }, [boundary, canvasEl]);

  const rect = geometry?.boundingRect ?? null;
  const open = options.open !== false;
  const positioned = open && rect !== null;
  const [anchorEpoch, setAnchorEpoch] = React.useState(0);
  const anchorEpochRef = React.useRef(anchorEpoch);
  const wasPositionedRef = React.useRef(positioned);
  const rectRef = React.useRef(rect ?? HIDDEN_RECT);
  const anchorRef = React.useRef<Element | null>(resolvedAnchor);

  useIsomorphicLayoutEffect(() => {
    anchorRef.current = resolvedAnchor;
  }, [resolvedAnchor]);

  const virtualRef = React.useRef<VirtualElement>({
    get contextElement() {
      return anchorRef.current ?? undefined;
    },
    getBoundingClientRect: () => ({
      ...rectRef.current,
      x: rectRef.current.left,
      y: rectRef.current.top,
    }),
  });

  const composedMiddleware = React.useMemo(() => {
    const list = (middleware ?? []).filter(Boolean) as Middleware[];
    const beforeHide: Middleware[] = [];
    const trailingHide: Middleware[] = [];
    const canvasToken = getCanvasToken(canvasEl);

    for (const item of list) {
      if (item.name === 'hide') {
        trailingHide.push(item);
      } else if (boundary === 'canvas' && item.name === 'flip') {
        const rawOption = Array.isArray(item.options)
          ? item.options[0]
          : item.options;
        const rawDeps =
          Array.isArray(item.options) && Array.isArray(item.options[1])
            ? item.options[1]
            : undefined;

        beforeHide.push(
          flip(
            (state) => {
              const resolved = (
                typeof rawOption === 'function' ? rawOption(state) : rawOption
              ) as FlipOptions | undefined;

              return {
                ...resolved,
                boundary:
                  resolved?.boundary ??
                  (canvasEl ? readCanvasBoundary(canvasEl) : undefined),
              };
            },
            rawDeps ? [canvasToken, ...rawDeps] : [canvasToken, rawOption]
          )
        );
      } else {
        beforeHide.push(item);
      }
    }

    const extras: Middleware[] = [];

    if (boundary === 'canvas') {
      extras.push(
        shift(
          () => ({
            boundary: canvasEl ? readCanvasBoundary(canvasEl) : undefined,
            crossAxis: shiftCrossAxis,
            padding: 8,
          }),
          [canvasToken, shiftCrossAxis]
        )
      );
    }

    if (avoidKeyboard) {
      extras.push(visualViewportClampMiddleware({ enabled: true }));
      extras.push(
        size({
          apply: ({ availableHeight, elements }) => {
            const resolvedHeight = resolveKeyboardAwareAvailableHeight(
              elements.floating.ownerDocument,
              availableHeight,
              {
                minHeight: 120,
                minVisualHeight: 0,
                paddingMultiplier: 2,
              }
            );

            elements.floating.style.setProperty(
              '--floating-available-height',
              `${Math.floor(resolvedHeight)}px`
            );
          },
        })
      );
    }

    const anchorTokenMiddleware: Middleware = {
      fn: () => ({ data: { epoch: anchorEpochRef.current } }),
      name: 'floatingRectAnchor',
    };

    return [...beforeHide, ...extras, ...trailingHide, anchorTokenMiddleware];
  }, [avoidKeyboard, boundary, canvasEl, middleware, shiftCrossAxis]);

  const { floatingStyles, isPositioned, ...floating } =
    useFloating<VirtualElement>({
      ...options,
      middleware: composedMiddleware,
      open,
      strategy,
    });
  const { elements, middlewareData, refs, update } = floating;

  useIsomorphicLayoutEffect(() => {
    const wasPositioned = wasPositionedRef.current;

    wasPositionedRef.current = positioned;
    rectRef.current = rect ?? HIDDEN_RECT;
    refs.setReference(rect ? virtualRef.current : null);

    if (wasPositioned && !positioned) {
      const nextEpoch = anchorEpochRef.current + 1;

      anchorEpochRef.current = nextEpoch;
      setAnchorEpoch(nextEpoch);

      return;
    }

    anchorEpochRef.current = anchorEpoch;
    if (positioned) update();
  }, [anchorEpoch, positioned, rect, refs, update]);

  React.useEffect(() => {
    if (!avoidKeyboard) return undefined;

    return watchViewport(resolvedAnchor?.ownerDocument);
  }, [avoidKeyboard, resolvedAnchor]);

  const syncCanvasWidth = React.useCallback(() => {
    const target = canvasElRef.current;

    if (!target) return;

    const nextWidth = readCanvasBoundary(target)?.width ?? null;

    setCanvasWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }, []);

  useContainerMoves(
    elements.floating,
    update,
    rectRef,
    canvasEl,
    syncCanvasWidth
  );

  const portalRoot = React.useMemo(
    () => resolveOverlayPortalContainer(resolvedAnchor),
    [resolvedAnchor]
  );

  const measuredEpoch =
    (middlewareData.floatingRectAnchor as { epoch?: number } | undefined)
      ?.epoch ?? -1;
  const textHidden =
    (hideWhenClipped && !geometry?.visible) ||
    middlewareData.hide?.referenceHidden === true;
  const shown =
    positioned && isPositioned && measuredEpoch === anchorEpoch && !textHidden;

  return {
    ...floating,
    portalRoot,
    shown,
    style: {
      ...floatingStyles,
      display: positioned ? undefined : 'none',
      maxWidth:
        boundary === 'canvas' && canvasWidth !== null
          ? `min(${Math.max(0, canvasWidth - 16)}px, calc(100vw - 1rem))`
          : undefined,
      visibility: shown ? undefined : 'hidden',
    },
  };
}

// A scroll or resize of the popup's own container or editor canvas can move the
// bounds while the text stays put, so the geometry publishes nothing and the
// popup is placed again here.
function useContainerMoves(
  popup: HTMLElement | null,
  update: () => void,
  rectRef: React.RefObject<unknown>,
  canvasEl: HTMLElement | null,
  onCanvasMeasure: () => void
) {
  const updateRef = React.useRef(update);
  const measureRef = React.useRef(onCanvasMeasure);

  useIsomorphicLayoutEffect(() => {
    updateRef.current = update;
    measureRef.current = onCanvasMeasure;
  }, [onCanvasMeasure, update]);

  React.useEffect(() => {
    const view =
      popup?.ownerDocument.defaultView ?? canvasEl?.ownerDocument.defaultView;

    if ((!popup && !canvasEl) || !view?.ResizeObserver) return undefined;

    const recheck = () => {
      measureRef.current();
      if (rectRef.current !== HIDDEN_RECT) updateRef.current();
    };
    const resizeTargets = new Set<Element>();
    const listening = new AbortController();
    const options = { passive: true, signal: listening.signal };
    let frame = 0;

    const onScroll = () => {
      if (frame) return;

      const textBefore = rectRef.current;

      frame = view.requestAnimationFrame(() => {
        frame = 0;

        const textMoved = rectRef.current !== textBefore;

        if (!textMoved) recheck();
      });
    };

    if (popup) {
      resizeTargets.add(popup);

      for (const ancestor of getOverflowAncestors(popup)) {
        if (ancestor instanceof view.Element) resizeTargets.add(ancestor);

        ancestor.addEventListener('scroll', onScroll, options);
      }
    }

    if (canvasEl) {
      resizeTargets.add(canvasEl);
    }

    const stopResize = observeResize(resizeTargets, recheck);

    view.addEventListener('resize', recheck, options);
    view.visualViewport?.addEventListener('resize', recheck, options);
    view.visualViewport?.addEventListener('scroll', recheck, options);

    return () => {
      listening.abort();
      stopResize();
      view.cancelAnimationFrame(frame);
    };
  }, [canvasEl, popup, rectRef]);
}
