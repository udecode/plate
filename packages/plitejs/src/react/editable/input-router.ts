import {
  type FocusEvent,
  type ForwardedRef,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
} from 'react';

import { type Path, type Range, RangeApi } from '../..';
import {
  getDefaultView,
  getSelection,
  isDOMElement,
  isDOMText,
} from '../../dom';
import {
  type DOMPhaseScheduler,
  EDITOR_TO_ELEMENT,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  focusedElementOnPage,
  getPliteTextHostStrings,
  NODE_TO_ELEMENT,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowInsertTarget,
  resolveDOMTextFlowRecordDOMText,
  setEditorDOMEditableElement,
  setEditorDOMRootElement,
  supportsDOMBeforeInput,
} from '../../dom/internal';
import {
  getEventTargetInRoot,
  isInactivePageFocus,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionPoints,
} from '../../dom/plugin/dom-root-runtime';
import {
  closestShadowAware,
  containsShadowAware,
  isDOMHTMLElement,
} from '../../dom/utils/dom';
import { clearDragSession } from '../../dom/utils/drag-session';
import { publishDropIndicator } from '../../dom/utils/drop-indicator';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  getPliteNodeElementByPath,
  getPliteNodePathFromDOMElement,
} from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { profilePliteReactDuration } from '../render-profiler';
import { applyTextInsert, getTextHostSelectionOffset } from './dom-repair-text';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import { dropsNativeEdits } from './editing-kernel';
import {
  clearEditablePendingNativeTextInputRepair,
  type DOMInputRepairTarget,
  type EditableInputController,
  getActiveTextInputRepairEcho,
  getModelOwnedTextInputGuard,
  getModelSelectionPreference,
  getSelectionChangeOrigin,
  getSelectionSource,
  isModelSelectionPreferred,
  type RepairDOMInput,
  setEditablePendingNativeTextInputRepair,
} from './input-state';
import {
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
import { getNativeTextInsertDelta } from './native-text-input-delta';
import {
  failInvariant,
  getNodeKey as editorGetNodeKey,
} from './runtime-editor-api';
import { readRuntimeText } from './runtime-live-state';
import { readRuntimeSelectionRange } from './runtime-selection-state';
import { armModelOwnedTextInputGuard } from './selection-controller';
import { subscribeSharedTargetEvent } from './shared-window-hub.internal';

type CancelableCallback = {
  cancel: () => void;
  flush?: () => void;
};

type DeferredTextInputRepair = {
  data: string;
  inputType: string;
  pathKey: string | null;
  repair: () => boolean;
  source: 'beforeinput' | 'input';
  target: DOMInputRepairTarget | null;
};

const DEFERRED_NATIVE_TEXT_INPUT_REPAIR_IDLE_MS = 1;
const DEFERRED_NATIVE_TEXT_INPUT_REPAIR_MAX_MS = 120;

const now = () => globalThis.performance?.now?.() ?? Date.now();

const assignForwardedRef = <T>(
  ref: ForwardedRef<T> | undefined,
  value: T | null
) => {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
};

const getCoalescedDeferredTextInputRepairTarget = ({
  data,
  pathKey,
  previousRepair,
  target,
}: {
  data: string;
  pathKey: string | null;
  previousRepair: DeferredTextInputRepair | undefined;
  target: DOMInputRepairTarget | null;
}) => {
  if (
    !pathKey ||
    !target ||
    !previousRepair?.target ||
    previousRepair.pathKey !== pathKey
  ) {
    return null;
  }

  if (
    previousRepair.source === 'beforeinput' &&
    previousRepair.target.insert &&
    target.insert &&
    target.insert.offset === previousRepair.target.insert.offset &&
    target.insert.text === previousRepair.target.insert.text
  ) {
    return target;
  }

  if (previousRepair.target.insert) {
    const expectedText = applyTextInsert(previousRepair.target.text, {
      offset: previousRepair.target.selectionOffset,
      text: data,
    });
    const selectionInsidePendingInsert =
      target.selectionOffset >=
        previousRepair.target.selectionOffset - data.length &&
      target.selectionOffset <= previousRepair.target.selectionOffset;

    if (selectionInsidePendingInsert && target.text === expectedText) {
      return {
        ...target,
        insert: {
          offset: previousRepair.target.insert.offset,
          text: previousRepair.target.insert.text + data,
        },
        preferCapturedInsert: true,
        selectionOffset: previousRepair.target.selectionOffset + data.length,
        text: expectedText,
      };
    }
  }

  const selectionAdvance =
    target.selectionOffset - previousRepair.target.selectionOffset;

  if (
    previousRepair.target.insert &&
    selectionAdvance >= data.length &&
    selectionAdvance <= data.length + 1
  ) {
    return {
      ...target,
      insert: {
        offset: previousRepair.target.insert.offset,
        text: previousRepair.target.insert.text + data,
      },
      preferCapturedInsert: true,
    };
  }

  const insertOffset = target.selectionOffset - data.length;

  if (target.insert && previousRepair.target.insert) {
    return target.insert.offset === previousRepair.target.insert.offset &&
      target.insert.text.startsWith(previousRepair.target.insert.text)
      ? target
      : null;
  }

  return insertOffset === previousRepair.target.selectionOffset &&
    target.text ===
      previousRepair.target.text.slice(0, insertOffset) +
        data +
        previousRepair.target.text.slice(insertOffset)
    ? target
    : null;
};

const isDeferredTextInputContinuationSelection = ({
  previousTarget,
  selectionOffset,
}: {
  previousTarget: DOMInputRepairTarget;
  selectionOffset: number;
}) =>
  previousTarget.insert &&
  selectionOffset >= previousTarget.insert.offset &&
  selectionOffset <= previousTarget.selectionOffset;

const shouldReplacePreviousDeferredTextInputRepair = ({
  pathKey,
  previousRepair,
  target,
}: {
  pathKey: string | null;
  previousRepair: DeferredTextInputRepair | undefined;
  target: DOMInputRepairTarget;
}) =>
  !!pathKey &&
  previousRepair?.pathKey === pathKey &&
  !!previousRepair.target?.insert &&
  !!target.insert &&
  target.insert.offset === previousRepair.target.insert.offset &&
  target.insert.text.startsWith(previousRepair.target.insert.text);

const getExpectedDeferredTextInputRepairTarget = ({
  data,
  editor,
  previousRepair,
  rootElement,
  selection,
}: {
  data: string;
  editor: ReactRuntimeEditor;
  previousRepair: DeferredTextInputRepair | undefined;
  rootElement: HTMLElement;
  selection: Range | null;
}) => {
  if (!selection || !RangeApi.isCollapsed(selection)) {
    return null;
  }

  const { path } = selection.anchor;
  const pathKey = path.join(',');
  const previousTarget =
    previousRepair?.pathKey === pathKey ? previousRepair.target : null;

  if (
    previousTarget?.insert &&
    isDeferredTextInputContinuationSelection({
      previousTarget,
      selectionOffset: selection.anchor.offset,
    })
  ) {
    const insert = {
      offset: previousTarget.insert.offset,
      text: previousTarget.insert.text + data,
    };
    const selectionOffset = previousTarget.selectionOffset + data.length;

    return {
      ...previousTarget,
      insert,
      preferCapturedInsert: true,
      selectionOffset,
      text: applyTextInsert(previousTarget.text, {
        offset: previousTarget.selectionOffset,
        text: data,
      }),
    };
  }

  const pathAttribute = path.join(',');
  const textHost =
    getPliteNodeElementByPath(editor, path) ??
    rootElement.querySelector<HTMLElement>(
      `[data-editor-node="text"][data-editor-path="${pathAttribute}"]`
    );
  const editorText = readRuntimeText(editor, path);
  const text =
    textHost?.textContent?.replace(/\uFEFF/g, '') ?? editorText?.text;

  if (!textHost || text == null || !rootElement.contains(textHost)) {
    return null;
  }

  const insert = {
    offset: selection.anchor.offset,
    text: data,
  };

  return {
    insert,
    path: [...path] as Path,
    preferCapturedInsert: true,
    selectionOffset: selection.anchor.offset + data.length,
    text: applyTextInsert(text, insert),
  };
};

const createDOMInputRepair =
  ({
    inputType,
    data,
    repairDOMInput,
    rootElement,
    target,
  }: {
    data: string | null;
    inputType: string;
    repairDOMInput: RepairDOMInput;
    rootElement: HTMLElement;
    target: DOMInputRepairTarget | null;
  }) =>
  () => {
    if (!rootElement.isConnected) {
      return false;
    }

    repairDOMInput(
      {
        data,
        inputType,
        target,
      },
      rootElement
    );

    return true;
  };

export type { DOMInputRepairTarget, RepairDOMInput } from './input-state';

const repairPendingNativeTextInputModelSelection = ({
  editor,
  expectedTarget,
  inputController,
}: {
  editor: ReactRuntimeEditor;
  expectedTarget?: DOMInputRepairTarget | null;
  inputController?: EditableInputController;
}) => {
  const pathKey = inputController?.state.pendingNativeTextInputRepairPathKey;
  const offset = inputController?.state.pendingNativeTextInputRepairOffset;

  if (!pathKey || offset == null) {
    return false;
  }

  if (
    expectedTarget &&
    (expectedTarget.path.join(',') !== pathKey ||
      expectedTarget.selectionOffset !== offset ||
      readRuntimeText(editor, expectedTarget.path)?.text !==
        expectedTarget.text)
  ) {
    return false;
  }

  const selection = readRuntimeSelectionRange(editor);

  if (
    !selection ||
    !RangeApi.isCollapsed(selection) ||
    selection.anchor.path.join(',') !== pathKey
  ) {
    return false;
  }

  if (selection.anchor.offset === offset) {
    if (inputController) {
      armModelOwnedTextInputGuard({ inputController });
    }
    return true;
  }

  const path = [...selection.anchor.path];

  editor.update((tx) => {
    tx.selection.set({
      anchor: { path, offset },
      focus: { path, offset },
    });
  });

  if (inputController) {
    armModelOwnedTextInputGuard({ inputController });
  }

  return true;
};

export type HandleEditableReactBeforeInputFallback = (text: string) => void;

export type HandleEditableFocus = (event: FocusEvent<HTMLDivElement>) => void;

export type HandleEditableMouse = (event: MouseEvent<HTMLDivElement>) => void;

export type EditableDragLifecycleState = {
  draggedBlock: boolean;
  draggedRange: Range | null;
  isDraggingInternally: boolean;
};

const getReadOnlyDOMStringLengths = ({
  nativeInput,
  rootElement,
  strings,
  text,
}: {
  nativeInput: { data: string | null; inputType: string };
  rootElement: HTMLElement;
  strings: readonly HTMLElement[];
  text: string;
}) => {
  const lengths = strings.map((string) => string.textContent?.length ?? 0);
  const extraLength =
    lengths.reduce((sum, length) => sum + length, 0) - text.length;

  if (
    extraLength <= 0 ||
    nativeInput.inputType !== 'insertText' ||
    !nativeInput.data
  ) {
    return lengths;
  }

  const rootNode = rootElement.getRootNode();
  const selection = getSelection(
    rootNode.nodeType === 9 || rootNode.nodeType === 11
      ? (rootNode as Document | ShadowRoot)
      : rootElement.ownerDocument
  );
  const anchorNode =
    readEditableDOMSelectionPoints(rootElement, selection)?.anchor[0] ??
    selection?.anchorNode ??
    null;
  const selectionElement = isDOMElement(anchorNode)
    ? anchorNode
    : anchorNode?.parentElement;
  const selectedString = selectionElement?.closest(
    '[data-editor-string="true"]'
  );
  const selectedIndex = isDOMHTMLElement(selectedString)
    ? strings.indexOf(selectedString)
    : -1;
  const fallbackIndex = strings.findIndex((string) =>
    string.textContent?.includes(
      nativeInput.data ?? failInvariant('Expected value to be defined')
    )
  );
  const targetIndex = selectedIndex >= 0 ? selectedIndex : fallbackIndex;

  if (targetIndex >= 0) {
    lengths[targetIndex] = Math.max(0, lengths[targetIndex] - extraLength);
  }

  return lengths;
};

const getDOMInputRepairInsert = ({
  editor,
  nativeInput,
  path,
  selectionOffset,
  text,
}: {
  editor: ReactRuntimeEditor;
  nativeInput?: { data: string | null; inputType: string };
  path: Path;
  selectionOffset: number;
  text: string;
}) => {
  if (
    nativeInput?.inputType !== 'insertText' ||
    typeof nativeInput.data !== 'string' ||
    nativeInput.data.length === 0
  ) {
    return undefined;
  }

  const editorNode = readRuntimeText(editor, path);

  if (!editorNode || text === editorNode.text) {
    return undefined;
  }

  const insert = getNativeTextInsertDelta({
    inputText: nativeInput.data,
    selectionOffset,
    editorText: editorNode.text,
    textHostText: text,
  });

  return insert.text.length === 0 ? undefined : insert;
};

const getRuntimeDOMInputRepairTarget = ({
  editor,
  nativeInput,
  rootElement,
  selection,
}: {
  editor: ReactRuntimeEditor;
  nativeInput?: { data: string | null; inputType: string };
  rootElement: HTMLElement;
  selection: Range | null;
}): DOMInputRepairTarget | null => {
  if (!selection || !RangeApi.isCollapsed(selection)) {
    return null;
  }

  const { path } = selection.anchor;
  const pathAttribute = path.join(',');
  const textHost =
    getPliteNodeElementByPath(editor, path) ??
    rootElement.querySelector<HTMLElement>(
      `[data-editor-node="text"][data-editor-path="${pathAttribute}"]`
    );
  const editorText = readRuntimeText(editor, path);

  if (!textHost || !editorText || !rootElement.contains(textHost)) {
    return null;
  }

  const nativeText =
    nativeInput?.inputType === 'insertText' &&
    typeof nativeInput.data === 'string'
      ? nativeInput.data
      : '';
  const insert =
    nativeText.length > 0
      ? {
          offset: selection.anchor.offset,
          text: nativeText,
        }
      : undefined;
  const selectionOffset = selection.anchor.offset + nativeText.length;

  return {
    ...(insert ? { insert, preferCapturedInsert: true } : {}),
    path: [...path] as Path,
    selectionOffset,
    text: insert ? applyTextInsert(editorText.text, insert) : editorText.text,
  };
};

const shouldPreferRuntimeTextInputRepairTarget = ({
  editor,
  inputController,
  nativeInput,
}: {
  editor: ReactRuntimeEditor;
  inputController?: EditableInputController;
  nativeInput: { data: string | null; inputType: string };
}) => {
  if (
    nativeInput.inputType !== 'insertText' ||
    typeof nativeInput.data !== 'string' ||
    nativeInput.data.length === 0 ||
    !inputController
  ) {
    return false;
  }

  const selectionSource = getSelectionSource(inputController.state);
  const selectionChangeOrigin = getSelectionChangeOrigin(inputController.state);
  const modelSelectionPreference = getModelSelectionPreference(
    inputController.state
  );

  if (
    selectionSource === 'dom-current' &&
    selectionChangeOrigin === 'native-user'
  ) {
    return false;
  }

  if (
    modelSelectionPreference?.reason === 'native-selection' &&
    modelSelectionPreference.selectionSource === 'dom-current'
  ) {
    return true;
  }

  const selection = readRuntimeSelectionRange(editor);

  if (!selection || !RangeApi.isCollapsed(selection)) {
    return false;
  }

  const pathKey = selection.anchor.path.join(',');
  const text = readRuntimeText(editor, selection.anchor.path)?.text;

  if (text == null) {
    return false;
  }

  const pendingRepairMatches =
    inputController.state.pendingNativeTextInputRepairPathKey === pathKey &&
    inputController.state.pendingNativeTextInputRepairOffset ===
      selection.anchor.offset;
  const recentEcho = getActiveTextInputRepairEcho(inputController.state, now());
  const recentEchoMatches =
    !!recentEcho &&
    recentEcho.pathKey === pathKey &&
    recentEcho.selectionOffset === selection.anchor.offset &&
    recentEcho.text === text;
  const modelOwnsTextInput =
    getModelOwnedTextInputGuard(inputController.state) > 0 ||
    (isModelSelectionPreferred(inputController.state) &&
      selectionSource === 'model-owned');

  return modelOwnsTextInput || pendingRepairMatches || recentEchoMatches;
};

export const getDOMInputRepairTarget = (
  editor: ReactRuntimeEditor,
  rootElement: HTMLElement,
  nativeInput?: { data: string | null; inputType: string },
  options: { preferRuntimeSelection?: boolean } = {}
): DOMInputRepairTarget | null => {
  const rootNode = rootElement.getRootNode?.() ?? rootElement.ownerDocument;
  const root =
    'getSelection' in rootNode
      ? (rootNode as Document | ShadowRoot)
      : rootElement.ownerDocument;
  const domSelection = getSelection(root);
  const { anchorNode, anchorOffset } = domSelection
    ? readEditableDOMSelectionEndpoints(rootElement, domSelection)
    : { anchorNode: null, anchorOffset: null };
  const flowEntry =
    anchorNode && anchorOffset != null
      ? resolveDOMTextFlowEntry(anchorNode, anchorOffset)
      : null;
  const textHost =
    flowEntry?.host ??
    (isDOMText(anchorNode)
      ? anchorNode.parentElement
        ? closestShadowAware(
            anchorNode.parentElement,
            '[data-editor-node="text"]'
          )
        : null
      : isDOMElement(anchorNode)
        ? closestShadowAware(anchorNode, '[data-editor-node="text"]')
        : null);
  const path = flowEntry
    ? ([...flowEntry.path] as Path)
    : textHost
      ? getPliteNodePathFromDOMElement(textHost)
      : null;
  const runtimeSelection = readRuntimeSelectionRange(editor);
  const runtimePath =
    runtimeSelection && RangeApi.isCollapsed(runtimeSelection)
      ? runtimeSelection.anchor.path
      : null;
  const nativeTextLength =
    nativeInput?.inputType === 'insertText' &&
    typeof nativeInput.data === 'string'
      ? nativeInput.data.length
      : 0;
  const selectionOffset =
    flowEntry?.offset ??
    (textHost
      ? getTextHostSelectionOffset({ anchorNode, anchorOffset, textHost })
      : null);

  if (options.preferRuntimeSelection) {
    const runtimeTarget = getRuntimeDOMInputRepairTarget({
      editor,
      nativeInput,
      rootElement,
      selection: runtimeSelection,
    });

    if (runtimeTarget) {
      return runtimeTarget;
    }
  }

  const nativeText =
    nativeInput?.inputType === 'insertText' &&
    typeof nativeInput.data === 'string'
      ? nativeInput.data
      : null;
  const flowInsertTarget =
    nativeText &&
    isDOMHTMLElement(textHost) &&
    anchorNode &&
    anchorOffset != null
      ? resolveDOMTextFlowInsertTarget(
          textHost,
          anchorNode,
          anchorOffset,
          nativeText
        )
      : null;

  if (
    flowInsertTarget &&
    typeof nativeText === 'string' &&
    path &&
    textHost &&
    runtimeSelection &&
    RangeApi.isCollapsed(runtimeSelection) &&
    runtimeSelection.anchor.offset === flowInsertTarget.insertOffset &&
    runtimeSelection.anchor.path.length === path.length &&
    runtimeSelection.anchor.path.every((part, index) => part === path[index]) &&
    containsShadowAware(rootElement, textHost)
  ) {
    const editorText = readRuntimeText(editor, path);

    if (editorText) {
      const insert = {
        offset: flowInsertTarget.insertOffset,
        text: nativeText,
      };

      return {
        insert,
        path: [...path] as Path,
        preferCapturedInsert: true,
        selectionOffset: flowInsertTarget.selectionOffset,
        text: applyTextInsert(editorText.text, insert),
      };
    }
  }

  const text =
    (flowEntry
      ? resolveDOMTextFlowRecordDOMText(
          textHost as HTMLElement,
          flowEntry.nodeKey
        )
      : textHost?.textContent?.replace(/\uFEFF/g, '')) ?? null;
  const canUseDOMTarget =
    !!path &&
    !!textHost &&
    selectionOffset != null &&
    text != null &&
    containsShadowAware(rootElement, textHost);

  if (
    canUseDOMTarget &&
    path &&
    textHost &&
    selectionOffset != null &&
    text != null
  ) {
    const targetPath = [...path] as Path;
    const insert = getDOMInputRepairInsert({
      editor,
      nativeInput,
      path: targetPath,
      selectionOffset,
      text,
    });

    return {
      ...(insert ? { insert } : {}),
      path: targetPath,
      selectionOffset,
      text,
    };
  }

  if (runtimePath) {
    const runtimeTextHost = getPliteNodeElementByPath(editor, runtimePath);
    const runtimeNodeKey = editorGetNodeKey(editor, runtimePath);
    const runtimeText =
      (runtimeTextHost
        ? ((runtimeNodeKey
            ? resolveDOMTextFlowRecordDOMText(runtimeTextHost, runtimeNodeKey)
            : null) ?? runtimeTextHost.textContent?.replace(/\uFEFF/g, ''))
        : null) ?? null;

    if (
      runtimeTextHost &&
      runtimeText != null &&
      rootElement.contains(runtimeTextHost) &&
      readRuntimeText(editor, runtimePath)
    ) {
      const targetPath = [...runtimePath] as Path;
      const innerSelectionOffset =
        (runtimeSelection ?? failInvariant('Expected value to be defined'))
          .anchor.offset + nativeTextLength;
      const insert = getDOMInputRepairInsert({
        editor,
        nativeInput,
        path: targetPath,
        selectionOffset: innerSelectionOffset,
        text: runtimeText,
      });

      return {
        ...(insert ? { insert } : {}),
        path: targetPath,
        selectionOffset: innerSelectionOffset,
        text: runtimeText,
      };
    }
  }

  return null;
};

const restoreReadOnlyDOMText = ({
  editor,
  nativeInput,
  rootElement,
}: {
  editor: ReactRuntimeEditor;
  nativeInput: { data: string | null; inputType: string };
  rootElement: HTMLElement;
}) => {
  rootElement
    .querySelectorAll<HTMLElement>('[data-editor-node="text"]')
    .forEach((textElement) => {
      const path = getPliteNodePathFromDOMElement(textElement);
      const editorText = path ? readRuntimeText(editor, path)?.text : null;

      if (editorText == null) {
        return;
      }

      const strings = getPliteTextHostStrings(textElement).filter(
        (string) => string.getAttribute('data-editor-string') === 'true'
      );

      if (strings.length === 0) {
        return;
      }

      const lengths = getReadOnlyDOMStringLengths({
        nativeInput,
        rootElement,
        strings,
        text: editorText,
      });
      let offset = 0;

      strings.forEach((stringElement, index) => {
        const length =
          index === strings.length - 1
            ? editorText.length - offset
            : Math.max(
                0,
                Math.min(lengths[index] ?? 0, editorText.length - offset)
              );
        const nextText = editorText.slice(offset, offset + length);

        if (stringElement.textContent !== nextText) {
          stringElement.textContent = nextText;
        }
        offset += length;
      });
    });
};

export const attachEditableGlobalDragLifecycleListeners = ({
  editor,
  state,
  targetDocument,
}: {
  editor: ReactRuntimeEditor;
  state: EditableDragLifecycleState;
  targetDocument: Document;
}) => {
  // Listen for dragend and drop globally. In Firefox, if a drop handler
  // initiates an intent that causes the originally dragged element to
  // unmount, that element will not emit a dragend event. (2024/06/21)
  const stoppedDragging = () => {
    state.draggedBlock = false;
    state.draggedRange = null;
    state.isDraggingInternally = false;
    clearDragSession(targetDocument);
  };
  targetDocument.addEventListener('dragend', stoppedDragging);
  targetDocument.addEventListener('drop', stoppedDragging);

  return () => {
    targetDocument.removeEventListener('dragend', stoppedDragging);
    targetDocument.removeEventListener('drop', stoppedDragging);
    clearDragSession(targetDocument, editor);
    publishDropIndicator(editor, null);
  };
};

// Module-level holder so the DOM ref closure's V8 Context captures only
// `holder`, never the outer hook scope (`editor`, `runtime`, `forwardedRef`).
const createDetachedSafeRootRefHolder = () => {
  let handler: ((node: HTMLDivElement | null) => void) | null = null;

  return {
    callback: (node: HTMLDivElement | null) => {
      handler?.(node);
    },
    clear: () => {
      handler = null;
    },
    setHandler: (next: (node: HTMLDivElement | null) => void) => {
      handler = next;
    },
  };
};

export const useEditableRootRef = ({
  forwardedRef,
  onDOMBeforeInput,
  onDOMInput,
  onDOMSelectionChange,
  reenterCompositionLine,
  runtime,
  scheduleOnDOMSelectionChange,
}: {
  forwardedRef?: ForwardedRef<HTMLDivElement>;
  onDOMBeforeInput: (event: InputEvent) => void;
  onDOMInput: (event: Event) => void;
  onDOMSelectionChange: CancelableCallback;
  reenterCompositionLine: () => void;
  runtime: EditableDOMRuntime;
  scheduleOnDOMSelectionChange: CancelableCallback & (() => void);
}) => {
  const { editor } = runtime;

  runtime.updateNativeInputHandlers({
    onDOMBeforeInput,
    onDOMInput,
    reenterCompositionLine,
  });
  useIsomorphicLayoutEffect(() => {
    runtime.updateSelectionChangeHandlers({
      onDOMSelectionChange,
      scheduleOnDOMSelectionChange,
    });
  }, [onDOMSelectionChange, runtime, scheduleOnDOMSelectionChange]);

  const lastRootRef = useRef<HTMLDivElement | null>(null);
  const holder = useMemo(
    () => createDetachedSafeRootRefHolder(),
    // Re-create ref identity when editor/runtime/forwardedRef changes so React
    // cleanly detaches the previous editor root before attaching the new one.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- intentional ref identity key
    [editor, forwardedRef, runtime]
  );

  useInsertionEffect(() => {
    holder.setHandler((node: HTMLDivElement | null) => {
      const prevRoot = runtime.rootRef.current ?? lastRootRef.current;

      if (node == null) {
        runtime.cancelSelectionChangeHandlers();
        if (prevRoot && ELEMENT_TO_NODE.get(prevRoot) === editor) {
          ELEMENT_TO_NODE.delete(prevRoot);
        }
        runtime.clearLatestElementIfMatches(prevRoot);

        EDITOR_TO_ELEMENT.delete(editor);
        NODE_TO_ELEMENT.delete(editor);
        setEditorDOMEditableElement(editor, null);
        setEditorDOMRootElement(editor, null);
      } else {
        lastRootRef.current = node;
        const editorWindow = getDefaultView(node);

        if (editorWindow) {
          EDITOR_TO_WINDOW.set(editor, editorWindow);
        }
        EDITOR_TO_ELEMENT.set(editor, node);
        NODE_TO_ELEMENT.set(editor, node);
        ELEMENT_TO_NODE.set(node, editor);
        setEditorDOMRootElement(editor, node);
        setEditorDOMEditableElement(editor, node);
      }
      runtime.setRoot(node);
      assignForwardedRef(forwardedRef, node);
      if (node == null && prevRoot && !prevRoot.isConnected) {
        prevRoot.replaceChildren();
        lastRootRef.current = null;
      }
    });

    return () => {
      // Only clear here if the root was already detached (e.g. unmounting a
      // hidden Activity). Normal unmounts run ref(null) after insertion cleanup
      // and clear the holder in the passive effect cleanup below.
      if (runtime.rootRef.current === null) {
        holder.clear();
      }
    };
  }, [editor, forwardedRef, holder, runtime]);

  const strictRemountFocusRef = useRef<HTMLElement | null>(null);

  // Release focus only on actual unmount while the root is still connected so
  // React 19 clears SelectEventPlugin.activeElementInst without blurring
  // reused slots on editor swaps or dropping focus across StrictMode replays.
  useIsomorphicLayoutEffect(() => {
    const restore = strictRemountFocusRef.current;

    strictRemountFocusRef.current = null;
    if (
      restore?.isConnected &&
      isInactivePageFocus(restore, focusedElementOnPage(restore))
    ) {
      restore.focus({ preventScroll: true });
    }

    return () => {
      const prevRoot = lastRootRef.current;

      if (!prevRoot?.isConnected) return;

      const active = focusedElementOnPage(prevRoot);

      if (isDOMHTMLElement(active) && containsShadowAware(prevRoot, active)) {
        strictRemountFocusRef.current = active;
        queueMicrotask(() => {
          if (strictRemountFocusRef.current === active) {
            strictRemountFocusRef.current = null;
          }
        });
        active.blur();
      }
    };
  }, []);

  useEffect(
    () => () => {
      const prevRoot = lastRootRef.current;

      if (!prevRoot || !prevRoot.isConnected) {
        if (prevRoot) {
          if (ELEMENT_TO_NODE.get(prevRoot) === editor) {
            ELEMENT_TO_NODE.delete(prevRoot);
          }
          // Sever detached subtrees after React removes the root so a stale
          // selection/activeElement reference cannot pin the whole editor DOM.
          prevRoot.replaceChildren();
          lastRootRef.current = null;
        }
        holder.clear();
      }
    },
    [editor, holder]
  );

  // Keep the DOM ref closure independent of editor/runtime so React's
  // SelectEventPlugin.activeElementInst fiber cannot retain the editor after unmount.
  return holder.callback;
};

export const useEditableDOMInputHandler = ({
  claimDOMInput,
  deferNativeTextInputRepair = false,
  domPhaseScheduler,
  editor,
  inputController,
  onReadOnlyDOMInput,
  repairDOMInput,
  readOnly,
  rootRef,
  preferRuntimeDOMInputTarget,
  shouldRepairDOMInput,
  subscribeRootChange,
  runOwnedDOMMutation,
}: {
  claimDOMInput?: (event: Event) => boolean;
  deferNativeTextInputRepair?: boolean;
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  inputController?: EditableInputController;
  onReadOnlyDOMInput?: () => void;
  repairDOMInput: RepairDOMInput;
  readOnly: boolean;
  rootRef: RefObject<HTMLElement | null>;
  runOwnedDOMMutation?: (callback: () => void) => void;
  preferRuntimeDOMInputTarget?: (event: InputEvent) => boolean | undefined;
  shouldRepairDOMInput?: (event: InputEvent) => boolean;
  subscribeRootChange?: (
    listener: (node: HTMLElement | null) => void
  ) => () => void;
}) => {
  const phaseScheduler = domPhaseScheduler;
  const restoreOwnedDOMText = useCallback(
    (nativeInput: InputEvent, rootElement: HTMLElement) => {
      const restore = () => {
        restoreReadOnlyDOMText({ editor, nativeInput, rootElement });
      };

      if (runOwnedDOMMutation) {
        runOwnedDOMMutation(restore);
      } else {
        restore();
      }
    },
    [editor, runOwnedDOMMutation]
  );
  const deferredTextInputRepairFrameRef = useRef<(() => void) | null>(null);
  const deferredTextInputRepairFirstAtRef = useRef(0);
  const deferredTextInputRepairLastAtRef = useRef(0);
  const deferredTextInputRepairTimeoutRef = useRef<(() => void) | null>(null);
  const deferredTextInputRepairsRef = useRef<DeferredTextInputRepair[]>([]);
  const clearSettledPendingNativeTextInputRepair = useCallback(() => {
    if (!inputController) {
      return;
    }

    const pathKey = inputController.state.pendingNativeTextInputRepairPathKey;
    const offset = inputController.state.pendingNativeTextInputRepairOffset;

    if (!pathKey || offset == null) {
      return;
    }

    const selection = readRuntimeSelectionRange(editor);

    if (
      !selection ||
      !RangeApi.isCollapsed(selection) ||
      selection.anchor.path.join(',') !== pathKey ||
      selection.anchor.offset !== offset
    ) {
      return;
    }

    const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
    const domSelection = root ? getSelection(root) : null;
    const { anchorNode } = readEditableDOMSelectionEndpoints(
      root,
      domSelection
    );

    if (!domSelection || (!anchorNode && domSelection.rangeCount === 0)) {
      return;
    }

    const domRange = ReactEditor.resolveRange(editor, domSelection, {
      exactMatch: false,
    });

    if (
      !domRange ||
      !RangeApi.isCollapsed(domRange) ||
      domRange.anchor.path.join(',') !== pathKey ||
      domRange.anchor.offset !== offset
    ) {
      return;
    }

    const anchorElement = isDOMText(anchorNode)
      ? anchorNode.parentElement
      : isDOMElement(anchorNode)
        ? anchorNode
        : null;
    const textHost = anchorElement?.closest('[data-editor-node="text"]');
    const editorText = readRuntimeText(editor, domRange.anchor.path)?.text;
    const domText = textHost?.textContent?.replace(/\uFEFF/g, '') ?? null;

    if (
      !textHost ||
      textHost.getAttribute('data-editor-path') !== pathKey ||
      editorText == null ||
      domText !== editorText
    ) {
      return;
    }

    clearEditablePendingNativeTextInputRepair(inputController);
  }, [editor, inputController]);
  const flushDeferredTextInputRepairs = useCallback(() => {
    if (deferredTextInputRepairFrameRef.current !== null) {
      deferredTextInputRepairFrameRef.current();
      deferredTextInputRepairFrameRef.current = null;
    }
    if (deferredTextInputRepairTimeoutRef.current !== null) {
      deferredTextInputRepairTimeoutRef.current();
      deferredTextInputRepairTimeoutRef.current = null;
    }
    deferredTextInputRepairFirstAtRef.current = 0;
    deferredTextInputRepairLastAtRef.current = 0;

    const repairs = deferredTextInputRepairsRef.current;

    deferredTextInputRepairsRef.current = [];

    let repairedPendingNativeTextInputTarget: DOMInputRepairTarget | null =
      null;

    for (const { repair, target } of repairs) {
      const didRepair = repair();

      if (
        didRepair &&
        target &&
        inputController?.state.pendingNativeTextInputRepairPathKey ===
          target.path.join(',') &&
        inputController.state.pendingNativeTextInputRepairOffset ===
          target.selectionOffset &&
        readRuntimeText(editor, target.path)?.text === target.text
      ) {
        repairedPendingNativeTextInputTarget = target;
      }
    }

    const repairedPendingNativeTextInputSelection =
      repairedPendingNativeTextInputTarget
        ? repairPendingNativeTextInputModelSelection({
            editor,
            expectedTarget: repairedPendingNativeTextInputTarget,
            inputController,
          })
        : false;

    if (
      inputController &&
      (repairs.length === 0 || !repairedPendingNativeTextInputSelection)
    ) {
      clearEditablePendingNativeTextInputRepair(inputController);
    } else if (repairedPendingNativeTextInputSelection) {
      phaseScheduler.schedule(
        'selection-repair',
        'clear-settled-native-input-repair-microtask',
        clearSettledPendingNativeTextInputRepair,
        { timing: 'microtask' }
      );
      phaseScheduler.schedule(
        'selection-repair',
        'clear-settled-native-input-repair-frame',
        clearSettledPendingNativeTextInputRepair,
        { timing: 'animation-frame' }
      );
      phaseScheduler.schedule(
        'selection-repair',
        'clear-settled-native-input-repair-timeout',
        clearSettledPendingNativeTextInputRepair,
        { delay: 25, timing: 'timeout' }
      );
    }
  }, [
    clearSettledPendingNativeTextInputRepair,
    editor,
    inputController,
    phaseScheduler,
  ]);
  const scheduleDeferredTextInputRepairs = useCallback(() => {
    const scheduledAt = now();

    deferredTextInputRepairFirstAtRef.current ||=
      deferredTextInputRepairLastAtRef.current || scheduledAt;
    deferredTextInputRepairLastAtRef.current = scheduledAt;

    if (deferredTextInputRepairTimeoutRef.current !== null) {
      deferredTextInputRepairTimeoutRef.current();
    }
    deferredTextInputRepairTimeoutRef.current = phaseScheduler.schedule(
      'selection-repair',
      'deferred-native-input-repair-idle-timeout',
      flushDeferredTextInputRepairs,
      {
        delay: DEFERRED_NATIVE_TEXT_INPUT_REPAIR_IDLE_MS,
        timing: 'timeout',
      }
    );

    if (deferredTextInputRepairFrameRef.current !== null) {
      return;
    }

    const waitForInputIdle = (scheduledFrameTime?: number) => {
      const frameTime = scheduledFrameTime ?? now();
      const idleMs = frameTime - deferredTextInputRepairLastAtRef.current;
      const pendingMs = frameTime - deferredTextInputRepairFirstAtRef.current;

      if (
        idleMs < DEFERRED_NATIVE_TEXT_INPUT_REPAIR_IDLE_MS &&
        pendingMs < DEFERRED_NATIVE_TEXT_INPUT_REPAIR_MAX_MS
      ) {
        deferredTextInputRepairFrameRef.current = phaseScheduler.schedule(
          'dom-read',
          'deferred-native-input-repair-idle-frame',
          waitForInputIdle,
          { timing: 'animation-frame' }
        );
        return;
      }

      deferredTextInputRepairFrameRef.current = null;
      flushDeferredTextInputRepairs();
    };

    deferredTextInputRepairFrameRef.current = phaseScheduler.schedule(
      'dom-read',
      'deferred-native-input-repair-idle-frame',
      waitForInputIdle,
      { timing: 'animation-frame' }
    );
  }, [flushDeferredTextInputRepairs, phaseScheduler]);
  const queuePendingNativeTextInput = useCallback(
    ({
      data,
      inputType,
      rootElement,
      selection,
    }: {
      data: string;
      inputType: string;
      rootElement: HTMLElement;
      selection: Range | null;
    }) => {
      if (
        !deferNativeTextInputRepair ||
        inputType !== 'insertText' ||
        data.length === 0
      ) {
        return false;
      }

      const previousRepair = deferredTextInputRepairsRef.current.at(-1);
      const target = getExpectedDeferredTextInputRepairTarget({
        data,
        editor,
        previousRepair,
        rootElement,
        selection,
      });
      const pathKey = target?.path.join(',') ?? null;

      if (!target || !pathKey) {
        return false;
      }

      const repair = createDOMInputRepair({
        data,
        inputType,
        repairDOMInput,
        rootElement,
        target,
      });

      if (pathKey && inputController) {
        setEditablePendingNativeTextInputRepair(inputController, {
          offset: target.selectionOffset,
          pathKey,
        });
      }

      if (
        previousRepair &&
        shouldReplacePreviousDeferredTextInputRepair({
          pathKey,
          previousRepair,
          target,
        })
      ) {
        previousRepair.repair = repair;
        previousRepair.data = data;
        previousRepair.inputType = inputType;
        previousRepair.source = 'beforeinput';
        previousRepair.target = target;
      } else {
        deferredTextInputRepairsRef.current.push({
          data,
          inputType,
          pathKey,
          repair,
          source: 'beforeinput',
          target,
        });
      }

      scheduleDeferredTextInputRepairs();
      return true;
    },
    [
      deferNativeTextInputRepair,
      editor,
      inputController,
      repairDOMInput,
      scheduleDeferredTextInputRepairs,
    ]
  );

  useEffect(() => {
    let boundDocument: Document | null = null;
    let detachCurrent: (() => void) | null = null;

    const bindForDocument = (ownerDocument: Document | null) => {
      if (ownerDocument === boundDocument) return;

      detachCurrent?.();
      detachCurrent = null;
      boundDocument = ownerDocument;

      if (!ownerDocument) return;

      const ownerWindow =
        ownerDocument.defaultView ??
        (typeof window === 'undefined' ? null : window);
      const flushWhenHidden = () => {
        if (ownerDocument.visibilityState === 'hidden') {
          flushDeferredTextInputRepairs();
        }
      };
      const detachVisibility = subscribeSharedTargetEvent(
        ownerDocument,
        'visibilitychange',
        flushWhenHidden,
        true
      );
      const detachBlur = subscribeSharedTargetEvent(
        ownerWindow,
        'blur',
        flushDeferredTextInputRepairs,
        true
      );
      const detachPageHide = subscribeSharedTargetEvent(
        ownerWindow,
        'pagehide',
        flushDeferredTextInputRepairs,
        true
      );

      detachCurrent = () => {
        detachVisibility();
        detachBlur();
        detachPageHide();
      };
    };

    const fallbackDocument = typeof document === 'undefined' ? null : document;

    bindForDocument(
      rootRef.current?.ownerDocument ??
        (subscribeRootChange ? null : fallbackDocument)
    );
    const unsubscribeRootChange = subscribeRootChange?.((nextRoot) => {
      bindForDocument(nextRoot?.ownerDocument ?? null);
    });

    return () => {
      unsubscribeRootChange?.();
      detachCurrent?.();
      detachCurrent = null;
      boundDocument = null;
      flushDeferredTextInputRepairs();
    };
  }, [flushDeferredTextInputRepairs, rootRef, subscribeRootChange]);
  const onDOMInput = useCallback(
    (event: Event) => {
      profilePliteReactDuration('dom-input-total', () => {
        const nativeInput = event as InputEvent;

        const eventTarget = rootRef.current
          ? getEventTargetInRoot(rootRef.current, event)
          : event.target;

        if (isInteractiveEditableTarget(editor, eventTarget, rootRef.current)) {
          return;
        }

        if (!rootRef.current || typeof nativeInput.inputType !== 'string') {
          return;
        }

        if (dropsNativeEdits(editor, readOnly)) {
          event.stopImmediatePropagation();
          restoreOwnedDOMText(nativeInput, rootRef.current);
          onReadOnlyDOMInput?.();
          return;
        }

        if (claimDOMInput?.(event)) {
          return;
        }
        const rootElement = rootRef.current;
        const repairAtRoot = shouldRepairDOMInput?.(nativeInput) ?? true;
        let preferRuntimeRepairTarget =
          preferRuntimeDOMInputTarget?.(nativeInput) ??
          shouldPreferRuntimeTextInputRepairTarget({
            editor,
            inputController,
            nativeInput,
          });
        let target =
          nativeInput.inputType === 'insertText'
            ? getDOMInputRepairTarget(editor, rootElement, nativeInput, {
                preferRuntimeSelection: preferRuntimeRepairTarget,
              })
            : null;

        if (inputController) {
          inputController.state.pendingRootDOMInput = {
            data: nativeInput.data,
            handled: repairAtRoot,
            inputType: nativeInput.inputType,
            target,
          };
        }
        if (!repairAtRoot) {
          return;
        }
        if (
          nativeInput.inputType === 'insertText' &&
          inputController &&
          getModelOwnedTextInputGuard(inputController.state) > 0
        ) {
          inputController.state.pendingNativeTextInputRepairOffset = null;
          inputController.state.pendingNativeTextInputRepairPathKey = null;
          restoreOwnedDOMText(nativeInput, rootElement);
          return;
        }

        if (
          deferNativeTextInputRepair &&
          nativeInput.inputType === 'insertText' &&
          typeof nativeInput.data === 'string'
        ) {
          let pathKey = target?.path.join(',') ?? null;
          const authority = inputController?.state.selectionAuthority;
          const browserHandleDOMInput =
            authority?.kind === 'model' &&
            authority.reason === 'browser-handle' &&
            !!target &&
            readRuntimeText(editor, target.path)?.text !== target.text;
          const modelOwnsTextInput =
            authority?.kind === 'model' &&
            authority.selectionSource === 'model-owned' &&
            !browserHandleDOMInput;

          if (modelOwnsTextInput) {
            if (inputController) {
              inputController.state.pendingNativeTextInputRepairOffset = null;
              inputController.state.pendingNativeTextInputRepairPathKey = null;
            }
            restoreOwnedDOMText(nativeInput, rootElement);
            return;
          }

          const previousRepair = deferredTextInputRepairsRef.current.at(-1);
          let coalescedTarget = getCoalescedDeferredTextInputRepairTarget({
            data: nativeInput.data,
            pathKey,
            previousRepair,
            target,
          });

          if (
            previousRepair?.source === 'beforeinput' &&
            previousRepair.data === nativeInput.data &&
            previousRepair.inputType === nativeInput.inputType &&
            previousRepair.target &&
            (!pathKey || previousRepair.pathKey === pathKey)
          ) {
            const previousInsert = previousRepair.target.insert;
            const inputConfirmsCapturedInsert =
              !!previousInsert &&
              !!target?.insert &&
              target.insert.offset === previousInsert.offset &&
              target.insert.text === previousInsert.text;

            const repairTarget =
              inputConfirmsCapturedInsert && target
                ? target
                : previousRepair.target;

            target = repairTarget;
            previousRepair.repair = createDOMInputRepair({
              data: nativeInput.data,
              inputType: nativeInput.inputType,
              repairDOMInput,
              rootElement,
              target: repairTarget,
            });
            previousRepair.data = nativeInput.data;
            previousRepair.inputType = nativeInput.inputType;
            previousRepair.source = 'input';
            previousRepair.target = repairTarget;

            if (inputController) {
              inputController.state.pendingNativeTextInputRepairOffset =
                repairTarget.selectionOffset;
              inputController.state.pendingNativeTextInputRepairPathKey =
                repairTarget.path.join(',');
            }

            scheduleDeferredTextInputRepairs();
            return;
          }

          if (
            previousRepair &&
            pathKey &&
            previousRepair.pathKey === pathKey &&
            target &&
            !coalescedTarget
          ) {
            flushDeferredTextInputRepairs();
            preferRuntimeRepairTarget =
              shouldPreferRuntimeTextInputRepairTarget({
                editor,
                inputController,
                nativeInput,
              });
            target = getDOMInputRepairTarget(editor, rootElement, nativeInput, {
              preferRuntimeSelection: preferRuntimeRepairTarget,
            });
            pathKey = target?.path.join(',') ?? null;
            coalescedTarget = getCoalescedDeferredTextInputRepairTarget({
              data: nativeInput.data,
              pathKey,
              previousRepair: undefined,
              target,
            });
          }

          if (pathKey && inputController) {
            inputController.state.pendingNativeTextInputRepairOffset =
              (coalescedTarget ?? target)?.selectionOffset ?? null;
            inputController.state.pendingNativeTextInputRepairPathKey = pathKey;
          }

          if (previousRepair && coalescedTarget) {
            target = coalescedTarget;
            const repair = createDOMInputRepair({
              data: nativeInput.data,
              inputType: nativeInput.inputType,
              repairDOMInput,
              rootElement,
              target,
            });

            previousRepair.repair = repair;
            previousRepair.data = nativeInput.data;
            previousRepair.inputType = nativeInput.inputType;
            previousRepair.source = 'input';
            previousRepair.target = target;
          } else {
            const repair = createDOMInputRepair({
              data: nativeInput.data,
              inputType: nativeInput.inputType,
              repairDOMInput,
              rootElement,
              target,
            });

            deferredTextInputRepairsRef.current.push({
              data: nativeInput.data,
              inputType: nativeInput.inputType,
              pathKey,
              repair,
              source: 'input',
              target,
            });
          }
          scheduleDeferredTextInputRepairs();
          return;
        }

        flushDeferredTextInputRepairs();
        createDOMInputRepair({
          data: nativeInput.data,
          inputType: nativeInput.inputType,
          repairDOMInput,
          rootElement,
          target,
        })();
      });
    },
    [
      deferNativeTextInputRepair,
      editor,
      flushDeferredTextInputRepairs,
      inputController,
      claimDOMInput,
      onReadOnlyDOMInput,
      readOnly,
      repairDOMInput,
      restoreOwnedDOMText,
      rootRef,
      preferRuntimeDOMInputTarget,
      scheduleDeferredTextInputRepairs,
      shouldRepairDOMInput,
    ]
  );

  return {
    flushPendingNativeTextInput: flushDeferredTextInputRepairs,
    onDOMInput,
    queuePendingNativeTextInput,
  };
};

export const useEditableReactBeforeInputHandler = ({
  editor,
  handleFallbackInsertText,
  onBeforeInput,
  readOnly,
}: {
  editor: ReactRuntimeEditor;
  handleFallbackInsertText: HandleEditableReactBeforeInputFallback;
  onBeforeInput?:
    | ((event: React.FormEvent<HTMLDivElement>) => boolean | void)
    | undefined;
  readOnly: boolean;
}) =>
  useCallback(
    (event: React.InputEvent<HTMLDivElement>) => {
      const target =
        getEventTargetInRoot(event.currentTarget, event.nativeEvent) ??
        event.target;

      if (isInteractiveEditableTarget(editor, target, event.currentTarget)) {
        event.stopPropagation();
        return;
      }

      // COMPAT: Certain browsers don't support the `beforeinput` event, so we
      // fall back to React's leaky polyfill instead just for it. It
      // only works for the `insertText` input type.
      if (
        !supportsDOMBeforeInput(event) &&
        !dropsNativeEdits(editor, readOnly) &&
        !(onBeforeInput?.(event) ?? event.defaultPrevented) &&
        ReactEditor.hasSelectableTarget(editor, target) &&
        !ReactEditor.isComposing(editor)
      ) {
        const text = event.nativeEvent.data;
        if (text != null) {
          // native-override: model owns React beforeinput fallback text insertion when native beforeinput is absent
          event.preventDefault();
          handleFallbackInsertText(text);
        }
      }
    },
    [editor, handleFallbackInsertText, onBeforeInput, readOnly]
  );

export const isEditableEventInCurrentTarget = (
  event: Readonly<{
    currentTarget: Element;
    nativeEvent?: Event;
    target: EventTarget | null;
  }>
) => {
  const { target } = resolveEditableEventTarget(event);

  return (
    !!target &&
    'nodeType' in target &&
    containsShadowAware(event.currentTarget, target as Node)
  );
};

export const useEditableFocusHandler = ({
  handleFocus,
}: {
  handleFocus: HandleEditableFocus;
}) =>
  useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      // React portals bubble through this view without belonging to its DOM.
      if (!isEditableEventInCurrentTarget(event)) return;

      handleFocus(event);
    },
    [handleFocus]
  );

export const useEditableMouseHandler = ({
  handleMouse,
}: {
  handleMouse: HandleEditableMouse;
}) =>
  useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isEditableEventInCurrentTarget(event)) {
        return;
      }

      handleMouse(event);
    },
    [handleMouse]
  );
