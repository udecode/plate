import type { EditorBrowserDom } from './browser-ops-dom';
import type {
  FastFocusResult,
  RootInteractionState,
  SelectionSyncState,
} from './browser-ops-types';
import type { DOMSelectionLocationSnapshot, SelectionSnapshot } from './types';

// Self-contained factory embedded into runEditorBrowserOp; keep all helpers
// inside so Playwright serializes it with zero external closures.
export function createEditorCoreHelpers(
  element: HTMLElement,
  dom: EditorBrowserDom
) {
  const { handle } = dom;
  const readModelSelection = (selection: Selection | null) =>
    handle?.getSelection
      ? handle.getSelection()
      : dom.readNativeSelection(selection, true);
  const readDOMSelectionLocation = (
    selection: Selection | null
  ): DOMSelectionLocationSnapshot | null => {
    if (!selection?.anchorNode || !element.contains(selection.anchorNode)) {
      return null;
    }
    const { anchorNode } = selection;
    const anchorEl =
      anchorNode.nodeType === Node.TEXT_NODE
        ? anchorNode.parentElement
        : anchorNode instanceof HTMLElement
          ? anchorNode
          : null;
    const textEl = anchorEl?.closest('[data-editor-node="text"]');
    return {
      anchorOffset: selection.anchorOffset ?? null,
      anchorPath: textEl ? dom.resolveOwnerPath(textEl, false) : null,
      anchorText: anchorNode.textContent ?? null,
      isCollapsed: selection.isCollapsed ?? null,
    };
  };
  const readInteractionState = (
    selection: Selection | null
  ): RootInteractionState => {
    const activeElement = dom.getActiveElement();
    return {
      hasDOMSelection: dom.hasNativeSelectionInRoot(selection),
      hasSelectionHandle: Boolean(handle?.selectRange),
      hasUsableKeyboardFocus:
        activeElement === element ||
        (Boolean(activeElement) &&
          element.contains(activeElement) &&
          activeElement instanceof HTMLElement &&
          activeElement.isContentEditable),
    };
  };
  const readSelectionSyncState = (
    allowMissingNativeSelection: boolean,
    expectedSelection?: SelectionSnapshot
  ): SelectionSyncState => {
    const selection = dom.getSelection();
    const nativeSelectionInRoot = dom.hasNativeSelectionInRoot(selection);
    const handleSelection =
      typeof handle?.getSelection === 'function' ? handle.getSelection() : null;
    const viewSelection = handle?.getViewSelection?.();
    const viewAnchor = dom.toViewPoint(viewSelection?.anchor);
    const viewFocus = dom.toViewPoint(viewSelection?.focus);
    const projectedSelection =
      viewAnchor && viewFocus ? { anchor: viewAnchor, focus: viewFocus } : null;
    const nativeSelection =
      typeof handle?.getDOMSelection === 'function'
        ? handle.getDOMSelection()
        : dom.readNativeSelection(selection, false);
    const hasProjectedSelectionMarkers = Boolean(
      element.querySelector('[data-editor-view-selection="true"]')
    );
    const modelBackedSelection =
      element.getAttribute('data-editor-viewport-selection') ===
        'viewport-backed' ||
      hasProjectedSelectionMarkers ||
      handle?.getInputState?.()?.modelOwnedDOMCoverageSelection === true;
    const projectedMatches = (candidate: SelectionSnapshot) =>
      !hasProjectedSelectionMarkers ||
      dom.selectionsEqual(projectedSelection, candidate);
    const missingNativeAccepted =
      allowMissingNativeSelection &&
      !nativeSelectionInRoot &&
      (!expectedSelection ||
        (Boolean(handle?.getSelection) &&
          dom.selectionsEqual(handleSelection, expectedSelection) &&
          (!modelBackedSelection || projectedMatches(expectedSelection))));
    const synced = missingNativeAccepted
      ? true
      : expectedSelection
        ? handle?.getSelection
          ? dom.selectionsEqual(handleSelection, expectedSelection) &&
            (modelBackedSelection ||
              dom.selectionsEqual(nativeSelection, expectedSelection)) &&
            (!modelBackedSelection || projectedMatches(expectedSelection))
          : dom.selectionsEqual(nativeSelection, expectedSelection)
        : handle?.getSelection
          ? modelBackedSelection
            ? handleSelection !== null && projectedMatches(handleSelection)
            : nativeSelection
              ? dom.selectionsEqual(handleSelection, nativeSelection)
              : handleSelection === null && !nativeSelectionInRoot
          : nativeSelection !== null;
    return {
      expectedSelection,
      handleSelection,
      hasProjectedSelectionMarkers,
      modelBackedSelection,
      nativeSelection,
      nativeSelectionInRoot,
      projectedSelection,
      synced,
    };
  };
  const applyDOMSelection = (selection: SelectionSnapshot): boolean => {
    if (handle?.setNativeDOMSelection?.(selection)) {
      dom.dispatchSelectionChange();
      return true;
    }
    const anchorEl = dom.findTextElement(selection.anchor.path);
    const focusEl = dom.findTextElement(selection.focus.path);
    if (!anchorEl || !focusEl) return false;
    const anchor = dom.resolveOffsetInTextElement(
      anchorEl,
      selection.anchor.offset
    );
    const focus = dom.resolveOffsetInTextElement(
      focusEl,
      selection.focus.offset
    );
    if (!anchor || !focus) return false;
    const domSelection = dom.getSelection();
    if (!domSelection) return false;
    const range = element.ownerDocument.createRange();
    range.setStart(anchor.node, anchor.offset);
    range.setEnd(focus.node, focus.offset);
    element.focus();
    domSelection.removeAllRanges();
    domSelection.addRange(range);
    dom.dispatchSelectionChange();
    return domSelection.rangeCount > 0;
  };
  const focusEditor = (
    fallbackState: RootInteractionState | null
  ): FastFocusResult => {
    const selectionBeforeFocus = handle?.getSelection?.() ?? null;
    if (!handle?.selectRange || !handle.focus) {
      return {
        done: false,
        focused: false,
        interactionState: fallbackState,
        selectionBeforeFocus,
      };
    }
    handle.focus();
    const active = dom.getActiveElement();
    const hasFocus =
      active === element || (Boolean(active) && element.contains(active));
    const handleSelection = handle.getSelection?.() ?? null;
    const isEmptyRoot = handle.getBlockTexts?.().length === 0;
    if (!hasFocus || (!handleSelection && !isEmptyRoot)) {
      return {
        done: false,
        focused: true,
        interactionState: null,
        selectionBeforeFocus,
      };
    }
    const interactionState = readInteractionState(dom.getSelection());
    if (!interactionState.hasDOMSelection) {
      return {
        done: true,
        focused: true,
        interactionState,
        selectionBeforeFocus,
      };
    }
    const { synced } = readSelectionSyncState(false, undefined);
    return {
      done: synced,
      focused: true,
      interactionState: synced ? interactionState : null,
      selectionBeforeFocus,
    };
  };

  return {
    applyDOMSelection,
    focusEditor,
    readDOMSelectionLocation,
    readInteractionState,
    readModelSelection,
    readSelectionSyncState,
  };
}
