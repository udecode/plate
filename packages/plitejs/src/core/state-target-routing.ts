import { node as getNode } from '../editor/node';
import { readTextEdge } from '../editor/point';
import type {
  AnyEditor as Editor,
  EditorLeafOptions,
  EditorParentOptions,
  EditorPathOptions,
  EditorPointOptions,
  EditorUniqueHolder,
  ElementIdTarget,
  NodeKey,
  NodeTarget,
  RootKey,
  TextTarget,
  Value,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { type Location, LocationApi, type Span } from '../interfaces/location';
import {
  type Ancestor,
  type Descendant,
  NodeApi,
  type NodeEntry,
  type NodeMatch,
  type NodeTypeSelector,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import {
  type EditorSelection,
  type NodeSelection,
  SelectionApi,
} from '../interfaces/selection';
import type { Text } from '../interfaces/text';
import {
  readNamedRootChildren,
  stripLocationRoots,
} from '../internal/root-location';
import { getNodeKeyForNode } from '../utils/node-keys';
import { normalizeNodeMatch } from '../utils/node-match';
import {
  getActiveScopeFrame,
  withActiveScopeField,
  withActiveScopeFrame,
  withEditorViewSelectionRead,
} from './active-scope';
import { assertDocumentRootKey } from './change/document-change';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  withActiveSchemaReadScope,
  withEditorRootChildren,
  withEditorRootChildrenGenerator,
  withEditorUpdateRootChildren,
} from './draft-selection';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  type getEditorSchema,
} from './editor-runtime';
import { canWrapAtTarget } from './inline-wrap';
import {
  enterEditorRead,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getEditorChildrenRoot,
  getEditorUpdateRoot,
  getOwnerStore,
  getReadProjection,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isInTransaction,
  localizeLocation,
  lowerEditorElementType,
  type NodeMatchOptions,
  type NodeTargetOptions,
  type NormalizedNodeMatchOptions,
  peekOwnerStore,
  type ResolvedNodeTargetOptions,
  type TransactionDraft,
  type TransactionSnapshot,
  withEditorUpdateRoot,
} from './owner-store';
import {
  getKnownTransactionIndex,
  getReadProjectionLane,
} from './projection-index';
import {
  getPublicExplicitLocationRoot,
  getReadLocationRoot,
  MAIN_ROOT_KEY,
} from './public-root';
import { snapshotIndexOf } from './snapshot-index';
import { getChildren } from './state-live-queries';
import {
  getCurrentRuntimeIndex,
  getEditorRuntimeRootKeys,
  getPathByNodeKey,
  resolveEditorNodeKeyForNode,
} from './state-snapshots';
import { lookupElementId } from './unique-directory';

export const resolveLocationRoot = (
  editor: Editor,
  target: NodeTarget | EditorSelection | undefined
): RootKey => {
  if (target === undefined) return getEditorUpdateRoot(editor);

  if (typeof target === 'object' && target !== null) {
    if (SelectionApi.isSelection(target)) {
      return SelectionApi.root(target) ?? getEditorUpdateRoot(editor);
    }

    const locationRoot = getReadLocationRoot(
      target as Location | Span | undefined
    );

    if (locationRoot !== undefined) return locationRoot;
  }

  const route = routeNodeTarget(editor, target);

  return route?.root ?? getEditorUpdateRoot(editor);
};

export const withLocationRootRead = <T>(
  editor: Editor,
  location: Location | Span | undefined,
  fn: () => T,
  options?: { selectionFallback?: boolean }
): T => {
  const root =
    getReadLocationRoot(location) ??
    getEditorChildrenRoot(editor) ??
    (options?.selectionFallback && getCurrentSelection(editor)
      ? getCurrentSelectionRoot(editor)
      : undefined);

  return root
    ? withRoutedCallerScope(editor, () =>
        withEditorRootChildren(editor, root, fn)
      )
    : fn();
};

export const withOptionsRootRead = <T>(
  editor: Editor,
  options: { at?: Location | NodeSelection | Span } | undefined,
  fn: () => T,
  queryOptions?: { selectionFallback?: boolean }
): T => {
  if (SelectionApi.isNode(options?.at)) {
    const { root = getCurrentChildrenRoot(editor) } = options.at;

    return withRoutedCallerScope(editor, () =>
      withEditorRootChildren(editor, root, fn)
    );
  }

  return withLocationRootRead(editor, options?.at, fn, queryOptions);
};

