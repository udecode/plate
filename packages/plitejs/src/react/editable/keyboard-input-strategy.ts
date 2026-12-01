import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';

import {
  NodeApi,
  type Path,
  type Range,
  RangeApi,
  type RootKey,
  type Selection,
  SelectionApi,
} from '../..';
import { isElementNonWritable } from '../../core/non-writable';
import { getSelection, Hotkeys, isDOMElement, isDOMText } from '../../dom';
import type { DOMPhaseScheduler } from '../../dom/internal';
import {
  hasDOMHostQuirk,
  isBlinkDOMHost,
  isWebKitDOMHost,
  readEditableDOMSelectionEndpoints,
  selectDOMInputDefaultActionPhase,
  supportsDOMBeforeInput,
  usesAppleDOMHotkeys,
} from '../../dom/internal';
import {
  isFocusRequestedElsewhere,
  isSelectableDOMSelection,
  watchFocusSuperseded,
} from '../../dom/plugin/dom-editor';
import {
  closestShadowAware,
  containsShadowAware,
  FOREIGN_CONTENTEDITABLE_SELECTOR,
} from '../../dom/utils/dom';
import { runEditableKeyDownFallback } from '../../internal/editable-key-down-fallback';
import type { EditableKeyDownHandler } from '../components/editable';
import type { AndroidInputManager } from '../hooks/android-input-manager/android-input-manager';
import { focusPliteEditable } from '../hooks/focus-plite-editable';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { MAIN_ROOT_KEY } from '../root-key';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
} from '../view-selection';
import { isSelectAllHotkey } from '../viewport-commands';
import {
  finishAndroidComposition,
  hasAndroidComposition,
} from './android-composition';
import {
  applyEditableCaretMovement,
  collapseNodeSelectionOnEscape,
  getSelectableOwnerHorizontalNavigationTarget,
  getSelectableOwnerVerticalNavigationTarget,
} from './caret-engine';
import {
  type EditableCompositionLeaseBinding,
  endCompositionWithoutCommit,
} from './composition-state';
import {
  applyContentRootNavigation,
  applyContentRootViewSelection,
  collapseProjectedSelection,
  isContentRootKeyAnswered,
  readContentRootAwareSelection,
} from './content-root-navigation';
import type { PliteViewBoundaryOwner } from './content-root-owners';
import { shouldModelOwnPlainVerticalLargeDocumentPlugin } from './dom-coverage-vertical-selection';
import {
  type EditableDOMRuntime,
  getMountedEditableDOMRuntime,
} from './editable-dom-runtime';
import {
  isDestructiveEditableCommand,
  isEditableEditingEpochCommand,
  markEditableEditingEpochCommandHandled,
} from './editing-epoch-adapter';
import {
  dropsNativeEdits,
  type EditableCommand,
  getEditableCommandFromKeyDown,
} from './editing-kernel';
import {
  type EditableCompositionStateSetter,
  type EditableInputController,
  type EditableRepairRequest,
  isImeKeyDown,
  isNamedInputMethodKey,
  isNativeTextControlTarget,
  setEditableModelSelectionPreference,
} from './input-controller';
import {
  beginEditableSelectionUpdate,
  endEditableSelectionUpdate,
} from './input-state';
import {
  classifyEditorEditableTarget,
  type NestedEditable,
  resolveEditableEventTarget,
} from './interaction-owner';
import {
  applyEditableCommand,
  applyModelOwnedTextInput,
} from './mutation-controller';
import { moveByRenderedLines } from './rendered-line-motion';
import {
  getEditorRuntimeOwner,
  hasPath as editorHasPath,
  isBlock as editorIsBlock,
  isInline as editorIsInline,
  isVoid as editorIsVoid,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';
import { getTextDirection } from './text-direction';

export type EditableKeyDownResult = {
  focusEditor?: ReactRuntimeEditor;
  handled: boolean;
  repair?: EditableRepairRequest | null;
  verticalGoalX?: number;
};

const keyDownHandled = (
  repair?: EditableRepairRequest | null,
  focusEditor?: ReactRuntimeEditor
): EditableKeyDownResult => ({
  ...(focusEditor ? { focusEditor } : {}),
  handled: true,
  repair,
});
const keyDownUnhandled = (): EditableKeyDownResult => ({ handled: false });

const getSelectionFocusEditor = ({
  editor,
  getMountedViewEditor,
}: {
  editor: ReactRuntimeEditor;
  getMountedViewEditor?: (root: RootKey) => ReactRuntimeEditor | null;
}) => {
  const selection = readRuntimeSelection(getEditorRuntimeOwner(editor));
  const root = selection
    ? (SelectionApi.root(selection) ?? MAIN_ROOT_KEY)
    : toInternalRoot(editor.read((state) => state.view.root()));

  return getMountedViewEditor?.(root) ?? editor;
};

const DEFAULT_MODEL_COMMAND_REPAIR: EditableRepairRequest = {
  focus: true,
  kind: 'repair-caret',
  selectionSourceTransition: {
    preferModelSelection: true,
    reason: 'model-command',
    selectionSource: 'model-owned',
  },
};

const getOwnerlessViewSelectionRange = (
  editor: ReactRuntimeEditor
): Range | null => {
  const viewSelection = readPliteViewSelection(editor);

  if (
    !viewSelection ||
    viewSelection.anchor.owner ||
    viewSelection.focus.owner
  ) {
    return null;
  }

  return {
    anchor: viewSelection.anchor.point,
    focus: viewSelection.focus.point,
  };
};

const isPlainTextKeyboardInput = (event: KeyboardEvent) =>
  event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey;

const selectionSpansNativeTextInputBoundary = ({
  editor,
  selection,
}: {
  editor: ReactRuntimeEditor;
  selection: Range | null;
}) => {
  if (!selection || !RangeApi.isExpanded(selection)) {
    return false;
  }

  return editor.read((state) =>
    state.nodes.some({
      at: selection,
      match: (node) =>
        NodeApi.isElement(node) &&
        (editorIsInline(editor, node) ||
          editorIsVoid(editor, node) ||
          isElementNonWritable(editor, node)),
      voids: true,
    })
  );
};

const qualifySelectionRoot = (
  selection: Range | Selection,
  root: RootKey | null
): Range | Selection => {
  if (!selection || !root || root === MAIN_ROOT_KEY) {
    return selection;
  }

  if (SelectionApi.isNode(selection)) {
    return selection.root
      ? selection
      : SelectionApi.nodes(selection.paths, {
          anchorPath: selection.anchorPath,
          focusPath: selection.focusPath,
          mode: selection.mode,
          root,
        });
  }

  return {
    anchor: { ...selection.anchor, root: selection.anchor.root ?? root },
    focus: { ...selection.focus, root: selection.focus.root ?? root },
  };
};

const readNestedEditableDOMSelection = (
  nestedEditor: ReactRuntimeEditor
): Range | null => {
  const root = ReactEditor.resolveDocumentOrShadowRoot(nestedEditor);

  if (!root) return null;
  const domSelection = getSelection(root);

  if (!isSelectableDOMSelection(nestedEditor, domSelection)) {
    return null;
  }

  return ReactEditor.resolveRange(nestedEditor, domSelection, {
    exactMatch: false,
  });
};

const getNestedEditableSelectionContext = (nested: NestedEditable) => {
  const root = nested.kind === 'view' ? nested.root : null;
  const nestedEditor = nested.kind === 'view' ? nested.view : null;
  const rawSelection = nestedEditor
    ? (readNestedEditableDOMSelection(nestedEditor) ??
      readRuntimeSelection(nestedEditor))
    : null;

  return {
    editor: nestedEditor,
    rawSelection,
    root,
    selection: qualifySelectionRoot(rawSelection, root),
  };
};

const isReadOnlyNativeEditingKey = (nativeEvent: KeyboardEvent) => {
  if (Hotkeys.isUndo(nativeEvent) || Hotkeys.isRedo(nativeEvent)) {
    return true;
  }

  const key = nativeEvent.key.toLowerCase();

  if (
    (nativeEvent.metaKey || nativeEvent.ctrlKey) &&
    (key === 'x' || key === 'v' || key === 'y' || key === 'z')
  ) {
    return true;
  }

  if (nativeEvent.metaKey || nativeEvent.ctrlKey || nativeEvent.altKey) {
    return false;
  }

  return (
    nativeEvent.key.length === 1 ||
    nativeEvent.key === 'Backspace' ||
    nativeEvent.key === 'Delete' ||
    nativeEvent.key === 'Enter'
  );
};

const isPreviewEditingKey = (
  nativeEvent: KeyboardEvent,
  command: EditableCommand | null
) =>
  !Hotkeys.isUndo(nativeEvent) &&
  !Hotkeys.isRedo(nativeEvent) &&
  (isReadOnlyNativeEditingKey(nativeEvent) ||
    Hotkeys.isTransposeCharacter(nativeEvent) ||
    isEditableEditingEpochCommand(command));

const isViewportRuntime = (viewportRuntime: unknown) =>
  typeof viewportRuntime === 'object' &&
  viewportRuntime !== null &&
  (viewportRuntime as { type?: unknown }).type === 'virtualized';

const getRangeSelection = (selection: Range | Selection): Range | null =>
  selection && RangeApi.isRange(selection) ? selection : null;

const isCollapsedSelectionBackedByEditableTextDOM = ({
  editor,
  inputController,
  selection,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  selection: Range | null;
}) => {
  if (!selection || !RangeApi.isCollapsed(selection)) {
    return false;
  }

  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);

  if (!root) return false;
  const domSelection = getSelection(root);
  const { anchorNode, anchorOffset, focusNode, isCollapsed } =
    readEditableDOMSelectionEndpoints(root, domSelection);

  if (
    !domSelection ||
    !isCollapsed ||
    !ReactEditor.hasSelectableTarget(editor, anchorNode) ||
    !ReactEditor.hasSelectableTarget(editor, focusNode)
  ) {
    return false;
  }

  const anchorElement = isDOMText(anchorNode)
    ? anchorNode.parentElement
    : isDOMElement(anchorNode)
      ? anchorNode
      : null;
  const textHost = anchorElement?.closest('[data-editor-node="text"]');
  const textHostPath = textHost?.getAttribute('data-editor-path');
  const domOffset = isDOMText(anchorNode) ? anchorOffset : null;
  const pendingNativeTextInputRepairPathKey =
    inputController.state?.pendingNativeTextInputRepairPathKey ?? null;

  if (
    pendingNativeTextInputRepairPathKey &&
    textHostPath === pendingNativeTextInputRepairPathKey &&
    selection.anchor.path.join(',') === pendingNativeTextInputRepairPathKey
  ) {
    return true;
  }

  return (
    textHostPath === selection.anchor.path.join(',') &&
    domOffset === selection.anchor.offset
  );
};

