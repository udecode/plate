import { refusesReadOnlyWrite } from '../editor/element-read-only';
import type {
  AnyEditor as Editor,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorStateView,
  EditorTransaction,
  EditorTransactionSliceApi,
  EditorTransactionSpecBuilder,
  EditorUpdateTransaction,
  NodeKey,
  Selection,
  SnapshotIndex,
  TransactionSpec,
  Value,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { EditorLensError } from '../interfaces/lens';
import { type Location, LocationApi } from '../interfaces/location';
import {
  type Descendant,
  type DescendantIn,
  NodeApi,
  type NodeEntry,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../internal/root-location';
import {
  applyRemoval,
  type PreparedRemoval,
  prepareRemoval,
} from '../transforms-text/delete-text';
import { getDefaultInsertLocation } from '../utils';
import { createScopedAnchor } from './anchor';
import type { ChangeDraft, DocumentChangeStep } from './change/builder';
import { DocumentIndex } from './change/document-index';
import type { JsonEditorValue } from './change/tokens';
import { isInCommandFrame } from './command-frame';
import {
  landTextWriteOutsideStruck,
  refuseTextWriteInStruck,
} from './content-landing';
import { ContentSlice, createContentSliceFromFragment } from './content-slice';
import {
  namesContentRoot,
  rewriteContentRootReferences,
} from './content-slice-roots';
import { getEditorFitsByLook } from './document-recorder';
import { type DraftTrack, trackDraftSpans } from './draft-track';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
} from './editor-runtime';
import {
  getCompiledEditorSchemaFromApi,
  getInternalEditorSchemaFromApi,
  type InternalEditorSchemaApi,
} from './editor-schema';
import { getInsertRemainingLength, limitSliceToLength } from './insert-limit';
import { getReplaceableEmptyBlock } from './is-empty-element';
import {
  renameSlice,
  renewCopy,
  type RenewedCopy,
  restoreDroppedNames,
  withRenewalOff,
} from './landed-names';
import { getViewLensSession } from './lens-host';
import {
  asBlockEntries,
  getCurrentNodeSelection,
  getNodeSelectionReplacement,
  isGridStructureElement,
  replaceSelectedBlocks,
} from './node-selection';
import { hasReadOnlyAncestorOrOwner } from './non-writable';
import {
  type ApplyDocumentChangeOptions,
  getActiveDocumentChangeBuilder,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getEditorUpdateRoot,
  getNodeSelectionRoot,
  getTransactionSnapshot,
  getTransactionSpecContext,
  localizeLocation,
  NO_RESERVED_ROOTS,
  type NodeTargetOptions,
  type ResolvedNodeTargetOptions,
  type TransactionSnapshot,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { toInternalRoot, MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import type { RecordStore } from './record-store';
import { EditorSchemaValidationError } from './schema-validation';
import {
  crossesMembers,
  type SetSite,
  type SettledSelection,
} from './set-root';
import { isBoundToSharedRoom } from './shared-room';
import {
  dissolveOpenEndMatter,
  findEndMatterLandingIndex,
  splitEndMatter,
} from './slice-end-matter';
import type { InternalSlicePlacementFit } from './slice-fit/compiled-slice-fitter';
import { replacesEmptyBlockHead } from './slice-fit/edge-plan';
import type { FitLanding } from './slice-fit/provenance';
import {
  aliasedRoots,
  renewContentSlice,
  type RenewedContentSlice,
} from './slice-identities';
import { readSliceLanding } from './slice-landing';
import type { SliceLandingTarget } from './slice-landing-types';
import { getSliceFitHost } from './state-hosts';
import {
  applyTransactionSpec,
  buildTransactionSpec,
  createTransactionSpec,
  finalizeTransactionRepresentation,
  finalizeWithoutOrphanedRoots,
  recordSpecLanding,
  trackLandedRange,
  validateContentSliceRoots,
} from './transaction-spec';
import { areEditorJsonValuesEqual } from './value-codec';
import { getEditorMaxLength } from './view-state';

export type SliceFitHost = Readonly<{
  applyDocumentChangeStep: (
    editor: Editor,
    step: DocumentChangeStep,
    options?: ApplyDocumentChangeOptions
  ) => void;
  getChangeValue: (
    roots: Readonly<Record<string, readonly Descendant[]>>,
    records: RecordStore
  ) => JsonEditorValue;
  getChildren: <V extends Value>(editor: Editor<V>) => V;
  getCurrentSelection: (editor: Editor) => SettledSelection;
  getNodeKey: <V extends Value>(
    editor: Editor<V>,
    path: Path
  ) => NodeKey | null;
  getPathByNodeKey: (editor: Editor, nodeKey: NodeKey) => Path | null;
  getRuntimeTargetRoot: (
    editor: Editor,
    nodeKey: NodeKey
  ) => string | undefined;
  getSelectionNodeEntries: <V extends Value>(
    editor: Editor<V>,
    state: Pick<EditorCoreStateView<V>, 'nodes'>,
    selection: Selection
  ) => ReadonlyArray<NodeEntry<DescendantIn<V>>>;
  getSetSite: (editor: Editor) => SetSite;
  getStateView: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorStateView<V, TPlugins>;
  getTransactionView: (editor: Editor) => EditorTransaction;
  getUpdateView: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorUpdateTransaction<V, TPlugins>;
  getRecordingFrontierValue: (
    snapshot: TransactionSnapshot
  ) => EditorDocumentValue | undefined;
  peekImplicitTarget: (editor: Editor) => Selection;
  retainTransactionSnapshotIndex: (
    editor: Editor,
    transactionSnapshot: TransactionSnapshot,
    root: string
  ) => SnapshotIndex;
  runAtOptionsTarget: <TOptions extends NodeTargetOptions, T, TMiss>(
    editor: Editor,
    options: TOptions | undefined,
    childrenRoot: string | undefined,
    run: (
      localOptions: ResolvedNodeTargetOptions<TOptions> | undefined,
      root: string | undefined
    ) => T,
    miss: TMiss
  ) => T | TMiss;
  runWithMutationRoot: <T>(
    editor: Editor,
    root: string | undefined,
    fn: () => T
  ) => T;
}>;

const rootCopyCounts = new WeakMap<object, number>();

/** @internal */
export const nextCopiedRootName = (
  editor: Editor,
  root: string,
  taken: Set<string>
) => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = isBoundToSharedRoom(editor)
    ? getCompiledEditorSchema(editor).elementIdMint.scope
    : null;
  let count = rootCopyCounts.get(owner) ?? 0;
  let name: string;

  do {
    count += 1;
    name = scope ? `${root}:copy:${scope}:${count}` : `${root}:copy:${count}`;
  } while (taken.has(name));
  rootCopyCounts.set(owner, count);
  taken.add(name);

  return name;
};

/** @internal */
export const takenRootNames = (editor: Editor) =>
  new Set([
    ...Object.keys(
      (getActiveDocumentChangeBuilder(editor).value as EditorDocumentValue)
        .roots ?? {}
    ),
    ...(getTransactionSpecContext(editor)?.snapshot.reservedRoots ??
      NO_RESERVED_ROOTS),
  ]);

export const materializeContentSliceRoots = (
  editor: Editor,
  slice: import('../interfaces/editor').ContentSlice
) => {
  if (!slice.roots) return;
  const payloadRoots = new Set(Object.keys(slice.roots));
  const pending = new Set<string>();
  const created = new Set<string>();
  const collect = (children: readonly Descendant[]) => {
    const visit = (node: Descendant) => {
      if (!NodeApi.isElement(node)) return;

      for (const { root } of getEditorSchema(editor).getElementOwnedRoots(
        node
      )) {
        if (payloadRoots.has(root) && !created.has(root)) pending.add(root);
      }
      node.children.forEach(visit);
    };

    children.forEach(visit);
  };
  const current = getActiveDocumentChangeBuilder(editor)
    .value as EditorDocumentValue;

  collect(slice.content);
  collect(current.children);
  for (const children of Object.values(current.roots ?? {})) collect(children);

  while (pending.size > 0) {
    const root = [...pending].sort()[0];

    pending.delete(root);
    if (created.has(root)) continue;
    const content = readNamedRootChildren(slice.roots, root);

    if (!content) continue;
    getSliceFitHost().applyDocumentChangeStep(
      editor,
      getActiveDocumentChangeBuilder(editor).createRoot(root, content)
    );
    getTransactionSnapshot(editor)?.contentSliceRoots.add(root);
    created.add(root);

    collect(content);
  }
};

export const discardReplacedNodeKeys = (
  editor: Editor,
  entries: readonly NodeEntry[]
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || entries.length === 0) return;
  const currentIndex = getSliceFitHost().retainTransactionSnapshotIndex(
    getEditorRuntimeOwner(editor),
    snapshot,
    getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
  );

  for (const [node, path] of entries) {
    for (const [, relativePath] of NodeApi.nodes(node)) {
      const nodeKey = currentIndex.keyAt([...path, ...relativePath]);

      if (nodeKey) snapshot.discardedNodeKeys.add(nodeKey);
    }
  }
};

type SliceFitOptions<V extends Value = Value> = Parameters<
  EditorTransactionSliceApi<V>['replace']
>[1];

type SliceFitPlace =
  | Readonly<{
      bounds: Readonly<{ from: number; to: number }> | undefined;
      kind: 'range';
      range: Range;
      remainingLength: number | undefined;
      removals: readonly NodeKey[];
      root: string | undefined;
    }>
  | Readonly<{
      blocks: ReadonlyArray<NodeEntry<Element>>;
      kind: 'blocks';
      remainingLength: number | undefined;
      root: string;
    }>;

type PasteLandingTarget = Exclude<SliceLandingTarget, { kind: 'beside' }>;

let readSliceFitPlace: (site: SliceFitSite) => SliceFitPlace;

class SliceFitSite {
  readonly #place: SliceFitPlace;
  readonly remainingLength: number | undefined;
  readonly target: PasteLandingTarget;

  constructor(place: SliceFitPlace, target: PasteLandingTarget) {
    this.#place = place;
    this.remainingLength = place.remainingLength;
    this.target = target;
    Object.freeze(this);
  }

  static {
    readSliceFitPlace = (site) => site.#place;
  }
}

export type { SliceFitSite };

type SliceFitInternal = Readonly<{
  boundary?: boolean;
  childrenAt?: NodeKey | Path;
  drop?: true;
  renewed?: (renewal: RenewedContentSlice) => void;
  rootsPrepared?: boolean;
}>;

const NO_ALIASED_ROOTS: ReadonlySet<string> = new Set();

const sliceFitRoot = (editor: Editor, place: SliceFitPlace) =>
  place.kind === 'blocks'
    ? place.root
    : (place.range.anchor.root ?? place.root ?? getEditorUpdateRoot(editor));

const withSliceFitTarget = <V extends Value, T>(
  editor: Editor<V>,
  options: SliceFitOptions<V>,
  childrenAt: NodeKey | Path | undefined,
  run: (
    localOptions:
      | ResolvedNodeTargetOptions<NonNullable<SliceFitOptions<V>>>
      | undefined,
    root: string | undefined
  ) => T | false
): T | false => {
  const childrenRoot =
    childrenAt === undefined
      ? undefined
      : typeof childrenAt === 'string'
        ? getSliceFitHost().getRuntimeTargetRoot(editor, childrenAt)
        : getCurrentChildrenRoot(editor);

  if (childrenAt !== undefined && !childrenRoot) return false;

  return getSliceFitHost().runAtOptionsTarget(
    editor,
    options,
    childrenRoot,
    run,
    false
  );
};

type SliceFitRangePlace = Extract<SliceFitPlace, { kind: 'range' }>;

type SliceFitPlaceOptions = Readonly<{
  boundary?: boolean;
  childrenAt?: Path;
  hanging?: boolean;
  voids?: boolean;
}>;

const placeSliceFitRange = <V extends Value>(
  editor: Editor<V>,
  state: EditorStateView<V>,
  at: Location,
  root: string | undefined,
  options: SliceFitPlaceOptions | undefined
): SliceFitRangePlace | false => {
  const childrenAt = options?.childrenAt;
  let range: Range | undefined;
  let insertionBoundary: Readonly<{ from: number; to: number }> | undefined;

  if (LocationApi.isRange(at)) {
    range = at;
  } else {
    const point = LocationApi.isPoint(at)
      ? at
      : options?.boundary
        ? undefined
        : state.points.get(at, { edge: 'start' });

    if (point) {
      range = { anchor: point, focus: point };
    } else if (LocationApi.isPath(at) && at.length > 0) {
      const parentPath = PathApi.parent(at);
      const index = getDefined(at.at(-1));
      const parentChildren =
        parentPath.length === 0
          ? getSliceFitHost().getChildren(editor)
          : state.nodes.children(parentPath);

      if (index >= 0 && index <= parentChildren.length) {
        const boundaryPoint =
          parentPath.length === 0 && parentChildren.length === 0
            ? { offset: 0, path: parentPath }
            : ((index < parentChildren.length
                ? state.points.start([...parentPath, index])
                : undefined) ??
              (index > 0
                ? state.points.end([...parentPath, index - 1])
                : undefined));

        if (boundaryPoint) {
          const position = DocumentIndex.fromValue(
            getSliceFitHost().getChildren(editor)
          ).childPosition(parentPath, index);

          range = { anchor: boundaryPoint, focus: boundaryPoint };
          insertionBoundary = { from: position, to: position };
        }
      }
    }
  }
  if (!range) return false;
  const site = getSliceFitHost().getSetSite(editor);
  const rangeRoot = range.anchor.root ?? root ?? getEditorUpdateRoot(editor);

  if (crossesMembers(site, range, rangeRoot)) return false;
  if (!insertionBoundary && childrenAt === undefined) {
    range = landTextWriteOutsideStruck(
      editor,
      range,
      getSliceFitHost().getChildren(editor)
    );
  }

  if (!insertionBoundary && refusesReadOnlyWrite(editor, range)) {
    return false;
  }

  if (!insertionBoundary && !options?.hanging) {
    range = state.ranges.unhang(range, { voids: options?.voids });
    if (childrenAt === undefined) {
      refuseTextWriteInStruck(
        editor,
        range,
        getSliceFitHost().getChildren(editor)
      );
    }
  }
  if (crossesMembers(site, range, rangeRoot)) return false;
  if (
    !insertionBoundary &&
    ((!options?.voids && getEditorRuntime(editor).void({ at: range })) ||
      getEditorRuntime(editor).elementReadOnly({ at: range }) ||
      refusesReadOnlyWrite(editor, range))
  ) {
    return false;
  }

  const remainingLength = getInsertRemainingLength(state, { at: range });

  if (root !== undefined && root !== MAIN_ROOT_KEY) {
    range = {
      anchor: { ...range.anchor, root },
      focus: { ...range.focus, root },
    };
  }
  const parentBounds = childrenAt
    ? DocumentIndex.fromValue(getSliceFitHost().getChildren(editor)).nodeRange(
        childrenAt
      )
    : undefined;

  return {
    bounds: parentBounds
      ? { from: parentBounds.from + 1, to: parentBounds.to - 1 }
      : insertionBoundary,
    kind: 'range',
    range,
    remainingLength,
    removals: [],
    root,
  };
};

const resolveSliceFitPlace = (
  editor: Editor,
  at: Location | NodeSelection,
  root: string | undefined,
  options: SliceFitPlaceOptions | undefined
): SliceFitPlace | false => {
  const state = getSliceFitHost().getStateView(editor);

  if (!SelectionApi.isNode(at)) {
    return placeSliceFitRange(editor, state, at, root, options);
  }

  const rootedAt =
    root && root !== MAIN_ROOT_KEY && at.root === undefined
      ? { ...at, root }
      : at;
  const entries = getSliceFitHost().getSelectionNodeEntries(
    editor,
    state,
    rootedAt
  );
  const blocks = asBlockEntries(state, entries);

  if (blocks) {
    const targetRoot = root ?? MAIN_ROOT_KEY;

    if (
      blocks.some(([, path]) =>
        hasReadOnlyAncestorOrOwner(editor, PathApi.parent(path), targetRoot)
      )
    ) {
      return false;
    }

    return {
      blocks,
      kind: 'blocks',
      remainingLength: getInsertRemainingLength(state, { at: rootedAt }),
      root: targetRoot,
    };
  }

  const schema = getInternalEditorSchemaFromApi(state.schema);

  if (entries.some(([node]) => isGridStructureElement(schema, node))) {
    return false;
  }

  const [first, ...rest] = entries;
  const firstRange = first ? state.ranges.get(state.key(first[0])) : undefined;

  if (!firstRange) return false;
  const place = placeSliceFitRange(
    editor,
    state,
    localizeLocation(firstRange),
    root,
    options
  );

  return (
    place && {
      ...place,
      removals: rest.map(([node]) => state.key(node)),
    }
  );
};

const getSliceFitTarget = (
  state: EditorStateView,
  place: SliceFitPlace,
  requested: Location | undefined
): PasteLandingTarget => {
  const publicRoot = toPublicRoot(place.root ?? MAIN_ROOT_KEY);
  const root = publicRoot === undefined ? {} : { root: publicRoot };

  if (place.kind === 'blocks') {
    const [, firstPath] = getDefined(place.blocks[0]);
    const start = state.points.start(firstPath);

    return {
      block: (start && state.nodes.block({ at: start })) ?? null,
      kind: 'context',
      ...root,
    };
  }
  if (place.bounds === undefined) {
    const empty = getReplaceableEmptyBlock(
      place.range,
      (path) => state.nodes.get(path)?.[0],
      state.schema
    );

    if (empty) return { block: empty, kind: 'empty', ...root };
  }

  return {
    block:
      state.nodes.block({
        at:
          place.bounds !== undefined &&
          requested !== undefined &&
          LocationApi.isPath(requested)
            ? requested
            : RangeApi.start(place.range),
      }) ?? null,
    kind: 'context',
    ...root,
  };
};

type SliceFitAtTarget = NonNullable<NonNullable<SliceFitOptions>['at']>;

const liftSliceFitTargetForLens = (
  editor: Editor,
  target: Location | NodeSelection | SliceFitAtTarget,
  defaultRoot: string
): Location | NodeSelection | SliceFitAtTarget | null => {
  const lensSession = getViewLensSession(editor);

  if (!lensSession) return target;

  const snap = lensSession.projectCurrent('stored');

  if (SelectionApi.isNode(target) || RangeApi.isRange(target)) {
    const lifted = lensSession.liftSelectionTarget(target, defaultRoot, snap);

    if (!lifted) return null;
    if (SelectionApi.isNode(lifted) || RangeApi.isRange(lifted)) {
      return lifted;
    }

    return null;
  }

  try {
    if (PointApi.isPoint(target)) {
      return lensSession.liftViewPoint(target, defaultRoot, snap);
    }
    if (PathApi.isPath(target)) {
      return lensSession.liftViewPath(target, 'existing', defaultRoot, snap);
    }

    const viewPath = lensSession.resolveVisibleNodePath(
      target,
      defaultRoot,
      snap
    );

    return lensSession.liftViewPath(viewPath, 'existing', defaultRoot, snap);
  } catch (error) {
    if (error instanceof EditorLensError) return null;
    throw error;
  }
};

export const resolveSliceFitSite = (
  editor: Editor,
  state: EditorStateView,
  options: SliceFitOptions
): SliceFitSite | false => {
  if (
    SelectionApi.isGrid(options?.at) ||
    SelectionApi.isMultiRange(options?.at)
  ) {
    return false;
  }

  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);
  const viewRoot = state.view.root();
  const lensDefaultRoot = toInternalRoot(viewRoot);
  const liftedExplicitAt =
    options?.at === undefined
      ? undefined
      : liftSliceFitTargetForLens(editor, options.at, lensDefaultRoot);

  if (options?.at !== undefined && liftedExplicitAt === null) {
    return false;
  }

  const normalizedOptions: SliceFitOptions =
    options?.at !== undefined && liftedExplicitAt !== undefined
      ? ({
          ...options,
          at: liftedExplicitAt,
        } as SliceFitOptions)
      : options;

  let implicitTarget: Location | NodeSelection | null = null;

  if (normalizedOptions?.at === undefined) {
    const viewTarget = getCurrentNodeSelection(state) ?? state.selection();

    if (viewTarget) {
      const liftedImplicit = liftSliceFitTargetForLens(
        editor,
        viewTarget,
        lensDefaultRoot
      );

      if (
        !liftedImplicit ||
        (!SelectionApi.isNode(liftedImplicit) &&
          !LocationApi.isLocation(liftedImplicit))
      ) {
        return false;
      }
      implicitTarget = liftedImplicit;
    } else {
      const rawImplicit = snapshot?.implicitTargetResolved
        ? snapshot.implicitTarget
        : (getSliceFitHost().peekImplicitTarget(editor) ?? null);

      implicitTarget =
        rawImplicit &&
        (SelectionApi.isNode(rawImplicit) ||
          LocationApi.isLocation(rawImplicit))
          ? rawImplicit
          : null;
    }
  }
  const createSite = (
    at: Location | NodeSelection | null,
    root: string | undefined,
    placeOptions: SliceFitPlaceOptions | undefined,
    requested: Location | undefined
  ) => {
    if (!at) return false;
    const place = resolveSliceFitPlace(owner, at, root, placeOptions);

    return (
      place &&
      new SliceFitSite(
        place,
        getSliceFitTarget(
          getSliceFitHost().getStateView(owner),
          place,
          requested
        )
      )
    );
  };
  const resolve = () => {
    const explicitNodeTarget = SelectionApi.isNode(normalizedOptions?.at)
      ? normalizedOptions.at
      : null;

    if (
      normalizedOptions?.at === undefined &&
      SelectionApi.isGrid(getSliceFitHost().getCurrentSelection(owner))
    ) {
      return false;
    }

    const nodeTarget =
      explicitNodeTarget ??
      (SelectionApi.isNode(implicitTarget) ? implicitTarget : null);

    if (nodeTarget) {
      const root = getNodeSelectionRoot(
        owner,
        nodeTarget,
        explicitNodeTarget ? 'target' : 'stored'
      );

      return getSliceFitHost().runWithMutationRoot(owner, root, () =>
        createSite(nodeTarget, root, normalizedOptions, undefined)
      );
    }

    return withSliceFitTarget(
      owner,
      implicitTarget
        ? { ...normalizedOptions, at: implicitTarget }
        : normalizedOptions,
      undefined,
      (localOptions, root) =>
        createSite(
          localOptions?.at ??
            (getSliceFitHost().getCurrentSelection(owner)
              ? null
              : getDefaultInsertLocation(owner)),
          root,
          localOptions,
          localOptions?.at
        )
    );
  };

  return viewRoot === undefined
    ? resolve()
    : getSliceFitHost().runWithMutationRoot(owner, viewRoot, resolve);
};

