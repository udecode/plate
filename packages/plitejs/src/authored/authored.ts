import { authoredDocumentCapabilityPoint } from '../core/authored-document-capability';
import {
  authoredDirectProperties,
  getAuthoredUpdateView,
  isAuthoredPreLiftedProposal,
  registerAuthoredRuntime,
} from '../core/authored-runtime';
import { authoredVeto } from '../core/authored-veto';
import { getBranchTrustedSource } from '../core/branch-host';
import { type DraftStep, UNSCOPED_ORIGINS } from '../core/change/builder';
import {
  applyDocumentChangeValue,
  attachHeuristicV4Steps,
  attachV4Steps,
  createInternalDocumentChange,
  createRegisterDocumentChange,
  type DocumentChange,
  filterDocumentChangeRegisterKeys,
  filterDocumentChangeRoots,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRanges,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  getV4Steps,
  transformInternalDocumentChange,
  valueRoot,
  valueRootIndex,
  valueRootNodes,
  withDocumentChangeRecords,
  documentChangeBetween,
} from '../core/change/document-change';
import {
  DocumentIndex,
  type NodeList,
  rootIndexOf,
} from '../core/change/document-index';
import { jsonEqual } from '../core/change/json';
import {
  copyFields,
  lazyRootOf,
  visitRootNames,
  setLazyRoot,
} from '../core/change/lazy-root';
import {
  isRootChangeRangeReplaced,
  type RootChange,
} from '../core/change/root-change';
import type { JsonEditorValue, JsonNode } from '../core/change/tokens';
import {
  extractRegisterSteps,
  extractV4Between,
} from '../core/change/v4/extract';
import { cloneValue } from '../core/clone';
import {
  type CommandProjection,
  type CommandProjectionMap,
  type EditorFrameRecording,
  projectionMapOf,
  registerEditorCommandDocument,
} from '../core/command-document';
import {
  getCommandFrameStoredValue,
  prepareCommandFrame,
} from '../core/command-frame';
import { registerEditorContent } from '../core/content';
import { elementSplitOutput } from '../core/default-storage';
import {
  admitDocument,
  documentAdmissionPoint,
} from '../core/document-admission';
import {
  type EditorDocumentRecorder,
  registerEditorDocumentRecorder,
  registerEditorDraftGuard,
  registerEditorDraftView,
  registerEditorFitsByLook,
} from '../core/document-recorder';
import {
  isDocumentView,
  isDocumentViewReading,
} from '../core/document-view-read';
import { getEditorLifetime } from '../core/editor-lifetime';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
  type InternalEditorRuntime,
} from '../core/editor-runtime';
import {
  holdsOneText,
  type InternalEditorSchemaApi,
  withoutGeneration,
} from '../core/editor-schema';
import { loadElementIds } from '../core/element-id';
import { getViewLensSession, isEditorLensView } from '../core/lens-host';
import { notifyObservers } from '../core/lifecycle-error';
import { getEditorSessionRecords, getOwnerStore } from '../core/owner-store';
import { definePlugin } from '../core/plugin';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from '../core/plugin-registry';
import {
  type AuthoredLocationMap,
  authoredLocationMap,
} from '../core/project-range';
import { readingCovered } from '../core/property-validity';
import {
  advanceRecordingFrontier,
  applyDocumentChange,
  currentRecordingFrontierCheckpoint,
  findEditorUndoStepIds,
  getActiveEditorUpdateId,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getActiveEditorUpdateTags,
  getTransactionSnapshot,
  hasEditorHistoryRuntime,
  hasEditorPendingHistoryReplay,
  hasPriorDraftActivity,
  hasUnrecordedDraftSteps,
  isEditorDryRun,
  isDocumentRecordsReplacement,
  isPresentationComposing,
  notifyEditorViewState,
  notifyPresentationViewState,
  readEditorHistoryRevertRoots,
  subscribePresentationComposition,
  undoEditorHistoryStepById,
  withEditorDocumentProjection,
} from '../core/public-state';
import {
  applyRecordOps,
  composeRecordOps,
  deriveValue,
  getRecordEntries,
  getValueRecords,
  NO_RECORD_OPS,
  type RecordStore,
  withValueRecords,
} from '../core/record-store';
import {
  EditorReadOnlyError,
  EditorRefusalError,
  publishEditorRefusal,
  subscribeEditorRefusals,
} from '../core/refusal';
import { completeChildrenAt } from '../core/representation';
import {
  changedRootsOf,
  orphanedValueRoots,
  rootsDeletedByName,
} from '../core/root-ownership';
import type { CompiledEditorSchema } from '../core/schema-compiler';
import {
  crossesUniqueTarget,
  holdsUniqueKey,
  tracksPlaces,
  uniquePropertiesOf,
} from '../core/schema-compiler';
import { registerSettlementTransformHost } from '../core/settlement-transform-host';
import { isBoundToSharedRoom, readSyncWriterScope } from '../core/shared-room';
import * as storedIds from '../core/stored-element-id';
import { gridHoldersOf, gridRolesOf } from '../core/survival';
import {
  createSyncRefusal,
  readEditorSyncPolicy,
  subscribeSyncPolicy,
  type SyncAuthoredCapability,
} from '../core/sync-runtime';
import {
  type TxDeclaredMethod,
  txOnly,
  type TxOnlyMethod,
  txStored,
} from '../core/tx-only';
import { markUpdateBreaksAutomaticHistory } from '../core/update-policy';
import {
  getPlacementGeneration,
  nextMintedGeneration,
  subscribeCommittedPlacement,
} from '../core/view-carets';
import {
  assertWritablePresentationMode,
  getBaseViewPresentation,
  isProposeOnlyPresentation,
  refuseWritePolicy,
  type ViewPresentation,
} from '../core/view-presentation';
import { countCoreWork } from '../core/work';
import type { Comparison } from '../diff';
import {
  getViewAuthor,
  getViewDocument,
  getViewPresentation,
  isProposeOnlyView,
} from '../editor-runtime-view';
import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  HistoryResult,
  NodeKey,
  Plugin,
  PluginDependencyReferenceFor,
  Selection,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { EditorJsonObject } from '../interfaces/json';
import type { Location } from '../interfaces/location';
import type { Descendant } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { randomUuid } from '../internal/random-uuid';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../internal/root-location';
import {
  indexAuthoredChanges,
  type Occurrence,
  readAuthoredDetails,
  readAuthoredGroupDetails,
  rangesOfOccurrences,
} from './changes';
import {
  type AuthoredComparisonImportResult,
  proposeAuthoredComparison,
} from './comparison';
import {
  detectAuthoredConflicts,
  hasPotentialEitherOrConflict,
  resolveConflictBatch,
} from './conflicts';
import {
  claimOf,
  coveredDeletionsOf,
  decide,
  isRefusal,
  spareGuardOver,
} from './decision';
import {
  authoredAdmission,
  createDocumentMarksValidator,
} from './facts/admission';
import { carriedIn, compactClaims } from './facts/compact';
import { createDependencies, type Dependencies } from './facts/dependencies';
import { editingChangeOf, isEditingChange } from './facts/editing';
import {
  claimsOf,
  factsOf,
  isAccepted,
  isSettledDeletion,
  marksOf,
  type ReviewFacts,
  standingClaimsOf,
} from './facts/facts';
import {
  changeClaimsIn,
  decidedChangesIn,
  grantCovers,
  isCompoundWithdrawalStep,
  syncDecisionOf,
  withdrawsOnlyActor,
} from './facts/grant';
import {
  authoredRecords,
  type ContextRecord,
  EVENTS,
  eventIdOf,
  eventRecordOf,
  incarnationOf,
  incarnationOfLink,
  incarnationTokenOf,
  isMetaDataObject,
  type LandedRecord,
  landedOf,
  META,
  putContexts,
  putEvents,
  putLanded,
  putMeta,
  sweepOrphanMetaOps,
  VERDICTS,
  withStore,
} from './facts/records';
import {
  commitAuthoredActors,
  verdictBatchOf,
  writesAuthored,
} from './facts/replay';
import { authoredWritesOf } from './facts/writes';
import {
  type AuthoredFormatProjection,
  projectAuthoredBlocks,
  projectAuthoredDocumentUnder,
} from './format';
import { type BookSink, type BookView, ChangeBook } from './ledger/book';
import {
  createReviewLedger,
  firstShownGroupRank,
  getReviewLedger,
  holdsSite,
  ReviewLedger,
  type ViewPlaces,
} from './ledger/ledger';
import { contentRootsOf, rootOf } from './ledger/roots';
import { blockFactsOf, holdsMembers, isBuilt } from './ledger/runs';
import {
  type AuthoredRefusal,
  storesGeneratedValues,
  GENERATED_VALUES_REFUSAL,
  frameRefusal,
  isAuthoredRefusal,
  proposalRefusal,
  splitOneTextRefusal,
  unplaced,
  unrepresentable,
} from './refusal';
import {
  authoredResolveSchemaOf,
  storedResolveSchemaOf,
} from './resolve-schema';
import { characterAlignedChange, decidedContentChange } from './tree/alignment';
import { closeCommandValues, generatedOf } from './tree/command-values';
import { relinkCuts } from './tree/cuts';
import { isGridLocked, refuseGridUpdate } from './tree/grid';
import { joinCompares } from './tree/halves';
import { acceptedValues, type FormatTag, type Standing } from './tree/layers';
import {
  AUTHORED_MARKS_KEY,
  type AuthoredMark,
  authoredMarksSchema,
  followsOf,
  isAuthoredSetValued,
  readAuthoredMarks,
  readMembers,
} from './tree/marks';
import {
  changesOnlyProperties,
  emptiedStruckLine,
  recordAuthoredSteps,
} from './tree/record';
import { completeProposed, framedChild } from './tree/record-completion';
import {
  changedSitesOf,
  NO_SPARE_WRITES,
  type SpareBlocks,
  spareWritesChange,
  sparesFor,
  storesSpares,
} from './tree/reserves';
import {
  type AuthoredResolveSchema,
  claimsBreakBefore,
  projectAuthoredValue,
  isTextBlock,
  pastFollowers,
  resolveAuthoredChildren,
} from './tree/resolve';
import { spareBlock, spareRoot } from './tree/spare-lines';
import type {
  AuthoredBlockResolutionOption,
  AuthoredChange,
  AuthoredChangeDetails,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredChangesDelta,
  AuthoredConflict,
  AuthoredConflictPolicy,
  AuthoredDecision,
  AuthoredDroppedChange,
  AuthoredGroupDetails,
  AuthoredGroupQuery,
  AuthoredOptions,
  AuthoredOutcome,
  AuthoredPage,
  AuthoredQuery,
  AuthoredResult,
  AuthoredReview,
  AuthoredRewindTarget,
  AuthoredView,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from './types';

type AuthoredRead = {
  view: () => AuthoredView;
  change: (id: string) => AuthoredChange | null;
  /**
   * Pending changes in document order, a page at a time. The cursor names the
   * next change and falls back to the last one read, and reads as stale when
   * both have left.
   */
  changes: (query?: AuthoredQuery) => AuthoredPage;
  details: (id: string) => AuthoredChangeDetails | null;
  /**
   * What the card holding a pending change shows, from its first `limit`
   * changes in document order, or all of them without one. Null when the id
   * names no pending change. A limit that is not a positive safe integer
   * throws.
   */
  groupDetails: (
    changeId: string,
    options?: Readonly<{ limit?: number }>
  ) => AuthoredGroupDetails | null;
  /**
   * Pending suggestion cards in document order, optionally scoped to a place
   * (`at`) and/or author (`authorId`). When `at` is omitted, returns all
   * pending cards across the document. On a preview view, `at` must be a
   * node's key or path, as `AuthoredQuery.at` says, and content the preview
   * hides between two texts of a block reads on the block only.
   */
  groups: (query?: AuthoredGroupQuery) => readonly AuthoredChangeGroup[];
  /** The card holding a pending change. */
  groupOf: (changeId: string) => AuthoredChangeGroup | null;
  /**
   * The pending member changes of the card holding `changeId`, in document
   * order, each with its live opaque incarnation tokens. Null when `changeId`
   * names no pending change.
   */
  groupMembers: (changeId: string) => readonly AuthoredChangeMember[] | null;
  /**
   * How a change id (or one specific opaque incarnation token) stands in the
   * review of the stored document, the same in every view, on every peer and
   * after a reload. Pending while the stored document holds any of its marks.
   * Otherwise the verdict on its decided incarnation proposed last (or that
   * specific incarnation), or contested when that incarnation holds both an
   * accept and a reject. Null when the change left with no verdict, as when a
   * decided table or row took it, an Editing removal deleted it or its author
   * withdrew it, or when the document never held the id.
   */
  outcome: (id: string, incarnation?: string) => AuthoredOutcome | null;
  /**
   * Whether a stored grid element, such as a table, takes no write that
   * reshapes it or sizes its rows and columns: it waits as a pending deletion
   * or holds a pending row, column or format change of a change that does not
   * insert it whole.
   */
  gridLocked: (node: unknown) => boolean;
  /** What review reads on a node of the stored document. */
  reviewOf: (node: unknown) => AuthoredReview;
  /**
   * Whether a recorded review decision matching `target` can currently be
   * rewound via history on this view. Returns `false` when History is not
   * installed, the view is read-only or propose-only, a replay is pending, or
   * no matching decision step sits on the undo stack.
   */
  canRewind: (target?: AuthoredRewindTarget) => boolean;
  /**
   * Cross-author either-or conflict pairs in canonical document order.
   * Optionally filter to conflicts touching one `changeId` or card `groupId`.
   */
  conflicts: (
    query?: Readonly<{ changeId?: string; groupId?: string }>
  ) => readonly AuthoredConflict[];
  /**
   * Verified top-level blocks of the active view (composed through active
   * preview and `EditorLens`) showing a pending change, card/group, or stored
   * document range, in ascending document order. Returns `[]` when the target
   * is unknown, decided, ownerless/hidden in the active preview, or filtered
   * out by a lens.
   */
  viewBlocks: (target: AuthoredViewBlockTarget) => readonly AuthoredViewBlock[];
};

type AuthoredUpdate = {
  /**
   * Accept or reject changes in this update, which records nothing. Several
   * decisions decide together, so changes that wait on each other can be
   * accepted and rejected in one call. A blocked result names the changes to
   * decide with them. Pass `cascade: true` on a single-author `at`, `changes`,
   * or `groups` decision to include required same-author dependencies
   * atomically while still returning `blocked` on foreign-author dependencies.
   */
  decide: TxDeclaredMethod<
    (
      decisions: AuthoredDecision | readonly AuthoredDecision[]
    ) => AuthoredResult
  >;
  /**
   * Take back this editor's author's own pending changes as if never
   * proposed: rejected with no verdict record and no held member. A change
   * whose mark stays stored, such as a copy under a split's tag, gets a
   * rejection record. Another author's change gives an invalid result.
   */
  withdraw: TxDeclaredMethod<
    (changes: readonly AuthoredChange[]) => AuthoredResult
  >;
  /** Record this update's writes under one change, whatever the intent. */
  propose: TxOnlyMethod<
    (options?: { changeId?: string; data?: EditorJsonObject }) => string
  >;
};

export type AuthoredPlugin = Plugin<{
  activate: true;
  api: {
    /**
     * Publish the selected groups of a validated fixed-revision comparison as
     * native proposals under the calling view's author. Reads the whole
     * document (`editor.read.value()`), validates its schema, content, and
     * envelope (`meta` and `records`), and returns `unchanged` without writing
     * when accepting the importer's own pending changes unmarked in the
     * selection's document already yields that document.
     *
     * By default (`granularity: 'document'`), all selected groups land under
     * one change ID. Pass `granularity: 'block'` to emit one independently
     * decidable change ID per changed top-level block (coupling only edits
     * that cannot be decided independently) in a single atomic commit while
     * preserving admission-protected (locked) blocks; text edits in separate
     * paragraphs also form separate review cards, while adjacent whole-block
     * marks retain standard card-adjacency folding and remain individually
     * decidable by change ID.
     *
     * Returns `applied` only when accepting the emitted proposals alone gives
     * the effective target document and rejecting them alone gives the
     * document it started from, with every other suggestion left pending;
     * writes nothing and returns `blocked` when it cannot. Review can still
     * hold a proposal's decision until a pending change it waits on is
     * decided. An error that escapes the update after the proposal commits
     * propagates.
     */
    proposeComparison: (
      input: Readonly<{
        comparison: Comparison;
        data?: EditorJsonObject;
        granularity?: 'block' | 'document';
        groupIds?: readonly string[];
      }>
    ) => AuthoredComparisonImportResult;
    /**
     * Rewind one recorded review decision step back to pending via causal
     * selective history undo. Works identically in a single editor and a live
     * sync room (where room admission settles asynchronously via take-back
     * validation on the single decision step).
     */
    rewind: (target?: AuthoredRewindTarget) => HistoryResult;
    setView: (view: AuthoredView) => void;
    /**
     * Calls the listener once for each commit that changes the review, with
     * one frozen delta every listener of this view shares.
     */
    subscribeChanges: (
      listener: (delta: AuthoredChangesDelta) => void
    ) => () => void;
    /**
     * Calls the listener with each change the editor refused whole, after it
     * rolled back, and with each view switch it refused.
     */
    subscribeRefusals: (
      listener: (refusal: AuthoredRefusal) => void
    ) => () => void;
  };
  contributions: true;
  dependencies: readonly [PluginDependencyReferenceFor<typeof authoredRecords>];
  name: 'authored';
  read: AuthoredRead;
  schema: typeof authoredMarksSchema;
  update: AuthoredUpdate;
}>;

/** Deterministic ids, clock and starting intent for tests. */
export type AuthoredTestOptions = AuthoredOptions &
  Readonly<{
    createChangeId?: () => string;
    /** Ids for a change proposed again after its decision. */
    createIncarnationId?: () => string;
    createTagId?: () => string;
    intent?: 'edit' | 'propose';
    now?: () => number;
    /**
     * Record what a feature's veto refuses in Suggesting, such as a code block,
     * as content loaded from elsewhere can hold it. A write review cannot show
     * in a table, such as a lone new cell, still refuses.
     */
    vetoes?: false;
  }>;

type Forced = Readonly<{
  at: number;
  changeId: string;
  data?: EditorJsonObject;
  inc?: string;
}>;

const normalizeAuthoredView = (view: AuthoredView): AuthoredView =>
  view.intent !== undefined
    ? { intent: view.intent }
    : { preview: getDefined(view.preview) };

type UpdatePhase = {
  compoundWithdrawPropose: boolean;
  decidedNonWithdraw: boolean;
  decisionSpans: Array<
    Readonly<{ after: EditorDocumentValue; before: EditorDocumentValue }>
  >;
  initialBefore?: JsonEditorValue;
  postWithdrawCheckpoint?: ReturnType<typeof advanceRecordingFrontier>;
  postWithdrawValue?: JsonEditorValue;
  withdrawChange?: DocumentChange;
  withdrawToken?: string;
  withdrawnIds: Set<string>;
};

const matchesForcedClaim = (
  claim: Readonly<{ author: string; change: string; inc?: string }>,
  forced: Readonly<{ changeId: string; inc?: string }>,
  writer: string
) =>
  claim.change === forced.changeId &&
  claim.author === writer &&
  (forced.inc === undefined || claim.inc === forced.inc);

const hasForcedReplacementWrite = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  change: DocumentChange,
  forced: Readonly<{ changeId: string; inc?: string }>,
  writer: string
): boolean => {
  const { writes } = authoredWritesOf({ after, before, change });

  return writes.some((write) => {
    switch (write.kind) {
      case 'born':
      case 'rehomed': {
        return write.under.some((claim) =>
          matchesForcedClaim(claim, forced, writer)
        );
      }
      case 'claimed':
      case 'minted': {
        return matchesForcedClaim(write.claim, forced, writer);
      }
      case 'set': {
        return (
          write.added.some((claim) =>
            matchesForcedClaim(claim, forced, writer)
          ) ||
          write.under.some((claim) => matchesForcedClaim(claim, forced, writer))
        );
      }
      default: {
        return false;
      }
    }
  });
};

type BatchMetaEntry = Readonly<{
  at: number;
  author: string;
  change: string;
  data: EditorJsonObject;
  inc?: string;
}>;

type BatchMetaState = {
  defer: boolean;
  entries: BatchMetaEntry[];
};