type DefaultActionPhaseInput = {
  isIOS?: boolean;
  nativeEvent: KeyboardEvent;
  runtime?: Readonly<{
    selectDefaultActionPhase: (
      input: Parameters<typeof selectDOMInputDefaultActionPhase>[0]
    ) => ReturnType<typeof selectDOMInputDefaultActionPhase>;
  }>;
};

const defersDefaultActionToBeforeInput = (
  action: Parameters<typeof selectDOMInputDefaultActionPhase>[0]['action'],
  {
    nativeEvent,
    runtime,
    isIOS = usesAppleDOMHotkeys(nativeEvent) &&
      hasDOMHostQuirk(nativeEvent, 'compositionend-precedes-final-input'),
  }: DefaultActionPhaseInput
) =>
  (runtime?.selectDefaultActionPhase({
    action,
    host: { isIOS },
  }) ??
    selectDOMInputDefaultActionPhase({
      action,
      host: { isIOS },
    })) === 'beforeinput';

export const shouldDeferBackspaceToNativeInput = (
  input: DefaultActionPhaseInput
) =>
  supportsDOMBeforeInput(input.nativeEvent) &&
  Hotkeys.isDeleteBackward(input.nativeEvent) &&
  defersDefaultActionToBeforeInput('delete-backward', input);

