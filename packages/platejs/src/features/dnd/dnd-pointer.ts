import {
  type Descendant,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Transaction,
  nodeKey,
  selectionGet,
  sliceReplace,
  textInsertAt,
  valueGet,
} from '../../core';
import { inputStages } from '../../core/input-stages';
import {
  ATTR_NODE,
  ATTR_WIDGET_KEY,
  getAttr,
  hasAttr,
} from '../../dom/dom-tree';
import { isClipboardNode } from '../../dom/html-clipboard';
import {
  selectionRoot,
  stripReviewMarks,
  moveCaret,
  comparePoints,
  orderedSelectionPoints,
  isCollapsedSelection,
  findFirstLeafPath,
  findEnclosingBlockEl,
  isInlineTypeName,
  isInsideNestedEditorRoot,
} from '../../dom/input-helpers';
import { type FeatureStage, inputFeatures } from '../../dom/input/features';
import type {
  PendingBottomPaddingClick,
  RichAutoScrollState,
  RichDragDropCtx,
} from '../../dom/input/handler-types';
import type {
  InputPointerDragContext,
  InputPointerState,
  InputPointerDragController,
} from '../../dom/input/pointer-types';
import type { PointerMount, Transfer } from '../../dom/input/transfer';
import { rangeForClick } from '../../dom/pointer';
import { FORM_CONTROL_TAGS } from '../../dom/selection-writes';
import type { EditorDomElement } from '../../dom/types';
import { mountClipboard } from '../../html/browser-platform';
import { attachDragRuntime } from './browser/drag-runtime';
import {
  beginDragSession,
  endActiveDragSession,
  isCopyModifierActive,
  readActiveDragSession,
} from './browser/drag-session';
import { markDragging } from './browser/drag-session-runtime';
import {
  handleObjectBlockPointerDown,
  handleTrailingInlinePointerDown,
  extendDragOntoBlockVoid as runExtendDragOntoBlockVoid,
  handlePointerMoveEdgeScroll,
  handlePointerUpDocRich,
  resolveCaretPointFromCoordsRich,
  handleTripleClickRich,
  objectArrow,
  captureBottomPaddingPointerDown as runCaptureBottomPaddingPointerDown,
} from './dnd-gestures';
import {
  relocateDraggedTextRich,
  handleDropTextRich,
  handleDragOverTextRich,
  insertDroppedRichPayload,
} from './dnd-input';

export const pointerInputSlots = inputStages<FeatureStage>(
  { feature: 'mountClipboard', intent: mountClipboard },
  { feature: 'mountPointer', intent: mountPointer },
  { feature: 'objectArrow', intent: objectArrow }
);

export const dndInputSlots = {
  ...pointerInputSlots,
  dragRuntime: attachDragRuntime,
};

/** Attach the block and file drag controller before the first pointer event. */
export function dragRuntime() {
  return { dragRuntime: attachDragRuntime };
}

function mountPointer(m: PointerMount): Transfer {
  const { editor, editable, doc } = m;
  const { schema } = editor.state;
  const ps: InputPointerState = {
    lastDragClientX: 0,
    lastDragClientY: 0,
    pointerDownDragAnchor: null,
    pointerDownInEditable: false,
    pointerDownSelectedObject: false,
    pointerUpSelectionSyncTimer: null,
    sawMarqueeDuringPointer: false,
  };

  const pointer = createInputPointerDragController({
    ...m,
    ps,
    getAttr,
    FORM_TAGS: FORM_CONTROL_TAGS,
    // oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
    LEGACY_PL_FRAGMENT_MIME: 'application/x-plite-fragment',
    applyClampedSelection: (a, b) => {
      editor.tx((tx) => tx.setSelection(m.range(a, b)), {
        origin: 'dom:selection',
        save: false,
      });
      m.syncSelectionToDOM(undefined, true);
    },
    clearProgrammaticExportGuard: () => m.setCachedDomSel(null, 0, null, 0),
    isCodeBlockType: (t) => !!schema.getElementSlicePolicy?.(t).plainText,
    isHardForeignTarget: (target) =>
      m.isForeign(target) || !!isInsideNestedEditorRoot(editable, target),
  });
  return {
    listeners: [
      [editable, 'pointerdown', pointer.onPointerDownCaptureEditable, true],
      [editable, 'mousedown', pointer.onPointerDownEditable],
      [editable, 'dragstart', pointer.onDragStart],
      [editable, 'dragover', pointer.onDragOverText],
      [editable, 'dragleave', pointer.onDragLeaveEditable],
      [editable, 'dragend', pointer.onDragEndText],
      [editable, 'drop', pointer.onDropText],
      [doc, 'pointerdown', pointer.onPointerDownDoc],
      [doc, 'mousedown', pointer.onPointerDownDoc],
      [doc, 'pointermove', pointer.onPointerMoveDoc],
      [doc, 'pointerup', pointer.onPointerUpDoc],
      [doc, 'mouseup', pointer.onPointerUpDoc],
    ],
    isPointerPressed: () => ps.pointerDownInEditable,
    onSessionSwapped: pointer.onSessionSwapped,
    destroy: pointer.destroy,
  };
}