type AuthoredState = {
  authorId: (writing: Editor) => string | null;
  batchMeta: WeakMap<object, BatchMetaState>;
  createChangeId: () => string;
  /** Updates whose writes record under one change, by update id. */
  forced: WeakMap<object, Forced>;
  marks: ReturnType<typeof createDocumentMarksValidator>;
  now: () => number;
  ownerPlugin: symbol;
  /** Updates that decide changes and record nothing, by update id. */
  passThrough: WeakSet<object>;
  pending: WeakMap<ViewPresentation, AuthoredView>;
  phases: WeakMap<object, UpdatePhase>;
  /** Updates refused, by update id, so a refusal caught inside one holds. */
  refused: WeakMap<object, AuthoredRefusal>;
  views: WeakMap<ViewPresentation, AuthoredView>;
};

const phaseOf = (state: AuthoredState, update: object): UpdatePhase => {
  let phase = state.phases.get(update);

  if (!phase) {
    phase = {
      compoundWithdrawPropose: false,
      decidedNonWithdraw: false,
      decisionSpans: [],
      withdrawnIds: new Set(),
    };
    state.phases.set(update, phase);
  }

  return phase;
};

const STATES = new WeakMap<object, AuthoredState>();

const elementOf = (props: Readonly<Record<string, unknown>>): Element => ({
  ...props,
  children: [],
  type: String(props.type),
});

const isReplay = (tags: readonly string[]) =>
  tags.includes('historic') || tags.includes('collaboration');

const isStruck = (editor: Editor, node: unknown) => {
  if (!readAuthoredMarks(node).some((mark) => mark.kind === 'delete')) {
    return false;
  }

  const draft = getViewDocument(editor)
    ? undefined
    : (
        getTransactionSnapshot(editor) ??
        getTransactionSnapshot(getEditorRuntimeOwner(editor))
      )?.builder.value;
  const facts = factsOf(draft ?? storedValue(editor));

  return (
    isSettledDeletion(node, facts) ||
    marksOf(node, facts).some((mark) => mark.kind === 'delete')
  );
};

const emptiedInUpdate = (editor: Editor, point: Point, document: unknown) => {
  const builder = (
    getTransactionSnapshot(editor) ??
    getTransactionSnapshot(getEditorRuntimeOwner(editor))
  )?.builder;

  if (!builder) return false;

  const root = point.root ?? 'main';
  const index = builder.getIndex(root);

  if (index.nodes !== document) return false;

  const at = index.positionAt(point);
  const facts = factsOf(storedValue(editor));
  const marks = (props: unknown) => marksOf(props, facts);
  const steps = builder.draftSteps;

  return steps.some((step, first) => {
    const before = step.indexedBefore.get(root);
    const change = getInternalDocumentRootChange(step.change, root);

    if (!before || !change) return false;

    const later = steps.slice(first);
    const after = (position: number, assoc: -1 | 1) =>
      later.reduce<number | null>(
        (mapped, each) =>
          mapped === null
            ? null
            : (getInternalDocumentRootChange(each.change, root)?.mapPos(
                mapped,
                assoc
              ) ?? mapped),
        position
      );
    let position = 0;

    for (let pair = 0; pair < change.sections.length; pair += 2) {
      const length = change.sections[pair];
      const line =
        change.sections[pair + 1] === 0 && length > 0
          ? emptiedStruckLine(before, marks, position, position + length)
          : null;

      position += length;
      if (!line) continue;

      const start = after(line.from, 1);
      const end = after(line.to, -1);

      if (start !== null && end !== null && start <= at && at <= end) {
        return true;
      }
    }

    return false;
  });
};

const positionOf = (value: JsonEditorValue, root: string, point: Point) =>
  valueRootIndex(value, root).positionAt(point);

type WrittenMap = Readonly<{
  after: JsonEditorValue;
  indexes: ReadonlyMap<string, DocumentIndex>;
  map: (
    root: string,
    position: number,
    assoc: -1 | 1
  ) => number | null | undefined;
  root: string;
}>;

const mapPoint = (point: Point, input: WrittenMap, assoc: -1 | 1): Point => {
  const index = input.indexes.get(input.root);

  if (!index) return point;

  const position = input.map(
    input.root,
    positionOf(input.after, input.root, point),
    assoc
  );
  const recorded =
    position === null || position === undefined
      ? null
      : index.pointAt(position, assoc);

  return recorded
    ? { ...point, offset: recorded.offset, path: [...recorded.path] }
    : point;
};

/** Map a selection on the written draft onto the document recorded from it. */
const mapSelection = (
  selection: Selection,
  input: WrittenMap,
  assoc: -1 | 1 = -1
): Selection => {
  if (selection?.kind === 'text') {
    return {
      ...selection,
      anchor: mapPoint(selection.anchor, input, assoc),
      focus: mapPoint(selection.focus, input, assoc),
    };
  }

  const index = input.indexes.get(input.root);

  if (selection?.kind !== 'node' || !index) return selection;

  const draft = DocumentIndex.fromValue(valueRoot(input.after, input.root));
  const mapPath = (path: Path) => {
    const position = input.map(input.root, draft.nodeRange(path).from, 1);
    const entry =
      position === null || position === undefined
        ? null
        : index.nodeStartingAt(position);

    return entry ? [...entry.path] : null;
  };
  const [first, ...rest] = selection.paths.flatMap((path) => {
    const mapped = mapPath(path);

    return mapped ? [mapped] : [];
  });

  if (!first) return null;

  const { paths } = SelectionApi.nodes([first, ...rest], { mode: 'block' });
  const endpoint = (path: Path, fallback: Path) => {
    const mapped = mapPath(path);

    return mapped && paths.some((kept) => PathApi.equals(kept, mapped))
      ? mapped
      : fallback;
  };

  return SelectionApi.nodes(paths, {
    anchorPath: endpoint(selection.anchorPath, paths[0]),
    focusPath: endpoint(selection.focusPath, paths.at(-1) ?? paths[0]),
    mode: selection.mode,
    ...(selection.root === undefined ? {} : { root: selection.root }),
  });
};

// Tests that count work turn the check off with PLITE_LAW_CHECK=0, because its
// projection reads every mark again. PLITE_LAW_CHECK=content checks the
// content and not the selection.
const framedLawCheck = () => {
  const env = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;

  return env?.NODE_ENV === 'test' ? env.PLITE_LAW_CHECK : '0';
};

const isEmptiedGrid = (
  node: JsonNode,
  holdsParts: (node: object) => boolean
): boolean =>
  holdsParts(node) &&
  (node.children ?? []).every(
    (child) => holdsParts(child) && isEmptiedGrid(child, holdsParts)
  );

// Accepting drops lines completion built that end their list as the commands
// left them, since nothing written needs them.
const listAcceptsTo = (
  acceptedList: readonly JsonNode[],
  wroteList: readonly JsonNode[],
  holdsParts: (node: object) => boolean,
  reservedId: boolean
): boolean => {
  const withoutEmptiedGrids = (list: readonly JsonNode[]) =>
    list.filter((node) => !isEmptiedGrid(node, holdsParts));
  const accepted = withoutEmptiedGrids(acceptedList);
  const wrote = withoutEmptiedGrids(wroteList);
  const propsMatch = (left: JsonNode, right: JsonNode) =>
    reservedId
      ? storedIds.alike(nodePropsOf(left), nodePropsOf(right))
      : jsonEqual(nodePropsOf(left), nodePropsOf(right));
  let end = wrote.length;

  while (end > accepted.length && isBuilt(getDefined(wrote[end - 1]))) {
    end -= 1;
  }

  return (
    end === accepted.length &&
    accepted.every((node, index) => {
      const other = getDefined(wrote[index]);

      return (
        jsonEqual(node, other) ||
        (!!node.children &&
          !!other.children &&
          propsMatch(node, other) &&
          listAcceptsTo(node.children, other.children, holdsParts, reservedId))
      );
    })
  );
};

const acceptsTo = (
  accepted: JsonEditorValue,
  wrote: JsonEditorValue,
  holdsParts: (node: object) => boolean,
  reservedId: boolean
) => {
  const { children, records: _records, roots = {}, ...fields } = accepted;
  const {
    children: wroteChildren,
    records: _wroteRecords,
    roots: wroteRoots = {},
    ...wroteFields
  } = wrote;
  const names = Object.keys(roots);

  return (
    jsonEqual(fields, wroteFields) &&
    listAcceptsTo(children, wroteChildren, holdsParts, reservedId) &&
    jsonEqual(names.toSorted(), Object.keys(wroteRoots).toSorted()) &&
    names.every((name) =>
      listAcceptsTo(
        getDefined(readNamedRootChildren(roots, name)),
        getDefined(readNamedRootChildren(wroteRoots, name)),
        holdsParts,
        reservedId
      )
    )
  );
};

const assertFramedLaw = (
  input: EditorFrameRecording,
  schema: AuthoredResolveSchema,
  selection: boolean,
  mapAfter: () => CommandProjectionMap
) => {
  const { frame, root, stored } = input;
  const written = contentOf(stored.value);
  const accepted = contentOf(
    projectAuthoredValue(stored.value, 'proposed', schema).value
  );

  if (
    !acceptsTo(
      accepted,
      contentOf(frame.value),
      gridHoldersOf(schema.ownership),
      schema.ownership.reservedElementId !== null
    )
  ) {
    throw new Error(
      `A framed recording does not accept to what its commands wrote: ${JSON.stringify(
        { accepted: accepted.children, wrote: frame.value.children }
      )}`
    );
  }
  if (
    !selection ||
    frame.selection?.kind !== 'text' ||
    stored.selection?.kind !== 'text'
  ) {
    return;
  }

  const map = mapAfter();
  const index = DocumentIndex.fromValue(valueRoot(accepted, root));

  for (const edge of ['anchor', 'focus'] as const) {
    const position = positionOf(written, root, stored.selection[edge]);
    const expected = frame.selection[edge];

    // A caret at a struck leaf's edge maps between leaves, where it reads as
    // the end of one or the start of the next.
    if (
      !(['backward', 'forward'] as const).some((association) =>
        ([-1, 1] as const).some((assoc) => {
          const projected = map.toProjected(root, position, association);
          const point =
            projected === null ? null : index.pointAt(projected, assoc);

          return (
            point !== null &&
            point.offset === expected.offset &&
            PathApi.equals(point.path, expected.path)
          );
        })
      )
    ) {
      throw new Error(
        `A framed recording does not accept to its commands' ${edge}: ${JSON.stringify(
          {
            accepted: valueRoot(accepted, root),
            stored: stored.selection[edge],
            whereCommandsLeftIt: expected,
            written: valueRoot(written, root),
          }
        )}`
      );
    }
  }
};

// Owners reading their stored document, which their own preview would
// otherwise project the review marks out of.
const STORED_READS = new WeakSet<Editor>();

const NO_ROOTS: ReadonlySet<string> = new Set();

// One publisher per view runtime, so every listener of a view gets one delta
// per commit.
const PUBLISHERS = new WeakMap<
  InternalEditorRuntime,
  {
    ledger: ReturnType<typeof ledgerOf>;
    listeners: Set<(delta: AuthoredChangesDelta) => void>;
    sink: BookSink;
    stop: () => void;
  }
>();

const storedRead = <T>(editor: Editor, read: (owner: Editor) => T): T => {
  const owner = getEditorRuntimeOwner(editor);

  if (STORED_READS.has(owner)) return read(owner);
  STORED_READS.add(owner);
  try {
    return read(owner);
  } finally {
    STORED_READS.delete(owner);
  }
};

const findStoredNodeById = (
  value: JsonEditorValue,
  id: string
): JsonNode | undefined => {
  const walk = (nodes: readonly unknown[]): JsonNode | undefined => {
    for (const item of nodes) {
      if (typeof item !== 'object' || item === null) continue;
      const node = item as JsonNode;

      if (node.id === id) return node;
      if (Array.isArray(node.children)) {
        const found = walk(node.children);

        if (found) return found;
      }
    }

    return undefined;
  };

  const inMain = walk(value.children);

  if (inMain) return inMain;
  if (value.roots) {
    for (const rootChildren of Object.values(value.roots)) {
      const found = walk(rootChildren);

      if (found) return found;
    }
  }

  return undefined;
};

const FOREIGN_DOCUMENT_BOOKS = new WeakMap<JsonEditorValue, BookView>();

const storedValue = (editor: Editor): JsonEditorValue => {
  const viewDocument = getViewDocument(editor);

  if (viewDocument) return viewDocument;

  return storedRead(editor, (owner) => owner.read.value() as JsonEditorValue);
};

// A cursor is the query it pages, the next change and the last one read.
const readCursor = (cursor: string): readonly [string, string, string] => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(cursor);
  } catch {
    parsed = null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 3 ||
    parsed.some((part) => typeof part !== 'string')
  ) {
    throw new Error('Stale authored page cursor.');
  }

  return parsed as [string, string, string];
};

/**
 * A review read on a preview named a point or a range, which a preview does
 * not read: it reads the changes of a node by its key or path.
 */
export class AuthoredPlaceError extends Error {
  override name = 'AuthoredPlaceError';

  constructor() {
    super(
      "A preview reads review changes by a node's key or path, not by a point or a range."
    );
  }
}

const NOTHING_DISSOLVES = () => false;

// The pending changes touching a place of the document the view shows, in
// document order: a node holds the changes on the stored content it shows,
// and a point or a range, read only off a preview, the changes with a range
// that intersects it.
const placeIds = (
  editor: Editor,
  book: ReturnType<typeof changesOf>,
  at: Location | NodeKey,
  places: ViewPlaces | null,
  options: Readonly<{
    pathOf?: (key: NodeKey) => Path | null | undefined;
    value?: JsonEditorValue;
  }> = {}
): string[] => {
  const viewRoot = getEditorRuntimeRoot(editor);

  if (typeof at === 'string' || PathApi.isPath(at)) {
    const path =
      typeof at === 'string'
        ? options.pathOf
          ? options.pathOf(at)
          : editor.read.nodes.path(at)
        : at;
    const index =
      places?.index ??
      valueRootIndex(options.value ?? storedValue(editor), viewRoot);
    let from: number;
    let to: number;

    if (!path) return [];
    try {
      ({ from, to } = index.nodeRange(path));
      // A preview pairs a text's close with the close of a leaf it hides
      // after the text, which keeps a caret beside struck letters on its
      // side, so a text reads up to its close and the hidden leaf reads on
      // the block alone.
      if (typeof index.node(path).text === 'string') to -= 1;
    } catch {
      return [];
    }

    return book.pendingInOrder(
      book.idsShown(
        viewRoot,
        places ? places.spans(from, to) : [[from, to]],
        places?.dissolves ?? NOTHING_DISSOLVES
      )
    );
  }
  if (places) throw new AuthoredPlaceError();

  let range: Range;

  if (RangeApi.isRange(at)) {
    const bothRootless =
      at.anchor.root === undefined && at.focus.root === undefined;
    const root = bothRootless
      ? viewRoot
      : (at.anchor.root ?? at.focus.root ?? 'main');

    range = {
      ...at,
      anchor: { ...at.anchor, root },
      focus: { ...at.focus, root },
    };
  } else if (PointApi.isPoint(at)) {
    const point = at.root === undefined ? { ...at, root: viewRoot } : at;

    range = { anchor: point, focus: point };
  } else {
    return [];
  }

  const [start, end] = RangeApi.edges(range);

  if (
    start.path.length === 0 ||
    end.path.length === 0 ||
    (start.root ?? 'main') !== (end.root ?? 'main')
  ) {
    return [];
  }

  return book.pendingInOrder(
    [
      ...book.idsIn(
        start.root ?? viewRoot,
        getDefined(start.path[0]),
        getDefined(end.path[0]) + 1
      ),
    ].filter((id) =>
      getDefined(book.change(id)).ranges.some(
        (candidate) => RangeApi.intersection(candidate, range) !== null
      )
    )
  );
};

const ledgerOf = (editor: Editor) =>
  getDefined(getReviewLedger(getEditorRuntimeOwner(editor)));

const filterBookView = (
  book: BookView,
  isAllowed: (id: string) => boolean
): BookView => {
  const isSuppressedGroup = (id: string): boolean => {
    if (!isAllowed(id)) return true;
    const members = book.members(id);

    return members.some((entry) => !isAllowed(entry.id));
  };

  return Object.freeze({
    cardsOf: (ids) =>
      book
        .cardsOf(ids.filter(isAllowed))
        .filter((group) => !isSuppressedGroup(group.id)),
    change: (id) => (isAllowed(id) ? book.change(id) : null),
    changeSpansIn: (root, changeId) =>
      isAllowed(changeId) ? book.changeSpansIn(root, changeId) : [],
    firstRankIn: (root, groupId) =>
      isSuppressedGroup(groupId) ? null : book.firstRankIn(root, groupId),
    groupOf: (id) => (isSuppressedGroup(id) ? null : book.groupOf(id)),
    groupSpansIn: (root, groupId) =>
      isSuppressedGroup(groupId) ? [] : book.groupSpansIn(root, groupId),
    has: (id) => isAllowed(id) && book.has(id),
    idsAuthoredBy: (authorId) => {
      const ids = new Set<string>();

      for (const id of book.idsAuthoredBy(authorId)) {
        if (isAllowed(id)) ids.add(id);
      }

      return ids;
    },
    *idsFrom(from) {
      for (const id of book.idsFrom(from)) {
        if (isAllowed(id)) yield id;
      }
    },
    idsIn: (root, from, to) => {
      const ids = new Set<string>();

      for (const id of book.idsIn(root, from, to)) {
        if (isAllowed(id)) ids.add(id);
      }

      return ids;
    },
    idsShown: (root, spans, dissolves) => {
      const ids = new Set<string>();

      for (const id of book.idsShown(root, spans, dissolves)) {
        if (isAllowed(id)) ids.add(id);
      }

      return ids;
    },
    inCard: (group) => {
      if (isSuppressedGroup(group)) return () => false;
      const check = book.inCard(group);

      return (id) => isAllowed(id) && check(id);
    },
    members: (id) =>
      isSuppressedGroup(id)
        ? []
        : book.members(id).filter((entry) => isAllowed(entry.id)),
    occurrences: (id) => (isAllowed(id) ? book.occurrences(id) : []),
    pendingInOrder: (ids) => book.pendingInOrder(ids).filter(isAllowed),
    ranksNaming: (incarnations) => book.ranksNaming(incarnations),
  });
};

const changesOf = (editor: Editor, value: JsonEditorValue): BookView => {
  let book: BookView;

  if (isDocumentView(editor)) {
    let cached = FOREIGN_DOCUMENT_BOOKS.get(value);

    if (!cached) {
      cached = new ChangeBook(
        (node) => node,
        () => getCompiledEditorSchema(editor)
      ).sync(value);
      FOREIGN_DOCUMENT_BOOKS.set(value, cached);
    }
    book = cached;
  } else {
    book = ledgerOf(editor).changes(value);
  }

  if (isEditorLensView(editor)) {
    const lensSession = getViewLensSession(editor);
    const snap = lensSession?.projectCurrent('stored');

    if (
      snap &&
      (snap.suppressedAuthoredChangeIds.size > 0 ||
        snap.visibleAuthoredChangeIds !== undefined)
    ) {
      const suppressed = snap.suppressedAuthoredChangeIds;
      const visible = snap.visibleAuthoredChangeIds;

      return filterBookView(
        book,
        (id) =>
          !suppressed.has(id) && (visible === undefined || visible.has(id))
      );
    }
  }

  return book;
};

const lookupOf = (editor: Editor, value: JsonEditorValue, book: BookView) => ({
  changes: { get: (id: string) => book.change(id) ?? undefined },
  gridRoles: gridRolesOf(getCompiledEditorSchema(editor)),
  occurrences: { get: (id: string) => book.occurrences(id) },
  value,
});

type Outcome = 'accept' | 'reject';

/** `value` without its records, which a decision only adds to. */
const contentOf = (value: JsonEditorValue): JsonEditorValue => {
  const { records: _records, ...plain } = value;

  return plain;
};

const contentChangeOf = (change: DocumentChange) =>
  filterDocumentChangeRegisterKeys(
    withDocumentChangeRecords(change, NO_RECORD_OPS),
    () => false
  );

