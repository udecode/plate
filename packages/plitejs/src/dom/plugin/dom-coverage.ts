import {
  PathApi,
  type Point,
  RangeApi,
  type NodeKey,
  type Path as ModelPath,
  type Range as ModelRange,
} from '../..';
import { countCoreWork } from '../../core/work';
import {
  type AnyEditor as EditorType,
  after as editorAfter,
  before as editorBefore,
  getNodeKey as editorGetNodeKey,
  getPathByNodeKey as editorGetPathByNodeKey,
  hasPath as editorHasPath,
  getSnapshot,
} from '../../interfaces/editor';
import { type DOMElement, type DOMPoint, isDOMElement } from '../utils/dom';

const DOM_COVERAGE_BOUNDARY_ATTRIBUTE = 'data-editor-dom-coverage-boundary';
const DOM_COVERAGE_BOUNDARY_EDGE_ATTRIBUTE = 'data-editor-dom-coverage-edge';

/** Mounted state for a model range represented by a DOM coverage boundary. */
export type DOMCoverageBoundaryState =
  | 'mounted'
  | 'intentionally-hidden'
  | 'pending-mount'
  | 'virtualized'
  | 'atom-boundary';

/** Why a model range is missing from, summarized in, or detached from the DOM. */
export type DOMCoverageReason =
  | 'external-text'
  | 'app-collapse'
  | 'app-hidden'
  | 'viewport-virtualization'
  | 'runtime-atom';

/** Selection behavior when navigation reaches covered content. */
export type DOMCoverageSelectionPolicy = 'materialize' | 'skip' | 'model';

/** Clipboard behavior when a copied range crosses covered content. */
export type DOMCoverageCopyPolicy = 'model' | 'exclude';

/** Inclusive path range covered by a boundary. */
export interface DOMCoveragePathRange {
  anchor: ModelPath;
  focus: ModelPath;
}

/** Runtime-id range that can be rebased into current paths. */
export interface DOMCoverageRuntimeRange {
  anchor: NodeKey;
  focus: NodeKey;
}

/** DOM anchor used for native point/range conversion at a boundary edge. */
export type DOMCoverageBoundaryAnchor =
  | { type: 'owner' }
  | { nodeKey: NodeKey; type: 'summary-slot' }
  | { nodeKey?: NodeKey; type: 'placeholder' };

/** Registered coverage boundary for one owner element and its hidden ranges. */
export interface DOMCoverageBoundary {
  boundaryId: string;
  ownerNodeKey: NodeKey | null;
  ownerPath: ModelPath;
  coveredPathRanges: readonly DOMCoveragePathRange[];
  coveredRuntimeRanges: readonly DOMCoverageRuntimeRange[];
  state: DOMCoverageBoundaryState;
  reason: DOMCoverageReason;
  anchor: DOMCoverageBoundaryAnchor;
  selectionPolicy: DOMCoverageSelectionPolicy;
  copyPolicy: DOMCoverageCopyPolicy;
  version: number;
}

/** Boundary edge used when a DOM point maps back to Plite. */
export type DOMCoverageBoundaryEdge = 'anchor' | 'focus' | 'owner';

/** DOM-to-Plite point conversion result for native boundary DOM. */
export type DOMCoveragePointResult =
  | { point: Point; type: 'point' }
  | {
      boundary: DOMCoverageBoundary;
      domPoint: DOMPoint;
      edge: DOMCoverageBoundaryEdge;
      type: 'boundary-point';
    };

/** Options for generic `DOMCoverageSession.revealRange` auto-unfold. */
export interface DOMCoverageRevealOptions {
  reason?: DOMCoverageMaterializeReason;
  reasons?: readonly DOMCoverageReason[];
}

const DEFAULT_REVEAL_REASONS: readonly DOMCoverageReason[] = Object.freeze([
  'app-collapse',
]);

