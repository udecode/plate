import {
  type Block,
  byId,
  type Editor,
  elementOf,
  ends,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Point,
  type Span,
  textOf,
} from '../../core';
import {
  buildFoldingRegions,
  type FoldInterval,
  type FoldingRegions,
  type FoldRangeInput,
} from '../../outline/folding-regions';

export type { FoldInterval, FoldingRegions, FoldRangeInput };
export { buildFoldingRegions };

/** Heading outline depth level from 1 to 6. */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Tagged block anchor keeping durable `element.id` and ephemeral `NodeKey` namespaces disjoint. */
export type FoldAnchor =
  | Readonly<{ id: string; kind: 'id' }>
  | Readonly<{ key: NodeKey | string; kind: 'key' }>;

/** Target accepted by `FoldController` query and mutation methods. */
export type FoldTarget = FoldAnchor | NodeKey | Point | number | string;

/** Materialized metadata for one foldable region in a `FoldController`. */
export type FoldRegionInfo = Readonly<{
  anchor: FoldAnchor;
  collapsed: boolean;
  depth: number;
  endIndex: number;
  hiddenEndIndex: number;
  hiddenStartIndex: number;
  includeHeader: boolean;
  index: number;
  kind: string | undefined;
  parentIndex: number;
  startIndex: number;
}>;

/** Referentially stable snapshot for `useSyncExternalStore` consumers. */
export type FoldSnapshot = Readonly<{
  collapsedIntervals: readonly FoldInterval[];
  regions: FoldingRegions;
  version: number;
}>;

/** View-local outline folding controller over top-level document blocks. */
export type FoldController = Readonly<{
  deserialize: (ids: readonly string[]) => boolean;
  destroy: () => void;
  fold: (target: FoldTarget) => boolean;
  foldAll: (
    options?: Readonly<{ kind?: string; maxDepth?: number }>
  ) => boolean;
  getRegionFor: (target: FoldTarget) => FoldRegionInfo | null;
  getRegions: () => FoldingRegions;
  isCollapsed: (target: FoldTarget) => boolean;
  reveal: (target: FoldTarget | Span) => boolean;
  revealRange: (range: Span) => boolean;
  readonly root: string;
  serialize: () => readonly string[];
  snapshot: () => FoldSnapshot;
  subscribe: (listener: () => void) => () => void;
  toggle: (target: FoldTarget) => boolean;
  unfold: (target: FoldTarget) => boolean;
  unfoldAll: () => boolean;
}>;

/** Single ancestor entry in a hoisted outline breadcrumb trail. */
export type OutlineBreadcrumb = Readonly<{
  id: string;
  index: number;
  key: NodeKey;
  kind: 'container' | 'section';
  label: string;
}>;

/** Why a previously active hoist target became invalid. */
export type HoistInvalidationReason = 'range-invalid' | 'target-deleted';

/** Referentially stable hoist controller snapshot for `useSyncExternalStore`. */
export type HoistState = Readonly<{
  breadcrumbs: readonly OutlineBreadcrumb[];
  invalidationReason: HoistInvalidationReason | null;
  nearestValidAncestorId: string | null;
  range: Span | null;
  status: 'active' | 'invalidated' | 'root';
  targetId: string | null;
}>;

/** Reactive non-destructive hoist-root zoom controller with breadcrumb invalidation. */
export type HoistController = Readonly<{
  destroy: () => void;
  fallbackToAncestor: () => boolean;
  snapshot: () => HoistState;
  subscribe: (listener: () => void) => () => void;
  zoomOut: () => boolean;
  zoomRoot: () => void;
  zoomTo: (targetId: string) => boolean;
}>;

/** Heading entry extracted for a document outline. */
export interface OutlineItem {
  readonly blockIndex: number;
  readonly key?: NodeKey;
  readonly level: HeadingLevel;
  readonly text: string;
}

export function clampHeadingLevel(raw: number): HeadingLevel {
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  if (raw === 4) return 4;
  if (raw === 5) return 5;
  return 6;
}

export function getHeadingLevel(node: NodeJSON): HeadingLevel | null {
  if (!isElementNode(node)) return null;
  if (/^h[1-6]$/.test(node.type)) {
    return clampHeadingLevel(Number(node.type.slice(1)));
  }
  if (node.type === 'heading') {
    const raw = Number(node.level);
    return Number.isFinite(raw) ? clampHeadingLevel(raw) : 1;
  }
  if (node.type === 'summary' || node.type === 'detailsSummary') {
    const raw = Number(node.level);
    if (Number.isFinite(raw) && raw >= 1 && raw <= 6) {
      return clampHeadingLevel(raw);
    }
  }
  return null;
}

