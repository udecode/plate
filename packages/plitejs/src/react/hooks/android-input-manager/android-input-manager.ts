import type { RefObject } from 'react';

import {
  type EditorCommit,
  type Location,
  LocationApi,
  type NodeKey,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  type Range,
  RangeApi,
  TextApi,
} from '../../..';
import { getEditorCommitValue } from '../../../core/commit';
import { hasEditorHistoryRuntime } from '../../../core/history-bridge';
import { isEditorLensView } from '../../../core/lens-host';
import { hasNonWritableAt } from '../../../core/non-writable';
import { subscribeEditorRefusals } from '../../../core/refusal';
import { withUpdateTagContext } from '../../../core/transaction-draft';
import { setShownSelectionAsView } from '../../../core/view-carets';
import { isProposeOnlyView } from '../../../core/view-scope';
import { getSelection, isDOMElement } from '../../../dom';
import {
  applyStringDiff,
  type DOMPhaseScheduler,
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_PLACEHOLDER_ELEMENT,
  EDITOR_TO_USER_MARKS,
  isDOMSelection,
  isDOMSyncMutation,
  isTrackedMutation,
  IS_NODE_MAP_DIRTY,
  mergeStringDiffs,
  normalizePoint,
  normalizeRange,
  normalizeStringDiff,
  type PendingDocumentChange,
  type StringDiff,
  targetRange,
  type TextDiff,
  transformPendingPoint,
  transformPendingRange,
  transformTextDiff,
  verifyDiffState,
} from '../../../dom/internal';
import type { OpenedInput } from '../../../dom/utils/weak-maps';
import { hasEdgeInReadOnlyInline } from '../../../editor/element-read-only';
import {
  captureAndroidCrossBlockDOMSnapshot,
  hasAndroidComposition,
  isAndroidCompositionInputType,
  restoreAndroidCrossBlockDOMSnapshot,
} from '../../editable/android-composition';
import {
  getInputEventData,
  getInputEventTargetRanges,
} from '../../editable/dom-input-event';
import {
  type EditableCommand,
  getEditableCommandFromBeforeInputType,
} from '../../editable/editing-kernel';
import {
  armModelOwnedTextInputGuard,
  type EditableCompositionStateSetter,
  type EditableRepairRequest,
  setEditableModelSelectionPreference,
} from '../../editable/input-controller';
import {
  type DOMInputRepairTarget,
  type EditableInputController,
  endNativeMoveHold,
  endSelectionImport,
  getActiveTextInputRepairEcho,
  getModelSelectionPreference,
  getSelectionChangeOrigin,
  getSelectionSource,
  replayAsAndroidCommand,
  shouldMergeEditableCompositionHistory,
} from '../../editable/input-state';
import { inputTargetLive, openInputTarget } from '../../editable/input-target';
import { applyModelOwnedBeforeInputMutation } from '../../editable/model-input-strategy';
import {
  applyEditableCommand,
  applyModelOwnedTextInput,
} from '../../editable/mutation-controller';
import {
  editorCommands,
  failInvariant,
  getEditorCurrentMarks,
  getNodeKey as editorGetNodeKey,
  getRestorableMarks,
  probeCommandNativeEquivalent,
  range as editorRange,
  leaf as editorLeaf,
  next as editorNext,
  setEditorMarks,
} from '../../editable/runtime-editor-api';
import { readRuntimeSelectionRange } from '../../editable/runtime-selection-state';
import type { RuntimeSelectionChangeHandler } from '../../editable/selection-timers';
import { isTypingInputType } from '../../editable/typed-text';
import {
  ReactEditor,
  type ReactRuntimeEditor,
} from '../../plugin/react-editor';
import {
  canStoreDOMTextDiffAtRange,
  classifyAndroidBeforeInputEdit,
  resolveAndroidBeforeInputTarget,
  resolveTextHostDOMSyncState,
} from './android-before-input-policy';

const DOUBLE_NEWLINE_AT_END_RE = /.*\n.*\n$/;

// Time with no user interaction before the current user action is considered as done.
const FLUSH_DELAY = 200;

const isDataTransfer = (value: unknown): value is DataTransfer =>
  typeof value === 'object' &&
  value !== null &&
  'constructor' in value &&
  (value as { constructor?: { name?: string } }).constructor?.name ===
    'DataTransfer';

const normalizeAndroidBeforeInputData = (
  editor: ReactRuntimeEditor,
  type: string,
  rawData: DataTransfer | string | undefined
): DataTransfer | string | undefined => {
  if (isDataTransfer(rawData) || typeof rawData !== 'string') {
    return rawData;
  }

  let text = rawData;

  // COMPAT: If we are writing inside a placeholder, the ime inserts the text inside
  // the placeholder itself and thus includes the zero-width space inside edit events.
  if (EDITOR_TO_PENDING_INSERTION_MARKS.get(editor)) {
    text = text.replace('\uFEFF', '');
  }

  // Pastes from the Android clipboard will generate `insertText` events.
  // If the copied text contains any newlines, Android will append an
  // extra newline to the end of the copied text.
  if (type === 'insertText' && DOUBLE_NEWLINE_AT_END_RE.test(text)) {
    text = text.slice(0, -1);
  }

  return text;
};

const resolveDOMRoot = (
  element: HTMLElement | null
): Document | ShadowRoot | null => {
  const root = element?.getRootNode();

  return root && ('getSelection' in root || 'ownerDocument' in root)
    ? (root as Document | ShadowRoot)
    : null;
};

const clonePoint = (point: Point): Point => ({
  path: [...point.path],
  offset: point.offset,
});

const cloneRange = (range: Range): Range => ({
  anchor: clonePoint(range.anchor),
  focus: clonePoint(range.focus),
});

const getLineKeys = (editor: ReactRuntimeEditor, at: Location): NodeKey[] =>
  editor.read((state) =>
    state.nodes
      .blocks({ at, mode: 'lowest' })
      .map(([, path]) => editorGetNodeKey(editor, path))
      .filter((key): key is NodeKey => key !== null)
  );

const typedTextNeedsInsertTextCommand = (
  editor: ReactRuntimeEditor,
  at: Range,
  text: string
) => {
  const caret = readRuntimeSelectionRange(editor);

  return (
    text.length > 0 &&
    RangeApi.isCollapsed(at) &&
    !!caret &&
    RangeApi.equals(caret, at) &&
    !probeCommandNativeEquivalent(editor, editorCommands.insertText, {
      text,
    }).nativeEquivalent
  );
};

type AndroidHistorySnapshot = Readonly<{
  undos: readonly unknown[];
}>;

type AndroidHistoryAccessor = {
  api: {
    history?: {
      undo: () => unknown;
    };
  };
  read: {
    history?: () => AndroidHistorySnapshot;
  };
  update: (
    fn: (tx: {
      history?: { restore: (value: AndroidHistorySnapshot) => void };
    }) => void
  ) => void;
};

type Action = {
  at?: Point | Range;
  deletes?: boolean;
  rebuildsLine?: boolean;
  run: () => void;
  target: OpenedInput;
};

