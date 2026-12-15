import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorMarks,
  TransactionSpec,
} from '../interfaces/editor';
import type { Point } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import type { DraftStep } from './change/builder';
import { type DocumentChange, valueRootIndex } from './change/document-change';
import { cloneValue } from './clone';
import {
  type CommandProjection,
  type EditorDocumentState,
  getEditorCommandDocument,
  refusedIn,
} from './command-document';
import {
  createFramePlace,
  getOptionPlace,
  missedOptions,
  namesElementId,
} from './command-frame-place';
import {
  COMMAND_FRAME_STORED,
  type EditorFrameBody,
  FRAMED_SPECS,
  type FramedOn,
  assertWritesPlaced,
  effectChange,
  enterFrameDraft,
  hiddenCaretStamp,
  publishedStoredIndex,
} from './command-frame-projection';
import {
  runStampedFrame,
  setFrameStamp,
  stampFrame,
  takeCompositionStamp,
} from './composition-stamp';
import {
  getEditorDocumentRecorder,
  type PositionMap,
  runEditorDraftGuards,
} from './document-recorder';
import { getEditorDocumentValue } from './document-revisions';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  getTypedMarks,
  setTypedMarks,
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from './draft-selection';
import { type DraftSpan, settleDraftTrack } from './draft-track';
import { getEditorRuntimeOwner } from './editor-runtime';
import { combineHistoryGroupingIntent } from './native-grouping-input';
import {
  assertStagedPluginReconfigurationCompatible,
  ensureContextSpecKeyOverlay,
  getActiveEditorUpdateId,
  getActiveEditorUpdateTags,
  getEditorUpdateRoot,
  getOwnerStore,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isEditorDryRun,
  isInCommandFrame,
  keysReadIn,
  mergeStagedPluginReconfiguration,
  type TransactionDraft,
} from './owner-store';
import { MAIN_ROOT_KEY } from './public-root';
import {
  carryDraftNodeKeys,
  commitRecordedDraft,
  type RecordedDraft,
  recordedCarets,
  recorderBookmarks,
  runEditorDocumentRecorder,
} from './recorded-draft';
import { getUpdateAnnotationRuntime } from './state-handles';
import { retainTransactionSnapshotIndex } from './state-snapshots';
import {
  createTransactionSpecContext,
  disposeTransactionSpecContext,
  finalizeWithoutOrphanedRoots,
} from './transaction-spec';
import { mapEffect } from './transaction-values';
import { markUpdateIsolatesHistory } from './update-policy';
import {
  type CarriedCarets,
  carryCarets,
  getPlacementGeneration,
  withViewPlacement,
} from './view-carets';
import { countCoreWork } from './work';

export {
  placeElementIdIn,
  refusesTextStartInStruck,
  removesAtPlace,
  unframedPlace,
} from './command-frame-place';
export {
  type EditorFrameBody,
  FRAMED_SPECS,
  assertFrameSelectionPlaced,
  getCommandFrameStoredValue,
  prepareCommandFrame,
  runSelectionOnlyInEditorUpdate,
} from './command-frame-projection';

/** @internal */
export const evaluateInEditorCommandFrame = <
  T extends { result: TransactionSpec | false },
>(
  editor: Editor,
  body: EditorFrameBody<T>
): T | null => {
  if (getTransactionSpecContext(editor)) return null;
  const probed = probeInEditorCommandFrame(editor, body);

  if (!probed) return null;
  if (probed.value.result !== false) {
    FRAMED_SPECS.set(probed.value.result, {
      framedOn: {
        children: probed.stored.children,
        generation: getPlacementGeneration(editor),
      },
      ignoresSelection: probed.located,
    });
  }

  return probed.value;
};