export const withOptionsRootGenerator = <T>(
  editor: Editor,
  options: { at?: Location | NodeSelection | Span } | undefined,
  create: () => Iterable<T>,
  queryOptions?: { selectionFallback?: boolean }
): Generator<T, void, undefined> =>
  (function* rootedReadGenerator() {
    if (SelectionApi.isNode(options?.at)) {
      yield* withRoutedCallerScopeGenerator(
        editor,
        withEditorRootChildrenGenerator(
          editor,
          options.at.root ?? getCurrentChildrenRoot(editor),
          create
        )
      );
      return;
    }

    const root =
      getReadLocationRoot(options?.at) ??
      getEditorChildrenRoot(editor) ??
      (queryOptions?.selectionFallback && getCurrentSelection(editor)
        ? getCurrentSelectionRoot(editor)
        : undefined);

    if (root) {
      yield* withRoutedCallerScopeGenerator(
        editor,
        withEditorRootChildrenGenerator(editor, root, create)
      );
      return;
    }

    yield* create();
  })();

const assertPathShape = (path: Path) => {
  if (!PathApi.isPath(path)) {
    throw new Error('Got non-numeric path index');
  }
};

const assertLocationPathShape = (location: Location | Span) => {
  if (LocationApi.isSpan(location)) {
    return;
  }

  if (PathApi.isPath(location)) {
    return;
  }

  if (Array.isArray(location)) {
    throw new Error('Got non-numeric path index');
  }

  if (LocationApi.isPoint(location)) {
    assertPathShape(location.path);
    return;
  }

  assertPathShape(location.anchor.path);
  assertPathShape(location.focus.path);
};

export const hasLocationPath = (
  editor: Editor,
  location: Location | Span
): boolean => {
  assertLocationPathShape(location);

  if (LocationApi.isSpan(location)) {
    return NodeApi.has(editor, location[0]) && NodeApi.has(editor, location[1]);
  }

  if (PathApi.isPath(location)) {
    return NodeApi.has(editor, location);
  }

  if (LocationApi.isPoint(location)) {
    return NodeApi.has(editor, location.path);
  }

  return (
    NodeApi.has(editor, location.anchor.path) &&
    NodeApi.has(editor, location.focus.path)
  );
};

export const hasReadableNodeCollection = (
  editor: Editor,
  options: { at?: Location | NodeSelection | Span } | undefined
): boolean =>
  options?.at === undefined ||
  SelectionApi.isNode(options.at) ||
  hasLocationPath(editor, options.at);

export const readNodeEntry = <T extends PliteNode>(
  editor: Editor,
  at: Location
): NodeEntry<T> | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getNode(editor, at) as NodeEntry<T>;
};

export const readNodePath = (
  editor: Editor,
  at: Location,
  options: EditorPathOptions = {}
): Path | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  const path = getEditorRuntime(editor).path(at, options);
  assertPathShape(path);

  if (NodeApi.has(editor, path)) return path;

  return undefined;
};

export const resolveNodeTargetLocation = (
  editor: Editor,
  target: TextTarget
): Location | undefined => {
  if (typeof target === 'string') {
    return getPathByNodeKey(editor, target) ?? undefined;
  }
  if (!NodeApi.isDescendant(target)) {
    const { path } = target as { path?: unknown };

    if (
      !Array.isArray(target) &&
      !('offset' in target) &&
      Array.isArray(path)
    ) {
      return path as Path;
    }
    const location = target as Location;

    assertLocationPathShape(location);
    return location;
  }

  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  const readPath = () => {
    const nodeKey = getNodeKeyForNode(target, owner, lane);

    return nodeKey
      ? (getPathByNodeKey(editor, nodeKey) ?? undefined)
      : undefined;
  };

  const path = readPath();

  if (path || !getReadProjection(owner)) return path;
  // Nodes of a projected document register their keys when its index
  // materializes, as in `getEditorNodeKeyForNode`.
  getCurrentRuntimeIndex(owner).entries();

  return readPath();
};

const getOptionsNodeTarget = (options: object | undefined) =>
  options && 'at' in options ? (options as NodeTargetOptions).at : undefined;

const getLookupIndex = (
  owner: Editor,
  transactionSnapshot: TransactionSnapshot,
  root: string
) => {
  const known = getKnownTransactionIndex(transactionSnapshot, root);

  if (known) return known;

  const children = readNamedRootChildren(transactionSnapshot.roots, root);

  return children
    ? snapshotIndexOf(owner, children, getReadProjectionLane(owner))
    : null;
};

