import type { RefObject } from 'react';

import {
  PathApi,
  type Point,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { isEditorLensView } from '../../core/lens-host';
import { asSelectionMotion } from '../../core/public-state';
import { isModelOnlySelection } from '../../core/selection-protocol';
import { getSelectionStateCaret } from '../../core/selection-state';
import {
  clearCaretUnlessHeldElsewhere,
  getPlacementGeneration,
  liftShownTarget,
  placedSince,
  setSelectionAsView,
  setShownSelectionAsView,
} from '../../core/view-carets';
import { getSelection, isDOMElement, isDOMNode, isDOMText } from '../../dom';
import {
  findExternalTextSurface,
  hasComposingForeignSurfaceForRoot,
  IS_NODE_MAP_DIRTY,
  isAndroidDOMHost,
  isWebKitDOMHost,
} from '../../dom/internal';
import { isSelectableDOMSelection } from '../../dom/plugin/dom-editor';
import {
  focusedElementOnPage,
  isElementFocused,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionNodes,
} from '../../dom/plugin/dom-root-runtime';
import { readDOMSelectionRecord } from '../../dom/utils/selection-writes';
import type { AndroidInputManager } from '../hooks/android-input-manager/android-input-manager';
import { isPliteInactiveSelectionVisible } from '../inactive-selection';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { MAIN_ROOT_KEY } from '../root-key';
import {
  getPliteRootBoundaryPoint,
  rootPlitePoint,
  samePliteRootPoint,
} from '../view-boundary-graph';
import {
  createPliteViewSelection,
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import { hasAndroidComposition } from './android-composition';
import { snapSelectionOutOfAtomicRanges } from './atomic-range-navigation';
import {
  type PliteViewBoundaryOwner,
  createContentRootViewBoundaryGraph,
  findCrossingContentRootOwners,
  getRegisteredViewEditorContentRootOwner,
  isRangeAcrossContentRootOwners,
  readRootNodes,
} from './content-root-owners';
import { getHiddenAnchor, readParkedSelection } from './dom-coverage-selection';
import {
  getMountedEditableDOMRuntime,
  getMountedEditableDOMRuntimes,
  isDOMTargetInAnotherSelectionView,
} from './editable-dom-runtime';
import type {
  EditableInputController,
  SelectionChangeOrigin,
} from './input-state';
import {
  endEditableSelectionUpdate,
  exportEditableDOMSelection,
  getActiveTextInputRepairEcho,
  getDeferredSelectionWriteStatus,
  getModelOwnedTextInputGuard,
  getSelectionChangeOrigin,
  getSelectionSource,
  isEditableComposingForDOMSelection,
  isEditableOutsideFocusBoundarySettling,
  isEditableSelectionExportActive,
  setEditableSelectionOrigin,
} from './input-state';
import {
  findNestedEditable,
  isCopyChainContentCurrent,
  markCopyChainUsed,
} from './interaction-owner';
import {
  getSelection as editorGetSelection,
  getSelectionDOMRange,
  setEditorFocused,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';
import {
  armModelOwnedTextInputGuard,
  decideEditableSelectionImport,
  getPendingNativeTextInputRepairSelectionChangePolicy,
  isEditableModelSelectionPreferred,
  isFullDocumentSelection,
  isStaleModelOwnedTextInputDOMRange,
  prepareEditableSelectionChangeImport,
  setEditableModelSelectionPreference,
  shouldApplyDOMSelectionChange,
  shouldImportChangedExpandedDOMSelection,
  shouldSuppressCollapsedSelectionMoveDOMRange,
} from './selection-controller';
import { syncEditableDOMSelectionToEditor } from './selection-export';
import {
  canUseNativeViewSelection,
  resolveProjectedDOMSelection,
} from './selection-projected-dom';

const getContentRootShellOwner = (
  owners: readonly PliteViewBoundaryOwner[],
  root: string,
  point: Range['anchor']
) =>
  owners.find(
    (owner) =>
      owner.ownerRoot === root &&
      (PathApi.equals(owner.ownerPath, point.path) ||
        PathApi.isAncestor(owner.ownerPath, point.path))
  ) ?? null;

const getContentRootBoundaryPoint = (
  editor: ReactRuntimeEditor,
  owner: PliteViewBoundaryOwner,
  edge: 'end' | 'start'
) =>
  editor.read((state) => {
    const point = getPliteRootBoundaryPoint(
      readRootNodes(editor, state, owner.childRoot),
      edge
    );

    return point ? rootPlitePoint(point, owner.childRoot) : null;
  });

const createContentRootDOMRangeViewSelection = ({
  editor,
  owners,
  range,
}: {
  editor: ReactRuntimeEditor;
  owners: readonly PliteViewBoundaryOwner[];
  range: Range;
}) => {
  const viewOwner = getRegisteredViewEditorContentRootOwner(editor);
  const projectPoint = (point: Range['anchor']) => {
    const root = point.root ?? MAIN_ROOT_KEY;
    const owner = getContentRootShellOwner(owners, root, point);

    if (!owner) {
      return {
        ...(viewOwner ? { owner: viewOwner } : {}),
        point: rootPlitePoint(point, root),
      };
    }

    const chainedOwner = viewOwner ? { ...owner, parent: viewOwner } : owner;
    const boundaryPoint = getContentRootBoundaryPoint(
      editor,
      chainedOwner,
      point.offset === 0 ? 'start' : 'end'
    );

    return boundaryPoint
      ? {
          owner: chainedOwner,
          point: boundaryPoint,
        }
      : {
          ...(viewOwner ? { owner: viewOwner } : {}),
          point: rootPlitePoint(point, root),
        };
  };

  return createPliteViewSelection(
    createContentRootViewBoundaryGraph(editor, owners),
    {
      anchor: projectPoint(range.anchor),
      focus: projectPoint(range.focus),
    }
  );
};

const clearDisappearedSelection = (
  editor: ReactRuntimeEditor,
  editorElement: HTMLElement
) => {
  const decision = decideEditableSelectionImport(
    editor,
    editorElement,
    'disappear'
  );

  if (decision.verdict === 'clear') {
    writePliteViewSelection(editor, null);
    setSelectionAsView(editor, null);
  } else if (decision.verdict === 'sync') {
    decision.write(() => {
      writePliteViewSelection(editor, null);
      clearCaretUnlessHeldElsewhere(editor);
    });
  }
};

/**
 * Draws the stored selection on the page once the import ends. The set law
 * moved an end the browser placed, and a settle that keeps the previous
 * selection commits nothing that would redraw it.
 */
const showStoredSelection = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController
) => {
  const runtime = getMountedEditableDOMRuntimes(editor).find(
    (candidate) => candidate.inputController === inputController
  );
  const receipt = getPlacementGeneration(editor);

  runtime?.domPhaseScheduler.schedule(
    'selection-repair',
    'settled-import',
    () => {
      if (
        getDeferredSelectionWriteStatus({
          editable: runtime.rootElement,
          editor,
          inputController,
          receipt,
        }) !== 'ready'
      ) {
        return;
      }

      syncEditableDOMSelectionToEditor({
        editor,
        editorElement: runtime.rootElement ?? undefined,
        options: { forceModelExport: true },
        scrollSelectionIntoView: () => {},
        state: inputController.state,
        viewportBackedSelection: false,
      });
    },
    { timing: 'animation-frame' }
  );
};

const clearProjectedViewSelectionDOM = ({
  editor,
  editorElement,
  inputController,
  label,
}: {
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  inputController: EditableInputController;
  label: string;
}) => {
  const runtime = getMountedEditableDOMRuntime(editor, editorElement);
  const { state } = inputController;

  exportEditableDOMSelection(state, editorElement, null, {
    editor,
    onExport: (version) => {
      if (runtime) {
        runtime.domPhaseScheduler.schedule(
          'selection-repair',
          label,
          () => {
            endEditableSelectionUpdate(state, version);
          },
          { timing: 'timeout' }
        );
      } else {
        endEditableSelectionUpdate(state, version);
      }
    },
  });
};

const writeImportedDOMRangeSelection = ({
  editor,
  editorElement,
  inputController,
  place,
  range,
}: {
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  inputController: EditableInputController;
  place: () => void;
  range: Range;
}) => {
  const acrossContentRootOwners = isRangeAcrossContentRootOwners(editor, range);
  const contentRootOwners = acrossContentRootOwners
    ? findCrossingContentRootOwners(editor)
    : [];
  const nextViewSelection = acrossContentRootOwners
    ? createContentRootDOMRangeViewSelection({
        editor,
        owners: contentRootOwners,
        range,
      })
    : null;
  const shown = writePliteViewSelection(editor, nextViewSelection, { place });

  if (
    shown &&
    nextViewSelection &&
    !isPliteViewSelectionCollapsed(nextViewSelection) &&
    !canUseNativeViewSelection(editor, nextViewSelection, editorElement)
  ) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: true,
      reason: 'viewport-backed',
      selectionSource: 'model-owned',
    });
    clearProjectedViewSelectionDOM({
      editor,
      editorElement,
      inputController,
      label: 'clear-imported-view-selection-update',
    });
  }
};

