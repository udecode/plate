import type { InputEvent as ReactInputEvent, RefObject } from 'react';

import { type Range, RangeApi, type Selection } from '../..';
import { hasNonWritableAt } from '../../core/non-writable';
import { getSelection, isDOMElement, isDOMText } from '../../dom';
import {
  closestShadowAware,
  readEditableDOMSelectionEndpoints,
} from '../../dom/internal';
import type { AndroidInputManager } from '../hooks/android-input-manager/android-input-manager';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { commitInsertFromComposition } from './composition-state';
import { isDataTransferInput } from './dom-input-event';
import { getTextHostSelectionOffset } from './dom-repair-text';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  dropsNativeEdits,
  type EditableCommand,
  getEditableCommandFromBeforeInputType,
} from './editing-kernel';
import type {
  EditableCompositionStateSetter,
  EditableRepairRequest,
} from './input-controller';
import {
  type DOMInputRepairTarget,
  getModelOwnedTextInputGuard,
  getSelectionSource,
  isModelSelectionPreferred,
  type RepairDOMInput,
} from './input-state';
import { openInputTarget } from './input-target';
import {
  applyEditableCommand,
  applyModelOwnedDataTransferInput,
  applyModelOwnedNativeHistoryEvent,
  applyModelOwnedTextInput,
} from './mutation-controller';
import { failInvariant } from './runtime-editor-api';
import { readRuntimeText } from './runtime-live-state';
import { readRuntimeSelection } from './runtime-selection-state';
import { withTypedTextIntent } from './typed-text';

export {
  applyModelOwnedHistoryIntent,
  applyModelOwnedNativeHistoryEvent,
  shouldForceRenderAfterModelOwnedHistory,
} from './mutation-controller';

type RefBox<T> = {
  current: T;
};

export type DeferredMutation = () => void;

type EditableInputHandler = (
  event: ReactInputEvent<HTMLDivElement>
) => boolean | void;

export type EditableInputResult = {
  repairs: EditableRepairRequest[];
};

const inputResult = (repairs: EditableRepairRequest[] = []) => ({ repairs });

const isInputEventHandled = ({
  event,
  handler,
}: {
  event: ReactInputEvent<HTMLDivElement>;
  handler?: EditableInputHandler;
}) => {
  if (!handler) {
    return false;
  }

  // The custom event handler may return a boolean to specify whether the event
  // shall be treated as being handled or not.
  const shouldTreatEventAsHandled = handler(event);

  if (shouldTreatEventAsHandled != null) {
    return shouldTreatEventAsHandled;
  }

  return event.isDefaultPrevented();
};

