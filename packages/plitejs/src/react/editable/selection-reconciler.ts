import {
  type FocusEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useRef,
} from 'react';

import { NodeApi, PathApi, type Range, RangeApi, SelectionApi } from '../..';
import { tripleClickedBlock } from '../../core/editor-commands';
import {
  containsShadowAware,
  type DOMRange,
  getDefaultView,
  getSelection,
  isDOMElement,
  isDOMNode,
  isDOMText,
} from '../../dom';
import {
  type DOMPhaseScheduler,
  EDITOR_TO_ELEMENT,
  EDITOR_TO_USER_SELECTION,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  findEditorDOMRootRuntime,
  isGeckoDOMHost,
  isWebKitDOMHost,
  IS_FOCUSED,
  IS_NODE_MAP_DIRTY,
  NODE_TO_ELEMENT,
  TRIPLE_CLICK,
} from '../../dom/internal';
import {
  isSelectableDOMSelection,
  supersedeFocusRequest,
} from '../../dom/plugin/dom-editor';
import { resolvePliteNodePath } from '../../dom/plugin/dom-node-path';
import {
  canWriteDOMSelection,
  clearEditableDOMSelection,
  focusedElementOnPage,
  getEventTargetInRoot,
  isElementFocused,
  isFocusInsideElement,
  isInactivePageFocus,
  readEditableDOMSelectionPoints,
} from '../../dom/plugin/dom-root-runtime';
import { resolveNextKeyCaret } from '../../dom/plugin/dom-view-caret';
import type { DOMSelectionPoints } from '../../dom/utils/selection-writes';
import { readOnlyInlineAt } from '../../editor/element-read-only';
import { readTextEdge } from '../../editor/point';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { getPointRoot } from '../root-key';
import {
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import { getInputEventTargetRanges } from './dom-input-event';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  type EditableDOMSelectionSyncOptions,
  type EditableInputController,
  executeEditableSelectionExport,
  isEditableOutsideFocusBoundarySettling,
  isEditableModelSelectionPreferred,
  isNativeDraggableTarget,
  isSelectionInEditorView,
  type SelectionChangeOrigin,
  setEditableModelSelectionPreference,
  syncEditableDOMSelectionToEditor,
} from './input-controller';
import {
  beginEditableNativeSelectionImport,
  isEditableComposingForDOMSelection,
  isEditableSelectionExportActive,
  isSelectionHeldForPendingImport,
} from './input-state';
import { isInteractiveEditableTarget } from './interaction-owner';
import {
  isVoid as editorIsVoid,
  above as editorAbove,
  range as editorRange,
  isInline as editorIsInline,
  void as editorVoid,
  hasPath as editorHasPath,
  getSelectionDOMRange,
  setEditorFocused,
  string as editorString,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';
import {
  decideWebKitProbeImport,
  getTextHostForDOMPoint,
} from './selection-controller';
import {
  resolvePliteRangeFromDOMSelection,
  resolvePliteRangeFromDOMTextRange,
} from './selection-dom-range';
import {
  shouldSkipDOMSelection,
  shouldSkipSelectionFocus,
} from './selection-side-effect-policy';
import {
  exportTripleClickSelectionToDOM,
  getTripleClickRange,
} from './selection-triple-click';
import {
  isEditableControlTarget,
  preferModelSelectionForSelectableOwnerTarget,
  preferModelSelectionForVoidTarget,
  resolveEditableClickTarget,
  resolveEditableVoidClickTarget,
  selectEditableSelectableOwnerPath,
  selectEditableSelectableOwnerTarget,
  selectEditableVoidPath,
  selectEditableVoidTarget,
  selectThenFocusUnlessMoved,
} from './selection-void-target';
import { decideSoftLineEndDelete } from './soft-line-end-delete';

export {
  selectEditableSelectableOwnerPath,
  selectEditableSelectableOwnerTarget,
  selectEditableVoidPath,
  selectEditableVoidTarget,
};

const isDecoratedTextHost = (textHost: Element | null | undefined) =>
  textHost?.getAttribute('data-editor-dom-sync-reason') === 'decoration';

const isDecoratedTextRange = (range: StaticRange | null) =>
  !!range &&
  (isDecoratedTextHost(getTextHostForDOMPoint(range.startContainer)) ||
    isDecoratedTextHost(getTextHostForDOMPoint(range.endContainer)));

export type EditableSelectionReconcilerState = Pick<
  EditableInputController['state'],
  | 'activeSelectionExport'
  | 'exportTokenSeq'
  | 'latestElement'
  | 'outsideFocusBoundarySettleUntil'
  | 'selectionAuthority'
>;

type EditableFocusHandler = (
  event: FocusEvent<HTMLDivElement>
) => boolean | void;

type EditableMouseHandler = (
  event: MouseEvent<HTMLDivElement>
) => boolean | void;

const isReactEventHandled = <
  EventType extends {
    isDefaultPrevented: () => boolean;
    isPropagationStopped: () => boolean;
  },
>({
  event,
  handler,
}: {
  event: EventType;
  handler?: (event: EventType) => boolean | void;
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

  return event.isDefaultPrevented() || event.isPropagationStopped();
};

export const applyEditableBlur = ({
  editor,
  event,
  onBlur,
  readOnly: _readOnly,
  state,
}: {
  editor: ReactRuntimeEditor;
  event: FocusEvent<HTMLDivElement>;
  onBlur?: EditableFocusHandler;
  readOnly: boolean;
  state: EditableSelectionReconcilerState;
}) => {
  if (
    // activeSelectionExport outlives the DOM selection write on a timer, so a
    // blur in that window is the write's own only while focus stays inside.
    (isEditableSelectionExportActive(state) &&
      ((isDOMNode(event.relatedTarget) &&
        containsShadowAware(event.currentTarget, event.relatedTarget)) ||
        isFocusInsideElement(event.currentTarget))) ||
    !ReactEditor.hasSelectableTarget(editor, event.target) ||
    isReactEventHandled({ event, handler: onBlur })
  ) {
    return;
  }

  // COMPAT: If the current `activeElement` is still the previous
  // one, this is due to the window being blurred when the tab
  // itself becomes unfocused, so we want to abort early to allow to
  // editor to stay focused when the tab becomes focused again.
  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
  const el = ReactEditor.editable(editor);

  if (!root || !el || state.latestElement === focusedElementOnPage(el)) {
    return;
  }

  const { relatedTarget } = event;

  // COMPAT: The event should be ignored if the focus is returning
  // to the editor from an embedded editable element (eg. an <input>
  // element inside a void node).
  if (relatedTarget === el) {
    return;
  }

  // COMPAT: The event should be ignored if the focus is moving from
  // the editor to inside a void node's spacer element.
  if (
    isDOMElement(relatedTarget) &&
    relatedTarget.hasAttribute('data-editor-spacer')
  ) {
    return;
  }

  // COMPAT: The event should be ignored if the focus is moving to a
  // non- editable section of an element that isn't a void node (eg.
  // a list item of the check list example).
  if (
    relatedTarget != null &&
    isDOMNode(relatedTarget) &&
    ReactEditor.hasDOMNode(editor, relatedTarget)
  ) {
    try {
      const node = ReactEditor.resolveNode(editor, relatedTarget);

      if (node && NodeApi.isElement(node) && !editorIsVoid(editor, node)) {
        return;
      }
    } catch {
      return;
    }
  }

  if (isWebKitDOMHost(root)) {
    clearEditableDOMSelection(el, { editor, policy: 'owned' });
  }

  if (
    isDOMElement(relatedTarget) &&
    !containsShadowAware(el, relatedTarget) &&
    !isInactivePageFocus(el, relatedTarget)
  ) {
    supersedeFocusRequest(editor);
  }

  IS_FOCUSED.delete(editor);
  setEditorFocused(editor, false);
};

export const applyEditableFocus = ({
  editor,
  event,
  onFocus,
  readOnly: _readOnly,
  state,
}: {
  editor: ReactRuntimeEditor;
  event: FocusEvent<HTMLDivElement>;
  onFocus?: EditableFocusHandler;
  readOnly: boolean;
  state: EditableSelectionReconcilerState;
}) => {
  if (
    !ReactEditor.hasEditableTarget(editor, event.target) ||
    isReactEventHandled({ event, handler: onFocus }) ||
    isEditableOutsideFocusBoundarySettling(state)
  ) {
    return false;
  }

  const el = ReactEditor.editable(editor);
  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);

  if (!el || !root) return false;

  const target = isDOMElement(event.target) ? event.target : el;
  const targetFocused =
    isElementFocused(el) || (target !== el && isElementFocused(target));

  if (!targetFocused) {
    return false;
  }

  // COMPAT: If the editor has nested editable elements, the focus
  // can go to them. In Firefox, this must be prevented because it
  // results in issues with keyboard navigation. (2017/03/30)
  if (isGeckoDOMHost(event) && event.target !== el) {
    state.latestElement = focusedElementOnPage(el);
    el.focus();
    return false;
  }

  state.latestElement = focusedElementOnPage(el);
  IS_FOCUSED.set(editor, true);
  setEditorFocused(editor, true);
  return true;
};

export const applyEditableClick = ({
  domPhaseScheduler,
  editor,
  event,
  onClick,
  inputController,
  readOnly,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  event: MouseEvent<HTMLDivElement>;
  inputController: EditableInputController;
  onClick?: EditableMouseHandler;
  readOnly: boolean;
}) => {
  const clickTarget = isDOMElement(event.currentTarget)
    ? getEventTargetInRoot(event.currentTarget, event.nativeEvent)
    : event.target;

  if (
    isInteractiveEditableTarget(
      editor,
      clickTarget,
      isDOMElement(event.currentTarget) ? event.currentTarget : null
    )
  ) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: true,
      selectionSource: 'app-owned',
    });
    return;
  }

  if (readOnly) {
    isReactEventHandled({ event, handler: onClick });
    return;
  }

  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
  const domHasNoRange = !!root && getSelection(root)?.rangeCount === 0;
  const modelSelectionOwnsClick =
    isEditableModelSelectionPreferred(inputController) &&
    (SelectionApi.isNode(readRuntimeSelection(editor)) || domHasNoRange);
  const modelTargetOwnsSelection =
    modelSelectionOwnsClick ||
    preferModelSelectionForSelectableOwnerTarget({
      editor,
      inputController,
      target: event.target,
    }) ||
    preferModelSelectionForVoidTarget({
      editor,
      inputController,
      target: event.target,
    });

  if (!modelTargetOwnsSelection) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: false,
      selectionSource: 'dom-current',
    });
  }

  if (!isReactEventHandled({ event, handler: onClick })) {
    const target =
      (isDOMNode(event.target)
        ? resolveEditableVoidClickTarget(editor, event.target)
        : null) ?? resolveEditableClickTarget(editor, event.target);

    if (!target) {
      return;
    }

    const { node, path } = target;

    if (
      event.detail === TRIPLE_CLICK &&
      path.length >= 1 &&
      !isEditableControlTarget(event.target, event.currentTarget)
    ) {
      const { block, range } = getTripleClickRange(
        editor,
        [node, path],
        editor.api.dom.resolveEventRange(event.nativeEvent)?.focus ?? null
      );

      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        selectionSource: 'model-owned',
      });
      writePliteViewSelection(editor, null, {
        place: () => {
          editor.update((tx) => {
            tx.selection.set(range);
            if (block) tx.annotations.set(tripleClickedBlock, block);
          });
        },
      });
      exportTripleClickSelectionToDOM({
        domPhaseScheduler,
        editor,
        inputController,
        range,
      });
      return;
    }

    // Firefox ends a drag selection with a click whose detail is 1, so only a
    // collapsed native selection is a caret click.
    if (
      isGeckoDOMHost(event) &&
      event.detail === 1 &&
      root &&
      getSelection(root)?.isCollapsed
    ) {
      const range = editor.api.dom.resolveEventRange(event.nativeEvent);
      const clickedInline =
        range && RangeApi.isCollapsed(range)
          ? editorAbove(editor, {
              at: range.anchor,
              match: (n) => NodeApi.isElement(n) && editorIsInline(editor, n),
            })
          : null;

      if (range && clickedInline) {
        setEditableModelSelectionPreference({
          inputController,
          preferModelSelection: true,
          selectionSource: 'model-owned',
        });
        writePliteViewSelection(editor, null, {
          place: () => {
            editor.update((tx) => {
              tx.selection.set(range);
            });
          },
        });
        return;
      }
    }

    const start = readTextEdge(editor, path, 'start');
    const end = readTextEdge(editor, path, 'end');

    if (!start || !end) return;

    const startVoid = editorVoid(editor, { at: start });
    const endVoid = editorVoid(editor, { at: end });

    if (
      startVoid &&
      endVoid &&
      PathApi.equals(startVoid[1], endVoid[1]) &&
      !isEditableControlTarget(event.target, event.currentTarget)
    ) {
      const range = editorRange(editor, start);
      selectThenFocusUnlessMoved(editor, () =>
        editor.update((tx) => {
          tx.selection.set(range);
        })
      );
    }
  }
};