export const readAtSliceFitSite = <T>(
  editor: Editor,
  site: SliceFitSite,
  read: (state: EditorStateView) => T
): T => {
  const owner = getEditorRuntimeOwner(editor);

  return getSliceFitHost().runWithMutationRoot(
    owner,
    readSliceFitPlace(site).root,
    () => read(getSliceFitHost().getStateView(owner))
  );
};

export const isPlainTextSliceFitSite = (
  editor: Editor,
  site: SliceFitSite
): boolean => {
  const place = readSliceFitPlace(site);

  if (place.kind !== 'range' || place.bounds !== undefined) {
    return false;
  }

  return readAtSliceFitSite(editor, site, (rootState) => {
    const startBlock = rootState.nodes.block({
      at: RangeApi.start(place.range),
    });

    if (!startBlock) return false;

    const endBlock = RangeApi.isCollapsed(place.range)
      ? startBlock
      : rootState.nodes.block({ at: RangeApi.end(place.range) });

    return (
      !!endBlock &&
      PathApi.equals(startBlock[1], endBlock[1]) &&
      rootState.schema.getElementSlicePolicy(startBlock[0]).plainText
    );
  });
};

const prepareGridSliceRemoval = (
  editor: Editor,
  place: Extract<SliceFitPlace, { kind: 'range' }>
): Extract<PreparedRemoval, { kind: 'grid' }> | 'refused' | null => {
  if (place.bounds !== undefined || RangeApi.isCollapsed(place.range)) {
    return null;
  }

  const prepared = prepareRemoval(editor, {
    at: place.range,
    hanging: true,
    writes: true,
  });

  if (!prepared) return 'refused';

  return prepared.kind === 'grid' ? prepared : null;
};