function plainTextOfNode(node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  return (node.children ?? []).map(plainTextOfNode).join('');
}

/** Extracts a flat list of heading outline items from document blocks. */
export function extractOutline(blocks: readonly NodeJSON[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  const walk = (
    list: readonly NodeJSON[],
    topIndex: number,
    isTop: boolean
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const blockIndex = isTop ? i : topIndex;
      const level = getHeadingLevel(node);
      if (level !== null) {
        items.push({
          blockIndex,
          level,
          text: plainTextOfNode(node),
        });
      } else if (isElementNode(node) && node.children) {
        walk(node.children, blockIndex, false);
      }
    }
  };
  walk(blocks, 0, true);
  return items;
}

/** Returns the heading block and all following blocks belonging to its section. */
export function hoistSection(
  blocks: readonly NodeJSON[],
  headingBlockIndex: number
): readonly NodeJSON[] {
  const startNode = blocks[headingBlockIndex];
  const startLevel = startNode ? getHeadingLevel(startNode) : null;
  if (startLevel === null) return [];
  let end = blocks.length;
  for (let i = headingBlockIndex + 1; i < blocks.length; i += 1) {
    const lvl = getHeadingLevel(blocks[i]);
    if (lvl !== null && lvl <= startLevel) {
      end = i;
      break;
    }
  }
  return blocks.slice(headingBlockIndex, end);
}

/** Top-level block descriptors in document order for `root`. */
export function topLevelBlocks(
  editor: Editor,
  root?: string
): readonly Block[] {
  const { state } = editor;
  const size = state.doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  const seen = new Set<NodeKey>();
  let pos = 0;
  while (pos < size) {
    let found: Block | null = null;
    for (const [key, at, node] of state.doc.nodes({
      anchor: { assoc: 1, pos, ...(root !== undefined ? { root } : {}) },
      focus: {
        assoc: -1,
        pos: pos + 1,
        ...(root !== undefined ? { root } : {}),
      },
    })) {
      if (at.pos === pos && isElementNode(node) && !seen.has(key)) {
        found = elementOf(state, key);
        if (found) break;
      }
    }
    if (!found) break;
    seen.add(found.key);
    out.push(found);
    pos = found.end + 1;
  }
  return out;
}

function blockHasExplicitId(block: Block): string | null {
  return typeof block.node.id === 'string' && block.node.id.length > 0
    ? block.node.id
    : null;
}

function blockStableId(block: Block): string {
  return blockHasExplicitId(block) ?? block.key;
}

function blockAnchor(block: Block): FoldAnchor {
  const id = blockHasExplicitId(block);
  return id ? { id, kind: 'id' } : { key: block.key, kind: 'key' };
}

function headingFoldRanges(blocks: readonly Block[]): FoldRangeInput[] {
  const len = blocks.length;
  if (len < 2) return [];
  const out: FoldRangeInput[] = [];
  const stack: Array<{ index: number; level: number }> = [];
  for (let i = 0; i < len; i += 1) {
    const level = getHeadingLevel(blocks[i].node);
    if (level === null) continue;
    while (stack.length > 0) {
      const top = stack.at(-1);
      if (!top || top.level < level) break;
      stack.pop();
      if (i - 1 > top.index) {
        out.push({
          endIndex: i - 1,
          includeHeader: false,
          kind: 'heading',
          startIndex: top.index,
        });
      }
    }
    stack.push({ index: i, level });
  }
  while (stack.length > 0) {
    const popped = stack.pop();
    if (popped && len - 1 > popped.index) {
      out.push({
        endIndex: len - 1,
        includeHeader: false,
        kind: 'heading',
        startIndex: popped.index,
      });
    }
  }
  return out;
}