export const getRuntimeTargetRoot = (
  editor: Editor,
  nodeKey: NodeKey
): string | undefined => {
  const owner = getEditorRuntimeOwner(editor);
  const transactionSnapshot = getReadProjection(editor)
    ? undefined
    : getTransactionSnapshot(editor);

  const holds = (root: string) =>
    transactionSnapshot
      ? getLookupIndex(owner, transactionSnapshot, root)?.pathOf(nodeKey)
      : withEditorRootChildren(editor, root, () =>
          getPathByNodeKey(editor, nodeKey)
        );
  const likely = new Set([
    getCurrentChildrenRoot(editor),
    MAIN_ROOT_KEY,
    peekOwnerStore(owner)?.lastTargetRoot ?? MAIN_ROOT_KEY,
  ]);
  const root =
    [...likely].find(holds) ??
    getEditorRuntimeRootKeys(editor).find(
      (key) => !likely.has(key) && holds(key)
    );

  if (root !== undefined) getOwnerStore(owner).lastTargetRoot = root;

  return root;
};

/** @internal */
export const UNPLACED_TARGET: ElementIdTarget = Object.freeze({ id: '' });

export const elementIdOf = (target: unknown): string | undefined => {
  if (typeof target !== 'object' || target === null || Array.isArray(target)) {
    return undefined;
  }
  const keys = Reflect.ownKeys(target);

  if (keys.length !== 1 || keys[0] !== 'id') return undefined;
  const { id } = target as ElementIdTarget;

  return typeof id === 'string' ? id : undefined;
};

type NodeTargetRoute<TTarget> = Readonly<{
  path?: Path;
  root: string | undefined;
  target: Exclude<TTarget, ElementIdTarget> | NodeKey;
}>;

const routeNodeTarget = <
  TTarget extends NodeTarget | NodeSelection | Span | undefined,
>(
  editor: Editor,
  target: TTarget
): NodeTargetRoute<TTarget> | null => {
  if (target === UNPLACED_TARGET) return null;

  const id = elementIdOf(target);

  if (id === undefined) {
    return {
      root: getNodeTargetRoot(editor, target),
      target: target as Exclude<TTarget, ElementIdTarget>,
    };
  }
  const holder = lookupElementId(editor, id);

  if (!holder) return null;

  const { viewReadRoot } = getActiveScopeFrame(editor);

  if (viewReadRoot !== undefined && holder.root !== viewReadRoot) return null;

  return { path: holder.path, root: holder.root, target: holder.key };
};

export const getNodeTargetRoot = (
  editor: Editor,
  target: NodeTarget | NodeSelection | Span | undefined
) => {
  if (typeof target === 'string') {
    return getRuntimeTargetRoot(editor, target);
  }
  if (NodeApi.isDescendant(target)) {
    const owner = getEditorRuntimeOwner(editor);
    const key = getNodeKeyForNode(target, owner, getReadProjectionLane(owner));
    const root = key && getRuntimeTargetRoot(editor, key);

    if (root) return root;

    const found = resolveEditorNodeKeyForNode(editor, target);

    return found ? getRuntimeTargetRoot(editor, found) : undefined;
  }

  return undefined;
};

export const getSelectionNodeTargetRoot = (
  editor: Editor,
  target: Descendant | NodeKey
) => {
  if (typeof target === 'string') return getRuntimeTargetRoot(editor, target);

  const owner = getEditorRuntimeOwner(editor);
  const nodeKey = getNodeKeyForNode(
    target,
    owner,
    getReadProjectionLane(owner)
  );

  return nodeKey ? getRuntimeTargetRoot(editor, nodeKey) : undefined;
};

const inTargetRoot = <T>(
  editor: Editor,
  root: string | undefined,
  fn: () => T
): T =>
  root
    ? withRoutedCallerScope(editor, () =>
        withEditorRootChildren(editor, root, fn)
      )
    : fn();

export const readAtNodeTarget = <T>(
  editor: Editor,
  target: NodeTarget,
  miss: T,
  read: (at: Location, root: string | undefined, callerRoot: string) => T
): T => {
  const callerRoot = getEditorChildrenRoot(editor) ?? MAIN_ROOT_KEY;
  const route = routeNodeTarget(editor, target);

  if (!route) return miss;

  const targetRoot =
    route.root ??
    (LocationApi.isLocation(route.target)
      ? getReadLocationRoot(route.target)
      : undefined);

  return inTargetRoot(editor, targetRoot, () => {
    const at = route.path ?? resolveNodeTargetLocation(editor, route.target);

    return at ? read(at, targetRoot, callerRoot) : miss;
  });
};

