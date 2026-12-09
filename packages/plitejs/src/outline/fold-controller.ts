import {
  type Descendant,
  type Editor,
  ElementApi,
  type NodeKey,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  type ReadElement,
  type RootKey,
  SelectionApi,
  type Value,
} from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import type { FoldInterval, FoldingRegions } from './folding-regions';
import { computeFoldingRegions, type FoldProvider } from './providers';

/** Tagged block anchor keeping durable `element.id` and ephemeral `NodeKey` namespaces disjoint. */
export type FoldAnchor =
  | Readonly<{ id: string; kind: 'id' }>
  | Readonly<{ key: NodeKey; kind: 'key' }>;

/** Target accepted by `FoldController` query and mutation methods. */
export type FoldTarget = FoldAnchor | Path | string;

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

/** Options for `createFoldController`. */
export type FoldControllerOptions = Readonly<{
  /** Automatically unfold enclosing folds when selection lands inside a hidden block (default `false`). */
  autoUnfoldOnSelection?: boolean;
  /** Durable block `id`s initially collapsed. */
  initialCollapsed?: readonly string[];
  /** Composable `FoldProvider`s computing foldable sibling ranges. */
  providers: readonly FoldProvider[];
  /** Document root observed by this controller (default `'main'`). */
  root?: RootKey;
}>;

/** View-local, transaction-mapped outline folding controller over stable CRDT block IDs. */
export type FoldController = Readonly<{
  /** Restore collapsed durable block `id`s (pruning any absent from the current document). */
  deserialize: (ids: readonly string[]) => boolean;
  /** Unsubscribe from editor commits and clear listeners. */
  destroy: () => void;
  /** Collapse the region anchored at `target`. Returns `true` when state changed. */
  fold: (target: FoldTarget) => boolean;
  /** Collapse all matching regions (optionally filtered by `kind` and/or `maxDepth`). */
  foldAll: (
    options?: Readonly<{ kind?: string; maxDepth?: number }>
  ) => boolean;
  /** Read metadata for the region anchored at `target`, or `null`. */
  getRegionFor: (target: FoldTarget) => FoldRegionInfo | null;
  /** Read current bit-packed `FoldingRegions` table. */
  getRegions: () => FoldingRegions;
  /** Whether the region anchored at `target` is currently collapsed. */
  isCollapsed: (target: FoldTarget) => boolean;
  /** Unfold every enclosing region hiding `target` or `range`. */
  reveal: (target: FoldTarget | Range) => boolean;
  /** Structural `SearchViewportTarget`/`DOMCoverage` helper unfolding every fold hiding `range`. */
  revealRange: (range: Range) => boolean;
  /** Document root observed by this controller. */
  readonly root: RootKey;
  /** Serialize currently collapsed durable block `id`s (omitting `id`-less runtime `NodeKey`s). */
  serialize: () => readonly string[];
  /** Referentially stable snapshot for `useSyncExternalStore`. */
  snapshot: () => FoldSnapshot;
  /** Subscribe to region or collapse state changes. */
  subscribe: (listener: () => void) => () => void;
  /** Toggle collapsed state for the region anchored at `target`. */
  toggle: (target: FoldTarget) => boolean;
  /** Expand the region anchored at `target`. Returns `true` when state changed. */
  unfold: (target: FoldTarget) => boolean;
  /** Expand all currently collapsed regions. */
  unfoldAll: () => boolean;
}>;

const isFillElementId = (id: string): boolean => /^fill\.\d+$/.test(id);

export const readBlockId = (node: Descendant | undefined): string | null => {
  if (!node || !ElementApi.isElement(node)) return null;
  const raw = (node as Readonly<{ id?: unknown }>).id;

  return typeof raw === 'string' && raw.length > 0 && !isFillElementId(raw)
    ? raw
    : null;
};

export const readRootChildren = (
  editor: Editor,
  root: RootKey
): readonly ReadElement[] => {
  const nodes = editor.read((state) =>
    root === MAIN_ROOT_KEY ? state.children() : (state.root(root) ?? [])
  );

  return nodes;
};

