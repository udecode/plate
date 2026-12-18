import {
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  renderNodeToHtml,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
import {
  createCompositionLease,
  delayAndroidKey,
  ensureSelectionVisible,
  handleBeforeInputIme,
  isComposingKeyEvent,
  scheduleFlushSoon,
} from './ime-runtime';
import {
  collectOwnLeafTextNodes,
  computeTextDiff,
  toDOMPoint,
} from './reconciler';
import {
  getSelectionForEditable,
  writeEditableDOMSelection,
} from './selection-writes';
import type {
  DOMSyncTrack,
  EditorDomElement,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountEditorOptions,
} from './types';

const ATTR_NODE = 'data-editor-node';
const ATTR_WIDGET_PORTAL = 'data-widget-portal';
const ATTR_WIDGET_CONTENT = 'data-widget-content';
const FORM_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const INTERACTIVE_TAGS = new Set([
  'A',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
]);
const VOID_BLOCK_TYPES = new Set(['hr', 'image', 'img']);
const TABLE_SECTIONS = new Set(['TBODY', 'TFOOT', 'THEAD']);
const SEMANTIC_CLICK_ATTRS = [
  'data-comment-id',
  'data-suggestion-id',
  'data-semantic-link',
];

const ORIGIN_INSERT = 'input:insertText';
const ORIGIN_PASTE = 'clipboard:paste';
const getAttr = (el: Element, k: string): string | null => el.getAttribute(k);
const hasAttr = (el: Element, k: string): boolean => el.hasAttribute(k);
const isElDom = (el: Element): boolean => getAttr(el, ATTR_NODE) === 'element';
const nextSiblingPath = (p: Path): Path => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + 1,
];

function formatShortcut(event: KeyboardEvent): string {
  if (typeof event.key !== 'string') return '';
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(event.key.length === 1 ? event.key.toLowerCase() : event.key);
  return parts.join('+');
}

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  return a.offset < b.offset ? -1 : a.offset > b.offset ? 1 : 0;
}

const isCollapsedSelection = (sel: TextSelection): boolean =>
  sel.anchor.offset === sel.focus.offset &&
  pathEquals(sel.anchor.path, sel.focus.path);

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function isSurrogatePair(text: string, highIdx: number): boolean {
  const hi = text.charCodeAt(highIdx);
  const lo = text.charCodeAt(highIdx + 1);
  return hi >= 0xd8_00 && hi <= 0xdb_ff && lo >= 0xdc_00 && lo <= 0xdf_ff;
}

// Grapheme-cluster safe backward/forward deletion step (ZWJ emoji, surrogate pairs, combining marks).
function codePointStep(text: string, offset: number, forward: boolean): number {
  if (forward ? offset >= text.length : offset <= 0) return 0;
  if (GRAPHEME_SEGMENTER) {
    const seg = forward
      ? GRAPHEME_SEGMENTER.segment(text.slice(offset)).containing(0)
      : GRAPHEME_SEGMENTER.segment(text.slice(0, offset)).containing(
          offset - 1
        );
    if (seg) {
      return Math.min(
        forward ? text.length - offset : offset,
        seg.segment.length
      );
    }
  }
  const pairIdx = forward ? offset : offset - 2;
  return pairIdx >= 0 &&
    pairIdx + 1 < text.length &&
    isSurrogatePair(text, pairIdx)
    ? 2
    : 1;
}

function findWordBackwardStart(text: string, offset: number): number {
  let i = offset;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
}

function findFirstLeafPath(
  children: readonly Descendant[],
  prefix: Path = []
): Path {
  for (let i = 0; i < children.length; i += 1) {
    const n = children[i];
    if (isTextNode(n)) return [...prefix, i];
    if (isElementNode(n) && n.children.length > 0) {
      return findFirstLeafPath(n.children, [...prefix, i]);
    }
  }
  return [...prefix, 0];
}

function findLastLeafPoint(node: Descendant, prefix: Path): Point {
  if (isTextNode(node)) return { offset: node.text.length, path: prefix };
  if (node.children.length === 0) return { offset: 0, path: [...prefix, 0] };
  const lastIdx = node.children.length - 1;
  return findLastLeafPoint(node.children[lastIdx], [...prefix, lastIdx]);
}

function findEnclosingBlockEl(
  editable: HTMLElement,
  node: Node | null,
  hintIdx?: number
): EditorDomElement | null {
  let cur: Node | null = node;
  let directChild: EditorDomElement | null = null;
  while (cur && cur !== editable) {
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      const parent = el.parentNode;
      if (parent === editable) directChild = el;
      const isTopLevelEl =
        parent === editable ||
        (parent instanceof Element &&
          getAttr(parent, 'data-virtual-slot') === 'true' &&
          parent.parentNode === editable);
      if (
        isTopLevelEl &&
        typeof el.__edBlockIdx === 'number' &&
        (parent !== editable || editable.children[el.__edBlockIdx] === el)
      ) {
        return el;
      }
    }
    cur = cur.parentNode;
  }
  if (!directChild) return null;
  const kids = editable.children;
  const len = kids.length;
  const hit = (idx: number) => {
    directChild.__edBlockIdx = idx;
    return directChild;
  };
  if (typeof hintIdx === 'number' && hintIdx >= 0 && hintIdx < len) {
    for (const cand of [hintIdx, hintIdx - 1, hintIdx + 1]) {
      if (cand >= 0 && cand < len && kids[cand] === directChild) {
        return hit(cand);
      }
    }
  }
  for (const dir of [1, -1] as const) {
    let sib: Element | null =
      dir === 1
        ? directChild.previousElementSibling
        : directChild.nextElementSibling;
    for (let step = 1; step <= 8 && sib; step += 1) {
      const idx: number | undefined = (sib as EditorDomElement).__edBlockIdx;
      const targetIdx: number = typeof idx === 'number' ? idx + dir * step : -1;
      if (targetIdx >= 0 && kids[targetIdx] === directChild) {
        return hit(targetIdx);
      }
      sib = dir === 1 ? sib.previousElementSibling : sib.nextElementSibling;
    }
  }
  // Bidirectional scan from both ends so end-of-10k-block lookups hit in O(1)
  for (let lo = 0, hi = len - 1; lo <= hi; lo += 1, hi -= 1) {
    if (kids[lo] === directChild) return hit(lo);
    if (kids[hi] === directChild) return hit(hi);
  }
  return null;
}