const importProjectedDOMSelection = ({
  domSelection,
  editor,
  editorElement,
  inputController,
}: {
  domSelection: globalThis.Selection;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  inputController: EditableInputController;
}) => {
  if (inputController.state.isNativeSelectionDragActive) return false;

  const projectedSelection = resolveProjectedDOMSelection({
    domSelection,
    editor,
    editorElement,
  });

  if (!projectedSelection) return false;
  if ('range' in projectedSelection) {
    markCopyChainUsed(editor, editorElement);
    writePliteViewSelection(editor, null, {
      place: () => setShownSelectionAsView(editor, projectedSelection.range),
    });
    showStoredSelection(editor, inputController);
    return true;
  }

  markCopyChainUsed(editor, editorElement);
  const shown = writePliteViewSelection(editor, projectedSelection, {
    place: () =>
      setShownSelectionAsView(
        editor,
        SelectionApi.text(
          {
            anchor: projectedSelection.anchor.point,
            focus: projectedSelection.anchor.point,
          },
          isPliteViewSelectionCollapsed(projectedSelection)
            ? { affinity: projectedSelection.anchor.affinity }
            : undefined
        )
      ),
  });

  if (!shown) return true;
  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: true,
    reason: 'viewport-backed',
    selectionSource: 'model-owned',
  });
  if (
    !isPliteViewSelectionCollapsed(projectedSelection) &&
    !canUseNativeViewSelection(editor, projectedSelection, editorElement)
  ) {
    clearProjectedViewSelectionDOM({
      editor,
      editorElement,
      inputController,
      label: 'clear-projected-view-selection-update',
    });
  }
  return true;
};