/** Why covered content should be mounted or revealed. */
export type DOMCoverageMaterializeReason =
  | 'selection'
  | 'copy'
  | 'paste'
  | 'focus'
  | 'programmatic'
  | 'background'
  | 'drag';

/** Which part of a covered range triggered materialization. */
export type DOMCoverageMaterializeRangeRole = 'anchor' | 'focus' | 'interior';

/** Result from asking the app to materialize a boundary. */
export type DOMCoverageMaterializeResult =
  | {
      boundaryId: string;
      reason: DOMCoverageMaterializeReason;
      status: 'handled';
    }
  | {
      boundaryId: string;
      reason: DOMCoverageMaterializeReason;
      status: 'missing-boundary';
    }
  | {
      boundaryId: string;
      reason: DOMCoverageMaterializeReason;
      status: 'unhandled';
    };

/** Context passed to a materialization handler. */
export type DOMCoverageMaterializeOptions = {
  range?: ModelRange;
  rangeRole?: DOMCoverageMaterializeRangeRole;
};

/** App hook that can reveal or mount covered content on demand. */
export type DOMCoverageMaterializeHandler = (
  boundary: DOMCoverageBoundary,
  reason: DOMCoverageMaterializeReason,
  options: DOMCoverageMaterializeOptions
) => boolean | void;

const COLLAPSED_REASONS: ReadonlySet<DOMCoverageReason> = new Set([
  'app-collapse',
  'app-hidden',
]);

/** Whether a boundary hides content the user collapsed, so no caret can rest in it. @internal */
export const isCollapsedDOMCoverageBoundary = (boundary: DOMCoverageBoundary) =>
  COLLAPSED_REASONS.has(boundary.reason) && boundary.selectionPolicy === 'skip';

interface DOMCoverageRegistry {
  boundaries: Map<string, DOMCoverageBoundary>;
  boundaryRootKeys: Map<string, Set<string>>;
  boundariesByRootKey: Map<string, Set<string>>;
  collapsedByOwner: Map<NodeKey, Set<string>>;
  modelBoundaryIds: Set<string>;
  collapsedOwners: Map<string, NodeKey | null>;
  unownedCollapsed: Set<string>;
  indexedIndex: ReturnType<typeof getSnapshot>['index'];
  registrations: Map<string, object>;
  materializeHandlers: Map<number, DOMCoverageMaterializeHandler>;
  nextMaterializeHandlerId: number;
}

const rebasePathFromOwner = (
  path: ModelPath,
  previousOwnerPath: ModelPath,
  nextOwnerPath: ModelPath
) => {
  if (PathApi.equals(path, previousOwnerPath)) {
    return [...nextOwnerPath];
  }

  if (PathApi.isDescendant(path, previousOwnerPath)) {
    return [...nextOwnerPath, ...PathApi.relative(path, previousOwnerPath)];
  }

  return path;
};

const resolveBoundary = (
  editor: EditorType,
  boundary: DOMCoverageBoundary
): DOMCoverageBoundary | null => {
  const nextOwnerPath =
    boundary.ownerNodeKey == null
      ? boundary.ownerPath.length === 0
        ? []
        : null
      : editorGetPathByNodeKey(editor, boundary.ownerNodeKey);

  if (
    !nextOwnerPath ||
    (nextOwnerPath.length > 0 && !editorHasPath(editor, nextOwnerPath))
  ) {
    return null;
  }

  const coveredPathRanges = resolveCoveredPathRanges(
    editor,
    boundary,
    nextOwnerPath
  );

  if (!coveredPathRanges) {
    return null;
  }

  return {
    ...boundary,
    coveredPathRanges,
    ownerPath: nextOwnerPath,
    version: PathApi.equals(nextOwnerPath, boundary.ownerPath)
      ? boundary.version
      : boundary.version + 1,
  };
};

