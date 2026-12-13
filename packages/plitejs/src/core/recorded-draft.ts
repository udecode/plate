import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorEffect,
  EditorMarks,
  NodeKey,
  SnapshotIndex,
} from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { readDocumentRootChildren } from '../internal/root-location';
import {
  getNodeKeyForNode,
  setNodeKey,
  type SpecNodeKeyOverlay,
  withSpecNodeKeyOverlay,
} from '../utils/node-keys';
import {
  enterAnchorScope,
  getAnchorStateValue,
  hasScopedAnchorListeners,
  notifyAnchorChanges,
  rebuildUnderAnchors,
} from './anchor-state';
import type {
  DraftStep,
  DraftStepMove,
  DraftStepSource,
} from './change/builder';
import {
  DocumentChange,
  getInternalDocumentChangeEntries,
  valueRootIndex,
} from './change/document-change';
import { DocumentIndex } from './change/document-index';
import type { JsonEditorValue } from './change/tokens';
import { cloneValue } from './clone';
import {
  type EditorDocumentRecorder,
  getEditorDocumentRecorder,
  type PositionMap,
  runEditorDraftGuards,
} from './document-recorder';
import { getSetSite, getTypedMarks, setTypedMarks } from './draft-selection';
import {
  type DraftSpan,
  mapSpans,
  moveDraftTracks,
  trackDraftSpans,
} from './draft-track';
import { getEditorRuntimeOwner } from './editor-runtime';
import { withRenewalOff } from './landed-names';
import {
  type EditorAdmissionCheck,
  type EditorTransactionGuard,
  getActiveEditorUpdateTags,
  getTransactionSnapshot,
  getTransactionSpecContext,
  peekOwnerStore,
  type TransactionDraft,
  type TransactionSnapshot,
} from './owner-store';
import { getChangeValue, getReadProjectionLane } from './projection-index';
import { EditorRefusalError } from './refusal';
import { carryCaret } from './set-root';
import { retainTransactionSnapshotIndex } from './state-snapshots';
import { activeProposeOnly } from './transaction-draft';
import { dropOrphanedRoots } from './transaction-spec';
import {
  applyTransactionSpecDocumentChangeStep,
  createEditorDocumentChangeBuilder,
} from './transaction-step';
import { type CarriedCarets, carryCarets, landCarets } from './view-carets';
import { refuseWritePolicy } from './view-presentation';

/** @internal */
export const withDraftMove = <T>(
  editor: Editor,
  move: DraftStepMove,
  run: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);
  const moved = () => withRenewalOff(editor, run);

  return snapshot ? snapshot.builder.withMove(move, moved) : moved();
};

/** @internal */
export const withDraftSource = <T>(
  editor: Editor,
  source: DraftStepSource,
  run: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);

  return snapshot ? snapshot.builder.withSource(source, run) : run();
};

export type RecordedDraft = NonNullable<ReturnType<EditorDocumentRecorder>>;

/** The draft commands wrote: `change` maps `before` to the builder's value. */
type PlainDraft = Readonly<{
  before: EditorDocumentValue;
  change: DocumentChange;
}>;

const nodeKind = (node: object) =>
  'children' in node ? (node as { type?: unknown }).type : null;

/**
 * Binds each node the plain draft inserted to its draft key in the recorded
 * draft, where the recorder kept that node's open token, so a key read while
 * commands ran names the same node after the recorder rewrites the draft. A key
 * the draft took over from a node it removed stays with the stored node, which
 * the recorder may keep, struck.
 */
