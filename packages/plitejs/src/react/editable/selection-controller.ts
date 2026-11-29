import type { RefObject } from 'react';

import {
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
  type TargetFreshnessRequest,
} from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { asSelectionMotion, getChildList } from '../../core/public-state';
import { getSelectionStateCaret } from '../../core/selection-state';
import {
  clearCaretUnlessHeldElsewhere,
  getPlacementGeneration,
  liftShownTarget,
  placedSince,
  setSelectionAsView,
  setShownSelectionAsView,
} from '../../core/view-carets';
import {
  containsShadowAware,
  type DOMPoint,
  type DOMRange,
  getSelection,
  isDOMElement,
  isDOMNode,
  isDOMText,
} from '../../dom';
import {
  readAfterInsertCaret,
  readLowerSoftLineEnd,
} from '../../dom/dom-soft-line-end';
import {
  type DOMCoverageSession,
  IS_FOCUSED,
  IS_NODE_MAP_DIRTY,
  findDOMRootRuntime,
  hasPointPath,
  isAndroidDOMHost,
  isWebKitDOMHost,
} from '../../dom/internal';
import {
  isSelectableDOMSelection,
  resolveDOMRangeInRoot,
} from '../../dom/plugin/dom-editor';
import {
  canWriteDOMSelection,
  canWriteEditableDOMSelection,
  focusedElementOnPage,
  getEventTargetInRoot,
  isElementFocused,
  readEditableDOMSelectionPoints,
} from '../../dom/plugin/dom-root-runtime';
import { resolveNextKeyCaret } from '../../dom/plugin/dom-view-caret';
import { getFlatTreeParentElement } from '../../dom/utils/dom';
import {
  type DOMSelectionPoints,
  getDOMRangeSelectionPoints,
  readDOMSelectionRange,
} from '../../dom/utils/selection-writes';
import type { AndroidInputManager } from '../hooks/android-input-manager/android-input-manager';
import { isPliteInactiveSelectionVisible } from '../inactive-selection';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { recordPliteReactRender } from '../render-profiler';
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
import {
  type PliteViewBoundaryOwner,
  createContentRootViewBoundaryGraph,
  findCrossingContentRootOwners,
  getRegisteredViewEditorContentRootOwner,
  isRangeAcrossContentRootOwners,
  readRootNodes,
} from './content-root-owners';
import {
  applyDOMCoverageSelectionPolicy,
  getHiddenAnchor,
  readHiddenEndTarget,
  readParkedSelection,
} from './dom-coverage-selection';
import {
  type EditableDOMRuntime,
  getMountedEditableDOMRuntime,
  getMountedEditableDOMRuntimes,
  isDOMTargetInAnotherSelectionView,
} from './editable-dom-runtime';
import type { EditableSelectionPolicy } from './editing-kernel';
import type {
  EditableInputController,
  InputIntent,
  ModelSelectionPreferenceReason,
  SelectionChangeOrigin,
  SelectionSource,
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
  isModelSelectionPreferred,
  isSelectionHeldForNativeMove,
  scheduleEditableDOMSelectionClear,
  setEditableSelectionOrigin,
} from './input-state';
import {
  classifyEditableTarget,
  findNestedEditable,
  getExternalTextHostOwner,
  isCopyChainContentCurrent,
  markCopyChainUsed,
} from './interaction-owner';
import { readModelSelectionDOMPreference } from './model-selection-dom-preference';
import {
  getSelection as editorGetSelection,
  failInvariant,
  getSelectionDOMRange,
  setEditorFocused,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';
import {
  decideSelectionImport,
  type SelectionImportSink,
  type TreeSelection,
} from './selection-claim';
import {
  canUseNativeViewSelection,
  resolveNativeViewSelectionDOMRange,
  resolveProjectedDOMSelection,
  resolveViewBoundaryDOMPoint,
} from './selection-projected-dom';
import {
  shouldSkipDOMSelection,
  shouldSkipSelectionFocus,
  shouldSkipSelectionScroll,
} from './selection-side-effect-policy';
import { claimPageSelection } from './unread-press';
import { reachesRoot } from './view-caret-restore';

export type EditableSelectionController = {
  inputController: EditableInputController;
};

const MODEL_BACKED_FULL_DOCUMENT_CHILD_THRESHOLD = 1000;
const MODEL_OWNED_TEXT_INPUT_GUARD_MS = 100;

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

export const isSelectionInEditorView = (
  editor: ReactRuntimeEditor,
  selection: Range | Selection
) => {
  if (!selection) {
    return true;
  }

  const selectionRoot = SelectionApi.isNode(selection)
    ? (selection.root ?? MAIN_ROOT_KEY)
    : (selection.anchor.root ?? MAIN_ROOT_KEY);
  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));

  return selectionRoot === viewRoot;
};

export const executeEditableSelectionImport = ({
  importSelection,
  selectionPolicy,
}: {
  importSelection: () => void;
  selectionPolicy: EditableSelectionPolicy;
}) => {
  if (selectionPolicy.kind !== 'import-dom') {
    return false;
  }

  importSelection();
  return true;
};

export const executeEditableSelectionExport = ({
  exportSelection,
  selectionPolicy,
}: {
  exportSelection: () => void;
  selectionPolicy: EditableSelectionPolicy;
}) => {
  if (selectionPolicy.kind !== 'export-model') {
    return false;
  }

  exportSelection();
  return true;
};

const isFullDocumentSelection = (
  editor: ReactRuntimeEditor,
  selection: Range
) => {
  try {
    const [start, end] = RangeApi.edges(selection);
    const [documentStart, documentEnd] = editor.read((state) => [
      state.points.start([]),
      state.points.end([]),
    ]);

    if (!documentStart || !documentEnd) return false;

    return (
      PointApi.equals(start, documentStart) && PointApi.equals(end, documentEnd)
    );
  } catch {
    return false;
  }
};

const shouldKeepFullDocumentSelectionModelBacked = ({
  editor,
  editorElement,
  selection,
}: {
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  selection: Range;
}) =>
  isFullDocumentSelection(editor, selection) &&
  (editorElement.childNodes.length >
    MODEL_BACKED_FULL_DOCUMENT_CHILD_THRESHOLD ||
    editor.read(() => getChildList(editor).length) >
      MODEL_BACKED_FULL_DOCUMENT_CHILD_THRESHOLD);

