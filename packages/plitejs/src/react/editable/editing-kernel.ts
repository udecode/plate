import type {
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  DragEvent as ReactDragEvent,
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';

import {
  type Range,
  RangeApi,
  type RootKey,
  type Selection,
  SelectionApi,
} from '../..';
import { isAuthoredPreview } from '../../core/authored-runtime';
import { getViewLensSession } from '../../core/lens-host';
import { Hotkeys } from '../../dom';
import {
  DOMRootRuntime,
  findDOMRootRuntime,
  getLineBoundaryKeyboardMove,
  isKernelTraceRetentionEnabled,
  isPhysicalArrowKey,
  resolveWritingAxesInRoot,
} from '../../dom/internal';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { readPliteViewSelection } from '../view-selection';
import { isSelectAllHotkey } from '../viewport-commands';
import { readHiddenEndTarget } from './dom-coverage-selection';
import {
  shouldModelOwnPlainVerticalDOMCoveragePlugin,
  shouldModelOwnPlainVerticalLargeDocumentPlugin,
} from './dom-coverage-vertical-selection';
import { getInputEventData, isDataTransferInput } from './dom-input-event';
import type { EditableCommand } from './editable-command-types';
import { getHistoryDirectionFromNativeEvent } from './history-keyboard';
import {
  classifyBeforeInputIntent,
  classifyClipboardIntent,
  classifyCompositionIntent,
  getDocumentBoundaryKeyboardMove,
  isClipboardKeyboardIntent,
  isModifierOnlyKeyboardIntent,
  isNamedInputMethodKey,
  isNativeTextControlTarget,
  isPlainTextKeyboardIntent,
  isPlainVerticalDocumentBoundary,
} from './input-controller';
import {
  type EditableInputController,
  type EditableSelectionSourceTransition,
  getSelectionChangeOrigin,
  getSelectionSource,
  type InputIntent,
  isModelSelectionPreferred,
  type SelectionChangeOrigin,
  type SelectionSource,
} from './input-state';
import {
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
import type { EditableRepairRequest } from './mutation-controller';
import {
  type AnyEditor,
  getSelectionDOMRange,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';

export type EditableBrowserEventFamily =
  | 'beforeinput'
  | 'blur'
  | 'click'
  | 'compositionend'
  | 'compositionstart'
  | 'compositionupdate'
  | 'copy'
  | 'cut'
  | 'dragend'
  | 'dragover'
  | 'dragstart'
  | 'drop'
  | 'focus'
  | 'input'
  | 'keydown'
  | 'mousedown'
  | 'paste'
  | 'repair'
  | 'selectionchange';

export type EditableKernelState =
  | 'app-owned'
  | 'clipboard'
  | 'composition'
  | 'dom-selection'
  | 'dragging'
  | 'idle'
  | 'internal-control'
  | 'model-owned'
  | 'repairing'
  | 'viewport-backed';

export type EditableEventTargetOwner =
  | 'app-owned'
  | 'editor'
  | 'internal-control'
  | 'outside-editor'
  | 'viewport'
  | 'unknown';

export type EditableOwnership =
  | 'app-owned'
  | 'deferred'
  | 'model-owned'
  | 'native-allowed'
  | 'native-denied'
  | 'no-op';

export type { EditableCommand } from './editable-command-types';

export type EditableCommandKind = EditableCommand['kind'];

export type EditableCommandDefinition<
  TKind extends EditableCommandKind = EditableCommandKind,
> = Readonly<{
  inputFamilies: readonly EditableBrowserEventFamily[];
  kind: TKind;
  modelOwned: boolean;
}>;

const defineEditableCommand = <TKind extends EditableCommandKind>(
  definition: EditableCommandDefinition<TKind>
) => Object.freeze(definition);

export const EDITABLE_COMMAND_DEFINITIONS = {
  delete: defineEditableCommand({
    inputFamilies: ['beforeinput', 'keydown'],
    kind: 'delete',
    modelOwned: true,
  }),
  'delete-both': defineEditableCommand({
    inputFamilies: ['beforeinput'],
    kind: 'delete-both',
    modelOwned: true,
  }),
  'delete-slice': defineEditableCommand({
    inputFamilies: ['beforeinput', 'copy', 'cut', 'keydown'],
    kind: 'delete-slice',
    modelOwned: true,
  }),
  history: defineEditableCommand({
    inputFamilies: ['beforeinput', 'keydown'],
    kind: 'history',
    modelOwned: true,
  }),
  'insert-break': defineEditableCommand({
    inputFamilies: ['beforeinput', 'keydown'],
    kind: 'insert-break',
    modelOwned: true,
  }),
  'insert-data': defineEditableCommand({
    inputFamilies: ['beforeinput', 'drop', 'paste'],
    kind: 'insert-data',
    modelOwned: true,
  }),
  'insert-text': defineEditableCommand({
    inputFamilies: ['beforeinput', 'input'],
    kind: 'insert-text',
    modelOwned: true,
  }),
  'transpose-character': defineEditableCommand({
    inputFamilies: ['beforeinput', 'keydown'],
    kind: 'transpose-character',
    modelOwned: true,
  }),
  'move-selection': defineEditableCommand({
    inputFamilies: ['keydown'],
    kind: 'move-selection',
    modelOwned: true,
  }),
  select: defineEditableCommand({
    inputFamilies: ['copy', 'cut', 'drop', 'paste'],
    kind: 'select',
    modelOwned: true,
  }),
  'select-all': defineEditableCommand({
    inputFamilies: ['keydown'],
    kind: 'select-all',
    modelOwned: true,
  }),
} satisfies {
  [K in EditableCommandKind]: EditableCommandDefinition<K>;
};

export function getEditableCommandDefinition<TCommand extends EditableCommand>(
  command: TCommand
): EditableCommandDefinition<TCommand['kind']>;
export function getEditableCommandDefinition(command: null): null;
export function getEditableCommandDefinition(
  command: EditableCommand | null
): EditableCommandDefinition | null;
export function getEditableCommandDefinition(command: EditableCommand | null) {
  return command ? EDITABLE_COMMAND_DEFINITIONS[command.kind] : null;
}

export const dropsNativeEdits = (
  editor: ReactRuntimeEditor,
  readOnly: boolean
) =>
  readOnly ||
  isAuthoredPreview(editor) ||
  (getViewLensSession(editor)?.isBlocksReadOnly() ?? false);

export type EditableMovementAxis =
  | 'document'
  | 'horizontal'
  | 'line'
  | 'line-boundary'
  | 'unknown'
  | 'vertical'
  | 'word';

export type EditableMovementOwnershipReason =
  | 'model-document-boundary'
  | 'model-horizontal-inline-void'
  | 'model-line-browser'
  | 'model-line-boundary'
  | 'model-word-boundary'
  | 'native-selection-key'
  | 'native-vertical-layout';

export type EditableMovementOwnershipTrace = {
  axis: EditableMovementAxis;
  extend: boolean;
  key: string;
  ownership: Extract<EditableOwnership, 'model-owned' | 'native-allowed'>;
  reason: EditableMovementOwnershipReason;
  reverse: boolean | null;
};

export type EditableBrowserEvent = {
  family: EditableBrowserEventFamily;
  nativeEvent: Event;
  target: EventTarget | null;
};

export type EditableReactLifecyclePhase =
  | 'commit'
  | 'event'
  | 'external'
  | 'layout-effect';

export type EditableEventFrame = {
  active: boolean;
  commitEpoch: number | null;
  eventFamily: EditableBrowserEventFamily;
  focusOwner: EditableEventTargetOwner;
  id: number;
  inputIntent: InputIntent | null;
  lifecyclePhase: EditableReactLifecyclePhase;
  modelSelectionBefore: Selection;
  root: RootKey;
  selectionSource: SelectionSource;
  startedAt: number;
  targetOwner: EditableEventTargetOwner;
  viewEpoch: number | null;
};

export type EditableEventFrameInput = {
  commitEpoch?: number | null;
  eventFamily: EditableBrowserEventFamily;
  focusOwner?: EditableEventTargetOwner;
  inputIntent?: InputIntent | null;
  lifecyclePhase?: EditableReactLifecyclePhase;
  modelSelectionBefore?: Selection;
  root?: RootKey;
  selectionSource?: SelectionSource;
  startedAt?: number;
  targetOwner?: EditableEventTargetOwner;
  viewEpoch?: number | null;
};

export type EditableKernelTraceEntry = {
  command: EditableCommand | null;
  commandDefinition: EditableCommandDefinition | null;
  epochId: number | null;
  eventFamily: EditableBrowserEventFamily;
  frame: EditableEventFrame | null;
  frameId: number | null;
  intent: InputIntent | null;
  movement: EditableMovementOwnershipTrace | null;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  repair: EditableRepairRequest | null;
  repairPolicy: EditableRepairPolicy;
  selectionChangeOrigin: SelectionChangeOrigin;
  selectionAfter: Selection;
  selectionBefore: Selection;
  selectionPolicy: EditableSelectionPolicy;
  selectionSource: SelectionSource;
  stateAfter: EditableKernelState;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
  transition: EditableKernelTransition;
};

export type EditableSelectionPolicy = {
  kind:
    | 'clear'
    | 'export-model'
    | 'import-dom'
    | 'none'
    | 'preserve-model'
    | 'viewport';
  reason:
    | 'internal-control'
    | 'model-owned'
    | 'native-selection'
    | 'not-requested'
    | 'selection-clear'
    | 'viewport-backed'
    | 'unknown-selection';
};

export type EditableRepairPolicy = {
  kind:
    | 'force-render'
    | 'none'
    | 'repair-caret'
    | 'repair-text'
    | 'sync-selection';
  reason:
    | 'force-render'
    | 'not-requested'
    | 'repair-caret'
    | 'repair-caret-after-text-insert'
    | 'repair-text'
    | 'sync-selection';
};

export type EditableKernelTransition = {
  allowed: boolean;
  reason: string | null;
};

export type EditableKernelResult = {
  command: EditableCommand | null;
  handled: boolean;
  intent: InputIntent | null;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  repair: EditableRepairRequest | null;
  repairPolicy: EditableRepairPolicy;
  selectionPolicy: EditableSelectionPolicy;
  selectionSource: SelectionSource;
  trace: EditableKernelTraceEntry;
};

export type EditableKernelContext = {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
};

export type EditableKeyDownKernelDecision = {
  command: EditableCommand | null;
  intent: InputIntent | null;
  internalTarget: boolean;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  selectionBefore: Selection;
  selectionPolicy: EditableSelectionPolicy;
  selectionSourceTransition: EditableSelectionSourceTransition | null;
  shouldForceDOMImport: boolean;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
};

export type EditableBeforeInputKernelDecision = {
  command: EditableCommand | null;
  intent: InputIntent | null;
  internalTarget: boolean;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  selectionBefore: Selection;
  selectionPolicy: EditableSelectionPolicy;
  selectionSourceTransition: EditableSelectionSourceTransition | null;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
};

export type EditableClipboardKernelDecision = {
  intent: InputIntent;
  internalTarget: boolean;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  selectionBefore: Selection;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
};

export type EditableCompositionKernelDecision = {
  intent: InputIntent;
  internalTarget: boolean;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  repairPolicy: EditableRepairPolicy;
  selectionBefore: Selection;
  selectionPolicy: EditableSelectionPolicy;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
};

export type EditableFocusMouseKernelDecision = {
  intent: null;
  internalTarget: boolean;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  selectionBefore: Selection;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
};

export type EditableInputKernelDecision = {
  intent: InputIntent | null;
  internalTarget: boolean;
  nativeAllowed: boolean;
  ownership: EditableOwnership;
  selectionBefore: Selection;
  stateBefore: EditableKernelState;
  targetOwner: EditableEventTargetOwner;
};

export type EditableEditingKernel = {
  dispatchBrowserEvent: (event: EditableBrowserEvent) => EditableKernelResult;
  editor: AnyEditor;
  state: EditableKernelState;
};

export type EditableKernelTraceInput = Omit<
  EditableKernelTraceEntry,
  | 'epochId'
  | 'frame'
  | 'frameId'
  | 'commandDefinition'
  | 'movement'
  | 'repairPolicy'
  | 'selectionChangeOrigin'
  | 'selectionAfter'
  | 'selectionPolicy'
  | 'transition'
> & {
  movement?: EditableMovementOwnershipTrace | null;
  repairPolicy?: EditableRepairPolicy;
  selectionChangeOrigin?: SelectionChangeOrigin;
  selectionAfter?: Selection;
  selectionPolicy?: EditableSelectionPolicy;
  transition?: EditableKernelTransition;
};

export const mapSelectionSourceToKernelState = (
  source: SelectionSource
): EditableKernelState => DOMRootRuntime.resolveInputKernelState(source);

export const getEditableSelectionChangeOwnership = ({
  selectionChangeOrigin,
  selectionSource,
}: {
  selectionChangeOrigin: SelectionChangeOrigin;
  selectionSource: SelectionSource;
}): EditableOwnership =>
  DOMRootRuntime.resolveInputSelectionChangeOwnership({
    selectionChangeOrigin,
    selectionSource,
  });

export const getEditableKernelTrace = (
  editor: AnyEditor
): readonly EditableKernelTraceEntry[] =>
  DOMRootRuntime.resolveInputRuntime(
    editor
  ).getTrace() as readonly EditableKernelTraceEntry[];

export const clearEditableKernelTrace = (editor: AnyEditor) => {
  DOMRootRuntime.resolveInputRuntime(editor).clearTrace();
};

export const getCurrentEditableEventFrame = (
  editor: AnyEditor
): EditableEventFrame | null =>
  DOMRootRuntime.resolveInputRuntime(
    editor
  ).currentFrame() as EditableEventFrame | null;

export const beginEditableEventFrame = (
  editor: AnyEditor,
  input: EditableEventFrameInput
): EditableEventFrame => {
  const inputRuntime = DOMRootRuntime.resolveInputRuntime(editor);

  return inputRuntime.beginFrame({
    commitEpoch: input.commitEpoch ?? null,
    eventFamily: input.eventFamily,
    focusOwner: input.focusOwner ?? 'unknown',
    inputIntent: input.inputIntent ?? null,
    lifecyclePhase: input.lifecyclePhase ?? 'event',
    modelSelectionBefore:
      input.modelSelectionBefore ?? readRuntimeSelection(editor),
    root:
      input.root ?? toInternalRoot(editor.read((state) => state.view.root())),
    selectionSource: input.selectionSource ?? 'unknown',
    startedAt: input.startedAt ?? Date.now(),
    targetOwner: input.targetOwner ?? 'unknown',
    viewEpoch: input.viewEpoch ?? null,
  });
};

type DestructiveEditableCommand = Extract<
  EditableCommand,
  { kind: 'delete' } | { kind: 'delete-both' } | { kind: 'delete-slice' }
>;

type EditableEditingEpochCommand = Extract<
  EditableCommand,
  DestructiveEditableCommand | { kind: 'insert-break' }
>;

export const isDestructiveEditableCommand = (
  command: EditableCommand | null
): command is DestructiveEditableCommand =>
  DOMRootRuntime.isDestructiveInputCommand(command);

export const isEditableEditingEpochCommand = (
  command: EditableCommand | null
): command is EditableEditingEpochCommand =>
  DOMRootRuntime.isInputEditingEpochCommand(command);

export const recordEditableKernelTrace = ({
  editor,
  trace,
}: {
  editor: AnyEditor;
  trace: EditableKernelTraceInput;
}) => {
  const entry = createEditableKernelTraceEntry({ editor, trace });
  const inputRuntime = DOMRootRuntime.resolveInputRuntime(editor);

  inputRuntime.recordTrace(entry);
  inputRuntime.closeCommandEditingEpochAfterTrace({
    command: entry.command,
    epochId: entry.epochId,
    eventFamily: entry.eventFamily,
    ownership: entry.ownership,
    selectionChangeOrigin: entry.selectionChangeOrigin,
  });

  return entry;
};

export const getEditableKernelTransition = ({
  command,
  eventFamily,
  frame,
  nativeAllowed,
  ownership,
  repairPolicy,
  selectionChangeOrigin,
  selectionPolicy,
  stateAfter,
  targetOwner,
}: Pick<
  EditableKernelTraceEntry,
  | 'command'
  | 'eventFamily'
  | 'frame'
  | 'nativeAllowed'
  | 'ownership'
  | 'repairPolicy'
  | 'stateAfter'
  | 'targetOwner'
> & {
  selectionChangeOrigin?: SelectionChangeOrigin;
  selectionPolicy?: EditableSelectionPolicy;
}): EditableKernelTransition =>
  DOMRootRuntime.resolveInputTransition({
    commandKind: command?.kind ?? null,
    commandPresent: command !== null,
    eventFamily,
    frameLifecyclePhase: frame?.lifecyclePhase ?? null,
    nativeAllowed,
    ownership,
    repairPolicy,
    selectionChangeOrigin,
    selectionPolicy,
    stateAfter,
    targetOwner,
  });

const assertEditableKernelTransition = (entry: EditableKernelTraceEntry) => {
  if (entry.transition.allowed || !isKernelTraceRetentionEnabled()) {
    return;
  }

  throw new Error(
    `Illegal Editable kernel transition: ${
      entry.transition.reason ?? 'unknown'
    }`
  );
};

const hasProgrammaticSelectionOrigin = (
  selectionChangeOrigin: SelectionChangeOrigin | null
) =>
  selectionChangeOrigin === 'browser-handle' ||
  selectionChangeOrigin === 'programmatic-export' ||
  selectionChangeOrigin === 'repair-induced';

const hasAuthoritativeModelSelection = ({
  inputController,
}: {
  inputController: EditableInputController;
}) => {
  const source = getSelectionSource(inputController.state);

  return (
    (source === 'model-owned' || source === 'viewport-backed') &&
    (isModelSelectionPreferred(inputController.state) ||
      hasProgrammaticSelectionOrigin(
        getSelectionChangeOrigin(inputController.state)
      ))
  );
};

export const getEditableSelectionPolicy = ({
  eventFamily,
  ownership,
  selectionSource,
  targetOwner,
}: Pick<
  EditableKernelTraceEntry,
  'eventFamily' | 'ownership' | 'selectionSource' | 'targetOwner'
>): EditableSelectionPolicy =>
  DOMRootRuntime.resolveInputSelectionPolicy({
    eventFamily,
    ownership,
    selectionSource,
    targetOwner,
  });

export const getEditableRepairPolicy = ({
  repair,
}: Pick<EditableKernelTraceEntry, 'repair'>): EditableRepairPolicy =>
  DOMRootRuntime.resolveInputRepairPolicy(repair?.kind ?? null);

export const createEditableKernelTraceEntry = ({
  editor,
  trace,
}: {
  editor: AnyEditor;
  trace: EditableKernelTraceInput;
}): EditableKernelTraceEntry => {
  const frame = getCurrentEditableEventFrame(editor);
  const epoch = DOMRootRuntime.resolveInputRuntime(
    editor
  ).editingEpochForCommandTrace({
    command: trace.command,
    eventFamily: trace.eventFamily,
    ownership: trace.ownership,
    selectionChangeOrigin: trace.selectionChangeOrigin,
  });
  const entry = {
    ...trace,
    commandDefinition: getEditableCommandDefinition(trace.command),
    epochId: epoch?.id ?? null,
    frame,
    frameId: frame?.id ?? null,
    movement: trace.movement ?? null,
    repairPolicy:
      trace.repairPolicy ??
      getEditableRepairPolicy({
        repair: trace.repair,
      }),
    selectionChangeOrigin: trace.selectionChangeOrigin ?? 'unknown',
    selectionAfter: trace.selectionAfter ?? readRuntimeSelection(editor),
    selectionPolicy:
      trace.selectionPolicy ??
      getEditableSelectionPolicy({
        eventFamily: trace.eventFamily,
        ownership: trace.ownership,
        selectionSource: trace.selectionSource,
        targetOwner: trace.targetOwner,
      }),
  };
  const traceEntry = {
    ...entry,
    transition:
      trace.transition ??
      getEditableKernelTransition({
        command: entry.command,
        eventFamily: entry.eventFamily,
        frame: entry.frame,
        nativeAllowed: entry.nativeAllowed,
        ownership: entry.ownership,
        repairPolicy: entry.repairPolicy,
        selectionChangeOrigin: entry.selectionChangeOrigin,
        selectionPolicy: entry.selectionPolicy,
        stateAfter: entry.stateAfter,
        targetOwner: entry.targetOwner,
      }),
  };

  assertEditableKernelTransition(traceEntry);

  return traceEntry;
};

export const createEditableKernelResult = ({
  editor,
  handled,
  trace,
}: {
  editor: AnyEditor;
  handled: boolean;
  trace: EditableKernelTraceInput;
}): EditableKernelResult => {
  const entry = createEditableKernelTraceEntry({ editor, trace });

  return {
    command: entry.command,
    handled,
    intent: entry.intent,
    nativeAllowed: entry.nativeAllowed,
    ownership: entry.ownership,
    repair: entry.repair,
    repairPolicy: entry.repairPolicy,
    selectionPolicy: entry.selectionPolicy,
    selectionSource: entry.selectionSource,
    trace: entry,
  };
};

const isSliceDeleteSelection = (selection: Range | Selection) =>
  Boolean(
    selection &&
    (SelectionApi.isNode(selection) ||
      SelectionApi.isGrid(selection) ||
      (RangeApi.isRange(selection) && RangeApi.isExpanded(selection)))
  );

const deleteSliceOrCommand = ({
  direction,
  selection,
  unit,
}: {
  direction: 'backward' | 'forward';
  selection: Range | Selection;
  unit?: 'block' | 'line' | 'word';
}): EditableCommand =>
  isSliceDeleteSelection(selection)
    ? { direction, kind: 'delete-slice', selection }
    : { direction, kind: 'delete', unit };

const getBeforeInputDeleteCommand = ({
  inputType,
  selection,
}: {
  inputType: string;
  selection: Range | Selection;
}): EditableCommand | null => {
  // Only a drop this editor settled may remove a drag source.
  if (inputType === 'deleteByDrag') return null;
  if (isSliceDeleteSelection(selection) && inputType.startsWith('delete')) {
    return {
      direction: inputType.endsWith('Backward') ? 'backward' : 'forward',
      kind: 'delete-slice',
      selection,
    };
  }

  switch (inputType) {
    case 'deleteByComposition':
    case 'deleteByCut': {
      return { kind: 'delete-slice', selection };
    }
    case 'deleteContent':
    case 'deleteContentForward': {
      return { direction: 'forward', kind: 'delete' };
    }
    case 'deleteContentBackward': {
      return { direction: 'backward', kind: 'delete' };
    }
    case 'deleteEntireSoftLine': {
      return { kind: 'delete-both', unit: 'line' };
    }
    case 'deleteHardLineBackward': {
      return { direction: 'backward', kind: 'delete', unit: 'block' };
    }
    case 'deleteSoftLineBackward': {
      return { direction: 'backward', kind: 'delete', unit: 'line' };
    }
    case 'deleteHardLineForward': {
      return { direction: 'forward', kind: 'delete', unit: 'block' };
    }
    case 'deleteSoftLineForward': {
      return { direction: 'forward', kind: 'delete', unit: 'line' };
    }
    case 'deleteWordBackward': {
      return { direction: 'backward', kind: 'delete', unit: 'word' };
    }
    case 'deleteWordForward': {
      return { direction: 'forward', kind: 'delete', unit: 'word' };
    }
    default: {
      return null;
    }
  }
};

export const getEditableCommandFromBeforeInputType = ({
  data,
  inputType,
  selection,
}: {
  data: unknown;
  inputType: string;
  selection: Range | Selection;
}): EditableCommand | null => {
  if (inputType === 'historyUndo') {
    return { direction: 'undo', kind: 'history' };
  }
  if (inputType === 'historyRedo') {
    return { direction: 'redo', kind: 'history' };
  }
  if (inputType.startsWith('format')) return null;
  if (inputType.startsWith('delete')) {
    return getBeforeInputDeleteCommand({ inputType, selection });
  }
  if (inputType === 'insertLineBreak') {
    return { kind: 'insert-break', variant: 'soft' };
  }
  if (inputType === 'insertParagraph') {
    return { kind: 'insert-break', variant: 'paragraph' };
  }
  if (inputType === 'insertTranspose') {
    return { kind: 'transpose-character' };
  }
  if (
    (inputType === 'insertText' || inputType === 'insertReplacementText') &&
    typeof data === 'string'
  ) {
    return { inputType, kind: 'insert-text', text: data };
  }
  if (
    (inputType === 'insertFromDrop' ||
      inputType === 'insertFromPaste' ||
      inputType === 'insertFromYank') &&
    isDataTransferInput(data)
  ) {
    return { data, kind: 'insert-data' };
  }

  return null;
};

export const getEditableCommandFromBeforeInput = ({
  event,
  selection,
}: {
  event: InputEvent;
  selection: Range | Selection;
}): EditableCommand | null =>
  getEditableCommandFromBeforeInputType({
    data: getInputEventData(event),
    inputType: event.inputType,
    selection,
  });

export const getEditableCommandFromKeyDown = ({
  event,
  selection,
  skipHistoryCheck = false,
}: {
  event: ReactKeyboardEvent<HTMLDivElement>;
  selection: Range | Selection;
  skipHistoryCheck?: boolean;
}): EditableCommand | null => {
  const { nativeEvent } = event;
  if (!skipHistoryCheck) {
    const historyDirection = getHistoryDirectionFromNativeEvent(nativeEvent);

    if (historyDirection) {
      return { direction: historyDirection, kind: 'history' };
    }
  }
  if (isSelectAllHotkey(nativeEvent)) {
    return { kind: 'select-all' };
  }
  if (Hotkeys.isSoftBreak(nativeEvent)) {
    return { kind: 'insert-break', variant: 'soft' };
  }
  if (Hotkeys.isOpenLine(nativeEvent)) {
    return { kind: 'insert-break', variant: 'open-line' };
  }
  if (Hotkeys.isSplitBlock(nativeEvent)) {
    return { kind: 'insert-break', variant: 'paragraph' };
  }
  if (Hotkeys.isDeleteBackward(nativeEvent)) {
    return deleteSliceOrCommand({ direction: 'backward', selection });
  }
  if (Hotkeys.isDeleteForward(nativeEvent)) {
    return deleteSliceOrCommand({ direction: 'forward', selection });
  }
  if (Hotkeys.isDeleteLineBackward(nativeEvent)) {
    return deleteSliceOrCommand({
      direction: 'backward',
      selection,
      unit: 'line',
    });
  }
  if (Hotkeys.isDeleteLineForward(nativeEvent)) {
    return deleteSliceOrCommand({
      direction: 'forward',
      selection,
      unit: 'line',
    });
  }
  if (Hotkeys.isDeleteWordBackward(nativeEvent)) {
    return deleteSliceOrCommand({
      direction: 'backward',
      selection,
      unit: 'word',
    });
  }
  if (Hotkeys.isDeleteWordForward(nativeEvent)) {
    return deleteSliceOrCommand({
      direction: 'forward',
      selection,
      unit: 'word',
    });
  }
  const documentBoundaryMove = getDocumentBoundaryKeyboardMove(nativeEvent);
  if (documentBoundaryMove) {
    return {
      axis: 'document',
      extend: documentBoundaryMove.extend || undefined,
      kind: 'move-selection',
      reverse: documentBoundaryMove.reverse || undefined,
    };
  }
  const lineBoundaryMove = getLineBoundaryKeyboardMove(nativeEvent);
  if (lineBoundaryMove) {
    return {
      axis: 'line-boundary',
      extend: lineBoundaryMove.extend || undefined,
      kind: 'move-selection',
      reverse: lineBoundaryMove.reverse || undefined,
    };
  }
  if (Hotkeys.isMoveLineBackward(nativeEvent)) {
    return { axis: 'line', kind: 'move-selection', reverse: true };
  }
  if (Hotkeys.isMoveLineForward(nativeEvent)) {
    return { axis: 'line', kind: 'move-selection' };
  }
  if (Hotkeys.isExtendLineBackward(nativeEvent)) {
    return {
      axis: 'line',
      extend: true,
      kind: 'move-selection',
      reverse: true,
    };
  }
  if (Hotkeys.isExtendLineForward(nativeEvent)) {
    return { axis: 'line', extend: true, kind: 'move-selection' };
  }
  if (Hotkeys.isExtendBackward(nativeEvent)) {
    return {
      axis: 'horizontal',
      extend: true,
      kind: 'move-selection',
      reverse: true,
    };
  }
  if (Hotkeys.isExtendForward(nativeEvent)) {
    return { axis: 'horizontal', extend: true, kind: 'move-selection' };
  }
  if (Hotkeys.isExtendWordBackward(nativeEvent)) {
    return {
      axis: 'word',
      extend: true,
      kind: 'move-selection',
      reverse: true,
    };
  }
  if (Hotkeys.isExtendWordForward(nativeEvent)) {
    return { axis: 'word', extend: true, kind: 'move-selection' };
  }
  if (Hotkeys.isMoveWordBackward(nativeEvent)) {
    return { axis: 'word', kind: 'move-selection', reverse: true };
  }
  if (Hotkeys.isMoveWordForward(nativeEvent)) {
    return { axis: 'word', kind: 'move-selection' };
  }
  if (Hotkeys.isMoveBackward(nativeEvent)) {
    return { axis: 'horizontal', kind: 'move-selection', reverse: true };
  }
  if (Hotkeys.isMoveForward(nativeEvent)) {
    return { axis: 'horizontal', kind: 'move-selection' };
  }

  return null;
};

export const getEditableMovementOwnershipTrace = ({
  command,
  intent,
  key,
  ownership,
}: {
  command: EditableCommand | null;
  intent: InputIntent | null;
  key: string;
  ownership: EditableOwnership;
}): EditableMovementOwnershipTrace | null => {
  if (command?.kind === 'move-selection' && ownership === 'model-owned') {
    const reason: EditableMovementOwnershipReason =
      command.axis === 'document'
        ? 'model-document-boundary'
        : command.axis === 'line'
          ? 'model-line-browser'
          : command.axis === 'line-boundary'
            ? 'model-line-boundary'
            : command.axis === 'word'
              ? 'model-word-boundary'
              : 'model-horizontal-inline-void';

    return {
      axis: command.axis,
      extend: Boolean(command.extend),
      key,
      ownership,
      reason,
      reverse: typeof command.reverse === 'boolean' ? command.reverse : null,
    };
  }

  if (intent === 'native-selection-move' && ownership === 'native-allowed') {
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';

    return {
      axis: vertical ? 'vertical' : 'unknown',
      extend: false,
      key,
      ownership,
      reason: vertical ? 'native-vertical-layout' : 'native-selection-key',
      reverse: key === 'ArrowUp' ? true : key === 'ArrowDown' ? false : null,
    };
  }

  return null;
};

export type EditableKeyDownClassification = Readonly<{
  command: EditableCommand | null;
  intent: InputIntent | null;
  internalTarget: boolean;
  root: Element | null;
  target: EventTarget | null;
}>;

const intentFromEditableCommand = (command: EditableCommand): InputIntent => {
  switch (command.kind) {
    case 'history': {
      return 'history';
    }
    case 'insert-break': {
      return 'insert-break';
    }
    case 'delete':
    case 'delete-both':
    case 'delete-slice': {
      return 'delete';
    }
    case 'move-selection':
    case 'select':
    case 'select-all': {
      return 'model-selection-move';
    }
    case 'insert-data':
    case 'insert-text':
    case 'transpose-character': {
      return 'text-insert';
    }
    default: {
      const unreachable: never = command;

      return unreachable;
    }
  }
};

export const resolveEditableKeyDownClassification = ({
  editor,
  event,
  isComposing = false,
  selection,
  viewportRuntime,
}: {
  editor: ReactRuntimeEditor;
  event: ReactKeyboardEvent<HTMLDivElement>;
  isComposing?: boolean;
  selection: Range | Selection;
  viewportRuntime: unknown;
}): EditableKeyDownClassification => {
  const { nativeEvent } = event;
  const { root, target } = resolveEditableEventTarget(event);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);

  if (
    isComposing ||
    nativeEvent.isComposing ||
    isNamedInputMethodKey(nativeEvent)
  ) {
    return {
      command: null,
      intent: 'composition',
      internalTarget,
      root,
      target,
    };
  }

  const historyDirection = getHistoryDirectionFromNativeEvent(nativeEvent);

  if (
    historyDirection &&
    !(internalTarget && isNativeTextControlTarget(target))
  ) {
    return {
      command: { direction: historyDirection, kind: 'history' },
      intent: 'history',
      internalTarget,
      root,
      target,
    };
  }

  if (internalTarget) {
    return {
      command: null,
      intent: 'internal-control',
      internalTarget,
      root,
      target,
    };
  }

  if (isClipboardKeyboardIntent(nativeEvent)) {
    return {
      command: null,
      intent: 'clipboard',
      internalTarget,
      root,
      target,
    };
  }

  if (
    isPlainVerticalDocumentBoundary({
      editor,
      event: nativeEvent,
      root: event.currentTarget,
      selection,
    })
  ) {
    return {
      command: {
        axis: 'line',
        extend: nativeEvent.shiftKey || undefined,
        kind: 'move-selection',
        reverse: nativeEvent.key === 'ArrowUp' || undefined,
      },
      intent: 'model-selection-move',
      internalTarget,
      root,
      target,
    };
  }

  const command = getEditableCommandFromKeyDown({
    event,
    selection,
    skipHistoryCheck: true,
  });

  if (command) {
    return {
      command,
      intent: intentFromEditableCommand(command),
      internalTarget,
      root,
      target,
    };
  }

  const verticalSelection = RangeApi.isRange(selection)
    ? selection
    : getSelectionDOMRange(editor, selection);

  if (
    isPhysicalArrowKey(nativeEvent.key) &&
    !nativeEvent.metaKey &&
    event.currentTarget &&
    resolveWritingAxesInRoot(event.currentTarget).isVertical
  ) {
    return {
      command: null,
      intent: 'model-selection-move',
      internalTarget,
      root,
      target,
    };
  }

  if (
    shouldModelOwnPlainVerticalLargeDocumentPlugin({
      editor,
      event: nativeEvent,
      selection: verticalSelection,
      viewportRuntime,
    }) ||
    shouldModelOwnPlainVerticalDOMCoveragePlugin({
      coverage: event.currentTarget
        ? findDOMRootRuntime(event.currentTarget)?.domCoverage
        : undefined,
      editor,
      event: nativeEvent,
      selection: verticalSelection,
    })
  ) {
    return {
      command: null,
      intent: 'model-selection-move',
      internalTarget,
      root,
      target,
    };
  }

  if (
    nativeEvent.key.length === 1 &&
    (nativeEvent.altKey || nativeEvent.ctrlKey || nativeEvent.metaKey)
  ) {
    return {
      command: null,
      intent: null,
      internalTarget,
      root,
      target,
    };
  }

  if (isPlainTextKeyboardIntent(nativeEvent)) {
    return {
      command: null,
      intent: 'text-insert',
      internalTarget,
      root,
      target,
    };
  }

  if (isModifierOnlyKeyboardIntent(nativeEvent)) {
    return {
      command: null,
      intent: null,
      internalTarget,
      root,
      target,
    };
  }

  return {
    command: null,
    intent: 'native-selection-move',
    internalTarget,
    root,
    target,
  };
};

export const prepareEditableKeyDownKernel = ({
  editor,
  event,
  inputController,
  viewportRuntime,
}: {
  editor: ReactRuntimeEditor;
  event: ReactKeyboardEvent<HTMLDivElement>;
  inputController: EditableInputController;
  viewportRuntime: unknown;
}): EditableKeyDownKernelDecision => {
  const selectionBefore = readRuntimeSelection(editor);
  const { command, intent, internalTarget, target } =
    resolveEditableKeyDownClassification({
      editor,
      event,
      isComposing: inputController.state.isComposing,
      selection: selectionBefore,
      viewportRuntime,
    });
  const targetOwner: EditableEventTargetOwner = internalTarget
    ? 'internal-control'
    : ReactEditor.hasEditableTarget(editor, target)
      ? 'editor'
      : 'unknown';
  const collapsesAtParkedCaret =
    intent === 'native-selection-move' &&
    command === null &&
    !event.shiftKey &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
  const keepsModelOnlySelection =
    SelectionApi.isNode(selectionBefore) ||
    (RangeApi.isRange(selectionBefore) &&
      !collapsesAtParkedCaret &&
      readHiddenEndTarget(
        editor,
        selectionBefore,
        event.currentTarget,
        inputController
      ) === 'model');

  return DOMRootRuntime.resolveInputRuntime(editor).prepareKeyDownDecision({
    authoritativeModelSelection: hasAuthoritativeModelSelection({
      inputController,
    }),
    command,
    keepsModelOnlySelection,
    hasProjectedViewSelection: readPliteViewSelection(editor) !== null,
    intent,
    internalTarget,
    selectionBefore,
    selectionSource: getSelectionSource(inputController.state),
    targetOwner,
  });
};

export const prepareEditableBeforeInputKernel = ({
  editor,
  event,
  inputController,
  root: explicitRoot,
}: {
  editor: ReactRuntimeEditor;
  event: InputEvent;
  inputController: EditableInputController;
  root?: Element | null;
}): EditableBeforeInputKernelDecision => {
  const { root, target } = resolveEditableEventTarget(event, explicitRoot);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);
  const intent = classifyBeforeInputIntent({
    editor,
    event,
    internalTarget,
    root,
    target,
  });
  const selectionBefore = readRuntimeSelection(editor);
  const targetOwner: EditableEventTargetOwner = internalTarget
    ? 'internal-control'
    : ReactEditor.hasEditableTarget(editor, target)
      ? 'editor'
      : 'unknown';

  return DOMRootRuntime.resolveInputRuntime(editor).prepareBeforeInputDecision({
    authoritativeModelSelection: hasAuthoritativeModelSelection({
      inputController,
    }),
    command: getEditableCommandFromBeforeInput({
      event,
      selection: selectionBefore,
    }),
    formatInput: event.inputType.startsWith('format'),
    hasProjectedViewSelection: readPliteViewSelection(editor) !== null,
    intent,
    internalTarget,
    selectionBefore,
    selectionSource: getSelectionSource(inputController.state),
    targetOwner,
  });
};

export const prepareEditableClipboardKernel = ({
  editor,
  event,
  inputController,
}: {
  editor: ReactRuntimeEditor;
  event: ReactClipboardEvent<HTMLDivElement> | ReactDragEvent<HTMLDivElement>;
  inputController: EditableInputController;
}): EditableClipboardKernelDecision => {
  const intent = classifyClipboardIntent({
    editor,
    event,
  });
  const { root, target } = resolveEditableEventTarget(event);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);
  const targetOwner: EditableEventTargetOwner = internalTarget
    ? 'internal-control'
    : ReactEditor.hasEditableTarget(editor, target)
      ? 'editor'
      : 'unknown';

  return DOMRootRuntime.resolveInputRuntime(editor).prepareClipboardDecision({
    intent,
    internalTarget,
    selectionBefore: readRuntimeSelection(editor),
    selectionSource: getSelectionSource(inputController.state),
    targetOwner,
  });
};

