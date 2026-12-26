import React, {
  type ReactElement,
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { type NodeKey, nodeKey, selectionGet } from '../../../core';
import type { PageLayoutSnapshot } from '../../../pagination';
import { createPortal } from '../../../react/pagination-bridge';
import { useEditableRef, useOptionalEditor } from '../../../react/primitives';
import { usePageLayout, usePageOfBlock, useResolvedEditableRef } from './hooks';
import {
  acquireHostPageBoxStore,
  HOST_PAGE_BOX_STORES,
  type HostPageBoxStore,
  isSamePageBox,
  type PageBoxSubscriber,
} from './page-box-store';
import { PaginationContext } from './stores';
import {
  GET_NULL,
  NOOP,
  type PageBox,
  type PageOverlayProps,
  useIsomorphicLayoutEffect,
  type UsePageBoxOptions,
} from './types';

const resolveConnectedEditable = (
  primary: HTMLElement | null | undefined,
  fallback: HTMLElement | null | undefined
): HTMLElement | null => {
  if (primary?.isConnected) return primary;
  if (fallback?.isConnected) return fallback;
  return primary ?? fallback ?? null;
};

/** Measures viewport geometry and margins for the visible or specified page box. */
export function usePageBox(options?: UsePageBoxOptions): PageBox | null {
  const ctx = useContext(PaginationContext);
  const editor = useOptionalEditor();
  const editorEditableRef = useEditableRef();
  const resolvedEditableRef = useResolvedEditableRef(options?.editableRef);
  const layout = usePageLayout(options?.editableRef);
  const enabled = options?.enabled ?? true;
  const pageTarget = options?.pageIndex ?? 'visible';
  const explicitPageIndex =
    typeof pageTarget === 'number' ? pageTarget : undefined;
  const trackActiveSelection =
    enabled && pageTarget === 'active' && editor !== null;
  const subscribeActiveBlock = useCallback(
    (onStoreChange: () => void) =>
      trackActiveSelection && editor
        ? editor.subscribe((commit) => {
            if (
              commit.selectionChanged ||
              commit.docChanged ||
              commit.sessionSwapped
            ) {
              onStoreChange();
            }
          })
        : NOOP,
    [editor, trackActiveSelection]
  );
  const getActiveBlockKey = useCallback((): NodeKey | null => {
    if (!trackActiveSelection || !editor) return null;
    const selection = selectionGet(editor);
    const topIndex =
      selection?.kind === 'node'
        ? selection.paths[0]?.[0]
        : selection?.focus?.path?.[0];
    return typeof topIndex === 'number'
      ? (nodeKey(editor, [topIndex]) ?? null)
      : null;
  }, [editor, trackActiveSelection]);
  const activeBlockKey = useSyncExternalStore(
    subscribeActiveBlock,
    getActiveBlockKey,
    GET_NULL
  );
  const activeLocation = usePageOfBlock(
    enabled && pageTarget === 'active' ? activeBlockKey : null,
    resolvedEditableRef
  );
  const fallbackPageIndex =
    activeLocation?.pageIndex ?? Math.max(0, (ctx?.visiblePageNumber ?? 1) - 1);
  const targetPageIndex: number | 'visible' =
    pageTarget === 'visible'
      ? 'visible'
      : explicitPageIndex !== undefined
        ? explicitPageIndex
        : fallbackPageIndex;

  const cellRef = useRef<{
    box: PageBox | null;
    listeners: Set<() => void>;
  } | null>(null);

  cellRef.current ??= {
    box: null,
    listeners: new Set(),
  };

  const subscribe = useCallback((listener: () => void) => {
    const cell = cellRef.current;
    if (!cell) return NOOP;
    cell.listeners.add(listener);
    return () => {
      cell.listeners.delete(listener);
    };
  }, []);

  const getSnapshot = useCallback(
    () => (enabled ? (cellRef.current?.box ?? null) : null),
    [enabled]
  );

  const bindingRef = useRef<{
    cleanup: (() => void) | null;
    editable: HTMLElement | null;
    enabled: boolean;
    fallbackPageIndex: number;
    isConnected: boolean;
    layout: PageLayoutSnapshot | null;
    store: HostPageBoxStore | null;
    subscriber: PageBoxSubscriber | null;
    targetPageIndex: number | 'visible';
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;

    const emit = (next: PageBox | null) => {
      if (isSamePageBox(cell.box, next)) return;
      cell.box = next;
      for (const listener of cell.listeners) {
        listener();
      }
    };

    const editable = enabled
      ? resolveConnectedEditable(
          resolvedEditableRef?.current,
          ctx?.hostRef.current ?? editorEditableRef?.current
        )
      : null;
    const isConnected = editable?.isConnected ?? false;
    const prev = bindingRef.current;

    if (
      prev &&
      prev.editable === editable &&
      prev.enabled === enabled &&
      prev.isConnected === isConnected &&
      prev.layout === layout &&
      prev.fallbackPageIndex === fallbackPageIndex &&
      prev.targetPageIndex === targetPageIndex
    ) {
      return;
    }

    if (
      prev &&
      prev.editable === editable &&
      prev.enabled === enabled &&
      prev.isConnected === isConnected &&
      prev.store &&
      prev.subscriber
    ) {
      prev.layout = layout;
      prev.fallbackPageIndex = fallbackPageIndex;
      prev.targetPageIndex = targetPageIndex;
      prev.store.layout = layout;
      prev.subscriber.fallbackPageIndex = fallbackPageIndex;
      prev.subscriber.pageIndex = targetPageIndex;
      prev.store.sync('layout');
      emit(prev.subscriber.lastBox);
      return;
    }

    prev?.cleanup?.();

    if (!enabled || !editable) {
      bindingRef.current = {
        cleanup: null,
        editable: null,
        enabled,
        fallbackPageIndex,
        isConnected: false,
        layout,
        store: null,
        subscriber: null,
        targetPageIndex,
      };
      emit(null);
      return;
    }

    const store = acquireHostPageBoxStore(editable, layout);
    const subscriber: PageBoxSubscriber = {
      fallbackPageIndex,
      lastBox: null,
      notify: emit,
      pageIndex: targetPageIndex,
    };

    store.subscribers.add(subscriber);
    store.layout = layout;

    bindingRef.current = {
      cleanup: () => {
        store.subscribers.delete(subscriber);
        if (store.subscribers.size === 0) {
          store.cleanup();
          HOST_PAGE_BOX_STORES.delete(editable);
        }
      },
      editable,
      enabled,
      fallbackPageIndex,
      isConnected,
      layout,
      store,
      subscriber,
      targetPageIndex,
    };

    store.sync('layout');
    emit(subscriber.lastBox);
  });

  useIsomorphicLayoutEffect(
    () => () => {
      bindingRef.current?.cleanup?.();
      bindingRef.current = null;
    },
    []
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Positions overlay content anchored to a specific page frame or content box. */
export function PageOverlay({
  anchor = 'page',
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef,
  enabled = true,
  pageIndex,
  style,
  ...rest
}: PageOverlayProps): ReactElement | null {
  const targetRef = useResolvedEditableRef(editableRef);
  const box = usePageBox({ editableRef, enabled, pageIndex });
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!enabled || !box?.trapped) {
      setPortalHost((prev) => (prev === null ? prev : null));
      return;
    }
    const nextHost =
      targetRef?.current?.ownerDocument?.body ??
      (typeof document !== 'undefined' ? document.body : null);
    setPortalHost((prev) => (prev === nextHost ? prev : nextHost));
  }, [box?.trapped, enabled, targetRef]);

  if (!enabled || !box) return null;

  const rect =
    anchor === 'content'
      ? box.contentRect
      : anchor === 'visible-content'
        ? (box.visibleContentRect ?? null)
        : anchor === 'visible-page'
          ? (box.visiblePageRect ?? null)
          : box.pageRect;
  if (!rect) return null;

  const content = typeof children === 'function' ? children(box) : children;
  if (content === null || content === undefined) return null;

  const portalTarget = box.trapped
    ? (portalHost ?? (typeof document !== 'undefined' ? document.body : null))
    : null;
  const isPortaled = portalTarget !== null;

  const overlay = React.createElement(
    'div',
    {
      ...rest,
      className,
      'data-page-overlay': 'true',
      'data-page-overlay-anchor': anchor,
      ...(isPortaled ? { 'data-page-overlay-portaled': 'true' } : {}),
      'data-slot': dataSlot,
      style: {
        height: rect.height,
        left: rect.left,
        position: 'fixed',
        top: rect.top,
        width: rect.width,
        ...style,
      },
    },
    content
  );

  return isPortaled ? createPortal(overlay, portalTarget) : overlay;
}