export const shouldUseModelBackedSelectAllSelection = ({
  editor,
  selection,
}: {
  editor: ReactRuntimeEditor;
  selection: Range;
}) => {
  if (!isFullDocumentSelection(editor, selection)) {
    return false;
  }

  if (
    (getMountedEditableDOMRuntime(editor)?.domCoverage.getBoundariesForRange(
      selection
    ).length ?? 0) > 0
  ) {
    return true;
  }

  const editorElement = ReactEditor.editable(editor);

  return (
    !!editorElement &&
    shouldKeepFullDocumentSelectionModelBacked({
      editor,
      editorElement,
      selection,
    })
  );
};

export type EditableDOMSelectionSyncOptions = {
  clearDelayMs?: number;
  /**
   * The export writes a model-owned composition's caret, where the composition
   * started, while the browser's composed text that follows it is not yet in
   * the model.
   */
  compositionCaret?: boolean;
  coverageMode?: 'all' | 'model-only';
  forceModelExport?: boolean;
  mode?: 'direct' | 'reconcile';
  onCleanup?: (cleanup: () => void) => void;
  preserveScroll?: boolean;
  requireFocused?: boolean;
  skipScroll?: boolean;
};

const getDOMSelectionOffsetLimit = (node: globalThis.Node) =>
  isDOMText(node) ? (node.textContent?.length ?? 0) : node.childNodes.length;

const clampDOMSelectionPoint = (
  node: globalThis.Node,
  offset: number
): [globalThis.Node, number] => [
  node,
  Math.max(0, Math.min(offset, getDOMSelectionOffsetLimit(node))),
];

export const getTextHostForDOMPoint = (node: globalThis.Node | null) => {
  const element = isDOMText(node)
    ? node.parentElement
    : isDOMElement(node)
      ? node
      : null;

  return element?.closest('[data-editor-node="text"]') ?? null;
};

const samePliteRootRange = (
  editor: ReactRuntimeEditor,
  first: Range,
  second: Range
) => {
  const root = toInternalRoot(editor.read((state) => state.view.root()));

  return (
    samePliteRootPoint(first.anchor, second.anchor, root) &&
    samePliteRootPoint(first.focus, second.focus, root)
  );
};

const showsDOMSelection = (
  editor: ReactRuntimeEditor,
  domSelection: globalThis.Selection | null,
  selection: Range
) => {
  if (!domSelection?.rangeCount || domSelection.isCollapsed) return false;

  const shown = ReactEditor.resolveRange(editor, domSelection, {
    exactMatch: false,
  });

  return !!shown && samePliteRootRange(editor, shown, selection);
};

export const exportDOMCoverageSelection = ({
  coverage,
  editor,
  editorElement,
  inputController,
  onExport,
  policy,
  selection,
  state,
}: {
  coverage: DOMCoverageSession;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  inputController: EditableInputController;
  onExport?: (version: number) => void;
  policy: 'editable' | 'focused';
  selection: Range;
  state: Pick<
    EditableInputController['state'],
    'activeSelectionExport' | 'exportTokenSeq' | 'selectionAuthority'
  > & {
    parkedExport?: EditableInputController['state']['parkedExport'];
  };
}) =>
  applyDOMCoverageSelectionPolicy({
    coverage,
    editor,
    editorElement,
    exportSelection: (points, modelOwned) => {
      if (!canWriteEditableDOMSelection(editorElement, { editor, policy })) {
        return;
      }

      if (points) {
        const exported = exportEditableDOMSelection(
          state,
          editorElement,
          points,
          {
            editor,
            onExport,
            writePolicy: policy,
          }
        );

        if (!exported) return;
      } else {
        inputController.state.parkedExport = null;
        exportEditableDOMSelection(state, editorElement, null, {
          clearPolicy: policy,
          editor,
          onExport,
          writePolicy: policy,
        });
      }

      if (
        modelOwned &&
        canWriteEditableDOMSelection(editorElement, { editor, policy })
      ) {
        setEditableModelSelectionPreference({
          inputController,
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        });
      }
    },
    inputController,
    selection,
  });

const preserveScrollAround = (startElement: HTMLElement, write: () => void) => {
  const elements: Array<{
    element: Element;
    scrollLeft: number;
    scrollTop: number;
  }> = [];

  for (
    let element: Element | null = startElement;
    element;
    element = getFlatTreeParentElement(element)
  ) {
    elements.push({
      element,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
    });
  }

  write();

  for (const { element, scrollLeft, scrollTop } of elements) {
    element.scrollLeft = scrollLeft;
    element.scrollTop = scrollTop;
  }

  const window = startElement.ownerDocument.defaultView;
  const { scrollingElement } = startElement.ownerDocument;

  if (window && scrollingElement) {
    window.scrollTo(scrollingElement.scrollLeft, scrollingElement.scrollTop);
  }
};

export const isStaleModelOwnedTextInputDOMRange = ({
  activeIntent,
  modelOwnedTextInputGuard = 0,
  modelSelection,
  range,
  recentTextInputRepairEcho,
  selectionSource,
  textInputOwnership,
}: {
  activeIntent?: InputIntent | null;
  modelOwnedTextInputGuard?: number;
  modelSelection: Selection;
  range: Range;
  recentTextInputRepairEcho?: EditableInputController['state']['recentTextInputRepairEcho'];
  selectionSource?: SelectionSource;
  textInputOwnership?: EditableInputController['state']['textInputOwnership'];
}) => {
  const modelOwnsTextInput =
    activeIntent === 'composition' ||
    activeIntent === 'text-insert' ||
    selectionSource === 'model-owned';
  const activeRecentEcho = recentTextInputRepairEcho
    ? getActiveTextInputRepairEcho({ recentTextInputRepairEcho })
    : null;
  const recentRepairEchoOwnsSelection =
    activeIntent === 'text-insert' &&
    !!activeRecentEcho &&
    RangeApi.isRange(modelSelection) &&
    RangeApi.isCollapsed(modelSelection) &&
    activeRecentEcho.pathKey === modelSelection.anchor.path.join(',') &&
    activeRecentEcho.selectionOffset === modelSelection.anchor.offset;
  const hasModelOwnedSelectionAuthority =
    modelOwnedTextInputGuard > 0 ||
    selectionSource === 'model-owned' ||
    recentRepairEchoOwnsSelection;

  if (
    !modelOwnsTextInput ||
    !hasModelOwnedSelectionAuthority ||
    !RangeApi.isCollapsed(range) ||
    !RangeApi.isRange(modelSelection) ||
    !RangeApi.isCollapsed(modelSelection)
  ) {
    return false;
  }

  const samePath = PathApi.equals(
    range.anchor.path,
    modelSelection.anchor.path
  );

  return (
    (!samePath &&
      (activeIntent === 'composition' || activeIntent === 'text-insert')) ||
    (samePath &&
      (textInputOwnership === 'model'
        ? range.anchor.offset !== modelSelection.anchor.offset
        : range.anchor.offset < modelSelection.anchor.offset))
  );
};

