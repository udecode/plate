import {
  type Anchor,
  type NodeKey,
  type Path,
  type Range,
  RangeApi,
} from '../..';
import { lazyRootOf } from '../../core/change/lazy-root';
import { setEditorCompositionPending } from '../../core/public-state';
import { getPlacementGeneration, placedSince } from '../../core/view-carets';
import { containsShadowAware, type DOMElement, getSelection } from '../../dom';
import {
  canWriteEditableDOMSelection,
  clearEditableDOMSelection,
  DOMRootRuntime,
  type DOMPhaseScheduler,
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_USER_MARKS,
  type EditableDOMSelectionClearPolicy,
  type EditableDOMSelectionWritePolicy,
  writeEditableDOMSelection,
} from '../../dom/internal';
import {
  isSelectionOwnedByEditable,
  readEditableDOMSelectionPoints,
  shouldClearEditableDOMSelection,
} from '../../dom/plugin/dom-root-runtime';
import {
  type DOMSelectionPoints,
  isDOMSelectionWriteEcho,
  sameDOMSelectionPoints,
} from '../../dom/utils/selection-writes';
import type { OpenedInput } from '../../dom/utils/weak-maps';
import { createNativeGroupingId } from './input-history';
import {
  type AnyEditor,
  type getEditorCurrentMarks,
  setEditorMarks,
} from './runtime-editor-api';
import { claimPageSelection } from './unread-press';

type DOMInputRuntime = DOMRootRuntime['domInputRuntime'];

const EDITABLE_INPUT_RUNTIME = Symbol('editable-input-runtime');

export type InputIntent =
  | 'clipboard'
  | 'composition'
  | 'delete'
  | 'history'
  | 'insert-break'
  | 'internal-control'
  | 'model-selection-move'
  | 'native-selection-move'
  | 'viewport-selection'
  | 'text-insert';

export type SelectionSource =
  | 'app-owned'
  | 'composition-owned'
  | 'dom-current'
  | 'internal-control'
  | 'model-owned'
  | 'viewport-backed'
  | 'unknown';

export type SelectionChangeOrigin =
  | 'browser-handle'
  | 'native-user'
  | 'programmatic-export'
  | 'repair-induced'
  | 'unknown';

export type ModelSelectionPreferenceReason =
  | 'browser-handle'
  | 'composition'
  | 'internal-control'
  | 'model-command'
  | 'native-selection'
  | 'decoration-refresh'
  | 'programmatic-export'
  | 'repair-induced'
  | 'viewport-backed'
  | 'unknown';

export type ModelSelectionPreference = {
  preferModelSelection: boolean;
  reason: ModelSelectionPreferenceReason;
  selectionSource: SelectionSource;
};

export type EditableSelectionSourceTransition = {
  preferModelSelection: boolean;
  reason:
    | 'internal-control'
    | 'model-command'
    | 'native-selection-move'
    | 'decoration-refresh'
    | 'repair-induced'
    | 'unknown-selection';
  selectionSource: SelectionSource;
};

export type PendingCompositionInput = Readonly<{
  commit: (
    fallbackSelection: Range | null,
    options: Readonly<{ publish: boolean }>
  ) => boolean;
  complete: () => void;
  data: string;
  discard: () => void;
  inputType: 'insertFromComposition' | 'insertText';
}>;

export type PendingCompositionEnd =
  | Readonly<{
      cancel: () => void;
      ownership: 'external';
      phase: 'end-pending';
    }>
  | Readonly<{
      cancel: () => void;
      flush: (options?: Readonly<{ publish?: boolean }>) => boolean;
      ownership: 'editor';
      phase: 'end-pending' | 'input-claimed';
      replaceWithInput: (input: PendingCompositionInput) => boolean;
    }>
  | Readonly<{
      cancel: () => void;
      data: string;
      inputTypes: ReadonlyArray<'insertFromComposition' | 'insertText'>;
      ownership: 'settled';
      phase: 'settled';
    }>;

export type CompositionReceipt = Readonly<{
  editor: AnyEditor;
  status: 'cancelled' | 'committed' | 'pending';
}>;

export type SelectionAuthority =
  | Readonly<{
      kind: 'dom';
      origin: SelectionChangeOrigin | null;
      reason: 'native-selection' | 'unknown' | null;
      selectionSource: 'composition-owned' | 'dom-current' | 'unknown';
      textInputGuard: number;
    }>
  | Readonly<{
      kind: 'model';
      origin: SelectionChangeOrigin | null;
      reason: ModelSelectionPreferenceReason;
      selectionSource: Exclude<SelectionSource, 'dom-current' | 'unknown'>;
      textInputGuard: number;
    }>;

export type ActiveSelectionExport = Readonly<{
  origin: 'browser-handle' | 'programmatic-export' | 'repair-induced';
  token: number;
}>;

export type UserGestureStamp = Readonly<{
  document: unknown;
  receipt: number;
  timestamp: number;
}>;

export type NativeMoveHold = Readonly<{ receipt: number }>;

export type PendingDOMSelectionImport = Readonly<{
  document?: unknown;
  fromUserGesture: boolean;
  receipt: number;
  seq: number;
}>;

export type DeferredSelectionHoldMode = 'any' | 'gesture';

export type DeferredSelectionWriteStatus = 'hold' | 'ready' | 'superseded';

export type ParkedExport = Readonly<{
  breaks: number;
  points: DOMSelectionPoints | null;
}>;

export type HiddenAnchorPress = Readonly<{
  detach: () => void;
  receipt: number;
}>;

export type ClearedNodeSelectionState = Readonly<{
  lastUserGesture: UserGestureStamp | null;
  selectionChangeSeq: number;
}>;