export const applyEditableInput = ({
  androidInputManagerRef,
  capturedDOMInputRepair,
  deferredMutations,
  editor,
  event,
  handledDOMBeforeInputRef,
  inputController,
  onInput,
  readOnly = false,
  runtime,
  skipNativeTextInputRepair = false,
}: {
  androidInputManagerRef: RefObject<AndroidInputManager | null | undefined>;
  capturedDOMInputRepair?: {
    repairDOMInput: RepairDOMInput;
    rootElement: HTMLElement;
    target: DOMInputRepairTarget | null;
  } | null;
  deferredMutations: RefBox<DeferredMutation[]>;
  editor: ReactRuntimeEditor;
  event: ReactInputEvent<HTMLDivElement>;
  handledDOMBeforeInputRef: RefBox<boolean>;
  inputController: import('./input-controller').EditableInputController;
  onInput?: EditableInputHandler;
  readOnly?: boolean;
  runtime?: EditableDOMRuntime;
  skipNativeTextInputRepair?: boolean;
}): EditableInputResult => {
  if (isInputEventHandled({ event, handler: onInput })) {
    return inputResult();
  }

  const dropsEdits =
    dropsNativeEdits(editor, readOnly) ||
    openInputTarget(editor) === 'sealed' ||
    hasNonWritableAt(editor, readRuntimeSelection(editor));

  if (
    skipNativeTextInputRepair &&
    !dropsEdits &&
    deferredMutations.current.length === 0
  ) {
    handledDOMBeforeInputRef.current = false;
    return inputResult();
  }

  const nativeInput = event.nativeEvent;
  const isModelOwnedTextInputGuardActive =
    getModelOwnedTextInputGuard(inputController.state) > 0;
  const modelOwnsTextInput =
    isModelOwnedTextInputGuardActive ||
    (isModelSelectionPreferred(inputController.state) &&
      getSelectionSource(inputController.state) === 'model-owned');
  const androidInputManager = androidInputManagerRef.current;
  const androidOwnsInput =
    !dropsEdits &&
    (androidInputManager?.handleInput(capturedDOMInputRepair?.target) ?? false);

  if (androidOwnsInput) {
    return inputResult();
  }

  if (capturedDOMInputRepair) {
    capturedDOMInputRepair.repairDOMInput(
      {
        data: nativeInput.data,
        inputType: nativeInput.inputType,
        target: capturedDOMInputRepair.target,
      },
      capturedDOMInputRepair.rootElement
    );
    handledDOMBeforeInputRef.current = false;
    return inputResult();
  }

  const repairs: EditableRepairRequest[] = [];
  const modelText = editor.read((state) => state.text.string([]));
  const domText =
    event.currentTarget.textContent?.replace(/\uFEFF/g, '') ?? modelText;

  if (dropsEdits) {
    handledDOMBeforeInputRef.current = false;

    return inputResult(
      domText === modelText ? [] : [{ forceRender: true, kind: 'force-render' }]
    );
  }

  // Flush native intents, as native events will have propogated
  // and we can correctly compare DOM text values in components
  // to stop rendering, so that browser functions like autocorrect
  // and spellcheck work as expected.
  const hadDeferredMutations = deferredMutations.current.length > 0;
  for (const intent of deferredMutations.current) {
    intent();
  }
  deferredMutations.current = [];
  if (hadDeferredMutations) {
    repairs.push({
      focus: true,
      kind: 'repair-caret',
      selectionSourceTransition: {
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      },
    });
  }

  if (
    !skipNativeTextInputRepair &&
    !hadDeferredMutations &&
    (!modelOwnsTextInput || !!androidInputManager) &&
    nativeInput.inputType === 'insertText' &&
    typeof nativeInput.data === 'string' &&
    nativeInput.data.length > 0 &&
    domText !== modelText
  ) {
    const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
    const domSelection = root ? getSelection(root) : null;
    const { anchorNode, anchorOffset } = domSelection
      ? readEditableDOMSelectionEndpoints(root, domSelection)
      : { anchorNode: null, anchorOffset: null };
    const anchorElement = isDOMText(anchorNode)
      ? anchorNode.parentElement
      : isDOMElement(anchorNode)
        ? anchorNode
        : null;
    const textHost = anchorElement
      ? closestShadowAware(anchorElement, '[data-editor-node="text"]')
      : null;
    const runtimeSelection = readRuntimeSelection(editor);
    const runtimePoint =
      androidInputManager &&
      modelOwnsTextInput &&
      runtimeSelection &&
      RangeApi.isRange(runtimeSelection) &&
      RangeApi.isCollapsed(runtimeSelection)
        ? runtimeSelection.anchor
        : null;
    const path =
      runtimePoint?.path ??
      (textHost ? getPliteNodePathFromDOMElement(textHost) : null);
    const editorNode = path ? readRuntimeText(editor, path) : null;

    const hostSelectionOffset =
      !runtimePoint && textHost
        ? getTextHostSelectionOffset({
            anchorNode,
            anchorOffset,
            textHost,
          })
        : null;
    const resolvedDOMOffset = hostSelectionOffset ?? anchorOffset;

    if (editorNode && path && (runtimePoint || resolvedDOMOffset != null)) {
      const offset = runtimePoint
        ? runtimePoint.offset
        : Math.max(
            0,
            Math.min(
              editorNode.text.length,
              (resolvedDOMOffset ??
                failInvariant('Expected value to be defined')) -
                nativeInput.data.length
            )
          );

      applyEditableCommand({
        command: {
          kind: 'select',
          selection: {
            anchor: { path, offset },
            focus: { path, offset },
          },
        },
        editor,
      });
    }

    const { data } = nativeInput;

    withTypedTextIntent(
      editor,
      inputController,
      { inputType: 'insertText', text: data },
      () =>
        applyEditableCommand({
          command: {
            inputType: 'insertText',
            kind: 'insert-text',
            text: data,
          },
          editor,
        })
    );
    repairs.push({
      focus: true,
      kind: 'repair-caret',
      selectionSourceTransition: {
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      },
    });
  }

  handledDOMBeforeInputRef.current = false;

  // COMPAT: Since `beforeinput` doesn't fully `preventDefault`,
  // there's a chance that content might be placed in the browser's undo stack.
  // This means undo can be triggered even when the div is not focused,
  // and it only triggers the input event for the node. (2024/10/09)
  if (
    !ReactEditor.isFocused(editor) &&
    applyModelOwnedNativeHistoryEvent({
      editor,
      event: event.nativeEvent,
      readOnly,
      runtime,
    })
  ) {
    repairs.push({ forceRender: true, kind: 'force-render' });
  }

  return inputResult(repairs);
};

