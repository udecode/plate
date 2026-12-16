import {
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
} from '../../core';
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

type TocPageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

type TocLayoutIntrospector = Readonly<{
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

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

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

export interface TocElement extends ElementNode {
  readonly type: 'toc';
}

export interface BaseTocPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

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

function blockStableId(
  editor: Editor,
  block: Descendant,
  blockIndex: number
): string {
  if (
    isElementNode(block) &&
    typeof block.id === 'string' &&
    block.id.length > 0
  ) {
    return block.id;
  }
  const key = editor.read.key([blockIndex]);
  return key !== null ? String(key) : `block-${blockIndex}`;
}

function blockAnchor(
  editor: Editor,
  block: Descendant,
  blockIndex: number
): FoldAnchor {
  if (
    isElementNode(block) &&
    typeof block.id === 'string' &&
    block.id.length > 0
  ) {
    return { id: block.id, kind: 'id' };
  }
  const key = editor.read.key([blockIndex]);
  return { key: key ?? `block-${blockIndex}`, kind: 'key' };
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
  if (typeof target === 'object' && target !== null) {
    if ('kind' in target && target.kind === 'id') {
      return resolveTargetBlockIndex(editor, blocks, target.id);
    }
    if ('kind' in target && target.kind === 'key') {
      return resolveTargetBlockIndex(editor, blocks, target.key);
    }
  }
  const needle = String(target);
  const byNode = editor.read.nodes.get(needle);
  if (byNode && byNode[1].length > 0) {
    return byNode[1][0];
  }
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (
      isElementNode(block) &&
      typeof block.id === 'string' &&
      block.id === needle
    ) {
      return i;
    }
    const key = editor.read.key([i]);
    if (key !== null && String(key) === needle) {
      return i;
    }
  }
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

  const computeRegions = (blocks: readonly Descendant[]): FoldingRegions => {
    const elements = blocks.filter(isElementNode);
    const rawRanges = HEADING_FOLD_PROVIDER.provide(elements, {
      parentPath: [],
      root: 'main',
    });
    const base = buildFoldingRegions(rawRanges);
    if (base.length === 0 || collapsedIds.size === 0) return base;
    return base.withCollapsedSet((regionIndex) => {
      const startIndex = base.getStartIndex(regionIndex);
      const block = blocks[startIndex];
      if (!block) return false;
      const stableId = blockStableId(editor, block, startIndex);
      const key = editor.read.key([startIndex]);
      return (
        collapsedIds.has(stableId) ||
        (key !== null && collapsedIds.has(String(key)))
      );
    });
  };

  const getSnapshot = (): FoldSnapshot => {
    const blocks = editor.read.children();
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
    readonly regionIndex: number;
    readonly regions: FoldingRegions;
    readonly stableId: string;
  } | null => {
    const blocks = editor.read.children();
    const blockIndex = resolveTargetBlockIndex(editor, blocks, target);
    if (blockIndex < 0) return null;
    const { regions } = getSnapshot();
    const regionIndex = regions.findRegionAtStart(blockIndex);
    if (regionIndex < 0) return null;
    const stableId = blockStableId(editor, blocks[blockIndex], blockIndex);
    return { blockIndex, regionIndex, regions, stableId };
  };

  const unsubEditor = editor.subscribe(() => {
    cachedSnapshot = null;
  });

  const unfoldEnclosing = (blockIndex: number): boolean => {
    const blocks = editor.read.children();
    const { regions } = getSnapshot();
    const hiding = regions.findHidingRegions(blockIndex);
    let changed = false;
    for (const rIdx of hiding) {
      const startIdx = regions.getStartIndex(rIdx);
      const block = blocks[startIdx];
      if (!block) continue;
      const stableId = blockStableId(editor, block, startIdx);
      const key = editor.read.key([startIdx]);
      if (collapsedIds.delete(stableId)) changed = true;
      if (key !== null && collapsedIds.delete(String(key))) changed = true;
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

  return {
    deserialize: (ids) => {
      const next = new Set(ids);
      let changed = next.size !== collapsedIds.size;
      if (!changed) {
        for (const id of next) {
          if (!collapsedIds.has(id)) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return false;
      collapsedIds.clear();
      for (const id of next) collapsedIds.add(id);
      notify();
      return true;
    },
    destroy: () => {
      unsubEditor();
      listeners.clear();
      collapsedIds.clear();
      cachedSnapshot = null;
    },
    fold: (target) => {
      const resolved = resolveRegion(target);
      if (resolved) {
        if (collapsedIds.has(resolved.stableId)) return false;
        collapsedIds.add(resolved.stableId);
        notify();
        return true;
      }
      if (typeof target === 'string' && target.length > 0) {
        if (collapsedIds.has(target)) return false;
        collapsedIds.add(target);
        notify();
        return true;
      }
      return false;
    },
    foldAll: (options) => {
      const blocks = editor.read.children();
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
        const stableId = blockStableId(editor, block, startIdx);
        if (!collapsedIds.has(stableId)) {
          collapsedIds.add(stableId);
          changed = true;
        }
      }
      if (changed) notify();
      return changed;
    },
    getRegionFor: (target): FoldRegionInfo | null => {
      const resolved = resolveRegion(target);
      if (!resolved) return null;
      const blocks = editor.read.children();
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
        return collapsedIds.has(resolved.stableId);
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
      const blocks = editor.read.children();
      const idx = resolveTargetBlockIndex(editor, blocks, targetOrRange);
      if (idx < 0) return false;
      return unfoldEnclosing(idx);
    },
    revealRange,
    root: 'main',
    serialize: () => [...collapsedIds],
    snapshot: getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle: (target) => {
      const resolved = resolveRegion(target);
      const id =
        resolved?.stableId ??
        (typeof target === 'string' && target.length > 0 ? target : null);
      if (!id) return false;
      if (collapsedIds.has(id)) {
        collapsedIds.delete(id);
      } else {
        collapsedIds.add(id);
      }
      notify();
      return true;
    },
    unfold: (target) => {
      const resolved = resolveRegion(target);
      if (resolved) {
        if (!collapsedIds.delete(resolved.stableId)) return false;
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
      if (collapsedIds.size === 0) return false;
      collapsedIds.clear();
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

function createStatefulHoistController(editor: Editor): HoistController {
  const listeners = new Set<() => void>();
  let targetId: string | null = null;
  let lastBreadcrumbs: readonly OutlineBreadcrumb[] = Object.freeze([]);
  let cachedState: HoistState = ROOT_HOIST_STATE;

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const recompute = (): HoistState => {
    if (targetId === null) {
      cachedState = ROOT_HOIST_STATE;
      return cachedState;
    }
    const blocks = editor.read.children();
    const idx = resolveTargetBlockIndex(editor, blocks, targetId);
    if (idx < 0) {
      let nearestValidAncestorId: string | null = null;
      for (let i = lastBreadcrumbs.length - 2; i >= 0; i -= 1) {
        const anc = lastBreadcrumbs[i];
        if (resolveTargetBlockIndex(editor, blocks, anc.id) >= 0) {
          nearestValidAncestorId = anc.id;
          break;
        }
      }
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
    const nearestValidAncestorId =
      breadcrumbs.length >= 2 ? (breadcrumbs.at(-2)?.id ?? null) : null;
    cachedState = Object.freeze({
      breadcrumbs,
      invalidationReason: null,
      lens: null,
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
    const blocks = editor.read.children();
    const idx = resolveTargetBlockIndex(editor, blocks, nextTargetId);
    if (idx < 0) return false;
    const canonical = blockStableId(editor, blocks[idx], idx);
    if (targetId === canonical && cachedState.status === 'active') return false;
    targetId = canonical;
    recompute();
    notify();
    return true;
  };

  const zoomRoot = (): void => {
    if (targetId === null && cachedState.status === 'root') return;
    targetId = null;
    lastBreadcrumbs = Object.freeze([]);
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
      lastBreadcrumbs = Object.freeze([]);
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

const defaultTocOptions: BaseTocPluginOptions = {};

export const BaseTocPlugin = definePlugin({
  __nodeType: pluginNodeType<TocElement>(),
  api: ({ editor, state }) => {
    const foldCtrl = createStatefulFoldController(editor);
    const hoistCtrl = createStatefulHoistController(editor);

    const getHeadings = (): readonly Heading[] =>
      extractOutline(editor.read.children()).map((item, idx) => {
        const level = clampHeadingLevel(item.level);
        const nodeKey = editor.read.key(item.path);
        const key = nodeKey !== null ? String(nodeKey) : `heading-${idx}`;
        return {
          depth: level,
          id: `heading-${idx}`,
          key,
          level,
          path: item.path,
          title: item.text,
          type: `h${level}`,
        };
      });

    return {
      collapseAll: (
        options?: Readonly<{ kind?: string; maxDepth?: number }>
      ): boolean => foldCtrl.foldAll(options),
      expandAll: (): boolean => foldCtrl.unfoldAll(),
      foldController: (): FoldController => foldCtrl,
      foldRegion: (target: FoldTarget): FoldRegionInfo | null =>
        foldCtrl.getRegionFor(target),
      foldSnapshot: (): FoldSnapshot | null => foldCtrl.snapshot(),
      getHeadings,
      getHoistedId: (): string | null => hoistCtrl.snapshot().targetId,
      headings: getHeadings,
      hoist: (target: NodeKey | string): boolean =>
        hoistCtrl.zoomTo(String(target)),
      hoistController: (): HoistController => hoistCtrl,
      isFolded: (target: FoldTarget): boolean => foldCtrl.isCollapsed(target),
      pageOfHeading: (
        key: NodeKey | string,
        introspector?: TocLayoutIntrospector | null
      ): TocPageBlockLocation | null => {
        const resolved =
          introspector === undefined
            ? state.get('layoutIntrospector')
            : introspector;
        return resolved ? resolved.getPageOfBlock(String(key)) : null;
      },
      toggleFold: (target: FoldTarget): boolean => foldCtrl.toggle(target),
      unhoist: (): void => {
        hoistCtrl.zoomRoot();
      },
    };
  },
  commands: ({ editor }) => {
    const insert = (
      properties?: Readonly<Record<string, unknown>>,
      options?: Readonly<Record<string, unknown>>
    ): boolean => {
      const children = editor.read.children();
      const rawAt = options?.at;
      let insertIndex = children.length;
      if (typeof rawAt === 'number' && Number.isSafeInteger(rawAt)) {
        insertIndex = Math.max(0, Math.min(children.length, rawAt));
      } else if (Array.isArray(rawAt) && typeof rawAt[0] === 'number') {
        insertIndex = Math.max(0, Math.min(children.length, rawAt[0]));
      } else {
        const sel = editor.read.selection();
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
          tx.insertNodes([], insertIndex, [tocNode]);
        },
        { merge: false, origin: 'toc:insert' }
      );
      return commit !== null;
    };

    const upsert = (
      properties?: Readonly<Record<string, unknown>>,
      options?: Readonly<Record<string, unknown>>
    ): boolean => {
      const children = editor.read.children();
      const existingIdx = children.findIndex(
        (node) => isElementNode(node) && node.type === 'toc'
      );
      if (existingIdx !== -1) {
        if (properties && Object.keys(properties).length > 0) {
          const commit = editor.tx(
            (tx) => {
              tx.setNodeProps([existingIdx], properties);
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
});
