import {
  type FocusEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useRef,
} from 'react';

import {
  NodeApi,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
} from '../..';
import { tripleClickedBlock } from '../../core/editor-commands';
import { isModelOnlySelection } from '../../core/selection-protocol';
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
  IS_NODE_MAP_DIRTY,
  readEditableDOMSelectionEndpoints,
  TRIPLE_CLICK,
} from '../../dom/internal';
import {
  isSelectableDOMSelection,
  supersedeFocusRequest,
} from '../../dom/plugin/dom-editor';
import {
  findRegisteredDOMNode,
  resolvePliteNodePath,
} from '../../dom/plugin/dom-node-path';
import {
  canWriteDOMSelection,
  clearEditableDOMSelection,
  focusedElementOnPage,
  getEventTargetInRoot,
  isElementFocused,
  isFocusInsideElement,
  isInactivePageFocus,
} from '../../dom/plugin/dom-root-runtime';
import { resolveNextKeyCaret } from '../../dom/plugin/dom-view-caret';
import { readOnlyInlineAt } from '../../editor/element-read-only';
import { readTextEdge } from '../../editor/point';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { getPointRoot } from '../root-key';
import {
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import { getInputEventTargetRanges } from './dom-input-event';
import {
  type EditableDOMRuntime,
  getMountedEditableDOMRuntime,
} from './editable-dom-runtime';
import {
  type EditableInputController,
  executeEditableSelectionExport,
  isEditableOutsideFocusBoundarySettling,
  isEditableModelSelectionPreferred,
  isNativeDraggableTarget,
  isSelectionInEditorView,
  type SelectionChangeOrigin,
  setEditableModelSelectionPreference,
} from './input-controller';
import {
  beginEditableNativeSelectionImport,
  isEditableComposingForDOMSelection,
  isEditableSelectionExportActive,
  isSelectionHeldForPendingImport,
} from './input-state';
import {
  isEditableEventHandled,
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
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
  withViewPointRoot,
  withViewRangeRoot,
} from './selection-dom-range';
import {
  type EditableDOMSelectionSyncOptions,
  syncEditableDOMSelectionToEditor,
} from './selection-export';
import {
  shouldSkipDOMSelection,
  shouldSkipSelectionFocus,
} from './selection-side-effect-policy';
import {
  exportTripleClickSelectionToDOM,
  getTripleClickRange,
} from './selection-triple-click';
import {
  isNonSelectableControlOrChrome,
  preferModelSelectionForSelectableOwnerTarget,
  preferModelSelectionForVoidTarget,
  resolveEditableClickTarget,
  resolveEditableVoidClickTarget,
  selectEditableSelectableOwnerTarget,
  selectEditableVoidTarget,
  selectThenFocusUnlessMoved,
} from './selection-void-target';

export { selectEditableSelectableOwnerTarget, selectEditableVoidTarget };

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
  const { target: blurTarget } = resolveEditableEventTarget(event);

  if (
    // activeSelectionExport outlives the DOM selection write on a timer, so a
    // blur in that window is the write's own only while focus stays inside.
    (isEditableSelectionExportActive(state) &&
      ((isDOMNode(event.relatedTarget) &&
        containsShadowAware(event.currentTarget, event.relatedTarget)) ||
        isFocusInsideElement(event.currentTarget))) ||
    !ReactEditor.hasSelectableTarget(editor, blurTarget) ||
    isEditableEventHandled({ event, handler: onBlur })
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
  const { target: focusTarget } = resolveEditableEventTarget(event);

  if (
    !ReactEditor.hasEditableTarget(editor, focusTarget) ||
    isEditableEventHandled({ event, handler: onFocus }) ||
    isEditableOutsideFocusBoundarySettling(state)
  ) {
    return false;
  }

  const el = ReactEditor.editable(editor);
  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);

  if (!el || !root) return false;

  const target = isDOMElement(focusTarget) ? focusTarget : el;
  const targetFocused =
    isElementFocused(el) || (target !== el && isElementFocused(target));

  if (!targetFocused) {
    return false;
  }

  // COMPAT: If the editor has nested editable elements, the focus
  // can go to them. In Firefox, this must be prevented because it
  // results in issues with keyboard navigation. (2017/03/30)
  if (isGeckoDOMHost(event) && focusTarget !== el) {
    state.latestElement = focusedElementOnPage(el);
    el.focus({ preventScroll: true });
    return false;
  }

  state.latestElement = focusedElementOnPage(el);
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
    isEditableEventHandled({ event, handler: onClick });
    return;
  }

  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
  const domSelection = root ? getSelection(root) : null;
  const domSelectionEndpoints = domSelection
    ? readEditableDOMSelectionEndpoints(event.currentTarget, domSelection)
    : null;
  const domHasNoRange =
    !!domSelectionEndpoints &&
    !domSelectionEndpoints.anchorNode &&
    !domSelectionEndpoints.focusNode;
  const modelSelectionOwnsClick =
    isEditableModelSelectionPreferred(inputController) &&
    (isModelOnlySelection(readRuntimeSelection(editor)) || domHasNoRange);
  const modelTargetOwnsSelection =
    modelSelectionOwnsClick ||
    preferModelSelectionForSelectableOwnerTarget({
      editor,
      inputController,
      target: clickTarget,
    }) ||
    preferModelSelectionForVoidTarget({
      editor,
      inputController,
      target: clickTarget,
    });

  if (!modelTargetOwnsSelection) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: false,
      selectionSource: 'dom-current',
    });
  }

  if (!isEditableEventHandled({ event, handler: onClick })) {
    const target =
      (isDOMNode(clickTarget)
        ? resolveEditableVoidClickTarget(editor, clickTarget)
        : null) ??
      resolveEditableClickTarget(editor, clickTarget ?? event.target);

    if (!target) {
      return;
    }

    const { node, path } = target;

    if (
      event.detail === TRIPLE_CLICK &&
      path.length >= 1 &&
      !isNonSelectableControlOrChrome(clickTarget, event.currentTarget)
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
        editorElement: event.currentTarget,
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

    const rawStart = readTextEdge(editor, path, 'start');
    const rawEnd = readTextEdge(editor, path, 'end');

    if (!rawStart || !rawEnd) return;

    const start = withViewPointRoot(editor, rawStart);
    const end = withViewPointRoot(editor, rawEnd);

    const startVoid = editorVoid(editor, { at: start });
    const endVoid = editorVoid(editor, { at: end });

    if (
      startVoid &&
      endVoid &&
      PathApi.equals(startVoid[1], endVoid[1]) &&
      !isNonSelectableControlOrChrome(clickTarget, event.currentTarget)
    ) {
      const range = withViewRangeRoot(editor, editorRange(editor, start));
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

  if (
    (event.button ?? 0) !== 0 ||
    isNativeDraggableTarget(editor, clickTarget)
  ) {
    onMouseDown?.(event);
    return false;
  }

  const modelTargetOwnsSelection =
    preferModelSelectionForSelectableOwnerTarget({
      editor,
      inputController,
      target: clickTarget,
    }) ||
    preferModelSelectionForVoidTarget({
      editor,
      inputController,
      target: clickTarget,
    });

  if (modelTargetOwnsSelection) {
    // native-override: primary press on a non-draggable void or object surface is owned by model selection so the browser must not place a DOM caret
    event.preventDefault();
  } else {
    preferNativePressSelection(inputController);
  }
  onMouseDown?.(event);
  return modelTargetOwnsSelection;
};

const readTextEdgeInView = (
  editor: ReactRuntimeEditor,
  path: readonly number[],
  edge: 'end' | 'start'
) => {
  const edgePoint = readTextEdge(editor, [...path], edge);

  return edgePoint ? withViewPointRoot(editor, edgePoint) : null;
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

  return path ? readTextEdgeInView(editor, path, 'end') : null;
};

// A range start between two blocks, at (editor, index of the block), also names
// the start of that block.
const readStartOfBlockAt = (
  editor: ReactRuntimeEditor,
  target: StaticRange
) => {
  const { startContainer, startOffset } = target;
  const after = isDOMElement(startContainer)
    ? startContainer.childNodes[startOffset]
    : null;

  if (!isDOMElement(after) || !after.hasAttribute('data-editor-node')) {
    return null;
  }

  const node = ReactEditor.resolveNode(editor, after);

  if (!node || !NodeApi.isElement(node) || editorIsInline(editor, node)) {
    return null;
  }

  const path = resolvePliteNodePath(editor, node);

  return path ? readTextEdgeInView(editor, path, 'start') : null;
};

const equivalentExpandedBoundaryPoints = (
  editor: ReactRuntimeEditor,
  point: Point
): Point[] => {
  const equivalents: Point[] = [point];

  if (point.path.length > 1) {
    const parentPath = point.path.slice(0, -1);
    const childIndex = point.path.at(-1);
    if (childIndex === undefined) return equivalents;
    const parent = editorHasPath(editor, parentPath)
      ? NodeApi.get(editor, parentPath)
      : null;

    if (parent && NodeApi.isElement(parent)) {
      const leaf = parent.children[childIndex];

      if (leaf && NodeApi.isText(leaf)) {
        if (point.offset === leaf.text.length) {
          const nextSibling = parent.children[childIndex + 1];

          if (nextSibling && NodeApi.isText(nextSibling)) {
            equivalents.push(
              withViewPointRoot(editor, {
                offset: 0,
                path: [...parentPath, childIndex + 1],
              })
            );
          }
        }
        if (point.offset === 0 && childIndex > 0) {
          const prevSibling = parent.children[childIndex - 1];

          if (prevSibling && NodeApi.isText(prevSibling)) {
            equivalents.push(
              withViewPointRoot(editor, {
                offset: prevSibling.text.length,
                path: [...parentPath, childIndex - 1],
              })
            );
          }
        }
      }
    }
  }

  const voidEntry = editorVoid(editor, { at: point });

  if (voidEntry) {
    const voidStart = readTextEdgeInView(editor, voidEntry[1], 'start');
    const voidEnd = readTextEdgeInView(editor, voidEntry[1], 'end');

    if (voidStart) equivalents.push(voidStart);
    if (voidEnd) equivalents.push(voidEnd);
  }

  return equivalents;
};

const isAdjacentNextBlockZeroEndSpelling = (
  editor: ReactRuntimeEditor,
  targetRange: StaticRange,
  selEnd: Point,
  candEnd: Point
) => {
  if (
    isDOMText(targetRange.endContainer) ||
    candEnd.offset !== 0 ||
    getPointRoot(selEnd) !== getPointRoot(candEnd) ||
    !PointApi.isBefore(selEnd, candEnd)
  ) {
    return false;
  }
  if (
    !editorHasPath(editor, selEnd.path) ||
    !editorHasPath(editor, candEnd.path)
  ) {
    return false;
  }

  const selLeaf = NodeApi.get(editor, selEnd.path);

  if (!NodeApi.isText(selLeaf) || selEnd.offset !== selLeaf.text.length) {
    return false;
  }
  if (
    editorVoid(editor, { at: selEnd }) ||
    editorVoid(editor, { at: candEnd })
  ) {
    return false;
  }

  let count = 0;

  for (const _ of NodeApi.texts(editor, {
    from: selEnd.path,
    to: candEnd.path,
  })) {
    if ((count += 1) > 2) return false;
  }

  return count === 2;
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
  native: boolean;
  pendingNativeTextInputRepairOffset?: number | null;
  pendingNativeTextInputRepairPathKey?: string | null;
  preferModelSelectionForInput: boolean;
  root: Document | ShadowRoot;
  selectionChangeOrigin?: SelectionChangeOrigin | null;
  selection: Range | null;
  textInputOwnership?: EditableInputController['state']['textInputOwnership'];
}): {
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
  const domSelectionEndpoints = readEditableDOMSelectionEndpoints(
    root,
    domSelection
  );
  const domSelectionAnchorNode = domSelectionEndpoints.anchorNode;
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

  let cachedTargetRanges: readonly StaticRange[] | null = null;
  const getTargetRanges = () => {
    cachedTargetRanges ??= getInputEventTargetRanges(event);

    return cachedTargetRanges;
  };
  const getSingleTargetRange = () => {
    const ranges = getTargetRanges();

    return ranges.length === 1 ? ranges[0] : null;
  };
  const getTargetRangeUsesProjectedTextHost = () =>
    type === 'insertText' && isDecoratedTextRange(getSingleTargetRange());
  const domSelectionBelongsToEditor =
    !domSelection ||
    (!domSelectionEndpoints.anchorNode && !domSelectionEndpoints.focusNode) ||
    isSelectableDOMSelection(editor, domSelection);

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
    const canKeepNativeDespiteModelGuard =
      !!inputController &&
      forceModelOwnedTextInput &&
      nextNative &&
      !hasProjectedViewSelection &&
      !domSelectionUsesProjectedTextHost &&
      !getTargetRangeUsesProjectedTextHost() &&
      domSelectionBelongsToEditor &&
      domSelectionEndpoints.isCollapsed &&
      isDOMText(domSelectionAnchorNode) &&
      !!domSelectionTextHost &&
      !inputController.state.isComposing &&
      inputController.state.selectionAuthority.reason !== 'composition' &&
      inputController.state.selectionAuthority.reason !== 'viewport-backed' &&
      inputController.state.selectionAuthority.reason !== 'browser-handle' &&
      (() => {
        const domPoint = ReactEditor.resolvePoint(
          editor,
          [domSelectionAnchorNode, domSelectionEndpoints.anchorOffset],
          { exactMatch: true }
        );

        return (
          !!domPoint &&
          getPointRoot(domPoint) === getPointRoot(selection.anchor) &&
          PathApi.equals(domPoint.path, selection.anchor.path) &&
          domPoint.offset === selection.anchor.offset
        );
      })();

    if (canKeepNativeDespiteModelGuard && inputController) {
      if (inputController.state.selectionAuthority.textInputGuard > 0) {
        inputController.state.selectionAuthority = {
          ...inputController.state.selectionAuthority,
          textInputGuard: 0,
        };
      }

      return {
        native: true,
        selection,
      };
    }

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

  const pendingNativeTextInputRepairPath =
    pendingNativeTextInputRepairPathKey?.split(',').map(Number) ?? null;
  const pendingNativeTextInputRepairTextHostPath = domSelectionTextHost
    ? (getPliteNodePathFromDOMElement(domSelectionTextHost)?.join(',') ?? null)
    : null;
  const pendingNativeTextInputRepairDOMOffset =
    domSelection &&
    domSelectionEndpoints.isCollapsed &&
    isDOMText(domSelectionAnchorNode)
      ? domSelectionEndpoints.anchorOffset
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
      selection: withViewRangeRoot(editor, {
        anchor: {
          offset: pendingNativeTextInputRepairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
        focus: {
          offset: pendingNativeTextInputRepairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
      }),
    };
  }

  const targetRange = getSingleTargetRange();
  const targetRangeUsesProjectedTextHost =
    getTargetRangeUsesProjectedTextHost();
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
        ? containsShadowAware(editorElement, targetRange.startContainer) &&
          containsShadowAware(editorElement, targetRange.endContainer)
        : ReactEditor.hasSelectableTarget(editor, targetRange.startContainer) &&
          ReactEditor.hasSelectableTarget(editor, targetRange.endContainer));
    if (
      targetRange &&
      domSelectionBelongsToEditor &&
      targetRangeBelongsToEditor
    ) {
      const rawRange =
        textHostRange ??
        (nodeMapDirty
          ? null
          : ReactEditor.resolveRange(editor, targetRange, {
              exactMatch: false,
            }));
      const range = rawRange ? withViewRangeRoot(editor, rawRange) : null;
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

      const covers = (candidate: Range) => {
        if (!nextSelection) return false;
        if (
          RangeApi.equals(nextSelection, candidate) ||
          RangeApi.equals(nextSelection, {
            anchor: candidate.focus,
            focus: candidate.anchor,
          })
        ) {
          return true;
        }
        if (
          !RangeApi.isExpanded(nextSelection) ||
          !RangeApi.isExpanded(candidate)
        ) {
          return false;
        }

        const [selStart, selEnd] = RangeApi.edges(nextSelection);
        const [candStart, candEnd] = RangeApi.edges(candidate);
        const startCandidates = equivalentExpandedBoundaryPoints(
          editor,
          candStart
        );
        const startOfBlock = readStartOfBlockAt(editor, targetRange);

        if (startOfBlock) startCandidates.push(startOfBlock);
        if (!startCandidates.some((pt) => PointApi.equals(pt, selStart))) {
          return false;
        }

        const endCandidates = equivalentExpandedBoundaryPoints(editor, candEnd);
        const endOfBlock = readEndOfBlockBefore(editor, targetRange);

        if (endOfBlock) endCandidates.push(endOfBlock);

        return (
          endCandidates.some((pt) => PointApi.equals(pt, selEnd)) ||
          isAdjacentNextBlockZeroEndSpelling(
            editor,
            targetRange,
            selEnd,
            candEnd
          )
        );
      };

      // A target range has no direction, so one that covers the current
      // selection keeps that selection and its direction.
      if (shouldUseTargetRange && !covers(range)) {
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

  const resolveBeforeInputDOMSelectionRange = (): Range | null => {
    if (!domSelection || !domSelectionBelongsToEditor) return null;

    const rawRange =
      resolvePliteRangeFromDOMSelection(editor, domSelection, editorElement) ??
      (IS_NODE_MAP_DIRTY.get(editor)
        ? null
        : ReactEditor.resolveRange(editor, domSelection, {
            exactMatch: false,
          }));

    return rawRange ? withViewRangeRoot(editor, rawRange) : null;
  };

  if (
    canImportDOMSelection &&
    type === 'insertText' &&
    !didUseBeforeInputTargetRange &&
    !shouldPreferModelSelectionForInput &&
    domSelection &&
    domSelectionBelongsToEditor
  ) {
    const range = resolveBeforeInputDOMSelectionRange();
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
      nextSelection = withViewRangeRoot(editor, {
        anchor: {
          offset: repairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
        focus: {
          offset: repairOffset,
          path: [...pendingNativeTextInputRepairPath],
        },
      });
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
    !didUseBeforeInputTargetRange &&
    domSelection &&
    domSelectionBelongsToEditor &&
    !IS_NODE_MAP_DIRTY.get(editor)
  ) {
    const range = resolveBeforeInputDOMSelectionRange();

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
      const range = withViewRangeRoot(
        editor,
        editorRange(editor, { path, offset: 0 })
      );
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
    const selectionCrossesDOMCoverage =
      !!nextSelection &&
      (getMountedEditableDOMRuntime(
        editor,
        editorElement
      )?.domCoverage.getBoundariesForRange(nextSelection).length ?? 0) > 0;
    const range = selectionCrossesDOMCoverage
      ? domSelectionBelongsToEditor && domSelection
        ? resolvePliteRangeFromDOMSelection(editor, domSelection, editorElement)
        : null
      : resolveBeforeInputDOMSelectionRange();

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

  // native-override: cancel synthetic WebKit Shadow DOM execCommand('indent') probe beforeinput so it never mutates DOM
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
  const lastViewportSyncRef = useRef<{
    anchorMounted: boolean;
    domAnchorNode: globalThis.Node | null;
    domAnchorOffset: number;
    domFocusNode: globalThis.Node | null;
    domFocusOffset: number;
    focusMounted: boolean;
    hadCleanup: boolean;
    rootEl: HTMLElement | null;
    selection: Range | null;
    version: number;
  } | null>(null);
  useIsomorphicLayoutEffect(() => {
    // Update element-related weak maps with the DOM element ref.
    const editorWindow = rootRef.current
      ? getDefaultView(rootRef.current)
      : null;
    if (rootRef.current && editorWindow) {
      EDITOR_TO_WINDOW.set(editor, editorWindow);
      EDITOR_TO_ELEMENT.set(editor, rootRef.current);
      ELEMENT_TO_NODE.set(rootRef.current, editor);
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

    let viewportSyncState: {
      anchorMounted: boolean;
      focusMounted: boolean;
      rootEl: HTMLElement;
      selection: Range;
      version: number;
    } | null = null;

    if (viewportBackedSelection && selection && RangeApi.isRange(selection)) {
      const { anchorBlockKey, curVersion, focusBlockKey } = editor.read(
        (s) => ({
          anchorBlockKey:
            selection.anchor.path.length > 0
              ? s.key([selection.anchor.path[0]])
              : null,
          curVersion: s.runtime.snapshot().version,
          focusBlockKey:
            selection.focus.path.length > 0
              ? s.key([selection.focus.path[0]])
              : null,
        })
      );
      const anchorMounted = Boolean(
        anchorBlockKey &&
        findRegisteredDOMNode(
          editor,
          anchorBlockKey,
          editorElementForActiveTarget
        )
      );
      const focusMounted = Boolean(
        focusBlockKey &&
        findRegisteredDOMNode(
          editor,
          focusBlockKey,
          editorElementForActiveTarget
        )
      );
      const prev = lastViewportSyncRef.current;

      if (
        prev &&
        !prev.hadCleanup &&
        prev.rootEl === editorElementForActiveTarget &&
        prev.selection === selection &&
        prev.version === curVersion &&
        prev.anchorMounted === anchorMounted &&
        prev.focusMounted === focusMounted
      ) {
        if (!anchorMounted && !focusMounted) {
          return undefined;
        }
        if (anchorMounted && focusMounted) {
          const domEndpoints = readEditableDOMSelectionEndpoints(
            editorElementForActiveTarget,
            domSelection
          );

          if (
            domEndpoints.anchorNode !== null &&
            domEndpoints.focusNode !== null &&
            domEndpoints.anchorNode === prev.domAnchorNode &&
            domEndpoints.anchorOffset === prev.domAnchorOffset &&
            domEndpoints.focusNode === prev.domFocusNode &&
            domEndpoints.focusOffset === prev.domFocusOffset &&
            containsShadowAware(
              editorElementForActiveTarget,
              domEndpoints.anchorNode
            ) &&
            containsShadowAware(
              editorElementForActiveTarget,
              domEndpoints.focusNode
            )
          ) {
            return undefined;
          }
        }
      }

      viewportSyncState = {
        anchorMounted,
        focusMounted,
        rootEl: editorElementForActiveTarget,
        selection,
        version: curVersion,
      };
    } else {
      lastViewportSyncRef.current = null;
    }

    let cleanup: (() => void) | undefined;

    const synced = syncEditableDOMSelectionToEditor({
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

    if (viewportSyncState && synced) {
      const domEndpoints = readEditableDOMSelectionEndpoints(
        editorElementForActiveTarget,
        domSelection
      );

      lastViewportSyncRef.current = {
        ...viewportSyncState,
        domAnchorNode: domEndpoints.anchorNode,
        domAnchorOffset: domEndpoints.anchorOffset,
        domFocusNode: domEndpoints.focusNode,
        domFocusOffset: domEndpoints.focusOffset,
        hadCleanup: Boolean(cleanup),
      };
    } else if (viewportSyncState) {
      lastViewportSyncRef.current = null;
    }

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
            runtime,
            scrollSelectionIntoView,
            viewportBackedSelection,
            state,
          });
        },
        selectionPolicy: { kind: 'export-model', reason: 'model-owned' },
      });

      return exported;
    },
    [
      editor,
      rootRef,
      runtime,
      scrollSelectionIntoView,
      viewportBackedSelection,
      state,
    ]
  );

  return { syncDOMSelectionToEditor };
};