export type AndroidCompositionSegment = Readonly<{
  end: number;
  key: NodeKey;
  start: number;
}>;

export type AndroidCompositionDOMPlacement = Readonly<{
  element: Element;
  next: ChildNode | null;
  parent: ParentNode;
}>;

export type AndroidCompositionLine = Readonly<{
  element: Element;
  key: NodeKey;
  placements: readonly AndroidCompositionDOMPlacement[];
}>;

export type AndroidCompositionKeyedPoint = Readonly<{
  key: NodeKey;
  offset: number;
}>;

export type AndroidCompositionBase = Readonly<{
  backward: boolean;
  end: AndroidCompositionKeyedPoint;
  from: number;
  lineKey: NodeKey;
  lines: readonly AndroidCompositionLine[];
  marks: ReturnType<typeof getEditorCurrentMarks>;
  nodes: ReadonlySet<Text>;
  seesPartOfRange: boolean;
  segments: readonly AndroidCompositionSegment[];
  start: AndroidCompositionKeyedPoint;
  target: Anchor<Range>;
  text: string;
  to: number;
}>;

export type AndroidCompositionRun = {
  base: AndroidCompositionBase;
  cancelEnd: (() => void) | null;
  inputTarget: OpenedInput;
  marks: AndroidCompositionBase['marks'];
  release: () => void;
  setComposing: (composing: boolean) => void;
  text: string | null | undefined;
};

export type AndroidCrossBlockDOMSnapshot = {
  cancelTimeout: (() => void) | null;
  lines: readonly AndroidCompositionLine[];
  releaseCommit: () => void;
};

type AndroidCompositionLineRebuild = {
  pending: Set<() => void>;
  rebuildLine: (lineKey: NodeKey) => void;
  runOwnedDOMMutation: (callback: () => void) => void;
};

export type AndroidCompositionControllerState = {
  cancelCaretScroll: (() => void) | null;
  crossBlockSnapshot: AndroidCrossBlockDOMSnapshot | null;
  lineRebuild: AndroidCompositionLineRebuild | null;
  run: AndroidCompositionRun | null;
};

export type EditableInputControllerState = {
  activeIntent: InputIntent | null;
  activeSelectionExport: ActiveSelectionExport | null;
  androidComposition?: AndroidCompositionControllerState | null;
  clearedNodeSelectionState: ClearedNodeSelectionState | null;
  compositionReceipt: CompositionReceipt | null;
  readonly compositionSession: {
    modelCommitted: boolean;
    text: string | null;
  } | null;
  draggedBlock: boolean;
  draggedRange: Range | null;
  exportTokenSeq: number;
  hiddenAnchorPress: HiddenAnchorPress | null;
  compositionTarget?: OpenedInput;
  isComposing: boolean;
  isDraggingInternally: boolean;
  isNativeSelectionDragActive: boolean;
  isProjectingSelection: boolean;
  isReplayingAndroidCommand: boolean;
  lastTouchPointerDownTimestamp: number | null;
  lastUserGesture: UserGestureStamp | null;
  latestElement: DOMElement | null;
  nativeMoveHold: NativeMoveHold | null;
  nonMousePress: {
    claimed: boolean;
    startSelection: DOMSelectionPoints | null;
  } | null;
  outsideFocusBoundarySettleUntil: number;
  parkedExport: ParkedExport | null;
  pendingDOMSelectionImport: PendingDOMSelectionImport | null;
  pendingCompositionEnd: PendingCompositionEnd | null;
  pendingRootDOMInput?: {
    data: string | null;
    handled: boolean;
    inputType: string;
    target: DOMInputRepairTarget | null;
  } | null;
  pendingNativeTextInputRepairSuppressedDOMSelection?: boolean;
  pendingNativeTextInputRepairOffset?: number | null;
  pendingNativeTextInputRepairPathKey?: string | null;
  plainPasteShortcut?: boolean;
  recentTextInputRepairEcho?: {
    expiresAt: number;
    pathKey: string;
    selectionOffset: number;
    text: string;
  } | null;
  selectionAuthority: SelectionAuthority;
  selectionChangeSeq: number;
  syncSelectionRepairId: number;
  textInputOwnership?: 'model' | 'native' | null;
};

export type DOMInputRepairTarget = {
  insert?: {
    offset: number;
    text: string;
  };
  path: Path;
  preferCapturedInsert?: boolean;
  selectionOffset: number;
  text: string;
};

export type RepairDOMInput = (
  nativeInput: {
    data: string | null;
    inputType: string;
    target?: DOMInputRepairTarget | null;
  },
  rootElement: HTMLElement
) => void;

export type EditableInputController = {
  domInputRuntime: DOMInputRuntime;
  nativeHistoryOrigin: number;
  scheduleTask?: DOMPhaseScheduler['schedule'];
  state: EditableInputControllerState;
};

type EditableInputControllerInput = Omit<
  EditableInputController,
  'domInputRuntime' | 'nativeHistoryOrigin'
> & {
  domInputRuntime?: DOMInputRuntime;
};

type RuntimeBackedEditableInputControllerState =
  EditableInputControllerState & {
    [EDITABLE_INPUT_RUNTIME]?: DOMInputRuntime;
  };

