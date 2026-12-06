import {
  type Anchor,
  type EditorCommit,
  ElementApi,
  type NamedRootKey,
  NodeApi,
  type NodeKey,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../..';
import {
  getEditorCommitSnapshot,
  getEditorCommitValue,
} from '../../core/commit';
import { mapSelectionThroughChange } from '../../core/selection-protocol';
import { containsShadowAware, getSelection, isDOMElement } from '../../dom';
import {
  isElementFocused,
  isSelectionProbeActive,
  observeRootBoundaryEvent,
  readEditableDOMSelectionEndpoints,
  scrollDOMRangeFocusIntoViewIfNeeded,
} from '../../dom/internal';
import type { OpenedInput } from '../../dom/utils/weak-maps';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { getParkedRange, readHiddenEndTarget } from './dom-coverage-selection';
import { getInputEventTargetRanges } from './dom-input-event';
import { getMountedEditableDOMRuntimes } from './editable-dom-runtime';
import {
  type AndroidCompositionBase,
  type AndroidCompositionControllerState,
  type AndroidCompositionDOMPlacement,
  type AndroidCompositionKeyedPoint,
  type AndroidCompositionLine,
  type AndroidCompositionRun,
  type AndroidCompositionSegment,
  type AndroidCrossBlockDOMSnapshot,
  beginEditableCompositionSession,
  cancelCompositionReceipt,
  type EditableInputController,
  isModelSelectionPreferred,
  openCompositionReceipt,
  replayAsAndroidCommand,
} from './input-state';
import { inputTargetLive, openInputTarget } from './input-target';
import { applyModelOwnedTextInput } from './mutation-controller';
import {
  getEditorCurrentMarks,
  getNodeKey,
  getPathByNodeKey,
} from './runtime-editor-api';
import { readRuntimeSelectionRange } from './runtime-selection-state';
import { shouldSkipSelectionScroll } from './selection-side-effect-policy';
import { readObscuredEditableDOMSelectionRange } from './visual-viewport-scroll';

const ZERO_WIDTH_SPACE_RE = /﻿/g;

/** How long a run waits after `compositionend` for the keyboard to start again. */
export const ANDROID_COMPOSITION_END_DELAY = 25;

/** The keyboard's draft, read from the line before anything renders over it. */
type AndroidCompositionDraft = Readonly<{
  inputTarget: OpenedInput;
  lineKey: NodeKey;
  lineKeys: readonly NodeKey[];
  textKeys: readonly NodeKey[];
  marks: AndroidCompositionBase['marks'];
  rebuild: boolean;
  replacement: Readonly<{
    target: Anchor<Range>;
    text: string;
  }> | null;
}>;

export type AndroidCompositionEndReason =
  | 'blur'
  | 'compositionend'
  | 'input'
  | 'keydown'
  | 'pointer'
  | 'selection'
  | 'settle'
  | 'teardown'
  | 'visibility';

export type AndroidBeforeInputTarget = Readonly<{
  fromModel: boolean;
  spansBlocks: boolean;
  spansLeaves: boolean;
  target: Range;
}>;

const readAndroidCompositionState = (
  inputController: EditableInputController
): AndroidCompositionControllerState | null =>
  inputController.state.androidComposition ?? null;

const ensureAndroidCompositionState = (
  inputController: EditableInputController
): AndroidCompositionControllerState => {
  if (!inputController.state.androidComposition) {
    inputController.state.androidComposition = {
      cancelCaretScroll: null,
      crossBlockSnapshot: null,
      lineRebuild: null,
      run: null,
    };
  }

  return inputController.state.androidComposition;
};

const pruneAndroidCompositionState = (
  inputController: EditableInputController
) => {
  const slot = inputController.state.androidComposition;

  if (
    slot &&
    !slot.run &&
    !slot.crossBlockSnapshot &&
    !slot.lineRebuild &&
    !slot.cancelCaretScroll
  ) {
    inputController.state.androidComposition = null;
  }
};

const cancelAndroidCompositionCaretScroll = (
  inputController: EditableInputController
) => {
  const slot = readAndroidCompositionState(inputController);

  if (!slot?.cancelCaretScroll) return;

  const cancel = slot.cancelCaretScroll;

  slot.cancelCaretScroll = null;
  cancel();
  pruneAndroidCompositionState(inputController);
};

// What an edit to the composing line changes; a path change only moves it.
const LINE_CHANGE_KINDS = ['node', 'presence', 'text'] as const;

const COMPOSITION_INPUT_TYPES = new Set([
  'deleteCompositionText',
  'insertCompositionText',
  'insertFromComposition',
]);

export const isAndroidCompositionInputType = (inputType: string) =>
  COMPOSITION_INPUT_TYPES.has(inputType);

/** Lets a run give its line back to React when Chrome changed its nodes. */
export const setAndroidCompositionLineRebuild = (
  inputController: EditableInputController,
  rebuildLine: ((lineKey: NodeKey) => void) | null,
  runOwnedDOMMutation: (callback: () => void) => void = (callback) => callback()
) => {
  const currentSlot = readAndroidCompositionState(inputController);

  for (const complete of currentSlot?.lineRebuild?.pending ?? []) {
    complete();
  }
  if (rebuildLine) {
    ensureAndroidCompositionState(inputController).lineRebuild = {
      pending: new Set(),
      rebuildLine,
      runOwnedDOMMutation,
    };
  } else if (currentSlot) {
    currentSlot.lineRebuild = null;
    pruneAndroidCompositionState(inputController);
  }
};

const readLineTextNodes = (line: Element) => {
  const nodes: Text[] = [];
  const walker = line.ownerDocument.createTreeWalker(
    line,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) =>
        node.parentElement?.closest(
          '[contenteditable="false"], [data-editor-placeholder]'
        )
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    }
  );

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
  }

  return nodes;
};