export const carryDraftNodeKeys = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  recorded: RecordedDraft,
  plain: PlainDraft,
  only?: ReadonlySet<NodeKey>,
  targetOverlay?: SpecNodeKeyOverlay | null
) => {
  const { indexedAfter, mapPosition } = recorded;

  if (!indexedAfter || !mapPosition || only?.size === 0) return;
  const written = snapshot.builder.value as EditorDocumentValue;
  const carried: Array<
    Readonly<{ key: NodeKey; node: object; position: number; root: string }>
  > = [];
  const removed: Array<Readonly<{ from: number; root: string; to: number }>> =
    [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(
    plain.change
  )) {
    const after = valueRootIndex(written, root);
    let draft: SnapshotIndex | null = null;

    rootChange.iterChangedRanges((fromA, toA, from, to) => {
      if (fromA < toA) removed.push({ from: fromA, root, to: toA });
      for (const entry of after.nodeRangesTouching(from, to)) {
        if (entry.from < from || entry.from >= to) continue;
        draft ??= retainTransactionSnapshotIndex(editor, snapshot, root);
        const key = draft.keyAt(entry.path);

        if (key && (!only || only.has(key))) {
          carried.push({
            key,
            node: after.node(entry.path),
            position: entry.from,
            root,
          });
        }
      }
    });
  }
  if (carried.length === 0) return;

  const stored = new Set<NodeKey>();
  const removedLane = getReadProjectionLane(editor);

  for (const { from, root, to } of removed) {
    const before = valueRootIndex(plain.before, root);

    for (const entry of before.nodeRangesTouching(from, to)) {
      const key =
        entry.from >= from && entry.from < to
          ? getNodeKeyForNode(before.node(entry.path), editor, removedLane)
          : null;

      if (key) stored.add(key);
    }
  }

  const bindCarried = () => {
    for (const { key, node, position, root } of carried) {
      if (stored.has(key)) continue;
      const target = indexedAfter.get(root);
      const at = mapPosition(root, position, 1);

      if (!target || mapPosition(root, position + 1, -1) !== at + 1) continue;
      const entry = target.nodeStartingAt(at);
      const recordedNode = entry?.from === at ? target.node(entry.path) : null;

      if (
        recordedNode &&
        nodeKind(recordedNode) === nodeKind(node) &&
        !getNodeKeyForNode(recordedNode, editor)
      ) {
        setNodeKey(recordedNode, editor, key);
      }
    }
  };

  if (targetOverlay !== undefined) {
    withSpecNodeKeyOverlay(
      getEditorRuntimeOwner(editor),
      targetOverlay,
      bindCarried
    );
  } else {
    bindCarried();
  }
};

const settleBeforeRecordingFrontier = (
  editor: Editor,
  snapshot: TransactionSnapshot
) => {
  const constructed = snapshot.builder.finalize();

  if (constructed) {
    applyTransactionSpecDocumentChangeStep(editor, constructed, {
      notifyTransactionListeners: false,
      selectionMapping: 'representation',
    });
  }
  dropOrphanedRoots(editor, { notifyTransactionListeners: false });
};