/** Resolves a heading target (index, key, id, or node) to its top-level block index. */
export function resolveTargetBlockIndex(
  editor: Editor,
  blocks: readonly Block[],
  target: FoldTarget
): number {
  if (typeof target === 'number') {
    return Number.isInteger(target) && target >= 0 && target < blocks.length
      ? target
      : -1;
  }
  if (typeof target === 'object' && target !== null) {
    if ('kind' in target) {
      if (target.kind === 'id') {
        return blocks.findIndex((b) => blockHasExplicitId(b) === target.id);
      }
      const keyStr = String(target.key);
      return blocks.findIndex((b) => b.key === keyStr);
    }
    if ('pos' in target) {
      return blocks.findIndex(
        (b) => target.pos >= b.at && target.pos <= b.end + 1
      );
    }
  }
  const needle = String(target);
  const byExplicitId = blocks.findIndex(
    (b) => blockHasExplicitId(b) === needle
  );
  if (byExplicitId !== -1) return byExplicitId;
  const byKey = blocks.findIndex((b) => b.key === needle);
  if (byKey !== -1) return byKey;
  const resolvedKey = byId(editor, needle);
  if (resolvedKey) {
    const el = elementOf(editor, resolvedKey);
    if (el) {
      const idx = blocks.findIndex((b) => el.at >= b.at && el.at <= b.end);
      if (idx !== -1) return idx;
    }
  }
  const el = elementOf(editor, needle as NodeKey);
  if (el) {
    const idx = blocks.findIndex((b) => el.at >= b.at && el.at <= b.end);
    if (idx !== -1) return idx;
  }
  const headingMatch = /^heading-(\d+)$/.exec(needle);
  if (headingMatch) {
    const want = Number(headingMatch[1]);
    let seen = 0;
    for (let i = 0; i < blocks.length; i += 1) {
      if (getHeadingLevel(blocks[i].node) !== null) {
        if (seen === want) return i;
        seen += 1;
      }
    }
  }
  return -1;
}

