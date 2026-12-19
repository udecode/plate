import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  type Point,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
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
  readonly ATTR_NODE: string;
  readonly ATTR_WIDGET_KEY: string;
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
  readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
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
  readonly editor: Editor;
  readonly editorSupportsRichHtml: () => boolean;
  readonly extractCopySlice: () => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly extractSingleUrlMatchingHtml: (
    html: string,
    plain: string
  ) => string | null;
  readonly findEnclosingBlockEl: (
    editable: HTMLElement,
    node: Node,
    hintIdx?: number
  ) => EditorDomElement | null;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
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
  readonly hasAttr: (el: Element, name: string) => boolean;
  readonly inEditable: (node: Node) => boolean;
  readonly isCodeBlockType: (type: string) => boolean;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isDestroyed: () => boolean;
  readonly isElOrWidgetDom: (el: Element) => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly isHardForeignTarget: (target: EventTarget | null) => boolean;
  readonly isInlineTypeName: (
    type: string,
    isSchemaInline: (t: string) => boolean
  ) => boolean;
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
  readonly sameTextMarks: (a: TextNode, b: TextNode) => boolean;
  readonly selectionClaims: ViewSelectionClaims;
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
    ATTR_NODE,
    ATTR_WIDGET_KEY,
    FORM_TAGS,
    LEGACY_PL_FRAGMENT_MIME,
    clearPendingKeyboardCaretScroll,
    clearProgrammaticExportGuard,
    commitCollapsedSelection,
    compLease,
    comparePoints,
    decodeBuiltInClipboardSlice,
    deleteSelectionInTx,
    doc,
    editable,
    editor,
    extractCopySlice,
    findEnclosingBlockEl,
    findEnclosingTableCellPath,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    foreignSurfaces,
    fromDOMPoint,
    getActiveSelection,
    getAttr,
    getBlock,
    getSelectionHintIdx,
    hasAttr,
    inEditable,
    isCodeBlockType,
    isCollapsedSelection,
    isForeign,
    isForeignClipboardTarget,
    isHardForeignTarget,
    isInlineTypeName,
    isInsideNestedEditorRoot,
    isSchemaInline,
    isSessionBound,
    isSetRoot,
    isVoidBlock,
    onSelectionChange,
    options,
    ps,
    readNode,
    root,
    runTx,
    selectionClaims,
    slotView,
    syncSelectionToDOM,
    withRoot,
    writeCopyPayloadToClipboard,
    writeSliceToClipboardData,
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
          if (getAttr(el, 'data-editor-void') === 'true') {
            foundVoid = el;
          }
        } else if (getAttr(el, 'data-editor-void') === 'true') {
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
    prefix: Path,
    targetEditor: Editor = editor,
    targetRoot: string | undefined = root
  ): Path | null => {
    const k = targetEditor.read.key(node, targetRoot);
    if (k !== null && String(k) === targetKey) return prefix;
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        const hit = findPathByKeyInNode(
          node.children[i],
          targetKey,
          [...prefix, i],
          targetEditor,
          targetRoot
        );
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

  let activeTextDrag: {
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
  } | null = null;
  let activeVoidBlockDrag: {
    readonly boundEpoch: number;
    readonly boundSession: object;
    readonly fromIdx: number;
  } | null = null;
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

  const resolveCodeBlockLineClickPoint = (
    x: number,
    y: number,
    blockIdx: number,
    blockNode: ElementNode
  ): Point | null => {
    if (!isCodeBlockType(blockNode.type)) return null;
    const rich = getDomRichModule();
    if (!rich) {
      void ensureDomRichModule();
      return null;
    }
    return rich.resolveCodeBlockLineClickPoint({
      blockIdx,
      blockNode,
      doc,
      getBlock,
      isCodeBlockType,
      slotView,
      x,
      y,
    });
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

  const updateDropCursor = (
    targetEl: HTMLElement | null,
    clientX: number,
    clientY: number
  ) => {
    if (!targetEl) {
      clearDropCursor();
      return;
    }
    const rich = getDomRichModule();
    if (!rich) {
      void ensureDomRichModule();
      return;
    }
    rich.updateDropCursor({
      clearDropCursor,
      clientX,
      clientY,
      doc,
      editable,
      getAttr,
      targetEl,
    });
  };

  const findEnclosingVoidEl = (
    target: EventTarget | null
  ): HTMLElement | null => {
    if (!(target instanceof Node) || !inEditable(target)) return null;
    if (isInsideNestedEditorRoot(editable, target)) return null;
    const startEl =
      target.nodeType === 1 ? (target as HTMLElement) : target.parentElement;
    if (!startEl) return null;
    let voidEl = startEl.closest<HTMLElement>('[data-editor-void="true"]');
    if (
      voidEl &&
      inEditable(voidEl) &&
      !isInsideNestedEditorRoot(editable, voidEl)
    ) {
      const parentVoid = voidEl.parentElement?.closest<HTMLElement>(
        '[data-editor-void="true"]'
      );
      if (
        parentVoid &&
        inEditable(parentVoid) &&
        !isInsideNestedEditorRoot(editable, parentVoid)
      ) {
        voidEl = parentVoid;
      }
      return voidEl;
    }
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

  const findPathByNodeKeyInRoot = (
    targetEditor: Editor,
    targetKey: NodeKey,
    targetRoot: string | undefined
  ): Path | null => {
    const keyStr = String(targetKey);
    const kids = targetEditor.read.children(targetRoot);
    for (let i = 0; i < kids.length; i += 1) {
      const hit = findPathByKeyInNode(
        kids[i],
        keyStr,
        [i],
        targetEditor,
        targetRoot
      );
      if (hit) return hit;
    }
    return null;
  };

  const getRichDragDropCtx = () =>
    Object.assign(
      {
        findEnclosingVoidEl,
        findPathByNodeKeyInRoot: (
          targetEditor: Editor,
          key: unknown,
          targetRoot: string | undefined
        ) => findPathByNodeKeyInRoot(targetEditor, key as NodeKey, targetRoot),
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
        (t) => !STANDARD_DRAG_TYPES.has(t) && t !== LEGACY_PL_FRAGMENT_MIME
      )
    );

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
      (FORM_TAGS.has(rawTargetEl.tagName) ||
        rawTargetEl.closest('input, textarea, select'))
    );
    const voidEl = !isFormTarget ? findEnclosingVoidEl(rawTarget) : null;
    if (!voidEl && isForeignClipboardTarget(rawTarget)) return;
    if (voidEl) {
      const rich = getDomRichModule();
      if (
        rich?.handleVoidDragStart(
          getRichDragDropCtx(),
          event,
          rawTarget,
          voidEl,
          (vDrag) => {
            activeTextDrag = null;
            activeVoidBlockDrag = vDrag;
          }
        )
      ) {
        return;
      }
    }
    const rawSel = editor.read.selection();
    if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
      const rawSelRoot =
        'root' in rawSel && typeof rawSel.root === 'string'
          ? rawSel.root === 'main'
            ? undefined
            : rawSel.root
          : undefined;
      if (
        rawSelRoot === root &&
        writeCopyPayloadToClipboard(event.dataTransfer)
      ) {
        try {
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'copyMove';
          }
        } catch {
          // Ignore environments disallowing effectAllowed writes.
        }
        activeTextDrag = null;
        if (rawSel.paths.length === 1 && rawSel.paths[0].length === 1) {
          const curSession = editor.getSession();
          activeVoidBlockDrag = {
            boundEpoch: curSession.epoch,
            boundSession: curSession,
            fromIdx: rawSel.paths[0][0],
          };
        } else {
          activeVoidBlockDrag = null;
        }
        return;
      }
    }
    activeVoidBlockDrag = null;
    const activeSel = getActiveSelection();
    if (
      activeSel &&
      !isCollapsedSelection(activeSel) &&
      !isDraggableBlockTarget(rawTarget)
    ) {
      const copySlice = extractCopySlice();
      if (
        copySlice &&
        writeSliceToClipboardData(event.dataTransfer, copySlice)
      ) {
        const [from, to] =
          comparePoints(activeSel.anchor, activeSel.focus) <= 0
            ? [activeSel.anchor, activeSel.focus]
            : [activeSel.focus, activeSel.anchor];
        const curSession = editor.getSession();
        const plainText = event.dataTransfer?.getData('text/plain') ?? '';
        const dtHtml = event.dataTransfer?.getData('text/html') ?? '';
        const dtFrag =
          event.dataTransfer?.getData('application/x-editor-fragment') ?? null;
        try {
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'copyMove';
          }
        } catch {
          // Ignore DataTransfer restrictions.
        }
        activeTextDrag = {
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
    activeTextDrag = null;
    options.dragRuntime?.handleDragStart(event);
  };

  const getDragHelpers = () => ({
    clearActiveTextDrag: () => {
      activeTextDrag = null;
    },
    clearActiveVoidBlockDrag: () => {
      activeVoidBlockDrag = null;
    },
    clearDropCursor,
    findEnclosingVoidEl,
    getActiveTextDrag: () => activeTextDrag,
    getActiveVoidBlockDrag: () => activeVoidBlockDrag,
    getRichDragDropCtx,
    insertDroppedFragmentOrText,
    insertPlainTextAtDrop,
    readMatchingDragSession,
    recordDragOverCoordinates,
    relocateDraggedText,
    resolveCaretPointFromCoords,
    resolveDropCoordinates,
    setDropEffectSafe,
    takeActiveTextDrag: () => {
      const d = activeTextDrag;
      activeTextDrag = null;
      return d;
    },
    takeActiveVoidBlockDrag: () => {
      const d = activeVoidBlockDrag;
      activeVoidBlockDrag = null;
      return d;
    },
    updateDropCursor,
  });

  const onDragOverText = (rawEvent: Event) => {
    const rich = getDomRichModule();
    if (rich) {
      rich.handleDragOverTextRich(ctx, rawEvent, getDragHelpers());
      return;
    }
    if (ctx.isReadOnly() || isForeignClipboardTarget(rawEvent.target)) return;
    const event = rawEvent as DragEvent;
    const activeSession = readMatchingDragSession(doc, event.dataTransfer);
    recordDragOverCoordinates(doc, event);
    if (activeSession?.kind === 'block') return;
    if (activeSession?.kind === 'text' || activeTextDrag) {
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

  const insertPlainTextAtDrop = (dropPt: Point, rawText: string) => {
    const normalized = rawText.replace(/\r\n?/g, '\n');
    runTx(
      (tx) => {
        const targetLeaf = getNodeAtDoc(tx.getValue(), dropPt.path, root);
        const safeOffset =
          targetLeaf && isTextNode(targetLeaf)
            ? Math.max(0, Math.min(dropPt.offset, targetLeaf.text.length))
            : dropPt.offset;
        tx.insertText(dropPt.path, safeOffset, normalized, root);
        commitCollapsedSelection(tx, {
          offset: safeOffset + normalized.length,
          path: dropPt.path,
        });
      },
      'dom:drag-drop',
      false
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM();
  };

  const insertDroppedFragmentOrText = (
    dt: DataTransfer | null | undefined,
    dropPt: Point
  ): boolean => {
    if (!dt) return false;
    const html = dt.getData('text/html') ?? '';
    const text = dt.getData('text/plain') ?? '';
    const builtInSlice = decodeBuiltInClipboardSlice(dt, html);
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
      editable.focus({ preventScroll: true });
      syncSelectionToDOM();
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
        deleteSelectionInTx(tx, sel, 'delete');
        const targetLeaf = getNodeAtDoc(tx.getValue(), targetPt.path, root);
        const safeTargetPt: Point = {
          offset:
            targetLeaf && isTextNode(targetLeaf)
              ? Math.max(0, Math.min(targetPt.offset, targetLeaf.text.length))
              : targetPt.offset,
          path: targetPt.path,
        };
        if (draggedSlice && draggedSlice.content.length > 0) {
          commitCollapsedSelection(tx, safeTargetPt);
          tx.slice.replace(
            draggedSlice,
            root !== undefined ? { root } : undefined
          );
        } else if (movedText) {
          tx.insertText(
            safeTargetPt.path,
            safeTargetPt.offset,
            movedText,
            root
          );
          commitCollapsedSelection(tx, {
            offset: safeTargetPt.offset + movedText.length,
            path: safeTargetPt.path,
          });
        }
      },
      'dom:drag-text',
      false
    );
    syncSelectionToDOM();
  };

  const onDropText = (rawEvent: Event) => {
    const rich = getDomRichModule();
    if (rich) {
      rich.handleDropTextRich(ctx, rawEvent, getDragHelpers());
      return;
    }
    clearDropCursor();
    const event = rawEvent as DragEvent;
    if (
      event.defaultPrevented ||
      ctx.isReadOnly() ||
      isForeignClipboardTarget(rawEvent.target)
    ) {
      return;
    }
    const activeSession = readMatchingDragSession(doc, event.dataTransfer);
    if (activeSession?.kind === 'block') return;
    const coords = resolveDropCoordinates(doc, editable, event);
    const dropPt = resolveCaretPointFromCoords(coords.clientX, coords.clientY);
    if (activeSession?.kind === 'text') {
      activeTextDrag = null;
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
    const drag = activeTextDrag;
    activeTextDrag = null;
    if (drag && dropPt && isSessionBound(drag.boundSession, drag.boundEpoch)) {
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

  const onDragEndText = () => {
    activeTextDrag = null;
    activeVoidBlockDrag = null;
    if (ps.pointerUpSelectionSyncTimer !== null) {
      clearTimeout(ps.pointerUpSelectionSyncTimer);
      ps.pointerUpSelectionSyncTimer = null;
    }
    ps.pointerUpSelectionSync = false;
    ps.allowVirtualizedPointerUp = false;
    ps.hasDragClientPos = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    pendingBottomPaddingClick = null;
    pendingDraggableInlineVoidClick = null;
    clearDropCursor();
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
  const isDraggableInlineVoidTarget = (
    target: EventTarget | null,
    voidEl: HTMLElement,
    voidNode: ElementNode
  ): boolean =>
    Boolean(
      isInlineTypeName(voidNode.type, isSchemaInline) &&
      (voidEl.getAttribute('draggable') === 'true' ||
        (target instanceof Element && target.closest('[draggable="true"]')))
    );
  const onPointerDownEditable = (event: Event) => {
    if (isHardForeignTarget(event.target)) return;
    if (
      editable.hasAttribute('data-editor-marquee-active') ||
      (event.defaultPrevented && event.target === editable)
    ) {
      ps.sawMarqueeDuringPointer = true;
      pendingBottomPaddingClick = { eligible: false };
      return;
    }
    ctx.setLastInteractedEditable(editable);
    if (event.type === 'pointerdown') {
      selectionClaims.onPointerDown();
    } else if (event.type === 'mousedown') {
      selectionClaims.onMouseDown();
    }
    ps.lastExportedCollapsedModelPt = null;
    clearPendingKeyboardCaretScroll();
    clearProgrammaticExportGuard();
    if (ps.pointerUpSelectionSyncTimer !== null) {
      clearTimeout(ps.pointerUpSelectionSyncTimer);
      ps.pointerUpSelectionSyncTimer = null;
    }
    ps.pointerUpSelectionSync = false;
    ps.allowVirtualizedPointerUp = false;
    ps.hasDragClientPos = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    if (event.type === 'pointerdown') {
      if (event.defaultPrevented) {
        pendingBottomPaddingClick = { eligible: false };
      }
    } else if (event.type === 'mousedown') {
      if (pendingBottomPaddingClick === null) {
        pendingBottomPaddingClick = captureBottomPaddingPointerDown(event);
      } else if (event.defaultPrevented) {
        pendingBottomPaddingClick = { eligible: false };
      }
    }
    if (event.type === 'pointerdown' && (event as MouseEvent).button === 0) {
      pendingDraggableInlineVoidClick = null;
      const voidEl = findClickableVoidTarget(event.target);
      if (voidEl) {
        const voidPath = resolveVoidElementPath(voidEl);
        const voidNode = voidPath ? readNode(voidPath) : null;
        if (
          voidPath &&
          voidNode &&
          isElementNode(voidNode) &&
          isDraggableInlineVoidTarget(event.target, voidEl, voidNode)
        ) {
          return;
        }
      }
    }
    if (event.type === 'mousedown') {
      const mouseEv = event as MouseEvent;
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
        getDomRichModule()?.handleCodeBlockPointerDown(
          ctx,
          event,
          mouseEv,
          resolveCodeBlockLineClickPoint
        )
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
        const voidEl = findClickableVoidTarget(event.target);
        if (voidEl) {
          const voidPath = resolveVoidElementPath(voidEl);
          const voidNode = voidPath ? readNode(voidPath) : null;
          if (voidPath && voidNode && isElementNode(voidNode)) {
            const isDraggableInlineVoid = isDraggableInlineVoidTarget(
              event.target,
              voidEl,
              voidNode
            );
            if (isDraggableInlineVoid) {
              pendingDraggableInlineVoidClick = { targetEl: voidEl, voidPath };
              return;
            }
            const targetPt: Point = {
              offset: 0,
              path: findFirstLeafPath(voidNode.children, voidPath),
            };
            ps.pointerDownInEditable = true;
            ps.pendingKeyNavClamp = null;
            ps.focusNonTextGuardUntil = 0;
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'dom:selection', save: false }
            );
            if (!ctx.isReadOnly()) {
              // native-override: clicking void block edge places model caret and focuses editable without native void selection
              mouseEv.preventDefault();
              editable.focus({ preventScroll: true });
              syncSelectionToDOM();
            } else {
              editable.focus({ preventScroll: true });
            }
            return;
          }
        }
        if (
          getDomRichModule()?.handleCodeBlockPointerDown(
            ctx,
            event,
            mouseEv,
            resolveCodeBlockLineClickPoint
          )
        ) {
          return;
        }
        if (
          mouseEv.detail === 1 &&
          !mouseEv.shiftKey &&
          !mouseEv.ctrlKey &&
          !mouseEv.metaKey &&
          !mouseEv.altKey &&
          !ctx.isReadOnly() &&
          !isSetRoot() &&
          !compLease.active &&
          event.target instanceof HTMLElement &&
          (event.target === editable ||
            (inEditable(event.target) &&
              !foreignSurfaces.contains(event.target) &&
              !isInsideNestedEditorRoot(editable, event.target) &&
              !event.target.closest(
                'table, button, input, textarea, select, [role="button"], [role="menuitem"], [data-toolbar], [data-table-overlay], [data-table-resize-handle], [data-table-column-handle], [data-table-row-handle-slot], [data-table-extend-bar]'
              ))) &&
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
    if (isForeign(event.target)) return;
    const isShiftPointerDown = Boolean((event as MouseEvent).shiftKey);
    ps.pointerDownShiftKey = isShiftPointerDown;
    if (!isShiftPointerDown) {
      (
        editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
    }
    const isTouchPointerDown =
      event.type === 'pointerdown' &&
      (event as PointerEvent).pointerType === 'touch';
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
      (event.type === 'pointerdown' || event.type === 'mousedown') &&
      (event as MouseEvent).button === 0 &&
      !(event as MouseEvent).shiftKey
    ) {
      const mouseEv = event as MouseEvent;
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
        downPt && findEnclosingTableCellPath(downPt.path) ? downPt : null;
      ps.pointerDownDragAnchor =
        downPt && !findEnclosingVoidPath(downPt.path) ? downPt : null;
      if (event.type === 'mousedown' && !mouseEv.ctrlKey && downPt) {
        const curSelNow = editor.read.selection();
        if (curSelNow?.kind === 'grid') {
          const curSelRoot =
            curSelNow.root === 'main' ? undefined : curSelNow.root;
          if (curSelRoot === root) {
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: withRoot(downPt),
                  focus: withRoot(downPt),
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
              },
              { origin: 'dom:selection', save: false }
            );
          }
        }
      }
    } else if ((event as MouseEvent).shiftKey) {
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
            activeTextDrag || activeVoidBlockDrag || readActiveDragSession(doc)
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
    if (wasDown && !compLease.active) onSelectionChange();
  };

  const resetDragState = () => {
    stopDragAutoScroll();
    pendingBottomPaddingClick = null;
    pendingDraggableInlineVoidClick = null;
    clearDropCursor();
    activeTextDrag = null;
    activeVoidBlockDrag = null;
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
