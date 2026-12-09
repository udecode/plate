import {
  defineLens,
  type Descendant,
  type Editor,
  type EditorLens,
  type EditorLensHoistRange,
  ElementApi,
  NodeApi,
  type Path,
  type ReadElement,
  type RootKey,
} from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { computeFoldingRegions, type FoldProvider } from './providers';

/** Single ancestor entry in a hoisted outline breadcrumb trail. */
export type OutlineBreadcrumb = Readonly<{
  id: string;
  kind: 'container' | 'section';
  label: string;
  path: Path;
}>;

/** Why a previously active hoist target became invalid. */
export type HoistInvalidationReason = 'range-invalid' | 'target-deleted';

/** Referentially stable hoist controller snapshot for `useSyncExternalStore`. */
export type HoistState = Readonly<{
  breadcrumbs: readonly OutlineBreadcrumb[];
  invalidationReason: HoistInvalidationReason | null;
  lens: EditorLens | null;
  nearestValidAncestorId: string | null;
  status: 'active' | 'invalidated' | 'root';
  targetId: string | null;
}>;

/** Options for `createOutlineHoistLens`. */
export type OutlineHoistLensOptions = Readonly<{
  /** Stored element `id` of the block to hoist. */
  id: string;
  /** Resolution mode (`'auto'` tries `providers` first, then falls back to container subtree). */
  mode?: 'auto' | 'container' | 'section';
  /** Protect the hoisted section anchor from deletion inside the view (default `true`). */
  protectAnchor?: boolean;
  /** `FoldProvider`s computing flat sibling section bounds (headings, indent-lists, groups). */
  providers?: readonly FoldProvider[];
  /** Optional root scope (default `'main'`). */
  root?: RootKey;
}>;

/** Options for `createHoistController`. */
export type HoistControllerOptions = Readonly<{
  /** Extract human-readable label for breadcrumb items (default: `NodeApi.string(element).trim()`). */
  getLabel?: (element: ReadElement) => string;
  /** Initial target `id` to zoom into (`null` starts at root). */
  initialTargetId?: string | null;
  /** Resolution mode (`'auto' | 'container' | 'section'`). */
  mode?: 'auto' | 'container' | 'section';
  /** Called when an active hoist transitions into `'invalidated'`. */
  onInvalidate?: (state: HoistState) => void;
  /** Protect the hoisted section anchor from deletion inside the view (default `true`). */
  protectAnchor?: boolean;
  /** `FoldProvider`s computing flat sibling section bounds and outline breadcrumbs. */
  providers?: readonly FoldProvider[];
  /** Root observed by this hoist controller (default `'main'`). */
  root?: RootKey;
}>;

/** Reactive non-destructive hoist-root zoom controller with breadcrumb invalidation. */
export type HoistController = Readonly<{
  /** Unsubscribe from editor commits and clear listeners. */
  destroy: () => void;
  /**
   * Recover from an `'invalidated'` hoist by zooming to `nearestValidAncestorId`,
   * or returning to root if no ancestor survives. Returns `true` when state changed.
   */
  fallbackToAncestor: () => boolean;
  /** Current referentially stable `HoistState` snapshot. */
  snapshot: () => HoistState;
  /** Subscribe to hoist state or breadcrumb updates. */
  subscribe: (listener: () => void) => () => void;
  /** Pop one level up the breadcrumb chain (or back to root). Returns `true` when changed. */
  zoomOut: () => boolean;
  /** Clear hoist and return to the unhoisted root view. */
  zoomRoot: () => void;
  /** Zoom into the element with stored `id`. Returns `true` if target exists and resolves. */
  zoomTo: (targetId: string) => boolean;
}>;

const readElementId = (node: Descendant | undefined): string | null => {
  if (!node || !ElementApi.isElement(node)) return null;
  const raw = (node as Readonly<{ id?: unknown }>).id;

  return typeof raw === 'string' && raw.length > 0 ? raw : null;
};

const defaultLabel = (element: ReadElement): string =>
  NodeApi.string(element).trim();