export function createStatefulFoldController(
  editor: Editor,
  root = 'main'
): FoldController {
  const rootKey = root === 'main' ? undefined : root;
  const collapsedIds = new Set<string>();
  const collapsedKeys = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  let cachedVersion = -1;
  let cachedDoc: object | null = null;
  let cachedSnapshot: FoldSnapshot | null = null;

  const notify = () => {
    version += 1;
    cachedSnapshot = null;
    for (const listener of [...listeners]) listener();
  };

  const isBlockCollapsed = (block: Block): boolean => {
    const id = blockHasExplicitId(block);
    if (id) return collapsedIds.has(id);
    return collapsedKeys.has(block.key) || collapsedIds.has(block.key);
  };

  const getSnapshot = (): FoldSnapshot => {
    const { doc } = editor;
    if (cachedSnapshot && cachedVersion === version && cachedDoc === doc) {
      return cachedSnapshot;
    }
    const blocks = topLevelBlocks(editor, rootKey);
    const base = buildFoldingRegions(headingFoldRanges(blocks));
    const regions =
      base.length === 0 || (collapsedIds.size === 0 && collapsedKeys.size === 0)
        ? base
        : base.withCollapsedSet((idx) => {
            const block = blocks[base.getStartIndex(idx)];
            return block ? isBlockCollapsed(block) : false;
          });
    cachedVersion = version;
    cachedDoc = doc;
    cachedSnapshot = Object.freeze({
      collapsedIntervals: regions.getCollapsedIntervals(),
      regions,
      version,
    });
    return cachedSnapshot;
  };

  const resolveRegion = (target: FoldTarget) => {
    const blocks = topLevelBlocks(editor, rootKey);
    const blockIndex = resolveTargetBlockIndex(editor, blocks, target);
    if (blockIndex < 0) return null;
    const { regions } = getSnapshot();
    const regionIndex = regions.findRegionAtStart(blockIndex);
    if (regionIndex < 0) return null;
    const block = blocks[blockIndex];
    const explicitId = blockHasExplicitId(block);
    return {
      block,
      blockIndex,
      hasId: explicitId !== null,
      regionIndex,
      regions,
      stableId: explicitId ?? block.key,
    };
  };

  const unsubEditor = editor.subscribe(() => {
    cachedSnapshot = null;
  });

  const unfoldEnclosing = (blockIndex: number): boolean => {
    const blocks = topLevelBlocks(editor, rootKey);
    const { regions } = getSnapshot();
    const hiding = regions.findHidingRegions(blockIndex);
    let changed = false;
    for (const rIdx of hiding) {
      const block = blocks[regions.getStartIndex(rIdx)];
      if (!block) continue;
      const explicitId = blockHasExplicitId(block);
      if (explicitId) {
        if (collapsedIds.delete(explicitId)) changed = true;
      } else {
        if (collapsedKeys.delete(block.key)) changed = true;
        if (collapsedIds.delete(block.key)) changed = true;
      }
    }
    if (changed) notify();
    return changed;
  };

  const revealRange = (range: Span): boolean => {
    const { from, to } = ends(range);
    const blocks = topLevelBlocks(editor, rootKey);
    let changed = false;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (b.end + 1 >= from && b.at <= to && unfoldEnclosing(i)) {
        changed = true;
      }
    }
    return changed;
  };

  const currentSerialized = (): string[] => [
    ...new Set([...collapsedIds, ...collapsedKeys]),
  ];

  return {
    deserialize: (ids) => {
      const next = new Set(ids);
      const prev = new Set(currentSerialized());
      const changed =
        next.size !== prev.size || [...next].some((id) => !prev.has(id));
      if (!changed) return false;
      collapsedIds.clear();
      collapsedKeys.clear();
      for (const id of next) collapsedIds.add(id);
      notify();
      return true;
    },
    destroy: () => {
      unsubEditor();
      listeners.clear();
      collapsedIds.clear();
      collapsedKeys.clear();
      cachedSnapshot = null;
    },
    fold: (target) => {
      const resolved = resolveRegion(target);
      if (!resolved) return false;
      const bucket = resolved.hasId ? collapsedIds : collapsedKeys;
      if (bucket.has(resolved.stableId)) return false;
      bucket.add(resolved.stableId);
      notify();
      return true;
    },
    foldAll: (options) => {
      const blocks = topLevelBlocks(editor, rootKey);
      const { regions } = getSnapshot();
      let changed = false;
      for (let i = 0; i < regions.length; i += 1) {
        if (
          options?.kind !== undefined &&
          regions.getKind(i) !== options.kind
        ) {
          continue;
        }
        if (
          options?.maxDepth !== undefined &&
          regions.getDepth(i) > options.maxDepth
        ) {
          continue;
        }
        const block = blocks[regions.getStartIndex(i)];
        if (!block) continue;
        const explicitId = blockHasExplicitId(block);
        const bucket = explicitId ? collapsedIds : collapsedKeys;
        const stableId = explicitId ?? block.key;
        if (!bucket.has(stableId)) {
          bucket.add(stableId);
          changed = true;
        }
      }
      if (changed) notify();
      return changed;
    },
    getRegionFor: (target): FoldRegionInfo | null => {
      const resolved = resolveRegion(target);
      if (!resolved) return null;
      const { block, regionIndex, regions } = resolved;
      const [hiddenStartIndex, hiddenEndIndex] =
        regions.getHiddenRange(regionIndex);
      return Object.freeze({
        anchor: blockAnchor(block),
        collapsed: regions.isCollapsed(regionIndex),
        depth: regions.getDepth(regionIndex),
        endIndex: regions.getEndIndex(regionIndex),
        hiddenEndIndex,
        hiddenStartIndex,
        includeHeader: regions.includesHeader(regionIndex),
        index: regionIndex,
        kind: regions.getKind(regionIndex),
        parentIndex: regions.getParentIndex(regionIndex),
        startIndex: regions.getStartIndex(regionIndex),
      });
    },
    getRegions: () => getSnapshot().regions,
    isCollapsed: (target) => {
      const resolved = resolveRegion(target);
      if (resolved) {
        return resolved.hasId
          ? collapsedIds.has(resolved.stableId)
          : collapsedKeys.has(resolved.stableId) ||
              collapsedIds.has(resolved.stableId);
      }
      return typeof target === 'string' && collapsedIds.has(target);
    },
    reveal: (targetOrRange) => {
      if (
        typeof targetOrRange === 'object' &&
        targetOrRange !== null &&
        'anchor' in targetOrRange &&
        'focus' in targetOrRange
      ) {
        return revealRange(targetOrRange);
      }
      const blocks = topLevelBlocks(editor, rootKey);
      const idx = resolveTargetBlockIndex(editor, blocks, targetOrRange);
      return idx >= 0 ? unfoldEnclosing(idx) : false;
    },
    revealRange,
    root,
    serialize: currentSerialized,
    snapshot: getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle: (target) => {
      const resolved = resolveRegion(target);
      if (resolved) {
        const bucket = resolved.hasId ? collapsedIds : collapsedKeys;
        const wasCollapsed = resolved.hasId
          ? collapsedIds.has(resolved.stableId)
          : collapsedKeys.has(resolved.stableId) ||
            collapsedIds.has(resolved.stableId);
        if (wasCollapsed) {
          bucket.delete(resolved.stableId);
          if (!resolved.hasId) collapsedIds.delete(resolved.stableId);
        } else {
          bucket.add(resolved.stableId);
        }
        notify();
        return true;
      }
      if (typeof target === 'string' && target.length > 0) {
        if (collapsedIds.has(target)) collapsedIds.delete(target);
        else collapsedIds.add(target);
        notify();
        return true;
      }
      return false;
    },
    unfold: (target) => {
      const resolved = resolveRegion(target);
      if (resolved) {
        const removed = resolved.hasId
          ? collapsedIds.delete(resolved.stableId)
          : collapsedKeys.delete(resolved.stableId) ||
            collapsedIds.delete(resolved.stableId);
        if (!removed) return false;
        notify();
        return true;
      }
      if (typeof target === 'string' && collapsedIds.delete(target)) {
        notify();
        return true;
      }
      return false;
    },
    unfoldAll: () => {
      if (collapsedIds.size === 0 && collapsedKeys.size === 0) return false;
      collapsedIds.clear();
      collapsedKeys.clear();
      notify();
      return true;
    },
  };
}

