'use client';

import {
  type PageBox,
  type PageBoxMargins,
  usePageBox as usePlitePageBox,
} from 'plitejs/pagination/react';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  useEditor,
  useEditorEditableElement,
  useEditorSelector,
  type ViewportRect,
} from '../../react/core';
import { usePageOfBlock, useResolvedEditableRef } from './PaginationPlugin';

export type { PageBox, PageBoxMargins };

const FIXED_CONTAIN_RE = /\b(?:content|layout|paint|strict)\b/;
const FIXED_WILL_CHANGE_RE =
  /\b(?:backdrop-filter|filter|perspective|transform)\b/;

/** Options for `usePageBox`. */
export type UsePageBoxOptions = Readonly<{
  /** Target editable ref; defaults to the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`. */
  editableRef?: React.RefObject<HTMLElement | null>;
  /** Suspend observers and return `null` when `false`. Defaults to `true`. */
  enabled?: boolean;
  /**
   * Which page to measure: a zero-based page number pins that page, `'active'`
   * (default) tracks the active selection page (falling back to `0`), and
   * `'visible'` tracks the page with the largest visible overlap in the
   * enclosing scroll area.
   */
  pageIndex?: number | 'active' | 'visible';
}>;

/** Which measured box a `PageOverlay` aligns and bounds itself to. */
export type PageOverlayAnchor =
  | 'content'
  | 'page'
  | 'visible-content'
  | 'visible-page';

/** Props for `PageOverlay`. */
export type PageOverlayProps = Readonly<{
  /** Which box the overlay frame tracks. Defaults to `'visible-content'`. */
  anchor?: PageOverlayAnchor;
  /** Overlay content or render function receiving the live `PageBox`. */
  children: React.ReactNode | ((box: PageBox) => React.ReactNode);
  className?: string;
  /** Optional `data-slot` attribute override. Defaults to `'page-overlay'`. */
  dataSlot?: string;
  /** Target editable ref; defaults to the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`. */
  editableRef?: React.RefObject<HTMLElement | null>;
  /** Suspend measurement and render nothing when `false`. Defaults to `true`. */
  enabled?: boolean;
  /**
   * Which page to anchor to: a zero-based page number pins that page,
   * `'active'` (default) tracks the active selection page (falling back to `0`),
   * and `'visible'` tracks the page with the largest visible overlap in the
   * enclosing scroll area.
   */
  pageIndex?: number | 'active' | 'visible';
  style?: React.CSSProperties;
}> &
  Readonly<Record<`data-${string}`, string | undefined>>;

const isFixedContainingBlock = (element: HTMLElement): boolean => {
  const computed =
    element.ownerDocument.defaultView?.getComputedStyle?.(element);
  const transform = computed?.transform || element.style.transform;

  if (transform && transform !== 'none') return true;

  const perspective = computed?.perspective || element.style.perspective;

  if (perspective && perspective !== 'none') return true;

  const filter = computed?.filter || element.style.filter;

  if (filter && filter !== 'none') return true;

  const backdropFilter =
    computed?.backdropFilter || element.style.backdropFilter;

  if (backdropFilter && backdropFilter !== 'none') return true;

  const contain = computed?.contain || element.style.contain;

  if (contain && FIXED_CONTAIN_RE.test(contain)) return true;

  const willChange = computed?.willChange || element.style.willChange;

  return Boolean(willChange && FIXED_WILL_CHANGE_RE.test(willChange));
};

const hasFixedContainingBlockAncestor = (element: HTMLElement): boolean => {
  const doc = element.ownerDocument;

  for (
    let current: HTMLElement | null = element;
    current && current !== doc.body && current !== doc.documentElement;
    current = current.parentElement
  ) {
    if (isFixedContainingBlock(current)) return true;
  }

  return false;
};

const resolvePortalTarget = (
  element: HTMLElement | null
): Element | DocumentFragment | null => {
  if (!element) return null;

  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const root = element.getRootNode();

  if (view && root instanceof view.ShadowRoot) {
    return root;
  }

  return doc.body ?? null;
};

const resolveConnectedEditable = (
  primary: HTMLElement | null,
  fallback: HTMLElement | null
): HTMLElement | null => {
  if (primary?.isConnected) return primary;
  if (fallback?.isConnected) return fallback;

  return primary ?? fallback;
};

const usePageBoxInternal = (options?: UsePageBoxOptions) => {
  const editor = useEditor();
  const enabled = options?.enabled ?? true;
  const pageTarget = options?.pageIndex ?? 'active';
  const explicitPageIndex =
    typeof pageTarget === 'number' ? pageTarget : undefined;
  const resolvedEditableRef = useResolvedEditableRef(options?.editableRef);
  const fallbackEditable = useEditorEditableElement(editor);

  const activeBlockKey = useEditorSelector(
    (current) => {
      if (!enabled || explicitPageIndex !== undefined) return null;

      return current.read((state) => {
        const selection = state.selection();
        const topIndex = selection?.focus?.path?.[0];

        if (typeof topIndex !== 'number') return null;

        return state.key([topIndex]) ?? null;
      });
    },
    { dependsOn: 'selection' }
  );
  const activeLocation = usePageOfBlock(
    enabled && explicitPageIndex === undefined ? activeBlockKey : null,
    resolvedEditableRef
  );

  const fallbackPageIndex = activeLocation?.pageIndex ?? 0;
  const plitePageIndex: number | 'visible' =
    pageTarget === 'visible'
      ? 'visible'
      : explicitPageIndex !== undefined
        ? explicitPageIndex
        : fallbackPageIndex;

  const box = usePlitePageBox(resolvedEditableRef, {
    enabled,
    fallbackEditable,
    fallbackPageIndex,
    pageIndex: plitePageIndex,
  });

  return { box, fallbackEditable, resolvedEditableRef };
};