const bindEditableInputRuntimeState = (
  state: EditableInputControllerState,
  domInputRuntime: DOMInputRuntime
) => {
  const runtimeState = state as RuntimeBackedEditableInputControllerState;

  if (runtimeState[EDITABLE_INPUT_RUNTIME] === domInputRuntime) return state;

  domInputRuntime.setPendingCompositionEnd(state.pendingCompositionEnd);
  domInputRuntime.nativeInputState.pendingInput =
    state.pendingRootDOMInput ?? null;
  domInputRuntime.nativeInputState.pendingRepairOffset =
    state.pendingNativeTextInputRepairOffset ?? null;
  domInputRuntime.nativeInputState.pendingRepairPathKey =
    state.pendingNativeTextInputRepairPathKey ?? null;
  domInputRuntime.nativeInputState.recentRepairEcho =
    state.recentTextInputRepairEcho ?? null;
  domInputRuntime.nativeInputState.suppressedDOMSelection =
    state.pendingNativeTextInputRepairSuppressedDOMSelection ?? false;

  Object.defineProperties(state, {
    [EDITABLE_INPUT_RUNTIME]: {
      configurable: true,
      value: domInputRuntime,
    },
    compositionSession: {
      configurable: true,
      enumerable: true,
      get: () => domInputRuntime.compositionSession,
    },
    pendingCompositionEnd: {
      configurable: true,
      enumerable: true,
      get: () =>
        domInputRuntime.getPendingCompositionEnd() as PendingCompositionEnd | null,
      set: (pending) => {
        domInputRuntime.setPendingCompositionEnd(pending);
      },
    },
    pendingNativeTextInputRepairOffset: {
      configurable: true,
      enumerable: true,
      get: () => domInputRuntime.nativeInputState.pendingRepairOffset,
      set: (offset) => {
        domInputRuntime.nativeInputState.pendingRepairOffset = offset;
      },
    },
    pendingNativeTextInputRepairPathKey: {
      configurable: true,
      enumerable: true,
      get: () => domInputRuntime.nativeInputState.pendingRepairPathKey,
      set: (pathKey) => {
        domInputRuntime.nativeInputState.pendingRepairPathKey = pathKey;
      },
    },
    pendingNativeTextInputRepairSuppressedDOMSelection: {
      configurable: true,
      enumerable: true,
      get: () => domInputRuntime.nativeInputState.suppressedDOMSelection,
      set: (suppressed) => {
        domInputRuntime.nativeInputState.suppressedDOMSelection =
          suppressed ?? false;
      },
    },
    pendingRootDOMInput: {
      configurable: true,
      enumerable: true,
      get: () =>
        domInputRuntime.nativeInputState
          .pendingInput as EditableInputControllerState['pendingRootDOMInput'],
      set: (pending) => {
        domInputRuntime.nativeInputState.pendingInput = pending ?? null;
      },
    },
    recentTextInputRepairEcho: {
      configurable: true,
      enumerable: true,
      get: () => domInputRuntime.nativeInputState.recentRepairEcho,
      set: (echo) => {
        domInputRuntime.nativeInputState.recentRepairEcho = echo ?? null;
      },
    },
  });

  return state;
};

const INITIAL_SELECTION_AUTHORITY: SelectionAuthority = Object.freeze({
  kind: 'dom',
  origin: null,
  reason: null,
  selectionSource: 'unknown',
  textInputGuard: 0,
});

export const createEditableInputControllerState = (
  domInputRuntime: DOMInputRuntime = DOMRootRuntime.createDetachedInputRuntime()
): EditableInputControllerState =>
  bindEditableInputRuntimeState(
    {
      activeIntent: null,
      activeSelectionExport: null,
      androidComposition: null,
      clearedNodeSelectionState: null,
      compositionReceipt: null,
      compositionSession: null,
      draggedBlock: false,
      draggedRange: null,
      exportTokenSeq: 0,
      hiddenAnchorPress: null,
      isComposing: false,
      isDraggingInternally: false,
      isNativeSelectionDragActive: false,
      isProjectingSelection: false,
      isReplayingAndroidCommand: false,
      lastTouchPointerDownTimestamp: null,
      lastUserGesture: null,
      latestElement: null,
      nativeMoveHold: null,
      nonMousePress: null,
      outsideFocusBoundarySettleUntil: 0,
      parkedExport: null,
      pendingDOMSelectionImport: null,
      pendingCompositionEnd: null,
      pendingRootDOMInput: null,
      pendingNativeTextInputRepairSuppressedDOMSelection: false,
      pendingNativeTextInputRepairOffset: null,
      pendingNativeTextInputRepairPathKey: null,
      recentTextInputRepairEcho: null,
      selectionAuthority: INITIAL_SELECTION_AUTHORITY,
      selectionChangeSeq: 0,
      syncSelectionRepairId: 0,
      textInputOwnership: null,
    },
    domInputRuntime
  );

export const isModelSelectionPreferred = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>
) => state.selectionAuthority.kind === 'model';

export const getSelectionSource = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>
): SelectionSource => state.selectionAuthority.selectionSource;

export const getSelectionChangeOrigin = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>
): SelectionChangeOrigin | null => state.selectionAuthority.origin;

export const getModelOwnedTextInputGuard = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>
) => state.selectionAuthority.textInputGuard;

export const getModelSelectionPreference = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>
): ModelSelectionPreference | null => {
  const { selectionAuthority } = state;

  if (selectionAuthority.kind === 'model') {
    return {
      preferModelSelection: true,
      reason: selectionAuthority.reason,
      selectionSource: selectionAuthority.selectionSource,
    };
  }

  return selectionAuthority.reason
    ? {
        preferModelSelection: false,
        reason: selectionAuthority.reason,
        selectionSource: selectionAuthority.selectionSource,
      }
    : null;
};

export const isEditableSelectionExportActive = (
  state: Pick<EditableInputControllerState, 'activeSelectionExport'>
) => state.activeSelectionExport !== null;