// Chrome edits, splits and replaces text nodes while it composes, so the
// line's text is read from every text node in DOM order, not from the nodes
// React rendered.
const readLineTextParts = (line: Element) => {
  const parts = readLineTextNodes(line).map((node) => ({
    node,
    text: node.data.replace(ZERO_WIDTH_SPACE_RE, ''),
  }));

  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];

    if (part.text === '') continue;
    if (
      part.text.endsWith('\n') &&
      part.node.parentElement?.closest(
        '[data-editor-string][data-editor-length]'
      )
    ) {
      part.text = part.text.slice(0, -1);
    }
    break;
  }

  return parts;
};

const readLineText = (line: Element) =>
  readLineTextParts(line)
    .map(({ text }) => text)
    .join('');

const readLineOffset = (line: Element, node: Node, offset: number) => {
  let total = 0;

  for (const part of readLineTextParts(line)) {
    if (part.node === node) {
      return (
        total +
        Math.min(
          part.node.data.slice(0, offset).replace(ZERO_WIDTH_SPACE_RE, '')
            .length,
          part.text.length
        )
      );
    }
    total += part.text.length;
  }

  return line.contains(node) ? total : null;
};

const readLineSegments = (editor: ReactRuntimeEditor, lineKey: NodeKey) => {
  const linePath = getPathByNodeKey(editor, lineKey);
  const lineNode =
    linePath && editor.read((state) => state.nodes.get(linePath))?.[0];

  if (!linePath || !lineNode || !ElementApi.isElement(lineNode)) return null;

  const segments: AndroidCompositionSegment[] = [];
  let text = '';

  for (const [node, path] of NodeApi.texts(lineNode)) {
    const key = getNodeKey(editor, [...linePath, ...path]);

    if (!key) return null;
    segments.push({
      end: text.length + node.text.length,
      key,
      start: text.length,
    });
    text += node.text;
  }

  return { segments, text };
};

const captureLinePlacements = (
  editor: ReactRuntimeEditor,
  range: Range,
  options?: { includeTextHosts?: boolean }
): AndroidCompositionLine[] | null => {
  const entries = editor.read((state) =>
    state.nodes.blocks({ at: range, mode: 'lowest' })
  );
  const lines: AndroidCompositionLine[] = [];
  const root = ReactEditor.editable(editor);

  if (!root) return null;

  for (const [, path] of entries) {
    const key = getNodeKey(editor, path);
    const element = key && ReactEditor.resolveDOMNode(editor, key);

    if (!key || !isDOMElement(element) || !root.contains(element)) {
      return null;
    }

    const placements: AndroidCompositionDOMPlacement[] = [];

    if (options?.includeTextHosts) {
      for (const textHost of element.querySelectorAll(
        '[data-editor-node="text"]'
      )) {
        for (
          let hostAncestor: Element | null = textHost;
          hostAncestor && hostAncestor !== element;
          hostAncestor = hostAncestor.parentElement
        ) {
          if (!hostAncestor.parentNode) continue;
          placements.push({
            element: hostAncestor,
            next: hostAncestor.nextSibling,
            parent: hostAncestor.parentNode,
          });
        }
      }
    }

    for (
      let ancestor: Element | null = element;
      ancestor && ancestor !== root;
      ancestor = ancestor.parentElement
    ) {
      if (!ancestor.parentNode) return null;
      placements.push({
        element: ancestor,
        parent: ancestor.parentNode,
        next: ancestor.nextSibling,
      });
    }

    lines.push({
      element,
      key,
      placements,
    });
  }

  return lines;
};

const reattachDetachedLineElements = (
  lines: readonly AndroidCompositionLine[],
  shouldRestoreLine?: (key: NodeKey) => boolean
) => {
  for (const { key, placements } of [...lines].reverse()) {
    if (shouldRestoreLine && !shouldRestoreLine(key)) continue;

    for (const { element, next, parent } of [...placements].reverse()) {
      if (!element.isConnected && parent.isConnected) {
        if (next?.parentNode === parent) next.before(element);
        else parent.append(element);
      }
    }
  }
};

