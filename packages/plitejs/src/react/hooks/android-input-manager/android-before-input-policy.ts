import {
  ElementApi,
  PathApi,
  PointApi,
  type Range,
  RangeApi,
  TextApi,
} from '../../..';
import { readAuthoredView } from '../../../core/authored-runtime';
import { getSelection, isDOMElement, isDOMText } from '../../../dom';
import {
  IS_NODE_MAP_DIRTY,
  readEditableDOMSelectionEndpoints,
} from '../../../dom/internal';
import { readHiddenEndTarget } from '../../editable/dom-coverage-selection';
import { getInputEventTargetRanges } from '../../editable/dom-input-event';
import {
  type EditableInputController,
  getModelOwnedTextInputGuard,
  getModelSelectionPreference,
  getSelectionChangeOrigin,
  isModelSelectionPreferred,
} from '../../editable/input-state';
import { readRuntimeSelectionRange } from '../../editable/runtime-selection-state';
import {
  ReactEditor,
  type ReactRuntimeEditor,
} from '../../plugin/react-editor';

export type AndroidBeforeInputTarget = Readonly<{
  fromModel: boolean;
  spansBlocks: boolean;
  spansLeaves: boolean;
  target: Range;
}>;

export type AndroidBeforeInputPlan = Readonly<{
  action: 'cancel-model' | 'delegate' | 'snapshot-native';
  fromComposition: boolean;
  fromModel: boolean;
  isProposing: boolean;
  needsPendingFlush: boolean;
  resolvedTarget: Range | null;
  spansBlocks: boolean;
  spansLeaves: boolean;
  target: Range | null;
}>;

export type TextHostDOMSyncState = 'synced' | 'unmounted' | 'unsynced';

export const resolveTextHostDOMSyncState = (
  editor: ReactRuntimeEditor,
  range: Range | null
): TextHostDOMSyncState => {
  if (!range) return 'unmounted';
  if (IS_NODE_MAP_DIRTY.get(editor)) {
    return 'unsynced';
  }

  const [start] = RangeApi.edges(range);
  const domPoint = ReactEditor.resolveRawDOMPoint(editor, start);

  if (!domPoint) {
    return ReactEditor.editable(editor) ? 'unsynced' : 'unmounted';
  }

  const [domNode] = domPoint;
  const element = isDOMText(domNode)
    ? domNode.parentElement
    : isDOMElement(domNode)
      ? domNode
      : null;
  const textHost = element?.closest('[data-editor-node="text"]');

  return textHost?.getAttribute('data-editor-dom-sync') === 'true'
    ? 'synced'
    : 'unsynced';
};

export const canStoreDOMTextDiffAtRange = (
  editor: ReactRuntimeEditor,
  range: Range
) => resolveTextHostDOMSyncState(editor, range) === 'synced';

export const resolveNativeAndroidRange = (
  editor: ReactRuntimeEditor,
  root: Document | ShadowRoot | null,
  targetRange?: StaticRange | null
): Range | null => {
  if (targetRange) {
    const resolved = ReactEditor.resolveRange(editor, targetRange, {
      exactMatch: false,
    });

    if (resolved) return resolved;
  }

  const domSelection = root
    ? getSelection(root)
    : (ReactEditor.resolveWindow(editor)?.getSelection() ?? null);

  if (!domSelection) return null;

  if (root) {
    const { anchorNode } = readEditableDOMSelectionEndpoints(
      root,
      domSelection
    );

    if (!anchorNode && domSelection.rangeCount === 0) {
      return null;
    }
  } else if (!domSelection.anchorNode && domSelection.rangeCount === 0) {
    return null;
  }

  return ReactEditor.resolveRange(editor, domSelection, { exactMatch: false });
};

const isCrossBlockRange = (editor: ReactRuntimeEditor, range: Range) => {
  if (PathApi.equals(range.anchor.path, range.focus.path)) return false;

  return (
    editor.read((state) => state.nodes.blocks({ at: range, mode: 'lowest' }))
      .length > 1
  );
};

const shouldPreferNativeAndroidReplacementRange = (
  inputType: string,
  nativeRange: Range | null,
  modelRange: Range
) => {
  if (!nativeRange || !RangeApi.isExpanded(nativeRange)) return false;
  if (!RangeApi.isCollapsed(modelRange)) return false;

  if (inputType === 'insertReplacementText') return true;
  if (!inputType.startsWith('delete') || inputType === 'deleteByDrag') {
    return false;
  }

  const [nativeStart, nativeEnd] = RangeApi.edges(nativeRange);
  const caret = modelRange.anchor;
  const sameLeafContainingCaret =
    PathApi.equals(nativeStart.path, caret.path) &&
    PathApi.equals(nativeEnd.path, caret.path) &&
    nativeStart.offset <= caret.offset &&
    caret.offset <= nativeEnd.offset;

  if (inputType.endsWith('Backward')) {
    return PointApi.equals(nativeEnd, caret) || sameLeafContainingCaret;
  }

  if (inputType.endsWith('Forward')) {
    return PointApi.equals(nativeStart, caret) && sameLeafContainingCaret;
  }

  return sameLeafContainingCaret;
};

