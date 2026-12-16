import { type Value, RangeApi, SelectionApi } from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { hasOpenDraft } from '../../core/owner-store';
import { toInternalRoot } from '../../core/public-root';
import { getPlacementGeneration, placedSince } from '../../core/view-carets';
import { getSelection } from '../../dom';
import { findDOMRootRuntime } from '../../dom/internal';
import {
  claimFocusRequest,
  focusEditableElement,
  isFocusRequestedElsewhere,
  registerFocusRetryCancel,
  resolveWrittenDOMRange,
  supersedeFocusRequest,
  watchFocusSuperseded,
} from '../../dom/plugin/dom-editor';
import {
  clearEditableDOMSelection,
  focusedElementOnPage,
  isElementFocused,
  movedFocusElsewhere,
  writeEditableDOMSelection,
} from '../../dom/plugin/dom-root-runtime';
import { resolveNextKeyCaret } from '../../dom/plugin/dom-view-caret';
import { getDOMRangeSelectionPoints } from '../../dom/utils/selection-writes';
import { readModelSelectionDOMPreference } from '../editable/model-selection-dom-preference';
import {
  findMountedEditableDOMRuntime,
  getMountedEditableDOMRuntime,
} from '../editable/mounted-dom-runtimes';
import {
  type Editor,
  getSelectionDOMRange,
} from '../editable/runtime-editor-api';
import {
  reachesRoot,
  readNodeSelectionFocus,
} from '../editable/view-caret-restore';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
} from '../view-selection';

type EditableFocusRequest = () => boolean;

export type FocusPliteEditableOptions = Readonly<{
  preventScroll?: boolean;
}>;

const createEditableFocusRequest = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>
): EditableFocusRequest | null => {
  const element = editor.api.dom.editable();

  if (!element) return null;

  claimFocusRequest(editor as unknown as Editor, element);

  return watchFocusSuperseded(editor as unknown as Editor, element);
};

const ownsEditableFocusRequest = (superseded: EditableFocusRequest | null) =>
  !superseded || !superseded();

const syncPreferredModelSelectionToDOM = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  element: HTMLElement
) => {
  try {
    const rootRuntime = findDOMRootRuntime(element);

    if (rootRuntime?.isSelectionHeld()) {
      focusEditableElement(editor as unknown as Editor, element);
      return true;
    }
    const selection = resolveNextKeyCaret(editor as unknown as Editor, element);

    if (
      !selection ||
      toInternalRoot(SelectionApi.root(selection)) !==
        toInternalRoot(editor.read.view.root())
    ) {
      return false;
    }

    const projectedSelection = getSelectionDOMRange(
      editor as unknown as Editor,
      selection
    );
    const hasModelCoverage =
      !!projectedSelection && !!rootRuntime?.domCoverage.hasModelBoundaries();
    const domRange =
      projectedSelection && !hasModelCoverage
        ? (readModelSelectionDOMPreference({
            editor,
            editorElement: element,
            selection: projectedSelection,
          }) ?? resolveWrittenDOMRange(editor, projectedSelection))
        : null;

    if (projectedSelection && !hasModelCoverage && !domRange) {
      return false;
    }

    const root = element.getRootNode() as Document | ShadowRoot;

    if (!getSelection(root)) {
      return false;
    }

    const superseded = watchFocusSuperseded(
      editor as unknown as Editor,
      element
    );
    const receipt = getPlacementGeneration(editor);

    if (
      !focusEditableElement(editor as unknown as Editor, element) ||
      superseded() ||
      rootRuntime?.isSelectionHeld()
    ) {
      return true;
    }

    const exported = rootRuntime?.exportSelection({
      coverageMode: 'model-only',
      forceModelExport: true,
      requireFocused: true,
      skipScroll: true,
    });

    if (exported !== undefined) {
      return exported;
    }

    const currentSelection = resolveNextKeyCaret(
      editor as unknown as Editor,
      element
    );
    const sameSelection =
      !placedSince(editor, receipt) &&
      SelectionApi.equals(currentSelection, selection);
    const currentProjected = sameSelection
      ? projectedSelection
      : currentSelection &&
        getSelectionDOMRange(editor as unknown as Editor, currentSelection);

    if (!currentProjected) {
      if (currentSelection) {
        clearEditableDOMSelection(element, { editor });
      }
      return true;
    }

    const rangeConnected =
      !!domRange &&
      domRange.startContainer.isConnected &&
      domRange.endContainer.isConnected;
    const currentRange =
      sameSelection && rangeConnected
        ? domRange
        : (readModelSelectionDOMPreference({
            editor,
            editorElement: element,
            selection: currentProjected,
          }) ?? resolveWrittenDOMRange(editor, currentProjected));

    if (!currentRange) {
      return true;
    }

    writeEditableDOMSelection(
      element,
      getDOMRangeSelectionPoints(
        currentRange,
        RangeApi.isBackward(currentProjected)
      ),
      { editor, policy: 'focused' }
    );

    return true;
  } catch {
    return false;
  }
};