const resolveNativeAndroidRange = (
  editor: ReactRuntimeEditor,
  root: Document | ShadowRoot,
  targetRange?: StaticRange | null
): Range | null => {
  if (targetRange) {
    const resolved = ReactEditor.resolveRange(editor, targetRange, {
      exactMatch: false,
    });

    if (resolved) return resolved;
  }

  const domSelection = getSelection(root);
  const { anchorNode } = readEditableDOMSelectionEndpoints(root, domSelection);

  if (!domSelection || (!anchorNode && domSelection.rangeCount === 0)) {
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
  editorElement: HTMLElement;
  event: InputEvent;
  inputController: EditableInputController;
  root: Document | ShadowRoot;
}): AndroidBeforeInputTarget | null => {
  const modelRange = readRuntimeSelectionRange(editor);

  if (
    modelRange &&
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

export type AndroidBeforeInputPlan = Readonly<{
  action: 'cancel-model' | 'delegate' | 'snapshot-native';
  delegateTarget: Range | null;
  needsPendingFlush: boolean;
  spansBlocks: boolean;
  spansLeaves: boolean;
  target: Range | null;
}>;

/**
 * Decides whether a non-composition Android `beforeinput` runs through the
 * model (canceling Chrome's DOM mutation), snapshots React-owned blocks before
 * an uncancelable native mutation, or delegates directly to AndroidInputManager.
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
  editorElement: HTMLElement;
  event: InputEvent;
  hasPendingChanges: boolean;
  inputController: EditableInputController;
  isComposing: boolean;
  root: Document | ShadowRoot;
}): AndroidBeforeInputPlan => {
  const type = event.inputType;
  const isDeleteEdit = type.startsWith('delete') && type !== 'deleteByDrag';
  const androidTarget = compositionTarget
    ? null
    : resolveAndroidBeforeInputTarget({
        editor,
        editorElement,
        event,
        inputController,
        root,
      });
  const delegateTarget = compositionTarget ?? androidTarget?.target ?? null;
  const effectiveTarget = delegateTarget ?? readRuntimeSelectionRange(editor);
  const spansLeaves =
    androidTarget?.spansLeaves ??
    Boolean(
      effectiveTarget &&
      !PathApi.equals(effectiveTarget.anchor.path, effectiveTarget.focus.path)
    );
  const spansBlocks = Boolean(androidTarget?.spansBlocks);
  const emptiesStructuredLeaf =
    isDeleteEdit &&
    Boolean(
      effectiveTarget &&
      isAndroidLeafEmptyingDelete(editor, type, effectiveTarget)
    );
  const needsPendingFlushOnStructuralEdit =
    !isComposing &&
    hasPendingChanges &&
    (isDeleteEdit ||
      type === 'insertReplacementText' ||
      type === 'insertParagraph' ||
      type === 'insertLineBreak');
  const isExpandedReplaceOrDelete =
    Boolean(effectiveTarget && RangeApi.isExpanded(effectiveTarget)) &&
    (isDeleteEdit || type === 'insertReplacementText');
  const isCancelableStructuralEdit =
    event.cancelable &&
    Boolean(effectiveTarget) &&
    ((spansLeaves &&
      (isDeleteEdit ||
        type === 'insertParagraph' ||
        type === 'insertLineBreak')) ||
      emptiesStructuredLeaf ||
      isExpandedReplaceOrDelete ||
      needsPendingFlushOnStructuralEdit);

  if (isCancelableStructuralEdit && effectiveTarget) {
    return {
      action: 'cancel-model',
      delegateTarget,
      needsPendingFlush: hasPendingChanges,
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
      delegateTarget,
      needsPendingFlush: false,
      spansBlocks,
      spansLeaves,
      target: effectiveTarget,
    };
  }

  return {
    action: 'delegate',
    delegateTarget,
    needsPendingFlush: false,
    spansBlocks,
    spansLeaves,
    target: effectiveTarget,
  };
};

const clearAndroidCrossBlockDOMSnapshot = (
  inputController: EditableInputController
) => {
  const slot = readAndroidCompositionState(inputController);
  const snapshot = slot?.crossBlockSnapshot ?? null;

  if (!slot || !snapshot) return null;

  slot.crossBlockSnapshot = null;
  snapshot.cancelTimeout?.();
  snapshot.releaseCommit();
  pruneAndroidCompositionState(inputController);

  return snapshot;
};

export const restoreAndroidCrossBlockDOMSnapshot = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController,
  options?: { rebuildSurvivingLines?: boolean }
) => {
  const snapshot = clearAndroidCrossBlockDOMSnapshot(inputController);

  if (!snapshot) return;

  const registration =
    readAndroidCompositionState(inputController)?.lineRebuild ?? null;
  const restore = () => {
    reattachDetachedLineElements(snapshot.lines);
  };

  if (registration) {
    registration.runOwnedDOMMutation(restore);
  } else {
    restore();
  }

  if (options?.rebuildSurvivingLines && registration) {
    for (const { key } of snapshot.lines) {
      if (getPathByNodeKey(editor, key)) {
        registration.rebuildLine(key);
      }
    }
  }
};

/**
 * Snapshots block placements before an uncancelable cross-block Android
 * `beforeinput` so detached block elements are put back before React reconciles
 * and calls `removeChild`, and surviving blocks rebuild cleanly.
 */
export const captureAndroidCrossBlockDOMSnapshot = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController,
  range: Range,
  options?: { allowSingleBlock?: boolean }
) => {
  restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
    rebuildSurvivingLines: true,
  });

  const lines = captureLinePlacements(editor, range, {
    includeTextHosts: options?.allowSingleBlock,
  });

  if (!lines || (!options?.allowSingleBlock && lines.length <= 1)) return;
  if (lines.length === 0) return;

  const snapshot: AndroidCrossBlockDOMSnapshot = {
    cancelTimeout: null,
    lines,
    releaseCommit: () => {},
  };
  const slot = ensureAndroidCompositionState(inputController);

  slot.crossBlockSnapshot = snapshot;

  snapshot.releaseCommit = editor.subscribeCommit(() => {
    if (
      readAndroidCompositionState(inputController)?.crossBlockSnapshot !==
      snapshot
    ) {
      return;
    }

    restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
      rebuildSurvivingLines: true,
    });
  });

  if (inputController.scheduleTask) {
    snapshot.cancelTimeout = inputController.scheduleTask(
      'dom-write',
      'android-cross-block-snapshot-cleanup',
      () => {
        if (
          readAndroidCompositionState(inputController)?.crossBlockSnapshot !==
          snapshot
        ) {
          return;
        }

        restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
          rebuildSurvivingLines: true,
        });
      },
      {
        delay: 250,
        key: 'android-cross-block-snapshot-cleanup',
        timing: 'timeout',
      }
    );
  }
};