const pathIsInsideOwner = (path: ModelPath, ownerPath: ModelPath) => {
  if (ownerPath.length === 0) {
    return true;
  }

  return (
    PathApi.equals(path, ownerPath) || PathApi.isDescendant(path, ownerPath)
  );
};

const resolveRuntimePath = (editor: EditorType, nodeKey: NodeKey) => {
  const path = editorGetPathByNodeKey(editor, nodeKey);

  if (!path || !editorHasPath(editor, path)) {
    return null;
  }

  return path;
};

const resolveCoveredPathRanges = (
  editor: EditorType,
  boundary: DOMCoverageBoundary,
  nextOwnerPath: ModelPath
): readonly DOMCoveragePathRange[] | null => {
  if (boundary.coveredRuntimeRanges.length > 0) {
    const ranges: DOMCoveragePathRange[] = [];

    for (const range of boundary.coveredRuntimeRanges) {
      const anchor = resolveRuntimePath(editor, range.anchor);
      const focus = resolveRuntimePath(editor, range.focus);

      if (!anchor || !focus) {
        return null;
      }

      if (
        !pathIsInsideOwner(anchor, nextOwnerPath) ||
        !pathIsInsideOwner(focus, nextOwnerPath)
      ) {
        return null;
      }

      ranges.push({ anchor, focus });
    }

    return ranges;
  }

  return boundary.coveredPathRanges.map((range) => ({
    anchor: rebasePathFromOwner(
      range.anchor,
      boundary.ownerPath,
      nextOwnerPath
    ),
    focus: rebasePathFromOwner(range.focus, boundary.ownerPath, nextOwnerPath),
  }));
};

const comparePathBounds = (path: ModelPath, another: ModelPath) => {
  const comparison = PathApi.compare(path, another);

  if (comparison !== 0) {
    return comparison;
  }

  if (PathApi.equals(path, another)) {
    return 0;
  }

  return path.length < another.length ? -1 : 1;
};

const getOrderedPathRange = (
  range: DOMCoveragePathRange
): DOMCoveragePathRange => {
  if (comparePathBounds(range.anchor, range.focus) <= 0) {
    return range;
  }

  return {
    anchor: range.focus,
    focus: range.anchor,
  };
};

const ROOT_KEY_PREFIX = 'root:';
const ALL_ROOTS_KEY = 'root:*';
const ROOT_SPAN_INDEX_LIMIT = 128;

const getRootKey = (path: ModelPath) => `${ROOT_KEY_PREFIX}${path[0] ?? ''}`;

const getRootKeysForPathRange = (range: DOMCoveragePathRange) => {
  const orderedRange = getOrderedPathRange(range);
  const start = orderedRange.anchor[0];
  const end = orderedRange.focus[0];

  if (typeof start !== 'number' || typeof end !== 'number') {
    return new Set([ALL_ROOTS_KEY]);
  }

  const min = Math.min(start, end);
  const max = Math.max(start, end);

  if (max - min > ROOT_SPAN_INDEX_LIMIT) {
    return new Set([ALL_ROOTS_KEY]);
  }

  return new Set(
    Array.from(
      { length: max - min + 1 },
      (_, index) => `${ROOT_KEY_PREFIX}${min + index}`
    )
  );
};

const getRootKeysForBoundary = (boundary: DOMCoverageBoundary) => {
  countCoreWork('coverageRootKeyBuilds');
  const rootKeys = new Set<string>();

  if (boundary.coveredPathRanges.length === 0) {
    rootKeys.add(getRootKey(boundary.ownerPath));
  }

  for (const range of boundary.coveredPathRanges) {
    for (const rootKey of getRootKeysForPathRange(range)) {
      rootKeys.add(rootKey);
    }
  }

  return rootKeys;
};

