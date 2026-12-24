import {
  type EditorRead,
  type CapabilitySlot,
  HOOK_PROJECT_READ,
  type DocumentValue,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  type NodeKey,
  type Path,
  pluginNodeType,
  type Range,
  type Reader,
  schemaGet,
  type Transaction,
  blocksInsert,
  childrenGet,
  nodeGet,
  nodeKey as plateNodeKey,
  nodesBlock,
  nodesGet,
  pointsStart,
  selectionGet,
  selectionSet,
  nodesInsert,
  nodesSet,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import { EDITOR_PRESENTATIONS } from '../../core/presentation-bindings';
import { wrapProjectedTransaction } from '../../core/scope-projection';
import { StandardSurfacesPlugin } from '../../core/standard-surfaces';
import {
  buildFoldingRegions,
  createHeadingFoldProvider,
  extractOutline,
  type FoldAnchor,
  type FoldController,
  type FoldingRegions,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
  type HoistController,
  type HoistState,
  type OutlineBreadcrumb,
} from '../../outline';
import { outlineOwners } from './outline-owners';

/** Resolved page placement coordinates for a heading block in paginated mode. */
export type TocPageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

/** Pagination layout introspector interface consumed by table of contents queries. */
export type TocLayoutIntrospector = Readonly<{
  converged: boolean;
  getDisplayPageNumber: (pageIndex: number) => number | null;
  getPageOfBlock: (key: string) => TocPageBlockLocation | null;
  getRunningMarker: (
    pageIndex: number,
    kind: string,
    policy?: 'first' | 'last'
  ) => string | null;
  iterations: number;
  pageCount: number;
}>;

/** Heading outline depth level from 1 to 6. */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Document heading entry extracted for table of contents navigation. */
export interface Heading {
  readonly depth: number;
  readonly id: string;
  readonly key: string;
  readonly level: HeadingLevel;
  readonly pageNumber?: number;
  readonly path: Path;
  readonly title: string;
  readonly type: string;
}

/** Void element node representing a table of contents block. */
export interface TocElement extends ElementNode {
  readonly type: 'toc';
}

/** Configuration options for the table of contents plugin. */
export interface BaseTocPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

/** Runtime state configuring outline auto-unfold and layout introspection. */
export type BaseTocPluginState = Readonly<{
  autoUnfoldOnSelection: boolean;
  layoutIntrospector: TocLayoutIntrospector | null;
}>;

function clampHeadingLevel(raw: number): HeadingLevel {
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  if (raw === 4) return 4;
  if (raw === 5) return 5;
  return 6;
}

function getHeadingLevel(block: Descendant): number | null {
  if (!isElementNode(block)) return null;
  if (/^h[1-6]$/.test(block.type)) return Number(block.type.slice(1));
  if (block.type === 'heading') {
    const raw = Number((block as Record<string, unknown>).level);
    return Number.isFinite(raw) ? clampHeadingLevel(raw) : 1;
  }
  return null;
}

const HEADING_FOLD_PROVIDER = createHeadingFoldProvider({
  getLevel: (block) => getHeadingLevel(block),
});

function blockHasExplicitId(
  block: Descendant
): block is ElementNode & { readonly id: string } {
  return (
    isElementNode(block) && typeof block.id === 'string' && block.id.length > 0
  );
}

function blockStableId(
  editor: Editor,
  block: Descendant,
  blockIndex: number
): string {
  if (blockHasExplicitId(block)) {
    return block.id;
  }
  const key = plateNodeKey(editor, [blockIndex]);
  return key !== null ? String(key) : `block-${blockIndex}`;
}

function blockAnchor(
  editor: Editor,
  block: Descendant,
  blockIndex: number
): FoldAnchor {
  if (blockHasExplicitId(block)) {
    return { id: block.id, kind: 'id' };
  }
  const key = plateNodeKey(editor, [blockIndex]);
  return { key: key ?? `block-${blockIndex}`, kind: 'key' };
}

function findBlockIndexById(blocks: readonly Descendant[], id: string): number {
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (blockHasExplicitId(block) && block.id === id) {
      return i;
    }
  }
  return -1;
}

function findBlockIndexByKey(
  editor: Editor,
  blocks: readonly Descendant[],
  keyNeedle: string
): number {
  for (let i = 0; i < blocks.length; i += 1) {
    const key = plateNodeKey(editor, [i]);
    if (key !== null && String(key) === keyNeedle) {
      return i;
    }
  }
  const byNode = nodesGet(editor, keyNeedle);
  if (byNode && byNode[1].length > 0 && byNode[1][0] < blocks.length) {
    return byNode[1][0];
  }
  return -1;
}