export const syncEditorSelectionFromDOM = ({
  editor,
  ignoreModelSelectionPreference = false,
  inputController,
}: {
  editor: ReactRuntimeEditor;
  ignoreModelSelectionPreference?: boolean;
  inputController: EditableInputController;
}) => {
  if (
    isEditableComposingForDOMSelection(
      inputController,
      ReactEditor.isComposing(editor),
      { mode: 'native-composing' }
    )
  ) {
    return;
  }
  if (
    isEditableModelSelectionPreferred(inputController) &&
    !ignoreModelSelectionPreference
  ) {
    return;
  }

  const editorElement = ReactEditor.editable(editor);
  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
  const domSelection = root ? getSelection(root) : null;

  if (
    !editorElement ||
    !root ||
    !domSelection ||
    hasComposingForeignSurfaceForRoot(editorElement)
  ) {
    return;
  }

  const { anchorNode, focusNode } = readEditableDOMSelectionEndpoints(
    editorElement,
    domSelection
  );

  if (!anchorNode || !focusNode) {
    return;
  }

  if (
    !!findNestedEditable(editorElement, anchorNode) ||
    !!findNestedEditable(editorElement, focusNode)
  ) {
    return;
  }

  const decision = decideEditableSelectionImport(
    editor,
    editorElement,
    'place'
  );

  if (decision.verdict !== 'sync' && decision.verdict !== 'claim') return;

  decision.write(() => {
    importDOMSelection({
      domSelection,
      editor,
      editorElement,
      inputController,
    });
  });
};

