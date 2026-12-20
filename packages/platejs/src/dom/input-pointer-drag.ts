import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextSelection,
  type Transaction,
} from '../core';
import { ATTR_NODE, ATTR_WIDGET_KEY, getAttr, hasAttr } from './dom-tree';
import { DRAGGING_ATTR } from './drag-registry';
import {
  beginDragSession,
  endActiveDragSession,
  isCopyModifierActive,
  readActiveDragSession,
  readMatchingDragSession,
  recordDragOverCoordinates,
  resolveDropCoordinates,
} from './drag-session';
import {
  selectionRoot,
  stripReviewMarks,
  moveCaret,
  comparePoints,
  orderedSelectionPoints,
  isCollapsedSelection,
  findFirstLeafPath,
  findLastLeafPoint,
  findEnclosingBlockEl,
  isInlineTypeName,
  isInsideNestedEditorRoot,
} from './input-helpers';
import {
  ensureDomRichModule,
  getDomRichModule,
  type PendingBottomPaddingClick,
  type RichAutoScrollState,
} from './input-rich-registry';
import { getDomTableModule } from './input-table-registry';
import type { ViewSelectionClaims } from './selection-claims';
import type {
  DOMSyncTrack,
  EditorDomElement,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
} from './types';

export interface InputPointerState {
  allowVirtualizedPointerUp: boolean;
  focusNonTextGuardUntil: number;
  hasDragClientPos: boolean;
  lastDragClientX: number;
  lastDragClientY: number;
  lastExportedCollapsedModelPt: Point | null;
  objectSelectPointerEvent: Event | null;
  pendingKeyNavClamp: {
    readonly anchor: Point;
    readonly memberIdx: number;
    readonly shiftKey: boolean;
  } | null;
  pointerAnchorMemberIdx: number | null;
  pointerDownDragAnchor: Point | null;
  pointerDownInDoc: boolean;
  pointerDownInEditable: boolean;
  pointerDownSelectedObject: boolean;
  pointerDownShiftKey: boolean;
  pointerDownTableAnchor: Point | null;
  pointerUpSelectionSync: boolean;
  pointerUpSelectionSyncTimer: ReturnType<typeof setTimeout> | null;
  sawMarqueeDuringPointer: boolean;
  suppressSelectionSync: boolean;
  touchPointerDownInEditable: boolean;
  touchPointerResetTimer: ReturnType<typeof setTimeout> | null;
  tripleClickedBlockPath: Path | null;
}

