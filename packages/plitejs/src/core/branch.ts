import type {
  EditorBranch,
  EditorBranchCheckpoint,
  EditorBranchConflictChoice,
  EditorBranchConflictStrategy,
  EditorBranchControls,
  EditorBranchDiff,
  EditorBranchMergeOptions,
  EditorBranchMergeResult,
  EditorBranchOptions,
  EditorBranchProposalOptions,
  EditorBranchRebaseOptions,
  EditorBranchRebaseResult,
} from '../interfaces/branch';
import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorLifecycleErrorSink,
  PersistedSelection,
  PluginInput,
  Selection,
  Value,
  ValueOf,
} from '../interfaces/editor';
import { EditorLensError } from '../interfaces/lens';
import { getDefined } from '../internal/get-defined';
import {
  configureAuthoredView,
  getAuthoredSyncCapability,
  hasAuthoredRuntime,
  isAuthoredPreview,
  proposeInAuthoredUpdate,
  readAuthoredView,
  resolveAuthoredAuthor,
  withAuthoredPreLiftedProposal,
} from './authored-runtime';
import {
  getCustomBranchFactory,
  markBranchObject,
  resolveLiveBranchPlugins,
} from './branch-host';
import { computeThreeWayBranchMerge } from './branch-merge';
import {
  bindV4DocumentChange,
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
} from './change/document-change';
import { cloneJson, isRecord, jsonEqual } from './change/json';
import type { JsonEditorValue } from './change/tokens';
import { applyV4RecordSteps, applyV4Steps } from './change/v4/apply';
import { extractV4Between } from './change/v4/extract';
import { gridSchemaSpecOf } from './change/v4/grid';
import {
  collectAllValueElementIds,
  remintIntroducedV4Steps,
} from './change/v4/ids';
import { invertV4Steps } from './change/v4/invert';
import { rebaseV4Changes } from './change/v4/rebase';
import {
  readRecordFieldWriteId,
  readRecordWriteId,
} from './change/v4/record-steps';
import {
  subtractV4SetValues,
  type V4RecordPropDelta,
  type V4RecordStep,
  type V4Step,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
} from './change/v4/types';
import {
  createBranchEditor,
  ensureCoreEditorHydrated,
} from './create-core-editor';
import {
  areProjectedDocsEqual,
  diffProjectedDocuments,
} from './document-equality';
import { getEditorDocumentValue } from './document-revisions';
import { getDocumentViewDocument, isDocumentView } from './document-view-read';
import { getEditorLifetime } from './editor-lifetime';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import { getViewLensSession, isEditorLensView } from './lens-host';
import { getEditorLifecycleErrorSink } from './lifecycle-error';
import { subscribeCommit } from './listener-state';
import {
  type BranchCommitNode,
  type BranchPublishCapture,
  branchInternalSync,
  type EditorOwnerStore,
  getEditorSessionRecords,
  getOwnerStore,
  getRegisteredRawViewAuthor,
  peekOwnerStore,
  pruneBranchRefs,
  setBranchAuthor,
  hasOpenDraft,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { withRecordConstraintReplayExempt } from './record-constraints';
import { withOmittedRequiredRecordFields } from './record-schema';
import {
  getRecordIds,
  getRecordSetVersion,
  getValueRecords,
  hasValueRecords,
  preserveValueRecords,
  readRecord,
  recordOpsBetween,
  transformRecordOps,
  withValueRecords,
} from './record-store';
import { EditorReadOnlyError, EditorRefusalError } from './refusal';
import { schemaSetValuedResolver } from './schema-compiler';
import { isBoundToSharedRoom, readSyncActorElementMint } from './shared-room';
import { getLiveSelection } from './state-live-queries';
import { HISTORY_FOREIGN_WRITER_TAG } from './update-policy';
import type { SpeculativeUpdate } from './update-policy';
import { isProposeOnlyEditor } from './view-presentation';

type LocalBranchCommitNode = Readonly<{
  change: DocumentChange;
  prev: LocalBranchCommitNode | null;
}>;

type CheckpointRecord = Readonly<{
  baseEpoch: number;
  branch: object;
  document: EditorDocumentValue;
  localHead: LocalBranchCommitNode | null;
  mergeSeq: number;
  reentrantSnapshot: readonly DocumentChange[];
  selection: Selection;
}>;

const BRANCH_CHECKPOINTS = new WeakMap<object, CheckpointRecord>();
let branchIdCounter = 0;

const flattenBranchPlugins = (
  inputs: readonly PluginInput[]
): PluginInput[] => {
  const flat: PluginInput[] = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item !== undefined && item !== null) {
      flat.push(item as PluginInput);
    }
  };

  for (const input of inputs) visit(input);

  return flat;
};

const createDefaultBranchEditor = (
  input: Readonly<{
    id?: string;
    initialSelection?: PersistedSelection;
    initialValue: EditorDocumentValue;
    lifecycleErrorSink?: EditorLifecycleErrorSink;
    maxLength?: number;
    plugins?: readonly PluginInput[];
    trustedSharedSource?: Editor;
  }>
): Editor => {
  const flatPlugins =
    input.plugins && input.plugins.length > 0
      ? flattenBranchPlugins(input.plugins)
      : [];

  return createBranchEditor<Value, readonly PluginInput[]>(
    {
      id: input.id,
      ...(input.initialSelection !== undefined
        ? { initialSelection: input.initialSelection }
        : {}),
      ...(input.trustedSharedSource
        ? {}
        : { initialValue: input.initialValue }),
      ...(input.lifecycleErrorSink !== undefined
        ? { lifecycleErrorSink: input.lifecycleErrorSink }
        : {}),
      ...(input.maxLength !== undefined ? { maxLength: input.maxLength } : {}),
      ...(flatPlugins.length > 0 ? { plugins: flatPlugins } : {}),
    },
    input.trustedSharedSource
  );
};

const registerParentBranchRef = (
  parentStore: EditorOwnerStore,
  branchObj: object
): Readonly<{ ref: WeakRef<object>; startNode: BranchCommitNode }> => {
  let refs = parentStore.branchRefs;

  if (!refs) {
    refs = new Set();
    parentStore.branchRefs = refs;
  }

  const ref = new WeakRef(branchObj);

  refs.add(ref);
  setEditorTxInterestBit(parentStore.owner, TX_INTEREST.BRANCHES, true);

  if (!parentStore.branchTail) {
    parentStore.branchTail = {
      change: DocumentChange.empty,
      next: null,
      replaced: false,
      schemaChanged: false,
      version: parentStore.snapshotVersion,
    };
  }

  return { ref, startNode: parentStore.branchTail };
};

const unregisterParentBranchRef = (
  parentStore: EditorOwnerStore | undefined,
  ref: WeakRef<object> | null
): void => {
  if (!parentStore || !ref) return;
  parentStore.branchRefs?.delete(ref);
  pruneBranchRefs(parentStore);
};

const ALLOWED_BRANCH_OPTIONS = new Set(['at', 'id', 'selection']);
const ALLOWED_REBASE_OPTIONS = new Set(['dryRun', 'resolutions', 'strategy']);
const ALLOWED_MERGE_OPTIONS = new Set([
  'dryRun',
  'proposal',
  'resolutions',
  'strategy',
  'target',
]);

const ALLOWED_PROPOSAL_OPTIONS = new Set(['changeId', 'data']);

const readProposalOptions = (
  value: unknown
): EditorBranchProposalOptions | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    throw new TypeError('branch.merge() proposal must be a plain object.');
  }
  assertClosedOptions(
    value,
    ALLOWED_PROPOSAL_OPTIONS,
    'branch.merge().proposal'
  );
  const { changeId, data } = value;

  if (
    changeId !== undefined &&
    (typeof changeId !== 'string' || changeId.length === 0)
  ) {
    throw new TypeError(
      'branch.merge() proposal.changeId must be a non-empty string.'
    );
  }

  if (data !== undefined && !isRecord(data)) {
    throw new TypeError(
      'branch.merge() proposal.data must be a plain JSON object.'
    );
  }

  return Object.freeze({
    ...(changeId !== undefined ? { changeId } : {}),
    ...(data !== undefined
      ? { data: data as EditorBranchProposalOptions['data'] }
      : {}),
  });
};

const extractMintedAuthoredChangeId = (
  change: DocumentChange | undefined
): string | undefined => {
  if (!change) return undefined;
  const records = getInternalDocumentChangeRecords(change);

  for (const setName of ['authored-meta', 'authored-events'] as const) {
    const ops = records.get(setName);

    if (!ops || ops.size === 0) continue;
    for (const [id, value] of ops) {
      if (typeof value !== 'string') continue;
      try {
        const parsed = JSON.parse(value) as Readonly<{ change?: unknown }>;

        if (typeof parsed.change === 'string' && parsed.change.length > 0) {
          return parsed.change;
        }
      } catch {
        // Fall through to raw id if non-JSON.
      }
      if (setName === 'authored-meta' && id.length > 0) return id;
    }
  }

  return undefined;
};

