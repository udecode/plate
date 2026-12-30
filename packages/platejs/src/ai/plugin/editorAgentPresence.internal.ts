import { type Editor, point, type Point, span, type Span } from '../../core';
import {
  blockAtPath,
  type IndexPath as Path,
  normalizeRoot,
  pathOffsetOfPoint,
  spanEquals,
  topLevelBlocks,
} from './aiTree.internal';
import type {
  EditorAgentPresenceState,
  EditorToolResult,
  SyncServerAgentPresencePoint,
  SyncServerAgentPresenceSelection,
} from './editorAgentTypes.internal';

type RootKey = string;

export type ToolResultPresenceTarget = Readonly<{
  blockId?: string;
  placement: 'end' | 'start';
  state: EditorAgentPresenceState;
  tool?: string;
}>;

export const resolveToolResultPresenceTarget = (
  result: EditorToolResult,
  hasBlock: (blockId: string) => boolean
): ToolResultPresenceTarget | null => {
  if (!result.ok) return null;

  if (result.kind === 'read') {
    return {
      blockId: result.blocks[0]?.id,
      placement: 'start',
      state: 'reading',
    };
  }
  if (result.kind === 'find') {
    return {
      blockId: result.matches[0]?.blockId,
      placement: 'start',
      state: 'reading',
    };
  }
  if (result.kind === 'ink') {
    return {
      blockId: result.passages[0]?.blockId,
      placement: 'start',
      state: 'reading',
      tool: 'read_ink',
    };
  }
  if (result.kind === 'write') {
    let mountedBlockId: string | undefined;

    for (let i = result.affectedBlockIds.length - 1; i >= 0; i -= 1) {
      const candidate = result.affectedBlockIds[i];

      if (candidate && hasBlock(candidate)) {
        mountedBlockId = candidate;
        break;
      }
    }

    return {
      blockId: mountedBlockId,
      placement: 'end',
      state: 'writing',
    };
  }

  return null;
};

const LEASE_ID_DISALLOWED_RE = /[^A-Za-z0-9._-]+/g;

export const buildPresenceMeta = (
  state: EditorAgentPresenceState,
  label?: string,
  tool?: string
): Readonly<Record<string, unknown>> =>
  Object.freeze({
    ai: true,
    ...(label !== undefined && label.length > 0 ? { label } : {}),
    state,
    ...(tool !== undefined && tool.length > 0 ? { tool } : {}),
  });

export const sanitizeLeaseId = (raw?: string): string => {
  if (!raw) return 'default';

  const cleaned = raw.replaceAll(LEASE_ID_DISALLOWED_RE, '_').slice(0, 64);

  return cleaned.length > 0 ? cleaned : 'default';
};

const withPointRoot = (pt: Point, root?: RootKey): Point => {
  const effectiveRoot = normalizeRoot(pt.root ?? root);
  return point(pt.pos, effectiveRoot, pt.assoc);
};

export const withRangeRoot = (range: Span, root?: RootKey): Span =>
  Object.freeze({
    anchor: Object.freeze(withPointRoot(range.anchor, root)),
    focus: Object.freeze(withPointRoot(range.focus, root)),
  });

export const rangesEqual = (a: Span | null, b: Span | null): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return spanEquals(a, b);
};

export const resolveBlockPresenceRange = (
  editor: Editor,
  path: Path,
  placement: 'end' | 'full' | 'start',
  pinnedRoot?: RootKey
): Span | null => {
  const normalizedRoot = normalizeRoot(pinnedRoot);
  const blk = blockAtPath(editor, path, normalizedRoot);
  if (!blk) return null;

  if (placement === 'start') {
    return withRangeRoot(span(blk.start, blk.start, blk.root), pinnedRoot);
  }
  if (placement === 'end') {
    return withRangeRoot(span(blk.end, blk.end, blk.root), pinnedRoot);
  }
  return withRangeRoot(span(blk.start, blk.end, blk.root), pinnedRoot);
};

type JsonElementLike = Readonly<{
  children: readonly JsonNodeLike[];
  id?: unknown;
  type: string;
}>;

type JsonTextLike = Readonly<{
  text: string;
}>;

type JsonNodeLike = JsonElementLike | JsonTextLike;

const isJsonElementLike = (node: JsonNodeLike): node is JsonElementLike =>
  'children' in node && Array.isArray(node.children);

const textStreamLengthOf = (node: JsonElementLike): number => {
  let len = 0;

  for (const child of node.children) {
    len += isJsonElementLike(child) ? 1 : child.text.length;
  }

  return len;
};

const encodePointFromTopBlock = (
  topBlock: JsonNodeLike | undefined,
  relPath: readonly number[],
  offset: number,
  root: RootKey
): SyncServerAgentPresencePoint | null => {
  if (!topBlock || !isJsonElementLike(topBlock)) return null;

  let list: readonly JsonNodeLike[] = topBlock.children;
  let lastElement: JsonElementLike | null = topBlock;
  let lastElementDepth = 0;

  for (let depth = 1; depth < relPath.length; depth += 1) {
    const index = relPath[depth];
    const node = index === undefined ? undefined : list[index];

    if (!node) return null;
    if (isJsonElementLike(node)) {
      lastElement = node;
      lastElementDepth = depth;
      list = node.children;
    } else if (depth === relPath.length - 1) {
      if (!lastElement || typeof lastElement.id !== 'string') return null;

      let streamOffset = 0;

      for (let i = 0; i < index; i += 1) {
        const sibling = lastElement.children[i];
        if (!sibling) break;
        streamOffset += isJsonElementLike(sibling) ? 1 : sibling.text.length;
      }

      const clampedOffset = Math.max(0, Math.min(offset, node.text.length));

      return Object.freeze({
        id: lastElement.id,
        offset: streamOffset + clampedOffset,
        ...(root === 'main' ? {} : { root }),
      });
    } else {
      return null;
    }
  }

  if (
    lastElement &&
    lastElementDepth >= 0 &&
    typeof lastElement.id === 'string'
  ) {
    return Object.freeze({
      id: lastElement.id,
      offset: Math.max(0, Math.min(offset, textStreamLengthOf(lastElement))),
      ...(root === 'main' ? {} : { root }),
    });
  }

  return null;
};

export const encodeRangeToWireSelectionFromEditor = (
  editor: Editor,
  range: Span | null,
  fallbackRoot?: RootKey
): SyncServerAgentPresenceSelection | null => {
  if (!range) return null;

  const encodePoint = (pt: Point): SyncServerAgentPresencePoint | null => {
    const root = normalizeRoot(pt.root ?? fallbackRoot);
    const resolved = pathOffsetOfPoint(editor, point(pt.pos, root));
    if (!resolved || resolved.path.length === 0) return null;
    const topIndex = resolved.path[0];
    const topBlock = topLevelBlocks(editor, root)[topIndex]?.node as
      | JsonNodeLike
      | undefined;
    return encodePointFromTopBlock(
      topBlock,
      resolved.path,
      resolved.offset,
      root ?? 'main'
    );
  };

  const anchor = encodePoint(range.anchor);
  const focus = encodePoint(range.focus);

  if (!anchor || !focus) return null;

  return Object.freeze({ anchor, focus });
};