const finalizeBeforeSliceFit = (editor: Editor, landing: Point) => {
  const anchor = createScopedAnchor(editor, landing, {
    association: 'backward',
    deletion: 'nearest',
  });

  finalizeTransactionRepresentation(editor);

  return anchor.release();
};

const removeGridForSlice = (
  editor: Editor,
  place: Extract<SliceFitPlace, { kind: 'range' }>
): Point | 'refused' | null => {
  const removal = prepareGridSliceRemoval(editor, place);

  if (removal === 'refused') return removal;
  if (!removal) return null;

  const outcome = applyRemoval(editor, removal);
  const removed = outcome?.kind === 'grid' ? outcome.landing : null;

  return (removed && finalizeBeforeSliceFit(editor, removed)) ?? 'refused';
};

const fitReadingFor = (
  editor: Editor,
  builder: ChangeDraft
): 'carry' | 'commit' | undefined => {
  const fitsByLook = getEditorFitsByLook(editor);

  if (!fitsByLook) return undefined;
  // A command frame runs on the document with every suggestion accepted,
  // which shows no marks, so a fit inside one reads as marked.
  if (isInCommandFrame(editor)) return 'commit';

  const snapshot = getTransactionSnapshot(editor);
  const stored = snapshot
    ? (getSliceFitHost().getRecordingFrontierValue(snapshot) ??
      getSliceFitHost().getChangeValue(snapshot.roots, snapshot.records))
    : builder.value;

  return fitsByLook(stored as EditorDocumentValue) ? 'commit' : 'carry';
};