export const assertInTargetRoot = (
  callerRoot: string,
  root: string | undefined,
  location: Location | undefined
) => {
  if (!location) return;

  const otherRoot = getReadLocationRoot(location) ?? callerRoot;
  const targetRoot = root ?? callerRoot;

  if (otherRoot !== targetRoot) {
    throw new Error('Cannot read an editor location across multiple roots.');
  }
};

const routeOptions = <TOptions extends object>(
  options: TOptions,
  { target }: NodeTargetRoute<unknown>
): TOptions =>
  getOptionsNodeTarget(options) === target
    ? options
    : { ...options, at: target };

export const readAtOptionsTarget = <TOptions extends object, T>(
  editor: Editor,
  options: TOptions,
  miss: T,
  read: (options: TOptions) => T
): T => {
  const route = routeNodeTarget(editor, getOptionsNodeTarget(options));

  return route
    ? inTargetRoot(editor, route.root, () => read(routeOptions(options, route)))
    : miss;
};

const withReadGeneratorScope = <T>(
  editor: Editor,
  iterable: Iterable<T>
): Generator<T, void, undefined> =>
  (function* scopedReadGenerator() {
    const iterator = iterable[Symbol.iterator]();
    let done = false;

    try {
      while (true) {
        const exitRead = enterEditorRead(editor);
        let result: IteratorResult<T>;

        try {
          result = iterator.next();
        } finally {
          exitRead();
        }
        if (result.done) {
          done = true;
          return;
        }
        yield result.value;
      }
    } finally {
      if (!done) {
        const exitRead = enterEditorRead(editor);

        try {
          iterator.return?.();
        } finally {
          exitRead();
        }
      }
    }
  })();

export const readAtOptionsTargetGenerator = <TOptions extends object, T>(
  editor: Editor,
  options: TOptions,
  create: (options: TOptions) => Iterable<T>
): Generator<T, void, undefined> => {
  const inRead = !isInTransaction(editor);
  const route = routeNodeTarget(editor, getOptionsNodeTarget(options));

  if (!route) return (function* missedNodeTarget() {})();
  const routed = routeOptions(options, route);
  const generator = route.root
    ? withRoutedCallerScopeGenerator(
        editor,
        withEditorRootChildrenGenerator(editor, route.root, () =>
          create(routed)
        )
      )
    : (function* unscopedNodeTargetGenerator() {
        yield* create(routed);
      })();

  return inRead ? withReadGeneratorScope(editor, generator) : generator;
};

export const readElementEntry = (
  editor: Editor,
  { key, path, root }: EditorUniqueHolder
) =>
  Object.freeze({
    key,
    node: withEditorRootChildren(editor, root, () => getNode(editor, path)[0]),
    path,
    ...(root !== MAIN_ROOT_KEY && { root }),
  });

export const normalizeNodeMatchOption = <TOptions extends object>(
  editor: Editor,
  options: TOptions
): NormalizedNodeMatchOptions<TOptions> => {
  const callerOptions = keepCallbacksInCallerScope(editor, options);

  if (!('match' in callerOptions) && !('type' in callerOptions)) {
    return callerOptions;
  }

  const {
    match: optionMatch,
    type,
    ...rest
  } = callerOptions as TOptions & NodeMatchOptions;
  const match = normalizeCallerMatch(editor, type, optionMatch);

  return { ...rest, match };
};

type CallerCallbackOptions = {
  compare?: (...args: never[]) => unknown;
  merge?: (...args: never[]) => unknown;
  split?: { match?: NodeMatch; type?: NodeTypeSelector };
};

const keepCallbacksInCallerScope = <TOptions extends object>(
  editor: Editor,
  options: TOptions
): TOptions => {
  const { compare, merge, split } = options as TOptions & CallerCallbackOptions;
  const splitType = split?.type;
  const loweredSplitType =
    splitType === undefined || typeof splitType === 'string'
      ? splitType
      : (lowerEditorElementType(editor, splitType) as NodeTypeSelector);
  const splitChanged = Boolean(split?.match) || loweredSplitType !== splitType;

  if (!compare && !merge && !splitChanged) return options;

  return {
    ...options,
    ...(compare && { compare: inCallerScope(editor, compare) }),
    ...(merge && { merge: inCallerScope(editor, merge) }),
    ...(splitChanged &&
      split && {
        split: {
          ...split,
          ...(split.match && { match: inCallerScope(editor, split.match) }),
          ...(loweredSplitType !== splitType && { type: loweredSplitType }),
        },
      }),
  };
};

