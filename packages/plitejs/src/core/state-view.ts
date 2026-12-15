import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorElementEntry,
  EditorPointOptions,
  EditorSnapshot,
  EditorStateField,
  EditorStateFragmentApi,
  EditorStateMarksApi,
  EditorStateRecordsApi,
  EditorStateSliceApi,
  EditorStateView,
  EditorTransactionSpecBuilder,
  NodeKey,
  NodeTarget,
  PersistedDocument,
  ReadValue,
  RootKey,
  TransactionSpec,
  Value,
} from '../interfaces/editor';
import type { EditorIndexReader } from '../interfaces/index-engine';
import type { Location } from '../interfaces/location';
import {
  type Descendant,
  type DescendantIn,
  NodeApi,
} from '../interfaces/node';
import { type Range, RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { readNamedRootChildren } from '../internal/root-location';
import { withActiveScopeFrame } from './active-scope';
import { getAuthoredViewCommit } from './authored-runtime';
import { assertDocumentRootKey } from './change/document-change';
import { DocumentIndex } from './change/document-index';
import { coversContent } from './change/range-content';
import { ContentSlice } from './content-slice';
import {
  getEditorDocumentValue,
  readStoredDocumentRevision,
} from './document-revisions';
import { withDocumentViewRead } from './document-view-read';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  withEditorRootChildren,
} from './draft-selection';
import {
  projectEditorExportSlice,
  projectEditorGetSlice,
} from './editor-read-execution';
import {
  copyCompiledEditorSchemaApi,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
  runRuntimeCreateSliceFitSpec,
  runRuntimeCreateTransactionSpec,
  runRuntimeExtendTransactionSpec,
} from './editor-runtime';
import { getContentSlice } from './get-content-slice';
import { getFragment } from './get-fragment';
import { readRegisteredEditorIndex } from './index-host';
import {
  getCurrentChildrenRoot,
  getEditorChildrenRoot,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getNodeSelectionRoot,
  getOwnerStore,
  noteKeyRead,
  peekOwnerStore,
  setEditorElementTypeLowerer,
} from './owner-store';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
  type PluginRegistry,
} from './plugin-registry';
import { withEditorDocumentProjection } from './projection-index';
import {
  MAIN_ROOT_KEY,
  toPublicRoot,
  usesImplicitSelectionLocation,
} from './public-root';
import { EMPTY_RECORD_STORE, getValueRecords } from './record-store';
import { readRootEntries } from './root-entries';
import {
  getStateFieldValue,
  readStateFieldFromDocumentValue,
} from './state-field-runtime';
import {
  getChildrenSource,
  getEditorDocumentRoots,
  getLastCommit,
} from './state-live-queries';
import { createStateNodesApi } from './state-nodes-api';
import {
  buildEditorViewReadGroup,
  createEditorRecordsReadApi,
  createReadFactoryState,
  freezeReadMethodTree,
  LAZY_READ_GROUP_VIEWS,
} from './state-read-groups';
import {
  createStateSelectionApi,
  getSelectionGrid,
  getSelectionMarks,
  type StateReadApiContext,
  WHITESPACE_OR_END_REGEX,
} from './state-selection-queries';
import {
  buildPersistedSelection,
  getEditorNodeKeyForNode,
  getNodeKey,
  getSnapshot,
} from './state-snapshots';
import {
  assertInTargetRoot,
  hasLocationPath,
  hasLocationTextEdge,
  hasReadableNodeCollection,
  readAdjacentPoint,
  readAtNodeTarget,
  readAtOptionsTargetGenerator,
  readNodePath,
  readPoint,
  readPointEdge,
  readRange,
  readRangeEdges,
  readRangeFromEntries,
  resolveNodeTargetOptions,
  withLocationRootRead,
  withOptionsRootRead,
} from './state-target-routing';
import { readUniqueHolder } from './unique-directory';
import { readLensLastVisibleCommit } from './view-commit';
import { setStatePresentation } from './view-presentation';
import {
  getViewScope,
  isViewBlocksReadOnly,
  isViewReadOnly,
  isViewViewing,
  readLensSnapForScope,
  runRootTransform,
  runWithViewSelection,
  VIEW_PAGE,
  VIEW_SCHEMA_READ_METHODS,
  viewFocus,
  type ViewScope,
  withRootGenerator,
  withRootRead,
  withViewSnapshot,
} from './view-scope';
import {
  getEditorViewState,
  isModelEditorViewing,
  STATE_VIEW_OWNERS,
} from './view-state';