const scheduleAndroidCompositionCaretScroll = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController
) => {
  cancelAndroidCompositionCaretScroll(inputController);
  if (!inputController.scheduleTask) return;

  const slot = ensureAndroidCompositionState(inputController);

  slot.cancelCaretScroll = inputController.scheduleTask(
    'selection-repair',
    'android-composition-scroll',
    () => {
      slot.cancelCaretScroll = null;
      if (!readAndroidCompositionState(inputController)?.run) return;
      if (shouldSkipSelectionScroll(editor) || !ReactEditor.isFocused(editor)) {
        return;
      }

      const runtime = getMountedEditableDOMRuntimes(editor).find(
        (candidate) => candidate.inputController === inputController
      );
      const rootElement = runtime?.rootElement;

      if (
        !runtime ||
        !rootElement?.isConnected ||
        !isElementFocused(rootElement) ||
        isSelectionProbeActive(rootElement)
      ) {
        return;
      }

      const currentRange = readObscuredEditableDOMSelectionRange(
        rootElement,
        editor,
        { isBackward: false }
      );

      if (currentRange && !runtime.scrollSelectionIntoView(currentRange)) {
        scrollDOMRangeFocusIntoViewIfNeeded(currentRange, false);
      }
    },
    { key: 'android-composition-scroll', timing: 'animation-frame' }
  );
};

const captureBase = (
  editor: ReactRuntimeEditor,
  shown: Range,
  selection: Range
): AndroidCompositionBase | null => {
  const lines = captureLinePlacements(editor, shown);
  if (!lines) return null;

  const segments: AndroidCompositionSegment[] = [];
  const nodes = new Set<Text>();
  let text = '';

  for (const { element, key } of lines) {
    const read = readLineSegments(editor, key);

    if (!read) return null;
    for (const segment of read.segments) {
      segments.push({
        ...segment,
        start: segment.start + text.length,
        end: segment.end + text.length,
      });
    }
    text += read.text;
    for (const node of readLineTextNodes(element)) nodes.add(node);
  }

  const lineKey = lines[0]?.key;
  if (!lineKey) return null;
  const [start, end] = RangeApi.edges(shown);
  const readPoint = (point: Point) => {
    const key = getNodeKey(editor, point.path);
    const segment = segments.find((candidate) => candidate.key === key);

    return segment
      ? {
          offset: segment.start + point.offset,
          point: { key: segment.key, offset: point.offset },
        }
      : null;
  };
  const from = readPoint(start);
  const to = readPoint(end);
  const [targetStart, targetEnd] = RangeApi.edges(selection);
  const startKey = getNodeKey(editor, targetStart.path);
  const endKey = getNodeKey(editor, targetEnd.path);

  if (from === null || to === null || !startKey || !endKey) return null;

  return {
    backward: RangeApi.isBackward(selection),
    seesPartOfRange: !RangeApi.equals(shown, selection),
    end: { key: endKey, offset: targetEnd.offset },
    from: from.offset,
    lineKey,
    lines,
    target: editor.anchor(selection, {
      association: 'inward',
      deletion: 'nearest',
    }),
    marks: getEditorCurrentMarks(editor),
    nodes,
    segments,
    start: { key: startKey, offset: targetStart.offset },
    text,
    to: to.offset,
  };
};

