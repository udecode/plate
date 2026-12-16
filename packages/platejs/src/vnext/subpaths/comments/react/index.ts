import { useMemo, useState } from 'react';

import type { NodeKey, Point } from '../../../core';
import {
  BaseCommentsPlugin,
  type CommentThread,
  type PendingComment,
} from '../../../features/comments';
import { toReactPlugin, useEditorSelector } from '../../react';

export const CommentsPlugin = toReactPlugin(BaseCommentsPlugin);

export type CommentThreadIndex = Readonly<{
  areaBlockIndexOf: (point: Point) => number | undefined;
  blockThreads: ReadonlyMap<NodeKey | string, readonly string[]>;
  groupThreads: ReadonlyMap<string, readonly string[]>;
  threadBlocks: ReadonlyMap<string, readonly NodeKey[]>;
}>;

const EMPTY_THREAD_INDEX: CommentThreadIndex = Object.freeze({
  areaBlockIndexOf: (point: Point) => point.path[0],
  blockThreads: new Map<NodeKey | string, readonly string[]>(),
  groupThreads: new Map<string, readonly string[]>(),
  threadBlocks: new Map<string, readonly NodeKey[]>(),
});

export function useCommentThreadIndex(): CommentThreadIndex {
  return useMemo(() => EMPTY_THREAD_INDEX, []);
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

export function useActiveCommentIds(): readonly string[] {
  return useOpenCommentThreadIds();
}

export function usePendingComment(): PendingComment | null {
  return useState<PendingComment | null>(null)[0];
}