function fromDOMPoint(
  editable: HTMLElement,
  getBlock: (index: number) => Descendant | null,
  node: Node | null,
  offset: number,
  hintIdx?: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;

  // Fast lane: direct single-leaf block text node
  if (blockEl.__edTextNode && node === blockEl.__edTextNode) {
    return {
      offset: Math.max(0, Math.min(offset, blockEl.__edTextNode.data.length)),
      path: [blockIdx, 0],
    };
  }

  // Resolve enclosing data-editor-node="element" chain from node up to blockEl so sibling foreign surfaces never shift indices.
  const resolveElementChain = (
    startEl: HTMLElement | null
  ): { domEl: HTMLElement; model: Descendant; path: number[] } | null => {
    if (!startEl || !isElementNode(blockNode)) return null;
    const chain: HTMLElement[] = [];
    for (
      let cur: HTMLElement | null = startEl;
      cur && cur !== blockEl;
      cur = cur.parentElement
    ) {
      if (isElDom(cur)) chain.push(cur);
    }
    chain.reverse();
    let curModel: Descendant = blockNode;
    let curDom: HTMLElement = blockEl;
    const resolvedPath: number[] = [blockIdx];
    for (const targetEl of chain) {
      if (!isElementNode(curModel)) return null;
      let ordinal = -1;
      let seen = 0;
      const scan = (parent: HTMLElement): boolean => {
        for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
          if (hasAttr(ch, ATTR_WIDGET_PORTAL)) continue;
          if (
            parent.tagName === 'TABLE' &&
            TABLE_SECTIONS.has(ch.tagName) &&
            !hasAttr(ch, ATTR_NODE)
          ) {
            if (scan(ch)) return true;
            continue;
          }
          if (isElDom(ch)) {
            if (ch === targetEl) {
              ordinal = seen;
              return true;
            }
            seen += 1;
          } else if (getAttr(ch, ATTR_WIDGET_CONTENT) === 'true' && scan(ch)) {
            return true;
          }
        }
        return false;
      };
      scan(curDom);
      if (ordinal < 0) return null;
      let elemSeen = 0;
      let childIdx = -1;
      for (let i = 0; i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) {
          if (elemSeen === ordinal) {
            childIdx = i;
            break;
          }
          elemSeen += 1;
        }
      }
      if (childIdx < 0) return null;
      resolvedPath.push(childIdx);
      curModel = curModel.children[childIdx];
      curDom = targetEl;
    }
    return { domEl: curDom, model: curModel, path: resolvedPath };
  };

  if (node.nodeType === 3) {
    const container = resolveElementChain(node.parentElement);
    if (container && isElementNode(container.model)) {
      const idx = collectOwnLeafTextNodes(container.domEl).indexOf(
        node as globalThis.Text
      );
      if (idx !== -1) {
        let leafSeen = 0;
        for (let i = 0; i < container.model.children.length; i += 1) {
          const ch = container.model.children[i];
          if (isTextNode(ch) && ch.text.length > 0) {
            if (leafSeen === idx) {
              return {
                offset: Math.max(0, Math.min(offset, ch.text.length)),
                path: [...container.path, i],
              };
            }
            leafSeen += 1;
          }
        }
      }
    }
  }

  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    const kids = el.childNodes;
    const recurse = (n: Node, off: number) =>
      fromDOMPoint(editable, getBlock, n, off, blockIdx);
    if (offset > 0 && kids.length > 0) {
      if (offset >= kids.length) {
        const last = el.lastChild;
        if (last?.nodeType === 3) {
          return recurse(last, (last as globalThis.Text).data.length);
        }
        if (last?.nodeType === 1 && (last as HTMLElement).tagName !== 'BR') {
          const resolvedLast = resolveElementChain(last as HTMLElement);
          if (resolvedLast && isElementNode(resolvedLast.model)) {
            return findLastLeafPoint(resolvedLast.model, resolvedLast.path);
          }
          if (isElementNode(blockNode)) {
            return findLastLeafPoint(blockNode, [blockIdx]);
          }
        }
      } else {
        const at = kids[offset];
        if (at.nodeType === 3) return recurse(at, 0);
        const prev = kids[offset - 1];
        if (prev?.nodeType === 3) {
          return recurse(prev, (prev as globalThis.Text).data.length);
        }
      }
    }
    if (el !== blockEl) {
      const resolved = resolveElementChain(el);
      if (resolved && isElementNode(resolved.model)) {
        return {
          offset: 0,
          path: findFirstLeafPath(resolved.model.children, resolved.path),
        };
      }
    }
  }

  // Fallback to first leaf in block when caret is on element boundary (e.g. empty block <p><br></p>)
  return {
    offset: 0,
    path: findFirstLeafPath(
      isElementNode(blockNode) ? blockNode.children : [blockNode],
      [blockIdx]
    ),
  };
}

const isInlineTypeName = (
  type: string,
  isInline?: (t: string) => boolean
): boolean => type === 'link' || type === 'a' || isInline?.(type) === true;

function sameInlineProps(a: ElementNode, b: ElementNode): boolean {
  if (a.type !== b.type) return false;
  const filterKeys = (n: ElementNode) =>
    Object.keys(n).filter((k) => k !== 'children' && k !== 'id');
  const aKeys = filterKeys(a);
  return (
    aKeys.length === filterKeys(b).length &&
    aKeys.every((k) => Object.is(a[k], b[k]))
  );
}

function canJoinElements(
  left: ElementNode,
  right: ElementNode,
  isInline?: (t: string) => boolean
): boolean {
  const leftInline = isInlineTypeName(left.type, isInline);
  const rightInline = isInlineTypeName(right.type, isInline);
  if (leftInline || rightInline) {
    return leftInline && rightInline && sameInlineProps(left, right);
  }
  const hasBlockKids = (el: ElementNode) =>
    el.children.some(
      (c) => isElementNode(c) && !isInlineTypeName(c.type, isInline)
    );
  const leftBlocks = hasBlockKids(left);
  const rightBlocks = hasBlockKids(right);
  return (
    (!leftBlocks && !rightBlocks) ||
    (leftBlocks && rightBlocks && left.type === right.type)
  );
}