const decideEditableSelectionImport = (
  editor: ReactRuntimeEditor,
  editorElement: HTMLElement,
  sink: SelectionImportSink,
  probe?: TreeSelection
) => {
  const runtime = getMountedEditableDOMRuntime(editor, editorElement);

  runtime?.unreadPress.markRead();

  return decideSelectionImport(runtime?.selectionClaims, sink, probe);
};

export const decideWebKitProbeImport = (
  editor: ReactRuntimeEditor,
  range: AbstractRange,
  backward: boolean
) => {
  const editable = findDOMRootRuntime(range.startContainer)?.rootRef.current;
  const points = getDOMRangeSelectionPoints(range, backward);

  return editable
    ? decideEditableSelectionImport(editor, editable, 'place', points)
    : decideSelectionImport(null, 'place', points);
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
    !canUseNativeViewSelection(editor, nextViewSelection)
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
    !canUseNativeViewSelection(editor, projectedSelection)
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
    domSelection.rangeCount === 0
  ) {
    return;
  }

  const { anchorNode, focusNode } = domSelection;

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
  const placed = liftShownTarget(editor, range);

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

  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));
  const acrossContentRootOwners = isRangeAcrossContentRootOwners(editor, range);

  if (
    selectionRange &&
    samePliteRootPoint(selectionRange.anchor, range.anchor, viewRoot) &&
    samePliteRootPoint(selectionRange.focus, range.focus, viewRoot) &&
    (!acrossContentRootOwners || readPliteViewSelection(editor) !== null)
  ) {
    if (!isCopyChainContentCurrent(editor, editorElement)) {
      markCopyChainUsed(editor, editorElement);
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
      range,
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
      showImportedRange(editor, editorElement, inputController, range),
    range,
  });
};

export const setEditableModelSelectionPreference = ({
  inputController,
  preferModelSelection,
  reason,
  selectionSource,
}: {
  inputController: EditableInputController;
  preferModelSelection: boolean;
  reason?: ModelSelectionPreferenceReason;
  selectionSource?: SelectionSource;
}) => {
  const nextSelectionSource =
    selectionSource ?? (preferModelSelection ? 'model-owned' : 'dom-current');
  const nextReason =
    reason ??
    inferModelSelectionPreferenceReason({
      preferModelSelection,
      selectionSource: nextSelectionSource,
    });
  const previous = inputController.state.selectionAuthority;
  const nextOrigin =
    preferModelSelection && previous.origin === 'native-user'
      ? null
      : previous.origin;

  if (preferModelSelection) {
    const modelSelectionSource =
      nextSelectionSource === 'dom-current' || nextSelectionSource === 'unknown'
        ? 'model-owned'
        : nextSelectionSource;
    const nextTextInputGuard =
      nextReason === 'browser-handle' || nextReason === 'repair-induced'
        ? 0
        : previous.textInputGuard;

    inputController.state.lastUserGesture = null;
    inputController.state.selectionAuthority = {
      kind: 'model',
      origin: nextOrigin,
      reason: nextReason,
      selectionSource: modelSelectionSource,
      textInputGuard: nextTextInputGuard,
    };
    return;
  }

  const domSelectionSource =
    nextSelectionSource === 'dom-current' ||
    nextSelectionSource === 'composition-owned' ||
    nextSelectionSource === 'unknown'
      ? nextSelectionSource
      : 'unknown';

  inputController.state.selectionAuthority = {
    kind: 'dom',
    origin: nextOrigin,
    reason: nextReason === 'native-selection' ? 'native-selection' : 'unknown',
    selectionSource: domSelectionSource,
    textInputGuard: 0,
  };
};

export const isEditableModelSelectionPreferred = (
  inputController: EditableInputController
) => isModelSelectionPreferred(inputController.state);

const inferModelSelectionPreferenceReason = ({
  preferModelSelection,
  selectionSource,
}: {
  preferModelSelection: boolean;
  selectionSource: SelectionSource;
}): ModelSelectionPreferenceReason => {
  if (!preferModelSelection) {
    return selectionSource === 'dom-current' ? 'native-selection' : 'unknown';
  }

  switch (selectionSource) {
    case 'app-owned':
    case 'internal-control': {
      return 'internal-control';
    }
    case 'composition-owned': {
      return 'composition';
    }
    case 'viewport-backed': {
      return 'viewport-backed';
    }
    case 'dom-current':
    case 'model-owned':
    case 'unknown': {
      return 'model-command';
    }
  }

  return failInvariant('Unexpected selection source');
};

export const isEditableModelSelectionPreferredForInput = ({
  inputController,
  inputType,
}: {
  inputController: EditableInputController;
  inputType: string;
}) => {
  const { selectionAuthority } = inputController.state;

  if (selectionAuthority.kind !== 'model') {
    return false;
  }

  if (inputType !== 'insertText') {
    return true;
  }

  return (
    inputController.state.isComposing ||
    selectionAuthority.reason === 'browser-handle' ||
    selectionAuthority.reason === 'composition' ||
    selectionAuthority.reason === 'internal-control' ||
    selectionAuthority.reason === 'model-command' ||
    selectionAuthority.reason === 'viewport-backed' ||
    selectionAuthority.reason === 'repair-induced'
  );
};

export const shouldForceModelOwnedTextInput = ({
  inputController,
  inputType,
}: {
  inputController: EditableInputController;
  inputType: string;
}) => {
  if (inputType !== 'insertText') {
    return false;
  }

  const { selectionAuthority } = inputController.state;

  return (
    selectionAuthority.kind === 'model' &&
    (selectionAuthority.textInputGuard > 0 ||
      selectionAuthority.reason === 'repair-induced')
  );
};