function resolveTargetBlockIndex(
  editor: Editor,
  blocks: readonly Descendant[],
  target: FoldTarget
): number {
  if (Array.isArray(target)) {
    const idx = target[0];
    return typeof idx === 'number' && idx >= 0 && idx < blocks.length
      ? idx
      : -1;
  }
  if (typeof target === 'object' && target !== null && 'kind' in target) {
    if (target.kind === 'id') {
      return findBlockIndexById(blocks, target.id);
    }
    if (target.kind === 'key') {
      return findBlockIndexByKey(editor, blocks, String(target.key));
    }
  }
  const needle = String(target);
  const byId = findBlockIndexById(blocks, needle);
  if (byId >= 0) return byId;
  const byKey = findBlockIndexByKey(editor, blocks, needle);
  if (byKey >= 0) return byKey;
  const headingMatch = /^heading-(\d+)$/.exec(needle);
  if (headingMatch) {
    const outline = extractOutline(blocks);
    const hit = outline[Number(headingMatch[1])];
    if (hit) return hit.blockIndex;
  }
  return -1;
}

function createStatefulFoldController(editor: Editor): FoldController {
  const collapsedIds = new Set<string>();
  const collapsedKeys = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  let cachedVersion = -1;
  let cachedDocRef: readonly Descendant[] | null = null;
  let cachedSnapshot: FoldSnapshot | null = null;

  const notify = () => {
    version += 1;
    cachedSnapshot = null;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const isBlockCollapsed = (block: Descendant, blockIndex: number): boolean => {
    if (blockHasExplicitId(block)) {
      return collapsedIds.has(block.id);
    }
    const stableKey = blockStableId(editor, block, blockIndex);
    return collapsedKeys.has(stableKey) || collapsedIds.has(stableKey);
  };

  const computeRegions = (blocks: readonly Descendant[]): FoldingRegions => {
    const elements = blocks.filter(isElementNode);
    const rawRanges = HEADING_FOLD_PROVIDER.provide(elements, {
      parentPath: [],
      root: 'main',
    });
    const base = buildFoldingRegions(rawRanges);
    if (
      base.length === 0 ||
      (collapsedIds.size === 0 && collapsedKeys.size === 0)
    ) {
      return base;
    }
    return base.withCollapsedSet((regionIndex) => {
      const startIndex = base.getStartIndex(regionIndex);
      const block = blocks[startIndex];
      if (!block) return false;
      return isBlockCollapsed(block, startIndex);
    });
  };

  const getSnapshot = (): FoldSnapshot => {
    const blocks = childrenGet(editor);
    if (
      cachedSnapshot !== null &&
      cachedVersion === version &&
      cachedDocRef === blocks
    ) {
      return cachedSnapshot;
    }
    const regions = computeRegions(blocks);
    cachedVersion = version;
    cachedDocRef = blocks;
    cachedSnapshot = Object.freeze({
      collapsedIntervals: regions.getCollapsedIntervals(),
      regions,
      version,
    });
    return cachedSnapshot;
  };

  const resolveRegion = (
    target: FoldTarget
  ): {
    readonly blockIndex: number;
    readonly hasId: boolean;
    readonly regionIndex: number;
    readonly regions: FoldingRegions;
    readonly stableId: string;
  } | null => {
    const blocks = childrenGet(editor);
    const blockIndex = resolveTargetBlockIndex(editor, blocks, target);
    if (blockIndex < 0) return null;
    const { regions } = getSnapshot();
    const regionIndex = regions.findRegionAtStart(blockIndex);
    if (regionIndex < 0) return null;
    const block = blocks[blockIndex];
    const hasId = blockHasExplicitId(block);
    const stableId = blockStableId(editor, block, blockIndex);
    return { blockIndex, hasId, regionIndex, regions, stableId };
  };

  const unsubEditor = editor.subscribe(() => {
    cachedSnapshot = null;
  });

  const unfoldEnclosing = (blockIndex: number): boolean => {
    const blocks = childrenGet(editor);
    const { regions } = getSnapshot();
    const hiding = regions.findHidingRegions(blockIndex);
    let changed = false;
    for (const rIdx of hiding) {
      const startIdx = regions.getStartIndex(rIdx);
      const block = blocks[startIdx];
      if (!block) continue;
      if (blockHasExplicitId(block)) {
        if (collapsedIds.delete(block.id)) changed = true;
      } else {
        const stableKey = blockStableId(editor, block, startIdx);
        if (collapsedKeys.delete(stableKey)) changed = true;
        if (collapsedIds.delete(stableKey)) changed = true;
      }
    }
    if (changed) notify();
    return changed;
  };

  const revealRange = (range: Range): boolean => {
    const startIdx = range.anchor.path[0];
    const endIdx = range.focus.path[0];
    if (typeof startIdx !== 'number' || typeof endIdx !== 'number') {
      return false;
    }
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);
    let changed = false;
    for (let i = lo; i <= hi; i += 1) {
      if (unfoldEnclosing(i)) changed = true;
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
      let changed = next.size !== prev.size;
      if (!changed) {
        for (const id of next) {
          if (!prev.has(id)) {
            changed = true;
            break;
          }
        }
      }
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
      if (resolved) {
        const bucket = resolved.hasId ? collapsedIds : collapsedKeys;
        if (bucket.has(resolved.stableId)) return false;
        bucket.add(resolved.stableId);
        notify();
        return true;
      }
      return false;
    },
    foldAll: (options) => {
      const blocks = childrenGet(editor);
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
        const startIdx = regions.getStartIndex(i);
        const block = blocks[startIdx];
        if (!block) continue;
        const bucket = blockHasExplicitId(block) ? collapsedIds : collapsedKeys;
        const stableId = blockStableId(editor, block, startIdx);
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
      const blocks = childrenGet(editor);
      const { blockIndex, regionIndex, regions } = resolved;
      const [hiddenStartIndex, hiddenEndIndex] =
        regions.getHiddenRange(regionIndex);
      return Object.freeze({
        anchor: blockAnchor(editor, blocks[blockIndex], blockIndex),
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
      const blocks = childrenGet(editor);
      const idx = resolveTargetBlockIndex(editor, blocks, targetOrRange);
      if (idx < 0) return false;
      return unfoldEnclosing(idx);
    },
    revealRange,
    root: 'main',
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
        if (collapsedIds.has(target)) {
          collapsedIds.delete(target);
        } else {
          collapsedIds.add(target);
        }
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
  lens: null,
  nearestValidAncestorId: null,
  status: 'root',
  targetId: null,
});

function buildBreadcrumbsForBlock(
  editor: Editor,
  blocks: readonly Descendant[],
  targetIdx: number
): readonly OutlineBreadcrumb[] {
  const targetBlock = blocks[targetIdx];
  if (!targetBlock) return [];
  const targetLevel = getHeadingLevel(targetBlock) ?? 7;
  const crumbs: OutlineBreadcrumb[] = [];
  let minLevel = targetLevel;

  for (let i = targetIdx - 1; i >= 0; i -= 1) {
    const lvl = getHeadingLevel(blocks[i]);
    if (lvl !== null && lvl < minLevel) {
      minLevel = lvl;
      crumbs.push({
        id: blockStableId(editor, blocks[i], i),
        kind: 'section',
        label: getPlainText([blocks[i]]),
        path: [i],
      });
    }
  }
  crumbs.reverse();
  crumbs.push({
    id: blockStableId(editor, targetBlock, targetIdx),
    kind: getHeadingLevel(targetBlock) !== null ? 'section' : 'container',
    label: getPlainText([targetBlock]),
    path: [targetIdx],
  });
  return Object.freeze(crumbs);
}

function createSectionLens({
  name,
  projectNodes: project,
}: {
  name: string;
  projectNodes: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
}): NonNullable<HoistState['lens']> {
  const projectValue = (doc: DocumentValue) => ({
    ...doc,
    children: project(doc.children),
  });
  const capability: CapabilitySlot<Record<string, never>> = {
    id: Symbol(name),
    priority: 25,
    hookMask: HOOK_PROJECT_READ,
    createSessionState: () => ({
      state: {},
      projectRead: (view) => ({ ...view, children: project(view.children) }),
    }),
  };
  return {
    capability,
    project,
    projectValue,
    name,
    readOnly: false,
    checkWrite: () => ({ allow: true }),
    definition: { name },
    plugin: definePlugin({
      key: name,
      projectTransaction: wrapProjectedTransaction,
      dependencies: [StandardSurfacesPlugin],
      capabilities: [capability],
    }),
  };
}

function createStatefulHoistController(editor: Editor): HoistController {
  const listeners = new Set<() => void>();
  let targetId: string | null = null;
  let targetAnchor: FoldAnchor | null = null;
  let lastBreadcrumbs: readonly OutlineBreadcrumb[] = Object.freeze([]);
  let lastBreadcrumbAnchors = new Map<string, FoldAnchor>();
  let cachedState: HoistState = ROOT_HOIST_STATE;
  let cachedBlocksRef: readonly Descendant[] | null = null;
  let cachedTargetId: string | null = null;

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const resolveHoistTargetIndex = (
    blocks: readonly Descendant[],
    nextTargetId: string
  ): number => {
    const crumbAnchor = lastBreadcrumbAnchors.get(nextTargetId);
    if (crumbAnchor) {
      const idx = resolveTargetBlockIndex(editor, blocks, crumbAnchor);
      if (idx >= 0) return idx;
    }
    const keyIdx = findBlockIndexByKey(editor, blocks, nextTargetId);
    const idIdx = findBlockIndexById(blocks, nextTargetId);
    if (keyIdx >= 0 && idIdx >= 0 && keyIdx !== idIdx) {
      const keyIsHeading = getHeadingLevel(blocks[keyIdx]) !== null;
      const idIsHeading = getHeadingLevel(blocks[idIdx]) !== null;
      if (!keyIsHeading && idIsHeading) return idIdx;
      return keyIdx;
    }
    if (keyIdx >= 0) return keyIdx;
    if (idIdx >= 0) return idIdx;
    return resolveTargetBlockIndex(editor, blocks, nextTargetId);
  };

  const recompute = (): HoistState => {
    if (targetId === null || targetAnchor === null) {
      cachedBlocksRef = null;
      cachedTargetId = null;
      cachedState = ROOT_HOIST_STATE;
      return cachedState;
    }
    const blocks = childrenGet(editor);
    if (cachedBlocksRef === blocks && cachedTargetId === targetId) {
      return cachedState;
    }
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
      cachedBlocksRef = blocks;
      cachedTargetId = targetId;
      cachedState = Object.freeze({
        breadcrumbs: lastBreadcrumbs,
        invalidationReason: 'target-deleted',
        lens: null,
        nearestValidAncestorId,
        status: 'invalidated',
        targetId,
      });
      return cachedState;
    }
    const breadcrumbs = buildBreadcrumbsForBlock(editor, blocks, idx);
    lastBreadcrumbs = breadcrumbs;
    const nextAnchors = new Map<string, FoldAnchor>();
    for (const crumb of breadcrumbs) {
      const cIdx = crumb.path[0];
      if (typeof cIdx === 'number' && blocks[cIdx]) {
        nextAnchors.set(crumb.id, blockAnchor(editor, blocks[cIdx], cIdx));
      }
    }
    lastBreadcrumbAnchors = nextAnchors;
    const nearestValidAncestorId =
      breadcrumbs.length >= 2 ? (breadcrumbs.at(-2)?.id ?? null) : null;
    cachedBlocksRef = blocks;
    cachedTargetId = targetId;
    cachedState = Object.freeze({
      breadcrumbs,
      invalidationReason: null,
      lens: createSectionLens({
        name: `toc:hoist:${targetId}`,
        projectNodes: (nodes, root) => {
          if (root && root !== 'main') return nodes;
          const start = resolveTargetBlockIndex(
            editor,
            nodes,
            blockAnchor(editor, blocks[idx], idx)
          );
          if (start < 0) return [];
          const level = getHeadingLevel(nodes[start]);
          let end = start + 1;
          if (level !== null) {
            while (
              end < nodes.length &&
              (getHeadingLevel(nodes[end]) ?? 7) > level
            ) {
              end += 1;
            }
          }
          return nodes.slice(start, end);
        },
      }),
      nearestValidAncestorId,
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
    const blocks = childrenGet(editor);
    const idx = resolveHoistTargetIndex(blocks, nextTargetId);
    if (idx < 0) return false;
    const canonical = blockStableId(editor, blocks[idx], idx);
    const nextAnchor = blockAnchor(editor, blocks[idx], idx);
    if (
      targetId === canonical &&
      cachedState.status === 'active' &&
      targetAnchor?.kind === nextAnchor.kind
    ) {
      return false;
    }
    targetId = canonical;
    targetAnchor = nextAnchor;
    cachedBlocksRef = null;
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
    cachedBlocksRef = null;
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
      cachedBlocksRef = null;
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

const outlines =
  /*#__PURE__*/
  new WeakMap<
    object,
    Map<string, { fold: FoldController; hoist: HoistController }>
  >();

const TOC_STATE_GETTERS =
  /*#__PURE__*/
  new WeakMap<object, () => BaseTocPluginState | undefined>();

function resolveTocLayoutIntrospector(
  editor: Editor
): TocLayoutIntrospector | null {
  const entry = editor.kit?.pluginsByKey?.get('toc');
  const live =
    TOC_STATE_GETTERS.get(getRawSession(editor))?.() ??
    (entry &&
      (editor._resolvePlugin?.('toc', entry.handle).state.get() as
        | BaseTocPluginState
        | undefined));
  if (live !== undefined) return live.layoutIntrospector ?? null;
  const raw = editor.kit?.pluginsByKey?.get('toc')?.options as
    | Readonly<{
        initialState?: Partial<BaseTocPluginState>;
        layoutIntrospector?: TocLayoutIntrospector | null;
      }>
    | undefined;
  return (
    raw?.initialState?.layoutIntrospector ?? raw?.layoutIntrospector ?? null
  );
}

function outlineControllers(editor: Editor): {
  fold: FoldController;
  hoist: HoistController;
} {
  const parent = outlineOwners.get(editor);
  if (parent && parent !== editor) {
    return outlineControllers(parent);
  }
  const owner = EDITOR_PRESENTATIONS.get(editor) ?? editor;
  let roots = outlines.get(owner);
  if (!roots) {
    roots = new Map();
    outlines.set(owner, roots);
  }
  const root = editor.state.root ?? 'main';
  let entry = roots.get(root);
  if (!entry) {
    entry = {
      fold: createStatefulFoldController(editor),
      hoist: createStatefulHoistController(editor),
    };
    roots.set(root, entry);
  }
  return entry;
}

function resolvePageForHeadingEntry(
  editor: Editor,
  key: NodeKey | string,
  path: Path | undefined,
  introspector: TocLayoutIntrospector | null
): TocPageBlockLocation | null {
  if (!introspector) return null;
  const direct = introspector.getPageOfBlock(String(key));
  if (direct) return direct;
  const resolvedPath = path ?? nodesGet(editor, key as NodeKey)?.[1];
  const topIdx = resolvedPath?.[0];
  if (topIdx !== undefined) {
    const topKey = plateNodeKey(editor, [topIdx]);
    if (topKey !== null) {
      return introspector.getPageOfBlock(String(topKey));
    }
  }
  return null;
}

const selectEditableAfterToc = (
  tx: Transaction,
  insertedPath: Path,
  root?: string
): void => {
  const parentPath = insertedPath.slice(0, -1);
  const insertIdx = insertedPath.at(-1) ?? 0;
  const nextPath: Path = [...parentPath, insertIdx + 1];
  const nextNode = nodesGet(tx, nextPath, root)?.[0];
  const canUseNext =
    nextNode !== undefined &&
    isElementNode(nextNode) &&
    !tx.schema.isVoid(nextNode.type);
  let pt = canUseNext ? pointsStart(tx, nextPath, root) : null;
  if (
    !pt &&
    !parentPath.length &&
    tx.schema.rootMax !== undefined &&
    tx.children(root).length >= tx.schema.rootMax
  ) {
    pt = pointsStart(tx, insertedPath, root);
  }
  if (!pt) {
    nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
      at: [...parentPath, insertIdx + 1],
      root,
    });
    pt = pointsStart(tx, nextPath, root);
  }
  if (pt) {
    selectionSet(tx, pt);
  }
};

function insertTocInTx(
  tx: Transaction,
  properties?: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
): boolean {
  const optRoot =
    typeof options?.root === 'string' ? options.root : tx.selection()?.root;
  const root =
    typeof optRoot === 'string' && optRoot !== 'main' ? optRoot : undefined;
  const tocNode: TocElement = {
    ...properties,
    children: [{ text: '' }],
    type: 'toc',
  };
  const rawAt = options?.at;
  if (typeof rawAt === 'number' && Number.isSafeInteger(rawAt)) {
    const children = tx.children(root);
    const insertIndex = Math.max(0, Math.min(children.length, rawAt));
    nodesInsert(tx, [tocNode], { at: [insertIndex], root });
    if (options?.select) {
      selectEditableAfterToc(tx, [insertIndex], root);
    }
    return true;
  }
  const currentBlock =
    !options?.after && !options?.before && !options?.at
      ? nodesBlock(tx)
      : undefined;
  const inserted = blocksInsert(tx, tocNode, {
    ...(currentBlock ? { after: currentBlock[1] } : {}),
    replaceEmpty: true,
    ...options,
    ...(options?.select ? { select: false } : {}),
  });
  if (inserted === false || inserted === undefined) return false;
  if (options?.select && Array.isArray(inserted)) {
    selectEditableAfterToc(tx, inserted as Path, root);
  }
  return true;
}

function upsertTocInTx(
  tx: Transaction,
  properties?: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
): boolean {
  const sel = tx.selection();
  let currentTocPath: Path | null = null;
  if (!options?.after && !options?.before && !options?.at) {
    if (sel?.kind === 'node' && sel.paths.length === 1) {
      const node = nodesGet(tx, sel.paths[0], sel.root)?.[0];
      if (node && isElementNode(node) && node.type === 'toc') {
        currentTocPath = sel.paths[0];
      }
    } else {
      const currentBlock = nodesBlock(tx);
      if (
        currentBlock &&
        isElementNode(currentBlock[0]) &&
        currentBlock[0].type === 'toc'
      ) {
        currentTocPath = currentBlock[1];
      }
    }
  }
  if (currentTocPath) {
    if (properties && Object.keys(properties).length > 0) {
      nodesSet(tx, properties, { at: currentTocPath, root: sel?.root });
    }
    if (options?.select) {
      selectEditableAfterToc(tx, currentTocPath, sel?.root);
    }
    return true;
  }
  return insertTocInTx(tx, properties, options);
}

function runTocTxOp(
  target: Editor | Transaction,
  op: (tx: Transaction) => boolean,
  origin: string
): boolean {
  if (!('tx' in target)) {
    return op(target);
  }
  let result = false;
  const commit = target.tx(
    (tx) => {
      result = op(tx);
    },
    { merge: false, origin }
  );
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return false;
  }
  return result;
}

/** Returns the heading fold controller for `editor`. */
export const tocFoldController = (editor: Editor): FoldController =>
  outlineControllers(editor).fold;

/** Returns the section hoist controller for `editor`. */
export const tocHoistController = (editor: Editor): HoistController =>
  outlineControllers(editor).hoist;

/** Collapses all eligible heading fold regions on `editor`. */
export const tocCollapseAll = (
  editor: Editor,
  options?: Readonly<{ kind?: string; maxDepth?: number }>
): boolean => outlineControllers(editor).fold.foldAll(options);

/** Expands all collapsed heading fold regions on `editor`. */
export const tocExpandAll = (editor: Editor): boolean =>
  outlineControllers(editor).fold.unfoldAll();

/** Folds the heading region matching `target` on `editor`. */
export const tocFold = (editor: Editor, target: FoldTarget): boolean =>
  outlineControllers(editor).fold.fold(target);

/** Unfolds the heading region matching `target` on `editor`. */
export const tocUnfold = (editor: Editor, target: FoldTarget): boolean =>
  outlineControllers(editor).fold.unfold(target);

/** Unfolds all collapsed heading regions on `editor`. */
export const tocUnfoldAll = (editor: Editor): boolean =>
  outlineControllers(editor).fold.unfoldAll();

/** Toggles the folded state of the heading region matching `target` on `editor`. */
export const tocToggleFold = (editor: Editor, target: FoldTarget): boolean =>
  outlineControllers(editor).fold.toggle(target);

/** Returns whether the heading region matching `target` is folded on `editor`. */
export const tocIsFolded = (editor: Editor, target: FoldTarget): boolean =>
  outlineControllers(editor).fold.isCollapsed(target);

/** Returns fold region metadata for `target` on `editor`. */
export const tocFoldRegion = (
  editor: Editor,
  target: FoldTarget
): FoldRegionInfo | null =>
  outlineControllers(editor).fold.getRegionFor(target);

/** Returns the current fold snapshot for `editor`. */
export const tocFoldSnapshot = (editor: Editor): FoldSnapshot | null =>
  outlineControllers(editor).fold.snapshot();

/** Returns the current section hoist state for `editor`. */
export const tocHoistState = (editor: Editor): HoistState =>
  outlineControllers(editor).hoist.snapshot();

/** Returns the currently hoisted heading target id on `editor`, or `null`. */
export const tocGetHoistedId = (editor: Editor): string | null =>
  outlineControllers(editor).hoist.snapshot().targetId;

/** Hoists the heading section matching `target` into a focused outline view on `editor`. */
export const tocHoist = (editor: Editor, target: NodeKey | string): boolean => {
  const { fold, hoist } = outlineControllers(editor);
  if (!fold.getRegionFor(target)) return false;
  fold.reveal(target);
  fold.unfold(target);
  return hoist.zoomTo(String(target));
};

/** Exits section hoisting and returns to the root document outline on `editor`. */
export const tocUnhoist = (editor: Editor): void => {
  outlineControllers(editor).hoist.zoomRoot();
};

/** Zooms out one level from the currently hoisted heading section on `editor`. */
export const tocZoomOut = (editor: Editor): boolean =>
  outlineControllers(editor).hoist.zoomOut();

/** Resolves the paginated page location for a heading key on `editor`. */
export const tocPageOfHeading = (
  editor: Editor,
  key: NodeKey | string,
  introspector?: TocLayoutIntrospector | null
): TocPageBlockLocation | null => {
  const resolved =
    introspector === undefined
      ? resolveTocLayoutIntrospector(editor)
      : introspector;
  return resolvePageForHeadingEntry(editor, key, undefined, resolved);
};

/** Returns full outline heading entries with optional page numbers from `editor`. */
export const tocGetHeadings = (editor: Editor): readonly Heading[] => {
  const introspector = resolveTocLayoutIntrospector(editor);
  return extractOutline(childrenGet(editor)).map((item, idx) => {
    const level = clampHeadingLevel(item.level);
    const nodeKey = plateNodeKey(editor, item.path);
    const key = nodeKey !== null ? String(nodeKey) : `heading-${idx}`;
    const pageNumber =
      resolvePageForHeadingEntry(editor, key, item.path, introspector)
        ?.displayPageNumber ?? undefined;
    return {
      depth: level,
      id: `heading-${idx}`,
      key,
      level,
      ...(pageNumber !== undefined ? { pageNumber } : {}),
      path: item.path,
      title: item.text,
      type: `h${level}`,
    };
  });
};

/** Reads visible table-of-contents headings and optional page numbers from `editor`. */
export const tocHeadings = (
  editor: Editor,
  options?: Readonly<{ maxDepth?: number }>
): TocHeading[] => {
  const entry = editor.kit?.pluginsByKey?.get('toc');
  if (entry && entry.handle !== BaseTocPlugin) {
    const resolved = editor.plugin(entry.handle);
    const readSurface = Reflect.get(resolved, 'read') as
      | {
          readonly headings?: (
            opts?: Readonly<{ maxDepth?: number }>
          ) => TocHeading[];
        }
      | undefined;
    if (typeof readSurface?.headings === 'function') {
      return readSurface.headings(options);
    }
  }
  return readTocHeadings(
    {
      editor,
      introspector: resolveTocLayoutIntrospector(editor),
      state: editor,
    },
    options
  );
};

/** Inserts a table-of-contents block in `target`. */
export const tocInsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
): boolean =>
  runTocTxOp(
    target,
    (tx) => insertTocInTx(tx, properties, options),
    'toc:insert'
  );

/** Updates the active table-of-contents block or inserts one in `target`. */
export const tocUpsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
): boolean =>
  runTocTxOp(
    target,
    (tx) => upsertTocInTx(tx, properties, options),
    'toc:upsert'
  );