const writeSliceAtRange = <V extends Value>(
  editor: Editor<V>,
  place: Extract<SliceFitPlace, { kind: 'range' }>,
  slice: import('../interfaces/editor').ContentSlice<V>,
  options: Readonly<{
    fitLanding?: FitLanding;
    landed?: (track: DraftTrack) => void;
    paste: object;
    replaceEmptyBlock?: true;
    rootsPrepared?: boolean;
    selection?: 'keep';
  }>
) => {
  const state = getSliceFitHost().getStateView(editor);
  const { bounds } = place;
  let { range } = place;

  const removedTo = removeGridForSlice(editor, place);

  if (removedTo === 'refused') return false;
  if (removedTo) {
    range = { anchor: removedTo, focus: removedTo };

    if (slice.content.length === 0) return true;
  }

  if (slice.content.length === 0 && RangeApi.isCollapsed(range)) {
    return false;
  }

  const emptyBlock = options.replaceEmptyBlock
    ? getReplaceableEmptyBlock(
        range,
        (path) => state.nodes.get(path)?.[0],
        state.schema
      )
    : null;

  if (options.replaceEmptyBlock && !emptyBlock) return false;
  const replacedEntries =
    emptyBlock &&
    replacesEmptyBlockHead(
      emptyBlock[0],
      slice.content[0],
      (node) => state.schema.getElementBehavior(node),
      options.fitLanding?.kind === 'move'
    )
      ? [emptyBlock]
      : [];

  const landings: DraftTrack[] = [];
  const fit = () => {
    const builder = getActiveDocumentChangeBuilder(editor);

    return getEditorSchema(editor).fit(slice, {
      apply: (step, selection, landing) => {
        discardReplacedNodeKeys(editor, replacedEntries);
        getSliceFitHost().applyDocumentChangeStep(
          editor,
          step,
          selection && options.selection !== 'keep'
            ? {
                selection: {
                  root: range.anchor.root ?? MAIN_ROOT_KEY,
                  value: selection,
                },
              }
            : {}
        );
        if (!landing) return;
        if (options.landed) landings.push(trackLandedRange(editor, landing));
      },
      builder,
      target: {
        at: range,
        ...(bounds ? { contentBounds: bounds, exactBounds: bounds } : {}),
        byLook: fitReadingFor(editor, builder),
        ...(options.fitLanding ? { fitLanding: options.fitLanding } : {}),
        kind: 'range',
        paste: options.paste,
        ...(emptyBlock ? { replaceEmptyBlock: true } : {}),
        ...(options.landed ? { reportLanding: true } : {}),
      },
    });
  };

  if (
    !options.rootsPrepared &&
    (slice.roots || namesContentRoot(editor, slice.content))
  ) {
    const spec = createCheckedSliceSpec(editor, () => {
      materializeContentSliceRoots(editor, slice);

      return fit();
    });

    if (!spec) return false;
    applyTransactionSpec(editor, spec);

    return true;
  }

  const fitted = fit();
  const [landing] = landings;

  if (fitted && landing) options.landed?.(landing);

  return fitted;
};

export const createCheckedSliceSpec = (
  editor: Editor,
  write: (transaction: EditorTransactionSpecBuilder) => boolean,
  restore?: () => void
): false | TransactionSpec => {
  let written = false;

  try {
    const spec = buildTransactionSpec(
      editor,
      (transaction) => {
        written = write(transaction);
        if (!written) return;
        finalizeWithoutOrphanedRoots(editor);
        restore?.();
        getActiveDocumentChangeBuilder(editor).check();
      },
      undefined,
      { deferValidation: true }
    );

    return written && spec;
  } catch (error) {
    if (error instanceof EditorSchemaValidationError) return false;
    throw error;
  }
};

const namesUncopiedRoot = (
  state: EditorStateView,
  node: Element,
  slice: import('../interfaces/editor').ContentSlice,
  aliased: ReadonlySet<string>
) => {
  const slots = state.schema.element(node.type)?.contentRoots;
  const roots = state.schema.getElementContentRoots(node);

  return (
    !!slots &&
    Object.keys(slots).some((slot) => {
      const childRoot = Object.hasOwn(roots, slot) ? roots[slot] : undefined;

      return (
        typeof childRoot !== 'string' ||
        (!Object.hasOwn(slice.roots ?? {}, childRoot) &&
          !aliased.has(childRoot))
      );
    })
  );
};

const getDefaultChildContent = (
  state: EditorStateView,
  slice: import('../interfaces/editor').ContentSlice,
  aliased: ReadonlySet<string>
) => {
  const [head] = slice.content;

  if (
    slice.openStart === 1 &&
    slice.openEnd === 1 &&
    slice.content.length === 1 &&
    NodeApi.isElement(head) &&
    (Object.keys(state.schema.getElementContentRoots(head)).length === 0 ||
      namesUncopiedRoot(state, head, slice, aliased))
  ) {
    return head.children;
  }

  return slice.openStart === 0 &&
    slice.openEnd === 0 &&
    slice.content.every(
      (node) => !NodeApi.isElement(node) || state.schema.isInline(node)
    )
    ? slice.content
    : null;
};

const getWholeBlockReplacements = (
  state: EditorStateView,
  slice: import('../interfaces/editor').ContentSlice,
  at: Path,
  root: string,
  aliased: ReadonlySet<string>
) => {
  const inline = getDefaultChildContent(state, slice, aliased);
  const schema = getInternalEditorSchemaFromApi(state.schema);
  const defaultChild =
    inline && schema.tryCreateDefaultChild({ at, root: toPublicRoot(root) });

  if (
    inline &&
    NodeApi.isElement(defaultChild) &&
    inline.every(
      (node) =>
        schema.canContain(defaultChild, node) ||
        schema.findWrapping(defaultChild, node) !== null
    )
  ) {
    const fitted = schema.fitClosedBlock(
      { ...defaultChild, children: inline },
      { at, root }
    );

    return fitted ? { replacements: [fitted] } : null;
  }

  const parentPath = PathApi.parent(at);
  const index = getDefined(at.at(-1));
  const publicRoot = toPublicRoot(root);
  const allowMixedInline = slice.openStart === 0 && slice.openEnd === 0;
  const blocks: Element[] = [];
  let pendingInlines: Descendant[] = [];
  const flushInlines = () => {
    if (pendingInlines.length === 0) return true;

    const slotPath = [...parentPath, index + blocks.length];
    const wrapped = schema.tryCreateDefaultChild({
      at: slotPath,
      root: publicRoot,
    });

    if (
      !NodeApi.isElement(wrapped) ||
      pendingInlines.some(
        (child) =>
          !schema.canContain(wrapped, child) &&
          schema.findWrapping(wrapped, child) === null
      )
    ) {
      return false;
    }

    blocks.push({ ...wrapped, children: pendingInlines });
    pendingInlines = [];

    return true;
  };

  for (const node of slice.content) {
    if (
      allowMixedInline &&
      (!NodeApi.isElement(node) || state.schema.isInline(node))
    ) {
      pendingInlines.push(node);
      continue;
    }
    if (
      !NodeApi.isElement(node) ||
      state.schema.element(node.type) === null ||
      !state.schema.isBlock(node)
    ) {
      return null;
    }
    if (!flushInlines()) return null;
    blocks.push(node);
  }
  if (!flushInlines()) return null;

  const replacements: Element[] = [];

  for (const [offset, node] of blocks.entries()) {
    const slotPath = [...parentPath, index + offset];
    const placed = schema.placeElementAt(node, { at: slotPath, root });
    const fitted =
      placed && schema.fitClosedBlock(placed, { at: slotPath, root });

    if (!fitted) return null;
    replacements.push(fitted);
  }

  return { replacements };
};

const refusesEmptyBlockSiteRemoval = (
  state: EditorStateView,
  blocks: ReadonlyArray<NodeEntry<Element>>
): boolean => {
  const schema = getInternalEditorSchemaFromApi(state.schema);
  const parentPath = PathApi.parent(getDefined(blocks[0])[1]);

  return blocks.some(
    ([block, path]) =>
      !PathApi.equals(PathApi.parent(path), parentPath) ||
      isGridStructureElement(schema, block)
  );
};

