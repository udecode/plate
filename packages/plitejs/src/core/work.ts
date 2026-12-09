import {
  getActiveTelemetrySink,
  popTelemetrySuppression,
  pushTelemetrySuppression,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';

/**
 * The work core does, so a test can check that a key's work follows the edit
 * and not the size of the document it edits.
 *
 * @internal
 */
export type CoreWork = {
  /** Positions mapped between the stored and projected documents. */
  adapterMappings: number;
  admittedChanges: number;
  /** Sequence nodes built. */
  allocatedNodes: number;
  keptRedoFallbacks: number;
  /** Anchor scopes entered on a projected document. */
  anchorScopes: number;
  /** Projected documents adopted as the schema's validated baseline. */
  baselines: number;
  bookCopies: number;
  changeValueReads: number;
  changedKeyRootReads: number;
  /** Change builders started on a projected document. */
  builders: number;
  /** Nodes the canonical pass opened past its check that a node is unchanged. */
  canonicalNodes: number;
  /**
   * Undo or redo steps history mapped by position because the carried
   * projection refused them, or dropped because no map worked.
   */
  carriedFallbacks: number;
  /** Lines a carried projection rebuilt. */
  carriedLines: number;
  /** Change sections a carried projection read. */
  carriedSections: number;
  /** Tokens a carried projection read, a letter each. */
  carriedTokens: number;
  clampWrites: number;
  collapsedBoundaryVisits: number;
  composedProjectionSections: number;
  contentRootOwnerScans: number;
  contentSpanNodes: number;
  tokenRangeVisits: number;
  coverageCandidateChecks: number;
  coverageQueries: number;
  coverageRootKeyBuilds: number;
  /** Model points the DOM layer looked up a rendered element for. */
  domPointLookups: number;
  /** Sequence slots copied, each node at its width. */
  copiedSlots: number;
  encodedTokens: number;
  /** Incremental paths a collaboration binding refused for a fallback. */
  fallbacks: number;
  /**
   * Pieces, facts and sections a history crossing visited, which follow the
   * two changes it crosses and not the document.
   */
  crossingPieces: number;
  crossedSteps: number;
  /** Fact positions a draft mapped through a step, one per fact it wrote or a step dropped. */
  factPositions: number;
  factAllocations: number;
  factedReplays: number;
  /** Former-place lookups for a value a node carried into a new place. */
  formerPlaceCalls: number;
  /** Steps, landed nodes and pieces those lookups examined. */
  formerPlaceVisits: number;
  documentValues: number;
  gridChecks: number;
  gridLockNodes: number;
  windowWalks: number;
  historyBatchClones: number;
  historyBranchRebuilds: number;
  /** Top-level blocks the authored stored-block index took in or let go. */
  heldBlocks: number;
  generatorDraws: number;
  /** Values a settlement's worklist took from its stack to try a shower for. */
  contenderVisits: number;
  /** Reads waiting on an incarnation a commit decided, which settlement reached. */
  decidedReads: number;
  decisionBlocks: number;
  /** Values, waiting holders and links a settlement's group search visited. */
  groupHolderVisits: number;
  /** Owners a settlement tested for a pending mark to judge whether their root waits. */
  ownerChecks: number;
  /** Content roots a settlement judged again for whether their owners wait. */
  rootJudgments: number;
  /** Element reads a settlement record took in or let go. */
  shownReadMoves: number;
  /** Settle stages past the quiet gate, each of which moved the settlement record. */
  shownSettles: number;
  /** Root spare records a settlement record moved. */
  spareRecordMoves: number;
  /** Roots a settlement moved the index of generated value holders to. */
  holderRootMoves: number;
  /** Nodes an index was built from, out of a whole array. */
  indexedNodes: number;
  /** Nodes a moved range's landing read to find where its payload stood. */
  landingSources: number;
  /** Bookmarks a step mapped. */
  mappedBookmarks: number;
  /** Plugin update method calls that reached the dispatcher. */
  pluginDispatches: number;
  /** Nodes judged for the values their place can hold. */
  placeChecks: number;
  /**
   * Children a child list read visited, once per list and standing, and
   * children of two reads of an element compared by identity to find the
   * reads a move changed.
   */
  readChildScans: number;
  /** Candidate roots the orphan judge counted owners for. */
  ownedRootsJudged: number;
  /** Roots' ownership indexes the orphan judge fetched. */
  ownerIndexReads: number;
  /** Ownership indexes built from a whole root. */
  ownershipBuilds: number;
  /** Projected roots indexed because the projection gave no index. */
  projectedIndexes: number;
  /** Reads of the whole change from the stored document to the projected. */
  projectionChanges: number;
  /** Ancestors and retyped nodes a projection's key structure gave the key each node carries. */
  projectionRekeys: number;
  /** Roots a collaboration binding reconciled whole by diffing them. */
  reconciles: number;
  /** Runs of tokens a step recorded as relocated from another place. */
  relocations: number;
  /** Mapping segments whose change was scanned for slices that may relocate nodes. */
  relocationReads: number;
  /** Nodes a mapping bound as they landed. */
  landedNodeBinds: number;
  /** Root snapshots built from a root's current children. */
  rootSnapshots: number;
  rootVisits: number;
  /** Elements and root records a room's read examined for unbuilt spares. */
  spareReads: number;
  /** Document tokens and nodes phase 1's crossing rule read to judge a change. */
  ruleTokens: number;
  /** Change sections read to map a position or compose a change. */
  sectionsWalked: number;
  /** Document tokens, written tokens and cut elements a history replay's walk of a change visited. */
  replayWalkVisits: number;
  /** Record ids a local commit looked up among the ids its roots' imports built spares from. */
  spareIdChecks: number;
  /** Snapshot indexes built over a root's children. */
  snapshotIndexes: number;
  identityClaimsExamined: number;
  identityPagesExamined: number;
  pairingContentKeys: number;
  identityLocationsRepaired: number;
  identityDirectoryNodesCopied: number;
  identityMembershipsTouched: number;
  identityTransitions: number;
  identityMembersExamined: number;
  /** Passes over a whole root, or over a run of changed children wider than a page both before and after the change. */
  wholeListPasses: number;
  /** Projected roots a frame installs as its snapshot's roots. */
  snapshotRoots: number;
  /** Document and candidate tokens the paste edge applier inspects. */
  pasteEdgeTokens: number;
  /** Path components a token cursor or a content slice snapshot built. */
  pathComponents: number;
  /**
   * Elements a slice landing read to renew a copy's unique values, and
   * elements it read in the changed ranges to find where they landed.
   */
  renewalVisits: number;
  /** Sequence items a walk visited in order. */
  walkedSlots: number;
  /** Nodes of indexed lists read back as one whole array. */
  wholeReadNodes: number;
  /** Elements a settlement judged as owners of a content root holding a holder. */
  rootOwnerChecks: number;
  /** Roots `read.roots()` placed, on its first read or under a new schema, after a root came or went, or after an owner's path or roots changed. */
  orderedRoots: number;
  /** Roots `read.roots()` asked their identity topology where their owners sit: every root on its first read or under a new schema, then each root that came or whose node list changed. */
  ownerPlaceAsks: number;
  /** Owner lists the identity topology sorted into reading order, after an element of a type that declares content roots came, went or was restamped, an edit rewrote an owner's named roots, a kept cell moved, or a new schema changed which roots its types declare. */
  ownerOrderBuilds: number;
  /** Owner paths the identity topology resolved for `read.roots()`. */
  ownerPathsResolved: number;
  /** Owner places and root entries `changed.rootPlacements()` compared across a commit: the places of each root whose node list the commit replaced without keeping its owner order, then the entries once a place moved or a new schema changed which roots its types declare. */
  rootPlacementChecks: number;
  /** Roots whose node lists `changed.rootPlacements()` compared across a commit to find the ones it replaced. */
  rootListCompares: number;
  /** Mounted views a root's target pick asked whether an `Editable` shows them. */
  rootTargetChecks: number;
  historyHeadRootReads: number;
  historyBranchVisits: number;
  historyMappingNodes: number;
  ownershipIndexVisits: number;
  ownerPathWalks: number;
  shownWritableViewChecks: number;
  historyGateRootComparisons: number;
  recordLoads: number;
  recordsJsonObjects: number;
  /** Record set tables built, each when its set's JSON is first read. */
  recordTables: number;
  recordTexts: number;
  recordWrites: number;
  /** Retypes the authored recorder lowered to a replacement of the node. */
  retypeLowerings: number;
  /** Owner commits a lens projected for its views, once per lens however many views show it. */
  lensCommitProjections: number;
  /** Changes the authored recorder applied to lower a retype to a replacement. */
  retypeLoweringApplies: number;
  /** Unique properties read to judge whether a retype crosses a unique target. */
  uniqueCrossingChecks: number;
  /** Values a root directory recorded a named root as starting or stopping to hold. */
  uniqueDirectoryWrites: number;
  /** Lookups of the node that holds a unique value, as `unique.holder` answers. */
  uniqueHolderQueries: number;
  /** Slots a key structure copied from the set of cells that hold one unique value, to add or drop one of them. */
  uniqueHolderSlotsCopied: number;
  uniqueHolderWrites: number;
  /** Entries, bucket entries included, a comparison of two unique-value map versions read where they differ. */
  uniqueMapEntriesExamined: number;
  /** Unique-value map trie nodes built or copied; a collision bucket's tree nodes are not counted. */
  uniqueMapNodesAllocated: number;
  /** Unique-value map trie nodes and collision buckets a read, a write, a walk or a comparison opened. */
  uniqueMapNodesVisited: number;
  /** Unique-value map trie slots a read, a write, a walk or a comparison looked at, and the bucket entries a key lookup or a walk read. */
  uniqueMapSlotsInspected: number;
  /** Groups of generated values a settlement read. */
  valueGroupReads: number;
  /** Elements read for the generated values they hold or show. */
  valueHolderReads: number;
  subscriberVisits: number;
  selectorVisits: number;
  /** Values a selector result comparison charged against its limit. */
  selectorResultValues: number;
  pathNodeKeyEnumerations: number;
  /** Elements walked while indexing snapshots inside `rebaseV4Changes`. */
  v4RebaseIndexedNodes: number;
  /** Elements walked while indexing a document to map points through structural steps. */
  v4PointMapIndexedNodes: number;
};

/**
 * The counts themselves, which a sequence bumps in place on its hot path.
 *
 * @internal
 */
export const coreWork: CoreWork = {
  adapterMappings: 0,
  admittedChanges: 0,
  allocatedNodes: 0,
  keptRedoFallbacks: 0,
  anchorScopes: 0,
  baselines: 0,
  bookCopies: 0,
  changeValueReads: 0,
  changedKeyRootReads: 0,
  builders: 0,
  canonicalNodes: 0,
  carriedFallbacks: 0,
  carriedLines: 0,
  carriedSections: 0,
  carriedTokens: 0,
  clampWrites: 0,
  collapsedBoundaryVisits: 0,
  composedProjectionSections: 0,
  contentRootOwnerScans: 0,
  contentSpanNodes: 0,
  tokenRangeVisits: 0,
  coverageCandidateChecks: 0,
  coverageQueries: 0,
  coverageRootKeyBuilds: 0,
  domPointLookups: 0,
  copiedSlots: 0,
  encodedTokens: 0,
  fallbacks: 0,
  crossingPieces: 0,
  crossedSteps: 0,
  factPositions: 0,
  factAllocations: 0,
  factedReplays: 0,
  formerPlaceCalls: 0,
  formerPlaceVisits: 0,
  documentValues: 0,
  gridChecks: 0,
  gridLockNodes: 0,
  windowWalks: 0,
  historyBatchClones: 0,
  historyBranchRebuilds: 0,
  heldBlocks: 0,
  generatorDraws: 0,
  contenderVisits: 0,
  decidedReads: 0,
  decisionBlocks: 0,
  groupHolderVisits: 0,
  ownerChecks: 0,
  rootJudgments: 0,
  shownReadMoves: 0,
  shownSettles: 0,
  spareRecordMoves: 0,
  holderRootMoves: 0,
  indexedNodes: 0,
  landingSources: 0,
  mappedBookmarks: 0,
  pluginDispatches: 0,
  placeChecks: 0,
  readChildScans: 0,
  ownedRootsJudged: 0,
  ownerIndexReads: 0,
  ownershipBuilds: 0,
  projectedIndexes: 0,
  projectionChanges: 0,
  projectionRekeys: 0,
  reconciles: 0,
  relocations: 0,
  relocationReads: 0,
  landedNodeBinds: 0,
  rootSnapshots: 0,
  rootVisits: 0,
  spareReads: 0,
  spareIdChecks: 0,
  ruleTokens: 0,
  sectionsWalked: 0,
  replayWalkVisits: 0,
  snapshotIndexes: 0,
  identityClaimsExamined: 0,
  identityPagesExamined: 0,
  pairingContentKeys: 0,
  identityLocationsRepaired: 0,
  identityDirectoryNodesCopied: 0,
  identityMembershipsTouched: 0,
  identityTransitions: 0,
  identityMembersExamined: 0,
  wholeListPasses: 0,
  snapshotRoots: 0,
  pasteEdgeTokens: 0,
  pathComponents: 0,
  renewalVisits: 0,
  walkedSlots: 0,
  wholeReadNodes: 0,
  rootOwnerChecks: 0,
  orderedRoots: 0,
  ownerPlaceAsks: 0,
  ownerOrderBuilds: 0,
  ownerPathsResolved: 0,
  rootPlacementChecks: 0,
  rootListCompares: 0,
  rootTargetChecks: 0,
  historyHeadRootReads: 0,
  historyBranchVisits: 0,
  historyMappingNodes: 0,
  ownershipIndexVisits: 0,
  ownerPathWalks: 0,
  shownWritableViewChecks: 0,
  historyGateRootComparisons: 0,
  recordLoads: 0,
  recordsJsonObjects: 0,
  recordTables: 0,
  recordTexts: 0,
  recordWrites: 0,
  retypeLowerings: 0,
  lensCommitProjections: 0,
  retypeLoweringApplies: 0,
  uniqueCrossingChecks: 0,
  uniqueDirectoryWrites: 0,
  uniqueHolderQueries: 0,
  uniqueHolderSlotsCopied: 0,
  uniqueHolderWrites: 0,
  uniqueMapEntriesExamined: 0,
  uniqueMapNodesAllocated: 0,
  uniqueMapNodesVisited: 0,
  uniqueMapSlotsInspected: 0,
  valueGroupReads: 0,
  valueHolderReads: 0,
  subscriberVisits: 0,
  selectorVisits: 0,
  selectorResultValues: 0,
  pathNodeKeyEnumerations: 0,
  v4RebaseIndexedNodes: 0,
  v4PointMapIndexedNodes: 0,
};

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const CORE_WORK_TO_TELEMETRY_INDEX: Partial<Record<keyof CoreWork, number>> = {
  allocatedNodes: TELEMETRY_WORK_COUNTER_INDEX.allocatedNodes,
  canonicalNodes: TELEMETRY_WORK_COUNTER_INDEX.canonicalNodes,
  copiedSlots: TELEMETRY_WORK_COUNTER_INDEX.copiedSlots,
  documentValues: TELEMETRY_WORK_COUNTER_INDEX.documentValues,
  fallbacks: TELEMETRY_WORK_COUNTER_INDEX.fallbacks,
  lensCommitProjections: TELEMETRY_WORK_COUNTER_INDEX.lensCommitProjections,
  pluginDispatches: TELEMETRY_WORK_COUNTER_INDEX.pluginDispatches,
  readChildScans: TELEMETRY_WORK_COUNTER_INDEX.readChildScans,
  reconciles: TELEMETRY_WORK_COUNTER_INDEX.reconciles,
  recordLoads: TELEMETRY_WORK_COUNTER_INDEX.recordLoads,
  recordWrites: TELEMETRY_WORK_COUNTER_INDEX.recordWrites,
  rootSnapshots: TELEMETRY_WORK_COUNTER_INDEX.rootSnapshots,
  selectorVisits: TELEMETRY_WORK_COUNTER_INDEX.selectorVisits,
  subscriberVisits: TELEMETRY_WORK_COUNTER_INDEX.subscriberVisits,
  walkedSlots: TELEMETRY_WORK_COUNTER_INDEX.walkedSlots,
  wholeListPasses: TELEMETRY_WORK_COUNTER_INDEX.wholeListPasses,
};

const ALLOCATED_NODES_IDX = TELEMETRY_WORK_COUNTER_INDEX.allocatedNodes;
const COPIED_SLOTS_IDX = TELEMETRY_WORK_COUNTER_INDEX.copiedSlots;
const WALKED_SLOTS_IDX = TELEMETRY_WORK_COUNTER_INDEX.walkedSlots;

/** @internal */
export const countAllocatedNodes = (amount = 1) => {
  const sink = getActiveTelemetrySink();

  if (sink !== null) {
    sink.countWorkByIndex(ALLOCATED_NODES_IDX, amount);
  }
  if (IS_PRODUCTION) return;
  coreWork.allocatedNodes += amount;
};

/** @internal */
export const countCopiedSlots = (amount: number) => {
  const sink = getActiveTelemetrySink();

  if (sink !== null) {
    sink.countWorkByIndex(COPIED_SLOTS_IDX, amount);
  }
  if (IS_PRODUCTION) return;
  coreWork.copiedSlots += amount;
};

/** @internal */
export const countWalkedSlots = (amount = 1) => {
  const sink = getActiveTelemetrySink();

  if (sink !== null) {
    sink.countWorkByIndex(WALKED_SLOTS_IDX, amount);
  }
  if (IS_PRODUCTION) return;
  coreWork.walkedSlots += amount;
};

/** @internal */
export const countCoreWork = (kind: keyof CoreWork, amount = 1) => {
  const sink = getActiveTelemetrySink();

  if (sink !== null) {
    const idx = CORE_WORK_TO_TELEMETRY_INDEX[kind];

    if (idx !== undefined) {
      sink.countWorkByIndex(idx, amount);
    }
  }
  if (IS_PRODUCTION) return;
  coreWork[kind] += amount;
};

/** @internal */
export const readCoreWork = (): Readonly<CoreWork> => ({ ...coreWork });

/** @internal */
export const resetCoreWork = () => {
  for (const kind of Object.keys(coreWork) as Array<keyof CoreWork>) {
    coreWork[kind] = 0;
  }
};

/** @internal */
export const withoutCountingWork = <T>(run: () => T): T => {
  const work = readCoreWork();

  pushTelemetrySuppression();
  try {
    return run();
  } finally {
    popTelemetrySuppression();
    Object.assign(coreWork, work);
  }
};