/** Whether `change` only removes tokens, in roots it neither creates nor deletes. */
const onlyRemovesTokens = (change: DocumentChange) =>
  change.createRoots.size === 0 &&
  change.deleteRoots.size === 0 &&
  getInternalDocumentChangeRootKeys(change).every((root) =>
    getDefined(getInternalDocumentRootChange(change, root)).sections.every(
      (value, index) => index % 2 === 0 || value === 0 || value === -1
    )
  );

/**
 * Whether a decision settles by removing text alone, so its undo can take
 * the settlement back apart from everything else it wrote: every change it
 * decides is an accepted deletion of text leaves that each keep an inline
 * sibling, it withdraws nothing, and its text change only removes tokens.
 * Without a withdrawal, the decision's verdicts name every occurrence of
 * every change it acts on.
 */
const settlesTextAlone = (
  value: JsonEditorValue,
  change: DocumentChange,
  decided: readonly string[],
  actions: ReadonlyMap<string, Outcome>,
  occurrencesOf: (id: string) => readonly Occurrence[],
  withdraws: boolean
) => {
  if (withdraws) return false;

  const removed = new Map<NodeList, number>();

  for (const id of decided) {
    if (actions.get(id) !== 'accept') return false;
    for (const { mark, node, path, root } of occurrencesOf(id)) {
      if (mark.kind !== 'delete' || typeof node.text !== 'string') {
        return false;
      }

      let children: NodeList | undefined = valueRootNodes(value, root);

      for (const index of path.slice(0, -1)) {
        children = children?.at(index)?.children;
      }

      if (!children) return false;

      const count = (removed.get(children) ?? 0) + 1;

      if (count >= children.length) return false;
      removed.set(children, count);
    }
  }

  return onlyRemovesTokens(contentChangeOf(change));
};

type OwnRun = Readonly<{ from: number; path: readonly number[]; to: number }>;

const nodePropsOf = ({
  children: _children,
  text: _text,
  ...props
}: JsonNode) => props;

/**
 * The deepest element whose children hold the range as whole blocks, so a
 * join or split in the range lands among the blocks beside it.
 */
const siteOf = (index: DocumentIndex, from: number, to: number) => {
  let site: readonly number[] = [];

  for (const range of index.openContextAt(from)) {
    if (
      range.kind !== 'element' ||
      range.contentFrom > from ||
      range.contentTo < to ||
      isTextBlock(index.node(range.path))
    ) {
      break;
    }
    site = range.path;
  }

  return site;
};

const childrenOf = (index: DocumentIndex, path: readonly number[]): NodeList =>
  path.length === 0 ? index.nodes : (index.node(path).children ?? []);

const holdsOwnStructure = (node: JsonNode, facts: ReviewFacts): boolean =>
  claimsOf(node, facts).some(
    (mark) =>
      (mark.kind === 'join' || mark.kind === 'split') &&
      isEditingChange(mark.change)
  ) || (node.children ?? []).some((child) => holdsOwnStructure(child, facts));

/** The pending joins Editing's claims in `node` say their blocks go with. */
const ownFollowed = (node: JsonNode, facts: ReviewFacts): string[] => [
  ...claimsOf(node, facts).flatMap((mark) => {
    const key = isEditingChange(mark.change) ? followsOf(mark) : undefined;

    return key ? [incarnationOfLink(key)] : [];
  }),
  ...(node.children ?? []).flatMap((child) => ownFollowed(child, facts)),
];

/**
 * The run around blocks `from` to `to` of the element at `path`: a
 * line on either side, where a join in the run or a pending join after it
 * lands, and before it whatever block a join or split in it lands on.
 */
const runAround = (
  index: DocumentIndex,
  path: readonly number[],
  from: number,
  to: number,
  facts: ReviewFacts
): OwnRun => {
  const siblings = childrenOf(index, path);
  const structural = siblings
    .slice(from, to)
    .some((node) => holdsOwnStructure(node, facts));
  let start =
    from > 0 && (structural || isTextBlock(getDefined(siblings.at(from - 1))))
      ? from - 1
      : from;

  const landingPassesOver = (node: JsonNode) =>
    holdsOwnStructure(node, facts) ||
    (structural && isSettledDeletion(node, facts));

  while (start > 0 && landingPassesOver(getDefined(siblings.at(start)))) {
    start -= 1;
  }

  const end = pastFollowers(siblings, to, (node) => claimsOf(node, facts));

  return {
    from: start,
    path,
    to:
      end < siblings.length && isTextBlock(getDefined(siblings.at(end)))
        ? end + 1
        : end,
  };
};

const ownRuns = (
  index: DocumentIndex,
  change: RootChange,
  facts: ReviewFacts
) => {
  const sites = new Map<string, { path: readonly number[]; at: Set<number> }>();

  change.iterChangedRanges((_fromA, _toA, from, to) => {
    const path = siteOf(index, from, to);
    const key = path.join(',');
    const site = sites.get(key) ?? { at: new Set<number>(), path };

    for (const range of index.nodeRangesTouching(from, to)) {
      if (
        (to === from || (range.from < to && range.to > from)) &&
        range.path.length === path.length + 1 &&
        path.every((step, depth) => range.path[depth] === step)
      ) {
        site.at.add(range.path[path.length]);
      }
    }
    sites.set(key, site);
  });

  const runs: OwnRun[] = [];

  for (const { at, path } of sites.values()) {
    for (const child of [...at].toSorted((left, right) => left - right)) {
      const run = runAround(index, path, child, child + 1, facts);
      const last = runs.at(-1);

      if (last && last.path === path && run.from <= last.to) {
        runs[runs.length - 1] = {
          from: Math.min(last.from, run.from),
          path,
          to: Math.max(last.to, run.to),
        };
      } else {
        runs.push(run);
      }
    }
  }

  return runs;
};

/**
 * The contexts a recording minted that its written content rests on, directly
 * or through a kept context's base. Accepting one's own claims can leave a
 * minted context named by nothing, and only content the write changed can name
 * one it minted.
 */
const restedOn = (
  minted: readonly ContextRecord[],
  change: DocumentChange,
  indexes: ReadonlyMap<string, DocumentIndex>
) => {
  if (minted.length === 0) return minted;

  const named = new Set<string>();

  for (const [root, index] of indexes) {
    for (const range of getInternalDocumentChangeRanges(change, root)) {
      for (const { path } of index.nodeRangesTouching(range[2], range[3])) {
        for (const member of readMembers(index.node(path))) {
          if (member.kind === 'in') named.add(member.ctx);
        }
      }
    }
  }
  const bases = new Map(minted.map(({ base, ctx }) => [ctx, base]));

  for (const ctx of named) {
    const base = bases.get(ctx);

    if (base) named.add(base);
  }

  return minted.filter(({ ctx }) => named.has(ctx));
};

/**
 * Accept an Editing write's own claims in its commit, over runs of the
 * blocks the write touched. A join or split whose landing waits on another
 * pending change keeps its claim. Completion is left to the commit's
 * canonical pass, which fills in place as Editing does.
 */
const acceptOwn = (
  change: DocumentChange,
  indexes: ReadonlyMap<string, DocumentIndex>,
  dependencies: Dependencies,
  base: ReviewFacts
) => {
  const minted = new Map(
    dependencies.minted().map((record) => [record.ctx, record] as const)
  );
  const facts: ReviewFacts =
    minted.size === 0
      ? base
      : {
          ...base,
          contexts: {
            get: (ctx) => minted.get(ctx) ?? base.contexts.get(ctx),
            has: (ctx) => minted.has(ctx) || base.contexts.has(ctx),
          },
        };
  const outcome = (id: string) => (isEditingChange(id) ? 'accept' : 'keep');
  // An own mark the resolution keeps pending, such as a deletion inside a
  // line another author's pending join holds, settles nothing.
  const settledBy = (result: readonly JsonNode[]) => {
    const kept = new Set<unknown>();
    const visit = (node: JsonNode) => {
      for (const member of readMembers(node)) kept.add(member);
      node.children?.forEach(visit);
    };

    result.forEach(visit);

    const own = (kind: AuthoredMark['kind']) => (node: unknown) =>
      claimsOf(node, facts).some(
        (mark) =>
          mark.kind === kind && isEditingChange(mark.change) && !kept.has(mark)
      );

    return {
      joins: own('join'),
      removes: own('delete'),
      wholeWhenRemoved: () => false,
    };
  };
  const changes = new Map<string, RootChange>();
  const accepted = new Map(indexes);
  const landed: LandedRecord[] = [];
  const resolveOwn = (nodes: readonly JsonNode[], root: string) => {
    const resolution = resolveAuthoredChildren(nodes, outcome, null, root, {
      dependencies,
      facts,
      stores: true,
    });

    landed.push(...resolution.landed);

    return resolution.children;
  };

  for (const [root, index] of indexes) {
    const rootChange = getInternalDocumentRootChange(change, root);

    if (!rootChange) continue;

    // A run whose element the resolution would change resolves one level up,
    // and one holding a block that goes with a pending join reaches the
    // join's line, so its resolution sees whether that join waits.
    const resolveRun = (first: OwnRun) => {
      for (let run = first; ;) {
        const siblings = childrenOf(index, run.path);
        const keys = new Set(
          siblings
            .slice(run.from, run.to)
            .flatMap((node) => ownFollowed(node, facts))
        );

        if (keys.size > 0) {
          const lines: number[] = [];

          if (run.path.length === 0) {
            countCoreWork('wholeReadNodes', siblings.length);
          }
          siblings.forEach((node, at) => {
            if (blockFactsOf(node).joins.some((key) => keys.has(key))) {
              lines.push(at);
            }
          });

          if (lines.length === 0 && run.path.length > 0) {
            const at = getDefined(run.path.at(-1));

            run = runAround(index, run.path.slice(0, -1), at, at + 1, facts);
            continue;
          }
          run = {
            ...run,
            from: Math.min(run.from, ...lines),
            to: Math.max(run.to, ...lines.map((at) => at + 1)),
          };
        }

        const nodes = siblings.slice(run.from, run.to);

        if (run.path.length === 0) {
          return { nodes, result: resolveOwn(nodes, root), run };
        }

        const shell: JsonNode = {
          ...nodePropsOf(index.node(run.path)),
          children: [...nodes],
        };
        const [only, ...rest] = resolveOwn([shell], root);

        // A join or split on the element's first remaining block can land
        // outside it.
        const leading = nodes.find((node) => !isSettledDeletion(node, facts));

        if (
          only &&
          rest.length === 0 &&
          jsonEqual(nodePropsOf(only), nodePropsOf(shell)) &&
          !(run.from === 0 && leading && holdsOwnStructure(leading, facts))
        ) {
          return { nodes, result: only.children ?? [], run };
        }

        const at = getDefined(run.path.at(-1));

        run = runAround(index, run.path.slice(0, -1), at, at + 1, facts);
      }
    };
    let runs = ownRuns(index, rootChange, facts);
    let spans: Array<
      ReturnType<typeof resolveRun> & Readonly<{ from: number; to: number }>
    > = [];

    // Runs that overlap once resolved, such as one a resolution moved up a
    // level, merge and resolve again. Runs at different levels only nest.
    for (let merged = true; merged; runs = spans.map((span) => span.run)) {
      merged = false;
      spans = [];
      for (const span of runs
        .map(resolveRun)
        .map((entry) => ({
          ...entry,
          from: index.childPosition(entry.run.path, entry.run.from),
          to: index.childPosition(entry.run.path, entry.run.to),
        }))
        .toSorted(
          (left, right) => left.from - right.from || right.to - left.to
        )) {
        const last = spans.at(-1);

        if (!last || span.from >= last.to) {
          spans.push(span);
        } else if (span.to > last.to) {
          spans[spans.length - 1] = {
            ...last,
            run: { ...last.run, to: span.run.to },
            to: span.to,
          };
          merged = true;
        }
      }
    }

    let current = index;
    let composed: RootChange | null = null;

    for (const { from, nodes, result } of spans.toReversed()) {
      if (jsonEqual(result, nodes)) continue;

      const stored = { children: nodes } as JsonEditorValue;
      const settled = { children: result } as JsonEditorValue;
      const aligned =
        characterAlignedChange(stored, settled, settledBy(result)) ??
        documentChangeBetween(stored, settled, {
          isSetValued: isAuthoredSetValued,
        });
      const step = getDefined(
        getInternalDocumentRootChange(aligned, 'main')
      ).embed(current.length, from);

      current = step.apply(current);
      composed = composed ? composed.compose(step) : step;
    }

    if (composed) {
      changes.set(root, composed);
      accepted.set(root, current);
    }
  }

  return changes.size === 0
    ? null
    : {
        change: createInternalDocumentChange(changes),
        indexes: accepted,
        landed,
      };
};

const writtenNamedRoots = (steps: readonly DraftStep[]) => {
  const written = new Set<string>();

  for (const step of steps) {
    if (UNSCOPED_ORIGINS.has(step.origin)) continue;
    for (const [root] of getInternalDocumentChangeEntries(step.change)) {
      if (root !== 'main') written.add(root);
    }
  }

  return written;
};

/**
 * The `authored` plugin with deterministic ids, clock and starting intent,
 * for tests.
 */