export const commitRecordedDraft = (
  editor: Editor,
  context: TransactionDraft,
  recorded: RecordedDraft,
  selectionRoot: string,
  {
    carried,
    writtenLanding,
    plain,
    plainSteps: _plainSteps,
    storedToWritten,
    typed,
  }: Readonly<{
    /** The draft's placements, with its bookmarks in recorded coordinates. */
    carried?: CarriedCarets | null;
    writtenLanding?: Readonly<{
      root: string;
      spans: readonly DraftSpan[];
    }> | null;
    plain?: PlainDraft;
    plainSteps?: Readonly<{
      steps: readonly DraftStep[];
      toStored?: PositionMap;
    }>;
    storedToWritten?: PositionMap;
    typed: EditorMarks | null;
  }>
) => {
  const { snapshot } = context;
  const frontier = snapshot.recordingFrontier;
  const { mapPosition } = recorded;
  const plainBuilder = snapshot.builder;
  const { change } = recorded;
  const plainToRecorded: PositionMap | null = mapPosition
    ? (root, position, assoc) => {
        const written = storedToWritten
          ? storedToWritten(root, position, assoc)
          : position;

        return written === null ? null : mapPosition(root, written, assoc);
      }
    : null;

  if (plain) carryDraftNodeKeys(editor, snapshot, recorded, plain);

  const base = getChangeValue(
    snapshot.roots,
    snapshot.records
  ) as EditorDocumentValue;
  const inFrame = storedToWritten !== undefined;
  const hasScopedListeners = hasScopedAnchorListeners(editor);
  const anchorChange =
    inFrame || !hasScopedListeners ? undefined : recorded.anchorChange;
  const preserveScopeForRewrite = !anchorChange && hasScopedListeners;
  const preservedBeforeDraft = preserveScopeForRewrite
    ? getAnchorStateValue(editor)
    : undefined;
  const draftAtBase = snapshot.builder.change.empty && !frontier;
  const preservedAtBase =
    preserveScopeForRewrite && (preservedBeforeDraft === base || draftAtBase);

  if (anchorChange) {
    const written = snapshot.builder.value;

    notifyAnchorChanges(
      editor,
      anchorChange((root) =>
        DocumentIndex.fromLazyValue(
          readDocumentRootChildren(written, root) ?? []
        )
      ),
      recorded.indexedAfter,
      { runtimePaths: false }
    );
  } else if (!preserveScopeForRewrite) {
    context.exitAnchorScope();
    context.exitAnchorScope = enterAnchorScope(editor, base);
  }
  for (const restore of snapshot.runtimeIndexRollbacks.values()) restore();
  snapshot.runtimeIndexRollbacks.clear();
  snapshot.rootIndexes = new Map();
  snapshot.deletedRoots.clear();
  snapshot.discardedNodeKeys.clear();
  const previousBuilder = snapshot.builder;

  snapshot.builder = createEditorDocumentChangeBuilder(
    editor,
    getChangeValue(snapshot.roots, snapshot.records),
    {
      allowUnknownRecords: () =>
        snapshot.tags.has('collaboration') && !snapshot.tags.has('sync-admit'),
      ...(snapshot.builderValidation
        ? { validation: snapshot.builderValidation }
        : {}),
    }
  );
  context.caret = {
    ...context.baseCaret,
    root: snapshot.selectionRoot,
    selection: null,
  };
  const checkpoint = frontier?.checkpoint;
  const resumes = checkpoint !== undefined && checkpoint.steps.length > 0;

  if (!resumes && change.empty) {
    if (checkpoint !== undefined) {
      snapshot.builder.restoreChangeRevision(checkpoint.changeRevision);
    } else if (previousBuilder.change.empty) {
      snapshot.builder.restoreChangeRevision(previousBuilder.changeRevision);
    }
  }
  const applyRecorded = () => {
    const resumed = resumes ? snapshot.builder.resume(checkpoint) : null;

    if (resumed) {
      applyTransactionSpecDocumentChangeStep(editor, resumed, {
        notifyTransactionListeners: false,
      });
    }
    if (change.empty) return;
    applyTransactionSpecDocumentChangeStep(
      editor,
      snapshot.builder.apply(change, {
        ...(recorded.indexedAfter
          ? { indexedAfter: recorded.indexedAfter }
          : {}),
      }),
      { notifyTransactionListeners: false }
    );
  };

  if (anchorChange) {
    rebuildUnderAnchors(editor, base, applyRecorded);
  } else if (preserveScopeForRewrite && !preservedAtBase) {
    const exitScratch = enterAnchorScope(editor, base);

    try {
      applyRecorded();
    } finally {
      exitScratch();
    }
    if (
      preservedBeforeDraft &&
      preservedBeforeDraft !== snapshot.builder.value
    ) {
      const fallbackChange = DocumentChange.between(
        preservedBeforeDraft,
        snapshot.builder.value
      );

      if (!fallbackChange.empty) {
        notifyAnchorChanges(editor, fallbackChange, undefined, {
          runtimePaths: false,
        });
      }
    }
  } else {
    applyRecorded();
  }
  snapshot.builder.beginSpan();
  moveDraftTracks(snapshot, plainBuilder, snapshot.builder, plainToRecorded);
  const landedSpans =
    writtenLanding &&
    mapPosition &&
    mapSpans(writtenLanding.root, writtenLanding.spans, mapPosition);

  if (writtenLanding && landedSpans) {
    context.lastSpecLanding = trackDraftSpans(
      snapshot,
      snapshot.builder,
      writtenLanding.root,
      landedSpans
    );
  }
  context.caret = {
    ...context.caret,
    ...carryCaret(getSetSite(editor), context.caret, {
      root: selectionRoot,
      selection: cloneValue(recorded.selection),
    }),
  };
  if (carried) context.caret = landCarets(editor, context.caret, carried);
  if (snapshot.implicitTargetResolved) {
    snapshot.implicitTarget = cloneValue(recorded.selection);
  }
  if (resumes || !change.empty) settleBeforeRecordingFrontier(editor, snapshot);
  if (!frontier && recorded.deleteGrouping) {
    snapshot.groupingIntent = Object.freeze({
      ...recorded.deleteGrouping,
      kind: 'recorded-delete',
    });
  } else if (snapshot.groupingIntent?.kind === 'recorded-delete') {
    snapshot.groupingIntent = undefined;
  }
  snapshot.recordingFrontier = {
    selection: context.caret.selection,
    selectionRoot: context.caret.root,
    checkpoint: snapshot.builder.checkpoint(),
    value: snapshot.builder.value as EditorDocumentValue,
  };
  setTypedMarks(editor, typed);
};

export const advanceRecordingFrontier = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return undefined;

  const checkpoint = snapshot.builder.checkpoint();

  snapshot.recordingFrontier = {
    checkpoint,
    selection: context.caret.selection,
    selectionRoot: context.caret.root,
    value: snapshot.builder.value as EditorDocumentValue,
  };

  return checkpoint;
};