const shouldDeferInsertBreakToNativeInput = (input: DefaultActionPhaseInput) =>
  supportsDOMBeforeInput(input.nativeEvent) &&
  defersDefaultActionToBeforeInput('insert-break', input);

const isKeyDownEventHandled = (event: ReactKeyboardEvent<HTMLDivElement>) =>
  event.isDefaultPrevented() || Boolean(event.nativeEvent?.defaultPrevented);

export const applyUserKeyDownHandler = ({
  editor,
  event,
  handler,
}: {
  editor: ReactRuntimeEditor;
  event: ReactKeyboardEvent<HTMLDivElement>;
  handler?: EditableKeyDownHandler;
}): EditableKeyDownResult => {
  if (!handler) {
    return isKeyDownEventHandled(event) ? keyDownHandled() : keyDownUnhandled();
  }

  // The custom event handler may return a boolean to specify whether the event
  // shall be treated as being handled or not.
  const shouldTreatEventAsHandled = handler(event, { editor });

  if (shouldTreatEventAsHandled != null) {
    if (!shouldTreatEventAsHandled) {
      return keyDownUnhandled();
    }

    event.preventDefault();

    return keyDownHandled(
      shouldTreatEventAsHandled === true
        ? DEFAULT_MODEL_COMMAND_REPAIR
        : shouldTreatEventAsHandled
    );
  }

  return isKeyDownEventHandled(event) ? keyDownHandled() : keyDownUnhandled();
};

