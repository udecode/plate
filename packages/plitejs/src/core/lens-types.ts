import type {
  EditorCommit,
  EditorDocumentValue,
  EditorStateRecordsApi,
  EditorUpdateTransaction,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { IndexReadRecordsApi } from '../interfaces/index-engine';
import type { LensRecordFieldAccess } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Range } from '../interfaces/range';
import type { ActiveProjectionLane } from './active-scope';
import type {
  InternalLensSensitivity,
  InternalLensStage,
  InternalRecordSetLens,
} from './lens';
import type {
  PrunedElementMapping,
  PrunedElementMappingStack,
} from './lens-elements';
import type { LensSession } from './lens-runtime';
import type {
  CompiledElementTextMask,
  ElementTextMaskStack,
} from './lens-text-mask';
import type { RecordStore } from './record-store';

export type ElementChildTransformStep =
  | Readonly<{ kind: 'mask'; mask: CompiledElementTextMask }>
  | Readonly<{ kind: 'prune'; mapping: PrunedElementMapping }>;

export type ElementChildTransformStack = readonly ElementChildTransformStep[];

export type LensDirtyTarget = Readonly<{
  baseLane?: ActiveProjectionLane;
  resolveStream?: (commit: EditorCommit) => Readonly<{
    baseLane: ActiveProjectionLane;
    commit: EditorCommit;
    streamKey: object | undefined;
  }>;
}>;

/** Minimal transaction records delegate used by lens lifting helpers. */
export type LensBaseRecordsTx = Readonly<{
  records: EditorUpdateTransaction['records'];
}>;

/** Resolved access policy for one record set across all composed lens stages. */
export type ResolvedRecordSetPolicy = Readonly<{
  allowCreate: boolean;
  allowDelete: boolean;
  /** `undefined` means all fields permitted by `scopeTags` are visible. */
  fields: ReadonlyMap<string, LensRecordFieldAccess> | undefined;
  hidesAnyField: boolean;
  mode: 'deny' | 'read-only' | 'write';
  orderFieldVisible: boolean;
  scopeTags: ReadonlySet<string> | undefined;
  stageRules: ReadonlyArray<
    Readonly<{
      rule: InternalRecordSetLens;
      stage: InternalLensStage;
      stageIndex: number;
    }>
  >;
  stageScopeTags: ReadonlyArray<ReadonlySet<string> | undefined>;
  stageSensitivities: readonly InternalLensSensitivity[];
}>;

/** Resolved block & hoist coordinate map for one visible root. */
export type LensRootMapping = Readonly<{
  basePath: Path;
  canonicalChildren: readonly Descendant[];
  canonicalToView: ReadonlyMap<number, number>;
  /** Canonical paths of descendants hidden by `elements.where` inside surviving blocks. */
  hiddenDescendantPaths: readonly Path[];
  /** Strictly increasing indices into `canonicalChildren` that are hidden. */
  hiddenIndices: readonly number[];
  /** Canonical index of the hoisted section anchor within `canonicalChildren` (section mode). */
  hoistAnchorCanonicalIndex: number | undefined;
  /** Stored element `id` of the hoisted target block (for error messages & anchor protection). */
  hoistAnchorId: string | undefined;
  hoistMode: 'container' | 'section' | undefined;
  /** Contiguous canonical sibling range writable by a section hoist. */
  hoistWritableSpan:
    | Readonly<{ endCanonical: number; startCanonical: number }>
    | undefined;
  missingSubtree: boolean;
  /** Stored element `id` of the container at `basePath` when `basePath.length > 0`, if any. */
  parentContainerId: string | undefined;
  projectedChildren: readonly Descendant[];
  protectAnchor: boolean;
  /** Accumulated canonical anchor indices protected across all composed section-hoist stages at `basePath`. */
  protectedAnchorCanonicalIndices: ReadonlySet<number>;
  /** Accumulated anchor element IDs protected across all composed section-hoist stages. */
  protectedAnchorIds: ReadonlySet<string>;
  /** Canonical indices of surviving top-level blocks that had descendants pruned (opaque read-only). */
  prunedCanonicalIndices: ReadonlySet<number>;
  /** Strictly increasing indices into `canonicalChildren` that are visible. */
  viewToCanonical: readonly number[];
}>;