const EMPTY_LENS_FIELD_DOC: EditorDocumentValue = Object.freeze({
  children: Object.freeze([]),
});

const STATE_VIEW_TRANSFORMS = new WeakMap<
  Editor,
  (state: Record<string, unknown>) => void
>();

type CachedStateEntry = Readonly<{
  registry: PluginRegistry;
  transformGeneration: number;
  view: EditorStateView;
}>;

const STATE_VIEW_CACHE = new WeakMap<Editor, CachedStateEntry>();
const TX_CORE_STATE_CACHE = new WeakMap<
  Editor,
  Readonly<{
    registry: PluginRegistry;
    transformGeneration: number;
    view: EditorCoreStateView<any>;
  }>
>();
const CONSTRUCTING_STATE_VIEWS = new WeakSet<Editor>();

const incrementStateViewTransformGeneration = (editor: Editor) => {
  const store = getOwnerStore(editor);

  store.stateViewTransformGeneration += 1;
};

export const setEditorStateViewTransform = (
  editor: Editor,
  transform: ((state: Record<string, unknown>) => void) | undefined,
  lowerElementType?: (type: unknown) => unknown
) => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = STATE_VIEW_TRANSFORMS.get(owner);
  const restoreLowerer = lowerElementType
    ? setEditorElementTypeLowerer(editor, lowerElementType)
    : undefined;

  if (transform) {
    STATE_VIEW_TRANSFORMS.set(owner, transform);
  } else {
    STATE_VIEW_TRANSFORMS.delete(owner);
  }
  incrementStateViewTransformGeneration(owner);

  return () => {
    restoreLowerer?.();
    if (STATE_VIEW_TRANSFORMS.get(owner) !== transform) return;

    if (previous) {
      STATE_VIEW_TRANSFORMS.set(owner, previous);
    } else {
      STATE_VIEW_TRANSFORMS.delete(owner);
    }
    incrementStateViewTransformGeneration(owner);
  };
};

const LAZY_STATE_GROUP_FACTORY = Symbol.for('editor.plugin.lazyRead');