const ROOT_HOIST_STATE: HoistState = Object.freeze({
  breadcrumbs: Object.freeze([]),
  invalidationReason: null,
  nearestValidAncestorId: null,
  range: null,
  status: 'root',
  targetId: null,
});

function buildBreadcrumbsForBlock(
  editor: Editor,
  blocks: readonly Block[],
  targetIdx: number
): readonly OutlineBreadcrumb[] {
  const targetBlock = blocks[targetIdx];
  if (!targetBlock) return [];
  const targetLevel = getHeadingLevel(targetBlock.node) ?? 7;
  const crumbs: OutlineBreadcrumb[] = [];
  let minLevel = targetLevel;

  for (let i = targetIdx - 1; i >= 0; i -= 1) {
    const lvl = getHeadingLevel(blocks[i].node);
    if (lvl !== null && lvl < minLevel) {
      minLevel = lvl;
      crumbs.push({
        id: blockStableId(blocks[i]),
        index: i,
        key: blocks[i].key,
        kind: 'section',
        label: textOf(editor, blocks[i].key),
      });
    }
  }
  crumbs.reverse();
  crumbs.push({
    id: blockStableId(targetBlock),
    index: targetIdx,
    key: targetBlock.key,
    kind: getHeadingLevel(targetBlock.node) !== null ? 'section' : 'container',
    label: textOf(editor, targetBlock.key),
  });
  return Object.freeze(crumbs);
}