/**
 * Places an imported DOM range. The browser's own vertical move imports as
 * keyboard motion, so it keeps the member of a set root the caret held.
 */
const showImportedRange = (
  editor: ReactRuntimeEditor,
  editorElement: HTMLElement,
  inputController: EditableInputController,
  range: Range
) => {
  markCopyChainUsed(editor, editorElement);
  const hold = inputController.state.nativeMoveHold;
  const place = () => setShownSelectionAsView(editor, range);

  if (hold && !placedSince(editor, hold.receipt)) {
    asSelectionMotion(editor, place);
  } else {
    place();
  }
  if (settleMovedImport(editor, range)) {
    showStoredSelection(editor, inputController);
  }
};

/**
 * Whether the set law moved an end of the imported `range` as it stored it.
 */
const settleMovedImport = (editor: ReactRuntimeEditor, range: Range) => {
  if (!getSelectionStateCaret(getEditorRuntimeOwner(editor)).inSetRoot) {
    return false;
  }
  const stored = readRuntimeSelection(editor);
  const placed = isEditorLensView(editor)
    ? range
    : liftShownTarget(editor, range);

  if (!RangeApi.isRange(stored) || !RangeApi.isRange(placed)) return false;
  const viewRoot = editor.read.view.root();
  const samePlace = (left: Point, right: Point) =>
    (left.root ?? viewRoot) === (right.root ?? viewRoot) &&
    left.offset === right.offset &&
    PathApi.equals(left.path, right.path);

  return !(
    samePlace(stored.anchor, placed.anchor) &&
    samePlace(stored.focus, placed.focus)
  );
};

const importDOMSelection = ({
  domSelection,
  editor,
  editorElement,
  inputController,
}: {
  domSelection: globalThis.Selection;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  inputController: EditableInputController;
}) => {
  if (
    importProjectedDOMSelection({
      domSelection,
      editor,
      editorElement,
      inputController,
    })
  ) {
    return;
  }

  if (!isSelectableDOMSelection(editor, domSelection)) {
    return;
  }

  const range = ReactEditor.resolveRange(editor, domSelection, {
    exactMatch: false,
  });
  const selection = readRuntimeSelection(editor);
  const selectionRange = getSelectionDOMRange(editor, selection);

  if (
    shouldSuppressCollapsedSelectionMoveDOMRange({
      activeIntent: inputController.state.activeIntent,
      currentSelection: selectionRange,
      editor,
      editorElement,
      nextSelection: range,
    })
  ) {
    return;
  }

  if (!range) return;

  const runtime = getMountedEditableDOMRuntime(editor, editorElement);
  const atomicIntervals = runtime?.getAtomicIntervals() ?? [];
  const effectiveRange =
    atomicIntervals.length > 0
      ? snapSelectionOutOfAtomicRanges(range, atomicIntervals, {
          previousSelection: selectionRange,
        })
      : range;
  const snappedOutOfAtomic = effectiveRange !== range;

  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));
  const acrossContentRootOwners = isRangeAcrossContentRootOwners(
    editor,
    effectiveRange
  );

  if (
    selectionRange &&
    samePliteRootPoint(
      selectionRange.anchor,
      effectiveRange.anchor,
      viewRoot
    ) &&
    samePliteRootPoint(selectionRange.focus, effectiveRange.focus, viewRoot) &&
    (!acrossContentRootOwners || readPliteViewSelection(editor) !== null)
  ) {
    if (!isCopyChainContentCurrent(editor, editorElement)) {
      markCopyChainUsed(editor, editorElement);
    }
    if (snappedOutOfAtomic) {
      runtime?.requestSelectionExportAfterDOMCommit();
    }
    return;
  }

  const modelSelection = editorGetSelection(editor);

  if (
    modelSelection &&
    isStaleModelOwnedTextInputDOMRange({
      activeIntent: inputController.state.activeIntent,
      modelSelection,
      modelOwnedTextInputGuard: getModelOwnedTextInputGuard(
        inputController.state
      ),
      range: effectiveRange,
      recentTextInputRepairEcho: getActiveTextInputRepairEcho(
        inputController.state
      ),
      selectionSource: getSelectionSource(inputController.state),
      textInputOwnership: inputController.state.textInputOwnership,
    })
  ) {
    return;
  }

  writeImportedDOMRangeSelection({
    editor,
    editorElement,
    inputController,
    place: () =>
      showImportedRange(editor, editorElement, inputController, effectiveRange),
    range: effectiveRange,
  });

  if (snappedOutOfAtomic) {
    runtime?.requestSelectionExportAfterDOMCommit();
  }
};

