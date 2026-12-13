import { getDefined } from '../../internal/get-defined';
import type { CompositionStamp } from '../composition-stamp';
import type { OrderedPrefixEvent } from '../content-completion';
import { getValueRecords, type RecordStore } from '../record-store';
import { countCoreWork } from '../work';
import {
  mergeNodeProps,
  setNodesChangeWithIndex,
  splitAndSetTextMarksChange,
  type SplitChainLevel,
  splitChainChange,
} from './atomic-ops';
import { type ChildRun, normalizeChildRuns } from './child-runs';
import {
  classifyRootChange,
  classifyRootChangeWithRuntimeCandidates,
  type DocumentChangeRootClassification,
  type DocumentChangeRuntimeCandidate,
} from './classification';
import {
  applyDocumentChangeWithIndexes,
  bindV4DocumentChange,
  createInternalDocumentChange,
  DocumentChange,
  freezeReadonlyMap,
  getAttachedV4Steps,
  getAuthoritativeV4Steps,
  getDocumentChangeV4Source,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeClassificationEntries,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  hasAttachedV4Steps,
  hasAuthoritativeV4Source,
  hasV4StepsSource,
  isInternalRecordsOnlyChange,
  isLoweredV4DocumentChange,
  isSameLazyDocumentValue,
  type V4Source,
  valueRootIndex,
  withDocumentChangeV4,
} from './document-change';
import {
  DocumentIndex,
  prepareChildRunSplice,
  rootNodesOf,
} from './document-index';
import {
  type EnclosureShell,
  unwrapNodeChange,
  wrapChildrenChange,
} from './enclosure';
import { cloneJson, jsonEqual, type JsonRecord } from './json';
import { visitRootNames } from './lazy-root';
import type { CarriedDrop, Relocation } from './lineage';
import {
  getDocumentPropertyContext,
  mapRootChangePositionBackward,
  RootChange,
  type DocumentSetPropertyResolver,
  insertTextChange,
  mergeNodeChange,
  moveNodeChange,
  removeNodeChange,
  removeTextChange,
  replaceChildrenChange,
  replaceChildRunsChange,
} from './root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  type JsonPoint,
  nodeProps,
  type PreparedTokenSlice,
  PROPERTY_SECTION_LENGTH,
} from './tokens';
import {
  fromV4TextStream,
  isTextBearingElement,
  textOffsetAtChildPath,
  toV4TextStream,
} from './v4/apply';
import { extractV4Between, propDeltaBetween } from './v4/extract';
import {
  collectIntroducedIdsOfSteps,
  remapV4StepsIds,
  touchedIdsOfSteps,
} from './v4/ids';
import { isEmptyPropDelta, type V4Place, type V4Step } from './v4/types';

const rootChangeWritesElementId = (change: RootChange) => {
  for (let i = 0; i < change.sections.length; i += 2) {
    if (change.sections[i + 1] !== PROPERTY_SECTION_LENGTH) continue;
    const mods = change.data[i >> 1] as
      | ReadonlyArray<Readonly<{ key: string }>>
      | undefined;

    if (mods?.some((mod) => mod.key === 'id')) return true;
  }

  return false;
};

export type DocumentChangeStep = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
  /**
   * Final nodes collected during classification, before publication.
   *
   * @internal
   */
  runtimeCandidates: ReadonlyMap<
    string,
    readonly DocumentChangeRuntimeCandidate[]
  >;
}>;

export type DocumentChangeConstructionPolicy = (
  input: Readonly<{
    after: JsonEditorValue;
    before: JsonEditorValue;
    change: DocumentChange;
    indexedAfter: ReadonlyMap<string, DocumentIndex>;
    indexedBefore: ReadonlyMap<string, DocumentIndex>;
    /**
     * Present when the schema tracks places: the steps since the last
     * finalize, and where the pass records each value it drops because the
     * node carried it from a place that left it out. In a `view`, a draft a
     * recorder judges where it stores the content, the pass drops and records
     * every value its place cannot hold instead.
     */
    carried?: Readonly<{
      drops: CarriedDrop[];
      steps: readonly DraftStep[];
      view: boolean;
    }>;
    orderedPrefixEvents?: ReadonlyMap<
      string,
      ReadonlyArray<OrderedPrefixEvent<JsonNode>>
    >;
    sinceValidated?: SinceValidated;
  }>,
  preparation?: object
) => DocumentChange;

/** @internal */
export type SinceValidated = Readonly<{
  before: JsonEditorValue;
  change: DocumentChange;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
}>;

/** @internal */
export type DraftStepOrigin =
  | 'canonical'
  | 'change'
  | 'insert-node'
  | 'merge'
  | 'migration'
  | 'move'
  | 'props'
  | 'remove-node'
  | 'replace'
  | 'root'
  | 'slice'
  | 'split'
  | 'text'
  | 'unwrap'
  | 'wrap';

// Canonical construction or a migration inside a scope is never the edit the
// scope names.
export const UNSCOPED_ORIGINS: ReadonlySet<DraftStepOrigin> = new Set([
  'canonical',
  'migration',
]);

const isClassified = (change: DocumentChange) =>
  [...getInternalDocumentChangeEntries(change)].every(([root]) =>
    getInternalDocumentChangeClassification(change, root)
  );

const NO_INDEXES: ReadonlyMap<string, DocumentIndex> = freezeReadonlyMap(
  new Map()
);

const NO_RUNTIME_CANDIDATES: ReadonlyMap<
  string,
  readonly DocumentChangeRuntimeCandidate[]
> = freezeReadonlyMap(new Map());

/**
 * Whether a step comes from a plugin correction, whatever primitive wrote it.
 *
 * @internal
 */
type MissingElementIdFill = Readonly<{
  path: readonly number[];
  root: string;
}>;

const pathsEqual = (left: readonly number[], right: readonly number[]) =>
  left.length === right.length && left.every((value, i) => value === right[i]);

type CanonicalPropertyUpdates = Readonly<{
  idFills: readonly MissingElementIdFill[];
  propUpdates: readonly MissingElementIdFill[];
}>;

const collectCanonicalPropertyUpdates = (
  change: DocumentChange,
  indexedBefore: ReadonlyMap<string, DocumentIndex>
): CanonicalPropertyUpdates | null => {
  if (change.createRoots.size > 0 || change.deleteRoots.size > 0) return null;
  if (getInternalDocumentChangeRecords(change).size > 0) return null;

  const idFills: MissingElementIdFill[] = [];
  const propUpdates: MissingElementIdFill[] = [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    const beforeIndex = indexedBefore.get(root);

    if (!beforeIndex) return null;
    let pos = 0;

    for (let i = 0; i < rootChange.sections.length; i += 2) {
      const length = getDefined(rootChange.sections[i]);
      const inserted = getDefined(rootChange.sections[i + 1]);

      if (inserted === -1) {
        pos += length;
        continue;
      }
      if (inserted !== PROPERTY_SECTION_LENGTH) return null;

      const mods = rootChange.data[i >> 1] as
        | ReadonlyArray<Readonly<{ key: string }>>
        | undefined;

      if (!mods || mods.length === 0) return null;

      const entry = beforeIndex
        .nodeRangesTouching(pos, pos + 1, undefined, true)
        .find((range) => range.from === pos);

      if (!entry) return null;

      const isIdOnly = mods.every((mod) => mod.key === 'id');

      if (isIdOnly) {
        if (
          !isElementNode(entry.node) ||
          (typeof entry.node.id === 'string' && entry.node.id.length > 0)
        ) {
          return null;
        }
        idFills.push({ path: entry.path, root });
      } else {
        if (mods.some((mod) => mod.key === 'id')) return null;
        propUpdates.push({ path: entry.path, root });
      }
      pos += length;
    }
  }

  return { idFills, propUpdates };
};

const PENDING_ID_PREFIX = '\0v4-pending:';

type V4PendingId = Readonly<{
  path: readonly number[];
  placeholder: string;
  root: string;
  type?: unknown;
}>;
type ResolvedPendingId = Readonly<{
  id: string;
  path: readonly number[];
  root: string;
}>;
type DraftV4Snapshot = Readonly<{
  deletedRoots: readonly string[];
  heuristicCount: number;
  pastMutationCount: number;
  pending: readonly V4PendingId[];
  placeholderSeq: number;
  steps: readonly V4Step[];
}>;

const idOf = (node: JsonNode | undefined): string | null =>
  node &&
  isElementNode(node) &&
  typeof node.id === 'string' &&
  node.id.length > 0
    ? node.id
    : null;

const textLeafMarks = (leaf: JsonNode): JsonRecord | undefined => {
  let marks: JsonRecord | undefined;
  for (const key in leaf) {
    if (
      key === 'text' ||
      !Object.hasOwn(leaf, key) ||
      leaf[key] === undefined
    ) {
      continue;
    }
    (marks ??= {})[key] = cloneJson(leaf[key]);
  }
  return marks;
};

const sliceHasPlaceholder = (steps: readonly V4Step[]): boolean => {
  for (const id of touchedIdsOfSteps(steps)) {
    if (id.startsWith(PENDING_ID_PREFIX)) return true;
  }
  return false;
};

const hasMissingOrDuplicateElementId = (
  nodes: readonly JsonNode[]
): boolean => {
  const seen = new Set<string>();
  const visit = (list: readonly JsonNode[]): boolean =>
    list.some((node) => {
      if (!isElementNode(node)) return false;
      const id = idOf(node);
      if (!id || seen.has(id)) return true;
      seen.add(id);
      return visit(node.children);
    });
  return visit(nodes);
};

const canonicalizeElementTextLeaves = (node: JsonNode): JsonNode => {
  if (!isElementNode(node)) return node;
  let nextChildren: JsonNode[] | null = null;
  for (let i = 0; i < node.children.length; i += 1) {
    const child = getDefined(node.children[i]);
    const normalized = canonicalizeElementTextLeaves(child);
    if (normalized !== child) {
      nextChildren ??= node.children.slice(0, i);
      nextChildren.push(normalized);
    } else if (nextChildren) {
      nextChildren.push(child);
    }
  }
  const base = nextChildren ?? node.children;
  if (isTextBearingElement(node) && base.length > 1) {
    for (let i = 1; i < base.length; i += 1) {
      if (
        isTextNode(getDefined(base[i])) &&
        isTextNode(getDefined(base[i - 1]))
      ) {
        const stream = toV4TextStream(base);
        return {
          ...node,
          children: fromV4TextStream(stream.units, stream.emptyLeafMarks),
        };
      }
    }
  }
  return nextChildren ? { ...node, children: nextChildren } : node;
};

const shiftRootPlace = (step: V4Step, root: string, offset: number): V4Step => {
  const normalized =
    step.op === 'insert_node'
      ? {
          ...step,
          node: canonicalizeElementTextLeaves(step.node) as JsonElementNode,
        }
      : step;
  return offset !== 0 &&
    (normalized.op === 'insert_node' || normalized.op === 'move_node') &&
    'root' in normalized.to &&
    normalized.to.root === root
    ? {
        ...normalized,
        to: { ...normalized.to, index: normalized.to.index + offset },
      }
    : normalized;
};

const patchNodeIdAtPath = (
  nodes: readonly JsonNode[],
  relPath: readonly number[],
  id: string
): readonly JsonNode[] => {
  if (relPath.length === 0) return nodes;
  const idx = getDefined(relPath[0]);
  const target = nodes[idx];
  if (!target || !isElementNode(target)) return nodes;
  if (relPath.length === 1) {
    if (idOf(target)) return nodes;
    const copy = [...nodes];
    copy[idx] = { ...target, id };
    return copy;
  }
  const nextChildren = patchNodeIdAtPath(target.children, relPath.slice(1), id);
  if (nextChildren === target.children) return nodes;
  const copy = [...nodes];
  copy[idx] = { ...target, children: nextChildren };
  return copy;
};

const collectRecordedTextStreamIds = (steps: readonly V4Step[]) => {
  const ids = new Set<string>();
  const dropSubtree = (node: JsonNode) => {
    if (!isElementNode(node)) return;
    const id = idOf(node);
    if (id !== null) ids.delete(id);
    for (const child of node.children) dropSubtree(child);
  };
  for (const step of steps) {
    if (
      step.op === 'insert_text' ||
      step.op === 'delete_text' ||
      step.op === 'format_text'
    ) {
      ids.add(step.target);
    } else if (step.op === 'wrap_inline') {
      ids.add(step.target);
      const wid = idOf(step.node);
      if (wid !== null) ids.add(wid);
    } else if (step.op === 'unwrap_inline') {
      ids.add(step.parent);
      ids.delete(step.id);
    } else if (step.op === 'insert_node') {
      dropSubtree(step.node);
      if ('offset' in step.to) ids.add(step.to.id);
    } else if (step.op === 'move_node' && 'offset' in step.to) {
      ids.add(step.to.id);
    } else if (step.op === 'remove_node') ids.delete(step.id);
    else if (step.op === 'join_nodes') ids.delete(step.source);
    else if (step.op === 'split_node' && ids.has(step.id) && step.newId) {
      ids.add(step.newId);
    }
  }
  return ids;
};

const normalizeRecordedTextStreams = (
  nodes: readonly JsonNode[],
  ids: ReadonlySet<string>
): readonly JsonNode[] => {
  let changed = false;
  const next = nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const children = normalizeRecordedTextStreams(node.children, ids);
    const id = idOf(node);
    const normalize = id !== null && ids.has(id) && !children.some(isTextNode);
    if (!normalize && children === node.children) return node;
    changed = true;
    return {
      ...node,
      children: normalize
        ? fromV4TextStream(toV4TextStream(children).units)
        : children,
    };
  });
  return changed ? next : nodes;
};

const sliceRootChildren = (
  doc: DocumentIndex,
  start: number,
  end: number
): JsonNode[] => {
  const result: JsonNode[] = [];
  for (let i = start; i < end; i += 1) result.push(getDefined(doc.child(i)));
  return result;
};