export type StageRootBlockFrame = Readonly<{
  basePath: Path;
  canonicalToStageIndex: ReadonlyMap<number, number>;
  children: readonly Descendant[];
}>;

/** Cached immutable projection snapshot for one `LensSession` evaluation. */
export type LensProjectionSnapshot = Readonly<{
  baseDoc: EditorDocumentValue;
  baseLane: ActiveProjectionLane;
  baseSessionRecords: RecordStore;
  document: EditorDocumentValue;
  /** Stage-ordered child transforms (`elements.where` / `text.mask`) keyed by canonical or projected `Element`. */
  elementChildTransforms: WeakMap<Element, ElementChildTransformStack>;
  /** Composed outer -> inner text-mask stacks keyed by element `id`. */
  elementTextMasks: ReadonlyMap<string, ElementTextMaskStack>;
  hiddenOwnedRoots: ReadonlySet<string>;
  indexRevision: number;
  /** Composed outer -> inner text-mask stacks keyed by canonical or projected `Element` reference. */
  maskedElementRefs: WeakMap<Element, ElementTextMaskStack>;
  /** Composed outer -> inner pruned-descendant child maps keyed by canonical or projected `Element` reference. */
  prunedElementRefs: WeakMap<Element, PrunedElementMappingStack>;
  recordPolicies: ReadonlyMap<string, ResolvedRecordSetPolicy>;
  recordsApi: EditorStateRecordsApi;
  rootMappings: ReadonlyMap<string, LensRootMapping>;
  sessionRecords: RecordStore;
  stageSnapshots: readonly StageProjectionFrame[];
  /** Authored change IDs touching hidden roots, hidden blocks, or hidden descendants. */
  suppressedAuthoredChangeIds: ReadonlySet<string>;
  /** Authored change IDs present exclusively on visible content (`undefined` when no authored records were pruned). */
  visibleAuthoredChangeIds: ReadonlySet<string> | undefined;
  visibleRoots: ReadonlySet<string>;
}>;

export type StageProjectionFrame = Readonly<{
  document: EditorDocumentValue;
  prepared: unknown;
  recordsApi: IndexReadRecordsApi;
  rootBlockFrames: ReadonlyMap<string, StageRootBlockFrame>;
  sessionRecords: RecordStore;
}>;

/** Active transaction-draft authority scope while executing a lens view update or `can()`. */
export type ActiveLensDraftScope = {
  /** Authorized newly created records `(set -> Map<id, authorizedFieldSet | 'all'>)`. */
  readonly authorizedRecordCreates: Map<string, Map<string, Set<string>>>;
  /** Authorized deleted records `(set -> Set<id>)`. */
  readonly authorizedRecordDrops: Map<string, Set<string>>;
  /** Baseline canonical document at start of the outermost lens transaction. */
  readonly beforeDoc: EditorDocumentValue;
  /** Baseline canonical session records at start of the outermost lens transaction. */
  readonly beforeSessionRecords: RecordStore;
  /** Baseline projection snapshot at start of the transaction. */
  readonly beforeSnapshot: LensProjectionSnapshot;
  /** Whether this scope is an isolated `can()` dry run. */
  readonly dryRun?: boolean;
  /** Whether a raw `changes.apply` was already lifted by the lens runtime. */
  liftedChangeBypass: boolean;
  /** Pinned subtree container targets per visible root `(root -> { id, path })`. */
  readonly pinnedSubtrees: Map<string, Readonly<{ id: string; path: Path }>>;
  readonly session: LensSession;
};

/** Result of lifting a view `Range` to canonical coordinates. */
export type LiftedViewRange = Readonly<{
  contiguous: boolean;
  range: Range;
  vEnd: number;
  vStart: number;
  visibleRanges: readonly Range[];
}>;

export type LensCommitStream = {
  committedVersion: number;
  lastVisibleCommitValue: EditorCommit | null;
  readonly projectedCommits: WeakMap<EditorCommit, EditorCommit | null>;
};