export const applyEditableDOMSelectionChange = ({
  androidInputManager,
  editor,
  inputController,
  webKitProbeActive,
  readOnly,
  rerunOnDirtyNodeMap,
}: {
  androidInputManager: AndroidInputManager | null | undefined;
  editor: ReactRuntimeEditor<any>;
  inputController: EditableInputController;
  webKitProbeActive: RefObject<boolean>;
  readOnly: boolean;
  rerunOnDirtyNodeMap: () => void;
}) => {
  if (IS_NODE_MAP_DIRTY.get(editor)) {
    rerunOnDirtyNodeMap();
    return;
  }

  const editorElement = ReactEditor.editable(editor);
  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);

  if (!editorElement || !root) return;
  const { state } = inputController;
  const editorDocument = editorElement.ownerDocument;
  const ShadowRootConstructor = editorDocument.defaultView?.ShadowRoot;
  const editorRoot = editorElement.getRootNode();

  if (
    isEditableComposingForDOMSelection(
      inputController,
      ReactEditor.isComposing(editor),
      {
        hasAndroidComposition: hasAndroidComposition(inputController),
        isAndroidHost: isAndroidDOMHost(editorElement),
        mode: 'selection-change',
      }
    ) ||
    hasComposingForeignSurfaceForRoot(editorElement)
  ) {
    state.pendingNativeTextInputRepairSuppressedDOMSelection = false;
    return;
  }

  if (
    !webKitProbeActive.current &&
    isWebKitDOMHost(editorElement) &&
    ShadowRootConstructor &&
    editorRoot instanceof ShadowRootConstructor
  ) {
    webKitProbeActive.current = true;

    try {
      const active = focusedElementOnPage(editorElement);

      if (active) {
        // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] WebKit still requires execCommand('indent') to repair selection across a shadow-root editing host.
        editorDocument.execCommand('indent');
      } else {
        clearDisappearedSelection(editor, editorElement);
      }
    } finally {
      webKitProbeActive.current = false;
    }

    return;
  }

  state.pendingNativeTextInputRepairSuppressedDOMSelection = false;

  if (
    state.isDraggingInternally ||
    state.isProjectingSelection ||
    isEditableOutsideFocusBoundarySettling(state)
  ) {
    return;
  }

  const focusedElement = focusedElementOnPage(editorElement);
  let activeElement = focusedElement;

  while (
    activeElement &&
    activeElement.ownerDocument !== editorElement.ownerDocument
  ) {
    activeElement =
      activeElement.ownerDocument.defaultView?.frameElement ?? null;
  }
  activeElement ??= focusedElement;

  const domSelection = getSelection(root);
  const { anchorNode: selectionAnchorNode, focusNode: selectionFocusNode } =
    readEditableDOMSelectionNodes(editorElement, domSelection);

  if (
    findExternalTextSurface(activeElement)?.ownerRoot === editorElement ||
    findExternalTextSurface(selectionAnchorNode)?.ownerRoot === editorElement ||
    findExternalTextSurface(selectionFocusNode)?.ownerRoot === editorElement
  ) {
    return;
  }

  if (isElementFocused(editorElement)) {
    state.latestElement = activeElement;
    setEditorFocused(editor, true);
  } else {
    setEditorFocused(editor, false);
    // Firefox collapses the native range after Tab moves focus out, and the
    // marked control that now has focus acts on the selection it painted.
    if (isPliteInactiveSelectionVisible(editor)) return;
  }

  if (!domSelection) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: false,
      selectionSource: 'unknown',
    });
    clearDisappearedSelection(editor, editorElement);
    return;
  }

  const currentSelection = readRuntimeSelection(editor);
  const currentSelectionRange = getSelectionDOMRange(editor, currentSelection);

  if (
    isModelOnlySelection(currentSelection) &&
    !selectionAnchorNode &&
    !selectionFocusNode
  ) {
    return;
  }

  if (RangeApi.isRange(currentSelection)) {
    const parked = readParkedSelection(editor, currentSelection, editorElement);

    if (
      parked === 'parked' &&
      getSelectionChangeOrigin(state) !== 'native-user'
    ) {
      return;
    }
    if (parked === 'moved') setEditableSelectionOrigin(state, null);
  }

  const decision = decideEditableSelectionImport(
    editor,
    editorElement,
    'place'
  );

  if (decision.verdict !== 'sync' && decision.verdict !== 'claim') return;

  const claimed = decision.verdict === 'claim';

  decision.write(() => {
    importDOMSelectionChange({
      activeElement,
      androidInputManager,
      claimed,
      currentSelection,
      currentSelectionRange,
      domSelection,
      editor,
      editorElement,
      inputController,
      readOnly,
      selectionChangeOrigin: claimed
        ? 'native-user'
        : (getSelectionChangeOrigin(state) ?? 'native-user'),
    });
  });
};