export const applyEditableKeyDown = ({
  androidInputManagerRef,
  domPhaseScheduler,
  editor,
  event,
  forceRender,
  inputController,
  lease,
  viewportRuntime,
  onKeyDown,
  preferredVerticalX,
  readOnly,
  dispatchHistory,
  getActiveContentRootOwner,
  getContentRootOwnerViewEditor,
  getMountedViewEditor,
  setExplicitViewportBackedSelection,
  setComposing,
  viewportBackedSelection,
}: {
  androidInputManagerRef: RefObject<AndroidInputManager | null | undefined>;
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  event: ReactKeyboardEvent<HTMLDivElement>;
  forceRender: () => void;
  inputController: EditableInputController;
  lease?: EditableCompositionLeaseBinding;
  viewportRuntime: unknown;
  onKeyDown?: EditableKeyDownHandler;
  preferredVerticalX?: number;
  readOnly: boolean;
  dispatchHistory?: EditableDOMRuntime['dispatchHistory'];
  getActiveContentRootOwner?: (root: RootKey) => PliteViewBoundaryOwner | null;
  getContentRootOwnerViewEditor?: (
    owner: PliteViewBoundaryOwner
  ) => ReactRuntimeEditor | null;
  getMountedViewEditor?: (root: RootKey) => ReactRuntimeEditor | null;
  setExplicitViewportBackedSelection: (nextValue: boolean) => void;
  setComposing: EditableCompositionStateSetter;
  viewportBackedSelection: boolean;
}): EditableKeyDownResult => {
  const replay = (direction: 'redo' | 'undo') => {
    if (dispatchHistory) {
      dispatchHistory(direction);
      return true;
    }

    const runtime = getMountedEditableDOMRuntime(editor);

    if (!runtime) return false;
    runtime.dispatchHistory(direction);
    return true;
  };

  const { root, target } = resolveEditableEventTarget(event);
  const classified = classifyEditorEditableTarget(editor, target, root);
  const nested = classified.kind === 'nested-editor' ? classified.nested : null;

  if (
    classified.kind === 'external-text' ||
    classified.kind === 'nested-editor' ||
    classified.kind === 'control' ||
    classified.kind === 'chrome-ignore'
  ) {
    const { nativeEvent } = event;

    if (isImeKeyDown(nativeEvent)) {
      event.stopPropagation();
      return keyDownHandled();
    }

    const nestedSelectionContext = nested
      ? getNestedEditableSelectionContext(nested)
      : null;
    const selection =
      nestedSelectionContext?.selection ?? readRuntimeSelection(editor);
    const projectedSelection = nested ? readPliteViewSelection(editor) : null;
    const projectedCommand = projectedSelection
      ? getEditableCommandFromKeyDown({
          event,
          selection,
        })
      : null;

    const selectionRoot = SelectionApi.root(selection) ?? MAIN_ROOT_KEY;
    const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));
    const shouldHandleProjectedSelection =
      !!nested || selectionRoot !== viewRoot;

    if (
      shouldHandleProjectedSelection &&
      !event.isDefaultPrevented() &&
      !nativeEvent.defaultPrevented
    ) {
      if (isContentRootKeyAnswered(event)) return keyDownHandled();

      const focusEditor = nestedSelectionContext?.editor ?? editor;
      const focusSelection = nestedSelectionContext?.rawSelection ?? selection;
      const focusRange = getRangeSelection(focusSelection);
      const focusNode =
        focusRange && editorHasPath(focusEditor, focusRange.focus.path)
          ? NodeApi.parent(focusEditor, focusRange.focus.path)
          : null;
      const isRTL = focusNode
        ? getTextDirection(NodeApi.string(focusNode)) === 'rtl'
        : false;
      const contentRootViewSelectionResult = applyContentRootViewSelection({
        editor,
        event,
        getActiveContentRootOwner,
        getContentRootOwnerViewEditor,
        getMountedViewEditor,
        isRTL,
        preferredX: preferredVerticalX,
        selection: getRangeSelection(selection),
      });

      if (contentRootViewSelectionResult.handled) {
        if (contentRootViewSelectionResult.overtaken) return keyDownHandled();
        return keyDownHandled({
          focus: true,
          forceRender: true,
          kind: 'sync-selection',
          selectionSourceTransition: {
            preferModelSelection: true,
            reason: 'model-command',
            selectionSource: 'model-owned',
          },
        });
      }
    }

    if (
      !dropsNativeEdits(editor, readOnly) &&
      !event.isDefaultPrevented() &&
      !nativeEvent.defaultPrevented &&
      projectedSelection &&
      !isPliteViewSelectionCollapsed(projectedSelection) &&
      isPlainTextKeyboardInput(nativeEvent) &&
      !nativeEvent.isComposing &&
      !ReactEditor.isComposing(editor)
    ) {
      event.preventDefault();
      event.stopPropagation();
      const repair = applyModelOwnedTextInput({
        data: nativeEvent.key,
        editor,
        inputController,
        inputType: 'insertText',
      });

      return keyDownHandled(
        repair,
        getSelectionFocusEditor({
          editor,
          getMountedViewEditor,
        })
      );
    }

    if (
      !dropsNativeEdits(editor, readOnly) &&
      !event.isDefaultPrevented() &&
      !nativeEvent.defaultPrevented &&
      isEditableEditingEpochCommand(projectedCommand)
    ) {
      event.preventDefault();
      event.stopPropagation();
      applyEditableCommand({ command: projectedCommand, editor });
      markEditableEditingEpochCommandHandled(editor, projectedCommand);

      return keyDownHandled(
        DEFAULT_MODEL_COMMAND_REPAIR,
        getSelectionFocusEditor({
          editor,
          getMountedViewEditor,
        })
      );
    }

    const ownsHistory =
      !readOnly &&
      !event.isDefaultPrevented() &&
      !nativeEvent.defaultPrevented &&
      !isNativeTextControlTarget(event.target);

    if (ownsHistory && Hotkeys.isRedo(nativeEvent)) {
      if (!replay('redo')) return keyDownUnhandled();
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled();
    }

    if (ownsHistory && Hotkeys.isUndo(nativeEvent)) {
      if (!replay('undo')) return keyDownUnhandled();
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled();
    }

    if (nested?.kind === 'view') {
      return keyDownUnhandled();
    }
    const foreignEditable =
      classified.kind === 'control'
        ? closestShadowAware(
            classified.element,
            FOREIGN_CONTENTEDITABLE_SELECTOR
          )
        : null;
    const insideForeignEditable =
      foreignEditable !== null &&
      foreignEditable !== root &&
      containsShadowAware(root, foreignEditable);
    if (
      !readOnly &&
      classified.kind === 'control' &&
      !insideForeignEditable &&
      !event.isDefaultPrevented() &&
      !nativeEvent.defaultPrevented
    ) {
      runEditableKeyDownFallback(root, event);
    }
    event.stopPropagation();
    return keyDownHandled();
  }

  if (nested) {
    return keyDownUnhandled();
  }

  if (readOnly && ReactEditor.hasEditableTarget(editor, event.target)) {
    if (isReadOnlyNativeEditingKey(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled({ forceRender: true, kind: 'force-render' });
    }

    const selection = getRangeSelection(readRuntimeSelection(editor));
    const element =
      selection && editorHasPath(editor, selection.focus.path)
        ? NodeApi.parent(editor, selection.focus.path)
        : null;
    const result = applyContentRootViewSelection({
      editor,
      event,
      getActiveContentRootOwner,
      getContentRootOwnerViewEditor,
      getMountedViewEditor,
      isRTL: element
        ? getTextDirection(NodeApi.string(element)) === 'rtl'
        : false,
      preferredX: preferredVerticalX,
      selection,
    });
    if (result.handled) {
      if (result.overtaken) return keyDownHandled();
      return keyDownHandled({
        focus: true,
        kind: 'sync-selection',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      });
    }

    return keyDownUnhandled();
  }

  if (!readOnly && ReactEditor.hasEditableTarget(editor, event.target)) {
    androidInputManagerRef.current?.handleKeyDown(event);

    const { nativeEvent } = event;

    // COMPAT: The composition end event isn't fired reliably in all browsers,
    // so we sometimes might end up stuck in a composition state even though we
    // aren't composing any more.
    if (ReactEditor.isComposing(editor) && !nativeEvent.isComposing) {
      if (inputController && hasAndroidComposition(inputController)) {
        finishAndroidComposition({
          editor,
          inputController,
          reason: 'keydown',
          setComposing,
        });
      } else {
        endCompositionWithoutCommit(inputController, lease);
        setComposing(false);
      }
    }

    if (ReactEditor.isComposing(editor)) {
      return keyDownHandled();
    }
    if (
      dropsNativeEdits(editor, readOnly) &&
      isPreviewEditingKey(
        nativeEvent,
        getEditableCommandFromKeyDown({
          event,
          selection: readRuntimeSelection(editor),
        })
      )
    ) {
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled();
    }

    const userKeyDownResult = applyUserKeyDownHandler({
      editor,
      event,
      handler: onKeyDown,
    });
    if (userKeyDownResult.handled) {
      return userKeyDownResult;
    }
    if (isNamedInputMethodKey(nativeEvent)) {
      return keyDownUnhandled();
    }

    if (isImeKeyDown(nativeEvent)) {
      return keyDownUnhandled();
    }

    const projectedSelection = readPliteViewSelection(editor);
    const hasExpandedProjectedSelection = Boolean(
      projectedSelection && !isPliteViewSelectionCollapsed(projectedSelection)
    );

    if (
      hasExpandedProjectedSelection &&
      isPlainTextKeyboardInput(nativeEvent)
    ) {
      event.preventDefault();
      const repair = applyModelOwnedTextInput({
        data: nativeEvent.key,
        editor,
        inputController,
        inputType: 'insertText',
      });

      return keyDownHandled(
        repair,
        getSelectionFocusEditor({
          editor,
          getMountedViewEditor,
        })
      );
    }

    const selection = readContentRootAwareSelection({
      editor,
      getActiveContentRootOwner,
    });
    const selectionRange = getRangeSelection(selection);
    const selectionRoot = SelectionApi.root(selection);
    const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));

    if (
      SelectionApi.isNode(selection) &&
      isPlainTextKeyboardInput(nativeEvent)
    ) {
      event.preventDefault();
      const repair = applyModelOwnedTextInput({
        data: nativeEvent.key,
        editor,
        inputController,
        inputType: 'insertText',
        selection,
      });
      return keyDownHandled(repair);
    }

    if (
      SelectionApi.isNode(selection) &&
      (Hotkeys.isOpenLine(nativeEvent) ||
        Hotkeys.isSoftBreak(nativeEvent) ||
        Hotkeys.isSplitBlock(nativeEvent))
    ) {
      event.preventDefault();
      applyEditableCommand({
        command: {
          kind: 'insert-break',
          variant: Hotkeys.isSoftBreak(nativeEvent)
            ? 'soft'
            : Hotkeys.isOpenLine(nativeEvent)
              ? 'open-line'
              : 'paragraph',
        },
        editor,
      });
      return keyDownHandled(DEFAULT_MODEL_COMMAND_REPAIR);
    }

    if (
      selectionRoot &&
      selectionRoot !== viewRoot &&
      nativeEvent.key.length === 1 &&
      !nativeEvent.altKey &&
      !nativeEvent.ctrlKey &&
      !nativeEvent.metaKey
    ) {
      const targetEditor = getMountedViewEditor?.(selectionRoot);

      if (targetEditor) {
        event.preventDefault();
        applyModelOwnedTextInput({
          data: nativeEvent.key,
          editor: targetEditor,
          inputController:
            getMountedEditableDOMRuntime(targetEditor)?.inputController,
          inputType: 'insertText',
          selection,
        });
        focusPliteEditable(targetEditor);
        const targetScheduler =
          getMountedEditableDOMRuntime(targetEditor)?.domPhaseScheduler ??
          domPhaseScheduler;
        const page = event.currentTarget;
        const superseded = watchFocusSuperseded(targetEditor, page);

        targetScheduler.schedule(
          'dom-write',
          'typed-root-focus-editor',
          () => {
            if (superseded() || isFocusRequestedElsewhere(targetEditor, page)) {
              return;
            }
            focusPliteEditable(targetEditor);
          },
          { timing: 'animation-frame' }
        );

        return keyDownHandled();
      }
    }

    if (isSelectAllHotkey(nativeEvent)) {
      event.preventDefault();
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      });
      const selectionUpdateVersion = beginEditableSelectionUpdate(
        inputController.state
      );
      applyEditableCommand({ command: { kind: 'select-all' }, editor });
      const isVirtualizedViewport = isViewportRuntime(viewportRuntime);
      if (isVirtualizedViewport) {
        setEditableModelSelectionPreference({
          inputController,
          preferModelSelection: true,
          selectionSource: 'viewport-backed',
        });
      }
      setExplicitViewportBackedSelection(isVirtualizedViewport);
      forceRender();
      const clearSelectionUpdate = () => {
        endEditableSelectionUpdate(
          inputController.state,
          selectionUpdateVersion
        );
      };

      domPhaseScheduler.schedule(
        'selection-repair',
        'clear-select-all-selection-update',
        clearSelectionUpdate,
        { timing: 'timeout' }
      );
      return keyDownHandled();
    }

    if (
      selectionSpansNativeTextInputBoundary({
        editor,
        selection: selectionRange,
      }) &&
      isPlainTextKeyboardInput(nativeEvent)
    ) {
      event.preventDefault();
      const repair = applyModelOwnedTextInput({
        data: nativeEvent.key,
        editor,
        inputController,
        inputType: 'insertText',
        selection: selectionRange,
      });
      return keyDownHandled(repair);
    }

    const selectedTopLevelIndex = SelectionApi.isNode(selection)
      ? selection.paths[0]?.[0]
      : selectionRange?.focus.path[0];
    const element = editor.read(
      (state) => state.nodes.get([selectedTopLevelIndex ?? 0])?.[0]
    );
    const isRTL = element
      ? getTextDirection(NodeApi.string(element)) === 'rtl'
      : false;

    // COMPAT: Since we prevent the default behavior on
    // `beforeinput` events, the browser doesn't think there's ever
    // any history stack to undo or redo, so we have to manage these
    // hotkeys ourselves. (2019/11/06)
    if (Hotkeys.isRedo(nativeEvent)) {
      if (!replay('redo')) return keyDownUnhandled();
      event.preventDefault();
      return keyDownHandled();
    }

    if (Hotkeys.isUndo(nativeEvent)) {
      if (!replay('undo')) return keyDownUnhandled();
      event.preventDefault();
      return keyDownHandled();
    }

    if (
      isViewportRuntime(viewportRuntime) &&
      viewportBackedSelection &&
      !isCollapsedSelectionBackedByEditableTextDOM({
        editor,
        inputController,
        selection: selectionRange,
      }) &&
      selection &&
      nativeEvent.key.length === 1 &&
      !nativeEvent.altKey &&
      !nativeEvent.ctrlKey &&
      !nativeEvent.metaKey
    ) {
      event.preventDefault();
      const repair = applyModelOwnedTextInput({
        data: nativeEvent.key,
        editor,
        inputController,
        inputType: 'insertText',
        selection,
      });
      return keyDownHandled(repair);
    }

    const largeDocumentVerticalSelection =
      getOwnerlessViewSelectionRange(editor) ?? selectionRange;

    if (
      shouldModelOwnPlainVerticalLargeDocumentPlugin({
        viewportRuntime,
        editor,
        event: nativeEvent,
        selection: largeDocumentVerticalSelection,
      })
    ) {
      const caretMovementResult = applyEditableCaretMovement({
        domPhaseScheduler,
        viewportRuntime,
        editor,
        event,
        preferredX: preferredVerticalX,
        selection: getOwnerlessViewSelectionRange(editor) ?? selection,
      });

      if (caretMovementResult.handled) {
        return keyDownHandled(caretMovementResult.repair);
      }
    }

    const projectedCollapseResult = collapseProjectedSelection({
      editor,
      event,
      focusEditor: focusPliteEditable,
      getContentRootOwnerViewEditor,
      getMountedViewEditor,
      isRTL,
    });

    if (projectedCollapseResult.handled) {
      return keyDownHandled();
    }

    if (
      !event.isDefaultPrevented() &&
      !nativeEvent.altKey &&
      !nativeEvent.ctrlKey &&
      !nativeEvent.metaKey &&
      !nativeEvent.shiftKey &&
      nativeEvent.key === 'Escape' &&
      SelectionApi.isNode(selection) &&
      collapseNodeSelectionOnEscape(editor, selection, event.currentTarget)
    ) {
      event.preventDefault();
      event.stopPropagation();

      return keyDownHandled({
        focus: true,
        kind: 'sync-selection',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      });
    }

    const horizontalOwnerTarget = getSelectableOwnerHorizontalNavigationTarget({
      editor,
      event,
      selection,
    });
    const verticalOwnerTarget = getSelectableOwnerVerticalNavigationTarget({
      editor,
      event,
      selection,
    });
    const selectableOwnerTarget =
      horizontalOwnerTarget ??
      (SelectionApi.isText(selection) ? verticalOwnerTarget : null);

    if (selectableOwnerTarget) {
      const caretMovementResult = applyEditableCaretMovement({
        domPhaseScheduler,
        viewportRuntime,
        editor,
        event,
        ownerNavigationTarget: selectableOwnerTarget,
        preferredX: preferredVerticalX,
        selection,
      });

      if (caretMovementResult.handled) {
        return keyDownHandled(caretMovementResult.repair);
      }
    }

    const contentRootViewSelectionResult = applyContentRootViewSelection({
      editor,
      event,
      getActiveContentRootOwner,
      getContentRootOwnerViewEditor,
      getMountedViewEditor,
      isRTL,
      preferredX: preferredVerticalX,
      selection: selectionRange,
    });

    if (contentRootViewSelectionResult.handled) {
      if (contentRootViewSelectionResult.overtaken) return keyDownHandled();
      return keyDownHandled({
        focus: true,
        kind: 'sync-selection',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      });
    }

    const contentRootNavigationResult = applyContentRootNavigation({
      editor,
      event,
      focusEditor: focusPliteEditable,
      getActiveContentRootOwner,
      getContentRootOwnerViewEditor,
      getMountedViewEditor,
      isRTL,
      preferredX: preferredVerticalX,
      selection: selectionRange,
    });

    if (contentRootNavigationResult.handled) {
      return keyDownHandled();
    }

    const renderedLineMove = verticalOwnerTarget
      ? null
      : moveByRenderedLines({
          editor,
          event,
          inputController,
          preferredVerticalX,
        });

    if (renderedLineMove) {
      return {
        ...keyDownHandled(renderedLineMove.repair),
        ...(renderedLineMove.goalX !== undefined
          ? { verticalGoalX: renderedLineMove.goalX }
          : {}),
      };
    }

    const caretMovementResult = applyEditableCaretMovement({
      domPhaseScheduler,
      viewportRuntime,
      editor,
      event,
      ownerNavigationTarget: verticalOwnerTarget,
      preferredX: preferredVerticalX,
      selection,
    });

    if (caretMovementResult.handled) {
      return keyDownHandled(caretMovementResult.repair);
    }

    const keyDownCommand = getEditableCommandFromKeyDown({
      event,
      selection,
    });

    if (
      !hasExpandedProjectedSelection &&
      supportsDOMBeforeInput(nativeEvent) &&
      (isBlinkDOMHost(nativeEvent) || isWebKitDOMHost(nativeEvent))
    ) {
      // Chrome and Safari do not fire beforeinput when deleting a selected void.
      const currentNode =
        selectionRange && RangeApi.isCollapsed(selectionRange)
          ? NodeApi.parent(editor, selectionRange.anchor.path)
          : null;
      const isDeleteForward = Hotkeys.isDeleteForward(nativeEvent);

      if (
        selectionRange &&
        (Hotkeys.isDeleteBackward(nativeEvent) || isDeleteForward) &&
        RangeApi.isCollapsed(selectionRange) &&
        currentNode &&
        NodeApi.isElement(currentNode) &&
        editorIsVoid(editor, currentNode) &&
        (editorIsInline(editor, currentNode) ||
          editorIsBlock(editor, currentNode))
      ) {
        const voidPath = selectionRange.anchor.path.slice(0, -1) as Path;
        const voidSelection = SelectionApi.nodes([voidPath], {
          mode: 'block',
          ...(selectionRange.anchor.root
            ? { root: selectionRange.anchor.root }
            : {}),
        });

        event.preventDefault();
        applyEditableCommand({
          command: {
            direction: isDeleteForward ? 'forward' : 'backward',
            kind: 'delete-slice',
            selection: voidSelection,
          },
          editor,
        });

        return keyDownHandled();
      }
    }

    if (
      !hasExpandedProjectedSelection &&
      selectionRange !== null &&
      keyDownCommand?.kind === 'delete' &&
      keyDownCommand.direction === 'backward' &&
      shouldDeferBackspaceToNativeInput({
        nativeEvent,
        runtime: inputController.domInputRuntime,
      })
    ) {
      return keyDownUnhandled();
    }

    if (isDestructiveEditableCommand(keyDownCommand)) {
      event.preventDefault();
      applyEditableCommand({ command: keyDownCommand, editor });
      markEditableEditingEpochCommandHandled(editor, keyDownCommand);

      return keyDownHandled(
        {
          focus: true,
          kind: 'repair-caret',
          selectionSourceTransition: {
            preferModelSelection: true,
            reason: 'model-command',
            selectionSource: 'model-owned',
          },
        },
        getSelectionFocusEditor({
          editor,
          getMountedViewEditor,
        })
      );
    }

    if (keyDownCommand?.kind === 'insert-break') {
      const currentNode =
        selectionRange && RangeApi.isCollapsed(selectionRange)
          ? NodeApi.parent(editor, selectionRange.anchor.path)
          : null;
      const isInVoid = Boolean(
        currentNode &&
        NodeApi.isElement(currentNode) &&
        editorIsVoid(editor, currentNode)
      );

      if (
        !hasExpandedProjectedSelection &&
        selectionRange !== null &&
        !isInVoid &&
        keyDownCommand.variant !== 'open-line' &&
        shouldDeferInsertBreakToNativeInput({
          nativeEvent,
          runtime: inputController.domInputRuntime,
        })
      ) {
        return keyDownUnhandled();
      }

      event.preventDefault();
      applyEditableCommand({ command: keyDownCommand, editor });
      markEditableEditingEpochCommandHandled(editor, keyDownCommand);

      return keyDownHandled(
        {
          focus: true,
          forceRender: true,
          kind: 'repair-caret',
          selectionSourceTransition: {
            preferModelSelection: true,
            reason: 'model-command',
            selectionSource: 'model-owned',
          },
        },
        getSelectionFocusEditor({
          editor,
          getMountedViewEditor,
        })
      );
    }

    // COMPAT: Certain browsers don't support the `beforeinput` event, so we
    // fall back to guessing at the input intention for hotkeys.
    // COMPAT: In iOS, some of these hotkeys are handled in the
    if (!supportsDOMBeforeInput(nativeEvent)) {
      const fallbackCommand = getEditableCommandFromKeyDown({
        event,
        selection,
      });

      if (
        selectionRange &&
        RangeApi.isExpanded(selectionRange) &&
        isPlainTextKeyboardInput(nativeEvent) &&
        !ReactEditor.isComposing(editor)
      ) {
        event.preventDefault();
        const repair = applyModelOwnedTextInput({
          data: nativeEvent.key,
          editor,
          inputController,
          inputType: 'insertText',
          selection: selectionRange,
        });
        return keyDownHandled(repair);
      }

      if (Hotkeys.isTransposeCharacter(nativeEvent)) {
        event.preventDefault();
        applyEditableCommand({
          command: { kind: 'transpose-character' },
          editor,
        });
        return keyDownHandled(DEFAULT_MODEL_COMMAND_REPAIR);
      }

      if (Hotkeys.isSoftBreak(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }
        return keyDownHandled();
      }

      if (
        Hotkeys.isSplitBlock(nativeEvent) ||
        Hotkeys.isOpenLine(nativeEvent)
      ) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }
        return keyDownHandled();
      }

      if (Hotkeys.isDeleteBackward(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }

        return keyDownHandled();
      }

      if (Hotkeys.isDeleteForward(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }

        return keyDownHandled();
      }

      if (Hotkeys.isDeleteLineBackward(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }

        return keyDownHandled();
      }

      if (Hotkeys.isDeleteLineForward(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }

        return keyDownHandled();
      }

      if (Hotkeys.isDeleteWordBackward(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }

        return keyDownHandled();
      }

      if (Hotkeys.isDeleteWordForward(nativeEvent)) {
        event.preventDefault();
        if (fallbackCommand) {
          applyEditableCommand({ command: fallbackCommand, editor });
        }

        return keyDownHandled();
      }
    }
  } else if (
    !readOnly &&
    classified.kind === 'chrome' &&
    !event.isDefaultPrevented() &&
    !event.nativeEvent.defaultPrevented &&
    runEditableKeyDownFallback(root, event)
  ) {
    return keyDownHandled();
  }

  return keyDownUnhandled();
};