const toKeyedPoint = (
  segments: readonly AndroidCompositionSegment[],
  offset: number
): AndroidCompositionKeyedPoint | null => {
  const segment =
    segments.find(
      (candidate) => candidate.start <= offset && offset <= candidate.end
    ) ?? segments.at(-1);

  return segment
    ? {
        key: segment.key,
        offset: Math.min(offset, segment.end) - segment.start,
      }
    : null;
};

// An edit to the line can land between the read and the write, so the offset
// is clamped to the text as it is now.
const toModelPoint = (
  editor: ReactRuntimeEditor,
  point: AndroidCompositionKeyedPoint | null
): Point | null => {
  const path = point && getPathByNodeKey(editor, point.key);
  const node = path && editor.read((state) => state.nodes.get(path))?.[0];

  return path && TextApi.isText(node)
    ? { offset: Math.min(point.offset, node.text.length), path }
    : null;
};

/**
 * The one replacement that turns `before` into `after`. A repeated letter
 * lands where the caret was, so the shared prefix stops at the caret and the
 * shared suffix stops at the text after it.
 */
const diffAtCaret = (
  before: string,
  after: string,
  from: number,
  to: number,
  replaceUnchanged: boolean
) => {
  if (before === after && !replaceUnchanged) return null;
  let start = 0;
  const prefixLimit = Math.min(from, before.length, after.length);

  while (start < prefixLimit && before[start] === after[start]) start += 1;

  let suffix = 0;
  const suffixLimit = Math.min(
    before.length - Math.max(start, to),
    after.length - start
  );

  while (
    suffix < suffixLimit &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const end = before.length - suffix;
  const text = after.slice(start, after.length - suffix);

  return start === end && text === '' ? null : { end, start, text };
};

// The user left the draft: the caret moved off the line, focus or the page
// went away, or a press landed outside the editor. Selection listens in the
// capture phase so the run ends before the selection import reads the caret.
const listenForLeave = (
  editor: ReactRuntimeEditor,
  lines: AndroidCompositionBase['lines'],
  end: (reason: AndroidCompositionEndReason) => void
) => {
  const root = ReactEditor.editable(editor);

  if (!root) return () => {};
  const document = root.ownerDocument;
  const onSelectionChange = () => {
    const selection = getSelection(root.getRootNode() as Document | ShadowRoot);
    const { anchorNode, focusNode } = readEditableDOMSelectionEndpoints(
      root,
      selection
    );

    if (
      anchorNode &&
      focusNode &&
      lines.some(({ element }) => containsShadowAware(element, anchorNode)) &&
      lines.some(({ element }) => containsShadowAware(element, focusNode))
    ) {
      return;
    }

    // The word's commit puts the caret after it, so the caret the user moved
    // to is read first and put back.
    const moved =
      selection && (anchorNode || selection.rangeCount > 0)
        ? ReactEditor.resolveRange(editor, selection, { exactMatch: false })
        : null;
    const target = moved ? editor.anchor(moved, { deletion: 'nearest' }) : null;

    try {
      end('selection');
      const range = target?.resolve();

      if (range) editor.update((tx) => tx.selection.set(range));
    } finally {
      target?.release();
    }
  };
  const onFocusOut = () => end('blur');
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') end('visibility');
  };
  const detachOutsidePointerDown = observeRootBoundaryEvent(
    root,
    'pointerdown',
    () => {
      end('pointer');
    },
    { capture: true, filter: 'outside', scope: 'document' }
  );

  document.addEventListener('selectionchange', onSelectionChange, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  root.addEventListener('focusout', onFocusOut);

  return () => {
    detachOutsidePointerDown();
    document.removeEventListener('selectionchange', onSelectionChange, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    root.removeEventListener('focusout', onFocusOut);
  };
};

export const hasAndroidComposition = (
  inputController: EditableInputController
) => Boolean(readAndroidCompositionState(inputController)?.run);

/**
 * Opens an Android composition run, or continues the open one. The model
 * holds still until the run ends, so nothing redraws the keyboard's draft.
 */
export const openAndroidComposition = ({
  editor,
  inputController,
  setComposing,
  targetRange,
  text,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  setComposing: (composing: boolean) => void;
  targetRange?: StaticRange | null;
  text?: string | null;
}) => {
  const open = readAndroidCompositionState(inputController)?.run ?? null;

  if (open) {
    if (text !== undefined) open.text = text;
    open.cancelEnd?.();
    open.cancelEnd = null;
    scheduleAndroidCompositionCaretScroll(editor, inputController);
    return;
  }

  const runtime = getMountedEditableDOMRuntimes(editor).find(
    (candidate) => candidate.inputController === inputController
  );
  let selection = readRuntimeSelectionRange(editor);

  const rootElement = runtime?.rootElement;
  const root = rootElement?.getRootNode() as Document | ShadowRoot | undefined;
  const nativeSelection = root
    ? resolveNativeAndroidRange(editor, root, targetRange)
    : null;

  if (!isModelSelectionPreferred(inputController.state)) {
    if (
      nativeSelection &&
      (!PathApi.equals(
        nativeSelection.anchor.path,
        nativeSelection.focus.path
      ) ||
        (RangeApi.isExpanded(nativeSelection) &&
          (!selection || RangeApi.isCollapsed(selection))))
    ) {
      selection = nativeSelection;
    }
  } else if (
    targetRange &&
    !targetRange.collapsed &&
    selection &&
    RangeApi.isCollapsed(selection) &&
    nativeSelection &&
    RangeApi.isExpanded(nativeSelection) &&
    PathApi.equals(nativeSelection.anchor.path, selection.anchor.path) &&
    PathApi.equals(nativeSelection.focus.path, selection.anchor.path) &&
    RangeApi.includes(nativeSelection, selection.anchor)
  ) {
    selection = nativeSelection;
  }

  const coverage = runtime?.domCoverage;
  const shown =
    selection && coverage && RangeApi.isExpanded(selection)
      ? getParkedRange(coverage, selection)
      : selection;
  const base = shown && selection && captureBase(editor, shown, selection);

  if (!base) return;

  const end = (reason: AndroidCompositionEndReason) =>
    finishAndroidComposition({ editor, inputController, reason, setComposing });
  const releaseCommits = editor.subscribeCommit((commit) => {
    if (readAndroidCompositionState(inputController)?.run !== run) return;

    const viewRoot = editor.read.view.root();

    if (touchesLine(commit, base, viewRoot)) {
      endOnLineEdit(editor, inputController, run, commit);
    } else if (commit.changed.has('marks', viewRoot)) {
      run.marks = getEditorCurrentMarks(editor);
    }
  });
  const releaseLeave = listenForLeave(editor, base.lines, end);
  const run: AndroidCompositionRun = {
    base,
    cancelEnd: null,
    inputTarget: openInputTarget(editor),
    marks: base.marks,
    text,
    release: () => {
      releaseCommits();
      releaseLeave();
      base.target.release();
    },
    setComposing,
  };

  const lineElements = base.lines.map(({ element }) => element);

  ensureAndroidCompositionState(inputController).run = run;
  runtime?.compositionLease.grantDeferredHosts(lineElements);
  beginEditableCompositionSession(inputController, {
    nativeAnchor: lineElements,
  });
  openCompositionReceipt(editor, inputController);
  inputController.state.activeIntent = 'composition';
  setComposing(true);
  scheduleAndroidCompositionCaretScroll(editor, inputController);
};

/** Ends the run after the keyboard's quiet period, unless it starts again. */
export const scheduleAndroidCompositionEnd = ({
  delay,
  editor,
  inputController,
  scheduleTask,
  setComposing,
  text,
}: {
  delay: number;
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  scheduleTask: EditableInputController['scheduleTask'];
  setComposing: (composing: boolean) => void;
  text: string | undefined;
}) => {
  const run = readAndroidCompositionState(inputController)?.run ?? null;

  if (!run || !scheduleTask) return;

  run.text = text;
  run.cancelEnd?.();
  run.cancelEnd = scheduleTask(
    'model',
    'android-composition-end',
    () => {
      run.cancelEnd = null;
      finishAndroidComposition({
        editor,
        inputController,
        reason: 'compositionend',
        setComposing,
      });
    },
    { delay, key: 'android-composition-end', timing: 'timeout' }
  );
};

const touchesLine = (
  commit: EditorCommit,
  base: AndroidCompositionBase,
  root: NamedRootKey | undefined
) =>
  commit.changed.hasAny('replace') ||
  [
    ...base.lines.map(({ key }) => key),
    ...base.segments.map((segment) => segment.key),
    base.start.key,
    base.end.key,
  ].some((key) =>
    LINE_CHANGE_KINDS.some((kind) => commit.changed.hasNodeKey(key, kind, root))
  );

const closeRun = (
  inputController: EditableInputController,
  run: AndroidCompositionRun
) => {
  const slot = readAndroidCompositionState(inputController);

  if (slot?.run === run) {
    slot.run = null;
  }
  cancelAndroidCompositionCaretScroll(inputController);
  run.cancelEnd?.();
  run.release();
  pruneAndroidCompositionState(inputController);
};

const readDraft = (
  editor: ReactRuntimeEditor,
  run: AndroidCompositionRun,
  commit?: EditorCommit
): AndroidCompositionDraft => {
  const { base } = run;
  const root = editor.read.view.root() ?? 'main';
  const before = commit && getEditorCommitSnapshot(commit, root, 'before');
  const readPoint = (
    point: AndroidCompositionKeyedPoint | null
  ): Point | null => {
    if (!before) return toModelPoint(editor, point);

    const path = point && before.index.pathOf(point.key);

    return point && path ? { offset: point.offset, path } : null;
  };
  const liveLines = base.lines.filter(({ element }) => element.isConnected);
  const removedLine = liveLines.length < base.lines.length;
  const diff =
    diffAtCaret(
      base.text,
      liveLines.map(({ element }) => readLineText(element)).join(''),
      base.from,
      base.to,
      !!run.text || removedLine
    ) ?? (removedLine ? { end: base.to, start: base.from, text: '' } : null);
  const target = commit ? null : base.target.resolve();
  const edges = before
    ? [readPoint(base.start), readPoint(base.end)]
    : target && RangeApi.edges(target);
  // A keyboard that sees only part of the range edits from the part it sees,
  // so an edit that reaches past that part replaces the whole range.
  const replacesRange = !!diff && base.seesPartOfRange;
  const start =
    diff &&
    ((diff.start === base.from || (replacesRange && diff.start < base.from)) &&
    edges
      ? edges[0]
      : readPoint(toKeyedPoint(base.segments, diff.start)));
  const end =
    diff &&
    ((diff.end === base.to || (replacesRange && diff.end > base.to)) && edges
      ? edges[1]
      : readPoint(toKeyedPoint(base.segments, diff.end)));
  const nodes = liveLines.flatMap(({ element }) => readLineTextNodes(element));
  const range =
    start && end
      ? {
          anchor: base.backward ? end : start,
          focus: base.backward ? start : end,
        }
      : null;
  const mapped = commit
    ? mapSelectionThroughChange(
        editor,
        range && SelectionApi.text(range),
        commit.changes,
        getEditorCommitValue(commit, 'before'),
        getEditorCommitValue(commit, 'after'),
        root,
        {
          association: 'inward',
          deletion: 'nearest',
          runtimeIndexes: {
            before: getEditorCommitSnapshot(commit, root, 'before').index,
            after: getEditorCommitSnapshot(commit, root, 'after').index,
          },
        }
      ).selection
    : range;

  return {
    inputTarget: run.inputTarget,
    lineKey: base.lineKey,
    lineKeys: base.lines.map(({ key }) => key),
    textKeys: base.segments.map(({ key }) => key),
    marks: run.marks,
    // Chrome added, split or removed text nodes or text hosts that React
    // still owns, so the line renders again from the model.
    rebuild:
      base.lines.length > 1 ||
      nodes.some((node) => !base.nodes.has(node)) ||
      [...base.nodes].some((node) => !node.isConnected) ||
      base.segments.some((segment) => {
        const host = ReactEditor.resolveDOMNode(editor, segment.key);

        return (
          !host || !liveLines.some(({ element }) => element.contains(host))
        );
      }),
    replacement:
      diff && RangeApi.isRange(mapped)
        ? {
            target: editor.anchor(
              { anchor: mapped.anchor, focus: mapped.focus },
              { association: 'inward', deletion: 'nearest' }
            ),
            text: diff.text,
          }
        : null,
  };
};

const restoreLineElements = (
  editor: ReactRuntimeEditor,
  base: AndroidCompositionBase
) => {
  reattachDetachedLineElements(base.lines, (key) =>
    Boolean(getPathByNodeKey(editor, key))
  );
};

const writeDraft = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController,
  { inputTarget, lineKey, marks, replacement }: AndroidCompositionDraft,
  historyCompositionId?: number
) => {
  const target = replacement?.target.release();

  // A root that unmounts makes its view read-only before editable cleanup.
  if (
    !replacement ||
    !target ||
    !inputTargetLive(editor, inputTarget) ||
    editor.read.view.isReadOnly() ||
    !getPathByNodeKey(editor, lineKey)
  ) {
    cancelCompositionReceipt(inputController);
    return;
  }

  // The DOM caret sits after the draft, so the insert resolves its target
  // from the model selection, as a replayed Android command does.
  replayAsAndroidCommand(inputController, () => {
    applyModelOwnedTextInput({
      data: replacement.text,
      editor,
      historyCompositionId,
      inputController,
      inputType: 'insertFromComposition',
      marks,
      selection: target,
    });
  });
};

// A handler that rewrote or rejected the word leaves the line's DOM showing
// what the keyboard typed, so it renders again from the model.
const rebuildDraftLine = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController,
  draft: AndroidCompositionDraft
) => {
  const lines = draft.lineKeys.map((key) => ({
    key,
    model: readLineSegments(editor, key),
  }));
  const textKeys = lines.flatMap(
    ({ model }) => model?.segments.map(({ key }) => key) ?? []
  );
  const changedTextKeys =
    textKeys.length !== draft.textKeys.length ||
    textKeys.some((key, index) => key !== draft.textKeys[index]);
  for (const { key, model } of lines) {
    if (!model) continue;
    const line = ReactEditor.resolveDOMNode(editor, key);

    if (
      draft.rebuild ||
      changedTextKeys ||
      !line ||
      readLineText(line) !== model.text
    ) {
      readAndroidCompositionState(inputController)?.lineRebuild?.rebuildLine(
        key
      );
    }
  }
};