export const armModelOwnedTextInputGuard = ({
  inputController,
}: {
  inputController: EditableInputController;
}) => {
  const nextGuard = inputController.state.selectionAuthority.textInputGuard + 1;

  inputController.state.selectionAuthority = {
    ...inputController.state.selectionAuthority,
    textInputGuard: nextGuard,
  };

  const clearGuard = () => {
    if (inputController.state.selectionAuthority.textInputGuard === nextGuard) {
      inputController.state.selectionAuthority = {
        ...inputController.state.selectionAuthority,
        textInputGuard: 0,
      };
    }
  };

  inputController.scheduleTask?.(
    'model',
    'clear-model-owned-text-input-guard',
    clearGuard,
    {
      delay: MODEL_OWNED_TEXT_INPUT_GUARD_MS,
      timing: 'timeout',
    }
  );
};

export const shouldImportChangedExpandedDOMSelection = ({
  currentSelection,
  nextSelection,
  selectionChangeOrigin,
}: {
  currentSelection: Selection;
  nextSelection: Range | null;
  selectionChangeOrigin: SelectionChangeOrigin;
}) => {
  if (
    selectionChangeOrigin === 'repair-induced' ||
    !nextSelection ||
    !RangeApi.isExpanded(nextSelection)
  ) {
    return false;
  }

  return (
    !currentSelection ||
    !RangeApi.isRange(currentSelection) ||
    !RangeApi.equals(currentSelection, nextSelection)
  );
};

export const shouldApplyDOMSelectionChange = ({
  changedExpandedDOMSelection,
  selectionChangeOrigin,
}: {
  changedExpandedDOMSelection: boolean;
  selectionChangeOrigin: SelectionChangeOrigin;
}) => selectionChangeOrigin === 'native-user' || changedExpandedDOMSelection;

export const prepareEditableSelectionChangeImport = ({
  domSelectionBelongsToEditor,
  domSelectionCanImport = domSelectionBelongsToEditor,
  inputController,
  selectionChangeOrigin,
}: {
  domSelectionCanImport?: boolean;
  domSelectionBelongsToEditor: boolean;
  inputController: EditableInputController;
  selectionChangeOrigin: SelectionChangeOrigin;
}) => {
  if (
    selectionChangeOrigin !== 'native-user' ||
    !domSelectionBelongsToEditor ||
    !domSelectionCanImport
  ) {
    return false;
  }

  setEditableModelSelectionPreference({
    inputController,
    preferModelSelection: false,
    selectionSource: 'dom-current',
  });

  return true;
};

export const completeEditableSelectionChangeImport = ({
  inputController,
  selectionChangeOrigin,
}: {
  inputController: EditableInputController;
  selectionChangeOrigin: SelectionChangeOrigin;
}) => {
  if (
    getSelectionChangeOrigin(inputController.state) !== selectionChangeOrigin
  ) {
    return;
  }

  if (
    isEditableModelSelectionPreferred(inputController) &&
    (selectionChangeOrigin === 'browser-handle' ||
      selectionChangeOrigin === 'programmatic-export')
  ) {
    return;
  }

  setEditableSelectionOrigin(inputController.state, null);
};

export const getPendingNativeTextInputRepairSelectionChangePolicy = ({
  activeIntent,
  currentSelection,
  domSelectionTextBacked = true,
  pendingNativeTextInputRepairDOMOffset,
  pendingNativeTextInputRepairOffset,
  pendingNativeTextInputRepairPathKey,
  range,
  selectionChangeOrigin,
}: {
  activeIntent?: InputIntent | null;
  currentSelection?: Range | null;
  domSelectionTextBacked?: boolean;
  pendingNativeTextInputRepairDOMOffset?: number | null;
  pendingNativeTextInputRepairOffset?: number | null;
  pendingNativeTextInputRepairPathKey: string | null;
  range: Range | null;
  selectionChangeOrigin: SelectionChangeOrigin;
}): 'allow' | 'clear-and-allow' | 'suppress' => {
  if (
    selectionChangeOrigin === 'repair-induced' &&
    activeIntent === 'text-insert' &&
    range &&
    RangeApi.isCollapsed(range) &&
    currentSelection &&
    RangeApi.isCollapsed(currentSelection) &&
    range.anchor.path.join(',') === currentSelection.anchor.path.join(',') &&
    range.anchor.offset < currentSelection.anchor.offset
  ) {
    return 'suppress';
  }

  if (
    selectionChangeOrigin === 'native-user' &&
    activeIntent === 'text-insert' &&
    range &&
    RangeApi.isCollapsed(range) &&
    pendingNativeTextInputRepairPathKey &&
    range.anchor.path.join(',') === pendingNativeTextInputRepairPathKey &&
    !domSelectionTextBacked
  ) {
    return 'suppress';
  }

  if (
    selectionChangeOrigin === 'native-user' &&
    activeIntent === 'text-insert' &&
    range &&
    RangeApi.isCollapsed(range) &&
    currentSelection &&
    RangeApi.isCollapsed(currentSelection) &&
    pendingNativeTextInputRepairPathKey &&
    range.anchor.path.join(',') === currentSelection.anchor.path.join(',') &&
    range.anchor.path.join(',') === pendingNativeTextInputRepairPathKey &&
    range.anchor.offset < currentSelection.anchor.offset
  ) {
    return 'suppress';
  }

  if (
    pendingNativeTextInputRepairPathKey &&
    range &&
    RangeApi.isCollapsed(range) &&
    range.anchor.path.join(',') === pendingNativeTextInputRepairPathKey &&
    pendingNativeTextInputRepairOffset != null &&
    pendingNativeTextInputRepairDOMOffset != null &&
    pendingNativeTextInputRepairDOMOffset === pendingNativeTextInputRepairOffset
  ) {
    return 'clear-and-allow';
  }

  if (
    selectionChangeOrigin !== 'native-user' ||
    !pendingNativeTextInputRepairPathKey
  ) {
    return 'allow';
  }

  if (!range) {
    return 'suppress';
  }

  if (
    !RangeApi.isCollapsed(range) ||
    range.anchor.path.join(',') !== pendingNativeTextInputRepairPathKey
  ) {
    return 'clear-and-allow';
  }

  if (
    pendingNativeTextInputRepairOffset != null &&
    pendingNativeTextInputRepairDOMOffset != null &&
    pendingNativeTextInputRepairDOMOffset !== pendingNativeTextInputRepairOffset
  ) {
    return 'suppress';
  }

  return 'allow';
};