export const setEditableSelectionOrigin = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>,
  origin: SelectionChangeOrigin | null
) => {
  state.selectionAuthority = {
    ...state.selectionAuthority,
    origin,
  };
};

export const setEditableCompositionSelectionSource = (
  state: Pick<EditableInputControllerState, 'selectionAuthority'>,
  composing: boolean
) => {
  if (composing) {
    state.selectionAuthority = {
      ...state.selectionAuthority,
      selectionSource: 'composition-owned',
    };
    return;
  }

  if (state.selectionAuthority.selectionSource === 'composition-owned') {
    state.selectionAuthority = {
      kind: 'dom',
      origin: state.selectionAuthority.origin,
      reason:
        state.selectionAuthority.kind === 'dom'
          ? state.selectionAuthority.reason
          : null,
      selectionSource: 'unknown',
      textInputGuard: state.selectionAuthority.textInputGuard,
    };
  }
};

export const clearModelOwnedTextInputGuard = (
  inputController: EditableInputController
) => {
  if (inputController.state.selectionAuthority.textInputGuard === 0) return;

  inputController.state.selectionAuthority = {
    ...inputController.state.selectionAuthority,
    textInputGuard: 0,
  };
};

export const beginEditableCompositionSession = (
  inputController: EditableInputController,
  {
    historyMergePending = false,
    nativeAnchor = null,
    ownerAfterDeletion = false,
  }: {
    historyMergePending?: boolean;
    nativeAnchor?: unknown;
    ownerAfterDeletion?: boolean;
  } = {}
) => {
  inputController.domInputRuntime.beginComposition({
    anchor: nativeAnchor,
    historyCompositionId: createNativeGroupingId(),
    historyMerge: historyMergePending,
    ownerAfterDeletion,
  });
};

const resolveCompositionReceipt = (
  inputController: EditableInputController,
  status: 'cancelled' | 'committed'
) => {
  const receipt = inputController.state.compositionReceipt;

  if (receipt?.status !== 'pending') return false;
  inputController.state.compositionReceipt = { editor: receipt.editor, status };
  if (status === 'cancelled') {
    setEditorCompositionPending(receipt.editor, inputController, false);
  }
  return true;
};

export const openCompositionReceipt = (
  editor: AnyEditor,
  inputController: EditableInputController
) => {
  const previous = inputController.state.compositionReceipt;

  inputController.state.compositionReceipt = { editor, status: 'pending' };
  if (previous?.status === 'pending' && previous.editor !== editor) {
    setEditorCompositionPending(previous.editor, inputController, false);
  }
  setEditorCompositionPending(editor, inputController, true);
};

const claimCompositionReceipt = (
  inputController: EditableInputController | undefined
) => {
  if (!inputController?.state.compositionReceipt) return true;

  return resolveCompositionReceipt(inputController, 'committed');
};

export const commitUnderCompositionReceipt = <T>(
  inputController: EditableInputController | undefined,
  commit: (claimed: boolean) => T
): T => {
  const receipt = inputController?.state.compositionReceipt;
  const claimed = claimCompositionReceipt(inputController);

  try {
    return commit(claimed);
  } finally {
    if (claimed && inputController && receipt) {
      setEditorCompositionPending(receipt.editor, inputController, false);
    }
  }
};

export const replayAsAndroidCommand = (
  inputController: EditableInputController,
  replay: () => void
) => {
  const replaying = inputController.state.isReplayingAndroidCommand;

  inputController.state.isReplayingAndroidCommand = true;
  try {
    replay();
  } finally {
    inputController.state.isReplayingAndroidCommand = replaying;
  }
};

export const cancelCompositionReceipt = (
  inputController: EditableInputController
) => {
  resolveCompositionReceipt(inputController, 'cancelled');
};

export const hasCommittedCompositionReceipt = (
  inputController: EditableInputController
) => inputController.state.compositionReceipt?.status === 'committed';

export const shouldMergeEditableCompositionHistory = (
  inputController: EditableInputController
) => inputController.domInputRuntime.compositionEpoch?.historyMerge === true;

export const getEditableNativeGroupingInput = (
  inputController: EditableInputController,
  composition = inputController.state.compositionSession !== null,
  compositionId?: number
) => {
  const resolvedCompositionId =
    compositionId ??
    inputController.domInputRuntime.compositionEpoch?.historyCompositionId;

  return {
    origin: inputController.nativeHistoryOrigin,
    ...(composition && resolvedCompositionId !== undefined
      ? { composition: resolvedCompositionId }
      : {}),
  };
};

export const markEditableCompositionModelCommitted = (
  inputController: EditableInputController
) => {
  inputController.domInputRuntime.markCompositionModelCommitted();
};

export const runTrackedEditableCompositionMutation = <T>({
  callback,
  editor,
  inputController,
}: {
  callback: () => T;
  editor: AnyEditor;
  inputController: EditableInputController;
}) => {
  if (!inputController.state.compositionSession) {
    return { committed: false, result: callback() };
  }

  const childrenBefore = editor.read((state) => state.children());
  const recordCommit = () => {
    const committed =
      editor.read((state) => state.children()) !== childrenBefore;

    if (committed) markEditableCompositionModelCommitted(inputController);

    return committed;
  };

  try {
    const result = callback();

    return { committed: recordCommit(), result };
  } catch (error) {
    recordCommit();
    throw error;
  }
};

export const recordEditableCompositionText = (
  inputController: EditableInputController,
  text: string
) => {
  inputController.domInputRuntime.recordCompositionText(text);
};