const findElementByIdInTree = (
  children: readonly Descendant[],
  targetId: string,
  prefix: Path = []
): Readonly<{
  element: ReadElement;
  parentChildren: readonly ReadElement[];
  parentPath: Path;
  path: Path;
}> | null => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (!ElementApi.isElement(child)) continue;

    const childPath = [...prefix, i];

    if (readElementId(child) === targetId) {
      return {
        element: child as ReadElement,
        parentChildren: children as readonly ReadElement[],
        parentPath: prefix,
        path: childPath,
      };
    }

    if (child.children.length > 0) {
      const nested = findElementByIdInTree(child.children, targetId, childPath);

      if (nested) return nested;
    }
  }

  return null;
};

const resolveProviderSectionRange = (
  siblings: readonly ReadElement[],
  anchorIndex: number,
  providers: readonly FoldProvider[],
  parentPath: Path,
  root: RootKey
): EditorLensHoistRange | null => {
  if (providers.length === 0) return null;

  const regions = computeFoldingRegions(siblings, providers, {
    parentPath,
    root,
  });
  const regionIdx = regions.findRegionAtStart(anchorIndex);

  if (regionIdx === -1) return null;

  return Object.freeze({
    endIndex: regions.getEndIndex(regionIdx),
    startIndex: regions.getStartIndex(regionIdx),
  });
};

/**
 * Create a writable `#4` `EditorLens` that non-destructively hoists `options.id`
 * either as a flat sibling section (computed via `options.providers`) or as a
 * container subtree.
 */
export const createOutlineHoistLens = (
  options: OutlineHoistLensOptions
): EditorLens => {
  const {
    id,
    mode = 'auto',
    protectAnchor = true,
    providers = [],
    root = MAIN_ROOT_KEY,
  } = options;

  const rangeResolver = (
    siblings: readonly ReadElement[],
    anchorIndex: number,
    ctx: Readonly<{ parentPath: Path; root: RootKey }>
  ): EditorLensHoistRange | null =>
    resolveProviderSectionRange(
      siblings,
      anchorIndex,
      providers,
      ctx.parentPath,
      ctx.root
    );

  if (mode === 'container') {
    return defineLens({
      blocks: {
        hoist: { id, mode: 'container' },
      },
      name: `outline-hoist:${id}`,
      ...(root !== MAIN_ROOT_KEY ? { roots: { allow: [root] } } : {}),
    });
  }

  if (mode === 'section') {
    return defineLens({
      blocks: {
        hoist: {
          id,
          mode: 'section',
          protectAnchor,
          range: rangeResolver,
        },
      },
      name: `outline-hoist:${id}`,
      ...(root !== MAIN_ROOT_KEY ? { roots: { allow: [root] } } : {}),
    });
  }

  return defineLens({
    blocks: {
      hoist: {
        id,
        mode: 'auto',
        protectAnchor,
        ...(providers.length > 0 ? { range: rangeResolver } : {}),
      },
    },
    name: `outline-hoist:${id}`,
    ...(root !== MAIN_ROOT_KEY ? { roots: { allow: [root] } } : {}),
  });
};

const areBreadcrumbsEqual = (
  a: readonly OutlineBreadcrumb[],
  b: readonly OutlineBreadcrumb[]
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].kind !== b[i].kind ||
      a[i].label !== b[i].label ||
      a[i].path.length !== b[i].path.length
    ) {
      return false;
    }
    for (let p = 0; p < a[i].path.length; p += 1) {
      if (a[i].path[p] !== b[i].path[p]) return false;
    }
  }

  return true;
};

const EMPTY_BREADCRUMBS: readonly OutlineBreadcrumb[] = Object.freeze([]);

/**
 * Create a reactive, non-destructive hoist-root zoom controller over `editor`.
 * Tracks live container + outline-section breadcrumbs from the upstream editor
 * and detects target deletion or section invalidation with ancestor fallback.
 */