const replaceBlocksAtSite = (
  editor: Editor,
  transaction: EditorTransactionSpecBuilder,
  place: Extract<SliceFitPlace, { kind: 'blocks' }>,
  slice: import('../interfaces/editor').ContentSlice,
  aliased: ReadonlySet<string>,
  landed?: (track: DraftTrack) => void
) => {
  const state = getSliceFitHost().getStateView(editor);
  const [, firstPath] = getDefined(place.blocks[0]);

  if (
    hasReadOnlyAncestorOrOwner(editor, PathApi.parent(firstPath), place.root)
  ) {
    return false;
  }

  if (slice.content.length === 0) {
    if (refusesEmptyBlockSiteRemoval(state, place.blocks)) {
      return false;
    }

    const [first, ...rest] = place.blocks.map(([block]) =>
      transaction.key(block)
    );
    const range = state.ranges.get(getDefined(first));

    if (!range || !transaction.slice.replace(slice, { at: range })) {
      return false;
    }
    for (const key of rest.toReversed()) transaction.nodes.remove({ at: key });

    return true;
  }
  const planned = getWholeBlockReplacements(
    state,
    slice,
    firstPath,
    place.root,
    aliased
  );
  const replacement =
    planned &&
    getNodeSelectionReplacement(
      state,
      place.blocks,
      place.root,
      planned.replacements
    );

  if (!replacement) return false;
  replaceSelectedBlocks(transaction, replacement);
  if (landed) {
    const snapshot = getDefined(getTransactionSnapshot(editor));
    const index = snapshot.builder.getIndex(place.root);
    const { parentPath } = replacement;
    const first = replacement.index;
    const last = first + replacement.replacements.length - 1;

    landed(
      trackDraftSpans(snapshot, snapshot.builder, place.root, [
        {
          from: index.nodeRange([...parentPath, first]).from,
          to: index.nodeRange([...parentPath, last]).to,
        },
      ])
    );
  }

  return true;
};

const SHARED_PASTE_TOKENS = new WeakMap<object, object>();

export const withSharedPasteToken = <T>(editor: Editor, run: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const outer = SHARED_PASTE_TOKENS.get(owner);

  if (outer) return run();

  SHARED_PASTE_TOKENS.set(owner, {});
  try {
    return run();
  } finally {
    SHARED_PASTE_TOKENS.delete(owner);
  }
};

export const buildMultiRangeLandedSelection = (
  points: ReadonlyArray<Point | null>,
  primaryIndex: number
) => {
  const ranges: Range[] = [];
  let mappedPrimary = 0;

  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];

    if (!point) continue;
    const duplicate = ranges.findIndex((existing) =>
      PointApi.equals(existing.anchor, point)
    );

    if (duplicate !== -1) {
      if (i === primaryIndex) mappedPrimary = duplicate;
      continue;
    }
    if (i === primaryIndex) mappedPrimary = ranges.length;
    ranges.push({ anchor: point, focus: point });
  }

  if (ranges.length === 0) return null;
  if (ranges.length === 1) {
    return SelectionApi.text(getDefined(ranges[0]));
  }

  return SelectionApi.multiRange(ranges as [Range, Range, ...Range[]], {
    primaryIndex: Math.min(mappedPrimary, ranges.length - 1),
  });
};

const landSlice = (
  editor: Editor,
  transaction: EditorTransactionSpecBuilder,
  place: SliceFitPlace,
  slice: import('../interfaces/editor').ContentSlice,
  options: Readonly<{
    aliased?: ReadonlySet<string>;
    drop?: true;
    fitLanding?: FitLanding;
    landed?: (track: DraftTrack) => void;
    replaceEmptyBlock?: true;
    rootsPrepared?: boolean;
  }> = {}
): boolean => {
  const paste = SHARED_PASTE_TOKENS.get(getEditorRuntimeOwner(editor)) ?? {};
  const write = (
    target: SliceFitPlace,
    content: import('../interfaces/editor').ContentSlice
  ) => {
    if (target.kind === 'blocks') {
      return replaceBlocksAtSite(
        editor,
        transaction,
        target,
        content,
        options.aliased ?? NO_ALIASED_ROOTS,
        options.landed
      );
    }
    if (!writeSliceAtRange(editor, target, content, { ...options, paste })) {
      return false;
    }
    for (const key of target.removals.toReversed()) {
      transaction.nodes.remove({ at: key });
    }
    return true;
  };
  if (options.drop) return write(place, slice);
  const schema = getEditorSchema(editor);
  const compiled = getCompiledEditorSchemaFromApi(schema);
  const { endMatter, flow } = splitEndMatter(slice, compiled);

  if (endMatter.length === 0) return write(place, flow);
  if (!endMatter.every((node) => schema.canContainAtRoot(node, place.root))) {
    return write(place, dissolveOpenEndMatter(slice, compiled));
  }
  if (
    !options.rootsPrepared &&
    (slice.roots || namesContentRoot(editor, slice.content))
  ) {
    const spec = createCheckedSliceSpec(editor, (tx) => {
      materializeContentSliceRoots(editor, slice);
      return landSlice(editor, tx, place, slice, {
        ...options,
        rootsPrepared: true,
      });
    });
    if (!spec) return false;
    applyTransactionSpec(editor, spec);
    return true;
  }
  const writesSite =
    flow.content.length > 0 ||
    (place.kind === 'range' && !RangeApi.isCollapsed(place.range));
  const landing =
    place.kind === 'range' ? removeGridForSlice(editor, place) : null;

  if (landing === 'refused') return false;

  const site =
    landing && place.kind === 'range'
      ? { ...place, range: { anchor: landing, focus: landing } }
      : place;
  const state = getSliceFitHost().getStateView(editor);
  if (
    site.kind === 'blocks' &&
    flow.content.length === 0 &&
    refusesEmptyBlockSiteRemoval(state, site.blocks)
  ) {
    return false;
  }
  const root = site.root ?? MAIN_ROOT_KEY;
  const children = root === MAIN_ROOT_KEY ? state.children() : state.root(root);
  const sitePath = writesSite
    ? site.kind === 'blocks'
      ? getDefined(site.blocks.at(-1))[1]
      : RangeApi.end(site.range).path
    : [];
  const notesFloor = sitePath.length === 0 ? 0 : getDefined(sitePath[0]) + 1;
  const removing =
    site.kind === 'blocks' && !writesSite
      ? site.blocks.flatMap(([, path]) => (path.length === 1 ? path : []))
      : [];
  const boundary = findEndMatterLandingIndex(editor, children, endMatter, {
    minIndex: notesFloor,
    removing,
    root,
  });
  const end = placeSliceFitRange(editor, state, [boundary], site.root, {
    boundary: true,
  });
  if (!end) return false;
  const blocks =
    site.kind === 'blocks' ? site.blocks.map(([node]) => state.key(node)) : [];

  if (
    !writeSliceAtRange(
      editor,
      end,
      createContentSliceFromFragment(endMatter, 0, 0, slice.roots),
      {
        ...(options.fitLanding ? { fitLanding: options.fitLanding } : {}),
        paste,
        rootsPrepared: true,
        selection: 'keep',
      }
    )
  ) {
    return false;
  }
  if (site.kind === 'range') {
    return (
      !writesSite ||
      (!!landing && flow.content.length === 0) ||
      write(site, flow)
    );
  }
  if (flow.content.length === 0) {
    for (const key of blocks.toReversed()) {
      transaction.nodes.remove({ at: key });
    }
    return true;
  }
  const current = getSliceFitHost().getStateView(editor);
  return write(
    {
      ...site,
      blocks: blocks.map((key) => {
        const entry = current.nodes.get(key);
        if (!entry || !NodeApi.isElement(entry[0])) {
          throw new Error('Missing selected slice block.');
        }
        return [entry[0], entry[1]];
      }),
    },
    flow
  );
};

export const fitSliceAtSite = (
  editor: Editor,
  site: SliceFitSite,
  slice: import('../interfaces/editor').ContentSlice,
  options: Readonly<{
    copy?: RenewedCopy | null;
    drop?: true;
    fitLanding?: FitLanding;
    landing?: true;
    replaceEmptyBlock?: true;
  }> = {}
) => {
  const owner = getEditorRuntimeOwner(editor);
  const place = readSliceFitPlace(site);
  const landings: DraftTrack[] = [];
  let renewal: RenewedContentSlice | undefined;
  const fit = (transaction: EditorTransactionSpecBuilder) =>
    getSliceFitHost().runWithMutationRoot(owner, place.root, () => {
      renewal = renewContentSlice(
        owner,
        ContentSlice.fromJSON(slice),
        sliceFitRoot(owner, place)
      );

      materializeContentSliceRoots(owner, renewal.slice);
      return landSlice(owner, transaction, place, renewal.slice, {
        aliased: aliasedRoots(renewal),
        ...(options.drop ? { drop: true } : {}),
        ...(options.fitLanding ? { fitLanding: options.fitLanding } : {}),
        ...(options.replaceEmptyBlock ? { replaceEmptyBlock: true } : {}),
        ...(options.landing
          ? {
              landed: (track: DraftTrack) => {
                landings.push(track);
              },
            }
          : {}),
        rootsPrepared: true,
      });
    });
  let written = slice;
  const spec = createCheckedSliceSpec(
    owner,
    (transaction) => withRenewalOff(owner, fit, transaction),
    () => {
      const dropped = options.copy && restoreDroppedNames(owner, options.copy);

      if (dropped) {
        const { bySliceKey, slice: renewedSlice } = getDefined(renewal);

        written = renameSlice(owner, slice, dropped);
        renewal = {
          bySliceKey,
          slice: renameSlice(owner, renewedSlice, dropped),
        };
      }
    }
  );

  if (!spec) return false;
  recordSpecLanding(spec, landings[0]);

  return { renewed: getDefined(renewal), spec, written };
};