/**
 * Subscribe reactively to the rendered viewport `PageBox` (sheet rect, inner
 * content-box rect, visible clipped rects, and effective zoom scale) of the
 * active or requested page. Works in both paged and pageless mode, updating on
 * pagination layout commits, container resizes, ancestor CSS zoom transforms,
 * scroll, and selection page changes.
 */
export function usePageBox(options?: UsePageBoxOptions): PageBox | null {
  return usePageBoxInternal(options).box;
}

const selectAnchorRect = (
  box: PageBox,
  anchor: PageOverlayAnchor
): ViewportRect | null => {
  switch (anchor) {
    case 'content': {
      return box.contentRect;
    }
    case 'page': {
      return box.pageRect;
    }
    case 'visible-page': {
      return box.visiblePageRect;
    }
    default: {
      return box.visibleContentRect;
    }
  }
};

/**
 * Zoom-invariant overlay slot anchored to a page's rendered content box or
 * sheet box. Portals automatically to `ShadowRoot` or `ownerDocument.body`
 * whenever an ancestor creates a `position: fixed` containing-block trap (such
 * as `transform: scale(effectiveZoom)`), keeping children at unscaled 1:1 CSS
 * pixels and bounded strictly within the chosen page box. Renders inline when
 * no fixed-containing-block trap exists so multi-editor scopes stay intact.
 */
export function PageOverlay({
  anchor = 'visible-content',
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef,
  enabled = true,
  pageIndex,
  style,
  ...dataProps
}: PageOverlayProps): React.ReactNode {
  const { box, fallbackEditable, resolvedEditableRef } = usePageBoxInternal({
    editableRef,
    enabled,
    pageIndex,
  });
  const overlayRef = useRef<HTMLDivElement>(null);
  const mountParentRef = useRef<HTMLElement | null>(null);
  const [activePortalTarget, setActivePortalTarget] = useState<
    Element | DocumentFragment | null
  >(null);

  useLayoutEffect(() => {
    const updateTarget = (next: Element | DocumentFragment | null) => {
      setActivePortalTarget((current) => (current === next ? current : next));
    };

    if (!enabled || !box) {
      updateTarget(null);

      return undefined;
    }

    if (box.trapped) {
      const editable = resolveConnectedEditable(
        resolvedEditableRef.current,
        fallbackEditable
      );

      updateTarget(resolvePortalTarget(editable));

      return undefined;
    }

    const node = overlayRef.current;
    const mountParent = mountParentRef.current?.isConnected
      ? mountParentRef.current
      : (node?.parentElement ?? null);

    if (!mountParent) {
      updateTarget(null);

      return undefined;
    }
    if (!activePortalTarget && node?.parentElement) {
      mountParentRef.current = node.parentElement;
    }

    const checkSelfTrap = () => {
      const origin = mountParentRef.current?.isConnected
        ? mountParentRef.current
        : mountParent;

      updateTarget(
        hasFixedContainingBlockAncestor(origin)
          ? resolvePortalTarget(origin)
          : null
      );
    };

    checkSelfTrap();

    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(checkSelfTrap)
        : null;

    if (mutationObserver) {
      const doc = mountParent.ownerDocument;

      for (
        let parent: HTMLElement | null = mountParent;
        parent && parent !== doc.body && parent !== doc.documentElement;
        parent = parent.parentElement
      ) {
        mutationObserver.observe(parent, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }

    return () => {
      mutationObserver?.disconnect();
    };
  }, [activePortalTarget, box, enabled, fallbackEditable, resolvedEditableRef]);

  if (!enabled || !box) return null;

  const rect = selectAnchorRect(box, anchor);

  if (!rect || rect.width <= 0 || rect.height <= 0) return null;

  const content = typeof children === 'function' ? children(box) : children;

  if (content === null || content === undefined || content === false) {
    return null;
  }

  const overlay = (
    <div
      {...dataProps}
      className={className}
      data-page-overlay-anchor={anchor}
      data-page-overlay-index={String(box.pageIndex)}
      data-page-overlay-mode={box.mode}
      data-page-overlay-portaled={activePortalTarget ? 'true' : undefined}
      data-slot={dataSlot}
      ref={overlayRef}
      style={{
        ...style,
        height: rect.height,
        left: rect.left,
        pointerEvents: style?.pointerEvents ?? 'none',
        position: 'fixed',
        top: rect.top,
        width: rect.width,
      }}
    >
      {content}
    </div>
  );

  return activePortalTarget
    ? createPortal(overlay, activePortalTarget)
    : overlay;
}