function createInputPointerDragController(
  ctx: InputPointerDragContext
): InputPointerDragController {
  const {
    clearProgrammaticExportGuard,
    commitCollapsedSelection,
    doc,
    editable,
    editor,
    findEnclosingVoidPath,
    foreignSurfaces,
    fromDOMPoint,
    getActiveSelection,
    getBlock,
    getSelectionHintIdx,
    inEditable,
    isForeignClipboardTarget,
    isVoidBlock,
    ps,
    readNode,
    root,
    runTx,
    getSelectionClaims,
    syncSelectionToDOM,
  } = ctx;

  const INTERACTIVE_TAGS = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'LABEL',
    'OPTION',
    'SELECT',
    'SUMMARY',
    'TEXTAREA',
  ]);
  const findClickableVoidTarget = (
    target: EventTarget | null
  ): EditorDomElement | null => {
    if (!isClipboardNode(doc, target) || !inEditable(target)) return null;
    if (foreignSurfaces.contains(target)) return null;
    if (isInsideNestedEditorRoot(editable, target)) return null;
    let cur: Node | null = target;
    let foundVoid: EditorDomElement | null = null;
    while (cur && cur !== editable) {
      if (cur.nodeType === 1) {
        const el = cur as EditorDomElement;
        if (
          hasAttr(el, 'data-foreign-surface') ||
          foreignSurfaces.contains(el)
        ) {
          return null;
        }
        if (hasAttr(el, 'data-editor-root')) return null;
        if (!foundVoid) {
          if (
            INTERACTIVE_TAGS.has(el.tagName) ||
            getAttr(el, 'role') === 'button'
          ) {
            return null;
          }
          const ce = getAttr(el, 'contenteditable')?.toLowerCase();
          if (ce === 'true' || ce === '' || ce === 'plaintext-only') {
            return null;
          }
        }
        if (getAttr(el, 'data-editor-void') === 'true') {
          foundVoid = el;
        }
      }
      cur = cur.parentNode;
    }
    return foundVoid;
  };
  const findPathByKeyInNode = (
    node: Descendant,
    targetKey: string,
    prefix: Path
  ): Path | null => {
    const k = nodeKey(editor, node, root);
    if (k !== null && String(k) === targetKey) return prefix;
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        const hit = findPathByKeyInNode(node.children[i], targetKey, [
          ...prefix,
          i,
        ]);
        if (hit) return hit;
      }
    }
    return null;
  };
  const readNodeKeyAttr = (el: Element | null): string | null =>
    el
      ? (getAttr(el, 'data-editor-node-key') ??
        getAttr(el, 'data-node-key') ??
        getAttr(el, ATTR_WIDGET_KEY))
      : null;
  const resolveVoidElementPath = (voidEl: EditorDomElement): Path | null => {
    const blockEl = findEnclosingBlockEl(
      editable,
      voidEl,
      getSelectionHintIdx()
    );
    if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
    const blockIdx = blockEl.__edBlockIdx;
    const blockNode = getBlock(blockIdx);
    if (!blockNode || !isElementNode(blockNode)) return null;
    if (voidEl === blockEl || isVoidBlock(blockNode)) return [blockIdx];
    const sel = '[data-widget-key],[data-editor-node-key],[data-node-key]';
    const anc = voidEl.closest<EditorDomElement>(sel);
    for (const key of [
      readNodeKeyAttr(voidEl),
      anc && anc !== blockEl && blockEl.contains(anc)
        ? readNodeKeyAttr(anc)
        : null,
      readNodeKeyAttr(voidEl.querySelector<EditorDomElement>(sel)),
    ]) {
      if (key) {
        const byKey = findPathByKeyInNode(blockNode, key, [blockIdx]);
        if (byKey) return byKey;
      }
    }
    return null;
  };

  const dragState: {
    text: {
      readonly boundEpoch: number;
      readonly boundSession: object;
      readonly from: Point;
      readonly slicePayload?: {
        readonly content: readonly Descendant[];
        readonly openEnd: number;
        readonly openStart: number;
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      };
      readonly text: string;
      readonly to: Point;
    } | null;
    block: {
      readonly boundEpoch: number;
      readonly boundSession: object;
      readonly fromIdx: number;
    } | null;
  } = { text: null, block: null };
  const autoScrollState: RichAutoScrollState = {
    direction: 0,
    lastTime: 0,
    rafId: null,
    remainder: 0,
  };

  const stopDragAutoScroll = () => {
    if (autoScrollState.rafId !== null) {
      doc.defaultView?.cancelAnimationFrame?.(autoScrollState.rafId);
      autoScrollState.rafId = null;
    }
    autoScrollState.direction = 0;
    autoScrollState.lastTime = 0;
    autoScrollState.remainder = 0;
  };

  const isDraggableBlockTarget = (target: EventTarget | null): boolean => {
    if (!doc.defaultView || !(target instanceof doc.defaultView.Element)) {
      return false;
    }
    return Boolean(
      (target as EditorDomElement).draggable ||
      target.getAttribute('draggable') === 'true' ||
      target.hasAttribute('data-drag-handle') ||
      target.closest('[draggable="true"],[data-drag-handle]')
    );
  };

  const resolveCaretPointFromCoords = (x: number, y: number): Point | null =>
    resolveCaretPointFromCoordsRich(ctx, x, y);

  const clearDropCursor = () => {
    editable.querySelector('[data-editor-drop-cursor]')?.remove();
  };

  const findEnclosingVoidEl = (
    target: EventTarget | null
  ): EditorDomElement | null => {
    if (!isClipboardNode(doc, target) || !inEditable(target)) return null;
    if (isInsideNestedEditorRoot(editable, target)) return null;
    const startEl =
      target.nodeType === 1
        ? (target as EditorDomElement)
        : target.parentElement;
    if (!startEl) return null;
    const closestVoid = (element: Element | null) => {
      const match = element?.closest<EditorDomElement>(
        '[data-editor-void="true"]'
      );
      return match &&
        inEditable(match) &&
        !isInsideNestedEditorRoot(editable, match)
        ? match
        : null;
    };
    const voidEl = closestVoid(startEl);
    if (voidEl) return closestVoid(voidEl.parentElement) ?? voidEl;
    let cur: EditorDomElement | null = startEl;
    while (cur && cur !== editable) {
      if (
        hasAttr(cur, ATTR_WIDGET_KEY) ||
        getAttr(cur, ATTR_NODE) === 'element'
      ) {
        const p = resolveVoidElementPath(cur);
        const n = p ? readNode(p) : null;
        if (n && isElementNode(n) && isVoidBlock(n)) {
          return cur;
        }
        break;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const getRichDragDropCtx = (): RichDragDropCtx => ({
    ...ctx,
    findEnclosingVoidEl,
    resolveCaretPointFromCoords,
    resolveVoidElementPath,
  });

  const STANDARD_DRAG_TYPES = new Set(
    'text/plain text/html text/uri-list Files application/x-editor-fragment application/x-editor-slice application/x-slate-fragment'.split(
      ' '
    )
  );
  const hasCustomDragPayload = (dt: DataTransfer | null | undefined): boolean =>
    Boolean(
      dt?.types &&
      Array.from(dt.types).some(
        (t) => !STANDARD_DRAG_TYPES.has(t) && t !== ctx.LEGACY_PL_FRAGMENT_MIME
      )
    );

  const allowCopyMove = (event: DragEvent) => {
    try {
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove';
    } catch {
      // The browser may restrict DataTransfer writes.
    }
  };

  let pointerDownWasCollapsed = false;
  let pointerDownX = 0;
  let pointerDownY = 0;

  const setBlockDrag = (fromIdx: number) => {
    const boundSession = editor.getSession();
    dragState.block = { boundEpoch: boundSession.epoch, boundSession, fromIdx };
  };

  const onDragStart = (
    rawEvent: Event,
    preCapturedTarget?: EventTarget | null
  ) => {
    const rawTarget =
      preCapturedTarget ?? rawEvent.composedPath?.()[0] ?? rawEvent.target;
    if (
      !isClipboardNode(doc, rawTarget) ||
      !inEditable(rawTarget) ||
      isInsideNestedEditorRoot(editable, rawTarget)
    ) {
      return;
    }
    if (ctx.isReadOnly() || rawEvent.defaultPrevented) return;
    const rawTargetEl =
      doc.defaultView && rawTarget instanceof doc.defaultView.HTMLElement
        ? rawTarget
        : rawTarget.parentElement;
    const isFormTarget = Boolean(
      rawTargetEl &&
      (ctx.FORM_TAGS.has(rawTargetEl.tagName) ||
        rawTargetEl.closest('input, textarea, select'))
    );
    const voidEl = !isFormTarget ? findEnclosingVoidEl(rawTarget) : null;
    if (
      ps.pointerDownInEditable &&
      pointerDownWasCollapsed &&
      !voidEl &&
      !rawTargetEl?.closest('[draggable="true"],[data-drag-handle]') &&
      !readActiveDragSession(doc)
    ) {
      // native-override: cancel browser text drag when dragging a selection from a collapsed press.
      rawEvent.preventDefault();
      return;
    }
    pendingDraggableInlineVoidClick = null;
    ps.pointerDownInEditable = false;
    // Respect sessions already opened by explicit `startEditorDrag(editor, event, { node })`.
    if (readActiveDragSession(doc)) return;
    const event = rawEvent as DragEvent;
    if (hasCustomDragPayload(event.dataTransfer)) return;
    if (voidEl) {
      // The browser only allows writing the drag payload during dragstart.
      const path = resolveVoidElementPath(voidEl);
      const node = path && readNode(path);
      if (path && node && isElementNode(node)) {
        const inline = isInlineTypeName(node.type, ctx.isSchemaInline);
        if (
          (path.length < 2 || !inline) &&
          isForeignClipboardTarget(rawTarget)
        ) {
          return;
        }
        const content = [stripReviewMarks(node)];
        const roots = ctx.collectReferencedRoots(
          content,
          valueGet(editor).roots
        );
        const slicePayload = {
          content,
          openEnd: 0,
          openStart: 0,
          ...(roots ? { roots } : {}),
        };
        const dt = event.dataTransfer;
        ctx.writeSliceToClipboardData(dt, slicePayload);
        allowCopyMove(event);
        dragState.text = null;
        dragState.block = null;
        if (path.length < 2 || !inline) {
          if (path.length === 1 && !inline) setBlockDrag(path[0]);
          return;
        }
        const plainText =
          (typeof node.label === 'string' && node.label) ||
          (typeof node.value === 'string' && node.value) ||
          (voidEl.textContent ?? '').replaceAll('\uFEFF', '').trim();
        try {
          if (plainText) dt?.setData('text/plain', plainText);
        } catch {
          // The browser may restrict DataTransfer writes.
        }
        const key = nodeKey(editor, node, root);
        moveCaret(ctx, {
          offset: 0,
          path: findFirstLeafPath(node.children, path),
        });
        // Keep native selectionchange from overwriting the source saved for undo.
        syncSelectionToDOM();
        beginDragSession({
          dataTransfer: dt,
          document: doc,
          draggedElements: [voidEl],
          fragment: dt?.getData('application/x-editor-fragment') ?? null,
          html: dt?.getData('text/html') ?? '',
          kind: 'inline-void',
          markDragging,
          nodeKeys: key === null ? [] : [key],
          plainText,
          slicePayload,
          sourceEditable: editable,
          sourceEditor: editor,
          sourceRoot: root,
        });
        return;
      }
    }
    if (isForeignClipboardTarget(rawTarget)) return;
    const rawSel = selectionGet(editor);
    if (
      rawSel?.kind === 'node' &&
      rawSel.paths.length > 0 &&
      selectionRoot(rawSel) === root &&
      ctx.writeCopyPayloadToClipboard(event.dataTransfer)
    ) {
      allowCopyMove(event);
      dragState.text = null;
      if (rawSel.paths.length === 1 && rawSel.paths[0].length === 1) {
        setBlockDrag(rawSel.paths[0][0]);
      } else {
        dragState.block = null;
      }
      return;
    }
    dragState.block = null;
    const activeSel = getActiveSelection();
    if (
      activeSel &&
      !isCollapsedSelection(activeSel) &&
      !isDraggableBlockTarget(rawTarget)
    ) {
      const copySlice = ctx.extractCopySlice();
      if (
        copySlice &&
        ctx.writeSliceToClipboardData(event.dataTransfer, copySlice)
      ) {
        const [from, to] = orderedSelectionPoints(activeSel);
        const curSession = editor.getSession();
        const plainText = event.dataTransfer?.getData('text/plain') ?? '';
        const dtHtml = event.dataTransfer?.getData('text/html') ?? '';
        const dtFrag =
          event.dataTransfer?.getData('application/x-editor-fragment') ?? null;
        allowCopyMove(event);
        dragState.text = {
          boundEpoch: curSession.epoch,
          boundSession: curSession,
          from,
          slicePayload: copySlice,
          text: plainText,
          to,
        };
        beginDragSession({
          dataTransfer: event.dataTransfer,
          document: doc,
          fragment: dtFrag,
          html: dtHtml,
          kind: 'text',
          plainText,
          slicePayload: copySlice,
          sourceEditable: editable,
          sourceEditor: editor,
          sourceRoot: root,
          textRange: { from, to },
        });
      }
      return;
    }
    dragState.text = null;
    ctx.options.dragSession?.handleDragStart(event);
  };

  const showDropCursor = (target: EditorDomElement, event: DragEvent) => {
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      clearDropCursor();
      return;
    }
    const box = editable.getBoundingClientRect();
    const sx =
      editable.offsetWidth && box.width ? box.width / editable.offsetWidth : 1;
    const sy =
      editable.offsetHeight && box.height
        ? box.height / editable.offsetHeight
        : 1;
    const inline = getAttr(target, 'data-editor-inline') === 'true';
    const x =
      inline && event.clientX > rect.left + rect.width / 2
        ? rect.right
        : rect.left;
    const y =
      !inline && event.clientY > rect.top + rect.height / 2
        ? rect.bottom
        : rect.top;
    let cursor = editable.querySelector<EditorDomElement>(
      '[data-editor-drop-cursor]'
    );
    if (!cursor) {
      cursor = doc.createElement('span');
      cursor.setAttribute('aria-hidden', 'true');
      cursor.contentEditable = 'false';
      cursor.dataset.editorDropCursor = 'true';
      cursor.dataset.editorRootChromeIgnore = 'true';
      cursor.style.cssText =
        'position:absolute;display:block;margin:0;pointer-events:none;background:#2563eb;border-radius:2px;z-index:2';
      editable.appendChild(cursor);
    }
    cursor.style.left = `${(x - box.left - (inline ? 1 : 0)) / sx + editable.scrollLeft - editable.clientLeft}px`;
    cursor.style.top = `${(y - box.top - (inline ? 0 : 1)) / sy + editable.scrollTop - editable.clientTop}px`;
    cursor.style.width = `${(inline ? 2 : rect.width) / sx}px`;
    cursor.style.height = `${(inline ? rect.height : 2) / sy}px`;
  };

  const onDragOverText = (rawEvent: Event) => {
    handleDragOverTextRich(ctx, rawEvent, dragHelpers);
  };

  const setDropEffectSafe = (event: DragEvent) => {
    try {
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = isCopyModifierActive(doc, event)
          ? 'copy'
          : 'move';
      }
    } catch {
      // Ignore DataTransfer restrictions.
    }
  };

  const clampDropPoint = (tx: Transaction, { path, offset }: Point): Point => {
    const leaf = getNodeAtDoc(tx.getValue(), path, root);
    return {
      offset:
        leaf && isTextNode(leaf)
          ? Math.max(0, Math.min(offset, leaf.text.length))
          : offset,
      path,
    };
  };

  const insertDropText = (
    tx: Transaction,
    { path, offset }: Point,
    text: string
  ) => {
    textInsertAt(tx, { offset, path }, text, root);
    commitCollapsedSelection(tx, { offset: offset + text.length, path });
  };

  const focusAndSync = () => {
    editable.focus({ preventScroll: true });
    syncSelectionToDOM();
  };

  const insertPlainTextAtDrop = (dropPt: Point, rawText: string) => {
    const normalized = rawText.replace(/\r\n?/g, '\n');
    runTx(
      (tx) => {
        insertDropText(tx, clampDropPoint(tx, dropPt), normalized);
      },
      'dom:drag-drop',
      false
    );
    focusAndSync();
  };

  const insertDroppedFragmentOrText = (
    dt: DataTransfer | null | undefined,
    dropPt: Point
  ): boolean => {
    if (!dt) return false;
    const html = dt.getData('text/html') ?? '';
    const text = dt.getData('text/plain') ?? '';
    const builtInSlice = ctx.decodeBuiltInClipboardSlice(dt, html);
    if (builtInSlice) {
      editor.tx(
        (tx) => {
          commitCollapsedSelection(tx, dropPt);
          sliceReplace(
            tx,
            builtInSlice,
            root !== undefined ? { root } : undefined
          );
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      focusAndSync();
      return true;
    }
    if (insertDroppedRichPayload(ctx, dt, html, text, dropPt)) {
      return true;
    }
    if (text) {
      insertPlainTextAtDrop(dropPt, text);
      return true;
    }
    return false;
  };

  const relocateDraggedText = (
    from: Point,
    to: Point,
    dropPt: Point,
    draggedSlice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    } | null,
    movedText: string
  ) => {
    if (comparePoints(dropPt, from) >= 0 && comparePoints(dropPt, to) <= 0) {
      return;
    }
    if (!draggedSlice && !movedText) return;
    relocateDraggedTextRich(ctx, from, to, dropPt, draggedSlice, movedText);
  };

  const dragHelpers = {
    dragState,
    clearDropCursor,
    findEnclosingVoidEl,
    getRichDragDropCtx,
    showDropCursor,
    insertDroppedFragmentOrText,
    insertPlainTextAtDrop,
    relocateDraggedText,
    resolveCaretPointFromCoords,
    setDropEffectSafe,
  };

  const onDropText = (rawEvent: Event) => {
    handleDropTextRich(ctx, rawEvent, dragHelpers);
  };

  const resetPointerSelection = () => {
    if (ps.pointerUpSelectionSyncTimer !== null) {
      clearTimeout(ps.pointerUpSelectionSyncTimer);
      ps.pointerUpSelectionSyncTimer = null;
    }
    ps.pointerDownSelectedObject = false;
  };

  const clearPendingDrag = () => {
    pendingBottomPaddingClick = null;
    pendingDraggableInlineVoidClick = null;
    clearDropCursor();
  };

  const onDragEndText = () => {
    dragState.text = null;
    dragState.block = null;
    resetPointerSelection();
    clearPendingDrag();
    endActiveDragSession(doc);
  };

  const onDragLeaveEditable = (rawEvent: Event) => {
    const event = rawEvent as DragEvent;
    const related = event.relatedTarget;
    if (!isClipboardNode(doc, related) || !editable.contains(related)) {
      clearDropCursor();
    }
  };

  const TRAILING_CLICK_DRAG_DISTANCE = 4;
  let pendingBottomPaddingClick: PendingBottomPaddingClick | null = null;
  const captureBottomPaddingPointerDown = (
    event: Event
  ): PendingBottomPaddingClick =>
    runCaptureBottomPaddingPointerDown(ctx, event) ?? {
      eligible: false,
    };
  const onPointerDownCaptureEditable = (event: Event) => {
    getSelectionClaims()?.onPointerDown();
    pendingBottomPaddingClick = captureBottomPaddingPointerDown(event);
  };
  let pendingDraggableInlineVoidClick: EditorDomElement | null = null;
  const clickableVoid = (target: EventTarget | null) => {
    const targetEl = findClickableVoidTarget(target);
    if (!targetEl) return null;
    const voidPath = resolveVoidElementPath(targetEl);
    if (!voidPath) return null;
    const node = readNode(voidPath);
    if (!node || !isElementNode(node)) return null;
    const draggable =
      isInlineTypeName(node.type, ctx.isSchemaInline) &&
      (targetEl.getAttribute('draggable') === 'true' ||
        (doc.defaultView &&
          target instanceof doc.defaultView.Element &&
          target.closest('[draggable="true"]')));
    return { draggable, node, targetEl, voidPath };
  };
  const onPointerDownEditable = (event: Event) => {
    if (ctx.isHardForeignTarget(event.target)) return;
    if (
      editable.hasAttribute('data-editor-marquee-active') ||
      (event.defaultPrevented && event.target === editable)
    ) {
      ps.sawMarqueeDuringPointer = true;
      pendingBottomPaddingClick = { eligible: false };
      if (!event.defaultPrevented && (event as MouseEvent).button === 0) {
        inputFeatures(editor).table?.handleTableSidePaddingPointerDown(
          ctx,
          event,
          event as MouseEvent
        );
      }
      return;
    }
    ctx.setLastInteractedEditable(editable);
    const mouseEv = event as MouseEvent;
    getSelectionClaims()?.onMouseDown();
    clearProgrammaticExportGuard();
    resetPointerSelection();
    if (pendingBottomPaddingClick === null) {
      pendingBottomPaddingClick = captureBottomPaddingPointerDown(event);
    } else if (event.defaultPrevented) {
      pendingBottomPaddingClick = { eligible: false };
    }
    pendingDraggableInlineVoidClick = null;
    if (
      mouseEv.button === 0 &&
      mouseEv.detail >= 3 &&
      handleTripleClickRich(ctx, mouseEv, resolveCaretPointFromCoords)
    ) {
      return;
    }
    if (
      mouseEv.button === 2 &&
      inputFeatures(editor).handleCodeBlockPointerDown?.(ctx, event, mouseEv)
    ) {
      return;
    }
    if (mouseEv.button === 0) {
      if (handleObjectBlockPointerDown(ctx, mouseEv, resolveVoidElementPath)) {
        return;
      }
      const hit = clickableVoid(event.target);
      if (hit) {
        const { draggable, targetEl, node, voidPath } = hit;
        if (draggable) {
          pendingDraggableInlineVoidClick = targetEl;
          return;
        }
        const targetPt: Point = {
          offset: 0,
          path: findFirstLeafPath(node.children, voidPath),
        };
        ps.pointerDownInEditable = true;
        moveCaret(ctx, targetPt);
        if (!ctx.isReadOnly()) {
          // native-override: clicking void block edge places model caret and focuses editable without native void selection
          mouseEv.preventDefault();
          focusAndSync();
        } else {
          editable.focus({ preventScroll: true });
        }
        return;
      }
      if (
        inputFeatures(editor).handleCodeBlockPointerDown?.(ctx, event, mouseEv)
      ) {
        return;
      }
      if (
        inputFeatures(editor).table?.handleTableSidePaddingPointerDown(
          ctx,
          event,
          mouseEv
        )
      ) {
        return;
      }
      if (handleTrailingInlinePointerDown(ctx, event, mouseEv)) {
        return;
      }
    }

    const isShiftPointerDown = Boolean(mouseEv.shiftKey);
    if (!isShiftPointerDown) {
      (
        editable as EditorDomElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
    }
    ps.pointerDownInEditable = true;
    pointerDownWasCollapsed = false;
    pointerDownX = mouseEv.clientX;
    pointerDownY = mouseEv.clientY;
    const rawTarget = event.target as {
      readonly closest?: (s: string) => unknown;
      readonly isContentEditable?: boolean;
      readonly nodeType?: number;
      readonly parentElement?: {
        readonly closest?: (s: string) => unknown;
        readonly isContentEditable?: boolean;
      } | null;
    } | null;
    const targetEl =
      rawTarget?.nodeType === 1 ? rawTarget : rawTarget?.parentElement;
    const chromeMatch = targetEl?.closest?.(
      'button,[data-editor-drag-handle],[draggable="true"]'
    );
    const nodeCtor = doc.defaultView?.Node;
    const isNonEditableChrome = Boolean(
      targetEl &&
      (!targetEl.isContentEditable ||
        (nodeCtor &&
          chromeMatch instanceof nodeCtor &&
          chromeMatch !== editable &&
          editable.contains(chromeMatch)))
    );
    if (mouseEv.button === 0 && !mouseEv.shiftKey) {
      const existingSel = getActiveSelection();
      const downPt = isNonEditableChrome
        ? null
        : (resolveCaretPointFromCoords(mouseEv.clientX, mouseEv.clientY) ??
          (isClipboardNode(doc, event.target)
            ? fromDOMPoint(
                editable,
                getBlock,
                event.target,
                0,
                getSelectionHintIdx()
              )
            : null));
      ps.pointerDownDragAnchor =
        downPt && !findEnclosingVoidPath(downPt.path) ? downPt : null;
      const isTouchPointer = (event as PointerEvent).pointerType === 'touch';
      const insideExisting = Boolean(
        existingSel &&
        !isCollapsedSelection(existingSel) &&
        downPt &&
        (() => {
          const [a, b] = orderedSelectionPoints(existingSel);
          return comparePoints(downPt, a) >= 0 && comparePoints(downPt, b) <= 0;
        })()
      );
      pointerDownWasCollapsed =
        !isNonEditableChrome &&
        !isTouchPointer &&
        mouseEv.detail <= 1 &&
        !insideExisting;
      if (
        mouseEv.detail === 2 &&
        !mouseEv.ctrlKey &&
        !mouseEv.metaKey &&
        !mouseEv.altKey &&
        ps.pointerDownDragAnchor
      ) {
        const parentNode = readNode(ps.pointerDownDragAnchor.path.slice(0, -1));
        if (
          parentNode &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, ctx.isSchemaInline)
        ) {
          const clicked = rangeForClick(
            editor,
            ps.pointerDownDragAnchor,
            2,
            root
          );
          if (!isCollapsedSelection(clicked)) {
            // native-override: select the double-clicked word cleanly inside inline links.
            mouseEv.preventDefault();
            editable.focus({ preventScroll: true });
            ctx.applyClampedSelection(clicked.anchor, clicked.focus);
            return;
          }
        }
      }
      if (!mouseEv.ctrlKey && downPt) {
        const curSelNow = selectionGet(editor);
        if (
          (curSelNow?.kind === 'grid' ||
            (curSelNow?.kind === 'node' && ps.pointerDownDragAnchor)) &&
          selectionRoot(curSelNow) === root
        ) {
          moveCaret(ctx, downPt);
        }
      }
    } else if (mouseEv.shiftKey) {
      const existingSel = getActiveSelection();
      ps.pointerDownDragAnchor =
        existingSel && !findEnclosingVoidPath(existingSel.anchor.path)
          ? existingSel.anchor
          : null;
    }
  };
  const extendDragOntoBlockVoid = (rawEvent: Event): boolean =>
    runExtendDragOntoBlockVoid(ctx, rawEvent) ?? false;
  const onPointerDownDoc = () => {
    clearProgrammaticExportGuard();
  };
  const onPointerMoveDoc = (rawEvent: Event) => {
    if (editable.hasAttribute('data-editor-marquee-active')) {
      ps.sawMarqueeDuringPointer = true;
      pendingBottomPaddingClick = { eligible: false };
      stopDragAutoScroll();
      return;
    }
    if (pendingBottomPaddingClick?.eligible) {
      const mEv = rawEvent as MouseEvent;
      if (
        Math.max(
          Math.abs(mEv.clientX - pendingBottomPaddingClick.x),
          Math.abs(mEv.clientY - pendingBottomPaddingClick.y)
        ) >= TRAILING_CLICK_DRAG_DISTANCE
      ) {
        pendingBottomPaddingClick = { eligible: false };
      }
    }
    if (!ps.pointerDownInEditable || !ps.pointerDownDragAnchor) return;
    const mouseEv = rawEvent as MouseEvent;
    if ((mouseEv.buttons & 1) === 0) {
      stopDragAutoScroll();
      return;
    }
    ps.lastDragClientX = mouseEv.clientX;
    ps.lastDragClientY = mouseEv.clientY;
    if (
      pointerDownWasCollapsed &&
      !dragState.text &&
      !dragState.block &&
      !readActiveDragSession(doc) &&
      !editable.hasAttribute('data-editor-has-dragging') &&
      selectionGet(editor)?.kind !== 'grid' &&
      Math.max(
        Math.abs(mouseEv.clientX - pointerDownX),
        Math.abs(mouseEv.clientY - pointerDownY)
      ) >= 3
    ) {
      const movePt = resolveCaretPointFromCoords(
        mouseEv.clientX,
        mouseEv.clientY
      );
      if (
        movePt &&
        !findEnclosingVoidPath(movePt.path) &&
        comparePoints(movePt, ps.pointerDownDragAnchor) !== 0
      ) {
        ctx.applyClampedSelection(ps.pointerDownDragAnchor, movePt);
      }
    }
    extendDragOntoBlockVoid(rawEvent);
    handlePointerMoveEdgeScroll(
      Object.assign(
        {
          resolveCaretPointFromCoords,
          state: autoScrollState,
          stopDragAutoScroll,
        },
        ctx
      )
    );
  };
  const onPointerUpDoc = (rawEvent: Event) => {
    handlePointerUpDocRich(ctx, rawEvent, {
      hasActiveDrag: () =>
        Boolean(
          dragState.text || dragState.block || readActiveDragSession(doc)
        ),
      resolveVoidElementPath,
      stopDragAutoScroll,
      takePendingInlineVoid: () => {
        const v = pendingDraggableInlineVoidClick;
        pendingDraggableInlineVoidClick = null;
        return v;
      },
      takePendingPadding: () => {
        const p = pendingBottomPaddingClick;
        pendingBottomPaddingClick = null;
        return p;
      },
    });
  };

  const resetDragState = () => {
    stopDragAutoScroll();
    clearPendingDrag();
    dragState.text = null;
    dragState.block = null;
  };

  return {
    destroy: resetDragState,
    onDragEndText,
    onDragLeaveEditable,
    onDragOverText,
    onDragStart,
    onDropText,
    onPointerDownCaptureEditable,
    onPointerDownDoc,
    onPointerDownEditable,
    onPointerMoveDoc,
    onPointerUpDoc,
    onSessionSwapped: resetDragState,
    stopDragAutoScroll,
  };
}