export const preferNativePressSelection = (
  inputController: EditableInputController
) => {
  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: false,
    selectionSource: 'dom-current',
  });
  beginEditableNativeSelectionImport(inputController);
};

export const applyEditableMouseDown = ({
  editor,
  event,
  inputController,
  onMouseDown,
}: {
  editor: ReactRuntimeEditor;
  event: MouseEvent<HTMLDivElement>;
  inputController: EditableInputController;
  onMouseDown?: EditableMouseHandler;
}) => {
  inputController.state.outsideFocusBoundarySettleUntil = 0;
  if (
    inputController.state.activeIntent === 'model-selection-move' ||
    inputController.state.activeIntent === 'native-selection-move'
  ) {
    inputController.state.activeIntent = null;
  }

  const clickTarget = isDOMElement(event.currentTarget)
    ? getEventTargetInRoot(event.currentTarget, event.nativeEvent)
    : event.target;

  if (
    isInteractiveEditableTarget(
      editor,
      clickTarget,
      isDOMElement(event.currentTarget) ? event.currentTarget : null
    )
  ) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: true,
      selectionSource: 'app-owned',
    });
    onMouseDown?.(event);
    return null;
  }

  if (isNativeDraggableTarget(editor, event.target)) {
    onMouseDown?.(event);
    return false;
  }

  const modelTargetOwnsSelection =
    preferModelSelectionForSelectableOwnerTarget({
      editor,
      inputController,
      target: event.target,
    }) ||
    preferModelSelectionForVoidTarget({
      editor,
      inputController,
      target: event.target,
    });

  if (modelTargetOwnsSelection) {
    event.preventDefault();
  } else {
    preferNativePressSelection(inputController);
  }
  onMouseDown?.(event);
  return modelTargetOwnsSelection;
};