export const captureEditableCompositionRuntimeMarks = (editor: AnyEditor) => ({
  hadPendingInsertionMarks: EDITOR_TO_PENDING_INSERTION_MARKS.has(editor),
  hadUserMarks: EDITOR_TO_USER_MARKS.has(editor),
  pendingInsertionMarks: EDITOR_TO_PENDING_INSERTION_MARKS.get(editor),
  userMarks: EDITOR_TO_USER_MARKS.get(editor),
});

export const restoreEditableCompositionRuntimeMarks = (
  editor: AnyEditor,
  snapshot: ReturnType<typeof captureEditableCompositionRuntimeMarks>
) => {
  if (
    snapshot.hadPendingInsertionMarks &&
    snapshot.pendingInsertionMarks !== undefined
  ) {
    EDITOR_TO_PENDING_INSERTION_MARKS.set(
      editor,
      snapshot.pendingInsertionMarks
    );
  } else {
    EDITOR_TO_PENDING_INSERTION_MARKS.delete(editor);
  }
  if (snapshot.hadUserMarks && snapshot.userMarks !== undefined) {
    EDITOR_TO_USER_MARKS.set(editor, snapshot.userMarks);
  } else {
    EDITOR_TO_USER_MARKS.delete(editor);
  }
};

export const clearEditableCompositionRuntimeState = (editor: AnyEditor) => {
  EDITOR_TO_PENDING_INSERTION_MARKS.delete(editor);
  const userMarks = EDITOR_TO_USER_MARKS.get(editor);

  EDITOR_TO_USER_MARKS.delete(editor);
  if (userMarks === undefined) return;

  const selection = editor.read((state) => state.selection());

  setEditorMarks(
    editor,
    userMarks === null || (selection && RangeApi.isCollapsed(selection))
      ? userMarks
      : null
  );
};

export const getEditableInputTimestamp = () =>
  globalThis.performance?.now?.() ?? Date.now();

const USER_GESTURE_FRESHNESS_MS = 500;

export type ModelStamp = Readonly<{ document: unknown; placement: number }>;

/**
 * Identity token for the current document and placement generation without
 * materializing lazy root arrays on hot keydown and selectionchange paths.
 */
export const readModelStamp = (editor: AnyEditor): ModelStamp => {
  const snapshot = editor.read.runtime.snapshot();

  return {
    document: lazyRootOf(snapshot, 'children') ?? snapshot.children,
    placement: getPlacementGeneration(editor),
  };
};

export const recordEditableUserGesture = (
  inputController: EditableInputController,
  editor: AnyEditor,
  timestamp = getEditableInputTimestamp()
) => {
  const stamp = readModelStamp(editor);

  inputController.state.lastUserGesture = {
    document: stamp.document,
    receipt: stamp.placement,
    timestamp,
  };
};

export const clearEditableUserGesture = (
  inputController: EditableInputController
) => {
  inputController.state.lastUserGesture = null;
};

export const isFreshEditableUserGesture = (
  state: Partial<
    Pick<
      EditableInputControllerState,
      | 'hiddenAnchorPress'
      | 'isDraggingInternally'
      | 'isNativeSelectionDragActive'
      | 'lastUserGesture'
      | 'nativeMoveHold'
    >
  >,
  editor: AnyEditor,
  timestamp = getEditableInputTimestamp()
) => {
  if (state.isDraggingInternally || state.isNativeSelectionDragActive) {
    return true;
  }
  if (
    state.nativeMoveHold &&
    !placedSince(editor, state.nativeMoveHold.receipt)
  ) {
    return true;
  }
  if (
    state.hiddenAnchorPress &&
    !placedSince(editor, state.hiddenAnchorPress.receipt)
  ) {
    return true;
  }

  const gesture = state.lastUserGesture;

  if (
    !gesture ||
    placedSince(editor, gesture.receipt) ||
    gesture.document !== readModelStamp(editor).document
  ) {
    return false;
  }

  const elapsed = timestamp - gesture.timestamp;

  return elapsed >= 0 && elapsed <= USER_GESTURE_FRESHNESS_MS;
};

export const recordEditableInputIntent = (
  inputController: EditableInputController,
  intent: InputIntent | null
) => {
  inputController.state.activeIntent = intent;
  if (intent === 'native-selection-move') {
    inputController.state.recentTextInputRepairEcho = null;
    clearEditablePendingNativeTextInputRepair(inputController);
  }
};

export const recordEditablePlainPasteShortcut = (
  inputController: EditableInputController,
  plainPasteShortcut: boolean
) => {
  inputController.state.plainPasteShortcut = plainPasteShortcut;
};

export const takeEditablePlainPasteShortcut = (
  inputController: EditableInputController
) => {
  const plainPasteShortcut = inputController.state.plainPasteShortcut === true;

  inputController.state.plainPasteShortcut = false;

  return plainPasteShortcut;
};

export const clearEditablePendingNativeTextInputRepair = (
  inputController: EditableInputController
) => {
  inputController.state.pendingNativeTextInputRepairOffset = null;
  inputController.state.pendingNativeTextInputRepairPathKey = null;
};

export const setEditablePendingNativeTextInputRepair = (
  inputController: EditableInputController,
  { offset, pathKey }: { offset: number; pathKey: string }
) => {
  inputController.state.pendingNativeTextInputRepairOffset = offset;
  inputController.state.pendingNativeTextInputRepairPathKey = pathKey;
};

export const clearEditablePendingRootDOMInput = (
  inputController: EditableInputController
) => {
  inputController.state.pendingRootDOMInput = null;
};

/**
 * While a vertical press the browser moves waits for its selection import, no
 * writer may put the old model selection over the browser's move.
 */
