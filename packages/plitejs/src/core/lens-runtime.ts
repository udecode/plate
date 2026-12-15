import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorSelectionTarget,
  EditorUpdateTransaction,
  NodeTarget,
  Selection,
  Value,
} from '../interfaces/editor';
import {
  type Element,
  ElementApi,
  type ReadElement,
} from '../interfaces/element';
import type {
  EditorIndexReader,
  IndexReadRecordsApi,
  IndexSchemaView,
} from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import {
  type EditorLens,
  EditorLensError,
  type LensBlockContext,
  type LensReadContext,
} from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import type { RecordSetHandle } from '../interfaces/schema';
import type { EditorSelection } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { type ProjectionLane, getOrCreateNodeKey } from '../utils/node-keys';
import {
  type ActiveLensProjection,
  type ActiveProjectionLane,
  getLensIndexHost,
  withActiveScopeFrame,
} from './active-scope';
import type { DocumentChange } from './change/document-change';
import { registerValueIdLookup } from './change/v4/lower';
import { type V4PropDelta, isInternalRecordSet } from './change/v4/types';
import {
  areProjectedDocsEqual,
  areRecordStoresEqual,
  diffProjectedDocuments,
} from './document-equality';
import { getEditorDocumentValue } from './document-revisions';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
} from './editor-runtime';
import {
  type InternalEditorLens,
  type InternalLensStage,
  getInternalEditorLens,
} from './lens';
import {
  assertBlocksRemovable,
  assertBlocksWritable,
  assertEnclosingContainersWritable,
  prepareInsertedBlocks,
} from './lens-block-guards';
import { liftProjectedDocumentChange } from './lens-change-lift';
import {
  createEmptyProjectedCommit,
  projectCommit,
} from './lens-commit-project';
import {
  clampCanonicalPointToVisible,
  liftLocationForAnchor,
  liftSelectionTarget,
  liftViewPath,
  liftViewPoint,
  liftViewRange,
  projectLocationForAnchor,
  resolveVisibleNodePath,
} from './lens-coordinate-lift';
import {
  mapCanonicalPathToView,
  mapCanonicalPointToView,
  mapCanonicalRangeConfinedToView,
  mapSelectionToView,
} from './lens-coordinate-map';
import {
  type PrunedElementMapping,
  type PrunedElementMappingStack,
  mapViewChildThroughPrunedMapping,
  projectTopLevelBlockWithElementsWhere,
} from './lens-elements';
import {
  createRecordReadApiForStores,
  isFieldVisibleInPolicy,
  isFieldWritableInPolicy,
  projectRecordStoreForStage,
  resolveRecordSetPolicy,
  toIndexRecordsApi,
} from './lens-record-read';
import {
  createRecordConstraintCommitGuard,
  liftRecordDrop,
  liftRecordPatch,
  liftRecordPut,
  prepareRecordCreate,
  runStageRecordAdmit,
} from './lens-record-write';
import {
  type CompiledElementTextMask,
  type ElementTextMaskStack,
  childPointToStreamOffset,
  mapViewOffsetToCanonical,
  projectChildrenWithTextMask,
  streamOffsetToInlineChildIndex,
} from './lens-text-mask';
import {
  collectDocRootNames,
  collectOwnedRootsInChildren,
  createFallbackSchemaView,
  createLensCommitStream,
  findElementPathById,
  isContainerBlockElement,
  readElementAtPath,
  rootChildrenOfDoc,
} from './lens-tree-utils';
import type {
  ActiveLensDraftScope,
  ElementChildTransformStack,
  ElementChildTransformStep,
  LensBaseRecordsTx,
  LensCommitStream,
  LensDirtyTarget,
  LensProjectionSnapshot,
  LensRootMapping,
  LiftedViewRange,
  ResolvedRecordSetPolicy,
  StageProjectionFrame,
  StageRootBlockFrame,
} from './lens-types';
import {
  isCanonicalChangeConfined,
  pruneUnreachableAuthoredRecords,
  verifyCanonicalTransition,
} from './lens-verify';
import {
  createLensWriteAdapter,
  type LensWriteAdapter,
} from './lens-write-adapter';
import { runEditorObserver } from './lifecycle-error';
import {
  getEditorSessionRecords,
  isInTransaction,
  peekOwnerStore,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import {
  type RecordStore,
  getValueRecords,
  recordStoreToJson,
  showValueRecords,
} from './record-store';
import type { CompiledEditorSchema } from './schema-compiler/types';
import { registerDocumentValueRoots } from './unique-directory';

export type {
  ActiveLensDraftScope,
  LensBaseRecordsTx,
  LensProjectionSnapshot,
  LensRootMapping,
  LiftedViewRange,
  ResolvedRecordSetPolicy,
} from './lens-types';
export { diffProjectedDocuments };

const getRegisteredLensIndexHost = () => getLensIndexHost();

/** Return the active `ActiveLensDraftScope` on `editor`'s owner draft, if any. */
const getActiveLensDraftScope = (
  editor: EditorRuntimeCarrier
): ActiveLensDraftScope | undefined =>
  peekOwnerStore(getEditorRuntimeOwner(editor))?.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;

export class LensSession {
  readonly internal: InternalEditorLens;
  readonly lens: EditorLens;
  readonly owner: Editor;
  readonly indexCaches = new WeakMap<object, unknown>();
  readonly draftSessionKey: object = { session: this, txDraft: true };

  private draftIndexRevision = 0;
  private lastDraftDoc: EditorDocumentValue | null = null;
  private lastDraftSession: unknown = null;

  private readonly laneCaches = new Map<
    ActiveProjectionLane,
    Readonly<{
      key: Readonly<{
        authoredRev: number;
        baseDoc: EditorDocumentValue;
        baseLane: ActiveProjectionLane;
        baseSessionRecords: RecordStore;
        configRev: number;
        schemaId: unknown;
      }>;
      snapshot: LensProjectionSnapshot;
    }>
  >();
  private readonly canonicalStream: LensCommitStream = createLensCommitStream();
  private readonly dirtySubscriptions = new Set<
    Readonly<{
      listener: () => void;
      target: LensDirtyTarget;
    }>
  >();
  private lastMemoConfigRev = -1;
  private lastMemoSchemaId: unknown = undefined;
  private materializing = false;
  private activeMaterializingVisibleRoots: ReadonlySet<string> | undefined;
  private readonly previewStreams = new WeakMap<object, LensCommitStream>();
  private readonly laneProjectionRevisions = new Map<
    ActiveProjectionLane,
    number
  >();
  private projectionRevision = 1;
  private unsubscribeOwnerDirty: (() => void) | null = null;
  readonly emittedCommits = new WeakSet<EditorCommit>();

  // O(1) per-block memoization for pure `blocks.where` predicates that never read
  // `siblings`, `childIndex`, `index`, `prepared`, or `records` (or only read `block` + `records`).
  private pureBlockMemo = new WeakMap<
    InternalLensStage,
    WeakMap<object, boolean>
  >();
  private recordAwareBlockMemo = new WeakMap<
    InternalLensStage,
    WeakMap<object, WeakMap<object, WeakMap<object, boolean>>>
  >();
  private prepareMemo = new WeakMap<
    InternalLensStage,
    WeakMap<
      object,
      Array<
        Readonly<{
          docRecords: RecordStore;
          meta: unknown;
          roots: EditorDocumentValue['roots'];
          sessionRecords: RecordStore;
          value: unknown;
        }>
      >
    >
  >();

  constructor(owner: Editor, lens: EditorLens) {
    this.owner = owner;
    this.lens = lens;
    this.internal = getInternalEditorLens(lens);
  }

  subscribeDirty(
    listener: () => void,
    target: LensDirtyTarget = { baseLane: 'stored' }
  ): () => void {
    const entry = Object.freeze({ listener, target });

    this.dirtySubscriptions.add(entry);
    if (!this.unsubscribeOwnerDirty) {
      const runtime = getEditorRuntime(this.owner);

      this.unsubscribeOwnerDirty = runtime.subscribeCommit((commit) => {
        for (const sub of [...this.dirtySubscriptions]) {
          const resolved = sub.target.resolveStream
            ? sub.target.resolveStream(commit)
            : {
                baseLane: sub.target.baseLane ?? ('stored' as const),
                commit,
                streamKey: undefined,
              };
          const projected = this.projectCommit(
            resolved.commit,
            resolved.streamKey,
            resolved.baseLane
          );

          if (projected) {
            runEditorObserver(this.owner, 'commit-listener', sub.listener);
          }
        }
      });
    }

    return () => {
      this.dirtySubscriptions.delete(entry);
      if (this.dirtySubscriptions.size === 0 && this.unsubscribeOwnerDirty) {
        this.unsubscribeOwnerDirty();
        this.unsubscribeOwnerDirty = null;
      }
    };
  }

  isReadOnly(): boolean {
    return this.internal.readOnly;
  }

  isBlocksReadOnly(): boolean {
    if (this.internal.readOnly) return true;

    return this.internal.stages.some(
      (stage) => stage.blocks?.readOnly === true
    );
  }

  getStateFieldsPolicy(): 'deny' | 'passthrough' | 'read-only' {
    if (this.internal.readOnly) {
      return this.internal.stages.some((s) => s.stateFields === 'deny')
        ? 'deny'
        : 'read-only';
    }

    let policy: 'deny' | 'passthrough' | 'read-only' = 'passthrough';

    for (const stage of this.internal.stages) {
      if (stage.stateFields === 'deny') return 'deny';
      if (stage.stateFields === 'read-only') policy = 'read-only';
    }

    return policy;
  }

  private isRootAllowedInSnapshotStages(
    root: string,
    snap: LensProjectionSnapshot,
    mode: 'create' | 'delete' | 'read'
  ): boolean {
    if (mode !== 'read' && this.internal.readOnly) return false;

    const schemaView =
      getRegisteredLensIndexHost()?.createSchemaView(this.owner) ??
      createFallbackSchemaView(this.owner);

    for (let i = 0; i < this.internal.stages.length; i += 1) {
      const stage = getDefined(this.internal.stages[i]);

      if (!stage.roots) continue;
      if (mode === 'create' && !stage.roots.allowCreate) return false;
      if (mode === 'delete' && !stage.roots.allowDelete) return false;
      const stageFrame = snap.stageSnapshots[i];

      if (!stageFrame) return false;
      const ctx = this.buildStageReadContext(
        root,
        stageFrame.document,
        stageFrame.sessionRecords,
        stageFrame.recordsApi,
        schemaView,
        i,
        snap.baseLane,
        stageFrame.prepared
      );

      if (!stage.roots.allow(root, ctx)) {
        return false;
      }
    }

    return true;
  }

  isRootAllowedInSnapshot(root: string, snap: LensProjectionSnapshot): boolean {
    if (snap.hiddenOwnedRoots.has(root)) return false;
    if (snap.visibleRoots.has(root)) return true;

    return this.isRootAllowedInSnapshotStages(root, snap, 'read');
  }

  isRootAllowed(root: string): boolean {
    if (this.materializing) {
      if (this.activeMaterializingVisibleRoots) {
        return this.activeMaterializingVisibleRoots.has(root);
      }

      return !this.internal.stages.some((stage) => stage.roots !== undefined);
    }

    const snap = this.projectCurrent('stored');

    return this.isRootAllowedInSnapshot(root, snap);
  }

  canCreateRoot(root: string, snap?: LensProjectionSnapshot): boolean {
    if (this.internal.readOnly) return false;
    const resolvedSnap = snap ?? this.projectCurrent('stored');

    return this.isRootAllowedInSnapshotStages(root, resolvedSnap, 'create');
  }

  canDeleteRoot(root: string, snap?: LensProjectionSnapshot): boolean {
    if (this.internal.readOnly) return false;
    const resolvedSnap = snap ?? this.projectCurrent('stored');

    return this.isRootAllowedInSnapshotStages(root, resolvedSnap, 'delete');
  }

  streamOf(streamKey?: object): LensCommitStream {
    if (!streamKey) return this.canonicalStream;

    let stream = this.previewStreams.get(streamKey);

    if (!stream) {
      stream = createLensCommitStream();
      this.previewStreams.set(streamKey, stream);
    }

    return stream;
  }

  getLastVisibleCommit(
    sourceCommit?: EditorCommit | null,
    streamKey?: object,
    baseLane: ActiveProjectionLane = 'stored'
  ): EditorCommit | null {
    const stream = this.streamOf(streamKey);
    const ownerLast =
      sourceCommit === undefined ? this.owner.read.lastCommit() : sourceCommit;

    if (ownerLast && !stream.projectedCommits.has(ownerLast)) {
      this.projectCommit(ownerLast, streamKey, baseLane);
    }

    return stream.lastVisibleCommitValue;
  }

  getProjectionRevision(): number {
    return this.projectionRevision;
  }

  resolveRecordSetPolicy(
    setName: string,
    schema: CompiledEditorSchema | null | undefined
  ): ResolvedRecordSetPolicy {
    return resolveRecordSetPolicy(this, setName, schema);
  }

  isFieldVisibleInPolicy(
    setName: string,
    fieldKey: string,
    policy: ResolvedRecordSetPolicy,
    schema: CompiledEditorSchema | null | undefined
  ): boolean {
    return isFieldVisibleInPolicy(this, setName, fieldKey, policy, schema);
  }

  isFieldWritableInPolicy(
    setName: string,
    fieldKey: string,
    policy: ResolvedRecordSetPolicy,
    schema: CompiledEditorSchema | null | undefined
  ): boolean {
    return isFieldWritableInPolicy(this, setName, fieldKey, policy, schema);
  }

  buildStageReadContext(
    root: string,
    stageDoc: EditorDocumentValue,
    stageSessionRecords: RecordStore,
    stageRecordsApi: IndexReadRecordsApi,
    schemaView: IndexSchemaView,
    stageIndex: number,
    baseLane: ActiveProjectionLane = 'stored',
    prepared: unknown = undefined
  ): LensReadContext {
    const { owner } = this;

    const indexReader: EditorIndexReader = ((
      handle: unknown,
      key?: string | number
    ) => {
      const host = getRegisteredLensIndexHost();

      if (!host) {
        throw new Error('Lens index host is not registered.');
      }

      // Evaluate index strictly inside the upstream stage's frame (including stage 0
      // on frozen `{ document, lens }` or `{ authored, lens }` projections) so predicates
      // never observe live owner state or outer-hidden blocks/records.
      const upstreamProjection: ActiveLensProjection = Object.freeze({
        document: stageDoc,
        indexRevision: this.projectionRevision,
        readRecords: stageRecordsApi,
        session: { outerStage: stageIndex, session: this },
        sessionRecords: stageSessionRecords,
      });

      return withActiveScopeFrame(
        owner,
        {
          lensProjection: upstreamProjection,
          readProjection: { lane: baseLane, value: stageDoc },
        },
        () => host.readIndex(owner, handle, key)
      );
    }) as EditorIndexReader;

    return Object.freeze({
      index: indexReader,
      prepared,
      records: stageRecordsApi,
      root,
      schema: schemaView,
    });
  }

  private resolveStagePrepared(
    stage: InternalLensStage,
    stageDoc: EditorDocumentValue,
    stageDocRecords: RecordStore,
    stageSessionRecords: RecordStore,
    baseCtx: LensReadContext
  ): unknown {
    if (!stage.prepare) return undefined;

    let byChildren = this.prepareMemo.get(stage);

    if (!byChildren) {
      byChildren = new WeakMap();
      this.prepareMemo.set(stage, byChildren);
    }

    let entries = byChildren.get(stageDoc.children);

    if (!entries) {
      entries = [];
      byChildren.set(stageDoc.children, entries);
    }

    const rootsShallowEqual = (
      a: EditorDocumentValue['roots'],
      b: EditorDocumentValue['roots']
    ): boolean => {
      if (a === b) return true;
      if (!a || !b) return false;
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);

      if (aKeys.length !== bKeys.length) return false;
      for (const key of aKeys) {
        if (a[key] !== b[key]) return false;
      }

      return true;
    };

    for (const entry of entries) {
      if (
        entry.docRecords === stageDocRecords &&
        entry.sessionRecords === stageSessionRecords &&
        entry.meta === stageDoc.meta &&
        rootsShallowEqual(entry.roots, stageDoc.roots)
      ) {
        return entry.value;
      }
    }

    const value = stage.prepare(
      stageDoc,
      baseCtx as LensReadContext<undefined>
    );

    // Cap per-children entries so edits to named roots or records never grow unboundedly.
    if (entries.length >= 4) {
      entries.shift();
    }
    entries.push(
      Object.freeze({
        docRecords: stageDocRecords,
        meta: stageDoc.meta,
        roots: stageDoc.roots,
        sessionRecords: stageSessionRecords,
        value,
      })
    );

    return value;
  }

  /**
   * Evaluate `stage.blocks.where` with automatic dependency-tracked O(1) per-block memoization.
   */
  private evaluateBlockWhere(
    stage: InternalLensStage,
    where: (block: ReadElement, ctx: LensBlockContext) => boolean,
    block: ReadElement,
    childIndex: number,
    siblings: readonly ReadElement[],
    baseCtx: LensReadContext,
    docRecordsToken: object,
    sessionRecordsToken: object
  ): boolean {
    const pureMap = this.pureBlockMemo.get(stage);

    if (pureMap?.has(block)) {
      return getDefined(pureMap.get(block));
    }

    const recMap = this.recordAwareBlockMemo
      .get(stage)
      ?.get(docRecordsToken)
      ?.get(sessionRecordsToken);

    if (recMap?.has(block)) {
      return getDefined(recMap.get(block));
    }

    let readPosition = false;
    let readPrepared = false;
    let readRecordsOrIndex = false;

    const trackedCtx: LensBlockContext = {
      get childIndex() {
        readPosition = true;
        return childIndex;
      },
      get index() {
        readPosition = true;
        return baseCtx.index;
      },
      get prepared() {
        readPrepared = true;
        return baseCtx.prepared;
      },
      get records() {
        readRecordsOrIndex = true;
        return baseCtx.records;
      },
      get root() {
        readPosition = true;
        return baseCtx.root;
      },
      get schema() {
        return baseCtx.schema;
      },
      get siblings() {
        readPosition = true;
        return siblings;
      },
    };

    const result = Boolean(where(block, trackedCtx));

    if (!readPosition && !readRecordsOrIndex && !readPrepared) {
      let map = this.pureBlockMemo.get(stage);

      if (!map) {
        map = new WeakMap();
        this.pureBlockMemo.set(stage, map);
      }
      map.set(block, result);
    } else if (!readPosition && readRecordsOrIndex && !readPrepared) {
      let byDoc = this.recordAwareBlockMemo.get(stage);

      if (!byDoc) {
        byDoc = new WeakMap();
        this.recordAwareBlockMemo.set(stage, byDoc);
      }
      let bySession = byDoc.get(docRecordsToken);

      if (!bySession) {
        bySession = new WeakMap();
        byDoc.set(docRecordsToken, bySession);
      }
      let map = bySession.get(sessionRecordsToken);

      if (!map) {
        map = new WeakMap();
        bySession.set(sessionRecordsToken, map);
      }
      map.set(block, result);
    }

    return result;
  }

  /**
   * Compute (or return cached) immutable projection snapshot for `(baseDoc, baseSessionRecords, baseLane)`.
   */
  project(
    baseDoc: EditorDocumentValue,
    baseSessionRecords: RecordStore,
    baseLane: ActiveProjectionLane = 'stored',
    options?: Readonly<{ persistCache?: boolean }>
  ): LensProjectionSnapshot {
    const { owner } = this;
    const schema = getCompiledEditorSchema(owner);
    const schemaId = getEditorSchema(owner).identity();
    const store = peekOwnerStore(owner);
    const configRev = store?.admissionRevision ?? 0;
    const authoredRev = store?.editedVersion ?? 0;
    const cached = this.laneCaches.get(baseLane);

    if (
      cached &&
      cached.key.baseDoc === baseDoc &&
      cached.key.baseSessionRecords === baseSessionRecords &&
      cached.key.baseLane === baseLane &&
      cached.key.schemaId === schemaId &&
      cached.key.configRev === configRev &&
      cached.key.authoredRev === authoredRev
    ) {
      return cached.snapshot;
    }

    if (
      this.lastMemoSchemaId !== schemaId ||
      this.lastMemoConfigRev !== configRev
    ) {
      this.pureBlockMemo = new WeakMap();
      this.recordAwareBlockMemo = new WeakMap();
      this.prepareMemo = new WeakMap();
      this.lastMemoSchemaId = schemaId;
      this.lastMemoConfigRev = configRev;
    }

    if (this.materializing) {
      throw new EditorLensError(
        'reentrant-lens',
        'Cannot re-enter a lens projection while it is already materializing.'
      );
    }

    this.materializing = true;
    try {
      const schemaView =
        getRegisteredLensIndexHost()?.createSchemaView(owner) ??
        createFallbackSchemaView(owner);
      const allCanonicalRoots = collectDocRootNames(baseDoc);

      // Compute final effective record policies for all known sets (schema + present stores).
      const allSetNames = new Set<string>();

      if (schema) {
        for (const name of schema.recordSets.keys()) allSetNames.add(name);
      }
      for (const name of Object.keys(getValueRecords(baseDoc))) {
        if (!isInternalRecordSet(name)) allSetNames.add(name);
      }
      for (const name of Object.keys(baseSessionRecords)) {
        if (!isInternalRecordSet(name)) allSetNames.add(name);
      }
      for (const stage of this.internal.stages) {
        if (stage.records) {
          for (const name of stage.records.sets.keys()) allSetNames.add(name);
        }
      }

      const finalPolicies = new Map<string, ResolvedRecordSetPolicy>();

      for (const name of allSetNames) {
        finalPolicies.set(name, resolveRecordSetPolicy(this, name, schema));
      }

      // Stage-by-stage forward evaluation (outer -> inner).
      let curDoc = baseDoc;
      let curDocRecords = getValueRecords(baseDoc);
      let curSessionRecords = baseSessionRecords;
      let curVisibleRoots = new Set<string>(allCanonicalRoots);
      this.activeMaterializingVisibleRoots = curVisibleRoots;
      const stageSnapshots: StageProjectionFrame[] = [];

      const allOwnedRoots = new Set<string>();

      for (const root of allCanonicalRoots) {
        const children = rootChildrenOfDoc(baseDoc, root);

        if (children) {
          collectOwnedRootsInChildren(children, owner, allOwnedRoots);
        }
      }
      const hiddenOwnedRoots = new Set<string>();

      // Track composed root coordinate mappings from canonical -> current stage output.
      const composedRoots = new Map<
        string,
        {
          basePath: Path;
          canonicalChildren: readonly Descendant[];
          hiddenDescendantPaths: Path[];
          hoistAnchorCanonicalIndex: number | undefined;
          hoistAnchorId: string | undefined;
          hoistMode: 'container' | 'section' | undefined;
          hoistWritableSpan:
            | Readonly<{ endCanonical: number; startCanonical: number }>
            | undefined;
          missingSubtree: boolean;
          parentContainerId: string | undefined;
          protectAnchor: boolean;
          protectedAnchorCanonicalIndices: ReadonlySet<number>;
          protectedAnchorIds: ReadonlySet<string>;
          prunedCanonicalIndices: Set<number>;
          viewToCanonical: number[];
        }
      >();

      for (const root of allCanonicalRoots) {
        const children = rootChildrenOfDoc(baseDoc, root) ?? [];

        composedRoots.set(root, {
          basePath: [],
          canonicalChildren: children,
          hiddenDescendantPaths: [],
          hoistAnchorCanonicalIndex: undefined,
          hoistAnchorId: undefined,
          hoistMode: undefined,
          hoistWritableSpan: undefined,
          missingSubtree: false,
          parentContainerId: undefined,
          protectAnchor: false,
          protectedAnchorCanonicalIndices: new Set<number>(),
          protectedAnchorIds: new Set<string>(),
          prunedCanonicalIndices: new Set<number>(),
          viewToCanonical: children.map((_, idx) => idx),
        });
      }

      const fullPassthroughPolicies = new Map<
        string,
        ResolvedRecordSetPolicy
      >();

      for (const name of allSetNames) {
        const compiledSet = schema?.recordSets.get(name);

        fullPassthroughPolicies.set(
          name,
          Object.freeze({
            allowCreate: true,
            allowDelete: true,
            fields: undefined,
            hidesAnyField: false,
            mode: 'write' as const,
            orderFieldVisible: Boolean(compiledSet?.orderField),
            scopeTags: undefined,
            stageRules: Object.freeze([]),
            stageScopeTags: Object.freeze([]),
            stageSensitivities: Object.freeze([]),
          })
        );
      }

      const elementTextMasksMutable = new Map<
        string,
        CompiledElementTextMask[]
      >();
      const maskedElementRefs = new WeakMap<Element, ElementTextMaskStack>();
      const canonicalRefToMaskList = new Map<
        Element,
        CompiledElementTextMask[]
      >();
      const prunedElementRefs = new WeakMap<
        Element,
        PrunedElementMappingStack
      >();
      const canonicalRefToPruneList = new Map<
        Element,
        PrunedElementMapping[]
      >();
      const elementChildTransforms = new WeakMap<
        Element,
        ElementChildTransformStack
      >();
      const canonicalRefToTransformList = new Map<
        Element,
        ElementChildTransformStep[]
      >();
      const projectedToCanonicalEl = new WeakMap<Element, Element>();
      let narrowedAnyTreeContent = false;

      for (
        let stageIdx = 0;
        stageIdx < this.internal.stages.length;
        stageIdx += 1
      ) {
        const stage = getDefined(this.internal.stages[stageIdx]);
        const upstreamRecordsApi = toIndexRecordsApi(
          createRecordReadApiForStores(
            curDocRecords,
            curSessionRecords,
            schema,
            fullPassthroughPolicies
          )
        );
        const stageBlockFrames = new Map<string, StageRootBlockFrame>();

        const prepareBaseCtx = this.buildStageReadContext(
          MAIN_ROOT_KEY,
          curDoc,
          curSessionRecords,
          upstreamRecordsApi,
          schemaView,
          stageIdx,
          baseLane
        );
        const stagePrepared = this.resolveStagePrepared(
          stage,
          curDoc,
          curDocRecords,
          curSessionRecords,
          prepareBaseCtx
        );

        stageSnapshots.push(
          Object.freeze({
            document: curDoc,
            prepared: stagePrepared,
            recordsApi: upstreamRecordsApi,
            rootBlockFrames: stageBlockFrames,
            sessionRecords: curSessionRecords,
          })
        );

        const upstreamMainCtx =
          stagePrepared === undefined
            ? prepareBaseCtx
            : this.buildStageReadContext(
                MAIN_ROOT_KEY,
                curDoc,
                curSessionRecords,
                upstreamRecordsApi,
                schemaView,
                stageIdx,
                baseLane,
                stagePrepared
              );

        // 1. Roots narrowing
        const nextVisibleRoots = new Set<string>();

        for (const root of curVisibleRoots) {
          if (!stage.roots) {
            nextVisibleRoots.add(root);
            continue;
          }
          const rootCtx =
            root === MAIN_ROOT_KEY
              ? upstreamMainCtx
              : this.buildStageReadContext(
                  root,
                  curDoc,
                  curSessionRecords,
                  upstreamRecordsApi,
                  schemaView,
                  stageIdx,
                  baseLane,
                  stagePrepared
                );

          if (stage.roots.allow(root, rootCtx)) {
            nextVisibleRoots.add(root);
          }
        }
        curVisibleRoots = nextVisibleRoots;
        this.activeMaterializingVisibleRoots = curVisibleRoots;

        // 2. Record stores narrowing (document + session)
        const nextDocRecords = projectRecordStoreForStage(
          this,
          stage,
          curDocRecords,
          schema,
          upstreamMainCtx,
          'document'
        );
        const nextSessionRecords = projectRecordStoreForStage(
          this,
          stage,
          curSessionRecords,
          schema,
          upstreamMainCtx,
          'session'
        );

        // 3. Blocks & subtree narrowing per visible root
        const nextRootsMap: Record<string, readonly Descendant[]> = {};
        const docRecordsToken = curDocRecords;
        const sessionRecordsToken = curSessionRecords;

        for (const root of curVisibleRoots) {
          const curChildren = rootChildrenOfDoc(curDoc, root) ?? [];
          const prevComposed = getDefined(composedRoots.get(root));
          const stageCtx =
            root === MAIN_ROOT_KEY
              ? upstreamMainCtx
              : this.buildStageReadContext(
                  root,
                  curDoc,
                  curSessionRecords,
                  upstreamRecordsApi,
                  schemaView,
                  stageIdx,
                  baseLane,
                  stagePrepared
                );

          let workingChildren: readonly Descendant[] = curChildren;
          let workingStageIndices: number[] = curChildren.map((_, idx) => idx);
          let stageBasePath: Path = prevComposed.basePath;
          let stageCanonicalChildren: readonly Descendant[] =
            prevComposed.canonicalChildren;
          let stageViewToCanonical: number[] = prevComposed.viewToCanonical;
          let stageMissingSubtree = prevComposed.missingSubtree;
          let stageParentContainerId = prevComposed.parentContainerId;
          let stageHoistAnchorId = prevComposed.hoistAnchorId;
          let stageHoistAnchorCanonicalIndex =
            prevComposed.hoistAnchorCanonicalIndex;
          let stageHoistMode = prevComposed.hoistMode;
          let stageHoistWritableSpan = prevComposed.hoistWritableSpan;
          let stageProtectAnchor = prevComposed.protectAnchor;
          let stageProtectedAnchorIndices = new Set(
            prevComposed.protectedAnchorCanonicalIndices
          );
          const stageProtectedAnchorIds = new Set(
            prevComposed.protectedAnchorIds
          );
          const stageHiddenDescendantPaths = [
            ...prevComposed.hiddenDescendantPaths,
          ];
          const stagePrunedCanonicalIndices = new Set(
            prevComposed.prunedCanonicalIndices
          );

          if (!stageMissingSubtree && stage.blocks?.hoist !== undefined) {
            const { hoist } = stage.blocks;
            const found = findElementPathById(curChildren, hoist.id);

            stageHoistAnchorId = hoist.id;
            if (!found) {
              stageMissingSubtree = true;
              workingChildren = [];
              stageCanonicalChildren = [];
              stageViewToCanonical = [];
              stageHoistAnchorCanonicalIndex = undefined;
              stageHoistWritableSpan = undefined;
              stageProtectAnchor = false;
            } else {
              const topViewIdx = getDefined(found.path[0]);
              const topCanonicalIdx = getDefined(
                prevComposed.viewToCanonical[topViewIdx]
              );
              const canonicalAnchorPath: Path = [
                ...prevComposed.basePath,
                topCanonicalIdx,
                ...found.path.slice(1),
              ];

              let resolvedSection = false;
              let resolvedContainer = false;

              if (
                hoist.mode === 'section' ||
                (hoist.mode === 'auto' && hoist.range !== undefined)
              ) {
                const isTopLevelInStage = found.path.length === 1;
                const parentElement = isTopLevelInStage
                  ? null
                  : readElementAtPath(curChildren, found.path.slice(0, -1));
                const siblings = (
                  isTopLevelInStage
                    ? curChildren
                    : (parentElement?.children ?? [])
                ) as readonly ReadElement[];
                const anchorSiblingIdx = getDefined(found.path.at(-1));
                const hoistCtx = Object.freeze({
                  ...stageCtx,
                  parentPath: Object.freeze(found.path.slice(0, -1)),
                });
                const rangeResult = hoist.range
                  ? hoist.range(siblings, anchorSiblingIdx, hoistCtx)
                  : null;

                if (rangeResult !== null) {
                  const { endIndex, startIndex } = rangeResult;

                  if (
                    !Number.isInteger(startIndex) ||
                    !Number.isInteger(endIndex) ||
                    startIndex < 0 ||
                    endIndex >= siblings.length ||
                    startIndex > anchorSiblingIdx ||
                    endIndex < anchorSiblingIdx
                  ) {
                    throw new RangeError(
                      `Lens blocks.hoist.range returned invalid range [${String(startIndex)}..${String(endIndex)}] for anchor index ${anchorSiblingIdx} in ${siblings.length} siblings.`
                    );
                  }

                  if (isTopLevelInStage) {
                    const nextIndices: number[] = [];

                    for (let idx = startIndex; idx <= endIndex; idx += 1) {
                      nextIndices.push(
                        getDefined(prevComposed.viewToCanonical[idx])
                      );
                    }
                    stageViewToCanonical = nextIndices;
                    workingChildren = siblings.slice(startIndex, endIndex + 1);
                    workingStageIndices = workingStageIndices.slice(
                      startIndex,
                      endIndex + 1
                    );
                    stageHoistAnchorCanonicalIndex = getDefined(
                      prevComposed.viewToCanonical[anchorSiblingIdx]
                    );
                    const nextStart = getDefined(nextIndices[0]);
                    const nextEnd = getDefined(nextIndices.at(-1));
                    const prevSpan = prevComposed.hoistWritableSpan;

                    stageHoistWritableSpan = Object.freeze({
                      endCanonical: prevSpan
                        ? Math.min(prevSpan.endCanonical, nextEnd)
                        : nextEnd,
                      startCanonical: prevSpan
                        ? Math.max(prevSpan.startCanonical, nextStart)
                        : nextStart,
                    });
                    if (hoist.protectAnchor) {
                      stageProtectedAnchorIndices.add(
                        stageHoistAnchorCanonicalIndex
                      );
                      stageProtectedAnchorIds.add(hoist.id);
                    }
                  } else {
                    const parentId =
                      parentElement &&
                      typeof (parentElement as Readonly<{ id?: unknown }>)
                        .id === 'string' &&
                      (parentElement as Readonly<{ id: string }>).id.length > 0
                        ? (parentElement as Readonly<{ id: string }>).id
                        : undefined;
                    const nextIndices: number[] = [];

                    for (let idx = startIndex; idx <= endIndex; idx += 1) {
                      nextIndices.push(idx);
                    }
                    stageBasePath = canonicalAnchorPath.slice(0, -1);
                    stageParentContainerId = parentId;
                    stageCanonicalChildren = parentElement?.children ?? [];
                    stageViewToCanonical = nextIndices;
                    workingChildren = siblings.slice(startIndex, endIndex + 1);
                    workingStageIndices = [...nextIndices];
                    stageHoistAnchorCanonicalIndex = anchorSiblingIdx;
                    stageHoistWritableSpan = Object.freeze({
                      endCanonical: endIndex,
                      startCanonical: startIndex,
                    });
                    stageProtectedAnchorIndices = hoist.protectAnchor
                      ? new Set([anchorSiblingIdx])
                      : new Set();
                    if (hoist.protectAnchor) {
                      stageProtectedAnchorIds.add(hoist.id);
                    }
                  }

                  stageHoistMode = 'section';
                  stageProtectAnchor =
                    hoist.protectAnchor || stageProtectedAnchorIndices.size > 0;
                  resolvedSection = true;
                }
              }

              if (
                !resolvedSection &&
                (hoist.mode === 'container' || hoist.mode === 'auto') &&
                isContainerBlockElement(found.element, this.owner)
              ) {
                stageBasePath = canonicalAnchorPath;
                stageParentContainerId = hoist.id;
                stageCanonicalChildren = found.element.children;
                workingChildren = found.element.children;
                stageViewToCanonical = found.element.children.map((_, i) => i);
                workingStageIndices = [...stageViewToCanonical];
                stageHoistMode = 'container';
                stageHoistAnchorCanonicalIndex = undefined;
                stageHoistWritableSpan = undefined;
                stageProtectAnchor = false;
                stageProtectedAnchorIndices = new Set();
                resolvedContainer = true;
              }

              if (!resolvedSection && !resolvedContainer) {
                stageMissingSubtree = true;
                workingChildren = [];
                stageCanonicalChildren = [];
                stageViewToCanonical = [];
                stageHoistAnchorCanonicalIndex = undefined;
                stageHoistWritableSpan = undefined;
                stageProtectAnchor = false;
              }
            }
          }

          // Snapshot this stage's own upstream sibling list, basePath & index mapping so
          // `blocks.writable` and `blocks.canRemove` resolve each stage's enclosing block cleanly.
          const canonicalToStageIndex = new Map<number, number>();

          for (let idx = 0; idx < stageViewToCanonical.length; idx += 1) {
            canonicalToStageIndex.set(
              getDefined(stageViewToCanonical[idx]),
              idx
            );
          }
          stageBlockFrames.set(
            root,
            Object.freeze({
              basePath: Object.freeze([...stageBasePath]),
              canonicalToStageIndex,
              children: Object.freeze([...workingChildren]),
            })
          );

          if (!stageMissingSubtree && stage.blocks?.select) {
            const elements = workingChildren as readonly ReadElement[];
            const selected = stage.blocks.select(elements, stageCtx);
            const nextIndices: number[] = [];
            let last = -1;

            for (const rawIdx of selected) {
              if (
                !Number.isInteger(rawIdx) ||
                rawIdx < 0 ||
                rawIdx >= workingChildren.length
              ) {
                throw new RangeError(
                  `Lens blocks.select returned out-of-bounds index ${String(rawIdx)}.`
                );
              }
              if (rawIdx <= last) {
                throw new RangeError(
                  `Lens blocks.select must return strictly increasing indices (got ${rawIdx} after ${last}).`
                );
              }
              last = rawIdx;
              nextIndices.push(getDefined(stageViewToCanonical[rawIdx]));
            }
            stageViewToCanonical = nextIndices;
            workingChildren = selected.map((idx) =>
              getDefined(workingChildren[idx])
            );
            workingStageIndices = selected.map((idx) =>
              getDefined(workingStageIndices[idx])
            );
          } else if (!stageMissingSubtree && stage.blocks?.where) {
            const elements = workingChildren as readonly ReadElement[];
            const nextIndices: number[] = [];
            const nextStageIndices: number[] = [];
            const nextBlocks: Descendant[] = [];

            for (let i = 0; i < elements.length; i += 1) {
              const block = getDefined(elements[i]);

              if (
                this.evaluateBlockWhere(
                  stage,
                  stage.blocks.where,
                  block,
                  i,
                  elements,
                  stageCtx,
                  docRecordsToken,
                  sessionRecordsToken
                )
              ) {
                nextIndices.push(getDefined(stageViewToCanonical[i]));
                nextStageIndices.push(getDefined(workingStageIndices[i]));
                nextBlocks.push(block);
              }
            }
            stageViewToCanonical = nextIndices;
            workingStageIndices = nextStageIndices;
            workingChildren = nextBlocks;
          }

          const hasHiddenOwnedRoots =
            allOwnedRoots.size > 0 &&
            [...allOwnedRoots].some(
              (ownedRoot) => !curVisibleRoots.has(ownedRoot)
            );

          if (
            !stageMissingSubtree &&
            (stage.elements?.where || hasHiddenOwnedRoots)
          ) {
            const where = stage.elements?.where ?? (() => true);
            const nextIndices: number[] = [];
            const nextStageIndices: number[] = [];
            const nextBlocks: Descendant[] = [];
            const ownerSchema = getEditorSchema(owner);
            const ownsHiddenRoot = hasHiddenOwnedRoots
              ? (el: Element): boolean =>
                  ownerSchema
                    .getElementOwnedRoots(el)
                    .some(
                      (owned) =>
                        Boolean(owned.root) && !curVisibleRoots.has(owned.root)
                    )
              : undefined;
            const mapUpstreamChildToCanonical = (
              parentEl: Element,
              childIndex: number
            ): number => {
              const prevSteps = canonicalRefToTransformList.get(parentEl);

              if (!prevSteps || prevSteps.length === 0) return childIndex;

              let idx = childIndex;

              for (let s = prevSteps.length - 1; s >= 0; s -= 1) {
                const step = prevSteps[s];

                if (!step) continue;
                if (step.kind === 'prune') {
                  const prevIdx = mapViewChildThroughPrunedMapping(
                    step.mapping,
                    idx
                  );

                  if (prevIdx === null) return idx;
                  idx = prevIdx;
                } else {
                  const projChild = step.mask.projectedChildren[idx];
                  let matchedIdx = -1;

                  if (projChild && ElementApi.isElement(projChild)) {
                    const nextId = (projChild as Readonly<{ id?: unknown }>).id;

                    if (typeof nextId === 'string' && nextId.length > 0) {
                      matchedIdx = step.mask.canonicalChildren.findIndex(
                        (c) =>
                          ElementApi.isElement(c) &&
                          (c as Readonly<{ id?: unknown }>).id === nextId
                      );
                    }
                    if (matchedIdx === -1) {
                      const vOff = childPointToStreamOffset(
                        step.mask.projectedChildren,
                        idx,
                        0
                      );

                      if (vOff !== null) {
                        const cOff = mapViewOffsetToCanonical(
                          [step.mask],
                          vOff,
                          'right'
                        );
                        const cInlineIdx = streamOffsetToInlineChildIndex(
                          step.mask.canonicalChildren,
                          cOff
                        );

                        if (cInlineIdx !== null) matchedIdx = cInlineIdx;
                      }
                    }
                  }
                  if (matchedIdx !== -1) idx = matchedIdx;
                }
              }

              return idx;
            };

            for (let i = 0; i < workingChildren.length; i += 1) {
              const node = getDefined(workingChildren[i]);
              const cIdx = getDefined(stageViewToCanonical[i]);
              const sIdx = getDefined(workingStageIndices[i]);

              if (!ElementApi.isElement(node)) {
                nextIndices.push(cIdx);
                nextStageIndices.push(sIdx);
                nextBlocks.push(node);
                continue;
              }

              const outcome = projectTopLevelBlockWithElementsWhere(
                node,
                sIdx,
                [...stageBasePath, cIdx],
                where,
                stageCtx,
                stageHiddenDescendantPaths,
                (upstreamEl, projectedEl, mapping) => {
                  narrowedAnyTreeContent = true;
                  const rootCanonicalEl =
                    projectedToCanonicalEl.get(upstreamEl) ?? upstreamEl;

                  projectedToCanonicalEl.set(projectedEl, rootCanonicalEl);
                  const prevList = canonicalRefToPruneList.get(upstreamEl);
                  const nextList = prevList
                    ? [...prevList, mapping]
                    : [mapping];

                  canonicalRefToPruneList.set(projectedEl, nextList);
                  const frozenStack = Object.freeze([...nextList]);

                  prunedElementRefs.set(rootCanonicalEl, frozenStack);
                  prunedElementRefs.set(upstreamEl, frozenStack);
                  prunedElementRefs.set(projectedEl, frozenStack);

                  const prevMaskList = canonicalRefToMaskList.get(upstreamEl);

                  if (prevMaskList) {
                    canonicalRefToMaskList.set(projectedEl, prevMaskList);
                    maskedElementRefs.set(
                      projectedEl,
                      Object.freeze([...prevMaskList])
                    );
                  }

                  const prevTransformList =
                    canonicalRefToTransformList.get(upstreamEl);
                  const nextTransformList: ElementChildTransformStep[] =
                    prevTransformList
                      ? [
                          ...prevTransformList,
                          Object.freeze({ kind: 'prune', mapping }),
                        ]
                      : [Object.freeze({ kind: 'prune', mapping })];

                  canonicalRefToTransformList.set(
                    projectedEl,
                    nextTransformList
                  );
                  const frozenTransformStack = Object.freeze([
                    ...nextTransformList,
                  ]);

                  elementChildTransforms.set(
                    rootCanonicalEl,
                    frozenTransformStack
                  );
                  elementChildTransforms.set(upstreamEl, frozenTransformStack);
                  elementChildTransforms.set(projectedEl, frozenTransformStack);
                },
                ownsHiddenRoot,
                mapUpstreamChildToCanonical
              );

              if (outcome.hidden) {
                narrowedAnyTreeContent = true;
                continue;
              }

              if (outcome.pruned) {
                stagePrunedCanonicalIndices.add(cIdx);
              }
              nextIndices.push(cIdx);
              nextStageIndices.push(sIdx);
              nextBlocks.push(outcome.element);
            }

            stageViewToCanonical = nextIndices;
            workingStageIndices = nextStageIndices;
            workingChildren = nextBlocks;
          }

          if (stageViewToCanonical.length < stageCanonicalChildren.length) {
            narrowedAnyTreeContent = true;
          }

          if (!stageMissingSubtree && stage.text?.mask) {
            const propagateClonedElement = (
              upstreamEl: Element,
              clonedEl: Element
            ) => {
              const rootCanonicalEl =
                projectedToCanonicalEl.get(upstreamEl) ?? upstreamEl;

              projectedToCanonicalEl.set(clonedEl, rootCanonicalEl);
              const prevPruneList = canonicalRefToPruneList.get(upstreamEl);

              if (prevPruneList) {
                canonicalRefToPruneList.set(clonedEl, prevPruneList);
                prunedElementRefs.set(
                  clonedEl,
                  Object.freeze([...prevPruneList])
                );
              }
              const prevMaskList = canonicalRefToMaskList.get(upstreamEl);

              if (prevMaskList) {
                canonicalRefToMaskList.set(clonedEl, prevMaskList);
                maskedElementRefs.set(
                  clonedEl,
                  Object.freeze([...prevMaskList])
                );
              }
              const prevTransformList =
                canonicalRefToTransformList.get(upstreamEl);

              if (prevTransformList) {
                canonicalRefToTransformList.set(clonedEl, prevTransformList);
                elementChildTransforms.set(
                  clonedEl,
                  Object.freeze([...prevTransformList])
                );
              }
            };

            workingChildren = projectChildrenWithTextMask(
              workingChildren,
              stage.text.mask,
              stageCtx,
              owner,
              baseLane,
              (upstreamEl, maskedEl, compiledMask) => {
                narrowedAnyTreeContent = true;
                const rootCanonicalEl =
                  projectedToCanonicalEl.get(upstreamEl) ?? upstreamEl;

                projectedToCanonicalEl.set(maskedEl, rootCanonicalEl);
                const prevPruneList = canonicalRefToPruneList.get(upstreamEl);

                if (prevPruneList) {
                  canonicalRefToPruneList.set(maskedEl, prevPruneList);
                  const frozenPrune = Object.freeze([...prevPruneList]);

                  prunedElementRefs.set(maskedEl, frozenPrune);
                }

                const prevList = canonicalRefToMaskList.get(upstreamEl);
                const nextList = prevList
                  ? [...prevList, compiledMask]
                  : [compiledMask];

                canonicalRefToMaskList.set(maskedEl, nextList);
                const frozenStack = Object.freeze([...nextList]);

                maskedElementRefs.set(rootCanonicalEl, frozenStack);
                maskedElementRefs.set(upstreamEl, frozenStack);
                maskedElementRefs.set(maskedEl, frozenStack);

                const prevTransformList =
                  canonicalRefToTransformList.get(upstreamEl);
                const nextTransformList: ElementChildTransformStep[] =
                  prevTransformList
                    ? [
                        ...prevTransformList,
                        Object.freeze({ kind: 'mask', mask: compiledMask }),
                      ]
                    : [Object.freeze({ kind: 'mask', mask: compiledMask })];

                canonicalRefToTransformList.set(maskedEl, nextTransformList);
                const frozenTransformStack = Object.freeze([
                  ...nextTransformList,
                ]);

                elementChildTransforms.set(
                  rootCanonicalEl,
                  frozenTransformStack
                );
                elementChildTransforms.set(upstreamEl, frozenTransformStack);
                elementChildTransforms.set(maskedEl, frozenTransformStack);
                if (compiledMask.elementId) {
                  let byId = elementTextMasksMutable.get(
                    compiledMask.elementId
                  );

                  if (!byId) {
                    byId = [];
                    elementTextMasksMutable.set(compiledMask.elementId, byId);
                  }
                  byId.push(compiledMask);
                }
              },
              propagateClonedElement
            );
          }

          // Always allocate a fresh outer array shell reusing exact frozen Element items
          // so each lens view gets its own SnapshotIndex keyed by array identity while
          // sharing canonical base-lane NodeKeys.
          const freshChildren = Object.freeze([...workingChildren]);

          composedRoots.set(root, {
            basePath: stageBasePath,
            canonicalChildren: stageCanonicalChildren,
            hiddenDescendantPaths: stageHiddenDescendantPaths,
            hoistAnchorCanonicalIndex: stageHoistAnchorCanonicalIndex,
            hoistAnchorId: stageHoistAnchorId,
            hoistMode: stageHoistMode,
            hoistWritableSpan: stageHoistWritableSpan,
            missingSubtree: stageMissingSubtree,
            parentContainerId: stageParentContainerId,
            protectAnchor: stageProtectAnchor,
            protectedAnchorCanonicalIndices: stageProtectedAnchorIndices,
            protectedAnchorIds: stageProtectedAnchorIds,
            prunedCanonicalIndices: stagePrunedCanonicalIndices,
            viewToCanonical: stageViewToCanonical,
          });
          nextRootsMap[root] = freshChildren;
        }

        // Assemble stage output EditorDocumentValue
        const mainChildren = curVisibleRoots.has(MAIN_ROOT_KEY)
          ? (nextRootsMap[MAIN_ROOT_KEY] ?? Object.freeze([]))
          : Object.freeze([]);
        const namedRoots: Record<string, readonly Descendant[]> = {};
        let hasNamedRoots = false;

        for (const root of curVisibleRoots) {
          if (root === MAIN_ROOT_KEY) continue;
          namedRoots[root] = nextRootsMap[root] ?? Object.freeze([]);
          hasNamedRoots = true;
        }

        const rawDoc: Record<string, unknown> = {
          children: mainChildren,
        };

        if (stage.stateFields !== 'deny' && curDoc.meta !== undefined) {
          rawDoc.meta = curDoc.meta;
        }
        if (hasNamedRoots) {
          rawDoc.roots = Object.freeze(namedRoots);
        }

        showValueRecords(rawDoc, nextDocRecords, (s) => recordStoreToJson(s));
        curDoc = Object.freeze(rawDoc) as EditorDocumentValue;
        curDocRecords = nextDocRecords;
        curSessionRecords = nextSessionRecords;

        // Prune content roots owned exclusively by hidden blocks before the next stage sees `curDoc`.
        if (allOwnedRoots.size > 0) {
          const reachableRoots = new Set<string>();
          const queue: string[] = [];

          for (const root of curVisibleRoots) {
            if (!allOwnedRoots.has(root)) {
              reachableRoots.add(root);
              queue.push(root);
            }
          }
          while (queue.length > 0) {
            const current = getDefined(queue.shift());
            const children = rootChildrenOfDoc(curDoc, current);

            if (!children) continue;
            const ownedHere = new Set<string>();

            collectOwnedRootsInChildren(children, owner, ownedHere);
            for (const ownedRoot of ownedHere) {
              if (
                curVisibleRoots.has(ownedRoot) &&
                !reachableRoots.has(ownedRoot)
              ) {
                reachableRoots.add(ownedRoot);
                queue.push(ownedRoot);
              }
            }
          }

          let prunedAny = false;

          for (const ownedRoot of allOwnedRoots) {
            if (!reachableRoots.has(ownedRoot)) {
              hiddenOwnedRoots.add(ownedRoot);
              if (curVisibleRoots.delete(ownedRoot)) {
                prunedAny = true;
              }
            }
          }

          if (prunedAny) {
            const prunedNamedRoots: Record<string, readonly Descendant[]> = {};
            let hasPrunedNamed = false;

            for (const root of curVisibleRoots) {
              if (root === MAIN_ROOT_KEY) continue;
              prunedNamedRoots[root] =
                readNamedRootChildren(curDoc.roots, root) ?? Object.freeze([]);
              hasPrunedNamed = true;
            }
            const prunedRaw: Record<string, unknown> = {
              children: curVisibleRoots.has(MAIN_ROOT_KEY)
                ? curDoc.children
                : Object.freeze([]),
            };

            if (curDoc.meta !== undefined) prunedRaw.meta = curDoc.meta;
            if (hasPrunedNamed) {
              prunedRaw.roots = Object.freeze(prunedNamedRoots);
            }
            showValueRecords(prunedRaw, curDocRecords, (s) =>
              recordStoreToJson(s)
            );
            curDoc = Object.freeze(prunedRaw) as EditorDocumentValue;
            this.activeMaterializingVisibleRoots = curVisibleRoots;
          }
        }
      }

      if (curVisibleRoots.size < allCanonicalRoots.length) {
        narrowedAnyTreeContent = true;
      }

      const elementTextMasks = new Map<string, ElementTextMaskStack>();

      for (const [elId, list] of elementTextMasksMutable) {
        elementTextMasks.set(elId, Object.freeze([...list]));
      }

      // Seed base-lane NodeKeys on every reused canonical element so lazy editors
      // never diverge between stored and lens NodeKeys (Panel R1 Fable C2, Neon #7).
      const keyLane: ProjectionLane = baseLane;
      const rootMappings = new Map<string, LensRootMapping>();
      const projectedRootsForRegistry: Record<string, readonly Descendant[]> =
        {};

      for (const root of curVisibleRoots) {
        const composed = getDefined(composedRoots.get(root));
        const projectedChildren =
          root === MAIN_ROOT_KEY
            ? curDoc.children
            : (readNamedRootChildren(curDoc.roots, root) ?? Object.freeze([]));

        // Ensure canonical base-lane keys exist on visible elements before SnapshotIndex builds.
        for (const node of projectedChildren) {
          getOrCreateNodeKey(node, owner, keyLane);
        }

        const canonicalToView = new Map<number, number>();
        const visibleSet = new Set<number>();

        for (let v = 0; v < composed.viewToCanonical.length; v += 1) {
          const c = getDefined(composed.viewToCanonical[v]);

          canonicalToView.set(c, v);
          visibleSet.add(c);
        }

        const hiddenIndices: number[] = [];

        for (let c = 0; c < composed.canonicalChildren.length; c += 1) {
          if (!visibleSet.has(c)) hiddenIndices.push(c);
        }

        rootMappings.set(
          root,
          Object.freeze({
            basePath: Object.freeze([...composed.basePath]),
            canonicalChildren: composed.canonicalChildren,
            canonicalToView,
            hiddenDescendantPaths: Object.freeze([
              ...composed.hiddenDescendantPaths,
            ]),
            hiddenIndices: Object.freeze(hiddenIndices),
            hoistAnchorCanonicalIndex: composed.hoistAnchorCanonicalIndex,
            hoistAnchorId: composed.hoistAnchorId,
            hoistMode: composed.hoistMode,
            hoistWritableSpan: composed.hoistWritableSpan,
            missingSubtree: composed.missingSubtree,
            parentContainerId: composed.parentContainerId,
            projectedChildren,
            protectAnchor: composed.protectAnchor,
            protectedAnchorCanonicalIndices:
              composed.protectedAnchorCanonicalIndices,
            protectedAnchorIds: composed.protectedAnchorIds,
            prunedCanonicalIndices: new Set(composed.prunedCanonicalIndices),
            viewToCanonical: Object.freeze([...composed.viewToCanonical]),
          })
        );
        projectedRootsForRegistry[root] = projectedChildren;
      }

      const hasFilteringStage = this.internal.stages.some(
        (stage) =>
          stage.blocks !== undefined ||
          stage.elements !== undefined ||
          stage.roots !== undefined ||
          stage.text !== undefined
      );

      const suppressedAuthoredChangeIds = new Set<string>();
      let visibleAuthoredChangeIds: ReadonlySet<string> | undefined;

      if (narrowedAnyTreeContent || hasFilteringStage) {
        const visibleIds = new Set<string>();
        const prunedAuthored = pruneUnreachableAuthoredRecords(
          this,
          baseDoc,
          curDoc,
          curDocRecords,
          curVisibleRoots,
          rootMappings,
          suppressedAuthoredChangeIds,
          visibleIds
        );

        visibleAuthoredChangeIds = visibleIds;
        if (prunedAuthored !== curDocRecords) {
          curDocRecords = prunedAuthored;
          const nextRaw: Record<string, unknown> = {
            children: curDoc.children,
          };

          if (curDoc.meta !== undefined) nextRaw.meta = curDoc.meta;
          if (curDoc.roots !== undefined) nextRaw.roots = curDoc.roots;
          showValueRecords(nextRaw, curDocRecords, (s) => recordStoreToJson(s));
          curDoc = Object.freeze(nextRaw) as EditorDocumentValue;
        }
      }

      if (!curVisibleRoots.has(MAIN_ROOT_KEY)) {
        projectedRootsForRegistry[MAIN_ROOT_KEY] = Object.freeze([]);
      }

      const frozenRegistryRoots = Object.freeze(projectedRootsForRegistry);

      registerDocumentValueRoots(curDoc, frozenRegistryRoots);
      registerValueIdLookup(curDoc, (id) => {
        for (const root of curVisibleRoots) {
          const children = projectedRootsForRegistry[root];

          if (!children) continue;
          const found = findElementPathById(children, id);

          if (found) return { path: found.path, root };
        }

        return null;
      });

      // Early cutoff: bump each lane's revision independently when live projected document or session records change.
      // Never mutate committed cache or lane revisions during an uncommitted draft transaction or historical commit projection.
      const inDraftTx = isInTransaction(this.owner);
      const persistCache = !inDraftTx && (options?.persistCache ?? true);
      const prev = cached?.snapshot;
      const changed =
        !prev ||
        !areProjectedDocsEqual(prev.document, curDoc) ||
        !areRecordStoresEqual(prev.sessionRecords, curSessionRecords);
      const currentLaneRev =
        baseLane === 'stored'
          ? this.projectionRevision
          : (this.laneProjectionRevisions.get(baseLane) ?? 1);

      let nextLaneRev = currentLaneRev;

      if (persistCache && prev && changed) {
        nextLaneRev = currentLaneRev + 1;
        if (baseLane === 'stored') {
          this.projectionRevision = nextLaneRev;
        } else {
          this.laneProjectionRevisions.set(baseLane, nextLaneRev);
        }
      }

      const indexRevision =
        !persistCache && prev && changed ? currentLaneRev + 1 : nextLaneRev;

      const recordsApi = createRecordReadApiForStores(
        curDocRecords,
        curSessionRecords,
        schema,
        finalPolicies,
        getValueRecords(baseDoc),
        baseSessionRecords,
        (setName, fieldKey, policy) =>
          this.isFieldVisibleInPolicy(setName, fieldKey, policy, schema)
      );

      const snapshot: LensProjectionSnapshot = Object.freeze({
        baseDoc,
        baseLane,
        baseSessionRecords,
        document:
          prev && !changed && prev.baseLane === baseLane
            ? prev.document
            : curDoc,
        elementChildTransforms,
        elementTextMasks,
        hiddenOwnedRoots,
        indexRevision,
        maskedElementRefs,
        prunedElementRefs,
        recordPolicies: finalPolicies,
        recordsApi,
        rootMappings,
        sessionRecords:
          prev && !changed && prev.baseLane === baseLane
            ? prev.sessionRecords
            : curSessionRecords,
        stageSnapshots: Object.freeze(stageSnapshots),
        suppressedAuthoredChangeIds,
        visibleAuthoredChangeIds,
        visibleRoots: curVisibleRoots,
      });

      if (persistCache) {
        this.laneCaches.set(
          baseLane,
          Object.freeze({
            key: Object.freeze({
              authoredRev,
              baseDoc,
              baseLane,
              baseSessionRecords,
              configRev,
              schemaId,
            }),
            snapshot,
          })
        );
      }

      return snapshot;
    } finally {
      this.activeMaterializingVisibleRoots = undefined;
      this.materializing = false;
    }
  }

  /** Build the `ActiveLensProjection` object installed on `ActiveScopeFrame`. */
  toActiveProjection(
    snap: LensProjectionSnapshot,
    dirtyTarget?: LensDirtyTarget
  ): ActiveLensProjection {
    return Object.freeze({
      document: snap.document,
      indexRevision: snap.indexRevision,
      readRecords: toIndexRecordsApi(snap.recordsApi),
      session: this,
      sessionRecords: snap.sessionRecords,
      snapshot: snap,
      subscribeDirty:
        snap.baseLane === 'document'
          ? undefined
          : (listener: () => void) =>
              this.subscribeDirty(
                listener,
                dirtyTarget ?? { baseLane: snap.baseLane }
              ),
    });
  }

  toDraftProjection(
    snap: LensProjectionSnapshot,
    dryRun = getActiveLensDraftScope(this.owner)?.dryRun === true
  ): ActiveLensProjection {
    if (dryRun) {
      return Object.freeze({
        document: snap.document,
        indexRevision: this.draftIndexRevision + 1,
        readRecords: toIndexRecordsApi(snap.recordsApi),
        session: this.draftSessionKey,
        sessionRecords: snap.sessionRecords,
        snapshot: snap,
      });
    }

    if (
      snap.document !== this.lastDraftDoc ||
      snap.sessionRecords !== this.lastDraftSession
    ) {
      this.draftIndexRevision += 1;
      this.lastDraftDoc = snap.document;
      this.lastDraftSession = snap.sessionRecords;
    }
    return Object.freeze({
      document: snap.document,
      indexRevision: this.draftIndexRevision,
      readRecords: toIndexRecordsApi(snap.recordsApi),
      session: this.draftSessionKey,
      sessionRecords: snap.sessionRecords,
      snapshot: snap,
    });
  }

  requireDraftScope(): ActiveLensDraftScope {
    const scope = getActiveLensDraftScope(this.owner);
    if (!scope) {
      throw new EditorLensError(
        'non-interference',
        'Missing active lens draft scope.'
      );
    }
    return scope;
  }

  liftProjectedChange(
    rawChange: DocumentChange,
    snap: LensProjectionSnapshot,
    draftScope: ActiveLensDraftScope
  ): DocumentChange {
    return liftProjectedDocumentChange(
      this.owner,
      this,
      snap.baseDoc,
      snap.baseSessionRecords,
      rawChange,
      draftScope
    );
  }

  collectOwnedRoots(children: readonly Descendant[], out: Set<string>): void {
    collectOwnedRootsInChildren(children, this.owner, out);
  }

  hasInsertPrepare(): boolean {
    return this.internal.stages.some(
      (s) =>
        s.blocks?.prepareInsert !== undefined ||
        s.blocks?.canInsert !== undefined
    );
  }

  /** Project `baseDoc` (or live owner document when omitted) with live session records. */
  projectOver(
    baseDoc: EditorDocumentValue | null,
    baseLane: ActiveProjectionLane = 'stored'
  ): LensProjectionSnapshot {
    if (!baseDoc) return this.projectCurrent(baseLane);

    return this.project(baseDoc, getEditorSessionRecords(this.owner), baseLane);
  }

  /** Get the current live (or active-draft) projection snapshot. */
  projectCurrent(
    baseLane: ActiveProjectionLane = 'stored'
  ): LensProjectionSnapshot {
    const baseDoc = withActiveScopeFrame(
      this.owner,
      { lensProjection: undefined, readProjection: undefined },
      () => getEditorDocumentValue(this.owner)
    );
    const baseSession = getEditorSessionRecords(this.owner);

    return this.project(baseDoc, baseSession, baseLane);
  }

  mapCanonicalPathToView(
    canonicalPath: Path,
    root: string,
    snap: LensProjectionSnapshot
  ): Path | null {
    return mapCanonicalPathToView(this, canonicalPath, root, snap);
  }

  mapCanonicalPointToView(
    point: Point,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Point | null {
    return mapCanonicalPointToView(this, point, defaultRoot, snap);
  }

  mapSelectionToView(
    selection: Selection,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Selection {
    return mapSelectionToView(this, selection, defaultRoot, snap);
  }

  mapCanonicalRangeConfinedToView(
    canonicalRange: Range,
    defaultRoot: string,
    snap: LensProjectionSnapshot,
    options?: Readonly<{ allowTopLevelGaps?: boolean }>
  ): Range | null {
    return mapCanonicalRangeConfinedToView(
      this,
      canonicalRange,
      defaultRoot,
      snap,
      options
    );
  }

  liftViewPath(
    viewPath: Path,
    mode: 'existing' | 'insert',
    root: string,
    snap: LensProjectionSnapshot
  ): Path {
    return liftViewPath(this, viewPath, mode, root, snap);
  }

  liftViewPoint(
    point: Point,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Point {
    return liftViewPoint(this, point, defaultRoot, snap);
  }

  liftViewRange(
    range: Range,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): LiftedViewRange {
    return liftViewRange(this, range, defaultRoot, snap);
  }

  liftSelectionTarget(
    target: EditorSelectionTarget,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): EditorSelection | null {
    return liftSelectionTarget(this, target, defaultRoot, snap);
  }

  resolveVisibleNodePath(
    target: NodeTarget,
    root: string,
    snap: LensProjectionSnapshot
  ): Path {
    return resolveVisibleNodePath(this, target, root, snap);
  }

  clampCanonicalPointToVisible(
    canonicalPoint: Point,
    defaultRoot: string,
    snap: LensProjectionSnapshot
  ): Point | null {
    return clampCanonicalPointToVisible(
      this,
      canonicalPoint,
      defaultRoot,
      snap
    );
  }

  liftLocationForAnchor(
    value: Path | Point | Range,
    root: string,
    snap: LensProjectionSnapshot
  ): Path | Point | Range | null {
    return liftLocationForAnchor(this, value, root, snap);
  }

  projectLocationForAnchor(
    value: Path | Point | Range,
    root: string,
    snap: LensProjectionSnapshot
  ): Path | Point | Range | null {
    return projectLocationForAnchor(this, value, root, snap);
  }

  assertBlocksWritable(
    canonicalIndices: readonly number[],
    root: string,
    snap: LensProjectionSnapshot
  ): void {
    assertBlocksWritable(this, canonicalIndices, root, snap);
  }

  assertEnclosingContainersWritable(
    root: string,
    snap: LensProjectionSnapshot
  ): void {
    assertEnclosingContainersWritable(this, root, snap);
  }

  assertBlocksRemovable(
    canonicalIndices: readonly number[],
    root: string,
    snap: LensProjectionSnapshot
  ): void {
    assertBlocksRemovable(this, canonicalIndices, root, snap);
  }

  prepareInsertedBlocks<T extends Descendant>(
    nodes: readonly T[],
    root: string,
    snap: LensProjectionSnapshot
  ): T[] {
    return prepareInsertedBlocks(this, nodes, root, snap);
  }

  runStageRecordAdmit(
    setName: string,
    id: string,
    kind: 'create' | 'drop' | 'patch',
    before: Readonly<Record<string, EditorJsonValue>> | undefined,
    next: Readonly<Record<string, EditorJsonValue>> | undefined,
    changedFields: readonly string[],
    policy: ResolvedRecordSetPolicy,
    snap: LensProjectionSnapshot
  ): void {
    runStageRecordAdmit(
      this,
      setName,
      id,
      kind,
      before,
      next,
      changedFields,
      policy,
      snap
    );
  }

  prepareRecordCreate(
    setName: string,
    id: string,
    rawRecord: Readonly<Record<string, unknown>>,
    policy: ResolvedRecordSetPolicy,
    snap: LensProjectionSnapshot
  ): Readonly<{
    authorizedFields: Set<string>;
    prepared: Readonly<Record<string, EditorJsonValue>>;
  }> {
    return prepareRecordCreate(this, setName, id, rawRecord, policy, snap);
  }

  liftRecordPatch(
    set: string | RecordSetHandle,
    id: string,
    delta: V4PropDelta,
    baseTx: LensBaseRecordsTx,
    snap: LensProjectionSnapshot
  ): void {
    liftRecordPatch(this, set, id, delta, baseTx, snap);
  }

  liftRecordPut(
    set: string | RecordSetHandle,
    id: string,
    record: Readonly<Record<string, unknown>>,
    baseTx: LensBaseRecordsTx,
    snap: LensProjectionSnapshot,
    draftScope: ActiveLensDraftScope
  ): void {
    liftRecordPut(this, set, id, record, baseTx, snap, draftScope);
  }

  liftRecordDrop(
    set: string | RecordSetHandle,
    id: string,
    baseTx: LensBaseRecordsTx,
    snap: LensProjectionSnapshot,
    draftScope: ActiveLensDraftScope
  ): void {
    liftRecordDrop(this, set, id, baseTx, snap, draftScope);
  }

  createRecordConstraintCommitGuard(draftScope: ActiveLensDraftScope) {
    return createRecordConstraintCommitGuard(this, draftScope);
  }

  verifyCanonicalTransition(
    beforeDoc: EditorDocumentValue,
    afterDoc: EditorDocumentValue,
    beforeSession: RecordStore,
    afterSession: RecordStore,
    change: DocumentChange,
    options?: Readonly<{
      afterMeta?: Readonly<Record<string, unknown>>;
      authorizedRecordCreates?: ReadonlyMap<
        string,
        ReadonlyMap<string, ReadonlySet<string>>
      >;
      authorizedRecordDrops?: ReadonlyMap<string, ReadonlySet<string>>;
      beforeMeta?: Readonly<Record<string, unknown>>;
      beforeSnapshot?: LensProjectionSnapshot;
    }>
  ): void {
    verifyCanonicalTransition(
      this,
      beforeDoc,
      afterDoc,
      beforeSession,
      afterSession,
      change,
      options
    );
  }

  /** Return true if any stage of this lens defines a sub-block `text.mask`. */
  hasTextMask(): boolean {
    return this.internal.stages.some((stage) => stage.text?.mask !== undefined);
  }

  /** Return true if any stage of this lens defines a recursive `elements.where`. */
  hasElementsFilter(): boolean {
    return this.internal.stages.some(
      (stage) => stage.elements?.where !== undefined
    );
  }

  isCanonicalChangeConfined(
    beforeDoc: EditorDocumentValue,
    afterDoc: EditorDocumentValue,
    beforeSession: RecordStore,
    afterSession: RecordStore,
    change: DocumentChange
  ): boolean {
    return isCanonicalChangeConfined(
      this,
      beforeDoc,
      afterDoc,
      beforeSession,
      afterSession,
      change
    );
  }

  projectCommit<V extends Value>(
    sourceCommit: EditorCommit<V>,
    streamKey?: object,
    baseLane: ActiveProjectionLane = 'stored'
  ): EditorCommit<V> | null {
    return projectCommit(this, sourceCommit, streamKey, baseLane);
  }

  createEmptyProjectedCommit<V extends Value = Value>(
    snap: LensProjectionSnapshot,
    tags: readonly string[] = [],
    streamKey?: object,
    baseLane: ActiveProjectionLane = snap.baseLane
  ): EditorCommit<V> {
    return createEmptyProjectedCommit(this, snap, tags, streamKey, baseLane);
  }

  /** Create the live write-lifting adapter for one lens transaction view. */
  createWriteAdapter<V extends Value>(
    viewRoot: string,
    getOwnerTx: () => EditorUpdateTransaction<V>,
    assertActive: () => void,
    runWrite: <T>(fn: () => T) => T = (fn) => {
      assertActive();

      return fn();
    }
  ): LensWriteAdapter<V> {
    return createLensWriteAdapter<V>(
      this.owner as Editor<V>,
      this,
      viewRoot,
      getOwnerTx,
      assertActive,
      runWrite
    );
  }
}