const defaultTocOptions: BaseTocPluginOptions = {};

/** Headless plugin providing table of contents blocks, folding, and hoisting. */
export const BaseTocPlugin = definePlugin({
  __nodeType: pluginNodeType<TocElement>(),
  activate: ({ editor, state }) => {
    const session = getRawSession(editor as Editor);
    const st = state as { readonly get: () => BaseTocPluginState };
    const getter = () => st.get();
    TOC_STATE_GETTERS.set(session, getter);
    return () => {
      if (TOC_STATE_GETTERS.get(session) === getter) {
        TOC_STATE_GETTERS.delete(session);
      }
    };
  },
  contributions: [
    {
      point: { id: 'pagination-flow-source' },
      value: {
        name: 'toc.pagination',
        compute: (read: EditorRead) => {
          const blocks = new Map<string, { layoutDependent: true }>();
          for (const node of childrenGet(read)) {
            if (node.type !== 'toc') continue;
            const key = plateNodeKey(read, node);
            if (key) blocks.set(key, { layoutDependent: true });
          }
          return { blocks };
        },
        equals: (
          prev: { blocks: ReadonlyMap<string, unknown> },
          next: { blocks: ReadonlyMap<string, unknown> }
        ) =>
          prev.blocks.size === next.blocks.size &&
          [...prev.blocks.keys()].every((key) => next.blocks.has(key)),
      },
    },
    { point: { id: 'dom.revealTarget' }, value: revealTocTarget },
  ],
  api: ({ editor, state }) => {
    const st = state as {
      readonly get: (key?: string) => unknown;
    };
    const readIntrospector = (): TocLayoutIntrospector | null =>
      (st.get('layoutIntrospector') as TocLayoutIntrospector | null) ?? null;

    const getHeadings = (): readonly Heading[] => {
      const introspector = readIntrospector();
      return extractOutline(childrenGet(editor)).map((item, idx) => {
        const level = clampHeadingLevel(item.level);
        const nodeKey = plateNodeKey(editor, item.path);
        const key = nodeKey !== null ? String(nodeKey) : `heading-${idx}`;
        const pageNumber =
          resolvePageForHeadingEntry(editor, key, item.path, introspector)
            ?.displayPageNumber ?? undefined;
        return {
          depth: level,
          id: `heading-${idx}`,
          key,
          level,
          ...(pageNumber !== undefined ? { pageNumber } : {}),
          path: item.path,
          title: item.text,
          type: `h${level}`,
        };
      });
    };

    return {
      collapseAll: (
        options?: Readonly<{ kind?: string; maxDepth?: number }>
      ): boolean => tocCollapseAll(editor, options),
      expandAll: (): boolean => tocExpandAll(editor),
      fold: (target: FoldTarget) => tocFold(editor, target),
      unfold: (target: FoldTarget) => tocUnfold(editor, target),
      unfoldAll: () => tocUnfoldAll(editor),
      hoistState: () => tocHoistState(editor),
      zoomOut: () => tocZoomOut(editor),
      foldController: (): FoldController => tocFoldController(editor),
      foldRegion: (target: FoldTarget): FoldRegionInfo | null =>
        tocFoldRegion(editor, target),
      foldSnapshot: (): FoldSnapshot | null => tocFoldSnapshot(editor),
      getHeadings,
      getHoistedId: (): string | null => tocGetHoistedId(editor),
      headings: (): TocHeading[] =>
        readTocHeadings({
          editor,
          state: editor,
          introspector: readIntrospector(),
        }),
      hoist: (target: NodeKey | string): boolean => tocHoist(editor, target),
      hoistController: (): HoistController => tocHoistController(editor),
      isFolded: (target: FoldTarget): boolean => tocIsFolded(editor, target),
      pageOfHeading: (
        key: NodeKey | string,
        introspector?: TocLayoutIntrospector | null
      ): TocPageBlockLocation | null => {
        const resolved =
          introspector === undefined ? readIntrospector() : introspector;
        return resolvePageForHeadingEntry(editor, key, undefined, resolved);
      },
      toggleFold: (target: FoldTarget): boolean =>
        tocToggleFold(editor, target),
      unhoist: (): void => {
        tocUnhoist(editor);
      },
    };
  },
  commands: ({ editor }) => {
    const insert = (
      properties?: Readonly<Record<string, unknown>>,
      options?: Readonly<Record<string, unknown>>
    ): boolean => {
      const children = childrenGet(editor);
      const rawAt = options?.at;
      let insertIndex = children.length;
      if (typeof rawAt === 'number' && Number.isSafeInteger(rawAt)) {
        insertIndex = Math.max(0, Math.min(children.length, rawAt));
      } else if (Array.isArray(rawAt) && typeof rawAt[0] === 'number') {
        insertIndex = Math.max(0, Math.min(children.length, rawAt[0]));
      } else {
        const sel = selectionGet(editor);
        if (sel && 'anchor' in sel && typeof sel.anchor?.path[0] === 'number') {
          insertIndex = Math.min(children.length, sel.anchor.path[0] + 1);
        }
      }
      const tocNode: TocElement = {
        ...properties,
        children: [{ text: '' }],
        type: 'toc',
      };
      const commit = editor.tx(
        (tx) => {
          nodesInsert(tx, [tocNode], { at: [insertIndex] });
        },
        { merge: false, origin: 'toc:insert' }
      );
      return commit !== null;
    };

    const upsert = (
      properties?: Readonly<Record<string, unknown>>,
      options?: Readonly<Record<string, unknown>>
    ): boolean => {
      const sel = selectionGet(editor);
      let currentTocPath: Path | null = null;
      if (sel) {
        const candidatePath =
          sel.kind === 'text'
            ? sel.anchor.path.slice(0, 1)
            : sel.kind === 'node' && sel.paths.length > 0
              ? sel.paths[0]
              : null;
        if (candidatePath && candidatePath.length > 0) {
          const node = nodeGet(editor, candidatePath, sel.root);
          if (node && isElementNode(node) && node.type === 'toc') {
            currentTocPath = candidatePath;
          }
        }
      }
      if (currentTocPath) {
        if (properties && Object.keys(properties).length > 0) {
          const commit = editor.tx(
            (tx) => {
              nodesSet(tx, properties, { at: currentTocPath, root: sel?.root });
            },
            { merge: false, origin: 'toc:upsert' }
          );
          return commit !== null;
        }
        return true;
      }
      return insert(properties, options);
    };

    return {
      insert,
      upsert,
    };
  },
  key: 'toc',
  node: { type: 'toc', void: true },
  options: defaultTocOptions,
  stateFields: (): BaseTocPluginState => ({
    autoUnfoldOnSelection: true,
    layoutIntrospector: null,
  }),
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    return {
      insert: (
        properties?: Readonly<Record<string, unknown>>,
        options?: Readonly<Record<string, unknown>>
      ): boolean => insertTocInTx(tx, properties, options),
      upsert: (
        properties?: Readonly<Record<string, unknown>>,
        options?: Readonly<Record<string, unknown>>
      ): boolean => upsertTocInTx(tx, properties, options),
    };
  },
});

