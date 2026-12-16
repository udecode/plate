import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  type Descendant,
  isElementNode,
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
  return useEditorSelector((ed) => {
    const blockThreads = new Map<NodeKey | string, readonly string[]>();
    const threadBlocks = new Map<string, NodeKey[]>();
    const groupThreads = new Map<string, string[]>();

    const children = ed.read.children();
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

    const col = ed.read.records().comments ?? {};
    for (const thread of Object.values(col) as CommentThread[]) {
      if (!thread || typeof thread.id !== 'string') continue;
      const groupId =
        thread.target.type === 'change' ? thread.target.id : 'range';
      let list = groupThreads.get(groupId);
      if (!list) {
        list = [];
        groupThreads.set(groupId, list);
      }
      list.push(thread.id);
    }

    return Object.freeze({
      areaBlockIndexOf: (point: Point) => point.path[0],
      blockThreads,
      groupThreads,
      threadBlocks,
    });
  });
}

export function useCommentThread(
  id: string | null | undefined
): CommentThread | undefined {
  return useEditorSelector((ed) => {
    if (!id) return undefined;
    const col = ed.read.records().comments ?? {};
    return col[id] as CommentThread | undefined;
  });
}

export function useOpenCommentThreadIds(): readonly string[] {
  return useEditorSelector((ed) => {
    const col = ed.read.records().comments ?? {};
    return (Object.values(col) as CommentThread[])
      .filter((t) => t.resolution === null && !t.resolved)
      .map((t) => t.id);
  });
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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
  return useEditorSelector((ed) => {
    try {
      return ed.use(BaseCommentsPlugin).api.getSnapshot().pending;
    } catch {
      return null;
    }
  });
}