const resolveRawSliceFitPlace = (
  editor: Editor,
  resolvedOptions:
    | ResolvedNodeTargetOptions<NonNullable<SliceFitOptions>>
    | undefined,
  root: string | undefined,
  internal: Readonly<{ boundary?: boolean; childrenAt?: NodeKey | Path }> = {}
): SliceFitRangePlace | false => {
  const state = getSliceFitHost().getStateView(editor);

  if (internal.childrenAt === undefined) {
    if (
      resolvedOptions?.at === undefined &&
      SelectionApi.isGrid(getSliceFitHost().getCurrentSelection(editor))
    ) {
      return false;
    }

    const at =
      getSliceFitHost()
        .getTransactionView(editor)
        .resolveTarget({ at: resolvedOptions?.at }) ??
      getDefaultInsertLocation(editor);

    return (
      !SelectionApi.isNode(at) &&
      !SelectionApi.isGrid(at) &&
      !SelectionApi.isMultiRange(at) &&
      placeSliceFitRange(editor, state, at, root, {
        boundary: internal.boundary,
        hanging: resolvedOptions?.hanging,
        voids: resolvedOptions?.voids,
      })
    );
  }

  const childrenAt =
    typeof internal.childrenAt === 'string'
      ? getSliceFitHost().getPathByNodeKey(editor, internal.childrenAt)
      : internal.childrenAt;

  if (!childrenAt || childrenAt.length === 0) return false;
  const parent = state.nodes.get(childrenAt)?.[0];

  if (!parent || !NodeApi.isElement(parent)) return false;
  const anchor = state.points.start(childrenAt);
  const focus = state.points.end(childrenAt);

  if (!anchor || !focus) return false;

  return placeSliceFitRange(editor, state, { anchor, focus }, root, {
    boundary: internal.boundary,
    childrenAt,
    hanging: true,
  });
};

const fitSliceIntoActiveDraft = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  options?: SliceFitOptions<V>,
  internal?: SliceFitInternal
) => {
  const runAtPlace = (place: SliceFitPlace | false) => {
    if (!place) return false;
    const copy = renewCopy(editor, slice);
    const placeRoot = sliceFitRoot(editor, place);
    const sourceSlice = ContentSlice.fromJSON<V>(copy?.slice ?? slice);
    const renewal = internal?.rootsPrepared
      ? null
      : renewContentSlice(editor, sourceSlice, placeRoot);
    const inputSlice = renewal?.slice ?? sourceSlice;

    if (renewal) internal?.renewed?.(renewal);
    const limitedSlice = limitSliceToLength(
      internal?.drop
        ? inputSlice
        : dissolveOpenEndMatter(
            inputSlice,
            getCompiledEditorSchemaFromApi(getEditorSchema(editor))
          ),
      place.remainingLength
    );

    if (limitedSlice.content.length === 0 && inputSlice.content.length > 0) {
      return false;
    }

    const fitted = withRenewalOff(
      editor,
      landSlice,
      editor,
      getSliceFitHost().getUpdateView(getEditorRuntimeOwner(editor)),
      place,
      limitedSlice,
      {
        ...(renewal ? { aliased: aliasedRoots(renewal) } : {}),
        ...(internal?.drop ? { drop: true } : {}),
        rootsPrepared: internal?.rootsPrepared,
      }
    );

    if (fitted && copy) {
      finalizeWithoutOrphanedRoots(editor);
      restoreDroppedNames(editor, copy);
    }

    return fitted;
  };

  if (
    SelectionApi.isGrid(options?.at) ||
    SelectionApi.isMultiRange(options?.at)
  ) {
    return false;
  }

  if (options?.at === undefined && internal?.childrenAt === undefined) {
    const currentSelection = getSliceFitHost().getCurrentSelection(editor);

    if (SelectionApi.isGrid(currentSelection)) {
      return false;
    }

    if (SelectionApi.isMultiRange(currentSelection)) {
      const { primaryIndex, ranges } = currentSelection;
      const spec = createCheckedSliceSpec(editor, (transaction) =>
        withSharedPasteToken(editor, () => {
          const pendingAnchors = ranges.map((range) => ({
            anchor: createScopedAnchor(editor, range.anchor, {
              association: 'forward',
              deletion: 'nearest',
            }),
            focus: createScopedAnchor(editor, range.focus, {
              association: 'forward',
              deletion: 'nearest',
            }),
            root: range.anchor.root,
          }));
          const anchors: Array<ReturnType<
            typeof createScopedAnchor<Point>
          > | null> = Array.from({ length: ranges.length }, () => null);

          try {
            for (let i = ranges.length - 1; i >= 0; i -= 1) {
              const pending = getDefined(pendingAnchors[i]);
              const liveAnchor = pending.anchor.release();
              const liveFocus = pending.focus.release();

              if (!liveAnchor || !liveFocus) return false;

              const range: Range = {
                anchor:
                  pending.root !== undefined && liveAnchor.root === undefined
                    ? { ...liveAnchor, root: pending.root }
                    : liveAnchor,
                focus:
                  pending.root !== undefined && liveFocus.root === undefined
                    ? { ...liveFocus, root: pending.root }
                    : liveFocus,
              };
              const beforeSel = getSliceFitHost().getCurrentSelection(editor);
              const fallbackAnchor = createScopedAnchor(
                editor,
                RangeApi.end(range),
                {
                  association: 'forward',
                  deletion: 'nearest',
                }
              );

              anchors[i] = fallbackAnchor;

              const ok = fitSliceIntoActiveDraft(
                editor,
                slice,
                { ...options, at: range },
                internal
              );

              if (!ok) return false;

              const after = getSliceFitHost().getCurrentSelection(editor);

              if (after && SelectionApi.isText(after) && after !== beforeSel) {
                fallbackAnchor.release();
                const rootedFocus =
                  range.anchor.root !== undefined &&
                  after.focus.root === undefined
                    ? { ...after.focus, root: range.anchor.root }
                    : after.focus;

                anchors[i] = createScopedAnchor(editor, rootedFocus, {
                  association: 'forward',
                  deletion: 'nearest',
                });
              }
            }

            const landedPoints = anchors.map((anchor) =>
              anchor ? anchor.release() : null
            );
            const landedSelection = buildMultiRangeLandedSelection(
              landedPoints,
              primaryIndex
            );

            if (landedSelection) {
              transaction.selection.set(landedSelection);
            }

            return true;
          } finally {
            for (const pending of pendingAnchors) {
              pending.anchor.release();
              pending.focus.release();
            }
            for (const anchor of anchors) anchor?.release();
          }
        })
      );

      if (!spec) return false;
      applyTransactionSpec(getEditorRuntimeOwner(editor), spec);

      return true;
    }
  }

  const explicitNodeTarget =
    internal?.childrenAt === undefined && SelectionApi.isNode(options?.at)
      ? options.at
      : null;

  if (explicitNodeTarget) {
    const root = getNodeSelectionRoot(editor, explicitNodeTarget, 'target');

    return getSliceFitHost().runWithMutationRoot(editor, root, () =>
      runAtPlace(
        resolveSliceFitPlace(editor, explicitNodeTarget, root, options)
      )
    );
  }

  return withSliceFitTarget(
    editor,
    options,
    internal?.childrenAt,
    (resolvedOptions, root) =>
      runAtPlace(
        resolveRawSliceFitPlace(editor, resolvedOptions, root, internal)
      )
  );
};

type InternalSliceChildrenTarget = NodeKey | Path;

type InternalSlicePlacement<V extends Value = Value> = Readonly<{
  at: InternalSliceChildrenTarget;
  content: ReadonlyArray<DescendantIn<V>>;
}>;

type GroupedSliceParent = Readonly<{
  key: NodeKey;
  properties: Readonly<Record<string, unknown>>;
}>;