const buildCoreStateView = <V extends Value>(
  editor: Editor<V>,
  owner: Editor<V>,
  scope: ViewScope | undefined,
  readScope: boolean
): EditorCoreStateView<V> => {
  let coreState!: EditorCoreStateView<V>;
  const getSelfState = () => coreState;

  const wrapRead = <TFn extends (...args: any[]) => any>(fn: TFn): TFn =>
    scope
      ? (((...args: Parameters<TFn>) =>
          withDocumentViewRead(editor, () =>
            withRootRead(owner, scope, () => fn(...args))
          )) as TFn)
      : fn;

  const wrapGen = <
    TFn extends (...args: any[]) => Generator<any, void, undefined>,
  >(
    fn: TFn
  ): TFn =>
    scope
      ? (((...args: Parameters<TFn>) =>
          withRootGenerator(owner, scope, () => fn(...args), readScope)) as TFn)
      : fn;

  const ctx: StateReadApiContext<V> = {
    editor,
    owner,
    readScope,
    scope,
    wrapGen,
    wrapRead,
  };

  const fragmentApi = Object.freeze(
    wrapRead(((options = {}) =>
      withOptionsRootRead(
        owner,
        options,
        () => {
          if (options.at && !hasLocationPath(owner, options.at)) {
            return [];
          }

          return getFragment(owner, options) as ReturnType<
            EditorStateFragmentApi<V>
          >;
        },
        { selectionFallback: usesImplicitSelectionLocation(options) }
      )) satisfies EditorStateFragmentApi<V>)
  );

  const marksApi = Object.freeze(
    (scope
      ? wrapRead(() => {
          if (getCurrentSelectionRoot(owner) !== scope.root) return null;
          if (!getCurrentSelection(owner)) return null;

          return getSelectionMarks(owner);
        })
      : () => getSelectionMarks(owner)) satisfies EditorStateMarksApi<V>
  );

  const getSlice: EditorStateSliceApi<V>['get'] = wrapRead((options = {}) => {
    const selection = getCurrentSelection(owner);
    const target = options.at ?? selection;
    const resolvedGridTarget = SelectionApi.isGrid(target)
      ? (() => {
          const gridRoot =
            target.root ??
            (options.at === undefined
              ? getNodeSelectionRoot(
                  owner,
                  SelectionApi.nodes([target.anchorCellPath], {
                    mode: 'block',
                  }),
                  'stored'
                )
              : getCurrentChildrenRoot(owner));
          const cellPaths =
            getSelectionGrid(
              owner,
              target,
              getEditorDocumentValue(owner),
              gridRoot
            )?.cellPaths ?? [];
          const firstPath = cellPaths[0];

          if (!firstPath) return { gridRoot, nodeTarget: null };

          return {
            gridRoot,
            nodeTarget: SelectionApi.nodes([firstPath, ...cellPaths.slice(1)], {
              mode: 'block',
              ...(target.root === undefined ? {} : { root: target.root }),
            }),
          };
        })()
      : null;
    const effectiveTarget = resolvedGridTarget
      ? resolvedGridTarget.nodeTarget
      : target;
    const read = () => {
      if (
        effectiveTarget &&
        RangeApi.isRange(effectiveTarget) &&
        !hasLocationPath(owner, effectiveTarget)
      ) {
        return ContentSlice.empty as ContentSlice<V>;
      }

      return getContentSlice(
        owner,
        SelectionApi.isNode(effectiveTarget) ||
          SelectionApi.isMultiRange(effectiveTarget) ||
          RangeApi.isRange(effectiveTarget)
          ? effectiveTarget
          : null
      );
    };
    const slice = resolvedGridTarget
      ? resolvedGridTarget.nodeTarget
        ? withEditorRootChildren(owner, resolvedGridTarget.gridRoot, read)
        : (ContentSlice.empty as ContentSlice<V>)
      : SelectionApi.isNode(target)
        ? withEditorRootChildren(
            owner,
            getNodeSelectionRoot(
              owner,
              target,
              options.at === undefined ? 'stored' : 'target'
            ),
            read
          )
        : SelectionApi.isMultiRange(target)
          ? withEditorRootChildren(
              owner,
              target.ranges[0]?.anchor.root ??
                (options.at === undefined
                  ? getCurrentSelectionRoot(owner)
                  : getCurrentChildrenRoot(owner)),
              read
            )
          : withOptionsRootRead(owner, options as { at?: Range }, read, {
              selectionFallback: options.at === undefined,
            });

    return projectEditorGetSlice(owner, slice, options);
  });

  const baseFitContent: EditorStateSliceApi<V>['fitContent'] = (
    slice,
    options
  ) => {
    if (options.root === MAIN_ROOT_KEY) {
      throw new Error('Omit root to use the primary document context.');
    }

    const scopedRoot = getCurrentChildrenRoot(owner);
    const root =
      options.root ?? (scopedRoot === MAIN_ROOT_KEY ? undefined : scopedRoot);

    return getEditorSchema(owner).fitContent(ContentSlice.fromJSON<V>(slice), {
      parent: options.parent,
      ...(root === undefined ? {} : { root }),
    }) as ReadonlyArray<DescendantIn<V>> | null;
  };

  const sliceApi = Object.freeze({
    export: wrapRead((options = {}) =>
      projectEditorExportSlice(owner, getSlice(options), options)
    ),
    fit: scope
      ? (slice, options) => {
          const run = () =>
            runRootTransform(owner, scope, () =>
              runRuntimeCreateSliceFitSpec(owner, slice, options)
            );

          if (options?.at !== undefined) return run();

          return runWithViewSelection(owner, scope, run) ?? false;
        }
      : (slice, options) => runRuntimeCreateSliceFitSpec(owner, slice, options),
    fitContent: scope
      ? (slice, options) =>
          runRootTransform(owner, scope, () => baseFitContent(slice, options))
      : baseFitContent,
    get: getSlice,
  }) satisfies EditorStateSliceApi<V>;

  function getStateNodeKeyRaw(node: Descendant): NodeKey;
  function getStateNodeKeyRaw(at: Location): NodeKey | null;
  function getStateNodeKeyRaw(target: Descendant | Location): NodeKey | null {
    const key = NodeApi.isDescendant(target)
      ? getEditorNodeKeyForNode(owner, target)
      : withLocationRootRead(owner, target, () => {
          const path = readNodePath(owner, target);

          return path ? getNodeKey(owner, path) : null;
        });

    if (key) noteKeyRead(owner, key);

    return key;
  }

  const lensSession = scope?.lensSession;
  const viewDocument = scope?.document;

  const recordsApi: EditorStateRecordsApi =
    scope && lensSession
      ? Object.freeze<EditorStateRecordsApi>({
          count: (set) =>
            readLensSnapForScope(owner, scope).recordsApi.count(set),
          entries: ((set: Parameters<EditorStateRecordsApi['entries']>[0]) =>
            readLensSnapForScope(owner, scope).recordsApi.entries(
              set
            )) as EditorStateRecordsApi['entries'],
          get: ((
            set: Parameters<EditorStateRecordsApi['get']>[0],
            id: string
          ) =>
            readLensSnapForScope(owner, scope).recordsApi.get(
              set,
              id
            )) as EditorStateRecordsApi['get'],
          has: (set, id) =>
            readLensSnapForScope(owner, scope).recordsApi.has(set, id),
          ids: (set) => readLensSnapForScope(owner, scope).recordsApi.ids(set),
          ordered: ((set: Parameters<EditorStateRecordsApi['ordered']>[0]) =>
            readLensSnapForScope(owner, scope).recordsApi.ordered(
              set
            )) as EditorStateRecordsApi['ordered'],
          referencing: (targetSet, targetId, options) =>
            readLensSnapForScope(owner, scope).recordsApi.referencing(
              targetSet,
              targetId,
              options
            ),
          violations: (filter) =>
            readLensSnapForScope(owner, scope).recordsApi.violations(filter),
        })
      : scope && readScope && viewDocument
        ? createEditorRecordsReadApi(
            (recordScope) =>
              recordScope === 'session'
                ? EMPTY_RECORD_STORE
                : getValueRecords(viewDocument),
            () => getCompiledEditorSchema(owner)
          )
        : createEditorRecordsReadApi(
            (recordScope) =>
              recordScope === 'session'
                ? getEditorSessionRecords(owner)
                : getEditorDocumentRecords(owner),
            () => getCompiledEditorSchema(owner)
          );

  const persistedApi: EditorCoreStateView<V>['persisted'] =
    scope && lensSession
      ? (options?: Readonly<{ selection?: boolean }>) => {
          const schemaId = scope.documentSchema ?? owner.read.schema.identity();

          if (viewDocument) {
            const snap = readLensSnapForScope(owner, scope);

            return Object.freeze({
              document: snap.document,
              schema: schemaId,
              ...(options?.selection ? { selection: null } : {}),
            }) as unknown as PersistedDocument<ReadValue<V>>;
          }

          return withDocumentViewRead(editor, () =>
            withRootRead(owner, scope, () => {
              const snap = readLensSnapForScope(owner, scope);

              return Object.freeze({
                document: snap.document,
                schema: schemaId,
                ...(options?.selection
                  ? { selection: getCurrentSelection(owner) }
                  : {}),
              }) as unknown as PersistedDocument<ReadValue<V>>;
            })
          );
        }
      : scope && viewDocument
        ? (options?: Readonly<{ selection?: boolean }>) =>
            Object.freeze({
              document: viewDocument,
              schema: scope.documentSchema ?? owner.read.schema.identity(),
              ...(options?.selection ? { selection: null } : {}),
            }) as unknown as PersistedDocument<ReadValue<V>>
        : (options?: Readonly<{ selection?: boolean }>) => {
            const document = withEditorDocumentProjection(
              owner,
              undefined,
              () => getEditorDocumentValue(owner)
            ) as unknown as ReturnType<EditorCoreStateView<V>['value']>;
            const schema = getEditorSchema(owner).identity();

            if (!options?.selection) {
              return Object.freeze({ document, schema });
            }

            return Object.freeze({
              document,
              schema,
              selection: buildPersistedSelection(owner),
            });
          };

  coreState = {
    children: scope
      ? wrapRead(
          () =>
            (scope.root === MAIN_ROOT_KEY
              ? (getEditorDocumentRoots(owner)[MAIN_ROOT_KEY] ?? [])
              : (readNamedRootChildren(
                  getEditorDocumentRoots(owner),
                  scope.root
                ) ?? [])) as unknown as ReturnType<
              EditorCoreStateView<V>['children']
            >
        )
      : () =>
          (getEditorDocumentRoots(owner)[MAIN_ROOT_KEY] ??
            []) as unknown as ReturnType<EditorCoreStateView<V>['children']>,
    fragment: fragmentApi,
    getField:
      scope && lensSession
        ? <TValue>(field: EditorStateField<TValue>) =>
            lensSession.getStateFieldsPolicy() === 'deny'
              ? readStateFieldFromDocumentValue(
                  owner,
                  field,
                  EMPTY_LENS_FIELD_DOC
                )
              : scope.document
                ? readStateFieldFromDocumentValue(
                    owner,
                    field,
                    readLensSnapForScope(owner, scope).document
                  )
                : getStateFieldValue(owner, field)
        : scope && readScope && viewDocument
          ? <TValue>(field: EditorStateField<TValue>) =>
              readStateFieldFromDocumentValue(owner, field, viewDocument)
          : <TValue>(field: EditorStateField<TValue>) =>
              getStateFieldValue(owner, field),
    index: wrapRead(((handle: unknown, key?: string | number) =>
      readRegisteredEditorIndex(owner, handle, key)) as EditorIndexReader),
    key: wrapRead(getStateNodeKeyRaw),
    lastCommit: scope
      ? viewDocument
        ? () => null
        : lensSession
          ? () => readLensLastVisibleCommit(owner, scope, editor, lensSession)
          : () => {
              const commit = getLastCommit(owner) as EditorCommit<V> | null;

              return commit ? getAuthoredViewCommit(editor, commit) : null;
            }
      : () => getLastCommit(owner) as EditorCommit<V> | null,
    marks: marksApi,
    nodes: createStateNodesApi(ctx),
    persisted: persistedApi,
    points: Object.freeze({
      after: wrapRead((target: NodeTarget, options = {}) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          readAdjacentPoint(owner, at, 'after', options)
        )
      ),
      before: wrapRead((target: NodeTarget, options = {}) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          readAdjacentPoint(owner, at, 'before', options)
        )
      ),
      end: wrapRead((target: NodeTarget) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          readPointEdge(owner, at, 'end')
        )
      ),
      get: wrapRead((target: NodeTarget, options: EditorPointOptions = {}) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          readPoint(owner, at, options)
        )
      ),
      isEdge: wrapRead((point, target) =>
        readAtNodeTarget(owner, target, false, (at, root, callerRoot) => {
          assertInTargetRoot(callerRoot, root, point);

          return (
            hasLocationTextEdge(owner, at) &&
            getEditorRuntime(owner).isEdge(point, at)
          );
        })
      ),
      isEnd: wrapRead((point, target) =>
        readAtNodeTarget(owner, target, false, (at, root, callerRoot) => {
          assertInTargetRoot(callerRoot, root, point);

          return (
            hasLocationTextEdge(owner, at) &&
            getEditorRuntime(owner).isEnd(point, at)
          );
        })
      ),
      isStart: wrapRead((point, target) =>
        readAtNodeTarget(owner, target, false, (at, root, callerRoot) => {
          assertInTargetRoot(callerRoot, root, point);

          return (
            hasLocationTextEdge(owner, at) &&
            getEditorRuntime(owner).isStart(point, at)
          );
        })
      ),
      isWordEnd: wrapRead((point) => {
        const self = getSelfState();
        const after = self.points.after(point);

        if (!after) return true;

        const range = self.ranges.get(point, after);

        return !!range && WHITESPACE_OR_END_REGEX.test(self.text.string(range));
      }),
      positions: wrapGen((options = {}) =>
        readAtOptionsTargetGenerator(owner, options, (routedOptions) => {
          const resolvedOptions = resolveNodeTargetOptions(
            owner,
            routedOptions
          );

          if (
            resolvedOptions === null ||
            !hasReadableNodeCollection(owner, resolvedOptions)
          ) {
            return [];
          }

          const root = getEditorChildrenRoot(owner);
          const iterable = getEditorRuntime(owner).positions(resolvedOptions);

          if (!root || root === MAIN_ROOT_KEY) return iterable;

          return (function* positions() {
            for (const point of iterable) {
              yield point.root === root ? point : { ...point, root };
            }
          })();
        })
      ),
      start: wrapRead((target: NodeTarget) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          readPointEdge(owner, at, 'start')
        )
      ),
    }),
    ranges: Object.freeze({
      edges: wrapRead((target: NodeTarget) =>
        readAtNodeTarget(owner, target, undefined, (at) =>
          readRangeEdges(owner, at)
        )
      ),
      fromEntries: wrapRead((entries) => readRangeFromEntries(owner, entries)),
      get: wrapRead((target: NodeTarget, to?: Location) =>
        readAtNodeTarget(owner, target, undefined, (at, root, callerRoot) => {
          assertInTargetRoot(callerRoot, root, to);

          return readRange(owner, at, to);
        })
      ),
      isEmpty: wrapRead((range) =>
        withLocationRootRead(owner, range, () => {
          const source = getChildrenSource(owner);
          const index =
            source instanceof DocumentIndex
              ? source
              : DocumentIndex.fromValue(source);
          const from = index.positionAt(range.anchor);
          const to = index.positionAt(range.focus);

          return !coversContent(
            index,
            Math.min(from, to),
            Math.max(from, to),
            getEditorSchema(owner)
          );
        })
      ),
      unhang: wrapRead((range, options = {}) =>
        getEditorRuntime(owner).unhangRange(range, options)
      ),
    }),
    records: recordsApi,
    revision:
      scope && lensSession
        ? () =>
            readStoredDocumentRevision(
              owner,
              readLensSnapForScope(owner, scope).document
            )
        : scope && readScope
          ? () => readStoredDocumentRevision(owner, viewDocument)
          : () => readStoredDocumentRevision(owner),
    root: wrapRead((root: RootKey) => {
      if (root === MAIN_ROOT_KEY) {
        throw new Error(
          'editor.read.root("main") is invalid. Use editor.read.children().'
        );
      }
      assertDocumentRootKey(root);

      return (readNamedRootChildren(getEditorDocumentRoots(owner), root) ??
        []) as ReturnType<EditorCoreStateView<V>['root']>;
    }),
    roots:
      scope && lensSession
        ? wrapRead(() => {
            const snap = readLensSnapForScope(owner, scope);

            return readRootEntries(owner).filter((entry) =>
              lensSession.isRootAllowedInSnapshot(entry.root, snap)
            );
          })
        : wrapRead(() => readRootEntries(owner)),
    runtime: Object.freeze({
      snapshot: scope
        ? () =>
            withViewSnapshot(
              withDocumentViewRead(editor, () =>
                withRootRead(
                  owner,
                  scope,
                  () => getSnapshot(owner) as EditorSnapshot<V>
                )
              ),
              scope,
              getCurrentSelectionRoot(owner)
            )
        : () => getSnapshot(owner) as EditorSnapshot<V>,
    }),
    schema:
      scope && lensSession
        ? (() => {
            const baseSchema = getEditorSchema(owner);
            const wrappedSchema: Record<PropertyKey, unknown> = {};

            for (const key of Reflect.ownKeys(baseSchema)) {
              const member = (
                baseSchema as unknown as Record<PropertyKey, unknown>
              )[key];

              wrappedSchema[key] =
                typeof key === 'string' &&
                VIEW_SCHEMA_READ_METHODS.has(key) &&
                typeof member === 'function'
                  ? wrapRead((...args: unknown[]) =>
                      Reflect.apply(member, baseSchema, args)
                    )
                  : member;
            }

            const frozen = Object.freeze(
              wrappedSchema
            ) as unknown as EditorCoreStateView<V>['schema'];

            copyCompiledEditorSchemaApi(baseSchema, frozen);

            return frozen;
          })()
        : getEditorSchema(owner),
    selection: createStateSelectionApi(ctx, getSelfState),
    slice: sliceApi,
    text: Object.freeze({
      string: wrapRead((target?: NodeSelection | NodeTarget, options = {}) => {
        const resolvedTarget = target ?? getCurrentSelection(owner);

        if (!resolvedTarget) return '';
        if (SelectionApi.isNode(resolvedTarget)) {
          return withEditorRootChildren(
            owner,
            getNodeSelectionRoot(
              owner,
              resolvedTarget,
              target === undefined ? 'stored' : 'target'
            ),
            () =>
              resolvedTarget.paths
                .filter((path) => NodeApi.has(owner, path))
                .map((path) => getEditorRuntime(owner).string(path, options))
                .join('')
          );
        }
        if (SelectionApi.isGrid(resolvedTarget)) {
          const grid = getSelectionGrid(
            owner,
            resolvedTarget,
            getEditorDocumentValue(owner),
            resolvedTarget.root ?? getCurrentSelectionRoot(owner)
          );

          if (!grid) return '';

          return withEditorRootChildren(
            owner,
            resolvedTarget.root ?? getCurrentSelectionRoot(owner),
            () =>
              grid.cellPaths
                .filter((path) => NodeApi.has(owner, path))
                .map((path) => getEditorRuntime(owner).string(path, options))
                .join('')
          );
        }
        if (SelectionApi.isRecord(resolvedTarget)) {
          return '';
        }
        if (SelectionApi.isMultiRange(resolvedTarget)) {
          return resolvedTarget.ranges
            .map((range) =>
              readAtNodeTarget(owner, range, '', (at) =>
                withLocationRootRead(owner, at, () =>
                  hasLocationPath(owner, at)
                    ? getEditorRuntime(owner).string(at, options)
                    : ''
                )
              )
            )
            .join('');
        }

        return readAtNodeTarget(owner, resolvedTarget, '', (at) =>
          withLocationRootRead(owner, at, () =>
            hasLocationPath(owner, at)
              ? getEditorRuntime(owner).string(at, options)
              : ''
          )
        );
      }),
    }),
    unique: Object.freeze({
      holder: wrapRead((property: string, value: unknown) =>
        readUniqueHolder(owner, property, value)
      ),
    }),
    value:
      scope && lensSession
        ? () =>
            readLensSnapForScope(owner, scope)
              .document as unknown as ReturnType<
              EditorCoreStateView<V>['value']
            >
        : scope && readScope && viewDocument
          ? () =>
              viewDocument as unknown as ReturnType<
                EditorCoreStateView<V>['value']
              >
          : () =>
              withEditorDocumentProjection(owner, undefined, () =>
                getEditorDocumentValue(owner)
              ) as unknown as ReturnType<EditorCoreStateView<V>['value']>,
    view: scope
      ? Object.freeze({
          isBlocksReadOnly: () => isViewBlocksReadOnly(scope),
          isComposing: () => viewFocus(scope)?.composing ?? false,
          isFocused: () => viewFocus(scope)?.focused ?? false,
          isReadOnly: () => isViewReadOnly(scope),
          isViewing: () => isViewViewing(scope),
          root: () => toPublicRoot(scope.root),
        })
      : Object.freeze({
          isBlocksReadOnly: () => getEditorViewState(owner, 'readOnly'),
          isComposing: () => getEditorViewState(owner, 'composing'),
          isFocused: () => getEditorViewState(owner, 'focused'),
          isReadOnly: () => getEditorViewState(owner, 'readOnly'),
          isViewing: () => isModelEditorViewing(owner),
          root: () => undefined,
        }),
  };

  if (scope) {
    const runScopedSpec = <T>(run: () => T) => {
      const scoped = () => runRootTransform(owner, scope, run);

      return scope.lensSession
        ? withActiveScopeFrame(
            owner,
            {
              lensProjection: undefined,
              readProjection: undefined,
              readProjectionRoot: undefined,
              readSelection: undefined,
            },
            scoped
          )
        : withDocumentViewRead(editor, () =>
            withRootRead(owner, scope, scoped)
          );
    };

    (coreState as unknown as Record<PropertyKey, unknown>).transaction =
      Object.freeze(
        Object.assign(
          (fn: (transaction: EditorTransactionSpecBuilder<V, any>) => void) =>
            runScopedSpec(() => runRuntimeCreateTransactionSpec(editor, fn)),
          {
            extend: (
              base: TransactionSpec,
              fn: (transaction: EditorTransactionSpecBuilder<V, any>) => void
            ) =>
              runScopedSpec(() =>
                runRuntimeExtendTransactionSpec(editor, base, fn)
              ),
          }
        )
      );
    (coreState as unknown as Record<PropertyKey, unknown>)[VIEW_PAGE] = () =>
      withDocumentViewRead(editor, () =>
        withRootRead(
          owner,
          { ...scope, root: MAIN_ROOT_KEY },
          () => getEditorDocumentRoots(owner)[MAIN_ROOT_KEY] ?? []
        )
      );
  } else {
    (coreState as unknown as Record<PropertyKey, unknown>).transaction =
      Object.assign(
        (fn: (transaction: EditorTransactionSpecBuilder<V, any>) => void) =>
          runRuntimeCreateTransactionSpec(owner, fn),
        {
          extend: (
            base: TransactionSpec,
            fn: (transaction: EditorTransactionSpecBuilder<V, any>) => void
          ) => runRuntimeExtendTransactionSpec(owner, base, fn),
        }
      );
  }

  return coreState;
};