export const resolveNodeTargetOptions = <TOptions extends NodeTargetOptions>(
  editor: Editor,
  options: TOptions | undefined
): null | ResolvedNodeTargetOptions<TOptions> | undefined => {
  if (!options || options.at === undefined) {
    return options
      ? (normalizeNodeMatchOption(
          editor,
          options
        ) as ResolvedNodeTargetOptions<TOptions>)
      : undefined;
  }

  const at = resolveNodeTargetLocation(editor, options.at as TextTarget);

  if (at === undefined) return null;

  return normalizeNodeMatchOption(editor, {
    ...options,
    at,
  });
};

type NodeTargetOrSpanOptions = {
  at?: NodeSelection | NodeTarget | Span;
};

type ResolvedNodeTargetOrSpanOptions<TOptions extends NodeTargetOrSpanOptions> =
  Omit<NormalizedNodeMatchOptions<TOptions>, 'at'> & {
    at?: Location | NodeSelection | Span;
  };

export const rangeCoversBlock = (
  schema: Pick<ReturnType<typeof getEditorSchema>, 'isBlock' | 'isVoid'>,
  block: Element,
  path: Path,
  start: Point,
  end: Point
): boolean => {
  let firstText: Path | null = null;
  let hasContent = false;

  for (const [index, child] of block.children.entries()) {
    const childPath = path.concat(index);

    if (NodeApi.isElement(child) && schema.isBlock(child)) {
      if (!rangeCoversBlock(schema, child, childPath, start, end)) {
        return false;
      }

      hasContent = true;
      continue;
    }

    const texts = NodeApi.isText(child)
      ? [[child, []] as const]
      : NodeApi.texts(child);

    for (const [text, relative] of texts) {
      const textPath = childPath.concat(relative);
      const parent =
        relative.length > 0 ? NodeApi.parent(child, relative) : block;
      const isVoid = NodeApi.isElement(parent) && schema.isVoid(parent);
      const length = isVoid ? 1 : text.text.length;

      firstText ??= textPath;

      if (length === 0) continue;

      hasContent = true;

      const fromStart = PathApi.compare(textPath, start.path);
      const toEnd = PathApi.compare(textPath, end.path);

      if (fromStart < 0 || toEnd > 0) return false;
      if (isVoid) continue;
      if (fromStart === 0 && start.offset > 0) return false;
      if (toEnd === 0 && end.offset < length) return false;
    }
  }

  if (hasContent) return true;
  if (firstText) {
    const place = { offset: 0, path: firstText };

    return (
      PointApi.compare(start, place) <= 0 && PointApi.compare(end, place) >= 0
    );
  }

  return (
    PathApi.compare(start.path, path) < 0 && PathApi.compare(end.path, path) > 0
  );
};

export const narrowCoveredBlocks = (
  entries: ReadonlyArray<NodeEntry<Element>>,
  mode: 'all' | 'highest' | 'lowest' | undefined
) => {
  if (mode === 'highest') {
    let top: Path | null = null;

    return entries.filter(([, path]) => {
      if (top && PathApi.isAncestor(top, path)) return false;

      top = path;

      return true;
    });
  }
  if (mode === 'lowest') {
    return entries.filter(
      ([, path], index) =>
        !entries[index + 1] || !PathApi.isAncestor(path, entries[index + 1][1])
    );
  }

  return entries;
};

export const resolveNodeTargetOrSpanOptions = <
  TOptions extends NodeTargetOrSpanOptions,
>(
  editor: Editor,
  options: TOptions | undefined
): null | ResolvedNodeTargetOrSpanOptions<TOptions> | undefined => {
  if (!options || options.at === undefined) {
    return options
      ? (normalizeNodeMatchOption(
          editor,
          options
        ) as ResolvedNodeTargetOrSpanOptions<TOptions>)
      : undefined;
  }
  if (SelectionApi.isNode(options.at)) {
    return normalizeNodeMatchOption(
      editor,
      options
    ) as ResolvedNodeTargetOrSpanOptions<TOptions>;
  }
  if (LocationApi.isSpan(options.at)) {
    return normalizeNodeMatchOption(
      editor,
      options
    ) as ResolvedNodeTargetOrSpanOptions<TOptions>;
  }

  const at = resolveNodeTargetLocation(editor, options.at as TextTarget);

  if (at === undefined) return null;

  return normalizeNodeMatchOption(editor, {
    ...options,
    at,
  });
};