export const prepareCopiedRootContent = (
  editor: Editor,
  children: readonly Descendant[],
  childrenRoot: string,
  options: Readonly<{
    exclusiveRoots: Map<string, string>;
    ownership: Map<string, 'exclusive' | 'shared'>;
    ownRoots: Map<string, readonly Descendant[]>;
    readRoot: (root: string) => readonly Descendant[] | undefined;
    sharedCopyRoots?: Map<string, readonly Descendant[]>;
    sharedRoots: Map<string, string> | 'keep';
    usedRoots: Set<string>;
  }>
): readonly Descendant[] | null => {
  const schema = getEditorSchema(editor);
  const copied = ContentSlice.closed(
    schema.carryChildren(children, childrenRoot)
  ).content;
  const collect = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      if (!NodeApi.isElement(node)) continue;

      for (const owned of schema.getElementOwnedRoots(node)) {
        const previousOwnership = options.ownership.get(owned.root);

        if (previousOwnership && previousOwnership !== owned.ownership) {
          return false;
        }
        options.ownership.set(owned.root, owned.ownership);

        if (owned.ownership === 'shared' && options.sharedRoots === 'keep') {
          continue;
        }

        const remapped =
          owned.ownership === 'shared'
            ? (options.sharedRoots as Map<string, string>)
            : options.exclusiveRoots;

        if (remapped.has(owned.root)) continue;
        const content = options.readRoot(owned.root);

        if (!content) return false;
        const name = nextCopiedRootName(editor, owned.root, options.usedRoots);

        remapped.set(owned.root, name);

        const rootsOfCopy =
          owned.ownership === 'shared'
            ? getDefined(options.sharedCopyRoots)
            : options.ownRoots;
        const prepared = prepareCopiedRootContent(editor, content, owned.root, {
          ...options,
          ownRoots: rootsOfCopy,
        });

        if (!prepared) return false;
        rootsOfCopy.set(name, prepared);
      }
      if (!collect(node.children)) return false;
    }

    return true;
  };

  if (!collect(copied)) return null;

  return rewriteContentRootReferences(editor, copied, (name) =>
    options.sharedRoots === 'keep'
      ? (options.exclusiveRoots.get(name) ?? name)
      : getDefined(
          options.sharedRoots.get(name) ?? options.exclusiveRoots.get(name)
        )
  );
};

const fitSlicePlacementsIntoActiveDraft = <V extends Value>(
  editor: Editor<V>,
  sourceTile: import('../interfaces/editor').ContentSlice,
  placements: ReadonlyArray<InternalSlicePlacement<V>>,
  copies: 'each' | 'tile',
  endMatter?: ReadonlyArray<DescendantIn<V>>
) => {
  const state = getSliceFitHost().getStateView(editor);
  const schema: InternalEditorSchemaApi<V> = getEditorSchema(editor);
  const parents: GroupedSliceParent[] = [];
  const paths: Path[] = [];

  for (const placement of placements) {
    const path =
      typeof placement.at === 'string'
        ? getSliceFitHost().getPathByNodeKey(editor, placement.at)
        : placement.at;

    if (!path || path.length === 0) return false;
    const node = state.nodes.get(path)?.[0];
    const key = getSliceFitHost().getNodeKey(editor, path);

    if (!node || !NodeApi.isElement(node) || !key) return false;
    const { children: _children, ...properties } = node;

    parents.push({ key, properties });
    paths.push(path);
  }

  const orderedPaths = paths.toSorted(PathApi.compare);

  for (let index = 1; index < orderedPaths.length; index++) {
    const previous = getDefined(orderedPaths[index - 1]);
    const current = getDefined(orderedPaths[index]);

    if (
      PathApi.equals(previous, current) ||
      PathApi.isAncestor(previous, current)
    ) {
      return false;
    }
  }

  const root = getCurrentChildrenRoot(editor);
  const source = ContentSlice.fromJSON<V>(sourceTile);
  const usedRoots = takenRootNames(editor);
  const ownership = new Map<string, 'exclusive' | 'shared'>();
  const sharedRoots = new Map<string, string>();
  const sharedCopyRoots = new Map<string, readonly Descendant[]>();
  const prepareChildren = (
    children: readonly Descendant[],
    childrenRoot: string,
    exclusiveRoots: Map<string, string>,
    ownRoots: Map<string, readonly Descendant[]>
  ): readonly Descendant[] | null =>
    prepareCopiedRootContent(editor, children, childrenRoot, {
      exclusiveRoots,
      ownership,
      ownRoots,
      readRoot: (name) => readNamedRootChildren(source.roots, name),
      sharedCopyRoots,
      sharedRoots,
      usedRoots,
    });
  const closed = (
    content: readonly Descendant[],
    roots: ReadonlyMap<string, readonly Descendant[]>
  ) =>
    ContentSlice.fromJSON<V>({
      content,
      openEnd: 0,
      openStart: 0,
      roots: Object.fromEntries(roots),
    });
  const copied: Array<readonly Descendant[]> = [];
  const cells: Array<import('../interfaces/editor').ContentSlice> = [];

  for (const placement of placements) {
    const ownRoots =
      copies === 'tile'
        ? sharedCopyRoots
        : new Map<string, readonly Descendant[]>();
    const content = prepareChildren(
      placement.content,
      root,
      new Map(),
      ownRoots
    );

    if (!content) return false;
    copied.push(content);
    if (copies === 'each') cells.push(closed(content, ownRoots));
  }
  const endMatterCopied =
    copies === 'tile' && endMatter && endMatter.length > 0
      ? prepareChildren(endMatter, root, new Map(), sharedCopyRoots)
      : [];

  if (!endMatterCopied) return false;

  const whole = closed(
    copies === 'tile' ? [...copied.flat(), ...endMatterCopied] : [],
    sharedCopyRoots
  );
  const copy = renewCopy(editor, whole, cells);
  const renewedWhole = copy?.slice ?? whole;
  const landedWhole =
    copies === 'tile' && renewedWhole.content.length > 0
      ? readSliceLanding(editor, {
          intent: 'copy',
          slice: renewedWhole,
          source: renewedWhole,
          target: {
            kind: 'beside',
            ...(root === MAIN_ROOT_KEY ? {} : { root }),
          },
        }).slice
      : renewedWhole;
  const effectiveWhole =
    landedWhole.content.length === renewedWhole.content.length
      ? landedWhole
      : renewedWhole;
  const cellsTotal = copied.reduce((sum, items) => sum + items.length, 0);
  const tileCellsContent =
    copies === 'tile'
      ? effectiveWhole.content.slice(0, cellsTotal)
      : effectiveWhole.content;
  const landedEndMatter =
    copies === 'tile' && endMatterCopied.length > 0
      ? effectiveWhole.content.slice(cellsTotal)
      : [];
  const renewed = [
    closed(
      tileCellsContent,
      new Map(Object.entries(effectiveWhole.roots ?? {}))
    ),
    ...(copy?.separateCopies ?? cells),
  ];
  const prepared = closed(
    renewed.flatMap(({ content }) => content),
    new Map(renewed.flatMap(({ roots }) => Object.entries(roots ?? {})))
  );

  materializeContentSliceRoots(editor, prepared);

  const verifyParent = (parent: GroupedSliceParent) => {
    const path = getSliceFitHost().getPathByNodeKey(editor, parent.key);
    const node = path
      ? getSliceFitHost().getStateView(editor).nodes.get(path)?.[0]
      : undefined;

    if (!path || !node || !NodeApi.isElement(node)) return null;
    const { children: _children, ...properties } = node;

    return areEditorJsonValuesEqual(parent.properties, properties)
      ? { node, path }
      : null;
  };
  const tryBatchFit = () => {
    const builder = getActiveDocumentChangeBuilder(editor);

    if (
      parents.length <= 1 ||
      getEditorMaxLength(editor) !== undefined ||
      getEditorFitsByLook(editor) !== undefined
    ) {
      return 'fallback';
    }

    const currentState = getSliceFitHost().getStateView(editor);
    const document = builder.getIndex(root);
    const compiled = getCompiledEditorSchemaFromApi(schema);
    const site = getSliceFitHost().getSetSite(editor);
    const runtime = getEditorRuntime(editor);
    const batch: InternalSlicePlacementFit[] = [];
    let batchOffset = 0;

    for (let index = 0; index < parents.length; index++) {
      const path = getDefined(paths[index]);
      const childCount = getDefined(copied[index]).length;
      const content = prepared.content.slice(
        batchOffset,
        batchOffset + childCount
      );

      batchOffset += childCount;
      const anchor = currentState.points.start(path);
      const focus = currentState.points.end(path);

      if (!anchor || !focus) return 'invalid';

      const rawRange = { anchor, focus };

      if (
        crossesMembers(site, rawRange, root) ||
        runtime.void({ at: rawRange }) ||
        runtime.elementReadOnly({ at: rawRange })
      ) {
        return 'invalid';
      }

      const cellSlice = createContentSliceFromFragment(content, 0, 0);
      const dissolved = dissolveOpenEndMatter(cellSlice, compiled);
      const { endMatter: cellEndMatter, flow } = splitEndMatter(
        dissolved,
        compiled
      );

      if (cellEndMatter.length > 0) return 'fallback';

      const range =
        root === MAIN_ROOT_KEY
          ? rawRange
          : {
              anchor: { ...anchor, root },
              focus: { ...focus, root },
            };
      const parentBounds = document.nodeRange(path);

      batch.push({
        at: range,
        bounds: { from: parentBounds.from + 1, to: parentBounds.to - 1 },
        parentPath: path,
        slice: flow,
      });
    }

    return schema.fitPlacements(batch, {
      apply: (step, selection) => {
        getSliceFitHost().applyDocumentChangeStep(
          editor,
          step,
          selection ? { selection: { root, value: selection } } : {}
        );
      },
      builder,
      root,
    });
  };
  const batchOutcome = tryBatchFit();

  if (batchOutcome === 'invalid') return false;
  if (batchOutcome === 'fallback') {
    let offset = 0;

    for (let index = 0; index < parents.length; index++) {
      const parent = verifyParent(getDefined(parents[index]));
      const childCount = getDefined(copied[index]).length;
      const content = prepared.content.slice(offset, offset + childCount);

      offset += childCount;
      if (!parent) return false;
      const rawCellSlice = ContentSlice.fromJSON<V>({
        content,
        openEnd: 0,
        openStart: 0,
        ...(prepared.roots ? { roots: prepared.roots } : {}),
      });
      const cellPlace =
        copies === 'each'
          ? resolveRawSliceFitPlace(editor, undefined, root, {
              childrenAt: getDefined(parents[index]).key,
            })
          : false;
      const limitedCellSlice =
        copies === 'each' && cellPlace
          ? limitSliceToLength(
              dissolveOpenEndMatter(
                rawCellSlice,
                getCompiledEditorSchemaFromApi(schema)
              ),
              cellPlace.remainingLength
            )
          : rawCellSlice;
      if (
        copies === 'each' &&
        limitedCellSlice.content.length === 0 &&
        rawCellSlice.content.length > 0
      ) {
        return false;
      }
      const cellSlice =
        copies === 'each'
          ? readSliceLanding(editor, {
              intent: 'copy',
              slice: limitedCellSlice,
              source: rawCellSlice,
              target: {
                kind: 'beside',
                ...(root === MAIN_ROOT_KEY ? {} : { root }),
              },
            }).slice
          : rawCellSlice;
      if (
        !withRenewalOff(
          editor,
          fitSliceIntoActiveDraft<V>,
          editor,
          cellSlice,
          undefined,
          {
            childrenAt: getDefined(parents[index]).key,
            rootsPrepared: true,
          }
        ) ||
        !verifyParent(getDefined(parents[index]))
      ) {
        return false;
      }
    }
  }

  if (landedEndMatter.length > 0) {
    if (!landedEndMatter.every((node) => schema.canContainAtRoot(node, root))) {
      return false;
    }
    const currentRootState = getSliceFitHost().getStateView(editor);
    const currentRootChildren =
      root === MAIN_ROOT_KEY
        ? currentRootState.children()
        : currentRootState.root(root);
    const minIndex = Math.max(...paths.map((path) => (path[0] ?? 0) + 1));
    const boundary = findEndMatterLandingIndex(
      editor,
      currentRootChildren,
      landedEndMatter,
      { minIndex, root }
    );
    const endSite = placeSliceFitRange(
      editor,
      currentRootState,
      [boundary],
      root === MAIN_ROOT_KEY ? undefined : root,
      { boundary: true }
    );
    const rawEndMatterSlice = ContentSlice.fromJSON<V>({
      content: landedEndMatter,
      openEnd: 0,
      openStart: 0,
      ...(prepared.roots ? { roots: prepared.roots } : {}),
    });
    const limitedEndMatterSlice = endSite
      ? limitSliceToLength(rawEndMatterSlice, endSite.remainingLength)
      : rawEndMatterSlice;

    if (
      !endSite ||
      (limitedEndMatterSlice.content.length > 0 &&
        !withRenewalOff(
          editor,
          writeSliceAtRange,
          editor,
          endSite,
          limitedEndMatterSlice,
          {
            paste: {},
            rootsPrepared: true,
            selection: 'keep',
          }
        ))
    ) {
      return false;
    }
  }

  const surviving = new Set<string>();
  const current = getActiveDocumentChangeBuilder(editor)
    .value as EditorDocumentValue;
  const walk = (children: readonly Descendant[], appended = false): boolean => {
    for (const node of children) {
      if (!NodeApi.isElement(node)) continue;

      for (const { root: ownedRoot } of schema.getElementOwnedRoots(node)) {
        const preparedRoot = readNamedRootChildren(prepared.roots, ownedRoot);

        if (appended && !preparedRoot) continue;
        if (surviving.has(ownedRoot)) continue;
        const rootChildren = readNamedRootChildren(current.roots, ownedRoot);

        if (!preparedRoot || !rootChildren) return false;
        surviving.add(ownedRoot);
        if (!walk(rootChildren)) return false;
      }
      if (!walk(node.children, appended)) return false;
    }

    return true;
  };

  for (const parent of parents) {
    const target = verifyParent(parent);

    if (!target || !walk(target.node.children)) return false;
  }
  if (
    !walk(
      (readDocumentRootChildren(current, root) ?? []).filter(
        (node) =>
          NodeApi.isElement(node) &&
          schema.getElementSlicePolicy(node).endMatter
      ),
      true
    )
  ) {
    return false;
  }
  for (const rootName of Object.keys(prepared.roots ?? {})) {
    if (
      surviving.has(rootName) ||
      !readNamedRootChildren(current.roots, rootName)
    ) {
      continue;
    }
    getSliceFitHost().applyDocumentChangeStep(
      editor,
      getActiveDocumentChangeBuilder(editor).deleteRoot(rootName)
    );
    getTransactionSnapshot(editor)?.contentSliceRoots.delete(rootName);
  }

  validateContentSliceRoots(editor);
  finalizeTransactionRepresentation(editor);
  if (copy) restoreDroppedNames(editor, copy);
  if (parents.some((parent) => !verifyParent(parent))) return false;
  schema.assertDocument(getActiveDocumentChangeBuilder(editor).value);

  return true;
};