export const isSelectionHeldForNativeMove = (
  inputController: EditableInputController,
  editor: AnyEditor,
  editorElement: HTMLElement | null | undefined
) => {
  const hold = inputController.state.nativeMoveHold;

  if (!hold || !editorElement) return false;

  if (placedSince(editor, hold.receipt)) {
    inputController.state.nativeMoveHold = null;
    return false;
  }
  const domSelection = getSelection(
    editorElement.getRootNode() as Document | ShadowRoot
  );

  return isSelectionOwnedByEditable(editorElement, domSelection);
};

export const markPendingDOMSelectionImport = (
  state: Pick<
    EditableInputControllerState,
    'pendingDOMSelectionImport' | 'selectionChangeSeq'
  > &
    Partial<
      Pick<
        EditableInputControllerState,
        | 'hiddenAnchorPress'
        | 'isDraggingInternally'
        | 'isNativeSelectionDragActive'
        | 'lastUserGesture'
        | 'nativeMoveHold'
      >
    >,
  editor: AnyEditor,
  options?: Readonly<{ fromUserGesture?: boolean }>
) => {
  const seq = state.selectionChangeSeq + 1;
  const stamp = readModelStamp(editor);

  state.selectionChangeSeq = seq;
  state.pendingDOMSelectionImport = {
    document: stamp.document,
    fromUserGesture:
      options?.fromUserGesture ?? isFreshEditableUserGesture(state, editor),
    receipt: stamp.placement,
    seq,
  };
};

const armNativeMoveHold = (
  inputController: EditableInputController,
  editor: AnyEditor
) => {
  const stamp = readModelStamp(editor);
  const receipt = stamp.placement;
  const seq = inputController.state.selectionChangeSeq + 1;

  inputController.state.selectionChangeSeq = seq;
  inputController.state.pendingDOMSelectionImport = {
    document: stamp.document,
    fromUserGesture: true,
    receipt,
    seq,
  };
  inputController.state.nativeMoveHold = { receipt };

  return receipt;
};

export const transitionToNativeMove = (
  inputController: EditableInputController,
  editor: AnyEditor
) => {
  recordEditableInputIntent(inputController, 'native-selection-move');

  return armNativeMoveHold(inputController, editor);
};

export const isPendingDOMSelectionImportFresh = (
  inputController: EditableInputController,
  editor: AnyEditor
) => {
  const pending = inputController.state.pendingDOMSelectionImport;

  return !!pending && !placedSince(editor, pending.receipt);
};

export const hasFreshPendingDOMSelectionImport = (
  inputController: EditableInputController,
  editor: AnyEditor
) => {
  const pending = inputController.state.pendingDOMSelectionImport;

  if (!pending) return false;
  if (placedSince(editor, pending.receipt)) {
    inputController.state.pendingDOMSelectionImport = null;
    return false;
  }

  return true;
};

export const readChangedNonMouseLongPressSelection = (
  inputController: EditableInputController,
  editorElement: HTMLElement | null | undefined
): DOMSelectionPoints | null => {
  const press = inputController.state.nonMousePress;

  if (!press || !editorElement) return null;

  const tree = editorElement.getRootNode() as Document | ShadowRoot;
  const points = readEditableDOMSelectionPoints(
    editorElement,
    getSelection(tree)
  );

  if (
    !points ||
    (points.anchor[0] === points.focus[0] &&
      points.anchor[1] === points.focus[1]) ||
    !containsShadowAware(editorElement, points.anchor[0]) ||
    !containsShadowAware(editorElement, points.focus[0]) ||
    isDOMSelectionWriteEcho(tree, points) ||
    (press.startSelection &&
      sameDOMSelectionPoints(points, press.startSelection))
  ) {
    return null;
  }

  return points;
};

/**
 * While a native move or a non-echo DOM selection change inside the editor
 * waits for its import, late settles and caret repairs leave the browser's
 * selection alone. A newer model placement retires older pending imports, and
 * an echo of our own last write passes so WebKit settles can still rewrite a
 * caret placed before its text had a layout box.
 */
export const isSelectionHeldForPendingImport = (
  inputController: EditableInputController,
  editor: AnyEditor,
  editorElement: HTMLElement | null | undefined,
  options?: Readonly<{
    afterSeq?: number;
    holdOn?: DeferredSelectionHoldMode;
  }>
) => {
  if (
    isSelectionHeldForNativeMove(inputController, editor, editorElement) ||
    readChangedNonMouseLongPressSelection(inputController, editorElement) !==
      null
  ) {
    return true;
  }

  if (
    !editorElement ||
    !hasFreshPendingDOMSelectionImport(inputController, editor)
  ) {
    return false;
  }

  const pending = inputController.state.pendingDOMSelectionImport;

  if (
    !pending ||
    (options?.holdOn === 'gesture' &&
      (!pending.fromUserGesture ||
        (pending.document !== undefined &&
          pending.document !== readModelStamp(editor).document))) ||
    (options?.afterSeq !== undefined && pending.seq <= options.afterSeq)
  ) {
    return false;
  }

  const tree = editorElement.getRootNode() as Document | ShadowRoot;
  const domSelection = getSelection(tree);

  if (
    !domSelection ||
    !isSelectionOwnedByEditable(editorElement, domSelection)
  ) {
    return false;
  }

  const livePoints = readEditableDOMSelectionPoints(
    editorElement,
    domSelection
  );

  return !!livePoints && !isDOMSelectionWriteEcho(tree, livePoints);
};