export const readNodeChildren = (
  editor: Editor,
  at: Location = []
): readonly PliteNode[] => {
  if (!hasLocationPath(editor, at)) {
    return [];
  }

  if (Array.isArray(at) && at.length === 0) {
    return getChildren(editor) as readonly PliteNode[];
  }

  const [node] = getNode(editor, at);

  return 'children' in node && Array.isArray(node.children)
    ? node.children
    : [];
};

export const readNodeFirst = (
  editor: Editor,
  at: Location
): NodeEntry | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getEditorRuntime(editor).first(at);
};

export const readNodeLeaf = (
  editor: Editor,
  at: Location,
  options: EditorLeafOptions = {}
): NodeEntry<Text> | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getEditorRuntime(editor).leaf(at, options);
};

export const readNodeParent = (
  editor: Editor,
  at: Location,
  options: EditorParentOptions = {}
): NodeEntry<Ancestor> | undefined => {
  if (PathApi.isPath(at) && at.length === 0) return undefined;

  if (!hasLocationPath(editor, at)) return undefined;

  const { match: _match, type: _type, ...pathOptions } = options;

  return getEditorRuntime(editor).parent(at, pathOptions);
};

const withActiveRootPoint = (editor: Editor, point: Point): Point => {
  const root = getEditorChildrenRoot(editor);

  return root && root !== MAIN_ROOT_KEY && point.root !== root
    ? { ...point, root }
    : point;
};

const withActiveRootRange = (editor: Editor, range: Range): Range => ({
  anchor: withActiveRootPoint(editor, range.anchor),
  focus: withActiveRootPoint(editor, range.focus),
});

export const readPoint = (
  editor: Editor,
  at: Location,
  options: EditorPointOptions = {}
): Point | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;
  if (!PathApi.isPath(at)) {
    return withActiveRootPoint(
      editor,
      getEditorRuntime(editor).point(at, options)
    );
  }

  const edge = readTextEdge(editor, at, options.edge ?? 'start');

  if (!edge) return undefined;

  return withActiveRootPoint(editor, edge);
};

export const readPointEdge = (
  editor: Editor,
  at: Location,
  edge: 'start' | 'end'
): Point | undefined => readPoint(editor, at, { edge });

export const hasLocationTextEdge = (editor: Editor, at: Location): boolean =>
  hasLocationPath(editor, at) &&
  (!PathApi.isPath(at) || readTextEdge(editor, at, 'start') !== null);

export const readAdjacentPoint = (
  editor: Editor,
  at: Location,
  direction: 'after' | 'before',
  options = {}
): Point | undefined => {
  if (
    !hasLocationTextEdge(editor, at) ||
    readTextEdge(editor, [], 'start') === null
  ) {
    return undefined;
  }

  const adjacent =
    direction === 'after'
      ? getEditorRuntime(editor).after(at, options)
      : getEditorRuntime(editor).before(at, options);

  return adjacent ? withActiveRootPoint(editor, adjacent) : undefined;
};

export const readRangeEdges = (
  editor: Editor,
  at: Location
): readonly [Point, Point] | undefined => {
  if (!hasLocationTextEdge(editor, at)) return undefined;

  const [start, end] = getEditorRuntime(editor).edges(at);

  return [
    withActiveRootPoint(editor, start),
    withActiveRootPoint(editor, end),
  ] as const;
};

export const readRange = (
  editor: Editor,
  at: Location,
  to?: Location
): Range | undefined => {
  if (
    !hasLocationTextEdge(editor, at) ||
    (to && !hasLocationTextEdge(editor, to))
  ) {
    return undefined;
  }

  return withActiveRootRange(editor, getEditorRuntime(editor).range(at, to));
};

export const readRangeFromEntries = (
  editor: Editor,
  entries: readonly NodeEntry[]
): Range | undefined => {
  const first = entries[0];
  const last = entries.at(-1);

  if (!first || !last) return undefined;

  return readRange(editor, first[1], last[1]);
};

const getImplicitSelectionRoot = (editor: Editor): string | undefined =>
  getCurrentSelection(editor) ? getCurrentSelectionRoot(editor) : undefined;