function revealTocTarget(editor: Editor, target: Range | FoldTarget): boolean {
  const changed = tocFoldController(editor).reveal(target);
  const hoisted = tocHoistState(editor).targetId;
  if (!hoisted) return changed;
  const region = tocFoldRegion(editor, hoisted);
  const index =
    typeof target === 'object' && 'anchor' in target
      ? target.anchor.path[0]
      : resolveTargetBlockIndex(editor, childrenGet(editor), target);
  if (
    region &&
    index >= 0 &&
    (index < region.startIndex || index > region.endIndex)
  ) {
    tocUnhoist(editor);
    return true;
  }
  return changed;
}

/** Compact heading entry returned by `readTocHeadings` and `tocHeadings`. */
export type TocHeading = {
  key: string;
  level: HeadingLevel;
  title: string;
  pageNumber?: number;
};

function isDeleted(node: Descendant) {
  return (
    Array.isArray(node.authored) &&
    node.authored.some((mark) => mark.kind === 'delete')
  );
}

function titleOf(node: Descendant): string {
  if (isDeleted(node)) return '';
  return isElementNode(node) ? node.children.map(titleOf).join('') : node.text;
}

/** Reads the heading titles, runtime keys and optional page numbers from a document view. */
export function readTocHeadings(
  input:
    | Editor
    | {
        editor: Editor;
        state: EditorRead | Reader;
        introspector?: TocLayoutIntrospector | null;
      },
  options?: Readonly<{ maxDepth?: number }>
): TocHeading[] {
  const { editor, state, introspector } =
    'editor' in input && 'state' in input
      ? input
      : { editor: input, state: input as Reader, introspector: null };
  const entry = editor.kit.pluginsByKey.get('heading');
  if (!entry) return [];
  const portal =
    typeof editor.plugin === 'function' ? editor.plugin(entry.handle) : null;
  const readObj = portal ? Reflect.get(portal, 'read') : undefined;
  const customLevel = readObj ? Reflect.get(readObj, 'level') : undefined;
  const readHeadingLevel =
    typeof customLevel === 'function'
      ? (node: ElementNode): number | undefined =>
          (customLevel as (n: unknown) => number | undefined)(
            node.type === entry.elementType && node.type !== 'heading'
              ? { ...node, type: 'heading' }
              : node
          )
      : !portal && entry.handle.spec.read
        ? (node: ElementNode): number | undefined =>
            getHeadingLevel(
              node.type === entry.elementType && node.type !== 'heading'
                ? { ...node, type: 'heading' }
                : node
            ) ?? undefined
        : null;
  if (!readHeadingLevel) return [];
  const result: TocHeading[] = [];
  const walk = (nodes: readonly Descendant[], top?: Descendant) => {
    for (const node of nodes) {
      if (!isElementNode(node) || isDeleted(node)) continue;
      const level = readHeadingLevel(node);
      if (level && level <= (options?.maxDepth ?? 6)) {
        const key = plateNodeKey(state, node);
        const title = titleOf(node).trim();
        if (title && key) {
          const pageNumber = (
            introspector?.getPageOfBlock(key) ??
            (top
              ? introspector?.getPageOfBlock(String(plateNodeKey(state, top)))
              : null)
          )?.displayPageNumber;
          result.push({
            key,
            level: clampHeadingLevel(level),
            title,
            ...(pageNumber != null ? { pageNumber } : {}),
          });
        }
      }
      if (!schemaGet(state).isVoid(node.type)) walk(node.children, top ?? node);
    }
  };
  walk(childrenGet(state));
  return result;
}

export * from '../../outline';
export * from '../../workspace/skeleton';