const addBoundaryToIndex = (
  registry: DOMCoverageRegistry,
  boundary: DOMCoverageBoundary
) => {
  const rootKeys = getRootKeysForBoundary(boundary);

  registry.boundaryRootKeys.set(boundary.boundaryId, rootKeys);
  if (boundary.selectionPolicy === 'model') {
    registry.modelBoundaryIds.add(boundary.boundaryId);
  }

  for (const rootKey of rootKeys) {
    let boundaryIds = registry.boundariesByRootKey.get(rootKey);

    if (!boundaryIds) {
      boundaryIds = new Set();
      registry.boundariesByRootKey.set(rootKey, boundaryIds);
    }

    boundaryIds.add(boundary.boundaryId);
  }
};

const removeBoundaryFromIndex = (
  registry: DOMCoverageRegistry,
  boundaryId: string
) => {
  const rootKeys = registry.boundaryRootKeys.get(boundaryId);

  registry.modelBoundaryIds.delete(boundaryId);
  if (!rootKeys) {
    return;
  }

  for (const rootKey of rootKeys) {
    const boundaryIds = registry.boundariesByRootKey.get(rootKey);

    boundaryIds?.delete(boundaryId);

    if (boundaryIds?.size === 0) {
      registry.boundariesByRootKey.delete(rootKey);
    }
  }
  registry.boundaryRootKeys.delete(boundaryId);
};

const setRegistryBoundary = (
  registry: DOMCoverageRegistry,
  boundary: DOMCoverageBoundary
) => {
  removeBoundaryFromIndex(registry, boundary.boundaryId);
  registry.boundaries.set(boundary.boundaryId, boundary);
  addBoundaryToIndex(registry, boundary);
};

const collapsedOwnerKey = (boundary: DOMCoverageBoundary) =>
  boundary.ownerNodeKey != null &&
  boundary.coveredPathRanges.every(
    (range) =>
      pathIsInsideOwner(range.anchor, boundary.ownerPath) &&
      pathIsInsideOwner(range.focus, boundary.ownerPath)
  )
    ? boundary.ownerNodeKey
    : null;

const removeCollapsedBoundary = (
  registry: DOMCoverageRegistry,
  boundaryId: string
) => {
  const owner = registry.collapsedOwners.get(boundaryId);

  if (owner === undefined) return;

  registry.collapsedOwners.delete(boundaryId);
  if (owner === null) {
    registry.unownedCollapsed.delete(boundaryId);
    return;
  }

  const boundaryIds = registry.collapsedByOwner.get(owner);

  boundaryIds?.delete(boundaryId);
  if (boundaryIds?.size === 0) registry.collapsedByOwner.delete(owner);
};

const addCollapsedBoundary = (
  registry: DOMCoverageRegistry,
  boundary: DOMCoverageBoundary
) => {
  const owner = collapsedOwnerKey(boundary);

  registry.collapsedOwners.set(boundary.boundaryId, owner);
  if (owner === null) {
    registry.unownedCollapsed.add(boundary.boundaryId);
    return;
  }

  let boundaryIds = registry.collapsedByOwner.get(owner);

  if (!boundaryIds) {
    boundaryIds = new Set();
    registry.collapsedByOwner.set(owner, boundaryIds);
  }

  boundaryIds.add(boundary.boundaryId);
};

const getIndexedBoundaries = (
  registry: DOMCoverageRegistry,
  rootKeys: readonly string[]
) => {
  if (rootKeys.includes(ALL_ROOTS_KEY)) {
    return [...registry.boundaries.values()];
  }

  const boundaryIds = new Set<string>();
  const boundaries: DOMCoverageBoundary[] = [];

  for (const rootKey of rootKeys) {
    registry.boundariesByRootKey.get(rootKey)?.forEach((boundaryId) => {
      boundaryIds.add(boundaryId);
    });
  }
  registry.boundariesByRootKey.get(ALL_ROOTS_KEY)?.forEach((boundaryId) => {
    boundaryIds.add(boundaryId);
  });

  boundaryIds.forEach((boundaryId) => {
    const boundary = registry.boundaries.get(boundaryId);

    if (boundary) {
      boundaries.push(boundary);
    }
  });

  return boundaries;
};

