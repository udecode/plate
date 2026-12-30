import React, {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../../core';
import { mountedOf } from '../../../dom';
import {
  resolveContributedFootnotesRenderer,
  resolveContributedPaginationFlow,
  setPagedFootnoteHostActive,
  setPagedFootnoteOrdinals,
} from '../../../pagination/footnote-host';
import {
  readPaginationPluginState,
  subscribePaginationPluginStore,
} from '../../../pagination/plugin-state';
import { useOptionalEditor } from '../../../react/context';
import { usePageLayout } from './hooks';
import { useEditableRef } from './pagination-layout.internal';
import { PaginationContentNestingContext } from './stores';
import { PaginationSurface } from './surface';
import {
  NOOP,
  type PaginationContentProps,
  type PaginationRenderFootnotesProps,
  useIsomorphicLayoutEffect,
} from './types';

function resolveWrappedRootKey(
  children: ReactNode,
  editor: Editor | null,
  depth = 0
): string {
  if (depth < 8) {
    let found: string | null = null;
    React.Children.forEach(children, (child) => {
      if (found !== null || !React.isValidElement(child)) return;
      const p = child.props as Readonly<Record<string, unknown>> | null;
      const rootKey = p?.['data-editor-root'] ?? p?.root;
      if (typeof rootKey === 'string') {
        found = rootKey;
      } else if (p && 'children' in p && p.children !== undefined) {
        const nested = resolveWrappedRootKey(
          p.children as ReactNode,
          null,
          depth + 1
        );
        if (nested) found = nested;
      }
    });
    if (found !== null) return found;
  }
  return editor ? (mountedOf(editor)?.root ?? 'main') : '';
}

function PaginationFootnoteOrdinalsBridge({
  editableRef,
  enabled,
}: Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  enabled: boolean;
}>): null {
  const editor = useOptionalEditor();
  const layout = usePageLayout(editableRef);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    if (!enabled || !layout) {
      setPagedFootnoteOrdinals(editor, null);
      return undefined;
    }
    const ordinals = new Map<string, number>();
    for (const page of layout.pages) {
      let ord = 1;
      for (const item of page.footnotes ?? []) {
        ordinals.set(item.id, ord);
        ord += 1;
      }
    }
    setPagedFootnoteOrdinals(editor, ordinals);
    return undefined;
  }, [editor, enabled, layout]);

  useIsomorphicLayoutEffect(
    () => (editor ? () => setPagedFootnoteOrdinals(editor, null) : undefined),
    [editor]
  );
  return null;
}

/** Wraps editor content inside a paginated layout host and manages page slicing. */
export function PaginationContent({
  budget,
  children,
  className,
  enabled,
  fitToContainer = false,
  flow,
  matchRoot,
  page,
  printPageRule,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
  ...props
}: PaginationContentProps): ReactElement {
  const editor = useOptionalEditor();
  const editableRef = useEditableRef();
  const alreadyNested = useContext(PaginationContentNestingContext);
  const currentRoot = resolveWrappedRootKey(children, editor) || 'main';
  const isPaginatedRoot =
    !alreadyNested &&
    (matchRoot ? matchRoot(currentRoot) : currentRoot === 'main');

  const needsStore = enabled === undefined && isPaginatedRoot;
  const subscribe = useCallback(
    (onChange: () => void) =>
      needsStore ? subscribePaginationPluginStore(editor, onChange) : NOOP,
    [editor, needsStore]
  );
  const readEnabled = useCallback(
    () => (needsStore ? readPaginationPluginState(editor).enabled : true),
    [editor, needsStore]
  );
  const storeEnabled = useSyncExternalStore(
    subscribe,
    readEnabled,
    readEnabled
  );
  const effectiveEnabled = enabled ?? storeEnabled;

  useIsomorphicLayoutEffect(() => {
    if (!editor || !isPaginatedRoot) return undefined;
    setPagedFootnoteHostActive(editor, effectiveEnabled);
    return () => setPagedFootnoteHostActive(editor, false);
  }, [editor, effectiveEnabled, isPaginatedRoot]);

  if (!isPaginatedRoot) {
    return React.createElement(React.Fragment, null, children);
  }

  const effectiveFlow =
    flow ?? (editor ? resolveContributedPaginationFlow(editor) : undefined);
  const contributedFn =
    renderFootnotes === undefined && editor
      ? resolveContributedFootnotesRenderer(editor)
      : undefined;
  const effectiveRenderFootnotes =
    renderFootnotes ??
    (contributedFn
      ? (p: PaginationRenderFootnotesProps) =>
          contributedFn({
            footnotes: p.footnotes,
            pageCount: p.pageCount,
            pageIndex: p.page.index,
            rect: p.rect,
            sectionIndex: p.sectionIndex,
            sectionPageIndex: p.sectionPageIndex,
          }) as ReactNode
      : undefined);

  return React.createElement(
    PaginationContentNestingContext.Provider,
    { value: true },
    React.createElement(PaginationFootnoteOrdinalsBridge, {
      editableRef,
      enabled: effectiveEnabled,
    }),
    React.createElement(
      PaginationSurface,
      {
        ...props,
        budget,
        className,
        'data-pagination-content': 'true',
        editableRef,
        enabled,
        fitToContainer,
        flow: effectiveFlow,
        page,
        printPageRule,
        renderFooter,
        renderFootnotes: effectiveRenderFootnotes,
        renderHeader,
        renderPage,
        style,
      },
      children
    )
  );
}