export const shouldSuppressCollapsedSelectionMoveDOMRange = ({
  activeIntent,
  currentSelection,
  editor,
  editorElement,
  nextSelection,
}: {
  activeIntent?: EditableInputController['state']['activeIntent'];
  currentSelection: Range | null | undefined;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement;
  nextSelection: Range | null;
}) => {
  if (
    (activeIntent !== 'model-selection-move' &&
      activeIntent !== 'native-selection-move') ||
    !currentSelection ||
    !RangeApi.isExpanded(currentSelection) ||
    !RangeApi.isRange(nextSelection) ||
    !RangeApi.isCollapsed(nextSelection)
  ) {
    return false;
  }

  const parked = readParkedSelection(editor, currentSelection, editorElement);

  if (activeIntent === 'native-selection-move') {
    return (
      !RangeApi.includes(currentSelection, nextSelection.focus) &&
      parked === 'parked'
    );
  }

  return (
    !RangeApi.includes(currentSelection, nextSelection.focus) &&
    parked !== 'moved'
  );
};

export const resolveEditableImplicitTarget = ({
  editor,
  inputController,
  request,
  scheduleSelectionSync,
  syncDOMSelectionToEditor,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  request: TargetFreshnessRequest;
  scheduleSelectionSync: (callback: () => void) => void;
  syncDOMSelectionToEditor: () => void;
}): Selection => {
  const preferModelSelection =
    isEditableModelSelectionPreferred(inputController);

  const root = ReactEditor.resolveDocumentOrShadowRoot(editor);

  if (
    !root ||
    inputController.state.isReplayingAndroidCommand ||
    isEditableComposingForDOMSelection(
      inputController,
      ReactEditor.isComposing(editor),
      { mode: 'strict' }
    )
  ) {
    return request.fallback;
  }

  const domSelection = getSelection(root);

  if (!isSelectableDOMSelection(editor, domSelection)) {
    return request.fallback;
  }

  const selectionView = getMountedEditableDOMRuntime(
    editor,
    domSelection.anchorNode ?? undefined
  );
  const selectionViewElement = selectionView?.rootRef.current;
  const hiddenEnd =
    selectionView && selectionViewElement && RangeApi.isRange(request.fallback)
      ? readHiddenEndTarget(
          editor,
          request.fallback,
          selectionViewElement,
          selectionView.inputController
        )
      : null;

  if (hiddenEnd === 'model') return request.fallback;

  const domTarget = ReactEditor.resolveRange(editor, domSelection, {
    exactMatch: false,
  });
  const target = domTarget ? SelectionApi.text(domTarget) : request.fallback;

  if (
    !hiddenEnd &&
    preferModelSelection &&
    (!RangeApi.isRange(target) || !RangeApi.isExpanded(target))
  ) {
    return request.fallback;
  }

  if (target) {
    if (preferModelSelection) {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: false,
        selectionSource: 'dom-current',
      });
    }

    scheduleSelectionSync(syncDOMSelectionToEditor);
  }

  return target;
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
    )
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

    const active = focusedElementOnPage(editorElement);

    if (active) {
      // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] WebKit still requires execCommand('indent') to repair selection across a shadow-root editing host.
      editorDocument.execCommand('indent');
    } else {
      clearDisappearedSelection(editor, editorElement);
    }

    webKitProbeActive.current = false;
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
  const selectionPoints = domSelection
    ? readEditableDOMSelectionPoints(editorElement, domSelection)
    : null;
  const selectionAnchorNode =
    selectionPoints?.anchor[0] ?? domSelection?.anchorNode ?? null;
  const selectionFocusNode =
    selectionPoints?.focus[0] ?? domSelection?.focusNode ?? null;

  if (
    getExternalTextHostOwner(activeElement)?.owner.root() === editorElement ||
    getExternalTextHostOwner(selectionAnchorNode)?.owner.root() ===
      editorElement ||
    getExternalTextHostOwner(selectionFocusNode)?.owner.root() === editorElement
  ) {
    return;
  }

  if (isElementFocused(editorElement)) {
    state.latestElement = activeElement;
    IS_FOCUSED.set(editor, true);
    setEditorFocused(editor, true);
  } else {
    IS_FOCUSED.delete(editor);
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

  if (SelectionApi.isNode(currentSelection) && domSelection.rangeCount === 0) {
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
  const selectionPoints = readEditableDOMSelectionPoints(
    editorElement,
    domSelection
  );
  const anchorNode = selectionPoints?.anchor[0] ?? domSelection.anchorNode;
  const focusNode = selectionPoints?.focus[0] ?? domSelection.focusNode;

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
    domSelection.isCollapsed &&
    isEditableModelSelectionPreferred(inputController)
  ) {
    return;
  }

  if (selectionChangeOrigin === 'repair-induced' && domSelection.isCollapsed) {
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
        domSelection.isCollapsed && isDOMText(anchorNode)
          ? domSelection.anchorOffset
          : null,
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
  const shouldImportChangedExpandedSelection =
    domSelectionBelongsToEditor &&
    !modelSelectionHasDOMCoverage &&
    !modelSelectionIsFullDocument &&
    !(
      isEditableSelectionExportActive(state) &&
      selectionChangeOrigin === 'programmatic-export'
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

export const syncEditableDOMSelectionToEditor = ({
  editor,
  editorElement: explicitEditorElement,
  options,
  runtime: explicitRuntime,
  scrollSelectionIntoView,
  viewportBackedSelection,
  state,
}: {
  editor: ReactRuntimeEditor<any>;
  editorElement?: HTMLElement;
  options?: EditableDOMSelectionSyncOptions;
  runtime?: EditableDOMRuntime;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
  viewportBackedSelection: boolean;
  state: Pick<
    EditableInputController['state'],
    | 'activeSelectionExport'
    | 'exportTokenSeq'
    | 'outsideFocusBoundarySettleUntil'
    | 'selectionAuthority'
  >;
}): boolean => {
  const isReconcile = options?.mode === 'reconcile';
  const runtime =
    explicitRuntime ??
    getMountedEditableDOMRuntime(editor, explicitEditorElement);

  if (!runtime) return false;
  const skipFocus = shouldSkipSelectionFocus(editor);

  if (!isReconcile) {
    if (!claimPageSelection()) return true;
    if (runtime.externalText.focusSelection({ allowFocus: !skipFocus })) {
      return true;
    }
    if (runtime.shouldDeferCompositionSelectionExport()) return true;
    if (runtime.androidInputManagerRef.current?.hasPendingAction()) return true;
    if (
      isSelectionHeldForNativeMove(
        runtime.inputController,
        editor,
        explicitEditorElement ?? runtime.rootElement
      )
    ) {
      return true;
    }
    if (
      runtime.inputController.state.isNativeSelectionDragActive &&
      !runtime.inputController.state.isProjectingSelection
    ) {
      return true;
    }
  }
  const { androidInputManagerRef, domPhaseScheduler } = runtime;
  const selection = resolveNextKeyCaret(
    editor,
    explicitEditorElement ?? runtime.rootElement
  );
  const rawViewSelection = readPliteViewSelection(editor);
  const viewSelection =
    rawViewSelection && reachesRoot(editor, rawViewSelection)
      ? rawViewSelection
      : null;
  const collapsedViewSelection =
    !isReconcile &&
    viewSelection &&
    isPliteViewSelectionCollapsed(viewSelection);
  const nativeViewSelection =
    !isReconcile &&
    viewSelection &&
    canUseNativeViewSelection(editor, viewSelection);
  const projectedSelection = getSelectionDOMRange(editor, selection);
  const selectionBoundaries =
    projectedSelection &&
    (options?.coverageMode !== 'model-only' ||
      runtime.domCoverage.hasModelBoundaries())
      ? runtime.domCoverage.getBoundariesForRange(projectedSelection)
      : [];
  const selectionHasDOMCoverage =
    options?.coverageMode === 'model-only'
      ? selectionBoundaries.some(
          (boundary) => boundary.selectionPolicy === 'model'
        )
      : selectionBoundaries.length > 0;
  const scheduleClearSelectionUpdate = (
    label: string,
    version: number,
    delay = 0
  ) => {
    const clear = () => {
      endEditableSelectionUpdate(state, version);
    };

    domPhaseScheduler.schedule('selection-repair', label, clear, {
      delay: options?.clearDelayMs ?? delay,
      timing: 'timeout',
    });
  };
  const clearAfter = (label: string, delay?: number) => (version: number) =>
    scheduleClearSelectionUpdate(label, version, delay);

  if (!isReconcile) {
    if (!selection && !collapsedViewSelection && !nativeViewSelection) {
      return false;
    }
    if (
      (viewportBackedSelection && selectionHasDOMCoverage && !viewSelection) ||
      (!collapsedViewSelection &&
        !nativeViewSelection &&
        !isSelectionInEditorView(editor, selection)) ||
      shouldSkipDOMSelection(editor, { force: options?.forceModelExport })
    ) {
      return true;
    }

    if (
      !options?.forceModelExport &&
      isEditableOutsideFocusBoundarySettling(state)
    ) {
      return true;
    }
  }

  try {
    const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
    const domSelection = root ? getSelection(root) : null;
    const editorElement = explicitEditorElement ?? ReactEditor.editable(editor);

    if (!root || !domSelection || !editorElement) {
      return false;
    }

    const requireFocused =
      options?.requireFocused ||
      (skipFocus &&
        (!options?.forceModelExport ||
          runtime.isHistoryReplayInFlight ||
          shouldSkipDOMSelection(editor)));

    if (
      !isReconcile &&
      (requireFocused
        ? !isElementFocused(editorElement)
        : !canWriteDOMSelection(editorElement, editor))
    ) {
      return true;
    }

    if (
      isReconcile &&
      viewportBackedSelection &&
      projectedSelection &&
      selectionHasDOMCoverage
    ) {
      // A range the browser drew across the unmounted blocks already shows
      // the selection, and clearing it makes Chromium put the next caret at
      // the editable's start. When a view selection is drawing markers, clear
      // any native range so the two highlights never stack.
      if (
        !viewSelection &&
        showsDOMSelection(editor, domSelection, projectedSelection)
      ) {
        return true;
      }
      exportEditableDOMSelection(state, editorElement, null, {
        clearPolicy: requireFocused ? 'focused' : 'editable',
        editor,
        onExport: clearAfter('clear-reconciled-view-selection-update', 80),
      });
      return true;
    }

    const preserveScroll =
      options?.preserveScroll || shouldSkipSelectionScroll(editor);
    const skipScroll = preserveScroll || options?.skipScroll;

    if (!isReconcile) {
      if (nativeViewSelection) {
        const range = resolveNativeViewSelectionDOMRange(
          editor,
          viewSelection,
          editorElement,
          { rejectStaleText: true }
        );
        if (!range) return false;
        const points = getDOMRangeSelectionPoints(
          range,
          viewSelection.segments.backward
        );
        const writeSelection = () =>
          exportEditableDOMSelection(state, editorElement, points, {
            editor,
            onExport: clearAfter('clear-exported-view-range-update'),
            writePolicy: requireFocused ? 'focused' : 'editable',
          });

        if (preserveScroll) {
          preserveScrollAround(editorElement, writeSelection);
        } else {
          writeSelection();
        }
        return true;
      }
      if (collapsedViewSelection) {
        const point = resolveViewBoundaryDOMPoint(
          editor,
          viewSelection.focus,
          undefined,
          { rejectStaleText: true }
        );
        if (!point) return false;
        exportEditableDOMSelection(
          state,
          editorElement,
          { anchor: point, focus: point },
          {
            editor,
            onExport: clearAfter('clear-exported-view-caret-update'),
            writePolicy: requireFocused ? 'focused' : 'editable',
          }
        );
        return true;
      }
      if (viewSelection || !projectedSelection) {
        const label = viewSelection
          ? 'view-selection'
          : SelectionApi.isNode(selection)
            ? 'node-selection'
            : 'model-only-selection';
        const clearUpdate = clearAfter(`clear-${label}-update`);
        const isSuperseded = () =>
          !SelectionApi.equals(
            resolveNextKeyCaret(
              editor,
              explicitEditorElement ?? runtime.rootElement
            ),
            selection
          );

        scheduleEditableDOMSelectionClear({
          clear: () =>
            exportEditableDOMSelection(state, editorElement, null, {
              clearPolicy: requireFocused ? 'focused' : 'editable',
              editor,
              onExport: clearUpdate,
            }),
          domPhaseScheduler,
          editable: editorElement,
          editor,
          immediate: 'direct',
          inputController: runtime.inputController,
          label: `clear-${label}`,
          shouldRunDeferred: () => {
            if (isSuperseded()) return false;
            const current = readPliteViewSelection(editor);
            if (current && canUseNativeViewSelection(editor, current)) {
              return false;
            }
            if (
              viewSelection &&
              (!current || isPliteViewSelectionCollapsed(current))
            ) {
              return false;
            }

            return true;
          },
        });
        return true;
      }

      if (
        shouldKeepFullDocumentSelectionModelBacked({
          editor,
          editorElement,
          selection: projectedSelection,
        })
      ) {
        return true;
      }
    }

    const ensureSelection =
      isReconcile && androidInputManagerRef.current?.isFlushing() === 'action';
    const useAndroidReapply = runtime.isAndroidHost && ensureSelection;
    let latestReapplyVersion: number | undefined;
    const clearReconciledSelectionUpdate = (version: number) => {
      if (useAndroidReapply) {
        latestReapplyVersion = version;
        return;
      }
      scheduleClearSelectionUpdate(
        'clear-reconciled-selection-update',
        version,
        80
      );
    };
    const writePolicy = requireFocused ? 'focused' : 'editable';
    const onCoverageExport = isReconcile
      ? clearReconciledSelectionUpdate
      : clearAfter('clear-dom-coverage-selection-update');
    const onRangeExport = isReconcile
      ? clearReconciledSelectionUpdate
      : clearAfter('clear-exported-selection-update', 80);

    const writeModelSelection = (forceChange?: boolean): boolean => {
      let hasDomSelection = false;
      let hasDomSelectionInEditor = false;
      let resolvedDOMSelection: Range | null = null;

      if (isReconcile) {
        hasDomSelection = domSelection.type !== 'None';

        if (!selection && !hasDomSelection) {
          return true;
        }

        const { focusNode } = domSelection;
        let anchorNode: globalThis.Node | null = null;

        // COMPAT: In firefox the normal selection way does not work
        // (https://github.com/ianstormtaylor/slate/pull/5486#issue-1820720223)
        if (runtime.isGeckoHost && domSelection.rangeCount > 1) {
          const firstRange = readDOMSelectionRange(domSelection);
          const lastRange = readDOMSelectionRange(
            domSelection,
            domSelection.rangeCount - 1
          );
          const rightToLeft = firstRange.startContainer === focusNode;

          anchorNode = rightToLeft
            ? lastRange.endContainer
            : firstRange.startContainer;
        } else {
          ({ anchorNode } = domSelection);
        }

        hasDomSelectionInEditor =
          containsShadowAware(editorElement, anchorNode) &&
          containsShadowAware(editorElement, focusNode);

        if (
          hasDomSelection &&
          hasDomSelectionInEditor &&
          selection &&
          !forceChange
        ) {
          const pliteRange = ReactEditor.resolveRange(editor, domSelection, {
            exactMatch: true,
          });
          resolvedDOMSelection = pliteRange;
          const retainedTextHost = getTextHostForDOMPoint(anchorNode);
          const isPendingRetainedNativeInsert =
            pliteRange &&
            projectedSelection &&
            domSelection.isCollapsed &&
            RangeApi.isCollapsed(pliteRange) &&
            RangeApi.isCollapsed(projectedSelection) &&
            retainedTextHost?.getAttribute('data-editor-text-flow-host') ===
              'true' &&
            (runtime.inputController.state.textInputOwnership === 'native' ||
              runtime.inputController.state.pendingRootDOMInput?.inputType ===
                'insertText') &&
            PathApi.equals(
              pliteRange.anchor.path,
              projectedSelection.anchor.path
            ) &&
            pliteRange.anchor.offset === projectedSelection.anchor.offset + 1;

          if (isPendingRetainedNativeInsert) {
            recordPliteReactRender({
              id: 'selection-export-skip-pending-native-insert',
              kind: 'runtime-time',
            });
            return true;
          }

          const isCollapsedElementSelection =
            domSelection.isCollapsed && !isDOMText(anchorNode);

          if (
            pliteRange &&
            projectedSelection &&
            samePliteRootRange(editor, pliteRange, projectedSelection) &&
            !isCollapsedElementSelection &&
            !(
              (readLowerSoftLineEnd(
                domSelection.anchorNode,
                domSelection.anchorOffset
              ) ||
                readLowerSoftLineEnd(
                  domSelection.focusNode,
                  domSelection.focusOffset
                )) &&
              readAfterInsertCaret(editor)
            )
          ) {
            recordPliteReactRender({
              id: 'selection-export-skip-equal',
              kind: 'runtime-time',
            });
            return true;
          }
        }

        // When controlled through an external value, children can change
        // without transforming selection through an intent.
        if (
          projectedSelection &&
          (!hasPointPath(editor, projectedSelection.anchor) ||
            !hasPointPath(editor, projectedSelection.focus))
        ) {
          if (
            isEditableComposingForDOMSelection(
              runtime.inputController,
              ReactEditor.isComposing(editor),
              { mode: 'strict' }
            )
          ) {
            return true;
          }
          const resolvedRange = ReactEditor.resolveRange(editor, domSelection, {
            exactMatch: false,
          });

          setShownSelectionAsView(
            editor,
            resolvedRange ? SelectionApi.text(resolvedRange) : null
          );
          return true;
        }

        const activeViewSelection = readPliteViewSelection(editor);

        if (activeViewSelection && reachesRoot(editor, activeViewSelection)) {
          return true;
        }
      }

      if (
        projectedSelection &&
        selectionHasDOMCoverage &&
        exportDOMCoverageSelection({
          coverage: runtime.domCoverage,
          editor,
          editorElement,
          inputController: runtime.inputController,
          onExport: onCoverageExport,
          policy: writePolicy,
          selection: projectedSelection,
          state,
        })
      ) {
        return true;
      }

      if (isReconcile) {
        const mismatchDetail =
          resolvedDOMSelection && projectedSelection
            ? `:${resolvedDOMSelection.anchor.path.join('.')}:${
                resolvedDOMSelection.anchor.offset
              }->${projectedSelection.anchor.path.join('.')}:${
                projectedSelection.anchor.offset
              }`
            : '';

        recordPliteReactRender({
          id: `selection-export-write:${
            forceChange
              ? 'forced'
              : !hasDomSelection
                ? 'missing-dom-selection'
                : !hasDomSelectionInEditor
                  ? 'outside-editor'
                  : resolvedDOMSelection
                    ? 'range-mismatch'
                    : 'unresolved-dom-selection'
          }${mismatchDetail}`,
          kind: 'runtime-time',
        });
      }

      const domRange = projectedSelection
        ? (readModelSelectionDOMPreference({
            editor,
            editorElement,
            selection: projectedSelection,
          }) ??
          resolveDOMRangeInRoot(editor, projectedSelection, editorElement, {
            exportingSelection: true,
            rejectStaleText: !options?.compositionCaret,
          }))
        : null;

      if (!domRange) {
        if (
          isReconcile &&
          (!selection || SelectionApi.isNode(selection) || !projectedSelection)
        ) {
          exportEditableDOMSelection(state, editorElement, null, {
            editor,
            onExport: onRangeExport,
            writePolicy,
          });
          return true;
        }

        return false;
      }

      let points: DOMSelectionPoints;

      if (isReconcile) {
        const start = clampDOMSelectionPoint(
          domRange.startContainer,
          domRange.startOffset
        );
        const end = clampDOMSelectionPoint(
          domRange.endContainer,
          domRange.endOffset
        );

        if (ReactEditor.isComposing(editor) && !runtime.isAndroidHost) {
          const range =
            domSelection.rangeCount > 0
              ? readDOMSelectionRange(domSelection)
              : null;
          const keepNativeCaret =
            !runtime.inputController.domInputRuntime.compositionEpoch
              ?.ownerAfterDeletion &&
            !!range &&
            range.collapsed &&
            containsShadowAware(editorElement, range.endContainer);
          const caret: DOMPoint = keepNativeCaret
            ? [range.endContainer, range.endOffset]
            : end;

          points = { anchor: caret, focus: caret };
        } else if (
          RangeApi.isBackward(
            projectedSelection ?? failInvariant('Expected value to be defined')
          )
        ) {
          points = { anchor: end, focus: start };
        } else {
          points = { anchor: start, focus: end };
        }
      } else {
        points = getDOMRangeSelectionPoints(
          domRange,
          RangeApi.isBackward(
            projectedSelection ?? failInvariant('Expected value to be defined')
          )
        );
      }

      const writeSelection = () =>
        exportEditableDOMSelection(state, editorElement, points, {
          editor,
          onExport: onRangeExport,
          writePolicy,
        });

      if (!isReconcile && preserveScroll) {
        preserveScrollAround(editorElement, writeSelection);
      } else {
        writeSelection();
        if (!skipScroll) {
          scrollSelectionIntoView(editor, domRange);
        }
      }

      if (isReconcile) {
        const postExportViewSelection = readPliteViewSelection(editor);

        if (
          postExportViewSelection &&
          reachesRoot(editor, postExportViewSelection) &&
          !selectionHasDOMCoverage
        ) {
          writePliteViewSelection(editor, null);
        }
      }

      return true;
    };

    if (!isReconcile) {
      return writeModelSelection();
    }

    // In Firefox, writing selection while rangeCount > 1 breaks multi-cell
    // table selection.
    if (domSelection.rangeCount <= 1) {
      try {
        writeModelSelection();
      } catch {
        if (latestReapplyVersion !== undefined) {
          endEditableSelectionUpdate(state, latestReapplyVersion);
        }
        return false;
      }
    }

    if (!useAndroidReapply) {
      return true;
    }

    let pressed = false;
    const notePress = (event: PointerEvent) => {
      pressed ||=
        classifyEditableTarget(
          editorElement,
          getEventTargetInRoot(editorElement, event)
        ).kind === 'editor';
    };

    editorElement.addEventListener('pointerdown', notePress, true);

    let cancelTimeout = () => {};
    const cancelAnimationFrame = domPhaseScheduler.schedule(
      'selection-repair',
      'android-selection-reapply-frame',
      () => {
        const ensureDomSelection = (forceChange?: boolean) => {
          if (pressed || !ReactEditor.isFocused(editor)) return;

          const caret = resolveNextKeyCaret(editor, editorElement);
          const caretMoved =
            caret?.kind === 'text' && selection?.kind === 'text'
              ? !RangeApi.equals(caret, selection)
              : !SelectionApi.equals(caret, selection);

          if (
            caretMoved ||
            androidInputManagerRef.current?.hasPendingChanges()
          ) {
            return;
          }

          try {
            const el = runtime.rootRef.current;

            if (!el || el !== editorElement || !isElementFocused(el)) return;
            if (!shouldSkipSelectionFocus(editor)) {
              el.focus();
            }

            writeModelSelection(forceChange);
          } catch {
            // Ignore, dom and state might be out of sync
          }
        };

        try {
          // Compat: Android IMEs re-apply their own selection after we set it;
          // re-exporting on animation-frame avoids visible flicker, and the
          // follow-up timeout forces GBoard's spellchecker to refresh.
          ensureDomSelection();

          cancelTimeout = domPhaseScheduler.schedule(
            'selection-repair',
            'android-selection-spellcheck-refresh',
            () => {
              try {
                ensureDomSelection(true);
              } finally {
                if (latestReapplyVersion !== undefined) {
                  endEditableSelectionUpdate(state, latestReapplyVersion);
                }
              }
            },
            { timing: 'timeout' }
          );
        } catch {
          if (latestReapplyVersion !== undefined) {
            endEditableSelectionUpdate(state, latestReapplyVersion);
          }
        }
      },
      { timing: 'animation-frame' }
    );

    options?.onCleanup?.(() => {
      cancelAnimationFrame();
      cancelTimeout();
      if (latestReapplyVersion !== undefined) {
        endEditableSelectionUpdate(state, latestReapplyVersion);
      }
      editorElement.removeEventListener('pointerdown', notePress, true);
    });

    return true;
  } catch {
    // Leave browser selection unchanged if the DOM bridge is between commits.
    return false;
  }
};