/** @internal */
export const probeInEditorCommandFrame = <T>(
  editor: Editor,
  body: EditorFrameBody<T>
): Readonly<{
  located: boolean;
  moved: boolean;
  stored: EditorDocumentValue;
  value: T;
}> | null => {
  const document = getEditorCommandDocument(editor);

  if (!document || isInCommandFrame(editor)) return null;

  const stored = (getTransactionSnapshot(editor)?.builder.value ??
    getEditorDocumentValue(editor)) as EditorDocumentValue;
  const projected = document.project(stored);

  if (!projected) return null;

  const storedSelection = getCurrentSelection(editor);
  const selectionRoot = getCurrentSelectionRoot(editor);
  const root = storedSelection
    ? (SelectionApi.root(storedSelection) ?? selectionRoot)
    : selectionRoot;
  const index = valueRootIndex(stored, root);
  // A point strictly inside content the projection removes has no place in
  // the frame, so a write there lands elsewhere.
  const insideRemoved = (point: Point) =>
    projected.map.hides(root, index.positionAt(point));
  let moved =
    (storedSelection?.kind === 'text' &&
      (insideRemoved(storedSelection.anchor) ||
        insideRemoved(storedSelection.focus))) ||
    (storedSelection?.kind === 'multi-range' &&
      storedSelection.ranges.some(
        (range) => insideRemoved(range.anchor) || insideRemoved(range.focus)
      ));
  const storedIndex = publishedStoredIndex(
    editor,
    stored,
    projected,
    getTransactionSnapshot(editor)
  );
  // A probe throws nothing, so a selection its apply would refuse only
  // leaves the native path.
  const placed = createFramePlace(
    editor,
    projected,
    stored,
    storedIndex,
    selectionRoot,
    () => {
      moved = true;
    }
  );
  const selection = placed.selection(storedSelection);
  const evaluate = body(placed.place);
  const parentContext = getTransactionSpecContext(editor);
  const outerOverlay = parentContext?.specKeyOverlay ?? null;
  const typed = getTypedMarks(editor);
  const frame = createTransactionSpecContext(editor, {
    allowTxOnly:
      parentContext?.kind === 'update' || parentContext?.allowTxOnly === true,
  });
  const { snapshot } = frame;

  const store = getOwnerStore(editor);
  const frameOwner = getEditorRuntimeOwner(editor);
  const prevStored = COMMAND_FRAME_STORED.get(frameOwner);
  const prevInCommandFrame = store.draft.inCommandFrame;

  store.draft.inCommandFrame = true;
  COMMAND_FRAME_STORED.set(frameOwner, stored);
  try {
    enterFrameDraft(
      editor,
      frame,
      stored,
      projected,
      storedIndex,
      storedSelection,
      selectionRoot,
      selection,
      placed.bookCaret,
      outerOverlay
    );
    setTypedMarks(editor, typed);
    snapshot.implicitTarget = null;
    snapshot.implicitTargetResolved = false;
    snapshot.implicitTargetFrame = {
      context: frame,
      storedSelection,
      toFrame: placed.selection,
    };

    const value = withTransactionSpecDraftRead(editor, evaluate);

    return { located: placed.located(), moved, stored, value };
  } finally {
    if (prevStored === undefined) COMMAND_FRAME_STORED.delete(frameOwner);
    else COMMAND_FRAME_STORED.set(frameOwner, prevStored);
    store.draft.inCommandFrame = prevInCommandFrame;
    disposeTransactionSpecContext(editor, frame);
  }
};

/** @internal */
export const callAtElementIds = (
  caller: Editor,
  args: readonly unknown[],
  call: (args: readonly unknown[], framed: boolean) => unknown
): unknown => {
  if (!namesElementId(args)) return call(args, false);

  const owner = getEditorRuntimeOwner(caller);
  let result: unknown;
  const framed = withViewPlacement(caller, () =>
    runInEditorCommandFrame(owner, (place) => {
      const last = args.length - 1;
      const options = getOptionPlace(place)(
        args[last] as Readonly<Record<string, unknown>>
      );
      const placed = args.with(last, options ?? missedOptions(args[last]));

      return () => {
        result = call(placed, true);

        return true;
      };
    })
  );

  return framed === null ? call(args, false) : result;
};