const syncRegistryToEditor = (
  editor: EditorType,
  registry: DOMCoverageRegistry
) => {
  const { index } = getSnapshot(editor);

  if (registry.indexedIndex === index) {
    return registry;
  }

  const currentBoundaries = [...registry.boundaries.values()];

  registry.boundaries.clear();
  registry.boundaryRootKeys.clear();
  registry.boundariesByRootKey.clear();
  registry.modelBoundaryIds.clear();

  currentBoundaries.forEach((boundary) => {
    const resolved = resolveBoundary(editor, boundary);

    if (resolved) {
      setRegistryBoundary(registry, resolved);
    }
  });
  registry.indexedIndex = index;

  return registry;
};

const pathIsCoveredByRange = (path: ModelPath, range: DOMCoveragePathRange) => {
  const orderedRange = getOrderedPathRange(range);
  const afterStart = PathApi.compare(path, orderedRange.anchor) >= 0;
  const beforeEnd = PathApi.compare(path, orderedRange.focus) <= 0;

  return afterStart && beforeEnd;
};

const boundaryContainsPoint = (boundary: DOMCoverageBoundary, point: Point) =>
  boundary.coveredPathRanges.some((range) =>
    pathIsCoveredByRange(point.path, range)
  );

const rangeIntersectsBoundary = (
  range: ModelRange,
  boundary: DOMCoverageBoundary
) => {
  if (
    boundaryContainsPoint(boundary, range.anchor) ||
    boundaryContainsPoint(boundary, range.focus)
  ) {
    return true;
  }

  return boundary.coveredPathRanges.some((coveredRange) => {
    const orderedRange = getOrderedPathRange(coveredRange);

    return (
      RangeApi.includes(range, orderedRange.anchor) ||
      RangeApi.includes(range, orderedRange.focus)
    );
  });
};

const getBoundaryRangeForPoint = (
  boundary: DOMCoverageBoundary,
  point: Point
) =>
  boundary.coveredPathRanges.reduce<{
    index: number;
    range: DOMCoveragePathRange;
  } | null>((match, range, index) => {
    if (match || !pathIsCoveredByRange(point.path, range)) {
      return match;
    }

    return { index, range };
  }, null);

const getBoundaryDepth = (boundary: DOMCoverageBoundary) => {
  const rangeDepths = boundary.coveredPathRanges.flatMap((range) => [
    range.anchor.length,
    range.focus.length,
  ]);

  return Math.min(boundary.ownerPath.length, ...rangeDepths);
};

const compareBoundaries = (
  boundary: DOMCoverageBoundary,
  another: DOMCoverageBoundary
) => {
  const depth = getBoundaryDepth(boundary);
  const anotherDepth = getBoundaryDepth(another);

  if (depth !== anotherDepth) {
    return depth - anotherDepth;
  }

  return boundary.boundaryId.localeCompare(another.boundaryId);
};

/**
 * Tracks model ranges that are intentionally missing or summarized in the DOM.
 *
 * Staged, virtualized, app-hidden, and atom-like content register boundaries so
 * selection, copy, find, and Plite-to-DOM conversion can follow explicit
 * policies instead of assuming every node is mounted.
 */
export const DOMCoverage = {
  boundaryEdgeAttribute: DOM_COVERAGE_BOUNDARY_EDGE_ATTRIBUTE,
  boundaryElementAttribute: DOM_COVERAGE_BOUNDARY_ATTRIBUTE,

  /** Create independent coverage for one mounted view of an editor. */
  create(editor: EditorType) {
    return createDOMCoverageSession(editor);
  },
};