export const getDeferredSelectionWriteStatus = ({
  afterSeq,
  editable,
  editor,
  holdOn = 'any',
  inputController,
  receipt,
}: {
  afterSeq?: number;
  editable: HTMLElement | null | undefined;
  editor: AnyEditor;
  holdOn?: DeferredSelectionHoldMode;
  inputController: EditableInputController | null | undefined;
  receipt: number;
}): DeferredSelectionWriteStatus => {
  if (!editable?.isConnected || placedSince(editor, receipt)) {
    return 'superseded';
  }
  if (
    inputController &&
    isSelectionHeldForPendingImport(inputController, editor, editable, {
      afterSeq,
      holdOn,
    })
  ) {
    return 'hold';
  }

  return 'ready';
};

/** Ends the native-move hold and leaves any pending selection import. */
export const endNativeMoveHold = (inputController: EditableInputController) => {
  inputController.state.nativeMoveHold = null;
};

/**
 * A Shift press that extends a range from its hidden anchor keeps that anchor
 * for the import of the browser's move. Any key's release ends the press,
 * because macOS sends no keyup for an arrow pressed while Command is held.
 */
export const armHiddenAnchorPress = (
  inputController: EditableInputController,
  receipt: number,
  root: HTMLElement,
  settle: () => void
) => {
  endHiddenAnchorPress(inputController);

  const document = root.ownerDocument;
  const window = document.defaultView;
  const end = () => {
    settle();
    endHiddenAnchorPress(inputController);
  };
  const endWhenHidden = () => {
    if (document.visibilityState === 'hidden') end();
  };

  document.addEventListener('keyup', end, true);
  document.addEventListener('visibilitychange', endWhenHidden, true);
  window?.addEventListener('blur', end);
  window?.addEventListener('pointerdown', end, true);
  root.addEventListener('focusout', end);
  inputController.state.hiddenAnchorPress = {
    detach: () => {
      document.removeEventListener('keyup', end, true);
      document.removeEventListener('visibilitychange', endWhenHidden, true);
      window?.removeEventListener('blur', end);
      window?.removeEventListener('pointerdown', end, true);
      root.removeEventListener('focusout', end);
    },
    receipt,
  };
};

export const endHiddenAnchorPress = (
  inputController: EditableInputController
) => {
  inputController.state.hiddenAnchorPress?.detach();
  inputController.state.hiddenAnchorPress = null;
};

/** Ends a pending selection import and the native-move hold it carries. */
export const endSelectionImport = (
  inputController: EditableInputController
) => {
  inputController.state.pendingDOMSelectionImport = null;
  inputController.state.nativeMoveHold = null;
  endHiddenAnchorPress(inputController);
};

export const prepareEditableModelSelection = (
  inputController: EditableInputController,
  { projecting }: { projecting: boolean }
) => {
  endSelectionImport(inputController);
  clearEditableUserGesture(inputController);
  inputController.state.isProjectingSelection = projecting;
  setEditableSelectionOrigin(inputController.state, 'programmatic-export');
};

export const finishEditableModelSelectionProjection = (
  inputController: EditableInputController
) => {
  endSelectionImport(inputController);
  inputController.state.isProjectingSelection = false;
};

export const beginEditableSelectionUpdate = (
  state: Pick<
    EditableInputControllerState,
    'activeSelectionExport' | 'exportTokenSeq' | 'selectionAuthority'
  >,
  origin: ActiveSelectionExport['origin'] = 'programmatic-export'
) => {
  const token = state.exportTokenSeq + 1;

  state.exportTokenSeq = token;
  state.activeSelectionExport = { origin, token };
  setEditableSelectionOrigin(state, origin);

  return token;
};

export const endEditableSelectionUpdate = (
  state: Pick<EditableInputControllerState, 'activeSelectionExport'>,
  token: number
) => {
  if (state.activeSelectionExport?.token !== token) {
    return false;
  }

  state.activeSelectionExport = null;

  return true;
};

export const exportEditableDOMSelection = (
  state: Pick<
    EditableInputControllerState,
    'activeSelectionExport' | 'exportTokenSeq' | 'selectionAuthority'
  > & {
    parkedExport?: ParkedExport | null;
  },
  editable: Element,
  points: DOMSelectionPoints | null,
  options?: {
    clearPolicy?: EditableDOMSelectionClearPolicy;
    editor?: object;
    onExport?: (token: number) => void;
    writePolicy?: EditableDOMSelectionWritePolicy;
  }
) => {
  const previousExport = state.activeSelectionExport;
  const previousOrigin = state.selectionAuthority.origin;
  const clearPolicy = options?.clearPolicy ?? options?.writePolicy;
  const exportToken = { current: null as number | null };
  const restorePrevious = () => {
    if (
      exportToken.current !== null &&
      state.activeSelectionExport?.token === exportToken.current
    ) {
      state.activeSelectionExport = previousExport;
      setEditableSelectionOrigin(state, previousOrigin);
    }
  };
  const beforeChange = () => {
    const token = beginEditableSelectionUpdate(state);

    exportToken.current = token;
    options?.onExport?.(token);
  };
  let exported = false;

  try {
    exported = points
      ? writeEditableDOMSelection(editable, points, {
          beforeChange,
          editor: options?.editor,
          policy: options?.writePolicy,
        })
      : clearEditableDOMSelection(editable, {
          beforeChange,
          editor: options?.editor,
          policy: clearPolicy,
        });
  } catch (error) {
    restorePrevious();
    throw error;
  }

  if (!exported) {
    restorePrevious();
  }

  if (
    exported ||
    (points === null &&
      canWriteEditableDOMSelection(editable, {
        editor: options?.editor,
        policy: clearPolicy === 'focused' ? 'focused' : 'editable',
      }))
  ) {
    state.parkedExport = null;
  }

  return exported;
};