const hasPrefix = (path: readonly number[], prefix: readonly number[]) => {
  if (path.length <= prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
};

const bumpPath = (path: readonly number[], depth: number, delta: number) => {
  const next = [...path];
  next[depth] = getDefined(next[depth]) + delta;
  return next;
};

export type DraftStepSource = 'command' | 'correction';

/** @internal */
export type DraftStepMove = Readonly<{
  role: 'landing' | 'source';
}>;

/** @internal */
export type DraftStep = Readonly<{
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
  change: DocumentChange;
  internalMove?: boolean;
  move: DraftStepMove | null;
  origin: DraftStepOrigin;
  source: DraftStepSource;
  /** Runs this step landed from another place, when the schema tracks places. */
  relocations?: readonly Relocation[];
  /** Values a canonical step dropped because their nodes carried them. */
  drops?: readonly CarriedDrop[];
  /** The composition whose claimed text write applied this step. */
  composition?: CompositionStamp;
  fit?: Readonly<{ lookAlike?: RootChange; paste: object }>;
}>;

type DraftValidationCursor = {
  canonical: boolean;
  orderedPrefixEvents: Map<string, Array<OrderedPrefixEvent<JsonNode>>>;
  pendingSinceValidated: DocumentChange[];
  sinceValidated: SinceValidated | null;
  validationPending: boolean;
};

type DraftProjectionMark = {
  hasRootLifecycle: boolean;
  spanStart: number;
};

/**
 * Single coherent cursor tracking applied step count, v4 recorder alignment,
 * validation frontier, and projection/span markers on a `ChangeDraft`.
 */
type DraftCursor = {
  heuristicMark: number;
  pastMutationMark: number;
  projectionMark: DraftProjectionMark;
  recordMark: number;
  stepCount: number;
  validationCursor: DraftValidationCursor;
};

/** @internal */
export type DraftRollbackToken = Readonly<{
  accumulated: DocumentChange;
  appliedSteps: readonly DraftStep[];
  changeRevision: number;
  current: JsonEditorValue;
  cursor: Readonly<{
    heuristicMark: number;
    pastMutationMark: number;
    projectionMark: Readonly<DraftProjectionMark>;
    recordMark: number;
    stepCount: number;
    validationCursor: Readonly<{
      canonical: boolean;
      orderedPrefixEvents: ReadonlyMap<
        string,
        ReadonlyArray<OrderedPrefixEvent<JsonNode>>
      > | null;
      pendingSinceValidated: readonly DocumentChange[];
      sinceValidated: SinceValidated | null;
      validationPending: boolean;
    }>;
  }>;
  draftTrackStepChanges: readonly DocumentChange[];
  indexes: ReadonlyMap<string, DocumentIndex>;
  lastFlushedBeforeStep: Readonly<{
    accumulated: DocumentChange;
    pending: readonly DocumentChange[];
  }> | null;
  pendingAccumulated: readonly DocumentChange[];
  stepComposition: CompositionStamp | null;
  stepMove: DraftStepMove | null;
  stepOrigin: DraftStepOrigin | null;
  stepSource: DraftStepSource;
  v4: DraftV4Snapshot | null;
}>;

/** @internal */
export type DraftCheckpoint = Readonly<{
  change: DocumentChange;
  changeRevision: number;
  cursor: Readonly<{
    heuristicMark: number;
    pastMutationMark: number;
    projectionMark: Readonly<DraftProjectionMark>;
    recordMark: number;
    stepCount: number;
    validationCursor: Readonly<{
      canonical: boolean;
      orderedPrefixEvents: ReadonlyMap<
        string,
        ReadonlyArray<OrderedPrefixEvent<JsonNode>>
      >;
      sinceValidated: SinceValidated | null;
      validationPending: boolean;
    }>;
  }>;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  lastFlushedBeforeStep: Readonly<{
    accumulated: DocumentChange;
    pending: readonly DocumentChange[];
  }> | null;
  steps: readonly DraftStep[];
  v4: DraftV4Snapshot | null;
}>;

/** @internal */
export type CompletedTextDeletion = Readonly<{
  fromBefore: number;
  pathBefore: readonly number[];
  root: string;
  toBefore: number;
}>;

type PreparedDocumentChange = Readonly<{
  after: JsonEditorValue;
  authority: object;
  before: JsonEditorValue;
  canonical: boolean;
  change: DocumentChange;
  steps: readonly DraftStep[];
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
  indexes: ReadonlyMap<string, DocumentIndex>;
  revision?: object;
  runtimeCandidates: ReadonlyMap<
    string,
    readonly DocumentChangeRuntimeCandidate[]
  >;
  v4Steps: readonly V4Step[] | null;
}>;

const PREPARED_DOCUMENT_CHANGES = new WeakMap<object, PreparedDocumentChange>();

/** Builds and applies canonical document steps against one immutable draft. */
let nextChangeRevision = 0;

export class ChangeDraft {
  private accumulated: DocumentChange;
  private pendingAccumulated: DocumentChange[] = [];
  private readonly appliedSteps: DraftStep[] = [];
  private cursor: DraftCursor = {
    heuristicMark: 0,
    pastMutationMark: 0,
    projectionMark: { hasRootLifecycle: false, spanStart: 0 },
    recordMark: 0,
    stepCount: 0,
    validationCursor: {
      canonical: true,
      orderedPrefixEvents: new Map(),
      pendingSinceValidated: [],
      sinceValidated: null,
      validationPending: false,
    },
  };
  private stepComposition: CompositionStamp | null = null;
  private stepMove: DraftStepMove | null = null;
  private stepOrigin: DraftStepOrigin | null = null;
  private stepSource: DraftStepSource = 'command';
  private readonly assertCanonical?: (
    value: JsonEditorValue,
    change: DocumentChange
  ) => void;
  private readonly adoptCanonicalBaseline?: (value: JsonEditorValue) => void;
  private readonly construct?: DocumentChangeConstructionPolicy;
  private current: JsonEditorValue;
  private readonly indexes = new Map<string, DocumentIndex>();
  private readonly isSetValued: DocumentSetPropertyResolver;
  private readonly indexConstructedRoot?: (
    input: Readonly<{
      after: DocumentIndex;
      before: DocumentIndex;
      change?: RootChange;
      root: string;
    }>
  ) => void;
  private readonly preparationRevision?: () => object;
  private readonly source: JsonEditorValue;
  private readonly sourceIndexes = new Map<string, DocumentIndex>();
  private readonly preparationAuthority: object;
  private readonly recordV4: boolean;
  private readonly trackChanges: boolean;
  readonly tracksPlaces: boolean;
  private readonly tracksPrefixEvents: boolean;
  private readonly view?: () => boolean;
  private readonly runtimeCandidatesByChange = new WeakMap<
    DocumentChange,
    ReadonlyMap<string, readonly DocumentChangeRuntimeCandidate[]>
  >();
  private readonly validate?: (
    value: JsonEditorValue,
    change: DocumentChange
  ) => void;
  private readonly validateConstructed?: (
    input: Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      change: DocumentChange;
      indexedAfter: ReadonlyMap<string, DocumentIndex>;
      indexedBefore: ReadonlyMap<string, DocumentIndex>;
    }>
  ) => void;
  private readonly checkConstructed?: (
    input: Parameters<DocumentChangeConstructionPolicy>[0]
  ) => void;
  private readonly validateRecordsOnlyChange?: (
    change: DocumentChange,
    after: JsonEditorValue
  ) => void;
  private v4Steps: V4Step[] | null = [];
  private v4Pending: V4PendingId[] = [];
  private v4PlaceholderSeq = 0;
  private v4DeletedRoots = new Set<string>();
  private v4HeuristicCount = 0;
  private v4PastMutationCount = 0;
  private changeRevisionCounter = 0;
  private readonly draftTrackStepChangesLog: DocumentChange[] = [];
  private draftTrackResetEpochCounter = 0;
  private lastFlushedBeforeStep: Readonly<{
    accumulated: DocumentChange;
    pending: readonly DocumentChange[];
  }> | null = null;

  constructor(
    value: JsonEditorValue,
    options: Readonly<{
      adoptCanonicalBaseline?: (value: JsonEditorValue) => void;
      assertCanonical?: (
        value: JsonEditorValue,
        change: DocumentChange
      ) => void;
      construct?: DocumentChangeConstructionPolicy;
      indexConstructedRoot?: (
        input: Readonly<{
          after: DocumentIndex;
          before: DocumentIndex;
          change?: RootChange;
          root: string;
        }>
      ) => void;
      isSetValued?: DocumentSetPropertyResolver;
      preparationAuthority?: object;
      preparationRevision?: () => object;
      recordV4?: boolean;
      trackChanges?: boolean;
      tracksPlaces?: boolean;
      tracksPrefixEvents?: boolean;
      /** Whether the draft is a view a recorder judges; see `carried`. */
      view?: () => boolean;
      validate?: (value: JsonEditorValue, change: DocumentChange) => void;
      validateConstructed?: (
        input: Readonly<{
          after: JsonEditorValue;
          before: JsonEditorValue;
          change: DocumentChange;
          indexedAfter: ReadonlyMap<string, DocumentIndex>;
          indexedBefore: ReadonlyMap<string, DocumentIndex>;
        }>
      ) => void;
      checkConstructed?: (
        input: Parameters<DocumentChangeConstructionPolicy>[0]
      ) => void;
      validateRecordsOnlyChange?: (
        change: DocumentChange,
        after: JsonEditorValue
      ) => void;
    }> = {}
  ) {
    this.source = value;
    this.current = value;
    this.adoptCanonicalBaseline = options.adoptCanonicalBaseline;
    this.assertCanonical = options.assertCanonical;
    this.construct = options.construct;
    this.indexConstructedRoot = options.indexConstructedRoot;
    this.isSetValued = options.isSetValued ?? (() => false);
    this.preparationAuthority =
      options.preparationAuthority ?? Object.freeze({});
    this.preparationRevision = options.preparationRevision;
    this.recordV4 = options.recordV4 ?? true;
    if (!this.recordV4) this.v4Steps = null;
    this.trackChanges = options.trackChanges ?? true;
    this.tracksPlaces = options.tracksPlaces ?? false;
    this.tracksPrefixEvents = options.tracksPrefixEvents ?? true;
    this.view = options.view;
    this.validate = options.validate;
    this.validateConstructed = options.validateConstructed;
    this.checkConstructed = options.checkConstructed;
    this.validateRecordsOnlyChange = options.validateRecordsOnlyChange;
    this.accumulated = DocumentChange.empty;
  }

  private invalidateV4() {
    this.v4Steps = null;
    this.v4Pending = [];
    this.v4DeletedRoots.clear();
  }

  private snapshotV4State(): DraftV4Snapshot | null {
    if (this.v4Steps === null) return null;

    return {
      deletedRoots: [...this.v4DeletedRoots],
      heuristicCount: this.v4HeuristicCount,
      pastMutationCount: this.v4PastMutationCount,
      pending: [...this.v4Pending],
      placeholderSeq: this.v4PlaceholderSeq,
      steps: this.v4Steps.slice(),
    };
  }

  private restoreV4State(snap: DraftV4Snapshot | null) {
    if (!snap) {
      this.invalidateV4();
      return;
    }
    this.v4Steps = snap.steps.slice();
    this.v4Pending = [...snap.pending];
    this.v4PlaceholderSeq = snap.placeholderSeq;
    this.v4DeletedRoots = new Set(snap.deletedRoots);
    this.v4HeuristicCount = snap.heuristicCount;
    this.v4PastMutationCount = snap.pastMutationCount;
  }

  private resolvePendingMap(): Readonly<{
    map: Map<string, string>;
    resolved: ResolvedPendingId[];
  }> | null {
    const map = new Map<string, string>();
    const resolved: ResolvedPendingId[] = [];
    for (const entry of this.v4Pending) {
      let liveNode: JsonNode | undefined;
      try {
        liveNode = this.getIndex(entry.root).node(entry.path);
      } catch {
        return null;
      }
      if (
        !isElementNode(liveNode) ||
        (entry.type !== undefined && liveNode.type !== entry.type)
      ) {
        return null;
      }
      const liveId = idOf(liveNode);
      if (!liveId) return null;
      map.set(entry.placeholder, liveId);
      resolved.push({ id: liveId, path: entry.path, root: entry.root });
    }
    return { map, resolved };
  }

  private snapshotV4Steps(): readonly V4Step[] | null {
    if (this.v4Steps === null) return null;
    if (this.v4Pending.length === 0) return this.v4Steps;
    const result = this.resolvePendingMap();
    return result ? remapV4StepsIds(this.v4Steps, result.map) : null;
  }

  private syncV4CursorMarks() {
    this.cursor.recordMark = this.v4Steps?.length ?? 0;
    this.cursor.pastMutationMark = this.v4PastMutationCount;
    this.cursor.heuristicMark = this.v4HeuristicCount;
  }

  private mergeRegistersIntoSteps(
    target: DocumentChange,
    steps: readonly V4Step[]
  ): readonly V4Step[] {
    const existingRegs = getV4RecordSteps(target);

    if (
      existingRegs.length > 0 &&
      !steps.some((step) => step.op === 'patch_record')
    ) {
      return Object.freeze([...steps, ...existingRegs]);
    }

    return Object.freeze([...steps]);
  }

  private buildAccumulatedV4Source(
    target: DocumentChange,
    steps: readonly V4Step[] | null = this.snapshotV4Steps()
  ): V4Source {
    if (target.empty) return { kind: 'none' };
    if (steps !== null) {
      return {
        ...(isLoweredV4DocumentChange(target) ? { fromLoweredV4: true } : {}),
        kind: this.v4HeuristicCount > 0 ? 'heuristic' : 'authoritative',
        steps: this.mergeRegistersIntoSteps(target, steps),
      };
    }
    if (hasAttachedV4Steps(target)) return getDocumentChangeV4Source(target);

    const existingRegs = getV4RecordSteps(target);
    const curV4 = getDocumentChangeV4Source(target);
    const fromBuilder =
      this.recordV4 &&
      !(curV4.kind === 'snapshot' && curV4.fromBuilder === false);

    return {
      after: this.current,
      before: this.source,
      fromBuilder,
      isSetValued: this.isSetValued,
      ...(existingRegs.length > 0 ? { registerSteps: existingRegs } : {}),
      kind: 'snapshot',
    };
  }

  private syncAccumulatedV4(target: DocumentChange): DocumentChange {
    if (target.empty) return target;
    const nextV4 = this.buildAccumulatedV4Source(target);
    const curV4 = getDocumentChangeV4Source(target);

    if (curV4 === nextV4) return target;
    if (
      curV4.kind === nextV4.kind &&
      curV4.kind === 'snapshot' &&
      nextV4.kind === 'snapshot' &&
      curV4.fromBuilder === nextV4.fromBuilder &&
      curV4.isSetValued === nextV4.isSetValued &&
      isSameLazyDocumentValue(curV4.before, nextV4.before) &&
      isSameLazyDocumentValue(curV4.after, nextV4.after) &&
      curV4.registerSteps === nextV4.registerSteps
    ) {
      return target;
    }
    if (
      curV4.kind === nextV4.kind &&
      (curV4.kind === 'authoritative' || curV4.kind === 'heuristic') &&
      (nextV4.kind === 'authoritative' || nextV4.kind === 'heuristic') &&
      curV4.fromLoweredV4 === nextV4.fromLoweredV4 &&
      curV4.steps.length === nextV4.steps.length &&
      curV4.steps.every((s, i) => s === nextV4.steps[i])
    ) {
      return target;
    }

    const updated = withDocumentChangeV4(target, nextV4);
    const cachedCandidates = this.runtimeCandidatesByChange.get(target);

    if (cachedCandidates) {
      this.runtimeCandidatesByChange.set(updated, cachedCandidates);
    }

    return updated;
  }

  get change() {
    const accumulated = this.getAccumulated();

    if (accumulated.empty) return accumulated;
    const synced = this.syncAccumulatedV4(accumulated);

    if (synced !== accumulated) {
      this.accumulated = synced;
    }

    return synced;
  }

  private v4IdAt(
    node: JsonNode | undefined,
    root: string,
    path: readonly number[]
  ): string | null {
    const id = idOf(node);

    if (id !== null) return id;
    if (this.v4Pending.length === 0) return null;
    for (const entry of this.v4Pending) {
      if (entry.root === root && pathsEqual(entry.path, path)) {
        return entry.placeholder;
      }
    }

    return null;
  }

  private v4ParentElementOf(
    document: DocumentIndex,
    root: string,
    path: readonly number[]
  ): Readonly<{
    childIndex: number;
    parent: JsonElementNode;
    parentId: string;
  }> | null {
    if (path.length < 2) return null;
    const parentPath = path.slice(0, -1);
    const parent = document.node(parentPath);

    if (!isElementNode(parent)) return null;
    const parentId = this.v4IdAt(parent, root, parentPath);

    if (!parentId) return null;

    return { childIndex: getDefined(path.at(-1)), parent, parentId };
  }

  private allocateV4Placeholder(
    root: string,
    path: readonly number[],
    type?: unknown
  ): string {
    const placeholder = `${PENDING_ID_PREFIX}${this.v4PlaceholderSeq}`;

    this.v4PlaceholderSeq += 1;
    this.v4Pending.push({
      path: [...path],
      placeholder,
      root,
      ...(type !== undefined ? { type } : {}),
    });

    return placeholder;
  }

  private assignV4Placeholders(
    root: string,
    path: readonly number[],
    node: JsonNode
  ): JsonNode {
    if (!isElementNode(node)) return node;
    let nextChildren: JsonNode[] | null = null;

    for (let i = 0; i < node.children.length; i += 1) {
      const child = getDefined(node.children[i]);
      const prepared = this.assignV4Placeholders(root, [...path, i], child);

      if (prepared !== child) {
        if (!nextChildren) nextChildren = node.children.slice(0, i);
        nextChildren.push(prepared);
      } else if (nextChildren) {
        nextChildren.push(child);
      }
    }

    const existingId = idOf(node);

    if (existingId && !nextChildren) return node;
    const id = existingId ?? this.allocateV4Placeholder(root, path, node.type);

    return {
      ...node,
      ...(nextChildren ? { children: nextChildren } : {}),
      id,
    };
  }

  private shiftV4Pending(
    root: string,
    mapPath: (path: readonly number[]) => readonly number[] | null
  ) {
    if (this.v4Pending.length === 0) return;
    for (let i = 0; i < this.v4Pending.length; i += 1) {
      const entry = getDefined(this.v4Pending[i]);

      if (entry.root !== root) continue;
      const mapped = mapPath(entry.path);

      if (mapped === null) {
        this.invalidateV4();
        return;
      }
      if (mapped !== entry.path) {
        this.v4Pending[i] = { ...entry, path: [...mapped] };
      }
    }
  }

  private shiftV4PendingSplice(
    root: string,
    parentPath: readonly number[],
    index: number,
    removeCount: number,
    insertCount: number
  ) {
    if (
      this.v4Pending.length === 0 ||
      (removeCount === 0 && insertCount === 0)
    ) {
      return;
    }
    const depth = parentPath.length;
    const delta = insertCount - removeCount;

    this.shiftV4Pending(root, (path) => {
      if (!hasPrefix(path, parentPath)) return path;
      const childIdx = getDefined(path[depth]);
      if (childIdx >= index && childIdx < index + removeCount) return null;
      return delta !== 0 && childIdx >= index + removeCount
        ? bumpPath(path, depth, delta)
        : path;
    });
  }

  private resolveV4PendingIdAt(
    root: string,
    path: readonly number[],
    resolvedId: string
  ): boolean {
    if (this.v4Steps === null || this.v4Pending.length === 0) return false;
    const map = new Map<string, string>();
    this.v4Pending = this.v4Pending.filter((entry) => {
      if (entry.root !== root || !pathsEqual(entry.path, path)) return true;
      map.set(entry.placeholder, resolvedId);
      return false;
    });
    if (map.size === 0) return false;
    this.v4Steps = [...remapV4StepsIds(this.v4Steps, map)];
    this.v4PastMutationCount += 1;
    return true;
  }

  private resolveAllV4PendingIds(): readonly ResolvedPendingId[] | null {
    if (this.v4Steps === null) return null;
    if (this.v4Pending.length === 0) return [];
    const result = this.resolvePendingMap();
    if (!result) {
      this.invalidateV4();
      return null;
    }
    this.v4Steps = [...remapV4StepsIds(this.v4Steps, result.map)];
    this.v4Pending = [];
    if (result.resolved.length > 0) this.v4PastMutationCount += 1;
    return result.resolved;
  }

  private appendRawV4(steps: readonly V4Step[]) {
    if (this.v4Steps === null) return;
    if (
      this.v4Pending.length > 0 &&
      steps.some((step) => step.op !== 'patch_record')
    ) {
      this.invalidateV4();
      return;
    }
    for (const step of steps) {
      if (step.op === 'delete_root') this.v4DeletedRoots.add(step.root);
      else if (step.op === 'create_root') this.v4DeletedRoots.delete(step.root);
    }
    this.v4Steps.push(...steps);
  }

  private ensureV4RootExists(root: string) {
    if (this.v4Steps === null || root === 'main') return;
    if (this.v4DeletedRoots.has(root)) {
      this.v4DeletedRoots.delete(root);
      this.v4Steps.push({ op: 'create_root', root });
    }
  }

  private emitV4CreateRoot(root: string, children: readonly JsonNode[]) {
    if (this.v4Steps === null) return;
    this.v4DeletedRoots.delete(root);
    this.v4Steps.push({ op: 'create_root', root });
    for (let index = 0; index < children.length; index += 1) {
      if (this.v4Steps === null) return;
      const child = getDefined(children[index]);

      if (!isElementNode(child)) {
        this.invalidateV4();
        return;
      }
      const prepared = this.assignV4Placeholders(
        root,
        [index],
        cloneJson(child)
      ) as JsonElementNode;

      this.v4Steps.push({
        node: prepared,
        op: 'insert_node',
        to: { index, root },
      });
    }
  }

  private emitV4DeleteRoot(root: string, document: DocumentIndex) {
    if (this.v4Steps === null) return;
    if (
      this.v4Pending.some((entry) => entry.root === root) ||
      this.v4Steps.some(
        (step) => step.op === 'create_root' && step.root === root
      )
    ) {
      this.invalidateV4();
      return;
    }
    if (
      document.size > 0 &&
      this.v4Steps.some((step) => step.op === 'insert_node')
    ) {
      const deletedIds = new Map<string, JsonElementNode>();
      const collect = (nodes: readonly JsonNode[]) => {
        for (const node of nodes) {
          if (!isElementNode(node)) continue;
          const id = idOf(node);

          if (id) deletedIds.set(id, node);
          collect(node.children);
        }
      };

      collect(document.value);
      for (let i = 0; i < this.v4Steps.length; i += 1) {
        const step = getDefined(this.v4Steps[i]);

        if (step.op !== 'insert_node') continue;
        if ('root' in step.to && step.to.root === root) continue;
        const insertedId = idOf(step.node);

        if (!insertedId || !deletedIds.has(insertedId)) continue;
        const deletedNode = deletedIds.get(insertedId);

        if (deletedNode && jsonEqual(deletedNode, step.node)) {
          this.v4Steps[i] = { id: insertedId, op: 'move_node', to: step.to };
          this.v4PastMutationCount += 1;
        } else {
          this.invalidateV4();
          return;
        }
      }
    }
    this.v4DeletedRoots.add(root);
    this.v4Steps.push({ op: 'delete_root', root });
  }

  private emitV4TextLeafMarkDelta(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    node: JsonNode,
    afterProps: JsonRecord,
    offsetInLeaf: number,
    length: number
  ) {
    const context = getDocumentPropertyContext(
      document,
      path,
      root === 'main' ? null : root
    );
    const delta = propDeltaBetween(nodeProps(node), afterProps, (key) =>
      this.isSetValued(node, key, context)
    );
    if (isEmptyPropDelta(delta)) return;
    const info = this.v4ParentElementOf(document, root, path);
    if (!info || !isTextBearingElement(info.parent) || length === 0) {
      this.invalidateV4();
      return;
    }
    this.v4Steps?.push({
      ...delta,
      length,
      offset:
        textOffsetAtChildPath(info.parent, info.childIndex) + offsetInLeaf,
      op: 'format_text',
      target: info.parentId,
    });
  }

  private emitV4SetNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    newProperties: JsonRecord,
    properties: JsonRecord,
    textRange?: Readonly<{ end: number; start: number }>,
    afterPropsOverride?: JsonRecord
  ) {
    if (this.v4Steps === null) return;
    const node = document.node(path);
    if (textRange && !isTextNode(node)) {
      this.invalidateV4();
      return;
    }
    let beforeProps = nodeProps(node);
    const afterProps =
      afterPropsOverride ??
      mergeNodeProps(node, properties, newProperties, false);
    const context = getDocumentPropertyContext(
      document,
      path,
      root === 'main' ? null : root
    );

    if (isElementNode(node)) {
      let targetId = this.v4IdAt(node, root, path);
      if (!jsonEqual(beforeProps.id, afterProps.id)) {
        const filledId =
          beforeProps.id === undefined &&
          typeof afterProps.id === 'string' &&
          afterProps.id.length > 0
            ? afterProps.id
            : null;
        if (!filledId || !this.resolveV4PendingIdAt(root, path, filledId)) {
          this.invalidateV4();
          return;
        }
        targetId = filledId;
        beforeProps = { ...beforeProps, id: filledId };
      }
      const delta = propDeltaBetween(beforeProps, afterProps, (key) =>
        this.isSetValued(node, key, context)
      );
      if (isEmptyPropDelta(delta)) return;
      if (!targetId) {
        this.invalidateV4();
        return;
      }
      this.v4Steps.push({ ...delta, id: targetId, op: 'set_props' });
      return;
    }

    const delta = propDeltaBetween(beforeProps, afterProps, (key) =>
      this.isSetValued(node, key, context)
    );
    const info = this.v4ParentElementOf(document, root, path);
    if (!info || (textRange && !isTextBearingElement(info.parent))) {
      this.invalidateV4();
      return;
    }
    if (isEmptyPropDelta(delta)) return;
    if (textRange) {
      const addedLeaves =
        (textRange.start > 0 ? 1 : 0) +
        (textRange.end < node.text.length ? 1 : 0);
      if (addedLeaves > 0) {
        this.shiftV4PendingSplice(
          root,
          path.slice(0, -1),
          info.childIndex + 1,
          0,
          addedLeaves
        );
        if (this.v4Steps === null) return;
      }
    }
    if (!textRange && node.text.length === 0) {
      if (info.parent.children.length === 1) {
        this.v4Steps.push({
          ...delta,
          length: 0,
          offset: 0,
          op: 'format_text',
          target: info.parentId,
        });
      } else {
        this.invalidateV4();
      }
      return;
    }
    this.v4Steps.push({
      ...delta,
      length: textRange ? textRange.end - textRange.start : node.text.length,
      offset:
        textOffsetAtChildPath(info.parent, info.childIndex) +
        (textRange?.start ?? 0),
      op: 'format_text',
      target: info.parentId,
    });
  }

  private emitV4ReplaceChildren(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    index: number,
    removeCount: number,
    children: readonly JsonNode[]
  ) {
    if (this.v4Steps === null || (removeCount === 0 && children.length === 0)) {
      return;
    }
    if (path.length === 0 && children.length > 0) this.ensureV4RootExists(root);
    const parentNode = path.length === 0 ? null : document.node(path);
    const parentId =
      parentNode === null ? null : this.v4IdAt(parentNode, root, path);
    if (
      path.length > 0 &&
      (!parentId || !parentNode || !isElementNode(parentNode))
    ) {
      this.invalidateV4();
      return;
    }
    this.shiftV4PendingSplice(root, path, index, removeCount, children.length);
    if (this.v4Steps === null) return;

    if (
      parentNode &&
      isElementNode(parentNode) &&
      parentId &&
      (isTextBearingElement(parentNode) ||
        (parentNode.children.length === 0 && children.some(isTextNode)))
    ) {
      if (removeCount === 1 && children.length === 0) {
        const single = parentNode.children[index];
        if (single && isElementNode(single)) {
          const singleId = idOf(single);
          if (!singleId) this.invalidateV4();
          else this.v4Steps.push({ id: singleId, op: 'remove_node' });
          return;
        }
      }
      const offset = textOffsetAtChildPath(parentNode, index);
      let removeLength = 0;
      for (let i = index; i < index + removeCount; i += 1) {
        const child = parentNode.children[i];
        if (child) removeLength += isElementNode(child) ? 1 : child.text.length;
      }
      if (removeLength > 0) {
        this.v4Steps.push({
          length: removeLength,
          offset,
          op: 'delete_text',
          target: parentId,
        });
      }
      let cursor = offset;
      for (let k = 0; k < children.length; k += 1) {
        const child = getDefined(children[k]);
        if (isElementNode(child)) {
          const prepared = this.assignV4Placeholders(
            root,
            [...path, index + k],
            cloneJson(child)
          ) as JsonElementNode;
          this.v4Steps.push({
            node: prepared,
            op: 'insert_node',
            to: { id: parentId, offset: cursor },
          });
          cursor += 1;
        } else if (child.text.length > 0) {
          const marks = textLeafMarks(child);
          this.v4Steps.push({
            ...(marks ? { marks } : {}),
            offset: cursor,
            op: 'insert_text',
            target: parentId,
            text: child.text,
          });
          cursor += child.text.length;
        } else if (
          children.length === 1 &&
          index === 0 &&
          removeCount === parentNode.children.length
        ) {
          const prevMarks =
            removeLength === 0 &&
            parentNode.children.length === 1 &&
            parentNode.children[0] &&
            isTextNode(parentNode.children[0])
              ? (textLeafMarks(parentNode.children[0]) ?? {})
              : {};
          const parentCtx = getDocumentPropertyContext(
            document,
            path,
            root === 'main' ? null : root
          );
          const leafCtx = Object.freeze({
            ancestors: parentCtx.ancestors,
            parent: parentCtx.type,
            path: Object.freeze([...path, 0]),
            placement: 'text' as const,
            root: parentCtx.root,
            type: parentCtx.type,
          });
          const delta = propDeltaBetween(
            prevMarks,
            textLeafMarks(child) ?? {},
            (key) => this.isSetValued(child, key, leafCtx)
          );
          if (!isEmptyPropDelta(delta)) {
            this.v4Steps.push({
              ...delta,
              length: 0,
              offset: 0,
              op: 'format_text',
              target: parentId,
            });
          }
        }
      }
      return;
    }

    for (let i = 0; i < removeCount; i += 1) {
      const removed =
        parentNode === null
          ? document.child(index + i)
          : isElementNode(parentNode)
            ? parentNode.children[index + i]
            : undefined;
      const removedId = idOf(removed);
      if (!removedId) {
        this.invalidateV4();
        return;
      }
      this.v4Steps.push({ id: removedId, op: 'remove_node' });
    }
    for (let k = 0; k < children.length; k += 1) {
      const child = getDefined(children[k]);
      if (!isElementNode(child)) {
        this.invalidateV4();
        return;
      }
      const prepared = this.assignV4Placeholders(
        root,
        [...path, index + k],
        cloneJson(child)
      ) as JsonElementNode;
      this.v4Steps.push({
        node: prepared,
        op: 'insert_node',
        to:
          parentId === null
            ? { index: index + k, root }
            : { id: parentId, index: index + k },
      });
    }
  }

  private emitV4ScopedSliceDiff(
    beforeDoc: DocumentIndex,
    afterDoc: DocumentIndex,
    root: string,
    startBlock: number,
    beforeEnd: number,
    afterEnd: number,
    preIdPatches?: readonly ResolvedPendingId[],
    rejectRemovedInsertedIds = false
  ): boolean {
    if (this.v4Steps === null) return false;
    const clampedStart = Math.max(0, startBlock);
    const beforeSlice = sliceRootChildren(
      beforeDoc,
      clampedStart,
      Math.max(clampedStart, Math.min(beforeDoc.size, beforeEnd))
    );
    const afterSlice = sliceRootChildren(
      afterDoc,
      clampedStart,
      Math.max(clampedStart, Math.min(afterDoc.size, afterEnd))
    );
    let prefix = 0;
    const shorter = Math.min(beforeSlice.length, afterSlice.length);
    while (
      prefix < shorter &&
      (beforeSlice[prefix] === afterSlice[prefix] ||
        jsonEqual(beforeSlice[prefix], afterSlice[prefix]))
    ) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < shorter - prefix &&
      (beforeSlice[beforeSlice.length - 1 - suffix] ===
        afterSlice[afterSlice.length - 1 - suffix] ||
        jsonEqual(
          beforeSlice[beforeSlice.length - 1 - suffix],
          afterSlice[afterSlice.length - 1 - suffix]
        ))
    ) {
      suffix += 1;
    }
    const offset = clampedStart + prefix;
    let trimmedBefore: readonly JsonNode[] = beforeSlice.slice(
      prefix,
      beforeSlice.length - suffix
    );
    const trimmedAfter = afterSlice.slice(prefix, afterSlice.length - suffix);
    if (trimmedBefore.length === 0 && trimmedAfter.length === 0) return true;

    if (preIdPatches?.length) {
      for (const patch of preIdPatches) {
        if (patch.root !== root || patch.path.length === 0) continue;
        const relTop = getDefined(patch.path[0]) - offset;
        if (relTop >= 0 && relTop < trimmedBefore.length) {
          trimmedBefore = patchNodeIdAtPath(
            trimmedBefore,
            [relTop, ...patch.path.slice(1)],
            patch.id
          );
        }
      }
    }
    if (hasMissingOrDuplicateElementId(trimmedBefore)) {
      this.invalidateV4();
      return false;
    }
    if (this.v4Steps.length > 0) {
      const textStreamIds = collectRecordedTextStreamIds(this.v4Steps);
      if (textStreamIds.size > 0) {
        trimmedBefore = normalizeRecordedTextStreams(
          trimmedBefore,
          textStreamIds
        );
        if (jsonEqual(trimmedBefore, trimmedAfter)) return true;
      }
    }

    const preparedAfter = trimmedAfter.map((node, i) =>
      this.assignV4Placeholders(root, [offset + i], node)
    );
    const wrapRoot = (nodes: readonly JsonNode[]): JsonEditorValue =>
      root === 'main'
        ? { children: nodes }
        : { children: [], roots: { [root]: nodes } };
    const { isSetValued } = this;
    const scopedIsSetValued: DocumentSetPropertyResolver = (node, key, ctx) =>
      offset === 0 || !ctx.path?.length
        ? isSetValued(node, key, ctx)
        : isSetValued(node, key, {
            ...ctx,
            path: [getDefined(ctx.path[0]) + offset, ...ctx.path.slice(1)],
          });
    try {
      const extracted = extractV4Between(
        wrapRoot(trimmedBefore),
        wrapRoot(preparedAfter),
        {
          isSetValued: scopedIsSetValued,
        }
      );
      if (rejectRemovedInsertedIds) {
        const introduced = collectIntroducedIdsOfSteps(this.v4Steps);
        if (
          extracted.some(
            (step) => step.op === 'remove_node' && introduced.has(step.id)
          )
        ) {
          return false;
        }
      }
      if (extracted.length > 0) {
        if (root !== 'main' && preparedAfter.length > 0) {
          this.ensureV4RootExists(root);
        }
        for (const step of extracted) {
          this.v4Steps.push(shiftRootPlace(step, root, offset));
        }
        this.v4HeuristicCount += 1;
      }
      return true;
    } catch {
      this.invalidateV4();
      return false;
    }
  }

  private emitV4RootChangeRepair(
    root: string,
    rootChange: RootChange,
    beforeDoc: DocumentIndex,
    afterDoc: DocumentIndex,
    preIdPatches?: readonly ResolvedPendingId[],
    rejectRemovedInsertedIds = false
  ): boolean {
    if (this.v4Steps === null) return false;
    if (rootChange.empty) return true;
    if (beforeDoc.size === 0 || afterDoc.size === 0) {
      return this.emitV4ScopedSliceDiff(
        beforeDoc,
        afterDoc,
        root,
        0,
        beforeDoc.size,
        afterDoc.size,
        preIdPatches,
        rejectRemovedInsertedIds
      );
    }
    let minBefore = beforeDoc.size;
    let maxBefore = -1;
    let minAfter = afterDoc.size;
    let maxAfter = -1;
    const recordRange = (
      doc: DocumentIndex,
      from: number,
      to: number,
      onIdx: (idx: number) => void
    ) => {
      for (const { path } of doc.nodeRangesTouching(from, to)) {
        if (path.length > 0) onIdx(getDefined(path[0]));
      }
      for (const pos of [from, to]) {
        const b = doc.childBoundaryAt(pos);
        if (!b) continue;
        if (b.parentPath.length > 0) onIdx(getDefined(b.parentPath[0]));
        else {
          if (b.index < doc.size) onIdx(b.index);
          if (b.index > 0) onIdx(b.index - 1);
        }
      }
    };
    rootChange.iterChangedRanges((fromA, toA, fromB, toB) => {
      recordRange(beforeDoc, fromA, toA, (i) => {
        if (i < minBefore) minBefore = i;
        if (i > maxBefore) maxBefore = i;
      });
      recordRange(afterDoc, fromB, toB, (i) => {
        if (i < minAfter) minAfter = i;
        if (i > maxAfter) maxAfter = i;
      });
    });
    if (maxBefore < 0 && maxAfter < 0) return true;
    const startBlock = Math.max(
      0,
      Math.min(
        maxBefore >= 0 ? minBefore : minAfter,
        maxAfter >= 0 ? minAfter : minBefore
      )
    );
    const rawBeforeEnd =
      maxBefore >= 0 ? Math.min(beforeDoc.size, maxBefore + 1) : startBlock;
    const rawAfterEnd =
      maxAfter >= 0 ? Math.min(afterDoc.size, maxAfter + 1) : startBlock;
    const unchangedSuffix = Math.max(
      0,
      Math.min(beforeDoc.size - rawBeforeEnd, afterDoc.size - rawAfterEnd)
    );
    return this.emitV4ScopedSliceDiff(
      beforeDoc,
      afterDoc,
      root,
      startBlock,
      beforeDoc.size - unchangedSuffix,
      afterDoc.size - unchangedSuffix,
      preIdPatches,
      rejectRemovedInsertedIds
    );
  }

  private resolveMissingElementIdFillsV4(
    filledPaths: readonly MissingElementIdFill[]
  ) {
    const resolved = this.resolveAllV4PendingIds();
    if (!resolved) return;
    if (
      filledPaths.some(
        (f) =>
          !resolved.some((e) => e.root === f.root && pathsEqual(e.path, f.path))
      )
    ) {
      this.invalidateV4();
    }
  }

  private applyCanonicalPropertyUpdatesV4(
    updates: CanonicalPropertyUpdates,
    indexedBefore: ReadonlyMap<string, DocumentIndex>,
    indexedAfter: ReadonlyMap<string, DocumentIndex>
  ) {
    this.resolveMissingElementIdFillsV4(updates.idFills);
    if (this.v4Steps === null) return;
    for (const { path, root } of updates.propUpdates) {
      if (this.v4Steps === null) return;
      const beforeDoc = indexedBefore.get(root);
      const afterDoc = indexedAfter.get(root);

      if (!beforeDoc || !afterDoc) {
        this.invalidateV4();
        return;
      }
      const beforeNode = beforeDoc.node(path);
      const afterNode = afterDoc.node(path);

      this.emitV4SetNode(
        beforeDoc,
        root,
        path,
        nodeProps(afterNode),
        nodeProps(beforeNode),
        undefined,
        nodeProps(afterNode)
      );
    }
  }

  private syncExternalV4Change(
    change: DocumentChange,
    indexedBefore: ReadonlyMap<string, DocumentIndex>,
    indexedAfter: ReadonlyMap<string, DocumentIndex>
  ) {
    if (change.empty || this.v4Steps === null) return;
    const carriedSteps =
      getAttachedV4Steps(change) ??
      (hasAuthoritativeV4Source(change)
        ? getAuthoritativeV4Steps(change)
        : null);

    if (carriedSteps) {
      this.appendRawV4(carriedSteps);
      if (!hasAuthoritativeV4Source(change)) {
        this.v4HeuristicCount += 1;
      }
      return;
    }
    const v4Src = getDocumentChangeV4Source(change);
    const isNonAuthoritativeV4 =
      hasV4StepsSource(change) &&
      !hasAuthoritativeV4Source(change) &&
      !(v4Src.kind === 'snapshot' && v4Src.fromBuilder === false);
    const propUpdates = collectCanonicalPropertyUpdates(change, indexedBefore);
    if (propUpdates) {
      this.applyCanonicalPropertyUpdatesV4(
        propUpdates,
        indexedBefore,
        indexedAfter
      );
      if (isNonAuthoritativeV4) {
        this.v4HeuristicCount += 1;
      }
      return;
    }
    if (
      change.createRoots.size > 0 &&
      change.deleteRoots.size === 0 &&
      getInternalDocumentChangeRecords(change).size === 0 &&
      [...getInternalDocumentChangeEntries(change)].every(([root]) =>
        change.createRoots.has(root)
      )
    ) {
      for (const root of change.createRoots) {
        this.emitV4CreateRoot(
          root,
          (indexedAfter.get(root) ?? this.getIndex(root)).value
        );
      }
      if (isNonAuthoritativeV4) {
        this.v4HeuristicCount += 1;
      }
      return;
    }
    this.invalidateV4();
  }

  /** Append-only step change log for `draft-track` (survives cancel-out resets). @internal */
  get draftTrackStepChanges(): readonly DocumentChange[] {
    return this.draftTrackStepChangesLog;
  }

  /** Monotonic epoch incremented only when `resume()` rewrites draft history. @internal */
  get draftTrackResetEpoch(): number {
    return this.draftTrackResetEpochCounter;
  }

  /** Monotonic O(1) counter incremented whenever a non-empty step lands. @internal */
  get changeRevision(): number {
    return this.changeRevisionCounter;
  }

  /** Restore a baseline revision when replacing an empty builder with no change. @internal */
  restoreChangeRevision(revision: number): void {
    this.changeRevisionCounter = revision;
  }

  /** Composed change prior to the latest appended step (for settlement splits). @internal */
  changeBeforeLastStep(): DocumentChange {
    const base =
      this.pendingAccumulated.length > 0
        ? this.accumulated
        : (this.lastFlushedBeforeStep?.accumulated ?? this.accumulated);
    const pending =
      this.pendingAccumulated.length > 0
        ? this.pendingAccumulated
        : (this.lastFlushedBeforeStep?.pending ?? []);

    if (pending.length <= 1) return base;

    const prior = pending.slice(0, -1);
    const list = base.empty ? prior : [base, ...prior];

    return composeChangesBalanced(list, this.source);
  }

  private hasAccumulated() {
    return !this.accumulated.empty || this.pendingAccumulated.length > 0;
  }

  private getAccumulated() {
    if (this.pendingAccumulated.length === 0) return this.accumulated;

    const priorAccumulated = this.accumulated;
    const priorPending = this.pendingAccumulated;
    const list = priorAccumulated.empty
      ? priorPending
      : [priorAccumulated, ...priorPending];

    this.pendingAccumulated = [];
    this.accumulated = composeChangesBalanced(list, this.source);
    this.lastFlushedBeforeStep = {
      accumulated: priorAccumulated,
      pending: priorPending,
    };

    return this.accumulated;
  }

  private appendAccumulated(change: DocumentChange) {
    if (change.empty) return;

    if (hasRootLifecycle(change)) {
      this.cursor.projectionMark.hasRootLifecycle = true;
    }
    this.lastFlushedBeforeStep = null;
    nextChangeRevision += 1;
    this.changeRevisionCounter = nextChangeRevision;
    this.pendingAccumulated.push(change);
  }

  private getSinceValidated() {
    const { validationCursor } = this.cursor;

    if (
      !validationCursor.sinceValidated ||
      validationCursor.pendingSinceValidated.length === 0
    ) {
      return validationCursor.sinceValidated;
    }

    const { before, change, indexedBefore } = validationCursor.sinceValidated;
    const list = change.empty
      ? validationCursor.pendingSinceValidated
      : [change, ...validationCursor.pendingSinceValidated];

    validationCursor.pendingSinceValidated = [];
    validationCursor.sinceValidated = Object.freeze({
      before,
      change: composeChangesBalanced(list, before),
      indexedBefore,
    });

    return validationCursor.sinceValidated;
  }

  /** Canonical steps retain movement identity lost by composition. @internal */
  get steps(): readonly DocumentChange[] {
    return this.appliedSteps.map((step) => step.change);
  }

  /** @internal */
  get draftSteps(): readonly DraftStep[] {
    return this.appliedSteps;
  }

  /** @internal */
  completedTextDeletion(): CompletedTextDeletion | null {
    const split =
      this.appliedSteps.findLastIndex((step) => step.origin !== 'canonical') +
      1;

    if (split === 0 || split === this.appliedSteps.length) return null;

    const own = this.appliedSteps.slice(0, split);

    if (
      own.some(
        ({ change }) =>
          change.createRoots.size > 0 || change.deleteRoots.size > 0
      )
    ) {
      return null;
    }

    const change = own.reduce<DocumentChange>(
      (composed, step) => composed.compose(step.change),
      DocumentChange.empty
    );
    const [root, ...otherRoots] = getInternalDocumentChangeRootKeys(change);

    if (!root || otherRoots.length > 0) return null;

    const before = own
      .find((step) => step.indexedBefore.has(root))
      ?.indexedBefore.get(root);

    if (!before) return null;

    const range = getInternalDocumentRootChange(change, root)?.pureDeletionOn(
      before
    );

    if (!range) return null;

    const leaf = before
      .nodeRangesTouching(range[0], range[1])
      .find(
        (node) =>
          node.kind === 'text' &&
          node.contentFrom === range[0] &&
          node.contentTo === range[1]
      );

    return leaf
      ? Object.freeze({
          fromBefore: range[0],
          pathBefore: leaf.path,
          root,
          toBefore: range[1],
        })
      : null;
  }

  /** @internal */
  get recordsRelocations() {
    return this.tracksPlaces;
  }

  /**
   * Capture a lightweight in-place rollback token without composing pending
   * steps or materializing indexes.
   *
   * @internal
   */
  captureRollback(): DraftRollbackToken {
    const {
      heuristicMark,
      pastMutationMark,
      projectionMark,
      recordMark,
      stepCount,
      validationCursor,
    } = this.cursor;

    return {
      accumulated: this.accumulated,
      appliedSteps: this.appliedSteps.slice(),
      changeRevision: this.changeRevisionCounter,
      current: this.current,
      cursor: {
        heuristicMark,
        pastMutationMark,
        projectionMark: { ...projectionMark },
        recordMark,
        stepCount,
        validationCursor: {
          canonical: validationCursor.canonical,
          orderedPrefixEvents:
            validationCursor.orderedPrefixEvents.size > 0
              ? new Map(
                  [...validationCursor.orderedPrefixEvents].map(
                    ([root, list]) => [root, [...list]]
                  )
                )
              : null,
          pendingSinceValidated:
            validationCursor.pendingSinceValidated.length > 0
              ? validationCursor.pendingSinceValidated.slice()
              : [],
          sinceValidated: validationCursor.sinceValidated,
          validationPending: validationCursor.validationPending,
        },
      },
      draftTrackStepChanges: this.draftTrackStepChangesLog.slice(),
      indexes: new Map(this.indexes),
      lastFlushedBeforeStep: this.lastFlushedBeforeStep
        ? {
            accumulated: this.lastFlushedBeforeStep.accumulated,
            pending: [...this.lastFlushedBeforeStep.pending],
          }
        : null,
      pendingAccumulated:
        this.pendingAccumulated.length > 0
          ? this.pendingAccumulated.slice()
          : [],
      stepComposition: this.stepComposition,
      stepMove: this.stepMove,
      stepOrigin: this.stepOrigin,
      stepSource: this.stepSource,
      v4: this.snapshotV4State(),
    };
  }

  /**
   * Rewind this draft in place to a previously captured rollback token.
   *
   * @internal
   */
  restoreRollback(token: DraftRollbackToken): void {
    this.accumulated = token.accumulated;
    this.pendingAccumulated = token.pendingAccumulated.slice();
    this.lastFlushedBeforeStep = token.lastFlushedBeforeStep
      ? {
          accumulated: token.lastFlushedBeforeStep.accumulated,
          pending: [...token.lastFlushedBeforeStep.pending],
        }
      : null;
    this.current = token.current;
    this.indexes.clear();
    for (const [root, index] of token.indexes) {
      this.indexes.set(root, index);
    }
    this.appliedSteps.length = 0;
    this.appliedSteps.push(...token.appliedSteps);
    this.draftTrackStepChangesLog.length = 0;
    this.draftTrackStepChangesLog.push(...token.draftTrackStepChanges);
    this.draftTrackResetEpochCounter += 1;
    this.changeRevisionCounter = token.changeRevision;
    this.stepComposition = token.stepComposition;
    this.stepMove = token.stepMove;
    this.stepOrigin = token.stepOrigin;
    this.stepSource = token.stepSource;
    this.cursor = {
      heuristicMark: token.cursor.heuristicMark,
      pastMutationMark: token.cursor.pastMutationMark,
      projectionMark: { ...token.cursor.projectionMark },
      recordMark: token.cursor.recordMark,
      stepCount: token.cursor.stepCount,
      validationCursor: {
        canonical: token.cursor.validationCursor.canonical,
        orderedPrefixEvents: token.cursor.validationCursor.orderedPrefixEvents
          ? new Map(
              [...token.cursor.validationCursor.orderedPrefixEvents].map(
                ([root, list]) => [root, [...list]]
              )
            )
          : new Map(),
        pendingSinceValidated:
          token.cursor.validationCursor.pendingSinceValidated.slice(),
        sinceValidated: token.cursor.validationCursor.sinceValidated,
        validationPending: token.cursor.validationCursor.validationPending,
      },
    };
    this.restoreV4State(token.v4);
  }

  /** @internal */
  checkpoint(): DraftCheckpoint {
    const {
      heuristicMark,
      pastMutationMark,
      projectionMark,
      recordMark,
      stepCount,
      validationCursor,
    } = this.cursor;

    const change = this.getAccumulated();

    return {
      change,
      changeRevision: this.changeRevisionCounter,
      cursor: {
        heuristicMark,
        pastMutationMark,
        projectionMark: { ...projectionMark },
        recordMark,
        stepCount,
        validationCursor: {
          canonical: validationCursor.canonical,
          orderedPrefixEvents: new Map(
            [...validationCursor.orderedPrefixEvents].map(([root, list]) => [
              root,
              [...list],
            ])
          ),
          sinceValidated: this.getSinceValidated(),
          validationPending: validationCursor.validationPending,
        },
      },
      indexedAfter: this.indexedAfter(),
      lastFlushedBeforeStep: this.lastFlushedBeforeStep
        ? {
            accumulated: this.lastFlushedBeforeStep.accumulated,
            pending: [...this.lastFlushedBeforeStep.pending],
          }
        : null,
      steps: [...this.appliedSteps],
      v4: this.snapshotV4State(),
    };
  }

  /** @internal */
  resume(checkpoint: DraftCheckpoint): DocumentChangeStep | null {
    const step = checkpoint.change.empty
      ? null
      : this.apply(checkpoint.change, {
          indexedAfter: checkpoint.indexedAfter,
          v4Recorded: 'skip',
        });

    this.accumulated = checkpoint.change;
    this.pendingAccumulated = [];
    this.lastFlushedBeforeStep = checkpoint.lastFlushedBeforeStep
      ? {
          accumulated: checkpoint.lastFlushedBeforeStep.accumulated,
          pending: [...checkpoint.lastFlushedBeforeStep.pending],
        }
      : null;
    this.appliedSteps.length = 0;
    this.appliedSteps.push(...checkpoint.steps);
    this.draftTrackStepChangesLog.length = 0;
    for (const s of checkpoint.steps) {
      this.draftTrackStepChangesLog.push(s.change);
    }
    this.draftTrackResetEpochCounter += 1;
    this.changeRevisionCounter = checkpoint.changeRevision;
    this.cursor = {
      heuristicMark: checkpoint.cursor.heuristicMark,
      pastMutationMark: checkpoint.cursor.pastMutationMark,
      projectionMark: { ...checkpoint.cursor.projectionMark },
      recordMark: checkpoint.cursor.recordMark,
      stepCount: checkpoint.cursor.stepCount,
      validationCursor: {
        canonical: checkpoint.cursor.validationCursor.canonical,
        orderedPrefixEvents: new Map(
          [...checkpoint.cursor.validationCursor.orderedPrefixEvents].map(
            ([root, list]) => [root, [...list]]
          )
        ),
        pendingSinceValidated: [],
        sinceValidated: checkpoint.cursor.validationCursor.sinceValidated,
        validationPending: checkpoint.cursor.validationCursor.validationPending,
      },
    };
    this.restoreV4State(checkpoint.v4);

    return step;
  }

  /** @internal */
  stepsSince(checkpoint: DraftCheckpoint | undefined): readonly DraftStep[] {
    return this.appliedSteps.slice(checkpoint?.cursor.stepCount ?? 0);
  }

  /**
   * Start a recording span after the steps applied so far, such as a recorded
   * change, which already decided every value it carried.
   *
   * @internal
   */
  beginSpan() {
    this.cursor.projectionMark.spanStart = this.cursor.stepCount;
  }

  private originOf(origin: DraftStepOrigin | undefined): DraftStepOrigin {
    return origin && UNSCOPED_ORIGINS.has(origin)
      ? origin
      : (this.stepOrigin ?? origin ?? 'change');
  }

  /** Label the steps `run` applies, such as a wrap built as a replacement. @internal */
  withOrigin<T>(origin: DraftStepOrigin, run: () => T): T {
    const previous = this.stepOrigin;

    this.stepOrigin = origin;
    try {
      return run();
    } finally {
      this.stepOrigin = previous;
    }
  }

  /** @internal */
  withSource<T>(source: DraftStepSource, run: () => T): T {
    const previous = this.stepSource;

    this.stepSource = source;
    try {
      return run();
    } finally {
      this.stepSource = previous;
    }
  }

  /** Tag the steps `run` applies as a composition's claimed write. @internal */
  withComposition<T>(stamp: CompositionStamp, run: () => T): T {
    const previous = this.stepComposition;

    this.stepComposition = stamp;
    try {
      return run();
    } finally {
      this.stepComposition = previous;
    }
  }

  private composed(step: DraftStep): DraftStep {
    return this.stepComposition && !step.composition
      ? { ...step, composition: this.stepComposition }
      : step;
  }

  private land(step: DraftStep) {
    this.appliedSteps.push(step);
    this.draftTrackStepChangesLog.push(step.change);
    this.cursor.stepCount = this.appliedSteps.length;
  }

  /** @internal */
  withMove<T>(move: DraftStepMove, run: () => T): T {
    const previous = this.stepMove;

    this.stepMove = move;
    try {
      return run();
    } finally {
      this.stepMove = previous;
    }
  }

  get value() {
    return this.current;
  }

  /**
   * Reuse the builder's canonical indexes for publication.
   *
   * @internal
   */
  indexedAfter(change: DocumentChange = this.getAccumulated()) {
    const result = new Map<string, DocumentIndex>();

    for (const [root] of getInternalDocumentChangeEntries(change)) {
      if (!change.deleteRoots.has(root)) result.set(root, this.getIndex(root));
    }
    for (const root of change.createRoots) {
      result.set(root, this.getIndex(root));
    }

    return result;
  }

  /**
   * Fork the current draft while sharing its immutable indexes.
   *
   * @internal
   */
  fork(options: Readonly<{ validation?: 'defer-to-parent' | 'inherit' }> = {}) {
    const fork = new ChangeDraft(this.current, {
      assertCanonical: this.assertCanonical,
      adoptCanonicalBaseline: this.adoptCanonicalBaseline,
      construct: this.construct,
      indexConstructedRoot: this.indexConstructedRoot,
      isSetValued: this.isSetValued,
      preparationAuthority: this.preparationAuthority,
      preparationRevision: this.preparationRevision,
      recordV4: this.recordV4,
      trackChanges: this.trackChanges,
      tracksPlaces: this.tracksPlaces,
      tracksPrefixEvents: this.tracksPrefixEvents,
      view: this.view,
      checkConstructed: this.checkConstructed,
      ...(options.validation === 'defer-to-parent'
        ? {}
        : {
            validate: this.validate,
            validateConstructed: this.validateConstructed,
            validateRecordsOnlyChange: this.validateRecordsOnlyChange,
          }),
    });

    for (const [root, index] of this.indexes) {
      fork.indexes.set(root, index);
      fork.sourceIndexes.set(root, index);
    }
    fork.cursor.validationCursor.canonical =
      this.cursor.validationCursor.canonical;
    fork.cursor.validationCursor.validationPending =
      this.cursor.validationCursor.validationPending;
    return fork;
  }

  check() {
    if (!this.getAccumulated().empty) {
      this.checkConstructed?.(this.validationInput());
    }
  }

  /**
   * Require the parent transaction to validate an adopted canonical draft.
   *
   * @internal
   */
  requireValidation() {
    if (this.hasAccumulated()) {
      this.cursor.validationCursor.validationPending = true;
    }
  }

  /**
   * Capture the finalized draft behind an opaque token.
   *
   * @internal
   */
  prepare(
    change: DocumentChange = this.classify(),
    options: Readonly<{ classify?: boolean }> = {}
  ): object {
    if (!this.cursor.validationCursor.canonical) {
      throw new Error('Cannot prepare a non-canonical document draft.');
    }
    const classifiedChange =
      options.classify === false ? change : this.classify(change);
    const indexedAfter = new Map<string, DocumentIndex>();
    const indexedBefore = new Map<string, DocumentIndex>();

    for (const [root] of getInternalDocumentChangeEntries(classifiedChange)) {
      indexedBefore.set(root, this.getSourceIndex(root));
      indexedAfter.set(
        root,
        classifiedChange.deleteRoots.has(root)
          ? DocumentIndex.fromValue([])
          : this.getIndex(root)
      );
    }

    const recordedSteps = this.snapshotV4Steps();
    const frozenRecordedSteps =
      recordedSteps !== null ? Object.freeze(recordedSteps.slice()) : null;
    const preparedChange = classifiedChange.empty
      ? classifiedChange
      : withDocumentChangeV4(
          classifiedChange,
          this.buildAccumulatedV4Source(classifiedChange, frozenRecordedSteps)
        );
    const runtimeCandidates =
      this.runtimeCandidatesByChange.get(classifiedChange) ?? new Map();

    if (preparedChange !== classifiedChange) {
      this.runtimeCandidatesByChange.set(preparedChange, runtimeCandidates);
    }

    const token = Object.freeze({});

    PREPARED_DOCUMENT_CHANGES.set(
      token,
      Object.freeze({
        after: this.current,
        authority: this.preparationAuthority,
        before: this.source,
        canonical: this.cursor.validationCursor.canonical,
        change: preparedChange,
        steps: Object.freeze([...this.appliedSteps]),
        indexedAfter,
        indexedBefore,
        indexes: new Map(this.indexes),
        revision: this.preparationRevision?.(),
        runtimeCandidates,
        v4Steps: frozenRecordedSteps,
      })
    );

    return token;
  }

  /**
   * Adopt a trusted prepared fork without replaying its changes.
   *
   * @internal
   */
  adopt(prepared: object): DocumentChangeStep | null {
    const payload = PREPARED_DOCUMENT_CHANGES.get(prepared);

    if (
      !payload ||
      payload.authority !== this.preparationAuthority ||
      payload.before !== this.current ||
      !payload.canonical ||
      payload.revision !== this.preparationRevision?.()
    ) {
      return null;
    }

    const before = this.current;
    const wasEmpty = !this.hasAccumulated();

    for (const [root, index] of payload.indexes) {
      this.indexes.set(root, index);
    }
    for (const root of payload.change.deleteRoots) {
      this.indexes.delete(root);
    }

    this.appendAccumulated(payload.change);
    this.composeSinceValidated(payload.change);
    for (const step of payload.steps) {
      if (!this.stepMove || step.move) {
        this.land(this.composed(step));
        continue;
      }
      this.land(
        this.composed({
          ...step,
          move: this.stepMove,
        })
      );
    }
    if (wasEmpty) {
      this.runtimeCandidatesByChange.set(
        payload.change,
        payload.runtimeCandidates
      );
    }
    if (this.v4Steps !== null) {
      const authoritativePayload = hasAuthoritativeV4Source(payload.change);
      const materializedSteps = authoritativePayload
        ? getAttachedV4Steps(payload.change)
        : null;
      const adoptedSteps = materializedSteps ?? payload.v4Steps;

      if (adoptedSteps !== null) {
        this.appendRawV4(adoptedSteps);
        if (!authoritativePayload) {
          this.v4HeuristicCount += 1;
        }
      } else {
        this.invalidateV4();
      }
    }
    this.syncV4CursorMarks();
    this.current = payload.after;

    return Object.freeze({
      after: payload.after,
      before,
      change: payload.change,
      indexedAfter: payload.indexedAfter,
      indexedBefore: payload.indexedBefore,
      runtimeCandidates: payload.runtimeCandidates,
    });
  }

  /** Classify a transaction-wide change against cached source/current indexes. */
  classify(change: DocumentChange = this.getAccumulated()) {
    const cachedRuntimeCandidates = this.runtimeCandidatesByChange.get(change);

    if (cachedRuntimeCandidates && isClassified(change)) {
      if (change.empty || change !== this.accumulated) return change;
      const updated = this.syncAccumulatedV4(change);

      if (updated !== change) {
        this.accumulated = updated;
      }

      return updated;
    }

    const classifications = new Map<string, DocumentChangeRootClassification>();
    const runtimeCandidates = new Map<
      string,
      readonly DocumentChangeRuntimeCandidate[]
    >();

    for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
      const classified = classifyRootChangeWithRuntimeCandidates(
        rootChange,
        this.getSourceIndex(root),
        this.getIndex(root)
      );

      classifications.set(root, classified.classification);
      runtimeCandidates.set(root, classified.runtimeCandidates);
    }

    const v4 = change.empty
      ? getDocumentChangeV4Source(change)
      : change === this.accumulated
        ? this.buildAccumulatedV4Source(change)
        : getDocumentChangeV4Source(change);
    const classifiedChange = createInternalDocumentChange(
      new Map(getInternalDocumentChangeEntries(change)),
      {
        classifications,
        createRoots: change.createRoots,
        deleteRoots: change.deleteRoots,
        records: getInternalDocumentChangeRecords(change),
        v4,
      }
    );

    this.runtimeCandidatesByChange.set(
      classifiedChange,
      freezeReadonlyMap(runtimeCandidates)
    );

    return classifiedChange;
  }

  private resetV4Recording(clearPlaceholderSeq: boolean) {
    this.v4Steps = [];
    this.v4Pending = [];
    if (clearPlaceholderSeq) this.v4PlaceholderSeq = 0;
    this.v4DeletedRoots.clear();
    this.v4HeuristicCount = 0;
    if (clearPlaceholderSeq) this.v4PastMutationCount = 0;
    else this.v4PastMutationCount += 1;
  }

  private runValidation(
    after: JsonEditorValue,
    accumulated: DocumentChange,
    indexedAfter: ReadonlyMap<string, DocumentIndex>,
    indexedBefore: ReadonlyMap<string, DocumentIndex>
  ) {
    if (this.validateConstructed) {
      if (this.validate && this.hasUnindexedRootChange(after, indexedAfter)) {
        this.validate(after, accumulated);
      } else {
        this.validateConstructed({
          after,
          before: this.source,
          change: accumulated,
          indexedAfter,
          indexedBefore,
        });
      }
    } else {
      this.validate?.(after, accumulated);
    }
  }

  private commitAppliedStep(
    params: Readonly<{
      before: JsonEditorValue;
      change: DocumentChange;
      current: JsonEditorValue;
      drops?: readonly CarriedDrop[];
      fit?: DraftStep['fit'];
      indexedAfter: Map<string, DocumentIndex>;
      indexedBefore: Map<string, DocumentIndex>;
      internalMove?: boolean;
      origin?: DraftStepOrigin;
      relocations?: readonly Relocation[];
      runtimeCandidates: ReadonlyMap<
        string,
        readonly DocumentChangeRuntimeCandidate[]
      >;
      syncV4Source?: DocumentChange | null;
      trackRuntimeCandidates?: boolean;
    }>
  ): DocumentChangeStep {
    const {
      before,
      change,
      current,
      drops,
      fit,
      indexedAfter,
      indexedBefore,
      internalMove,
      origin,
      relocations,
      runtimeCandidates,
      syncV4Source,
      trackRuntimeCandidates = true,
    } = params;

    if (trackRuntimeCandidates) {
      this.runtimeCandidatesByChange.set(change, runtimeCandidates);
    }
    for (const [root, after] of indexedAfter) this.indexes.set(root, after);
    for (const root of change.deleteRoots) this.indexes.delete(root);

    if (this.trackChanges) {
      this.appendAccumulated(change);
      this.composeSinceValidated(change);
      if (!change.empty) {
        const trackedRelocations = this.recordsRelocations
          ? relocations
          : undefined;

        this.land(
          this.composed({
            change,
            indexedAfter,
            indexedBefore,
            move: this.stepMove,
            origin: this.originOf(origin),
            source: this.stepSource,
            ...(trackedRelocations?.length
              ? { relocations: trackedRelocations }
              : {}),
            ...(drops?.length ? { drops } : {}),
            ...(fit ? { fit } : {}),
            ...(internalMove ? { internalMove: true } : {}),
          })
        );
        if (relocations !== undefined) {
          countCoreWork('relocations', trackedRelocations?.length ?? 0);
        }
      }
    }
    this.current = current;
    if (syncV4Source) {
      this.syncExternalV4Change(syncV4Source, indexedBefore, indexedAfter);
    }
    this.syncV4CursorMarks();

    return Object.freeze({
      after: current,
      before,
      change,
      indexedAfter,
      indexedBefore,
      runtimeCandidates,
    });
  }

  apply(
    change: DocumentChange,
    options: Readonly<{
      classify?: boolean;
      drops?: readonly CarriedDrop[];
      fit?: DraftStep['fit'];
      indexedAfter?: ReadonlyMap<string, DocumentIndex>;
      internalMove?: boolean;
      origin?: DraftStepOrigin;
      relocations?: readonly Relocation[];
      v4Recorded?: boolean | 'skip';
    }> = {}
  ): DocumentChangeStep {
    const before = this.current;
    const classifications = new Map<string, DocumentChangeRootClassification>();
    const indexedAfter = new Map<string, DocumentIndex>();
    const indexedBefore = new Map<string, DocumentIndex>();
    const runtimeCandidates = new Map<
      string,
      readonly DocumentChangeRuntimeCandidate[]
    >();

    for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
      const beforeRoot = this.getIndex(root);
      const after =
        options.indexedAfter?.get(root) ?? rootChange.apply(beforeRoot);

      if (after.length !== rootChange.newLength) {
        throw new Error(
          `Indexed result for root "${root}" does not match change length.`
        );
      }

      this.indexConstructedRoot?.({
        after,
        before: beforeRoot,
        change: rootChange,
        root,
      });

      if (options.classify !== false) {
        const classified = classifyRootChangeWithRuntimeCandidates(
          rootChange,
          beforeRoot,
          after
        );

        classifications.set(root, classified.classification);
        runtimeCandidates.set(root, classified.runtimeCandidates);
      } else {
        runtimeCandidates.set(root, Object.freeze([]));
      }
      indexedBefore.set(root, beforeRoot);
      indexedAfter.set(root, after);
    }

    const current = applyDocumentChangeWithIndexes(
      change,
      this.current,
      indexedAfter
    );
    let stepV4: V4Source = getDocumentChangeV4Source(change);

    if (!hasAuthoritativeV4Source(change) && !change.empty) {
      const fromStep = this.cursor.recordMark;
      const directSlice =
        options.v4Recorded === true &&
        this.v4Steps !== null &&
        this.v4PastMutationCount === this.cursor.pastMutationMark &&
        fromStep <= this.v4Steps.length
          ? this.v4Steps.slice(fromStep)
          : null;

      if (
        directSlice !== null &&
        (this.v4Pending.length === 0 || !sliceHasPlaceholder(directSlice))
      ) {
        stepV4 = {
          kind:
            this.v4HeuristicCount !== this.cursor.heuristicMark
              ? 'heuristic'
              : 'authoritative',
          steps: this.mergeRegistersIntoSteps(change, directSlice),
        };
      } else if (!hasV4StepsSource(change)) {
        stepV4 = {
          after: current,
          before,
          fromBuilder: options.v4Recorded === true && this.recordV4,
          isSetValued: this.isSetValued,
          kind: 'snapshot',
        };
      }
    }

    const classifiedChange = createInternalDocumentChange(
      new Map(getInternalDocumentChangeEntries(change)),
      {
        classifications,
        createRoots: change.createRoots,
        deleteRoots: change.deleteRoots,
        records: getInternalDocumentChangeRecords(change),
        v4: stepV4,
      }
    );

    for (const root of change.createRoots) {
      if (!indexedAfter.has(root) && !this.indexes.has(root)) {
        const after = valueRootIndex(current, root);
        const beforeRoot = this.getSourceIndex(root);

        indexedAfter.set(root, after);
        indexedBefore.set(root, beforeRoot);
        this.indexConstructedRoot?.({ after, before: beforeRoot, root });
      }
    }

    this.cursor.validationCursor.canonical = false;

    return this.commitAppliedStep({
      before,
      change: classifiedChange,
      current,
      drops: options.drops,
      fit: options.fit,
      indexedAfter,
      indexedBefore,
      internalMove: options.internalMove,
      origin: options.origin,
      relocations: options.relocations,
      runtimeCandidates: freezeReadonlyMap(runtimeCandidates),
      syncV4Source: options.v4Recorded ? null : change,
      trackRuntimeCandidates: options.classify !== false,
    });
  }

  applyCanonical(change: DocumentChange): DocumentChangeStep {
    if (
      this.validateRecordsOnlyChange &&
      this.cursor.validationCursor.canonical &&
      !this.cursor.validationCursor.validationPending &&
      isInternalRecordsOnlyChange(change)
    ) {
      return this.applyRecords(change);
    }
    if (!this.validate && !this.validateConstructed && !this.assertCanonical) {
      const step = this.apply(change);

      this.standValidated();

      return step;
    }

    // A rejected change must not mutate this builder or its owner indexes.
    const candidateBuilder = new ChangeDraft(this.current, {
      isSetValued: this.isSetValued,
    });
    const candidate = candidateBuilder.apply(change);
    const currentAccumulated = this.getAccumulated();
    const accumulated = currentAccumulated.empty
      ? candidate.change
      : currentAccumulated.compose(candidate.change, this.source);

    const indexedAfter = this.validateConstructed
      ? candidateBuilder.indexedAfter(accumulated)
      : new Map<string, DocumentIndex>();
    const indexedBefore = new Map<string, DocumentIndex>();

    for (const root of indexedAfter.keys()) {
      indexedBefore.set(root, this.getSourceIndex(root));
    }
    this.runValidation(
      candidate.after,
      accumulated,
      indexedAfter,
      indexedBefore
    );
    this.assertCanonical?.(candidate.after, accumulated);

    return this.applyTrustedCanonical(candidate.change, {
      indexedAfter: candidate.indexedAfter,
      recordsAfter: getValueRecords(candidate.after),
      runtimeCandidates: candidate.runtimeCandidates,
    });
  }

  applyRecordChange(change: DocumentChange): DocumentChangeStep {
    const bound = bindV4DocumentChange(change, this.current);

    if (
      isInternalRecordsOnlyChange(bound) &&
      (this.validateRecordsOnlyChange ||
        !this.cursor.validationCursor.canonical)
    ) {
      return this.applyRecords(bound);
    }

    return this.applyCanonical(bound);
  }

  applyPropertyWrites(change: DocumentChange): DocumentChangeStep {
    if (
      !this.cursor.validationCursor.canonical ||
      this.cursor.validationCursor.validationPending
    ) {
      return this.apply(change);
    }

    const candidate = new ChangeDraft(this.current, {
      isSetValued: this.isSetValued,
      trackChanges: false,
    }).apply(change);

    this.validateConstructed?.({
      after: candidate.after,
      before: this.current,
      change: candidate.change,
      indexedAfter: candidate.indexedAfter,
      indexedBefore: candidate.indexedBefore,
    });

    return this.applyTrustedCanonical(candidate.change, {
      indexedAfter: candidate.indexedAfter,
      recordsAfter: getValueRecords(candidate.after),
      runtimeCandidates: candidate.runtimeCandidates,
      validated: this.validateConstructed !== undefined,
    });
  }

  private applyRecords(change: DocumentChange): DocumentChangeStep {
    const before = this.current;
    const current = applyDocumentChangeWithIndexes(change, before, NO_INDEXES);

    this.validateRecordsOnlyChange?.(change, current);
    const registerSteps = getV4RecordSteps(change);

    if (registerSteps.length > 0) this.appendRawV4(registerSteps);

    return this.commitAppliedStep({
      before,
      change,
      current,
      indexedAfter: NO_INDEXES as Map<string, DocumentIndex>,
      indexedBefore: NO_INDEXES as Map<string, DocumentIndex>,
      runtimeCandidates: NO_RUNTIME_CANDIDATES,
      syncV4Source: null,
    });
  }

  /**
   * Apply a schema-fitted canonical change without revalidation.
   *
   * @internal
   */
  applyTrustedCanonical(
    change: DocumentChange,
    options: Readonly<{
      fit?: DraftStep['fit'];
      indexedAfter?: ReadonlyMap<string, DocumentIndex>;
      internalMove?: boolean;
      origin?: DraftStepOrigin;
      recordsAfter?: RecordStore;
      runtimeCandidates?: ReadonlyMap<
        string,
        readonly DocumentChangeRuntimeCandidate[]
      >;
      validated?: boolean;
    }> = {}
  ): DocumentChangeStep {
    if (!options.indexedAfter) {
      const step = this.apply(change, {
        classify: false,
        fit: options.fit,
        origin: options.origin,
      });

      this.runtimeCandidatesByChange.set(step.change, step.runtimeCandidates);
      this.standValidated();

      return step;
    }

    const before = this.current;
    const indexedAfter = new Map<string, DocumentIndex>();
    const indexedBefore = new Map<string, DocumentIndex>();
    const runtimeCandidates = new Map<
      string,
      readonly DocumentChangeRuntimeCandidate[]
    >();
    const entries = new Map(getInternalDocumentChangeEntries(change));
    const recordRoot = (
      root: string,
      beforeRoot: DocumentIndex,
      afterRoot: DocumentIndex,
      rootChange?: RootChange
    ) => {
      indexedBefore.set(root, beforeRoot);
      indexedAfter.set(root, afterRoot);
      this.indexConstructedRoot?.({
        after: afterRoot,
        before: beforeRoot,
        change: rootChange,
        root,
      });
      runtimeCandidates.set(
        root,
        options.runtimeCandidates?.get(root) ?? Object.freeze([])
      );
    };

    for (const [root, rootChange] of entries) {
      const beforeRoot = this.getIndex(root);
      const afterRoot = options.indexedAfter.get(root);
      const isDeleted = change.deleteRoots.has(root);

      if (!afterRoot) {
        throw new Error(
          `Missing trusted indexed result for ${isDeleted ? 'deleted' : 'changed'} root "${root}".`
        );
      }
      if (
        rootChange.length !== beforeRoot.length ||
        (isDeleted
          ? rootChange.newLength !== 0 || afterRoot.length !== 0
          : rootChange.newLength !== afterRoot.length)
      ) {
        throw new Error(
          `Trusted ${isDeleted ? 'deletion' : 'indexed result'} for root "${root}" does not match change lengths.`
        );
      }
      recordRoot(root, beforeRoot, afterRoot, rootChange);
    }

    for (const root of change.createRoots) {
      if (root === 'main' || Object.hasOwn(this.current.roots ?? {}, root)) {
        throw new Error(`Cannot create editor root ${root}.`);
      }

      const rootChange = entries.get(root);
      const afterRoot =
        options.indexedAfter.get(root) ?? DocumentIndex.fromValue([]);

      if (
        (rootChange && rootChange.newLength !== afterRoot.length) ||
        (!rootChange && afterRoot.length !== 0)
      ) {
        throw new Error(
          `Trusted indexed result for created root "${root}" does not match its change.`
        );
      }
      recordRoot(root, this.getSourceIndex(root), afterRoot, rootChange);
    }

    for (const root of change.deleteRoots) {
      if (root === 'main' || !Object.hasOwn(this.current.roots ?? {}, root)) {
        throw new Error(`Cannot delete editor root ${root}.`);
      }
      indexedBefore.set(root, this.getIndex(root));
    }

    for (const root of options.indexedAfter.keys()) {
      if (!entries.has(root) && !change.createRoots.has(root)) {
        throw new Error(
          `Trusted indexed result targets unchanged root "${root}".`
        );
      }
    }

    const classifications = new Map<string, DocumentChangeRootClassification>();

    for (const [root] of entries) {
      const classification = getInternalDocumentChangeClassification(
        change,
        root
      );

      if (classification) classifications.set(root, classification);
    }

    const canonicalChange = createInternalDocumentChange(entries, {
      classifications,
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records: getInternalDocumentChangeRecords(change),
      v4: getDocumentChangeV4Source(change),
    });
    const frozenRuntimeCandidates = freezeReadonlyMap(runtimeCandidates);
    const current = applyDocumentChangeWithIndexes(
      canonicalChange,
      this.current,
      indexedAfter,
      options.recordsAfter
    );

    if (change !== canonicalChange) {
      this.runtimeCandidatesByChange.set(change, frozenRuntimeCandidates);
    }

    const step = this.commitAppliedStep({
      before,
      change: canonicalChange,
      current,
      fit: options.fit,
      indexedAfter,
      indexedBefore,
      origin: options.origin,
      runtimeCandidates: frozenRuntimeCandidates,
      syncV4Source: change,
    });

    this.standValidated();
    if (!options.validated) this.adoptCanonicalBaseline?.(current);

    return step;
  }

  /**
   * Construct and, unless `options.validate` is `false`, validate the canonical
   * result of the accumulated draft. Primitive edits may temporarily produce
   * non-canonical structure; only the transaction boundary is a publishable
   * document.
   */
  finalize(
    preparation?: object,
    options: Readonly<{
      classify?: boolean;
      origin?: DraftStepOrigin;
      validate?: boolean;
    }> = {}
  ): DocumentChangeStep | null {
    const { validationCursor } = this.cursor;

    if (
      validationCursor.canonical &&
      (options.validate === false || !validationCursor.validationPending)
    ) {
      return null;
    }

    let constructionChange: DocumentChange | undefined;
    const drops: CarriedDrop[] = [];

    if (!validationCursor.canonical && this.construct) {
      const steps = this.appliedSteps.slice(
        this.cursor.projectionMark.spanStart
      );
      const sinceValidated = this.getSinceValidated();
      const orderedPrefixEvents =
        validationCursor.orderedPrefixEvents.size > 0
          ? new Map(
              [...validationCursor.orderedPrefixEvents].map(([root, list]) => [
                root,
                Object.freeze([...list]),
              ])
            )
          : undefined;
      const input = {
        ...this.validationInput(),
        ...(orderedPrefixEvents ? { orderedPrefixEvents } : {}),
        ...(sinceValidated ? { sinceValidated } : {}),
      };

      constructionChange = this.construct(
        this.tracksPlaces
          ? {
              ...input,
              carried: {
                drops,
                steps,
                view: steps.length > 0 && (this.view?.() ?? false),
              },
            }
          : input,
        preparation
      );
    }
    const classified = isClassified(this.getAccumulated());
    const step =
      constructionChange && !constructionChange.empty
        ? this.apply(constructionChange, {
            ...options,
            drops,
            origin: options.origin ?? 'canonical',
            v4Recorded: 'skip',
          })
        : null;

    this.cursor.projectionMark.spanStart = this.cursor.stepCount;

    if (this.v4Steps !== null) {
      const propUpdates = !step
        ? { idFills: [], propUpdates: [] }
        : constructionChange
          ? collectCanonicalPropertyUpdates(
              constructionChange,
              step.indexedBefore
            )
          : null;
      if (propUpdates) {
        if (step) {
          this.applyCanonicalPropertyUpdatesV4(
            propUpdates,
            step.indexedBefore,
            step.indexedAfter
          );
        } else {
          this.resolveMissingElementIdFillsV4([]);
        }
      } else if (step) {
        const hadPending = this.v4Pending.length > 0;
        const resolvedIds = this.resolveAllV4PendingIds();
        const attachedConstruction =
          constructionChange && hasAuthoritativeV4Source(constructionChange)
            ? (getAttachedV4Steps(constructionChange) ??
              getAuthoritativeV4Steps(constructionChange))
            : null;
        if (attachedConstruction && !hadPending) {
          this.appendRawV4(attachedConstruction);
        } else {
          const total = this.getAccumulated();
          const preservedRegisters = getV4RecordSteps(total);
          const rewritesExistingElementId =
            !!constructionChange &&
            [...getInternalDocumentChangeEntries(constructionChange)].some(
              ([, rc]) => rootChangeWritesElementId(rc)
            );
          const canRepair = (
            t: DocumentChange | null | undefined
          ): t is DocumentChange =>
            !!t &&
            !t.empty &&
            t.createRoots.size === 0 &&
            t.deleteRoots.size === 0 &&
            getInternalDocumentChangeRecords(t).size === 0;
          const tryRepair = (
            target: DocumentChange,
            beforeOf: (r: string) => DocumentIndex | undefined,
            afterOf: (r: string) => DocumentIndex | undefined,
            ids?: typeof resolvedIds,
            checkIds?: boolean
          ) => {
            const snap = this.snapshotV4State();
            if (!ids) this.resetV4Recording(false);
            for (const [root, rootChange] of getInternalDocumentChangeEntries(
              target
            )) {
              const b = beforeOf(root);
              const a = afterOf(root);
              if (
                !b ||
                !a ||
                !this.emitV4RootChangeRepair(
                  root,
                  rootChange,
                  b,
                  a,
                  ids ?? undefined,
                  checkIds
                )
              ) {
                this.restoreV4State(snap);
                return false;
              }
            }
            return true;
          };
          let recordedRepair =
            !rewritesExistingElementId &&
            resolvedIds !== null &&
            canRepair(constructionChange) &&
            tryRepair(
              constructionChange,
              (r) => step.indexedBefore.get(r),
              (r) => step.indexedAfter.get(r),
              resolvedIds,
              true
            );
          if (!recordedRepair && this.recordV4 && canRepair(total)) {
            recordedRepair = tryRepair(
              total,
              (r) => this.getSourceIndex(r),
              (r) => this.getIndex(r)
            );
            if (recordedRepair && preservedRegisters.length > 0) {
              this.appendRawV4(preservedRegisters);
            }
          }
          if (!recordedRepair) this.invalidateV4();
        }
      }
      this.syncV4CursorMarks();
    }

    // Composing the correction drops the classification of each root both
    // changes write, because their paths read in two documents, and a commit
    // without one reads its roots whole to answer what changed.
    let accumulated = this.getAccumulated();

    if (
      step &&
      classified &&
      options.classify !== false &&
      !accumulated.empty
    ) {
      accumulated = this.classify(accumulated);
      this.accumulated = accumulated;
    }

    if (accumulated.empty) {
      this.current = this.source;
      this.lastFlushedBeforeStep = null;
      this.appliedSteps.length = 0;
      this.cursor.stepCount = 0;
      this.cursor.projectionMark.spanStart = 0;
      this.cursor.projectionMark.hasRootLifecycle = false;
      if (this.recordV4) this.resetV4Recording(true);
      this.syncV4CursorMarks();
      this.indexes.clear();
      for (const [root, index] of this.sourceIndexes) {
        this.indexes.set(root, index);
      }
      this.standValidated();
      this.cursor.validationCursor.validationPending = false;

      if (!step) return null;
      const indexedAfter = new Map(step.indexedAfter);
      const runtimeCandidates = new Map<
        string,
        readonly DocumentChangeRuntimeCandidate[]
      >();

      for (const [root, rootChange] of getInternalDocumentChangeEntries(
        step.change
      )) {
        const sourceIndex = this.getSourceIndex(root);

        indexedAfter.set(root, sourceIndex);
        if (options.classify !== false) {
          runtimeCandidates.set(
            root,
            classifyRootChangeWithRuntimeCandidates(
              rootChange,
              getDefined(step.indexedBefore.get(root)),
              sourceIndex
            ).runtimeCandidates
          );
        }
      }

      return Object.freeze({
        ...step,
        after: this.source,
        indexedAfter,
        runtimeCandidates: freezeReadonlyMap(runtimeCandidates),
      });
    }

    if (options.validate !== false) {
      const input = this.validateConstructed
        ? this.validationInput()
        : undefined;

      this.runValidation(
        this.current,
        accumulated,
        input?.indexedAfter ?? new Map(),
        input?.indexedBefore ?? new Map()
      );
      this.standValidated();
      this.cursor.validationCursor.validationPending = false;
    } else {
      this.cursor.validationCursor.canonical = true;
      this.cursor.validationCursor.validationPending = true;
    }

    return step;
  }

  private standValidated() {
    const { validationCursor } = this.cursor;

    validationCursor.canonical = true;
    validationCursor.orderedPrefixEvents.clear();
    validationCursor.pendingSinceValidated = [];
    validationCursor.sinceValidated = this.getAccumulated().empty
      ? null
      : Object.freeze({
          before: this.current,
          change: DocumentChange.empty,
          indexedBefore: new Map(this.indexes),
        });
  }

  private recordPrefixEvent(
    root: string,
    kind: 'join' | 'remove',
    document: DocumentIndex,
    path: readonly number[]
  ) {
    if (!this.tracksPrefixEvents) return;

    let node: JsonNode = document.node(path);
    const sinceValidated = this.getSinceValidated();
    const priorChange = sinceValidated
      ? sinceValidated.change
      : this.getAccumulated();

    if (!priorChange.empty) {
      const rootChange = getInternalDocumentRootChange(priorChange, root);

      if (rootChange && !rootChange.empty) {
        const { from } = document.nodeRange(path);
        const origFrom = mapRootChangePositionBackward(
          rootChange,
          from,
          1,
          'around'
        );

        if (origFrom !== null) {
          const priorBase = sinceValidated
            ? sinceValidated.before
            : this.source;
          const beforeIndex =
            (sinceValidated
              ? sinceValidated.indexedBefore.get(root)
              : this.sourceIndexes.get(root)) ??
            valueRootIndex(priorBase, root);
          const original = beforeIndex.nodeStartingAt(origFrom);

          if (original) node = beforeIndex.node(original.path);
        }
      }
    }

    const { orderedPrefixEvents } = this.cursor.validationCursor;
    let list = orderedPrefixEvents.get(root);

    if (!list) {
      list = [];
      orderedPrefixEvents.set(root, list);
    }
    list.push(Object.freeze({ kind, node }));
  }

  private composeSinceValidated(change: DocumentChange) {
    const { validationCursor } = this.cursor;

    if (!validationCursor.sinceValidated || change.empty) return;

    validationCursor.pendingSinceValidated.push(change);
  }

  createRoots(entries: ReadonlyArray<readonly [string, readonly JsonNode[]]>) {
    if (entries.length === 0) {
      return this.applyConstructed(DocumentChange.empty, 'root');
    }

    const rootChanges = new Map<string, RootChange>();
    const createRoots = new Set<string>();
    const toEmit: Array<readonly [string, readonly JsonNode[]]> = [];

    for (const [root, children] of entries) {
      if (
        root === 'main' ||
        Object.hasOwn(this.current.roots ?? {}, root) ||
        createRoots.has(root)
      ) {
        throw new Error(`Cannot create editor root ${root}.`);
      }

      const document = DocumentIndex.fromValue([]);
      const rootChange = replaceChildrenChange(document, [], 0, 0, children);

      toEmit.push([root, children]);
      createRoots.add(root);
      if (!rootChange.empty) rootChanges.set(root, rootChange);
    }

    const docChange = createInternalDocumentChange(rootChanges, {
      createRoots: [...createRoots],
    });

    for (const [root, children] of toEmit) {
      this.emitV4CreateRoot(root, children);
    }

    return this.applyConstructed(docChange, 'root');
  }

  deleteRoots(roots: readonly string[]) {
    if (roots.length === 0) {
      return this.applyConstructed(DocumentChange.empty, 'root');
    }

    const rootChanges = new Map<string, RootChange>();
    const deleteRoots = new Set<string>();
    const toEmit: Array<readonly [string, DocumentIndex]> = [];

    for (const root of roots) {
      if (
        root === 'main' ||
        !Object.hasOwn(this.current.roots ?? {}, root) ||
        deleteRoots.has(root)
      ) {
        throw new Error(`Cannot delete editor root ${root}.`);
      }

      const document = this.getIndex(root);
      const rootChange = replaceChildrenChange(
        document,
        [],
        0,
        document.size,
        []
      );

      toEmit.push([root, document]);
      deleteRoots.add(root);
      if (!rootChange.empty) rootChanges.set(root, rootChange);
    }

    const docChange = createInternalDocumentChange(rootChanges, {
      deleteRoots: [...deleteRoots],
    });

    for (const [root, document] of toEmit) {
      this.emitV4DeleteRoot(root, document);
    }

    return this.applyConstructed(docChange, 'root');
  }

  createRoot(root: string, children: readonly JsonNode[]) {
    return this.createRoots([[root, children]]);
  }

  deleteRoot(root: string) {
    return this.deleteRoots([root]);
  }

  insertNode(root: string, path: readonly number[], node: JsonNode) {
    const index = path.at(-1);

    if (index === undefined) {
      throw new Error('Cannot insert the document root.');
    }

    const document = this.getIndex(root);
    const { after, change, prepared } = this.prepareSingleRun(document, {
      children: [node],
      index,
      path: path.slice(0, -1),
      removeCount: 0,
    });

    this.emitV4ReplaceChildren(document, root, path.slice(0, -1), index, 0, [
      getDefined(prepared.children[0]),
    ]);

    return this.applyRoot(root, 'insert-node', change, after);
  }

  private prepareSingleRun(document: DocumentIndex, run: ChildRun) {
    const prepared = prepareChildRunSplice(run);

    return {
      after: document.withSplicedNodes(
        prepared.path,
        prepared.index,
        prepared.removeCount,
        prepared.children,
        prepared.entries
      ),
      change: replaceChildRunsChange(document, [prepared], true),
      prepared,
    };
  }

  insertText(
    root: string,
    path: readonly number[],
    offset: number,
    text: string
  ) {
    const document = this.getIndex(root);
    const change = insertTextChange(document, path, offset, text);
    const after = document.withText(path, offset, offset, text);
    let stepV4: V4Source | undefined;

    if (this.recordV4 && text.length > 0) {
      const info = this.v4ParentElementOf(document, root, path);
      const leaf = document.node(path);

      if (!info || !isTextNode(leaf)) {
        if (this.v4Steps !== null) this.invalidateV4();
      } else {
        const marks = textLeafMarks(leaf);
        const step: V4Step = {
          ...(marks ? { marks } : {}),
          offset: textOffsetAtChildPath(info.parent, info.childIndex, offset),
          op: 'insert_text',
          target: info.parentId,
          text,
        };

        if (this.v4Steps !== null) {
          this.v4Steps.push(step);
        } else if (!info.parentId.startsWith(PENDING_ID_PREFIX)) {
          stepV4 = { kind: 'authoritative', steps: Object.freeze([step]) };
        }
      }
    }

    return this.applyRoot(
      root,
      'text',
      change,
      after,
      undefined,
      undefined,
      stepV4
    );
  }

  mergeNode(root: string, path: readonly number[]) {
    const document = this.getIndex(root);
    const change = mergeNodeChange(document, path);
    const previous = [...path.slice(0, -1), getDefined(path.at(-1)) - 1];

    if (this.v4Steps !== null) {
      const node = document.node(path);
      const idx = getDefined(path.at(-1));
      const parentPath = path.slice(0, -1);
      if (isTextNode(node)) {
        const prevNode = idx > 0 ? document.node(previous) : undefined;
        if (!prevNode || !isTextNode(prevNode)) {
          this.invalidateV4();
        } else {
          this.shiftV4PendingSplice(root, parentPath, idx, 1, 0);
          if (this.v4Steps !== null) {
            this.emitV4TextLeafMarkDelta(
              document,
              root,
              path,
              node,
              nodeProps(prevNode),
              0,
              node.text.length
            );
          }
        }
      } else {
        const prevNode = document.node(previous);
        const targetId = this.v4IdAt(prevNode, root, previous);
        const sourceId = this.v4IdAt(node, root, path);
        if (!targetId || !sourceId || !isElementNode(prevNode)) {
          this.invalidateV4();
        } else {
          const prevChildCount = prevNode.children.length;
          this.shiftV4Pending(root, (p) =>
            pathsEqual(p, path)
              ? null
              : hasPrefix(p, path)
                ? [
                    ...parentPath,
                    idx - 1,
                    prevChildCount + getDefined(p[path.length]),
                    ...p.slice(path.length + 1),
                  ]
                : hasPrefix(p, parentPath) &&
                    getDefined(p[parentPath.length]) > idx
                  ? bumpPath(p, parentPath.length, -1)
                  : p
          );
          this.v4Steps?.push({
            op: 'join_nodes',
            source: sourceId,
            target: targetId,
          });
        }
      }
    }
    this.recordPrefixEvent(root, 'join', document, path);

    return this.applyRoot(root, 'merge', change);
  }

  moveNode(
    root: string,
    path: readonly number[],
    newPath: readonly number[],
    options: Readonly<{
      internalMove?: boolean;
      preservesRepresentation?: boolean;
    }> = {}
  ) {
    const document = this.getIndex(root);
    const wasCanonical = this.cursor.validationCursor.canonical;
    const change = moveNodeChange(document, path, newPath);
    const moved = this.movedRun(root, document, path, change);

    if (this.v4Steps !== null && !pathsEqual(path, newPath)) {
      const srcNode = document.node(path);
      const targetIndex = newPath.at(-1);
      const fromParent = path.slice(0, -1);
      const fromIdx = getDefined(path.at(-1));
      const toParent = newPath.slice(0, -1);
      const shiftPendingForMove = (idx: number) => {
        const effToParent =
          hasPrefix(toParent, fromParent) &&
          getDefined(toParent[fromParent.length]) > fromIdx
            ? bumpPath(toParent, fromParent.length, -1)
            : toParent;
        const effToPath = [...effToParent, idx];

        this.shiftV4Pending(root, (p) => {
          if (pathsEqual(p, path) || hasPrefix(p, path)) {
            return [...effToPath, ...p.slice(path.length)];
          }
          let cur =
            hasPrefix(p, fromParent) &&
            getDefined(p[fromParent.length]) > fromIdx
              ? bumpPath(p, fromParent.length, -1)
              : p;

          if (
            hasPrefix(cur, effToParent) &&
            getDefined(cur[effToParent.length]) >= idx
          ) {
            cur = bumpPath(cur, effToParent.length, 1);
          }

          return cur;
        });
      };

      if (isTextNode(srcNode)) {
        const srcInfo = this.v4ParentElementOf(document, root, path);
        const tp = toParent.length > 0 ? document.node(toParent) : undefined;
        const tpId = tp ? this.v4IdAt(tp, root, toParent) : null;

        if (
          !srcInfo ||
          !tpId ||
          !tp ||
          !isElementNode(tp) ||
          !isTextBearingElement(tp) ||
          targetIndex === undefined ||
          (srcNode.text.length === 0 &&
            (srcInfo.parent.children.length === 1 || tp.children.length === 0))
        ) {
          this.invalidateV4();
        } else {
          shiftPendingForMove(targetIndex);
          if (srcNode.text.length > 0 && this.v4Steps !== null) {
            const srcOffset = textOffsetAtChildPath(
              srcInfo.parent,
              srcInfo.childIndex
            );
            const kids = pathsEqual(fromParent, toParent)
              ? tp.children.filter((_, i) => i !== fromIdx)
              : tp.children;
            const dstOffset = textOffsetAtChildPath(
              { ...tp, children: kids },
              targetIndex
            );
            const marks = textLeafMarks(srcNode);

            this.v4Steps.push(
              {
                length: srcNode.text.length,
                offset: srcOffset,
                op: 'delete_text',
                target: srcInfo.parentId,
              },
              {
                ...(marks ? { marks } : {}),
                offset: dstOffset,
                op: 'insert_text',
                target: tpId,
                text: srcNode.text,
              }
            );
          }
        }
      } else {
        const movedId = this.v4IdAt(srcNode, root, path);
        let to: V4Place | null = null;

        if (movedId && targetIndex !== undefined) {
          if (newPath.length === 1) {
            to = { index: targetIndex, root };
          } else {
            const tp = document.node(toParent);
            const tpId = this.v4IdAt(tp, root, toParent);

            if (tpId && isElementNode(tp)) {
              if (isTextBearingElement(tp)) {
                const kids = pathsEqual(fromParent, toParent)
                  ? tp.children.filter((_, i) => i !== fromIdx)
                  : tp.children;

                to = {
                  id: tpId,
                  offset: textOffsetAtChildPath(
                    { ...tp, children: kids },
                    targetIndex
                  ),
                };
              } else {
                to = { id: tpId, index: targetIndex };
              }
            }
          }
        }
        if (!movedId || targetIndex === undefined || !to) {
          this.invalidateV4();
        } else {
          shiftPendingForMove(targetIndex);
          this.v4Steps?.push({ id: movedId, op: 'move_node', to });
        }
      }
    }

    const step = this.applyRoot(
      root,
      'move',
      change,
      undefined,
      this.recordsRelocations ? moved : undefined,
      options.internalMove
    );

    if (wasCanonical && options.preservesRepresentation) {
      this.cursor.validationCursor.canonical = true;
      this.cursor.validationCursor.validationPending = true;
    }

    return step;
  }

  removeNode(root: string, path: readonly number[]) {
    const document = this.getIndex(root);
    const change = removeNodeChange(document, path);
    const after = document.withRemovedNode(path);

    this.emitV4ReplaceChildren(
      document,
      root,
      path.slice(0, -1),
      getDefined(path.at(-1)),
      1,
      []
    );
    this.recordPrefixEvent(root, 'remove', document, path);

    return this.applyRoot(root, 'remove-node', change, after);
  }

  removeText(
    root: string,
    path: readonly number[],
    offset: number,
    text: string
  ) {
    const document = this.getIndex(root);
    const node = document.node(path);

    if (
      !isTextNode(node) ||
      node.text.slice(offset, offset + text.length) !== text
    ) {
      throw new Error(`Removed text does not match the draft at [${path}].`);
    }

    const change = removeTextChange(document, path, offset, text);
    let stepV4: V4Source | undefined;

    if (this.recordV4 && text.length > 0) {
      const info = this.v4ParentElementOf(document, root, path);

      if (!info) {
        if (this.v4Steps !== null) this.invalidateV4();
      } else {
        const steps: V4Step[] = [
          {
            length: text.length,
            offset: textOffsetAtChildPath(info.parent, info.childIndex, offset),
            op: 'delete_text',
            target: info.parentId,
          },
        ];

        if (
          info.parent.children.length === 1 &&
          text.length === node.text.length
        ) {
          const marks = textLeafMarks(node);

          if (marks) {
            steps.push({
              length: 0,
              offset: 0,
              op: 'format_text',
              set: marks,
              target: info.parentId,
            });
          }
        }
        if (this.v4Steps !== null) {
          this.v4Steps.push(...steps);
        } else if (!info.parentId.startsWith(PENDING_ID_PREFIX)) {
          stepV4 = { kind: 'authoritative', steps: Object.freeze(steps) };
        }
      }
    }

    return this.applyRoot(
      root,
      'text',
      change,
      undefined,
      undefined,
      undefined,
      stepV4
    );
  }

  replaceChildren(
    root: string,
    path: readonly number[],
    index: number,
    removeCount: number,
    children: readonly JsonNode[]
  ) {
    const document = this.getIndex(root);
    const normalized = normalizeChildRuns(document, [
      { children, index, path, removeCount },
    ]);

    if (normalized.length === 0) {
      return this.applyRoot(
        root,
        'replace',
        RootChange.empty(document.length),
        document
      );
    }

    const { after, change, prepared } = this.prepareSingleRun(
      document,
      normalized[0]
    );

    this.emitV4ReplaceChildren(
      document,
      root,
      prepared.path,
      prepared.index,
      prepared.removeCount,
      prepared.children
    );
    this.recordRemovedPrefixEvents(root, document, [prepared]);

    return this.applyRoot(
      root,
      'replace',
      change,
      after,
      this.recordsRelocations &&
        prepared.removeCount > 0 &&
        prepared.children.length > 0
        ? this.reusedRuns(
            root,
            document,
            after,
            prepared.path,
            prepared.index,
            prepared.removeCount,
            children
          )
        : undefined
    );
  }

  /** Enclose children of `path` in `wrapper`, keeping their tokens. */
  wrapChildren(
    root: string,
    path: readonly number[],
    index: number,
    count: number,
    wrapper: EnclosureShell
  ) {
    const document = this.getIndex(root);
    const change = wrapChildrenChange(document, path, index, count, wrapper);
    const children =
      path.length === 0
        ? Array.from({ length: count }, (_, offset) =>
            getDefined(document.child(index + offset))
          )
        : (document.node(path).children ?? []).slice(index, index + count);
    const after = document.withSplicedNodes(path, index, count, [
      { ...wrapper, children },
    ]);

    if (this.v4Steps !== null) {
      const shell: JsonElementNode = { ...cloneJson(wrapper), children: [] };
      const parentNode = path.length === 0 ? null : document.node(path);
      const parentId =
        parentNode === null ? null : this.v4IdAt(parentNode, root, path);
      if (
        path.length > 0 &&
        (!parentId || !parentNode || !isElementNode(parentNode))
      ) {
        this.invalidateV4();
      } else {
        const depth = path.length;
        this.shiftV4Pending(root, (p) => {
          if (!hasPrefix(p, path)) return p;
          const childIdx = getDefined(p[depth]);
          return childIdx >= index && childIdx < index + count
            ? [...path, index, childIdx - index, ...p.slice(depth + 1)]
            : childIdx >= index + count
              ? bumpPath(p, depth, 1 - count)
              : p;
        });
        if (this.v4Steps !== null) {
          const wrapperId =
            idOf(shell) ??
            this.allocateV4Placeholder(root, [...path, index], shell.type);
          shell.id = wrapperId;
          if (
            parentNode &&
            isElementNode(parentNode) &&
            parentId &&
            isTextBearingElement(parentNode)
          ) {
            let length = 0;
            for (let i = index; i < index + count; i += 1) {
              const child = parentNode.children[i];
              if (child) length += isElementNode(child) ? 1 : child.text.length;
            }
            this.v4Steps.push({
              length,
              node: shell,
              offset: textOffsetAtChildPath(parentNode, index),
              op: 'wrap_inline',
              target: parentId,
            });
          } else {
            this.v4Steps.push({
              node: shell,
              op: 'insert_node',
              to: parentId === null ? { index, root } : { id: parentId, index },
            });
            for (let k = 0; k < count; k += 1) {
              const childId = this.v4IdAt(children[k], root, [
                ...path,
                index,
                k,
              ]);
              if (!childId) {
                this.invalidateV4();
                break;
              }
              this.v4Steps.push({
                id: childId,
                op: 'move_node',
                to: { id: wrapperId, index: k },
              });
            }
          }
        }
      }
    }

    return this.applyRoot(root, 'wrap', change, after);
  }

  /** Remove the element at `path`, keeping its children's tokens in place. */
  unwrapNode(root: string, path: readonly number[]) {
    const document = this.getIndex(root);
    const change = unwrapNodeChange(document, path);
    const after = document.withSplicedNodes(
      path.slice(0, -1),
      getDefined(path.at(-1)),
      1,
      document.node(path).children ?? []
    );

    if (this.v4Steps !== null) {
      const node = document.node(path);
      const nodeId = this.v4IdAt(node, root, path);
      if (!nodeId || !isElementNode(node)) {
        this.invalidateV4();
      } else {
        const parentPath = path.slice(0, -1);
        const idx = getDefined(path.at(-1));
        const childCount = node.children.length;
        this.shiftV4Pending(root, (p) =>
          pathsEqual(p, path)
            ? null
            : hasPrefix(p, path)
              ? [
                  ...parentPath,
                  idx + getDefined(p[path.length]),
                  ...p.slice(path.length + 1),
                ]
              : hasPrefix(p, parentPath) &&
                  getDefined(p[parentPath.length]) > idx
                ? bumpPath(p, parentPath.length, childCount - 1)
                : p
        );
        if (this.v4Steps !== null) {
          const info =
            path.length > 1
              ? this.v4ParentElementOf(document, root, path)
              : null;
          if (path.length > 1 && !info) {
            this.invalidateV4();
          } else if (info && isTextBearingElement(info.parent)) {
            this.v4Steps.push({
              id: nodeId,
              op: 'unwrap_inline',
              parent: info.parentId,
            });
          } else {
            let valid = true;
            for (let k = 0; k < childCount; k += 1) {
              const childId = this.v4IdAt(node.children[k], root, [
                ...parentPath,
                idx + k,
              ]);
              if (!childId) {
                this.invalidateV4();
                valid = false;
                break;
              }
              this.v4Steps.push({
                id: childId,
                op: 'move_node',
                to: info
                  ? { id: info.parentId, index: info.childIndex + 1 + k }
                  : { index: idx + 1 + k, root },
              });
            }
            if (valid) this.v4Steps.push({ id: nodeId, op: 'remove_node' });
          }
        }
      }
    }

    return this.applyRoot(root, 'unwrap', change, after);
  }

  replaceChildRuns(
    root: string,
    runs: readonly ChildRun[],
    alreadyNormalized = false
  ) {
    const document = this.getIndex(root);
    const normalized = alreadyNormalized
      ? runs
      : normalizeChildRuns(document, runs);

    if (normalized.length === 0) {
      return this.applyRoot(
        root,
        'replace',
        RootChange.empty(document.length),
        document
      );
    }

    const preparedRuns = normalized.map(prepareChildRunSplice);
    const change = replaceChildRunsChange(document, preparedRuns, true);
    const after = document.withSplicedChildRuns(preparedRuns);

    if (this.v4Steps !== null) {
      const ordered =
        preparedRuns.length > 1
          ? preparedRuns
              .map((run) => ({
                pos: document.childPosition(run.path, run.index),
                run,
              }))
              .sort((left, right) => right.pos - left.pos)
              .map((entry) => entry.run)
          : preparedRuns;

      for (const run of ordered) {
        if (this.v4Steps === null) break;
        this.emitV4ReplaceChildren(
          document,
          root,
          run.path,
          run.index,
          run.removeCount,
          run.children
        );
      }
    }
    this.recordRemovedPrefixEvents(root, document, preparedRuns);

    return this.applyRoot(root, 'replace', change, after);
  }

  private recordRemovedPrefixEvents(
    root: string,
    document: DocumentIndex,
    runs: readonly ChildRun[]
  ) {
    if (!this.tracksPrefixEvents) return;
    for (const run of runs) {
      if (run.removeCount > 0 && run.children.length === 0) {
        for (let i = 0; i < run.removeCount; i += 1) {
          const childPath = [...run.path, run.index + i];
          const found = document.find(childPath);

          if (found) {
            this.recordPrefixEvent(root, 'remove', document, childPath);
          }
        }
      }
    }
  }

  replaceRoot(root: string, children: readonly JsonNode[]) {
    if (root !== 'main' && !Object.hasOwn(this.current.roots ?? {}, root)) {
      throw new Error(`Cannot replace editor root ${root}.`);
    }

    const document = this.getIndex(root);
    const change = RootChange.betweenWhole(
      document,
      DocumentIndex.fromValue(children),
      { preserveElementIds: true }
    );
    const after = change.empty ? document : change.apply(document);

    if (!change.empty && this.v4Steps !== null) {
      if (this.v4Pending.some((entry) => entry.root === root)) {
        this.invalidateV4();
      } else {
        this.emitV4ScopedSliceDiff(
          document,
          after,
          root,
          0,
          document.size,
          after.size
        );
      }
    }

    return this.applyDiff(root, 'replace', change, after);
  }

  replaceSlice(
    root: string,
    from: JsonPoint,
    to: JsonPoint,
    insert: PreparedTokenSlice
  ) {
    const document = this.getIndex(root);
    const fromPosition = document.positionAt(from);
    const toPosition = document.positionAt(to);

    if (toPosition < fromPosition) {
      throw new RangeError('A slice replacement range must be forward.');
    }

    const change = RootChange.create(document, {
      from: fromPosition,
      insert,
      to: toPosition,
    });
    const after = change.empty ? document : change.apply(document);

    if (!change.empty && this.v4Steps !== null) {
      const startBlock = Math.max(0, from.path[0] ?? 0);
      const beforeEnd = Math.min(
        document.size,
        (to.path[0] ?? Math.max(0, document.size - 1)) + 1
      );
      const unchangedSuffix = Math.max(0, document.size - beforeEnd);
      const afterEnd = Math.max(startBlock, after.size - unchangedSuffix);

      this.shiftV4PendingSplice(
        root,
        [],
        startBlock,
        beforeEnd - startBlock,
        afterEnd - startBlock
      );
      if (this.v4Steps !== null) {
        this.emitV4ScopedSliceDiff(
          document,
          after,
          root,
          startBlock,
          beforeEnd,
          afterEnd
        );
      }
    }

    return this.applyDiff(root, 'slice', change, after);
  }

  setNode(
    root: string,
    path: readonly number[],
    newProperties: JsonRecord,
    properties: JsonRecord = {}
  ) {
    return this.setNodes(root, [{ newProperties, path, properties }]);
  }

  setNodes(
    root: string,
    updates: ReadonlyArray<
      Readonly<{
        newProperties: JsonRecord;
        path: readonly number[];
        properties: JsonRecord;
      }>
    >
  ) {
    const document = this.getIndex(root);
    const { change, indexedAfter } = setNodesChangeWithIndex(
      document,
      updates,
      this.isSetValued,
      root === 'main' ? null : root
    );

    if (this.v4Steps !== null) {
      for (const u of updates) {
        this.emitV4SetNode(
          document,
          root,
          u.path,
          u.newProperties,
          u.properties
        );
      }
    }

    return this.applyRoot(root, 'props', change, indexedAfter);
  }

  splitAndSetTextMarks(
    root: string,
    path: readonly number[],
    startOffset: number,
    endOffset: number,
    newProperties: JsonRecord,
    properties: JsonRecord
  ) {
    const document = this.getIndex(root);
    const { change, indexedAfter } = splitAndSetTextMarksChange(
      document,
      path,
      startOffset,
      endOffset,
      newProperties,
      properties,
      this.isSetValued,
      root === 'main' ? null : root
    );

    if (change.empty) {
      return this.applyRoot(root, 'props', change, indexedAfter);
    }

    if (this.v4Steps !== null) {
      this.emitV4SetNode(document, root, path, newProperties, properties, {
        end: endOffset,
        start: startOffset,
      });
    }
    const { from } = document.nodeRange(path);
    const node = document.node(path);
    const textLength = isTextNode(node) ? node.text.length : 0;
    const relocations: Relocation[] | undefined = this.tracksPlaces
      ? []
      : undefined;
    const addSplit = (openAt: number) => {
      relocations?.push({ at: openAt, length: 1, root, source: from });
    };

    if (startOffset > 0) {
      addSplit(document.positionAt({ offset: startOffset, path }) + 1);
    }
    if (endOffset < textLength) {
      addSplit(
        document.positionAt({ offset: endOffset, path }) +
          (startOffset > 0 ? 3 : 1)
      );
    }

    return this.applyRoot(root, 'split', change, indexedAfter, relocations);
  }

  splitNode(
    root: string,
    path: readonly number[],
    position: number,
    properties: JsonRecord
  ) {
    return this.splitChain(root, [{ path, position, properties }]);
  }

  splitChain(root: string, splits: readonly SplitChainLevel[]) {
    const document = this.getIndex(root);
    const { boundary, change, indexedAfter } = splitChainChange(
      document,
      splits
    );
    const count = splits.length;
    const relocations: Relocation[] | undefined = this.tracksPlaces
      ? []
      : undefined;

    if (relocations) {
      for (let i = 0; i < count; i += 1) {
        const level = getDefined(splits[i]);
        const openAt = boundary + count + (count - 1 - i);
        const source = document.nodeRange(level.path).from;

        relocations.push({ at: openAt, length: 1, root, source });
      }
      relocations.reverse();
    }

    if (this.v4Steps !== null) {
      let textSplit:
        | Readonly<{
            leafIndex: number;
            leftMarks: JsonRecord;
            offset: number;
            rightMarks: JsonRecord;
          }>
        | undefined;
      for (let i = 0; i < splits.length && this.v4Steps !== null; i += 1) {
        const { path, position, properties } = getDefined(splits[i]);
        const node = document.node(path);
        if (isTextNode(node)) {
          const leftMarks = nodeProps(node);
          const rightMarks = nodeProps({ ...properties, text: '' });
          const marksChanged = !jsonEqual(leftMarks, rightMarks);
          if (i === 0) {
            if (splits.length >= 2 && position === 0 && marksChanged) {
              this.invalidateV4();
              break;
            }
            textSplit = {
              leafIndex: getDefined(path.at(-1)),
              leftMarks,
              offset: position,
              rightMarks,
            };
          }
          if (marksChanged && position >= node.text.length) {
            this.invalidateV4();
            break;
          }
          this.shiftV4PendingSplice(
            root,
            path.slice(0, -1),
            getDefined(path.at(-1)) + 1,
            0,
            1
          );
          if (this.v4Steps !== null && marksChanged) {
            this.emitV4TextLeafMarkDelta(
              document,
              root,
              path,
              node,
              rightMarks,
              position,
              node.text.length - position
            );
          }
          continue;
        }
        const nodeId = this.v4IdAt(node, root, path);
        if (!nodeId || !isElementNode(node)) {
          this.invalidateV4();
          break;
        }
        const activeTextSplit = i === 1 ? textSplit : undefined;
        const textBearing = isTextBearingElement(node);
        const stream = textBearing ? toV4TextStream(node.children) : null;
        const at = textBearing
          ? activeTextSplit
            ? textOffsetAtChildPath(node, activeTextSplit.leafIndex) +
              activeTextSplit.offset
            : textOffsetAtChildPath(node, position)
          : position;
        const baseProps = nodeProps(node);
        const propsDiff: JsonRecord = {};
        const droppedKeys: string[] = [];
        for (const key of Object.keys(baseProps)) {
          if (
            key !== 'id' &&
            key !== 'children' &&
            key !== 'type' &&
            properties[key] === undefined
          ) {
            droppedKeys.push(key);
          }
        }
        for (const [key, value] of Object.entries(properties)) {
          if (
            key !== 'id' &&
            key !== 'children' &&
            value !== undefined &&
            !jsonEqual(baseProps[key], value)
          ) {
            propsDiff[key] = cloneJson(value);
          }
        }
        const emptyBase =
          stream && stream.units.length === 0
            ? (stream.emptyLeafMarks ?? {})
            : {};
        const splitTextCtx =
          stream && activeTextSplit
            ? getDocumentPropertyContext(
                document,
                [...path, activeTextSplit.leafIndex],
                root === 'main' ? null : root
              )
            : null;
        const splitTextLeaf =
          stream && activeTextSplit
            ? node.children[activeTextSplit.leafIndex]
            : undefined;
        const isSplitTextSetValued =
          splitTextCtx && splitTextLeaf
            ? (key: string) =>
                this.isSetValued(splitTextLeaf, key, splitTextCtx)
            : undefined;
        const leftEmptyDelta =
          stream && activeTextSplit && at === 0
            ? propDeltaBetween(
                emptyBase,
                activeTextSplit.leftMarks,
                isSplitTextSetValued
              )
            : null;
        const rightEmptyDelta =
          stream && activeTextSplit && at === stream.units.length
            ? propDeltaBetween(
                emptyBase,
                activeTextSplit.rightMarks,
                isSplitTextSetValued
              )
            : null;
        const parentPath = path.slice(0, -1);
        const idx = getDefined(path.at(-1));
        this.shiftV4Pending(root, (p) => {
          if (hasPrefix(p, path)) {
            const childIdx = getDefined(p[path.length]);
            return childIdx >= position
              ? [
                  ...parentPath,
                  idx + 1,
                  childIdx - position,
                  ...p.slice(path.length + 1),
                ]
              : p;
          }
          return hasPrefix(p, parentPath) &&
            getDefined(p[parentPath.length]) > idx
            ? bumpPath(p, parentPath.length, 1)
            : p;
        });
        if (this.v4Steps === null) break;
        const newId =
          typeof properties.id === 'string' && properties.id.length > 0
            ? properties.id
            : this.allocateV4Placeholder(root, [...parentPath, idx + 1]);
        this.v4Steps.push({
          at,
          id: nodeId,
          newId,
          op: 'split_node',
          ...(Object.keys(propsDiff).length > 0 ? { props: propsDiff } : {}),
        });
        if (droppedKeys.length > 0) {
          this.v4Steps.push({ id: newId, op: 'set_props', unset: droppedKeys });
        }
        if (leftEmptyDelta && !isEmptyPropDelta(leftEmptyDelta)) {
          this.v4Steps.push({
            ...leftEmptyDelta,
            length: 0,
            offset: 0,
            op: 'format_text',
            target: nodeId,
          });
        }
        if (rightEmptyDelta && !isEmptyPropDelta(rightEmptyDelta)) {
          this.v4Steps.push({
            ...rightEmptyDelta,
            length: 0,
            offset: 0,
            op: 'format_text',
            target: newId,
          });
        }
      }
    }

    return this.applyRoot(root, 'split', change, indexedAfter, relocations);
  }

  /** The moved subtree lands as one run whose source is its old range. */
  private movedRun(
    root: string,
    document: DocumentIndex,
    path: readonly number[],
    change: RootChange
  ): readonly Relocation[] {
    const { from, to } = document.nodeRange(path);
    const length = to - from;
    let after = 0;

    for (let pair = 0; pair < change.sections.length; pair += 2) {
      const removed = change.sections[pair];
      const inserted = change.sections[pair + 1];

      if (removed === 0 && inserted === length) {
        return [{ at: after, length, root, source: from }];
      }
      after += inserted < 0 ? removed : inserted;
    }

    return [];
  }

  /**
   * One run per inserted node that is, by reference, one removed child or a
   * child of one, and appears once. It looks one level deep on each side, so
   * a wrap or an unwrap matches.
   */
  private reusedRuns(
    root: string,
    document: DocumentIndex,
    after: DocumentIndex,
    path: readonly number[],
    index: number,
    removeCount: number,
    children: readonly JsonNode[]
  ): readonly Relocation[] {
    const siblings =
      path.length === 0
        ? Array.from({ length: removeCount }, (_, offset) =>
            getDefined(document.child(index + offset))
          )
        : (document.node(path).children ?? []).slice(
            index,
            index + removeCount
          );
    const removed = new Map<object, readonly number[]>();
    const seen = new Map<object, number>();
    const matches: Array<Readonly<{ node: object; to: readonly number[] }>> =
      [];
    const match = (node: object, to: readonly number[]) => {
      matches.push({ node, to });
      seen.set(node, (seen.get(node) ?? 0) + 1);
    };

    siblings.forEach((node, offset) => {
      const at = [...path, index + offset];

      removed.set(node, at);
      node.children?.forEach((child, childIndex) => {
        removed.set(child, [...at, childIndex]);
      });
    });
    children.forEach((node, offset) => {
      const at = [...path, index + offset];

      if (removed.has(node)) {
        match(node, at);
        return;
      }
      node.children?.forEach((child, childIndex) => {
        if (removed.has(child)) match(child, [...at, childIndex]);
      });
    });

    return matches.flatMap(({ node, to }) => {
      if (seen.get(node) !== 1) return [];
      const source = document.nodeRange(getDefined(removed.get(node)));
      const landed = after.nodeRange(to);

      return [
        {
          at: landed.from,
          length: landed.to - landed.from,
          root,
          source: source.from,
        },
      ];
    });
  }

  private applyRoot(
    root: string,
    origin: DraftStepOrigin,
    change: RootChange,
    indexedAfter?: DocumentIndex,
    relocations?: readonly Relocation[],
    internalMove?: boolean,
    v4?: V4Source
  ) {
    return this.apply(
      createInternalDocumentChange(
        change.empty ? new Map() : new Map([[root, change]]),
        v4 ? { v4 } : {}
      ),
      {
        indexedAfter: indexedAfter
          ? new Map([[root, indexedAfter]])
          : undefined,
        ...(internalMove ? { internalMove: true } : {}),
        origin,
        relocations,
        v4Recorded: true,
      }
    );
  }

  private applyDiff(
    root: string,
    origin: DraftStepOrigin,
    change: RootChange,
    indexedAfter?: DocumentIndex
  ) {
    const documentChange = createInternalDocumentChange(
      change.empty ? new Map() : new Map([[root, change]])
    );

    return this.apply(documentChange, {
      indexedAfter: indexedAfter ? new Map([[root, indexedAfter]]) : undefined,
      origin,
      v4Recorded: true,
    });
  }

  private applyConstructed(
    change: DocumentChange,
    origin: DraftStepOrigin,
    indexedAfter?: ReadonlyMap<string, DocumentIndex>
  ): DocumentChangeStep {
    return this.apply(change, {
      indexedAfter,
      origin,
      v4Recorded: true,
    });
  }

  getIndex(root: string) {
    let document = this.indexes.get(root);

    if (!document) {
      document = valueRootIndex(this.current, root);
      this.indexes.set(root, document);
    }

    return document;
  }

  private validationInput() {
    const accumulated = this.getAccumulated();
    const indexedAfter = new Map<string, DocumentIndex>();
    const indexedBefore = new Map<string, DocumentIndex>();
    const touchedRoots = new Set([
      ...[...getInternalDocumentChangeEntries(accumulated)].map(
        ([root]) => root
      ),
      ...accumulated.createRoots,
    ]);

    for (const root of touchedRoots) {
      if (!accumulated.deleteRoots.has(root)) {
        indexedAfter.set(root, this.getIndex(root));
      }
      indexedBefore.set(root, this.getSourceIndex(root));
    }

    return {
      after: this.current,
      before: this.source,
      change: accumulated,
      indexedAfter,
      indexedBefore,
    };
  }

  private hasUnindexedRootChange(
    after: JsonEditorValue,
    indexedAfter: ReadonlyMap<string, DocumentIndex>
  ) {
    return (
      (rootNodesOf(after, 'children') !==
        rootNodesOf(this.source, 'children') &&
        !indexedAfter.has('main')) ||
      visitRootNames(after.roots).some(
        (root) =>
          rootNodesOf(after.roots ?? {}, root) !==
            rootNodesOf(this.source.roots ?? {}, root) &&
          !indexedAfter.has(root)
      )
    );
  }

  private getSourceIndex(root: string) {
    let document = this.sourceIndexes.get(root);

    if (!document) {
      document = valueRootIndex(this.source, root);
      this.sourceIndexes.set(root, document);
    }

    return document;
  }
}