export const hasExpandedViewSelection = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>
) => {
  const viewSelection = readPliteViewSelection(editor);

  return (
    !!viewSelection &&
    !isPliteViewSelectionCollapsed(viewSelection) &&
    reachesRoot(editor, viewSelection)
  );
};

export const focusSelectionTarget = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  element: HTMLElement
) => {
  if (findMountedEditableDOMRuntime(element)?.focusNodeSelectionElement()) {
    return true;
  }

  if (!hasExpandedViewSelection(editor)) {
    return false;
  }

  focusEditableElement(editor as unknown as Editor, element);

  return true;
};

const focusPliteEditableForRequest = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  request: EditableFocusRequest | null,
  options?: FocusPliteEditableOptions
) => {
  if (!ownsEditableFocusRequest(request)) return;

  const element = editor.api.dom.editable();

  if (
    element &&
    (focusSelectionTarget(editor, element) ||
      syncPreferredModelSelectionToDOM(editor, element))
  ) {
    return;
  }

  const focusOptions = options?.preventScroll
    ? { preventScroll: true }
    : undefined;
  const activeBeforeFocus = element ? focusedElementOnPage(element) : null;
  let focusAttempted = false;
  const markFocusAttempted = () => {
    focusAttempted = true;
  };

  element?.addEventListener('focus', markFocusAttempted, {
    capture: true,
    once: true,
  });
  try {
    editor.api.dom.focus(focusOptions);
  } finally {
    element?.removeEventListener('focus', markFocusAttempted, {
      capture: true,
    });
  }

  if (
    element &&
    !focusAttempted &&
    !isElementFocused(element) &&
    !movedFocusElsewhere(
      element,
      activeBeforeFocus,
      focusedElementOnPage(element)
    ) &&
    !isFocusRequestedElsewhere(editor as unknown as Editor, element)
  ) {
    element.focus({ preventScroll: true });
    if (!syncPreferredModelSelectionToDOM(editor, element)) {
      editor.api.dom.focus(focusOptions);
    }
  }
};

export const focusPliteEditable = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  options?: FocusPliteEditableOptions
) => {
  focusPliteEditableForRequest(
    editor,
    createEditableFocusRequest(editor),
    options
  );
};

export const focusPliteEditableAfterEventFrame = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: ReactRuntimeEditor<V, TPlugins>,
  { receipt }: { receipt?: number } = {}
) => {
  const called = getPlacementGeneration(editor);
  const placedOverParked = () =>
    placedSince(editor, called) &&
    !!readNodeSelectionFocus(editor as unknown as ReactRuntimeEditor & Editor)
      ?.parked;
  const placed =
    receipt === undefined
      ? placedOverParked
      : () => placedSince(editor, receipt);

  if (placed()) return () => {};

  const request = createEditableFocusRequest(editor);
  const element = editor.api.dom.editable();
  const focusElement =
    element && findDOMRootRuntime(element)?.nodeSelectionFocus();
  const picked =
    focusElement?.isConnected &&
    readNodeSelectionFocus(editor as unknown as ReactRuntimeEditor & Editor)
      ? focusElement
      : element;

  focusPliteEditableForRequest(editor, request);
  const domPhaseScheduler =
    getMountedEditableDOMRuntime(editor)?.domPhaseScheduler;
  const movedOff = () => !!picked && !isElementFocused(picked);

  if (
    !domPhaseScheduler ||
    hasOpenDraft(getEditorRuntimeOwner(editor)) ||
    movedOff() ||
    (element && isFocusRequestedElsewhere(editor as unknown as Editor, element))
  ) {
    return () => {};
  }

  let superseded = element
    ? watchFocusSuperseded(editor as unknown as Editor, element)
    : () => false;
  let remaining = 2;
  let cancelRetry = () => {};
  const retryFocus = () => {
    remaining -= 1;
    if (remaining <= 0) {
      cancelRetry();
    }
    // Native field focus supersedes retries without another editor request.
    if (movedOff() || superseded() || placed()) return;
    focusPliteEditableForRequest(editor, superseded);
    if (element) {
      superseded = watchFocusSuperseded(editor as unknown as Editor, element);
    }
  };
  const cancelFrame = domPhaseScheduler.schedule(
    'dom-write',
    'focus-editable-frame',
    retryFocus,
    { timing: 'animation-frame' }
  );
  const cancelSettle = domPhaseScheduler.schedule(
    'dom-write',
    'focus-editable-settle',
    retryFocus,
    { timing: 'timeout' }
  );

  cancelRetry = registerFocusRetryCancel(editor as unknown as Editor, () => {
    cancelFrame();
    cancelSettle();
  });

  return cancelRetry;
};

export const supersedeEditableFocusRequests = (editor: ReactRuntimeEditor) => {
  supersedeFocusRequest(editor);
};