/** Bind runtime coverage to its exact DOM root without adding a public view selector. @internal */
export const createDOMCoverageSession = (
  editor: EditorType,
  getRoot?: () => HTMLElement | null,
  onRegisterBoundary?: (boundary: DOMCoverageBoundary) => void
) => {
  const registry: DOMCoverageRegistry = {
    boundaries: new Map(),
    boundaryRootKeys: new Map(),
    boundariesByRootKey: new Map(),
    collapsedByOwner: new Map(),
    collapsedOwners: new Map(),
    modelBoundaryIds: new Set(),
    unownedCollapsed: new Set(),
    indexedIndex: getSnapshot(editor).index,
    registrations: new Map(),
    materializeHandlers: new Map(),
    nextMaterializeHandlerId: 1,
  };
  const unregisterBoundary = (boundaryId: string) => {
    registry.boundaries.delete(boundaryId);
    registry.registrations.delete(boundaryId);
    removeCollapsedBoundary(registry, boundaryId);
    removeBoundaryFromIndex(registry, boundaryId);
  };

  const pointMatchesRoot = (point: Point): boolean =>
    point.root === undefined ||
    point.root ===
      (typeof editor.read === 'function'
        ? (editor.read.view.root() ?? 'main')
        : 'main');
  const rangeMatchesRoot = (range: ModelRange): boolean =>
    pointMatchesRoot(range.anchor) && pointMatchesRoot(range.focus);

  const coverage = {
    /** Release this view's boundary registrations and materialization handlers. */
    destroy() {
      registry.boundaries.clear();
      registry.boundaryRootKeys.clear();
      registry.boundariesByRootKey.clear();
      registry.collapsedByOwner.clear();
      registry.collapsedOwners.clear();
      registry.modelBoundaryIds.clear();
      registry.unownedCollapsed.clear();
      registry.registrations.clear();
      registry.materializeHandlers.clear();
    },

    hasCollapsedBoundaries() {
      return registry.collapsedOwners.size > 0;
    },

    /**
     * Whether a collapsed boundary covers `point`. It leaves the registry as it
     * is.
     */
    hidesPoint(point: Point) {
      countCoreWork('coverageQueries');
      if (!pointMatchesRoot(point)) return false;
      const hides = (boundaryIds: ReadonlySet<string> | undefined) => {
        for (const boundaryId of boundaryIds ?? []) {
          countCoreWork('collapsedBoundaryVisits');
          const boundary = registry.boundaries.get(boundaryId);
          const resolved = boundary && resolveBoundary(editor, boundary);

          if (resolved && boundaryContainsPoint(resolved, point)) return true;
        }

        return false;
      };

      if (hides(registry.unownedCollapsed)) return true;

      for (let depth = 1; depth <= point.path.length; depth++) {
        const owner = editorGetNodeKey(editor, point.path.slice(0, depth));

        if (owner && hides(registry.collapsedByOwner.get(owner))) return true;
      }

      return false;
    },

    /** Return all currently valid boundaries after rebasing them to the editor. */
    getBoundaries(): readonly DOMCoverageBoundary[] {
      return [...syncRegistryToEditor(editor, registry).boundaries.values()];
    },

    /** Whether a `model` boundary is registered, without a coverage query. */
    hasModelBoundaries(): boolean {
      return registry.modelBoundaryIds.size > 0;
    },

    /** Return boundaries whose covered ranges intersect a Plite range. */
    getBoundariesForRange(range: ModelRange): readonly DOMCoverageBoundary[] {
      countCoreWork('coverageQueries');
      if (registry.boundaries.size === 0 || !rangeMatchesRoot(range)) return [];
      const orderedRange = getOrderedPathRange({
        anchor: range.anchor.path,
        focus: range.focus.path,
      });
      syncRegistryToEditor(editor, registry);

      return getIndexedBoundaries(registry, [
        ...getRootKeysForPathRange(orderedRange),
      ])
        .filter((boundary) => rangeIntersectsBoundary(range, boundary))
        .sort(compareBoundaries);
    },

    /** Resolve a boundary by id, rebasing or removing it if the owner moved. */
    getBoundary(boundaryId: string): DOMCoverageBoundary | null {
      syncRegistryToEditor(editor, registry);
      const boundary = registry.boundaries.get(boundaryId);

      if (!boundary) {
        return null;
      }

      const resolved = resolveBoundary(editor, boundary);

      if (!resolved) {
        registry.boundaries.delete(boundaryId);
        removeBoundaryFromIndex(registry, boundaryId);
        return null;
      }

      if (resolved !== boundary) {
        setRegistryBoundary(registry, resolved);
      }

      return resolved;
    },

    /** Return the nearest boundary that owns a Plite point. */
    getBoundaryForPoint(point: Point): DOMCoverageBoundary | null {
      countCoreWork('coverageQueries');
      if (registry.boundaries.size === 0 || !pointMatchesRoot(point)) {
        return null;
      }
      syncRegistryToEditor(editor, registry);
      const candidates = getIndexedBoundaries(registry, [
        getRootKey(point.path),
      ]);

      countCoreWork('coverageCandidateChecks', candidates.length);
      const [boundary] = candidates
        .filter((candidate) => boundaryContainsPoint(candidate, point))
        .sort(compareBoundaries);

      return boundary ?? null;
    },

    /** Find the next selectable point outside a boundary with the same policy. */
    getPointOutsideBoundary(
      boundary: DOMCoverageBoundary,
      point: Point,
      options: { reverse?: boolean } = {}
    ): Point | null {
      let targetBoundary: DOMCoverageBoundary | null = boundary;
      let targetPoint: Point | null = point;
      const { selectionPolicy } = boundary;
      const visited = new Set<string>();

      while (
        targetBoundary?.selectionPolicy === selectionPolicy &&
        targetPoint
      ) {
        const rangeMatch = getBoundaryRangeForPoint(
          targetBoundary,
          targetPoint
        );

        if (!rangeMatch) {
          return null;
        }

        const visitKey = `${targetBoundary.boundaryId}:${rangeMatch.index}`;

        if (visited.has(visitKey)) {
          return null;
        }
        visited.add(visitKey);

        const orderedRange = getOrderedPathRange(rangeMatch.range);
        const nextPoint = options.reverse
          ? editorBefore(editor, orderedRange.anchor)
          : editorAfter(editor, orderedRange.focus);

        if (!nextPoint) {
          return null;
        }

        targetPoint = nextPoint;
        targetBoundary = coverage.getBoundaryForPoint(targetPoint);
      }

      return targetPoint;
    },

    /** Ask app code to mount or reveal a boundary for selection, copy, focus or a resting drag. */
    materializeBoundary(
      boundaryId: string,
      reason: DOMCoverageMaterializeReason,
      options: DOMCoverageMaterializeOptions = {}
    ): DOMCoverageMaterializeResult {
      const boundary = coverage.getBoundary(boundaryId);

      if (!boundary) {
        return { boundaryId, reason, status: 'missing-boundary' };
      }

      if (editor.read.view.isComposing()) {
        return { boundaryId, reason, status: 'unhandled' };
      }

      let didHandle = false;

      for (const handler of registry.materializeHandlers.values()) {
        if (handler(boundary, reason, options)) {
          didHandle = true;
          break;
        }
      }

      return {
        boundaryId,
        reason,
        status: didHandle ? 'handled' : 'unhandled',
      };
    },

    /** Register or replace one boundary and return an unregister function. */
    registerBoundary(boundary: DOMCoverageBoundary): () => void {
      syncRegistryToEditor(editor, registry);
      const registration = {};

      setRegistryBoundary(registry, boundary);
      registry.registrations.set(boundary.boundaryId, registration);
      removeCollapsedBoundary(registry, boundary.boundaryId);
      if (isCollapsedDOMCoverageBoundary(boundary)) {
        addCollapsedBoundary(registry, boundary);
      }
      onRegisterBoundary?.(boundary);

      return () => {
        if (registry.registrations.get(boundary.boundaryId) === registration) {
          unregisterBoundary(boundary.boundaryId);
        }
      };
    },

    /** Register one materialization handler and return an unregister function. */
    registerMaterializeHandler(handler: DOMCoverageMaterializeHandler) {
      const handlerId = registry.nextMaterializeHandlerId;

      registry.nextMaterializeHandlerId += 1;

      registry.materializeHandlers.set(handlerId, handler);

      return () => {
        registry.materializeHandlers.delete(handlerId);
      };
    },

    /**
     * Materialize hidden coverage boundaries intersecting `range` matching
     * `options.reasons` (default `['app-collapse']`). Returns `true` if handled.
     */
    revealRange(
      range: ModelRange,
      options: DOMCoverageRevealOptions = {}
    ): boolean {
      if (
        !rangeMatchesRoot(range) ||
        (typeof editor.read === 'function' && editor.read.view.isComposing())
      ) {
        return false;
      }

      const reason = options.reason ?? 'programmatic';
      const allowedReasons = options.reasons ?? DEFAULT_REVEAL_REASONS;
      let revealed = false;

      for (const boundary of coverage.getBoundariesForRange(range)) {
        if (
          boundary.state !== 'intentionally-hidden' ||
          !allowedReasons.includes(boundary.reason)
        ) {
          continue;
        }
        if (
          coverage.materializeBoundary(boundary.boundaryId, reason, { range })
            .status === 'handled'
        ) {
          revealed = true;
        }
      }

      return revealed;
    },

    /** Resolve native boundary DOM back to the Plite point it represents. */
    resolvePointFromBoundary(
      domPoint: DOMPoint
    ): DOMCoveragePointResult | null {
      const element = getDOMCoverageElementFromPoint(domPoint);

      if (
        !element ||
        (getRoot && element.closest('[data-editor="true"]') !== getRoot())
      ) {
        return null;
      }

      const boundaryId = element.getAttribute(DOM_COVERAGE_BOUNDARY_ATTRIBUTE);
      const boundary = boundaryId ? coverage.getBoundary(boundaryId) : null;

      if (!boundary) {
        return null;
      }

      return {
        boundary,
        domPoint,
        edge: getBoundaryEdge(element),
        type: 'boundary-point',
      };
    },
  };
  return coverage;
};