export const getActiveMutationRoot = (editor: Editor): string | undefined =>
  getEditorChildrenRoot(editor) ?? getActiveUpdateRoot(editor);

export const getMutationRoot = (
  editor: Editor,
  options?: { at?: Location | NodeSelection }
): string | undefined => {
  if (options?.at !== undefined) {
    if (SelectionApi.isNode(options.at)) {
      return options.at.root ?? getCurrentChildrenRoot(editor);
    }

    return (
      getPublicExplicitLocationRoot(options.at) ??
      getActiveMutationRoot(editor) ??
      MAIN_ROOT_KEY
    );
  }

  const activeRoot = getActiveMutationRoot(editor);
  const selectionRoot = getImplicitSelectionRoot(editor);

  if (!selectionRoot) {
    return activeRoot;
  }

  if (!activeRoot || activeRoot === selectionRoot) {
    return selectionRoot;
  }

  const transactionSnapshot = getTransactionSnapshot(editor);

  return transactionSnapshot &&
    transactionSnapshot.selectionRoot !== selectionRoot
    ? selectionRoot
    : activeRoot;
};

export const getLocationMutationRoot = (
  editor: Editor,
  location: Location
): string | undefined =>
  getPublicExplicitLocationRoot(location) ??
  getActiveMutationRoot(editor) ??
  MAIN_ROOT_KEY;

export const runWithMutationRoot = <T>(
  editor: Editor,
  root: string | undefined,
  fn: () => T
): T =>
  root
    ? withRoutedCallerScope(editor, () =>
        withEditorUpdateRoot(editor, root, () =>
          withEditorUpdateRootChildren(editor, root, fn)
        )
      )
    : fn();

export const runInTargetRoot = <T>(
  editor: Editor,
  at: NodeSelection | NodeTarget,
  selectionRoot: (selection: NodeSelection) => string,
  fn: (at: NodeSelection | Location, root: string | undefined) => T,
  miss: T
): T => {
  if (SelectionApi.isNode(at)) {
    const root = selectionRoot(at);

    return runWithMutationRoot(editor, root, () => fn(at, root));
  }
  const route = routeNodeTarget(editor, at);

  if (!route) return miss;

  const { root } = route;

  if (root) {
    return runWithMutationRoot(editor, root, () => {
      const location =
        route.path ?? resolveNodeTargetLocation(editor, route.target);

      return location ? fn(location, root) : miss;
    });
  }
  const location = resolveNodeTargetLocation(editor, route.target);
  const locationRoot = location && getLocationMutationRoot(editor, location);

  return location
    ? runWithMutationRoot(editor, locationRoot, () =>
        fn(location, locationRoot)
      )
    : miss;
};

export const runAtOptionsTarget = <
  TOptions extends NodeTargetOptions,
  T,
  TMiss,
>(
  editor: Editor,
  options: TOptions | undefined,
  childrenRoot: string | undefined,
  run: (
    localOptions: ResolvedNodeTargetOptions<TOptions> | undefined,
    root: string | undefined
  ) => T,
  miss: TMiss
): T | TMiss => {
  const route = routeNodeTarget(editor, options?.at);

  if (!route) return miss;
  const routed = options && routeOptions(options, route);
  const runtimeRoot = childrenRoot ?? route.root;
  const preResolvedOptions = runtimeRoot
    ? undefined
    : resolveNodeTargetOptions(editor, routed);

  if (preResolvedOptions === null) return miss;
  const root = runtimeRoot ?? getMutationRoot(editor, preResolvedOptions);

  return runWithMutationRoot(editor, root, () => {
    const resolvedOptions = runtimeRoot
      ? resolveNodeTargetOptions(editor, routed)
      : preResolvedOptions;

    if (resolvedOptions === null) return miss;

    return run(
      resolvedOptions?.at === undefined
        ? resolvedOptions
        : { ...resolvedOptions, at: localizeLocation(resolvedOptions.at) },
      root
    );
  });
};

type RootScope = Readonly<
  Pick<
    TransactionDraft,
    'activeChildrenRoot' | 'activeUpdateRoot' | 'currentChildrenRoot'
  >
>;

const readRootScope = (context: TransactionDraft): RootScope => ({
  activeChildrenRoot: context.activeChildrenRoot,
  activeUpdateRoot: context.activeUpdateRoot,
  currentChildrenRoot: context.currentChildrenRoot,
});