function deleteSelectedRange(
  tx: Transaction,
  sel: TextSelection,
  root: string | undefined
): Point {
  const [from, to] =
    comparePoints(sel.anchor, sel.focus) <= 0
      ? [sel.anchor, sel.focus]
      : [sel.focus, sel.anchor];

  if (pathEquals(from.path, to.path)) {
    const len = to.offset - from.offset;
    if (len > 0) tx.deleteText(from.path, from.offset, len, root);
    return from;
  }

  const getCurNode = (path: Path) => getNodeAtDoc(tx.getValue(), path, root);

  // Compute lowest common ancestor (LCA) depth of from.path and to.path.
  let lcaDepth = 0;
  while (
    lcaDepth < from.path.length - 1 &&
    lcaDepth < to.path.length - 1 &&
    from.path[lcaDepth] === to.path[lcaDepth]
  ) {
    lcaDepth += 1;
  }
  const lcaPath = from.path.slice(0, lcaDepth);
  const fromBranchIdx = from.path[lcaDepth];
  const toBranchIdx = to.path[lcaDepth];

  // 1. Trim `to` leaf prefix and remove preceding siblings inside ancestors strictly below LCA.
  if (to.offset > 0) tx.deleteText(to.path, 0, to.offset, root);
  for (let d = to.path.length - 1; d > lcaDepth; d -= 1) {
    if (to.path[d] > 0) {
      tx.removeNodes(to.path.slice(0, d), 0, to.path[d], root);
    }
  }

  // 2. Remove intermediate children of LCA strictly between fromBranchIdx and toBranchIdx.
  if (toBranchIdx > fromBranchIdx + 1) {
    tx.removeNodes(
      lcaPath,
      fromBranchIdx + 1,
      toBranchIdx - fromBranchIdx - 1,
      root
    );
  }

  // 3. Remove trailing siblings inside ancestors of `from` strictly below LCA, then trim `from` leaf suffix.
  for (let d = from.path.length - 1; d > lcaDepth; d -= 1) {
    const parentPath = from.path.slice(0, d);
    const parentNode = getCurNode(parentPath);
    if (parentNode && isElementNode(parentNode)) {
      const trailing = parentNode.children.length - (from.path[d] + 1);
      if (trailing > 0) {
        tx.removeNodes(parentPath, from.path[d] + 1, trailing, root);
      }
    }
  }
  const fromLeaf = getCurNode(from.path);
  if (fromLeaf && isTextNode(fromLeaf) && fromLeaf.text.length > from.offset) {
    tx.deleteText(
      from.path,
      from.offset,
      fromLeaf.text.length - from.offset,
      root
    );
  }

  // 4. Join the two remaining adjacent element branches under LCA when semantically compatible
  //    (never join container blocks with text-leaf blocks, or links with different destinations).
  const nextToBranchIdx = fromBranchIdx + 1;
  const leftBranch = getCurNode([...lcaPath, fromBranchIdx]);
  const rightBranch = getCurNode([...lcaPath, nextToBranchIdx]);
  if (
    leftBranch &&
    rightBranch &&
    isElementNode(leftBranch) &&
    isElementNode(rightBranch) &&
    canJoinElements(leftBranch, rightBranch)
  ) {
    tx.joinNodes([...lcaPath, nextToBranchIdx], root);
  }

  return from;
}

export interface InputControllerHandle {
  readonly destroy: () => void;
  readonly getCachedSelectionAnchor: () => Node | null;
  readonly invalidatePendingNativeInsert: () => void;
  readonly markDeferredCompositionBlock: (blockIndex: number) => void;
  readonly onSessionSwapped: () => void;
  readonly syncSelectionToDOM: (track?: DOMSyncTrack) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
  readonly updateSemanticClick: (
    handler: MountEditorOptions['onSemanticClick']
  ) => void;
}