export const keyOfTopLevel = (
  editor: Editor,
  root: RootKey,
  index: number
): NodeKey | null => {
  const location =
    root === MAIN_ROOT_KEY ? [index] : { offset: 0, path: [index], root };

  return editor.key(location) ?? null;
};

const areIntervalsEqual = (
  a: readonly FoldInterval[],
  b: readonly FoldInterval[]
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].startIndex !== b[i].startIndex ||
      a[i].endIndex !== b[i].endIndex
    ) {
      return false;
    }
  }

  return true;
};

const areRegionStructuresEqual = (
  a: FoldingRegions,
  b: FoldingRegions
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a.getStartIndex(i) !== b.getStartIndex(i) ||
      a.getEndIndex(i) !== b.getEndIndex(i) ||
      a.includesHeader(i) !== b.includesHeader(i) ||
      a.isCollapsed(i) !== b.isCollapsed(i)
    ) {
      return false;
    }
  }

  return true;
};

type FoldControllerInternal = Readonly<{
  editor: Editor;
  getChildren: () => readonly ReadElement[];
}>;

export const FOLD_CONTROLLER_INTERNALS = new WeakMap<
  FoldController,
  FoldControllerInternal
>();

/**
 * Create a view-local, transaction-mapped `FoldController` over `editor`.
 * Fold state lives outside the CRDT document, tracks blocks by durable
 * `element.id` (falling back to runtime `NodeKey` and migrating automatically
 * if an `id`-less block gains an `id`), preserves nested fold memory when
 * outer regions expand, and prunes deleted anchors on commit.
 */