export const currentRecordingFrontierCheckpoint = (editor: Editor) =>
  getTransactionSnapshot(editor)?.recordingFrontier?.checkpoint;

export const getActiveDraftChange = (editor: Editor): DocumentChange | null =>
  getTransactionSnapshot(editor)?.builder.change ?? null;

export const hasEditorAdmissionChecks = (editor: Editor): boolean =>
  (peekOwnerStore(getEditorRuntimeOwner(editor))?.admissionChecks?.size ?? 0) >
  0;

export const hasPriorDraftActivity = (editor: Editor): boolean => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return false;

  return (
    snapshot.recordingFrontier !== undefined ||
    snapshot.builder.stepsSince(undefined).length > 0 ||
    !snapshot.activeChange.change.empty
  );
};

export const hasUnrecordedDraftSteps = (editor: Editor): boolean => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return false;

  const frontier = snapshot.recordingFrontier;

  return snapshot.builder.stepsSince(frontier?.checkpoint).length > 0;
};

export const recorderBookmarks = (carried: CarriedCarets | null) =>
  (carried?.moved ?? []).map(({ root, selection }) => ({ root, selection }));

export const recordedCarets = (
  carried: CarriedCarets | null,
  recorded: RecordedDraft
): CarriedCarets | null => {
  const converted = recorded.bookmarks;

  if (!carried || !converted) return carried;

  return {
    ...carried,
    moved: carried.moved.map((moved, index) => ({
      ...moved,
      selection: converted[index] ?? null,
    })),
  };
};

const composeDraftSteps = (
  steps: readonly DraftStep[],
  from: JsonEditorValue
) =>
  steps.reduce<DocumentChange>(
    (change, step) => change.compose(step.change, from),
    DocumentChange.empty
  );

export const runEditorDocumentRecorder = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return;

  const frontier = snapshot.recordingFrontier;
  const steps = snapshot.builder.stepsSince(frontier?.checkpoint);

  if (frontier && steps.length === 0) return;
  runEditorDraftGuards(
    editor,
    'plain',
    snapshot.builder.value as EditorDocumentValue
  );

  const recorder = getEditorDocumentRecorder(editor);

  if (!recorder) {
    if (activeProposeOnly(editor) && !snapshot.activeChange.change.empty) {
      refuseWritePolicy('authored-recorder');
    }
    return;
  }
  if (snapshot.activeChange.change.empty) {
    return;
  }

  const selectionRoot = context.caret.root;
  const carried = carryCarets(editor, context.baseCaret, context.caret);
  const plain: PlainDraft = {
    before:
      frontier?.value ??
      (getChangeValue(snapshot.roots, snapshot.records) as EditorDocumentValue),
    change: frontier
      ? composeDraftSteps(steps, frontier.value)
      : snapshot.activeChange.change,
  };
  const recorded = recorder({
    after: snapshot.builder.value as EditorDocumentValue,
    before: plain.before,
    bookmarks: recorderBookmarks(carried),
    change: plain.change,
    selection: context.caret.selection,
    selectionBefore: frontier ? frontier.selection : snapshot.selection,
    selectionBeforeRoot: frontier?.selectionRoot ?? snapshot.selectionRoot,
    selectionRoot,
    steps,
    tags: getActiveEditorUpdateTags(editor),
    update: context.id,
  });

  if (!recorded) return;
  commitRecordedDraft(editor, context, recorded, selectionRoot, {
    carried: recordedCarets(carried, recorded),
    plain,
    plainSteps: { steps },
    typed: getTypedMarks(editor),
  });
};

export const runEditorCommitChecks = (
  checks: readonly EditorAdmissionCheck[],
  guards: readonly EditorTransactionGuard[],
  payload: Readonly<{
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    change: DocumentChange;
    commit: EditorCommit;
    effects: readonly EditorEffect[];
    replace: boolean;
    schema: EditorSchemaIdentity;
  }>,
  ignoreRefusals: boolean
) => {
  const publications: Array<() => void> = [];
  const run = (
    fn: (arg: typeof payload) => (() => void) | void,
    collect: boolean
  ) => {
    try {
      const publish = fn(payload);
      if (collect && publish) publications.push(publish);
    } catch (error) {
      if (!ignoreRefusals || !(error instanceof EditorRefusalError)) {
        throw error;
      }
    }
  };

  for (const check of checks) run(check, false);
  for (const guard of guards) run(guard, true);
  return publications;
};