const importDOMSelectionChange = ({
  activeElement,
  androidInputManager,
  claimed,
  currentSelection,
  currentSelectionRange,
  domSelection,
  editor,
  editorElement,
  inputController,
  readOnly,
  selectionChangeOrigin,
}: {
  activeElement: Element | null;
  androidInputManager: AndroidInputManager | null | undefined;
  claimed: boolean;
  currentSelection: Selection;
  currentSelectionRange: Range | null;
  domSelection: globalThis.Selection;
  editor: ReactRuntimeEditor<any>;
  editorElement: HTMLElement;
  inputController: EditableInputController;
  readOnly: boolean;
  selectionChangeOrigin: SelectionChangeOrigin;
}) => {
  const { state } = inputController;
  const { anchorNode, anchorOffset, focusNode, isCollapsed } =
    readEditableDOMSelectionEndpoints(editorElement, domSelection);

  if (
    readPliteViewSelection(editor) &&
    selectionChangeOrigin !== 'native-user'
  ) {
    return;
  }

  if (
    importProjectedDOMSelection({
      domSelection,
      editor,
      editorElement,
      inputController,
    })
  ) {
    return;
  }

  if (
    selectionChangeOrigin !== 'native-user' &&
    isCollapsed &&
    isEditableModelSelectionPreferred(inputController)
  ) {
    return;
  }

  if (selectionChangeOrigin === 'repair-induced' && isCollapsed) {
    if (
      state.textInputOwnership === 'model' &&
      (state.activeIntent === 'text-insert' ||
        getActiveTextInputRepairEcho(state))
    ) {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      });
      armModelOwnedTextInputGuard({ inputController });
    }
    return;
  }

  if (
    activeElement !== editorElement &&
    isDOMNode(activeElement) &&
    (ReactEditor.hasDOMNode(editor, activeElement) ||
      !!findNestedEditable(editorElement, activeElement))
  ) {
    return;
  }

  if (
    !!findNestedEditable(editorElement, anchorNode) ||
    !!findNestedEditable(editorElement, focusNode)
  ) {
    return;
  }

  const domSelectionBelongsToEditor = isSelectableDOMSelection(
    editor,
    domSelection
  );
  const domRange = domSelectionBelongsToEditor
    ? ReactEditor.resolveRange(editor, domSelection, {
        exactMatch: false,
      })
    : null;
  const { hiddenAnchorPress } = state;
  const hiddenAnchor =
    domRange &&
    hiddenAnchorPress &&
    !placedSince(editor, hiddenAnchorPress.receipt)
      ? getHiddenAnchor(editor, currentSelection, editorElement)
      : null;
  const range =
    hiddenAnchor && domRange
      ? { anchor: hiddenAnchor, focus: domRange.focus }
      : domRange;
  const anchorElement = isDOMText(anchorNode)
    ? anchorNode.parentElement
    : isDOMElement(anchorNode)
      ? anchorNode
      : null;
  const projectedTextSelection =
    anchorElement
      ?.closest('[data-editor-node="text"]')
      ?.getAttribute('data-editor-dom-sync-reason') === 'decoration';
  const pendingNativeTextInputRepairPathKey =
    state.pendingNativeTextInputRepairPathKey ?? null;

  if (
    selectionChangeOrigin === 'native-user' &&
    state.activeIntent === 'history' &&
    isEditableModelSelectionPreferred(inputController)
  ) {
    return;
  }

  if (
    getSelectionSource(state) === 'viewport-backed' &&
    isEditableModelSelectionPreferred(inputController)
  ) {
    return;
  }

  if (
    selectionChangeOrigin === 'native-user' &&
    projectedTextSelection &&
    RangeApi.isRange(range) &&
    RangeApi.isCollapsed(range) &&
    getModelOwnedTextInputGuard(state) > 0
  ) {
    return;
  }

  if (selectionChangeOrigin === 'native-user' && RangeApi.isRange(range)) {
    const modelSelection = editorGetSelection(editor);

    if (
      modelSelection &&
      isStaleModelOwnedTextInputDOMRange({
        activeIntent: state.activeIntent,
        modelSelection,
        modelOwnedTextInputGuard: getModelOwnedTextInputGuard(state),
        range,
        recentTextInputRepairEcho: getActiveTextInputRepairEcho(state),
        selectionSource: getSelectionSource(state),
        textInputOwnership: state.textInputOwnership,
      })
    ) {
      return;
    }
  }

  const pendingRepairSelectionChangePolicy =
    getPendingNativeTextInputRepairSelectionChangePolicy({
      activeIntent: state.activeIntent,
      currentSelection: currentSelectionRange,
      domSelectionTextBacked: isDOMText(anchorNode) && isDOMText(focusNode),
      pendingNativeTextInputRepairDOMOffset:
        isCollapsed && isDOMText(anchorNode) ? anchorOffset : null,
      pendingNativeTextInputRepairOffset:
        state.pendingNativeTextInputRepairOffset ?? null,
      pendingNativeTextInputRepairPathKey,
      range,
      selectionChangeOrigin,
    });

  if (pendingRepairSelectionChangePolicy === 'suppress') {
    if (
      selectionChangeOrigin === 'repair-induced' &&
      state.activeIntent === 'text-insert' &&
      state.textInputOwnership === 'model'
    ) {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      });
      armModelOwnedTextInputGuard({ inputController });
    }
    if (pendingNativeTextInputRepairPathKey) {
      state.pendingNativeTextInputRepairSuppressedDOMSelection = true;
    }
    return;
  }

  if (pendingRepairSelectionChangePolicy === 'clear-and-allow') {
    state.pendingNativeTextInputRepairOffset = null;
    state.pendingNativeTextInputRepairPathKey = null;
  }

  if (
    selectionChangeOrigin === 'native-user' &&
    shouldSuppressCollapsedSelectionMoveDOMRange({
      activeIntent: state.activeIntent,
      currentSelection: currentSelectionRange,
      editor,
      editorElement,
      nextSelection: range,
    })
  ) {
    return;
  }

  const modelSelectionHasDOMCoverage =
    selectionChangeOrigin === 'programmatic-export' &&
    currentSelectionRange !== null &&
    (getMountedEditableDOMRuntime(
      editor,
      editorElement
    )?.domCoverage.getBoundariesForRange(currentSelectionRange).length ?? 0) >
      0;
  const modelSelectionIsFullDocument =
    selectionChangeOrigin === 'programmatic-export' &&
    currentSelectionRange !== null &&
    isFullDocumentSelection(editor, currentSelectionRange);
  const writeRecord = readDOMSelectionRecord(
    editorElement.getRootNode() as Document | ShadowRoot
  );
  const isExpandedWriteExport =
    writeRecord?.source === 'write' &&
    writeRecord.points !== null &&
    !(
      writeRecord.points.anchor[0] === writeRecord.points.focus[0] &&
      writeRecord.points.anchor[1] === writeRecord.points.focus[1]
    );
  const shouldImportChangedExpandedSelection =
    domSelectionBelongsToEditor &&
    !modelSelectionHasDOMCoverage &&
    !modelSelectionIsFullDocument &&
    !(
      isEditableSelectionExportActive(state) &&
      selectionChangeOrigin === 'programmatic-export' &&
      isExpandedWriteExport
    ) &&
    shouldImportChangedExpandedDOMSelection({
      currentSelection,
      nextSelection: range,
      selectionChangeOrigin,
    });

  if (
    !shouldApplyDOMSelectionChange({
      changedExpandedDOMSelection: shouldImportChangedExpandedSelection,
      selectionChangeOrigin,
    })
  ) {
    return;
  }

  if (
    isEditableSelectionExportActive(state) &&
    !claimed &&
    !androidInputManager?.isFlushing() &&
    !shouldImportChangedExpandedSelection
  ) {
    return;
  }

  prepareEditableSelectionChangeImport({
    domSelectionCanImport: !!range,
    domSelectionBelongsToEditor,
    inputController,
    selectionChangeOrigin: shouldImportChangedExpandedSelection
      ? 'native-user'
      : selectionChangeOrigin,
  });

  if (isEditableModelSelectionPreferred(inputController)) {
    return;
  }

  if (domSelectionBelongsToEditor && range) {
    if (hiddenAnchor) {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'programmatic-export',
        selectionSource: 'model-owned',
      });
      setEditableSelectionOrigin(state, 'programmatic-export');
    }

    writeImportedDOMRangeSelection({
      editor,
      editorElement,
      inputController,
      place: () => {
        if (
          !ReactEditor.isComposing(editor) &&
          !androidInputManager?.hasPendingChanges() &&
          !androidInputManager?.isFlushing()
        ) {
          showImportedRange(editor, editorElement, inputController, range);
        } else {
          androidInputManager?.handleUserSelect(range);
        }
      },
      range,
    });
  }

  // Deselect the editor if the DOM selection is not selectable in read-only mode.
  if (
    readOnly &&
    !domSelectionBelongsToEditor &&
    !isDOMTargetInAnotherSelectionView(editor, editorElement, activeElement) &&
    !isDOMTargetInAnotherSelectionView(editor, editorElement, anchorNode) &&
    !isDOMTargetInAnotherSelectionView(editor, editorElement, focusNode)
  ) {
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: false,
      selectionSource: 'unknown',
    });
    writePliteViewSelection(editor, null);
    clearCaretUnlessHeldElsewhere(editor);
  }
};