export type CreateAndroidInputManagerOptions = {
  dispatchUndo?: () => void;
  editor: ReactRuntimeEditor;
  forceRender?: () => void;
  inputController: EditableInputController;
  receivedUserInput: RefObject<boolean>;
  /** Remount a line whose DOM the browser changed out from under React. */
  rebuildLine?: (lineKey: NodeKey) => void;
  /** Run a deferred paste inside its initiating view's paste observation. */
  runPaste?: <T>(paste: () => T) => T;
  scheduleTask: DOMPhaseScheduler['schedule'];

  scheduleOnDOMSelectionChange: RuntimeSelectionChangeHandler;
  onDOMSelectionChange: RuntimeSelectionChangeHandler;
};

type AndroidBeforeInputContext = Readonly<{
  command?: EditableCommand | null;
  compositionTarget?: Range | null;
  editorElement?: HTMLElement | null;
  root?: Document | ShadowRoot | null;
  setComposing?: EditableCompositionStateSetter;
}>;

export type AndroidInputManager = {
  flush: () => void;
  prepareDOMTeardown: () => void;
  scheduleFlush: () => void;

  hasPendingDiffs: () => boolean;
  hasPendingAction: () => boolean;
  hasPendingChanges: () => boolean;
  isFlushing: () => boolean | 'action';

  handleBlur: () => void;
  handleCommit: (commit: EditorCommit) => void;
  handleUserSelect: (range: Range | null) => void;
  handleDOMBeforeInput: (
    event: InputEvent,
    context?: AndroidBeforeInputContext
  ) => EditableRepairRequest | null;
  handleKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  handleKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  handleKeyUpCapture: (event: React.KeyboardEvent<HTMLDivElement>) => void;

  handleDomMutations: (mutations: MutationRecord[]) => void;
  handleInput: (target?: DOMInputRepairTarget | null) => boolean;
};