export interface InputPointerDragContext {
  readonly FORM_TAGS: ReadonlySet<string>;
  readonly LEGACY_PL_FRAGMENT_MIME: string;
  readonly applyClampedSelection: (anchor: Point, focus: Point) => void;
  readonly clearPendingKeyboardCaretScroll: () => void;
  readonly clearProgrammaticExportGuard: () => void;
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitObjectNodeSelection: (
    tx: Transaction,
    blockPath: Path
  ) => void;
  readonly compLease: { readonly active: boolean };
  readonly decodeBuiltInClipboardSlice: (
    clipboardData: DataTransfer | null | undefined,
    html?: string
  ) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly records?: Readonly<Record<string, unknown>>;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly decodeBuiltInClipboardSlicePayload: (raw: string) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly records?: Readonly<Record<string, unknown>>;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly deleteSelectedRange: (
    tx: Transaction,
    sel: TextSelection,
    root?: string,
    isTableCellNode?: (node: Descendant | null) => boolean,
    isTableGridNode?: (node: Descendant | null) => boolean,
    isSchemaInline?: (type: string) => boolean,
    isVoidType?: (type: string) => boolean,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly editor: Editor;
  readonly editorSupportsRichHtml: () => boolean;
  readonly extractCopySlice: () => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly findEnclosingBlockEl: (
    editable: HTMLElement,
    node: Node,
    hintIdx?: number
  ) => EditorDomElement | null;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly fromDOMPoint: (
    editable: HTMLElement,
    getBlock: (index: number) => Descendant | null,
    domNode: Node,
    domOffset: number,
    hintIdx?: number
  ) => Point | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getAttr: (el: Element, name: string) => string | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly getUploadSubmitFn: () =>
    | ((files: File[] | FileList, opts?: Record<string, unknown>) => unknown)
    | null;
  readonly inEditable: (node: Node) => boolean;
  readonly isCodeBlockType: (type: string) => boolean;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly isHardForeignTarget: (target: EventTarget | null) => boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly isObjectBlock: (node: Descendant | null | undefined) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isSessionBound: (session: object | null, epoch: number) => boolean;
  readonly isSetRoot: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly isVoidType: (type: string) => boolean;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly options: {
    readonly dragRuntime?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
    readonly scrollContainer?: HTMLElement | null;
  };
  readonly ps: InputPointerState;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly root: string | undefined;
  readonly runInputRules: (
    caretAfter: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => Commit | null;
  readonly getSelectionClaims: () => ViewSelectionClaims | null;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  readonly setLastInteractedEditable: (el: HTMLElement | null) => void;
  readonly slotView: MountedBlockSlotView;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly withRoot: (pt: Point) => Point;
  readonly writeCopyPayloadToClipboard: (
    clipboardData: DataTransfer | null
  ) => boolean;
  readonly writeSliceToClipboardData: (
    dt: DataTransfer | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => boolean;
}

export interface InputPointerDragController {
  readonly destroy: () => void;
  readonly onDragEndText: () => void;
  readonly onDragLeaveEditable: (rawEvent: Event) => void;
  readonly onDragOverText: (rawEvent: Event) => void;
  readonly onDragStart: (
    rawEvent: Event,
    preCapturedTarget?: EventTarget | null
  ) => void;
  readonly onDropText: (rawEvent: Event) => void;
  readonly onPointerDownCaptureEditable: (event: Event) => void;
  readonly onPointerDownDoc: (rawEvent: Event) => void;
  readonly onPointerDownEditable: (event: Event) => void;
  readonly onPointerMoveDoc: (rawEvent: Event) => void;
  readonly onPointerUpDoc: (rawEvent: Event) => void;
  readonly onSessionSwapped: () => void;
  readonly stopDragAutoScroll: () => void;
}

export function createInputPointerDragController(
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
  ): HTMLElement | null => {
    if (!(target instanceof Node) || !inEditable(target)) return null;
    if (foreignSurfaces.contains(target)) return null;
    if (isInsideNestedEditorRoot(editable, target)) return null;
    let cur: Node | null = target;
    let foundVoid: HTMLElement | null = null;
    while (cur && cur !== editable) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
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
    const k = editor.read.key(node, root);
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
  const resolveVoidElementPath = (voidEl: HTMLElement): Path | null => {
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
    const anc = voidEl.closest<HTMLElement>(sel);
    for (const key of [
      readNodeKeyAttr(voidEl),
      anc && anc !== blockEl && blockEl.contains(anc)
        ? readNodeKeyAttr(anc)
        : null,
      readNodeKeyAttr(voidEl.querySelector<HTMLElement>(sel)),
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
      globalThis.cancelAnimationFrame?.(autoScrollState.rafId);
      autoScrollState.rafId = null;
    }
    autoScrollState.direction = 0;
    autoScrollState.lastTime = 0;
    autoScrollState.remainder = 0;
  };

  const isDraggableBlockTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return Boolean(
      (target as HTMLElement).draggable ||
      target.getAttribute('draggable') === 'true' ||
      target.hasAttribute('data-drag-handle') ||
      target.closest('[draggable="true"],[data-drag-handle]')
    );
  };

  const resolveCaretPointFromCoords = (x: number, y: number): Point | null => {
    const rich = getDomRichModule();
    if (rich) return rich.resolveCaretPointFromCoordsRich(ctx, x, y);
    const docAny = doc as unknown as {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    let domNode: Node | null = null;
    let domOff = 0;
    if (typeof docAny.caretRangeFromPoint === 'function') {
      const r = docAny.caretRangeFromPoint(x, y);
      if (r) {
        domNode = r.startContainer;
        domOff = r.startOffset;
      }
    } else if (typeof docAny.caretPositionFromPoint === 'function') {
      const p = docAny.caretPositionFromPoint(x, y);
      if (p) {
        domNode = p.offsetNode;
        domOff = p.offset;
      }
    }
    if (domNode && inEditable(domNode)) {
      const resolved = fromDOMPoint(
        editable,
        getBlock,
        domNode,
        domOff,
        getSelectionHintIdx()
      );
      if (resolved) return resolved;
    }
    const blockCount = editor.read.blockCount(root);
    if (blockCount > 0) {
      const lastBlock = getBlock(blockCount - 1);
      if (lastBlock && isElementNode(lastBlock)) {
        return findLastLeafPoint(lastBlock, [blockCount - 1]);
      }
    }
    return null;
  };

  const clearDropCursor = () => {
    editable.querySelector('[data-editor-drop-cursor]')?.remove();
  };

  const findEnclosingVoidEl = (
    target: EventTarget | null
  ): HTMLElement | null => {
    if (!(target instanceof Node) || !inEditable(target)) return null;
    if (isInsideNestedEditorRoot(editable, target)) return null;
    const startEl =
      target.nodeType === 1 ? (target as HTMLElement) : target.parentElement;
    if (!startEl) return null;
    const closestVoid = (element: Element | null) => {
      const match = element?.closest<HTMLElement>('[data-editor-void="true"]');
      return match &&
        inEditable(match) &&
        !isInsideNestedEditorRoot(editable, match)
        ? match
        : null;
    };
    const voidEl = closestVoid(startEl);
    if (voidEl) return closestVoid(voidEl.parentElement) ?? voidEl;
    let cur: HTMLElement | null = startEl;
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

  const getRichDragDropCtx = () =>
    Object.assign(
      {
        findEnclosingVoidEl,
        resolveCaretPointFromCoords,
        resolveVoidElementPath,
      },
      ctx
    ) as unknown as import('./input-rich-registry').RichDragDropCtx;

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
      !(rawTarget instanceof Node) ||
      !inEditable(rawTarget) ||
      isInsideNestedEditorRoot(editable, rawTarget)
    ) {
      return;
    }
    if (ctx.isReadOnly() || rawEvent.defaultPrevented) return;
    pendingDraggableInlineVoidClick = null;
    ps.pointerDownInEditable = false;
    // Respect sessions already opened by explicit `editor.api.dom.drag.start(event, { node })`.
    if (readActiveDragSession(doc)) return;
    const event = rawEvent as DragEvent;
    if (hasCustomDragPayload(event.dataTransfer)) return;
    const rawTargetEl =
      rawTarget instanceof HTMLElement ? rawTarget : rawTarget.parentElement;
    const isFormTarget = Boolean(
      rawTargetEl &&
      (ctx.FORM_TAGS.has(rawTargetEl.tagName) ||
        rawTargetEl.closest('input, textarea, select'))
    );
    const voidEl = !isFormTarget ? findEnclosingVoidEl(rawTarget) : null;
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
          editor.read.value().roots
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
        const key = editor.read.key(node, root);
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
          markDragging:
            getDomRichModule()?.markDragging ??
            ((elements) => {
              voidEl.setAttribute(DRAGGING_ATTR, 'true');
              return elements;
            }),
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
    const rawSel = editor.read.selection();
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
    ctx.options.dragRuntime?.handleDragStart(event);
  };

  const showDropCursor = (target: HTMLElement, event: DragEvent) => {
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
    let cursor = editable.querySelector<HTMLElement>(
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
    const rich = getDomRichModule();
    if (rich) {
      rich.handleDragOverTextRich(ctx, rawEvent, dragHelpers);
      return;
    }
    if (ctx.isReadOnly()) return;
    const event = rawEvent as DragEvent;
    const activeSession = readMatchingDragSession(doc, event.dataTransfer);
    const target = findEnclosingVoidEl(event.target);
    if (
      !target &&
      activeSession?.kind !== 'inline-void' &&
      isForeignClipboardTarget(rawEvent.target)
    ) {
      return;
    }
    recordDragOverCoordinates(doc, event);
    if (activeSession?.kind === 'block') return;
    if (target) {
      // native-override: accept void drops and paint the cursor before rich input loads
      event.preventDefault();
      showDropCursor(target, event);
    }
    if (activeSession || dragState.text) {
      // native-override: allow drop target during active internal editor text drag session
      event.preventDefault();
      setDropEffectSafe(event);
      return;
    }
    const types = event.dataTransfer?.types ?? [];
    if (
      types.includes('text/plain') ||
      types.includes('text/html') ||
      types.includes('application/x-editor-fragment')
    ) {
      // native-override: allow dropping plain text, HTML, or editor fragments into editable
      event.preventDefault();
    }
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
    tx.insertText(path, offset, text, root);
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
          tx.slice.replace(
            builtInSlice,
            root !== undefined ? { root } : undefined
          );
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      focusAndSync();
      return true;
    }
    if (
      getDomRichModule()?.insertDroppedRichPayload(ctx, dt, html, text, dropPt)
    ) {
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
    const rich = getDomRichModule();
    if (rich) {
      rich.relocateDraggedTextRich(
        ctx,
        from,
        to,
        dropPt,
        draggedSlice,
        movedText
      );
      return;
    }
    runTx(
      (tx) => {
        const sel: TextSelection = {
          anchor: from,
          focus: to,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        };
        let targetPt = dropPt;
        if (
          comparePoints(dropPt, to) > 0 &&
          pathEquals(from.path, to.path) &&
          pathEquals(dropPt.path, from.path)
        ) {
          targetPt = {
            offset: dropPt.offset - (to.offset - from.offset),
            path: dropPt.path,
          };
        }
        ctx.deleteSelectionInTx(tx, sel, 'delete');
        const safeTargetPt = clampDropPoint(tx, targetPt);
        if (draggedSlice && draggedSlice.content.length > 0) {
          commitCollapsedSelection(tx, safeTargetPt);
          tx.slice.replace(
            draggedSlice,
            root !== undefined ? { root } : undefined
          );
        } else if (movedText) {
          insertDropText(tx, safeTargetPt, movedText);
        }
      },
      'dom:drag-text',
      false
    );
    syncSelectionToDOM();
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
    const rich = getDomRichModule();
    if (rich) {
      rich.handleDropTextRich(ctx, rawEvent, dragHelpers);
      return;
    }
    clearDropCursor();
    const event = rawEvent as DragEvent;
    if (event.defaultPrevented || ctx.isReadOnly()) return;
    const activeSession = readMatchingDragSession(doc, event.dataTransfer);
    if (activeSession?.kind === 'block') return;
    const coords = resolveDropCoordinates(doc, editable, event);
    if (activeSession?.kind === 'inline-void') {
      // native-override: keep the drop bound to its original document while loading rich input
      event.preventDefault();
      const session = editor.getSession();
      const { epoch } = session;
      const version = editor.read.docVersion();
      endActiveDragSession(doc);
      void ensureDomRichModule().then((mod) => {
        if (
          editable.isConnected &&
          ctx.isSessionBound(session, epoch) &&
          editor.read.docVersion() === version &&
          !readActiveDragSession(doc)
        ) {
          mod?.handleInlineVoidDrop(
            getRichDragDropCtx(),
            rawEvent,
            event,
            activeSession,
            coords
          );
        }
      });
      return;
    }
    if (isForeignClipboardTarget(rawEvent.target)) return;
    const dropPt = resolveCaretPointFromCoords(coords.clientX, coords.clientY);
    if (activeSession?.kind === 'text') {
      dragState.text = null;
      endActiveDragSession(doc);
      if (!dropPt) return;
      // native-override: apply dropped internal text drag via model transaction instead of DOM
      event.preventDefault();
      if (
        activeSession.sourceEditor === editor &&
        activeSession.sourceRoot === root &&
        !isCopyModifierActive(doc, event) &&
        activeSession.textRange
      ) {
        relocateDraggedText(
          activeSession.textRange.from,
          activeSession.textRange.to,
          dropPt,
          activeSession.slicePayload ?? null,
          event.dataTransfer?.getData('text/plain') || activeSession.plainText
        );
        return;
      }
      if (
        !insertDroppedFragmentOrText(event.dataTransfer, dropPt) &&
        activeSession.plainText
      ) {
        insertPlainTextAtDrop(dropPt, activeSession.plainText);
      }
      return;
    }
    const drag = dragState.text;
    dragState.text = null;
    if (
      drag &&
      dropPt &&
      ctx.isSessionBound(drag.boundSession, drag.boundEpoch)
    ) {
      // native-override: relocate active dragged text range through model transaction instead of DOM
      event.preventDefault();
      relocateDraggedText(
        drag.from,
        drag.to,
        dropPt,
        drag.slicePayload ?? null,
        event.dataTransfer?.getData('text/plain') || drag.text
      );
      return;
    }
    if (dropPt && insertDroppedFragmentOrText(event.dataTransfer, dropPt)) {
      // native-override: insert dropped fragment or plain text via model transaction instead of DOM
      event.preventDefault();
    }
  };

  const resetPointerSelection = () => {
    if (ps.pointerUpSelectionSyncTimer !== null) {
      clearTimeout(ps.pointerUpSelectionSyncTimer);
      ps.pointerUpSelectionSyncTimer = null;
    }
    ps.pointerUpSelectionSync = false;
    ps.allowVirtualizedPointerUp = false;
    ps.hasDragClientPos = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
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
    if (!related || !(related instanceof Node) || !editable.contains(related)) {
      clearDropCursor();
    }
  };

  const TRAILING_CLICK_DRAG_DISTANCE = 4;
  let pendingBottomPaddingClick: PendingBottomPaddingClick | null = null;
  const captureBottomPaddingPointerDown = (
    event: Event
  ): PendingBottomPaddingClick =>
    getDomRichModule()?.captureBottomPaddingPointerDown(ctx, event) ?? {
      eligible: false,
    };
  const onPointerDownCaptureEditable = (event: Event) => {
    pendingBottomPaddingClick = captureBottomPaddingPointerDown(event);
  };
  let pendingDraggableInlineVoidClick: {
    readonly targetEl: HTMLElement;
    readonly voidPath: Path;
  } | null = null;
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
        (target instanceof Element && target.closest('[draggable="true"]')));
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
      return;
    }
    ctx.setLastInteractedEditable(editable);
    const pointerDown = event.type === 'pointerdown';
    const mouseDown = event.type === 'mousedown';
    const mouseEv = event as MouseEvent;
    if (pointerDown) {
      getSelectionClaims()?.onPointerDown();
    } else if (mouseDown) {
      getSelectionClaims()?.onMouseDown();
    }
    ps.lastExportedCollapsedModelPt = null;
    ctx.clearPendingKeyboardCaretScroll();
    clearProgrammaticExportGuard();
    resetPointerSelection();
    if (mouseDown && pendingBottomPaddingClick === null) {
      pendingBottomPaddingClick = captureBottomPaddingPointerDown(event);
    } else if ((pointerDown || mouseDown) && event.defaultPrevented) {
      pendingBottomPaddingClick = { eligible: false };
    }
    if (pointerDown && mouseEv.button === 0) {
      pendingDraggableInlineVoidClick = null;
      if (clickableVoid(event.target)?.draggable) return;
    }
    if (mouseDown) {
      if (
        mouseEv.button === 0 &&
        mouseEv.detail >= 3 &&
        getDomRichModule()?.handleTripleClickRich(
          ctx,
          mouseEv,
          resolveCaretPointFromCoords
        )
      ) {
        return;
      }
      if (
        mouseEv.button === 2 &&
        getDomRichModule()?.handleCodeBlockPointerDown(ctx, event, mouseEv)
      ) {
        return;
      }
      if (mouseEv.button === 0) {
        ps.tripleClickedBlockPath = null;
        if (
          getDomRichModule()?.handleObjectBlockPointerDown(
            ctx,
            event,
            mouseEv,
            resolveVoidElementPath
          )
        ) {
          return;
        }
        const hit = clickableVoid(event.target);
        if (hit) {
          const { draggable, targetEl, node, voidPath } = hit;
          if (draggable) {
            pendingDraggableInlineVoidClick = { targetEl, voidPath };
            return;
          }
          const targetPt: Point = {
            offset: 0,
            path: findFirstLeafPath(node.children, voidPath),
          };
          ps.pointerDownInEditable = true;
          ps.pendingKeyNavClamp = null;
          ps.focusNonTextGuardUntil = 0;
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
          getDomRichModule()?.handleCodeBlockPointerDown(ctx, event, mouseEv)
        ) {
          return;
        }
        if (
          getDomTableModule()?.handleTableSidePaddingPointerDown(
            ctx,
            event,
            mouseEv
          )
        ) {
          return;
        }
        if (
          getDomRichModule()?.handleTrailingInlinePointerDown(
            ctx,
            event,
            mouseEv
          )
        ) {
          return;
        }
      }
    }
    if (ctx.isForeign(event.target)) return;
    const isShiftPointerDown = Boolean(mouseEv.shiftKey);
    ps.pointerDownShiftKey = isShiftPointerDown;
    if (!isShiftPointerDown) {
      (
        editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
    }
    const isTouchPointerDown =
      pointerDown && (event as PointerEvent).pointerType === 'touch';
    if (isTouchPointerDown) {
      ps.touchPointerDownInEditable = true;
      if (ps.touchPointerResetTimer !== null) {
        clearTimeout(ps.touchPointerResetTimer);
        ps.touchPointerResetTimer = null;
      }
    } else {
      ps.pointerDownInEditable = true;
    }
    ps.pendingKeyNavClamp = null;
    ps.focusNonTextGuardUntil = 0;
    if (
      (pointerDown || mouseDown) &&
      mouseEv.button === 0 &&
      !mouseEv.shiftKey
    ) {
      if (mouseEv.detail < 3) {
        ps.tripleClickedBlockPath = null;
      }
      const downPt =
        resolveCaretPointFromCoords(mouseEv.clientX, mouseEv.clientY) ??
        (event.target instanceof Node
          ? fromDOMPoint(
              editable,
              getBlock,
              event.target,
              0,
              getSelectionHintIdx()
            )
          : null);
      ps.pointerDownTableAnchor =
        downPt && ctx.findEnclosingTableCellPath(downPt.path) ? downPt : null;
      ps.pointerDownDragAnchor =
        downPt && !findEnclosingVoidPath(downPt.path) ? downPt : null;
      if (mouseDown && !mouseEv.ctrlKey && downPt) {
        const curSelNow = editor.read.selection();
        if (curSelNow?.kind === 'grid' && selectionRoot(curSelNow) === root) {
          moveCaret(ctx, downPt);
        }
      }
    } else if (mouseEv.shiftKey) {
      ps.pointerDownTableAnchor = null;
      ps.tripleClickedBlockPath = null;
      const existingSel = getActiveSelection();
      ps.pointerDownDragAnchor =
        existingSel && !findEnclosingVoidPath(existingSel.anchor.path)
          ? existingSel.anchor
          : null;
    }
    const blockEl =
      event.target instanceof Node
        ? findEnclosingBlockEl(editable, event.target, getSelectionHintIdx())
        : null;
    ps.pointerAnchorMemberIdx =
      blockEl && typeof blockEl.__edBlockIdx === 'number'
        ? blockEl.__edBlockIdx
        : null;
  };
  const extendDragOntoBlockVoid = (rawEvent: Event): boolean =>
    getDomRichModule()?.extendDragOntoBlockVoid(ctx, rawEvent) ?? false;
  const onPointerDownDoc = (rawEvent: Event) => {
    ps.pointerDownInDoc = true;
    ps.pendingKeyNavClamp = null;
    if (rawEvent !== ps.objectSelectPointerEvent) {
      ps.focusNonTextGuardUntil = 0;
    }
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
    ps.hasDragClientPos = true;
    extendDragOntoBlockVoid(rawEvent);
    const rich = getDomRichModule();
    if (rich) {
      rich.handlePointerMoveEdgeScroll(
        Object.assign(
          {
            resolveCaretPointFromCoords,
            state: autoScrollState,
            stopDragAutoScroll,
          },
          ctx
        )
      );
    } else {
      void ensureDomRichModule();
    }
  };
  const onPointerUpDoc = (rawEvent: Event) => {
    const rich = getDomRichModule();
    if (rich) {
      rich.handlePointerUpDocRich(ctx, rawEvent, {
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
      return;
    }
    stopDragAutoScroll();
    const wasDown = ps.pointerDownInEditable;
    ps.pointerDownInEditable = false;
    ps.pointerDownInDoc = false;
    ps.pointerDownDragAnchor = null;
    ps.pointerDownTableAnchor = null;
    ps.pointerDownShiftKey = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    if (wasDown && !ctx.compLease.active) ctx.onSelectionChange();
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