const hasRootLifecycle = (...changes: readonly DocumentChange[]) =>
  changes.some(
    (change) => change.createRoots.size > 0 || change.deleteRoots.size > 0
  );

// Root lifecycle transitions need sequential composition with the source value;
// otherwise composition is associative and pairwise reduction avoids O(N^2)
// section copying across large multi-step transactions.
const composeChangesBalanced = (
  changes: readonly DocumentChange[],
  source: JsonEditorValue
): DocumentChange => {
  if (changes.length === 0) return DocumentChange.empty;
  if (changes.length === 1) return getDefined(changes[0]);
  if (hasRootLifecycle(...changes)) {
    let composed = getDefined(changes[0]);

    for (let index = 1; index < changes.length; index++) {
      composed = composed.compose(getDefined(changes[index]), source);
    }

    return composed;
  }

  let current = changes;

  while (current.length > 1) {
    const next: DocumentChange[] = [];

    for (let index = 0; index < current.length; index += 2) {
      const left = getDefined(current[index]);

      next.push(
        index + 1 < current.length
          ? left.compose(getDefined(current[index + 1]))
          : left
      );
    }
    current = next;
  }

  return getDefined(current[0]);
};

export const classifyDocumentChange = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  change: DocumentChange
) => {
  const bound = bindV4DocumentChange(change, before);
  const classifications = new Map(
    getInternalDocumentChangeClassificationEntries(bound)
  );

  for (const [root, rootChange] of getInternalDocumentChangeEntries(bound)) {
    classifications.set(
      root,
      classifyRootChange(
        rootChange,
        valueRootIndex(before, root),
        valueRootIndex(after, root)
      )
    );
  }

  return createInternalDocumentChange(
    new Map(getInternalDocumentChangeEntries(bound)),
    {
      classifications,
      createRoots: bound.createRoots,
      deleteRoots: bound.deleteRoots,
      records: getInternalDocumentChangeRecords(bound),
      v4: getDocumentChangeV4Source(bound),
    }
  );
};
