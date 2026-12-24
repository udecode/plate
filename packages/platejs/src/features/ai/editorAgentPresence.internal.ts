import type { Editor, Path, Point, Range } from '../../core';
import { blockAt, pointsEnd, pointsStart } from '../../core';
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

const withPointRoot = (point: Point, root?: RootKey): Point => {
  const effectiveRoot = point.root ?? root;

  if (effectiveRoot === undefined || effectiveRoot === 'main') {
    return { offset: point.offset, path: [...point.path] };
  }

  return { offset: point.offset, path: [...point.path], root: effectiveRoot };
};

export const withRangeRoot = (range: Range, root?: RootKey): Range =>
  Object.freeze({
    anchor: Object.freeze(withPointRoot(range.anchor, root)),
    focus: Object.freeze(withPointRoot(range.focus, root)),
  });

export const rangesEqual = (a: Range | null, b: Range | null): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;

  const samePoint = (left: Point, right: Point): boolean => {
    if (left.offset !== right.offset) return false;
    if ((left.root ?? 'main') !== (right.root ?? 'main')) return false;
    if (left.path.length !== right.path.length) return false;

    for (let index = 0; index < left.path.length; index += 1) {
      if (left.path[index] !== right.path[index]) return false;
    }

    return true;
  };

  return samePoint(a.anchor, b.anchor) && samePoint(a.focus, b.focus);
};

export const resolveBlockPresenceRange = (
  editor: Editor,
  path: Path,
  placement: 'end' | 'full' | 'start',
  pinnedRoot?: RootKey
): Range | null => {
  const start = pointsStart(editor, path);
  const end = pointsEnd(editor, path);

  if (placement === 'start') {
    return start
      ? withRangeRoot({ anchor: start, focus: start }, pinnedRoot)
      : null;
  }
  if (placement === 'end') {
    return end ? withRangeRoot({ anchor: end, focus: end }, pinnedRoot) : null;
  }

  return start && end
    ? withRangeRoot({ anchor: start, focus: end }, pinnedRoot)
    : null;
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
  point: Point,
  root: RootKey
): SyncServerAgentPresencePoint | null => {
  if (!topBlock) return null;
  if (!isJsonElementLike(topBlock)) return null;

  let list: readonly JsonNodeLike[] = topBlock.children;
  let lastElement: JsonElementLike | null = topBlock;
  let lastElementDepth = 0;

  for (let depth = 1; depth < point.path.length; depth += 1) {
    const index = point.path[depth];
    const node = index === undefined ? undefined : list[index];

    if (!node) return null;
    if (isJsonElementLike(node)) {
      lastElement = node;
      lastElementDepth = depth;
      list = node.children;
    } else if (depth === point.path.length - 1) {
      if (!lastElement || typeof lastElement.id !== 'string') return null;

      let streamOffset = 0;

      for (let i = 0; i < index; i += 1) {
        const sibling = lastElement.children[i];

        if (!sibling) break;
        streamOffset += isJsonElementLike(sibling) ? 1 : sibling.text.length;
      }

      const clampedOffset = Math.max(
        0,
        Math.min(point.offset, node.text.length)
      );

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
      offset: Math.max(
        0,
        Math.min(point.offset, textStreamLengthOf(lastElement))
      ),
      ...(root === 'main' ? {} : { root }),
    });
  }

  return null;
};

export const encodeRangeToWireSelectionFromEditor = (
  editor: Editor,
  range: Range | null,
  fallbackRoot?: RootKey
): SyncServerAgentPresenceSelection | null => {
  if (!range) return null;

  const encodePoint = (point: Point): SyncServerAgentPresencePoint | null => {
    const root = point.root ?? fallbackRoot ?? 'main';
    const topIndex = point.path[0];
    if (typeof topIndex !== 'number') return null;
    const topBlock = blockAt(
      editor,
      topIndex,
      root === 'main' ? undefined : root
    ) as JsonNodeLike | null;
    return encodePointFromTopBlock(topBlock ?? undefined, point, root);
  };

  const anchor = encodePoint(range.anchor);
  const focus = encodePoint(range.focus);

  if (!anchor || !focus) return null;

  return Object.freeze({ anchor, focus });
};