// An app or remote edit reached the composing line. The draft is read before
// that commit renders, and written once the update that made it, such as a sync
// import, has returned, so the word goes out as an ordinary local commit.
const endOnLineEdit = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController,
  run: AndroidCompositionRun,
  commit: EditorCommit
) => {
  const draft = readDraft(editor, run, commit);
  const historyCompositionId =
    inputController.domInputRuntime.compositionEpoch?.historyCompositionId;

  closeRun(inputController, run);
  readAndroidCompositionState(
    inputController
  )?.lineRebuild?.runOwnedDOMMutation(() =>
    restoreLineElements(editor, run.base)
  );

  run.setComposing(false);
  inputController.domInputRuntime.endComposition();
  getMountedEditableDOMRuntimes(editor)
    .find((candidate) => candidate.inputController === inputController)
    ?.releaseDeferredCompositionLease();
  const registration =
    readAndroidCompositionState(inputController)?.lineRebuild ?? null;
  if (!inputController.scheduleTask || !registration) {
    draft.replacement?.target.release();
    cancelCompositionReceipt(inputController);
    return;
  }
  const complete = () => {
    if (!registration.pending.delete(complete)) return;

    cancel();
    try {
      writeDraft(editor, inputController, draft, historyCompositionId);
    } finally {
      rebuildDraftLine(editor, inputController, draft);
    }
  };
  const cancel = inputController.scheduleTask(
    'model',
    'android-composition-line-edit',
    complete,
    { timing: 'microtask' }
  );
  registration.pending.add(complete);
};

