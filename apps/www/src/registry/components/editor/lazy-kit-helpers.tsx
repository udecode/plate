'use client';

import {
  type Block,
  definePlugin,
  type Editor,
  elementOf,
  ends,
  hasEdits,
  insertBlocks,
  isCollapsed,
  isElementNode,
  keymap,
  type NodeJSON,
  pluginElementType,
  rangeOf,
  selectionOf,
  span,
  type Transaction,
} from 'platejs';
import { getEditableElement } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { TablePlugin } from 'platejs/table/react';
import * as React from 'react';

export type LazyComponentLoader = <T extends React.ComponentType<any>>(
  loader: () => Promise<{ default: T }>
) => React.LazyExoticComponent<T>;

/**
 * Memoizes a dynamic import promise and clears the cache on rejection so a
 * transient chunk failure can be retried instead of staying permanently failed.
 */
export function createRetryableLoader<T>(
  load: () => Promise<T>
): () => Promise<T> {
  let pending: Promise<T> | null = null;

  return () => {
    if (!pending) {
      pending = load().catch((error: unknown) => {
        pending = null;
        throw error;
      });
    }

    return pending;
  };
}

/**
 * Latches `true` once `active` becomes `true`, without render-phase `setState`.
 */
export function useLatch(active: boolean): boolean {
  const [store] = React.useState(() => {
    let latched = active;
    const listeners = new Set<() => void>();

    return {
      get: () => latched,
      latch: () => {
        if (latched) return;
        latched = true;
        for (const listener of listeners) listener();
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  const latched = React.useSyncExternalStore(
    store.subscribe,
    store.get,
    store.get
  );

  React.useEffect(() => {
    if (active) store.latch();
  }, [active, store]);

  return latched || active;
}

export function lazyElement<P extends EditorElementProps<any>>(
  load: () => Promise<{ default: React.ComponentType<P> }>,
  fallback: (props: P) => React.ReactNode,
  lazy: LazyComponentLoader = React.lazy
): React.ComponentType<P> {
  const Lazy = lazy(load);

  return function LazyElementShell(props: P) {
    return (
      <React.Suspense fallback={fallback(props)}>
        <Lazy {...props} />
      </React.Suspense>
    );
  };
}

export const barFallback = <P extends EditorElementProps<any>>(
  outerClass: string,
  barClass: string
) =>
  function BarFallback(props: P) {
    return (
      <EditorElement {...props} className={outerClass}>
        <div className={barClass} contentEditable={false} />
        {props.children}
      </EditorElement>
    );
  };

export const boxFallback = <P extends EditorElementProps<any>>(
  className: string
) =>
  function BoxFallback(props: P) {
    return (
      <EditorElement {...props} className={className}>
        {props.children}
      </EditorElement>
    );
  };

export const COMMENT_DECORATION_ATTRIBUTES: Readonly<Record<string, string>> = {
  className:
    'border-b-2 border-b-amber-700 bg-highlight/20 transition-colors hover:bg-highlight/30 data-comment-active:border-b-amber-800! data-comment-active:bg-highlight/35! dark:border-b-amber-400/80 dark:bg-highlight/15 dark:hover:bg-highlight/25 dark:data-comment-active:border-b-amber-300! dark:data-comment-active:bg-highlight/30! [&_[data-comment-id]]:border-b-amber-800 [&_[data-comment-id]]:bg-highlight/30',
};

const stripNodeIds = (node: NodeJSON): NodeJSON => {
  if (!isElementNode(node)) return node;
  const { id: _id, children, ...rest } = node;
  return { ...rest, children: children.map(stripNodeIds) };
};

const topBlocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

const hasTableNode = (editor: Editor): boolean => {
  const tableType = pluginElementType(editor, TablePlugin);
  const size = editor.state.doc.size();
  if (size <= 0) return false;
  for (const entry of editor.state.doc.nodes(span(0, size))) {
    if (isElementNode(entry[2]) && entry[2].type === tableType) return true;
  }
  return false;
};

export const BlockDuplicateShortcutPlugin = definePlugin({
  key: 'blockDuplicateShortcut',
  build() {
    return [
      keymap('blockDuplicateShortcut', {
        duplicateBlock: {
          handler: ({ editor }) => {
            if (editor.readOnly) return true;
            const selRange = rangeOf(selectionOf(editor));
            if (!selRange) return false;

            editor.update((tx) => {
              const { from, root, to } = ends(selRange);
              const covered = topBlocksOf(tx, root).filter(
                (blk) => blk.end + 1 >= from && blk.at <= to
              );
              const last = covered.at(-1);
              if (!last) return;
              insertBlocks(
                tx,
                covered.map((blk) => stripNodeIds(blk.node)),
                last.key,
                'after'
              );
            });

            return true;
          },
          keys: 'mod+d',
        },
      }),
    ];
  },
});

export function createTableActiveOverlayGuard(
  load: () => Promise<{ default: React.ComponentType }>,
  lazy: LazyComponentLoader = React.lazy
): () => React.ReactElement | null {
  const LazyTableActiveOverlay = lazy(load);

  return function TableActiveOverlayGuard() {
    const editor = useEditor();
    const hasTable = React.useSyncExternalStore(
      (onStoreChange) =>
        editor.subscribe((commit) => {
          if (hasEdits(commit)) {
            onStoreChange();
          }
        }),
      () => hasTableNode(editor),
      () => hasTableNode(editor)
    );
    const activated = useLatch(hasTable);

    if (!activated) return null;

    return (
      <React.Suspense fallback={null}>
        <LazyTableActiveOverlay />
      </React.Suspense>
    );
  };
}

const subscribeCoarsePointer = (onStoreChange: () => void) => {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return () => {};
  }
  const media = window.matchMedia('(pointer: coarse)');
  media.addEventListener('change', onStoreChange);
  return () => {
    media.removeEventListener('change', onStoreChange);
  };
};

const getCoarsePointerSnapshot = (): boolean => {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
};

const hasDomSelectionInside = (
  editable: HTMLElement | null | undefined
): boolean => {
  if (!editable) return false;
  const doc = editable.ownerDocument;
  const root = editable.getRootNode() as Document | ShadowRoot;
  const selection =
    'getSelection' in root ? root.getSelection() : doc?.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

  return Boolean(
    range &&
    !range.collapsed &&
    selection?.toString() &&
    editable.contains(range.startContainer) &&
    editable.contains(range.endContainer)
  );
};

export function createFloatingToolbarGuard(
  load: () => Promise<{ default: React.ComponentType }>,
  lazy: LazyComponentLoader = React.lazy
): () => React.ReactElement | null {
  const LazyFloatingToolbarButtons = lazy(load);

  return function FloatingToolbarGuard() {
    const editor = useEditor();
    const editorFocused = useEditorFocused();
    const readOnly = useEditorReadOnly();
    const hasEditorSelection = useEditorSelector(
      (current) => {
        const sel = selectionOf(current);
        if (!sel) return false;
        if (sel.kind === 'node') return sel.keys.length > 0;
        const range = rangeOf(sel);
        return range !== null && !isCollapsed(range);
      },
      { dependsOn: 'selection' }
    );
    const coarsePointer = React.useSyncExternalStore(
      subscribeCoarsePointer,
      getCoarsePointerSnapshot,
      () => false
    );
    const readOnlySelected = React.useSyncExternalStore(
      (onStoreChange) => {
        if (!readOnly || typeof document === 'undefined') return () => {};
        const doc = getEditableElement(editor)?.ownerDocument ?? document;
        doc.addEventListener('selectionchange', onStoreChange);
        return () => {
          doc.removeEventListener('selectionchange', onStoreChange);
        };
      },
      () => readOnly && hasDomSelectionInside(getEditableElement(editor)),
      () => false
    );
    const activated = useLatch(
      hasEditorSelection || (editorFocused && coarsePointer) || readOnlySelected
    );

    if (!activated) return null;

    return (
      <React.Suspense fallback={null}>
        <LazyFloatingToolbarButtons />
      </React.Suspense>
    );
  };
}