const assertClosedOptions = (
  options: unknown,
  allowed: ReadonlySet<string>,
  label: string
): void => {
  if (options === undefined) return;
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError(`${label} options must be a plain object.`);
  }
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      throw new TypeError(`Unknown ${label} option "${key}".`);
    }
  }
};

const readStrategy = (strategy: unknown): EditorBranchConflictStrategy => {
  if (strategy === undefined) return 'abort';
  if (strategy === 'abort' || strategy === 'branch' || strategy === 'parent') {
    return strategy;
  }

  throw new TypeError(
    `Invalid branch conflict strategy "${typeof strategy === 'string' ? strategy : JSON.stringify(strategy)}". Expected "abort", "branch", or "parent".`
  );
};

const readResolutions = (
  resolutions: unknown
): Readonly<Record<string, EditorBranchConflictChoice>> | undefined => {
  if (resolutions === undefined) return undefined;
  if (
    typeof resolutions !== 'object' ||
    resolutions === null ||
    Array.isArray(resolutions)
  ) {
    throw new TypeError('Branch conflict resolutions must be a plain object.');
  }

  const out: Record<string, EditorBranchConflictChoice> = {};

  for (const [id, choice] of Object.entries(resolutions)) {
    if (choice !== 'branch' && choice !== 'parent') {
      throw new TypeError(
        `Invalid branch resolution choice "${String(choice)}" for conflict "${id}".`
      );
    }
    out[id] = choice;
  }

  return out;
};

const collectLocalChanges = (
  head: LocalBranchCommitNode | null
): DocumentChange[] => {
  const reversed: DocumentChange[] = [];
  let cursor = head;

  while (cursor !== null) {
    reversed.push(cursor.change);
    cursor = cursor.prev;
  }

  reversed.reverse();

  return reversed;
};

const composeLocalChanges = (
  changes: readonly DocumentChange[],
  base: EditorDocumentValue
): DocumentChange => {
  if (changes.length === 0) return DocumentChange.empty;
  if (changes.length === 1) return getDefined(changes[0]);

  let composed = getDefined(changes[0]);

  for (let i = 1; i < changes.length; i += 1) {
    composed = composed.compose(getDefined(changes[i]), base);
  }

  return composed;
};

const readParentLineageSince = (
  startNode: BranchCommitNode | null
): Readonly<{
  changes: DocumentChange[];
  replaced: boolean;
  schemaChanged: boolean;
  tail: BranchCommitNode | null;
}> => {
  if (!startNode) {
    return { changes: [], replaced: false, schemaChanged: false, tail: null };
  }

  const changes: DocumentChange[] = [];
  let replaced = false;
  let schemaChanged = false;
  let cursor: BranchCommitNode | null = startNode;

  while (cursor.next !== null) {
    cursor = cursor.next;
    if (cursor.schemaChanged) schemaChanged = true;
    if (cursor.replaced) replaced = true;
    if (!cursor.change.empty) changes.push(cursor.change);
  }

  return { changes, replaced, schemaChanged, tail: cursor };
};

const remintChangeForTarget = (
  target: Editor,
  parentOwner: Editor,
  targetHead: EditorDocumentValue,
  change: DocumentChange,
  viewAuthor: string | undefined,
  dryRun = false,
  canonicalOccupiedDoc?: EditorDocumentValue
): DocumentChange => {
  if (change.empty) return change;

  const isSyncBound = isBoundToSharedRoom(parentOwner);
  const compiled = getCompiledEditorSchema(parentOwner);
  const isSetValued = schemaSetValuedResolver(compiled);
  const steps =
    getV4Steps(change) ??
    extractV4Between(targetHead, change.apply(targetHead), { isSetValued });

  if (steps.length === 0) return change;

  const occupiedIds = collectAllValueElementIds(
    canonicalOccupiedDoc ?? targetHead
  );
  const effectiveAuthor = resolveAuthoredAuthor(target) ?? viewAuthor;
  const actorMint =
    effectiveAuthor !== undefined
      ? readSyncActorElementMint(parentOwner, effectiveAuthor)
      : null;
  let dryCounter = 0;
  const nextId = dryRun
    ? () => {
        dryCounter += 1;

        return `${actorMint?.scope ?? compiled.elementIdMint.scope}.dry.${dryCounter}`;
      }
    : actorMint
      ? () => actorMint.next()
      : () => compiled.elementIdMint.next();

  const { idMap, steps: remintedSteps } = remintIntroducedV4Steps(
    steps,
    occupiedIds,
    nextId,
    { before: targetHead, forceAll: isSyncBound }
  );

  if (idMap.size === 0) return change;

  const immutableOps = getInternalDocumentChangeRecords(change);
  const recordSteps = getV4RecordSteps(change);
  const allSteps = [...remintedSteps];

  for (const rs of recordSteps) {
    if (!allSteps.includes(rs)) allSteps.push(rs);
  }

  return bindV4DocumentChange(
    createV4DocumentChange(allSteps, {
      authoritative: hasAuthoritativeV4Source(change),
      ...(immutableOps.size > 0 ? { records: immutableOps } : {}),
    }),
    targetHead
  );
};

type CreateBranchContext = Readonly<{
  /** Optional frozen document snapshot when invoked on a `document` view. */
  documentViewSnapshot?: EditorDocumentValue;
  /** Optional view author inherited from the source view. */
  viewAuthor?: string;
}>;

const withExplicitRecords = <V extends Value>(
  doc: EditorDocumentValue<V>
): EditorDocumentValue<V> =>
  hasValueRecords(doc)
    ? doc
    : withValueRecords({ ...doc, records: {} }, getValueRecords(doc));

/**
 * Create an isolated copy-on-write document branch from `sourceEditor` (or a view).
 *
 * @internal
 */
export type InternalBranchMergeUpdatePolicy = Readonly<{
  author?: string;
  deferredFinalizers?: Array<() => void>;
  historySkip?: boolean;
  origin?: string;
}>;

const PENDING_BRANCH_MERGE_POLICY = new WeakMap<
  Editor,
  InternalBranchMergeUpdatePolicy
>();

/** @internal */
export const runWithInternalBranchMergePolicy = <T>(
  parentOwner: Editor,
  policy: InternalBranchMergeUpdatePolicy,
  fn: () => T
): T => {
  const previous = PENDING_BRANCH_MERGE_POLICY.get(parentOwner);

  PENDING_BRANCH_MERGE_POLICY.set(parentOwner, policy);
  try {
    return fn();
  } finally {
    if (previous) {
      PENDING_BRANCH_MERGE_POLICY.set(parentOwner, previous);
    } else {
      PENDING_BRANCH_MERGE_POLICY.delete(parentOwner);
    }
  }
};

/** Create an isolated, writable copy-on-write branch of an editor or view. */
export const createBranch = <TEditor extends EditorRuntimeCarrier>(
  sourceEditor: TEditor,
  options?: EditorBranchOptions<ValueOf<TEditor>> | EditorBranchOptions
): EditorBranch<TEditor> => createDocumentBranch(sourceEditor, options);

