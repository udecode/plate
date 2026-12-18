import type { ClipboardEvent, DragEvent } from 'react';

import {
  type Path,
  type TransferOutcome,
  NodeApi,
  PathApi,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { resolveFragmentDeletedRange } from '../../core/fragment-deleted-range';
import { endCutSession } from '../../core/moved-anchors';
import {
  findNonWritableBlockingKeys,
  hasNonWritableAt,
  publishNonWritableRefusal,
} from '../../core/non-writable';
import { publishEditorRefusal } from '../../core/refusal';
import { isModelOnlySelection } from '../../core/selection-protocol';
import {
  checkTransfer,
  withCollapseIndependentBlockSelection,
} from '../../core/transfer';
import { isDOMElement, isDOMNode } from '../../dom';
import {
  type DOMCoverageSession,
  domCommands,
  getPliteStringCoordinatePlacement,
  getPliteStringDocumentOffset,
  getPliteStringEdgeOffset,
  getPliteTextHostStrings,
  isPlainTextOnlyPaste,
  isWebKitDOMHost,
  recordDataTransferOutcome,
  scheduleEditorDOMPhase,
  supportsDOMBeforeInput,
} from '../../dom/internal';
import {
  canCutDocumentChange,
  cutWithAnchors,
  findCollapsedCutVoidPath,
  findCutInlineKey,
  hasExcludedCopyBoundary,
  removeCollapsedCutVoid,
  removeEmptiedCutInline,
} from '../../dom/plugin/dom-clipboard-runtime';
import {
  copyIntentOf,
  type DOMDropTargetInput,
  indicateDOMDropTarget,
  pointAt,
  resolveDOMDropTarget,
  restDOMBlockDrag,
} from '../../dom/plugin/dom-drag';
import { getDragAutoScrollTarget } from '../../dom/plugin/dom-drag-scroll';
import { writeViewSelectionPart } from '../../dom/plugin/dom-editor';
import {
  closestShadowAware,
  FOREIGN_CONTENTEDITABLE_SELECTOR,
  isDOMInputOrTextArea,
} from '../../dom/utils/dom';
import {
  beginDragSession,
  clearDragSession,
  type DragSession,
  isDragSessionClaimed,
  isDragScrollRepaintActive,
  readDragSession,
  setDragScrollRepaint,
  settleDragSession,
  takeDragSession,
} from '../../dom/utils/drag-session';
import type { AnyEditor } from '../../interfaces/editor';
import {
  asShadowElement,
  hasDirectOwnedEditorNode,
  parentAcrossShadow,
} from '../../internal/shadow-dom';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import { expandAtomicRangeForEdit } from './atomic-range-navigation';
import { dropsNativeEdits, type EditableCommand } from './editing-kernel';
import type { EditableRepairRequest } from './input-controller';
import { isNativeDraggableTarget } from './input-controller';
import {
  classifyEditorEditableTarget,
  isEditableEventHandled,
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
import { getMountedEditableDOMRuntime } from './mounted-dom-runtimes';
import { applyEditableCommand } from './mutation-controller';
import { writeProjectedViewSelectionClipboardData } from './projected-clipboard';
import { resolveProjectedSelectionTarget } from './projected-selection-target';
import {
  getSelection as getEditorSelection,
  getSelectionDOMRange,
  hasActiveTransactionDocumentChange,
  hasPath as editorHasPath,
  isInline as editorIsInline,
  isVoid as editorIsVoid,
  point as editorPoint,
  range as editorRange,
  setSpeculativeTransactionSelection,
  void as editorVoid,
} from './runtime-editor-api';
import { readRuntimeNode } from './runtime-live-state';
import {
  readRuntimeSelection,
  readRuntimeSelectionRange,
} from './runtime-selection-state';

type EditablePasteHandler = (
  event: ClipboardEvent<HTMLDivElement>
) => boolean | void;

type EditableDragHandler = (event: DragEvent<HTMLDivElement>) => boolean | void;

type EditableDragState = {
  isDraggingInternally: boolean;
};

export type EditableClipboardResult = {
  command: EditableCommand | null;
  explicitViewportBackedSelection?: boolean;
  repair?: EditableRepairRequest | null;
};

const clipboardResult = ({
  command,
  explicitViewportBackedSelection,
  repair,
}: EditableClipboardResult): EditableClipboardResult => ({
  command,
  explicitViewportBackedSelection,
  repair,
});

const hasClipboardFiles = (data: DataTransfer | null | undefined) =>
  !!data?.files && data.files.length > 0;

const dropInputOf = (event: DragEvent<HTMLDivElement>) => ({
  altKey: event.altKey,
  clientX: event.clientX,
  clientY: event.clientY,
  ctrlKey: event.ctrlKey,
  dataTransfer: event.dataTransfer,
  target: resolveEditableEventTarget(event).target,
});

const NON_DRAG_ARIA_CONTROL_SELECTOR =
  '[role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"], [role="slider"]';

const isTextOrFormControl = (element: Element) =>
  isDOMInputOrTextArea(element) ||
  element.localName === 'select' ||
  (element.matches(FOREIGN_CONTENTEDITABLE_SELECTOR) &&
    !hasDirectOwnedEditorNode(element)) ||
  element.matches(NON_DRAG_ARIA_CONTROL_SELECTOR);

const hasTextOrFormControlTarget = (
  element: Element,
  target: EventTarget | null,
  stopAt: Element
) => {
  if (isTextOrFormControl(element)) return true;

  let current = asShadowElement(target);

  while (current && current !== stopAt) {
    if (isTextOrFormControl(current)) return true;
    current = parentAcrossShadow(current);
  }

  return false;
};

const canVoidControlHandleDrag = ({
  dragKind,
  editor,
  element,
  hasSession,
  target,
}: {
  dragKind: 'dragend' | 'dragover' | 'dragstart' | 'drop';
  editor: ReactRuntimeEditor;
  element: Element;
  hasSession: boolean;
  target: EventTarget | null;
}) => {
  const voidHost = closestShadowAware(
    element,
    '[data-editor-node][data-editor-void="true"]'
  );

  if (!voidHost || !ReactEditor.hasDOMNode(editor, voidHost)) {
    return false;
  }

  if (hasTextOrFormControlTarget(element, target, voidHost)) return false;

  const isInlineVoid = voidHost.getAttribute('data-editor-inline') === 'true';

  if (dragKind === 'dragstart') {
    return isInlineVoid && isNativeDraggableTarget(editor, target);
  }

  return hasSession || isInlineVoid;
};

const shouldHandleEditorDragEvent = ({
  blockDrag = false,
  dragKind,
  editor,
  event,
  handler,
  hasSession = false,
}: {
  blockDrag?: boolean;
  dragKind: 'dragend' | 'dragover' | 'dragstart' | 'drop';
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  handler?: EditableDragHandler;
  hasSession?: boolean;
}) => {
  const { root, target } = resolveEditableEventTarget(event);

  if (!ReactEditor.hasTarget(editor, target)) return false;
  if (isEditableEventHandled({ event, handler })) return false;
  // A block drag over a control resolves against the block that holds it.
  if (blockDrag) return true;
  if (!isInteractiveEditableTarget(editor, target, root)) return true;

  const classified = classifyEditorEditableTarget(editor, target, root);

  return (
    (classified.kind === 'control' || classified.kind === 'foreign-surface') &&
    canVoidControlHandleDrag({
      dragKind,
      editor,
      element: classified.element,
      hasSession,
      target,
    })
  );
};

const resolveDragTarget = (editor: ReactRuntimeEditor, target: EventTarget) => {
  if (!isDOMNode(target)) {
    return null;
  }

  const targetElement = asShadowElement(target);
  const pliteHost = closestShadowAware(targetElement, '[data-editor-node]');
  const path = isDOMElement(pliteHost)
    ? getPliteNodePathFromDOMElement(pliteHost)
    : null;

  if (path != null) {
    const node = readRuntimeNode(editor, path);

    if (node) {
      return { node, path };
    }
  }

  const node = ReactEditor.resolveNode(editor, target);
  const fallbackPath = node ? ReactEditor.resolvePath(editor, node) : null;

  if (
    !node ||
    !fallbackPath ||
    !editorHasPath(editor, fallbackPath) ||
    NodeApi.get(editor, fallbackPath) !== node
  ) {
    return null;
  }

  return { node, path: fallbackPath };
};

const resolveTextDropRangeFromEvent = (
  editor: ReactRuntimeEditor,
  event: DragEvent<HTMLDivElement>
) => {
  const resolvedTarget =
    resolveEditableEventTarget(event).target ?? event.target;
  const target = resolveDragTarget(editor, resolvedTarget);

  if (!target || !TextApi.isText(target.node)) {
    return null;
  }

  const targetElement = asShadowElement(resolvedTarget);
  const textHost = closestShadowAware(
    targetElement,
    '[data-editor-node="text"]'
  ) as HTMLElement | null;

  if (!textHost) {
    return null;
  }

  const strings = getPliteTextHostStrings(textHost);
  const placement = getPliteStringCoordinatePlacement({
    event: {
      clientX: event.nativeEvent.clientX,
      clientY: event.nativeEvent.clientY,
    },
    includeInsideString: true,
    strings,
  });

  if (!placement) {
    return null;
  }

  const offset =
    placement.offset == null
      ? getPliteStringEdgeOffset({
          edge: placement.edge,
          rect: placement.rect,
          string: placement.string,
          textHost,
        })
      : getPliteStringDocumentOffset({
          offset: placement.offset,
          string: placement.string,
          textHost,
        });

  return offset == null
    ? null
    : editorRange(editor, {
        offset: Math.max(0, Math.min(target.node.text.length, offset)),
        path: target.path,
      });
};

const isClipboardEventTargetInput = ({
  event,
}: {
  event: ClipboardEvent<HTMLDivElement>;
}) => isDOMInputOrTextArea(resolveEditableEventTarget(event).target);

const preventReadOnlyClipboardDefault = ({
  editor,
  event,
  handler,
}: {
  editor: ReactRuntimeEditor;
  event: ClipboardEvent<HTMLDivElement>;
  handler?: EditablePasteHandler;
}) => {
  const { target } = resolveEditableEventTarget(event);

  if (
    ReactEditor.hasEditableTarget(editor, target) &&
    !isClipboardEventTargetInput({ event })
  ) {
    isEditableEventHandled({ event, handler });
    // native-override: block native cut/paste DOM mutations in non-writable or preview views
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return false;
};

const materializePasteTargetBoundaries = (
  editor: ReactRuntimeEditor,
  coverage: DOMCoverageSession | undefined
) => {
  if (!coverage) return;

  const rawSelection = getEditorSelection(editor);
  const ranges: Range[] = SelectionApi.isMultiRange(rawSelection)
    ? [...rawSelection.ranges]
    : (() => {
        const domRange = getSelectionDOMRange(editor, rawSelection);

        return domRange ? [domRange] : [];
      })();

  for (const range of ranges) {
    for (const boundary of coverage.getBoundariesForRange(range)) {
      if (boundary.selectionPolicy === 'materialize') {
        coverage.materializeBoundary(boundary.boundaryId, 'paste', {
          range,
        });
      }
    }
  }
};

export const applyEditableCopy = ({
  editor,
  event,
  onCopy,
}: {
  editor: ReactRuntimeEditor;
  event: ClipboardEvent<HTMLDivElement>;
  onCopy?: EditablePasteHandler;
}) => {
  const clipboardData = event.clipboardData ?? event.nativeEvent.clipboardData;
  const { target } = resolveEditableEventTarget(event);

  if (
    clipboardData &&
    ReactEditor.hasSelectableTarget(editor, target) &&
    !isEditableEventHandled({ event, handler: onCopy }) &&
    !isClipboardEventTargetInput({ event })
  ) {
    // native-override: model owns clipboardData serialization for fragments, coverage boundaries, and node selections
    event.preventDefault();
    if (writeProjectedViewSelectionClipboardData(editor, clipboardData)) {
      return;
    }

    editor.api.dom.clipboard.writeSelection(clipboardData);
  }
};

const readCutDeletedRange = (editor: AnyEditor, selection: Range) => {
  if (
    RangeApi.isCollapsed(selection) ||
    selection.anchor.root ||
    selection.focus.root
  ) {
    return null;
  }

  const removed = resolveFragmentDeletedRange(editor, selection);
  const [start, end] = RangeApi.edges(selection);

  return removed &&
    (SelectionApi.isNode(removed) ||
      !RangeApi.equals(removed, { anchor: start, focus: end }))
    ? removed
    : null;
};

export const applyEditableCut = ({
  editor,
  event,
  onCut,
  readOnly,
}: {
  editor: ReactRuntimeEditor;
  event: ClipboardEvent<HTMLDivElement>;
  onCut?: EditablePasteHandler;
  readOnly: boolean;
}): EditableClipboardResult => {
  const clipboardData = event.clipboardData ?? event.nativeEvent.clipboardData;

  if (dropsNativeEdits(editor, readOnly)) {
    preventReadOnlyClipboardDefault({ editor, event, handler: onCut });
    return clipboardResult({ command: null });
  }

  const { target } = resolveEditableEventTarget(event);

  if (
    clipboardData &&
    !readOnly &&
    ReactEditor.hasSelectableTarget(editor, target) &&
    !isEditableEventHandled({ event, handler: onCut }) &&
    !isClipboardEventTargetInput({ event })
  ) {
    // native-override: model writes clipboardData and deletes through canonical slice commands instead of raw DOM cut
    event.preventDefault();
    const viewSelection = readPliteViewSelection(editor);

    if (viewSelection && !isPliteViewSelectionCollapsed(viewSelection)) {
      const resolution = resolveProjectedSelectionTarget(editor, viewSelection);

      if (resolution.kind === 'ambiguous') {
        return clipboardResult({ command: null });
      }
      if (resolution.kind === 'stale') {
        writePliteViewSelection(editor, null);
      } else if (
        hasNonWritableAt(editor, readRuntimeSelection(editor), {
          includeReadOnly: false,
        })
      ) {
        publishNonWritableRefusal(editor, readRuntimeSelection(editor), {
          includeReadOnly: false,
        });
        return clipboardResult({ command: null });
      } else if (
        writeProjectedViewSelectionClipboardData(editor, clipboardData)
      ) {
        const command: EditableCommand = { kind: 'delete-slice' };

        applyEditableCommand({ command, editor });
        return clipboardResult({
          command,
          repair: {
            focus: true,
            kind: 'repair-caret',
            selectionSourceTransition: {
              preferModelSelection: true,
              reason: 'model-command',
              selectionSource: 'model-owned',
            },
          },
        });
      }
    }

    const rawSelection = readRuntimeSelection(editor);
    const runtime = getMountedEditableDOMRuntime(editor, event.currentTarget);
    const atomicIntervals = runtime?.getAtomicIntervals() ?? [];
    const selection =
      rawSelection && atomicIntervals.length > 0
        ? RangeApi.isRange(rawSelection) && RangeApi.isExpanded(rawSelection)
          ? expandAtomicRangeForEdit(rawSelection, atomicIntervals)
          : SelectionApi.isMultiRange(rawSelection)
            ? SelectionApi.multiRange(
                rawSelection.ranges.map((member) =>
                  RangeApi.isExpanded(member)
                    ? expandAtomicRangeForEdit(member, atomicIntervals)
                    : member
                ) as [Range, ...Range[]],
                { primaryIndex: rawSelection.primaryIndex }
              )
            : rawSelection
        : rawSelection;

    if (!selection || hasExcludedCopyBoundary(editor, selection)) {
      return clipboardResult({ command: null });
    }
    if (hasNonWritableAt(editor, selection, { includeReadOnly: false })) {
      publishNonWritableRefusal(editor, selection, { includeReadOnly: false });
      return clipboardResult({ command: null });
    }

    const collapsedVoidPath = RangeApi.isRange(selection)
      ? findCollapsedCutVoidPath(editor, selection)
      : null;
    const inlineKey = RangeApi.isRange(selection)
      ? findCutInlineKey(editor, selection)
      : null;

    const cutDeletedRange = RangeApi.isRange(selection)
      ? readCutDeletedRange(editor, selection)
      : null;
    const isNoOpHangingCut =
      cutDeletedRange !== null &&
      RangeApi.isRange(cutDeletedRange) &&
      RangeApi.isCollapsed(cutDeletedRange);

    if (
      !canCutDocumentChange(editor, selection, {
        collapsedVoidPath,
        inlineKey,
        requireDocumentChange: !isNoOpHangingCut,
      })
    ) {
      return clipboardResult({ command: null });
    }

    writeViewSelectionPart(editor, clipboardData, (view, currentSelection) => {
      if (RangeApi.isRange(selection)) {
        return (
          readCutDeletedRange(view, selection) ??
          (selection !== currentSelection ? selection : null)
        );
      }

      return selection !== currentSelection ? selection : null;
    });

    const wroteClipboardPayload = Boolean(
      clipboardData.getData('text/html') || clipboardData.getData('text/plain')
    );

    if (
      !wroteClipboardPayload &&
      !isNoOpHangingCut &&
      !SelectionApi.isNode(selection) &&
      !SelectionApi.isGrid(selection) &&
      !collapsedVoidPath
    ) {
      return clipboardResult({ command: null });
    }

    if (selection) {
      if (isModelOnlySelection(selection)) {
        const command: EditableCommand = {
          direction: 'backward',
          kind: 'delete',
        };

        cutWithAnchors(editor, clipboardData, selection, () =>
          applyEditableCommand({ command, editor })
        );

        return clipboardResult({
          command,
          repair: {
            focus: true,
            kind: 'sync-selection',
            selectionSourceTransition: {
              preferModelSelection: true,
              reason: 'model-command',
              selectionSource: 'model-owned',
            },
          },
        });
      }

      if (SelectionApi.isMultiRange(selection)) {
        const command: EditableCommand = {
          direction: 'backward',
          kind: 'delete-slice',
          selection,
        };

        applyEditableCommand({ command, editor });

        return clipboardResult({
          command,
          repair: {
            focus: true,
            kind: 'sync-selection',
            selectionSourceTransition: {
              preferModelSelection: true,
              reason: 'model-command',
              selectionSource: 'model-owned',
            },
          },
        });
      }

      if (RangeApi.isExpanded(selection)) {
        const command: EditableCommand = {
          kind: 'delete-slice',
          selection,
        };
        const start = RangeApi.start(selection);
        const startAnchor = editor.anchor(start, {
          association: 'forward',
          deletion: 'nearest',
        });
        const version = editor.read((state) => state.lastCommit()?.version);
        const removedInline = cutWithAnchors(
          editor,
          clipboardData,
          readCutDeletedRange(editor, selection) ?? selection,
          (tx) => {
            applyEditableCommand({ command, editor });

            return removeEmptiedCutInline(editor, tx, inlineKey);
          }
        );
        writePliteViewSelection(editor, null);
        const startPoint = startAnchor.release();
        const deleteRefused =
          editor.read((state) => state.lastCommit()?.version) === version;

        if (deleteRefused) {
          return clipboardResult({ command });
        }

        if (removedInline) {
          applyEditableCommand({
            command: {
              kind: 'select',
              selection: {
                anchor: removedInline,
                focus: removedInline,
              },
            },
            editor,
          });
          return clipboardResult({
            command,
            repair: {
              focus: true,
              kind: 'repair-caret',
              selectionSourceTransition: {
                preferModelSelection: true,
                reason: 'model-command',
                selectionSource: 'model-owned',
              },
            },
          });
        }

        const caret = readRuntimeSelectionRange(editor);
        const caretLeftStartBlocks =
          startPoint !== null &&
          caret !== null &&
          RangeApi.isCollapsed(caret) &&
          PathApi.common(startPoint.path, start.path).length >
            PathApi.common(caret.anchor.path, start.path).length;

        if (caretLeftStartBlocks) {
          applyEditableCommand({
            command: {
              kind: 'select',
              selection: { anchor: startPoint, focus: startPoint },
            },
            editor,
          });
        }

        return clipboardResult({
          command,
          repair: {
            focus: true,
            kind: 'repair-caret',
            selectionSourceTransition: {
              preferModelSelection: true,
              reason: 'model-command',
              selectionSource: 'model-owned',
            },
          },
        });
      }
      if (collapsedVoidPath) {
        const command: EditableCommand = { kind: 'delete-slice' };
        const { root } = selection.anchor;

        cutWithAnchors(
          editor,
          clipboardData,
          SelectionApi.nodes([collapsedVoidPath], {
            mode: 'object',
            ...(root ? { root } : {}),
          }),
          (tx) => removeCollapsedCutVoid(tx, collapsedVoidPath)
        );

        return clipboardResult({
          command,
          repair: {
            focus: true,
            kind: 'repair-caret',
            selectionSourceTransition: {
              preferModelSelection: true,
              reason: 'model-command',
              selectionSource: 'model-owned',
            },
          },
        });
      }
    }
  }

  return clipboardResult({ command: null });
};

const dragEventDocument = (
  event: Pick<DragEvent<HTMLDivElement>, 'currentTarget' | 'target'>
): Document | null => {
  if (isDOMNode(event.currentTarget)) return event.currentTarget.ownerDocument;
  if (isDOMNode(event.target)) return event.target.ownerDocument;
  return typeof document === 'undefined' ? null : document;
};

export const applyEditableDragEnd = ({
  editor,
  event,
  onDragEnd,
  readOnly,
  state,
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  onDragEnd?: EditableDragHandler;
  readOnly: boolean;
  state: EditableDragState;
}) => {
  if (
    !dropsNativeEdits(editor, readOnly) &&
    state.isDraggingInternally &&
    onDragEnd
  ) {
    shouldHandleEditorDragEvent({
      dragKind: 'dragend',
      editor,
      event,
      handler: onDragEnd,
      hasSession: true,
    });
  }

  const doc = dragEventDocument(event);
  if (doc) clearDragSession(doc, editor);
  indicateDOMDropTarget(editor, null);
};

// A repaint runs after the event, when `dataTransfer` no longer lists the
// session and the event target may have scrolled away, so it passes the
// session's payload and only the pointer coordinates.
const followDOMDropTargetOnScroll = (
  editor: ReactRuntimeEditor,
  ownerDocument: Document,
  session: DragSession,
  input: DOMDropTargetInput
) => {
  if (session.source.kind !== 'nodes') return;

  const point = { clientX: input.clientX, clientY: input.clientY };
  const options = {
    copy: copyIntentOf(input, session),
    from: session.sourceEditor,
    nodes: session.source.keys,
  };

  setDragScrollRepaint(ownerDocument, editor, () => {
    scheduleEditorDOMPhase(
      editor,
      'dom-read',
      'drag scroll repaint',
      () => {
        if (!isDragScrollRepaintActive(ownerDocument, session.id, editor)) {
          return;
        }
        indicateDOMDropTarget(
          editor,
          resolveDOMDropTarget(editor, point, options)
        );
      },
      { key: 'drag-scroll-repaint', timing: 'animation-frame' }
    );
  });
};

const resolveSessionTextDropPoint = (
  editor: ReactRuntimeEditor,
  event: DragEvent<HTMLDivElement>
) =>
  resolveTextDropRangeFromEvent(editor, event)?.anchor ??
  pointAt(editor, dropInputOf(event));

export const applyEditableDragEnter = ({
  editor,
  event,
  readOnly = false,
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  readOnly?: boolean;
}) => {
  if (event.defaultPrevented) return;

  const doc = dragEventDocument(event);
  const session = doc ? readDragSession(doc, event.dataTransfer) : null;

  if (!session?.draggedBlock) return;

  // native-override: prevent Chrome from flashing a default copy (+) dropEffect
  // on dragenter before dragover sets the resolved move/copy effect.
  event.preventDefault();
  event.dataTransfer.dropEffect = dropsNativeEdits(editor, readOnly)
    ? 'none'
    : copyIntentOf(dropInputOf(event), session)
      ? 'copy'
      : 'move';
};

export const applyEditableDragOver = ({
  editor,
  event,
  onDragOver,
  readOnly = false,
  state,
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  onDragOver?: EditableDragHandler;
  readOnly?: boolean;
  state: EditableDragState;
}): 'block' | boolean => {
  if (dropsNativeEdits(editor, readOnly)) {
    return false;
  }

  const doc = dragEventDocument(event);
  const session = doc ? readDragSession(doc, event.dataTransfer) : null;
  // The editor's own drag is never external data for a handler to claim.
  const shouldHandleDragOver = shouldHandleEditorDragEvent({
    blockDrag: !!session?.draggedBlock,
    dragKind: 'dragover',
    editor,
    event,
    handler: session ? undefined : onDragOver,
    hasSession: Boolean(session),
  });

  if (!shouldHandleDragOver) return false;

  if (session?.draggedBlock) {
    const input = dropInputOf(event);
    const target = resolveDOMDropTarget(editor, input);
    const root = editor.api.dom.root();

    indicateDOMDropTarget(editor, target);
    restDOMBlockDrag(
      editor,
      input,
      session.source.kind === 'nodes' ? session.source.keys : []
    );
    if (doc) followDOMDropTargetOnScroll(editor, doc, session, input);
    // native-override: block drags suppress the native text drop caret and control HTML5 dropEffect
    event.preventDefault();
    if (target) {
      event.dataTransfer.dropEffect = copyIntentOf(input, session)
        ? 'copy'
        : 'move';
    } else {
      event.dataTransfer.dropEffect = 'none';
    }
    if (root) {
      getDragAutoScrollTarget({
        clientX: event.clientX,
        clientY: event.clientY,
        rootElement: root,
      })?.scroll();
    }

    return 'block';
  }

  if (session && !session.draggedBlock && session.source.kind === 'text') {
    const copy = copyIntentOf(dropInputOf(event), session);
    const range = session.source.anchor.resolve();
    const dropPoint = resolveSessionTextDropPoint(editor, event);

    if (
      range &&
      !RangeApi.isCollapsed(range) &&
      dropPoint &&
      !checkTransfer(
        editor,
        {
          from: session.sourceEditor,
          range,
          to: { point: dropPoint },
        },
        copy ? 'copy' : 'move'
      ).admitted
    ) {
      // native-override: reject unadmitted text dragover in contentEditable so dropEffect stays none
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';

      return false;
    }

    event.dataTransfer.dropEffect = copy ? 'copy' : 'move';
  } else if (state.isDraggingInternally) {
    event.dataTransfer.dropEffect = copyIntentOf(dropInputOf(event), session)
      ? 'copy'
      : 'move';
  }

  // Only when the target is void, call `preventDefault` to signal
  // that drops are allowed. Editable content is droppable by
  // default, and calling `preventDefault` hides the cursor.
  const target = resolveDragTarget(
    editor,
    resolveEditableEventTarget(event).target ?? event.target
  );
  const node = target?.node;

  if (node && NodeApi.isElement(node) && editorIsVoid(editor, node)) {
    // native-override: contentEditable=false void targets reject HTML5 drops unless dragover is prevented
    event.preventDefault();
  }

  return true;
};

export const applyEditableDragStart = ({
  editor,
  event,
  onDragStart,
  readOnly,
  state,
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  onDragStart?: EditableDragHandler;
  readOnly: boolean;
  state: EditableDragState;
}) => {
  if (
    !dropsNativeEdits(editor, readOnly) &&
    shouldHandleEditorDragEvent({
      dragKind: 'dragstart',
      editor,
      event,
      handler: onDragStart,
    })
  ) {
    const doc = dragEventDocument(event);
    if (doc && isDragSessionClaimed(doc, event.dataTransfer)) {
      state.isDraggingInternally = true;

      return;
    }

    const target = resolveDragTarget(
      editor,
      resolveEditableEventTarget(event).target ?? event.target
    );

    if (!target) {
      return;
    }

    const { node, path } = target;
    const voidEntry =
      NodeApi.isElement(node) && editorIsVoid(editor, node)
        ? ([node, path] as const)
        : editorVoid(editor, { at: path, voids: true });
    let draggedBlock = false;
    let draggedRange = readRuntimeSelectionRange(editor);

    // If starting a drag on a void node, make sure it is selected
    // so that it shows up in the selection's fragment.
    if (voidEntry) {
      const [voidNode, voidPath] = voidEntry;
      const range = editorRange(editor, voidPath);
      applyEditableCommand({
        command: { kind: 'select', selection: range },
        editor,
      });
      draggedBlock =
        NodeApi.isElement(voidNode) && !editorIsInline(editor, voidNode);
      // An inline void's own range is collapsed inside its empty text and
      // starts no move session. It moves as the range between the texts that
      // sit on both of its sides when present.
      const prevPath = PathApi.hasPrevious(voidPath)
        ? PathApi.previous(voidPath)
        : null;
      const nextPath = PathApi.next(voidPath);
      const hasAdjacentTexts =
        !draggedBlock &&
        prevPath !== null &&
        Boolean(editor.read.nodes.get(prevPath)) &&
        Boolean(editor.read.nodes.get(nextPath));

      draggedRange = hasAdjacentTexts
        ? {
            anchor: editorPoint(editor, prevPath, {
              edge: 'end',
            }),
            focus: editorPoint(editor, nextPath, {
              edge: 'start',
            }),
          }
        : range;
    }

    state.isDraggingInternally = true;
    event.dataTransfer.effectAllowed = 'copyMove';

    editor.api.dom.clipboard.writeSelection(event.dataTransfer);

    const blockKey =
      voidEntry && draggedBlock ? editor.key(voidEntry[1]) : null;

    if (
      doc &&
      (blockKey || (draggedRange && RangeApi.isExpanded(draggedRange)))
    ) {
      const voidHost =
        blockKey && voidEntry
          ? editor.api.dom.resolveDOMNode(voidEntry[0])
          : null;

      beginDragSession({
        copyOnly: false,
        dataTransfer: event.dataTransfer,
        document: doc,
        draggedBlock,
        hosts: voidHost ? [voidHost] : [],
        source: blockKey
          ? { keys: [blockKey], kind: 'nodes' }
          : {
              anchor: editor.anchor(draggedRange as Range, {
                association: 'inward',
                deletion: 'drop',
              }),
              kind: 'text',
            },
        sourceEditor: editor,
      });
    }
  }
};

const applySessionDrop = ({
  editor,
  event,
  reportDrop,
  session,
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  reportDrop: (outcome: TransferOutcome) => void;
  session: DragSession;
}): EditableClipboardResult => {
  const copy = copyIntentOf(dropInputOf(event), session);
  const { transfer } = editor.api;
  const from = session.sourceEditor;
  const range =
    session.source.kind === 'text' ? session.source.anchor.resolve() : null;

  if (
    session.source.kind === 'text' &&
    (!range || RangeApi.isCollapsed(range))
  ) {
    reportDrop({ reason: 'source-missing', status: 'refused' });

    return clipboardResult({ command: null });
  }

  const payload =
    session.source.kind === 'nodes'
      ? { nodes: session.source.keys }
      : { range: range as Range };
  const dropPoint = session.draggedBlock
    ? null
    : resolveSessionTextDropPoint(editor, event);
  const resolved = session.draggedBlock
    ? resolveDOMDropTarget(editor, dropInputOf(event), {
        copy,
        from,
        ...payload,
      })
    : null;
  const to = session.draggedBlock
    ? resolved && 'key' in resolved
      ? 'side' in resolved
        ? resolved
        : { edge: resolved.edge, key: resolved.key }
      : null
    : dropPoint
      ? { point: dropPoint }
      : null;

  if (!to) {
    if (
      !copy &&
      session.source.kind === 'nodes' &&
      getEditorRuntimeOwner(from) === getEditorRuntimeOwner(editor) &&
      !from.read.view.isReadOnly()
    ) {
      const sourcePaths: Path[] = [];

      for (const key of session.source.keys) {
        const entry = from.read.nodes.get(key);

        if (entry) sourcePaths.push(entry[1]);
      }

      if (sourcePaths.length > 0) {
        const nodeSelection = SelectionApi.nodes(
          sourcePaths as [Path, ...Path[]],
          { mode: 'block' }
        );

        if (hasNonWritableAt(from, nodeSelection, { includeReadOnly: false })) {
          const found = findNonWritableBlockingKeys(from, nodeSelection, {
            includeReadOnly: false,
          });
          const fromRoot = from.read.view.root();

          publishEditorRefusal(from, {
            blockingKeys: found.length > 0 ? found : session.source.keys,
            reason: 'non-writable',
            ...(fromRoot && fromRoot !== 'main' ? { root: fromRoot } : {}),
          });
        }
      }
    }
    reportDrop({ reason: 'policy', status: 'refused' });

    return clipboardResult({ command: null });
  }

  const run = () =>
    (copy ? transfer.copy : transfer.move)({
      ...payload,
      from,
      to,
    });
  const outcome = session.draggedBlock
    ? withCollapseIndependentBlockSelection(editor, run)
    : run();

  reportDrop(outcome);
  if (outcome.status === 'refused') return clipboardResult({ command: null });

  return clipboardResult({
    command: null,
    repair: {
      focus: true,
      kind: 'repair-caret',
      selectionSourceTransition: {
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      },
    },
  });
};

export const applyEditableDrop = ({
  editor,
  event,
  onDrop,
  readOnly,
  reportDrop = () => {},
  runDrop = (drop) => drop(),
}: {
  editor: ReactRuntimeEditor;
  event: DragEvent<HTMLDivElement>;
  onDrop?: EditableDragHandler;
  readOnly: boolean;
  reportDrop?: (outcome: TransferOutcome) => void;
  runDrop?: <T>(drop: () => T) => T;
}): EditableClipboardResult => {
  indicateDOMDropTarget(editor, null);

  if (
    dropsNativeEdits(editor, readOnly) &&
    ReactEditor.hasEditableTarget(
      editor,
      resolveEditableEventTarget(event).target
    )
  ) {
    isEditableEventHandled({ event, handler: onDrop });
    // native-override: block native DOM drop mutations in non-writable or preview views
    event.preventDefault();
    event.stopPropagation();
    return clipboardResult({ command: null });
  }

  const doc = dragEventDocument(event);
  const activeSession = doc ? readDragSession(doc, event.dataTransfer) : null;

  if (
    !readOnly &&
    shouldHandleEditorDragEvent({
      blockDrag: !!activeSession?.draggedBlock,
      dragKind: 'drop',
      editor,
      event,
      handler: activeSession ? undefined : onDrop,
      hasSession: Boolean(activeSession),
    })
  ) {
    // native-override: model owns drop insertion through session transfer or domCommands.insertData
    event.preventDefault();
    const session = doc
      ? takeDragSession({
          dataTransfer: event.dataTransfer,
          document: doc,
        })
      : null;

    if (session === 'consumed') return clipboardResult({ command: null });
    if (session) {
      try {
        return applySessionDrop({
          editor,
          event,
          reportDrop,
          session,
        });
      } finally {
        settleDragSession(session);
      }
    }

    const range = ReactEditor.resolveEventRange(editor, event);

    if (!range) return clipboardResult({ command: null });
    if (hasNonWritableAt(editor, range, { includeReadOnly: false })) {
      publishNonWritableRefusal(editor, range, { includeReadOnly: false });
      return clipboardResult({ command: null });
    }

    const data = event.dataTransfer;
    const command: EditableCommand = { data, kind: 'insert-data' };
    const committed = runDrop(() =>
      editor.update((tx) => {
        if (
          !setSpeculativeTransactionSelection(editor, range, {
            requiresDocumentChange: true,
          })
        ) {
          recordDataTransferOutcome(editor, false);
          return false;
        }

        const handled = tx.command(domCommands.insertData, data);

        if (!handled) {
          recordDataTransferOutcome(editor, false);
          return false;
        }

        const changed = hasActiveTransactionDocumentChange(editor);

        if (changed) {
          tx.tags.add('semantic-command');
        }

        return changed;
      })
    );

    if (!committed) return clipboardResult({ command: null });

    return clipboardResult({
      command,
      repair: {
        focus: true,
        kind: 'repair-caret',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      },
    });
  }

  return clipboardResult({ command: null });
};

export const applyEditablePaste = ({
  editor,
  event,
  onPaste,
  readOnly,
  viewportBackedSelection,
}: {
  editor: ReactRuntimeEditor;
  event: ClipboardEvent<HTMLDivElement>;
  onPaste?: EditablePasteHandler;
  readOnly: boolean;
  viewportBackedSelection: boolean;
}): EditableClipboardResult => {
  if (dropsNativeEdits(editor, readOnly)) {
    preventReadOnlyClipboardDefault({ editor, event, handler: onPaste });
    return clipboardResult({ command: null });
  }

  const editable = ReactEditor.hasEditableTarget(
    editor,
    resolveEditableEventTarget(event).target
  );
  const canHandlePaste =
    editable && !isEditableEventHandled({ event, handler: onPaste });

  if (editable && !canHandlePaste) endCutSession(editor);

  const dispatchEditablePaste = ({
    explicitViewportBackedSelection,
    materialize,
    repair,
  }: Readonly<{
    explicitViewportBackedSelection?: false;
    materialize: boolean;
    repair: EditableClipboardResult['repair'];
  }>): EditableClipboardResult => {
    // native-override: model-only/multi-range/virtualized selections and non-beforeinput paste fallbacks require model clipboard dispatch
    event.preventDefault();
    if (materialize) {
      materializePasteTargetBoundaries(
        editor,
        getMountedEditableDOMRuntime(editor, event.currentTarget)?.domCoverage
      );
    }

    const command: EditableCommand = {
      data: event.clipboardData,
      kind: 'insert-data',
    };

    applyEditableCommand({ command, editor });

    return clipboardResult({
      command,
      ...(explicitViewportBackedSelection === undefined
        ? {}
        : { explicitViewportBackedSelection }),
      repair,
    });
  };

  const currentSelection = readRuntimeSelection(editor);

  if (
    canHandlePaste &&
    event.clipboardData &&
    (isModelOnlySelection(currentSelection) ||
      SelectionApi.isMultiRange(currentSelection))
  ) {
    // native-override: model-only and multi-range selections have no single native DOM text range for beforeinput paste handling
    return dispatchEditablePaste({
      materialize: SelectionApi.isMultiRange(currentSelection),
      repair: {
        focus: true,
        kind: 'repair-caret',
        selectionSourceTransition: {
          preferModelSelection: true,
          reason: 'model-command',
          selectionSource: 'model-owned',
        },
      },
    });
  }

  if (viewportBackedSelection && event.clipboardData && canHandlePaste) {
    // native-override: virtualized viewport-backed selections span unmounted DOM and cannot use native beforeinput paste
    return dispatchEditablePaste({
      explicitViewportBackedSelection: false,
      materialize: true,
      repair: { kind: 'repair-caret' },
    });
  }

  if (
    canHandlePaste &&
    (!supportsDOMBeforeInput(event) ||
      hasClipboardFiles(event.clipboardData) ||
      isPlainTextOnlyPaste(event.nativeEvent) ||
      isWebKitDOMHost(event))
  ) {
    // COMPAT: Certain browsers don't support the `beforeinput` event, so we
    // fall back to React's `onPaste` here instead.
    // COMPAT: Firefox, Chrome and Safari don't emit `beforeinput` events
    // when "paste without formatting" is used, so fallback. (2020/02/20)
    // COMPAT: Safari InputEvents generated by pasting won't include
    // application/x-editor-fragment items, so use the
    // ClipboardEvent here. (2023/03/15)
    // native-override: browsers without beforeinput, plain-paste, file paste, or WebKit fragment MIME require paste fallback
    return dispatchEditablePaste({
      materialize: true,
      repair: { kind: 'repair-caret' },
    });
  }

  return clipboardResult({ command: null });
};