export const createFoldController = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editorInput: Editor<V, TPlugins>,
  options: FoldControllerOptions
): FoldController => {
  const editor = editorInput as unknown as Editor;
  const root: RootKey = options.root ?? MAIN_ROOT_KEY;
  const providers = Object.freeze([...options.providers]);
  const autoUnfoldOnSelection = options.autoUnfoldOnSelection === true;

  const collapsedIds = new Set<string>();
  const collapsedKeys = new Set<NodeKey>();
  const listeners = new Set<() => void>();

  if (options.initialCollapsed) {
    for (const id of options.initialCollapsed) {
      if (typeof id === 'string' && id.length > 0 && !isFillElementId(id)) {
        collapsedIds.add(id);
      }
    }
  }

  let destroyed = false;
  let version = 0;
  let pendingNotify = false;
  let suppressingAutoUnfold = false;
  let lastChildrenRef: readonly ReadElement[] | null = null;
  let baseRegions: FoldingRegions = computeFoldingRegions([], providers, {
    parentPath: [],
    root,
  });
  let currentRegions: FoldingRegions = baseRegions;
  let regionAnchors: FoldAnchor[] = [];
  let keyToIndex = new Map<NodeKey, number>();
  let idToIndex = new Map<string, number>();
  let lastSnapshot: FoldSnapshot = Object.freeze({
    collapsedIntervals: currentRegions.getCollapsedIntervals(),
    regions: currentRegions,
    version,
  });

  const flushListeners = () => {
    pendingNotify = false;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const emit = () => {
    version += 1;
    lastSnapshot = Object.freeze({
      collapsedIntervals: currentRegions.getCollapsedIntervals(),
      regions: currentRegions,
      version,
    });
    flushListeners();
  };

  const isAnchorCollapsed = (anchor: FoldAnchor): boolean =>
    anchor.kind === 'id'
      ? collapsedIds.has(anchor.id)
      : collapsedKeys.has(anchor.key);

  const setAnchorCollapsedRaw = (
    anchor: FoldAnchor,
    collapsed: boolean
  ): void => {
    if (anchor.kind === 'id') {
      if (collapsed) collapsedIds.add(anchor.id);
      else collapsedIds.delete(anchor.id);
    } else if (collapsed) {
      collapsedKeys.add(anchor.key);
    } else {
      collapsedKeys.delete(anchor.key);
    }
  };

  const wouldHideAllBlocks = (
    regions: FoldingRegions,
    blockCount: number
  ): boolean => {
    if (blockCount === 0) return false;
    const intervals = regions.getCollapsedIntervals();
    let hidden = 0;

    for (const iv of intervals) {
      hidden += iv.endIndex - iv.startIndex + 1;
    }

    return hidden >= blockCount;
  };

  /**
   * Enforce the non-empty-document law in O(R) by clearing the last outermost
   * collapsed region(s) only when every block in `blockCount` would be hidden.
   */
  const clampNonEmptyCollapse = (
    rawRegions: FoldingRegions,
    blockCount: number
  ): FoldingRegions => {
    let candidate = rawRegions.withCollapsedSet((i) =>
      isAnchorCollapsed(regionAnchors[i])
    );

    while (wouldHideAllBlocks(candidate, blockCount)) {
      const intervals = candidate.getCollapsedIntervals();
      const lastInterval = intervals.at(-1);

      if (!lastInterval) break;

      const hiding = candidate.findHidingRegions(lastInterval.startIndex);
      let cleared = false;

      for (const r of hiding) {
        if (candidate.isCollapsed(r)) {
          setAnchorCollapsedRaw(regionAnchors[r], false);
          cleared = true;
        }
      }
      if (!cleared) break;
      candidate = rawRegions.withCollapsedSet((i) =>
        isAnchorCollapsed(regionAnchors[i])
      );
    }

    return candidate;
  };

  const applyCollapseBits = (
    children: readonly ReadElement[],
    rawRegions: FoldingRegions
  ): FoldingRegions => {
    const anchors: FoldAnchor[] = new Array(rawRegions.length);

    for (let i = 0; i < rawRegions.length; i += 1) {
      const startIdx = rawRegions.getStartIndex(i);
      const id = readBlockId(children[startIdx]);
      const key = keyOfTopLevel(editor, root, startIdx);

      if (id !== null) {
        // Migrate ephemeral NodeKey collapse state when an id-less block gains a durable id.
        if (key && collapsedKeys.has(key)) {
          collapsedKeys.delete(key);
          collapsedIds.add(id);
        }
        anchors[i] = Object.freeze({ id, kind: 'id' as const });
      } else {
        anchors[i] = Object.freeze({
          key: key ?? (`__idx:${startIdx}` as NodeKey),
          kind: 'key' as const,
        });
      }
    }

    regionAnchors = anchors;

    return clampNonEmptyCollapse(rawRegions, children.length);
  };

  const syncFromEditor = (notify: boolean): void => {
    const children = readRootChildren(editor, root);

    if (children === lastChildrenRef) {
      if (notify && pendingNotify) {
        flushListeners();
      }
      return;
    }

    const prevRegions = currentRegions;
    const prevIntervals = prevRegions.getCollapsedIntervals();

    lastChildrenRef = children;
    keyToIndex = new Map();
    idToIndex = new Map();

    const liveIds = new Set<string>();
    const liveKeys = new Set<NodeKey>();

    for (let i = 0; i < children.length; i += 1) {
      const id = readBlockId(children[i]);
      const key = keyOfTopLevel(editor, root, i);

      if (key) {
        liveKeys.add(key);
        keyToIndex.set(key, i);
        if (id !== null && collapsedKeys.has(key)) {
          collapsedKeys.delete(key);
          collapsedIds.add(id);
        }
      }
      if (id !== null) {
        liveIds.add(id);
        if (!idToIndex.has(id)) idToIndex.set(id, i);
      }
    }

    // Prune anchors whose blocks no longer exist in this root.
    for (const id of [...collapsedIds]) {
      if (!liveIds.has(id)) collapsedIds.delete(id);
    }
    for (const key of [...collapsedKeys]) {
      if (!liveKeys.has(key)) collapsedKeys.delete(key);
    }

    baseRegions = computeFoldingRegions(children, providers, {
      parentPath: [],
      root,
    });
    currentRegions = applyCollapseBits(children, baseRegions);

    const changed =
      !areIntervalsEqual(
        prevIntervals,
        currentRegions.getCollapsedIntervals()
      ) || !areRegionStructuresEqual(prevRegions, currentRegions);

    if (changed) {
      if (notify) {
        emit();
      } else {
        version += 1;
        lastSnapshot = Object.freeze({
          collapsedIntervals: currentRegions.getCollapsedIntervals(),
          regions: currentRegions,
          version,
        });
        pendingNotify = true;
      }
    } else if (notify && pendingNotify) {
      flushListeners();
    }
  };

  syncFromEditor(false);
  pendingNotify = false;

  const resolveBlockIndex = (target: FoldTarget): number => {
    syncFromEditor(false);
    if (PathApi.isPath(target)) {
      return target.length > 0 ? target[0] : -1;
    }
    if (typeof target === 'string') {
      const byId = idToIndex.get(target);

      if (byId !== undefined) return byId;

      return keyToIndex.get(target as NodeKey) ?? -1;
    }
    if (target.kind === 'id') {
      return idToIndex.get(target.id) ?? -1;
    }

    return keyToIndex.get(target.key) ?? -1;
  };

  const buildRegionInfo = (regionIndex: number): FoldRegionInfo => {
    const [hiddenStartIndex, hiddenEndIndex] =
      currentRegions.getHiddenRange(regionIndex);

    return Object.freeze({
      anchor: regionAnchors[regionIndex],
      collapsed: currentRegions.isCollapsed(regionIndex),
      depth: currentRegions.getDepth(regionIndex),
      endIndex: currentRegions.getEndIndex(regionIndex),
      hiddenEndIndex,
      hiddenStartIndex,
      includeHeader: currentRegions.includesHeader(regionIndex),
      index: regionIndex,
      kind: currentRegions.getKind(regionIndex),
      parentIndex: currentRegions.getParentIndex(regionIndex),
      startIndex: currentRegions.getStartIndex(regionIndex),
    });
  };

  const refreshCollapsedBits = (): boolean => {
    const prev = currentRegions;
    const next = baseRegions.withCollapsedSet((i) =>
      isAnchorCollapsed(regionAnchors[i])
    );

    if (next === prev) return false;
    currentRegions = next;
    emit();

    return true;
  };

  const setAnchorCollapsed = (anchor: FoldAnchor, collapsed: boolean): void => {
    if (anchor.kind === 'id') {
      if (collapsed) collapsedIds.add(anchor.id);
      else collapsedIds.delete(anchor.id);
    } else if (collapsed) {
      collapsedKeys.add(anchor.key);
    } else {
      collapsedKeys.delete(anchor.key);
    }
  };

  const fold = (target: FoldTarget): boolean => {
    if (destroyed) return false;
    const blockIdx = resolveBlockIndex(target);

    if (blockIdx < 0) return false;

    const regionIdx = currentRegions.findRegionAtStart(blockIdx);

    if (regionIdx === -1 || currentRegions.isCollapsed(regionIdx)) return false;

    const anchor = regionAnchors[regionIdx];
    const children = lastChildrenRef ?? readRootChildren(editor, root);

    setAnchorCollapsed(anchor, true);
    const candidate = baseRegions.withCollapsedSet((i) =>
      isAnchorCollapsed(regionAnchors[i])
    );

    // Match structural arbitration's non-empty-doc law so controller and renderer never disagree.
    if (wouldHideAllBlocks(candidate, children.length)) {
      setAnchorCollapsed(anchor, false);

      return false;
    }

    // Move caret to visible header before hiding body when autoUnfoldOnSelection is enabled.
    if (
      autoUnfoldOnSelection &&
      !currentRegions.includesHeader(regionIdx) &&
      !editor.read.view.isReadOnly()
    ) {
      const sel = editor.read.selection();

      if (
        sel &&
        RangeApi.isRange(sel) &&
        (SelectionApi.root(sel) ?? MAIN_ROOT_KEY) === root
      ) {
        const [hideStart, hideEnd] = currentRegions.getHiddenRange(regionIdx);
        const aIdx = sel.anchor.path[0] ?? -1;
        const fIdx = sel.focus.path[0] ?? -1;

        if (
          (aIdx >= hideStart && aIdx <= hideEnd) ||
          (fIdx >= hideStart && fIdx <= hideEnd)
        ) {
          suppressingAutoUnfold = true;
          try {
            const headerTarget =
              root === MAIN_ROOT_KEY
                ? [blockIdx]
                : keyOfTopLevel(editor, root, blockIdx);

            if (headerTarget) {
              editor.update((tx) => {
                const endPoint = tx.points.end(headerTarget);

                if (endPoint) {
                  tx.selection.set({ anchor: endPoint, focus: endPoint });
                }
              });
            }
          } finally {
            suppressingAutoUnfold = false;
          }
        }
      }
    }

    currentRegions = candidate;
    emit();

    return true;
  };

  const unfold = (target: FoldTarget): boolean => {
    if (destroyed) return false;
    const blockIdx = resolveBlockIndex(target);

    if (blockIdx < 0) return false;

    const regionIdx = currentRegions.findRegionAtStart(blockIdx);

    if (regionIdx === -1 || !currentRegions.isCollapsed(regionIdx)) {
      return false;
    }

    setAnchorCollapsed(regionAnchors[regionIdx], false);

    return refreshCollapsedBits();
  };

  const toggle = (target: FoldTarget): boolean => {
    const blockIdx = resolveBlockIndex(target);

    if (blockIdx < 0) return false;

    const regionIdx = currentRegions.findRegionAtStart(blockIdx);

    if (regionIdx === -1) return false;

    return currentRegions.isCollapsed(regionIdx)
      ? unfold(target)
      : fold(target);
  };

  const foldAll = (
    opts?: Readonly<{ kind?: string; maxDepth?: number }>
  ): boolean => {
    if (destroyed) return false;
    syncFromEditor(false);
    const children = lastChildrenRef ?? readRootChildren(editor, root);
    const prev = currentRegions;
    const maxDepth = opts?.maxDepth;
    const kindFilter = opts?.kind;
    let addedAny = false;

    for (let i = 0; i < baseRegions.length; i += 1) {
      if (maxDepth !== undefined && baseRegions.getDepth(i) > maxDepth) {
        continue;
      }
      if (kindFilter !== undefined && baseRegions.getKind(i) !== kindFilter) {
        continue;
      }

      const anchor = regionAnchors[i];

      if (isAnchorCollapsed(anchor)) continue;
      setAnchorCollapsed(anchor, true);
      addedAny = true;
    }

    if (!addedAny) return false;

    const next = clampNonEmptyCollapse(baseRegions, children.length);

    if (areRegionStructuresEqual(prev, next)) return false;
    currentRegions = next;
    emit();

    return true;
  };

  const unfoldAll = (): boolean => {
    if (destroyed) return false;
    if (collapsedIds.size === 0 && collapsedKeys.size === 0) return false;

    collapsedIds.clear();
    collapsedKeys.clear();
    currentRegions = baseRegions.withCollapsedSet(() => false);
    emit();

    return true;
  };

  const revealBlockIndices = (indices: readonly number[]): boolean => {
    if (destroyed) return false;
    syncFromEditor(false);

    let changed = false;

    for (const idx of indices) {
      if (idx < 0) continue;
      const hiding = currentRegions.findHidingRegions(idx);

      for (const r of hiding) {
        if (currentRegions.isCollapsed(r)) {
          setAnchorCollapsed(regionAnchors[r], false);
          changed = true;
        }
      }
    }

    if (!changed) return false;

    return refreshCollapsedBits();
  };

  const revealRange = (range: Range): boolean => {
    const rangeRoot = SelectionApi.root(range) ?? MAIN_ROOT_KEY;

    if (rangeRoot !== root) return false;

    const aIdx = range.anchor.path[0];
    const fIdx = range.focus.path[0];

    if (typeof aIdx !== 'number' && typeof fIdx !== 'number') return false;

    syncFromEditor(false);
    const minIdx =
      typeof aIdx === 'number' && typeof fIdx === 'number'
        ? Math.min(aIdx, fIdx)
        : (aIdx ?? fIdx ?? 0);
    const maxIdx =
      typeof aIdx === 'number' && typeof fIdx === 'number'
        ? Math.max(aIdx, fIdx)
        : minIdx;

    let unfoldedAny = false;

    // Loop across nesting depths until zero collapsed intervals intersect [minIdx..maxIdx].
    while (true) {
      const intervals = currentRegions.getCollapsedIntervals();

      if (intervals.length === 0) break;

      let lo = 0;
      let hi = intervals.length;

      while (lo < hi) {
        const mid = (lo + hi) >>> 1;

        if (intervals[mid].endIndex < minIdx) lo = mid + 1;
        else hi = mid;
      }

      let roundChanged = false;

      for (let i = lo; i < intervals.length; i += 1) {
        const iv = intervals[i];

        if (iv.startIndex > maxIdx) break;
        const samplePoints = [
          iv.startIndex,
          Math.max(minIdx, iv.startIndex),
          Math.min(maxIdx, iv.endIndex),
        ];

        for (const pt of samplePoints) {
          const hiding = currentRegions.findHidingRegions(pt);

          for (const r of hiding) {
            if (currentRegions.isCollapsed(r)) {
              setAnchorCollapsed(regionAnchors[r], false);
              roundChanged = true;
            }
          }
        }
      }

      if (!roundChanged) break;
      unfoldedAny = true;
      currentRegions = baseRegions.withCollapsedSet((i) =>
        isAnchorCollapsed(regionAnchors[i])
      );
    }

    if (!unfoldedAny) return false;
    emit();

    return true;
  };

  const reveal = (target: FoldTarget | Range): boolean => {
    if (RangeApi.isRange(target)) return revealRange(target);

    const idx = resolveBlockIndex(target);

    return idx >= 0 ? revealBlockIndices([idx]) : false;
  };

  const serialize = (): readonly string[] => {
    syncFromEditor(false);
    const out: string[] = [];

    for (let i = 0; i < currentRegions.length; i += 1) {
      if (!currentRegions.isCollapsed(i)) continue;
      const anchor = regionAnchors[i];

      if (anchor.kind === 'id') out.push(anchor.id);
    }

    return Object.freeze(out);
  };

  const deserialize = (ids: readonly string[]): boolean => {
    if (destroyed) return false;
    syncFromEditor(false);
    const children = lastChildrenRef ?? readRootChildren(editor, root);
    const prev = currentRegions;

    collapsedIds.clear();
    collapsedKeys.clear();

    for (const id of ids) {
      if (typeof id !== 'string' || id.length === 0 || isFillElementId(id)) {
        continue;
      }
      const idx = idToIndex.get(id);

      if (idx === undefined) continue;
      const r = baseRegions.findRegionAtStart(idx);

      if (r === -1) continue;
      collapsedIds.add(id);
    }

    const next = clampNonEmptyCollapse(baseRegions, children.length);

    if (areRegionStructuresEqual(prev, next)) return false;
    currentRegions = next;
    emit();

    return true;
  };

  const unsubscribeCommit = editor.subscribeCommit(() => {
    if (destroyed) return;
    syncFromEditor(true);

    if (
      autoUnfoldOnSelection &&
      !suppressingAutoUnfold &&
      !editor.read.view.isComposing()
    ) {
      const sel = editor.read.selection();

      if (
        sel &&
        RangeApi.isRange(sel) &&
        (SelectionApi.root(sel) ?? MAIN_ROOT_KEY) === root
      ) {
        suppressingAutoUnfold = true;
        try {
          revealRange(sel);
        } finally {
          suppressingAutoUnfold = false;
        }
      }
    }
  });

  const controller: FoldController = Object.freeze({
    deserialize,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      unsubscribeCommit();
      listeners.clear();
    },
    fold,
    foldAll,
    getRegionFor: (target) => {
      const idx = resolveBlockIndex(target);

      if (idx < 0) return null;
      const r = currentRegions.findRegionAtStart(idx);

      return r === -1 ? null : buildRegionInfo(r);
    },
    getRegions: () => {
      syncFromEditor(false);

      return currentRegions;
    },
    isCollapsed: (target) => {
      const idx = resolveBlockIndex(target);

      if (idx < 0) return false;
      const r = currentRegions.findRegionAtStart(idx);

      return r !== -1 && currentRegions.isCollapsed(r);
    },
    reveal,
    revealRange,
    root,
    serialize,
    snapshot: () => {
      syncFromEditor(false);

      return lastSnapshot;
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    toggle,
    unfold,
    unfoldAll,
  });

  FOLD_CONTROLLER_INTERNALS.set(controller, {
    editor,
    getChildren: () => lastChildrenRef ?? readRootChildren(editor, root),
  });

  return controller;
};