export const prepareEditableCompositionKernel = ({
  editor,
  event,
  inputController,
}: {
  editor: ReactRuntimeEditor;
  event: ReactCompositionEvent<HTMLDivElement>;
  inputController: EditableInputController;
}): EditableCompositionKernelDecision => {
  const intent = classifyCompositionIntent({
    editor,
    event,
  });
  const { root, target } = resolveEditableEventTarget(event);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);
  const targetOwner: EditableEventTargetOwner = internalTarget
    ? 'internal-control'
    : ReactEditor.hasEditableTarget(editor, target)
      ? 'editor'
      : 'unknown';

  return DOMRootRuntime.resolveInputRuntime(editor).prepareCompositionDecision({
    intent,
    internalTarget,
    selectionBefore: readRuntimeSelection(editor),
    selectionSource: getSelectionSource(inputController.state),
    targetOwner,
  });
};

export const prepareEditableFocusMouseKernel = ({
  editor,
  event,
  inputController,
}: {
  editor: ReactRuntimeEditor;
  event: ReactFocusEvent<HTMLDivElement> | ReactMouseEvent<HTMLDivElement>;
  inputController: EditableInputController;
}): EditableFocusMouseKernelDecision => {
  const { root, target } = resolveEditableEventTarget(event);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);
  const targetOwner: EditableEventTargetOwner = internalTarget
    ? 'internal-control'
    : ReactEditor.hasEditableTarget(editor, target)
      ? 'editor'
      : ReactEditor.hasTarget(editor, target)
        ? 'app-owned'
        : 'unknown';

  return DOMRootRuntime.resolveInputRuntime(editor).prepareFocusMouseDecision({
    internalTarget,
    selectionBefore: readRuntimeSelection(editor),
    selectionSource: getSelectionSource(inputController.state),
    targetOwner,
  });
};

export const prepareEditableInputKernel = ({
  editor,
  event,
  inputController,
}: {
  editor: ReactRuntimeEditor;
  event: React.FormEvent<HTMLDivElement>;
  inputController: EditableInputController;
}): EditableInputKernelDecision => {
  const { root, target } = resolveEditableEventTarget(event);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);
  const intent = internalTarget
    ? 'internal-control'
    : inputController.state.activeIntent;
  const targetOwner: EditableEventTargetOwner = internalTarget
    ? 'internal-control'
    : ReactEditor.hasEditableTarget(editor, target)
      ? 'editor'
      : 'unknown';

  return DOMRootRuntime.resolveInputRuntime(editor).prepareInputDecision({
    intent,
    internalTarget,
    selectionBefore: readRuntimeSelection(editor),
    selectionSource: getSelectionSource(inputController.state),
    targetOwner,
  });
};