export const createAuthoredPlugin = (
  options: AuthoredTestOptions
): AuthoredPlugin => {
  const pluginToken = Symbol('authored');
  const awaitingActivation = new WeakMap<
    object,
    Array<(state: AuthoredState) => void>
  >();
  const createChangeId = options.createChangeId ?? randomUuid;
  // Every saved tag, cut and `over` link carries an id, so ids stay short: a
  // format tag's only has to differ from the other tags on its key, and a
  // cut's from the other cuts in the document.
  const createTagId =
    options.createTagId ??
    (() => randomUuid().replaceAll('-', '').slice(0, 12));
  const now = options.now ?? Date.now;
  let incarnationToken: string | undefined;
  let incarnations = 0;
  // Two peers can propose one decided id again in the same millisecond, so a
  // new incarnation names the runtime that minted it.
  const createIncarnationId =
    options.createIncarnationId ??
    (() => {
      incarnationToken ??= randomUuid().slice(0, 8);
      incarnations += 1;

      return `${incarnationToken}:${incarnations}`;
    });
  const authorOf = (writing: Editor) =>
    getViewAuthor(writing) ??
    (typeof options.authorId === 'function'
      ? options.authorId(writing)
      : options.authorId) ??
    null;
  const stateOf = (editor: Editor) => {
    const state = STATES.get(getEditorRuntimeOwner(editor));

    if (!state) throw new Error('Authored changes are not installed.');

    return state;
  };
  const viewOf = (editor: Editor): AuthoredView => {
    const { views } = stateOf(editor);

    if (isDocumentView(editor)) return { intent: 'edit' };

    let resolved: AuthoredView | undefined;

    for (
      let runtime: InternalEditorRuntime | undefined = getEditorRuntime(editor);
      runtime;
      runtime = runtime.policySource?.current()
    ) {
      const view = runtime.presentation && views.get(runtime.presentation);

      if (view) {
        resolved = view;
        break;
      }
    }

    resolved ??= views.get(
      getBaseViewPresentation(getEditorRuntimeOwner(editor))
    ) ?? {
      intent: 'edit',
    };

    if (resolved.preview !== undefined) return resolved;

    const policy = readEditorSyncPolicy(editor, getViewAuthor(editor));

    if (policy?.access === 'suggest' && resolved.intent === 'edit') {
      return { intent: 'propose' };
    }

    return resolved;
  };
  const applyView = (editor: Editor, view: AuthoredView) => {
    const presentation = getViewPresentation(editor);
    const state = stateOf(editor);

    state.pending.delete(presentation);
    state.views.set(presentation, normalizeAuthoredView(view));
    notifyPresentationViewState(editor, 'authored');
  };
  const applyOnceWordsAreComposed = (editor: Editor) => {
    const presentation = getViewPresentation(editor);
    const stop = subscribePresentationComposition(editor, () => {
      if (isPresentationComposing(editor)) return;
      stop();

      const next = stateOf(editor).pending.get(presentation);

      if (next) applyView(editor, next);
    });
  };
  const requestView = (editor: Editor, view: AuthoredView) => {
    const normalized = normalizeAuthoredView(view);
    const presentation = getViewPresentation(editor);
    if (isProposeOnlyPresentation(presentation)) {
      throw new Error('Cannot change authored mode on a propose-only view.');
    }
    assertWritablePresentationMode(getEditorRuntime(editor), 'authored');
    const state = stateOf(editor);
    const waiting = state.pending.has(presentation);

    if (isPresentationComposing(editor)) {
      state.pending.set(presentation, normalized);
      if (!waiting) applyOnceWordsAreComposed(editor);
      return;
    }

    const current = state.views.get(presentation);
    const modeOf = (value: AuthoredView) =>
      value.intent !== undefined ? value.intent : value.preview;

    if (waiting || !current || modeOf(current) !== modeOf(normalized)) {
      applyView(editor, normalized);
    }
  };
  const settleWaitingView = (editor: Editor) => {
    const waiting = stateOf(editor).pending.get(getViewPresentation(editor));

    if (waiting && !isPresentationComposing(editor)) {
      applyView(editor, waiting);
    }
  };
  const previewModeOf = (editor: Editor) => {
    if (isDocumentView(editor)) return null;

    const view = viewOf(editor);

    return view.preview !== undefined &&
      !STORED_READS.has(getEditorRuntimeOwner(editor))
      ? view.preview
      : null;
  };
  const viewPlacesOf = (editor: Editor) => {
    const preview = previewModeOf(editor);

    return preview
      ? ledgerOf(editor).viewPlaces(
          storedValue(editor),
          preview,
          getEditorRuntimeRoot(editor)
        )
      : null;
  };
  const decisionOn = (
    editor: Editor,
    value: JsonEditorValue,
    decisions: AuthoredDecision | readonly AuthoredDecision[],
    withdraws: boolean,
    token: () => string = createIncarnationId,
    pathOf?: (key: NodeKey) => Path | null | undefined
  ):
    | Readonly<{ result: AuthoredResult }>
    | Readonly<{
        change: DocumentChange;
        result: AuthoredResult;
        /** Whether the change's text settles the decision, apart from its records. */
        settles: boolean;
        value: JsonEditorValue;
      }> => {
    const view = getAuthoredUpdateView(editor);
    const book = changesOf(editor, value);
    const actions = new Map<string, 'accept' | 'reject'>();
    let conflicting = false;

    const stale = new Set<string>();
    const decisionList = [decisions].flat();

    for (const decision of decisionList) {
      if (decision.all === true || decision.at !== undefined) continue;
      const reads = decision.groups ?? decision.changes ?? [];
      const isGroups = decision.groups !== undefined;

      for (const read of reads) {
        const current = isGroups ? book.groupOf(read.id) : book.change(read.id);

        if (current?.id !== read.id || current.revision !== read.revision) {
          stale.add(read.id);
        }
      }
    }
    if (stale.size > 0) {
      return { result: { ids: [...stale], status: 'stale' } };
    }
    let anyCascade = false;
    let allContributingCascade = true;
    const explicitAcceptIds = new Set<string>();
    let onConflict: AuthoredConflictPolicy = 'either-or';

    for (const decision of decisionList) {
      if (decision.onConflict === 'block') {
        onConflict = 'block';
      }
      let decided: readonly string[];

      if (decision.all === true) {
        const baseIds = [...book.idsFrom({})];

        if (decision.authorId === undefined) {
          decided = baseIds;
        } else {
          const authoredIds = book.idsAuthoredBy(decision.authorId);

          decided = baseIds.filter((id) => authoredIds.has(id));
        }
      } else if (decision.at !== undefined) {
        const preview = previewModeOf(view);
        let places: ViewPlaces | null = null;
        let resolvedPathOf = pathOf;

        if (preview !== null) {
          if (typeof decision.at !== 'string' && !PathApi.isPath(decision.at)) {
            throw new AuthoredPlaceError();
          }
          const owner = getEditorRuntimeOwner(editor);
          const update = getActiveEditorUpdateId(editor);
          const phase = update ? stateOf(editor).phases.get(update) : undefined;
          const mutatedInUpdate =
            hasPriorDraftActivity(owner) ||
            Boolean(phase?.decidedNonWithdraw) ||
            Boolean(phase && phase.withdrawnIds.size > 0);

          if (mutatedInUpdate) {
            throw unrepresentable(
              'Cannot decide by place on a preview view after earlier writes in the same update.'
            );
          }
          places = viewPlacesOf(view);
          resolvedPathOf = (key) => view.read.nodes.path(key);
        }

        const place = placeIds(view, book, decision.at, places, {
          pathOf: resolvedPathOf,
          value,
        });

        if (decision.authorId === undefined) {
          decided = place;
        } else {
          const authoredIds = book.idsAuthoredBy(decision.authorId);

          decided = place.filter((id) => authoredIds.has(id));
        }
      } else if (decision.groups !== undefined) {
        decided = decision.groups.flatMap((group) =>
          book.members(group.id).map((entry) => entry.id)
        );
      } else {
        decided = (decision.changes ?? []).map((change) => change.id);
      }

      if (decided.length > 0) {
        const entryCascades =
          decision.all !== true && decision.cascade === true;

        anyCascade ||= entryCascades;
        allContributingCascade &&= entryCascades;
      }

      const isExplicitSingle =
        decision.all !== true &&
        decision.at === undefined &&
        decision.action === 'accept';

      for (const id of decided) {
        conflicting ||=
          (actions.get(id) ?? decision.action) !== decision.action;
        actions.set(id, decision.action);
        if (isExplicitSingle) explicitAcceptIds.add(id);
      }
    }

    const initialIds = [...actions.keys()];

    if (conflicting) return { result: { ids: initialIds, status: 'invalid' } };
    if (initialIds.length === 0) {
      return { result: { ids: initialIds, status: 'unchanged' } };
    }

    const uniformAuthorOf = (id: string): string | null => {
      const occurrences = book.occurrences(id);

      if (occurrences.length === 0) return null;

      const { author } = occurrences[0].mark;

      return occurrences.every(({ mark }) => mark.author === author)
        ? author
        : null;
    };

    let cascadeTarget: Readonly<{
      action: 'accept' | 'reject';
      author: string;
    }> | null = null;

    if (!withdraws && anyCascade && allContributingCascade) {
      let commonAction: 'accept' | 'reject' | undefined;
      let commonAuthor: string | undefined;
      let eligible = true;

      for (const [id, action] of actions) {
        const author = uniformAuthorOf(id);

        if (
          author === null ||
          (commonAuthor !== undefined && commonAuthor !== author) ||
          (commonAction !== undefined && commonAction !== action)
        ) {
          eligible = false;
          break;
        }
        commonAuthor = author;
        commonAction = action;
      }

      if (
        eligible &&
        commonAuthor !== undefined &&
        commonAction !== undefined
      ) {
        cascadeTarget = { action: commonAction, author: commonAuthor };
      }
    }

    const site = {
      book,
      resolveSchema: authoredResolveSchemaOf(editor),
      spares: spareGuardOver(
        getCompiledEditorSchema(editor),
        getEditorSchema(editor),
        value
      ),
    };
    let decisionToken: string | undefined;
    const nextToken = () => (decisionToken ??= token());
    const cascadedIds: string[] = [];
    const orderedBlockers = (extra: readonly string[]) => {
      if (cascadedIds.length === 0) return extra;

      const combined = new Set([...cascadedIds, ...extra]);
      const ordered = book.pendingInOrder(combined);

      if (ordered.length === combined.size) return ordered;

      const seen = new Set(ordered);

      return [...ordered, ...[...combined].filter((id) => !seen.has(id))];
    };

    let dropped: readonly AuthoredDroppedChange[] = [];

    const acceptIds = !withdraws
      ? [...actions.entries()]
          .filter(([, action]) => action === 'accept')
          .map(([id]) => id)
      : [];

    if (acceptIds.length > 0 && hasPotentialEitherOrConflict(book, acceptIds)) {
      const conflicts = detectAuthoredConflicts(book, value);

      if (conflicts.length > 0) {
        const pendingOrder = new Map<string, number>();
        let orderIdx = 0;

        for (const id of book.idsFrom({})) {
          pendingOrder.set(id, orderIdx);
          orderIdx += 1;
        }

        const resolvedBatch = resolveConflictBatch({
          actions,
          conflicts,
          explicitAcceptIds,
          onConflict,
          pendingOrder,
        });

        if (resolvedBatch.kind === 'blocked') {
          const verifiedOptions: AuthoredBlockResolutionOption[] = [];

          for (const option of resolvedBatch.options) {
            if (option.kind !== 'pick-one') continue;
            const dryActions = new Map<string, 'accept' | 'reject'>([
              [option.winnerId, 'accept'],
              ...option.droppedIds.map((id) => [id, 'reject'] as const),
            ]);
            const dryOutcome = decide(
              value,
              {
                actions: dryActions,
                token: () => '__dry_run__',
                withdraws: false,
              },
              site
            );

            if (dryOutcome.status === 'decided') {
              verifiedOptions.push(option);
            }
          }

          return {
            result: {
              ids: initialIds,
              ...(verifiedOptions.length > 0
                ? { options: Object.freeze(verifiedOptions) }
                : {}),
              status: 'blocked',
              with: resolvedBatch.withIds,
            },
          };
        }

        actions.clear();
        for (const [id, act] of resolvedBatch.actions) {
          actions.set(id, act);
        }
        ({ dropped } = resolvedBatch);
      }
    }

    let outcome = decide(value, { actions, token: nextToken, withdraws }, site);

    if (cascadeTarget !== null) {
      const { action, author } = cascadeTarget;

      while (outcome.status === 'blocked' && outcome.with.length > 0) {
        const canCascade = outcome.with.every(
          (id) => !actions.has(id) && uniformAuthorOf(id) === author
        );

        if (!canCascade) break;

        for (const id of outcome.with) {
          actions.set(id, action);
          cascadedIds.push(id);
        }

        outcome = decide(value, { actions, token: nextToken, withdraws }, site);
      }
    }

    const invalidResult = (): { result: AuthoredResult } => ({
      result:
        cascadedIds.length > 0
          ? {
              ids: initialIds,
              status: 'blocked',
              with: orderedBlockers([]),
            }
          : { ids: initialIds, status: 'invalid' },
    });

    if (outcome.status === 'blocked') {
      const withIds = orderedBlockers(outcome.with);
      const verifiedOptions: AuthoredBlockResolutionOption[] = [];

      if (!withdraws && withIds.length > 0) {
        const requestedActions = new Set(actions.values());

        if (requestedActions.size === 1) {
          const commonAction = [...requestedActions][0];
          const candidateActions = new Map(actions);
          let currentWith = withIds;
          let candidateStatus: 'blocked' | 'decided' | 'invalid' = 'blocked';

          for (let hop = 0; hop < 8 && currentWith.length > 0; hop += 1) {
            let addedAny = false;

            for (const blockerId of currentWith) {
              if (!candidateActions.has(blockerId)) {
                candidateActions.set(blockerId, commonAction);
                addedAny = true;
              }
            }
            if (!addedAny) break;

            const dry = decide(
              value,
              {
                actions: candidateActions,
                token: () => '__dry_run__',
                withdraws: false,
              },
              site
            );

            candidateStatus = dry.status;
            if (dry.status !== 'blocked') break;
            currentWith = dry.with;
          }

          if (candidateStatus === 'decided') {
            verifiedOptions.push(
              Object.freeze({
                decisions: Object.freeze([
                  Object.freeze({
                    action: commonAction,
                    ids: Object.freeze([...candidateActions.keys()]),
                  }),
                ]),
                kind: 'together',
              })
            );
          }
        }
      }

      return {
        result: {
          ids: initialIds,
          ...(verifiedOptions.length > 0
            ? { options: Object.freeze(verifiedOptions) }
            : {}),
          status: 'blocked',
          with: withIds,
        },
      };
    }
    if (outcome.status === 'invalid') return invalidResult();

    const { change, value: decidedValue, windowed: decided } = outcome;
    const schema: InternalEditorSchemaApi = getEditorSchema(editor);

    try {
      if (decided) {
        schema.checkDocumentChange({
          after: decidedValue as EditorDocumentValue,
          before: value as EditorDocumentValue,
          change,
          indexedAfter: decided.indexedAfter,
          indexedBefore: decided.indexedBefore,
        });
      } else {
        schema.assertDocument(decidedValue);
      }
    } catch (error) {
      if (isRefusal(error)) return invalidResult();
      throw error;
    }

    if (change.empty) return { result: { ids: [], status: 'unchanged' } };

    const finalIds = [...actions.keys()];

    return {
      change,
      result: {
        ...(dropped.length > 0 ? { dropped } : {}),
        ids: [...outcome.decided],
        status: 'applied',
      },
      settles: settlesTextAlone(
        value,
        change,
        [...new Set([...finalIds, ...outcome.decided])],
        actions,
        (id) => book.occurrences(id),
        withdraws
      ),
      value: decidedValue,
    };
  };
  const decideOn = (
    editor: Editor,
    value: JsonEditorValue,
    decisions: AuthoredDecision | readonly AuthoredDecision[],
    withdraws: boolean,
    apply: (decided: ReturnType<typeof decisionOn>) => AuthoredResult,
    token?: () => string,
    pathOf?: (key: NodeKey) => Path | null | undefined
  ) =>
    readingCovered({
      cover: () => undefined,
      read: () =>
        apply(decisionOn(editor, value, decisions, withdraws, token, pathOf)),
    });

  const groupMembersFor = (
    editor: Editor,
    changeId: string
  ): readonly AuthoredChangeMember[] | null => {
    const book = changesOf(editor, storedValue(editor));
    const members: AuthoredChangeMember[] = [];

    for (const id of book.idsFrom({ group: changeId })) {
      const change = book.change(id);

      if (!change) continue;
      members.push(Object.freeze({ id, incarnations: change.incarnations }));
    }

    return members.length === 0 ? null : Object.freeze(members);
  };

  const outcomeFor = (
    editor: Editor,
    id: string,
    incarnation?: string
  ): AuthoredOutcome | null => {
    const value = storedValue(editor);
    const book = changesOf(editor, value);

    if (incarnation !== undefined) {
      if (
        book
          .occurrences(id)
          .some(({ mark }) => incarnationTokenOf(mark) === incarnation)
      ) {
        return 'pending';
      }

      return factsOf(value).verdictOf(id, incarnation);
    }

    return book.change(id) ? 'pending' : factsOf(value).verdictOf(id);
  };

  const subscribeChangesFor = (
    editor: Editor,
    listener: (delta: AuthoredChangesDelta) => void
  ) => {
    if (isDocumentView(editor)) return () => {};

    const runtime = getEditorRuntime(editor);
    let publisher = PUBLISHERS.get(runtime);

    if (!publisher) {
      const ledger = ledgerOf(editor);
      const listeners = new Set<(delta: AuthoredChangesDelta) => void>();

      const sink = ledger.subscribe(storedValue(editor), previewModeOf(editor));
      const publish = () =>
        ledger.publish(
          storedValue(editor),
          sink,
          previewModeOf(editor),
          getEditorRuntimeRoot(editor)
        );
      let delivered = publish().delta;
      const stop = runtime.subscribe(() => {
        const { delta, ranks } = publish();
        const fresh = delta !== delivered;
        const blocks = ranks.flatMap((rank) => {
          const key = editor.key([rank]);

          return key ? [key] : [];
        });

        delivered = delta;
        if (
          blocks.length === 0 &&
          (!fresh ||
            (delta.changed.length === 0 &&
              delta.groups.length === 0 &&
              delta.removed.length === 0))
        ) {
          return;
        }

        const view: AuthoredChangesDelta = Object.freeze({
          blocks: Object.freeze(blocks),
          changed: fresh ? delta.changed : [],
          groups: fresh ? delta.groups : [],
          removed: fresh ? delta.removed : [],
        });

        notifyObservers(editor, listeners, 'snapshot-listener', (each) =>
          each(view)
        );
      });

      publisher = { ledger, listeners, sink, stop };
      PUBLISHERS.set(runtime, publisher);
    }

    const { ledger, listeners, sink, stop } = publisher;

    listeners.add(listener);

    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      stop();
      ledger.unsubscribe(sink);
      PUBLISHERS.delete(runtime);
    };
  };

  const reviewNodeInDocument = (
    document: EditorDocumentValue,
    node: unknown,
    schema: CompiledEditorSchema
  ): AuthoredReview => {
    const facts = factsOf(document);
    const marks = marksOf(node, facts);

    return Object.freeze({
      accepted: Object.freeze(
        acceptedValues(
          node as Readonly<Record<string, unknown>>,
          standingClaimsOf(node, facts, facts).filter(
            (mark): mark is FormatTag => mark.kind === 'format'
          ),
          {
            accepted: (member) => isAccepted(facts, member),
            landed: facts.landed,
            output: elementSplitOutput(schema),
          }
        )
      ),
      hidden: isSettledDeletion(node, facts),
      marks,
    });
  };

  const proposeActiveUpdate = (
    targetEditor: Editor,
    value: EditorDocumentValue,
    input: { changeId?: string; data?: EditorJsonObject } = {}
  ): string => {
    const state = stateOf(targetEditor);
    const owner = getEditorRuntimeOwner(targetEditor);
    const update = getActiveEditorUpdateId(targetEditor);

    if (!update) {
      throw new Error('Authored proposals require an active update.');
    }
    if (state.forced.has(update)) {
      throw unrepresentable(
        'tx.authored.propose() can only be called once per update.'
      );
    }

    const phase = state.phases.get(update);

    if (phase && phase.withdrawnIds.size > 0) {
      phase.compoundWithdrawPropose = true;
    }
    if (phase?.decidedNonWithdraw) {
      throw unrepresentable(
        'Cannot propose after decide() in the same update.'
      );
    }
    if (
      phase &&
      phase.withdrawnIds.size > 0 &&
      (hasUnrecordedDraftSteps(owner) ||
        currentRecordingFrontierCheckpoint(owner) !==
          phase.postWithdrawCheckpoint)
    ) {
      throw unrepresentable(
        'Call propose() immediately after withdraw() before writing edits.'
      );
    }

    if (input.data !== undefined && !isMetaDataObject(input.data)) {
      throw new Error('Authored proposal data must be a plain JSON object.');
    }
    const data = input.data !== undefined ? cloneValue(input.data) : undefined;

    if (input.changeId !== undefined && isEditingChange(input.changeId)) {
      throw new Error(
        `Authored change ids starting with ${editingChangeOf('')} are reserved for Editing.`
      );
    }

    const dryRun = isEditorDryRun(targetEditor);
    const changeId =
      input.changeId ?? (dryRun ? '__dry_run_change__' : createChangeId());
    const claim =
      state.marks.authorOf(changeId) === null ? null : claimOf(value, changeId);
    const view = getAuthoredUpdateView(targetEditor);
    const writer = authorOf(view);

    if (claim && claim.author !== writer) {
      if (isProposeOnlyView(view)) {
        refuseWritePolicy(
          'authored.propose',
          `Cannot append to pending change "${changeId}" authored by "${claim.author}".`
        );
      }
      throw unrepresentable(
        `Cannot append to pending change "${changeId}" authored by "${claim.author}".`
      );
    }
    const reusedWithdrawn = phase?.withdrawnIds.has(changeId) ?? false;
    const decided =
      !claim &&
      (reusedWithdrawn ||
        state.marks.authorOf(changeId) !== null ||
        factsOf(value).verdictOf(changeId) !== null);

    if (phase && phase.withdrawnIds.size > 0) {
      phase.compoundWithdrawPropose = true;
    }

    // A pending change takes more writes; an id decided or withdrawn
    // before starts a new incarnation, so its old claims and verdicts
    // never touch it.
    state.forced.set(
      update,
      claim
        ? {
            at: claim.at,
            changeId,
            ...(data !== undefined ? { data } : {}),
            inc: claim.inc,
          }
        : {
            at: dryRun ? 0 : now(),
            changeId,
            ...(data !== undefined ? { data } : {}),
            inc: decided
              ? dryRun
                ? '__dry_run_inc__'
                : createIncarnationId()
              : undefined,
          }
    );

    return changeId;
  };

  return definePlugin('authored', {
    dependencies: [authoredRecords],
    schema: authoredMarksSchema,
    contributions: [
      documentAdmissionPoint.of(authoredAdmission),
      authoredDocumentCapabilityPoint.of({
        activeDecisionSpans: (targetEditor) => {
          const update = getActiveEditorUpdateId(targetEditor);

          return update
            ? (STATES.get(getEditorRuntimeOwner(targetEditor))?.phases.get(
                update
              )?.decisionSpans ?? [])
            : [];
        },
        admission: authoredAdmission,
        claimsBreakBefore,
        pending: (document) =>
          indexAuthoredChanges(document as JsonEditorValue).changes.size,
        project: (document, projection, schema) =>
          withoutGeneration(() =>
            projectAuthoredDocumentUnder(
              document,
              projection,
              storedResolveSchemaOf(schema, document)
            )
          ),
        projectDecided: (document, projection, schema) =>
          projectAuthoredDocumentUnder(
            document,
            projection,
            storedResolveSchemaOf(schema, document)
          ),
        projectBlocks: (document, projection, schema, root, paths) =>
          withoutGeneration(() =>
            projectAuthoredBlocks(
              document,
              projection,
              storedResolveSchemaOf(schema, document),
              root,
              paths
            )
          ),
        projectLocationMap: (document, projected, projection, schema) => {
          const before = document as JsonEditorValue;
          const after = projected as JsonEditorValue;

          if (before === after) {
            const identity: AuthoredLocationMap = {
              path: (path) => [...path],
              point: (point) => point,
              range: (range) => range,
            };

            return () => identity;
          }
          const change = decidedContentChange(before, after, {
            facts: factsOf(before),
            outcomes: projection === 'accepted' ? 'reject' : 'accept',
            schema,
          });
          const maps = new Map<string, AuthoredLocationMap>();

          return (root: string) => {
            let map = maps.get(root);

            if (!map) {
              map = authoredLocationMap(before, after, change, root);
              maps.set(root, map);
            }

            return map;
          };
        },
        repair: (document, schema) =>
          admitDocument(authoredAdmission, document, schema).document,
        repairWithChange: (document, schema, repairOptions) =>
          admitDocument(
            authoredAdmission,
            document,
            schema,
            repairOptions?.elementIds === 'mint' && schema.reservedElementId
              ? loadElementIds(schema, document, authoredAdmission, {
                  mode: 'mint',
                })
              : null
          ),
        reviewOf: reviewNodeInDocument,
        spareBlock,
        spareRoot,
      }),
    ],
    api: ({ editor }) => {
      const owner = getEditorRuntimeOwner(editor);
      const existing = STATES.get(owner);
      let bound = existing?.ownerPlugin === pluginToken ? existing : undefined;

      if (!bound) {
        const waiters = awaitingActivation.get(owner) ?? [];

        waiters.push((state) => {
          bound = state;
        });
        awaitingActivation.set(owner, waiters);
      }

      return {
        proposeComparison: (
          input: Readonly<{
            comparison: Comparison;
            data?: EditorJsonObject;
            granularity?: 'block' | 'document';
            groupIds?: readonly string[];
          }>
        ) => {
          const active = STATES.get(owner);

          if (!bound || active !== bound) {
            throw new Error('Authored changes are not installed.');
          }

          return proposeAuthoredComparison(editor, input, {
            authorId: () => active.authorId(editor),
            createChangeId: active.createChangeId,
            now: active.now,
            pendingIds: (authorId) =>
              changesOf(editor, storedValue(editor)).idsAuthoredBy(authorId),
            setBatchUnit: (update, unit) => {
              active.refused.delete(update);
              active.forced.set(update, {
                at: unit.at,
                changeId: unit.changeId,
                ...(unit.data !== undefined
                  ? { data: cloneValue(unit.data) }
                  : {}),
              });
              let batch = active.batchMeta.get(update);

              if (!batch) {
                batch = { defer: unit.deferMetaSweep, entries: [] };
                active.batchMeta.set(update, batch);
              } else {
                batch.defer = unit.deferMetaSweep;
              }
            },
          });
        },
        rewind: (target?: AuthoredRewindTarget): HistoryResult => {
          if (!hasEditorHistoryRuntime(editor)) {
            return Object.freeze({
              reason: 'history-not-installed',
              status: 'blocked',
            });
          }
          if (editor !== owner && editor.read.view.isReadOnly()) {
            return Object.freeze({ reason: 'read-only', status: 'blocked' });
          }
          if (isProposeOnlyView(editor)) {
            return Object.freeze({ reason: 'propose-only', status: 'blocked' });
          }
          if (hasEditorPendingHistoryReplay(editor)) {
            return Object.freeze({ status: 'busy' });
          }

          const stepId = findRewindStepId(editor, target);

          if (stepId === null) {
            return Object.freeze({ status: 'empty' });
          }

          return undoEditorHistoryStepById(editor, stepId, 'block');
        },
        setView: (view: AuthoredView) => {
          if (isProposeOnlyPresentation(getViewPresentation(editor))) {
            throw new Error(
              'Cannot change authored mode on a propose-only view.'
            );
          }
          assertWritablePresentationMode(getEditorRuntime(editor), 'authored');
          if (
            (view.preview !== undefined || view.intent === 'propose') &&
            !storesGeneratedValues(getCompiledEditorSchema(editor))
          ) {
            publishEditorRefusal(editor, GENERATED_VALUES_REFUSAL);
            return;
          }
          requestView(editor, view);
        },
        subscribeRefusals: (listener: (refusal: AuthoredRefusal) => void) =>
          subscribeEditorRefusals(editor, (refusal) => {
            if (isAuthoredRefusal(refusal)) listener(refusal);
          }),
        subscribeChanges: (listener: (delta: AuthoredChangesDelta) => void) =>
          subscribeChangesFor(editor, listener),
      };
    },
    read: ({ editor }) => ({
      view: () => viewOf(editor),
      change: (id: string) => changesOf(editor, storedValue(editor)).change(id),
      changes: (query: AuthoredQuery = {}): AuthoredPage => {
        const limit = query.limit ?? 50;

        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
          throw new Error('Authored page limit must be between 1 and 200.');
        }

        const book = changesOf(editor, storedValue(editor));
        const filter = {
          at: query.at,
          authorId: query.authorId,
          group: query.group,
          kind: query.kind,
        };
        // A place names a node of the view's root as its preview shows it.
        const fingerprint = JSON.stringify(
          query.at === undefined
            ? filter
            : [
                filter,
                getEditorRuntimeRoot(editor),
                previewModeOf(editor) ?? 'stored',
              ]
        );
        const inCard =
          query.group === undefined ? null : book.inCard(query.group);
        const at =
          query.at === undefined
            ? null
            : placeIds(editor, book, query.at, viewPlacesOf(editor)).filter(
                (id) => !inCard || inCard(id)
              );
        const matches = (id: string) => {
          const change = getDefined(book.change(id));

          return (
            (query.authorId === undefined ||
              change.authorId === query.authorId) &&
            (query.kind === undefined || change.kind === query.kind)
          );
        };
        let start: string | null = null;
        let after = false;

        if (query.cursor !== undefined) {
          const [text, next, last] = readCursor(query.cursor);

          if (text !== fingerprint) {
            throw new Error('Stale authored page cursor.');
          }
          if (book.has(next) && (!at || at.includes(next))) {
            start = next;
          } else if (book.has(last) && (!at || at.includes(last))) {
            start = last;
            after = true;
          } else {
            throw new Error('Stale authored page cursor.');
          }
        }

        const ids = at
          ? at.slice(start === null ? 0 : at.indexOf(start) + (after ? 1 : 0))
          : book.idsFrom({ after, group: query.group, start });
        const items: AuthoredChange[] = [];
        let next: string | null = null;

        for (const id of ids) {
          if (!matches(id)) continue;
          if (items.length === limit) {
            next = id;
            break;
          }
          items.push(getDefined(book.change(id)));
        }

        return Object.freeze({
          cursor:
            next === null
              ? null
              : JSON.stringify([
                  fingerprint,
                  next,
                  getDefined(items.at(-1)).id,
                ]),
          items: Object.freeze(items),
        });
      },
      details: (id: string) => {
        const value = storedValue(editor);

        return readAuthoredDetails(
          lookupOf(editor, value, changesOf(editor, value)),
          id
        );
      },
      groupDetails: (
        changeId: string,
        { limit }: Readonly<{ limit?: number }> = {}
      ) => {
        if (
          limit !== undefined &&
          (!Number.isSafeInteger(limit) || limit < 1)
        ) {
          throw new Error('Authored card limit must be a positive integer.');
        }

        const value = storedValue(editor);
        const book = changesOf(editor, value);
        const ids: string[] = [];

        for (const id of book.idsFrom({ group: changeId })) {
          ids.push(id);
          if (ids.length === limit) break;
        }

        return ids.length === 0
          ? null
          : readAuthoredGroupDetails(lookupOf(editor, value, book), ids);
      },
      groupMembers: (changeId: string) => groupMembersFor(editor, changeId),
      groupOf: (changeId: string) =>
        changesOf(editor, storedValue(editor)).groupOf(changeId),
      outcome: (id: string, incarnation?: string) =>
        outcomeFor(editor, id, incarnation),
      groups: (query: AuthoredGroupQuery = {}) => {
        const book = changesOf(editor, storedValue(editor));
        const places = query.at === undefined ? null : viewPlacesOf(editor);
        const baseIds =
          query.at === undefined
            ? [...book.idsFrom({})]
            : placeIds(editor, book, query.at, places);
        let ids: readonly string[];

        if (query.authorId === undefined) {
          ids = baseIds;
        } else {
          const authoredIds = book.idsAuthoredBy(query.authorId);

          ids = baseIds.filter((id) => authoredIds.has(id));
        }

        const cards = book.cardsOf(ids);

        if (!query.anchored || query.at === undefined || cards.length === 0) {
          return Object.freeze(cards);
        }

        const viewRoot = getEditorRuntimeRoot(editor);
        let minRank: number;
        let maxRank: number;

        if (typeof query.at === 'string' || PathApi.isPath(query.at)) {
          const path =
            typeof query.at === 'string'
              ? editor.read.nodes.path(query.at)
              : query.at;

          if (!path || path.length === 0) return Object.freeze([]);
          minRank = getDefined(path[0]);
          maxRank = minRank;
        } else if (RangeApi.isRange(query.at)) {
          const [start, end] = RangeApi.edges(query.at);

          if (start.path.length === 0 || end.path.length === 0) {
            return Object.freeze([]);
          }
          minRank = getDefined(start.path[0]);
          maxRank = getDefined(end.path[0]);
        } else if (PointApi.isPoint(query.at)) {
          if (query.at.path.length === 0) return Object.freeze([]);
          minRank = getDefined(query.at.path[0]);
          maxRank = minRank;
        } else {
          return Object.freeze([]);
        }

        return Object.freeze(
          cards.filter((card) => {
            const rank = firstShownGroupRank(
              book,
              places,
              viewRoot,
              card.id,
              maxRank
            );

            return rank !== null && rank >= minRank && rank <= maxRank;
          })
        );
      },
      gridLocked: (node: unknown) => {
        const gridRoles = gridRolesOf(getCompiledEditorSchema(editor));

        if (
          typeof node !== 'object' ||
          node === null ||
          gridRoles.roleOf(node) !== 'grid'
        ) {
          return false;
        }

        const stored =
          (getCommandFrameStoredValue(editor) as JsonEditorValue | undefined) ??
          storedValue(editor);

        if (isGridLocked(stored, node as JsonNode, gridRoles)) {
          return true;
        }

        const { id } = node as { id?: unknown };

        if (typeof id !== 'string') return false;

        const storedNode = findStoredNodeById(stored, id);

        return (
          storedNode !== undefined &&
          storedNode !== node &&
          gridRoles.roleOf(storedNode) === 'grid' &&
          isGridLocked(stored, storedNode, gridRoles)
        );
      },
      reviewOf: (node: unknown): AuthoredReview =>
        reviewNodeInDocument(
          storedValue(editor) as EditorDocumentValue,
          node,
          getCompiledEditorSchema(editor)
        ),
      canRewind: (target?: AuthoredRewindTarget): boolean => {
        if (!hasEditorHistoryRuntime(editor)) return false;
        const owner = getEditorRuntimeOwner(editor);

        if (editor !== owner && editor.read.view.isReadOnly()) return false;
        if (isProposeOnlyView(editor)) return false;
        if (hasEditorPendingHistoryReplay(editor)) return false;

        const stepId = findRewindStepId(editor, target);

        if (stepId === null) return false;

        const roots = readEditorHistoryRevertRoots(owner, {
          kind: 'stepIds',
          stepIds: [stepId],
        });

        return roots !== null && roots !== 'broken' && roots !== 'blocked';
      },
      conflicts: (
        query?: Readonly<{ changeId?: string; groupId?: string }>
      ): readonly AuthoredConflict[] => {
        const stored = storedValue(editor);

        return detectAuthoredConflicts(
          changesOf(editor, stored),
          stored,
          query
        );
      },
      viewBlocks: (
        target: AuthoredViewBlockTarget
      ): readonly AuthoredViewBlock[] => {
        const viewRoot = getEditorRuntimeRoot(editor);
        const owner = getEditorRuntimeOwner(editor);
        const ledger = getDefined(getReviewLedger(owner));
        const stored = storedValue(editor);
        const book = changesOf(editor, stored);
        const preview = previewModeOf(editor);
        const places = preview ? viewPlacesOf(editor) : null;
        const storedIndex = valueRootIndex(stored, viewRoot);
        const baseIndex = places ? places.index : storedIndex;

        const firstTextPointIn = (node: JsonNode, path: Path): Point | null => {
          if (typeof node.text === 'string') {
            return { offset: 0, path };
          }
          if (!Array.isArray(node.children)) return null;
          for (let i = 0; i < node.children.length; i += 1) {
            const child = node.children[i];

            if (!child) continue;
            const found = firstTextPointIn(child, [...path, i]);

            if (found) return found;
          }

          return null;
        };

        const lastTextPointIn = (node: JsonNode, path: Path): Point | null => {
          if (typeof node.text === 'string') {
            return { offset: node.text.length, path };
          }
          if (!Array.isArray(node.children)) return null;
          for (let i = node.children.length - 1; i >= 0; i -= 1) {
            const child = node.children[i];

            if (!child) continue;
            const found = lastTextPointIn(child, [...path, i]);

            if (found) return found;
          }

          return null;
        };

        let spans: ReadonlyArray<
          readonly [number, number, ...(readonly unknown[])]
        > = [];
        let storedRanges: Range[] = [];
        let memberFilter: ((id: string) => boolean) | null = null;
        let allowCollapsed = false;

        if ('changeId' in target) {
          const change = book.change(target.changeId);

          if (!change) return Object.freeze([]);
          spans = book.changeSpansIn(viewRoot, target.changeId);
          storedRanges = change.ranges.filter(
            (range) =>
              (range.anchor.root ?? range.focus.root ?? 'main') === viewRoot
          );
          memberFilter = (id) => id === target.changeId;
        } else if ('groupId' in target) {
          const group = book.groupOf(target.groupId);

          if (!group) return Object.freeze([]);
          spans = book.groupSpansIn(viewRoot, group.id);
          const inCard = book.inCard(group.id);

          for (const memberId of book.idsFrom({ group: group.id })) {
            const member = book.change(memberId);

            if (!member) continue;
            for (const range of member.ranges) {
              if (
                (range.anchor.root ?? range.focus.root ?? 'main') === viewRoot
              ) {
                storedRanges.push(range);
              }
            }
          }
          memberFilter = inCard;
        } else if ('range' in target) {
          const { range } = target;

          if (!RangeApi.isRange(range)) return Object.freeze([]);
          const anchorRoot = range.anchor.root ?? viewRoot;
          const focusRoot = range.focus.root ?? viewRoot;

          if (anchorRoot !== viewRoot || focusRoot !== viewRoot) {
            return Object.freeze([]);
          }

          const [start, end] = RangeApi.edges(range);
          const pointToToken = (pt: Point): number | null => {
            try {
              const node = storedIndex.node(pt.path);

              if (typeof node.text !== 'string') return null;
              if (pt.offset < 0 || pt.offset > node.text.length) return null;
              const nr = storedIndex.nodeRange(pt.path);

              return nr.from + 1 + pt.offset;
            } catch {
              return null;
            }
          };

          const from = pointToToken(start);
          const to = pointToToken(end);

          if (from === null || to === null) return Object.freeze([]);
          spans = [[from, to]];
          storedRanges = [range];
          allowCollapsed = RangeApi.isCollapsed(range);
        } else {
          return Object.freeze([]);
        }

        if (spans.length === 0) return Object.freeze([]);

        const lensSession = getViewLensSession(editor);
        const lensSnap = lensSession
          ? lensSession.project(
              (preview
                ? ledger.preview(stored, preview)
                : stored) as EditorDocumentValue,
              getEditorSessionRecords(owner),
              preview ?? 'stored'
            )
          : null;

        const rootMapping = lensSnap?.rootMappings.get(viewRoot);
        const lensBasePath = rootMapping?.basePath ?? [];
        const targetDepth = lensBasePath.length + 1;
        const matchesLensBase = (path: Path): boolean => {
          if (path.length !== targetDepth) return false;
          for (let i = 0; i < lensBasePath.length; i += 1) {
            if (path[i] !== lensBasePath[i]) return false;
          }

          return true;
        };
        const canonicalBlockPaths = new Map<string, Path>();
        const addCanonicalBlockPath = (path: Path) => {
          const key = path.join(',');

          if (!canonicalBlockPaths.has(key)) {
            canonicalBlockPaths.set(key, path);
          }
        };

        if (places) {
          for (const [from, to] of spans) {
            const [low, high] = places.readers(from, to);

            for (const entry of places.index.nodeRangesTouching(
              Math.min(low, high),
              Math.max(low, high)
            )) {
              if (!matchesLensBase(entry.path)) continue;
              const key = entry.path.join(',');

              if (canonicalBlockPaths.has(key)) continue;
              const blockSpans = places.spans(entry.from, entry.to);

              if (!holdsSite(blockSpans, from, to)) continue;
              if (memberFilter) {
                let matched = false;

                for (const id of book.idsShown(
                  viewRoot,
                  blockSpans,
                  places.dissolves
                )) {
                  if (memberFilter(id)) {
                    matched = true;
                    break;
                  }
                }
                if (!matched) continue;
              }
              canonicalBlockPaths.set(key, entry.path);
            }
          }
        } else {
          for (const [from, to] of spans) {
            const low = Math.min(from, to);
            const high = Math.max(from, to);

            for (const entry of baseIndex.nodeRangesTouching(low, high)) {
              if (!matchesLensBase(entry.path)) continue;
              const overlaps =
                low < high
                  ? entry.to > low && entry.from < high
                  : allowCollapsed && entry.from <= low && low <= entry.to;

              if (!overlaps) continue;
              addCanonicalBlockPath(entry.path);
            }
          }
        }

        if (canonicalBlockPaths.size === 0) return Object.freeze([]);

        const sortedBlockPaths = [...canonicalBlockPaths.values()].sort(
          PathApi.compare
        );
        const mappedBaseRanges: Range[] = [];

        if (preview) {
          const locations = ledger.lens(stored, preview).locations(viewRoot);

          for (const storedRange of storedRanges) {
            const wasCollapsed = RangeApi.isCollapsed(storedRange);
            const mapped = locations.range(storedRange);

            if (!mapped) continue;
            if (!wasCollapsed && RangeApi.isCollapsed(mapped)) continue;
            mappedBaseRanges.push(mapped);
          }
        } else {
          mappedBaseRanges.push(...storedRanges);
        }

        const stripRoot = (point: Point): Point =>
          viewRoot === 'main'
            ? { offset: point.offset, path: [...point.path] }
            : { offset: point.offset, path: [...point.path], root: viewRoot };

        const result: AuthoredViewBlock[] = [];
        const seenKeys = new Set<NodeKey>();

        for (const canonicalBlockPath of sortedBlockPaths) {
          const baseBlock = baseIndex.node(canonicalBlockPath);

          if (!baseBlock) continue;

          const blockStart = firstTextPointIn(baseBlock, canonicalBlockPath);
          const blockEnd = lastTextPointIn(baseBlock, canonicalBlockPath);
          const blockBaseRanges: Range[] = [];

          if (blockStart && blockEnd) {
            for (const baseRange of mappedBaseRanges) {
              const [rStart, rEnd] = RangeApi.edges(baseRange);
              const rStartLocal = { offset: rStart.offset, path: rStart.path };
              const rEndLocal = { offset: rEnd.offset, path: rEnd.path };

              if (
                PointApi.compare(rEndLocal, blockStart) < 0 ||
                PointApi.compare(rStartLocal, blockEnd) > 0
              ) {
                continue;
              }
              const clampedStart =
                PointApi.compare(rStartLocal, blockStart) < 0
                  ? blockStart
                  : rStartLocal;
              const clampedEnd =
                PointApi.compare(rEndLocal, blockEnd) > 0
                  ? blockEnd
                  : rEndLocal;

              if (
                !allowCollapsed &&
                PointApi.compare(clampedStart, clampedEnd) >= 0
              ) {
                continue;
              }
              blockBaseRanges.push({
                anchor: stripRoot(clampedStart),
                focus: stripRoot(clampedEnd),
              });
            }
          }

          let viewPath: Path = canonicalBlockPath;
          let viewRanges: Range[] = blockBaseRanges;

          if (lensSession && lensSnap) {
            const mappedPath = lensSession.mapCanonicalPathToView(
              canonicalBlockPath,
              viewRoot,
              lensSnap
            );

            if (!mappedPath) continue;
            viewPath = mappedPath;
            const projectedRanges: Range[] = [];

            for (const baseRange of blockBaseRanges) {
              const canonicalAnchor =
                viewRoot === 'main'
                  ? baseRange.anchor
                  : { ...baseRange.anchor, root: viewRoot };
              const canonicalFocus =
                viewRoot === 'main'
                  ? baseRange.focus
                  : { ...baseRange.focus, root: viewRoot };
              const mAnchor = lensSession.mapCanonicalPointToView(
                canonicalAnchor,
                viewRoot,
                lensSnap
              );
              const mFocus = lensSession.mapCanonicalPointToView(
                canonicalFocus,
                viewRoot,
                lensSnap
              );

              if (!mAnchor || !mFocus) continue;
              if (!allowCollapsed && PointApi.compare(mAnchor, mFocus) >= 0) {
                continue;
              }
              projectedRanges.push({
                anchor: stripRoot(mAnchor),
                focus: stripRoot(mFocus),
              });
            }
            viewRanges = projectedRanges;
          }

          const liveEntry = editor.read.nodes.get(viewPath);

          if (!liveEntry) continue;
          const [liveBlock] = liveEntry;
          const key = editor.key(viewPath);

          if (!key || seenKeys.has(key)) continue;
          seenKeys.add(key);

          const blockId =
            'id' in liveBlock &&
            typeof liveBlock.id === 'string' &&
            liveBlock.id.length > 0
              ? liveBlock.id
              : undefined;

          result.push(
            Object.freeze({
              ...(blockId !== undefined ? { id: blockId } : {}),
              key,
              path: Object.freeze([...viewPath]),
              ranges: Object.freeze(
                viewRanges.map((r) =>
                  Object.freeze({
                    anchor: Object.freeze({
                      ...r.anchor,
                      path: Object.freeze([...r.anchor.path]),
                    }),
                    focus: Object.freeze({
                      ...r.focus,
                      path: Object.freeze([...r.focus.path]),
                    }),
                  })
                )
              ),
            })
          );
        }

        return Object.freeze(result);
      },
    }),
    update: ({ editor, tx }) => {
      const apply = (
        decided: ReturnType<typeof decisionOn>,
        withdraws: boolean
      ): AuthoredResult => {
        if (!('change' in decided)) return decided.result;

        const owner = getEditorRuntimeOwner(editor);
        const lensed = isEditorLensView(editor);
        const readCanonicalTxValue = () =>
          lensed ? owner.read.value() : tx.value();
        const update = getActiveEditorUpdateId(editor);
        const beforeDoc = readCanonicalTxValue();
        const before = beforeDoc as JsonEditorValue;

        if (update) {
          if (!withdraws) {
            stateOf(editor).passThrough.add(update);
          }
          markUpdateBreaksAutomaticHistory(update);
        }
        try {
          // One atomic step, so a refusal writes nothing and a read later in
          // the update sees the decided document.
          if (decided.settles) {
            registerSettlementTransformHost(transformInternalDocumentChange);
            applyDocumentChange(owner, decided.change, {
              settles: 'content',
            });
          } else {
            applyDocumentChange(owner, decided.change);
          }

          if (withdraws) {
            const afterDecide = readCanonicalTxValue();
            const relink = relinkCuts(
              decided.change,
              before,
              afterDecide,
              (root) => rootOf(afterDecide, root)
            );

            if (relink) {
              applyDocumentChange(owner, relink.change);
            }

            const checkpoint = advanceRecordingFrontier(owner);

            if (update) {
              const phase = phaseOf(stateOf(editor), update);
              const appliedChange = relink
                ? decided.change.compose(relink.change, before)
                : decided.change;

              phase.initialBefore ??= before;
              phase.postWithdrawCheckpoint = checkpoint;
              phase.withdrawChange = phase.withdrawChange
                ? phase.withdrawChange.compose(
                    appliedChange,
                    phase.initialBefore
                  )
                : appliedChange;
              phase.postWithdrawValue = readCanonicalTxValue();
              for (const id of decided.result.ids) phase.withdrawnIds.add(id);
            }
          } else if (update) {
            phaseOf(stateOf(editor), update).decidedNonWithdraw = true;
          }
          if (update) {
            phaseOf(stateOf(editor), update).decisionSpans.push({
              after: readCanonicalTxValue(),
              before: beforeDoc,
            });
          }
        } catch (error) {
          if (isRefusal(error)) {
            return { ids: decided.result.ids, status: 'invalid' };
          }
          throw error;
        }

        return decided.result;
      };

      const decideCovered = (
        decisions: AuthoredDecision | readonly AuthoredDecision[],
        withdraws = false
      ) => {
        const update = withdraws ? getActiveEditorUpdateId(editor) : null;
        const token = update
          ? () => {
              const phase = phaseOf(stateOf(editor), update);

              phase.withdrawToken ??= createIncarnationId();

              return phase.withdrawToken;
            }
          : undefined;

        const owner = getEditorRuntimeOwner(editor);
        const lensed = isEditorLensView(editor);

        return decideOn(
          editor,
          lensed ? owner.read.value() : tx.value(),
          decisions,
          withdraws,
          (decided) => apply(decided, withdraws),
          token,
          (key) => (lensed ? owner.read.nodes.path(key) : tx.nodes.path(key))
        );
      };

      return {
        decide: txStored(
          (decisions: AuthoredDecision | readonly AuthoredDecision[]) => {
            const updateView = getAuthoredUpdateView(editor);

            if (isProposeOnlyView(updateView)) {
              refuseWritePolicy('authored.decide');
            }
            if (
              readEditorSyncPolicy(editor, getViewAuthor(updateView))
                ?.decide === false
            ) {
              throw new EditorRefusalError(
                createSyncRefusal({ reason: 'sync-decide-denied' }),
                'Sync grant does not allow deciding authored changes.'
              );
            }

            const update = getActiveEditorUpdateId(editor);
            const state = stateOf(editor);
            const phase = update ? state.phases.get(update) : undefined;

            if (
              update &&
              (state.forced.has(update) ||
                (phase !== undefined && phase.withdrawnIds.size > 0))
            ) {
              throw unrepresentable(
                'Cannot decide after withdraw() or propose() in the same update.'
              );
            }

            return decideCovered(decisions);
          }
        ),
        withdraw: txStored((changes: readonly AuthoredChange[]) => {
          const owner = getEditorRuntimeOwner(editor);
          const update = getActiveEditorUpdateId(editor);
          const state = stateOf(editor);
          const phase = update ? state.phases.get(update) : undefined;

          if (update) {
            if (phase?.decidedNonWithdraw) {
              throw unrepresentable(
                'Cannot withdraw after decide() in the same update.'
              );
            }
            if (state.forced.has(update)) {
              throw unrepresentable(
                'Cannot withdraw after propose() in the same update.'
              );
            }
            const wroteBefore =
              phase && phase.withdrawnIds.size > 0
                ? hasUnrecordedDraftSteps(owner) ||
                  currentRecordingFrontierCheckpoint(owner) !==
                    phase.postWithdrawCheckpoint
                : hasPriorDraftActivity(owner);

            if (wroteBefore) {
              throw unrepresentable(
                'Cannot withdraw after edits or propose() in the same update.'
              );
            }
          }

          const author = authorOf(getAuthoredUpdateView(editor));
          const book = changesOf(editor, tx.value());

          if (
            changes.some((change) => {
              const current = book.change(change.id);

              return (
                change.authorId !== author ||
                (current !== null && current.authorId !== author)
              );
            })
          ) {
            return {
              ids: changes.map((change) => change.id),
              status: 'invalid',
            } satisfies AuthoredResult;
          }

          return decideCovered({ action: 'reject', changes }, true);
        }),
        propose: txOnly(
          (input: { changeId?: string; data?: EditorJsonObject } = {}) =>
            proposeActiveUpdate(editor, tx.value(), input)
        ),
      };
    },
    activate: ({ afterPublish, beforePublish, editor, onCleanup }) => {
      const owner = getEditorRuntimeOwner(editor);

      if (STATES.has(owner)) {
        throw new Error('Authored changes are already installed.');
      }

      const state: AuthoredState = {
        authorId: authorOf,
        batchMeta: new WeakMap(),
        createChangeId,
        forced: new WeakMap(),
        marks: createDocumentMarksValidator(),
        now,
        ownerPlugin: pluginToken,
        passThrough: new WeakSet(),
        pending: new WeakMap(),
        phases: new WeakMap(),
        refused: new WeakMap(),
        views: new WeakMap(),
      };

      if (options.intent) {
        state.views.set(getBaseViewPresentation(owner), {
          intent: options.intent,
        });
      }
      STATES.set(owner, state);
      const waiters = awaitingActivation.get(owner);

      if (waiters) {
        awaitingActivation.delete(owner);
        for (const bind of waiters) bind(state);
      }
      onCleanup(() => {
        if (STATES.get(owner) === state) STATES.delete(owner);
      });
      const ledger = createReviewLedger(
        owner,
        () => authoredResolveSchemaOf(editor),
        state.marks
      );
      const { holders } = ledger;
      const spareBlocksOf = (value: JsonEditorValue): SpareBlocks => {
        const schema = getCompiledEditorSchema(editor);
        const generated = generatedOf(schema);
        const indexes = contentRootsOf(value);

        return {
          indexes,
          marked: (root) =>
            holders
              .at(
                { contexts: factsOf(value), generated, schema },
                root,
                getDefined(indexes.get(root))
              )
              .marked(),
        };
      };

      const builtPlacements = new Map<number, AuthoredFormatProjection>();
      const leansFor = (preview: AuthoredFormatProjection) =>
        builtPlacements.get(getPlacementGeneration(owner)) === preview;

      onCleanup(
        subscribeCommittedPlacement(owner, (generation) => {
          for (const placed of builtPlacements.keys()) {
            if (placed !== generation) builtPlacements.delete(placed);
          }
        })
      );

      const stopAuthoredRuntime = registerAuthoredRuntime(owner, {
        authorOf,
        changeBridge: (view) =>
          Object.freeze({
            change: (id: string, incarnation?: string) => {
              const book = changesOf(view, storedValue(view));

              if (incarnation === undefined) return book.change(id);

              const matching = book
                .occurrences(id)
                .filter(({ mark }) => incarnationTokenOf(mark) === incarnation);

              if (matching.length === 0) return null;

              return Object.freeze({
                id,
                incarnations: Object.freeze([incarnation]),
                ranges: rangesOfOccurrences(matching),
              });
            },
            groupMembers: (changeId: string) => groupMembersFor(view, changeId),
            groupOf: (changeId: string) =>
              changesOf(view, storedValue(view)).groupOf(changeId),
            outcome: (id: string, incarnation?: string) =>
              outcomeFor(view, id, incarnation),
            subscribeChanges: (listener: () => void) =>
              subscribeChangesFor(view, () => listener()),
          }),
        hasChangesAt: (view, _root, path) =>
          placeIds(
            view,
            changesOf(view, storedValue(view)),
            path,
            viewPlacesOf(view)
          ).length > 0,
        liftRange: (view, root, range, explicitMode) => {
          const mode = explicitMode ?? previewModeOf(view);

          if (!mode) {
            return storedRead(view, (ownerEditor) =>
              ownerEditor.read.ranges.isEmpty(range) ? null : range
            );
          }

          return ledger.lens(storedValue(view), mode).liftRange(range, root);
        },
        mapFromView: (view, root, value, association, deletion) => {
          const preview = previewModeOf(view);

          if (!preview) return value;

          const map = ledger
            .lens(storedValue(owner), preview)
            .storedLocations(root);
          const preservePointRoot = (mapped: Point, original: Point): Point =>
            original.root === undefined
              ? { offset: mapped.offset, path: [...mapped.path] }
              : {
                  offset: mapped.offset,
                  path: [...mapped.path],
                  root: original.root,
                };
          const pointAssoc: -1 | 1 = association === 'backward' ? -1 : 1;

          if (PathApi.isPath(value)) {
            return map.path(value, pointAssoc) as typeof value | null;
          }
          if (PointApi.isPoint(value)) {
            const mapped = map.point(value, pointAssoc, deletion);

            return (mapped ? preservePointRoot(mapped, value) : null) as
              | typeof value
              | null;
          }

          const mapped = map.range(value, association, deletion);

          return (
            mapped
              ? {
                  anchor: preservePointRoot(mapped.anchor, value.anchor),
                  focus: preservePointRoot(mapped.focus, value.focus),
                }
              : null
          ) as typeof value | null;
        },
        mapToView: (view, root, value) => {
          const preview = previewModeOf(view);

          if (!preview) return value;

          const map = ledger.lens(storedValue(owner), preview).locations(root);

          if (PathApi.isPath(value)) return map.path(value) as typeof value;
          if (PointApi.isPoint(value)) {
            return map.point(value, -1) as typeof value;
          }

          return map.range(value) as typeof value;
        },
        onCommit: (commit) => {
          ledger.carry(commit);
          if (commit.changes.createRoots.size > 0) {
            ledger.buildProjectionAccepted(storedValue(editor));
          }
        },
        previewDocument: (view) => {
          const preview = previewModeOf(view);

          if (!preview) return null;

          return {
            document: ledger.preview(
              storedValue(owner),
              preview
            ) as EditorDocumentValue,
            lane: preview,
          };
        },
        proposeInUpdate: (view, input) =>
          proposeActiveUpdate(
            view,
            storedValue(owner) as unknown as EditorDocumentValue,
            input
          ),
        readProjectedRoot: (view, mode, root) => {
          const preview = ledger.preview(
            storedValue(view),
            mode
          ) as EditorDocumentValue;

          return readDocumentRootChildren(preview, root) ?? null;
        },
        readStored: storedRead,
        readView: (view, read) => {
          const preview = isDocumentViewReading(owner)
            ? null
            : previewModeOf(view);

          if (!preview) {
            return withEditorDocumentProjection(owner, undefined, read);
          }

          const stored = storedValue(owner);
          const root = withEditorDocumentProjection(owner, undefined, () =>
            getCurrentSelectionRoot(owner)
          );

          return withEditorDocumentProjection(
            owner,
            ledger.preview(stored, preview) as EditorDocumentValue,
            read,
            {
              root,
              selection: () =>
                ledger.lens(stored, preview).toView(
                  withEditorDocumentProjection(owner, undefined, () =>
                    getCurrentSelection(owner)
                  ),
                  root,
                  leansFor(preview)
                ),
            },
            preview
          );
        },
        requestView,
        setView: (view, value) => {
          const normalized = normalizeAuthoredView(value);

          if (
            isProposeOnlyPresentation(getViewPresentation(view)) &&
            (isDocumentView(view) || normalized.intent !== 'propose')
          ) {
            throw new Error(
              'Cannot change authored mode on a propose-only view.'
            );
          }

          assertWritablePresentationMode(getEditorRuntime(view), 'authored');
          state.views.set(getViewPresentation(view), normalized);
        },
        sync: AUTHORED_SYNC_CAPABILITY,
        toStored: (view, root, target, recordBuiltPlacement = true) => {
          const preview = previewModeOf(view);

          if (!preview) return { kind: 'stored', target };

          const lifted = ledger
            .lens(storedValue(owner), preview)
            .fromView(target, root);

          if (
            recordBuiltPlacement &&
            lifted.kind === 'stored' &&
            lifted.shownInBuilt
          ) {
            builtPlacements.set(nextMintedGeneration(owner), preview);
          }

          return lifted;
        },
        toView: (view, root, selection) => {
          const preview = previewModeOf(view);

          if (!preview || !selection) return selection;

          return ledger
            .lens(storedValue(owner), preview)
            .toView(selection, root, leansFor(preview));
        },
        view: viewOf,
        viewCommit: (view, commit) => {
          const preview = previewModeOf(view);

          return preview
            ? ledger.previewCommit(commit, preview, leansFor(preview))
            : commit;
        },
      });
      const stopSyncPolicy = subscribeSyncPolicy(owner, () => {
        notifyEditorViewState(owner, 'authored');
        notifyPresentationViewState(owner, 'authored');
      });
      notifyPresentationViewState(owner, 'authored');
      onCleanup(() => {
        stopSyncPolicy();
        stopAuthoredRuntime();
        const lifetime = getEditorLifetime(owner);
        if (lifetime !== 'destroyed' && lifetime !== 'released') {
          notifyPresentationViewState(owner, 'authored');
        }
      });

      const passesThrough = () => {
        const update = getActiveEditorUpdateId(editor);

        return update !== null && state.passThrough.has(update);
      };
      const isPreLiftedProposal = () => isAuthoredPreLiftedProposal(editor);

      let framed = false;
      let skipTrustedBranchInit = false;

      beforePublish(() => {
        const trustedSource = getBranchTrustedSource(owner);

        if (trustedSource && STATES.has(trustedSource)) {
          const sourceStore = getOwnerStore(trustedSource);
          const targetStore = getOwnerStore(owner);

          if (
            sourceStore.roots === targetStore.roots &&
            sourceStore.records === targetStore.records
          ) {
            const parentLedger = getReviewLedger(trustedSource);
            const value = storedValue(owner);

            if (parentLedger?.isCleanFor(value)) {
              ledger.adoptCleanBaseline(value);
              skipTrustedBranchInit = true;
              framed = false;

              return;
            }
          }
        }

        const value = editor.read.value();

        ({ framed } = ledger.prepare(value));
        compactClaims(value);
        if (storesSpares(getCompiledEditorSchema(editor))) {
          const { indexes, marked } = spareBlocksOf(value);

          for (const root of indexes.keys()) marked(root);
        }
      });
      afterPublish(() => {
        if (skipTrustedBranchInit) return;
        if (framed) prepareCommandFrame(editor);

        const schema = getCompiledEditorSchema(editor);

        if (storesSpares(schema)) {
          ledger.shown.load(
            storedRead(editor, (stored) => stored.read.value()),
            schema
          );
        }
      });
      onCleanup(
        registerEditorDraftGuard(editor, (value, _frame, update) => {
          const tags = getActiveEditorUpdateTags(editor);
          const id = getActiveEditorUpdateId(editor);
          const phase = id ? state.phases.get(id) : undefined;

          const postChange =
            update && phase?.postWithdrawValue && phase.withdrawChange
              ? phase.withdrawChange
                  .invert(update.before)
                  .compose(update.change, phase.postWithdrawValue)
              : null;

          if (phase?.compoundWithdrawPropose) {
            const prior = id ? state.refused.get(id) : undefined;

            if (prior) throw new EditorRefusalError(prior, prior.message);

            const forced = id ? state.forced.get(id) : undefined;
            const writer = authorOf(getAuthoredUpdateView(editor));

            if (
              !forced ||
              writer === null ||
              !phase.postWithdrawValue ||
              !postChange ||
              postChange.empty ||
              !hasForcedReplacementWrite(
                phase.postWithdrawValue,
                value,
                postChange,
                forced,
                writer
              )
            ) {
              throw unrepresentable(
                'Compound withdraw and propose requires a recorded replacement.'
              );
            }
          }

          if (
            update &&
            !passesThrough() &&
            !isDocumentRecordsReplacement(editor) &&
            !tags.includes('collaboration')
          ) {
            const view = viewOf(getAuthoredUpdateView(editor));
            const editing =
              !isPreLiftedProposal() &&
              !(id && state.forced.has(id)) &&
              !isProposeOnlyView(getAuthoredUpdateView(editor)) &&
              view.intent === 'edit';

            if (
              !phase?.postWithdrawValue ||
              (postChange && !postChange.empty)
            ) {
              refuseGridUpdate({
                after: value,
                before: phase?.postWithdrawValue ?? update.before,
                change: postChange ?? update.change,
                intent: tags.includes('historic')
                  ? 'replay'
                  : editing
                    ? 'edit'
                    : 'propose',
                replayOrigin: update.replayOrigin,
                schema: getCompiledEditorSchema(editor),
                writer: authorOf(getAuthoredUpdateView(editor)),
              });
            }
          }
          ledger.check(value, !isEditorDryRun(editor));
        })
      );
      // A node's own marks decide, so live text inside a struck block reads.
      onCleanup(
        registerEditorContent(
          editor,
          (reader, node) => !isStruck(reader, node),
          emptiedInUpdate
        )
      );
      const dryRunLedgers = new WeakMap<object, ReviewLedger>();
      const dryRunLedgerFor = () => {
        const snapshot = getTransactionSnapshot(owner);
        const existing = snapshot ? dryRunLedgers.get(snapshot) : undefined;

        if (existing) return existing;

        const isolated = new ReviewLedger(
          owner,
          () => authoredResolveSchemaOf(editor),
          state.marks
        );

        if (snapshot) dryRunLedgers.set(snapshot, isolated);

        return isolated;
      };
      // Commands decide on the document with every pending change accepted.
      onCleanup(
        registerEditorCommandDocument(editor, {
          recorded: (input) => {
            if (isEditorDryRun(editor)) return;

            ledger.recorded(input);

            const check = framedLawCheck();

            if (check !== '0') {
              assertFramedLaw(
                input,
                authoredResolveSchemaOf(editor),
                check !== 'content',
                () => ledger.projectionMap(input.stored.value, 'proposed')
              );
            }
          },
          project: (value) => {
            // A decision and a replay write the stored document as given, so
            // their corrections decide on it too.
            if (
              passesThrough() ||
              isPreLiftedProposal() ||
              isReplay(getActiveEditorUpdateTags(editor))
            ) {
              return null;
            }
            if (isEditorDryRun(editor)) {
              return dryRunLedgerFor().frame(value);
            }

            return ledger.frame(value);
          },
          refuse: frameRefusal,
          unplaced,
        })
      );
      onCleanup(
        registerEditorDraftView(editor, () => {
          if (
            passesThrough() ||
            isPreLiftedProposal() ||
            isReplay(getActiveEditorUpdateTags(editor))
          ) {
            return false;
          }

          const update = getActiveEditorUpdateId(editor);
          const viewEditor = getAuthoredUpdateView(editor);

          settleWaitingView(viewEditor);
          const view = viewOf(viewEditor);

          return (
            (update !== null && state.forced.has(update)) ||
            view.intent === 'propose'
          );
        })
      );
      onCleanup(registerEditorFitsByLook(editor, holdsMembers));
      // Every frame of one update records under the same change.
      const minted = new WeakMap<object, { at: number; changeId: string }>();
      // An Editing command that replaces a range holding another author's
      // whole pending deletion accepts that deletion and writes on the
      // decided document. Nothing may share the decision: a room, a decision
      // or recording earlier in the update, or a decided document whose
      // projection differs from the one the commands wrote on each keep
      // today's result.
      const coverOf = (
        input: Parameters<EditorDocumentRecorder>[0],
        writer: string
      ) => {
        const { projection, selectionBefore } = input;
        const target =
          input.removal ??
          (selectionBefore &&
          (SelectionApi.isNode(selectionBefore) ||
            SelectionApi.isGrid(selectionBefore) ||
            (SelectionApi.isText(selectionBefore) &&
              !RangeApi.isCollapsed(selectionBefore)))
            ? {
                root: input.selectionBeforeRoot,
                selection: selectionBefore,
              }
            : null);

        if (
          !projection ||
          !target ||
          input.composition ||
          minted.has(input.update) ||
          isBoundToSharedRoom(editor)
        ) {
          return null;
        }

        const before = input.before as JsonEditorValue;
        const { root, selection } = target;
        const stored = rootOf(before, root);
        const [from, to] = SelectionApi.isNode(selection)
          ? [
              stored.nodeRange(selection.paths[0]).from,
              stored.nodeRange(getDefined(selection.paths.at(-1))).to,
            ]
          : SelectionApi.isGrid(selection)
            ? (() => {
                const a = stored.nodeRange(selection.anchorCellPath);
                const f = stored.nodeRange(selection.focusCellPath);

                return [Math.min(a.from, f.from), Math.max(a.to, f.to)];
              })()
            : SelectionApi.isMultiRange(selection)
              ? (() => {
                  const first = RangeApi.start(selection.ranges[0]);
                  const last = RangeApi.end(
                    getDefined(selection.ranges.at(-1))
                  );

                  return [stored.positionAt(first), stored.positionAt(last)];
                })()
              : RangeApi.edges(selection).map((point) =>
                  stored.positionAt(point)
                );

        if (
          !(input.change.empty
            ? input.removal
            : replacesRange(input, projection, root, from, to))
        ) {
          return null;
        }

        const book = changesOf(editor, before);
        const ids = coveredDeletionsOf(book, stored, {
          from,
          keeps: gridRolesOf(getCompiledEditorSchema(editor)).isPart,
          root,
          to,
          writer,
        });

        if (!ids || ids.length === 0) return null;

        const decided = decisionOn(
          editor,
          before,
          {
            action: 'accept',
            changes: ids.map((id) => getDefined(book.change(id))),
          },
          false
        );

        if (!('change' in decided)) return null;

        const relink = relinkCuts(decided.change, before, decided.value, (at) =>
          rootOf(decided.value, at)
        );
        const value = relink
          ? applyDocumentChangeValue(
              relink.change,
              decided.value,
              relink.indexes
            )
          : decided.value;
        const decidedProjection = new ReviewLedger(
          owner,
          () => authoredResolveSchemaOf(editor),
          state.marks
        ).frame(value) ?? {
          indexes: new Map(),
          map: projectionMapOf(createInternalDocumentChange(new Map())),
          value: value as EditorDocumentValue,
        };

        return jsonEqual(
          decidedProjection.value.children,
          projection.value.children
        ) &&
          jsonEqual(
            decidedProjection.value.roots ?? null,
            projection.value.roots ?? null
          )
          ? {
              change: relink
                ? decided.change.compose(relink.change)
                : decided.change,
              projection: decidedProjection,
              value,
            }
          : null;
      };
      onCleanup(
        registerEditorDocumentRecorder(editor, (input) => {
          if (isReplay(input.tags)) {
            const preview = builtPlacements.get(getPlacementGeneration(owner));

            if (
              preview &&
              input.selectionBefore?.kind === 'text' &&
              input.selection?.kind === 'text' &&
              input.selectionRoot === input.selectionBeforeRoot &&
              RangeApi.isCollapsed(input.selectionBefore) &&
              RangeApi.isCollapsed(input.selection) &&
              input.selection.affinity === 'forward'
            ) {
              const root = input.selectionRoot;
              const shownBefore = ledger
                .lens(input.before, preview)
                .toView(input.selectionBefore, root, true);

              if (
                shownBefore?.kind === 'text' &&
                RangeApi.isCollapsed(shownBefore)
              ) {
                const targetBlockPath = shownBefore.focus.path.slice(0, -1);
                const afterBlockPath = input.selection.focus.path.slice(0, -1);
                const parentPath = targetBlockPath.slice(0, -1);
                const targetIndex = targetBlockPath.at(-1);
                const afterIndex = afterBlockPath.at(-1);

                if (
                  targetIndex !== undefined &&
                  afterIndex !== undefined &&
                  targetIndex === afterIndex + 1 &&
                  PathApi.equals(parentPath, afterBlockPath.slice(0, -1))
                ) {
                  const walk = (
                    nodes: readonly JsonNode[],
                    path: readonly number[]
                  ): JsonNode | undefined => {
                    let cur: JsonNode | undefined;
                    let list: readonly JsonNode[] | undefined = nodes;

                    for (const seg of path) {
                      cur = list?.[seg];
                      list = cur?.children;
                    }

                    return cur;
                  };
                  const afterRoot = valueRoot(input.after, root);
                  const beforeRoot = valueRoot(input.before, root);
                  const afterParent =
                    parentPath.length === 0
                      ? afterRoot
                      : (walk(afterRoot, parentPath)?.children ?? []);
                  const beforeParent =
                    parentPath.length === 0
                      ? beforeRoot
                      : (walk(beforeRoot, parentPath)?.children ?? []);
                  const materialized = afterParent[targetIndex];
                  const prevBlock = afterParent[afterIndex];
                  const beforeSame = beforeParent[targetIndex];
                  const firstChild = materialized?.children?.[0];
                  const prevText = prevBlock
                    ? walk(
                        [prevBlock],
                        [
                          0,
                          ...input.selection.focus.path.slice(
                            afterBlockPath.length
                          ),
                        ]
                      )
                    : undefined;

                  if (
                    firstChild &&
                    typeof firstChild.text === 'string' &&
                    prevText &&
                    typeof prevText.text === 'string' &&
                    input.selection.focus.offset === prevText.text.length &&
                    materialized &&
                    (!beforeSame ||
                      (beforeSame as { id?: unknown }).id !==
                        (materialized as { id?: unknown }).id)
                  ) {
                    const point = {
                      offset: 0,
                      path: [...targetBlockPath, 0],
                    };

                    return {
                      change: input.change,
                      selection: SelectionApi.text({
                        anchor: point,
                        focus: point,
                      }),
                    };
                  }
                }
              }
            }

            return null;
          }
          // A reconfiguration's own write applies as written, and recording
          // it would rebuild the document from one the old schema validated.
          if (
            input.steps.length > 0 &&
            input.steps.every((step) => step.origin === 'migration')
          ) {
            return null;
          }
          if (isDocumentRecordsReplacement(editor)) {
            return null;
          }
          // A decision records nothing, but a fragment it or its corrections
          // remove hands its cuts to its neighbours.
          if (passesThrough() || isPreLiftedProposal()) {
            const relink = relinkCuts(
              input.change,
              input.before,
              input.after,
              (root) => rootOf(input.after, root)
            );

            return relink
              ? {
                  change: input.change.compose(relink.change),
                  selection: input.selection,
                }
              : null;
          }

          const dryRun = isEditorDryRun(editor);
          const update = getActiveEditorUpdateId(editor);
          const forced = update ? (state.forced.get(update) ?? null) : null;
          const viewEditor = getAuthoredUpdateView(editor);

          if (!dryRun) settleWaitingView(viewEditor);
          const updateView = viewOf(viewEditor);
          const after = input.after as JsonEditorValue;
          const contentChange = contentChangeOf(input.change);
          const steps = input.steps.map((step) => {
            const change = contentChangeOf(step.change);

            return change === step.change ? step : { ...step, change };
          });
          const contentSteps = steps.filter((step) => step.origin !== 'root');
          const ownRecords = getInternalDocumentChangeRecords(input.change);
          const ownRegisterSteps = getV4RecordSteps(input.change);

          if (updateView.preview !== undefined) {
            throw new EditorReadOnlyError(
              'A preview view does not take this write.'
            );
          }
          if (
            contentChange.empty &&
            !input.removal &&
            ownRecords.size === 0 &&
            ownRegisterSteps.length > 0
          ) {
            return null;
          }
          if (!input.projection) {
            const written = writtenNamedRoots(contentSteps);

            if (written.size > 0) {
              const dropped = dryRun
                ? dryRunLedgerFor().dropped(input.before)
                : ledger.dropped(input.before);

              if ([...written].some((root) => dropped.has(root))) {
                throw unplaced();
              }
            }
          }

          // Editing records what Suggesting records, under the writer's
          // reserved change, and accepts it in the same commit.
          const confined = isProposeOnlyView(viewEditor);
          const editing = !confined && !forced && updateView.intent === 'edit';
          const writer = authorOf(viewEditor);

          if (writer === null) {
            throw new Error('An author ID is required for authored writes.');
          }
          const covered = editing ? coverOf(input, writer) : null;
          const recordOn = (
            before: JsonEditorValue,
            projection: CommandProjection | undefined,
            storedRecords: RecordStore
          ): NonNullable<ReturnType<EditorDocumentRecorder>> & {
            indexedAfter: ReadonlyMap<string, DocumentIndex>;
          } => {
            const known = factsOf(withStore(before, storedRecords));
            const byName =
              contentChange.deleteRoots.size > 0
                ? new Set(
                    rootsDeletedByName(
                      getCompiledEditorSchema(editor),
                      projection?.value ?? before,
                      after,
                      changedRootsOf(contentChange),
                      contentChange.deleteRoots
                    )
                  )
                : NO_ROOTS;

            if (!editing && byName.size > 0) {
              throw unrepresentable(
                'Suggesting cannot delete a named root; suggest deleting its content.'
              );
            }
            const followed: ReadonlySet<string> =
              byName.size === 0
                ? contentChange.deleteRoots
                : new Set(
                    [...contentChange.deleteRoots].filter(
                      (root) => !byName.has(root)
                    )
                  );
            // Neither net set names these roots, yet the recorder can keep their
            // owner, such as a struck paragraph whose pending retype makes it the
            // pasted card, so each records as created and follows its owner.
            const createdThenDeleted = new Set(
              steps.flatMap((step) =>
                [...step.change.createRoots].filter(
                  (root) =>
                    !contentChange.createRoots.has(root) &&
                    !readNamedRootChildren(before.roots, root)
                )
              )
            );
            const createRoots =
              createdThenDeleted.size === 0
                ? contentChange.createRoots
                : new Set([
                    ...contentChange.createRoots,
                    ...createdThenDeleted,
                  ]);
            const withdrawable =
              createdThenDeleted.size === 0
                ? followed
                : new Set([...followed, ...createdThenDeleted]);

            if (!editing) {
              const vetoes =
                options.vetoes === false
                  ? []
                  : getPluginContributions(editor, authoredVeto);
              const refusal =
                (update && state.refused.get(update)) ??
                (!storesGeneratedValues(getCompiledEditorSchema(editor))
                  ? GENERATED_VALUES_REFUSAL
                  : vetoes.length > 0
                    ? proposalRefusal(contentSteps, vetoes)
                    : null);

              if (refusal) {
                if (update && !dryRun) state.refused.set(update, refusal);
                throw new EditorRefusalError(refusal, refusal.message);
              }
            }

            const { composition } = input;
            const focusBefore =
              input.selectionBefore?.kind !== 'text'
                ? null
                : PointApi.equals(
                      input.selectionBefore.anchor,
                      input.selectionBefore.focus
                    )
                  ? input.selectionBefore.focus
                  : composition
                    ? RangeApi.start(input.selectionBefore)
                    : null;
            const compositionRoot = composition
              ? (composition.place.root ?? input.selectionBeforeRoot)
              : null;
            const selectionPosition = focusBefore
              ? positionOf(before, input.selectionBeforeRoot, focusBefore)
              : null;
            const minting = forced
              ? {
                  at: dryRun ? 0 : forced.at,
                  changeId: forced.changeId,
                }
              : dryRun
                ? {
                    at: 0,
                    changeId: editing
                      ? editingChangeOf(writer)
                      : '__dry_run_change__',
                  }
                : (minted.get(input.update) ?? {
                    at: now(),
                    changeId: editing
                      ? editingChangeOf(writer)
                      : createChangeId(),
                  });

            if (!dryRun && !forced) minted.set(input.update, minting);
            const { at, changeId } = minting;
            let dryTagIdCounter = 0;
            const effectiveCreateTagId = dryRun
              ? () => `__dry_tag_${(dryTagIdCounter += 1)}`
              : createTagId;
            const dependencies = createDependencies(known, carriedIn(after));
            let commitWrite: string | undefined;
            const commitWriteId = () =>
              (commitWrite ??= effectiveCreateTagId());
            // An Editing commit's own write lands with it.
            const landedHere = (write: string) =>
              (editing && write === commitWrite) || known.landed(write);
            const standing: Standing = {
              accepted: (member) => isAccepted(known, member),
              landed: landedHere,
            };
            const compiled = getCompiledEditorSchema(editor);
            const oneText = (type: string) =>
              holdsOneText(getEditorSchema(editor), type);
            const recorded = recordAuthoredSteps({
              before,
              changeId,
              composition:
                composition && compositionRoot !== null
                  ? {
                      element: composition.place.path.slice(0, -1),
                      position: positionOf(
                        before,
                        compositionRoot,
                        composition.place
                      ),
                      root: compositionRoot,
                    }
                  : null,
              createRoots,
              createTagId: effectiveCreateTagId,
              crossesUnique: (from, to) =>
                crossesUniqueTarget(compiled, from, to),
              holdsUnique: (type, key) => holdsUniqueKey(compiled, type, key),
              deleteRoots: byName,
              dependencies,
              fill: (site, root) =>
                completeChildrenAt(editor, site.map(elementOf), [], root)
                  .children,
              followed,
              forcedChangeId: forced?.changeId ?? (editing ? changeId : null),
              projection,
              inc: forced?.inc ?? null,
              gridRoles: gridRolesOf(compiled),
              isInline: (props) =>
                getEditorSchema(editor).isInline(elementOf(props)),
              emptyTextKeeps: (key, value, parents, root) => {
                const [parent, ...ancestors] = parents.map(elementOf);

                return !getEditorSchema(editor).emptyTextDrops({
                  ancestors,
                  parent,
                  root,
                })?.(key, value);
              },
              keepsOnSplit: (
                { continuation, path, reviewDraft, source },
                root
              ) =>
                getEditorSchema(editor).elementSplitKeepsAt(
                  elementOf(source),
                  elementOf(continuation),
                  {
                    children: reviewDraft as readonly Descendant[],
                    path: [...path],
                    root,
                  }
                ),
              slotted: (type, root) =>
                (authoredResolveSchemaOf(editor).content(type, root)?.prefix ??
                  0) > 0,
              declaredIn: (element, ancestors, root) =>
                getEditorSchema(editor).elementDeclaredPropertiesIn(
                  elementOf(element),
                  { ancestors: ancestors.map(elementOf), root }
                ),
              splitKeepsIn: (source, continuation, place, root) =>
                getEditorSchema(editor).elementSplitKeepsIn(
                  elementOf(source),
                  elementOf(continuation),
                  {
                    continuationAncestors:
                      place.continuationAncestors.map(elementOf),
                    continuationIndex: place.continuationIndex,
                    root,
                    sourceAncestors: place.sourceAncestors.map(elementOf),
                  }
                ),
              holds: (parent, child, root) => {
                const schema = getEditorSchema(editor);

                return parent
                  ? schema.canContain(elementOf(parent), child as Descendant)
                  : schema.canContainAtRoot(child as Descendant, root);
              },
              joinCompares: (key) =>
                joinCompares(getCompiledEditorSchema(editor), key),
              maxChildren: (type, root) =>
                authoredResolveSchemaOf(editor).content(type, root)?.max ??
                null,
              now: at,
              oneText,
              ownedRoots: (props) => {
                const schema: InternalEditorSchemaApi = getEditorSchema(editor);

                return schema
                  .getElementOwnedRoots(props as Element)
                  .map(({ ownership, root }) => ({
                    exclusive: ownership === 'exclusive',
                    root,
                  }));
              },
              selectionBefore:
                selectionPosition === null
                  ? null
                  : {
                      position: selectionPosition,
                      root: input.selectionBeforeRoot,
                    },
              schema: tracksPlaces(compiled) ? compiled : null,
              direct: confined
                ? undefined
                : (() => {
                    const contributed = getPluginContributions(
                      editor,
                      authoredDirectProperties
                    );

                    return contributed.length > 0
                      ? new Set(contributed.flat())
                      : undefined;
                  })(),
              unique: uniquePropertiesOf(compiled),
              standing,
              steps,
              commitWriteId,
              writer,
            });
            // Map only through the recorded change: the recorder slot's finalize
            // then applies the canonical pass and maps the selection through it.
            const map = {
              after,
              indexes: recorded.indexedAfter,
              map: recorded.mapPosition,
            };

            const kept = [
              ...new Set([
                ...visitRootNames(before.roots),
                ...recorded.indexedAfter.keys(),
              ]),
            ].filter((root) => root !== 'main' && !byName.has(root));
            const beforeRecords = getValueRecords(before);
            const valueWith = (
              roots: readonly string[],
              indexes: ReadonlyMap<string, DocumentIndex>
            ) => {
              const next = copyFields({}, before, ['records', 'roots']);

              setLazyRoot(
                next,
                'children',
                indexes.get('main') ?? rootIndexOf(before, 'children')
              );
              if (roots.length > 0) {
                const named: Record<string, unknown> = {};

                for (const root of roots) {
                  const index =
                    indexes.get(root) ?? lazyRootOf(before.roots, root);

                  if (index) setLazyRoot(named, root, index);
                  else named[root] = valueRoot(before, root);
                }
                next.roots = named;
              }

              return withValueRecords(next, beforeRecords) as typeof before;
            };
            const withdrawn =
              withdrawable.size > 0
                ? orphanedValueRoots(
                    getCompiledEditorSchema(editor),
                    before,
                    valueWith(kept, recorded.indexedAfter),
                    changedRootsOf(recorded.change),
                    createdThenDeleted
                  ).filter((root) => withdrawable.has(root))
                : [];
            const roots =
              withdrawn.length > 0
                ? kept.filter((root) => !withdrawn.includes(root))
                : kept;
            const valueOf = (indexes: ReadonlyMap<string, DocumentIndex>) =>
              valueWith(roots, indexes);
            const unborn = withdrawn.filter((root) =>
              createdThenDeleted.has(root)
            );
            const deleted = withdrawn.filter(
              (root) => !createdThenDeleted.has(root)
            );
            const born =
              unborn.length > 0
                ? filterDocumentChangeRoots(
                    recorded.change,
                    (root) => !unborn.includes(root)
                  )
                : recorded.change;
            const recordedChange =
              deleted.length > 0
                ? born.compose(
                    createInternalDocumentChange(new Map(), {
                      deleteRoots: deleted,
                    }),
                    before
                  )
                : born;
            const written = valueOf(recorded.indexedAfter);
            const relink = relinkCuts(
              recordedChange,
              before,
              written,
              (root) =>
                recorded.indexedAfter.get(root) ??
                DocumentIndex.fromLazyValue(valueRoot(written, root))
            );
            const change = relink
              ? recordedChange.compose(relink.change, before)
              : recordedChange;
            const indexes = relink
              ? new Map([...recorded.indexedAfter, ...relink.indexes])
              : recorded.indexedAfter;
            const writtenPlain = editing && recorded.writtenPlain;
            const mark = {
              at,
              author: writer,
              change: forced?.changeId ?? changeId,
              ...(forced?.inc === undefined ? {} : { inc: forced.inc }),
            };
            const filled = writtenPlain
              ? null
              : completeProposed({
                  after: valueOf(indexes),
                  before,
                  change,
                  dependencies,
                  editor,
                  indexes,
                  mark,
                  standing,
                  commitWriteId,
                });
            const content = filled
              ? change.compose(filled.change, before)
              : change;
            const writtenIndexes = filled?.indexes ?? indexes;
            const accepted =
              editing && !writtenPlain
                ? acceptOwn(content, writtenIndexes, dependencies, {
                    ...known,
                    landed: landedHere,
                  })
                : null;
            // Accepting removes fragments outright, whose cuts move to the
            // fragments that stay.
            const relinkedOwn =
              accepted &&
              relinkCuts(
                accepted.change,
                valueOf(writtenIndexes),
                valueOf(accepted.indexes),
                (root) =>
                  accepted.indexes.get(root) ??
                  DocumentIndex.fromLazyValue(
                    valueRoot(valueOf(accepted.indexes), root)
                  ),
                (root) =>
                  writtenIndexes.get(root) ??
                  DocumentIndex.fromLazyValue(valueRoot(before, root))
              );
            const owned =
              accepted && relinkedOwn
                ? {
                    change: accepted.change.compose(relinkedOwn.change),
                    indexes: new Map([
                      ...accepted.indexes,
                      ...relinkedOwn.indexes,
                    ]),
                    landed: accepted.landed,
                  }
                : accepted;
            const through =
              (changes: ReadonlyArray<DocumentChange | undefined>) =>
              (root: string, position: number, assoc: -1 | 1) =>
                changes.reduce(
                  (mapped, later) =>
                    (later &&
                      getInternalDocumentRootChange(later, root)?.mapPos(
                        mapped,
                        assoc
                      )) ??
                    mapped,
                  position
                );
            const mapPosition = (
              root: string,
              position: number,
              assoc: -1 | 1
            ) =>
              through([relink?.change, filled?.change, owned?.change])(
                root,
                recorded.mapPosition(root, position, assoc, false),
                assoc
              );
            // A caret where accepting removes the writer's struck run stays on
            // the line after it, as in the frame.
            const staysAfter = 1;
            const record = (draftSelection: Selection, root: string) => {
              const selection = mapSelection(draftSelection, { ...map, root });
              const filledSelection = filled
                ? mapSelection(selection, {
                    after: valueOf(indexes),
                    indexes: filled.indexes,
                    map: through([filled.change]),
                    root,
                  })
                : selection;

              return owned
                ? mapSelection(
                    filledSelection,
                    {
                      after: valueOf(writtenIndexes),
                      indexes: owned.indexes,
                      map: through([owned.change]),
                      root,
                    },
                    staysAfter
                  )
                : filledSelection;
            };

            const recordedLater = owned
              ? content.compose(owned.change, before)
              : content;
            const recordedIndexes = owned?.indexes ?? writtenIndexes;
            const recordedChangeId = forced?.changeId ?? changeId;
            const eventMember =
              forced?.inc === undefined
                ? { at, change: recordedChangeId }
                : { at, change: recordedChangeId, inc: forced.inc };
            const eventId = eventIdOf(eventMember);
            const wroteOwnMarkInChange = () => {
              let found = false;

              recordedLater.iterChangedRanges(
                (root, _fromBefore, _toBefore, fromAfter, toAfter) => {
                  if (found) return;
                  const idx = recordedIndexes.get(root ?? 'main');

                  if (!idx) return;
                  for (const entry of idx.nodeRangesTouching(
                    fromAfter,
                    toAfter
                  )) {
                    const node = idx.node(entry.path);

                    if (
                      readAuthoredMarks(node).some(
                        (authoredMark) =>
                          authoredMark.change === recordedChangeId &&
                          authoredMark.at === at &&
                          authoredMark.inc === forced?.inc
                      )
                    ) {
                      found = true;
                      return;
                    }
                  }
                }
              );

              return found;
            };
            const wroteOwnMark = wroteOwnMarkInChange();
            const mintedEvents =
              known.eventOf(eventId) === null && wroteOwnMark
                ? [
                    (() => {
                      const frontier = known.eventFrontier();
                      const vv: Record<string, number> = {
                        ...frontier.maxClocks,
                      };
                      const scope =
                        readSyncWriterScope(editor, writer) ??
                        compiled.elementIdMint.scope;
                      const clock = (vv[scope] ?? 0) + 1;

                      vv[scope] = clock;

                      return eventRecordOf({
                        author: writer,
                        clock,
                        lamport: frontier.maxLamport + 1,
                        member: eventMember,
                        scope,
                        vv,
                      });
                    })(),
                  ]
                : [];

            // The context records the writes rest on go with them, so no
            // node ever points at a record its document lacks. An Editing
            // format write over pending tags lands with its commit, so a tag
            // over it reads it after it leaves the key, until an undo takes
            // both back.
            const recordedRecords = [
              putContexts(
                restedOn(dependencies.minted(), recordedLater, recordedIndexes)
              ),
              putEvents(mintedEvents),
              putLanded([
                ...(editing && commitWrite !== undefined
                  ? [landedOf({ at, change: changeId, id: commitWrite })]
                  : []),
                ...(owned?.landed ?? []),
              ]),
            ].reduce(composeRecordOps, ownRecords);
            // A fill deferred at its container's maximum stays deferred where
            // accepting the writer's own claims keeps its container.
            const deferred = (filled?.deferred ?? []).flatMap((build) => {
              if (!owned || build.path.length === 0) return [build];

              const { from } = getDefined(
                writtenIndexes.get(build.root)
              ).nodeRange(build.path);
              const rootChange = getInternalDocumentRootChange(
                owned.change,
                build.root
              );
              const start = rootChange
                ? rootChange.mapPos(from, 1, 'after')
                : from;
              const host =
                start === null
                  ? null
                  : recordedIndexes.get(build.root)?.nodeStartingAt(start);

              return host && host.from === start && host.kind === 'element'
                ? [{ ...build, path: host.path }]
                : [];
            });
            // Each container the write touched stores the spares its pending
            // claims can need, and a fill its maximum deferred stores the
            // frame's own element as its slot's spare.
            const recordedValue = deriveValue(
              valueOf(recordedIndexes),
              {},
              recordedRecords
            );
            const writes = storesSpares(compiled)
              ? sparesFor(
                  recordedValue as EditorDocumentValue,
                  compiled,
                  changedSitesOf(
                    recordedLater,
                    recordedIndexes,
                    before,
                    compiled
                  ),
                  deferred.map(({ index, ...build }) => ({
                    ...build,
                    node:
                      (projection
                        ? framedChild(
                            valueRootIndex(after, build.root),
                            build.path.length === 0
                              ? null
                              : getDefined(
                                  recordedIndexes.get(build.root)
                                ).nodeRange(build.path).from,
                            index,
                            String(build.node.type),
                            (position, assoc) =>
                              mapPosition(build.root, position, assoc)
                          )
                        : null) ?? build.node,
                    writer: owned ? null : mark,
                  })),
                  spareBlocksOf(recordedValue),
                  writer
                )
              : NO_SPARE_WRITES;
            const spares =
              writes.containers.length > 0
                ? spareWritesChange(writes, recordedIndexes)
                : null;
            const spared = spares
              ? recordedLater.compose(spares.change, before)
              : recordedLater;
            const sparedIndexes = spares?.indexes ?? recordedIndexes;
            const records = composeRecordOps(recordedRecords, writes.records);
            // Accepting everything shows the generated values the command's
            // frame shows.
            const shown = storesSpares(compiled)
              ? closeCommandValues({
                  before,
                  change: spared,
                  compiled,
                  editing,
                  frame: after,
                  framed: !!projection,
                  holders,
                  indexes: sparedIndexes,
                  peek: (values, read) => ledger.peek(values, read),
                  standing,
                  storedOf: (edited) =>
                    deriveValue(valueOf(edited), {}, records),
                  writer: {
                    ...mark,
                    commitWriteId,
                    isOwn: (tag) => tag.change === mark.change,
                  },
                })
              : null;
            const later = shown ? spared.compose(shown.change, before) : spared;
            const indexedAfter = shown?.indexes ?? sparedIndexes;
            const split = splitOneTextRefusal(later, indexedAfter, oneText);

            if (split) throw split;

            const selection = record(input.selection, input.selectionRoot);
            const strike =
              !editing &&
              !composition &&
              recorded.textStrike &&
              !relink &&
              !filled &&
              !owned &&
              !spares &&
              !shown &&
              [...records.entries()].every(
                ([setName, set]) => setName === EVENTS || set.size === 0
              ) &&
              selection?.kind === 'text' &&
              PointApi.equals(selection.anchor, selection.focus) &&
              (selection.anchor.root ?? input.selectionRoot) ===
                recorded.textStrike.root
                ? recorded.textStrike
                : null;
            const onlySetsProperties = (
              pass: Readonly<{ change: DocumentChange }> | null | undefined
            ) =>
              !pass ||
              [...getInternalDocumentChangeEntries(pass.change)].every(
                ([, root]) => changesOnlyProperties(root)
              );
            const facts = [relink, filled, owned, spares, shown].every(
              onlySetsProperties
            )
              ? recorded.facts
              : undefined;

            let finalRecords = records;
            const batchMeta = update ? state.batchMeta.get(update) : undefined;
            const currentMetaEntry =
              forced?.data !== undefined && !editing
                ? {
                    at: mark.at,
                    author: mark.author,
                    change: mark.change,
                    data: forced.data,
                    ...(mark.inc !== undefined ? { inc: mark.inc } : {}),
                  }
                : null;

            if (batchMeta?.defer) {
              if (currentMetaEntry) batchMeta.entries.push(currentMetaEntry);
            } else {
              const hasStoredMeta = !getRecordEntries(
                storedRecords,
                META
              ).next().done;
              const pendingMeta = [
                ...(batchMeta?.entries ?? []),
                ...(currentMetaEntry ? [currentMetaEntry] : []),
              ];
              if (batchMeta) batchMeta.entries.length = 0;
              const needsLiveScan = pendingMeta.length > 0 || hasStoredMeta;

              if (needsLiveScan) {
                const afterValue = deriveValue(
                  valueOf(indexedAfter),
                  {},
                  finalRecords
                );
                const afterStore = applyRecordOps(storedRecords, finalRecords);
                const afterWithStore = withStore(afterValue, afterStore);
                const afterFacts = factsOf(afterWithStore);
                const editorSchema = getEditorSchema(editor);
                const liveIncarnations = new Set<string>();
                const collectLive = (
                  nodes: readonly JsonNode[],
                  root: string,
                  ancestors: readonly Element[]
                ) => {
                  for (const node of nodes) {
                    const { text } = node as { text?: unknown };
                    const isEmptyText = typeof text === 'string' && text === '';
                    const doomedEmptyText =
                      isEmptyText &&
                      (nodes.length > 1 ||
                        Boolean(
                          ancestors.length > 0 &&
                          editorSchema.emptyTextDrops({
                            ancestors: ancestors.slice(1),
                            parent: ancestors[0],
                            root,
                          })?.(
                            AUTHORED_MARKS_KEY,
                            (node as Record<string, unknown>)[
                              AUTHORED_MARKS_KEY
                            ]
                          )
                        ));

                    if (!doomedEmptyText) {
                      for (const m of marksOf(node, afterFacts)) {
                        if (!isEditingChange(m.change)) {
                          liveIncarnations.add(incarnationOf(m));
                        }
                      }
                    }
                    if (node.children) {
                      collectLive(node.children, root, [
                        node as Element,
                        ...ancestors,
                      ]);
                    }
                  }
                };

                collectLive(afterValue.children, 'main', []);
                for (const [root, rootNodes] of Object.entries(
                  afterValue.roots ?? {}
                )) {
                  collectLive(rootNodes, root, []);
                }

                const survivingMeta = pendingMeta.filter((entry) =>
                  liveIncarnations.has(incarnationOf(entry))
                );

                if (survivingMeta.length > 0) {
                  finalRecords = composeRecordOps(
                    finalRecords,
                    putMeta(survivingMeta)
                  );
                }
                if (hasStoredMeta) {
                  const sweep = sweepOrphanMetaOps(
                    applyRecordOps(storedRecords, finalRecords),
                    liveIncarnations
                  );

                  if (sweep.size > 0) {
                    finalRecords = composeRecordOps(finalRecords, sweep);
                  }
                }
              }
            }

            const baseFinalChange = withDocumentChangeRecords(
              later,
              finalRecords
            );
            const finalChange =
              ownRegisterSteps.length > 0
                ? baseFinalChange.compose(
                    createRegisterDocumentChange(ownRegisterSteps)
                  )
                : baseFinalChange;

            const inputSteps = editing ? getV4Steps(input.change) : null;
            const pureTextInput =
              inputSteps !== null &&
              inputSteps.some(
                (step) => step.op === 'delete_text' || step.op === 'insert_text'
              ) &&
              inputSteps.every(
                (step) =>
                  step.op === 'delete_text' ||
                  step.op === 'insert_text' ||
                  step.op === 'format_text' ||
                  step.op === 'set_props' ||
                  step.op === 'patch_record'
              );

            if (
              !covered &&
              editing &&
              writtenPlain &&
              recorded.exactPlain &&
              !projection &&
              !relink &&
              !filled &&
              !owned &&
              !spares &&
              !shown &&
              unborn.length === 0 &&
              deleted.length === 0 &&
              createdThenDeleted.size === 0 &&
              pureTextInput &&
              getV4Steps(finalChange) === null
            ) {
              // Plain text editing on an unprojected document writes the exact
              // same tree change as input.change; preserve its builder-recorded
              // V4 steps so sync does not fall back to minimal text diffing.
              const registerSteps = [
                ...(finalRecords.size > 0
                  ? extractRegisterSteps(
                      before,
                      deriveValue(before, {}, finalRecords)
                    )
                  : []),
                ...ownRegisterSteps,
              ];
              const contentStepsV4 = inputSteps.filter(
                (step) => step.op !== 'patch_record'
              );

              attachV4Steps(finalChange, [...contentStepsV4, ...registerSteps]);
            } else if (
              editing &&
              later.createRoots.size === 0 &&
              later.deleteRoots.size === 0
            ) {
              const pureJoinInput =
                inputSteps !== null &&
                inputSteps.some((step) => step.op === 'join_nodes') &&
                inputSteps.every(
                  (step) =>
                    step.op === 'delete_text' ||
                    step.op === 'move_node' ||
                    step.op === 'join_nodes' ||
                    step.op === 'format_text' ||
                    step.op === 'set_props'
                );

              const hasInsertNode =
                inputSteps !== null &&
                inputSteps.some((step) => step.op === 'insert_node');

              if (!hasInsertNode && (pureJoinInput || owned !== null)) {
                const changedRootNames = [
                  ...getInternalDocumentChangeRootKeys(later),
                ];
                const shrunkRoot = changedRootNames.some((rootName) => {
                  const afterIdx = indexedAfter.get(rootName);

                  if (!afterIdx) return false;
                  const beforeIdx =
                    rootName === 'main'
                      ? lazyRootOf(before, 'children')
                      : lazyRootOf(before.roots, rootName);
                  const beforeCount = beforeIdx
                    ? beforeIdx.nodes.length
                    : valueRootNodes(before, rootName).length;

                  return afterIdx.nodes.length < beforeCount;
                });

                if (shrunkRoot) {
                  try {
                    const indexedBefore = new Map<string, DocumentIndex>();

                    for (const rootName of changedRootNames) {
                      const beforeIdx =
                        rootName === 'main'
                          ? lazyRootOf(before, 'children')
                          : lazyRootOf(before.roots, rootName);

                      if (beforeIdx) indexedBefore.set(rootName, beforeIdx);
                    }
                    const partialSteps = extractV4Between(
                      before,
                      valueOf(indexedAfter),
                      {
                        allowPartialJoins: true,
                        indexedAfter,
                        indexedBefore,
                        isSetValued: isAuthoredSetValued,
                      }
                    );

                    if (partialSteps.some((step) => step.op === 'join_nodes')) {
                      const registerSteps = [
                        ...(finalRecords.size > 0
                          ? extractRegisterSteps(
                              before,
                              deriveValue(before, {}, finalRecords)
                            )
                          : []),
                        ...ownRegisterSteps,
                      ];

                      attachHeuristicV4Steps(finalChange, [
                        ...partialSteps,
                        ...registerSteps,
                      ]);
                    }
                  } catch {
                    // Newly created blocks may not have minted ids until commitRecordedDraft.
                  }
                }
              }
            }

            return {
              anchorChange: (plainAfter) =>
                [
                  filled?.change,
                  owned?.change,
                  spares?.change,
                  shown?.change,
                ].reduce(
                  (anchor: DocumentChange, next) =>
                    next ? anchor.compose(next) : anchor,
                  recorded.anchorChange(plainAfter)
                ),
              bookmarks: input.bookmarks.map(({ root, selection: bookmark }) =>
                record(bookmark, root)
              ),
              change: finalChange,
              ...(strike
                ? {
                    deleteGrouping: Object.freeze({
                      blockPath: strike.blockPath,
                      direction: strike.direction,
                      group: `${strike.author}\0${strike.change}`,
                      root: strike.root,
                    }),
                  }
                : {}),
              ...(facts ? { facts } : {}),
              indexedAfter,
              mapPosition,
              selection,
            };
          };

          if (!covered) {
            return recordOn(
              input.before,
              input.projection,
              getValueRecords(after)
            );
          }

          const { facts: _facts, ...recorded } = recordOn(
            covered.value,
            covered.projection,
            applyRecordOps(
              getValueRecords(after),
              getInternalDocumentChangeRecords(covered.change)
            )
          );
          const decidedRoots = [
            ...getInternalDocumentChangeEntries(covered.change),
          ].flatMap(([root]) =>
            recorded.indexedAfter.has(root)
              ? []
              : [[root, rootOf(covered.value, root)] as const]
          );

          return {
            ...recorded,
            change: covered.change.compose(recorded.change, input.before),
            historyBoundary: true,
            indexedAfter:
              decidedRoots.length === 0
                ? recorded.indexedAfter
                : new Map([...decidedRoots, ...recorded.indexedAfter]),
          };
        })
      );
    },
  });
};