/**
 * Reports whether an Android `delete*` `beforeinput` at `range` will empty or
 * cross out of a marked or sibling text leaf, where Chrome natively detaches
 * the React-owned leaf element and leaves React's next commit throwing
 * `NotFoundError` on `removeChild`.
 */
const isAndroidLeafEmptyingDelete = (
  editor: ReactRuntimeEditor,
  inputType: string,
  range: Range
) => {
  if (!inputType.startsWith('delete') || inputType === 'deleteByDrag') {
    return false;
  }
  if (!PathApi.equals(range.anchor.path, range.focus.path)) {
    return true;
  }

  const leafPath = range.anchor.path;
  const leaf = editor.read((state) => state.nodes.get(leafPath))?.[0];

  if (!leaf || !TextApi.isText(leaf)) return false;

  const parent = editor.read((state) =>
    state.nodes.get(PathApi.parent(leafPath))
  )?.[0];
  const hasSiblingOrMark =
    (Boolean(parent) &&
      ElementApi.isElement(parent) &&
      parent.children.length > 1) ||
    Object.keys(leaf).some((key) => key !== 'text');

  if (!hasSiblingOrMark) return false;

  const [start, end] = RangeApi.edges(range);

  if (RangeApi.isExpanded(range)) {
    return start.offset === 0 && end.offset >= leaf.text.length;
  }

  if (inputType === 'deleteContentBackward') {
    return start.offset === 0 || (start.offset === 1 && leaf.text.length <= 1);
  }

  if (inputType === 'deleteContentForward') {
    return (
      start.offset >= leaf.text.length ||
      (start.offset === 0 && leaf.text.length <= 1)
    );
  }

  return (
    inputType === 'deleteWordBackward' ||
    inputType === 'deleteWordForward' ||
    inputType === 'deleteSoftLineBackward' ||
    inputType === 'deleteSoftLineForward' ||
    inputType === 'deleteHardLineBackward' ||
    inputType === 'deleteHardLineForward' ||
    inputType === 'deleteEntireSoftLine'
  );
};

/**
 * Resolves the authoritative target range for a non-composition Android
 * `beforeinput`. Gboard often fires a transient collapsed `selectionchange`
 * right before an expanded cross-block `beforeinput`, leaving the imported
 * runtime selection collapsed while `getTargetRanges()` still carries the
 * real expanded range.
 */
export const resolveAndroidBeforeInputTarget = ({
  editor,
  editorElement,
  event,
  inputController,
  root,
}: {
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement | null;
  event: InputEvent;
  inputController: EditableInputController;
  root: Document | ShadowRoot | null;
}): AndroidBeforeInputTarget | null => {
  const modelRange = readRuntimeSelectionRange(editor);

  if (
    modelRange &&
    editorElement &&
    RangeApi.isExpanded(modelRange) &&
    readHiddenEndTarget(editor, modelRange, editorElement, inputController) ===
      'model'
  ) {
    const spansLeaves = !PathApi.equals(
      modelRange.anchor.path,
      modelRange.focus.path
    );

    return {
      fromModel: true,
      spansBlocks: spansLeaves && isCrossBlockRange(editor, modelRange),
      spansLeaves,
      target: modelRange,
    };
  }

  const rawTargetRange = getInputEventTargetRanges(event)[0] ?? null;
  const nativeRange = resolveNativeAndroidRange(editor, root, rawTargetRange);

  if (isModelSelectionPreferred(inputController.state) && modelRange) {
    const preference = getModelSelectionPreference(inputController.state);

    if (
      nativeRange &&
      shouldPreferNativeAndroidReplacementRange(
        event.inputType,
        nativeRange,
        modelRange
      )
    ) {
      const nativeSpansLeaves = !PathApi.equals(
        nativeRange.anchor.path,
        nativeRange.focus.path
      );

      return {
        fromModel: false,
        spansBlocks:
          nativeSpansLeaves && isCrossBlockRange(editor, nativeRange),
        spansLeaves: nativeSpansLeaves,
        target: nativeRange,
      };
    }

    const origin = getSelectionChangeOrigin(inputController.state);

    if (
      event.inputType === 'insertText' &&
      rawTargetRange &&
      nativeRange &&
      RangeApi.isCollapsed(nativeRange) &&
      RangeApi.isCollapsed(modelRange) &&
      getModelOwnedTextInputGuard(inputController.state) === 0 &&
      preference?.reason === 'model-command' &&
      origin !== 'repair-induced' &&
      origin !== 'programmatic-export' &&
      origin !== 'browser-handle'
    ) {
      return null;
    }

    const spansLeaves = !PathApi.equals(
      modelRange.anchor.path,
      modelRange.focus.path
    );

    if (!nativeRange || !RangeApi.equals(nativeRange, modelRange)) {
      return {
        fromModel: true,
        spansBlocks: spansLeaves && isCrossBlockRange(editor, modelRange),
        spansLeaves,
        target: modelRange,
      };
    }

    if (spansLeaves) {
      return {
        fromModel: false,
        spansBlocks: isCrossBlockRange(editor, modelRange),
        spansLeaves: true,
        target: modelRange,
      };
    }

    return null;
  }

  if (!nativeRange) return null;

  const spansLeaves = !PathApi.equals(
    nativeRange.anchor.path,
    nativeRange.focus.path
  );

  if (
    spansLeaves ||
    (RangeApi.isExpanded(nativeRange) &&
      (!modelRange || RangeApi.isCollapsed(modelRange)))
  ) {
    return {
      fromModel: false,
      spansBlocks: spansLeaves && isCrossBlockRange(editor, nativeRange),
      spansLeaves,
      target: nativeRange,
    };
  }

  return null;
};