/**
 * Ends the open run: reads the composed text from the line, commits it to the
 * model in one command and gives the line back to React. Idempotent.
 */
export const finishAndroidComposition = ({
  editor,
  inputController,
  reason,
  setComposing,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  reason: AndroidCompositionEndReason;
  setComposing: (composing: boolean) => void;
}) => {
  cancelAndroidCompositionCaretScroll(inputController);

  if (reason === 'teardown' || reason === 'settle') {
    restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
      rebuildSurvivingLines: reason === 'settle',
    });
  }

  for (const complete of readAndroidCompositionState(inputController)
    ?.lineRebuild?.pending ?? []) {
    complete();
  }

  const run = readAndroidCompositionState(inputController)?.run ?? null;

  if (!run) return;

  const draft = readDraft(editor, run);

  closeRun(inputController, run);
  readAndroidCompositionState(
    inputController
  )?.lineRebuild?.runOwnedDOMMutation(() =>
    restoreLineElements(editor, run.base)
  );

  try {
    writeDraft(editor, inputController, draft);
  } finally {
    setComposing(false);
    inputController.domInputRuntime.endComposition();
    getMountedEditableDOMRuntimes(editor)
      .find((candidate) => candidate.inputController === inputController)
      ?.releaseDeferredCompositionLease();
    rebuildDraftLine(editor, inputController, draft);
  }
};