const isSameRootScope = (left: RootScope, right: RootScope) =>
  left.activeChildrenRoot === right.activeChildrenRoot &&
  left.activeUpdateRoot === right.activeUpdateRoot &&
  left.currentChildrenRoot === right.currentChildrenRoot;

const withRoutedCallerScope = <T>(editor: Editor, fn: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (!context || getActiveScopeFrame(owner).routedCallerScope !== undefined) {
    return fn();
  }

  return withActiveScopeFrame(
    owner,
    { routedCallerScope: readRootScope(context) },
    fn
  );
};

const withRoutedCallerScopeGenerator = <T>(
  editor: Editor,
  routed: Iterable<T>
): Generator<T, void, undefined> =>
  (function* routedCallerScopeGenerator() {
    const iterator = routed[Symbol.iterator]();
    let done = false;

    try {
      while (true) {
        const result = withRoutedCallerScope(editor, () => iterator.next());

        if (result.done) {
          done = true;
          return;
        }

        yield result.value;
      }
    } finally {
      if (!done) withRoutedCallerScope(editor, () => iterator.return?.());
    }
  })();

export const inCallerScope =
  <TArgs extends unknown[], TResult>(
    editor: Editor,
    fn: (...args: TArgs) => TResult
  ) =>
  (...args: TArgs): TResult => {
    const owner = getEditorRuntimeOwner(editor);
    const caller = getActiveScopeFrame(owner).routedCallerScope;
    const context = getTransactionSpecContext(owner);

    if (!caller || !context) return fn(...args);
    const routed = readRootScope(context);

    if (isSameRootScope(caller, routed)) return fn(...args);

    return withActiveScopeField(owner, 'routedCallerScope', undefined, () => {
      Object.assign(context, caller);
      try {
        return fn(...args);
      } finally {
        Object.assign(context, routed);
      }
    });
  };

export const normalizeCallerMatch = <T extends PliteNode>(
  editor: Editor,
  type: NodeTypeSelector | undefined,
  match: NodeMatch<T> | undefined
) =>
  normalizeNodeMatch(
    type === undefined || typeof type === 'string'
      ? type
      : (lowerEditorElementType(editor, type) as NodeTypeSelector),
    match && inCallerScope(editor, match)
  );

export const evaluateSchemaCanWrap = <V extends Value>(
  editor: Editor<V>,
  element: Element,
  options: Readonly<{
    at?: Location;
    replace?: boolean;
    root?: RootKey;
    split?: boolean;
  }> = {}
): boolean => {
  const run = (): boolean => {
    if (options.root !== undefined) {
      assertDocumentRootKey(options.root);
    }
    const owner = getEditorRuntimeOwner(editor);
    const scopedRoot =
      options.root ??
      getActiveScopeFrame(owner).viewReadRoot ??
      getActiveUpdateRoot(owner);
    const target =
      options.at ??
      (scopedRoot !== undefined
        ? withEditorViewSelectionRead(editor, scopedRoot, () =>
            getCurrentSelection(editor)
          )
        : getCurrentSelection(editor));

    if (
      !target ||
      SelectionApi.isNode(target) ||
      SelectionApi.isGrid(target) ||
      SelectionApi.isRecord(target)
    ) {
      return false;
    }
    const resolvedWrapTarget = SelectionApi.isMultiRange(target)
      ? target.ranges[target.primaryIndex]
      : target;

    if (options.root !== undefined) {
      const explicitRoot = options.root;

      return withRoutedCallerScope(editor, () =>
        withEditorRootChildren(editor, explicitRoot, () =>
          hasLocationPath(editor, resolvedWrapTarget)
            ? canWrapAtTarget(
                editor as unknown as Editor,
                element,
                stripLocationRoots(resolvedWrapTarget),
                {
                  replace: options.replace,
                  root: explicitRoot,
                  split: options.split,
                }
              )
            : false
        )
      );
    }

    return withLocationRootRead(
      editor,
      resolvedWrapTarget,
      () =>
        hasLocationPath(editor, resolvedWrapTarget)
          ? canWrapAtTarget(
              editor as unknown as Editor,
              element,
              stripLocationRoots(resolvedWrapTarget),
              {
                replace: options.replace,
                root: getCurrentChildrenRoot(editor),
                split: options.split,
              }
            )
          : false,
      { selectionFallback: options.at === undefined }
    );
  };

  return withActiveSchemaReadScope(editor, run);
};
