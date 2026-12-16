import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  type Descendant,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type NodeKey,
  type Point,
} from '../../../core';
import {
  BaseCommentsPlugin,
  type CommentThread,
  type PendingComment,
} from '../../../features/comments';
import {
  toReactPlugin,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';

export const CommentsPlugin = toReactPlugin(BaseCommentsPlugin);

export type CommentThreadIndex = Readonly<{
  areaBlockIndexOf: (point: Point) => number | undefined;
  blockThreads: ReadonlyMap<NodeKey | string, readonly string[]>;
  groupThreads: ReadonlyMap<string, readonly string[]>;
  threadBlocks: ReadonlyMap<string, readonly NodeKey[]>;
}>;

const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const emptySubscribe = (_listener: () => void) => () => {};
const areaBlockIndexOf = (point: Point): number | undefined => point.path[0];

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameReadonlyArray<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameArrayMap<K, V>(
  a: ReadonlyMap<K, readonly V[]>,
  b: ReadonlyMap<K, readonly V[]>
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, aVal] of a) {
    const bVal = b.get(k);
    if (!bVal || !sameReadonlyArray(aVal, bVal)) return false;
  }
  return true;
}

function sameCommentThreadIndex(
  a: CommentThreadIndex,
  b: CommentThreadIndex
): boolean {
  if (a === b) return true;
  return (
    a.areaBlockIndexOf === b.areaBlockIndexOf &&
    sameArrayMap(a.blockThreads, b.blockThreads) &&
    sameArrayMap(a.groupThreads, b.groupThreads) &&
    sameArrayMap(a.threadBlocks, b.threadBlocks)
  );
}

function collectCommentIdsFromSubtree(
  node: Descendant,
  out: Set<string>
): void {
  if (isTextNode(node)) {
    for (const key of Object.keys(node)) {
      if (key.startsWith('comment_') && node[key]) {
        out.add(key.slice('comment_'.length));
      }
    }
    return;
  }
  if (isElementNode(node)) {
    for (const child of node.children) {
      collectCommentIdsFromSubtree(child, out);
    }
  }
}

export function useCommentThreadIndex(): CommentThreadIndex {
  const memoRef = useRef<{
    children: readonly Descendant[] | null;
    comments: Readonly<Record<string, unknown>> | undefined;
    index: CommentThreadIndex | null;
  }>({ children: null, comments: undefined, index: null });

  return useEditorSelector((ed) => {
    const children = ed.read.children();
    const { comments } = ed.read.records();
    if (
      memoRef.current.index !== null &&
      memoRef.current.children === children &&
      memoRef.current.comments === comments
    ) {
      return memoRef.current.index;
    }

    const blockThreads = new Map<NodeKey | string, readonly string[]>();
    const threadBlocks = new Map<string, NodeKey[]>();
    const groupThreads = new Map<string, string[]>();

    for (let i = 0; i < children.length; i += 1) {
      const block = children[i];
      const ids = new Set<string>();
      collectCommentIdsFromSubtree(block, ids);
      if (ids.size === 0) continue;

      const nodeKey = ed.read.key([i]);
      const mapKey: NodeKey | string = nodeKey ?? `block-${i}`;
      const idList = Object.freeze([...ids]);
      blockThreads.set(mapKey, idList);
      if (isElementNode(block) && typeof block.id === 'string' && block.id) {
        blockThreads.set(block.id, idList);
      }

      if (nodeKey !== null) {
        for (const threadId of idList) {
          let blocksForThread = threadBlocks.get(threadId);
          if (!blocksForThread) {
            blocksForThread = [];
            threadBlocks.set(threadId, blocksForThread);
          }
          blocksForThread.push(nodeKey);
        }
      }
    }

    const col = comments ?? {};
    for (const thread of Object.values(col) as CommentThread[]) {
      if (
        !thread ||
        typeof thread.id !== 'string' ||
        !thread.target ||
        typeof thread.target !== 'object'
      ) {
        continue;
      }
      const groupId =
        thread.target.type === 'change' ? thread.target.id : 'range';
      let list = groupThreads.get(groupId);
      if (!list) {
        list = [];
        groupThreads.set(groupId, list);
      }
      list.push(thread.id);
    }

    const frozenThreadBlocks = new Map<string, readonly NodeKey[]>();
    for (const [k, v] of threadBlocks) {
      frozenThreadBlocks.set(k, Object.freeze(v));
    }
    const frozenGroupThreads = new Map<string, readonly string[]>();
    for (const [k, v] of groupThreads) {
      frozenGroupThreads.set(k, Object.freeze(v));
    }

    const nextIndex: CommentThreadIndex = Object.freeze({
      areaBlockIndexOf,
      blockThreads,
      groupThreads: frozenGroupThreads,
      threadBlocks: frozenThreadBlocks,
    });
    if (
      memoRef.current.index !== null &&
      sameCommentThreadIndex(memoRef.current.index, nextIndex)
    ) {
      memoRef.current.children = children;
      memoRef.current.comments = comments;
      return memoRef.current.index;
    }
    memoRef.current = { children, comments, index: nextIndex };
    return nextIndex;
  }, sameCommentThreadIndex);
}