const mergeFrameSnapshotMetadata = (
  outer: TransactionDraft,
  frame: TransactionDraft,
  projected: CommandProjection,
  stored: EditorDocumentValue,
  wrote: DocumentChange,
  recorded: RecordedDraft | null
) => {
  const { snapshot } = frame;

  for (const [key, candidate] of snapshot.pluginReconfigurations) {
    assertStagedPluginReconfigurationCompatible(
      outer.snapshot.pluginReconfigurations,
      key,
      candidate
    );
  }
  // Effects name places in the frame's document, so they map to the
  // document the update commits. The state they reduced, like any state the
  // frame wrote, carries over as written.
  if (snapshot.effects.length > 0) {
    const toStored = effectChange(
      projected,
      stored,
      wrote,
      recorded?.change ?? null
    );

    for (const effect of snapshot.effects) {
      const mapped = mapEffect(effect, toStored);

      if (mapped) outer.snapshot.effects.push(mapped);
    }
    outer.changed = true;
  }
  if (snapshot.dirtyStateKeys.size > 0) {
    outer.documentState = frame.documentState;
    for (const key of snapshot.dirtyStateKeys) {
      outer.snapshot.dirtyStateKeys.add(key);
    }
    outer.changed = true;
  }
  if (snapshot.sessionRecordsChanged) {
    outer.snapshot.sessionRecords = snapshot.sessionRecords;
    outer.snapshot.sessionRecordsChanged = true;
    outer.changed = true;
  }
  if (snapshot.stagedSharedFields.size > 0) {
    for (const [key, entry] of snapshot.stagedSharedFields) {
      const outerEntry = outer.snapshot.stagedSharedFields.get(key);

      outer.snapshot.stagedSharedFields.set(
        key,
        outerEntry
          ? {
              ...entry,
              baselineValue: outerEntry.baselineValue,
            }
          : entry
      );
    }
    outer.changed = true;
  }
  outer.snapshot.afterCommitHandlers.push(...snapshot.afterCommitHandlers);
  if (
    snapshot.stagedSpeculativeActions &&
    snapshot.stagedSpeculativeActions.length > 0
  ) {
    (outer.snapshot.stagedSpeculativeActions ??= []).push(
      ...snapshot.stagedSpeculativeActions
    );
  }
  if (snapshot.appliedUpdateIds) {
    outer.snapshot.appliedUpdateIds ??= new Set();
    for (const id of snapshot.appliedUpdateIds) {
      outer.snapshot.appliedUpdateIds.add(id);
    }
  }
  if (
    snapshot.groupingIntent !== undefined &&
    (outer.snapshot.textInsertIntentDepth ?? 0) === 0
  ) {
    outer.snapshot.groupingIntent = combineHistoryGroupingIntent(
      outer.snapshot.groupingIntent,
      snapshot.groupingIntent
    );
  }
  for (const [key, entry] of snapshot.annotations) {
    const previous = outer.snapshot.annotations.get(key);

    outer.snapshot.annotations.set(
      key,
      previous
        ? {
            type: entry.type,
            value: cloneValue(
              getUpdateAnnotationRuntime(entry.type).combine(
                previous.value,
                entry.value
              )
            ),
          }
        : entry
    );
    outer.changed = true;
  }
  for (const tag of snapshot.tags) outer.snapshot.tags.add(tag);
  for (const [key, candidate] of snapshot.pluginReconfigurations) {
    mergeStagedPluginReconfiguration(
      outer.snapshot.pluginReconfigurations,
      key,
      candidate
    );
    outer.changed = true;
  }
};

