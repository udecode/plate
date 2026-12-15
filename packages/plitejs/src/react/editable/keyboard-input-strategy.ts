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
import {
  getSelection,
  Hotkeys,
  isComposingKeyEvent,
  isDOMElement,
  isDOMText,
} from '../../dom';
import type { DOMPhaseScheduler } from '../../dom/internal';
import {
  DOMRootRuntime,
  hasComposingForeignSurfaceForRoot,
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
import { closestShadowAware, isDOMHTMLElement } from '../../dom/utils/dom';
import { runEditableKeyDownFallback } from '../../internal/editable-key-down-fallback';
import {
  asShadowElement,
  isNonEditableAttribute,
} from '../../internal/shadow-dom';
import type { EditableKeyDownHandler } from '../components/editable';
import type { AndroidInputManager } from '../hooks/android-input-manager/android-input-manager';
import { focusPliteEditable } from '../hooks/focus-plite-editable';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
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
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  dropsNativeEdits,
  type EditableCommand,
  getEditableCommandFromKeyDown,
  isDestructiveEditableCommand,
  isEditableEditingEpochCommand,
} from './editing-kernel';
import {
  dispatchEditableSelectStart,
  type EditableCompositionStateSetter,
  type EditableInputController,
  type EditableRepairRequest,
  isImeKeyDown,
  isNamedInputMethodKey,
  isNativeTextControlTarget,
  isPlainTextKeyboardIntent,
  setEditableModelSelectionPreference,
} from './input-controller';
import {
  beginEditableSelectionUpdate,
  endEditableSelectionUpdate,
} from './input-state';
import {
  classifyEditorEditableTarget,
  isForeignEditableTarget,
  type NestedEditable,
  resolveEditableEventTarget,
} from './interaction-owner';
import { getMountedEditableDOMRuntime } from './mounted-dom-runtimes';
import {
  applyEditableCommand,
  applyModelOwnedTextInput,
} from './mutation-controller';
import { dispatchEditableCoordinatedHistory } from './mutation-history';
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

  if (SelectionApi.isGrid(selection)) {
    return selection.root
      ? selection
      : SelectionApi.grid({
          anchorCellPath: selection.anchorCellPath,
          focusCellPath: selection.focusCellPath,
          root,
        });
  }

  if (SelectionApi.isMultiRange(selection)) {
    return Object.freeze({
      ...selection,
      ranges: Object.freeze(
        selection.ranges.map((range) =>
          Object.freeze({
            anchor: { ...range.anchor, root: range.anchor.root ?? root },
            focus: { ...range.focus, root: range.focus.root ?? root },
          })
        )
      ) as typeof selection.ranges,
    });
  }

  if (SelectionApi.isRecord(selection)) {
    return selection;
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

const isTargetDOMContentEditable = (target: EventTarget | null) => {
  const element = asShadowElement(target);

  if (!element) return false;
  if (
    isDOMHTMLElement(element) &&
    typeof element.isContentEditable === 'boolean'
  ) {
    return element.isContentEditable;
  }

  const host = closestShadowAware(element, '[contenteditable]');

  return host !== null && !isNonEditableAttribute(host);
};

const isReadOnlyNativeEditingKey = (
  nativeEvent: KeyboardEvent,
  command: EditableCommand | null = null
) => {
  if (
    Hotkeys.isUndo(nativeEvent) ||
    Hotkeys.isRedo(nativeEvent) ||
    Hotkeys.isTransposeCharacter(nativeEvent) ||
    isEditableEditingEpochCommand(command) ||
    nativeEvent.key === 'Backspace' ||
    nativeEvent.key === 'Delete'
  ) {
    return true;
  }

  const rawKey = typeof nativeEvent.key === 'string' ? nativeEvent.key : '';
  const key = rawKey.toLowerCase();

  if (
    (nativeEvent.metaKey || nativeEvent.ctrlKey) &&
    (key === 'x' || key === 'v' || key === 'y' || key === 'z')
  ) {
    return true;
  }

  if (nativeEvent.metaKey || nativeEvent.ctrlKey) {
    return false;
  }

  return rawKey.length === 1 || (!nativeEvent.altKey && rawKey === 'Enter');
};

const isPreviewEditingKey = (
  nativeEvent: KeyboardEvent,
  command: EditableCommand | null
) =>
  !Hotkeys.isUndo(nativeEvent) &&
  !Hotkeys.isRedo(nativeEvent) &&
  isReadOnlyNativeEditingKey(nativeEvent, command);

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
  const textHost = anchorElement
    ? closestShadowAware(anchorElement, '[data-editor-node="text"]')
    : null;
  const textHostPath = textHost
    ? (getPliteNodePathFromDOMElement(textHost)?.join(',') ?? null)
    : null;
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

const shouldDeferBackspaceToNativeInput = (input: DefaultActionPhaseInput) =>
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
  suppressRepair = false,
}: {
  editor: ReactRuntimeEditor;
  event: ReactKeyboardEvent<HTMLDivElement>;
  handler?: EditableKeyDownHandler;
  suppressRepair?: boolean;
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

    // native-override: app onKeyDown claimed the keydown, so suppress the browser default action
    event.preventDefault();

    return keyDownHandled(
      shouldTreatEventAsHandled === true
        ? suppressRepair
          ? undefined
          : DEFAULT_MODEL_COMMAND_REPAIR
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
    const runtime = getMountedEditableDOMRuntime(editor);
    const coordinated = dispatchEditableCoordinatedHistory({
      direction,
      editor,
      readOnly,
      repeat: event.repeat,
      runtime,
    });

    if (coordinated === 'handled') return true;
    if (coordinated === 'blocked') return false;

    if (dispatchHistory) {
      dispatchHistory(direction);
      return true;
    }

    if (!runtime) return false;
    runtime.dispatchHistory(direction);
    return true;
  };

  const { root, target } = resolveEditableEventTarget(event);
  const classified = classifyEditorEditableTarget(editor, target, root);
  const nested = classified.kind === 'nested-editor' ? classified.nested : null;

  if (
    classified.kind === 'external-text' ||
    classified.kind === 'foreign-surface' ||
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
      isPlainTextKeyboardIntent(nativeEvent) &&
      !nativeEvent.isComposing &&
      !ReactEditor.isComposing(editor) &&
      !hasComposingForeignSurfaceForRoot(root)
    ) {
      // native-override: model replaces an expanded projected cross-root selection instead of mutating one DOM root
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
      // native-override: model owns destructive and break commands on a projected cross-root selection
      event.preventDefault();
      event.stopPropagation();
      applyEditableCommand({ command: projectedCommand, editor });
      DOMRootRuntime.resolveInputRuntime(editor).markCommandEditingEpochHandled(
        projectedCommand
      );

      return keyDownHandled(
        DEFAULT_MODEL_COMMAND_REPAIR,
        getSelectionFocusEditor({
          editor,
          getMountedViewEditor,
        })
      );
    }

    const insideForeignEditable = isForeignEditableTarget(target, root);
    const ownsHistory =
      !readOnly &&
      !event.isDefaultPrevented() &&
      !nativeEvent.defaultPrevented &&
      !hasComposingForeignSurfaceForRoot(root) &&
      classified.kind !== 'external-text' &&
      !(
        classified.kind === 'foreign-surface' &&
        classified.surface.getUndo?.() !== undefined
      ) &&
      nested?.kind !== 'foreign' &&
      !isNativeTextControlTarget(target) &&
      !insideForeignEditable;
    const historyDirection = ownsHistory
      ? Hotkeys.isRedo(nativeEvent)
        ? 'redo'
        : Hotkeys.isUndo(nativeEvent)
          ? 'undo'
          : null
      : null;

    if (historyDirection) {
      if (!replay(historyDirection)) return keyDownUnhandled();
      // native-override: model owns undo and redo history outside native text controls
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled();
    }

    if (nested?.kind === 'view') {
      return keyDownUnhandled();
    }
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

  if (readOnly && ReactEditor.hasEditableTarget(editor, target)) {
    if (!isComposingKeyEvent(event.nativeEvent)) {
      const userKeyDownResult = applyUserKeyDownHandler({
        editor,
        event,
        handler: onKeyDown,
        suppressRepair: true,
      });

      if (userKeyDownResult.handled) {
        return userKeyDownResult;
      }
    }

    const selection = readRuntimeSelection(editor);
    const readOnlyCommand = getEditableCommandFromKeyDown({
      event,
      selection,
    });

    if (
      isTargetDOMContentEditable(target) &&
      isReadOnlyNativeEditingKey(event.nativeEvent, readOnlyCommand)
    ) {
      // native-override: block native editing keys while a read-only target still has contentEditable DOM
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled({ forceRender: true, kind: 'force-render' });
    }

    const selectionRange = getRangeSelection(selection);
    const element =
      selectionRange && editorHasPath(editor, selectionRange.focus.path)
        ? NodeApi.parent(editor, selectionRange.focus.path)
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
      selection: selectionRange,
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

  if (!readOnly && ReactEditor.hasEditableTarget(editor, target)) {
    androidInputManagerRef.current?.handleKeyDown(event);

    const { nativeEvent } = event;

    // COMPAT: The composition end event isn't fired reliably in all browsers,
    // so we sometimes might end up stuck in a composition state even though we
    // aren't composing any more.
    if (ReactEditor.isComposing(editor) && !isComposingKeyEvent(nativeEvent)) {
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
      // native-override: authored preview keeps contentEditable for caret and history, so block editing keys
      event.preventDefault();
      event.stopPropagation();
      return keyDownHandled();
    }

    const userKeyDownResult = applyUserKeyDownHandler({
      editor,
      event,
      handler: onKeyDown,
      suppressRepair: dropsNativeEdits(editor, readOnly),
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
      isPlainTextKeyboardIntent(nativeEvent)
    ) {
      // native-override: model replaces an expanded projected cross-root selection instead of mutating one DOM root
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

    const isBlockModelSelection =
      SelectionApi.isNode(selection) || SelectionApi.isGrid(selection);

    if (isBlockModelSelection && isPlainTextKeyboardIntent(nativeEvent)) {
      // native-override: model-only selections (NodeSelection / GridCellSelection) have no native DOM text range, so model owns replacement text input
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
      isBlockModelSelection &&
      (Hotkeys.isOpenLine(nativeEvent) ||
        Hotkeys.isSoftBreak(nativeEvent) ||
        Hotkeys.isSplitBlock(nativeEvent))
    ) {
      // native-override: model-only selections (NodeSelection / GridCellSelection) have no native DOM text range, so model owns break insertion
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
      isPlainTextKeyboardIntent(nativeEvent)
    ) {
      const targetEditor = getMountedViewEditor?.(selectionRoot);

      if (targetEditor) {
        // native-override: selection lives in another mounted content root, so redirect text input there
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
      // native-override: model owns select-all across canonical document and virtualized viewport blocks
      event.preventDefault();
      const selectStartTarget = (() => {
        const rootNode = event.currentTarget.getRootNode() as
          | Document
          | ShadowRoot;
        const domSelection = getSelection(rootNode);

        return domSelection?.anchorNode ?? event.currentTarget;
      })();

      if (
        !dispatchEditableSelectStart(event.currentTarget, selectStartTarget) ||
        !event.currentTarget.isConnected
      ) {
        return keyDownHandled();
      }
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

    if (isPlainTextKeyboardIntent(nativeEvent)) {
      if (
        selectionSpansNativeTextInputBoundary({
          editor,
          selection: selectionRange,
        })
      ) {
        // native-override: model replaces selections spanning inline, void, or non-writable boundaries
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

      if (
        isViewportRuntime(viewportRuntime) &&
        viewportBackedSelection &&
        !isCollapsedSelectionBackedByEditableTextDOM({
          editor,
          inputController,
          selection: selectionRange,
        }) &&
        selection
      ) {
        // native-override: virtualized viewport-backed selection lacks mounted DOM, so model applies text input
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
        !supportsDOMBeforeInput(nativeEvent) &&
        selectionRange &&
        RangeApi.isExpanded(selectionRange) &&
        !ReactEditor.isComposing(editor)
      ) {
        // native-override: browsers without beforeinput require keydown model replacement for expanded ranges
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

      return keyDownUnhandled();
    }

    const selectedTopLevelIndex = SelectionApi.isNode(selection)
      ? selection.paths[0]?.[0]
      : SelectionApi.isGrid(selection)
        ? selection.focusCellPath[0]
        : selectionRange?.focus.path[0];
    const element = editor.read(
      (state) => state.nodes.get([selectedTopLevelIndex ?? 0])?.[0]
    );
    const isRTL = element
      ? getTextDirection(NodeApi.string(element)) === 'rtl'
      : false;

    const historyDirection = Hotkeys.isRedo(nativeEvent)
      ? 'redo'
      : Hotkeys.isUndo(nativeEvent)
        ? 'undo'
        : null;

    if (historyDirection) {
      if (!replay(historyDirection)) return keyDownUnhandled();
      // native-override: model owns undo and redo because prevented beforeinput leaves browser history out of sync
      event.preventDefault();
      return keyDownHandled();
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
      (SelectionApi.isNode(selection) || SelectionApi.isGrid(selection)) &&
      collapseNodeSelectionOnEscape(editor, selection, event.currentTarget)
    ) {
      // native-override: Escape collapsed model-only selection back to a caret, so consume the key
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

        // native-override: Chrome and Safari omit beforeinput when deleting a selected void, so model deletes it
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
      // native-override: model owns non-deferred destructive delete keydowns to prevent raw DOM deletion
      event.preventDefault();
      applyEditableCommand({ command: keyDownCommand, editor });
      DOMRootRuntime.resolveInputRuntime(editor).markCommandEditingEpochHandled(
        keyDownCommand
      );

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

      // native-override: model owns non-deferred break keydowns to avoid browser DOM block splitting
      event.preventDefault();
      applyEditableCommand({ command: keyDownCommand, editor });
      DOMRootRuntime.resolveInputRuntime(editor).markCommandEditingEpochHandled(
        keyDownCommand
      );

      const focusEditor = getSelectionFocusEditor({
        editor,
        getMountedViewEditor,
      });

      return keyDownHandled(
        {
          focus: true,
          forceRender: isInVoid || focusEditor !== editor,
          kind: 'repair-caret',
          selectionSourceTransition: {
            preferModelSelection: true,
            reason: 'model-command',
            selectionSource: 'model-owned',
          },
        },
        focusEditor
      );
    }

    // COMPAT: Browsers without beforeinput still need keydown fallback for
    // transpose-character (expanded-range typing, breaks, and deletes are
    // already handled above when supportsDOMBeforeInput is false).
    if (
      !supportsDOMBeforeInput(nativeEvent) &&
      Hotkeys.isTransposeCharacter(nativeEvent)
    ) {
      // native-override: browsers without beforeinput lack insertTranspose, so model transposes on keydown
      event.preventDefault();
      applyEditableCommand({
        command: { kind: 'transpose-character' },
        editor,
      });
      return keyDownHandled(DEFAULT_MODEL_COMMAND_REPAIR);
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