const createDocumentBranch = <TEditor extends EditorRuntimeCarrier>(
  sourceEditor: TEditor,
  options?: EditorBranchOptions<ValueOf<TEditor>> | EditorBranchOptions,
  context: CreateBranchContext = {}
): EditorBranch<TEditor> => {
  assertClosedOptions(options, ALLOWED_BRANCH_OPTIONS, 'createBranch()');

  const sourceAsEditor: Editor = sourceEditor as unknown as Editor;
  const parentOwner = getEditorRuntimeOwner(sourceAsEditor);

  ensureCoreEditorHydrated(parentOwner);

  if (getEditorLifetime(parentOwner) === 'destroyed') {
    throw new Error('Cannot create a document branch from a destroyed editor.');
  }
  if (hasOpenDraft(parentOwner)) {
    throw new Error(
      'Cannot create a document branch during an active editor update.'
    );
  }

  const parentStore = getOwnerStore(parentOwner);
  const documentViewSnapshot =
    context.documentViewSnapshot ??
    (getDocumentViewDocument(sourceAsEditor) as
      | EditorDocumentValue
      | undefined);
  const viewAuthor =
    context.viewAuthor ?? getRegisteredRawViewAuthor(sourceAsEditor);
  const isFromDocumentView =
    documentViewSnapshot !== undefined || isDocumentView(sourceAsEditor);
  const sourceLensSession = getViewLensSession(sourceAsEditor);
  const confinementRequired = isProposeOnlyEditor(sourceAsEditor);

  let initialDocument: EditorDocumentValue;
  let detached = isFromDocumentView;
  let trustedSharedSource: Editor | undefined;

  if (options?.at !== undefined) {
    const cpRecord = BRANCH_CHECKPOINTS.get(options.at);

    initialDocument = cpRecord
      ? cpRecord.document
      : (options.at as EditorDocumentValue);
    sourceAsEditor.read.schema.assertDocument(initialDocument);
    detached = true;
  } else if (documentViewSnapshot !== undefined) {
    initialDocument = documentViewSnapshot;
    detached = true;
  } else if (sourceLensSession) {
    initialDocument = sourceLensSession.projectCurrent('stored').document;
    detached = false;
  } else {
    initialDocument = getEditorDocumentValue(parentOwner);
    trustedSharedSource = parentOwner;
  }

  const branchId =
    options?.id ?? `${parentOwner.id}:branch:${(branchIdCounter += 1)}`;
  const customFactory = getCustomBranchFactory(parentOwner);

  const inheritedOmitted = parentStore.omittedRequiredRecordFields;
  const isFieldOmittedByLens = (setName: string, fieldKey: string): boolean => {
    if (inheritedOmitted?.(setName, fieldKey)) return true;
    if (!sourceLensSession) return false;
    const compiledSchema = getCompiledEditorSchema(parentOwner);
    const policy = sourceLensSession.resolveRecordSetPolicy(
      setName,
      compiledSchema
    );

    if (policy.mode === 'deny') return true;

    return !sourceLensSession.isFieldVisibleInPolicy(
      setName,
      fieldKey,
      policy,
      compiledSchema
    );
  };
  const hasOmittedFields = Boolean(sourceLensSession || inheritedOmitted);

  const buildBranch = () => {
    if (customFactory) {
      return customFactory({
        id: branchId,
        initialSelection: options?.selection,
        initialValue: initialDocument,
        sourceOwner: parentOwner,
        trustedSharedSource,
      });
    }
    return createDefaultBranchEditor({
      id: branchId,
      initialSelection: options?.selection,
      initialValue: initialDocument,
      lifecycleErrorSink: getEditorLifecycleErrorSink(parentOwner),
      maxLength: parentStore.maxLength,
      plugins: resolveLiveBranchPlugins(
        parentOwner,
        parentStore.branchPluginInputs
      ),
      trustedSharedSource,
    });
  };

  const branchEditor: Editor = hasOmittedFields
    ? withOmittedRequiredRecordFields(isFieldOmittedByLens, buildBranch)
    : buildBranch();

  const branchAuthor =
    viewAuthor ?? resolveAuthoredAuthor(sourceAsEditor) ?? undefined;

  if (hasAuthoredRuntime(branchEditor)) {
    setBranchAuthor(branchEditor, branchAuthor ?? branchEditor.id);
    configureAuthoredView(branchEditor, { intent: 'edit' });
  } else if (branchAuthor !== undefined) {
    setBranchAuthor(branchEditor, branchAuthor);
  }

  const branchStore = getOwnerStore(branchEditor);

  if (hasOmittedFields) {
    branchStore.omittedRequiredRecordFields = isFieldOmittedByLens;
    setEditorTxInterestBit(
      branchStore.owner,
      TX_INTEREST.OMITTED_REQUIRED_RECORDS,
      true
    );
  }
  let base: EditorDocumentValue = trustedSharedSource
    ? initialDocument
    : getEditorDocumentValue(branchEditor);
  let baseEpoch = 0;
  let localHead: LocalBranchCommitNode | null = null;
  let pendingBaseChange: DocumentChange | null = null;
  let expectedSyncCommit: EditorCommit | null = null;
  let capturingReentrantBranchWrites = false;
  let mergeInProgress = false;
  let activeMergeSeq = 0;
  let reentrantDuringMerge: DocumentChange[] = [];
  let destroyed = false;

  const withLocalMeta = (
    doc: EditorDocumentValue,
    metaSource: EditorDocumentValue
  ): EditorDocumentValue => {
    if (metaSource.meta !== undefined) {
      return preserveValueRecords(
        doc,
        withValueRecords(
          { ...doc, meta: metaSource.meta },
          getValueRecords(doc)
        )
      );
    }
    if (doc.meta === undefined) return doc;

    const { meta: _ignored, records, ...rest } = doc;

    return preserveValueRecords(
      doc,
      withValueRecords(
        records === undefined ? rest : { ...rest, records },
        getValueRecords(doc)
      )
    );
  };

  const parentReg = !detached
    ? registerParentBranchRef(parentStore, branchEditor)
    : null;
  let baseCommitNode: BranchCommitNode | null = parentReg?.startNode ?? null;
  let parentRef: WeakRef<object> | null = parentReg?.ref ?? null;

  const stopBranchSub = subscribeCommit(branchEditor, (commit) => {
    if (expectedSyncCommit !== null && commit === expectedSyncCommit) {
      expectedSyncCommit = null;

      return;
    }
    if (commit.changes.empty) return;
    if (capturingReentrantBranchWrites) {
      reentrantDuringMerge.push(commit.changes);

      return;
    }
    localHead = Object.freeze({
      change: commit.changes,
      prev: localHead,
    });
  });

  const assertBranchAlive = () => {
    if (destroyed || getEditorLifetime(branchEditor) === 'destroyed') {
      throw new Error('Cannot operate on a destroyed document branch.');
    }
  };

  const syncBranchDocument = (
    currentDoc: EditorDocumentValue,
    targetDoc: EditorDocumentValue,
    selection?: Selection,
    preserveLocalMeta = false,
    onSyncPublished?: (syncedDoc: EditorDocumentValue) => void
  ): EditorDocumentValue => {
    const nextDoc: EditorDocumentValue = preserveLocalMeta
      ? withLocalMeta(withExplicitRecords(targetDoc), currentDoc)
      : withExplicitRecords(targetDoc);
    const needsReplace = !jsonEqual(currentDoc, nextDoc);
    const currentRecords = getValueRecords(currentDoc);
    const targetRecords = getValueRecords(targetDoc);
    const droppedRecords: Array<readonly [string, string]> = [];

    for (const set of Object.keys(currentRecords)) {
      if (set === V4_RECORD_META_SET || set === V4_REGISTER_SET) continue;

      const targetVersion = getRecordSetVersion(targetRecords, set);

      for (const id of getRecordIds(currentRecords, set)) {
        if (readRecord(targetVersion, id) === undefined) {
          droppedRecords.push([set, id]);
        }
      }
    }

    if (
      !needsReplace &&
      droppedRecords.length === 0 &&
      selection === undefined
    ) {
      onSyncPublished?.(nextDoc);

      return nextDoc;
    }

    const previousBranchCapture = branchStore.branchPublishCapture;
    let capturedSync = false;

    setEditorTxInterestBit(branchStore.owner, TX_INTEREST.BRANCHES, true);
    branchStore.branchPublishCapture = (capture) => {
      if (!capturedSync) {
        capturedSync = true;
        expectedSyncCommit = capture.commit;
        onSyncPublished?.(capture.document);
      }
      previousBranchCapture?.(capture);
    };

    try {
      getEditorRuntime(branchEditor).update(
        (tx) => {
          tx.annotations.set(branchInternalSync, true);
          if (needsReplace) {
            tx.value.replace(nextDoc);
          }
          for (const [set, id] of droppedRecords) {
            tx.records.drop(set, id);
          }
          if (selection !== undefined) {
            tx.selection.set(selection);
          }
        },
        { skipCorrections: true, tags: ['history-isolate'] }
      );
    } finally {
      branchStore.branchPublishCapture = previousBranchCapture;
      if (!previousBranchCapture && !(branchStore.branchRefs?.size ?? 0)) {
        setEditorTxInterestBit(branchStore.owner, TX_INTEREST.BRANCHES, false);
      }
      if (!capturedSync) expectedSyncCommit = null;
    }

    if (!capturedSync) {
      throw new Error(
        'Document branch internal sync was refused before publication.'
      );
    }

    return nextDoc;
  };

  const originalDestroy = branchEditor.destroy;

  const controls: EditorBranchControls = {
    checkpoint: () => {
      assertBranchAlive();
      const doc = getEditorDocumentValue(branchEditor);
      const selection = getLiveSelection(branchEditor);
      const handle = Object.freeze({
        document: doc,
        selection,
      }) as EditorBranchCheckpoint;

      BRANCH_CHECKPOINTS.set(handle, {
        baseEpoch,
        branch: branchEditor,
        document: doc,
        localHead,
        mergeSeq: mergeInProgress ? activeMergeSeq : 0,
        reentrantSnapshot: mergeInProgress ? [...reentrantDuringMerge] : [],
        selection,
      });

      return handle;
    },

    diff: (): EditorBranchDiff => {
      assertBranchAlive();
      const head = getEditorDocumentValue(branchEditor);
      const localChanges = collectLocalChanges(localHead);
      const composed = composeLocalChanges(localChanges, base);

      const changedRoots = new Set<string>();

      for (const [root] of getInternalDocumentChangeEntries(composed)) {
        changedRoots.add(root);
      }
      for (const root of composed.createRoots) changedRoots.add(root);
      for (const root of composed.deleteRoots) changedRoots.add(root);

      const changedRecordSets = new Set<string>();

      for (const [set] of getInternalDocumentChangeRecords(composed)) {
        if (set !== V4_RECORD_META_SET) changedRecordSets.add(set);
      }
      for (const step of getV4RecordSteps(composed)) {
        if (step.recordSet !== V4_RECORD_META_SET) {
          changedRecordSets.add(step.recordSet);
        }
      }

      let parentChanged = false;

      if (getEditorLifetime(parentOwner) !== 'destroyed') {
        if (sourceLensSession) {
          const currentProjectedParent =
            sourceLensSession.projectCurrent('stored').document;

          parentChanged = !areProjectedDocsEqual(
            withLocalMeta(base, currentProjectedParent),
            currentProjectedParent
          );
        } else if (detached) {
          const currentParentDoc = getEditorDocumentValue(parentOwner);

          parentChanged = !areProjectedDocsEqual(
            withLocalMeta(base, currentParentDoc),
            currentParentDoc
          );
        } else {
          const lineage = readParentLineageSince(baseCommitNode);

          parentChanged =
            pendingBaseChange !== null ||
            lineage.changes.length > 0 ||
            lineage.replaced ||
            lineage.schemaChanged;
        }
      }

      const alignedBase = withLocalMeta(base, head);

      return Object.freeze({
        base: alignedBase,
        change: composed,
        changedRecordSets: Object.freeze([...changedRecordSets].sort()),
        changedRoots: Object.freeze([...changedRoots].sort()),
        empty: composed.empty,
        head,
        parentChanged,
      });
    },

    restore: (checkpoint: EditorBranchCheckpoint) => {
      assertBranchAlive();
      if (hasOpenDraft(branchEditor)) {
        throw new Error(
          'Cannot restore a document branch checkpoint during an active update.'
        );
      }

      const record =
        typeof checkpoint === 'object' && checkpoint !== null
          ? BRANCH_CHECKPOINTS.get(checkpoint)
          : undefined;

      if (!record || record.branch !== branchEditor) {
        throw new Error(
          'Invalid checkpoint: checkpoint does not belong to this document branch.'
        );
      }
      if (record.baseEpoch !== baseEpoch) {
        throw new Error(
          'Stale checkpoint: branch base changed after rebase or merge.'
        );
      }
      if (mergeInProgress && record.mergeSeq !== activeMergeSeq) {
        throw new Error(
          'Cannot restore a pre-merge checkpoint while a branch merge is in progress.'
        );
      }

      const currentDoc = getEditorDocumentValue(branchEditor);
      const { localHead: restoredHead } = record;

      syncBranchDocument(
        currentDoc,
        record.document,
        record.selection,
        false,
        () => {
          localHead = restoredHead;
          if (mergeInProgress && record.mergeSeq === activeMergeSeq) {
            reentrantDuringMerge = [...record.reentrantSnapshot];
          }
        }
      );
    },

    rebase: (
      rebaseOptions?: EditorBranchRebaseOptions
    ): EditorBranchRebaseResult => {
      assertBranchAlive();
      assertClosedOptions(
        rebaseOptions,
        ALLOWED_REBASE_OPTIONS,
        'branch.rebase()'
      );

      const strategy = readStrategy(rebaseOptions?.strategy);
      const resolutions = readResolutions(rebaseOptions?.resolutions);
      const dryRun = rebaseOptions?.dryRun === true;

      if (getEditorLifetime(parentOwner) === 'destroyed') {
        return Object.freeze({
          message: 'Cannot rebase because the parent editor was destroyed.',
          reason: 'destroyed',
          status: 'blocked',
        });
      }
      if (
        mergeInProgress ||
        hasOpenDraft(branchEditor) ||
        hasOpenDraft(parentOwner)
      ) {
        return Object.freeze({
          message: 'Cannot rebase during an active editor update.',
          reason: 'active-update',
          status: 'blocked',
        });
      }

      if (
        !jsonEqual(
          branchEditor.read.schema.identity(),
          parentOwner.read.schema.identity()
        )
      ) {
        return Object.freeze({
          message: 'Cannot rebase because branch and parent schemas differ.',
          reason: 'schema-mismatch',
          status: 'blocked',
        });
      }

      const parentHead = sourceLensSession
        ? sourceLensSession.projectCurrent('stored').document
        : getEditorDocumentValue(parentOwner);
      const branchHead = getEditorDocumentValue(branchEditor);
      const localChanges = collectLocalChanges(localHead);

      if (detached) {
        if (!jsonEqual(withLocalMeta(base, parentHead), parentHead)) {
          return Object.freeze({
            message:
              'Cannot rebase a detached branch onto a diverged parent document.',
            reason: 'lineage-broken',
            status: 'blocked',
          });
        }
        const composed = composeLocalChanges(localChanges, base);

        return Object.freeze({
          base: parentHead,
          change: composed,
          document: branchHead,
          status: 'unchanged',
        });
      }

      const lineage = readParentLineageSince(baseCommitNode);

      if (lineage.schemaChanged) {
        return Object.freeze({
          message:
            'Cannot rebase because the parent editor reconfigured its schema since this branch forked.',
          reason: 'schema-mismatch',
          status: 'blocked',
        });
      }
      if (lineage.replaced) {
        return Object.freeze({
          message:
            'Cannot rebase because the parent document was replaced since this branch forked.',
          reason: 'lineage-broken',
          status: 'blocked',
        });
      }

      const lineageChanges = pendingBaseChange
        ? [pendingBaseChange, ...lineage.changes]
        : lineage.changes;
      const effectiveParentChanges: readonly DocumentChange[] =
        sourceLensSession
          ? areProjectedDocsEqual(withLocalMeta(base, parentHead), parentHead)
            ? []
            : [
                diffProjectedDocuments(
                  withLocalMeta(base, parentHead),
                  parentHead,
                  getCompiledEditorSchema(parentOwner)
                ),
              ]
          : lineageChanges;

      if (effectiveParentChanges.length === 0) {
        const composed = composeLocalChanges(localChanges, base);

        return Object.freeze({
          base: parentHead,
          change: composed,
          document: branchHead,
          status: 'unchanged',
        });
      }

      if (localChanges.length === 0) {
        const alignedParent = withLocalMeta(parentHead, branchHead);

        if (!dryRun) {
          withOmittedRequiredRecordFields(isFieldOmittedByLens, () => {
            syncBranchDocument(branchHead, parentHead, undefined, true, () => {
              base = alignedParent;
              baseCommitNode = lineage.tail;
              baseEpoch += 1;
              localHead = null;
              pendingBaseChange = null;
            });
          });
        }

        return Object.freeze({
          base: alignedParent,
          change: DocumentChange.empty,
          document: alignedParent,
          status: 'rebased',
        });
      }

      const compiled = getCompiledEditorSchema(branchEditor);
      const mergeOut = withOmittedRequiredRecordFields(
        isFieldOmittedByLens,
        () =>
          computeThreeWayBranchMerge({
            base,
            branchChanges: localChanges,
            branchHead,
            gridSpec: gridSchemaSpecOf(compiled),
            isSetValued: schemaSetValuedResolver(compiled),
            parentChanges: effectiveParentChanges,
            parentHead,
            resolutions,
            schema: compiled,
            strategy,
            validateDocument: (doc) => {
              branchEditor.read.schema.assertDocument(doc);
            },
          })
      );

      if (mergeOut.kind === 'conflict') {
        return Object.freeze({
          base,
          branch: branchHead,
          conflicts: mergeOut.conflicts,
          parent: parentHead,
          status: 'conflict',
        });
      }

      const rebasedChange =
        mergeOut.kind === 'merged' ? mergeOut.change : DocumentChange.empty;
      const rebasedDoc =
        mergeOut.kind === 'merged' ? mergeOut.document : parentHead;
      const alignedParent = withLocalMeta(parentHead, branchHead);
      const alignedRebased = withLocalMeta(rebasedDoc, branchHead);

      if (!dryRun) {
        syncBranchDocument(branchHead, rebasedDoc, undefined, true, () => {
          base = alignedParent;
          baseCommitNode = lineage.tail;
          baseEpoch += 1;
          localHead = rebasedChange.empty
            ? null
            : Object.freeze({ change: rebasedChange, prev: null });
          pendingBaseChange = null;
        });
      }

      return Object.freeze({
        base: alignedParent,
        change: rebasedChange,
        document: alignedRebased,
        status: 'rebased',
      });
    },

    merge: (
      mergeOptions?: EditorBranchMergeOptions
    ): EditorBranchMergeResult => {
      assertBranchAlive();
      assertClosedOptions(
        mergeOptions,
        ALLOWED_MERGE_OPTIONS,
        'branch.merge()'
      );

      const strategy = readStrategy(mergeOptions?.strategy);
      const resolutions = readResolutions(mergeOptions?.resolutions);
      const proposal = readProposalOptions(mergeOptions?.proposal);
      const dryRun = mergeOptions?.dryRun === true;
      const rawTarget: Editor = (mergeOptions?.target ??
        sourceAsEditor) as Editor;

      if (!hasEditorRuntime(rawTarget)) {
        return Object.freeze({
          message: 'Merge target is not a valid editor or editor view.',
          reason: 'invalid-target',
          status: 'blocked',
        });
      }

      const targetOwner = getEditorRuntimeOwner(rawTarget);

      if (targetOwner !== parentOwner) {
        return Object.freeze({
          message:
            'Merge target must be the branch parent editor or a view of the same parent editor.',
          reason: 'invalid-target',
          status: 'blocked',
        });
      }

      if (getEditorLifetime(parentOwner) === 'destroyed') {
        return Object.freeze({
          message: 'Cannot merge because the parent editor was destroyed.',
          reason: 'destroyed',
          status: 'blocked',
        });
      }

      if (confinementRequired && !isProposeOnlyEditor(rawTarget)) {
        return Object.freeze({
          message:
            'A branch created from a propose-only view can merge only into a propose-only view.',
          reason: 'write-policy',
          status: 'blocked',
        });
      }

      if (
        mergeInProgress ||
        hasOpenDraft(branchEditor) ||
        hasOpenDraft(parentOwner)
      ) {
        return Object.freeze({
          message: 'Cannot merge during an active editor update.',
          reason: 'active-update',
          status: 'blocked',
        });
      }

      if (isFromDocumentView) {
        return Object.freeze({
          message:
            'A branch created from a read-only document view cannot merge into the live editor.',
          reason: 'read-only',
          status: 'blocked',
        });
      }

      if (sourceLensSession && rawTarget !== sourceAsEditor) {
        const targetLensSession = getViewLensSession(rawTarget);

        if (
          !targetLensSession ||
          targetLensSession.lens !== sourceLensSession.lens
        ) {
          return Object.freeze({
            message:
              'Cannot merge a branch created from a lens view into a different target outside that lens.',
            reason: 'write-policy',
            status: 'blocked',
          });
        }
      }

      if (isDocumentView(rawTarget) || rawTarget.read.view.isReadOnly()) {
        return Object.freeze({
          message: 'Cannot merge into a read-only editor or document view.',
          reason: 'read-only',
          status: 'blocked',
        });
      }
      if (isAuthoredPreview(rawTarget)) {
        return Object.freeze({
          message: 'Cannot merge into an authored preview view.',
          reason: 'write-policy',
          status: 'blocked',
        });
      }

      if (
        !jsonEqual(
          branchEditor.read.schema.identity(),
          rawTarget.read.schema.identity()
        )
      ) {
        return Object.freeze({
          message: 'Cannot merge because branch and target schemas differ.',
          reason: 'schema-mismatch',
          status: 'blocked',
        });
      }

      const targetHead = sourceLensSession
        ? sourceLensSession.projectCurrent('stored').document
        : getEditorDocumentValue(parentOwner);
      const branchHead = getEditorDocumentValue(branchEditor);
      const localChanges = collectLocalChanges(localHead);

      if (localChanges.length === 0) {
        return Object.freeze({
          document: targetHead,
          status: 'unchanged',
        });
      }

      let parentChanges: readonly DocumentChange[] = [];
      let lineageTail: BranchCommitNode | null = baseCommitNode;

      if (detached) {
        if (!jsonEqual(withLocalMeta(base, targetHead), targetHead)) {
          return Object.freeze({
            message:
              'Cannot merge a detached branch onto a diverged parent document.',
            reason: 'lineage-broken',
            status: 'blocked',
          });
        }
      } else {
        const lineage = readParentLineageSince(baseCommitNode);

        if (lineage.schemaChanged) {
          return Object.freeze({
            message:
              'Cannot merge because the parent editor reconfigured its schema since this branch forked.',
            reason: 'schema-mismatch',
            status: 'blocked',
          });
        }
        if (lineage.replaced) {
          return Object.freeze({
            message:
              'Cannot merge because the parent document was replaced since this branch forked.',
            reason: 'lineage-broken',
            status: 'blocked',
          });
        }
        const lineageChanges = pendingBaseChange
          ? [pendingBaseChange, ...lineage.changes]
          : lineage.changes;

        parentChanges = sourceLensSession
          ? areProjectedDocsEqual(withLocalMeta(base, targetHead), targetHead)
            ? []
            : [
                diffProjectedDocuments(
                  withLocalMeta(base, targetHead),
                  targetHead,
                  getCompiledEditorSchema(parentOwner)
                ),
              ]
          : lineageChanges;
        lineageTail = lineage.tail;
      }

      const compiled = getCompiledEditorSchema(parentOwner);
      const mergeOut = withOmittedRequiredRecordFields(
        isFieldOmittedByLens,
        () =>
          computeThreeWayBranchMerge({
            base,
            branchChanges: localChanges,
            branchHead,
            gridSpec: gridSchemaSpecOf(compiled),
            isSetValued: schemaSetValuedResolver(compiled),
            parentChanges,
            parentHead: targetHead,
            resolutions,
            schema: compiled,
            strategy,
            validateDocument: (doc) => {
              rawTarget.read.schema.assertDocument(doc);
            },
          })
      );

      if (mergeOut.kind === 'unchanged') {
        if (!dryRun) {
          const alignedTarget = withLocalMeta(targetHead, branchHead);

          if (parentRef === null) {
            const reg = registerParentBranchRef(parentStore, branchEditor);

            parentRef = reg.ref;
            lineageTail = reg.startNode;
          }
          syncBranchDocument(branchHead, targetHead, undefined, true, () => {
            base = alignedTarget;
            baseCommitNode =
              lineageTail ?? parentStore.branchTail ?? baseCommitNode;
            detached = false;
            baseEpoch += 1;
            localHead = null;
            pendingBaseChange = null;
          });
        }

        return Object.freeze({
          document: targetHead,
          status: 'unchanged',
        });
      }

      if (mergeOut.kind === 'conflict') {
        return Object.freeze({
          base,
          branch: branchHead,
          conflicts: mergeOut.conflicts,
          parent: targetHead,
          status: 'conflict',
        });
      }

      const canonicalOccupiedDoc = sourceLensSession
        ? getEditorDocumentValue(parentOwner)
        : undefined;
      const changeToApply = remintChangeForTarget(
        rawTarget,
        parentOwner,
        targetHead,
        mergeOut.change,
        context.viewAuthor,
        dryRun,
        canonicalOccupiedDoc
      );
      const previewDoc =
        changeToApply === mergeOut.change
          ? mergeOut.document
          : changeToApply.apply(targetHead);

      if (jsonEqual(previewDoc, targetHead)) {
        if (!dryRun) {
          const alignedTarget = withLocalMeta(targetHead, branchHead);

          if (parentRef === null) {
            const reg = registerParentBranchRef(parentStore, branchEditor);

            parentRef = reg.ref;
            lineageTail = reg.startNode;
          }
          syncBranchDocument(branchHead, targetHead, undefined, true, () => {
            base = alignedTarget;
            baseCommitNode =
              lineageTail ?? parentStore.branchTail ?? baseCommitNode;
            detached = false;
            baseEpoch += 1;
            localHead = null;
            pendingBaseChange = null;
          });
        }

        return Object.freeze({
          document: targetHead,
          status: 'unchanged',
        });
      }

      if (proposal !== undefined && !hasAuthoredRuntime(parentOwner)) {
        return Object.freeze({
          message:
            'Cannot merge with proposal options when authored changes are not installed.',
          reason: 'write-policy',
          status: 'blocked',
        });
      }

      const carriesAuthoredProposal =
        getAuthoredSyncCapability(rawTarget)?.writesAuthored(changeToApply) ===
        true;

      if (dryRun) {
        let admitted = false;
        let dryRunError: unknown;
        let dryRunThrew = false;
        let dryRunChangeId: string | undefined;

        try {
          const runDryCan = () =>
            withRecordConstraintReplayExempt(() =>
              getEditorRuntime(rawTarget).can(
                (tx) => {
                  if (proposal !== undefined && !carriesAuthoredProposal) {
                    dryRunChangeId = proposeInAuthoredUpdate(
                      rawTarget,
                      proposal
                    );
                  }
                  tx.changes.apply(changeToApply);
                },
                { tags: ['history-isolate'] }
              )
            );

          admitted = carriesAuthoredProposal
            ? withAuthoredPreLiftedProposal(rawTarget, runDryCan)
            : runDryCan();
        } catch (error) {
          dryRunThrew = true;
          dryRunError = error;
        }

        if (dryRunThrew) {
          if (dryRunError instanceof EditorLensError) {
            return Object.freeze({
              message: dryRunError.message,
              reason: 'write-policy',
              status: 'blocked',
            });
          }
          if (dryRunError instanceof EditorRefusalError) {
            const refusalObj = dryRunError.refusal as {
              reason?: unknown;
            } | null;
            const isWritePolicy =
              typeof refusalObj === 'object' &&
              refusalObj !== null &&
              refusalObj.reason === 'write-policy';

            return Object.freeze({
              message: dryRunError.message,
              reason: isWritePolicy ? 'write-policy' : 'refused',
              status: 'blocked',
            });
          }

          return Object.freeze({
            message:
              dryRunError instanceof Error
                ? dryRunError.message
                : 'Target editor rejected the merged change.',
            reason: 'refused',
            status: 'blocked',
          });
        }

        if (!admitted) {
          return Object.freeze({
            message: 'Target editor refused the merged change.',
            reason:
              isProposeOnlyEditor(rawTarget) || isEditorLensView(rawTarget)
                ? 'write-policy'
                : 'refused',
            status: 'blocked',
          });
        }

        return Object.freeze({
          change: changeToApply,
          ...(dryRunChangeId !== undefined &&
          dryRunChangeId !== '__dry_run_change__'
            ? { changeId: dryRunChangeId }
            : {}),
          document: previewDoc,
          fastForward: mergeOut.fastForward,
          status: 'merged',
        });
      }

      // Register detached branch before committing so parentStore records the
      // merge commit node and tracks all subsequent parent commits.
      const registeredForMerge = parentRef === null;

      if (registeredForMerge) {
        const reg = registerParentBranchRef(parentStore, branchEditor);

        parentRef = reg.ref;
      }

      // Real atomic commit with publication-boundary capture BEFORE any
      // commit observers can re-enter and write further edits to target or branch.
      // Never run branchEditor.update() inside parentStore.branchPublishCapture so
      // parent listeners, history, authored runtime, and sync always observe the
      // parent commit first and cannot be aborted by a branch-side guard.
      const trial: SpeculativeUpdate = { committed: false };
      let captured: BranchPublishCapture | null = null;
      const previousCapture = parentStore.branchPublishCapture;

      mergeInProgress = true;
      activeMergeSeq += 1;
      reentrantDuringMerge = [];

      setEditorTxInterestBit(parentStore.owner, TX_INTEREST.BRANCHES, true);
      parentStore.branchPublishCapture = (capture) => {
        if (captured === null) {
          captured = capture;
          capturingReentrantBranchWrites = true;
        }
        previousCapture?.(capture);
      };

      let applyError: unknown;
      let threw = false;
      let proposedChangeId: string | undefined;

      const internalPolicy = PENDING_BRANCH_MERGE_POLICY.get(parentOwner);
      const mergeTags = internalPolicy?.historySkip
        ? (['history-skip', HISTORY_FOREIGN_WRITER_TAG] as const)
        : (['history-isolate'] as const);

      try {
        const targetProposeIntent =
          readAuthoredView(rawTarget)?.intent === 'propose';
        const runLiveApply = () => {
          withRecordConstraintReplayExempt(() => {
            getEditorRuntime(rawTarget).update(
              (tx) => {
                if (
                  !carriesAuthoredProposal &&
                  (proposal !== undefined || targetProposeIntent)
                ) {
                  proposedChangeId = proposeInAuthoredUpdate(
                    rawTarget,
                    proposal ?? {}
                  );
                }
                tx.changes.apply(changeToApply);
              },
              {
                ...(internalPolicy?.author !== undefined
                  ? { author: internalPolicy.author }
                  : {}),
                ...(internalPolicy?.origin !== undefined
                  ? { origin: internalPolicy.origin }
                  : {}),
                speculative: trial,
                tags: mergeTags,
              }
            );
          });
        };

        if (carriesAuthoredProposal) {
          withAuthoredPreLiftedProposal(rawTarget, runLiveApply);
        } else {
          runLiveApply();
        }
      } catch (error) {
        threw = true;
        applyError = error;
      } finally {
        parentStore.branchPublishCapture = previousCapture;
        if (!previousCapture && !(parentStore.branchRefs?.size ?? 0)) {
          setEditorTxInterestBit(
            parentStore.owner,
            TX_INTEREST.BRANCHES,
            false
          );
        }
        capturingReentrantBranchWrites = false;
        mergeInProgress = false;
      }

      if (!trial.committed) {
        reentrantDuringMerge = [];
        if (registeredForMerge) {
          unregisterParentBranchRef(parentStore, parentRef);
          parentRef = null;
        }
        if ('refusal' in trial) {
          const refusalObj = trial.refusal as { reason?: unknown } | null;
          const isWritePolicy =
            typeof refusalObj === 'object' &&
            refusalObj !== null &&
            refusalObj.reason === 'write-policy';

          return Object.freeze({
            message:
              threw && applyError instanceof Error
                ? applyError.message
                : 'Target editor refused the merged change.',
            reason: isWritePolicy ? 'write-policy' : 'refused',
            status: 'blocked',
          });
        }
        if (threw) {
          if (
            applyError instanceof EditorLensError ||
            applyError instanceof EditorReadOnlyError
          ) {
            return Object.freeze({
              message: applyError.message,
              reason: 'write-policy',
              status: 'blocked',
            });
          }
          if (applyError instanceof EditorRefusalError) {
            const refusalObj = applyError.refusal as {
              reason?: unknown;
            } | null;
            const isWritePolicy =
              typeof refusalObj === 'object' &&
              refusalObj !== null &&
              refusalObj.reason === 'write-policy';

            return Object.freeze({
              message: applyError.message,
              reason: isWritePolicy ? 'write-policy' : 'refused',
              status: 'blocked',
            });
          }

          return Object.freeze({
            message:
              applyError instanceof Error
                ? applyError.message
                : 'Target editor rejected the merged change.',
            reason: 'refused',
            status: 'blocked',
          });
        }

        return Object.freeze({
          document: targetHead,
          status: 'unchanged',
        });
      }

      const published = captured as BranchPublishCapture | null;
      const rawLandedDoc =
        published?.document ?? getEditorDocumentValue(parentOwner);
      const landedDoc = sourceLensSession
        ? sourceLensSession.project(
            rawLandedDoc,
            getEditorSessionRecords(parentOwner),
            'stored'
          ).document
        : rawLandedDoc;
      const landedChange = sourceLensSession
        ? diffProjectedDocuments(targetHead, landedDoc, compiled)
        : (published?.commit.changes ?? changeToApply);
      const reentrantWrites = reentrantDuringMerge;

      reentrantDuringMerge = [];

      const nextBaseCommitNode =
        published?.commitNode ??
        (!detached
          ? (parentStore.branchTail ?? baseCommitNode)
          : baseCommitNode);
      const currentBranchDoc = getEditorDocumentValue(branchEditor);
      const alignedLanded = withLocalMeta(landedDoc, currentBranchDoc);

      const finalizeBranchBase = () => {
        if (reentrantWrites.length === 0) {
          withOmittedRequiredRecordFields(isFieldOmittedByLens, () => {
            syncBranchDocument(branchHead, landedDoc, undefined, true, () => {
              base = alignedLanded;
              if (published?.commitNode) {
                baseCommitNode = published.commitNode;
                detached = false;
              } else if (!detached) {
                baseCommitNode = nextBaseCommitNode;
              }
              baseEpoch += 1;
              localHead = null;
              pendingBaseChange = null;
            });
          });
        } else {
          const preReentrantBaseAligned = withLocalMeta(landedDoc, branchHead);

          if (jsonEqual(branchHead, preReentrantBaseAligned)) {
            // Fast-forward: branchEditor already held landedDoc when the
            // re-entrant parent observer wrote to branchEditor.
            base = alignedLanded;
            if (published?.commitNode) {
              baseCommitNode = published.commitNode;
              detached = false;
            } else if (!detached) {
              baseCommitNode = nextBaseCommitNode;
            }
            baseEpoch += 1;
            let nextLocalHead: LocalBranchCommitNode | null = null;

            for (const ch of reentrantWrites) {
              nextLocalHead = Object.freeze({
                change: ch,
                prev: nextLocalHead,
              });
            }
            localHead = nextLocalHead;
            pendingBaseChange = null;
          } else {
            // Non-fast-forward with re-entrant branch writes during parent
            // observers: rebase re-entrant writes across `branchHead -> landedDoc`
            // before syncing branchEditor. If any re-entrant write conflicts with
            // `landedDoc`, advance `base` to `branchHead` (the exact state before
            // the observer writes), retain only `reentrantWrites` on `localHead`,
            // and record `branchHead -> landedDoc` as `pendingBaseChange` so
            // retries never re-apply already-published branch edits.
            withOmittedRequiredRecordFields(isFieldOmittedByLens, () => {
              const isSetValued = schemaSetValuedResolver(compiled);
              const gridSpec = gridSchemaSpecOf(compiled);
              const mutableSetNames = new Set<string>([V4_REGISTER_SET]);

              for (const [setName, spec] of compiled.recordSets) {
                if (spec.mutable) mutableSetNames.add(setName);
              }

              const branchHeadRecs = getValueRecords(branchHead);
              const landedRecs = getValueRecords(landedDoc);
              const rawRecOps = recordOpsBetween(branchHeadRecs, landedRecs);
              const initialParentRecords = new Map<
                string,
                ReadonlyMap<string, string | null>
              >();

              for (const [setName, entries] of rawRecOps) {
                if (
                  setName !== V4_RECORD_META_SET &&
                  !mutableSetNames.has(setName)
                ) {
                  initialParentRecords.set(setName, entries);
                }
              }

              const parentRecSteps: V4RecordStep[] = [];
              const localRecSteps: V4RecordStep[] = [];

              for (const pc of parentChanges) {
                for (const rs of getV4RecordSteps(pc)) {
                  if (
                    rs.recordSet !== V4_RECORD_META_SET &&
                    mutableSetNames.has(rs.recordSet)
                  ) {
                    parentRecSteps.push(rs);
                  }
                }
              }
              for (const lc of localChanges) {
                for (const rs of getV4RecordSteps(lc)) {
                  if (
                    rs.recordSet !== V4_RECORD_META_SET &&
                    mutableSetNames.has(rs.recordSet)
                  ) {
                    localRecSteps.push(rs);
                  }
                }
              }

              let mutableParentSteps: V4RecordStep[] = [];
              const recRebase =
                parentRecSteps.length > 0
                  ? rebaseV4Changes(base, localRecSteps, parentRecSteps, {
                      computeAfter: false,
                    })
                  : null;
              const candidateParentRecSteps =
                recRebase?.ok === true
                  ? recRebase.bPrime.filter(
                      (s): s is V4RecordStep => s.op === 'patch_record'
                    )
                  : [];

              const mutableRecordsMatch = (
                storeA: ReturnType<typeof getValueRecords>,
                storeB: ReturnType<typeof getValueRecords>
              ): boolean => {
                for (const setName of mutableSetNames) {
                  const idsA = getRecordIds(storeA, setName);
                  const idsB = getRecordIds(storeB, setName);
                  const allIds = new Set([...idsA, ...idsB]);

                  for (const id of allIds) {
                    const recA = readRecord(
                      getRecordSetVersion(storeA, setName),
                      id
                    );
                    const recB = readRecord(
                      getRecordSetVersion(storeB, setName),
                      id
                    );

                    if (!jsonEqual(recA ?? null, recB ?? null)) return false;
                  }
                }

                return true;
              };

              if (
                mutableRecordsMatch(
                  applyV4RecordSteps(branchHeadRecs, candidateParentRecSteps),
                  landedRecs
                )
              ) {
                mutableParentSteps = candidateParentRecSteps;
              } else {
                for (const setName of [...mutableSetNames].sort()) {
                  const beforeVer = getRecordSetVersion(
                    branchHeadRecs,
                    setName
                  );
                  const afterVer = getRecordSetVersion(landedRecs, setName);
                  const ids = new Set([
                    ...getRecordIds(branchHeadRecs, setName),
                    ...getRecordIds(landedRecs, setName),
                  ]);

                  for (const id of [...ids].sort()) {
                    const beforeRec = readRecord(beforeVer, id) ?? null;
                    const afterRec = readRecord(afterVer, id) ?? null;

                    if (jsonEqual(beforeRec, afterRec)) continue;
                    if (afterRec === null) {
                      mutableParentSteps.push({
                        action: 'drop',
                        id,
                        op: 'patch_record',
                        recordSet: setName,
                        writeId: compiled.elementIdMint.next(),
                      });
                    } else if (
                      beforeRec === null ||
                      setName === V4_REGISTER_SET ||
                      !isRecord(beforeRec) ||
                      !isRecord(afterRec)
                    ) {
                      mutableParentSteps.push({
                        action: 'put',
                        id,
                        op: 'patch_record',
                        record: cloneJson(
                          isRecord(afterRec) ? afterRec : { value: afterRec }
                        ),
                        recordSet: setName,
                        writeId: compiled.elementIdMint.next(),
                      });
                    } else {
                      const setObj: Record<string, unknown> = {};
                      const unsetKeys: string[] = [];
                      const addObj: Record<string, unknown[]> = {};
                      const removeObj: Record<string, unknown[]> = {};
                      const incObj: Record<string, number> = {};
                      const fieldKeys = new Set([
                        ...Object.keys(beforeRec),
                        ...Object.keys(afterRec),
                      ]);

                      for (const fk of [...fieldKeys].sort()) {
                        const had = Object.hasOwn(beforeRec, fk);
                        const has = Object.hasOwn(afterRec, fk);

                        if (!has) {
                          if (had) unsetKeys.push(fk);
                          continue;
                        }
                        if (had && jsonEqual(beforeRec[fk], afterRec[fk])) {
                          continue;
                        }

                        // Preserve parent's field-level counter/set intent when
                        // a scalar conflict on another field forced the fallback diff.
                        let onlyInc = false;
                        let incSum = 0n;
                        let onlySet = false;

                        for (const ps of parentRecSteps) {
                          if (ps.recordSet !== setName || ps.id !== id) {
                            continue;
                          }
                          if (ps.action !== 'patch') {
                            onlyInc = false;
                            onlySet = false;
                            break;
                          }
                          const d = ps.delta;
                          const touchesInc = Object.hasOwn(
                            d.increment ?? {},
                            fk
                          );
                          const touchesSet =
                            Object.hasOwn(d.add ?? {}, fk) ||
                            Object.hasOwn(d.remove ?? {}, fk);
                          const touchesScalar =
                            Object.hasOwn(d.set ?? {}, fk) ||
                            Boolean(d.unset?.includes(fk));

                          if (touchesScalar) {
                            onlyInc = false;
                            onlySet = false;
                            break;
                          }
                          if (touchesInc) {
                            if (onlySet) {
                              onlySet = false;
                              onlyInc = false;
                              break;
                            }
                            onlyInc = true;
                            incSum += BigInt(d.increment?.[fk] ?? 0);
                          } else if (touchesSet) {
                            if (onlyInc) {
                              onlyInc = false;
                              onlySet = false;
                              break;
                            }
                            onlySet = true;
                          }
                        }

                        if (
                          onlyInc &&
                          incSum !== 0n &&
                          typeof afterRec[fk] === 'number' &&
                          Number.isSafeInteger(afterRec[fk]) &&
                          (!had ||
                            (typeof beforeRec[fk] === 'number' &&
                              Number.isSafeInteger(beforeRec[fk]))) &&
                          BigInt(
                            typeof beforeRec[fk] === 'number'
                              ? beforeRec[fk]
                              : 0
                          ) +
                            incSum ===
                            BigInt(afterRec[fk]) &&
                          incSum <= BigInt(Number.MAX_SAFE_INTEGER) &&
                          incSum >= BigInt(Number.MIN_SAFE_INTEGER)
                        ) {
                          incObj[fk] = Number(incSum);
                          continue;
                        }

                        if (
                          onlySet &&
                          Array.isArray(afterRec[fk]) &&
                          (!had || Array.isArray(beforeRec[fk]))
                        ) {
                          const prevArr = Array.isArray(beforeRec[fk])
                            ? beforeRec[fk]
                            : [];
                          const added = subtractV4SetValues(
                            afterRec[fk],
                            prevArr
                          );
                          const removed = subtractV4SetValues(
                            prevArr,
                            afterRec[fk]
                          );

                          if (
                            added.length > 0 ||
                            (!had && afterRec[fk].length === 0)
                          ) {
                            addObj[fk] = added;
                          }
                          if (removed.length > 0) removeObj[fk] = removed;
                          continue;
                        }

                        setObj[fk] = cloneJson(afterRec[fk]);
                      }
                      const fallbackDelta: V4RecordPropDelta = {
                        ...(Object.keys(addObj).length > 0
                          ? { add: addObj }
                          : {}),
                        ...(Object.keys(incObj).length > 0
                          ? { increment: incObj }
                          : {}),
                        ...(Object.keys(removeObj).length > 0
                          ? { remove: removeObj }
                          : {}),
                        ...(Object.keys(setObj).length > 0
                          ? { set: setObj }
                          : {}),
                        ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
                      };

                      if (Object.keys(fallbackDelta).length > 0) {
                        mutableParentSteps.push({
                          action: 'patch',
                          delta: fallbackDelta,
                          id,
                          op: 'patch_record',
                          recordSet: setName,
                          writeId: compiled.elementIdMint.next(),
                        });
                      }
                    }
                  }
                }
              }

              const collectCarriedTreeSteps = (
                changes: readonly DocumentChange[]
              ): readonly V4Step[] | null => {
                const out: V4Step[] = [];

                for (const change of changes) {
                  if (change.empty) continue;
                  const steps = getV4Steps(change);

                  if (!steps) return null;
                  for (const s of steps) {
                    if (s.op !== 'patch_record') out.push(s);
                  }
                }

                return out;
              };
              const treeOnlyDoc = (doc: JsonEditorValue): JsonEditorValue => ({
                children: doc.children,
                ...(doc.roots ? { roots: doc.roots } : {}),
              });
              const localTreeSteps = collectCarriedTreeSteps(localChanges);
              const parentTreeSteps = collectCarriedTreeSteps(parentChanges);
              const landedTreeSteps = collectCarriedTreeSteps([landedChange]);
              let treeParentSteps: readonly V4Step[] | null = null;
              let initialParentAuthoritative =
                localChanges.every(hasAuthoritativeV4Source) &&
                parentChanges.every(hasAuthoritativeV4Source) &&
                hasAuthoritativeV4Source(landedChange);

              if (localTreeSteps && parentTreeSteps) {
                if (parentTreeSteps.length > 0) {
                  const treeRebase = rebaseV4Changes(
                    base,
                    localTreeSteps,
                    parentTreeSteps,
                    { computeAfter: false, gridSpec, isSetValued }
                  );

                  if (treeRebase.ok) {
                    try {
                      if (
                        jsonEqual(
                          treeOnlyDoc(
                            applyV4Steps(branchHead, treeRebase.bPrime)
                          ),
                          treeOnlyDoc(landedDoc)
                        )
                      ) {
                        treeParentSteps = treeRebase.bPrime;
                      }
                    } catch {
                      treeParentSteps = null;
                    }
                  }
                }
                if (treeParentSteps === null && landedTreeSteps !== null) {
                  try {
                    const invLocal = invertV4Steps(base, localTreeSteps);
                    const candidate = [
                      ...invLocal,
                      ...parentTreeSteps,
                      ...landedTreeSteps,
                    ];

                    if (
                      jsonEqual(
                        treeOnlyDoc(applyV4Steps(branchHead, candidate)),
                        treeOnlyDoc(landedDoc)
                      )
                    ) {
                      treeParentSteps = candidate;
                    }
                  } catch {
                    treeParentSteps = null;
                  }
                }
              }
              if (treeParentSteps === null) {
                initialParentAuthoritative = false;
                treeParentSteps = extractV4Between(branchHead, landedDoc, {
                  isSetValued,
                }).filter((s) => s.op !== 'patch_record');
              }
              const initialParentSteps = [
                ...treeParentSteps,
                ...mutableParentSteps,
              ];
              let curParentSteps: readonly V4Step[] = initialParentSteps;
              let curParentRecords: ReadonlyMap<
                string,
                ReadonlyMap<string, string | null>
              > = initialParentRecords;
              let cursor: EditorDocumentValue = branchHead;
              const rebasedWrites: DocumentChange[] = [];
              let rebaseFailed = false;

              if (mutableParentSteps.length > 0) {
                const parentTouchedMutable = new Set<string>();

                for (const ps of mutableParentSteps) {
                  parentTouchedMutable.add(
                    JSON.stringify([ps.recordSet, ps.id])
                  );
                }
                for (const ch of reentrantWrites) {
                  for (const rs of getV4RecordSteps(ch)) {
                    if (
                      parentTouchedMutable.has(
                        JSON.stringify([rs.recordSet, rs.id])
                      )
                    ) {
                      rebaseFailed = true;
                      break;
                    }
                  }
                  if (rebaseFailed) break;
                }
              }

              for (const ch of reentrantWrites) {
                if (rebaseFailed) break;
                const nextCursor = ch.apply(cursor);
                const chSteps =
                  getV4Steps(ch) ??
                  extractV4Between(cursor, nextCursor, { isSetValued });
                const chRecords = getInternalDocumentChangeRecords(ch);

                try {
                  const rebased = rebaseV4Changes(
                    cursor,
                    curParentSteps,
                    chSteps,
                    { computeAfter: false, gridSpec }
                  );

                  if (!rebased.ok) {
                    rebaseFailed = true;
                    break;
                  }

                  const rebasedRecs = transformRecordOps(
                    curParentRecords,
                    chRecords
                  );

                  const rebasedStepsOut = rebased.bPrime.map((s) => {
                    if (s.op !== 'patch_record') return s;
                    if (
                      (s.action === 'put' || s.action === 'drop') &&
                      s.expectedWriteId !== undefined
                    ) {
                      const beforeW = readRecordWriteId(
                        branchHeadRecs,
                        s.recordSet,
                        s.id
                      );
                      const afterW = readRecordWriteId(
                        landedRecs,
                        s.recordSet,
                        s.id
                      );

                      if (
                        beforeW === s.expectedWriteId &&
                        afterW !== beforeW &&
                        jsonEqual(
                          readRecord(
                            getRecordSetVersion(branchHeadRecs, s.recordSet),
                            s.id
                          ),
                          readRecord(
                            getRecordSetVersion(landedRecs, s.recordSet),
                            s.id
                          )
                        )
                      ) {
                        return { ...s, expectedWriteId: afterW };
                      }
                    }
                    if (s.action === 'patch' && s.expectedWriteIds) {
                      const bRec = readRecord(
                        getRecordSetVersion(branchHeadRecs, s.recordSet),
                        s.id
                      );
                      const lRec = readRecord(
                        getRecordSetVersion(landedRecs, s.recordSet),
                        s.id
                      );
                      let rebound: Record<string, string | null> | null = null;

                      for (const [k, exp] of Object.entries(
                        s.expectedWriteIds
                      )) {
                        const beforeW = readRecordFieldWriteId(
                          branchHeadRecs,
                          s.recordSet,
                          s.id,
                          k
                        );
                        const afterW = readRecordFieldWriteId(
                          landedRecs,
                          s.recordSet,
                          s.id,
                          k
                        );

                        if (
                          beforeW === exp &&
                          afterW !== beforeW &&
                          bRec &&
                          lRec &&
                          jsonEqual(bRec[k], lRec[k])
                        ) {
                          rebound ??= { ...s.expectedWriteIds };
                          rebound[k] = afterW;
                        }
                      }
                      if (rebound) {
                        return { ...s, expectedWriteIds: rebound };
                      }
                    }

                    return s;
                  });

                  rebasedWrites.push(
                    createV4DocumentChange(rebasedStepsOut, {
                      authoritative:
                        initialParentAuthoritative &&
                        hasAuthoritativeV4Source(ch),
                      records: rebasedRecs.second,
                    })
                  );
                  curParentSteps = rebased.aPrime;
                  curParentRecords = rebasedRecs.first;
                  cursor = nextCursor;
                } catch {
                  rebaseFailed = true;
                  break;
                }
              }

              if (rebaseFailed) {
                const pendingDiff = createV4DocumentChange(initialParentSteps, {
                  authoritative: initialParentAuthoritative,
                  records: initialParentRecords,
                });

                base = withLocalMeta(branchHead, currentBranchDoc);
                if (published?.commitNode) {
                  baseCommitNode = published.commitNode;
                  detached = false;
                } else if (!detached) {
                  baseCommitNode = nextBaseCommitNode;
                }
                baseEpoch += 1;
                pendingBaseChange = pendingDiff.empty ? null : pendingDiff;
                let nextLocalHead: LocalBranchCommitNode | null = null;

                for (const ch of reentrantWrites) {
                  nextLocalHead = Object.freeze({
                    change: ch,
                    prev: nextLocalHead,
                  });
                }
                localHead = nextLocalHead;

                return;
              }

              syncBranchDocument(
                currentBranchDoc,
                landedDoc,
                undefined,
                true,
                () => {
                  base = alignedLanded;
                  if (published?.commitNode) {
                    baseCommitNode = published.commitNode;
                    detached = false;
                  } else if (!detached) {
                    baseCommitNode = nextBaseCommitNode;
                  }
                  baseEpoch += 1;
                  localHead = null;
                  pendingBaseChange = null;
                }
              );
              for (const rebasedCh of rebasedWrites) {
                if (rebasedCh.empty) continue;
                withRecordConstraintReplayExempt(() => {
                  getEditorRuntime(branchEditor).update(
                    (tx) => {
                      tx.changes.apply(rebasedCh);
                    },
                    { tags: ['history-isolate'] }
                  );
                });
              }
            });
          }
        }
      };

      if (internalPolicy?.deferredFinalizers) {
        internalPolicy.deferredFinalizers.push(finalizeBranchBase);
      } else {
        finalizeBranchBase();
      }

      if (threw && applyError !== undefined) {
        // Commit succeeded, then a downstream commit observer threw; rethrow
        // after branch cursors have safely advanced.
        throw applyError instanceof Error
          ? applyError
          : new Error(
              typeof applyError === 'string'
                ? applyError
                : 'Branch merge commit failed.'
            );
      }

      const mergedChangeId =
        proposedChangeId ??
        extractMintedAuthoredChangeId(published?.commit.changes);

      return Object.freeze({
        change: landedChange,
        ...(mergedChangeId !== undefined ? { changeId: mergedChangeId } : {}),
        document: landedDoc,
        fastForward: mergeOut.fastForward,
        status: 'merged',
      });
    },
  };

  Object.assign(branchEditor, controls, {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      stopBranchSub();
      unregisterParentBranchRef(peekOwnerStore(parentOwner), parentRef);
      localHead = null;
      baseCommitNode = null;
      originalDestroy();
    },
  });

  markBranchObject(branchEditor);

  return branchEditor as unknown as EditorBranch<TEditor>;
};

/**
 * Spawn an isolated scratch editor cloning `source`'s plugins and schema at
 * `initialValue` without mutating `source`.
 */
export const createDetachedEditorAt = (
  source: Editor,
  initialValue: EditorDocumentValue
): Editor => {
  const owner = getEditorRuntimeOwner(source);
  const store = getOwnerStore(owner);

  return createDefaultBranchEditor({
    id: `${owner.id}:detached`,
    initialValue,
    lifecycleErrorSink: getEditorLifecycleErrorSink(owner),
    maxLength: store.maxLength,
    plugins: resolveLiveBranchPlugins(owner, store.branchPluginInputs),
  });
};