export function createStatefulHoistController(
  editor: Editor,
  root = 'main'
): HoistController {
  const rootKey = root === 'main' ? undefined : root;
  const listeners = new Set<() => void>();
  let targetId: string | null = null;
  let targetAnchor: FoldAnchor | null = null;
  let lastBreadcrumbs: readonly OutlineBreadcrumb[] = Object.freeze([]);
  let lastBreadcrumbAnchors = new Map<string, FoldAnchor>();
  let cachedState: HoistState = ROOT_HOIST_STATE;
  let cachedDoc: object | null = null;
  let cachedTargetId: string | null = null;

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const resolveHoistTargetIndex = (
    blocks: readonly Block[],
    nextTargetId: string
  ): number => {
    const crumbAnchor = lastBreadcrumbAnchors.get(nextTargetId);
    if (crumbAnchor) {
      const idx = resolveTargetBlockIndex(editor, blocks, crumbAnchor);
      if (idx >= 0) return idx;
    }
    return resolveTargetBlockIndex(editor, blocks, nextTargetId);
  };

  const recompute = (): HoistState => {
    if (targetId === null || targetAnchor === null) {
      cachedDoc = null;
      cachedTargetId = null;
      cachedState = ROOT_HOIST_STATE;
      return cachedState;
    }
    if (cachedDoc === editor.doc && cachedTargetId === targetId) {
      return cachedState;
    }
    const blocks = topLevelBlocks(editor, rootKey);
    const idx = resolveTargetBlockIndex(editor, blocks, targetAnchor);
    if (idx < 0) {
      let nearestValidAncestorId: string | null = null;
      for (let i = lastBreadcrumbs.length - 2; i >= 0; i -= 1) {
        const anc = lastBreadcrumbs[i];
        const ancAnchor = lastBreadcrumbAnchors.get(anc.id) ?? anc.id;
        if (resolveTargetBlockIndex(editor, blocks, ancAnchor) >= 0) {
          nearestValidAncestorId = anc.id;
          break;
        }
      }
      cachedDoc = editor.doc;
      cachedTargetId = targetId;
      cachedState = Object.freeze({
        breadcrumbs: lastBreadcrumbs,
        invalidationReason: 'target-deleted',
        nearestValidAncestorId,
        range: null,
        status: 'invalidated',
        targetId,
      });
      return cachedState;
    }

    const breadcrumbs = buildBreadcrumbsForBlock(editor, blocks, idx);
    lastBreadcrumbs = breadcrumbs;
    const nextAnchors = new Map<string, FoldAnchor>();
    for (const crumb of breadcrumbs) {
      if (blocks[crumb.index]) {
        nextAnchors.set(crumb.id, blockAnchor(blocks[crumb.index]));
      }
    }
    lastBreadcrumbAnchors = nextAnchors;

    const startBlock = blocks[idx];
    const level = getHeadingLevel(startBlock.node);
    let endIdx = idx;
    if (level !== null) {
      while (
        endIdx + 1 < blocks.length &&
        (getHeadingLevel(blocks[endIdx + 1].node) ?? 7) > level
      ) {
        endIdx += 1;
      }
    }
    const endBlock = blocks[endIdx];
    const range: Span = {
      anchor: {
        assoc: 1,
        pos: startBlock.at,
        ...(rootKey !== undefined ? { root: rootKey } : {}),
      },
      focus: {
        assoc: -1,
        pos: endBlock.end + 1,
        ...(rootKey !== undefined ? { root: rootKey } : {}),
      },
    };

    cachedDoc = editor.doc;
    cachedTargetId = targetId;
    cachedState = Object.freeze({
      breadcrumbs,
      invalidationReason: null,
      nearestValidAncestorId:
        breadcrumbs.length >= 2 ? (breadcrumbs.at(-2)?.id ?? null) : null,
      range,
      status: 'active',
      targetId,
    });
    return cachedState;
  };

  const unsubEditor = editor.subscribe(() => {
    if (targetId !== null) {
      const prev = cachedState;
      const next = recompute();
      if (
        prev.status !== next.status ||
        prev.targetId !== next.targetId ||
        prev.breadcrumbs.length !== next.breadcrumbs.length
      ) {
        notify();
      }
    }
  });

  const zoomTo = (nextTargetId: string): boolean => {
    if (!nextTargetId) return false;
    const blocks = topLevelBlocks(editor, rootKey);
    const idx = resolveHoistTargetIndex(blocks, nextTargetId);
    if (idx < 0) return false;
    const canonical = blockStableId(blocks[idx]);
    const nextAnchor = blockAnchor(blocks[idx]);
    if (
      targetId === canonical &&
      cachedState.status === 'active' &&
      targetAnchor?.kind === nextAnchor.kind
    ) {
      return false;
    }
    targetId = canonical;
    targetAnchor = nextAnchor;
    cachedDoc = null;
    cachedTargetId = null;
    recompute();
    notify();
    return true;
  };

  const zoomRoot = (): void => {
    if (targetId === null && cachedState.status === 'root') return;
    targetId = null;
    targetAnchor = null;
    lastBreadcrumbs = Object.freeze([]);
    lastBreadcrumbAnchors = new Map();
    cachedDoc = null;
    cachedTargetId = null;
    cachedState = ROOT_HOIST_STATE;
    notify();
  };

  const zoomOut = (): boolean => {
    if (targetId === null) return false;
    const state = recompute();
    if (state.nearestValidAncestorId !== null) {
      return zoomTo(state.nearestValidAncestorId);
    }
    zoomRoot();
    return true;
  };

  const fallbackToAncestor = (): boolean => {
    const state = recompute();
    if (state.status !== 'invalidated') return false;
    if (state.nearestValidAncestorId !== null) {
      return zoomTo(state.nearestValidAncestorId);
    }
    zoomRoot();
    return true;
  };

  return {
    destroy: () => {
      unsubEditor();
      listeners.clear();
      targetId = null;
      targetAnchor = null;
      lastBreadcrumbs = Object.freeze([]);
      lastBreadcrumbAnchors = new Map();
      cachedDoc = null;
      cachedTargetId = null;
      cachedState = ROOT_HOIST_STATE;
    },
    fallbackToAncestor,
    snapshot: () => recompute(),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    zoomOut,
    zoomRoot,
    zoomTo,
  };
}