function isForeignOrIsolatedTarget(
  editable: HTMLElement,
  foreignSurfaces: ForeignSurfaceRegistry,
  target: EventTarget | null
): boolean {
  if (!target) return false;
  if (foreignSurfaces.contains(target)) return true;
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur && cur !== editable) {
    if (cur.nodeType === 1) {
      const el = cur as HTMLElement;
      if (FORM_TAGS.has(el.tagName)) return true;
      if (getAttr(el, ATTR_WIDGET_CONTENT) === 'true') return false;
      if (
        hasAttr(el, 'data-foreign-surface') ||
        hasAttr(el, ATTR_WIDGET_PORTAL) ||
        getAttr(el, 'contenteditable') === 'false'
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function isInteractiveExternalTarget(target: EventTarget | null): boolean {
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur) {
    if (cur.nodeType === 1) {
      const el = cur as HTMLElement;
      const ce = getAttr(el, 'contenteditable')?.toLowerCase();
      const tabIndexAttr = getAttr(el, 'tabindex');
      if (
        INTERACTIVE_TAGS.has(el.tagName) ||
        el.isContentEditable ||
        ce === '' ||
        ce === 'true' ||
        ce === 'plaintext-only' ||
        hasAttr(el, 'data-editor-root') ||
        (tabIndexAttr !== null && Number.parseInt(tabIndexAttr, 10) >= 0)
      ) {
        return true;
      }
    }
    cur =
      cur.parentNode ??
      (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot
        ? cur.host
        : null);
  }
  return false;
}

export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountEditorOptions
): InputControllerHandle {
  const { root } = options;
  const doc = editable.ownerDocument;
  let readOnly = Boolean(options.readOnly);
  let { onSemanticClick } = options;
  const compLease = createCompositionLease();
  let suppressSelectionSync = false;
  let committingNativeInsert = false;
  let destroyed = false;
  let cancelImeFlush: (() => void) | null = null;
  let cancelAndroidKey: (() => void) | null = null;
  let dragRuntimeHandle: {
    destroy: () => void;
    handleDragStart: (e: DragEvent) => void;
    resetDrag: () => void;
  } | null = null;
  let dragRuntimeLoading = false;
  let compBoundSession: object | null = null;
  let compBoundEpoch = -1;
  // Wordgard-inspired DOMSelectionState cache to skip redundant getSelection() / setBaseAndExtent()
  let selAnchorNode: Node | null = null;
  let selAnchorOffset = 0;
  let selFocusNode: Node | null = null;
  let selFocusOffset = 0;
  let pendingNativeInsert:
    | readonly [
        textNode: globalThis.Text,
        beforeData: string,
        path: Path,
        offset: number,
        text: string,
        origin: string,
        merge: boolean,
        parentChildCount: number,
        boundSession: object,
        boundEpoch: number,
      ]
    | null = null;
  const isAndroid =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

  const isForeign = (target: EventTarget | null) =>
    isForeignOrIsolatedTarget(editable, foreignSurfaces, target);
  const getDomSel = () => getSelectionForEditable(editable);
  const inEditable = (n: Node) => editable.contains(n);
  const getBlock = (index: number): Descendant | null =>
    editor.read.blockAt(index, root);
  const readNode = (p: Path) => editor.read.node(p, root);
  const runTx = (
    fn: (tx: Transaction) => void,
    origin: string,
    merge = false
  ) => editor.tx(fn, { merge, origin });
  const isSchemaInline = (t: string) => editor.kit.schema.isInline(t);
  const isVoidBlock = (el: ElementNode) =>
    editor.kit.schema.isVoid(el.type) || VOID_BLOCK_TYPES.has(el.type);
  const isSessionBound = (sess: object | null, ep: number): boolean => {
    const cur = editor.getSession();
    return cur === sess && cur.epoch === ep;
  };
  const setCachedDomSel = (
    an: Node | null,
    ao: number,
    fn: Node | null,
    fo: number
  ) => {
    selAnchorNode = an;
    selAnchorOffset = ao;
    selFocusNode = fn;
    selFocusOffset = fo;
  };
  const cancelTimers = () => {
    cancelImeFlush?.();
    cancelImeFlush = null;
    cancelAndroidKey?.();
    cancelAndroidKey = null;
  };
  const resetComposition = () => {
    compLease.active = false;
    compLease.deferredResync = false;
    compBoundSession = null;
    compBoundEpoch = -1;
    slotView.clearPins?.('composition');
  };

  const getActiveSelection = (): TextSelection | null => {
    const sel = editor.read.selection();
    return sel && sel.kind === 'text' && sel.root === root ? sel : null;
  };

  const getSelectionHintIdx = (): number | undefined => {
    const sel = editor.read.selection();
    return sel?.kind === 'text' ? sel.anchor.path[0] : undefined;
  };

  const getActiveTextPoint = (): Point | null => {
    const rawSel = editor.read.selection();
    if (rawSel && rawSel.kind !== 'text') return null;
    const sel = getActiveSelection();
    if (sel) return sel.anchor;
    const first = getBlock(0);
    if (first && isElementNode(first) && first.children.length > 0) {
      const firstPath = findFirstLeafPath(first.children, [0]);
      const leaf = readNode(firstPath);
      return {
        offset: leaf && isTextNode(leaf) ? leaf.text.length : 0,
        path: firstPath,
      };
    }
    return { offset: 0, path: [0, 0] };
  };

  const commitCollapsedSelection = (tx: Transaction, pt: Point) => {
    tx.setSelection({
      anchor: pt,
      focus: pt,
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  };

  const commitInsertText = (
    text: string,
    origin: string,
    merge: boolean,
    sel: TextSelection | null,
    fallbackPt: Point | null
  ): Point | null => {
    const hasRange = sel !== null && !isCollapsedSelection(sel);
    if (!hasRange && !fallbackPt) return null;
    let caretAfter: Point | null = null;
    const committed = runTx(
      (tx) => {
        const pt = hasRange
          ? deleteSelectedRange(tx, sel, root)
          : (fallbackPt as Point);
        tx.insertText(pt.path, pt.offset, text, root);
        caretAfter = { offset: pt.offset + text.length, path: pt.path };
        commitCollapsedSelection(tx, caretAfter);
      },
      origin,
      merge
    );
    return committed ? caretAfter : null;
  };

  const deleteTextTx = (
    path: Path,
    offset: number,
    len: number,
    caret: Point,
    origin: string,
    merge: boolean
  ) => {
    runTx(
      (tx) => {
        tx.deleteText(path, offset, len, root);
        commitCollapsedSelection(tx, caret);
      },
      origin,
      merge
    );
  };

  const deleteRangeTx = (sel: TextSelection, origin: string) => {
    runTx(
      (tx) => commitCollapsedSelection(tx, deleteSelectedRange(tx, sel, root)),
      origin
    );
  };

  const syncSelectionToDOM = (track?: DOMSyncTrack) => {
    if (compLease.active) return;
    const sel = getActiveSelection();
    if (!sel) return;
    const anchorDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
    const focusDom = toDOMPoint(slotView, sel.focus, null, getBlock);
    if (!anchorDom || !focusDom) return;

    // CM6 tile.sync(track) + Wordgard DOMSelectionState fast skip: avoid getSelection/setBaseAndExtent when untouched
    if (
      track &&
      !track.written &&
      selAnchorNode === anchorDom[0] &&
      selAnchorOffset === anchorDom[1] &&
      selFocusNode === focusDom[0] &&
      selFocusOffset === focusDom[1] &&
      anchorDom[0].isConnected &&
      focusDom[0].isConnected
    ) {
      return;
    }

    const domSel = getDomSel();
    if (!domSel) return;
    if (
      domSel.anchorNode?.isConnected &&
      !inEditable(domSel.anchorNode) &&
      doc.activeElement !== editable
    ) {
      return;
    }
    suppressSelectionSync = true;
    try {
      const wrote = writeEditableDOMSelection(
        editable,
        anchorDom[0],
        anchorDom[1],
        focusDom[0],
        focusDom[1],
        {
          backward: comparePoints(sel.anchor, sel.focus) > 0,
          foreignSurfaces,
        }
      );
      if (
        wrote ||
        (domSel.anchorNode === anchorDom[0] &&
          domSel.anchorOffset === anchorDom[1])
      ) {
        setCachedDomSel(anchorDom[0], anchorDom[1], focusDom[0], focusDom[1]);
      }
    } finally {
      suppressSelectionSync = false;
    }
  };

  const onSelectionChange = () => {
    if (compLease.active || suppressSelectionSync) return;
    const domSel = getDomSel();
    if (
      !domSel?.anchorNode ||
      !domSel.focusNode ||
      !inEditable(domSel.anchorNode) ||
      isForeign(domSel.anchorNode)
    ) {
      return;
    }

    setCachedDomSel(
      domSel.anchorNode,
      domSel.anchorOffset,
      domSel.focusNode,
      domSel.focusOffset
    );

    const hintIdx = getSelectionHintIdx();
    const anchor = fromDOMPoint(
      editable,
      getBlock,
      domSel.anchorNode,
      domSel.anchorOffset,
      hintIdx
    );
    const focus = fromDOMPoint(
      editable,
      getBlock,
      domSel.focusNode,
      domSel.focusOffset,
      anchor?.path[0] ?? hintIdx
    );
    if (!anchor || !focus) return;

    const prev = getActiveSelection();
    if (
      prev &&
      prev.anchor.offset === anchor.offset &&
      prev.focus.offset === focus.offset &&
      pathEquals(prev.anchor.path, anchor.path) &&
      pathEquals(prev.focus.path, focus.path)
    ) {
      return;
    }

    editor.tx(
      (tx) => {
        tx.setSelection({
          anchor,
          focus,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      },
      { origin: 'dom:selection', save: false }
    );
  };

  const resyncBlock = (blockIdx: number) => {
    const block = getBlock(blockIdx);
    if (!block) return;
    const existing = slotView.getBlockElement(blockIdx);
    if (
      existing &&
      isElementNode(block) &&
      block.children.length === 1 &&
      isTextNode(block.children[0]) &&
      Object.keys(block.children[0]).length === 1
    ) {
      const textVal = block.children[0].text;
      if (existing.__edTextNode && existing.childNodes.length === 1) {
        existing.__edTextNode.data = textVal;
        return;
      }
      existing.textContent = textVal;
      existing.__edTextNode =
        existing.firstChild?.nodeType === 3
          ? (existing.firstChild as globalThis.Text)
          : undefined;
      return;
    }
    slotView.patchBlock(blockIdx, block);
  };

  const onCompositionStart = (event: Event) => {
    if (isForeign(event.target)) return;
    pendingNativeInsert = null;
    const curSession = editor.getSession();
    compBoundSession = curSession;
    compBoundEpoch = curSession.epoch;
    compLease.active = true;
    compLease.epoch += 1;
    compLease.deferredResync = false;
    const pt = getActiveTextPoint();
    compLease.startPoint = pt;
    compLease.blockIndex = pt?.path[0] ?? 0;
    slotView.pinBlock?.(compLease.blockIndex, 'composition');
  };

  const onBlur = () => {
    if (!compLease.active) return;
    const deferredIdx = compLease.deferredResync ? compLease.blockIndex : -1;
    resetComposition();
    if (deferredIdx >= 0) resyncBlock(deferredIdx);
  };

  const onCompositionEnd = (rawEvent: Event) => {
    cancelTimers();
    if (isForeign(rawEvent.target)) return;
    const wasActive = compLease.active;
    const boundSess = compBoundSession;
    const boundEp = compBoundEpoch;
    const deferredIdx = compLease.deferredResync ? compLease.blockIndex : -1;
    resetComposition();
    if (!wasActive || !boundSess || !isSessionBound(boundSess, boundEp)) return;
    if (deferredIdx >= 0) resyncBlock(deferredIdx);
    if (readOnly) return;

    const data =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : '';
    const curPt = getActiveTextPoint();
    if (!curPt) return;
    const blockIdx = curPt.path[0] ?? 0;
    if (data.length === 0) {
      resyncBlock(blockIdx);
      return;
    }
    const caretAfter = commitInsertText(
      data,
      'input:compositionEnd',
      false,
      getActiveSelection(),
      curPt
    );
    if (
      !caretAfter ||
      (slotView.getBlockElement(blockIdx)?.childNodes.length ?? 0) > 1
    ) {
      resyncBlock(blockIdx);
    }
  };

  const tryArmNativeInsertText = (
    event: Event,
    text: string,
    origin = ORIGIN_INSERT,
    merge = true
  ): boolean => {
    // Native-first guard: skip uncontrolled insert when INTERCEPT_TX or BEFORE_COMMIT is active
    if (
      (editor.kit.hookMask & (HOOK_INTERCEPT_TX | HOOK_BEFORE_COMMIT)) !== 0 ||
      !event.isTrusted ||
      text.length === 0 ||
      text.length > 65_536 ||
      text.includes('\n') ||
      text.includes('\r') ||
      editor.read.marks() !== null
    ) {
      return false;
    }
    const domSel = getDomSel();
    if (
      !domSel?.isCollapsed ||
      domSel.anchorNode?.nodeType !== 3 ||
      !inEditable(domSel.anchorNode)
    ) {
      return false;
    }
    const tn = domSel.anchorNode as globalThis.Text;
    const parentEl = tn.parentElement;
    const beforeData = tn.data;
    if (!parentEl || beforeData.length === 0) return false;
    const pt = fromDOMPoint(
      editable,
      getBlock,
      tn,
      domSel.anchorOffset,
      getSelectionHintIdx()
    );
    if (!pt || pt.path.length < 2) return false;
    const modelLeaf = readNode(pt.path);
    if (!modelLeaf || !isTextNode(modelLeaf) || modelLeaf.text !== beforeData) {
      return false;
    }
    const curSession = editor.getSession();
    pendingNativeInsert = [
      tn,
      beforeData,
      pt.path,
      pt.offset,
      text,
      origin,
      merge,
      parentEl.childNodes.length,
      curSession,
      curSession.epoch,
    ];
    return true;
  };

  const runInputRules = (caretAfter: Point) => {
    if (editor.kit.inputRules.length === 0) return;
    const leaf = readNode(caretAfter.path);
    if (!leaf || !isTextNode(leaf)) return;
    const beforeCursor = leaf.text.slice(0, caretAfter.offset);
    for (const rule of editor.kit.inputRules) {
      const match = beforeCursor.match(rule.match);
      if (match && rule.run(editor, match, caretAfter)) break;
    }
  };

  const runNativeCommit = (fn: () => ReturnType<Editor['tx']>) => {
    committingNativeInsert = true;
    try {
      return fn();
    } finally {
      committingNativeInsert = false;
    }
  };

  const onInput = () => {
    const pending = pendingNativeInsert;
    if (!pending) return;
    pendingNativeInsert = null;
    const [
      textNode,
      beforeData,
      path,
      offset,
      text,
      origin,
      merge,
      parentChildCount,
      boundSession,
      boundEpoch,
    ] = pending;
    if (!isSessionBound(boundSession, boundEpoch)) return;
    const parentIntact =
      textNode.isConnected &&
      (textNode.parentNode?.childNodes.length ?? 0) === parentChildCount;
    const actualData = textNode.data;
    const matchesExpected =
      parentIntact &&
      actualData.length === beforeData.length + text.length &&
      actualData.startsWith(text, offset) &&
      actualData.slice(0, offset) === beforeData.slice(0, offset) &&
      actualData.slice(offset + text.length) === beforeData.slice(offset);

    if (matchesExpected) {
      const caretAfter: Point = { offset: offset + text.length, path };
      const prevSel = [
        selAnchorNode,
        selAnchorOffset,
        selFocusNode,
        selFocusOffset,
      ] as const;
      setCachedDomSel(textNode, caretAfter.offset, textNode, caretAfter.offset);
      const committed = runNativeCommit(() =>
        runTx(
          (tx) => {
            tx.insertText(path, offset, text, root);
            commitCollapsedSelection(tx, caretAfter);
          },
          origin,
          merge
        )
      );
      if (!committed) {
        setCachedDomSel(...prevSel);
        textNode.data = beforeData;
        syncSelectionToDOM();
        return;
      }
      if (origin === ORIGIN_INSERT) runInputRules(caretAfter);
      return;
    }

    // Browser autocorrect / spellcheck diverged on intact textNode: reconcile actual text diff instead of wiping it!
    if (parentIntact) {
      const modelLeaf = readNode(path);
      if (modelLeaf && isTextNode(modelLeaf) && modelLeaf.text === beforeData) {
        const {
          insert: insStr,
          prefix,
          remLen: delLen,
        } = computeTextDiff(beforeData, actualData);
        const caretAfter: Point = { offset: prefix + insStr.length, path };
        const committed = runNativeCommit(() =>
          runTx((tx) => {
            if (delLen > 0) tx.deleteText(path, prefix, delLen, root);
            if (insStr.length > 0) tx.insertText(path, prefix, insStr, root);
            commitCollapsedSelection(tx, caretAfter);
          }, 'dom:autocorrect')
        );
        if (!committed) {
          textNode.data = beforeData;
        } else if (origin === ORIGIN_INSERT) {
          runInputRules(caretAfter);
        }
        syncSelectionToDOM();
        return;
      }
    }

    // Structural fallback when parent child list was altered externally
    resyncBlock(path[0]);
    const caretAfter = commitInsertText(text, origin, merge, null, {
      offset,
      path,
    });
    if (caretAfter && origin === ORIGIN_INSERT) runInputRules(caretAfter);
    syncSelectionToDOM();
  };

  const handleCharDelete = (
    forward: boolean,
    activeSel: TextSelection | null,
    isRange: boolean
  ) => {
    const origin = forward ? 'input:deleteForward' : 'input:deleteBackward';
    if (isRange && activeSel) {
      deleteRangeTx(activeSel, origin);
      return;
    }
    const pt = getActiveTextPoint();
    if (!pt) return;
    const leaf = readNode(pt.path);
    if (
      leaf &&
      isTextNode(leaf) &&
      (forward ? pt.offset < leaf.text.length : pt.offset > 0)
    ) {
      const delLen = codePointStep(leaf.text, pt.offset, forward);
      const delOff = forward ? pt.offset : pt.offset - delLen;
      deleteTextTx(
        pt.path,
        delOff,
        delLen,
        { offset: delOff, path: pt.path },
        origin,
        true
      );
      return;
    }

    const parentPath = pt.path.slice(0, -1);
    const leafIdx = pt.path.at(-1) ?? 0;
    const parentNode = readNode(parentPath);
    const step = forward ? 1 : -1;

    const deleteFromSiblings = (
      containerPath: Path,
      containerNode: ElementNode,
      fromIdx: number,
      removeEmptyInline: boolean
    ): boolean => {
      for (
        let sibIdx = fromIdx;
        forward ? sibIdx < containerNode.children.length : sibIdx >= 0;
        sibIdx += step
      ) {
        const sibPath = [...containerPath, sibIdx];
        const sib = containerNode.children[sibIdx];
        if (!sib) continue;
        const targetPath = isTextNode(sib)
          ? sibPath
          : isElementNode(sib) && isInlineTypeName(sib.type, isSchemaInline)
            ? forward
              ? findFirstLeafPath(sib.children, sibPath)
              : findLastLeafPoint(sib, sibPath).path
            : null;
        if (!targetPath) return true;
        const targetLeaf = isTextNode(sib) ? sib : readNode(targetPath);
        if (
          targetLeaf &&
          isTextNode(targetLeaf) &&
          targetLeaf.text.length > 0
        ) {
          const delLen = codePointStep(
            targetLeaf.text,
            forward ? 0 : targetLeaf.text.length,
            forward
          );
          const delOff = forward ? 0 : targetLeaf.text.length - delLen;
          deleteTextTx(
            targetPath,
            delOff,
            delLen,
            forward ? pt : { offset: delOff, path: targetPath },
            origin,
            true
          );
          return true;
        }
        if (removeEmptyInline && isElementNode(sib)) {
          runTx((tx) => {
            tx.removeNodes(containerPath, sibIdx, 1, root);
            commitCollapsedSelection(
              tx,
              forward ? pt : { offset: 0, path: [...containerPath, sibIdx] }
            );
          }, origin);
          return true;
        }
      }
      return false;
    };

    if (
      parentNode &&
      isElementNode(parentNode) &&
      deleteFromSiblings(parentPath, parentNode, leafIdx + step, true)
    ) {
      return;
    }

    let blockPath = parentPath;
    if (
      parentNode &&
      isElementNode(parentNode) &&
      isInlineTypeName(parentNode.type, isSchemaInline)
    ) {
      const enclosingPath = parentPath.slice(0, -1);
      const enclosingBlock = readNode(enclosingPath);
      if (
        enclosingBlock &&
        isElementNode(enclosingBlock) &&
        deleteFromSiblings(
          enclosingPath,
          enclosingBlock,
          (parentPath.at(-1) ?? 0) + step,
          false
        )
      ) {
        return;
      }
      blockPath = enclosingPath;
    }

    if (!forward) {
      // Offset 0 at start of block: walk up first-child wrapper blocks (e.g. list-item > p) to find joinable block
      while (blockPath.length > 1 && (blockPath.at(-1) ?? 0) === 0) {
        blockPath = blockPath.slice(0, -1);
      }
      if ((blockPath.at(-1) ?? 0) <= 0) return;
    }
    const leftPath = forward
      ? blockPath
      : [...blockPath.slice(0, -1), (blockPath.at(-1) ?? 0) - 1];
    const rightPath = forward ? nextSiblingPath(blockPath) : blockPath;
    const leftBlock = readNode(leftPath);
    const rightBlock = readNode(rightPath);
    if (
      !leftBlock ||
      !isElementNode(leftBlock) ||
      !rightBlock ||
      !isElementNode(rightBlock) ||
      isVoidBlock(forward ? rightBlock : leftBlock)
    ) {
      return;
    }
    const joinTarget = forward ? pt : findLastLeafPoint(leftBlock, leftPath);
    if (!canJoinElements(leftBlock, rightBlock, isSchemaInline)) {
      if (forward) return;
      const isCurEmpty =
        rightBlock.children.length === 1 &&
        isTextNode(rightBlock.children[0]) &&
        rightBlock.children[0].text.length === 0;
      runTx((tx) => {
        if (isCurEmpty) {
          tx.removeNodes(
            rightPath.slice(0, -1),
            rightPath.at(-1) ?? 0,
            1,
            root
          );
        }
        commitCollapsedSelection(tx, joinTarget);
      }, origin);
      return;
    }
    runTx((tx) => {
      tx.joinNodes(rightPath, root);
      commitCollapsedSelection(tx, joinTarget);
    }, `${origin}Join`);
  };

  const onBeforeInput = (rawEvent: Event) => {
    const event = rawEvent as InputEvent;
    if (
      event.inputType === 'insertFromPaste' &&
      pendingNativeInsert?.[5] === ORIGIN_PASTE
    ) {
      return;
    }
    pendingNativeInsert = null;
    if (isForeign(rawEvent.target)) return;
    if (readOnly) {
      // native-override: block DOM text mutation while editor is in read-only mode
      event.preventDefault();
      return;
    }
    if (
      handleBeforeInputIme(event, compLease, {
        editable,
        editor,
        fromDOMPoint: (n, off) =>
          fromDOMPoint(editable, getBlock, n, off, getSelectionHintIdx()),
        getActiveTextPoint,
        resyncBlock,
        root,
        slotView,
        syncSelectionToDOM: () => syncSelectionToDOM(),
      })
    ) {
      if (event.inputType === 'deleteCompositionText') {
        cancelImeFlush?.();
        cancelImeFlush = scheduleFlushSoon(() => {
          cancelImeFlush = null;
          if (!destroyed && compLease.active) compLease.deferredResync = true;
        });
      }
      return;
    }
    if (compLease.active) return;

    const { inputType } = event;
    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);

    if (inputType === 'insertText' && typeof event.data === 'string') {
      if (!isRange && tryArmNativeInsertText(event, event.data)) return;
      // native-override: vNext DOM controller routes beforeinput text inserts through canonical steps
      event.preventDefault();
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return;
      const inserted = event.data;
      const storedMarks = editor.read.marks();
      if (storedMarks === null) {
        const caretAfter = commitInsertText(
          inserted,
          ORIGIN_INSERT,
          !isRange,
          activeSel,
          basePt
        );
        if (caretAfter) runInputRules(caretAfter);
        return;
      }
      let caretAfter: Point = basePt ?? { offset: 0, path: [0, 0] };
      const committed = runTx((tx) => {
        const pt = isRange
          ? deleteSelectedRange(tx, activeSel, root)
          : (basePt as Point);
        const nextLeaf: Record<string, unknown> = { text: inserted };
        for (const [k, v] of Object.entries(storedMarks)) {
          if (k !== 'text' && v !== undefined && v !== false) nextLeaf[k] = v;
        }
        const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
        const parentPath = pt.path.slice(0, -1);
        const leafIdx = pt.path.at(-1) ?? 0;
        let insertIdx = leafIdx;
        if (leaf && isTextNode(leaf)) {
          if (leaf.text.length === 0) {
            tx.removeNodes(parentPath, leafIdx, 1, root);
          } else if (pt.offset >= leaf.text.length) {
            insertIdx = leafIdx + 1;
          } else if (pt.offset > 0) {
            tx.splitLeaf(pt.path, pt.offset, root);
            insertIdx = leafIdx + 1;
          }
        }
        tx.insertNodes(
          parentPath,
          insertIdx,
          [nextLeaf as unknown as TextNode],
          root
        );
        tx.setStoredMarks(null);
        caretAfter = {
          offset: inserted.length,
          path: [...parentPath, insertIdx],
        };
        commitCollapsedSelection(tx, caretAfter);
      }, ORIGIN_INSERT);
      if (committed) runInputRules(caretAfter);
      return;
    }

    if (
      inputType === 'deleteContentBackward' ||
      inputType === 'deleteContentForward'
    ) {
      // native-override: canonical backward/forward deletion through vNext steps
      event.preventDefault();
      handleCharDelete(
        inputType === 'deleteContentForward',
        activeSel,
        isRange
      );
      return;
    }

    if (
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteByCut'
    ) {
      // native-override: canonical word/line/cut deletion through vNext steps
      event.preventDefault();
      const origin = `input:${inputType}`;
      if (isRange && activeSel) {
        deleteRangeTx(activeSel, origin);
        return;
      }
      if (inputType === 'deleteByCut') return;
      const pt = getActiveTextPoint();
      const leaf = pt ? readNode(pt.path) : null;
      if (!pt || !leaf || !isTextNode(leaf) || pt.offset <= 0) return;
      const startOff =
        inputType === 'deleteSoftLineBackward'
          ? 0
          : findWordBackwardStart(leaf.text, pt.offset);
      if (pt.offset > startOff) {
        deleteTextTx(
          pt.path,
          startOff,
          pt.offset - startOff,
          { offset: startOff, path: pt.path },
          origin,
          false
        );
      }
      return;
    }

    if (inputType === 'insertLineBreak') {
      // native-override: insert soft newline inside active text leaf via canonical step
      event.preventDefault();
      commitInsertText(
        '\n',
        'input:insertLineBreak',
        false,
        activeSel,
        getActiveTextPoint()
      );
      return;
    }

    if (inputType === 'insertParagraph') {
      // native-override: canonical paragraph split preserving nested block paths and inline safety
      event.preventDefault();
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return;
      runTx((tx) => {
        const pt = isRange
          ? deleteSelectedRange(tx, activeSel, root)
          : (basePt as Point);
        const parentPath = pt.path.slice(0, -1);
        const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
        const splitInline =
          parentNode &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, isSchemaInline) &&
          parentPath.length >= 2;
        const blockPath = splitInline ? parentPath.slice(0, -1) : parentPath;
        if (splitInline) {
          tx.splitNode(
            blockPath,
            (parentPath.at(-1) ?? 0) + 1,
            undefined,
            root
          );
        } else {
          tx.splitNode(pt.path, pt.offset, undefined, root);
        }
        const nextBlockPath = nextSiblingPath(blockPath);
        const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
        if (
          nextBlock &&
          isElementNode(nextBlock) &&
          nextBlock.children.length === 0
        ) {
          tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
        }
        commitCollapsedSelection(tx, {
          offset: 0,
          path: [...nextBlockPath, 0],
        });
      }, 'input:insertParagraph');
      if (options.scrollContainer) {
        ensureSelectionVisible(editable, options.scrollContainer);
      }
      return;
    }

    // Prevent browser native DOM mutation for remaining unhandled mutating inputTypes
    if (
      inputType.startsWith('insert') ||
      inputType.startsWith('delete') ||
      inputType.startsWith('format')
    ) {
      // native-override: block unhandled mutating beforeinput so DOM never drifts from model
      event.preventDefault();
    }
  };

  const dispatchShortcutEvent = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const bindings = editor.kit.shortcuts.get(formatShortcut(event));
    if (!bindings?.length) return;

    for (const b of bindings) {
      if (readOnly && !b.readOnly) continue;
      const entry = editor.kit.pluginsByKey.get(b.pluginKey);
      if (!entry) continue;
      const access = editor.use(entry.handle);
      if (
        b.handler({
          editor,
          options: access.options,
          state: access.state,
        })
      ) {
        // native-override: plugin shortcut handled the keystroke so suppress browser default action
        event.preventDefault();
        break;
      }
    }
  };

  const onKeyDown = (rawEvent: Event) => {
    const event = rawEvent as KeyboardEvent;
    if (isComposingKeyEvent(event, compLease.active)) {
      if (
        !readOnly &&
        isAndroid &&
        (event.key === 'Enter' ||
          event.key === 'Backspace' ||
          event.key === 'Unidentified' ||
          Reflect.get(event, 'keyCode') === 229)
      ) {
        cancelAndroidKey?.();
        cancelAndroidKey = delayAndroidKey(() => {
          cancelAndroidKey = null;
          if (!destroyed && compLease.deferredResync && !compLease.active) {
            compLease.deferredResync = false;
            resyncBlock(compLease.blockIndex);
          }
        });
      }
      return;
    }
    if (!isForeign(rawEvent.target)) dispatchShortcutEvent(event);
  };

  const onDocumentReadOnlyKeyDown = (rawEvent: Event) => {
    if (!readOnly || rawEvent.defaultPrevented) return;
    const event = rawEvent as KeyboardEvent;
    if (isComposingKeyEvent(event, compLease.active)) return;
    const originTarget = rawEvent.composedPath?.()[0] ?? rawEvent.target;
    if (
      (originTarget instanceof Node && inEditable(originTarget)) ||
      isInteractiveExternalTarget(originTarget)
    ) {
      return;
    }
    const domSel = getDomSel();
    if (
      !domSel?.anchorNode ||
      !inEditable(domSel.anchorNode) ||
      isForeign(domSel.anchorNode)
    ) {
      return;
    }
    dispatchShortcutEvent(event);
  };

  const onPaste = (rawEvent: Event) => {
    if (isForeign(rawEvent.target)) return;
    const event = rawEvent as ClipboardEvent;
    if (readOnly) {
      // native-override: block clipboard paste mutation while editor is in read-only mode
      event.preventDefault();
      return;
    }
    const html = event.clipboardData?.getData('text/html') ?? '';
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!html && !text) return;

    // Rich HTML paste: lazy-load clipboard-rich and cancel if view/readOnly/session/epoch/doc change before resolution
    if (html) {
      // native-override: parse sanitized rich HTML into structured document nodes instead of raw DOM paste
      event.preventDefault();
      const boundSession = editor.getSession();
      const boundEpoch = boundSession.epoch;
      const boundDocVersion = editor.read.docVersion();
      const boundSelection = getActiveSelection();
      const fallbackPoint = getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
      void import('./clipboard-rich').then((mod) => {
        const res = mod.applyRichHtmlPasteInPlace({
          boundDocVersion,
          boundEpoch,
          boundSelection,
          boundSession,
          deleteRange: deleteSelectedRange,
          editor,
          fallbackPoint,
          html,
          isCancelled: () => destroyed || readOnly,
          root,
        });
        if (
          !res.applied &&
          !res.cancelled &&
          !res.vetoed &&
          text &&
          !destroyed &&
          !readOnly &&
          isSessionBound(boundSession, boundEpoch) &&
          editor.read.docVersion() === boundDocVersion
        ) {
          commitInsertText(
            text,
            ORIGIN_PASTE,
            false,
            boundSelection,
            boundSelection?.anchor ?? fallbackPoint
          );
        }
      });
      return;
    }

    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    if (!isRange && tryArmNativeInsertText(event, text, ORIGIN_PASTE, false)) {
      return;
    }
    // native-override: commit plain text paste through transaction when native fast lane cannot run
    event.preventDefault();
    commitInsertText(
      text,
      ORIGIN_PASTE,
      false,
      activeSel,
      getActiveTextPoint()
    );
  };

  const onDragStart = (rawEvent: Event) => {
    if (readOnly || isForeign(rawEvent.target)) return;
    const event = rawEvent as DragEvent;
    if (dragRuntimeHandle) {
      dragRuntimeHandle.handleDragStart(event);
      return;
    }
    if (dragRuntimeLoading) return;
    dragRuntimeLoading = true;
    void import('./drag-runtime').then((mod) => {
      if (destroyed) return;
      dragRuntimeHandle = mod.attachDragRuntime(editable, editor, {
        isReadOnly: () => readOnly,
        root,
        syncSelectionToDOM: () => syncSelectionToDOM(),
      });
      dragRuntimeHandle.handleDragStart(event);
    });
  };

  // Lane 2 delegated root click handler for DOM-owned semantic spans & links
  const onClick = (rawEvent: Event) => {
    if (!onSemanticClick || isForeign(rawEvent.target)) return;
    const event = rawEvent as MouseEvent;
    for (
      let cur = event.target as HTMLElement | null;
      cur && cur !== editable;
      cur = cur.parentElement
    ) {
      for (const attr of SEMANTIC_CLICK_ATTRS) {
        const val = cur.getAttribute?.(attr);
        if (val != null) {
          onSemanticClick({
            attrName: attr,
            attrValue: val,
            element: cur,
            event,
          });
          return;
        }
      }
    }
  };

  const listeners: ReadonlyArray<
    readonly [EventTarget, string, EventListener]
  > = [
    [editable, 'blur', onBlur],
    [editable, 'compositionstart', onCompositionStart],
    [editable, 'compositionend', onCompositionEnd],
    [editable, 'beforeinput', onBeforeInput],
    [editable, 'input', onInput],
    [editable, 'keydown', onKeyDown],
    [editable, 'paste', onPaste],
    [editable, 'dragstart', onDragStart],
    [editable, 'click', onClick],
    [doc, 'keydown', onDocumentReadOnlyKeyDown],
    [doc, 'selectionchange', onSelectionChange],
  ];
  for (const [target, type, fn] of listeners) target.addEventListener(type, fn);

  return {
    destroy: () => {
      destroyed = true;
      cancelTimers();
      dragRuntimeHandle?.destroy();
      dragRuntimeHandle = null;
      for (const [target, type, fn] of listeners) {
        target.removeEventListener(type, fn);
      }
    },
    getCachedSelectionAnchor: () => selAnchorNode,
    invalidatePendingNativeInsert: () => {
      if (!committingNativeInsert) pendingNativeInsert = null;
    },
    markDeferredCompositionBlock: (blockIndex: number) => {
      if (compLease.active && compLease.blockIndex === blockIndex) {
        compLease.deferredResync = true;
      }
    },
    onSessionSwapped: () => {
      pendingNativeInsert = null;
      resetComposition();
      cancelTimers();
      dragRuntimeHandle?.resetDrag();
      selAnchorNode = null;
      selFocusNode = null;
    },
    syncSelectionToDOM,
    updateReadOnly: (next) => {
      readOnly = next;
    },
    updateSemanticClick: (handler) => {
      onSemanticClick = handler;
    },
  };
}

/** Policy controlling how non-rendered or hidden blocks participate in clipboard copy. */
export type DOMCoverageCopyPolicy = 'exclude' | 'model';

/** Policy controlling how non-rendered or hidden blocks participate in DOM selection. */
export type DOMCoverageSelectionPolicy = 'materialize' | 'model' | 'skip';

/** Named DataTransfer format bundle descriptor for clipboard import/export plugins. */
export interface DataTransferFormatsDescriptor<TFormat = unknown> {
  readonly formats: readonly TFormat[];
  readonly key: string;
}

/** Creates a named DataTransfer format descriptor. */
export function dataTransferFormats<TFormat = unknown>(
  key: string,
  formats: readonly TFormat[]
): DataTransferFormatsDescriptor<TFormat> {
  return Object.freeze({ formats: [...formats], key });
}

function collectTransferPlainText(nodes: readonly Descendant[]): string {
  const walk = (n: Descendant): string =>
    isElementNode(n) ? n.children.map(walk).join('') : n.text;
  return nodes.map(walk).join('\n');
}

/**
 * Writes a serialized document fragment or ContentSlice into a DOM DataTransfer
 * across `application/x-editor-fragment`, `text/html`, and `text/plain`.
 */
export function writeDataTransferFragment(
  editor: Editor,
  dataTransfer: DataTransfer,
  sliceOrNodes:
    | readonly Descendant[]
    | {
        readonly content?: readonly Descendant[];
        readonly fragment?: readonly Descendant[];
        readonly toJSON?: () => unknown;
      },
  options?: Readonly<{ readonly mimeType?: string }>
): void {
  const isArray = Array.isArray(sliceOrNodes);
  const sliceObj = isArray
    ? null
    : (sliceOrNodes as {
        readonly content?: readonly Descendant[];
        readonly fragment?: readonly Descendant[];
        readonly toJSON?: () => unknown;
      });
  const payload =
    sliceObj && typeof sliceObj.toJSON === 'function'
      ? sliceObj.toJSON()
      : sliceOrNodes;
  const nodes: readonly Descendant[] = isArray
    ? (sliceOrNodes as readonly Descendant[])
    : Array.isArray(sliceObj?.content)
      ? sliceObj.content
      : Array.isArray(sliceObj?.fragment)
        ? sliceObj.fragment
        : [];
  try {
    dataTransfer.setData(
      options?.mimeType ?? 'application/x-editor-fragment',
      JSON.stringify(payload)
    );
  } catch {
    // Ignore non-serializable custom payloads.
  }
  dataTransfer.setData(
    'text/html',
    nodes.map((node, i) => renderNodeToHtml(node, [i], editor.kit)).join('')
  );
  dataTransfer.setData('text/plain', collectTransferPlainText(nodes));
}