export const scheduleEditableDOMSelectionClear = ({
  clear,
  domPhaseScheduler,
  editable,
  editor,
  immediate = 'claimed',
  inputController,
  label,
  shouldRun,
  shouldRunDeferred,
}: {
  clear?: () => void;
  domPhaseScheduler?: DOMPhaseScheduler | null;
  editable: HTMLElement;
  editor: AnyEditor;
  immediate?: 'claimed' | 'direct';
  inputController?: EditableInputController | null;
  label: string;
  shouldRun?: () => boolean;
  shouldRunDeferred?: () => boolean;
}) => {
  const receipt = getPlacementGeneration(editor);
  const tree = editable.getRootNode() as Document | ShadowRoot;
  const readPoints = () =>
    readEditableDOMSelectionPoints(editable, getSelection(tree));
  const doClear = () => {
    if (clear) {
      clear();
    } else {
      clearEditableDOMSelection(editable, { editor });
    }
  };
  const runImmediate = () => {
    if (shouldRun && !shouldRun()) return;
    if (!shouldClearEditableDOMSelection(editable, editor)) return;
    if (!claimPageSelection()) return;
    doClear();
  };
  const runDeferred = () => {
    if (
      editable.getRootNode() !== tree ||
      getDeferredSelectionWriteStatus({
        editable,
        editor,
        inputController,
        receipt,
      }) !== 'ready'
    ) {
      return;
    }
    if (afterImmediate) {
      const current = readPoints();

      if (
        current &&
        !sameDOMSelectionPoints(current, afterImmediate) &&
        !isDOMSelectionWriteEcho(tree, current)
      ) {
        return;
      }
    }
    if (shouldRun && !shouldRun()) return;
    if (!shouldClearEditableDOMSelection(editable, editor)) return;
    if (!claimPageSelection()) return;
    if (shouldRunDeferred && !shouldRunDeferred()) return;
    doClear();
  };

  if (immediate === 'direct') {
    if (shouldClearEditableDOMSelection(editable, editor)) {
      doClear();
    }
  } else {
    runImmediate();
  }

  if (!domPhaseScheduler) return;
  const afterImmediate = readPoints();

  domPhaseScheduler.schedule(
    'selection-repair',
    `${label}-microtask`,
    runDeferred,
    { timing: 'microtask' }
  );
  domPhaseScheduler.schedule(
    'selection-repair',
    `${label}-frame`,
    runDeferred,
    { timing: 'animation-frame' }
  );
};

export const beginEditableNativeSelectionImport = (
  inputController: EditableInputController
) => {
  inputController.state.activeSelectionExport = null;
  setEditableSelectionOrigin(inputController.state, 'native-user');
};

export type DOMSelectionCompositionGuardMode =
  | 'before-input'
  | 'native-composing'
  | 'selection-change'
  | 'strict';

export type DOMSelectionCompositionGuardOptions =
  | Readonly<{
      inputType: string;
      mode: 'before-input';
    }>
  | Readonly<{
      mode: 'native-composing';
    }>
  | Readonly<{
      hasAndroidComposition: boolean;
      isAndroidHost: boolean;
      mode: 'selection-change';
    }>
  | Readonly<{
      mode: 'strict';
    }>;

export const isEditableComposingForDOMSelection = (
  inputController: EditableInputController | undefined,
  isEditorComposing: boolean,
  options: DOMSelectionCompositionGuardOptions
): boolean => {
  const composing =
    Boolean(inputController?.state.isComposing) || isEditorComposing;

  if (!composing) return false;

  switch (options.mode) {
    case 'native-composing': {
      return (
        inputController?.domInputRuntime.compositionEpoch?.phase ===
        'native-composing'
      );
    }
    case 'selection-change': {
      return !options.isAndroidHost || options.hasAndroidComposition;
    }
    case 'before-input': {
      return (
        options.inputType !== 'insertFromComposition' &&
        !(
          options.inputType === 'insertText' &&
          inputController?.domInputRuntime.compositionEpoch?.phase ===
            'final-input-ready'
        )
      );
    }
    default: {
      return true;
    }
  }
};

export const getActiveTextInputRepairEcho = (
  state: {
    recentTextInputRepairEcho?: EditableInputControllerState['recentTextInputRepairEcho'];
  },
  timestamp = getEditableInputTimestamp()
) => {
  const recentEcho = state.recentTextInputRepairEcho;

  if (!recentEcho) return null;
  if (timestamp > recentEcho.expiresAt) {
    state.recentTextInputRepairEcho = null;
    return null;
  }

  return recentEcho;
};

export const clearExpiredTextInputRepairEcho = (
  inputController: EditableInputController,
  timestamp = getEditableInputTimestamp()
) => {
  getActiveTextInputRepairEcho(inputController.state, timestamp);
};

export const isEditableOutsideFocusBoundarySettling = (
  state: Pick<EditableInputControllerState, 'outsideFocusBoundarySettleUntil'>
) => state.outsideFocusBoundarySettleUntil > getEditableInputTimestamp();

export const createEditableInputController = ({
  domInputRuntime = DOMRootRuntime.createDetachedInputRuntime(),
  scheduleTask,
  state,
}: EditableInputControllerInput): EditableInputController => {
  const boundRuntime =
    (state as RuntimeBackedEditableInputControllerState)[
      EDITABLE_INPUT_RUNTIME
    ] ?? domInputRuntime;

  return {
    domInputRuntime: boundRuntime,
    nativeHistoryOrigin: createNativeGroupingId(),
    scheduleTask,
    state: bindEditableInputRuntimeState(state, boundRuntime),
  };
};