/**
 * Return the cached core read state for building a transaction surface without
 * eagerly materializing lazy plugin read groups.
 *
 * @internal
 */
export const getTransactionCoreState = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorCoreStateView<V> => {
  const scope = getViewScope(editor);

  if (!scope) {
    return getStateView(editor);
  }

  const registry = getPluginRegistry(editor);
  const owner = scope.owner as Editor<V, TPlugins>;
  const transformGeneration =
    peekOwnerStore(owner)?.stateViewTransformGeneration ?? 0;
  const cached = TX_CORE_STATE_CACHE.get(editor);

  if (
    cached?.registry === registry &&
    cached.transformGeneration === transformGeneration
  ) {
    return cached.view as EditorCoreStateView<V>;
  }

  const core = buildCoreStateView(editor, owner, scope, false);

  TX_CORE_STATE_CACHE.set(editor, {
    registry,
    transformGeneration,
    view: core,
  });

  return core;
};

export const getStateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorStateView<V, TPlugins> => {
  const registry = getPluginRegistry(editor);
  const scope = getViewScope(editor);
  const owner = (scope ? scope.owner : getEditorRuntimeOwner(editor)) as Editor<
    V,
    TPlugins
  >;
  const transformGeneration =
    peekOwnerStore(owner)?.stateViewTransformGeneration ?? 0;
  const cached = STATE_VIEW_CACHE.get(editor);

  if (
    cached?.registry === registry &&
    cached.transformGeneration === transformGeneration
  ) {
    return cached.view as unknown as EditorStateView<V, TPlugins>;
  }
  if (CONSTRUCTING_STATE_VIEWS.has(editor)) {
    throw new Error(
      'editor.read cannot be called while constructing read groups'
    );
  }

  CONSTRUCTING_STATE_VIEWS.add(editor);

  try {
    const coreState = buildCoreStateView(editor, owner, scope, true);
    const stateRecord = coreState as unknown as Record<PropertyKey, unknown>;

    if (scope) {
      setStatePresentation(stateRecord, scope.presentation);
    }

    STATE_VIEW_TRANSFORMS.get(owner)?.(stateRecord);

    let state: EditorStateView<V, TPlugins>;

    if (scope) {
      for (const [name, registration] of registry.stateGroups) {
        let group: unknown;
        let buildState: 'building' | 'built' | 'unbuilt' = 'unbuilt';

        Object.defineProperty(stateRecord, name, {
          enumerable: true,
          get: () => {
            if (buildState === 'built') return group;
            if (buildState === 'building') return undefined;
            buildState = 'building';
            try {
              group = buildEditorViewReadGroup(
                stateRecord,
                editor as Editor,
                scope.presentation,
                name,
                registration.factory as unknown as (
                  state: EditorStateView,
                  editor: Editor
                ) => unknown
              );
              buildState = 'built';
            } catch (error) {
              buildState = 'unbuilt';
              throw error;
            }

            return group;
          },
        });
      }
      state = Object.freeze(stateRecord) as EditorStateView<V, TPlugins>;
      LAZY_READ_GROUP_VIEWS.add(state);
    } else {
      for (const [groupName, registration] of registry.stateGroups) {
        if (
          Reflect.get(registration.factory, LAZY_STATE_GROUP_FACTORY) === true
        ) {
          let built: unknown;
          let initialized = false;

          Object.defineProperty(stateRecord, groupName, {
            configurable: false,
            enumerable: true,
            get() {
              if (!initialized) {
                const factoryState =
                  createReadFactoryState<EditorStateView>(stateRecord);

                try {
                  built = freezeReadMethodTree(
                    groupName,
                    (
                      registration.factory as unknown as (
                        state: EditorStateView,
                        editor: Editor
                      ) => unknown
                    )(factoryState.state, editor as Editor)
                  );
                } finally {
                  factoryState.finish();
                }
                initialized = true;
              }

              return built;
            },
          });
        } else {
          const factoryState =
            createReadFactoryState<EditorStateView>(stateRecord);

          try {
            stateRecord[groupName] = freezeReadMethodTree(
              groupName,
              (
                registration.factory as unknown as (
                  state: EditorStateView,
                  editor: Editor
                ) => unknown
              )(factoryState.state, editor as Editor)
            );
          } finally {
            factoryState.finish();
          }
        }
      }

      state = Object.freeze(stateRecord) as EditorStateView<V, TPlugins>;
    }

    STATE_VIEW_OWNERS.set(state, owner);
    STATE_VIEW_CACHE.set(editor, {
      registry,
      transformGeneration,
      view: state as unknown as EditorStateView,
    });

    return state;
  } finally {
    CONSTRUCTING_STATE_VIEWS.delete(editor);
  }
};

/**
 * Read the full state view without suspending an active draft.
 *
 * @internal
 */
export const getEditorStateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorStateView<V, TPlugins> => getStateView(editor);

export const readShownElementById = (
  editor: Editor,
  id: string
): EditorElementEntry | null => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = getViewScope(editor);
  const find = () => getEditorStateView(owner).nodes.byId(id);

  return scope
    ? withRootRead(
        owner,
        scope.root === MAIN_ROOT_KEY
          ? scope
          : { ...scope, root: MAIN_ROOT_KEY },
        find
      )
    : find();
};