// A range end between two blocks, such as Firefox's (editor, 2) for a selection
// to the end of the second block, also names the end of the block before it.
const readEndOfBlockBefore = (
  editor: ReactRuntimeEditor,
  target: StaticRange
) => {
  const { endContainer, endOffset } = target;
  const before = isDOMElement(endContainer)
    ? endContainer.childNodes[endOffset - 1]
    : null;

  if (
    !isDOMElement(before) ||
    !before.hasAttribute('data-editor-node') ||
    endOffset === endContainer.childNodes.length
  ) {
    return null;
  }

  const node = ReactEditor.resolveNode(editor, before);

  if (!node || !NodeApi.isElement(node) || editorIsInline(editor, node)) {
    return null;
  }

  const path = resolvePliteNodePath(editor, node);

  return path ? readTextEdge(editor, path, 'end') : null;
};

export const syncSelectionForBeforeInput = ({
  allowDOMSelectionImport = true,
  data,
  editor,
  editorElement,
  event,
  forceModelOwnedTextInput = false,
  inputController,
  inputType: type,
  isCompositionChange,
  liveSelection = null,
  native,
  pendingNativeTextInputRepairOffset = null,
  pendingNativeTextInputRepairPathKey = null,
  preferModelSelectionForInput,
  root,
  selectionChangeOrigin = null,
  selection,
  textInputOwnership = null,
}: {
  allowDOMSelectionImport?: boolean;
  data: unknown;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  event: InputEvent;
  forceModelOwnedTextInput?: boolean;
  inputController?: EditableInputController;
  inputType: string;
  isCompositionChange: boolean;
  /**
   * The root's DOM selection when the event arrived, for the five character
   * and word deletes.
   */
  liveSelection?: DOMSelectionPoints | null;
  native: boolean;
  pendingNativeTextInputRepairOffset?: number | null;
  pendingNativeTextInputRepairPathKey?: string | null;
  preferModelSelectionForInput: boolean;
  root: Document | ShadowRoot;
  selectionChangeOrigin?: SelectionChangeOrigin | null;
  selection: Range | null;
  textInputOwnership?: EditableInputController['state']['textInputOwnership'];
}): {
  /**
   * Set when the delete removes nothing; `replacing` is the page's selection
   * when the model selection collapsed, or null when it did not collapse or
   * the page has no selection.
   */
  deletesNothing?: Readonly<{ replacing: DOMSelectionPoints | null }>;
  native: boolean;
  nativeBlocker?: string;
  selection: Range | null;
} => {
  let nextNative = native;
  let nativeBlocker: string | undefined;
  let nextSelection = selection;
  const canImportDOMSelection =
    allowDOMSelectionImport &&
    !isEditableComposingForDOMSelection(
      inputController,
      ReactEditor.isComposing(editor),
      { inputType: type, mode: 'before-input' }
    );
  const domSelection = getSelection(root);
  const domSelectionAnchorNode = domSelection?.anchorNode ?? null;
  const domSelectionAnchorElement = isDOMText(domSelectionAnchorNode)
    ? domSelectionAnchorNode.parentElement
    : isDOMElement(domSelectionAnchorNode)
      ? domSelectionAnchorNode
      : null;
  const domSelectionTextHost =
    domSelectionAnchorElement?.closest('[data-editor-node="text"]') ?? null;
  const domSelectionUsesProjectedTextHost =
    type === 'insertText' && isDecoratedTextHost(domSelectionTextHost);
  const hasProjectedViewSelection = readPliteViewSelection(editor) !== null;

  if (
    type === 'insertText' &&
    !isCompositionChange &&
    selection &&
    RangeApi.isCollapsed(selection) &&
    typeof data === 'string' &&
    data.length === 1 &&
    (forceModelOwnedTextInput ||
      domSelectionUsesProjectedTextHost ||
      hasProjectedViewSelection)
  ) {
    return {
      native: false,
      nativeBlocker: forceModelOwnedTextInput
        ? 'force-model-owned'
        : hasProjectedViewSelection
          ? 'projected-view-selection'
          : 'projected-text-host',
      selection,
    };
  }

  const domSelectionBelongsToEditor =
    !domSelection ||
    domSelection.rangeCount === 0 ||
    isSelectableDOMSelection(editor, domSelection);
  const pendingNativeTextInputRepairPath =
    pendingNativeTextInputRepairPathKey?.split(',').map(Number) ?? null;
  const pendingNativeTextInputRepairTextHostPath =
    domSelectionTextHost?.getAttribute('data-editor-path') ?? null;
  const pendingNativeTextInputRepairDOMOffset =
    domSelection?.isCollapsed && isDOMText(domSelection.anchorNode)
      ? domSelection.anchorOffset
      : null;

  if (
    canImportDOMSelection &&
    type === 'insertText' &&
    !preferModelSelectionForInput &&
    !forceModelOwnedTextInput &&
    !domSelectionUsesProjectedTextHost &&
    domSelection &&
    domSelectionBelongsToEditor &&
    pendingNativeTextInputRepairPathKey &&
    pendingNativeTextInputRepairPath &&
    pendingNativeTextInputRepairOffset != null &&
    pendingNativeTextInputRepairTextHostPath ===
      pendingNativeTextInputRepairPathKey &&
    pendingNativeTextInputRepairDOMOffset === pendingNativeTextInputRepairOffset
  ) {
    return {
      native: nextNative,
      selection: {
        anchor: {
          offset: pendingNativeTextInputRepairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
        focus: {
          offset: pendingNativeTextInputRepairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
      },
    };
  }

  const targetRanges = getInputEventTargetRanges(event);
  const targetRange = targetRanges.length === 1 ? targetRanges[0] : null;
  const targetRangeUsesProjectedTextHost =
    type === 'insertText' && isDecoratedTextRange(targetRange);
  const shouldPreferModelSelectionForInput =
    preferModelSelectionForInput ||
    forceModelOwnedTextInput ||
    hasProjectedViewSelection ||
    domSelectionUsesProjectedTextHost ||
    targetRangeUsesProjectedTextHost;
  if (
    type === 'insertText' &&
    (forceModelOwnedTextInput ||
      hasProjectedViewSelection ||
      domSelectionUsesProjectedTextHost ||
      targetRangeUsesProjectedTextHost)
  ) {
    nextNative = false;
    nativeBlocker = forceModelOwnedTextInput
      ? 'force-model-owned'
      : hasProjectedViewSelection
        ? 'projected-view-selection'
        : domSelectionUsesProjectedTextHost
          ? 'projected-dom-selection'
          : 'projected-target-range';
  }

  // Most deleting forward/backward input types can derive the target from the
  // current selection, but IME/focus cleanup can provide an expanded
  // beforeinput target range that must become the model delete range.
  let didUseBeforeInputTargetRange = false;
  if (canImportDOMSelection) {
    const nodeMapDirty = IS_NODE_MAP_DIRTY.get(editor);
    const textHostRange = targetRange
      ? resolvePliteRangeFromDOMTextRange(editor, targetRange, {
          requireCurrentRuntimeBinding: nodeMapDirty,
        })
      : null;
    const targetRangeBelongsToEditor =
      !!targetRange &&
      (textHostRange
        ? editorElement.contains(targetRange.startContainer) &&
          editorElement.contains(targetRange.endContainer)
        : ReactEditor.hasSelectableTarget(editor, targetRange.startContainer) &&
          ReactEditor.hasSelectableTarget(editor, targetRange.endContainer));
    let resolvedTarget: Range | null | undefined;
    const resolveTarget = () => {
      if (resolvedTarget === undefined) {
        resolvedTarget =
          textHostRange ??
          (nodeMapDirty || !targetRange
            ? null
            : ReactEditor.resolveRange(editor, targetRange, {
                exactMatch: false,
              }));
      }
      return resolvedTarget;
    };

    const softLineEndDelete =
      targetRange && targetRangeBelongsToEditor
        ? decideSoftLineEndDelete({
            editor,
            editorElement,
            inputType: type,
            liveSelection,
            resolveTarget,
            target: targetRange,
          })
        : null;

    if (softLineEndDelete) {
      const point =
        softLineEndDelete.kind === 'caret'
          ? softLineEndDelete.at
          : softLineEndDelete.collapse;
      const replacing =
        softLineEndDelete.kind === 'nothing' && point && domSelection
          ? readEditableDOMSelectionPoints(editorElement, domSelection)
          : null;

      if (point) {
        const caret = { anchor: point, focus: point };

        writePliteViewSelection(editor, null, {
          place: () => {
            editor.update((tx) => {
              tx.selection.set(caret);
            });
          },
        });
        nextSelection = caret;
      }

      return {
        ...(softLineEndDelete.kind === 'nothing'
          ? { deletesNothing: { replacing } }
          : {}),
        native: false,
        nativeBlocker: 'soft-line-end-delete',
        selection: nextSelection,
      };
    }

    if (
      targetRange &&
      domSelectionBelongsToEditor &&
      targetRangeBelongsToEditor
    ) {
      const range = resolveTarget();
      const staleBackwardInsertTextTargetRange =
        type === 'insertText' &&
        range &&
        RangeApi.isCollapsed(range) &&
        nextSelection &&
        RangeApi.isCollapsed(nextSelection) &&
        PathApi.equals(range.anchor.path, nextSelection.anchor.path) &&
        range.anchor.offset < nextSelection.anchor.offset;
      const heldStart =
        type.startsWith('delete') && nextSelection
          ? RangeApi.start(nextSelection)
          : null;
      const heldInline = heldStart && readOnlyInlineAt(editor, heldStart);
      const shouldUseTargetRange =
        range &&
        !staleBackwardInsertTextTargetRange &&
        !(
          heldStart &&
          heldInline &&
          RangeApi.edges(range).some(
            (edge) =>
              getPointRoot(edge) === getPointRoot(heldStart) &&
              PathApi.isAncestor(heldInline[1], edge.path)
          )
        ) &&
        !(
          shouldPreferModelSelectionForInput &&
          type === 'insertText' &&
          RangeApi.isCollapsed(range)
        ) &&
        (!type.startsWith('delete') ||
          type.startsWith('deleteBy') ||
          RangeApi.isExpanded(range));

      if (shouldUseTargetRange) {
        didUseBeforeInputTargetRange = true;
      }

      const covers = (candidate: Range) =>
        !!nextSelection &&
        (RangeApi.equals(nextSelection, candidate) ||
          RangeApi.equals(nextSelection, {
            anchor: candidate.focus,
            focus: candidate.anchor,
          }));
      const endOfBlockBefore =
        shouldUseTargetRange &&
        nextSelection &&
        RangeApi.isExpanded(nextSelection) &&
        !covers(range)
          ? readEndOfBlockBefore(editor, targetRange)
          : null;

      // A target range has no direction, so one that covers the current
      // selection keeps that selection and its direction.
      if (
        shouldUseTargetRange &&
        !covers(range) &&
        !(
          endOfBlockBefore &&
          covers({ anchor: range.anchor, focus: endOfBlockBefore })
        )
      ) {
        nextNative = false;
        nativeBlocker = 'target-range-selection-import';

        const selectionAnchor =
          !isCompositionChange &&
          type !== 'insertText' &&
          nextSelection &&
          editor.anchor(nextSelection, {
            association: 'inward',
            deletion: 'nearest',
          });

        writePliteViewSelection(editor, null, {
          place: () => {
            editor.update((tx) => {
              tx.selection.set(range);
            });
          },
        });
        nextSelection = range;

        if (selectionAnchor) {
          EDITOR_TO_USER_SELECTION.set(editor, selectionAnchor);
        }
      }
    }
  }

  if (
    canImportDOMSelection &&
    type === 'insertText' &&
    !didUseBeforeInputTargetRange &&
    !shouldPreferModelSelectionForInput &&
    domSelection &&
    domSelectionBelongsToEditor
  ) {
    const range =
      resolvePliteRangeFromDOMSelection(editor, domSelection, editorElement) ??
      (IS_NODE_MAP_DIRTY.get(editor)
        ? null
        : ReactEditor.resolveRange(editor, domSelection, {
            exactMatch: false,
          }));
    const pendingNativeTextInputRepairOwnsSelection =
      !!pendingNativeTextInputRepairPathKey &&
      !!pendingNativeTextInputRepairPath &&
      !!range &&
      RangeApi.isCollapsed(range);
    const pendingNativeTextInputRepairOwnsPoint =
      pendingNativeTextInputRepairOwnsSelection &&
      pendingNativeTextInputRepairOffset != null &&
      pendingNativeTextInputRepairDOMOffset ===
        pendingNativeTextInputRepairOffset;
    const pendingNativeTextInputRepairOwnsDifferentPath =
      pendingNativeTextInputRepairOwnsSelection &&
      !PathApi.equals(range.anchor.path, pendingNativeTextInputRepairPath);
    const pendingNativeTextInputRepairOwnsDifferentOffset =
      pendingNativeTextInputRepairOwnsSelection &&
      pendingNativeTextInputRepairOffset != null &&
      pendingNativeTextInputRepairDOMOffset !==
        pendingNativeTextInputRepairOffset;
    const staleBackwardSamePathTextInputDOMSelection =
      !!range &&
      RangeApi.isCollapsed(range) &&
      !!nextSelection &&
      RangeApi.isCollapsed(nextSelection) &&
      PathApi.equals(range.anchor.path, nextSelection.anchor.path) &&
      range.anchor.offset < nextSelection.anchor.offset;
    const modelOwnedMismatchedSamePathTextInputDOMSelection =
      textInputOwnership === 'model' &&
      selectionChangeOrigin !== 'native-user' &&
      !!range &&
      RangeApi.isCollapsed(range) &&
      !!nextSelection &&
      RangeApi.isCollapsed(nextSelection) &&
      PathApi.equals(range.anchor.path, nextSelection.anchor.path) &&
      range.anchor.offset !== nextSelection.anchor.offset;
    const staleBackwardTextInputDOMSelection =
      pendingNativeTextInputRepairOwnsSelection &&
      staleBackwardSamePathTextInputDOMSelection;
    const staleRepairInducedTextInputDOMSelection =
      selectionChangeOrigin === 'repair-induced' &&
      staleBackwardSamePathTextInputDOMSelection;

    if (
      modelOwnedMismatchedSamePathTextInputDOMSelection ||
      staleRepairInducedTextInputDOMSelection ||
      pendingNativeTextInputRepairOwnsDifferentPath ||
      pendingNativeTextInputRepairOwnsDifferentOffset ||
      staleBackwardTextInputDOMSelection
    ) {
      nextNative = false;
      nativeBlocker = modelOwnedMismatchedSamePathTextInputDOMSelection
        ? 'model-owned-dom-selection'
        : staleRepairInducedTextInputDOMSelection
          ? 'stale-repair-selection'
          : pendingNativeTextInputRepairOwnsDifferentPath
            ? 'pending-repair-path'
            : pendingNativeTextInputRepairOwnsDifferentOffset
              ? 'pending-repair-offset'
              : 'stale-dom-selection';
    } else if (
      pendingNativeTextInputRepairOwnsSelection &&
      pendingNativeTextInputRepairPath &&
      PathApi.equals(range.anchor.path, pendingNativeTextInputRepairPath) &&
      (pendingNativeTextInputRepairOffset == null ||
        pendingNativeTextInputRepairOwnsPoint)
    ) {
      nextNative = native;
      const repairOffset =
        pendingNativeTextInputRepairOffset ?? range.anchor.offset;
      nextSelection = {
        anchor: {
          offset: repairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
        focus: {
          offset: repairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
      };
    } else if (
      range &&
      (!nextSelection || !RangeApi.equals(nextSelection, range))
    ) {
      nextNative = false;
      nativeBlocker = 'dom-selection-import';
      writePliteViewSelection(editor, null, {
        place: () => {
          editor.update((tx) => {
            tx.selection.set(range);
          });
        },
      });
      nextSelection = range;
    }
  }

  if (
    canImportDOMSelection &&
    type !== 'insertText' &&
    !type.startsWith('delete') &&
    domSelection &&
    domSelectionBelongsToEditor &&
    !IS_NODE_MAP_DIRTY.get(editor)
  ) {
    const range =
      resolvePliteRangeFromDOMSelection(editor, domSelection, editorElement) ??
      ReactEditor.resolveRange(editor, domSelection, {
        exactMatch: false,
      });

    if (range && (!nextSelection || !RangeApi.equals(nextSelection, range))) {
      nextNative = false;
      writePliteViewSelection(editor, null, {
        place: () => {
          editor.update((tx) => {
            tx.selection.set(range);
          });
        },
      });
      nextSelection = range;
    }
  }

  if (
    type === 'insertText' &&
    typeof data === 'string' &&
    (!nextSelection || !editorHasPath(editor, nextSelection.anchor.path)) &&
    editorString(editor, []) === ''
  ) {
    const firstText = Array.from(NodeApi.texts(editor))[0];

    if (firstText) {
      const [, path] = firstText;
      const range = editorRange(editor, { path, offset: 0 });
      writePliteViewSelection(editor, null, {
        place: () => {
          editor.update((tx) => {
            tx.selection.set(range);
          });
        },
      });
      nextSelection = range;
    }
  }

  if (
    canImportDOMSelection &&
    type.startsWith('delete') &&
    !didUseBeforeInputTargetRange &&
    !shouldPreferModelSelectionForInput
  ) {
    const range =
      domSelectionBelongsToEditor && domSelection
        ? resolvePliteRangeFromDOMSelection(editor, domSelection, editorElement)
        : null;

    if (range && (!nextSelection || !RangeApi.equals(nextSelection, range))) {
      writePliteViewSelection(editor, null, {
        place: () => {
          editor.update((tx) => {
            tx.selection.set(range);
          });
        },
      });
      nextSelection = range;
    }
  }

  return {
    native: nextNative,
    ...(nativeBlocker ? { nativeBlocker } : {}),
    selection: nextSelection,
  };
};

export const restoreUserSelectionAfterBeforeInput = ({
  editor,
}: {
  editor: ReactRuntimeEditor;
}) => {
  // Restore the actual user section if nothing manually set it.
  const toRestore = EDITOR_TO_USER_SELECTION.get(editor)?.release();
  EDITOR_TO_USER_SELECTION.delete(editor);
  const currentSelection = readRuntimeSelection(editor);
  const currentRange = getSelectionDOMRange(editor, currentSelection);

  if (
    toRestore &&
    (!currentRange || !RangeApi.equals(currentRange, toRestore))
  ) {
    writePliteViewSelection(editor, null, {
      place: () => {
        editor.update((tx) => {
          tx.selection.set(toRestore);
        });
      },
    });
  }
};

export const handleWebKitShadowDOMBeforeInput = ({
  editor,
  event,
  webKitProbeActive,
  root,
  window,
}: {
  editor: ReactRuntimeEditor;
  event: InputEvent;
  webKitProbeActive: RefObject<boolean>;
  root: globalThis.Node;
  window: Window & typeof globalThis;
}) => {
  const rootWindow = root.ownerDocument?.defaultView ?? window;
  const ShadowRootConstructor = rootWindow.ShadowRoot;

  if (
    !(
      webKitProbeActive.current &&
      isWebKitDOMHost(root) &&
      ShadowRootConstructor &&
      root instanceof ShadowRootConstructor
    )
  ) {
    return false;
  }

  const ranges = getInputEventTargetRanges(event);
  const range = ranges[0];

  if (!range) {
    return true;
  }

  const newRange = new rootWindow.Range();

  newRange.setStart(range.startContainer, range.startOffset);
  newRange.setEnd(range.endContainer, range.endOffset);

  // Translate the DOM Range into a Plite Range
  const pliteRange = ReactEditor.resolveRange(editor, newRange, {
    exactMatch: false,
  });

  if (!pliteRange) {
    return true;
  }

  const backward = rootWindow.getSelection()?.direction === 'backward';
  const decision = decideWebKitProbeImport(editor, newRange, backward);

  if (decision.verdict === 'sync' || decision.verdict === 'claim') {
    decision.write(() => {
      writePliteViewSelection(editor, null, {
        place: () => {
          editor.update((tx) => {
            tx.selection.set(
              backward
                ? { anchor: pliteRange.focus, focus: pliteRange.anchor }
                : pliteRange
            );
          });
        },
      });
    });
  }

  event.preventDefault();
  event.stopImmediatePropagation();
  return true;
};

export const useEditableSelectionReconciler = ({
  viewportBackedSelection,
  runtime,
  scrollSelectionIntoView,
}: {
  viewportBackedSelection: boolean;
  runtime: EditableDOMRuntime;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
}) => {
  const { androidInputManagerRef, editor, rootRef, state } = runtime;
  const reconciledRuntime = useRef<EditableDOMRuntime | null>(null);
  useIsomorphicLayoutEffect(() => {
    // Update element-related weak maps with the DOM element ref.
    const editorWindow = rootRef.current
      ? getDefaultView(rootRef.current)
      : null;
    if (rootRef.current && editorWindow) {
      EDITOR_TO_WINDOW.set(editor, editorWindow);
      EDITOR_TO_ELEMENT.set(editor, rootRef.current);
      NODE_TO_ELEMENT.set(editor, rootRef.current);
      ELEMENT_TO_NODE.set(rootRef.current, editor);
    } else {
      NODE_TO_ELEMENT.delete(editor);
    }

    // Make sure the DOM selection state is in sync.
    const selection = resolveNextKeyCaret(editor, rootRef.current);
    const initialMount = reconciledRuntime.current !== runtime;
    reconciledRuntime.current = runtime;
    // Reading native selection can force layout before sibling adapters mount.
    // A fresh view with no model selection has nothing to export or clear.
    if (initialMount && !selection) return undefined;
    // Body is temporarily active between native blur and focus. An unfocused
    // sibling must not export selection and steal that keyboard transition.
    if (
      runtime.connected &&
      findEditorDOMRootRuntime(editor)?.adapter !== runtime
    ) {
      return undefined;
    }

    const root = ReactEditor.resolveDocumentOrShadowRoot(editor);

    if (!root) return undefined;

    if (!isSelectionInEditorView(editor, selection)) {
      return undefined;
    }

    if (!ReactEditor.isFocused(editor)) {
      return undefined;
    }

    const skipFocus = shouldSkipSelectionFocus(editor);

    if (runtime.externalText.focusSelection({ allowFocus: !skipFocus })) {
      return undefined;
    }

    if (runtime.shouldDeferCompositionSelectionExport()) {
      return undefined;
    }

    if (isEditableOutsideFocusBoundarySettling(state)) {
      return undefined;
    }

    const domSelection = getSelection(root);

    if (!domSelection || androidInputManagerRef.current?.hasPendingAction()) {
      return undefined;
    }

    const editorElementForActiveTarget = rootRef.current;

    if (
      !editorElementForActiveTarget ||
      isInteractiveEditableTarget(
        editor,
        focusedElementOnPage(editorElementForActiveTarget),
        editorElementForActiveTarget
      )
    ) {
      return undefined;
    }

    if (
      skipFocus
        ? !isElementFocused(editorElementForActiveTarget)
        : !canWriteDOMSelection(editorElementForActiveTarget, editor)
    ) {
      return undefined;
    }

    if (shouldSkipDOMSelection(editor)) {
      return undefined;
    }

    if (
      isSelectionHeldForPendingImport(
        runtime.inputController,
        editor,
        editorElementForActiveTarget
      )
    ) {
      return undefined;
    }

    let cleanup: (() => void) | undefined;

    syncEditableDOMSelectionToEditor({
      editor,
      editorElement: editorElementForActiveTarget,
      options: {
        mode: 'reconcile',
        onCleanup: (fn) => {
          cleanup = fn;
        },
      },
      runtime,
      scrollSelectionIntoView,
      state,
      viewportBackedSelection,
    });

    return cleanup;
  });

  const syncDOMSelectionToEditor = useCallback(
    (options?: EditableDOMSelectionSyncOptions) => {
      let exported = false;

      executeEditableSelectionExport({
        exportSelection: () => {
          exported = syncEditableDOMSelectionToEditor({
            editor,
            editorElement: rootRef.current ?? undefined,
            options,
            scrollSelectionIntoView,
            viewportBackedSelection,
            state,
          });
        },
        selectionPolicy: { kind: 'export-model', reason: 'model-owned' },
      });

      return exported;
    },
    [editor, rootRef, scrollSelectionIntoView, viewportBackedSelection, state]
  );

  return { syncDOMSelectionToEditor };
};