export function useCommentThread(
  id: string | null | undefined
): CommentThread | undefined {
  return useEditorSelector((ed) => {
    if (!id || !isSafeObjectKey(id)) return undefined;
    const col = ed.read.records().comments;
    if (!col || !Object.hasOwn(col, id)) return undefined;
    const val = col[id];
    return val &&
      typeof val === 'object' &&
      typeof (val as { readonly id?: unknown }).id === 'string'
      ? (val as CommentThread)
      : undefined;
  });
}

export function useOpenCommentThreadIds(): readonly string[] {
  return useEditorSelector((ed) => {
    const col = ed.read.records().comments ?? {};
    return Object.freeze(
      Object.values(col)
        .filter(
          (t): t is CommentThread =>
            t !== null &&
            typeof t === 'object' &&
            typeof (t as { readonly id?: unknown }).id === 'string' &&
            (t as CommentThread).resolution === null &&
            !(t as CommentThread).resolved
        )
        .map((t) => t.id)
    );
  }, sameStringArray);
}

export function useActiveCommentIds(): readonly string[] {
  const editor = useOptionalEditor();
  const cacheRef = useRef<readonly string[]>(EMPTY_STRING_IDS);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      try {
        return editor.use(BaseCommentsPlugin).api.subscribeActive(onChange);
      } catch {
        return emptySubscribe(onChange);
      }
    },
    [editor]
  );

  const getSnapshot = useCallback(() => {
    if (!editor) return EMPTY_STRING_IDS;
    try {
      const next = editor.use(BaseCommentsPlugin).api.activeIds();
      if (sameStringArray(cacheRef.current, next)) return cacheRef.current;
      const frozen = Object.freeze([...next]);
      cacheRef.current = frozen;
      return frozen;
    } catch {
      return EMPTY_STRING_IDS;
    }
  }, [editor]);

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_STRING_IDS);
}

export function usePendingComment(): PendingComment | null {
  const editor = useOptionalEditor();
  const cacheRef = useRef<PendingComment | null>(null);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return emptySubscribe(onChange);
      try {
        return editor.use(BaseCommentsPlugin).api.subscribeSnapshot(onChange);
      } catch {
        return emptySubscribe(onChange);
      }
    },
    [editor]
  );

  const getSnapshot = useCallback(() => {
    if (!editor) return null;
    try {
      const next = editor.use(BaseCommentsPlugin).api.getSnapshot().pending;
      if (
        cacheRef.current?.id === next?.id &&
        cacheRef.current?.excerpt === next?.excerpt
      ) {
        return cacheRef.current;
      }
      cacheRef.current = next;
      return next;
    } catch {
      return null;
    }
  }, [editor]);

  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