const CONTENT_ORIGINS: ReadonlySet<DraftStep['origin']> = new Set([
  'change',
  'insert-node',
  'merge',
  'remove-node',
  'replace',
  'slice',
  'split',
  'text',
]);

const replacesRange = (
  input: Parameters<EditorDocumentRecorder>[0],
  projection: CommandProjection,
  root: string,
  from: number,
  to: number
) => {
  const rootChange = getInternalDocumentRootChange(input.change, root);
  const start = projection.map.toProjected(root, from, 'forward');
  const end = projection.map.toProjected(root, to, 'backward');

  if (
    !rootChange ||
    start === null ||
    end === null ||
    input.change.createRoots.size > 0 ||
    input.change.deleteRoots.size > 0 ||
    getInternalDocumentChangeRootKeys(input.change).some((at) => at !== root) ||
    !input.steps.some((step) => CONTENT_ORIGINS.has(step.origin))
  ) {
    return false;
  }

  const low = Math.min(start, end);
  const high = Math.max(start, end);
  const shown = projection.indexes.get(root) ?? rootOf(input.before, root);
  const letters = (at: number, until: number) =>
    shown.nodeRangesTouching(at, until).flatMap((entry) => {
      const first = Math.max(entry.contentFrom, at);
      const last = Math.min(entry.contentTo, until);

      return entry.kind === 'text' && first < last ? [[first, last]] : [];
    });
  // A node holding an edge of the range, such as the line a whole-document
  // delete keeps and retypes, may change with it.
  const holdsEdge = (at: number, until: number) =>
    shown
      .nodeRangesTouching(at, until)
      .every(
        (entry) =>
          (entry.from < low && low < entry.to) ||
          (entry.from < high && high < entry.to)
      );
  let away = false;

  rootChange.iterChangedRanges((fromA, toA) => {
    away ||=
      ((fromA > high || toA < low) && !holdsEdge(fromA, toA)) ||
      letters(fromA, toA).some(([first, last]) => first < low || last > high);
  });

  return (
    !away &&
    letters(low, high).every(([first, last]) =>
      isRootChangeRangeReplaced(rootChange, first, last)
    )
  );
};