/** Boundary and materialization state owned by one mounted editor view. */
export type DOMCoverageSession = ReturnType<typeof DOMCoverage.create>;

const getBoundaryEdge = (element: DOMElement): DOMCoverageBoundaryEdge => {
  const edge = element.getAttribute(DOM_COVERAGE_BOUNDARY_EDGE_ATTRIBUTE);

  if (edge === 'focus' || edge === 'owner') {
    return edge;
  }

  return 'anchor';
};

const getClosestDOMCoverageElement = (node: Node): DOMElement | null => {
  const element = isDOMElement(node) ? node : node.parentElement;

  return element?.closest(`[${DOM_COVERAGE_BOUNDARY_ATTRIBUTE}]`) ?? null;
};

const getDOMCoverageElementFromPoint = (
  domPoint: DOMPoint
): DOMElement | null => {
  const [node, offset] = domPoint;
  const closest = getClosestDOMCoverageElement(node);

  if (closest) {
    return closest;
  }

  if (!isDOMElement(node)) {
    return null;
  }

  const adjacentNodes = [
    node.childNodes.item(offset),
    node.childNodes.item(offset - 1),
  ];

  for (const adjacentNode of adjacentNodes) {
    if (!adjacentNode) {
      continue;
    }

    const adjacentElement = getClosestDOMCoverageElement(adjacentNode);

    if (adjacentElement) {
      return adjacentElement;
    }
  }

  return null;
};