export const applyModelOwnedBeforeInputMutation = ({
  command: preparedCommand,
  commitsComposition,
  data,
  editor,
  historyCompositionId,
  inputController,
  inputType: type,
  mergeHistory = false,
  native,
  preserveComposing = false,
  selection,
  setComposing,
}: {
  command?: EditableCommand | null;
  commitsComposition?: boolean;
  data: unknown;
  editor: ReactRuntimeEditor;
  historyCompositionId?: number;
  inputController?: import('./input-state').EditableInputController;
  inputType: string;
  mergeHistory?: boolean;
  native: boolean;
  preserveComposing?: boolean;
  selection: Range | Selection;
  setComposing: EditableCompositionStateSetter;
}): EditableRepairRequest | null => {
  const parsedCommand = () =>
    getEditableCommandFromBeforeInputType({
      data,
      inputType: type,
      selection,
    });
  const command =
    preparedCommand === undefined || type.startsWith('delete')
      ? (parsedCommand() ?? preparedCommand ?? null)
      : preparedCommand;

  switch (type) {
    case 'deleteByDrag': {
      return null;
    }
    case 'deleteByComposition':
    case 'deleteByCut':
    case 'deleteContent':
    case 'deleteContentForward':
    case 'deleteContentBackward':
    case 'deleteEntireSoftLine':
    case 'deleteHardLineBackward':
    case 'deleteSoftLineBackward':
    case 'deleteHardLineForward':
    case 'deleteSoftLineForward':
    case 'deleteWordBackward':
    case 'deleteWordForward': {
      if (command) {
        applyEditableCommand({ command, editor });
      }
      return {
        focus: true,
        forceRender: true,
        kind: 'repair-caret',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      };
    }

    case 'insertLineBreak':
    case 'insertParagraph': {
      if (command) {
        applyEditableCommand({ command, editor });
      }
      return {
        focus: true,
        forceRender: true,
        kind: 'repair-caret',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      };
    }

    case 'insertTranspose': {
      if (
        command?.kind === 'transpose-character' &&
        applyEditableCommand({ command, editor })
      ) {
        return {
          focus: true,
          kind: 'repair-caret',
          selectionSourceTransition: {
            preferModelSelection: true,
            reason: 'model-command',
            selectionSource: 'model-owned',
          },
        };
      }
      break;
    }

    case 'insertFromComposition':
    case 'insertFromDrop':
    case 'insertFromPaste':
    case 'insertFromYank':
    case 'insertReplacementText':
    case 'insertText': {
      if (type === 'insertFromComposition' && ReactEditor.isComposing(editor)) {
        commitInsertFromComposition({
          preserveComposing,
          setComposing,
        });
      }

      // use a weak comparison instead of 'instanceof' to allow
      // programmatic access of paste events coming from external windows
      // like cypress where cy.window does not work realibly
      if (command?.kind === 'insert-data') {
        applyModelOwnedDataTransferInput({ data: command.data, editor });
        return { kind: 'repair-caret' };
      }
      if (isDataTransferInput(data)) {
        applyModelOwnedDataTransferInput({ data, editor });
        return { kind: 'repair-caret' };
      }
      const textCommand =
        command?.kind === 'insert-text'
          ? command
          : typeof data === 'string'
            ? ({ inputType: type, kind: 'insert-text', text: data } as const)
            : null;

      if (textCommand) {
        // Native ownership is limited to insertText. Single-character deletes
        // need their own browser contract before joining this path.
        if (
          native &&
          (!selection ||
            !RangeApi.isRange(selection) ||
            !RangeApi.isExpanded(selection))
        ) {
          return null;
        }
        return applyModelOwnedTextInput({
          commitsComposition,
          data: textCommand.text,
          editor,
          historyCompositionId,
          inputController,
          inputType: textCommand.inputType ?? type,
          mergeHistory,
          selection,
        });
      }
    }
  }

  return null;
};
