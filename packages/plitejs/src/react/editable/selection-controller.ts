import {
  PathApi,
  PointApi,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../..';
import { projectSelectionToView } from '../../core/authored-runtime';
import { getChildList } from '../../core/public-state';
import { liftShownTarget } from '../../core/view-carets';
import { getSelection, isDOMElement, isDOMText } from '../../dom';
import { findDOMRootRuntime } from '../../dom/internal';
import { isSelectableDOMSelection } from '../../dom/plugin/dom-editor';
import { getDOMRangeSelectionPoints } from '../../dom/utils/selection-writes';
import type { TargetFreshnessRequest } from '../../interfaces/editor';
import { readComposedSelectionRange } from '../../internal/shadow-dom';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { MAIN_ROOT_KEY } from '../root-key';
import { samePliteRootPoint } from '../view-boundary-graph';
import {
  readHiddenEndTarget,
  readParkedSelection,
} from './dom-coverage-selection';
import { getMountedEditableDOMRuntime } from './editable-dom-runtime';
import type { EditableSelectionPolicy } from './editing-kernel';
import type {
  EditableInputController,
  InputIntent,
  ModelSelectionPreferenceReason,
  SelectionChangeOrigin,
  SelectionSource,
} from './input-state';
import {
  getActiveTextInputRepairEcho,
  getSelectionChangeOrigin,
  isEditableComposingForDOMSelection,
  isModelSelectionPreferred,
  setEditableSelectionOrigin,
} from './input-state';
import { failInvariant, toInternalRoot } from './runtime-editor-api';
import {
  decideSelectionImport,
  type SelectionImportSink,
  type TreeSelection,
} from './selection-claim';

export type EditableSelectionController = {
  inputController: EditableInputController;
};

const MODEL_BACKED_FULL_DOCUMENT_CHILD_THRESHOLD = 1000;
const MODEL_OWNED_TEXT_INPUT_GUARD_MS = 100;

export const isSelectionInEditorView = (
  editor: ReactRuntimeEditor,
  selection: Range | Selection
) => {
  if (!selection) {
    return true;
  }

  const selectionRoot = SelectionApi.root(selection) ?? MAIN_ROOT_KEY;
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

export const isFullDocumentSelection = (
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

export const shouldKeepFullDocumentSelectionModelBacked = ({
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
  editorElement,
  selection,
}: {
  editor: ReactRuntimeEditor;
  editorElement?: HTMLElement | null;
  selection: Range;
}) => {
  if (!isFullDocumentSelection(editor, selection)) {
    return false;
  }

  if (
    (getMountedEditableDOMRuntime(
      editor,
      editorElement ?? undefined
    )?.domCoverage.getBoundariesForRange(selection).length ?? 0) > 0
  ) {
    return true;
  }

  return (
    !!editorElement &&
    shouldKeepFullDocumentSelectionModelBacked({
      editor,
      editorElement,
      selection,
    })
  );
};

export const getTextHostForDOMPoint = (node: globalThis.Node | null) => {
  const element = isDOMText(node)
    ? node.parentElement
    : isDOMElement(node)
      ? node
      : null;

  return element?.closest('[data-editor-node="text"]') ?? null;
};

export const samePliteRootRange = (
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

export const decideEditableSelectionImport = (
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

  if (
    !currentSelection ||
    (!RangeApi.isRange(currentSelection) &&
      !SelectionApi.isMultiRange(currentSelection))
  ) {
    return true;
  }

  if (SelectionApi.isMultiRange(currentSelection)) {
    return !RangeApi.equals(
      currentSelection.ranges[currentSelection.primaryIndex],
      nextSelection
    );
  }

  return !RangeApi.equals(currentSelection, nextSelection);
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

  const selectionAnchorNode =
    root.nodeType === 11
      ? (readComposedSelectionRange(root, domSelection)?.startContainer ??
        domSelection.anchorNode)
      : domSelection.anchorNode;
  const selectionView = getMountedEditableDOMRuntime(
    editor,
    selectionAnchorNode ?? undefined
  );
  const selectionViewElement = selectionView?.rootRef.current;
  // The request and its answer are canonical; the DOM shows the view.
  const viewRoot = toInternalRoot(editor.read.view.root());
  const shownFallback = projectSelectionToView(
    editor,
    request.fallback,
    viewRoot
  );
  const hiddenEnd =
    selectionView && selectionViewElement && RangeApi.isRange(shownFallback)
      ? readHiddenEndTarget(
          editor,
          shownFallback,
          selectionViewElement,
          selectionView.inputController
        )
      : null;

  if (hiddenEnd === 'model') return request.fallback;

  const domTarget = ReactEditor.resolveRange(editor, domSelection, {
    exactMatch: false,
  });
  const lifted =
    domTarget && liftShownTarget(editor, SelectionApi.text(domTarget));
  const fallbackPrimary =
    SelectionApi.isMultiRange(request.fallback) &&
    toInternalRoot(SelectionApi.root(request.fallback)) === viewRoot
      ? request.fallback.ranges[request.fallback.primaryIndex]
      : null;
  const target =
    lifted && RangeApi.isRange(lifted)
      ? fallbackPrimary &&
        samePliteRootPoint(fallbackPrimary.anchor, lifted.anchor, viewRoot) &&
        samePliteRootPoint(fallbackPrimary.focus, lifted.focus, viewRoot)
        ? request.fallback
        : SelectionApi.text(lifted)
      : request.fallback;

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