/**
 * Decides whether a non-composition Android `beforeinput` runs through the
 * model (canceling Chrome's DOM mutation), snapshots React-owned blocks before
 * an uncancelable native mutation, or delegates to stored diffs/actions.
 */
export const classifyAndroidBeforeInputEdit = ({
  compositionTarget,
  editor,
  editorElement,
  event,
  hasPendingChanges,
  inputController,
  isComposing,
  root,
}: {
  compositionTarget: Range | null;
  editor: ReactRuntimeEditor;
  editorElement: HTMLElement | null;
  event: InputEvent;
  hasPendingChanges: boolean;
  inputController: EditableInputController;
  isComposing: boolean;
  root: Document | ShadowRoot | null;
}): AndroidBeforeInputPlan => {
  const type = event.inputType;
  const isDeleteEdit = type.startsWith('delete') && type !== 'deleteByDrag';
  const isBreakEdit = type === 'insertParagraph' || type === 'insertLineBreak';
  const isProposing = readAuthoredView(editor)?.intent === 'propose';
  const fromComposition = compositionTarget !== null;
  const androidTarget = fromComposition
    ? null
    : resolveAndroidBeforeInputTarget({
        editor,
        editorElement,
        event,
        inputController,
        root,
      });
  const fromModel = Boolean(androidTarget?.fromModel);
  const resolvedTarget = compositionTarget ?? androidTarget?.target ?? null;
  const effectiveTarget = resolvedTarget ?? readRuntimeSelectionRange(editor);
  const spansLeaves =
    androidTarget?.spansLeaves ??
    Boolean(
      effectiveTarget &&
      !PathApi.equals(effectiveTarget.anchor.path, effectiveTarget.focus.path)
    );
  const spansBlocks = Boolean(
    androidTarget?.spansBlocks ??
    (effectiveTarget &&
      spansLeaves &&
      isCrossBlockRange(editor, effectiveTarget))
  );
  const syncState = resolveTextHostDOMSyncState(editor, effectiveTarget);
  const emptiesStructuredLeaf =
    isDeleteEdit &&
    Boolean(
      effectiveTarget &&
      isAndroidLeafEmptyingDelete(editor, type, effectiveTarget)
    );
  const needsPendingFlushOnStructuralEdit =
    !isComposing &&
    hasPendingChanges &&
    (isDeleteEdit || type === 'insertReplacementText' || isBreakEdit);
  const isExpandedReplaceOrDelete =
    Boolean(effectiveTarget && RangeApi.isExpanded(effectiveTarget)) &&
    (isDeleteEdit || type === 'insertReplacementText');
  const isModelOwnedStructuralEdit =
    (isProposing || fromModel) &&
    (isDeleteEdit || isBreakEdit || type === 'insertReplacementText');
  const isUnsyncedDelete = isDeleteEdit && syncState === 'unsynced';
  const isCancelableStructuralEdit =
    event.cancelable &&
    Boolean(effectiveTarget) &&
    ((spansLeaves && (isDeleteEdit || isBreakEdit)) ||
      emptiesStructuredLeaf ||
      isExpandedReplaceOrDelete ||
      needsPendingFlushOnStructuralEdit ||
      isModelOwnedStructuralEdit ||
      isUnsyncedDelete);

  if (isCancelableStructuralEdit && effectiveTarget) {
    return {
      action: 'cancel-model',
      fromComposition,
      fromModel,
      isProposing,
      needsPendingFlush: hasPendingChanges,
      resolvedTarget,
      spansBlocks,
      spansLeaves,
      target: effectiveTarget,
    };
  }

  if (
    !event.cancelable &&
    effectiveTarget &&
    (spansBlocks || spansLeaves || emptiesStructuredLeaf)
  ) {
    return {
      action: 'snapshot-native',
      fromComposition,
      fromModel,
      isProposing,
      needsPendingFlush: false,
      resolvedTarget,
      spansBlocks,
      spansLeaves,
      target: effectiveTarget,
    };
  }

  return {
    action: 'delegate',
    fromComposition,
    fromModel,
    isProposing,
    needsPendingFlush: false,
    resolvedTarget,
    spansBlocks,
    spansLeaves,
    target: effectiveTarget,
  };
};
