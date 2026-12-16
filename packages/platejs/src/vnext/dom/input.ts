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

function formatShortcut(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  parts.push(key);
  return parts.join('+');
}

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function isCollapsedSelection(sel: TextSelection): boolean {
  return (
    sel.anchor.offset === sel.focus.offset &&
    pathEquals(sel.anchor.path, sel.focus.path)
  );
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

// Grapheme-cluster safe backward deletion step (handles ZWJ emoji, surrogate pairs, combining marks).
function prevCodePointLength(text: string, offset: number): number {
  if (offset <= 0) return 0;
  if (GRAPHEME_SEGMENTER) {
    let lastLen = 1;
    for (const seg of GRAPHEME_SEGMENTER.segment(text.slice(0, offset))) {
      lastLen = seg.segment.length;
    }
    return Math.min(offset, lastLen);
  }
  if (offset >= 2) {
    const low = text.charCodeAt(offset - 1);
    const high = text.charCodeAt(offset - 2);
    if (
      low >= 0xdc_00 &&
      low <= 0xdf_ff &&
      high >= 0xd8_00 &&
      high <= 0xdb_ff
    ) {
      return 2;
    }
  }
  return 1;
}

// Grapheme-cluster safe forward deletion step.
function nextCodePointLength(text: string, offset: number): number {
  if (offset >= text.length) return 0;
  if (GRAPHEME_SEGMENTER) {
    const iter = GRAPHEME_SEGMENTER.segment(text.slice(offset))[
      Symbol.iterator
    ]();
    const first = iter.next();
    if (!first.done && first.value) {
      return first.value.segment.length;
    }
  }
  if (offset + 1 < text.length) {
    const high = text.charCodeAt(offset);
    const low = text.charCodeAt(offset + 1);
    if (
      high >= 0xd8_00 &&
      high <= 0xdb_ff &&
      low >= 0xdc_00 &&
      low <= 0xdf_ff
    ) {
      return 2;
    }
  }
  return 1;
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
  if (isTextNode(node)) {
    return { offset: node.text.length, path: prefix };
  }
  if (node.children.length === 0) {
    return { offset: 0, path: [...prefix, 0] };
  }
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
      if (el.parentNode === editable) {
        directChild = el;
      }
      const isTopLevelEl =
        el.parentNode === editable ||
        (el.parentNode instanceof Element &&
          el.parentNode.getAttribute('data-virtual-slot') === 'true' &&
          el.parentNode.parentNode === editable);
      if (
        isTopLevelEl &&
        typeof el.__edBlockIdx === 'number' &&
        (el.parentNode !== editable ||
          editable.children[el.__edBlockIdx] === el)
      ) {
        return el;
      }
    }
    cur = cur.parentNode;
  }
  if (directChild) {
    const kids = editable.children;
    const len = kids.length;
    if (typeof hintIdx === 'number' && hintIdx >= 0 && hintIdx < len) {
      if (kids[hintIdx] === directChild) {
        directChild.__edBlockIdx = hintIdx;
        return directChild;
      }
      if (hintIdx > 0 && kids[hintIdx - 1] === directChild) {
        directChild.__edBlockIdx = hintIdx - 1;
        return directChild;
      }
      if (hintIdx + 1 < len && kids[hintIdx + 1] === directChild) {
        directChild.__edBlockIdx = hintIdx + 1;
        return directChild;
      }
    }
    let prev: Element | null = directChild.previousElementSibling;
    for (let step = 1; step <= 8 && prev; step += 1) {
      const idx = (prev as EditorDomElement).__edBlockIdx;
      if (typeof idx === 'number' && kids[idx + step] === directChild) {
        directChild.__edBlockIdx = idx + step;
        return directChild;
      }
      prev = prev.previousElementSibling;
    }
    let next: Element | null = directChild.nextElementSibling;
    for (let step = 1; step <= 8 && next; step += 1) {
      const idx = (next as EditorDomElement).__edBlockIdx;
      if (typeof idx === 'number' && kids[idx - step] === directChild) {
        directChild.__edBlockIdx = idx - step;
        return directChild;
      }
      next = next.nextElementSibling;
    }
    // Bidirectional scan from both ends so end-of-10k-block lookups hit in O(1)
    let lo = 0;
    let hi = len - 1;
    while (lo <= hi) {
      if (kids[lo] === directChild) {
        directChild.__edBlockIdx = lo;
        return directChild;
      }
      if (kids[hi] === directChild) {
        directChild.__edBlockIdx = hi;
        return directChild;
      }
      lo += 1;
      hi -= 1;
    }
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
    let cur: HTMLElement | null = startEl;
    while (cur && cur !== blockEl) {
      if (cur.getAttribute('data-editor-node') === 'element') {
        chain.push(cur);
      }
      cur = cur.parentElement;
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
          if (ch.hasAttribute('data-widget-portal')) continue;
          if (
            parent.tagName === 'TABLE' &&
            (ch.tagName === 'TBODY' ||
              ch.tagName === 'THEAD' ||
              ch.tagName === 'TFOOT') &&
            !ch.hasAttribute('data-editor-node')
          ) {
            if (scan(ch)) return true;
            continue;
          }
          if (ch.getAttribute('data-editor-node') === 'element') {
            if (ch === targetEl) {
              ordinal = seen;
              return true;
            }
            seen += 1;
          } else if (
            ch.getAttribute('data-widget-content') === 'true' &&
            scan(ch)
          ) {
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
      const ownTextNodes = collectOwnLeafTextNodes(container.domEl);
      const idx = ownTextNodes.indexOf(node as globalThis.Text);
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
    if (offset > 0 && kids.length > 0) {
      if (offset >= kids.length) {
        const last = el.lastChild;
        if (last && last.nodeType === 3) {
          return fromDOMPoint(
            editable,
            getBlock,
            last,
            (last as globalThis.Text).data.length,
            blockIdx
          );
        }
        if (
          last &&
          last.nodeType === 1 &&
          (last as HTMLElement).tagName !== 'BR'
        ) {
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
        if (at.nodeType === 3) {
          return fromDOMPoint(editable, getBlock, at, 0, blockIdx);
        }
        const prev = kids[offset - 1];
        if (prev && prev.nodeType === 3) {
          return fromDOMPoint(
            editable,
            getBlock,
            prev,
            (prev as globalThis.Text).data.length,
            blockIdx
          );
        }
      }
    }
    if (el !== blockEl) {
      const resolved = resolveElementChain(el);
      if (resolved && isElementNode(resolved.model)) {
        const firstLeaf = findFirstLeafPath(
          resolved.model.children,
          resolved.path
        );
        return { offset: 0, path: firstLeaf };
      }
    }
  }

  // Fallback to first leaf in block when caret is on element boundary (e.g. empty block <p><br></p>)
  const firstLeafPath = findFirstLeafPath(
    isElementNode(blockNode) ? blockNode.children : [blockNode],
    [blockIdx]
  );
  return { offset: 0, path: firstLeafPath };
}

function isInlineTypeName(
  type: string,
  isInline?: (t: string) => boolean
): boolean {
  return type === 'link' || type === 'a' || isInline?.(type) === true;
}

function sameInlineProps(a: ElementNode, b: ElementNode): boolean {
  if (a.type !== b.type) return false;
  const aKeys = Object.keys(a).filter((k) => k !== 'children' && k !== 'id');
  const bKeys = Object.keys(b).filter((k) => k !== 'children' && k !== 'id');
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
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
  const leftHasBlockKids = left.children.some(
    (c) => isElementNode(c) && !isInlineTypeName(c.type, isInline)
  );
  const rightHasBlockKids = right.children.some(
    (c) => isElementNode(c) && !isInlineTypeName(c.type, isInline)
  );
  if (!leftHasBlockKids && !rightHasBlockKids) return true;
  return leftHasBlockKids && rightHasBlockKids && left.type === right.type;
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
  if (to.offset > 0) {
    tx.deleteText(to.path, 0, to.offset, root);
  }
  for (let d = to.path.length - 1; d > lcaDepth; d -= 1) {
    const childIdx = to.path[d];
    if (childIdx > 0) {
      tx.removeNodes(to.path.slice(0, d), 0, childIdx, root);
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
      const childIdx = from.path[d];
      const trailing = parentNode.children.length - (childIdx + 1);
      if (trailing > 0) {
        tx.removeNodes(parentPath, childIdx + 1, trailing, root);
      }
    }
  }
  const fromLeaf = getCurNode(from.path);
  if (fromLeaf && isTextNode(fromLeaf)) {
    const tailLen = fromLeaf.text.length - from.offset;
    if (tailLen > 0) {
      tx.deleteText(from.path, from.offset, tailLen, root);
    }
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
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return true;
      }
      if (el.getAttribute('data-widget-content') === 'true') {
        return false;
      }
      if (
        el.hasAttribute('data-foreign-surface') ||
        el.hasAttribute('data-widget-portal') ||
        el.getAttribute('contenteditable') === 'false'
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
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
  let dragRuntimeHandle: {
    destroy: () => void;
    handleDragStart: (e: DragEvent) => void;
    resetDrag: () => void;
  } | null = null;
  let dragRuntimeLoading = false;
  let compBoundSession: object | null = null;
  let compBoundEpoch = -1;
  // Wordgard-inspired DOMSelectionState cache to skip redundant getSelection() / setBaseAndExtent()
  const domSelectionState: {
    anchorNode: Node | null;
    anchorOffset: number;
    focusNode: Node | null;
    focusOffset: number;
  } = {
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
  };
  let pendingNativeInsert: {
    readonly beforeData: string;
    readonly boundEpoch: number;
    readonly boundSession: object;
    readonly expectedAfter: string;
    readonly merge: boolean;
    readonly offset: number;
    readonly origin: string;
    readonly parentChildCount: number;
    readonly path: Path;
    readonly text: string;
    readonly textNode: globalThis.Text;
  } | null = null;

  const getBlock = (index: number): Descendant | null =>
    editor.read.blockAt(index, root);

  const getActiveSelection = (): TextSelection | null => {
    const sel = editor.read.selection();
    if (sel && sel.kind === 'text' && sel.root === root) {
      return sel;
    }
    return null;
  };

  const getActiveTextPoint = (): Point | null => {
    const rawSel = editor.read.selection();
    if (rawSel && rawSel.kind !== 'text') return null;
    const sel = getActiveSelection();
    if (sel) return sel.anchor;
    const first = getBlock(0);
    if (first && isElementNode(first) && first.children.length > 0) {
      const firstPath = findFirstLeafPath(first.children, [0]);
      const leaf = editor.read.node(firstPath, root);
      return {
        offset: leaf && isTextNode(leaf) ? leaf.text.length : 0,
        path: firstPath,
      };
    }
    return { offset: 0, path: [0, 0] };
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
      domSelectionState.anchorNode === anchorDom[0] &&
      domSelectionState.anchorOffset === anchorDom[1] &&
      domSelectionState.focusNode === focusDom[0] &&
      domSelectionState.focusOffset === focusDom[1] &&
      anchorDom[0].isConnected &&
      focusDom[0].isConnected
    ) {
      return;
    }

    const domSel = getSelectionForEditable(editable);
    if (!domSel) return;
    const activeEl = doc.activeElement;
    if (
      domSel.anchorNode &&
      domSel.anchorNode.isConnected &&
      !editable.contains(domSel.anchorNode) &&
      activeEl !== editable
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
        domSelectionState.anchorNode = anchorDom[0];
        domSelectionState.anchorOffset = anchorDom[1];
        domSelectionState.focusNode = focusDom[0];
        domSelectionState.focusOffset = focusDom[1];
      }
    } finally {
      suppressSelectionSync = false;
    }
  };

  const onSelectionChange = () => {
    if (compLease.active || suppressSelectionSync) return;
    const domSel = getSelectionForEditable(editable);
    if (!domSel || !domSel.anchorNode || !domSel.focusNode) return;
    if (!editable.contains(domSel.anchorNode)) return;
    if (
      isForeignOrIsolatedTarget(editable, foreignSurfaces, domSel.anchorNode)
    ) {
      return;
    }

    domSelectionState.anchorNode = domSel.anchorNode;
    domSelectionState.anchorOffset = domSel.anchorOffset;
    domSelectionState.focusNode = domSel.focusNode;
    domSelectionState.focusOffset = domSel.focusOffset;

    const selHint = editor.read.selection();
    const hintIdx =
      selHint?.kind === 'text' ? selHint.anchor.path[0] : undefined;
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
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, event.target)) {
      return;
    }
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
    if (compLease.active) {
      const deferredIdx = compLease.deferredResync ? compLease.blockIndex : -1;
      compLease.active = false;
      compLease.deferredResync = false;
      compBoundSession = null;
      compBoundEpoch = -1;
      slotView.clearPins?.('composition');
      if (deferredIdx >= 0) resyncBlock(deferredIdx);
    }
  };

  let destroyed = false;
  let cancelImeFlush: (() => void) | null = null;
  let cancelAndroidKey: (() => void) | null = null;
  const isAndroid =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

  const getSelectionHintIdx = (): number | undefined => {
    const sel = editor.read.selection();
    return sel?.kind === 'text' ? sel.anchor.path[0] : undefined;
  };

  const onCompositionEnd = (rawEvent: Event) => {
    cancelImeFlush?.();
    cancelImeFlush = null;
    cancelAndroidKey?.();
    cancelAndroidKey = null;
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, rawEvent.target)) {
      return;
    }
    const wasActive = compLease.active;
    const boundSess = compBoundSession;
    const boundEp = compBoundEpoch;
    compBoundSession = null;
    compBoundEpoch = -1;
    const deferredIdx = compLease.deferredResync ? compLease.blockIndex : -1;
    compLease.active = false;
    compLease.deferredResync = false;
    slotView.clearPins?.('composition');
    if (!wasActive || boundSess === null) {
      return;
    }
    const curSession = editor.getSession();
    if (curSession !== boundSess || curSession.epoch !== boundEp) {
      return;
    }
    if (deferredIdx >= 0) {
      resyncBlock(deferredIdx);
    }
    if (readOnly) return;
    const event = rawEvent as CompositionEvent;
    const data = typeof event.data === 'string' ? event.data : '';
    const activeSel = getActiveSelection();
    const curPt = getActiveTextPoint();
    if (!curPt) return;

    if (data.length === 0) {
      resyncBlock(curPt.path[0] ?? 0);
      return;
    }

    const committed = editor.tx(
      (tx) => {
        const pt =
          activeSel && !isCollapsedSelection(activeSel)
            ? deleteSelectedRange(tx, activeSel, root)
            : curPt;
        tx.insertText(pt.path, pt.offset, data, root);
        const nextPt: Point = {
          offset: pt.offset + data.length,
          path: pt.path,
        };
        tx.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      },
      { merge: false, origin: 'input:compositionEnd' }
    );
    if (!committed) {
      resyncBlock(curPt.path[0] ?? 0);
      return;
    }
    const existingBlock = slotView.getBlockElement(curPt.path[0] ?? 0);
    if (existingBlock && existingBlock.childNodes.length > 1) {
      resyncBlock(curPt.path[0] ?? 0);
    }
  };

  const commitCollapsedSelection = (tx: Transaction, pt: Point) => {
    tx.setSelection({
      anchor: pt,
      focus: pt,
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  };

  const tryArmNativeInsertText = (
    event: Event,
    text: string,
    origin = 'input:insertText',
    merge = true
  ): boolean => {
    // Native-first guard: skip uncontrolled insert when INTERCEPT_TX or BEFORE_COMMIT is active
    if (
      (editor.kit.hookMask & (HOOK_INTERCEPT_TX | HOOK_BEFORE_COMMIT)) !==
      0
    ) {
      return false;
    }
    if (
      !event.isTrusted ||
      text.length === 0 ||
      text.length > 65_536 ||
      text.includes('\n') ||
      text.includes('\r') ||
      editor.read.marks() !== null
    ) {
      return false;
    }
    const domSel = getSelectionForEditable(editable);
    if (
      !domSel ||
      !domSel.isCollapsed ||
      !domSel.anchorNode ||
      domSel.anchorNode.nodeType !== 3 ||
      !editable.contains(domSel.anchorNode)
    ) {
      return false;
    }
    const tn = domSel.anchorNode as globalThis.Text;
    const parentEl = tn.parentElement;
    if (!parentEl) return false;
    const beforeData = tn.data;
    if (beforeData.length === 0) return false;
    const pt = fromDOMPoint(
      editable,
      getBlock,
      tn,
      domSel.anchorOffset,
      getSelectionHintIdx()
    );
    if (!pt || pt.path.length < 2) return false;
    const modelLeaf = editor.read.node(pt.path, root);
    if (!modelLeaf || !isTextNode(modelLeaf) || modelLeaf.text !== beforeData) {
      return false;
    }
    const curSession = editor.getSession();
    pendingNativeInsert = {
      beforeData,
      boundEpoch: curSession.epoch,
      boundSession: curSession,
      expectedAfter: '',
      merge,
      offset: pt.offset,
      origin,
      parentChildCount: parentEl.childNodes.length,
      path: pt.path,
      text,
      textNode: tn,
    };
    return true;
  };

  const runInputRules = (caretAfter: Point) => {
    if (editor.kit.inputRules.length === 0) return;
    const leaf = editor.read.node(caretAfter.path, root);
    if (!leaf || !isTextNode(leaf)) return;
    const beforeCursor = leaf.text.slice(0, caretAfter.offset);
    for (const rule of editor.kit.inputRules) {
      const match = beforeCursor.match(rule.match);
      if (match && rule.run(editor, match, caretAfter)) break;
    }
  };

  const onInput = () => {
    const pending = pendingNativeInsert;
    if (!pending) return;
    pendingNativeInsert = null;
    const curSession = editor.getSession();
    if (
      curSession !== pending.boundSession ||
      curSession.epoch !== pending.boundEpoch
    ) {
      return;
    }
    const {
      beforeData,
      merge,
      offset,
      origin,
      parentChildCount,
      path,
      text,
      textNode,
    } = pending;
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
      const prevAnchorNode = domSelectionState.anchorNode;
      const prevAnchorOffset = domSelectionState.anchorOffset;
      const prevFocusNode = domSelectionState.focusNode;
      const prevFocusOffset = domSelectionState.focusOffset;
      domSelectionState.anchorNode = textNode;
      domSelectionState.anchorOffset = caretAfter.offset;
      domSelectionState.focusNode = textNode;
      domSelectionState.focusOffset = caretAfter.offset;
      committingNativeInsert = true;
      let committed = null;
      try {
        committed = editor.tx(
          (tx) => {
            tx.insertText(path, offset, text, root);
            commitCollapsedSelection(tx, caretAfter);
          },
          { merge, origin }
        );
      } finally {
        committingNativeInsert = false;
      }
      if (!committed) {
        domSelectionState.anchorNode = prevAnchorNode;
        domSelectionState.anchorOffset = prevAnchorOffset;
        domSelectionState.focusNode = prevFocusNode;
        domSelectionState.focusOffset = prevFocusOffset;
        textNode.data = beforeData;
        syncSelectionToDOM();
        return;
      }
      if (origin === 'input:insertText') runInputRules(caretAfter);
      return;
    }

    // Browser autocorrect / spellcheck diverged on intact textNode: reconcile actual text diff instead of wiping it!
    if (parentIntact) {
      const actualAfter = textNode.data;
      const modelLeaf = editor.read.node(path, root);
      if (modelLeaf && isTextNode(modelLeaf) && modelLeaf.text === beforeData) {
        const {
          insert: insStr,
          prefix,
          remLen: delLen,
        } = computeTextDiff(beforeData, actualAfter);
        const caretAfter: Point = { offset: prefix + insStr.length, path };
        committingNativeInsert = true;
        let committed = null;
        try {
          committed = editor.tx(
            (tx) => {
              if (delLen > 0) tx.deleteText(path, prefix, delLen, root);
              if (insStr.length > 0) tx.insertText(path, prefix, insStr, root);
              commitCollapsedSelection(tx, caretAfter);
            },
            { merge: false, origin: 'dom:autocorrect' }
          );
        } finally {
          committingNativeInsert = false;
        }
        if (!committed) {
          textNode.data = beforeData;
          syncSelectionToDOM();
          return;
        }
        if (origin === 'input:insertText') runInputRules(caretAfter);
        syncSelectionToDOM();
        return;
      }
    }

    // Structural fallback when parent child list was altered externally
    const blockIdx = path[0];
    resyncBlock(blockIdx);
    const caretAfter: Point = { offset: offset + text.length, path };
    const committed = editor.tx(
      (tx) => {
        tx.insertText(path, offset, text, root);
        commitCollapsedSelection(tx, caretAfter);
      },
      { merge, origin }
    );
    if (committed && origin === 'input:insertText') runInputRules(caretAfter);
    syncSelectionToDOM();
  };

  const onBeforeInput = (rawEvent: Event) => {
    const event = rawEvent as InputEvent;
    if (
      event.inputType === 'insertFromPaste' &&
      pendingNativeInsert?.origin === 'clipboard:paste'
    ) {
      return;
    }
    pendingNativeInsert = null;
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, rawEvent.target)) {
      return;
    }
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
          if (!destroyed && compLease.active) {
            compLease.deferredResync = true;
          }
        });
      }
      return;
    }
    if (compLease.active) return;
    const { inputType } = event;
    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);

    if (inputType === 'insertText' && typeof event.data === 'string') {
      if (!isRange && tryArmNativeInsertText(event, event.data)) {
        return;
      }
      // native-override: vNext DOM controller routes beforeinput text inserts through canonical steps
      event.preventDefault();
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return;
      const inserted = event.data;
      let caretAfter: Point = basePt ?? { offset: 0, path: [0, 0] };
      const storedMarks = editor.read.marks();
      const committed = editor.tx(
        (tx) => {
          const pt = isRange
            ? deleteSelectedRange(tx, activeSel, root)
            : (basePt as Point);
          if (storedMarks !== null) {
            const nextLeaf: Record<string, unknown> = { text: inserted };
            for (const [k, v] of Object.entries(storedMarks)) {
              if (k !== 'text' && v !== undefined && v !== false) {
                nextLeaf[k] = v;
              }
            }
            const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
            const parentPath = pt.path.slice(0, -1);
            const leafIdx = pt.path.at(-1) ?? 0;
            let insertIdx = leafIdx;
            if (leaf && isTextNode(leaf)) {
              if (leaf.text.length === 0) {
                tx.removeNodes(parentPath, leafIdx, 1, root);
              } else if (pt.offset === 0) {
                insertIdx = leafIdx;
              } else if (pt.offset >= leaf.text.length) {
                insertIdx = leafIdx + 1;
              } else {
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
            return;
          }
          tx.insertText(pt.path, pt.offset, inserted, root);
          caretAfter = { offset: pt.offset + inserted.length, path: pt.path };
          commitCollapsedSelection(tx, caretAfter);
        },
        { merge: !isRange && storedMarks === null, origin: 'input:insertText' }
      );
      if (!committed) return;
      runInputRules(caretAfter);
      return;
    }

    if (inputType === 'deleteContentBackward') {
      // native-override: canonical backward deletion (range, grapheme, interior leaf, or offset-0 block join)
      event.preventDefault();
      if (isRange) {
        editor.tx(
          (tx) => {
            const collapsed = deleteSelectedRange(tx, activeSel, root);
            commitCollapsedSelection(tx, collapsed);
          },
          { merge: false, origin: 'input:deleteBackward' }
        );
        return;
      }
      const pt = getActiveTextPoint();
      if (!pt) return;
      const leaf = editor.read.node(pt.path, root);
      if (pt.offset > 0 && leaf && isTextNode(leaf)) {
        const delLen = prevCodePointLength(leaf.text, pt.offset);
        editor.tx(
          (tx) => {
            tx.deleteText(pt.path, pt.offset - delLen, delLen, root);
            commitCollapsedSelection(tx, {
              offset: pt.offset - delLen,
              path: pt.path,
            });
          },
          { merge: true, origin: 'input:deleteBackward' }
        );
        return;
      }
      // Interior leaf boundary within same parent: step into previous text or inline sibling
      const leafIdx = pt.path.at(-1) ?? 0;
      const parentPath = pt.path.slice(0, -1);
      const isSchemaInline = (t: string) => editor.kit.schema.isInline(t);
      const deleteBackwardFromSiblings = (
        containerPath: Path,
        fromIdx: number,
        removeEmptyInline: boolean
      ): boolean => {
        for (let sibIdx = fromIdx; sibIdx >= 0; sibIdx -= 1) {
          const sibPath = [...containerPath, sibIdx];
          const sib = editor.read.node(sibPath, root);
          if (!sib) continue;
          const targetPt = isTextNode(sib)
            ? { offset: sib.text.length, path: sibPath }
            : isElementNode(sib) && isInlineTypeName(sib.type, isSchemaInline)
              ? findLastLeafPoint(sib, sibPath)
              : null;
          if (!targetPt) return true;
          const targetLeaf = isTextNode(sib)
            ? sib
            : editor.read.node(targetPt.path, root);
          if (
            targetLeaf &&
            isTextNode(targetLeaf) &&
            targetLeaf.text.length > 0
          ) {
            const delLen = prevCodePointLength(
              targetLeaf.text,
              targetLeaf.text.length
            );
            const nextOff = targetLeaf.text.length - delLen;
            editor.tx(
              (tx) => {
                tx.deleteText(targetPt.path, nextOff, delLen, root);
                commitCollapsedSelection(tx, {
                  offset: nextOff,
                  path: targetPt.path,
                });
              },
              { merge: true, origin: 'input:deleteBackward' }
            );
            return true;
          }
          if (removeEmptyInline && isElementNode(sib)) {
            editor.tx(
              (tx) => {
                tx.removeNodes(containerPath, sibIdx, 1, root);
                commitCollapsedSelection(tx, {
                  offset: 0,
                  path: [...containerPath, Math.max(0, sibIdx)],
                });
              },
              { merge: false, origin: 'input:deleteBackward' }
            );
            return true;
          }
        }
        return false;
      };
      if (
        leafIdx > 0 &&
        deleteBackwardFromSiblings(parentPath, leafIdx - 1, true)
      ) {
        return;
      }
      // At start of an inline element (e.g. link): step into preceding sibling, or fall through to block join when at block start
      const parentNode = editor.read.node(parentPath, root);
      let startBlockPath = parentPath;
      if (
        parentNode &&
        isElementNode(parentNode) &&
        isInlineTypeName(parentNode.type, isSchemaInline)
      ) {
        const inlineIdx = parentPath.at(-1) ?? 0;
        const enclosingPath = parentPath.slice(0, -1);
        if (
          inlineIdx > 0 &&
          deleteBackwardFromSiblings(enclosingPath, inlineIdx - 1, false)
        ) {
          return;
        }
        startBlockPath = enclosingPath;
      }
      // Offset 0 at start of block: walk up first-child wrapper blocks (e.g. list-item > p) to find joinable block
      let blockPath = startBlockPath;
      while (blockPath.length > 1 && (blockPath.at(-1) ?? 0) === 0) {
        blockPath = blockPath.slice(0, -1);
      }
      const blockIdx = blockPath.at(-1) ?? 0;
      if (blockIdx > 0) {
        const prevBlockPath = [...blockPath.slice(0, -1), blockIdx - 1];
        const prevBlock = editor.read.node(prevBlockPath, root);
        const curBlock = editor.read.node(blockPath, root);
        if (
          !prevBlock ||
          !isElementNode(prevBlock) ||
          !curBlock ||
          !isElementNode(curBlock) ||
          editor.kit.schema.isVoid(prevBlock.type) ||
          prevBlock.type === 'hr' ||
          prevBlock.type === 'img' ||
          prevBlock.type === 'image'
        ) {
          return;
        }
        const joinTarget = findLastLeafPoint(prevBlock, prevBlockPath);
        if (!canJoinElements(prevBlock, curBlock, isSchemaInline)) {
          // Incompatible container boundary (e.g. blockquote/table followed by paragraph): never mix element+text siblings
          const isCurEmpty =
            curBlock.children.length === 1 &&
            isTextNode(curBlock.children[0]) &&
            curBlock.children[0].text.length === 0;
          editor.tx(
            (tx) => {
              if (isCurEmpty) {
                tx.removeNodes(blockPath.slice(0, -1), blockIdx, 1, root);
              }
              commitCollapsedSelection(tx, joinTarget);
            },
            { merge: false, origin: 'input:deleteBackward' }
          );
          return;
        }
        editor.tx(
          (tx) => {
            tx.joinNodes(blockPath, root);
            commitCollapsedSelection(tx, joinTarget);
          },
          { merge: false, origin: 'input:deleteBackwardJoin' }
        );
      }
      return;
    }

    if (inputType === 'deleteContentForward') {
      // native-override: canonical forward deletion (range, grapheme, interior leaf/inline, or end-of-block join)
      event.preventDefault();
      if (isRange) {
        editor.tx(
          (tx) => {
            const collapsed = deleteSelectedRange(tx, activeSel, root);
            commitCollapsedSelection(tx, collapsed);
          },
          { merge: false, origin: 'input:deleteForward' }
        );
        return;
      }
      const pt = getActiveTextPoint();
      if (!pt) return;
      const leaf = editor.read.node(pt.path, root);
      if (leaf && isTextNode(leaf) && pt.offset < leaf.text.length) {
        const delLen = nextCodePointLength(leaf.text, pt.offset);
        editor.tx(
          (tx) => {
            tx.deleteText(pt.path, pt.offset, delLen, root);
            commitCollapsedSelection(tx, pt);
          },
          { merge: true, origin: 'input:deleteForward' }
        );
        return;
      }
      const parentPath = pt.path.slice(0, -1);
      const leafIdx = pt.path.at(-1) ?? 0;
      const parentNode = editor.read.node(parentPath, root);
      const isSchemaInline = (t: string) => editor.kit.schema.isInline(t);
      const deleteForwardFromSiblings = (
        containerPath: Path,
        containerNode: ElementNode,
        fromIdx: number,
        removeEmptyInline: boolean
      ): boolean => {
        for (
          let sibIdx = fromIdx;
          sibIdx < containerNode.children.length;
          sibIdx += 1
        ) {
          const sibPath = [...containerPath, sibIdx];
          const sib = containerNode.children[sibIdx];
          const targetPath = isTextNode(sib)
            ? sibPath
            : isElementNode(sib) && isInlineTypeName(sib.type, isSchemaInline)
              ? findFirstLeafPath(sib.children, sibPath)
              : null;
          if (!targetPath) return true;
          const targetLeaf = isTextNode(sib)
            ? sib
            : editor.read.node(targetPath, root);
          if (
            targetLeaf &&
            isTextNode(targetLeaf) &&
            targetLeaf.text.length > 0
          ) {
            const delLen = nextCodePointLength(targetLeaf.text, 0);
            editor.tx(
              (tx) => {
                tx.deleteText(targetPath, 0, delLen, root);
                commitCollapsedSelection(tx, pt);
              },
              { merge: true, origin: 'input:deleteForward' }
            );
            return true;
          }
          if (removeEmptyInline && isElementNode(sib)) {
            editor.tx(
              (tx) => {
                tx.removeNodes(containerPath, sibIdx, 1, root);
                commitCollapsedSelection(tx, pt);
              },
              { merge: false, origin: 'input:deleteForward' }
            );
            return true;
          }
        }
        return false;
      };
      if (
        parentNode &&
        isElementNode(parentNode) &&
        deleteForwardFromSiblings(parentPath, parentNode, leafIdx + 1, true)
      ) {
        return;
      }
      // At end of an inline element (e.g. link): step into following sibling in enclosing block or fall through to block join
      let blockPath = parentPath;
      if (
        parentNode &&
        isElementNode(parentNode) &&
        isInlineTypeName(parentNode.type, isSchemaInline)
      ) {
        const inlineIdx = parentPath.at(-1) ?? 0;
        const enclosingPath = parentPath.slice(0, -1);
        const enclosingBlock = editor.read.node(enclosingPath, root);
        if (
          enclosingBlock &&
          isElementNode(enclosingBlock) &&
          deleteForwardFromSiblings(
            enclosingPath,
            enclosingBlock,
            inlineIdx + 1,
            false
          )
        ) {
          return;
        }
        blockPath = enclosingPath;
      }
      const nextBlockPath = [
        ...blockPath.slice(0, -1),
        (blockPath.at(-1) ?? 0) + 1,
      ];
      const curBlock = editor.read.node(blockPath, root);
      const nextBlock = editor.read.node(nextBlockPath, root);
      if (
        curBlock &&
        isElementNode(curBlock) &&
        nextBlock &&
        isElementNode(nextBlock) &&
        !editor.kit.schema.isVoid(nextBlock.type) &&
        nextBlock.type !== 'hr' &&
        nextBlock.type !== 'img' &&
        nextBlock.type !== 'image' &&
        canJoinElements(curBlock, nextBlock, isSchemaInline)
      ) {
        editor.tx(
          (tx) => {
            tx.joinNodes(nextBlockPath, root);
            commitCollapsedSelection(tx, pt);
          },
          { merge: false, origin: 'input:deleteForwardJoin' }
        );
      }
      return;
    }

    if (
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteByCut'
    ) {
      // native-override: canonical word/line/cut deletion through vNext steps
      event.preventDefault();
      if (isRange) {
        editor.tx(
          (tx) => {
            const collapsed = deleteSelectedRange(tx, activeSel, root);
            commitCollapsedSelection(tx, collapsed);
          },
          { merge: false, origin: `input:${inputType}` }
        );
        return;
      }
      if (inputType === 'deleteByCut') return;
      const pt = getActiveTextPoint();
      if (!pt) return;
      const leaf = editor.read.node(pt.path, root);
      if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return;
      const startOff =
        inputType === 'deleteSoftLineBackward'
          ? 0
          : findWordBackwardStart(leaf.text, pt.offset);
      const delLen = pt.offset - startOff;
      if (delLen <= 0) return;
      editor.tx(
        (tx) => {
          tx.deleteText(pt.path, startOff, delLen, root);
          commitCollapsedSelection(tx, { offset: startOff, path: pt.path });
        },
        { merge: false, origin: `input:${inputType}` }
      );
      return;
    }

    if (inputType === 'insertLineBreak') {
      // native-override: insert soft newline inside active text leaf via canonical step
      event.preventDefault();
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return;
      editor.tx(
        (tx) => {
          const pt = isRange
            ? deleteSelectedRange(tx, activeSel, root)
            : (basePt as Point);
          tx.insertText(pt.path, pt.offset, '\n', root);
          commitCollapsedSelection(tx, {
            offset: pt.offset + 1,
            path: pt.path,
          });
        },
        { merge: false, origin: 'input:insertLineBreak' }
      );
      return;
    }

    if (inputType === 'insertParagraph') {
      // native-override: canonical paragraph split preserving nested block paths and inline safety
      event.preventDefault();
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return;
      editor.tx(
        (tx) => {
          const pt = isRange
            ? deleteSelectedRange(tx, activeSel, root)
            : (basePt as Point);
          const parentPath = pt.path.slice(0, -1);
          const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
          const isInsideInline =
            parentNode &&
            isElementNode(parentNode) &&
            (editor.kit.schema.isInline(parentNode.type) ||
              parentNode.type === 'link' ||
              parentNode.type === 'a');
          if (isInsideInline && parentPath.length >= 2) {
            const blockPath = parentPath.slice(0, -1);
            const splitChildIdx = (parentPath.at(-1) ?? 0) + 1;
            tx.splitNode(blockPath, splitChildIdx, undefined, root);
            const nextBlockPath = [
              ...blockPath.slice(0, -1),
              (blockPath.at(-1) ?? 0) + 1,
            ];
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
            return;
          }
          tx.splitNode(pt.path, pt.offset, undefined, root);
          const blockPath = pt.path.slice(0, -1);
          const nextBlockPath = [
            ...blockPath.slice(0, -1),
            (blockPath.at(-1) ?? 0) + 1,
          ];
          const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
          if (
            nextBlock &&
            isElementNode(nextBlock) &&
            nextBlock.children.length === 0
          ) {
            tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
          }
          const nextPt: Point = { offset: 0, path: [...nextBlockPath, 0] };
          commitCollapsedSelection(tx, nextPt);
        },
        { merge: false, origin: 'input:insertParagraph' }
      );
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

  const isInteractiveExternalTarget = (target: EventTarget | null): boolean => {
    let cur: Node | null = target instanceof Node ? target : null;
    while (cur) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        const tag = el.tagName;
        const ce = el.getAttribute('contenteditable')?.toLowerCase();
        const tabIndexAttr = el.getAttribute('tabindex');
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          el.isContentEditable ||
          ce === '' ||
          ce === 'true' ||
          ce === 'plaintext-only' ||
          el.hasAttribute('data-editor-root') ||
          (tabIndexAttr !== null && Number.parseInt(tabIndexAttr, 10) >= 0)
        ) {
          return true;
        }
      }
      const nextParent = cur.parentNode;
      if (nextParent) {
        cur = nextParent;
      } else if (
        typeof ShadowRoot !== 'undefined' &&
        cur instanceof ShadowRoot
      ) {
        cur = cur.host;
      } else {
        cur = null;
      }
    }
    return false;
  };

  const dispatchShortcutEvent = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const combo = formatShortcut(event);
    const bindings = editor.kit.shortcuts.get(combo);
    if (!bindings || bindings.length === 0) return;

    for (const b of bindings) {
      if (readOnly && !b.readOnly) continue;
      const entry = editor.kit.pluginsByKey.get(b.pluginKey);
      if (!entry) continue;
      const access = editor.use(entry.handle);
      const handled = b.handler({
        editor,
        options: access.options,
        state: access.state,
      });
      if (handled) {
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
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, rawEvent.target)) {
      return;
    }
    dispatchShortcutEvent(event);
  };

  const onDocumentReadOnlyKeyDown = (rawEvent: Event) => {
    if (!readOnly || rawEvent.defaultPrevented) return;
    const event = rawEvent as KeyboardEvent;
    if (isComposingKeyEvent(event, compLease.active)) return;
    const originTarget = rawEvent.composedPath?.()[0] ?? rawEvent.target;
    if (originTarget instanceof Node && editable.contains(originTarget)) {
      return;
    }
    if (isInteractiveExternalTarget(originTarget)) return;
    const domSel = getSelectionForEditable(editable);
    if (!domSel?.anchorNode || !editable.contains(domSel.anchorNode)) return;
    if (
      isForeignOrIsolatedTarget(editable, foreignSurfaces, domSel.anchorNode)
    ) {
      return;
    }
    dispatchShortcutEvent(event);
  };

  const onPaste = (rawEvent: Event) => {
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, rawEvent.target)) {
      return;
    }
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
        if (!res.applied && !res.cancelled && !res.vetoed && text) {
          if (destroyed || readOnly) return;
          const cur = editor.getSession();
          if (
            cur !== boundSession ||
            cur.epoch !== boundEpoch ||
            editor.read.docVersion() !== boundDocVersion
          ) {
            return;
          }
          const isRange =
            boundSelection !== null && !isCollapsedSelection(boundSelection);
          editor.tx(
            (tx) => {
              const pt = isRange
                ? deleteSelectedRange(tx, boundSelection, root)
                : (boundSelection?.anchor ?? fallbackPoint);
              tx.insertText(pt.path, pt.offset, text, root);
              commitCollapsedSelection(tx, {
                offset: pt.offset + text.length,
                path: pt.path,
              });
            },
            { merge: false, origin: 'clipboard:paste' }
          );
        }
      });
      return;
    }

    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    if (
      !isRange &&
      tryArmNativeInsertText(event, text, 'clipboard:paste', false)
    ) {
      return;
    }
    // native-override: commit plain text paste through transaction when native fast lane cannot run
    event.preventDefault();
    const basePt = getActiveTextPoint();
    if (!isRange && !basePt) return;
    editor.tx(
      (tx) => {
        const pt = isRange
          ? deleteSelectedRange(tx, activeSel, root)
          : (basePt as Point);
        tx.insertText(pt.path, pt.offset, text, root);
        const nextPt: Point = {
          offset: pt.offset + text.length,
          path: pt.path,
        };
        commitCollapsedSelection(tx, nextPt);
      },
      { merge: false, origin: 'clipboard:paste' }
    );
  };

  const onDragStart = (rawEvent: Event) => {
    if (readOnly) return;
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, rawEvent.target)) {
      return;
    }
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
    if (!onSemanticClick) return;
    if (isForeignOrIsolatedTarget(editable, foreignSurfaces, rawEvent.target)) {
      return;
    }
    const event = rawEvent as MouseEvent;
    let cur = event.target as HTMLElement | null;
    while (cur && cur !== editable) {
      for (const attr of [
        'data-comment-id',
        'data-suggestion-id',
        'data-semantic-link',
      ]) {
        const val = cur.getAttribute?.(attr);
        if (val !== null && val !== undefined) {
          onSemanticClick({
            attrName: attr,
            attrValue: val,
            element: cur,
            event,
          });
          return;
        }
      }
      cur = cur.parentElement;
    }
  };

  editable.addEventListener('blur', onBlur);
  editable.addEventListener('compositionstart', onCompositionStart);
  editable.addEventListener('compositionend', onCompositionEnd);
  editable.addEventListener('beforeinput', onBeforeInput);
  editable.addEventListener('input', onInput);
  editable.addEventListener('keydown', onKeyDown);
  editable.addEventListener('paste', onPaste);
  editable.addEventListener('dragstart', onDragStart);
  editable.addEventListener('click', onClick);
  doc.addEventListener('keydown', onDocumentReadOnlyKeyDown);
  doc.addEventListener('selectionchange', onSelectionChange);

  return {
    destroy: () => {
      destroyed = true;
      cancelImeFlush?.();
      cancelImeFlush = null;
      cancelAndroidKey?.();
      cancelAndroidKey = null;
      dragRuntimeHandle?.destroy();
      dragRuntimeHandle = null;
      editable.removeEventListener('blur', onBlur);
      editable.removeEventListener('compositionstart', onCompositionStart);
      editable.removeEventListener('compositionend', onCompositionEnd);
      editable.removeEventListener('beforeinput', onBeforeInput);
      editable.removeEventListener('input', onInput);
      editable.removeEventListener('keydown', onKeyDown);
      editable.removeEventListener('paste', onPaste);
      editable.removeEventListener('dragstart', onDragStart);
      editable.removeEventListener('click', onClick);
      doc.removeEventListener('keydown', onDocumentReadOnlyKeyDown);
      doc.removeEventListener('selectionchange', onSelectionChange);
    },
    getCachedSelectionAnchor: () => domSelectionState.anchorNode,
    invalidatePendingNativeInsert: () => {
      if (!committingNativeInsert) {
        pendingNativeInsert = null;
      }
    },
    markDeferredCompositionBlock: (blockIndex: number) => {
      if (compLease.active && compLease.blockIndex === blockIndex) {
        compLease.deferredResync = true;
      }
    },
    onSessionSwapped: () => {
      pendingNativeInsert = null;
      compLease.active = false;
      compLease.deferredResync = false;
      compBoundSession = null;
      compBoundEpoch = -1;
      cancelImeFlush?.();
      cancelImeFlush = null;
      cancelAndroidKey?.();
      cancelAndroidKey = null;
      slotView.clearPins?.('composition');
      dragRuntimeHandle?.resetDrag();
      domSelectionState.anchorNode = null;
      domSelectionState.focusNode = null;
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
  const sliceObj = Array.isArray(sliceOrNodes)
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
  const nodes: readonly Descendant[] = Array.isArray(sliceOrNodes)
    ? (sliceOrNodes as readonly Descendant[])
    : Array.isArray(sliceObj?.content)
      ? sliceObj.content
      : Array.isArray(sliceObj?.fragment)
        ? sliceObj.fragment
        : [];
  const mime = options?.mimeType ?? 'application/x-editor-fragment';
  try {
    dataTransfer.setData(mime, JSON.stringify(payload));
  } catch {
    // Ignore non-serializable custom payloads.
  }
  const html = nodes
    .map((node, i) => renderNodeToHtml(node, [i], editor.kit))
    .join('');
  dataTransfer.setData('text/html', html);
  dataTransfer.setData('text/plain', collectTransferPlainText(nodes));
}