const AUTHORED_SYNC_CAPABILITY: SyncAuthoredCapability = Object.freeze({
  changesVerdicts: (change) => verdictBatchOf(change) !== null,
  claimsIn: changeClaimsIn,
  commitAuthoredActors,
  covers: grantCovers,
  decidedIn: decidedChangesIn,
  decisionOf: syncDecisionOf,
  isCompoundWithdrawal: isCompoundWithdrawalStep,
  withdrawsOnlyActor,
  writesAuthored,
});

const droppedVerdictChangeIdsOf = (
  change: DocumentChange
): readonly string[] => {
  const ops = getInternalDocumentChangeRecords(change).get(VERDICTS);

  if (!ops || ops.size === 0) return [];

  const ids: string[] = [];

  for (const [key, value] of ops) {
    if (value !== null) continue;
    try {
      const parsed = JSON.parse(key);

      if (
        Array.isArray(parsed) &&
        parsed[0] === 'v' &&
        typeof parsed[1] === 'string'
      ) {
        ids.push(parsed[1]);
      }
    } catch {
      // Ignore malformed verdict keys.
    }
  }

  return ids;
};

const findRewindStepId = (
  editor: Editor,
  target?: AuthoredRewindTarget
): string | null => {
  const matched = findEditorUndoStepIds(editor, ({ change, id }) => {
    if (target && 'stepId' in target && id !== target.stepId) return false;

    const droppedIds = droppedVerdictChangeIdsOf(change);

    if (droppedIds.length === 0) return false;
    if (target && 'changeId' in target) {
      return droppedIds.includes(target.changeId);
    }

    return true;
  });

  return matched[0] ?? null;
};

/** Suggestions recorded as review marks in the document. */
export const authored = (options: AuthoredOptions): AuthoredPlugin =>
  createAuthoredPlugin({ authorId: options.authorId });