export function createAndroidInputManager({
  dispatchUndo,
  editor,
  forceRender,
  inputController,
  receivedUserInput,
  rebuildLine,
  runPaste = (paste) => paste(),
  scheduleTask,
  scheduleOnDOMSelectionChange,
  onDOMSelectionChange,
}: CreateAndroidInputManagerOptions): AndroidInputManager {
  let flushing: 'action' | boolean = false;
  let replayingDiffId: number | null = null;
  let replayingOwnCommit = false;
  let cancelActionFlush: (() => void) | null = null;
  let cancelFlushingReset: (() => void) | null = null;
  let cancelPlaceholderVisibility: (() => void) | null = null;
  let cancelSelectionFlush: (() => void) | null = null;

  let idCounter = 0;
  let pendingDiffs: TextDiff[] = [];
  let pendingAction: Action | null = null;
  let pendingSelection: Range | null = null;
  const diffTargets = new Map<number, OpenedInput>();
  let insertPositionHint: StringDiff | null | false = false;

  // On Android Chrome with Gboard and a hardware keyboard, Ctrl+Z while
  // Gboard's IME undo stack is non-empty arrives as Unidentified(229) +
  // beforeinput(deleteContentBackward/insertText) before keyup('z').
  // Isolate those IME mutations so keyup('z') reverts them, restores the
  // pre-chord history, and replays one real model undo instead of pushing a
  // forward edit onto history that a later native Ctrl+Z would replay.
  const ctrlZChord: {
    ctrlHeld: boolean;
    hadNativeCtrlKey: boolean;
    historyBefore: AndroidHistorySnapshot | null;
    imeEdits: number;
    sawImeKey: boolean;
  } = {
    ctrlHeld: false,
    hadNativeCtrlKey: false,
    historyBefore: null,
    imeEdits: 0,
    sawImeKey: false,
  };

  const historyAccessor = editor as unknown as AndroidHistoryAccessor;

  const canGuardCtrlZHistory = () =>
    hasEditorHistoryRuntime(editor) &&
    !isEditorLensView(editor) &&
    !editor.read.view.isReadOnly() &&
    !isProposeOnlyView(editor) &&
    typeof historyAccessor.read.history === 'function' &&
    typeof historyAccessor.api.history?.undo === 'function';

  const snapshotCtrlZHistory = (): AndroidHistorySnapshot | null => {
    if (!canGuardCtrlZHistory()) return null;
    if (hasPendingChanges()) flush();

    return historyAccessor.read.history?.() ?? null;
  };

  const resetCtrlZChord = (keepHistory = false) => {
    ctrlZChord.hadNativeCtrlKey = false;
    ctrlZChord.historyBefore = keepHistory ? snapshotCtrlZHistory() : null;
    ctrlZChord.imeEdits = 0;
    ctrlZChord.sawImeKey = false;
  };

  const applyAndroidTextInput = (text: string, inputType: string) =>
    applyModelOwnedTextInput({
      data: text,
      editor,
      inputController,
      inputType,
      mergeHistory: shouldMergeEditableCompositionHistory(inputController),
    });

  const cancelPendingSelectionFlush = () => {
    cancelSelectionFlush?.();
    cancelSelectionFlush = null;
  };

  const applyPendingSelection = () => {
    const nextSelection = pendingSelection;
    pendingSelection = null;

    if (nextSelection) {
      const selection = readRuntimeSelectionRange(editor);
      const normalized = normalizeRange(editor, nextSelection);

      if (
        normalized &&
        (!selection || !RangeApi.equals(normalized, selection))
      ) {
        setShownSelectionAsView(editor, normalized);
      }
    }
  };

  const performAction = () => {
    const action = pendingAction;
    pendingAction = null;
    if (!action) {
      return;
    }
    // A queued action that outlived its edit session, through Escape and back
    // or a teammate's removal of its member, is dropped before it places.
    if (
      action.target === 'sealed'
        ? !action.deletes
        : !inputTargetLive(editor, action.target)
    ) {
      return;
    }

    const lineKeys = action.at ? getLineKeys(editor, action.at) : [];
    const selection = readRuntimeSelectionRange(editor);

    if (action.at) {
      const target = LocationApi.isPoint(action.at)
        ? normalizePoint(editor, action.at)
        : normalizeRange(editor, action.at);

      if (!target) {
        return;
      }

      const innerTargetRange = editorRange(editor, target);
      if (!selection || !RangeApi.equals(selection, innerTargetRange)) {
        setShownSelectionAsView(editor, target);
      }
    }

    const beforeChildren = editor.read.children();
    let refused = false;
    const stopRefusals = subscribeEditorRefusals(editor, () => {
      refused = true;
    });

    replayingOwnCommit = true;
    try {
      replayAsAndroidCommand(inputController, action.run);
    } finally {
      replayingOwnCommit = false;
      stopRefusals();
    }

    const at = action.at ?? selection;

    if (
      action.deletes &&
      at &&
      (hasEdgeInReadOnlyInline(editor, at) || hasNonWritableAt(editor, at)) &&
      (refused || editor.read.children() === beforeChildren)
    ) {
      pendingSelection = null;
      scheduleOnDOMSelectionChange.cancel();
      onDOMSelectionChange.cancel();

      if (selection) setShownSelectionAsView(editor, selection);

      // Chrome has already deleted what it chose, which can reach past a
      // collapsed target to the start of its block.
      for (const blockKey of getLineKeys(editor, at)) {
        rebuildLine?.(blockKey);
      }

      return;
    }

    // Chrome removes the text host together with the last character it
    // deletes, and React cannot render into a host it no longer has.
    for (const lineKey of lineKeys) {
      const line = ReactEditor.resolveDOMNode(editor, lineKey);

      if (
        action.rebuildsLine ||
        (isDOMElement(line) && !line.querySelector('[data-editor-node="text"]'))
      ) {
        rebuildLine?.(lineKey);
      }
    }
  };

  const flush = () => {
    cancelSelectionFlush?.();
    cancelSelectionFlush = null;
    cancelActionFlush?.();
    cancelActionFlush = null;

    if (editor.read.view.isReadOnly()) {
      pendingDiffs = [];
      diffTargets.clear();
      pendingAction = null;
      pendingSelection = null;
      return;
    }

    if (!hasPendingDiffs() && !hasPendingAction()) {
      applyPendingSelection();
      return;
    }

    if (!flushing) {
      flushing = true;
      cancelFlushingReset?.();
      cancelFlushingReset = scheduleTask(
        'model',
        'android-flushing-reset',
        () => {
          flushing = false;
          cancelFlushingReset = null;
        },
        {
          key: 'android-flushing-reset',
          timing: 'timeout',
        }
      );
    }

    if (hasPendingAction()) {
      flushing = 'action';
    }

    const liveSelection = readRuntimeSelectionRange(editor);
    const selectionAnchor =
      liveSelection &&
      editor.anchor(liveSelection, {
        association: 'forward',
        deletion: 'nearest',
      });
    EDITOR_TO_USER_MARKS.set(
      editor,
      editor.read(() => getRestorableMarks(editor))
    );

    let scheduleSelectionChange = hasPendingDiffs();
    let restoreSelection = true;

    while (true) {
      const diff = pendingDiffs[0];
      if (!diff) break;
      const pendingMarks = EDITOR_TO_PENDING_INSERTION_MARKS.get(editor);

      if (pendingMarks !== undefined) {
        EDITOR_TO_PENDING_INSERTION_MARKS.delete(editor);
        setEditorMarks(editor, pendingMarks);
      }

      if (pendingMarks && insertPositionHint === false) {
        insertPositionHint = null;
      }

      const recentEcho = getActiveTextInputRepairEcho(inputController.state);
      const editorText = NodeApi.leaf(editor, diff.path).text;
      const isDuplicateRecentEchoText =
        !!recentEcho &&
        diff.diff.start === diff.diff.end &&
        diff.diff.text.length > 0 &&
        diff.diff.start + diff.diff.text.length ===
          recentEcho.selectionOffset &&
        editorText.slice(
          diff.diff.start,
          diff.diff.start + diff.diff.text.length
        ) === diff.diff.text;

      if (
        recentEcho &&
        diff.path.join(',') === recentEcho.pathKey &&
        editorText === recentEcho.text &&
        !hasFreshNativeUserSelection() &&
        isDuplicateRecentEchoText
      ) {
        inputController.state.recentTextInputRepairEcho = null;
        pendingDiffs = pendingDiffs.filter(({ id }) => id !== diff.id);
        diffTargets.delete(diff.id);
        continue;
      }

      const opened = diffTargets.get(diff.id);

      if (opened !== undefined && !inputTargetLive(editor, opened)) {
        pendingDiffs = pendingDiffs.filter(({ id }) => id !== diff.id);
        diffTargets.delete(diff.id);
        for (const lineKey of getLineKeys(editor, diff.path)) {
          rebuildLine?.(lineKey);
        }
        continue;
      }

      const range = targetRange(diff);
      const selection = readRuntimeSelectionRange(editor);
      if (!selection || !RangeApi.equals(selection, range)) {
        setShownSelectionAsView(editor, range);
      }

      const beforeChildren = editor.read.children();
      let refused = false;
      const stopRefusals = subscribeEditorRefusals(editor, () => {
        refused = true;
      });

      replayingDiffId = diff.id;
      replayingOwnCommit = true;
      try {
        replayAsAndroidCommand(inputController, () => {
          if (diff.diff.text) {
            applyAndroidTextInput(
              diff.diff.text,
              diff.inputType ?? 'insertText'
            );
          } else {
            applyEditableCommand({
              command: { kind: 'delete-slice' },
              editor,
            });
          }
        });
      } finally {
        replayingDiffId = null;
        replayingOwnCommit = false;
        stopRefusals();
      }

      pendingDiffs = pendingDiffs.filter(({ id }) => id !== diff.id);
      diffTargets.delete(diff.id);

      const editRefused =
        (Boolean(diff.diff.text) || diff.diff.end > diff.diff.start) &&
        (refused || editor.read.children() === beforeChildren);

      if (editRefused) {
        if (diff.diff.text) {
          pendingAction = null;
        }
        const keepsPendingCaret =
          !diff.diff.text &&
          !!pendingSelection &&
          !RangeApi.edges(pendingSelection).some((point) =>
            PathApi.equals(point.path, diff.path)
          );

        if (!keepsPendingCaret) {
          scheduleSelectionChange = false;
          pendingSelection = null;
          scheduleOnDOMSelectionChange.cancel();
          onDOMSelectionChange.cancel();
        }

        for (const lineKey of getLineKeys(editor, diff.path)) {
          rebuildLine?.(lineKey);
        }
      } else if (!verifyDiffState(editor, diff)) {
        scheduleSelectionChange = false;
        pendingAction = null;
        EDITOR_TO_USER_MARKS.delete(editor);
        flushing = 'action';

        // Ensure we don't restore the pending user (dom) selection
        // since the document and dom state do not match.
        pendingSelection = null;
        scheduleOnDOMSelectionChange.cancel();
        onDOMSelectionChange.cancel();
        endNativeMoveHold(inputController);
        selectionAnchor?.release();
        restoreSelection = false;
      }
    }

    const selection = restoreSelection ? selectionAnchor?.release() : null;
    if (
      selection &&
      !pendingSelection &&
      (!readRuntimeSelectionRange(editor) ||
        !RangeApi.equals(
          selection,
          readRuntimeSelectionRange(editor) ??
            failInvariant('Expected value to be defined')
        ))
    ) {
      setShownSelectionAsView(editor, selection);
    }

    if (hasPendingAction()) {
      performAction();
      return;
    }

    // COMPAT: The selectionChange event is fired after the action is performed,
    // so we have to manually schedule it to ensure we don't 'throw away' the selection
    // while rendering if we have pending changes.
    if (scheduleSelectionChange) {
      scheduleOnDOMSelectionChange();
    }

    scheduleOnDOMSelectionChange.flush();
    onDOMSelectionChange.flush();

    applyPendingSelection();

    const userMarks = EDITOR_TO_USER_MARKS.get(editor);
    const caret = readRuntimeSelectionRange(editor);
    const selectionTakesMarks =
      userMarks === null || (caret !== null && RangeApi.isCollapsed(caret));
    EDITOR_TO_USER_MARKS.delete(editor);
    if (userMarks !== undefined && selectionTakesMarks) {
      editor.update(() => {
        setEditorMarks(editor, userMarks);
      });
    }
  };

  const cancelScheduledWork = () => {
    cancelActionFlush?.();
    cancelActionFlush = null;
    cancelFlushingReset?.();
    cancelFlushingReset = null;
    cancelPlaceholderVisibility?.();
    cancelPlaceholderVisibility = null;
    cancelSelectionFlush?.();
    cancelSelectionFlush = null;
  };

  const prepareDOMTeardown = () => {
    ctrlZChord.ctrlHeld = false;
    resetCtrlZChord(false);
    cancelFlushingReset?.();
    cancelFlushingReset = null;
    flushing = false;
    flush();
    cancelScheduledWork();
    flushing = false;
  };

  const updatePlaceholderVisibility = (forceHide = false) => {
    const placeholderElement = EDITOR_TO_PLACEHOLDER_ELEMENT.get(editor);
    if (!placeholderElement) {
      return;
    }

    if (hasPendingDiffs() || forceHide) {
      placeholderElement.style.display = 'none';
      return;
    }

    placeholderElement.style.removeProperty('display');
  };

  const hasFreshNativeUserSelection = () =>
    getSelectionSource(inputController.state) === 'dom-current' &&
    getSelectionChangeOrigin(inputController.state) === 'native-user';

  const storeDiff = (path: Path, diff: StringDiff, inputType?: string) => {
    if (pendingDiffs.length === 0) diffTargets.clear();

    const inputTarget = openInputTarget(editor);
    const target = NodeApi.leaf(editor, path);
    const pathKey = path.join(',');
    const recentEcho = getActiveTextInputRepairEcho(inputController.state);
    let nextDiff = diff;

    if (
      recentEcho &&
      recentEcho.pathKey === pathKey &&
      target.text === recentEcho.text &&
      !hasFreshNativeUserSelection() &&
      diff.start === diff.end &&
      diff.start < recentEcho.selectionOffset &&
      diff.text.length > 0
    ) {
      nextDiff = {
        ...diff,
        end: recentEcho.selectionOffset,
        start: recentEcho.selectionOffset,
      };
    }

    const idx = pendingDiffs.findIndex((change) =>
      PathApi.equals(change.path, path)
    );
    if (idx === -1) {
      const normalized = normalizeStringDiff(target.text, nextDiff);
      if (normalized) {
        pendingDiffs.push({ path, diff: normalized, id: idCounter, inputType });
        diffTargets.set(idCounter, inputTarget);
        idCounter += 1;
      }

      updatePlaceholderVisibility();
      return;
    }

    if (inputTarget === 'sealed') {
      diffTargets.set(pendingDiffs[idx].id, 'sealed');
    }

    const merged = mergeStringDiffs(
      target.text,
      pendingDiffs[idx].diff,
      nextDiff
    );
    const previousDiff = pendingDiffs[idx].diff;
    const mergedInputType =
      diff.text.length > 0 && !isTypingInputType(inputType)
        ? inputType
        : pendingDiffs[idx].inputType;

    if (
      previousDiff.start === previousDiff.end &&
      nextDiff.start === nextDiff.end &&
      previousDiff.start === nextDiff.start &&
      previousDiff.text.length > 0 &&
      nextDiff.text.length > 0 &&
      !hasFreshNativeUserSelection()
    ) {
      pendingDiffs[idx].diff = {
        ...previousDiff,
        text: previousDiff.text + nextDiff.text,
      };
      pendingDiffs[idx].inputType = mergedInputType;
      updatePlaceholderVisibility();
      return;
    }

    if (!merged) {
      pendingDiffs.splice(idx, 1);
      updatePlaceholderVisibility();
      return;
    }

    pendingDiffs[idx] = {
      ...pendingDiffs[idx],
      diff: merged,
      inputType: mergedInputType,
    };
  };

  const getTextInsertRepairOffset = (
    path: Path,
    diff: StringDiff,
    { trustRuntimeCaret = false }: { trustRuntimeCaret?: boolean } = {}
  ) => {
    if (diff.start !== diff.end || diff.text.length === 0) {
      return null;
    }

    const pathKey = path.join(',');
    const pendingRepairPathKey =
      inputController.state.pendingNativeTextInputRepairPathKey;
    const pendingRepairOffset =
      inputController.state.pendingNativeTextInputRepairOffset;
    const freshNativeUserSelection = hasFreshNativeUserSelection();

    if (
      !freshNativeUserSelection &&
      pendingRepairPathKey === pathKey &&
      pendingRepairOffset != null &&
      diff.start < pendingRepairOffset
    ) {
      return pendingRepairOffset;
    }

    const target = NodeApi.leaf(editor, path);
    const recentEcho = getActiveTextInputRepairEcho(inputController.state);

    if (
      recentEcho &&
      recentEcho.pathKey === pathKey &&
      target.text === recentEcho.text &&
      !freshNativeUserSelection &&
      diff.start < recentEcho.selectionOffset
    ) {
      return recentEcho.selectionOffset;
    }

    const selection = readRuntimeSelectionRange(editor);
    const shouldTrustRuntimeCaret =
      trustRuntimeCaret ||
      getSelectionChangeOrigin(inputController.state) === 'repair-induced' ||
      getModelSelectionPreference(inputController.state)?.reason ===
        'repair-induced';

    if (
      !freshNativeUserSelection &&
      shouldTrustRuntimeCaret &&
      selection &&
      RangeApi.isCollapsed(selection) &&
      PathApi.equals(selection.anchor.path, path) &&
      diff.start < selection.anchor.offset &&
      selection.anchor.offset <= target.text.length
    ) {
      return selection.anchor.offset;
    }

    return null;
  };

  const caretMarksDifferAt = (range: Range) => {
    const marks = getEditorCurrentMarks(editor);

    return (
      marks !== null &&
      RangeApi.isCollapsed(range) &&
      !TextApi.equals(
        NodeApi.leaf(editor, range.anchor.path),
        { ...marks, text: '' },
        { loose: true }
      )
    );
  };

  const scheduleAction = (
    run: () => void,
    {
      at,
      deletes,
      preserveInsertPositionHint = false,
      rebuildsLine,
    }: {
      at?: Point | Range;
      deletes?: boolean;
      preserveInsertPositionHint?: boolean;
      rebuildsLine?: boolean;
    } = {}
  ): void => {
    if (!preserveInsertPositionHint) {
      insertPositionHint = false;
    }

    pendingSelection = null;
    scheduleOnDOMSelectionChange.cancel();
    onDOMSelectionChange.cancel();
    endNativeMoveHold(inputController);

    if (hasPendingAction()) {
      flush();
    }

    pendingAction = {
      at,
      deletes,
      rebuildsLine,
      run,
      target: openInputTarget(editor),
    };

    // COMPAT: When deleting before a non-contenteditable element chrome only fires a beforeinput,
    // (no input) and doesn't perform any dom mutations. Without a flush timeout we would never flush
    // in this case and thus never actually perform the action.
    cancelActionFlush?.();
    cancelActionFlush = scheduleTask('model', 'android-action-flush', flush, {
      key: 'android-action-flush',
      timing: 'timeout',
    });
  };

  const scheduleCommand = (
    command: EditableCommand,
    {
      at,
      inputType,
      paste = false,
      rebuildsLine,
    }: {
      at?: Point | Range;
      inputType?: string;
      paste?: boolean;
      rebuildsLine?: boolean;
    } = {}
  ) => {
    scheduleAction(
      () =>
        command.kind === 'insert-text' && inputType
          ? applyAndroidTextInput(command.text, inputType)
          : paste
            ? runPaste(() => applyEditableCommand({ command, editor }))
            : applyEditableCommand({ command, editor }),
      { at, deletes: command.kind.startsWith('delete'), rebuildsLine }
    );
  };

  const handleDOMBeforeInput = (
    event: InputEvent,
    context: AndroidBeforeInputContext = {}
  ): EditableRepairRequest | null => {
    cancelPendingSelectionFlush();

    const { inputType: type } = event;

    // The browser owns the draft until the composition ends; the run reads it
    // from the DOM then (android-composition.ts).
    if (isAndroidCompositionInputType(type)) {
      return null;
    }

    const nodeMapDirtyBeforeInput = Boolean(IS_NODE_MAP_DIRTY.get(editor));

    restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
      rebuildSurvivingLines: true,
    });

    const rawData: DataTransfer | string | undefined =
      getInputEventData(event) ?? undefined;
    const data = normalizeAndroidBeforeInputData(editor, type, rawData);
    const compositionTarget = context.compositionTarget ?? null;
    const isCtrlZChordInput =
      ctrlZChord.ctrlHeld &&
      ctrlZChord.sawImeKey &&
      !ctrlZChord.hadNativeCtrlKey &&
      event.cancelable &&
      canGuardCtrlZHistory() &&
      (type === 'deleteContentBackward' ||
        type === 'deleteWordBackward' ||
        ((type === 'insertText' || type === 'insertReplacementText') &&
          typeof data === 'string' &&
          data.length > 0));
    const hasPendingChangesBeforeInput = hasPendingChanges();

    if (
      type === 'insertText' &&
      typeof data === 'string' &&
      data.length > 0 &&
      hasPendingChangesBeforeInput &&
      !ReactEditor.isComposing(editor) &&
      (!nodeMapDirtyBeforeInput || compositionTarget !== null)
    ) {
      flush();
    }

    if (insertPositionHint !== false && type !== 'insertText') {
      insertPositionHint = false;
    }

    const editorElement = context.editorElement ?? ReactEditor.editable(editor);
    const domRoot = context.root ?? resolveDOMRoot(editorElement);
    const plan = classifyAndroidBeforeInputEdit({
      compositionTarget,
      editor,
      editorElement,
      event,
      hasPendingChanges: hasPendingChanges(),
      inputController,
      isComposing: ReactEditor.isComposing(editor),
      root: domRoot,
    });

    const cancelModelTarget =
      plan.action === 'cancel-model'
        ? plan.target
        : isCtrlZChordInput
          ? (plan.target ??
            compositionTarget ??
            resolveAndroidBeforeInputTarget({
              editor,
              editorElement,
              event,
              inputController,
              root: domRoot,
            })?.target ??
            readRuntimeSelectionRange(editor))
          : null;

    if (
      (plan.action === 'cancel-model' || isCtrlZChordInput) &&
      cancelModelTarget
    ) {
      let refreshedTarget = cancelModelTarget;

      if (
        plan.needsPendingFlush ||
        (isCtrlZChordInput && hasPendingChanges())
      ) {
        flush();
        refreshedTarget =
          compositionTarget ??
          resolveAndroidBeforeInputTarget({
            editor,
            editorElement,
            event,
            inputController,
            root: domRoot,
          })?.target ??
          readRuntimeSelectionRange(editor) ??
          cancelModelTarget;
      }

      if (isCtrlZChordInput) {
        ctrlZChord.historyBefore ??= snapshotCtrlZHistory();
      }

      cancelPendingSelectionFlush();
      pendingSelection = null;
      insertPositionHint = false;
      endNativeMoveHold(inputController);
      onDOMSelectionChange.cancel();
      scheduleOnDOMSelectionChange.cancel();
      endSelectionImport(inputController);

      // native-override: cancel cross-leaf, leaf-emptying, proposing, from-model, unsynced-delete, expanded-replace, pending-flush, or Android Gboard Ctrl+Z chord edits so Chrome does not remove React-owned elements or diverge from the model
      event.preventDefault();

      const pendingMarks = EDITOR_TO_PENDING_INSERTION_MARKS.get(editor);

      if (pendingMarks !== undefined) {
        EDITOR_TO_PENDING_INSERTION_MARKS.delete(editor);
      }

      let request: EditableRepairRequest | null = null;

      const runCancelModelMutation = () => {
        const currentModelSelection = readRuntimeSelectionRange(editor);

        if (
          !currentModelSelection ||
          !RangeApi.equals(currentModelSelection, refreshedTarget)
        ) {
          applyEditableCommand({
            command: { kind: 'select', selection: refreshedTarget },
            editor,
          });
        }

        const postSelectSelection = readRuntimeSelectionRange(editor);

        if (
          pendingMarks !== undefined &&
          (pendingMarks === null ||
            (postSelectSelection !== null &&
              RangeApi.isCollapsed(postSelectSelection)))
        ) {
          setEditorMarks(editor, pendingMarks);
        }

        request = applyModelOwnedBeforeInputMutation({
          command: data === rawData ? context.command : undefined,
          data,
          editor,
          inputController,
          inputType: type,
          native: false,
          selection: refreshedTarget,
          setComposing: context.setComposing ?? (() => {}),
        });
      };

      replayAsAndroidCommand(inputController, () => {
        if (isCtrlZChordInput) {
          withUpdateTagContext(
            editor,
            ['history-isolate'],
            runCancelModelMutation
          );
        } else {
          runCancelModelMutation();
        }
      });

      if (isCtrlZChordInput) {
        ctrlZChord.imeEdits += 1;
      }

      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      });
      armModelOwnedTextInputGuard({ inputController });

      return request;
    }

    if (plan.action === 'snapshot-native' && plan.target) {
      captureAndroidCrossBlockDOMSnapshot(
        editor,
        inputController,
        plan.target,
        { allowSingleBlock: true }
      );
    }

    const { fromComposition, fromModel, isProposing, resolvedTarget } = plan;

    if (nodeMapDirtyBeforeInput && !fromComposition) {
      return null;
    }
    const selectionPreference = getModelSelectionPreference(
      inputController.state
    );
    const selectionSource = getSelectionSource(inputController.state);
    const selectionWasSyncedFromDOM =
      selectionPreference?.reason === 'native-selection' &&
      selectionPreference.selectionSource === 'dom-current';
    const preferRuntimeSelection =
      selectionWasSyncedFromDOM ||
      (selectionSource === 'dom-current' &&
        getSelectionChangeOrigin(inputController.state) !== 'native-user');
    let innerTargetRange2: Range | null =
      resolvedTarget ??
      (preferRuntimeSelection ? readRuntimeSelectionRange(editor) : null);

    const preferLiveDOMSelection =
      selectionSource === 'dom-current' && !preferRuntimeSelection;
    let nativeTargetRange: StaticRange | globalThis.Selection | undefined =
      preferLiveDOMSelection ? undefined : getInputEventTargetRanges(event)[0];
    if (!innerTargetRange2 && nativeTargetRange) {
      innerTargetRange2 = ReactEditor.resolveRange(editor, nativeTargetRange, {
        exactMatch: false,
      });
    }

    // COMPAT: SelectionChange event is fired after the action is performed, so we
    // have to manually get the selection here to ensure it's up-to-date.
    const domSelection = domRoot
      ? getSelection(domRoot)
      : (ReactEditor.resolveWindow(editor)?.getSelection() ?? null);
    if (
      !resolvedTarget &&
      (preferLiveDOMSelection || !innerTargetRange2) &&
      domSelection
    ) {
      nativeTargetRange = domSelection;
      innerTargetRange2 = ReactEditor.resolveRange(editor, domSelection, {
        exactMatch: false,
      });
    }

    innerTargetRange2 ??= readRuntimeSelectionRange(editor);
    if (!innerTargetRange2) {
      return null;
    }

    // By default, the input manager tries to store text diffs so that we can
    // defer flushing them at a later point in time. We don't want to flush
    // for every input event as this can be expensive. However, there are some
    // scenarios where we cannot safely store the text diff and must instead
    // schedule an action to let Plite normalize the editor state.
    let canStoreDiff = !fromComposition && !fromModel && !isProposing;
    const syncState = resolveTextHostDOMSyncState(editor, innerTargetRange2);
    const nonSyncOrProposingRebuild =
      isProposing || fromModel || syncState === 'unsynced';
    const commandForTargetRange = () =>
      getEditableCommandFromBeforeInputType({
        data,
        inputType: type,
        selection: innerTargetRange2,
      });

    if (type.startsWith('delete') && type !== 'deleteByDrag') {
      if (syncState === 'unsynced') {
        canStoreDiff = false;
      }

      const direction = type.endsWith('Backward') ? 'backward' : 'forward';
      let [start, end] = RangeApi.edges(innerTargetRange2);
      let [leaf, path] = editorLeaf(editor, start.path);

      if (
        RangeApi.isExpanded(innerTargetRange2) &&
        leaf.text.length === start.offset &&
        end.offset === 0
      ) {
        const next = editorNext(editor, {
          at: start.path,
          match: NodeApi.isText,
        });
        if (
          next &&
          NodeApi.isText(next[0]) &&
          PathApi.equals(next[1], end.path)
        ) {
          // when deleting a linebreak, targetRange will span across the break (ie start in the node before and end in the node after)
          // if the node before is empty, this will look like a hanging range and get unhung later--which will take the break we want to remove out of the range
          // so to avoid this we collapse the target range to default to single character deletion
          if (direction === 'backward') {
            innerTargetRange2 = { anchor: end, focus: end };
            start = end;
            [leaf, path] = next;
          } else {
            innerTargetRange2 = { anchor: start, focus: start };
            end = start;
          }
        }
      }

      const diff = {
        text: '',
        start: start.offset,
        end: end.offset,
      };
      const relevantPendingDiffs = pendingDiffs.find((change) =>
        PathApi.equals(change.path, path)
      );
      const diffs = relevantPendingDiffs
        ? [relevantPendingDiffs.diff, diff]
        : [diff];
      const text = applyStringDiff(leaf.text, ...diffs);

      if (text.length === 0) {
        // Text leaf will be removed, so we need to schedule an
        // action to remove it so that Plite can normalize instead
        // of storing as a diff
        canStoreDiff = false;
      }

      if (RangeApi.isExpanded(innerTargetRange2)) {
        if (
          canStoreDiff &&
          PathApi.equals(
            innerTargetRange2.anchor.path,
            innerTargetRange2.focus.path
          )
        ) {
          const point = {
            path: innerTargetRange2.anchor.path,
            offset: start.offset,
          };
          const range = editorRange(editor, point, point);
          handleUserSelect(range);

          storeDiff(innerTargetRange2.anchor.path, {
            text: '',
            end: end.offset,
            start: start.offset,
          });
          return null;
        }

        const command = commandForTargetRange();
        if (command) {
          scheduleCommand(command, {
            at: innerTargetRange2,
            rebuildsLine: nonSyncOrProposingRebuild,
          });
        }
        return null;
      }
    }

    switch (type) {
      case 'deleteByDrag': {
        return null;
      }
      case 'deleteContent':
      case 'deleteContentForward': {
        const { anchor } = innerTargetRange2;
        if (canStoreDiff && RangeApi.isCollapsed(innerTargetRange2)) {
          const targetNode = NodeApi.leaf(editor, anchor.path);

          if (anchor.offset < targetNode.text.length) {
            storeDiff(anchor.path, {
              text: '',
              start: anchor.offset,
              end: anchor.offset + 1,
            });
            return null;
          }
        }

        const command = commandForTargetRange();
        if (command) {
          scheduleCommand(command, {
            at: innerTargetRange2,
            rebuildsLine: nonSyncOrProposingRebuild,
          });
        }
        return null;
      }

      case 'deleteContentBackward': {
        const { anchor } = innerTargetRange2;

        // If we have a mismatch between the native and Plite selection being collapsed
        // we are most likely deleting a zero-width placeholder and thus should perform it
        // as an action to ensure correct behavior (mostly happens with mark placeholders)
        const nativeCollapsed = isDOMSelection(nativeTargetRange)
          ? nativeTargetRange.isCollapsed
          : !!nativeTargetRange?.collapsed;

        if (
          canStoreDiff &&
          nativeCollapsed &&
          RangeApi.isCollapsed(innerTargetRange2) &&
          anchor.offset > 0
        ) {
          storeDiff(anchor.path, {
            text: '',
            start: anchor.offset - 1,
            end: anchor.offset,
          });
          return null;
        }

        const command = commandForTargetRange();
        if (command) {
          scheduleCommand(command, {
            at: innerTargetRange2,
            rebuildsLine: nonSyncOrProposingRebuild,
          });
        }
        return null;
      }

      case 'deleteByComposition':
      case 'deleteByCut':
      case 'deleteEntireSoftLine':
      case 'deleteHardLineBackward':
      case 'deleteSoftLineBackward':
      case 'deleteHardLineForward':
      case 'deleteSoftLineForward':
      case 'deleteWordBackward':
      case 'deleteWordForward':
      case 'insertLineBreak':
      case 'insertParagraph': {
        const command = commandForTargetRange();
        if (command) {
          scheduleCommand(command, {
            at: innerTargetRange2,
            rebuildsLine: nonSyncOrProposingRebuild,
          });
        }
        return null;
      }

      case 'insertFromDrop':
      case 'insertFromPaste':
      case 'insertFromYank':
      case 'insertReplacementText':
      case 'insertText': {
        let preventedTextInput = false;

        if (isDataTransfer(data)) {
          let preventedDataTransfer = false;

          if (type === 'insertFromPaste' && event.cancelable) {
            // native-override: model owns Android insertFromPaste DataTransfer insertion so Chrome does not duplicate pasted content or mutate read-only inlines
            event.preventDefault();
            preventedDataTransfer = true;
          }
          scheduleCommand(
            { data, kind: 'insert-data' },
            {
              at: innerTargetRange2,
              paste: type === 'insertFromPaste',
              rebuildsLine: !preventedDataTransfer && nonSyncOrProposingRebuild,
            }
          );
          return null;
        }

        const text = data ?? '';

        if (type === 'insertText' && event.cancelable && text.includes('\n')) {
          const pasted = new DataTransfer();

          pasted.setData('text/plain', text);
          scheduleCommand(
            { data: pasted, kind: 'insert-data' },
            { at: innerTargetRange2, paste: true }
          );
          // native-override: cancel multi-line Android insertText clipboard suggestions so model paste owns paragraph splits and read-only refusals
          event.preventDefault();
          flush();
          return null;
        }

        const spansLeaves = !PathApi.equals(
          innerTargetRange2.anchor.path,
          innerTargetRange2.focus.path
        );

        if (spansLeaves && event.cancelable) {
          // native-override: cancel cross-leaf Android text replacement so Chrome does not mutate DOM across leaves or blocks that React owns
          event.preventDefault();
          preventedTextInput = true;
        }

        // If the text includes a newline, split it at newlines and paste each component
        // string, with soft breaks in between each.
        if (text.includes('\n')) {
          scheduleAction(
            () => {
              const parts = text.split('\n');
              parts.forEach((line, i) => {
                if (line) {
                  applyAndroidTextInput(line, type);
                }
                if (i !== parts.length - 1) {
                  applyEditableCommand({
                    command: { kind: 'insert-break', variant: 'soft' },
                    editor,
                  });
                }
              });
            },
            {
              at: innerTargetRange2,
              rebuildsLine:
                !preventedTextInput && (!fromComposition || isProposing),
            }
          );
          if (preventedTextInput) {
            flush();
          }
          return null;
        }

        if (!spansLeaves) {
          const keyTarget =
            (preferRuntimeSelection && readRuntimeSelectionRange(editor)) ||
            innerTargetRange2;

          canStoreDiff &&=
            canStoreDOMTextDiffAtRange(editor, innerTargetRange2) &&
            !caretMarksDifferAt(innerTargetRange2) &&
            !(
              type === 'insertText' &&
              typedTextNeedsInsertTextCommand(editor, keyTarget, text)
            );
          if (!canStoreDiff && event.cancelable) {
            // native-override: cancel single-leaf Android text input when DOM diff sync is unsafe, caret marks differ, or an insertText command transforms the key
            event.preventDefault();
            preventedTextInput = true;
          }

          const [start, end] = RangeApi.edges(innerTargetRange2);

          let diff = {
            start: start.offset,
            end: end.offset,
            text,
          };

          const repairedTextInsertOffset =
            type === 'insertText' && RangeApi.isCollapsed(innerTargetRange2)
              ? getTextInsertRepairOffset(start.path, diff, {
                  trustRuntimeCaret: hasPendingChangesBeforeInput,
                })
              : null;

          if (repairedTextInsertOffset != null) {
            diff = {
              ...diff,
              end: repairedTextInsertOffset,
              start: repairedTextInsertOffset,
            };
          }

          if (type === 'insertText') {
            if (insertPositionHint === null) {
              insertPositionHint = diff;
            } else if (
              insertPositionHint &&
              RangeApi.isCollapsed(innerTargetRange2) &&
              insertPositionHint.end + insertPositionHint.text.length ===
                start.offset
            ) {
              insertPositionHint = {
                ...insertPositionHint,
                text: insertPositionHint.text + text,
              };
            } else if (
              insertPositionHint &&
              RangeApi.isCollapsed(innerTargetRange2) &&
              diff.start === insertPositionHint.start &&
              diff.end === insertPositionHint.start &&
              NodeApi.leaf(editor, start.path).text.slice(
                insertPositionHint.start,
                insertPositionHint.start + insertPositionHint.text.length
              ) === insertPositionHint.text
            ) {
              const remappedOffset =
                insertPositionHint.start + insertPositionHint.text.length;

              diff = {
                ...diff,
                end: remappedOffset,
                start: remappedOffset,
              };
              insertPositionHint = {
                ...insertPositionHint,
                text: insertPositionHint.text + text,
              };
            } else {
              insertPositionHint = false;
            }
          } else {
            insertPositionHint = false;
          }

          if (canStoreDiff) {
            const currentSelection = readRuntimeSelectionRange(editor);
            storeDiff(start.path, diff, type);

            if (currentSelection) {
              const newPoint = {
                path: start.path,
                offset: diff.start + text.length,
              };

              scheduleAction(() => {}, {
                at: newPoint,
                preserveInsertPositionHint: true,
              });
            }
            return null;
          }
        }

        scheduleCommand(
          { kind: 'insert-text', text },
          {
            at: cloneRange(
              resolvedTarget ??
                (canStoreDiff || RangeApi.isExpanded(innerTargetRange2)
                  ? innerTargetRange2
                  : (readRuntimeSelectionRange(editor) ?? innerTargetRange2))
            ),
            inputType: type,
            rebuildsLine:
              !preventedTextInput && (!fromComposition || isProposing),
          }
        );
        if (preventedTextInput) {
          flush();
        }
        return null;
      }
      default: {
        return null;
      }
    }
  };

  const hasPendingAction = () => pendingAction !== null;

  const hasPendingDiffs = () => pendingDiffs.length > 0;

  const hasPendingChanges = () => hasPendingAction() || hasPendingDiffs();

  const isFlushing = () => flushing;

  const handleCommit = (commit: EditorCommit) => {
    const viewRoot = editor.read.view.root();

    if (
      !commit.changes.empty &&
      (pendingDiffs.length > 0 ||
        pendingSelection !== null ||
        pendingAction?.at)
    ) {
      const changeContext: PendingDocumentChange = {
        after: getEditorCommitValue(commit, 'after'),
        before: getEditorCommitValue(commit, 'before'),
        change: commit.changes,
      };
      const previousDiffs = pendingDiffs;
      const remainingDiffs =
        replayingDiffId === null
          ? pendingDiffs
          : pendingDiffs.filter(({ id }) => id !== replayingDiffId);

      if (pendingDiffs.length > 0) {
        pendingDiffs = remainingDiffs
          .map((textDiff) => transformTextDiff(textDiff, changeContext, editor))
          .filter((textDiff): textDiff is TextDiff => textDiff !== null);
      }

      if (pendingSelection) {
        pendingSelection = transformPendingRange(
          editor,
          pendingSelection,
          changeContext,
          previousDiffs,
          pendingDiffs
        );
      }

      if (pendingAction?.at) {
        const at = LocationApi.isPoint(pendingAction.at)
          ? transformPendingPoint(
              editor,
              pendingAction.at,
              changeContext,
              previousDiffs,
              pendingDiffs
            )
          : transformPendingRange(
              editor,
              pendingAction.at,
              changeContext,
              previousDiffs,
              pendingDiffs
            );

        pendingAction = at ? { ...pendingAction, at } : null;
      }
    }

    if (!replayingOwnCommit && commit.changed.has('text', viewRoot)) {
      pendingSelection = null;
    }

    if (commit.changed.has('marks', viewRoot)) {
      scheduleFlush();

      if (
        !EDITOR_TO_PENDING_INSERTION_MARKS.get(editor) &&
        pendingDiffs.length > 0
      ) {
        EDITOR_TO_PENDING_INSERTION_MARKS.set(editor, null);
      }
      EDITOR_TO_USER_MARKS.delete(editor);
    }
  };

  const handleUserSelect = (range: Range | null) => {
    pendingSelection = range;

    cancelSelectionFlush?.();
    cancelSelectionFlush = null;

    const selection = readRuntimeSelectionRange(editor);
    if (!range) {
      return;
    }

    const pathChanged =
      !selection || !PathApi.equals(selection.anchor.path, range.anchor.path);
    const parentPathChanged =
      !selection ||
      !PathApi.equals(
        selection.anchor.path.slice(0, -1),
        range.anchor.path.slice(0, -1)
      );

    if ((pathChanged && insertPositionHint) || parentPathChanged) {
      insertPositionHint = false;
    }

    if (pathChanged || hasPendingDiffs()) {
      cancelSelectionFlush = scheduleTask(
        'model',
        'android-selection-flush',
        flush,
        {
          delay: FLUSH_DELAY,
          key: 'android-selection-flush',
          timing: 'timeout',
        }
      );
    }
  };

  const handleInput = (target?: DOMInputRepairTarget | null) => {
    if (target?.insert) {
      const pendingDiff = pendingDiffs.findLast(
        (candidate) =>
          PathApi.equals(candidate.path, target.path) &&
          candidate.diff.start === candidate.diff.end &&
          candidate.diff.text === target.insert?.text
      );

      if (pendingDiff && pendingDiffs.length === 1) {
        // The verified root receipt owns this insert. A stored insert diff is
        // paired only with the no-op caret action scheduled above.
        pendingDiffs = [];
        diffTargets.clear();
        pendingAction = null;
        insertPositionHint = false;
        updatePlaceholderVisibility();

        cancelActionFlush?.();
        cancelActionFlush = null;

        return false;
      }
    }

    const ownsInput = hasPendingChanges();

    if (!ownsInput) {
      return false;
    }

    const shouldFlushPendingDiffs =
      hasPendingDiffs() &&
      !ReactEditor.isComposing(editor) &&
      (getSelectionSource(inputController.state) !== 'dom-current' ||
        getSelectionChangeOrigin(inputController.state) === 'repair-induced');

    if (hasPendingAction() || shouldFlushPendingDiffs) {
      flush();
    }

    return true;
  };

  const handleBlur = () => {
    ctrlZChord.ctrlHeld = false;
    resetCtrlZChord(false);
  };

  const handleKeyDownCapture = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Control') {
      if (!ctrlZChord.ctrlHeld) {
        ctrlZChord.ctrlHeld = true;
        resetCtrlZChord(true);
      }
      return;
    }
    if (!ctrlZChord.ctrlHeld) {
      resetCtrlZChord(false);
      return;
    }
    if (event.key === 'Unidentified') {
      ctrlZChord.sawImeKey = true;
    } else {
      ctrlZChord.hadNativeCtrlKey = true;
      ctrlZChord.historyBefore = null;
      ctrlZChord.imeEdits = 0;
    }
  };

  const handleKeyUpCapture = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Control') {
      ctrlZChord.ctrlHeld = false;
      return;
    }
    if (event.key === 'Unidentified') {
      return;
    }

    const isZKey =
      (typeof event.key === 'string' && event.key.toLowerCase() === 'z') ||
      event.code === 'KeyZ';

    if (
      isZKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !ctrlZChord.hadNativeCtrlKey &&
      ctrlZChord.imeEdits > 0 &&
      ctrlZChord.historyBefore !== null &&
      canGuardCtrlZHistory()
    ) {
      const { historyBefore } = ctrlZChord;
      const expectedUndos = historyBefore.undos.length;
      let reverted = 0;

      while (
        reverted < ctrlZChord.imeEdits &&
        (historyAccessor.read.history?.().undos.length ?? 0) > expectedUndos
      ) {
        historyAccessor.api.history?.undo();
        reverted += 1;
      }

      historyAccessor.update((tx) => {
        tx.history?.restore(historyBefore);
      });

      if (historyBefore.undos.length > 0) {
        if (dispatchUndo) {
          dispatchUndo();
        } else {
          historyAccessor.api.history?.undo();
        }
      }
    }

    resetCtrlZChord(ctrlZChord.ctrlHeld);
  };

  const handleKeyDown = (_: React.KeyboardEvent) => {
    // COMPAT: Swiftkey closes the keyboard when typing inside a empty node
    // directly next to a non-contenteditable element (= the placeholder).
    // The only event fired soon enough for us to allow hiding the placeholder
    // without swiftkey picking it up is the keydown event, so we have to hide it
    // here. See https://github.com/ianstormtaylor/slate/pull/4988#issuecomment-1201050535
    if (!hasPendingDiffs()) {
      updatePlaceholderVisibility(true);
      cancelPlaceholderVisibility?.();
      cancelPlaceholderVisibility = scheduleTask(
        'dom-write',
        'android-placeholder-visibility',
        () => {
          cancelPlaceholderVisibility = null;
          updatePlaceholderVisibility();
        },
        {
          key: 'android-placeholder-visibility',
          timing: 'timeout',
        }
      );
    }
  };

  const scheduleFlush = () => {
    if (!hasPendingAction()) {
      cancelActionFlush?.();
      cancelActionFlush = scheduleTask('model', 'android-action-flush', flush, {
        key: 'android-action-flush',
        timing: 'timeout',
      });
    }
  };

  const handleDomMutations = (mutations: MutationRecord[]) => {
    if (
      hasPendingDiffs() ||
      hasPendingAction() ||
      hasAndroidComposition(inputController)
    ) {
      return;
    }

    if (!receivedUserInput.current) {
      return;
    }

    if (
      mutations.some(
        (mutation) =>
          !isDOMSyncMutation(mutation) &&
          isTrackedMutation(editor, mutation, mutations)
      )
    ) {
      // Cause a re-render to restore the dom state if we encounter tracked mutations without
      // a corresponding pending action.
      forceRender?.();
    }
  };

  return {
    flush,
    prepareDOMTeardown,
    scheduleFlush,

    hasPendingDiffs,
    hasPendingAction,
    hasPendingChanges,

    isFlushing,

    handleBlur,
    handleCommit,
    handleUserSelect,
    handleDOMBeforeInput,
    handleKeyDown,
    handleKeyDownCapture,
    handleKeyUpCapture,

    handleDomMutations,
    handleInput,
  };
}