/**
 * A non-composition input ends the open run before anything resolves its
 * target. Its native target is mapped through the line's own text, because
 * the text-flow index still describes the line from before the run.
 */
export const settleAndroidCompositionBeforeInput = ({
  editor,
  event,
  inputController,
  setComposing,
}: {
  editor: ReactRuntimeEditor;
  event: InputEvent;
  inputController: EditableInputController;
  setComposing: (composing: boolean) => void;
}): Range | null => {
  if (isAndroidCompositionInputType(event.inputType)) {
    openAndroidComposition({
      editor,
      inputController,
      setComposing,
      targetRange: getInputEventTargetRanges(event)[0] ?? null,
      text: event.data,
    });
    return null;
  }

  const run = readAndroidCompositionState(inputController)?.run ?? null;

  if (!run) return null;

  const line = ReactEditor.resolveDOMNode(editor, run.base.lineKey);
  const [range] =
    typeof event.getTargetRanges === 'function' ? event.getTargetRanges() : [];
  const offsets =
    isDOMElement(line) && range
      ? [
          readLineOffset(line, range.startContainer, range.startOffset),
          readLineOffset(line, range.endContainer, range.endOffset),
        ]
      : null;

  finishAndroidComposition({
    editor,
    inputController,
    reason: 'input',
    setComposing,
  });

  const read = readLineSegments(editor, run.base.lineKey);

  if (!read || !offsets || offsets[0] === null || offsets[1] === null) {
    return null;
  }

  const anchor = toModelPoint(editor, toKeyedPoint(read.segments, offsets[0]));
  const focus = toModelPoint(editor, toKeyedPoint(read.segments, offsets[1]));

  return anchor && focus ? { anchor, focus } : null;
};
