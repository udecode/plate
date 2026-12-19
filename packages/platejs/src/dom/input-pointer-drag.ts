import {
  AuthoredPolicyPort,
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
import { getRawSession } from '../core/commit-pipeline';
import { getEditorViewAuthored } from '../core/editor-view';
import {
  beginDragSession,
  endActiveDragSession,
  isCopyModifierActive,
  readActiveDragSession,
  readMatchingDragSession,
  recordDragOverCoordinates,
  resolveDropCoordinates,
} from './drag-session';
import { getContentContainer, toDOMPoint } from './reconciler';
import type { ViewSelectionClaims } from './selection-claims';
import { clearDOMSelection, readDOMSelectionRange } from './selection-writes';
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
    applyClampedSelection,
    clearPendingKeyboardCaretScroll,
    clearProgrammaticExportGuard,
    collectReferencedRoots,
    commitCollapsedSelection,
    commitObjectNodeSelection,
    compLease,
    comparePoints,
    decodeBuiltInClipboardSlice,
    decodeBuiltInClipboardSlicePayload,
    deleteSelectedRange,
    deleteSelectionInTx,
    doc,
    editable,
    editor,
    editorSupportsRichHtml,
    extractCopySlice,
    extractSingleUrlMatchingHtml,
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
    getDefaultParagraphType,
    getDomSel,
    getSelectionHintIdx,
    getUploadSubmitFn,
    hasAttr,
    inEditable,
    isCodeBlockType,
    isCollapsedSelection,
    isElOrWidgetDom,
    isForeign,
    isForeignClipboardTarget,
    isHardForeignTarget,
    isInlineTypeName,
    isInsideNestedEditorRoot,
    isObjectBlock,
    isSchemaInline,
    isSessionBound,
    isSetRoot,
    isTableCellNode,
    isTableGridNode,
    isVoidBlock,
    isVoidType,
    onSelectionChange,
    options,
    ps,
    readNode,
    resolveBlockPathForPoint,
    root,
    runInputRules,
    runTx,
    sameTextMarks,
    selectionClaims,
    setCachedDomSel,
    slotView,
    stripReviewMarks,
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
  const findObjectCaptionEl = (
    blockEl: HTMLElement | null
  ): HTMLElement | null => {
    if (!blockEl) return null;
    return (
      blockEl.querySelector<HTMLElement>('figcaption') ??
      blockEl.querySelector<HTMLElement>('[data-widget-content="true"]')
    );
  };
  const isCaptionElementVisible = (
    captionEl: HTMLElement | null,
    stopAt: HTMLElement | null
  ): boolean => {
    if (!captionEl || !captionEl.isConnected) return false;
    const win = doc.defaultView;
    let cur: HTMLElement | null = captionEl;
    while (cur && cur !== stopAt && cur !== editable) {
      if (cur.hidden || cur.hasAttribute('hidden')) return false;
      if (typeof win?.getComputedStyle === 'function') {
        const cs = win.getComputedStyle(cur);
        if (
          cs.display === 'none' ||
          cs.visibility === 'hidden' ||
          cs.contentVisibility === 'hidden'
        ) {
          return false;
        }
      }
      cur = cur.parentElement;
    }
    if (typeof win?.getComputedStyle === 'function') {
      const cs = win.getComputedStyle(captionEl);
      if (cs.position !== 'fixed') {
        const rect = captionEl.getBoundingClientRect?.();
        if (rect && rect.width === 0 && rect.height === 0) {
          const hostRect = (stopAt ?? editable).getBoundingClientRect?.();
          if (hostRect && (hostRect.width > 0 || hostRect.height > 0)) {
            return false;
          }
        }
      }
    }
    return true;
  };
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
    if (voidEl === blockEl || isVoidBlock(blockNode)) {
      return [blockIdx];
    }
    const keyAttr =
      getAttr(voidEl, 'data-editor-node-key') ??
      getAttr(voidEl, 'data-node-key') ??
      getAttr(voidEl, ATTR_WIDGET_KEY);
    if (keyAttr) {
      const byKey = findPathByKeyInNode(blockNode, keyAttr, [blockIdx]);
      if (byKey) return byKey;
    }
    const ancestorKeyed = voidEl.closest<HTMLElement>(
      '[data-widget-key], [data-editor-node-key], [data-node-key]'
    );
    if (
      ancestorKeyed &&
      ancestorKeyed !== blockEl &&
      blockEl.contains(ancestorKeyed)
    ) {
      const ancKey =
        getAttr(ancestorKeyed, ATTR_WIDGET_KEY) ??
        getAttr(ancestorKeyed, 'data-editor-node-key') ??
        getAttr(ancestorKeyed, 'data-node-key');
      if (ancKey) {
        const byKey = findPathByKeyInNode(blockNode, ancKey, [blockIdx]);
        if (byKey) return byKey;
      }
    }
    const innerKeyed = voidEl.querySelector<HTMLElement>(
      '[data-editor-node-key], [data-node-key], [data-widget-key]'
    );
    const innerKey = innerKeyed
      ? (getAttr(innerKeyed, 'data-editor-node-key') ??
        getAttr(innerKeyed, 'data-node-key') ??
        getAttr(innerKeyed, ATTR_WIDGET_KEY))
      : null;
    if (innerKey) {
      const byKey = findPathByKeyInNode(blockNode, innerKey, [blockIdx]);
      if (byKey) return byKey;
    }
    return null;
  };

  let dragRuntimeHandle: {
    destroy: () => void;
    handleDragStart: (e: DragEvent) => void;
    resetDrag: () => void;
  } | null = null;
  let dragRuntimeLoading = false;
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
  let dragAutoScrollRafId: number | null = null;
  let dragAutoScrollDirection: -1 | 0 | 1 = 0;
  let dragAutoScrollLastTime = 0;
  let dragAutoScrollRemainder = 0;

  const stopDragAutoScroll = () => {
    if (dragAutoScrollRafId !== null) {
      globalThis.cancelAnimationFrame?.(dragAutoScrollRafId);
      dragAutoScrollRafId = null;
    }
    dragAutoScrollDirection = 0;
    dragAutoScrollLastTime = 0;
    dragAutoScrollRemainder = 0;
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
    let leafPath: Path | null = null;
    let leafText = '';
    const findMultilineLeaf = (node: Descendant, path: Path): boolean => {
      if (isTextNode(node)) {
        if (node.text.includes('\n')) {
          leafPath = path;
          leafText = node.text;
          return true;
        }
        return false;
      }
      for (let i = 0; i < node.children.length; i += 1) {
        if (findMultilineLeaf(node.children[i], [...path, i])) return true;
      }
      return false;
    };
    if (!findMultilineLeaf(blockNode, [blockIdx]) || !leafPath) return null;
    const blockEl = slotView.getBlockElement(blockIdx);
    const textHost =
      blockEl?.querySelector<HTMLElement>(
        '[data-editor-text-flow-host="true"], [data-editor-node="text"]'
      ) ?? null;
    const domNodes: globalThis.Text[] = [];
    const domStarts: number[] = [];
    let totalDomLen = 0;
    let combinedDomText = '';
    if (textHost) {
      const walker = doc.createTreeWalker(textHost, 4);
      for (
        let cur = walker.nextNode() as globalThis.Text | null;
        cur;
        cur = walker.nextNode() as globalThis.Text | null
      ) {
        if (cur.data.length === 0) continue;
        domNodes.push(cur);
        domStarts.push(totalDomLen);
        totalDomLen += cur.data.length;
        combinedDomText += cur.data;
      }
    }
    if (domNodes.length === 0) {
      const startDom = toDOMPoint(
        slotView,
        { offset: 0, path: leafPath },
        null,
        getBlock
      );
      if (!startDom || startDom[0].nodeType !== 3) return null;
      const single = startDom[0] as globalThis.Text;
      domNodes.push(single);
      domStarts.push(0);
      totalDomLen = single.data.length;
      combinedDomText = single.data;
    }
    const domPointAt = (
      offset: number,
      preferEnd = false
    ): [globalThis.Text, number] => {
      const clamped = Math.max(0, Math.min(offset, totalDomLen));
      let lo = 0;
      let hi = domNodes.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const startAtMid = domStarts[mid];
        if (preferEnd ? startAtMid < clamped : startAtMid <= clamped) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      const targetNode = domNodes[lo];
      const localOff = Math.max(
        0,
        Math.min(clamped - domStarts[lo], targetNode.data.length)
      );
      return [targetNode, localOff];
    };
    const lines: Array<{ readonly end: number; readonly start: number }> = [];
    let lineStart = 0;
    for (let i = 0; i <= leafText.length; i += 1) {
      if (i === leafText.length || leafText[i] === '\n') {
        lines.push({ end: i, start: lineStart });
        lineStart = i + 1;
      }
    }
    const measured: Array<{
      readonly bottom: number;
      readonly end: number;
      readonly isBlank: boolean;
      readonly right: number;
      readonly start: number;
      readonly top: number;
    } | null> = [];
    let lastMeasuredBottom = Number.NEGATIVE_INFINITY;
    for (const line of lines) {
      try {
        const r = doc.createRange();
        const s = Math.min(line.start, totalDomLen);
        const e = Math.min(line.end, totalDomLen);
        if (s < e) {
          const [startNode, startOff] = domPointAt(s, false);
          const [endNode, endOff] = domPointAt(e, true);
          r.setStart(startNode, startOff);
          r.setEnd(endNode, endOff);
          const rects = Array.from(r.getClientRects()).filter(
            (rc) => rc.height > 0 || rc.width > 0
          );
          const rowRects = rects.filter(
            (rc) => y >= rc.top - 2 && y <= rc.bottom + 2
          );
          if (rowRects.length > 0) {
            let minTop = Number.POSITIVE_INFINITY;
            let maxBottom = Number.NEGATIVE_INFINITY;
            let maxRight = Number.NEGATIVE_INFINITY;
            for (const rc of rowRects) {
              if (rc.top < minTop) minTop = rc.top;
              if (rc.bottom > maxBottom) maxBottom = rc.bottom;
              if (rc.right > maxRight) maxRight = rc.right;
            }
            measured.push({
              bottom: maxBottom,
              end: line.end,
              isBlank: false,
              right: maxRight,
              start: line.start,
              top: minTop,
            });
            lastMeasuredBottom = maxBottom;
            continue;
          }
          const fallbackRect = rects.at(-1);
          if (fallbackRect) {
            measured.push({
              bottom: fallbackRect.bottom,
              end: line.end,
              isBlank: false,
              right: fallbackRect.right,
              start: line.start,
              top: fallbackRect.top,
            });
            lastMeasuredBottom = fallbackRect.bottom;
            continue;
          }
        } else {
          let blankRect: DOMRect | null = null;
          if (s < totalDomLen && combinedDomText[s] === '\n') {
            const [startNode, startOff] = domPointAt(s, false);
            const [endNode, endOff] = domPointAt(s + 1, true);
            r.setStart(startNode, startOff);
            r.setEnd(endNode, endOff);
            const br = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (
              br &&
              br.height > 0 &&
              (lastMeasuredBottom === Number.NEGATIVE_INFINITY ||
                br.top >= lastMeasuredBottom - 2)
            ) {
              blankRect = br;
            }
          }
          if (!blankRect) {
            const [startNode, startOff] = domPointAt(s, false);
            r.setStart(startNode, startOff);
            r.collapse(true);
            const cr = r.getClientRects()[0] ?? r.getBoundingClientRect();
            if (
              cr &&
              cr.height > 0 &&
              (lastMeasuredBottom === Number.NEGATIVE_INFINITY ||
                cr.top >= lastMeasuredBottom - 2)
            ) {
              blankRect = cr;
            }
          }
          if (blankRect) {
            measured.push({
              bottom: blankRect.bottom,
              end: line.end,
              isBlank: true,
              right: blankRect.right,
              start: line.start,
              top: blankRect.top,
            });
            lastMeasuredBottom = blankRect.bottom;
            continue;
          }
        }
      } catch {
        // Ignore range measurement errors.
      }
      measured.push(null);
    }
    for (let i = 0; i < lines.length; i += 1) {
      const m = measured[i];
      if (m) {
        if (y >= m.top - 2 && y <= m.bottom + 2) {
          if (m.isBlank) {
            return { offset: m.start, path: leafPath };
          }
          if (x >= m.right + 1) {
            return { offset: m.end, path: leafPath };
          }
          return null;
        }
      } else if (lines[i].start === lines[i].end) {
        let prevIdx = i - 1;
        while (prevIdx >= 0 && !measured[prevIdx]) prevIdx -= 1;
        let nextIdx = i + 1;
        while (nextIdx < measured.length && !measured[nextIdx]) nextIdx += 1;
        const prevM = prevIdx >= 0 ? measured[prevIdx] : null;
        const nextM = nextIdx < measured.length ? measured[nextIdx] : null;
        const gapCount = nextIdx - prevIdx - 1;
        if (prevM && nextM && gapCount > 0) {
          const totalGap = nextM.top - prevM.bottom;
          if (totalGap > 0) {
            const slotH = totalGap / gapCount;
            const slotIdx = i - prevIdx - 1;
            const bandTop = prevM.bottom + slotIdx * slotH;
            const bandBottom = bandTop + slotH;
            if (y >= bandTop - 1 && y <= bandBottom + 1) {
              return { offset: lines[i].start, path: leafPath };
            }
          }
        }
      }
    }
    return null;
  };

  const resolveCaretPointFromCoords = (x: number, y: number): Point | null => {
    const docAny = doc as unknown as {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    // Right-of-line-end check: if (x, y) lies on a block's line strictly to the right of its
    // rightmost rendered content, snap to the end of that block instead of browser line-start fallback.
    const blockCount = editor.read.blockCount(root);
    let blockAtYIdx = -1;
    let blockAtYEl: HTMLElement | null = null;
    for (let i = 0; i < blockCount; i += 1) {
      const bEl = slotView.getBlockElement(i);
      if (!bEl || !bEl.isConnected) continue;
      const bRect = bEl.getBoundingClientRect();
      if (bRect.height <= 0 && bRect.width <= 0) continue;
      if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
        blockAtYIdx = i;
        blockAtYEl = bEl;
        break;
      }
    }
    if (blockAtYEl && blockAtYIdx >= 0) {
      const blockNode = getBlock(blockAtYIdx);
      if (blockNode && isElementNode(blockNode) && !isVoidBlock(blockNode)) {
        const codeSnap = resolveCodeBlockLineClickPoint(
          x,
          y,
          blockAtYIdx,
          blockNode
        );
        if (codeSnap) return codeSnap;
        const lastPt = findLastLeafPoint(blockNode, [blockAtYIdx]);
        const lastDom = toDOMPoint(slotView, lastPt, null, getBlock);
        if (lastDom) {
          try {
            const endRange = doc.createRange();
            endRange.setStart(lastDom[0], lastDom[1]);
            endRange.collapse(true);
            const endRect =
              endRange.getClientRects()[0] ?? endRange.getBoundingClientRect();
            if (
              endRect &&
              (endRect.height > 0 || endRect.width > 0) &&
              y >= endRect.top - 4 &&
              y <= endRect.bottom + 4 &&
              x >= endRect.right + 1
            ) {
              return lastPt;
            }
          } catch {
            // Fall through to caretRangeFromPoint.
          }
        }
      }
    }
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
    if (blockAtYIdx >= 0) {
      const blockNode = getBlock(blockAtYIdx);
      if (blockNode && isElementNode(blockNode)) {
        return findLastLeafPoint(blockNode, [blockAtYIdx]);
      }
    }
    if (blockCount > 0) {
      const firstEl = slotView.getBlockElement(0);
      const firstRect = firstEl?.getBoundingClientRect();
      if (firstRect && y < firstRect.top) {
        const firstBlock = getBlock(0);
        if (firstBlock && isElementNode(firstBlock)) {
          return {
            offset: 0,
            path: findFirstLeafPath(firstBlock.children, [0]),
          };
        }
      }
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
    const targetRect = targetEl.getBoundingClientRect();
    if (targetRect.width <= 0 || targetRect.height <= 0) {
      clearDropCursor();
      return;
    }
    const rootRect = editable.getBoundingClientRect();
    const rawScaleX =
      editable.offsetWidth > 0 ? rootRect.width / editable.offsetWidth : 1;
    const rawScaleY =
      editable.offsetHeight > 0 ? rootRect.height / editable.offsetHeight : 1;
    const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1;
    const scaleY = Number.isFinite(rawScaleY) && rawScaleY > 0 ? rawScaleY : 1;
    const localX = (value: number) =>
      (value - rootRect.left) / scaleX +
      editable.scrollLeft -
      editable.clientLeft;
    const localY = (value: number) =>
      (value - rootRect.top) / scaleY + editable.scrollTop - editable.clientTop;
    const isInlineVoid = getAttr(targetEl, 'data-editor-inline') === 'true';
    const thickness = 2 / (isInlineVoid ? scaleX : scaleY);
    const isBefore = isInlineVoid
      ? clientX - targetRect.left < targetRect.right - clientX
      : clientY - targetRect.top < targetRect.bottom - clientY;

    const rect = isInlineVoid
      ? {
          height: targetRect.height / scaleY,
          left:
            localX(isBefore ? targetRect.left : targetRect.right) -
            thickness / 2,
          top: localY(targetRect.top),
          width: thickness,
        }
      : {
          height: thickness,
          left: localX(targetRect.left),
          top:
            localY(isBefore ? targetRect.top : targetRect.bottom) -
            thickness / 2,
          width: targetRect.width / scaleX,
        };

    let cursor = editable.querySelector<HTMLElement>(
      '[data-editor-drop-cursor]'
    );
    if (!cursor) {
      cursor = doc.createElement('span');
      cursor.setAttribute('aria-hidden', 'true');
      cursor.setAttribute('contenteditable', 'false');
      cursor.setAttribute('data-editor-drop-cursor', 'true');
      cursor.setAttribute('data-editor-root-chrome-ignore', 'true');
      editable.appendChild(cursor);
    }
    Object.assign(cursor.style, {
      backgroundColor: 'rgb(37, 99, 235)',
      borderRadius: '2px',
      display: 'block',
      height: `${rect.height}px`,
      left: `${rect.left}px`,
      margin: '0',
      pointerEvents: 'none',
      position: 'absolute',
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      zIndex: '2',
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
    const walk = (
      nodes: readonly Descendant[],
      prefix: number[]
    ): Path | null => {
      for (let i = 0; i < nodes.length; i += 1) {
        const child = nodes[i];
        const path = [...prefix, i];
        const k = targetEditor.read.key(child, targetRoot);
        if (k !== null && String(k) === keyStr) return path;
        if (isElementNode(child) && child.children.length > 0) {
          const hit = walk(child.children, path);
          if (hit) return hit;
        }
      }
      return null;
    };
    return walk(targetEditor.read.children(targetRoot), []);
  };

  const normalizeInlineBlockChildren = (
    tx: Transaction,
    blockPath: Path
  ): void => {
    const block = getNodeAtDoc(tx.getValue(), blockPath, root);
    if (!block || !isElementNode(block)) return;
    // Merge adjacent text leaves with identical marks (scanning right to left).
    for (let i = block.children.length - 1; i > 0; i -= 1) {
      const curBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
      if (!curBlock || !isElementNode(curBlock)) return;
      const prev = curBlock.children[i - 1];
      const cur = curBlock.children[i];
      if (
        prev &&
        cur &&
        isTextNode(prev) &&
        isTextNode(cur) &&
        sameTextMarks(prev, cur)
      ) {
        if (cur.text.length > 0) {
          tx.insertText(
            [...blockPath, i - 1],
            prev.text.length,
            cur.text,
            root
          );
        }
        tx.removeNodes(blockPath, i, 1, root);
      }
    }
    // Ensure every inline element has a text node before and after it.
    let curBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
    if (!curBlock || !isElementNode(curBlock)) return;
    for (let i = curBlock.children.length - 1; i >= 0; i -= 1) {
      curBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
      if (!curBlock || !isElementNode(curBlock)) return;
      const child = curBlock.children[i];
      if (
        !child ||
        !isElementNode(child) ||
        !isInlineTypeName(child.type, isSchemaInline)
      ) {
        continue;
      }
      const next = curBlock.children[i + 1];
      if (!next || !isTextNode(next)) {
        tx.insertNodes(blockPath, i + 1, [{ text: '' }], root);
      }
      const prev = curBlock.children[i - 1];
      if (!prev || !isTextNode(prev)) {
        tx.insertNodes(blockPath, i, [{ text: '' }], root);
      }
    }
  };

  const hasCustomDragPayload = (
    dt: DataTransfer | null | undefined
  ): boolean => {
    if (!dt?.types) return false;
    for (const type of Array.from(dt.types)) {
      if (
        type !== 'text/plain' &&
        type !== 'text/html' &&
        type !== 'text/uri-list' &&
        type !== 'Files' &&
        type !== 'application/x-editor-fragment' &&
        type !== 'application/x-editor-slice' &&
        type !== 'application/x-slate-fragment' &&
        type !== LEGACY_PL_FRAGMENT_MIME
      ) {
        return true;
      }
    }
    return false;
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
      (FORM_TAGS.has(rawTargetEl.tagName) ||
        rawTargetEl.closest('input, textarea, select'))
    );
    const voidEl = !isFormTarget ? findEnclosingVoidEl(rawTarget) : null;
    if (!voidEl && isForeignClipboardTarget(rawTarget)) return;
    if (voidEl) {
      const voidPath = resolveVoidElementPath(voidEl);
      const voidNode = voidPath ? readNode(voidPath) : null;
      const isInlineVoidDrag = Boolean(
        voidPath &&
        voidPath.length >= 2 &&
        voidNode &&
        isElementNode(voidNode) &&
        isInlineTypeName(voidNode.type, isSchemaInline)
      );
      if (!isInlineVoidDrag && isForeignClipboardTarget(rawTarget)) {
        return;
      }
      if (voidPath && voidNode && isElementNode(voidNode)) {
        const content = [stripReviewMarks(voidNode)];
        const roots = collectReferencedRoots(
          content,
          editor.read.value().roots
        );
        const slicePayload = {
          content,
          openEnd: 0,
          openStart: 0,
          ...(roots ? { roots } : {}),
        };
        writeSliceToClipboardData(event.dataTransfer, slicePayload);
        const isInlineVoid =
          voidPath.length >= 2 &&
          isInlineTypeName(voidNode.type, isSchemaInline);
        const labelPlain =
          (typeof voidNode.label === 'string' && voidNode.label) ||
          (typeof voidNode.value === 'string' && voidNode.value) ||
          (voidEl.textContent ?? '').replaceAll('\uFEFF', '').trim();
        if (isInlineVoid && labelPlain && event.dataTransfer) {
          try {
            event.dataTransfer.setData('text/plain', labelPlain);
          } catch {
            // Ignore DataTransfer restrictions.
          }
        }
        try {
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'copyMove';
          }
        } catch {
          // Ignore environments disallowing effectAllowed writes.
        }
        activeTextDrag = null;
        if (
          voidPath.length === 1 &&
          !isInlineTypeName(voidNode.type, isSchemaInline)
        ) {
          const curSession = editor.getSession();
          activeVoidBlockDrag = {
            boundEpoch: curSession.epoch,
            boundSession: curSession,
            fromIdx: voidPath[0],
          };
        } else {
          activeVoidBlockDrag = null;
          if (isInlineVoid) {
            const voidKey = editor.read.key(voidNode, root);
            const voidTextPt: Point = {
              offset: 0,
              path: findFirstLeafPath(voidNode.children, voidPath),
            };
            // Select the dragged inline void without creating an undo step so Undo restores chip selection.
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, voidTextPt);
              },
              { merge: false, origin: 'dom:selection', save: false }
            );
            const dtHtml = event.dataTransfer?.getData('text/html') ?? '';
            const dtFrag =
              event.dataTransfer?.getData('application/x-editor-fragment') ??
              null;
            beginDragSession({
              dataTransfer: event.dataTransfer,
              document: doc,
              draggedElements: [voidEl],
              fragment: dtFrag,
              html: dtHtml,
              kind: 'inline-void',
              nodeKeys: voidKey !== null ? [voidKey] : [],
              plainText:
                event.dataTransfer?.getData('text/plain') || labelPlain || '',
              slicePayload,
              sourceEditable: editable,
              sourceEditor: editor,
              sourceRoot: root,
            });
          }
        }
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
    if (options.dragRuntime) {
      options.dragRuntime.handleDragStart(event);
      return;
    }
    if (dragRuntimeHandle) {
      dragRuntimeHandle.handleDragStart(event);
      return;
    }
    if (dragRuntimeLoading) return;
    dragRuntimeLoading = true;
    void import('./drag-runtime').then((mod) => {
      if (ctx.isDestroyed()) return;
      dragRuntimeHandle = mod.attachDragRuntime(editable, editor, {
        isReadOnly: () => ctx.isReadOnly(),
        root,
        syncSelectionToDOM: () => syncSelectionToDOM(),
      });
      dragRuntimeHandle.handleDragStart(event);
    });
  };

  const onDragOverText = (rawEvent: Event) => {
    if (ctx.isReadOnly()) return;
    const event = rawEvent as DragEvent;

    // Block drag sessions are owned by drag-runtime (never paint a text drop cursor during block drag).
    const activeSession = readMatchingDragSession(doc, event.dataTransfer);
    const enclosingVoidEl = findEnclosingVoidEl(rawEvent.target);
    if (
      activeSession?.kind !== 'inline-void' &&
      !enclosingVoidEl &&
      isForeignClipboardTarget(rawEvent.target)
    ) {
      return;
    }
    recordDragOverCoordinates(doc, event);

    if (activeSession?.kind === 'block') {
      clearDropCursor();
      return;
    }
    if (activeVoidBlockDrag) {
      if (
        !isSessionBound(
          activeVoidBlockDrag.boundSession,
          activeVoidBlockDrag.boundEpoch
        )
      ) {
        activeVoidBlockDrag = null;
        clearDropCursor();
        return;
      }
      const targetNode =
        rawEvent.target instanceof Node ? rawEvent.target : null;
      const blockEl = targetNode
        ? findEnclosingBlockEl(editable, targetNode, getSelectionHintIdx())
        : null;
      const cursorTarget = enclosingVoidEl ?? blockEl;
      if (cursorTarget) {
        // native-override: accept void block dragover so drop target indicator and drop event fire cleanly
        event.preventDefault();
        updateDropCursor(cursorTarget, event.clientX, event.clientY);
      }
      return;
    }
    if (
      activeSession &&
      (activeSession.kind === 'inline-void' || activeSession.kind === 'text')
    ) {
      if (
        activeSession.kind !== 'inline-void' &&
        !enclosingVoidEl &&
        isForeignClipboardTarget(rawEvent.target)
      ) {
        return;
      }
      // native-override: accept active inline-void or text drag session over editor and configure copy or move dropEffect
      event.preventDefault();
      try {
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = isCopyModifierActive(doc, event)
            ? 'copy'
            : 'move';
        }
      } catch {
        // Ignore DataTransfer restrictions.
      }
      if (enclosingVoidEl) {
        updateDropCursor(enclosingVoidEl, event.clientX, event.clientY);
      }
      return;
    }
    if (activeTextDrag) {
      if (
        !isSessionBound(activeTextDrag.boundSession, activeTextDrag.boundEpoch)
      ) {
        activeTextDrag = null;
        return;
      }
      if (isForeignClipboardTarget(rawEvent.target)) return;
      // native-override: accept active intra-editor text dragover so drop handler commits canonical model move or copy
      event.preventDefault();
      try {
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = isCopyModifierActive(doc, event)
            ? 'copy'
            : 'move';
        }
      } catch {
        // Ignore DataTransfer restrictions.
      }
      return;
    }
    if (enclosingVoidEl) {
      // native-override: accept dragover on void element and render editor drop cursor instead of native DOM insertion
      event.preventDefault();
      updateDropCursor(enclosingVoidEl, event.clientX, event.clientY);
      return;
    }
    // Allow cross-editor or external text/HTML/fragment/file/URL drops.
    const types = new Set(Array.from(event.dataTransfer?.types ?? []));
    if (
      (types.has('application/x-editor-fragment') ||
        types.has('text/html') ||
        types.has('text/plain') ||
        types.has('text/uri-list') ||
        types.has('Files')) &&
      !isForeignClipboardTarget(rawEvent.target)
    ) {
      // native-override: allow external and cross-editor fragment, HTML, text, URL, and file drops into editor
      event.preventDefault();
    }
  };

  const insertDroppedFragmentOrText = (
    dt: DataTransfer | null | undefined,
    dropPt: Point
  ): boolean => {
    if (!dt) return false;
    const html = dt.getData('text/html') ?? '';
    const text = dt.getData('text/plain') ?? '';
    const uriListRaw = dt.getData('text/uri-list') ?? '';
    const uriListUrl =
      uriListRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith('#')) ?? '';
    const droppedUrl =
      extractSingleUrlMatchingHtml(html, text) ??
      (uriListUrl && /^https?:\/\/\S+$/i.test(uriListUrl) ? uriListUrl : null);
    if (droppedUrl && runInputRules(dropPt, 'paste', droppedUrl)) {
      editable.focus({ preventScroll: true });
      syncSelectionToDOM();
      return true;
    }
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
    if (html && editorSupportsRichHtml() && /<[a-z!/]/i.test(html)) {
      const boundSession = editor.getSession();
      const boundEpoch = boundSession.epoch;
      const boundDocVersion = editor.read.docVersion();
      const collapsedSel: TextSelection = {
        anchor: withRoot(dropPt),
        focus: withRoot(dropPt),
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      };
      void import('./clipboard-rich').then((mod) => {
        mod.applyRichHtmlPasteInPlace({
          boundDocVersion,
          boundEpoch,
          boundSelection: collapsedSel,
          boundSession,
          deleteRange: (tx, sel, r) =>
            deleteSelectedRange(
              tx,
              sel,
              r,
              isTableCellNode,
              isTableGridNode,
              isSchemaInline,
              isVoidType,
              'replace'
            ),
          editor,
          fallbackPoint: dropPt,
          html,
          isCancelled: () => ctx.isDestroyed() || ctx.isReadOnly(),
          root,
        });
        syncSelectionToDOM();
      });
      return true;
    }
    if (text) {
      const normalized = text.replace(/\r\n?/g, '\n');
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
      return true;
    }
    return false;
  };

  const onDropText = (rawEvent: Event) => {
    clearDropCursor();
    const event = rawEvent as DragEvent;
    if (event.defaultPrevented) return;
    const activeSession = readMatchingDragSession(doc, event.dataTransfer);
    if (activeSession?.kind === 'block') {
      return;
    }
    try {
      const rawBlockIdx =
        event.dataTransfer?.getData('application/x-editor-block-index') ?? '';
      if (rawBlockIdx && /^\d+$/.test(rawBlockIdx)) {
        return;
      }
    } catch {
      // Ignore restricted dataTransfer reads.
    }
    const coords = resolveDropCoordinates(doc, editable, event);
    const voidDrag = activeVoidBlockDrag;
    if (voidDrag) {
      activeVoidBlockDrag = null;
      if (
        ctx.isReadOnly() ||
        isForeignClipboardTarget(rawEvent.target) ||
        !isSessionBound(voidDrag.boundSession, voidDrag.boundEpoch)
      ) {
        return;
      }
      const targetNode =
        coords.target instanceof Node
          ? coords.target
          : rawEvent.target instanceof Node
            ? rawEvent.target
            : null;
      const blockEl = targetNode
        ? findEnclosingBlockEl(editable, targetNode, getSelectionHintIdx())
        : null;
      if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return;
      const targetIdx = blockEl.__edBlockIdx;
      const total = editor.read.blockCount(root);
      if (
        voidDrag.fromIdx < 0 ||
        voidDrag.fromIdx >= total ||
        targetIdx < 0 ||
        targetIdx >= total
      ) {
        return;
      }
      const voidTarget = findEnclosingVoidEl(targetNode);
      const rect = (voidTarget ?? blockEl).getBoundingClientRect();
      const after = coords.clientY > rect.top + rect.height / 2;
      let toIdx = after ? targetIdx + 1 : targetIdx;
      if (voidDrag.fromIdx < toIdx) toIdx -= 1;
      toIdx = Math.max(0, Math.min(toIdx, total - 1));
      // native-override: reorder dragged void block via model moveNode transaction instead of native DOM drop
      event.preventDefault();
      editor.tx(
        (tx) => {
          if (toIdx !== voidDrag.fromIdx) {
            tx.moveNode([voidDrag.fromIdx], [toIdx], root, root);
          }
          tx.setSelection({
            anchorPath: [toIdx],
            focusPath: [toIdx],
            kind: 'node',
            mode: 'block',
            paths: [[toIdx]],
            ...(root !== undefined ? { root } : {}),
          });
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      syncSelectionToDOM();
      return;
    }

    if (activeSession?.kind === 'inline-void') {
      if (ctx.isReadOnly()) {
        endActiveDragSession(doc);
        return;
      }
      // Check whether drop landed directly on an inline void element before
      // consulting isForeignClipboardTarget (inline void buttons/chips may sit
      // inside non-editable widget hosts).
      const hitEl =
        (coords.target instanceof Node
          ? findEnclosingVoidEl(coords.target)
          : null) ??
        findEnclosingVoidEl(rawEvent.target) ??
        findEnclosingVoidEl(
          doc.elementFromPoint?.(coords.clientX, coords.clientY) ?? null
        );
      const hitVoidPath = hitEl ? resolveVoidElementPath(hitEl) : null;
      const hitVoidNode = hitVoidPath ? readNode(hitVoidPath) : null;
      const isInlineVoidHit = Boolean(
        hitEl &&
        hitVoidPath &&
        hitVoidPath.length >= 2 &&
        hitVoidNode &&
        isElementNode(hitVoidNode) &&
        isInlineTypeName(hitVoidNode.type, isSchemaInline)
      );
      if (!isInlineVoidHit && isForeignClipboardTarget(rawEvent.target)) {
        endActiveDragSession(doc);
        return;
      }
      const isCopy =
        getRawSession(activeSession.sourceEditor) !== getRawSession(editor) ||
        isCopyModifierActive(doc, event);
      const fromKey = activeSession.nodeKeys[0];
      const fromPath =
        fromKey !== undefined
          ? findPathByNodeKeyInRoot(
              activeSession.sourceEditor,
              fromKey,
              activeSession.sourceRoot
            )
          : null;
      const fromNode = fromPath
        ? activeSession.sourceEditor.read.node(
            fromPath,
            activeSession.sourceRoot
          )
        : (activeSession.slicePayload?.content[0] ?? null);
      if (!fromNode || !isElementNode(fromNode)) {
        endActiveDragSession(doc);
        return;
      }
      const draggedClone = stripReviewMarks(fromNode);

      // native-override: move or copy dragged inline-void node via model transaction instead of native DOM drop
      event.preventDefault();
      endActiveDragSession(doc);

      if (isInlineVoidHit && hitEl && hitVoidPath) {
        const hitRect = hitEl.getBoundingClientRect();
        const isBefore = coords.clientX < hitRect.left + hitRect.width / 2;
        const targetBlockPath = hitVoidPath.slice(0, -1);
        const hitIdx = hitVoidPath.at(-1) ?? 0;
        const rawInsertIdx = isBefore ? hitIdx : hitIdx + 1;
        const sameEditorSameBlock =
          !isCopy &&
          activeSession.sourceEditor === editor &&
          activeSession.sourceRoot === root &&
          fromPath !== null &&
          pathEquals(fromPath.slice(0, -1), targetBlockPath);
        if (sameEditorSameBlock && fromPath) {
          const fromIdx = fromPath.at(-1) ?? 0;
          if (rawInsertIdx === fromIdx || rawInsertIdx === fromIdx + 1) return;
          editor.tx(
            (tx) => {
              if (rawInsertIdx > fromIdx) {
                tx.insertNodes(
                  targetBlockPath,
                  rawInsertIdx,
                  [draggedClone],
                  root
                );
                tx.removeNodes(targetBlockPath, fromIdx, 1, root);
              } else {
                tx.removeNodes(targetBlockPath, fromIdx, 1, root);
                tx.insertNodes(
                  targetBlockPath,
                  rawInsertIdx,
                  [draggedClone],
                  root
                );
              }
              normalizeInlineBlockChildren(tx, targetBlockPath);
            },
            { merge: false, origin: 'dom:drag-drop' }
          );
          editable.focus({ preventScroll: true });
          syncSelectionToDOM();
          return;
        }
        editor.tx(
          (tx) => {
            tx.insertNodes(targetBlockPath, rawInsertIdx, [draggedClone], root);
            normalizeInlineBlockChildren(tx, targetBlockPath);
            if (
              !isCopy &&
              activeSession.sourceEditor === editor &&
              fromPath &&
              fromPath.length >= 2
            ) {
              const srcBlockPath = fromPath.slice(0, -1);
              tx.removeNodes(
                srcBlockPath,
                fromPath.at(-1) ?? 0,
                1,
                activeSession.sourceRoot
              );
              if (activeSession.sourceRoot === root) {
                normalizeInlineBlockChildren(tx, srcBlockPath);
              }
            }
          },
          { merge: false, origin: 'dom:drag-drop' }
        );
        editable.focus({ preventScroll: true });
        syncSelectionToDOM();
        return;
      }

      const dropPt = resolveCaretPointFromCoords(
        coords.clientX,
        coords.clientY
      );
      if (!dropPt) return;
      const targetBlockPath = dropPt.path.slice(0, -1);
      const targetLeafIdx = dropPt.path.at(-1) ?? 0;
      const sameEditor =
        !isCopy &&
        activeSession.sourceEditor === editor &&
        activeSession.sourceRoot === root &&
        fromPath !== null;
      const sameBlock =
        sameEditor &&
        fromPath !== null &&
        pathEquals(fromPath.slice(0, -1), targetBlockPath);

      editor.tx(
        (tx) => {
          const insertAtLeaf = (leafIdx: number, offset: number) => {
            const leafPath = [...targetBlockPath, leafIdx];
            const leafNode = getNodeAtDoc(tx.getValue(), leafPath, root);
            if (leafNode && isTextNode(leafNode)) {
              const safeOff = Math.max(
                0,
                Math.min(offset, leafNode.text.length)
              );
              if (safeOff === 0) {
                tx.insertNodes(targetBlockPath, leafIdx, [draggedClone], root);
              } else if (safeOff >= leafNode.text.length) {
                tx.insertNodes(
                  targetBlockPath,
                  leafIdx + 1,
                  [draggedClone],
                  root
                );
              } else {
                tx.splitLeaf(leafPath, safeOff, root);
                tx.insertNodes(
                  targetBlockPath,
                  leafIdx + 1,
                  [draggedClone],
                  root
                );
              }
            } else {
              tx.insertNodes(targetBlockPath, leafIdx, [draggedClone], root);
            }
          };

          if (sameBlock && fromPath) {
            const fromIdx = fromPath.at(-1) ?? 0;
            if (targetLeafIdx > fromIdx) {
              insertAtLeaf(targetLeafIdx, dropPt.offset);
              tx.removeNodes(targetBlockPath, fromIdx, 1, root);
            } else {
              tx.removeNodes(targetBlockPath, fromIdx, 1, root);
              insertAtLeaf(targetLeafIdx, dropPt.offset);
            }
            normalizeInlineBlockChildren(tx, targetBlockPath);
          } else {
            insertAtLeaf(targetLeafIdx, dropPt.offset);
            normalizeInlineBlockChildren(tx, targetBlockPath);
            if (sameEditor && fromPath && fromPath.length >= 2) {
              const srcBlockPath = fromPath.slice(0, -1);
              tx.removeNodes(srcBlockPath, fromPath.at(-1) ?? 0, 1, root);
              normalizeInlineBlockChildren(tx, srcBlockPath);
            }
          }
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      editable.focus({ preventScroll: true });
      syncSelectionToDOM();
      return;
    }

    if (activeSession?.kind === 'text') {
      const isSameEditorSameRoot =
        activeSession.sourceEditor === editor &&
        activeSession.sourceRoot === root &&
        !isCopyModifierActive(doc, event);
      const dropPt = resolveCaretPointFromCoords(
        coords.clientX,
        coords.clientY
      );
      activeTextDrag = null;
      if (
        ctx.isReadOnly() ||
        isForeignClipboardTarget(rawEvent.target) ||
        !dropPt
      ) {
        endActiveDragSession(doc);
        return;
      }
      if (isSameEditorSameRoot && activeSession.textRange) {
        const { from, to } = activeSession.textRange;
        const dt = event.dataTransfer;
        const draggedSlice =
          activeSession.slicePayload ??
          decodeBuiltInClipboardSlice(dt, activeSession.html ?? '') ??
          (activeSession.fragment
            ? decodeBuiltInClipboardSlicePayload(activeSession.fragment)
            : null);
        endActiveDragSession(doc);
        // native-override: relocate dragged text range within same editor through model transaction instead of native drop
        event.preventDefault();
        if (
          comparePoints(dropPt, from) >= 0 &&
          comparePoints(dropPt, to) <= 0
        ) {
          return;
        }
        const movedText = dt?.getData('text/plain') || activeSession.plainText;
        if (!draggedSlice && !movedText) return;
        runTx(
          (tx) => {
            const sel: TextSelection = {
              anchor: from,
              focus: to,
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            };
            const fromBlockPath = resolveBlockPathForPoint(from);
            const toBlockPath = resolveBlockPathForPoint(to);
            const fromParent = fromBlockPath.slice(0, -1);
            const toParent = toBlockPath.slice(0, -1);
            const fromBlockIdx = fromBlockPath.at(-1) ?? 0;
            const toBlockIdx = toBlockPath.at(-1) ?? 0;
            const fromBlockStart = tx.points.start(fromBlockPath, root);
            const toBlockEnd = tx.points.end(toBlockPath, root);
            const parentSiblings =
              fromParent.length === 0
                ? tx.children(root)
                : (() => {
                    const pNode = getNodeAtDoc(tx.getValue(), fromParent, root);
                    return pNode && isElementNode(pNode) ? pNode.children : [];
                  })();
            const fromBlockNode = getNodeAtDoc(
              tx.getValue(),
              fromBlockPath,
              root
            );
            const isFromListBlock = Boolean(
              fromBlockNode &&
              isElementNode(fromBlockNode) &&
              (typeof fromBlockNode.listType === 'string' ||
                typeof fromBlockNode.listStyleType === 'string')
            );
            const removedCount = toBlockIdx - fromBlockIdx + 1;
            const isWholeSiblingBlocks = Boolean(
              pathEquals(fromParent, toParent) &&
              fromBlockIdx <= toBlockIdx &&
              parentSiblings.length > removedCount &&
              fromBlockStart &&
              pathEquals(from.path, fromBlockStart.path) &&
              from.offset === fromBlockStart.offset &&
              toBlockEnd &&
              pathEquals(to.path, toBlockEnd.path) &&
              to.offset === toBlockEnd.offset &&
              (removedCount > 1 || isFromListBlock)
            );
            const collectBlockLeaves = (
              docVal: ReturnType<Transaction['getValue']>,
              blockPath: Path
            ): Array<{ readonly path: Path; readonly text: string }> => {
              const leaves: Array<{
                readonly path: Path;
                readonly text: string;
              }> = [];
              const visit = (
                node: Descendant | null | undefined,
                path: Path
              ) => {
                if (!node) return;
                if (isTextNode(node)) {
                  leaves.push({ path, text: node.text });
                  return;
                }
                if (isElementNode(node)) {
                  for (let i = 0; i < node.children.length; i += 1) {
                    visit(node.children[i], [...path, i]);
                  }
                }
              };
              visit(getNodeAtDoc(docVal, blockPath, root), blockPath);
              return leaves;
            };
            const measurePointInBlock = (
              docVal: ReturnType<Transaction['getValue']>,
              blockPath: Path,
              pt: Point
            ): { readonly charOffset: number; readonly totalLen: number } => {
              const leaves = collectBlockLeaves(docVal, blockPath);
              let totalLen = 0;
              let charOffset = 0;
              let found = false;
              for (const leaf of leaves) {
                if (!found && pathEquals(leaf.path, pt.path)) {
                  charOffset = totalLen + pt.offset;
                  found = true;
                }
                totalLen += leaf.text.length;
              }
              return { charOffset: found ? charOffset : totalLen, totalLen };
            };
            const resolveCharOffsetInBlock = (
              docVal: ReturnType<Transaction['getValue']>,
              blockPath: Path,
              charOffset: number
            ): Point | null => {
              const leaves = collectBlockLeaves(docVal, blockPath);
              if (leaves.length === 0) return null;
              let remaining = Math.max(0, charOffset);
              for (let i = 0; i < leaves.length; i += 1) {
                const leaf = leaves[i];
                const isLast = i === leaves.length - 1;
                if (
                  remaining < leaf.text.length ||
                  (remaining === leaf.text.length && isLast)
                ) {
                  return { offset: remaining, path: leaf.path };
                }
                remaining -= leaf.text.length;
              }
              const last = leaves.at(-1);
              return last
                ? { offset: last.text.length, path: last.path }
                : null;
            };
            const beforeDoc = tx.getValue();
            const dropBlockPath = resolveBlockPathForPoint(dropPt);
            const dropInSameSingleBlock =
              pathEquals(fromBlockPath, toBlockPath) &&
              pathEquals(dropBlockPath, fromBlockPath);
            const dropMeasureBefore = measurePointInBlock(
              beforeDoc,
              dropBlockPath,
              dropPt
            );
            const fromMeasureBefore = measurePointInBlock(
              beforeDoc,
              fromBlockPath,
              from
            );
            const toMeasureBefore = measurePointInBlock(
              beforeDoc,
              toBlockPath,
              to
            );
            const beforeParentSiblingCount = parentSiblings.length;
            const dropAfterSel = comparePoints(dropPt, to) > 0;
            if (isWholeSiblingBlocks) {
              tx.removeNodes(fromParent, fromBlockIdx, removedCount, root);
            } else {
              deleteSelectionInTx(tx, sel, 'delete');
            }
            const afterDoc = tx.getValue();
            const afterParentSiblings =
              fromParent.length === 0
                ? tx.children(root)
                : (() => {
                    const pNode = getNodeAtDoc(afterDoc, fromParent, root);
                    return pNode && isElementNode(pNode) ? pNode.children : [];
                  })();
            const actualBlocksRemoved = Math.max(
              0,
              beforeParentSiblingCount - afterParentSiblings.length
            );
            let targetPt = dropPt;
            if (isWholeSiblingBlocks) {
              if (dropAfterSel && actualBlocksRemoved > 0) {
                const depth = fromParent.length;
                if (
                  dropPt.path.length > depth &&
                  fromParent.every((seg, i) => dropPt.path[i] === seg) &&
                  dropPt.path[depth] > toBlockIdx
                ) {
                  const nextPath = dropPt.path.slice();
                  nextPath[depth] -= actualBlocksRemoved;
                  targetPt = { offset: dropPt.offset, path: nextPath };
                }
              }
            } else if (dropInSameSingleBlock) {
              const afterBlockLeaves = collectBlockLeaves(
                afterDoc,
                dropBlockPath
              );
              const afterTotalLen = afterBlockLeaves.reduce(
                (sum, leaf) => sum + leaf.text.length,
                0
              );
              const physicalRemoved = Math.max(
                0,
                dropMeasureBefore.totalLen - afterTotalLen
              );
              const nextCharOffset = dropAfterSel
                ? Math.max(0, dropMeasureBefore.charOffset - physicalRemoved)
                : dropMeasureBefore.charOffset;
              targetPt =
                resolveCharOffsetInBlock(
                  afterDoc,
                  dropBlockPath,
                  nextCharOffset
                ) ?? dropPt;
            } else if (
              dropAfterSel &&
              pathEquals(fromParent, toParent) &&
              fromBlockIdx < toBlockIdx
            ) {
              const depth = fromParent.length;
              if (actualBlocksRemoved > 0) {
                if (pathEquals(dropBlockPath, toBlockPath)) {
                  const nextCharOffset =
                    fromMeasureBefore.charOffset +
                    Math.max(
                      0,
                      dropMeasureBefore.charOffset - toMeasureBefore.charOffset
                    );
                  targetPt = resolveCharOffsetInBlock(
                    afterDoc,
                    fromBlockPath,
                    nextCharOffset
                  ) ?? {
                    offset: from.offset + (dropPt.offset - to.offset),
                    path: from.path,
                  };
                } else if (
                  dropPt.path.length > depth &&
                  fromParent.every((seg, i) => dropPt.path[i] === seg) &&
                  dropPt.path[depth] > toBlockIdx
                ) {
                  const nextPath = dropPt.path.slice();
                  nextPath[depth] -= actualBlocksRemoved;
                  targetPt = { offset: dropPt.offset, path: nextPath };
                }
              } else if (pathEquals(dropBlockPath, toBlockPath)) {
                const afterDropLeaves = collectBlockLeaves(
                  afterDoc,
                  dropBlockPath
                );
                const afterDropLen = afterDropLeaves.reduce(
                  (sum, leaf) => sum + leaf.text.length,
                  0
                );
                const physicalRemoved = Math.max(
                  0,
                  dropMeasureBefore.totalLen - afterDropLen
                );
                targetPt =
                  resolveCharOffsetInBlock(
                    afterDoc,
                    dropBlockPath,
                    Math.max(0, dropMeasureBefore.charOffset - physicalRemoved)
                  ) ?? dropPt;
              }
            }
            const targetLeaf = getNodeAtDoc(afterDoc, targetPt.path, root);
            const safeOffset =
              targetLeaf && isTextNode(targetLeaf)
                ? Math.max(0, Math.min(targetPt.offset, targetLeaf.text.length))
                : targetPt.offset;
            const safeTargetPt: Point = {
              offset: safeOffset,
              path: targetPt.path,
            };
            if (draggedSlice && draggedSlice.content.length > 0) {
              const targetSel: TextSelection = {
                anchor: safeTargetPt,
                focus: safeTargetPt,
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              };
              commitCollapsedSelection(tx, safeTargetPt);
              tx.slice.replace(draggedSlice, {
                at: targetSel,
                ...(root !== undefined ? { root } : {}),
              });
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
        return;
      }
      // native-override: cross-editor or copy-modifier text drag inserts payload via model without native DOM drop
      event.preventDefault();
      const dt = event.dataTransfer;
      endActiveDragSession(doc);
      if (insertDroppedFragmentOrText(dt, dropPt)) {
        return;
      }
      if (activeSession.plainText) {
        const fallbackText = activeSession.plainText;
        runTx(
          (tx) => {
            const targetLeaf = getNodeAtDoc(tx.getValue(), dropPt.path, root);
            const safeOffset =
              targetLeaf && isTextNode(targetLeaf)
                ? Math.max(0, Math.min(dropPt.offset, targetLeaf.text.length))
                : dropPt.offset;
            tx.insertText(dropPt.path, safeOffset, fallbackText, root);
            commitCollapsedSelection(tx, {
              offset: safeOffset + fallbackText.length,
              path: dropPt.path,
            });
          },
          'dom:drag-drop',
          false
        );
        editable.focus({ preventScroll: true });
        syncSelectionToDOM();
      }
      return;
    }

    const drag = activeTextDrag;
    if (drag) {
      activeTextDrag = null;
      if (
        ctx.isReadOnly() ||
        isForeignClipboardTarget(rawEvent.target) ||
        !isSessionBound(drag.boundSession, drag.boundEpoch)
      ) {
        return;
      }
      const dropPt = resolveCaretPointFromCoords(
        coords.clientX,
        coords.clientY
      );
      if (!dropPt) return;
      // native-override: move legacy intra-editor dragged text range through model transaction instead of native drop
      event.preventDefault();
      if (
        comparePoints(dropPt, drag.from) >= 0 &&
        comparePoints(dropPt, drag.to) <= 0
      ) {
        return;
      }
      const draggedSlice =
        drag.slicePayload ??
        decodeBuiltInClipboardSlice(event.dataTransfer, '');
      const movedText = event.dataTransfer?.getData('text/plain') || drag.text;
      if (!draggedSlice && !movedText) return;
      runTx(
        (tx) => {
          const sel: TextSelection = {
            anchor: drag.from,
            focus: drag.to,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          };
          let targetPt = dropPt;
          if (
            comparePoints(dropPt, drag.to) > 0 &&
            pathEquals(drag.from.path, drag.to.path) &&
            pathEquals(dropPt.path, drag.from.path)
          ) {
            targetPt = {
              offset: dropPt.offset - (drag.to.offset - drag.from.offset),
              path: dropPt.path,
            };
          }
          deleteSelectionInTx(tx, sel, 'delete');
          const targetLeaf = getNodeAtDoc(tx.getValue(), targetPt.path, root);
          const safeOffset =
            targetLeaf && isTextNode(targetLeaf)
              ? Math.max(0, Math.min(targetPt.offset, targetLeaf.text.length))
              : targetPt.offset;
          const safeTargetPt: Point = {
            offset: safeOffset,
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
      return;
    }

    // External or post-dragend drop (e.g. external files, text, HTML, or cross-editor fragment after dragend).
    if (ctx.isReadOnly() || isForeignClipboardTarget(rawEvent.target)) return;
    const droppedFiles = event.dataTransfer?.files;
    if (droppedFiles && droppedFiles.length > 0) {
      const submitFn = getUploadSubmitFn();
      if (submitFn) {
        // native-override: editor upload plugin consumes dropped files instead of browser navigating to dropped file
        event.preventDefault();
        const targetNode =
          coords.target instanceof Node
            ? coords.target
            : rawEvent.target instanceof Node
              ? rawEvent.target
              : null;
        let blockEl = targetNode
          ? findEnclosingBlockEl(editable, targetNode, getSelectionHintIdx())
          : null;
        if (!blockEl) {
          const fromPoint = doc.elementFromPoint?.(
            coords.clientX,
            coords.clientY
          );
          if (fromPoint && inEditable(fromPoint)) {
            blockEl = findEnclosingBlockEl(
              editable,
              fromPoint,
              getSelectionHintIdx()
            );
          }
        }
        let submitOpts: Record<string, unknown> = {};
        if (blockEl && typeof blockEl.__edBlockIdx === 'number') {
          const targetBlock = getBlock(blockEl.__edBlockIdx);
          const blockKey = targetBlock
            ? editor.read.key(targetBlock, root)
            : null;
          if (blockKey !== null) {
            const rect = blockEl.getBoundingClientRect();
            const isAfter = coords.clientY > rect.top + rect.height / 2;
            submitOpts = isAfter ? { after: blockKey } : { before: blockKey };
          }
        }
        submitFn(droppedFiles, submitOpts);
        return;
      }
      return;
    }
    const dropPt = resolveCaretPointFromCoords(coords.clientX, coords.clientY);
    if (!dropPt) return;
    if (insertDroppedFragmentOrText(event.dataTransfer, dropPt)) {
      // native-override: editor inserted dropped fragment, HTML, URL, or text through model transaction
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
  let pendingBottomPaddingClick:
    | Readonly<{ eligible: true; x: number; y: number }>
    | Readonly<{ eligible: false }>
    | null = null;
  const isScrollbarClick = (
    element: HTMLElement,
    clientX: number,
    clientY: number
  ): boolean => {
    const box = element.getBoundingClientRect();
    const scaleX =
      element.offsetWidth && Math.abs(box.width - element.offsetWidth) >= 1
        ? box.width / element.offsetWidth
        : 1;
    const scaleY =
      element.offsetHeight && Math.abs(box.height - element.offsetHeight) >= 1
        ? box.height / element.offsetHeight
        : 1;
    const x = (clientX - box.left) / scaleX - element.clientLeft;
    const y = (clientY - box.top) / scaleY - element.clientTop;
    return (
      (element.scrollHeight > element.clientHeight &&
        (x < 0 || x >= element.clientWidth)) ||
      (element.scrollWidth > element.clientWidth && y >= element.clientHeight)
    );
  };
  const captureBottomPaddingPointerDown = (
    event: Event
  ):
    | Readonly<{ eligible: true; x: number; y: number }>
    | Readonly<{ eligible: false }> => {
    const mEv = event as MouseEvent;
    const hasTrailingBlock =
      editor.kit.pluginsByKey.has('trailingBlock') &&
      !editor.kit.pluginsByKey.has('singleBlock');
    if (
      !hasTrailingBlock ||
      ctx.isReadOnly() ||
      isSetRoot() ||
      event.defaultPrevented ||
      editable.hasAttribute('data-editor-marquee-active') ||
      event.target !== editable ||
      mEv.button !== 0 ||
      mEv.detail > 1 ||
      mEv.shiftKey ||
      mEv.ctrlKey ||
      mEv.metaKey ||
      mEv.altKey ||
      isScrollbarClick(editable, mEv.clientX, mEv.clientY)
    ) {
      return { eligible: false };
    }
    const totalBlocks = editor.read.blockCount(root);
    if (totalBlocks > 0) {
      const lastBlockEl = slotView.getBlockElement(totalBlocks - 1);
      if (lastBlockEl && lastBlockEl.isConnected) {
        const lastRect = lastBlockEl.getBoundingClientRect();
        if (
          (lastRect.height > 0 || lastRect.width > 0) &&
          mEv.clientY > lastRect.bottom + 2
        ) {
          return { eligible: true, x: mEv.clientX, y: mEv.clientY };
        }
      }
    }
    return { eligible: false };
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
        !isForeign(event.target)
      ) {
        const targetNode = event.target instanceof Node ? event.target : null;
        const blockEl = targetNode
          ? findEnclosingBlockEl(editable, targetNode, getSelectionHintIdx())
          : null;
        if (blockEl && typeof blockEl.__edBlockIdx === 'number') {
          const blockIdx = blockEl.__edBlockIdx;
          const topBlock = getBlock(blockIdx);
          if (topBlock && isElementNode(topBlock) && !isVoidBlock(topBlock)) {
            let hitPt: Point | null = null;
            const docAny = doc as unknown as {
              caretPositionFromPoint?: (
                x: number,
                y: number
              ) => {
                readonly offset: number;
                readonly offsetNode: Node;
              } | null;
              caretRangeFromPoint?: (
                x: number,
                y: number
              ) => globalThis.Range | null;
            };
            if (typeof docAny.caretRangeFromPoint === 'function') {
              const r = docAny.caretRangeFromPoint(
                mouseEv.clientX,
                mouseEv.clientY
              );
              if (r && inEditable(r.startContainer)) {
                hitPt = fromDOMPoint(
                  editable,
                  getBlock,
                  r.startContainer,
                  r.startOffset,
                  blockIdx
                );
              }
            }
            if (!hitPt && typeof docAny.caretPositionFromPoint === 'function') {
              const pos = docAny.caretPositionFromPoint(
                mouseEv.clientX,
                mouseEv.clientY
              );
              if (pos && inEditable(pos.offsetNode)) {
                hitPt = fromDOMPoint(
                  editable,
                  getBlock,
                  pos.offsetNode,
                  pos.offset,
                  blockIdx
                );
              }
            }
            if (!hitPt && targetNode) {
              hitPt = fromDOMPoint(editable, getBlock, targetNode, 0, blockIdx);
            }
            const hitLeaf = hitPt ? readNode(hitPt.path) : null;
            let startPt: Point;
            let endPt: Point;
            if (
              hitPt &&
              hitLeaf &&
              isTextNode(hitLeaf) &&
              hitLeaf.text.includes('\n')
            ) {
              const txt = hitLeaf.text;
              const off = Math.max(0, Math.min(hitPt.offset, txt.length));
              const prevNl = off > 0 ? txt.lastIndexOf('\n', off - 1) : -1;
              const lineStart = prevNl !== -1 ? prevNl + 1 : 0;
              const nextNl = txt.indexOf('\n', off);
              const lineEnd = nextNl !== -1 ? nextNl : txt.length;
              startPt = { offset: lineStart, path: hitPt.path };
              endPt = { offset: lineEnd, path: hitPt.path };
            } else {
              const resolvedBlockPath = hitPt
                ? resolveBlockPathForPoint(hitPt)
                : [blockIdx];
              const resolvedBlock = readNode(resolvedBlockPath);
              const targetBlockPath =
                resolvedBlock &&
                isElementNode(resolvedBlock) &&
                !isVoidBlock(resolvedBlock)
                  ? resolvedBlockPath
                  : [blockIdx];
              const targetBlock =
                resolvedBlock &&
                isElementNode(resolvedBlock) &&
                !isVoidBlock(resolvedBlock)
                  ? resolvedBlock
                  : topBlock;
              startPt = {
                offset: 0,
                path: findFirstLeafPath(targetBlock.children, targetBlockPath),
              };
              endPt = findLastLeafPoint(targetBlock, targetBlockPath);
              ps.tripleClickedBlockPath = [...targetBlockPath];
            }
            ps.pointerDownInEditable = true;
            ps.pendingKeyNavClamp = null;
            ps.focusNonTextGuardUntil = 0;
            // native-override: triple-click selects entire logical block in model instead of spilling into adjacent blocks
            mouseEv.preventDefault();
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: withRoot(startPt),
                  focus: withRoot(endPt),
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
              },
              { origin: 'dom:selection', save: false }
            );
            editable.focus({ preventScroll: true });
            syncSelectionToDOM();
            return;
          }
        }
      }
      if (
        mouseEv.button === 2 &&
        mouseEv.detail === 1 &&
        !mouseEv.shiftKey &&
        !mouseEv.ctrlKey &&
        !mouseEv.metaKey &&
        !mouseEv.altKey &&
        event.target instanceof Node &&
        inEditable(event.target) &&
        !foreignSurfaces.contains(event.target) &&
        !isInsideNestedEditorRoot(editable, event.target)
      ) {
        const domSelNow = getDomSel();
        if (
          domSelNow &&
          domSelNow.rangeCount > 0 &&
          !domSelNow.isCollapsed &&
          domSelNow.anchorNode &&
          inEditable(domSelNow.anchorNode)
        ) {
          const domSelRange = readDOMSelectionRange(domSelNow);
          const rangeRects = domSelRange
            ? Array.from(domSelRange.getClientRects())
            : [];
          const insideExpanded = rangeRects.some(
            (r) =>
              mouseEv.clientX >= r.left &&
              mouseEv.clientX <= r.right &&
              mouseEv.clientY >= r.top &&
              mouseEv.clientY <= r.bottom
          );
          if (!insideExpanded) {
            const codeBlockEl = findEnclosingBlockEl(
              editable,
              event.target,
              getSelectionHintIdx()
            );
            if (codeBlockEl && typeof codeBlockEl.__edBlockIdx === 'number') {
              const codeBlockIdx = codeBlockEl.__edBlockIdx;
              const codeBlockNode = getBlock(codeBlockIdx);
              if (
                codeBlockNode &&
                isElementNode(codeBlockNode) &&
                isCodeBlockType(codeBlockNode.type)
              ) {
                const snappedCodePt = resolveCodeBlockLineClickPoint(
                  mouseEv.clientX,
                  mouseEv.clientY,
                  codeBlockIdx,
                  codeBlockNode
                );
                if (snappedCodePt) {
                  ps.pointerDownInEditable = true;
                  ps.pendingKeyNavClamp = null;
                  ps.focusNonTextGuardUntil = 0;
                  editor.tx(
                    (tx) => {
                      commitCollapsedSelection(tx, snappedCodePt);
                    },
                    { origin: 'dom:selection', save: false }
                  );
                  editable.focus({ preventScroll: true });
                  syncSelectionToDOM();
                  return;
                }
              }
            }
          }
        }
      }
      if (mouseEv.button === 0) {
        ps.tripleClickedBlockPath = null;
        const clickTargetNode =
          event.target instanceof Node ? event.target : null;
        const clickTargetEl =
          clickTargetNode instanceof HTMLElement
            ? clickTargetNode
            : (clickTargetNode?.parentElement ?? null);
        if (
          clickTargetEl &&
          inEditable(clickTargetEl) &&
          !isInsideNestedEditorRoot(editable, clickTargetEl) &&
          !foreignSurfaces.contains(clickTargetEl)
        ) {
          const clickedBlockEl = findEnclosingBlockEl(
            editable,
            clickTargetEl,
            getSelectionHintIdx()
          );
          if (
            clickedBlockEl &&
            typeof clickedBlockEl.__edBlockIdx === 'number'
          ) {
            const clickedBlockIdx = clickedBlockEl.__edBlockIdx;
            const clickedBlockNode = getBlock(clickedBlockIdx);
            let objBlockPath: Path | null = null;
            let objBlockEl: HTMLElement | null = null;
            if (isObjectBlock(clickedBlockNode)) {
              objBlockPath = [clickedBlockIdx];
              objBlockEl = clickedBlockEl;
            } else if (clickedBlockNode && isElementNode(clickedBlockNode)) {
              let scan: HTMLElement | null = clickTargetEl;
              while (scan && scan !== clickedBlockEl) {
                if (
                  hasAttr(scan, ATTR_WIDGET_KEY) ||
                  getAttr(scan, ATTR_NODE) === 'element'
                ) {
                  const candPath = resolveVoidElementPath(scan);
                  const candNode = candPath ? readNode(candPath) : null;
                  if (candPath && isObjectBlock(candNode)) {
                    objBlockPath = candPath;
                    objBlockEl = scan;
                    break;
                  }
                }
                scan = scan.parentElement;
              }
            }
            if (objBlockPath && objBlockEl) {
              const captionEl = findObjectCaptionEl(objBlockEl);
              const inVisibleCaption = Boolean(
                captionEl &&
                captionEl.contains(clickTargetEl) &&
                isCaptionElementVisible(captionEl, objBlockEl)
              );
              const isInteractiveControl = Boolean(
                clickTargetEl.closest(
                  'button, input, textarea, select, a, [role="button"], [role="menuitem"], [data-toolbar]'
                )
              );
              const isMediaPlayer = Boolean(
                clickTargetEl.closest('audio, video')
              );
              const isResizeOrDraggable = Boolean(
                clickTargetEl.closest(
                  '[data-resize-handle], [role="separator"], [draggable="true"]'
                )
              );
              if (!inVisibleCaption && !isInteractiveControl) {
                ps.pointerDownInEditable = true;
                ps.pointerDownSelectedObject = true;
                ps.objectSelectPointerEvent = event;
                ps.pendingKeyNavClamp = null;
                ps.focusNonTextGuardUntil = performance.now() + 300;
                const targetObjPath = objBlockPath;
                if (!isResizeOrDraggable && !isMediaPlayer) {
                  // native-override: clicking non-draggable object block selects node in model without triggering native text caret
                  mouseEv.preventDefault();
                } else if (isMediaPlayer) {
                  // native-override: clicking media player wrapper selects object node cleanly without native browser focus steal
                  mouseEv.preventDefault();
                }
                editor.tx(
                  (tx) => {
                    commitObjectNodeSelection(tx, targetObjPath);
                  },
                  { origin: 'dom:selection', save: false }
                );
                editable.focus({ preventScroll: true });
                const domSel = getDomSel();
                if (
                  domSel &&
                  domSel.rangeCount > 0 &&
                  ((domSel.anchorNode && inEditable(domSel.anchorNode)) ||
                    (domSel.focusNode && inEditable(domSel.focusNode)))
                ) {
                  ps.suppressSelectionSync = true;
                  try {
                    clearDOMSelection(domSel);
                    setCachedDomSel(null, 0, null, 0);
                  } finally {
                    ps.suppressSelectionSync = false;
                  }
                }
                syncSelectionToDOM();
                return;
              }
            }
          }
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
          mouseEv.detail === 1 &&
          !mouseEv.shiftKey &&
          !mouseEv.ctrlKey &&
          !mouseEv.metaKey &&
          !mouseEv.altKey &&
          event.target instanceof Node &&
          inEditable(event.target) &&
          !foreignSurfaces.contains(event.target) &&
          !isInsideNestedEditorRoot(editable, event.target)
        ) {
          const codeBlockEl = findEnclosingBlockEl(
            editable,
            event.target,
            getSelectionHintIdx()
          );
          if (codeBlockEl && typeof codeBlockEl.__edBlockIdx === 'number') {
            const codeBlockIdx = codeBlockEl.__edBlockIdx;
            const codeBlockNode = getBlock(codeBlockIdx);
            if (
              codeBlockNode &&
              isElementNode(codeBlockNode) &&
              isCodeBlockType(codeBlockNode.type)
            ) {
              const snappedCodePt = resolveCodeBlockLineClickPoint(
                mouseEv.clientX,
                mouseEv.clientY,
                codeBlockIdx,
                codeBlockNode
              );
              if (snappedCodePt) {
                ps.pointerDownInEditable = true;
                ps.pendingKeyNavClamp = null;
                ps.focusNonTextGuardUntil = 0;
                // native-override: clicking past code-block line end snaps caret to logical line end in model
                mouseEv.preventDefault();
                editor.tx(
                  (tx) => {
                    commitCollapsedSelection(tx, snappedCodePt);
                  },
                  { origin: 'dom:selection', save: false }
                );
                editable.focus({ preventScroll: true });
                syncSelectionToDOM();
                return;
              }
            }
          }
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
              )))
        ) {
          let sideTableBlockEl: EditorDomElement | null = null;
          if (event.target === editable) {
            const hintIdx = getSelectionHintIdx();
            for (const kid of Array.from(editable.children)) {
              if (isForeign(kid)) continue;
              const targetKid =
                getAttr(kid, 'data-virtual-slot') === 'true' &&
                typeof (kid as EditorDomElement).__edBlockIdx !== 'number'
                  ? kid.firstElementChild
                  : kid;
              if (!targetKid) continue;
              const cand = findEnclosingBlockEl(editable, targetKid, hintIdx);
              if (!cand || typeof cand.__edBlockIdx !== 'number') continue;
              const candNode = getBlock(cand.__edBlockIdx);
              if (!candNode || !isTableGridNode(candNode)) continue;
              const r = cand.getBoundingClientRect();
              if (
                (r.width > 0 || r.height > 0) &&
                mouseEv.clientY >= r.top - 4 &&
                mouseEv.clientY <= r.bottom + 4
              ) {
                sideTableBlockEl = cand;
                break;
              }
            }
          } else {
            const cand = findEnclosingBlockEl(
              editable,
              event.target,
              getSelectionHintIdx()
            );
            if (cand && typeof cand.__edBlockIdx === 'number') {
              const candNode = getBlock(cand.__edBlockIdx);
              if (candNode && isTableGridNode(candNode)) {
                sideTableBlockEl = cand;
              }
            }
          }
          if (
            sideTableBlockEl &&
            typeof sideTableBlockEl.__edBlockIdx === 'number'
          ) {
            const tableIdx = sideTableBlockEl.__edBlockIdx;
            const tableNode = getBlock(tableIdx);
            const tableEl =
              sideTableBlockEl.tagName === 'TABLE'
                ? sideTableBlockEl
                : sideTableBlockEl.querySelector<HTMLElement>('table');
            if (tableNode && isElementNode(tableNode) && tableEl) {
              const tableRect = tableEl.getBoundingClientRect();
              const isLeftSide = mouseEv.clientX < tableRect.left;
              const isRightSide = mouseEv.clientX > tableRect.right;
              if (
                tableRect.width > 0 &&
                tableRect.height > 0 &&
                (isLeftSide || isRightSide) &&
                mouseEv.clientY >= tableRect.top - 4 &&
                mouseEv.clientY <= tableRect.bottom + 4
              ) {
                const trEls = Array.from(
                  tableEl.querySelectorAll<HTMLElement>('tr')
                ).filter((tr) => tr.closest('table') === tableEl);
                let bestRowIdx = -1;
                let bestRowDist = Number.POSITIVE_INFINITY;
                for (let rIdx = 0; rIdx < trEls.length; rIdx += 1) {
                  const trRect = trEls[rIdx].getBoundingClientRect();
                  if (trRect.height === 0 && trRect.width === 0) continue;
                  if (
                    mouseEv.clientY >= trRect.top &&
                    mouseEv.clientY <= trRect.bottom
                  ) {
                    bestRowIdx = rIdx;
                    break;
                  }
                  const dist =
                    mouseEv.clientY < trRect.top
                      ? trRect.top - mouseEv.clientY
                      : mouseEv.clientY - trRect.bottom;
                  if (dist < bestRowDist) {
                    bestRowDist = dist;
                    bestRowIdx = rIdx;
                  }
                }
                if (bestRowIdx >= 0 && bestRowIdx < tableNode.children.length) {
                  const rowNode = tableNode.children[bestRowIdx];
                  if (
                    rowNode &&
                    isElementNode(rowNode) &&
                    rowNode.children.length > 0
                  ) {
                    const cellIdx = isLeftSide
                      ? 0
                      : rowNode.children.length - 1;
                    const cellNode = rowNode.children[cellIdx];
                    const cellPath: Path = [tableIdx, bestRowIdx, cellIdx];
                    if (cellNode) {
                      const targetPt: Point = isLeftSide
                        ? isElementNode(cellNode)
                          ? {
                              offset: 0,
                              path: findFirstLeafPath(
                                cellNode.children,
                                cellPath
                              ),
                            }
                          : { offset: 0, path: cellPath }
                        : findLastLeafPoint(cellNode, cellPath);
                      ps.pointerDownInEditable = true;
                      ps.pendingKeyNavClamp = null;
                      ps.focusNonTextGuardUntil = 0;
                      // native-override: clicking table cell padding snaps caret into clicked cell in model instead of wrong edge
                      mouseEv.preventDefault();
                      editor.tx(
                        (tx) => {
                          commitCollapsedSelection(tx, targetPt);
                        },
                        { origin: 'dom:padding-click', save: false }
                      );
                      editable.focus({ preventScroll: true });
                      syncSelectionToDOM(undefined, true);
                      return;
                    }
                  }
                }
              }
            }
          }
        }
        if (
          mouseEv.detail === 1 &&
          !mouseEv.shiftKey &&
          event.target instanceof HTMLElement
        ) {
          let blockEl = findEnclosingBlockEl(
            editable,
            event.target,
            getSelectionHintIdx()
          );
          if (!blockEl && event.target === editable) {
            let closestEl: EditorDomElement | null = null;
            let closestDist = Number.POSITIVE_INFINITY;
            const hintIdx = getSelectionHintIdx();
            for (const kid of Array.from(editable.children)) {
              if (isForeign(kid)) continue;
              const targetKid =
                getAttr(kid, 'data-virtual-slot') === 'true' &&
                typeof (kid as EditorDomElement).__edBlockIdx !== 'number'
                  ? kid.firstElementChild
                  : kid;
              if (
                !targetKid ||
                (!isElOrWidgetDom(targetKid) &&
                  typeof (targetKid as EditorDomElement).__edBlockIdx !==
                    'number')
              ) {
                continue;
              }
              const candidate = findEnclosingBlockEl(
                editable,
                targetKid,
                hintIdx
              );
              if (!candidate || typeof candidate.__edBlockIdx !== 'number') {
                continue;
              }
              const rect = candidate.getBoundingClientRect();
              if (rect.width === 0 && rect.height === 0) continue;
              if (
                mouseEv.clientY >= rect.top - 4 &&
                mouseEv.clientY <= rect.bottom + 4
              ) {
                blockEl = candidate;
                break;
              }
              const dist =
                mouseEv.clientY < rect.top
                  ? rect.top - mouseEv.clientY
                  : mouseEv.clientY - rect.bottom;
              if (dist < closestDist) {
                closestDist = dist;
                closestEl = candidate;
              }
            }
            if (!blockEl) blockEl = closestEl;
          }
          if (blockEl && typeof blockEl.__edBlockIdx === 'number') {
            const blockIdx = blockEl.__edBlockIdx;
            const blockNode = getBlock(blockIdx);
            if (
              blockNode &&
              isElementNode(blockNode) &&
              blockNode.children.length >= 2
            ) {
              const lastIdx = blockNode.children.length - 1;
              const lastChild = blockNode.children[lastIdx];
              const prevChild = blockNode.children[lastIdx - 1];
              if (
                isTextNode(lastChild) &&
                lastChild.text.length === 0 &&
                isElementNode(prevChild) &&
                isInlineTypeName(prevChild.type, isSchemaInline)
              ) {
                const container = getContentContainer(blockEl);
                const inlineEls = Array.from(container.children).filter(
                  (ch): ch is HTMLElement => isElOrWidgetDom(ch)
                );
                const lastInlineEl = inlineEls.at(-1);
                if (lastInlineEl && !lastInlineEl.contains(event.target)) {
                  const measureRect = (el: HTMLElement): DOMRect | null => {
                    const rects = el.getClientRects();
                    if (rects.length > 0) {
                      const r = rects.item(rects.length - 1);
                      if (r && (r.width > 0 || r.height > 0)) return r;
                    }
                    const br = el.getBoundingClientRect();
                    return br.width > 0 || br.height > 0 ? br : null;
                  };
                  const innerInlineEl = lastInlineEl.querySelector<HTMLElement>(
                    'a, [data-editor-node="element"]'
                  );
                  const lastRect =
                    measureRect(lastInlineEl) ??
                    (innerInlineEl ? measureRect(innerInlineEl) : null);
                  const clickedAfterTrailingInline =
                    lastRect !== null &&
                    (mouseEv.clientY > lastRect.bottom ||
                      (mouseEv.clientX >= lastRect.right &&
                        mouseEv.clientY >= lastRect.top - 4 &&
                        mouseEv.clientY <= lastRect.bottom + 4));
                  if (clickedAfterTrailingInline) {
                    const targetPt: Point = {
                      offset: 0,
                      path: [blockIdx, lastIdx],
                    };
                    ps.pointerDownInEditable = true;
                    ps.pendingKeyNavClamp = null;
                    ps.focusNonTextGuardUntil = 0;
                    // native-override: clicking past trailing inline element lands caret in trailing empty text leaf in model
                    mouseEv.preventDefault();
                    editor.tx(
                      (tx) => {
                        commitCollapsedSelection(tx, targetPt);
                      },
                      { origin: 'dom:selection', save: false }
                    );
                    editable.focus({ preventScroll: true });
                    syncSelectionToDOM();
                    return;
                  }
                }
              }
            }
          }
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
  const extendDragOntoBlockVoid = (rawEvent: Event): boolean => {
    if (!ps.pointerDownInEditable || !ps.pointerDownDragAnchor || isSetRoot()) {
      return false;
    }
    const resolveVoidBlockIdx = (node: Node | null): number | null => {
      if (!node || !inEditable(node)) return null;
      const blockEl = findEnclosingBlockEl(
        editable,
        node,
        getSelectionHintIdx()
      );
      if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
      const idx = blockEl.__edBlockIdx;
      if (idx === ps.pointerDownDragAnchor?.path[0]) return null;
      const blockNode = getBlock(idx);
      if (
        !blockNode ||
        !isElementNode(blockNode) ||
        !isVoidBlock(blockNode) ||
        isInlineTypeName(blockNode.type, isSchemaInline)
      ) {
        return null;
      }
      return idx;
    };
    const ev = rawEvent as MouseEvent;
    let targetIdx = resolveVoidBlockIdx(
      rawEvent.target instanceof Node ? rawEvent.target : null
    );
    if (
      targetIdx === null &&
      typeof ev.clientX === 'number' &&
      typeof ev.clientY === 'number' &&
      typeof doc.elementFromPoint === 'function'
    ) {
      targetIdx = resolveVoidBlockIdx(
        doc.elementFromPoint(ev.clientX, ev.clientY)
      );
    }
    if (targetIdx === null) return false;
    const blockNode = getBlock(targetIdx);
    if (!blockNode || !isElementNode(blockNode)) return false;
    const focusPt: Point = {
      offset: 0,
      path: findFirstLeafPath(blockNode.children, [targetIdx]),
    };
    applyClampedSelection(ps.pointerDownDragAnchor, focusPt);
    return true;
  };
  const onPointerDownDoc = (rawEvent: Event) => {
    ps.pointerDownInDoc = true;
    ps.pendingKeyNavClamp = null;
    if (rawEvent !== ps.objectSelectPointerEvent) {
      ps.focusNonTextGuardUntil = 0;
    }
    clearProgrammaticExportGuard();
  };
  const isScrollableDragContainer = (
    el: HTMLElement | null | undefined
  ): boolean => {
    if (!el || el === doc.body || el === doc.documentElement) return false;
    const ov = doc.defaultView?.getComputedStyle?.(el)?.overflowY;
    return (
      (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
      el.scrollHeight > el.clientHeight + 1
    );
  };
  const findActiveDragScrollContainer = (): HTMLElement | null => {
    if (
      options.scrollContainer &&
      isScrollableDragContainer(options.scrollContainer)
    ) {
      return options.scrollContainer;
    }
    let cur: HTMLElement | null = editable;
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      if (isScrollableDragContainer(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  };
  const getVisibleDragScrollBounds = (
    container: HTMLElement
  ): { readonly bottom: number; readonly top: number } | null => {
    const rect = container.getBoundingClientRect?.();
    if (!rect || rect.height <= 0) return null;
    const winObj = doc.defaultView;
    let top = Math.max(rect.top, 0);
    let bottom =
      winObj && winObj.innerHeight > 0
        ? Math.min(rect.bottom, winObj.innerHeight)
        : rect.bottom;
    let ancestor = container.parentElement;
    while (
      ancestor &&
      ancestor !== doc.body &&
      ancestor !== doc.documentElement
    ) {
      const ov = winObj?.getComputedStyle?.(ancestor)?.overflowY;
      if (
        ov === 'auto' ||
        ov === 'clip' ||
        ov === 'hidden' ||
        ov === 'overlay' ||
        ov === 'scroll'
      ) {
        const aRect = ancestor.getBoundingClientRect?.();
        if (aRect) {
          top = Math.max(top, aRect.top);
          bottom = Math.min(bottom, aRect.bottom);
        }
      }
      ancestor = ancestor.parentElement;
    }
    return bottom > top ? { bottom, top } : null;
  };
  const computeDragAutoScrollDelta = (
    direction: -1 | 1,
    intensity: number,
    now: number
  ): number => {
    const elapsed =
      dragAutoScrollDirection === direction && dragAutoScrollLastTime > 0
        ? now - dragAutoScrollLastTime
        : Number.POSITIVE_INFINITY;
    const isContinuous = elapsed > 0 && elapsed <= 200;
    const dt = isContinuous ? Math.min(elapsed, 64) : 1000 / 60;
    const carry = isContinuous ? dragAutoScrollRemainder : 0;
    const exact = direction * intensity * (28 * 60) * (dt / 1000) + carry;
    const truncated = Math.trunc(exact);
    const delta = truncated === 0 ? direction : truncated;
    dragAutoScrollDirection = direction;
    dragAutoScrollLastTime = now;
    dragAutoScrollRemainder = truncated === 0 ? 0 : exact - truncated;
    return delta;
  };
  const stepDragAutoScroll = (timestamp?: number) => {
    dragAutoScrollRafId = null;
    if (
      ctx.isDestroyed() ||
      !ps.pointerDownInEditable ||
      !ps.pointerDownDragAnchor
    ) {
      return;
    }
    const now = typeof timestamp === 'number' ? timestamp : performance.now();
    const container = findActiveDragScrollContainer();
    const winObj = doc.defaultView;
    let delta = 0;
    let clampedY = ps.lastDragClientY;
    if (container) {
      const box = getVisibleDragScrollBounds(container);
      if (!box) return;
      const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
      if (edgeSize <= 0) return;
      const topDistance = ps.lastDragClientY - box.top;
      const bottomDistance = box.bottom - ps.lastDragClientY;
      if (topDistance < edgeSize && container.scrollTop > 0) {
        const intensity = 1 - Math.max(0, topDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(-1, intensity, now);
        clampedY = Math.max(box.top + 4, ps.lastDragClientY);
      } else if (
        bottomDistance < edgeSize &&
        container.scrollTop + container.clientHeight <
          container.scrollHeight - 1
      ) {
        const intensity = 1 - Math.max(0, bottomDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(1, intensity, now);
        clampedY = Math.min(box.bottom - 4, ps.lastDragClientY);
      }
      if (delta === 0) {
        stopDragAutoScroll();
        return;
      }
      const beforeTop = container.scrollTop;
      container.scrollTop = Math.max(
        0,
        Math.min(
          container.scrollHeight - container.clientHeight,
          beforeTop + delta
        )
      );
      if (container.scrollTop !== beforeTop) {
        const nextFocus = resolveCaretPointFromCoords(
          ps.lastDragClientX,
          clampedY
        );
        if (nextFocus) {
          applyClampedSelection(ps.pointerDownDragAnchor, nextFocus);
        }
        if (typeof globalThis.requestAnimationFrame === 'function') {
          dragAutoScrollRafId =
            globalThis.requestAnimationFrame(stepDragAutoScroll);
        }
      }
      return;
    }
    if (winObj && winObj.innerHeight > 0) {
      const scrollingEl = doc.scrollingElement as HTMLElement | null;
      if (!scrollingEl || scrollingEl.scrollHeight <= winObj.innerHeight + 1) {
        return;
      }
      const edgeSize = Math.min(48, winObj.innerHeight / 2);
      const topDistance = ps.lastDragClientY;
      const bottomDistance = winObj.innerHeight - ps.lastDragClientY;
      if (topDistance < edgeSize && winObj.scrollY > 0) {
        const intensity = 1 - Math.max(0, topDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(-1, intensity, now);
        clampedY = Math.max(4, ps.lastDragClientY);
      } else if (
        bottomDistance < edgeSize &&
        winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1
      ) {
        const intensity = 1 - Math.max(0, bottomDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(1, intensity, now);
        clampedY = Math.min(winObj.innerHeight - 4, ps.lastDragClientY);
      }
      if (delta === 0) {
        stopDragAutoScroll();
        return;
      }
      const beforeY = winObj.scrollY;
      winObj.scrollBy(0, delta);
      if (winObj.scrollY !== beforeY) {
        const nextFocus = resolveCaretPointFromCoords(
          ps.lastDragClientX,
          clampedY
        );
        if (nextFocus) {
          applyClampedSelection(ps.pointerDownDragAnchor, nextFocus);
        }
        if (typeof globalThis.requestAnimationFrame === 'function') {
          dragAutoScrollRafId =
            globalThis.requestAnimationFrame(stepDragAutoScroll);
        }
      }
    }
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
    const container = findActiveDragScrollContainer();
    let inEdgeBand = false;
    if (container) {
      const box = getVisibleDragScrollBounds(container);
      if (box) {
        const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
        inEdgeBand =
          (ps.lastDragClientY - box.top < edgeSize &&
            container.scrollTop > 0) ||
          (box.bottom - ps.lastDragClientY < edgeSize &&
            container.scrollTop + container.clientHeight <
              container.scrollHeight - 1);
      }
    } else if (doc.defaultView && doc.defaultView.innerHeight > 0) {
      const winObj = doc.defaultView;
      const scrollingEl = doc.scrollingElement as HTMLElement | null;
      if (scrollingEl && scrollingEl.scrollHeight > winObj.innerHeight + 1) {
        const edgeSize = Math.min(48, winObj.innerHeight / 2);
        inEdgeBand =
          (ps.lastDragClientY < edgeSize && winObj.scrollY > 0) ||
          (winObj.innerHeight - ps.lastDragClientY < edgeSize &&
            winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1);
      }
    }
    if (inEdgeBand) {
      if (
        dragAutoScrollRafId === null &&
        typeof globalThis.requestAnimationFrame === 'function'
      ) {
        dragAutoScrollRafId =
          globalThis.requestAnimationFrame(stepDragAutoScroll);
      }
    } else {
      stopDragAutoScroll();
    }
  };
  const onPointerUpDoc = (rawEvent: Event) => {
    stopDragAutoScroll();
    const wasMarqueeDrag =
      ps.sawMarqueeDuringPointer ||
      editable.hasAttribute('data-editor-marquee-active');
    ps.sawMarqueeDuringPointer = false;
    const pendingInlineVoid = pendingDraggableInlineVoidClick;
    if (pendingInlineVoid) {
      pendingDraggableInlineVoidClick = null;
      ps.pointerDownInEditable = false;
      ps.pointerDownSelectedObject = false;
      ps.hasDragClientPos = false;
      ps.objectSelectPointerEvent = null;
      ps.pointerDownShiftKey = false;
      ps.pointerDownInDoc = false;
      ps.pointerAnchorMemberIdx = null;
      ps.pointerDownTableAnchor = null;
      ps.pointerDownDragAnchor = null;
      ps.touchPointerDownInEditable = false;
      if (
        !activeTextDrag &&
        !activeVoidBlockDrag &&
        !readActiveDragSession(doc) &&
        pendingInlineVoid.targetEl.isConnected
      ) {
        const livePath =
          resolveVoidElementPath(pendingInlineVoid.targetEl) ??
          pendingInlineVoid.voidPath;
        const liveNode = readNode(livePath);
        if (liveNode && isElementNode(liveNode)) {
          const targetPt: Point = {
            offset: 0,
            path: findFirstLeafPath(liveNode.children, livePath),
          };
          ps.pendingKeyNavClamp = null;
          ps.focusNonTextGuardUntil = 0;
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, targetPt);
            },
            { origin: 'dom:selection', save: false }
          );
          if (!ctx.isReadOnly()) {
            editable.focus({ preventScroll: true });
            syncSelectionToDOM();
          } else {
            editable.focus({ preventScroll: true });
          }
        }
      }
      return;
    }
    const pendingPadding = pendingBottomPaddingClick;
    if (pendingPadding) {
      pendingBottomPaddingClick = null;
    }
    if (pendingPadding?.eligible) {
      const upEv = rawEvent as MouseEvent;
      const movedTooFar =
        typeof upEv.clientX === 'number' &&
        typeof upEv.clientY === 'number' &&
        Math.max(
          Math.abs(upEv.clientX - pendingPadding.x),
          Math.abs(upEv.clientY - pendingPadding.y)
        ) >= TRAILING_CLICK_DRAG_DISTANCE;
      const rejectedByEvent =
        upEv.defaultPrevented ||
        (typeof upEv.button === 'number' && upEv.button !== 0) ||
        upEv.shiftKey ||
        upEv.ctrlKey ||
        upEv.metaKey ||
        upEv.altKey ||
        (upEv.target !== null && upEv.target !== editable);
      const curDomSel = getDomSel();
      const hasExpandedDomSel = Boolean(
        curDomSel &&
        curDomSel.rangeCount > 0 &&
        !curDomSel.isCollapsed &&
        curDomSel.anchorNode &&
        inEditable(curDomSel.anchorNode)
      );
      const hasTrailingBlock =
        editor.kit.pluginsByKey.has('trailingBlock') &&
        !editor.kit.pluginsByKey.has('singleBlock');
      if (
        hasTrailingBlock &&
        !rejectedByEvent &&
        !wasMarqueeDrag &&
        !movedTooFar &&
        !hasExpandedDomSel &&
        !ctx.isReadOnly() &&
        !isSetRoot() &&
        !compLease.active
      ) {
        const totalBlocks = editor.read.blockCount(root);
        if (totalBlocks > 0) {
          const lastIdx = totalBlocks - 1;
          const lastBlock = getBlock(lastIdx);
          const defaultParaType = getDefaultParagraphType();
          const isTrailingEmptyPlainPara = Boolean(
            lastBlock &&
            isElementNode(lastBlock) &&
            lastBlock.type === defaultParaType &&
            !lastBlock.listType &&
            !lastBlock.listStyleType &&
            !lastBlock.indent &&
            !lastBlock.align &&
            lastBlock.children.length === 1 &&
            isTextNode(lastBlock.children[0]) &&
            lastBlock.children[0].text.length === 0
          );
          if (isTrailingEmptyPlainPara) {
            ps.pointerDownInEditable = false;
            ps.pointerDownSelectedObject = false;
            ps.objectSelectPointerEvent = null;
            ps.pointerDownShiftKey = false;
            ps.pointerDownInDoc = false;
            ps.pointerAnchorMemberIdx = null;
            ps.pointerDownTableAnchor = null;
            ps.pointerDownDragAnchor = null;
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, { offset: 0, path: [lastIdx, 0] });
              },
              { origin: 'dom:selection', save: false }
            );
            editable.focus({ preventScroll: true });
            syncSelectionToDOM(undefined, true);
            return;
          }
          const authoredView = getEditorViewAuthored(editor);
          const authoredPort = authoredView
            ? undefined
            : (editor.getPort(AuthoredPolicyPort) as
                | {
                    readonly getMode?: () => 'editing' | 'suggesting';
                    readonly getViewMode?: () =>
                      | 'accepted'
                      | 'proposed'
                      | 'raw';
                  }
                | undefined);
          const authoredViewMode = authoredPort?.getViewMode?.();
          const isAuthoredPreview = authoredView
            ? 'preview' in authoredView && authoredView.preview !== undefined
            : authoredViewMode === 'accepted' ||
              authoredViewMode === 'proposed';
          const isAuthoredPropose = authoredView
            ? !isAuthoredPreview &&
              'intent' in authoredView &&
              authoredView.intent === 'propose'
            : !isAuthoredPreview && authoredPort?.getMode?.() === 'suggesting';
          if (isAuthoredPropose && lastBlock) {
            const endPoint = findLastLeafPoint(lastBlock, [lastIdx]);
            ps.pointerDownInEditable = false;
            ps.pointerDownSelectedObject = false;
            ps.objectSelectPointerEvent = null;
            ps.pointerDownShiftKey = false;
            ps.pointerDownInDoc = false;
            ps.pointerAnchorMemberIdx = null;
            ps.pointerDownTableAnchor = null;
            ps.pointerDownDragAnchor = null;
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, endPoint);
              },
              { origin: 'dom:selection', save: false }
            );
            editable.focus({ preventScroll: true });
            syncSelectionToDOM(undefined, true);
            return;
          }
          if (!isAuthoredPreview) {
            const newIdx = totalBlocks;
            ps.pointerDownInEditable = false;
            ps.pointerDownSelectedObject = false;
            ps.objectSelectPointerEvent = null;
            ps.pointerDownShiftKey = false;
            ps.pointerDownInDoc = false;
            ps.pointerAnchorMemberIdx = null;
            ps.pointerDownTableAnchor = null;
            ps.pointerDownDragAnchor = null;
            editor.tx(
              (tx) => {
                tx.insertNodes(
                  [],
                  newIdx,
                  [{ children: [{ text: '' }], type: defaultParaType }],
                  root
                );
                commitCollapsedSelection(tx, { offset: 0, path: [newIdx, 0] });
              },
              { merge: false, origin: 'dom:padding-click' }
            );
            editable.focus({ preventScroll: true });
            syncSelectionToDOM(undefined, true);
            return;
          }
        }
      }
    }
    const wasPointerDownInEditable = ps.pointerDownInEditable;
    const wasPointerDownSelectedObject = ps.pointerDownSelectedObject;
    const wasShiftPointerDown = ps.pointerDownShiftKey;
    const isTouchUp =
      ps.touchPointerDownInEditable ||
      (rawEvent as PointerEvent).pointerType === 'touch';
    if (
      !wasMarqueeDrag &&
      ps.pointerDownInEditable &&
      ps.pointerDownDragAnchor
    ) {
      extendDragOntoBlockVoid(rawEvent);
    }
    ps.pointerDownInEditable = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    ps.pointerDownShiftKey = false;
    ps.pointerDownInDoc = false;
    ps.pointerAnchorMemberIdx = null;
    ps.pointerDownTableAnchor = null;
    ps.pointerDownDragAnchor = null;
    if (isTouchUp) {
      if (ps.touchPointerResetTimer !== null) {
        clearTimeout(ps.touchPointerResetTimer);
      }
      ps.touchPointerResetTimer = setTimeout(() => {
        ps.touchPointerResetTimer = null;
        ps.touchPointerDownInEditable = false;
      }, 50);
    } else {
      ps.touchPointerDownInEditable = false;
    }
    if (
      !wasMarqueeDrag &&
      wasPointerDownInEditable &&
      !wasPointerDownSelectedObject &&
      !isTouchUp &&
      !compLease.active
    ) {
      const upEv = rawEvent as MouseEvent;
      if (
        ps.hasDragClientPos &&
        typeof upEv.clientX === 'number' &&
        typeof upEv.clientY === 'number' &&
        (upEv.clientX !== 0 || upEv.clientY !== 0)
      ) {
        ps.lastDragClientX = upEv.clientX;
        ps.lastDragClientY = upEv.clientY;
      }
      ps.allowVirtualizedPointerUp = !wasShiftPointerDown;
      if (ps.pointerUpSelectionSyncTimer !== null) {
        clearTimeout(ps.pointerUpSelectionSyncTimer);
        ps.pointerUpSelectionSyncTimer = null;
      }
      ps.pointerUpSelectionSync = true;
      try {
        onSelectionChange();
      } finally {
        ps.pointerUpSelectionSyncTimer = setTimeout(() => {
          ps.pointerUpSelectionSyncTimer = null;
          ps.pointerUpSelectionSync = false;
          ps.allowVirtualizedPointerUp = false;
          ps.hasDragClientPos = false;
        }, 50);
      }
    } else if (
      rawEvent.type === 'mouseup' &&
      ps.pointerUpSelectionSyncTimer !== null &&
      !wasMarqueeDrag &&
      !compLease.active
    ) {
      onSelectionChange();
    } else {
      ps.allowVirtualizedPointerUp = false;
      ps.hasDragClientPos = false;
    }
  };

  return {
    destroy: () => {
      stopDragAutoScroll();
      pendingBottomPaddingClick = null;
      pendingDraggableInlineVoidClick = null;
      clearDropCursor();
      activeTextDrag = null;
      activeVoidBlockDrag = null;
      dragRuntimeHandle?.destroy();
      dragRuntimeHandle = null;
    },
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
    onSessionSwapped: () => {
      stopDragAutoScroll();
      pendingBottomPaddingClick = null;
      pendingDraggableInlineVoidClick = null;
      activeTextDrag = null;
      activeVoidBlockDrag = null;
      clearDropCursor();
      dragRuntimeHandle?.resetDrag();
    },
    stopDragAutoScroll,
  };
}