/** Fit one complete source tile into multiple exact child intervals atomically. */
export const fitSlicePlacements = <V extends Value>(
  editor: Editor<V>,
  sourceTile: import('../interfaces/editor').ContentSlice,
  options: Readonly<{
    /**
     * What one copy is when a placement carries a unique value a `references`
     * names: `tile` when the placements together are one copy, and `each`
     * when each placement is a copy of its own. Under `each`, the content
     * roots the placements share are one more copy, whose holders a
     * placement's references can name.
     */
    copies: 'each' | 'tile';
    /** Root-only end-matter blocks paired with a `tile` copy. */
    endMatter?: ReadonlyArray<DescendantIn<V>>;
    placements: ReadonlyArray<InternalSlicePlacement<V>>;
  }>
) => {
  if (options.placements.length === 0) return false;
  const roots = new Set(
    options.placements.map((placement) =>
      typeof placement.at === 'string'
        ? getSliceFitHost().getRuntimeTargetRoot(editor, placement.at)
        : getCurrentChildrenRoot(editor)
    )
  );

  if (roots.size !== 1 || roots.has(undefined)) return false;
  let fitted = false;

  try {
    if (getTransactionSnapshot(editor)) {
      finalizeTransactionRepresentation(editor);
    }
    const spec = createTransactionSpec(editor, () => {
      fitted = getSliceFitHost().runWithMutationRoot(
        editor,
        getDefined([...roots][0]),
        () =>
          fitSlicePlacementsIntoActiveDraft(
            editor,
            sourceTile,
            options.placements,
            options.copies,
            options.endMatter
          )
      );
    });

    if (!fitted) return false;
    applyTransactionSpec(editor, spec);

    return true;
  } catch (error) {
    if (error instanceof EditorSchemaValidationError) return false;
    throw error;
  }
};

/**
 * Fit one slice between two children at `boundary`, never into an existing
 * block, inside the active update.
 *
 * @internal
 */
export const replaceSliceAtBlockBoundary = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  boundary: Path,
  internal: Readonly<{
    drop?: true;
    renewed?: (renewal: RenewedContentSlice) => void;
  }> = {}
): boolean => {
  let applicable = false;
  const spec = createTransactionSpec(editor, () => {
    applicable = fitSliceIntoActiveDraft(
      editor,
      slice,
      { at: boundary },
      { ...internal, boundary: true }
    );
  });

  if (!applicable) return false;

  applyTransactionSpec(editor, spec);

  return true;
};

export const createSliceFitTransactionSpec = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  options?: Parameters<EditorTransactionSliceApi<V>['replace']>[1],
  internal?: SliceFitInternal
): false | TransactionSpec => {
  let applicable = false;
  const spec = createTransactionSpec(editor, () => {
    applicable = fitSliceIntoActiveDraft(editor, slice, options, internal);
  });

  return applicable ? spec : false;
};