/** @internal */
export const runInEditorCommandFrame = (
  editor: Editor,
  body: EditorFrameBody<boolean>,
  {
    framedOn,
    ignoresSelection = false,
    refusesStruckTargets = true,
    targetRoot,
  }: Readonly<{
    framedOn?: FramedOn;
    /**
     * The body never acts at the selection, so one the frame cannot place
     * leaves it be, even though it places its locations as it runs.
     */
    ignoresSelection?: boolean;
    /**
     * False when the body places the paths a change touched, not targets a
     * caller named, so a path inside a struck table or row maps as any other.
     */
    refusesStruckTargets?: boolean;
    targetRoot?: () => string;
  }> = {}
): boolean | null => {
  const document = getEditorCommandDocument(editor);
  const recorder = getEditorDocumentRecorder(editor);
  const outer = getTransactionSpecContext(editor);

  if (
    !document ||
    !recorder ||
    outer?.kind !== 'update' ||
    isInCommandFrame(editor)
  ) {
    return null;
  }
  runEditorDocumentRecorder(editor);

  const explicitStamp = takeCompositionStamp(editor);
  const stored = outer.snapshot.builder.value as EditorDocumentValue;

  if (
    framedOn &&
    (stored.children !== framedOn.children ||
      outer.caret.generation !== framedOn.generation)
  ) {
    throw new Error('Cannot apply a stale framed spec.');
  }
  const projected = document.project(stored);

  if (!projected) return null;

  const stamp =
    explicitStamp ??
    hiddenCaretStamp(
      editor,
      stored,
      projected,
      outer.snapshot.implicitTargetResolved
        ? outer.snapshot.implicitTarget
        : outer.caret.selection,
      outer.caret.root
    );
  const storedIndex = (root: string) =>
    retainTransactionSnapshotIndex(editor, outer.snapshot, root);
  const placed = createFramePlace(
    editor,
    projected,
    stored,
    storedIndex,
    outer.caret.root,
    (reason) => {
      throw refusedIn(editor, reason);
    },
    stamp,
    refusesStruckTargets
  );
  const storedPoint = explicitStamp?.preferStoredAtHidden
    ? (() => {
        const root = explicitStamp.place.root ?? outer.caret.root;

        return projected.map.roots.includes(root) &&
          projected.map.hides(
            root,
            valueRootIndex(stored, root).positionAt(explicitStamp.place)
          )
          ? explicitStamp.place
          : null;
      })()
    : null;
  const stamped = stampFrame(stamp, placed.place, {
    explicit: explicitStamp !== null,
    resolvePlace: (at) =>
      hiddenCaretStamp(
        editor,
        stored,
        projected,
        at,
        getEditorUpdateRoot(editor)
      ),
    storedPoint,
  });
  const selection = placed.held(outer.caret.selection);
  const target = outer.snapshot.implicitTarget
    ? placed.held(outer.snapshot.implicitTarget)
    : null;
  const run = body(placed.place);

  if (!ignoresSelection) placed.refuseAtHeldSelection();

  const runFramed = () => {
    const typed = getTypedMarks(editor);
    const frame = createTransactionSpecContext(editor, {
      allowTxOnly: outer.kind === 'update' || outer.allowTxOnly === true,
    });
    const { snapshot } = frame;
    let typedAfter: EditorMarks | null = null;
    let carried: CarriedCarets | null = null;
    let recorded: RecordedDraft | null = null;
    let written: {
      change: DocumentChange;
      frame: EditorDocumentState;
    } | null = null;
    let storedToWritten: PositionMap | undefined;
    let steps: readonly DraftStep[] = [];
    let landing: Readonly<{
      root: string;
      spans: readonly DraftSpan[];
    }> | null = null;

    const store = getOwnerStore(editor);
    const frameOwner = getEditorRuntimeOwner(editor);
    const prevStored = COMMAND_FRAME_STORED.get(frameOwner);
    const prevInCommandFrame = store.draft.inCommandFrame;

    store.draft.inCommandFrame = true;
    COMMAND_FRAME_STORED.set(frameOwner, stored);
    try {
      enterFrameDraft(
        editor,
        frame,
        stored,
        projected,
        storedIndex,
        outer.caret.selection,
        outer.caret.root,
        selection,
        placed.bookCaret,
        outer.specKeyOverlay ?? null
      );
      setTypedMarks(editor, typed);
      if (snapshot.implicitTargetResolved) {
        snapshot.implicitTarget = target;
      } else {
        snapshot.implicitTargetFrame = {
          context: frame,
          storedSelection: outer.caret.selection,
          toFrame: (moved) => {
            setFrameStamp(
              stamped,
              hiddenCaretStamp(
                editor,
                stored,
                projected,
                moved,
                outer.caret.root
              )
            );

            return placed.selection(moved);
          },
        };
      }

      if (
        !runStampedFrame(editor, stamped, () =>
          withTransactionSpecDraftRead(editor, run)
        )
      ) {
        return false;
      }
      assertWritesPlaced(editor, snapshot);
      finalizeWithoutOrphanedRoots(editor);
      const wrote = snapshot.builder.change;

      storedToWritten = (root, position, assoc) => {
        countCoreWork('adapterMappings');
        const association = assoc === 1 ? 'forward' : 'backward';
        const at = projected.map.toProjected(root, position, association);

        return at === null
          ? null
          : wrote.mapPosition(at, {
              association,
              ...(root === MAIN_ROOT_KEY ? {} : { root }),
            });
      };
      if (!wrote.empty) {
        runEditorDraftGuards(
          editor,
          'plain',
          snapshot.builder.value as EditorDocumentValue,
          { mapPosition: storedToWritten, start: projected, stored }
        );
      }

      steps = snapshot.builder.draftSteps;
      // The stored range a removal names, or the held selection it removes.
      // A removal of content the frame hides writes nothing, yet the
      // recorder may still record it on the stored document.
      const removed = placed.removal();
      const removedRange =
        removed &&
        (removed.at === undefined ? outer.caret.selection : removed.at);
      const removal =
        removed &&
        RangeApi.isRange(removedRange) &&
        RangeApi.isExpanded(removedRange)
          ? {
              root:
                removed.at === undefined
                  ? outer.caret.root
                  : (removedRange.anchor.root ?? getEditorUpdateRoot(editor)),
              selection: removedRange,
            }
          : null;
      const hidden = wrote.empty && !frame.selectionWritten && removal !== null;

      if (!wrote.empty || frame.selectionWritten || hidden) {
        // A root the projection dropped is one the frame cannot write, so its
        // bookmarks keep their stored places.
        const inFrame = (root: string) => Object.hasOwn(snapshot.roots, root);
        const changed = carryCarets(
          editor,
          outer.baseCaret,
          frame.caret,
          (root) =>
            inFrame(root)
              ? retainTransactionSnapshotIndex(editor, snapshot, root)
              : storedIndex(root)
        );
        const framed = changed && {
          ...changed,
          moved: changed.moved.filter(({ root }) => inFrame(root)),
        };

        const recording = recorder({
          after: snapshot.builder.value as EditorDocumentValue,
          before: stored,
          bookmarks: recorderBookmarks(framed),
          change: wrote,
          ...(removal ? { removal } : {}),
          projection: projected,
          selection: frame.caret.selection,
          selectionBefore: outer.caret.selection,
          selectionBeforeRoot: outer.caret.root,
          selectionRoot: frame.caret.root,
          composition: stamped.used ? stamped.stamp : explicitStamp,
          steps: snapshot.builder.draftSteps,
          tags: getActiveEditorUpdateTags(editor),
          update: outer.id,
        });

        recorded = hidden && recording?.change.empty ? null : recording;
        if (!recorded && !hidden) {
          throw new Error('A command frame needs a recorder that records it.');
        }
        if (recorded) {
          const readKeys = keysReadIn(snapshot);

          carryDraftNodeKeys(
            editor,
            snapshot,
            recorded,
            { before: projected.value, change: wrote },
            readKeys,
            readKeys.size > 0
              ? ensureContextSpecKeyOverlay(editor, outer)
              : (outer.specKeyOverlay ?? null)
          );

          const converted = recordedCarets(framed, recorded);

          carried = converted && {
            ...converted,
            moved: [
              ...converted.moved,
              ...(changed?.moved.filter(({ root }) => !inFrame(root)) ?? []),
            ],
          };
          written = {
            change: wrote,
            frame: {
              selection: frame.caret.selection,
              value: snapshot.builder.value as EditorDocumentValue,
            },
          };
        }
      }
      const track = frame.lastSpecLanding;
      const spans = track && recorded && settleDraftTrack(track);

      if (track && spans?.length) landing = { root: track.root, spans };
      mergeFrameSnapshotMetadata(
        outer,
        frame,
        projected,
        stored,
        wrote,
        recorded
      );
      typedAfter = getTypedMarks(editor);
    } finally {
      if (prevStored === undefined) COMMAND_FRAME_STORED.delete(frameOwner);
      else COMMAND_FRAME_STORED.set(frameOwner, prevStored);
      store.draft.inCommandFrame = prevInCommandFrame;
      disposeTransactionSpecContext(editor, frame);
    }
    if (!recorded) {
      setTypedMarks(editor, typedAfter);
      return true;
    }
    commitRecordedDraft(editor, outer, recorded, frame.caret.root, {
      carried,
      writtenLanding: landing,
      plainSteps: { steps, toStored: projected.map.toStored },
      storedToWritten,
      typed: typedAfter,
    });
    if (recorded.historyBoundary && !isEditorDryRun(editor)) {
      markUpdateIsolatesHistory(getActiveEditorUpdateId(editor));
    }
    outer.changed = true;
    if (written && !isEditorDryRun(editor)) {
      document.recorded?.({
        ...written,
        projection: projected,
        root: frame.caret.root,
        stored: {
          selection: outer.caret.selection,
          value: outer.snapshot.builder.value as EditorDocumentValue,
        },
      });
    }

    return true;
  };
  return targetRoot
    ? withEditorUpdateRootScope(editor, targetRoot(), runFramed)
    : runFramed();
};
