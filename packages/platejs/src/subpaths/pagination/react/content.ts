import React, {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../../core';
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
import { useOptionalEditor } from '../../../react/controller';
import { useEditableRef } from '../../../react/refs';
import { usePageLayout } from './hooks';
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
      const props = child.props as Readonly<Record<string, unknown>> | null;
      if (props && typeof props['data-editor-root'] === 'string') {
        found = props['data-editor-root'];
        return;
      }
      if (props && 'children' in props && props.children !== undefined) {
        const nested = resolveWrappedRootKey(
          props.children as ReactNode,
          null,
          depth + 1
        );
        if (nested) found = nested;
      }
    });
    if (found !== null) return found;
  }
  return editor ? (editor.state.root ?? 'main') : '';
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
      let pageOrdinal = 1;
      for (const item of page.footnotes ?? []) {
        ordinals.set(item.id, pageOrdinal);
        pageOrdinal += 1;
      }
    }
    setPagedFootnoteOrdinals(editor, ordinals);
    return undefined;
  }, [editor, enabled, layout]);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    return () => {
      setPagedFootnoteOrdinals(editor, null);
    };
  }, [editor]);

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

  const needsEnabledStore = enabled === undefined && isPaginatedRoot;
  const subscribeEnabledStore = useCallback(
    (onStoreChange: () => void) =>
      needsEnabledStore
        ? subscribePaginationPluginStore(editor, onStoreChange)
        : NOOP,
    [editor, needsEnabledStore]
  );
  const readEnabledSnapshot = useCallback(
    () =>
      needsEnabledStore ? readPaginationPluginState(editor).enabled : true,
    [editor, needsEnabledStore]
  );
  const storeEnabled = useSyncExternalStore(
    subscribeEnabledStore,
    readEnabledSnapshot,
    readEnabledSnapshot
  );
  const effectiveEnabled = enabled ?? storeEnabled;

  useIsomorphicLayoutEffect(() => {
    if (!editor || !isPaginatedRoot) return undefined;
    setPagedFootnoteHostActive(editor, effectiveEnabled);
    return () => {
      setPagedFootnoteHostActive(editor, false);
    };
  }, [editor, effectiveEnabled, isPaginatedRoot]);

  if (!isPaginatedRoot) {
    return React.createElement(React.Fragment, null, children);
  }

  const effectiveFlow =
    flow ?? (editor ? resolveContributedPaginationFlow(editor) : undefined);
  const contributedFootnotesRenderer =
    renderFootnotes === undefined && editor
      ? resolveContributedFootnotesRenderer(editor)
      : undefined;
  const effectiveRenderFootnotes =
    renderFootnotes ??
    (contributedFootnotesRenderer
      ? (fnProps: PaginationRenderFootnotesProps) =>
          contributedFootnotesRenderer({
            footnotes: fnProps.footnotes,
            pageCount: fnProps.pageCount,
            pageIndex: fnProps.page.index,
            rect: fnProps.rect,
            sectionIndex: fnProps.sectionIndex,
            sectionPageIndex: fnProps.sectionPageIndex,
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