export const createHoistController = (
  editor: Editor,
  options?: HoistControllerOptions
): HoistController => {
  const root: RootKey = options?.root ?? MAIN_ROOT_KEY;
  const mode = options?.mode ?? 'auto';
  const protectAnchor = options?.protectAnchor ?? true;
  const providers = Object.freeze([...(options?.providers ?? [])]);
  const getLabel = options?.getLabel ?? defaultLabel;
  const onInvalidate = options?.onInvalidate;

  const listeners = new Set<() => void>();
  let destroyed = false;
  let currentTargetId: string | null = options?.initialTargetId ?? null;
  let currentLens: EditorLens | null =
    currentTargetId !== null
      ? createOutlineHoistLens({
          id: currentTargetId,
          mode,
          protectAnchor,
          providers,
          root,
        })
      : null;
  let lastValidAncestorIds: readonly string[] = [];

  const readRootChildren = (): readonly Descendant[] =>
    editor.read((state) =>
      root === MAIN_ROOT_KEY ? state.children() : (state.root(root) ?? [])
    );

  const isContainerElement = (el: ReadElement): boolean => {
    if (el.children.length === 0) return false;

    return ElementApi.isElement(el.children[0]);
  };

  const computeBreadcrumbsForFound = (
    rootChildren: readonly Descendant[],
    found: NonNullable<ReturnType<typeof findElementByIdInTree>>,
    targetKind: 'container' | 'section'
  ): readonly OutlineBreadcrumb[] => {
    const crumbs: OutlineBreadcrumb[] = [];

    // 1. Walk container ancestors from root down to `found.parentPath`.
    let levelChildren = rootChildren;
    const walkedPath: number[] = [];

    for (const idx of found.parentPath) {
      const node = levelChildren[idx];

      walkedPath.push(idx);
      if (node && ElementApi.isElement(node)) {
        const ancId = readElementId(node);

        if (ancId !== null) {
          crumbs.push(
            Object.freeze({
              id: ancId,
              kind: 'container' as const,
              label: getLabel(node as ReadElement),
              path: Object.freeze([...walkedPath]),
            })
          );
        }
        levelChildren = node.children;
      }
    }

    // 2. Walk outline section ancestors within `found.parentChildren` via `providers`.
    const anchorSiblingIdx = found.path.at(-1) ?? 0;

    if (providers.length > 0) {
      const regions = computeFoldingRegions(found.parentChildren, providers, {
        parentPath: found.parentPath,
        root,
      });
      const enclosing = regions.findEnclosingRegions(anchorSiblingIdx);

      for (const r of enclosing) {
        const startIdx = regions.getStartIndex(r);

        if (startIdx === anchorSiblingIdx) continue;
        const headerNode = found.parentChildren[startIdx];
        const headerId = readElementId(headerNode);

        if (headerId !== null && headerNode) {
          crumbs.push(
            Object.freeze({
              id: headerId,
              kind: 'section' as const,
              label: getLabel(headerNode),
              path: Object.freeze([...found.parentPath, startIdx]),
            })
          );
        }
      }
    }

    // 3. Append the hoisted target itself.
    crumbs.push(
      Object.freeze({
        id: readElementId(found.element) ?? currentTargetId ?? '',
        kind: targetKind,
        label: getLabel(found.element),
        path: Object.freeze([...found.path]),
      })
    );

    return Object.freeze(crumbs);
  };

  const evaluateState = (): HoistState => {
    if (currentTargetId === null) {
      lastValidAncestorIds = [];

      return Object.freeze({
        breadcrumbs: EMPTY_BREADCRUMBS,
        invalidationReason: null,
        lens: null,
        nearestValidAncestorId: null,
        status: 'root' as const,
        targetId: null,
      });
    }

    const rootChildren = readRootChildren();
    const found = findElementByIdInTree(rootChildren, currentTargetId);

    if (!found) {
      let surviving: string | null = null;

      for (let i = lastValidAncestorIds.length - 1; i >= 0; i -= 1) {
        const candId = lastValidAncestorIds[i];

        if (findElementByIdInTree(rootChildren, candId)) {
          surviving = candId;
          break;
        }
      }

      return Object.freeze({
        breadcrumbs: EMPTY_BREADCRUMBS,
        invalidationReason: 'target-deleted' as const,
        lens: currentLens,
        nearestValidAncestorId: surviving,
        status: 'invalidated' as const,
        targetId: currentTargetId,
      });
    }

    const anchorSiblingIdx = found.path.at(-1) ?? 0;
    let resolvedKind: 'container' | 'section' | null = null;

    if (mode === 'section' || (mode === 'auto' && providers.length > 0)) {
      const sectionRange = resolveProviderSectionRange(
        found.parentChildren,
        anchorSiblingIdx,
        providers,
        found.parentPath,
        root
      );

      if (sectionRange !== null) {
        resolvedKind = 'section';
      }
    }

    if (
      resolvedKind === null &&
      (mode === 'container' || mode === 'auto') &&
      isContainerElement(found.element)
    ) {
      resolvedKind = 'container';
    }

    if (resolvedKind === null) {
      let surviving: string | null = null;

      for (let i = lastValidAncestorIds.length - 1; i >= 0; i -= 1) {
        const candId = lastValidAncestorIds[i];

        if (
          candId !== currentTargetId &&
          findElementByIdInTree(rootChildren, candId)
        ) {
          surviving = candId;
          break;
        }
      }

      return Object.freeze({
        breadcrumbs: EMPTY_BREADCRUMBS,
        invalidationReason: 'range-invalid' as const,
        lens: currentLens,
        nearestValidAncestorId: surviving,
        status: 'invalidated' as const,
        targetId: currentTargetId,
      });
    }

    const breadcrumbs = computeBreadcrumbsForFound(
      rootChildren,
      found,
      resolvedKind
    );

    lastValidAncestorIds = breadcrumbs
      .slice(0, -1)
      .map((c) => c.id)
      .filter((id) => id.length > 0);

    return Object.freeze({
      breadcrumbs,
      invalidationReason: null,
      lens: currentLens,
      nearestValidAncestorId: null,
      status: 'active' as const,
      targetId: currentTargetId,
    });
  };

  let currentState: HoistState = evaluateState();

  const notifyIfChanged = (nextState: HoistState) => {
    const prevState = currentState;
    const same =
      prevState.status === nextState.status &&
      prevState.targetId === nextState.targetId &&
      prevState.lens === nextState.lens &&
      prevState.invalidationReason === nextState.invalidationReason &&
      prevState.nearestValidAncestorId === nextState.nearestValidAncestorId &&
      areBreadcrumbsEqual(prevState.breadcrumbs, nextState.breadcrumbs);

    if (same) return;
    currentState = nextState;

    if (prevState.status === 'active' && nextState.status === 'invalidated') {
      onInvalidate?.(nextState);
    }

    for (const listener of [...listeners]) {
      listener();
    }
  };

  const unsubscribeCommit = editor.subscribeCommit(() => {
    if (destroyed || currentTargetId === null) return;
    notifyIfChanged(evaluateState());
  });

  const zoomTo = (targetId: string): boolean => {
    if (destroyed || typeof targetId !== 'string' || targetId.length === 0) {
      return false;
    }

    const rootChildren = readRootChildren();
    const found = findElementByIdInTree(rootChildren, targetId);

    if (!found) return false;

    if (currentTargetId !== targetId) {
      currentTargetId = targetId;
      currentLens = createOutlineHoistLens({
        id: targetId,
        mode,
        protectAnchor,
        providers,
        root,
      });
    }

    const next = evaluateState();

    if (next.status !== 'active') {
      currentTargetId = currentState.targetId;
      currentLens = currentState.lens;

      return false;
    }

    notifyIfChanged(next);

    return true;
  };

  const zoomRoot = (): void => {
    if (destroyed || currentTargetId === null) return;
    currentTargetId = null;
    currentLens = null;
    notifyIfChanged(evaluateState());
  };

  const zoomOut = (): boolean => {
    if (destroyed || currentTargetId === null) return false;

    if (currentState.status === 'invalidated') {
      return fallbackToAncestor();
    }

    const crumbs = currentState.breadcrumbs;

    if (crumbs.length >= 2) {
      const parentId = crumbs.at(-2)?.id;

      if (parentId && zoomTo(parentId)) return true;
    }

    zoomRoot();

    return true;
  };

  const fallbackToAncestor = (): boolean => {
    if (destroyed) return false;
    if (currentState.status !== 'invalidated') return false;

    const ancId = currentState.nearestValidAncestorId;

    if (ancId && zoomTo(ancId)) return true;

    zoomRoot();

    return true;
  };

  return Object.freeze({
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      unsubscribeCommit();
      listeners.clear();
    },
    fallbackToAncestor,
    snapshot: () => currentState,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    zoomOut,
    zoomRoot,
    zoomTo,
  });
};
