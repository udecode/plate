import {
  AuthoredPolicyPort,
  claimViewCaret,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  hasPeerViews,
  HistoryReplayPort,
  holdsViewCaret,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  resolveParkedViewCaret,
  type Selection,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { definePlugin, type PluginSpec } from '../core/plugins';
import { TABLE_CELL_NODE_TYPES } from '../core/transaction';
import { hasActiveDragSession } from './drag-registry';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import { usesAppleDOMHotkeys } from './hotkeys';
import {
  createCompositionLease,
  delayAndroidKey,
  handleBeforeInputIme,
  isComposingKeyEvent,
  scheduleFlushSoon,
} from './ime-runtime';
import {
  createInputClipboardController,
  type InputClipboardController,
} from './input-clipboard';
import {
  createInputKeydownAdvancedController,
  type InputKeydownAdvancedController,
  isKeyUpNavKey,
} from './input-keydown-advanced';
import {
  createInputPointerDragController,
  type InputPointerDragController,
  type InputPointerState,
} from './input-pointer-drag';
import { ensureDomRichModule, getDomRichModule } from './input-rich-registry';
import {
  ensureDomTableModule,
  getDomTableModule,
} from './input-table-registry';
import {
  collectOwnLeafTextNodes,
  computeTextDiff,
  isSelfHostWrapper,
  toDOMPoint,
} from './reconciler';
import type {
  ViewSelectionClaims,
  ViewSelectionImportDecision,
} from './selection-claims';
import {
  clearDOMSelection,
  type DOMSelectionPoints,
  forgetDOMSelectionRecordWithin,
  FORM_CONTROL_TAGS,
  getCaretViewportRect,
  getSelectionForEditable,
  getTreeForEditable,
  isOwnedBlockVoidContentNode,
  matchesCollapsedDOMSelection,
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
const ATTR_WIDGET_KEY = 'data-widget-key';
const ATTR_WIDGET_PORTAL = 'data-widget-portal';
const ATTR_WIDGET_CONTENT = 'data-widget-content';
const FORM_TAGS = FORM_CONTROL_TAGS;
const TABLE_ROW_TYPES = new Set(['table-row', 'tableRow', 'tr']);
const TABLE_CELL_TYPES = TABLE_CELL_NODE_TYPES;
const TABLE_MULTI_CELL_MARK_KEYS =
  /*#__PURE__*/
  new Set(
    'bold code highlight italic kbd strikethrough subscript superscript underline'.split(
      ' '
    )
  );
const MODIFIER_KEYS =
  /*#__PURE__*/
  new Set('Shift Control Alt Meta CapsLock AltGraph'.split(' '));
const NAV_KEYS =
  /*#__PURE__*/
  new Set(
    'ArrowLeft ArrowRight ArrowUp ArrowDown Home End PageUp PageDown'.split(' ')
  );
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
const isElOrWidgetDom = (el: Element): boolean =>
  isElDom(el) ||
  hasAttr(el, ATTR_WIDGET_KEY) ||
  getAttr(el, 'data-editor-widget') === 'element' ||
  getAttr(el, 'data-editor-hidden-slot') === 'true';
const isReparentedCellContent = (el: HTMLElement): boolean => {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
};
let lastInteractedEditable: HTMLElement | null = null;
const isReviewMarkKey = (key: string): boolean =>
  key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_');
const isAutoElementId = (key: string, val: unknown): boolean =>
  key === 'id' && typeof val === 'string' && /^el_\d+$/.test(val);
function stripReviewMarks(node: Descendant): Descendant {
  if (isTextNode(node)) {
    const out: Record<string, unknown> = { text: node.text };
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'text' && !isReviewMarkKey(k) && v !== undefined) {
        out[k] = v;
      }
    }
    return out as unknown as TextNode;
  }
  const out: Record<string, unknown> = {
    children: node.children.map(stripReviewMarks),
    type: node.type,
  };
  for (const [k, v] of Object.entries(node)) {
    if (
      k !== 'type' &&
      k !== 'children' &&
      !isReviewMarkKey(k) &&
      !isAutoElementId(k, v) &&
      v !== undefined
    ) {
      out[k] = v;
    }
  }
  return out as unknown as ElementNode;
}
const normalizeExpandedRangeDOMEndpoints = (
  anchorPt: Point,
  focusPt: Point,
  anchorDom: readonly [Node, number],
  focusDom: readonly [Node, number]
): readonly [readonly [Node, number], readonly [Node, number]] => {
  const cmp = comparePoints(anchorPt, focusPt);
  if (cmp === 0) return [anchorDom, focusDom];
  const backward = cmp > 0;
  const startDom = backward ? focusDom : anchorDom;
  const startNode = startDom[0];
  // Put an expanded range's zero-width start before \uFEFF so the DOM range includes \uFEFF and fires native cut.
  if (
    startNode.nodeType === 3 &&
    startDom[1] > 0 &&
    startNode.parentElement?.hasAttribute('data-editor-zero-width')
  ) {
    const adjusted: readonly [Node, number] = [startNode, 0];
    return backward ? [anchorDom, adjusted] : [adjusted, focusDom];
  }
  return [anchorDom, focusDom];
};

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
const LEGACY_PL_FRAGMENT_MIME = 'application/x-plite-fragment';

function readPointRoot(point: { readonly root?: string }): string | undefined {
  return point.root;
}

const nextSiblingPath = (p: Path): Path => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + 1,
];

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

function sameTextLeafMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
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
    const parent = cur.parentNode;
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      if (parent === editable) {
        directChild = el;
        if (
          typeof el.__edBlockIdx === 'number' &&
          (editable.children[el.__edBlockIdx] === el ||
            getAttr(el, 'data-virtual-slot') === 'true')
        ) {
          return el;
        }
      } else if (
        typeof el.__edBlockIdx === 'number' &&
        parent !== null &&
        parent.parentNode === editable &&
        parent.nodeType === 1 &&
        getAttr(parent as Element, 'data-virtual-slot') === 'true'
      ) {
        return el;
      }
    }
    cur = parent;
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

/** Resolves a browser DOM node and offset inside an editable into a model point. */
export function fromDOMPoint(
  editable: HTMLElement,
  getBlock: (index: number) => Descendant | null,
  node: Node | null,
  offset: number,
  hintIdx?: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  if (node === editable) {
    const kids = editable.childNodes;
    if (kids.length === 0) return null;
    for (let i = offset; i < kids.length; i += 1) {
      if (kids[i].nodeType === 1) {
        const resolved = fromDOMPoint(editable, getBlock, kids[i], 0, hintIdx);
        if (resolved) return resolved;
      }
    }
    for (let i = Math.min(offset, kids.length) - 1; i >= 0; i -= 1) {
      if (kids[i].nodeType === 1) {
        const lastBlockEl = findEnclosingBlockEl(editable, kids[i], hintIdx);
        if (lastBlockEl && typeof lastBlockEl.__edBlockIdx === 'number') {
          const lastBlock = getBlock(lastBlockEl.__edBlockIdx);
          if (lastBlock) {
            return findLastLeafPoint(lastBlock, [lastBlockEl.__edBlockIdx]);
          }
        }
      }
    }
    return null;
  }
  const rich = getDomRichModule();
  if (rich) {
    return rich.fromDOMPointRich(editable, getBlock, node, offset, hintIdx, {
      ATTR_NODE,
      ATTR_WIDGET_CONTENT,
      ATTR_WIDGET_KEY,
      ATTR_WIDGET_PORTAL,
      findEnclosingBlockEl,
      findFirstLeafPath,
      findLastLeafPoint,
      fromDOMPoint,
      getAttr,
      hasAttr,
      isElOrWidgetDom,
      isReparentedCellContent,
      isSelfHostWrapper,
    });
  }
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;
  if (blockEl.__edTextNode && node === blockEl.__edTextNode) {
    const maxOff =
      isElementNode(blockNode) && isTextNode(blockNode.children[0])
        ? blockNode.children[0].text.length
        : blockEl.__edTextNode.data.length;
    return {
      offset: Math.max(0, Math.min(offset, maxOff)),
      path: [blockIdx, 0],
    };
  }
  if (node.nodeType === 3 && isElementNode(blockNode)) {
    const ownTextNodes = collectOwnLeafTextNodes(blockEl).filter(
      (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
    );
    const idx = ownTextNodes.indexOf(node as globalThis.Text);
    if (idx !== -1) {
      let leafSeen = 0;
      for (let i = 0; i < blockNode.children.length; i += 1) {
        const ch = blockNode.children[i];
        if (isTextNode(ch) && ch.text.length > 0) {
          if (leafSeen === idx) {
            return {
              offset: Math.max(0, Math.min(offset, ch.text.length)),
              path: [blockIdx, i],
            };
          }
          leafSeen += 1;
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
        if (last?.nodeType === 3) {
          return fromDOMPoint(
            editable,
            getBlock,
            last,
            (last as globalThis.Text).data.length,
            blockIdx
          );
        }
        if (isElementNode(blockNode)) {
          return findLastLeafPoint(blockNode, [blockIdx]);
        }
      } else {
        const at = kids[offset];
        if (at.nodeType === 3) {
          return fromDOMPoint(editable, getBlock, at, 0, blockIdx);
        }
        const prev = kids[offset - 1];
        if (prev?.nodeType === 3) {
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
  }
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
): boolean =>
  type === 'link' ||
  type === 'a' ||
  type === 'inlineEquation' ||
  type === 'inline_equation' ||
  isInline?.(type) === true;

function sameInlineProps(a: ElementNode, b: ElementNode): boolean {
  if (a.type !== b.type) return false;
  let ac = 0;
  for (const k in a) {
    if (k !== 'children' && k !== 'id') {
      if (!Object.is(a[k], b[k])) return false;
      ac += 1;
    }
  }
  for (const k in b) {
    if (k !== 'children' && k !== 'id') ac -= 1;
  }
  return ac === 0;
}

function canJoinElements(
  left: ElementNode,
  right: ElementNode,
  isInline?: (t: string) => boolean,
  isVoid?: (t: string) => boolean
): boolean {
  if (
    left.type === 'table' ||
    right.type === 'table' ||
    TABLE_ROW_TYPES.has(left.type) ||
    TABLE_ROW_TYPES.has(right.type) ||
    TABLE_CELL_TYPES.has(left.type) ||
    TABLE_CELL_TYPES.has(right.type) ||
    isVoid?.(left.type) === true ||
    isVoid?.(right.type) === true
  ) {
    return false;
  }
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
  root: string | undefined,
  isCellPred?: (el: ElementNode) => boolean,
  isGridPred?: (el: ElementNode) => boolean,
  isInlinePred?: (t: string) => boolean,
  isVoidPred?: (t: string) => boolean,
  mode: 'delete' | 'replace' = 'delete',
  isIsolatingPred?: (el: ElementNode) => boolean,
  defaultParagraphType = 'paragraph',
  isSkippedHiddenPath?: (path: Path) => boolean,
  rootPrefixLen = 0,
  isSuggesting = false
): Point {
  const rich = getDomRichModule();
  if (rich) {
    return rich.deleteSelectedRangeRich(
      tx,
      sel,
      root,
      isCellPred,
      isGridPred,
      isInlinePred,
      isVoidPred,
      mode,
      isIsolatingPred,
      defaultParagraphType,
      isSkippedHiddenPath,
      rootPrefixLen,
      isSuggesting,
      {
        canJoinElements,
        comparePoints,
        findFirstLeafPath,
        findLastLeafPoint,
        isInlineTypeName,
        sameTextLeafMarks,
      }
    );
  }
  const [from, to] =
    comparePoints(sel.anchor, sel.focus) <= 0
      ? [sel.anchor, sel.focus]
      : [sel.focus, sel.anchor];
  const getCurNode = (path: Path) => getNodeAtDoc(tx.getValue(), path, root);
  if (pathEquals(from.path, to.path)) {
    const len = to.offset - from.offset;
    if (len > 0) tx.deleteText(from.path, from.offset, len, root);
    return from;
  }
  const tableMod = getDomTableModule();
  if (tableMod) {
    const tableResult = tableMod.deleteSelectedTableRange(
      tx,
      from,
      to,
      root,
      isCellPred ?? ((el: ElementNode) => TABLE_CELL_TYPES.has(el.type)),
      isGridPred ?? ((el: ElementNode) => el.type === 'table'),
      isInlinePred,
      isVoidPred,
      mode,
      isIsolatingPred,
      defaultParagraphType,
      isSkippedHiddenPath,
      rootPrefixLen,
      isSuggesting,
      deleteSelectedRange,
      findFirstLeafPath,
      findLastLeafPoint,
      comparePoints,
      isInlineTypeName
    );
    if (tableResult) return tableResult;
  }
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
  if (to.offset > 0) tx.deleteText(to.path, 0, to.offset, root);
  for (let d = to.path.length - 1; d > lcaDepth; d -= 1) {
    if (to.path[d] > 0) {
      tx.removeNodes(to.path.slice(0, d), 0, to.path[d], root);
    }
  }
  if (toBranchIdx > fromBranchIdx + 1) {
    tx.removeNodes(
      lcaPath,
      fromBranchIdx + 1,
      toBranchIdx - fromBranchIdx - 1,
      root
    );
  }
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
  const nextToBranchIdx = fromBranchIdx + 1;
  const leftBranch = getCurNode([...lcaPath, fromBranchIdx]);
  const rightBranch = getCurNode([...lcaPath, nextToBranchIdx]);
  if (
    leftBranch &&
    rightBranch &&
    isElementNode(leftBranch) &&
    isElementNode(rightBranch) &&
    canJoinElements(leftBranch, rightBranch, isInlinePred, isVoidPred)
  ) {
    const leftCount = leftBranch.children.length;
    tx.joinNodes([...lcaPath, nextToBranchIdx], root);
    const joined = getCurNode([...lcaPath, fromBranchIdx]);
    if (
      joined &&
      isElementNode(joined) &&
      leftCount > 0 &&
      leftCount < joined.children.length
    ) {
      const l = joined.children[leftCount - 1];
      const r = joined.children[leftCount];
      if (l && r && isTextNode(l) && isTextNode(r) && sameTextLeafMarks(l, r)) {
        if (r.text.length > 0) {
          tx.insertText(
            [...lcaPath, fromBranchIdx, leftCount - 1],
            l.text.length,
            r.text,
            root
          );
        }
        tx.removeNodes([...lcaPath, fromBranchIdx], leftCount, 1, root);
      }
    }
  } else if (
    leftBranch &&
    rightBranch &&
    isTextNode(leftBranch) &&
    isTextNode(rightBranch) &&
    sameTextLeafMarks(leftBranch, rightBranch)
  ) {
    if (rightBranch.text.length > 0) {
      tx.insertText(
        [...lcaPath, fromBranchIdx],
        leftBranch.text.length,
        rightBranch.text,
        root
      );
    }
    tx.removeNodes(lcaPath, nextToBranchIdx, 1, root);
  }
  return from;
}

/** Control handle returned when attaching the DOM input controller to an editable. */
export interface InputControllerHandle {
  readonly captureUnclaimedPress?: () => boolean;
  readonly clearNonTextFocusGuard?: () => void;
  readonly destroy: () => void;
  readonly ensureCodeBlockSelectionVisible?: () => void;
  readonly ensurePeerTracking?: () => void;
  readonly getCachedSelectionAnchor: () => Node | null;
  readonly hasPendingDOMSelectionImport?: () => boolean;
  readonly onDocClip?: (ev: Event) => void;
  readonly invalidatePendingNativeInsert: () => void;
  readonly isCommittingNativeInsert: () => boolean;
  readonly isComposing: () => boolean;
  readonly isPointerPressed?: () => boolean;
  readonly markDeferredCompositionBlock: (blockIndex: number) => void;
  readonly onOwnCaretPreserved?: () => void;
  readonly onSessionSwapped: () => void;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly updateNodeSelectionFocus?: (target: unknown) => void;
  readonly updatePasteResult?: (
    handler: MountEditorOptions['onPasteResult']
  ) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
  readonly updateSemanticClick: (
    handler: MountEditorOptions['onSemanticClick']
  ) => void;
}

function isInsideNestedEditorRoot(
  editable: HTMLElement,
  target: EventTarget | null
): HTMLElement | null {
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur && cur !== editable) {
    if (cur.nodeType === 1 && hasAttr(cur as Element, 'data-editor-root')) {
      return cur as HTMLElement;
    }
    cur = cur.parentNode;
  }
  return null;
}

function isForeignOrIsolatedTarget(
  editable: HTMLElement,
  foreignSurfaces: ForeignSurfaceRegistry,
  target: EventTarget | null
): boolean {
  if (!target) return false;
  if (
    target instanceof Node &&
    isOwnedBlockVoidContentNode(editable, target, foreignSurfaces)
  ) {
    return false;
  }
  if (foreignSurfaces.contains(target)) return true;
  if (isInsideNestedEditorRoot(editable, target)) return true;
  const targetEl =
    target instanceof Node
      ? target.nodeType === 1
        ? (target as HTMLElement)
        : target.parentElement
      : null;
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur && cur !== editable) {
    if (cur.nodeType === 1) {
      const el = cur as HTMLElement;
      if (FORM_TAGS.has(el.tagName)) return true;
      if (hasAttr(el, 'data-foreign-surface')) return true;
      if (
        getAttr(el, ATTR_WIDGET_CONTENT) === 'true' ||
        isReparentedCellContent(el)
      ) {
        return false;
      }
      if (hasAttr(el, 'data-editor-dom-coverage-boundary')) {
        return false;
      }
      if (getAttr(el, 'contenteditable') === 'false') {
        return true;
      }
      if (getAttr(el, ATTR_NODE) === 'element') {
        return false;
      }
      if (hasAttr(el, ATTR_WIDGET_PORTAL)) {
        if (
          targetEl &&
          el.contains(targetEl) &&
          getAttr(targetEl, 'contenteditable') !== 'false' &&
          targetEl.querySelector(`[${ATTR_WIDGET_CONTENT}="true"]`) !== null
        ) {
          return false;
        }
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
        FORM_TAGS.has(el.tagName) ||
        el.tagName === 'A' ||
        el.tagName === 'BUTTON' ||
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

/** Attaches DOM input, selection, clipboard, and keyboard handlers to an editable host. */
export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountEditorOptions & {
    readonly dragRuntime?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
  }
): InputControllerHandle {
  const rawRoot = options.root ?? editor.read.view?.root?.();
  const root = rawRoot === 'main' ? undefined : rawRoot;
  const doc = editable.ownerDocument;
  const pluginRuntime = getEditorPluginRuntime(editor);
  const getPluginRuntime = () =>
    pluginRuntime ?? getEditorPluginRuntime(editor);
  const hasCmdMw = (name: string): boolean =>
    getPluginRuntime()?.hasCommandMiddleware(name) ?? false;
  const runCmdMw = <T>(
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => T
  ): T => {
    const rt = getPluginRuntime();
    return rt
      ? rt.runWithCommandMiddleware(name, input, baseFn, editor)
      : baseFn(input);
  };
  let activeOuterCmdTxDepth = 0;
  const runCmdMwInTx = <T>(
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => T,
    meta: {
      readonly merge?: boolean;
      readonly origin: string;
      readonly tags?: readonly string[];
    }
  ): { readonly committed: unknown; readonly result: T | undefined } => {
    let result: T | undefined;
    const committed = editor.tx(() => {
      activeOuterCmdTxDepth += 1;
      try {
        result = runCmdMw(name, input, baseFn);
      } finally {
        activeOuterCmdTxDepth -= 1;
      }
    }, meta);
    return { committed, result };
  };
  let readOnly = Boolean(options.readOnly);
  let { onPasteResult, onSemanticClick } = options;
  const compLease = createCompositionLease();
  const ps: InputPointerState = {
    allowVirtualizedPointerUp: false,
    focusNonTextGuardUntil: 0,
    hasDragClientPos: false,
    lastDragClientX: 0,
    lastDragClientY: 0,
    lastExportedCollapsedModelPt: null,
    objectSelectPointerEvent: null,
    pendingKeyNavClamp: null,
    pointerAnchorMemberIdx: null,
    pointerDownDragAnchor: null,
    pointerDownInDoc: false,
    pointerDownInEditable: false,
    pointerDownSelectedObject: false,
    pointerDownShiftKey: false,
    pointerDownTableAnchor: null,
    pointerUpSelectionSync: false,
    pointerUpSelectionSyncTimer: null,
    sawMarqueeDuringPointer: false,
    suppressSelectionSync: false,
    touchPointerDownInEditable: false,
    touchPointerResetTimer: null,
    tripleClickedBlockPath: null,
  };
  const stopDragAutoScroll = () => {
    pointerDrag?.stopDragAutoScroll();
  };
  let committingNativeInsert = false;
  let nativeInsertExpectedPt: Point | null = null;
  let lastSyncedSession: unknown = null;
  let lastSyncedEpoch = -1;
  let lastSyncedSelectionRef: Selection | null = null;
  let destroyed = false;
  let cancelImeFlush: (() => void) | null = null;
  let cancelAndroidKey: (() => void) | null = null;
  let lastBeforeInputHandled = false;
  let compBoundSession: object | null = null;
  let compBoundEpoch = -1;
  let compSelection: TextSelection | null = null;
  let compExplicitStoredMarks: Readonly<Record<string, unknown>> | null = null;
  let compStartedWithStartTx = false;
  let settledCompEndData: string | null = null;
  let settledCompEndSeq = 0;
  let ignoredNonTextComposition = false;
  let recentlyIgnoredNonTextComposition = false;
  let ignoredNonTextCompSeq = 0;
  let pendingFirstPreeditCaretFix = false;
  let cancelPreeditCaretInput: (() => void) | null = null;
  let pendingNativePaste: (() => void) | null = null;
  let pendingNativePasteTimer: ReturnType<typeof setTimeout> | null = null;
  const clearPendingNativePaste = () => {
    pendingNativePaste = null;
    if (pendingNativePasteTimer !== null) {
      clearTimeout(pendingNativePasteTimer);
      pendingNativePasteTimer = null;
    }
  };
  const handledClipboardEvents = new WeakSet<Event>();
  let pendingKeyboardCaretScroll = false;
  let pendingKeyboardCaretScrollSeq = 0;
  const armPendingKeyboardCaretScroll = () => {
    pendingKeyboardCaretScroll = true;
    pendingKeyboardCaretScrollSeq += 1;
    const seq = pendingKeyboardCaretScrollSeq;
    queueMicrotask(() => {
      if (pendingKeyboardCaretScrollSeq === seq) {
        pendingKeyboardCaretScroll = false;
      }
    });
  };
  const clearPendingKeyboardCaretScroll = () => {
    pendingKeyboardCaretScroll = false;
    pendingKeyboardCaretScrollSeq += 1;
  };
  let caretRevealRafId: number | null = null;
  let caretRevealTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRevealedCaretKey = '';
  const cancelCaretReveal = () => {
    if (caretRevealRafId !== null) {
      doc.defaultView?.cancelAnimationFrame?.(caretRevealRafId);
      caretRevealRafId = null;
    }
    if (caretRevealTimer !== null) {
      clearTimeout(caretRevealTimer);
      caretRevealTimer = null;
    }
  };
  const getCaretKey = () => {
    const sel = editor.read.selection();
    return sel?.kind === 'text'
      ? `${sel.focus.path.join('.')}:${sel.focus.offset}:${editor.getSession().epoch}`
      : '';
  };
  const scheduleCaretReveal = () => {
    if (destroyed) return;
    const caretKey = getCaretKey();
    if (caretKey && caretKey === lastRevealedCaretKey) return;
    if (caretRevealRafId !== null || caretRevealTimer !== null) return;
    const win = doc.defaultView;
    if (typeof win?.requestAnimationFrame !== 'function') {
      lastRevealedCaretKey = caretKey;
      return;
    }
    // Defer layout measurement past paint so normal keystrokes avoid forced synchronous layout.
    caretRevealRafId = win.requestAnimationFrame(() => {
      caretRevealRafId = null;
      if (destroyed) return;
      caretRevealTimer = setTimeout(() => {
        caretRevealTimer = null;
        if (destroyed) return;
        const curKey = getCaretKey();
        if (curKey && curKey === lastRevealedCaretKey) return;
        lastRevealedCaretKey = curKey;
        const r = getCaretViewportRect(editable);
        let sc = options.scrollContainer;
        if (!sc) {
          let cur: HTMLElement | null = editable;
          while (cur && cur !== doc.documentElement) {
            if (cur.scrollHeight > cur.clientHeight + 1) {
              const oy = win.getComputedStyle(cur).overflowY;
              if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
                sc = cur;
                break;
              }
            }
            cur = cur.parentElement;
          }
        }
        const sb = sc?.getBoundingClientRect();
        if (
          r &&
          r.top >= (sb?.top ?? 0) + 24 &&
          r.bottom <= (sb?.bottom ?? win.innerHeight) - 24
        ) {
          return;
        }
        void import('./mount-scroll').then((mod) => {
          if (!destroyed) {
            mod.ensureSelectionVisible(editable, options.scrollContainer, 24);
          }
        });
      }, 0);
    });
  };
  let programmaticExportGuard = false;
  let programmaticExportTimer: ReturnType<typeof setTimeout> | null = null;
  const clearProgrammaticExportGuard = () => {
    programmaticExportGuard = false;
    if (programmaticExportTimer !== null) {
      clearTimeout(programmaticExportTimer);
      programmaticExportTimer = null;
    }
  };
  const armProgrammaticExportGuard = () => {
    clearProgrammaticExportGuard();
    programmaticExportGuard = true;
    programmaticExportTimer = setTimeout(clearProgrammaticExportGuard, 0);
  };
  const hasEqualTextMarks = sameTextLeafMarks;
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
        deleteLen: number,
      ]
    | null = null;
  let pendingNonCancelableInsert: {
    readonly boundEpoch: number;
    readonly boundSession: object;
    readonly data: string;
    readonly targetRange: TextSelection | null;
  } | null = null;
  const isAndroid =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  let androidCtrlSeqActive = false;
  let androidCtrlSawUnidentified = false;
  let pendingAndroidCtrlDelete: {
    readonly inputType: 'deleteContentBackward' | 'deleteWordBackward';
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  const clearAndroidCtrlState = () => {
    androidCtrlSeqActive = false;
    androidCtrlSawUnidentified = false;
    if (pendingAndroidCtrlDelete) {
      clearTimeout(pendingAndroidCtrlDelete.timer);
      pendingAndroidCtrlDelete = null;
    }
  };

  const isForeign = (target: EventTarget | null) =>
    isForeignOrIsolatedTarget(editable, foreignSurfaces, target);
  const isHardForeignTarget = (target: EventTarget | null): boolean => {
    if (!target) return false;
    if (
      target instanceof Node &&
      isOwnedBlockVoidContentNode(editable, target, foreignSurfaces)
    ) {
      return false;
    }
    if (foreignSurfaces.contains(target)) return true;
    if (isInsideNestedEditorRoot(editable, target)) return true;
    let cur: Node | null = target instanceof Node ? target : null;
    while (cur && cur !== editable) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        if (FORM_TAGS.has(el.tagName) || hasAttr(el, 'data-foreign-surface')) {
          return true;
        }
      }
      cur = cur.parentNode;
    }
    return false;
  };
  const isLiveSelectionInWidgetContent = (): boolean => {
    const domSel = getDomSel();
    const anchor = domSel?.anchorNode ?? null;
    if (!anchor || !inEditable(anchor)) return false;
    if (isHardForeignTarget(anchor)) return false;
    let cur: Node | null = anchor;
    while (cur && cur !== editable) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        if (
          getAttr(el, ATTR_WIDGET_CONTENT) === 'true' ||
          isReparentedCellContent(el)
        ) {
          return true;
        }
      }
      cur = cur.parentNode;
    }
    return false;
  };
  const getEditableActiveElement = (): Element | null => {
    const rn = editable.getRootNode();
    return rn.nodeType === 11
      ? (rn as ShadowRoot).activeElement
      : doc.activeElement;
  };
  const isForeignEditTarget = (target: EventTarget | null): boolean => {
    if (!isForeign(target)) return false;
    if (isHardForeignTarget(target)) return true;
    const activeEl = getEditableActiveElement();
    if (
      activeEl &&
      activeEl !== editable &&
      (FORM_TAGS.has(activeEl.tagName) || isHardForeignTarget(activeEl))
    ) {
      return true;
    }
    const rawSel = editor.read.selection();
    if (
      target instanceof Node &&
      inEditable(target) &&
      (isLiveSelectionInWidgetContent() || rawSel?.kind === 'grid')
    ) {
      return false;
    }
    return true;
  };
  const getDomSel = () => getSelectionForEditable(editable);
  const inEditable = (n: Node) => editable.contains(n);
  const getBlock = (index: number): Descendant | null =>
    editor.read.blockAt(index, root);
  const readNode = (p: Path) => editor.read.node(p, root);
  const getExplicitStoredMarks = (): Readonly<
    Record<string, unknown>
  > | null => {
    const internals = EDITOR_INTERNALS.get(editor);
    const rootInternals = internals?.parentEditor
      ? EDITOR_INTERNALS.get(internals.parentEditor)
      : internals;
    if (rootInternals?.getStoredMarks) {
      return rootInternals.getStoredMarks();
    }
    return (
      internals?.getRawSession().storedMarks ??
      (
        editor.getSession() as unknown as {
          readonly storedMarks?: Readonly<Record<string, unknown>> | null;
        }
      ).storedMarks ??
      null
    );
  };
  const runTx = (
    fn: (tx: Transaction) => void,
    origin: string,
    merge = false
  ) => editor.tx(fn, { merge, origin, tags: ['semantic-command'] });
  const isSchemaInline = (t: string) => editor.kit.schema.isInline(t);
  const isVoidType = (t: string) => editor.kit.schema.isVoid(t) || t === 'hr';
  const getRawSchemaElement = (
    elType: string
  ): Record<string, unknown> | null => {
    for (const entry of editor.kit.pluginsOrdered) {
      const rawSchema = entry.handle.spec.schema as
        | { readonly elements?: Record<string, Record<string, unknown>> }
        | undefined;
      if (rawSchema?.elements && Object.hasOwn(rawSchema.elements, elType)) {
        return rawSchema.elements[elType] ?? null;
      }
    }
    return null;
  };
  const getGridRole = (elType: string): 'cell' | 'grid' | 'row' | null => {
    const rawEl = getRawSchemaElement(elType);
    const structure = rawEl?.structure as
      | { readonly kind?: unknown; readonly role?: unknown }
      | undefined;
    if (
      structure?.kind === 'grid' &&
      (structure.role === 'cell' ||
        structure.role === 'row' ||
        structure.role === 'grid')
    ) {
      return structure.role;
    }
    if (TABLE_CELL_TYPES.has(elType)) return 'cell';
    if (TABLE_ROW_TYPES.has(elType)) return 'row';
    if (elType === 'table') return 'grid';
    return null;
  };
  const isTableCellNode = (node: Descendant | null): boolean =>
    Boolean(node && isElementNode(node) && getGridRole(node.type) === 'cell');
  const isTableRowNode = (node: Descendant | null): boolean =>
    Boolean(node && isElementNode(node) && getGridRole(node.type) === 'row');
  const isTableGridNode = (node: Descendant | null): boolean =>
    Boolean(node && isElementNode(node) && getGridRole(node.type) === 'grid');
  const isTextOnlyCellNode = (node: ElementNode): boolean => {
    if (!isTableCellNode(node)) return false;
    const rawEl = getRawSchemaElement(node.type);
    const content = rawEl?.content as
      | { readonly kind?: unknown }
      | string
      | undefined;
    if (content && typeof content === 'object' && content.kind === 'text') {
      return true;
    }
    if (content === 'text' || content === 'inline*' || content === 'text*') {
      return true;
    }
    return node.children.every(
      (c) =>
        isTextNode(c) ||
        (isElementNode(c) && isInlineTypeName(c.type, isSchemaInline))
    );
  };
  const findEnclosingTableCellPath = (path: Path): Path | null => {
    for (let len = path.length - 1; len >= 1; len -= 1) {
      const prefix = path.slice(0, len);
      const node = readNode(prefix);
      if (isTableCellNode(node)) return prefix;
    }
    return null;
  };
  const findEnclosingTablePath = (path: Path): Path | null => {
    for (let len = path.length - 1; len >= 1; len -= 1) {
      const prefix = path.slice(0, len);
      const node = readNode(prefix);
      if (isTableGridNode(node)) return prefix;
    }
    return null;
  };
  const isCrossCellSelection = (sel: TextSelection | null): boolean => {
    if (!sel || isCollapsedSelection(sel)) return false;
    const aCell = findEnclosingTableCellPath(sel.anchor.path);
    const fCell = findEnclosingTableCellPath(sel.focus.path);
    if (!aCell && !fCell) return false;
    return !(aCell && fCell && pathEquals(aCell, fCell));
  };
  const getDefaultParagraphType = (): string => {
    const { schema } = editor.kit;
    return schema.identity().kind === 'named' &&
      schema.element('paragraph') === undefined &&
      schema.element('p') !== undefined
      ? 'p'
      : 'paragraph';
  };
  const isSuggestingModeActive = (): boolean =>
    getDomRichModule()?.isSuggestingModeActive(editor) ?? false;
  const deleteSelectionInTx = (
    tx: Transaction,
    sel: TextSelection,
    mode: 'delete' | 'replace' = 'delete'
  ): Point =>
    deleteSelectedRange(
      tx,
      sel,
      root,
      isTableCellNode,
      isTableGridNode,
      isSchemaInline,
      isVoidType,
      mode,
      isIsolatingBlock,
      getDefaultParagraphType(),
      isPathInsideHiddenSkipBoundary,
      editor.kit.schema.rootConstraint?.prefix.length ?? 0,
      isSuggestingModeActive()
    );
  const isReadOnlyElement = (node: Descendant | null | undefined): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      editor.kit.schema.getElementBehavior(node).readOnly
    );
  const isReadOnlyElementPath = (path: Path): boolean => {
    for (let len = 1; len <= path.length; len += 1) {
      if (isReadOnlyElement(readNode(path.slice(0, len)))) return true;
    }
    return false;
  };
  const isPointOrSelectionReadOnly = (
    sel: TextSelection | null,
    pt?: Point | null
  ): boolean => {
    if (
      sel &&
      (isReadOnlyElementPath(sel.anchor.path) ||
        isReadOnlyElementPath(sel.focus.path))
    ) {
      return true;
    }
    if (pt && isReadOnlyElementPath(pt.path)) {
      return true;
    }
    return false;
  };
  const getStrippedMarksAtLeafEnd = (
    leaf: TextNode
  ): {
    readonly hadNonInclusive: boolean;
    readonly keptMarks: Record<string, unknown>;
  } =>
    getDomRichModule()?.getStrippedMarksAtLeafEnd(editor, leaf) ?? {
      hadNonInclusive: false,
      keptMarks: {},
    };
  const isNonInclusiveMark = (markKey: string): boolean =>
    getStrippedMarksAtLeafEnd({
      [markKey]: true,
      text: '',
    }).hadNonInclusive;
  let nodeSelectionFocus: unknown = (
    options as MountEditorOptions & { readonly nodeSelectionFocus?: unknown }
  ).nodeSelectionFocus;
  const resolveNodeSelectionFocusTarget = (
    target: unknown
  ): HTMLElement | null => {
    if (!target) return null;
    if (target instanceof HTMLElement) return target;
    if (typeof target === 'function') {
      try {
        const res = (target as () => unknown)();
        return res instanceof HTMLElement ? res : null;
      } catch {
        return null;
      }
    }
    if (typeof target === 'object' && 'current' in target) {
      const cur = (target as { readonly current?: unknown }).current;
      return cur instanceof HTMLElement ? cur : null;
    }
    if (typeof target === 'string') {
      const ownerScope =
        editable.closest<HTMLElement>('[data-editor-content-root-key]')
          ?.parentElement ?? editable.parentElement;
      return (
        ownerScope?.querySelector<HTMLElement>(target) ??
        doc.querySelector<HTMLElement>(target)
      );
    }
    return null;
  };
  const isVoidBlock = (el: ElementNode) =>
    editor.kit.schema.isVoid(el.type) || el.type === 'hr';
  const hasChildRoots = (el: ElementNode): boolean => {
    const cr = (el as { readonly childRoots?: unknown }).childRoots;
    return Boolean(
      cr &&
      typeof cr === 'object' &&
      !Array.isArray(cr) &&
      Object.keys(cr as Record<string, unknown>).length > 0
    );
  };
  const isObjectBlock = (node: Descendant | null | undefined): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      !isSchemaInline(node.type) &&
      editor.kit.schema.isObject(node) &&
      (!hasChildRoots(node) ||
        (isVoidBlock(node) &&
          (editor.kit.pluginsByKey.has('blockSelection') ||
            editor.kit.pluginsByKey.has('dnd')))) &&
      (isVoidBlock(node) ||
        !node.children.some((c) => isElementNode(c) && !isSchemaInline(c.type)))
    );
  const commitObjectNodeSelection = (tx: Transaction, blockPath: Path) => {
    tx.setSelection({
      anchorPath: blockPath,
      focusPath: blockPath,
      kind: 'node',
      mode: 'object',
      paths: [blockPath],
      ...(root !== undefined ? { root } : {}),
    });
  };
  const isPathInsideHiddenSkipBoundary = (path: Path): boolean =>
    getDomRichModule()?.isPathInsideHiddenSkipBoundary(slotView, path) ?? false;
  const isIsolatingBlock = (el: Descendant | null | undefined): boolean => {
    if (!el || !isElementNode(el)) return false;
    const { schema } = editor.kit;
    const behavior = schema.getElementBehavior(el.type) as {
      readonly isolating?: boolean;
    };
    if (behavior.isolating === true) return true;
    const nodeSchema = schema.nodes.get(el.type) as
      | { readonly isolating?: boolean }
      | undefined;
    if (nodeSchema?.isolating === true) return true;
    const elementSpec = schema.element(el.type) as
      | {
          readonly behavior?: { readonly isolating?: boolean };
          readonly isolating?: boolean;
        }
      | undefined;
    return (
      elementSpec?.isolating === true ||
      elementSpec?.behavior?.isolating === true
    );
  };
  const hasHiddenCoverageBoundary = (blockPath: Path): boolean => {
    if (blockPath.length === 0) return false;
    const blockEl = slotView.getBlockElement(blockPath[0]);
    if (!blockEl) return false;
    return Boolean(
      blockEl.hasAttribute('data-editor-dom-coverage-boundary') ||
      blockEl.querySelector('[data-editor-dom-coverage-boundary]')
    );
  };
  const insertParagraphAfterVoid = (
    voidPath: Path,
    origin: string
  ): boolean => {
    if (voidPath.length === 0) return false;
    const parentPath = voidPath.slice(0, -1);
    const insertIdx = (voidPath.at(-1) ?? 0) + 1;
    const nextBlockPath = [...parentPath, insertIdx];
    const committed = runTx((tx) => {
      tx.insertNodes(
        parentPath,
        insertIdx,
        [{ children: [{ text: '' }], type: 'paragraph' }],
        root
      );
      commitCollapsedSelection(tx, { offset: 0, path: [...nextBlockPath, 0] });
    }, origin);
    if (committed) {
      syncSelectionToDOM();
    }
    return Boolean(committed);
  };
  const findEnclosingVoidPath = (path: Path): Path | null => {
    for (let len = 1; len <= path.length; len += 1) {
      const prefix = path.slice(0, len);
      const node = readNode(prefix);
      if (node && isElementNode(node) && isVoidBlock(node)) {
        return prefix;
      }
    }
    return null;
  };
  let keydownAdv: InputKeydownAdvancedController | null = null;
  let clipboardCtrl: InputClipboardController | null = null;
  let pointerDrag: InputPointerDragController | null = null;

  const deleteVoidPaths = (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ): boolean => keydownAdv?.deleteVoidPaths(paths, forward, origin) ?? false;
  const insertTextWithStoredMarks = (
    tx: Transaction,
    pt: Point,
    inserted: string,
    storedMarks: Readonly<Record<string, unknown>>
  ): Point => {
    const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
    const parentPath = pt.path.slice(0, -1);
    const leafIdx = pt.path.at(-1) ?? 0;
    const nextLeaf: Record<string, unknown> = { text: inserted };
    for (const [k, v] of Object.entries(storedMarks)) {
      if (k !== 'text' && v !== undefined && v !== false) {
        nextLeaf[k] = v;
      }
    }
    if (leaf && isTextNode(leaf)) {
      if (leaf.text.length === 0) {
        const markPatch: Record<string, unknown> = {};
        for (const k of Object.keys(leaf)) {
          if (k !== 'text' && leaf[k] !== undefined && leaf[k] !== false) {
            markPatch[k] = undefined;
          }
        }
        for (const [k, v] of Object.entries(storedMarks)) {
          if (k !== 'text' && v !== undefined && v !== false) {
            markPatch[k] = v;
          }
        }
        tx.setLeafMarks(pt.path, markPatch, root);
        tx.insertText(pt.path, 0, inserted, root);
        tx.setStoredMarks(null);
        const caretAfter: Point = { offset: inserted.length, path: pt.path };
        commitCollapsedSelection(tx, caretAfter);
        return caretAfter;
      }
      if (sameTextMarks(leaf, nextLeaf as unknown as TextNode)) {
        const keepNonInclusive =
          pt.offset === leaf.text.length &&
          Object.keys(storedMarks).some(
            (k) =>
              k !== 'text' &&
              storedMarks[k] !== undefined &&
              storedMarks[k] !== false &&
              isNonInclusiveMark(k)
          );
        tx.insertText(pt.path, pt.offset, inserted, root);
        tx.setStoredMarks(null);
        const caretAfter: Point = {
          offset: pt.offset + inserted.length,
          path: pt.path,
        };
        commitCollapsedSelection(tx, caretAfter);
        if (keepNonInclusive) {
          tx.setStoredMarks(storedMarks);
        }
        return caretAfter;
      }
    }
    let insertIdx = leafIdx;
    if (leaf && isTextNode(leaf)) {
      if (pt.offset === 0) {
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
    const caretAfter: Point = {
      offset: inserted.length,
      path: [...parentPath, insertIdx],
    };
    commitCollapsedSelection(tx, caretAfter);
    return caretAfter;
  };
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
    if (an === null) {
      lastSyncedSelectionRef = null;
    }
  };
  const matchesCachedDomSel = (s: globalThis.Selection | null): boolean =>
    Boolean(
      s &&
      selAnchorNode !== null &&
      s.anchorNode === selAnchorNode &&
      s.anchorOffset === selAnchorOffset &&
      s.focusNode === selFocusNode &&
      s.focusOffset === selFocusOffset
    );
  const cancelTimers = () => {
    cancelImeFlush?.();
    cancelImeFlush = null;
    cancelAndroidKey?.();
    cancelAndroidKey = null;
    clearAndroidCtrlState();
  };
  const resetComposition = () => {
    compLease.active = false;
    compLease.deferredResync = false;
    compBoundSession = null;
    compBoundEpoch = -1;
    compSelection = null;
    compExplicitStoredMarks = null;
    compStartedWithStartTx = false;
    pendingFirstPreeditCaretFix = false;
    cancelPreeditCaretInput?.();
    cancelPreeditCaretInput = null;
    slotView.clearPins?.('composition');
  };

  const captureCompositionState = () => {
    const sel = getActiveSelection();
    compSelection = sel
      ? {
          anchor: { offset: sel.anchor.offset, path: [...sel.anchor.path] },
          focus: { offset: sel.focus.offset, path: [...sel.focus.path] },
          kind: 'text',
          ...(sel.root !== undefined ? { root: sel.root } : {}),
        }
      : null;
    const activeMarks = editor.read.marks();
    let explicitMarks: Readonly<Record<string, unknown>> | null = null;
    if (activeMarks !== null && sel && isCollapsedSelection(sel)) {
      const startLeaf = readNode(sel.anchor.path);
      if (startLeaf && isTextNode(startLeaf)) {
        const leafMarks: Record<string, unknown> = {};
        let leafMarkCount = 0;
        for (const [k, v] of Object.entries(startLeaf)) {
          if (k !== 'text' && v !== undefined && v !== false) {
            leafMarks[k] = v;
            leafMarkCount += 1;
          }
        }
        const activeKeys = Object.keys(activeMarks);
        const same =
          activeKeys.length === leafMarkCount &&
          activeKeys.every((k) => leafMarks[k] === activeMarks[k]);
        if (!same) explicitMarks = activeMarks;
      }
    }
    compExplicitStoredMarks = explicitMarks;
  };

  const getActiveSelection = (): TextSelection | null => {
    const sel = editor.read.selection();
    if (!sel || sel.kind !== 'text') return null;
    const selRoot = sel.root === 'main' ? undefined : sel.root;
    const rawAnchorRoot = readPointRoot(sel.anchor);
    const anchorRoot =
      selRoot ?? (rawAnchorRoot === 'main' ? undefined : rawAnchorRoot);
    return anchorRoot === root ? sel : null;
  };

  const hasUnmountedVirtualizedSelection = (): boolean => {
    if (!slotView.isVirtualized) return false;
    const activeSelNow = getActiveSelection();
    return (
      activeSelNow !== null &&
      (!slotView.getBlockElement(activeSelNow.anchor.path[0] ?? 0) ||
        !slotView.getBlockElement(activeSelNow.focus.path[0] ?? 0))
    );
  };

  const isFocusedInThisRoot = (): boolean => {
    const activeEl = getEditableActiveElement();
    return (
      activeEl === editable ||
      Boolean(
        activeEl &&
        editable.contains(activeEl) &&
        !isInsideNestedEditorRoot(editable, activeEl) &&
        !isForeign(activeEl) &&
        !FORM_TAGS.has(activeEl.tagName)
      )
    );
  };

  const scrollCaretIntoVisualViewport = (marginPx = 16): void => {
    if (destroyed || !isFocusedInThisRoot()) return;
    void import('./mount-scroll').then((mod) => {
      if (!destroyed && isFocusedInThisRoot()) {
        mod.scrollCaretIntoVisualViewportHelper(
          editable,
          options.scrollContainer,
          marginPx
        );
      }
    });
  };

  const maybeScrollForSoftKeyboard = (): void => {
    const win = doc.defaultView;
    const vv = win?.visualViewport;
    if (vv && win && vv.height > 0 && vv.height < win.innerHeight - 40) {
      scrollCaretIntoVisualViewport(16);
    }
  };

  const isSetRoot = (): boolean => {
    if (root === undefined) return false;
    if (getAttr(editable, 'data-editor-root-structure') === 'set') return true;
    return getDomRichModule()?.isSetRootOwner(editor, root) ?? false;
  };

  const getMemberEdgePoint = (
    memberIdx: number,
    fromEnd: boolean
  ): Point | null => {
    const member = getBlock(memberIdx);
    if (!member) return null;
    if (isTextNode(member)) {
      return { offset: fromEnd ? member.text.length : 0, path: [memberIdx] };
    }
    return fromEnd
      ? findLastLeafPoint(member, [memberIdx])
      : {
          offset: 0,
          path: findFirstLeafPath(member.children, [memberIdx]),
        };
  };

  const withRoot = (pt: Point): Point =>
    root !== undefined && pt.root !== root ? { ...pt, root } : pt;

  const resolveDOMSelectionPoint = (
    node: Node | null,
    offset: number,
    hintIdx: number | undefined,
    isCollapsedDom: boolean
  ): Point | null => {
    const pt = fromDOMPoint(editable, getBlock, node, offset, hintIdx);
    if (!pt) return null;
    if (node === editable && isCollapsedDom && pt.offset === 0) {
      const active = getActiveSelection();
      if (
        active &&
        isCollapsedSelection(active) &&
        active.anchor.path[0] === pt.path[0] &&
        (active.anchor.offset > 0 || !pathEquals(active.anchor.path, pt.path))
      ) {
        const activeLeaf = readNode(active.anchor.path);
        if (
          activeLeaf &&
          isTextNode(activeLeaf) &&
          activeLeaf.text.length > 0
        ) {
          return withRoot(active.anchor);
        }
      }
    }
    return withRoot(pt);
  };

  const applyClampedSelection = (
    anchor: Point,
    focus: Point,
    origin = 'dom:selection'
  ) => {
    const rootedAnchor = withRoot(anchor);
    const rootedFocus = withRoot(focus);
    const prev = getActiveSelection();
    const changed =
      !prev ||
      prev.anchor.offset !== rootedAnchor.offset ||
      prev.focus.offset !== rootedFocus.offset ||
      !pathEquals(prev.anchor.path, rootedAnchor.path) ||
      !pathEquals(prev.focus.path, rootedFocus.path) ||
      prev.anchor.root !== rootedAnchor.root ||
      prev.focus.root !== rootedFocus.root;
    if (changed) {
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: rootedAnchor,
            focus: rootedFocus,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
        },
        { origin, save: false }
      );
    }
    const rawAnchorDom = toDOMPoint(slotView, anchor, null, getBlock);
    const rawFocusDom = toDOMPoint(slotView, focus, null, getBlock);
    if (rawAnchorDom && rawFocusDom) {
      const [anchorDom, focusDom] = normalizeExpandedRangeDOMEndpoints(
        anchor,
        focus,
        rawAnchorDom,
        rawFocusDom
      );
      ps.suppressSelectionSync = true;
      try {
        const wrote = writeEditableDOMSelection(
          editable,
          anchorDom[0],
          anchorDom[1],
          focusDom[0],
          focusDom[1],
          {
            backward: comparePoints(anchor, focus) > 0,
            foreignSurfaces,
          }
        );
        if (wrote) {
          setCachedDomSel(anchorDom[0], anchorDom[1], focusDom[0], focusDom[1]);
        }
      } finally {
        ps.suppressSelectionSync = false;
      }
    }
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
    const rooted = withRoot(pt);
    tx.setSelection({
      anchor: rooted,
      focus: rooted,
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  };

  const findInlineLinkEndExit = (
    docVal: ReturnType<Transaction['getValue']>,
    pt: Point
  ) =>
    getDomRichModule()?.findInlineLinkEndExit(
      editor,
      docVal,
      pt,
      root,
      isInlineTypeName,
      isSchemaInline,
      findLastLeafPoint
    ) ?? null;

  const insertTextExitingInlineLink = (
    tx: Transaction,
    pt: Point,
    text: string
  ): Point | null =>
    getDomRichModule()?.insertTextExitingInlineLink(tx, pt, text, {
      commitCollapsedSelection,
      editor,
      findLastLeafPoint,
      isInlineTypeName,
      isSchemaInline,
      root,
    }) ?? null;

  const removeInlineAndMergeSiblings = (
    tx: Transaction,
    enclosingPath: Path,
    inlineIdx: number,
    fallbackPt: Point,
    fallbackFirstLeaf = false
  ): Point => {
    tx.removeNodes(enclosingPath, inlineIdx, 1, root);
    const afterBlock = getNodeAtDoc(tx.getValue(), enclosingPath, root);
    if (afterBlock && isElementNode(afterBlock)) {
      const prevIdx = inlineIdx - 1;
      const prevSib = prevIdx >= 0 ? afterBlock.children[prevIdx] : undefined;
      const nextSib = afterBlock.children[inlineIdx];
      if (
        prevSib &&
        nextSib &&
        isTextNode(prevSib) &&
        isTextNode(nextSib) &&
        sameTextMarks(prevSib, nextSib)
      ) {
        const mergeOff = prevSib.text.length;
        if (nextSib.text.length > 0) {
          tx.insertText(
            [...enclosingPath, prevIdx],
            mergeOff,
            nextSib.text,
            root
          );
        }
        tx.removeNodes(enclosingPath, inlineIdx, 1, root);
        return { offset: mergeOff, path: [...enclosingPath, prevIdx] };
      }
      if (prevSib && isTextNode(prevSib)) {
        return {
          offset: prevSib.text.length,
          path: [...enclosingPath, prevIdx],
        };
      }
      if (nextSib && isTextNode(nextSib)) {
        return { offset: 0, path: [...enclosingPath, inlineIdx] };
      }
      if (fallbackFirstLeaf) {
        return {
          offset: 0,
          path: findFirstLeafPath(afterBlock.children, enclosingPath),
        };
      }
    }
    return fallbackPt;
  };

  const resolveInsertTextArg = (resolved: unknown, fallback: string): string =>
    typeof resolved === 'string'
      ? resolved
      : resolved &&
          typeof resolved === 'object' &&
          typeof (resolved as { readonly text?: unknown }).text === 'string'
        ? (resolved as { readonly text: string }).text
        : fallback;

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
          ? deleteSelectionInTx(tx, sel, 'replace')
          : (fallbackPt as Point);
        if (!hasRange) {
          const linkExitCaret = insertTextExitingInlineLink(tx, pt, text);
          if (linkExitCaret) {
            caretAfter = linkExitCaret;
            return;
          }
        }
        if (!hasRange && getExplicitStoredMarks() === null) {
          const splitCaret =
            getDomRichModule()?.insertNonInclusiveLeafEndSplit(
              tx,
              editor,
              pt,
              text,
              root,
              commitCollapsedSelection
            ) ?? null;
          if (splitCaret) {
            caretAfter = splitCaret;
            return;
          }
        }
        let retainedNonInclusiveMarks: Record<string, unknown> | null = null;
        if (hasRange) {
          const leafBeforeInsert = getNodeAtDoc(tx.getValue(), pt.path, root);
          if (
            leafBeforeInsert &&
            isTextNode(leafBeforeInsert) &&
            pt.offset === leafBeforeInsert.text.length &&
            getStrippedMarksAtLeafEnd(leafBeforeInsert).hadNonInclusive
          ) {
            const marks: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(leafBeforeInsert)) {
              if (k !== 'text' && v !== undefined && v !== false) {
                marks[k] = v;
              }
            }
            if (Object.keys(marks).length > 0) {
              retainedNonInclusiveMarks = marks;
            }
          }
        }
        tx.insertText(pt.path, pt.offset, text, root);
        caretAfter = { offset: pt.offset + text.length, path: pt.path };
        commitCollapsedSelection(tx, caretAfter);
        if (retainedNonInclusiveMarks !== null) {
          tx.setStoredMarks(retainedNonInclusiveMarks);
        }
      },
      origin,
      merge
    );
    return committed || activeOuterCmdTxDepth > 0 ? caretAfter : null;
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
        const cleaned = cleanupEmptiedLeaf(tx, path);
        commitCollapsedSelection(tx, cleaned ? cleaned.point : caret);
        if (cleaned) tx.setStoredMarks(cleaned.marks);
      },
      origin,
      merge
    );
  };

  const deleteRangeTx = (sel: TextSelection, origin: string) => {
    const rich = getDomRichModule();
    if (rich) {
      rich.deleteRangeTxRich(ctrlCtx, sel, origin);
      return;
    }
    runTx((tx) => {
      let nextPt = deleteSelectionInTx(tx, sel);
      const cleaned = cleanupEmptiedLeaf(tx, nextPt.path);
      if (cleaned) nextPt = cleaned.point;
      commitCollapsedSelection(tx, nextPt);
      if (cleaned?.marks) tx.setStoredMarks(cleaned.marks);
    }, origin);
  };

  const hasActiveProjectedViewSelection = (): boolean => {
    const bus = (globalThis as Record<symbol, unknown>)[
      Symbol.for('platejs.vnext.viewSelectionBus')
    ] as WeakMap<Editor, { readonly value: unknown }> | undefined;
    for (
      let cur: Editor | undefined = editor, depth = 0;
      cur && depth < 16;
      depth += 1
    ) {
      if (
        (cur as unknown as { readonly __projectedViewSelection?: unknown })
          .__projectedViewSelection != null ||
        bus?.get(cur)?.value != null
      ) {
        return true;
      }
      const next: Editor | undefined = EDITOR_INTERNALS.get(cur)?.parentEditor;
      if (!next || next === cur) break;
      cur = next;
    }
    return false;
  };

  const hasExternalTextHeldSelection = (): boolean =>
    Boolean(
      (editor as unknown as { readonly __externalTextHeldSelection?: boolean })
        .__externalTextHeldSelection
    );

  const shouldGuardProjectedSelection = (
    domSel: globalThis.Selection | null = getDomSel()
  ): boolean =>
    Boolean(
      (
        editable as HTMLElement & {
          readonly __edShouldGuardProjectedSelection?: (
            domSel: globalThis.Selection | null
          ) => boolean;
        }
      ).__edShouldGuardProjectedSelection?.(domSel)
    );

  let trustedInputDepth = 0;
  let deferredSelWrite: (() => void) | null = null;
  let selSyncChannel: MessageChannel | null = null;
  const flushDeferredSelWrite = () => {
    const fn = deferredSelWrite;
    deferredSelWrite = null;
    if (fn && !destroyed) fn();
  };
  const withDeferredFlush =
    (fn: EventListener, trusted = false): EventListener =>
    (ev) => {
      flushDeferredSelWrite();
      if (!trusted || !ev.isTrusted) {
        fn(ev);
        return;
      }
      trustedInputDepth += 1;
      try {
        fn(ev);
      } finally {
        trustedInputDepth -= 1;
      }
    };

  const syncSelectionToDOM = (
    track?: DOMSyncTrack,
    forceResetRanges = false,
    overrideSel?: TextSelection | null
  ) => {
    if (compLease.active) return;
    if (
      (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    ) {
      return;
    }
    if (
      committingNativeInsert &&
      !forceResetRanges &&
      !overrideSel &&
      track &&
      !track.written &&
      !track.structural &&
      nativeInsertExpectedPt &&
      selAnchorNode?.isConnected
    ) {
      const curSel = editor.read.selection();
      if (
        curSel &&
        curSel.kind === 'text' &&
        curSel.anchor.offset === nativeInsertExpectedPt.offset &&
        curSel.focus.offset === nativeInsertExpectedPt.offset &&
        pathEquals(curSel.anchor.path, nativeInsertExpectedPt.path) &&
        pathEquals(curSel.focus.path, nativeInsertExpectedPt.path)
      ) {
        const domSelFast = getDomSel();
        if (
          matchesCollapsedDOMSelection(
            domSelFast,
            selAnchorNode,
            selAnchorOffset
          )
        ) {
          const curSess = editor.getSession();
          lastSyncedSession = curSess;
          lastSyncedEpoch = curSess.epoch;
          lastSyncedSelectionRef = curSel;
          return;
        }
      }
    }
    if (hasActiveProjectedViewSelection()) return;
    const rawSel = overrideSel ?? editor.read.selection();
    if (
      !track &&
      !forceResetRanges &&
      !overrideSel &&
      rawSel !== null &&
      rawSel === lastSyncedSelectionRef &&
      selAnchorNode !== null &&
      selAnchorNode.isConnected &&
      selFocusNode !== null &&
      selFocusNode.isConnected
    ) {
      const curSess = editor.getSession();
      if (curSess === lastSyncedSession && curSess.epoch === lastSyncedEpoch) {
        const domSelFast = getDomSel();
        if (domSelFast && domSelFast.rangeCount === 1) {
          const matchesFast =
            selAnchorNode === selFocusNode && selAnchorOffset === selFocusOffset
              ? matchesCollapsedDOMSelection(
                  domSelFast,
                  selAnchorNode,
                  selAnchorOffset
                )
              : domSelFast.anchorNode === selAnchorNode &&
                domSelFast.anchorOffset === selAnchorOffset &&
                domSelFast.focusNode === selFocusNode &&
                domSelFast.focusOffset === selFocusOffset;
          if (matchesFast) return;
        }
      }
    }
    const activeElAtEntry = getEditableActiveElement();
    if (
      activeElAtEntry &&
      activeElAtEntry !== editable &&
      editable.contains(activeElAtEntry) &&
      (FORM_TAGS.has(activeElAtEntry.tagName) || isForeign(activeElAtEntry))
    ) {
      return;
    }
    if (!overrideSel && rawSel && rawSel.kind !== 'text') {
      const rich = getDomRichModule();
      if (rich) {
        rich.handleNonTextSyncSelectionRich(ctrlCtx, rawSel);
        return;
      }
      const domSel = getDomSel();
      if (
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        inEditable(domSel.anchorNode)
      ) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
      }
      return;
    }
    const sel = overrideSel ?? getActiveSelection();
    if (!sel) {
      if (rawSel === null && editor.read.children(root).length === 0) {
        const domSel = getDomSel();
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          (!domSel.anchorNode || inEditable(domSel.anchorNode))
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      }
      return;
    }
    const collapsedSel = isCollapsedSelection(sel);
    const tn =
      collapsedSel &&
      sel.anchor.path.length === 2 &&
      sel.anchor.path[1] === 0 &&
      track?.node?.isConnected
        ? track.node
        : null;
    const rawAnchorDom: readonly [Node, number] | null =
      tn &&
      ((tn.nodeType === 3 ? tn.parentElement : tn) as EditorDomElement | null)
        ?.__edBlockIdx === sel.anchor.path[0] &&
      (tn.nodeType === 3 || sel.anchor.offset === 0)
        ? [
            tn,
            tn.nodeType === 3
              ? Math.min(sel.anchor.offset, (tn as globalThis.Text).data.length)
              : 0,
          ]
        : toDOMPoint(slotView, sel.anchor, null, getBlock);
    if (!rawAnchorDom) return;
    const rawFocusDom = collapsedSel
      ? rawAnchorDom
      : toDOMPoint(slotView, sel.focus, null, getBlock);
    if (!rawFocusDom) return;
    let anchorDom: readonly [Node, number];
    let focusDom: readonly [Node, number];
    let selCmp: -1 | 0 | 1;
    if (collapsedSel) {
      anchorDom = rawAnchorDom;
      focusDom = rawAnchorDom;
      selCmp = 0;
    } else {
      const [initialAnchorDom, normFocusDom] =
        normalizeExpandedRangeDOMEndpoints(
          sel.anchor,
          sel.focus,
          rawAnchorDom,
          rawFocusDom
        );
      anchorDom = initialAnchorDom;
      focusDom = normFocusDom;
      selCmp = comparePoints(sel.anchor, sel.focus);
      if (
        selCmp !== 0 &&
        sel.anchor.path.length > 0 &&
        sel.focus.path.length > 0 &&
        sel.anchor.path[0] !== sel.focus.path[0] &&
        focusDom[0].nodeType === 3
      ) {
        const focusText = focusDom[0] as globalThis.Text;
        if (selCmp < 0) {
          const anchorLeaf = readNode(sel.anchor.path);
          if (
            anchorLeaf &&
            isTextNode(anchorLeaf) &&
            sel.anchor.offset >= anchorLeaf.text.length &&
            hasHiddenCoverageBoundary([sel.anchor.path[0]]) &&
            focusDom[1] > 0
          ) {
            anchorDom = [focusText, 0];
          }
        } else if (
          sel.anchor.offset === 0 &&
          hasHiddenCoverageBoundary([sel.focus.path[0]]) &&
          focusDom[1] < focusText.data.length
        ) {
          anchorDom = [focusText, focusText.data.length];
        }
      }
    }

    const domSel = getDomSel();
    if (!domSel) return;

    // CM6 tile.sync(track) + Wordgard DOMSelectionState fast skip: avoid setBaseAndExtent when untouched
    if (
      !forceResetRanges &&
      (!track || (!track.written && !track.structural)) &&
      selAnchorNode === anchorDom[0] &&
      selAnchorOffset === anchorDom[1] &&
      selFocusNode === focusDom[0] &&
      selFocusOffset === focusDom[1] &&
      anchorDom[0].isConnected &&
      focusDom[0].isConnected &&
      domSel.rangeCount === 1
    ) {
      const matchesFast = collapsedSel
        ? matchesCollapsedDOMSelection(domSel, anchorDom[0], anchorDom[1])
        : domSel.anchorNode === anchorDom[0] &&
          domSel.anchorOffset === anchorDom[1] &&
          domSel.focusNode === focusDom[0] &&
          domSel.focusOffset === focusDom[1];
      if (matchesFast) {
        if (!overrideSel && rawSel?.kind === 'text') {
          const curSess = editor.getSession();
          lastSyncedSession = curSess;
          lastSyncedEpoch = curSess.epoch;
          lastSyncedSelectionRef = rawSel;
        }
        return;
      }
    }

    const activeEl = getEditableActiveElement();
    if (
      activeEl &&
      activeEl !== editable &&
      editable.contains(activeEl) &&
      (isForeign(activeEl) || FORM_TAGS.has(activeEl.tagName))
    ) {
      return;
    }
    const isEditableFocused =
      activeEl === editable ||
      Boolean(
        activeEl &&
        editable.contains(activeEl) &&
        !isInsideNestedEditorRoot(editable, activeEl) &&
        !isForeign(activeEl) &&
        !FORM_TAGS.has(activeEl.tagName)
      );
    if (!(isEditableFocused && activeEl === editable)) {
      const activeElIsExternalTextTarget = Boolean(
        activeEl &&
        activeEl !== doc.body &&
        activeEl !== doc.documentElement &&
        !editable.contains(activeEl) &&
        (FORM_TAGS.has(activeEl.tagName) ||
          (activeEl instanceof HTMLElement && activeEl.isContentEditable))
      );
      const domSelAnchorEl =
        domSel.anchorNode instanceof Element
          ? domSel.anchorNode
          : (domSel.anchorNode?.parentElement ?? null);
      const domSelInOtherEditor = Boolean(
        domSel.anchorNode?.isConnected &&
        !inEditable(domSel.anchorNode) &&
        domSelAnchorEl?.closest('[data-editor="true"]')
      );
      const isReadOnlyDomSelectionOwned =
        (readOnly || !editable.isContentEditable) &&
        !activeElIsExternalTextTarget &&
        !domSelInOtherEditor &&
        (!domSel.anchorNode?.isConnected ||
          !inEditable(domSel.anchorNode) ||
          (!isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
            !isForeign(domSel.anchorNode) &&
            (!domSel.focusNode ||
              (domSel.focusNode.isConnected &&
                inEditable(domSel.focusNode) &&
                !isInsideNestedEditorRoot(editable, domSel.focusNode) &&
                !isForeign(domSel.focusNode)))));
      if (
        !isEditableFocused &&
        !isReadOnlyDomSelectionOwned &&
        typeof doc.hasFocus === 'function' &&
        doc.hasFocus()
      ) {
        return;
      }
      if (
        !isReadOnlyDomSelectionOwned &&
        domSel.anchorNode?.isConnected &&
        !inEditable(domSel.anchorNode) &&
        getEditableActiveElement() !== editable
      ) {
        return;
      }
    }
    if (track?.written || track?.structural || forceResetRanges) {
      armProgrammaticExportGuard();
    }
    const applySelectionWrite = () => {
      if (destroyed) return;
      if (!anchorDom[0].isConnected || !focusDom[0].isConnected) {
        syncSelectionToDOM(undefined, forceResetRanges, overrideSel);
        return;
      }
      ps.suppressSelectionSync = true;
      try {
        const wrote = writeEditableDOMSelection(
          editable,
          anchorDom[0],
          anchorDom[1],
          focusDom[0],
          focusDom[1],
          {
            backward: selCmp > 0,
            foreignSurfaces,
            resetRanges: forceResetRanges,
          }
        );
        let postWriteMatches = wrote;
        if (!postWriteMatches) {
          postWriteMatches = collapsedSel
            ? matchesCollapsedDOMSelection(domSel, anchorDom[0], anchorDom[1])
            : domSel.anchorNode === anchorDom[0] &&
              domSel.anchorOffset === anchorDom[1];
        }
        if (postWriteMatches) {
          setCachedDomSel(anchorDom[0], anchorDom[1], focusDom[0], focusDom[1]);
          if (!overrideSel && rawSel?.kind === 'text') {
            const curSess = editor.getSession();
            lastSyncedSession = curSess;
            lastSyncedEpoch = curSess.epoch;
            lastSyncedSelectionRef = rawSel;
          }
          ps.lastExportedCollapsedModelPt =
            selCmp === 0
              ? { offset: sel.anchor.offset, path: [...sel.anchor.path] }
              : null;
        }
      } finally {
        ps.suppressSelectionSync = false;
      }
      if (isEditableFocused && pendingKeyboardCaretScroll) {
        scheduleCaretReveal();
      }
    };
    if (
      trustedInputDepth > 0 &&
      !compLease.active &&
      typeof MessageChannel === 'function' &&
      (Boolean(track?.written || track?.structural) ||
        deferredSelWrite !== null)
    ) {
      deferredSelWrite = applySelectionWrite;
      if (!selSyncChannel) {
        selSyncChannel = new MessageChannel();
        selSyncChannel.port1.addEventListener('message', flushDeferredSelWrite);
        selSyncChannel.port1.start();
      }
      selSyncChannel.port2.postMessage(0);
      return;
    }
    deferredSelWrite = null;
    applySelectionWrite();
  };

  const LONE_CLAIM_DECISION: ViewSelectionImportDecision = {
    commit: () => {},
    verdict: 'sync',
  };
  let realSelectionClaims: ViewSelectionClaims | null = null;
  let selectionClaimsPromise: Promise<ViewSelectionClaims | null> | null = null;
  const exportViewSelectionForClaims = () => {
    if (destroyed) return;
    if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
      syncSelectionToDOM(undefined, true);
    } else {
      const parked = resolveParkedViewCaret(editor);
      if (parked && parked.kind === 'text') {
        syncSelectionToDOM(undefined, true, parked);
      }
    }
  };
  const ensureSelectionClaims = (): void => {
    if (destroyed || realSelectionClaims || selectionClaimsPromise) return;
    selectionClaimsPromise = import('./selection-claims')
      .then((mod) => {
        if (destroyed) return null;
        if (!realSelectionClaims) {
          realSelectionClaims = new mod.ViewSelectionClaims(
            editor,
            editable,
            exportViewSelectionForClaims
          );
          realSelectionClaims.ensureAttached();
        }
        return realSelectionClaims;
      })
      .catch(() => {
        selectionClaimsPromise = null;
        return null;
      });
  };
  if (hasPeerViews(editor)) ensureSelectionClaims();
  const callClaim = <T>(
    fn: (claims: ViewSelectionClaims) => T,
    fallback: T
  ): T => {
    if (realSelectionClaims) return fn(realSelectionClaims);
    if (hasPeerViews(editor)) ensureSelectionClaims();
    return fallback;
  };
  const selectionClaims = {
    captureUnclaimedPress: (
      resolveModelSelection: (points: DOMSelectionPoints) => Selection | null
    ): boolean =>
      callClaim((c) => c.captureUnclaimedPress(resolveModelSelection), false),
    decide: (
      resolveModelSelection: () => Selection | null
    ): ViewSelectionImportDecision =>
      callClaim((c) => c.decide(resolveModelSelection), LONE_CLAIM_DECISION),
    destroy: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.destroy();
        realSelectionClaims = null;
      } else {
        forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
      }
    },
    ensureAttached: (): void => {
      callClaim((c) => {
        c.ensureAttached();
      }, undefined);
    },
    isPointerPressed: (): boolean =>
      realSelectionClaims ? realSelectionClaims.isPointerPressed() : false,
    observeSelection: (): void => {
      callClaim((c) => {
        c.observeSelection();
      }, undefined);
    },
    onMouseDown: (): void => {
      callClaim((c) => {
        c.onMouseDown();
      }, undefined);
    },
    onOwnCaretPreserved: (): void => {
      realSelectionClaims?.onOwnCaretPreserved();
    },
    onPointerDown: (): void => {
      callClaim((c) => {
        c.onPointerDown();
      }, undefined);
    },
    openKeyGesture: (): void => {
      callClaim((c) => {
        c.openKeyGesture();
      }, undefined);
    },
  };

  const claimParkedCaretIfNeeded = (): boolean => {
    if (!hasPeerViews(editor) || holdsViewCaret(editor)) return false;
    const parked = resolveParkedViewCaret(editor);
    if (parked) {
      claimViewCaret(editor, parked, { origin: 'dom:selection' });
      return true;
    }
    const domSelNow = getDomSel();
    if (
      domSelNow?.anchorNode &&
      domSelNow.focusNode &&
      inEditable(domSelNow.anchorNode) &&
      inEditable(domSelNow.focusNode)
    ) {
      const hintIdx = getSelectionHintIdx();
      const a = resolveDOMSelectionPoint(
        domSelNow.anchorNode,
        domSelNow.anchorOffset,
        hintIdx,
        domSelNow.isCollapsed
      );
      const f = resolveDOMSelectionPoint(
        domSelNow.focusNode,
        domSelNow.focusOffset,
        a?.path[0] ?? hintIdx,
        domSelNow.isCollapsed
      );
      if (a && f) {
        claimViewCaret(
          editor,
          {
            anchor: withRoot(a),
            focus: withRoot(f),
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          },
          { origin: 'dom:selection' }
        );
        return true;
      }
    }
    return false;
  };

  const isExternalTextBlock = (blockIdx: number | undefined): boolean => {
    if (blockIdx === undefined) return false;
    const blockEl = slotView.getBlockElement(blockIdx);
    if (!blockEl) return false;
    return (
      blockEl.getAttribute('data-foreign-surface') === 'external-text' ||
      blockEl.querySelector('[data-foreign-surface="external-text"]') !== null
    );
  };

  const onSelectionChange = (rawEvent?: Event) => {
    if (hasActiveProjectedViewSelection()) return;
    if (hasExternalTextHeldSelection()) return;
    if (compLease.active || ps.suppressSelectionSync || deferredSelWrite) {
      return;
    }
    if (
      (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    ) {
      return;
    }
    if (shouldGuardProjectedSelection(getDomSel())) return;
    if (
      programmaticExportGuard &&
      rawEvent?.isTrusted !== false &&
      !ps.pointerDownInEditable &&
      !ps.pointerDownInDoc
    ) {
      const domSelCheck = getDomSel();
      if (domSelCheck && !matchesCachedDomSel(domSelCheck)) {
        syncSelectionToDOM(undefined, true);
      }
      return;
    }
    const domSel = getDomSel();
    if (
      !ps.pointerDownInEditable &&
      !ps.pointerDownInDoc &&
      matchesCachedDomSel(domSel)
    ) {
      return;
    }
    if (
      getDomRichModule()?.handleRichSelectionChangePre(
        ctrlCtx,
        rawEvent,
        domSel
      )
    ) {
      return;
    }
    const activeEl = getEditableActiveElement();
    if (
      activeEl &&
      activeEl !== doc.body &&
      activeEl !== doc.documentElement &&
      (!editable.contains(activeEl) || isForeign(activeEl))
    ) {
      if (!ps.pointerDownInEditable) {
        ps.tripleClickedBlockPath = null;
      }
      return;
    }
    if (
      !readOnly &&
      domSel?.isCollapsed &&
      !ps.pointerDownInEditable &&
      !ps.pointerDownInDoc &&
      rawEvent?.isTrusted !== false &&
      (!activeEl || activeEl === doc.body || activeEl === doc.documentElement)
    ) {
      const curModelSel = getActiveSelection();
      if (curModelSel && !isCollapsedSelection(curModelSel)) {
        return;
      }
    }
    if (
      !domSel?.anchorNode ||
      !domSel.focusNode ||
      !inEditable(domSel.anchorNode) ||
      isForeign(domSel.anchorNode)
    ) {
      if (!ps.pointerDownInEditable) {
        ps.tripleClickedBlockPath = null;
      }
      if (
        (readOnly || !editable.isContentEditable) &&
        (!domSel || domSel.rangeCount === 0)
      ) {
        const curSel = getActiveSelection();
        if (curSel && !isCollapsedSelection(curSel)) {
          setCachedDomSel(null, 0, null, 0);
          editor.tx(
            (tx) => {
              tx.setSelection(null);
            },
            { origin: 'dom:selection', save: false }
          );
        }
      }
      return;
    }
    if (
      domSel.isCollapsed &&
      hasUnmountedVirtualizedSelection() &&
      !(
        (ps.pointerDownInEditable || ps.allowVirtualizedPointerUp) &&
        !ps.pointerDownShiftKey
      )
    ) {
      return;
    }

    const hintIdx = getSelectionHintIdx();
    const anchor = resolveDOMSelectionPoint(
      domSel.anchorNode,
      domSel.anchorOffset,
      hintIdx,
      domSel.isCollapsed
    );
    if (!anchor) return;
    if (
      domSel.isCollapsed &&
      domSel.anchorNode.nodeType === 1 &&
      domSel.anchorOffset === 0 &&
      !ps.pointerDownInEditable &&
      !ps.pointerDownInDoc &&
      rawEvent?.isTrusted !== false &&
      ps.lastExportedCollapsedModelPt !== null &&
      ps.lastExportedCollapsedModelPt.offset > 0 &&
      anchor.offset === 0 &&
      pathEquals(anchor.path, ps.lastExportedCollapsedModelPt.path)
    ) {
      const curModelSel = getActiveSelection();
      if (
        curModelSel &&
        isCollapsedSelection(curModelSel) &&
        pathEquals(
          curModelSel.anchor.path,
          ps.lastExportedCollapsedModelPt.path
        ) &&
        curModelSel.anchor.offset === ps.lastExportedCollapsedModelPt.offset
      ) {
        syncSelectionToDOM(undefined, true);
        return;
      }
    }
    if (
      domSel.isCollapsed &&
      !ps.pointerDownInEditable &&
      !ps.allowVirtualizedPointerUp &&
      rawEvent?.isTrusted !== false &&
      anchor.offset === 0 &&
      anchor.path.every((idx) => idx === 0)
    ) {
      const curModelSel = getActiveSelection();
      if (
        curModelSel &&
        (isExternalTextBlock(curModelSel.anchor.path[0]) ||
          isExternalTextBlock(curModelSel.focus.path[0]))
      ) {
        return;
      }
    }

    const focus = inEditable(domSel.focusNode)
      ? resolveDOMSelectionPoint(
          domSel.focusNode,
          domSel.focusOffset,
          anchor.path[0] ?? hintIdx,
          domSel.isCollapsed
        )
      : null;

    let resolvedFocus: Point | null = focus;
    const richClamp = getDomRichModule()?.handleRichSelectionChangeClamps(
      ctrlCtx,
      { anchor, domSel, focus, hintIdx }
    );
    if (richClamp) {
      if (richClamp.handled) return;
      ({ resolvedFocus } = richClamp);
    } else if (isInsideNestedEditorRoot(editable, domSel.focusNode)) {
      return;
    }

    if (!resolvedFocus) return;

    if (
      ps.pointerDownInEditable &&
      ps.pointerDownDragAnchor &&
      anchor.path[0] === ps.pointerDownDragAnchor.path[0] &&
      comparePoints(anchor, resolvedFocus) === 0
    ) {
      ps.pointerDownDragAnchor = anchor;
    }

    if (ps.pointerDownInEditable && ps.pointerDownTableAnchor) {
      if (
        resolvedFocus.path[0] === ps.pointerDownTableAnchor.path[0] &&
        anchor.path[0] === ps.pointerDownTableAnchor.path[0] &&
        comparePoints(anchor, resolvedFocus) === 0 &&
        findEnclosingTableCellPath(anchor.path)
      ) {
        ps.pointerDownTableAnchor = anchor;
      } else if (
        resolvedFocus.path[0] !== ps.pointerDownTableAnchor.path[0] &&
        anchor.path[0] !== ps.pointerDownTableAnchor.path[0]
      ) {
        applyClampedSelection(ps.pointerDownTableAnchor, resolvedFocus);
        return;
      }
    }

    const nextModelSel: Selection = {
      anchor: withRoot(anchor),
      focus: withRoot(resolvedFocus),
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    };
    const claimDecision = selectionClaims.decide(() => nextModelSel);
    if (claimDecision.verdict === 'veto') {
      return;
    }
    if (claimDecision.verdict === 'kept') {
      setCachedDomSel(
        domSel.anchorNode,
        domSel.anchorOffset,
        domSel.focusNode,
        domSel.focusOffset
      );
      ps.allowVirtualizedPointerUp = false;
      return;
    }

    setCachedDomSel(
      domSel.anchorNode,
      domSel.anchorOffset,
      domSel.focusNode,
      domSel.focusOffset
    );

    if (claimDecision.verdict === 'claim') {
      if (!ps.pointerDownInEditable) {
        ps.tripleClickedBlockPath = null;
      }
      ps.allowVirtualizedPointerUp = false;
      const claimedSel = claimDecision.selection ?? nextModelSel;
      claimViewCaret(editor, claimedSel, { origin: 'dom:selection' });
      if (claimDecision.selection) {
        syncSelectionToDOM(undefined, true);
      }
      claimDecision.commit();
      return;
    }

    const prev = getActiveSelection();
    if (
      prev &&
      prev.anchor.offset === anchor.offset &&
      prev.focus.offset === resolvedFocus.offset &&
      pathEquals(prev.anchor.path, anchor.path) &&
      pathEquals(prev.focus.path, resolvedFocus.path) &&
      prev.anchor.root === anchor.root &&
      prev.focus.root === resolvedFocus.root
    ) {
      claimDecision.commit();
      return;
    }
    if (!ps.pointerDownInEditable) {
      ps.tripleClickedBlockPath = null;
    }
    ps.allowVirtualizedPointerUp = false;

    editor.tx(
      (tx) => {
        tx.setSelection(nextModelSel);
      },
      { origin: 'dom:selection', save: false }
    );
    claimDecision.commit();
  };

  const SELECTION_IMPORT_THROTTLE_MS = 100;
  let lastSelectionImportAt = 0;
  let pendingSelectionImportTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSelectionImportTrailing = false;
  let pendingSelectionImportEvent: Event | undefined;

  const clearPendingSelectionImport = () => {
    if (pendingSelectionImportTimer !== null) {
      clearTimeout(pendingSelectionImportTimer);
      pendingSelectionImportTimer = null;
    }
    pendingSelectionImportTrailing = false;
    pendingSelectionImportEvent = undefined;
  };

  const scheduleSelectionImportCooldown = (delayMs: number) => {
    pendingSelectionImportTimer = setTimeout(() => {
      pendingSelectionImportTimer = null;
      if (destroyed) return;
      if (pendingSelectionImportTrailing) {
        const ev = pendingSelectionImportEvent;
        pendingSelectionImportTrailing = false;
        pendingSelectionImportEvent = undefined;
        lastSelectionImportAt = Date.now();
        onSelectionChange(ev);
      }
    }, delayMs);
  };

  const onDocumentSelectionChange = (rawEvent?: Event) => {
    if (destroyed) return;
    if (
      compLease.active ||
      ps.suppressSelectionSync ||
      hasActiveProjectedViewSelection() ||
      hasExternalTextHeldSelection() ||
      (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    ) {
      return;
    }
    if (!hasPeerViews(editor)) {
      onSelectionChange(rawEvent);
      return;
    }
    const domSel = getDomSel();
    if (!domSel?.anchorNode || !inEditable(domSel.anchorNode)) {
      clearPendingSelectionImport();
      onSelectionChange(rawEvent);
      return;
    }
    selectionClaims.observeSelection();
    const now = Date.now();
    const elapsed = now - lastSelectionImportAt;
    if (
      pendingSelectionImportTimer === null &&
      elapsed >= SELECTION_IMPORT_THROTTLE_MS
    ) {
      lastSelectionImportAt = now;
      pendingSelectionImportTrailing = false;
      pendingSelectionImportEvent = undefined;
      scheduleSelectionImportCooldown(SELECTION_IMPORT_THROTTLE_MS);
      onSelectionChange(rawEvent);
      return;
    }
    pendingSelectionImportTrailing = true;
    pendingSelectionImportEvent = rawEvent;
    if (pendingSelectionImportTimer === null) {
      scheduleSelectionImportCooldown(
        Math.max(0, SELECTION_IMPORT_THROTTLE_MS - elapsed)
      );
    }
  };

  const resyncBlock = (blockIdx: number) => {
    lastSyncedSelectionRef = null;
    const block = getBlock(blockIdx);
    if (!block) return;
    const existing = slotView.getBlockElement(blockIdx);
    if (
      existing &&
      isElementNode(block) &&
      block.children.length === 1 &&
      isTextNode(block.children[0])
    ) {
      const rawText = block.children[0].text;
      const textVal = rawText.endsWith('\n') ? `${rawText}\n` : rawText;
      const isPlainLeaf = Object.keys(block.children[0]).length === 1;
      const isWidgetOrForeign =
        hasAttr(existing, ATTR_WIDGET_KEY) ||
        getAttr(existing, 'data-editor-widget') === 'element' ||
        Boolean(
          existing.querySelector(
            '[data-widget-portal], [data-widget-content], [data-foreign-surface]'
          )
        );
      if (
        isPlainLeaf &&
        !isWidgetOrForeign &&
        textVal.length > 0 &&
        !existing.querySelector('[data-editor-placeholder]') &&
        existing.__edTextNode &&
        existing.__edTextNode.isConnected &&
        existing.contains(existing.__edTextNode) &&
        existing.childNodes.length === 1 &&
        existing.__edTextNode.parentNode?.childNodes.length === 1
      ) {
        existing.__edTextNode.data = textVal;
        const parentEl = existing.__edTextNode.parentElement;
        if (parentEl && getAttr(parentEl, 'data-editor-string') === 'true') {
          if (textVal.length !== rawText.length) {
            parentEl.setAttribute('data-editor-length', String(rawText.length));
          } else {
            parentEl.removeAttribute('data-editor-length');
          }
        }
        return;
      }
      if (
        textVal.length === 0 &&
        !existing.querySelector('[data-foreign-surface]') &&
        !slotView.isVirtualized &&
        existing.parentNode === editable &&
        editable.children[blockIdx] === existing
      ) {
        const placeholder = doc.createElement('slot') as EditorDomElement;
        placeholder.__edNode = existing.__edNode;
        placeholder.__edBlockIdx = blockIdx;
        existing.replaceWith(placeholder);
      }
    }
    slotView.patchBlock(blockIdx, block);
  };

  const clearNonTextDomSelection = (resyncSelected = false) => {
    const domSel = getDomSel();
    if (domSel?.anchorNode && inEditable(domSel.anchorNode)) {
      ps.suppressSelectionSync = true;
      try {
        clearDOMSelection(domSel);
        setCachedDomSel(null, 0, null, 0);
      } finally {
        ps.suppressSelectionSync = false;
      }
    }
    if (resyncSelected) {
      for (let child = editable.firstChild; child;) {
        const next = child.nextSibling;
        if (child.nodeType === 3) {
          child.remove();
        }
        child = next;
      }
      const cur = editor.read.selection();
      if (cur?.kind === 'node') {
        const seen = new Set<number>();
        for (const p of cur.paths) {
          const idx = p[0];
          if (typeof idx === 'number' && !seen.has(idx)) {
            seen.add(idx);
            resyncBlock(idx);
          }
        }
      }
      const postSel = getDomSel();
      if (postSel?.anchorNode && inEditable(postSel.anchorNode)) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(postSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
      }
    }
  };

  const onCompositionStart = (event: Event) => {
    if (isForeign(event.target)) return;
    const curSel = editor.read.selection();
    if (curSel && curSel.kind !== 'text') {
      ignoredNonTextComposition = true;
      clearNonTextDomSelection();
      return;
    }
    ignoredNonTextComposition = false;
    pendingNativeInsert = null;
    pendingNonCancelableInsert = null;
    settledCompEndData = null;
    settledCompEndSeq += 1;
    compStartedWithStartTx = false;
    getDomRichModule()?.handleRichCompositionStart(ctrlCtx, event);
    const curSession = editor.getSession();
    compBoundSession = curSession;
    compBoundEpoch = curSession.epoch;
    pendingFirstPreeditCaretFix = true;
    cancelPreeditCaretInput?.();
    cancelPreeditCaretInput = null;
    compLease.active = true;
    compLease.epoch += 1;
    compLease.deferredResync = false;
    const pt = getActiveTextPoint();
    compLease.startPoint = pt;
    compLease.blockIndex = pt?.path[0] ?? 0;
    captureCompositionState();
    slotView.pinBlock?.(compLease.blockIndex, 'composition');
  };

  const onCompositionUpdate = (rawEvent: Event) => {
    if (isForeign(rawEvent.target)) return;
    if (ignoredNonTextComposition) {
      clearNonTextDomSelection();
      return;
    }
    if (!compLease.active || !pendingFirstPreeditCaretFix) return;
    pendingFirstPreeditCaretFix = false;
    cancelPreeditCaretInput?.();
    getDomRichModule()?.handleRichCompositionUpdate(ctrlCtx, rawEvent);
  };

  const onBlur = () => {
    stopDragAutoScroll();
    clearPendingKeyboardCaretScroll();
    ps.tripleClickedBlockPath = null;
    ps.pendingKeyNavClamp = null;
    ps.pointerDownTableAnchor = null;
    ps.pointerDownDragAnchor = null;
    ps.pointerDownShiftKey = false;
    pendingNonCancelableInsert = null;
    settledCompEndData = null;
    settledCompEndSeq += 1;
    clearAndroidCtrlState();
    if (!compLease.active) return;
    const deferredIdx = compLease.deferredResync ? compLease.blockIndex : -1;
    resetComposition();
    if (deferredIdx >= 0) resyncBlock(deferredIdx);
  };

  const onCompositionEnd = (rawEvent: Event) => {
    cancelTimers();
    if (isForeign(rawEvent.target)) return;
    const curSelNow = editor.read.selection();
    if (
      ignoredNonTextComposition ||
      (!compLease.active && curSelNow && curSelNow.kind !== 'text')
    ) {
      ignoredNonTextComposition = false;
      recentlyIgnoredNonTextComposition = true;
      ignoredNonTextCompSeq += 1;
      const myIgnoredSeq = ignoredNonTextCompSeq;
      queueMicrotask(() => {
        if (ignoredNonTextCompSeq === myIgnoredSeq) {
          recentlyIgnoredNonTextComposition = false;
        }
      });
      clearNonTextDomSelection(true);
      return;
    }
    const wasActive = compLease.active;
    const boundSess = compBoundSession;
    const boundEp = compBoundEpoch;
    const deferredIdx = compLease.deferredResync ? compLease.blockIndex : -1;
    const trackedCompSel = compSelection;
    const trackedStoredMarks = compExplicitStoredMarks;
    const hadStartTx = compStartedWithStartTx;
    resetComposition();
    if (!wasActive || !boundSess || !isSessionBound(boundSess, boundEp)) return;
    if (deferredIdx >= 0) resyncBlock(deferredIdx);
    if (readOnly) return;

    const data =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : '';
    if (data.length > 0) {
      settledCompEndData = data;
      settledCompEndSeq += 1;
      const myCompEndSeq = settledCompEndSeq;
      queueMicrotask(() => {
        if (settledCompEndSeq === myCompEndSeq) settledCompEndData = null;
      });
    }
    const rich = getDomRichModule();
    if (rich) {
      rich.handleRichCompositionEnd(ctrlCtx, {
        data,
        deferredIdx,
        hadStartTx,
        trackedCompSel,
        trackedStoredMarks,
      } as unknown as Event);
      return;
    }
    const activeSel = trackedCompSel ?? getActiveSelection();
    const curPt = activeSel
      ? comparePoints(activeSel.anchor, activeSel.focus) <= 0
        ? activeSel.anchor
        : activeSel.focus
      : getActiveTextPoint();
    if (!curPt) return;
    if (data.length === 0) {
      resyncBlock(curPt.path[0] ?? 0);
      syncSelectionToDOM(undefined, true);
      return;
    }
    const caretAfter = applyTextInsertWithMw(
      data,
      activeSel,
      curPt,
      trackedCompSel !== null ? trackedStoredMarks : editor.read.marks(),
      'input:compositionEnd',
      false
    );
    if (!caretAfter) {
      resyncBlock(curPt.path[0] ?? 0);
      syncSelectionToDOM();
    } else if (deferredIdx >= 0) {
      syncSelectionToDOM();
    }
    maybeScrollForSoftKeyboard();
  };

  const tryArmNativeEdit = (
    event: Event,
    text: string,
    origin: string,
    merge: boolean,
    isDeleteBack: boolean,
    cachedActiveSel?: TextSelection | null
  ): boolean => {
    if (
      hasCmdMw(isDeleteBack ? 'delete' : 'insertText') ||
      (editor.kit.hookMask & (HOOK_INTERCEPT_TX | HOOK_BEFORE_COMMIT)) !== 0 ||
      !event.isTrusted
    ) {
      return false;
    }
    if (isDeleteBack) {
      if (!event.cancelable) return false;
    } else if (
      (origin === ORIGIN_PASTE
        ? text.length === 0 || text.length > 65_536
        : text.length !== 1) ||
      text.includes('\n') ||
      text.includes('\r') ||
      getExplicitStoredMarks() !== null ||
      editor.kit.inputRules.some(
        (rule) =>
          rule &&
          ((rule as { readonly on?: string }).on === 'beforeInsert' ||
            (origin === ORIGIN_PASTE &&
              (rule as { readonly on?: string }).on === 'paste')) &&
          rule.match instanceof RegExp &&
          rule.match.test(text)
      )
    ) {
      return false;
    }
    const domSel = getDomSel();
    if (
      !domSel ||
      domSel.anchorNode?.nodeType !== 3 ||
      domSel.anchorNode !== domSel.focusNode ||
      !inEditable(domSel.anchorNode)
    ) {
      return false;
    }
    const tn = domSel.anchorNode as globalThis.Text;
    const parentEl = tn.parentElement;
    const beforeData = tn.data;
    if (!parentEl || beforeData.length === 0) return false;
    const startDomOff = Math.min(domSel.anchorOffset, domSel.focusOffset);
    const endDomOff = Math.max(domSel.anchorOffset, domSel.focusOffset);
    const deleteLen = isDeleteBack ? 1 : endDomOff - startDomOff;
    if (isDeleteBack) {
      if (
        !domSel.isCollapsed ||
        beforeData.length < 2 ||
        startDomOff < 2 ||
        startDomOff > beforeData.length
      ) {
        return false;
      }
      const ch = beforeData.charCodeAt(startDomOff - 1);
      const prevCh = beforeData.charCodeAt(startDomOff - 2);
      if (
        ch === 10 ||
        ch === 13 ||
        ch === 0xfe_ff ||
        ch >= 0x03_00 ||
        prevCh >= 0x03_00
      ) {
        return false;
      }
    } else if (endDomOff > beforeData.length) {
      return false;
    }
    const curActiveSel =
      cachedActiveSel !== undefined ? cachedActiveSel : getActiveSelection();
    let pt: Point | null = null;
    if (
      curActiveSel &&
      (isDeleteBack || deleteLen === 0) &&
      isCollapsedSelection(curActiveSel) &&
      tn === selAnchorNode &&
      startDomOff === selAnchorOffset &&
      curActiveSel.anchor.offset === startDomOff
    ) {
      pt = curActiveSel.anchor;
    } else if (
      !isDeleteBack &&
      curActiveSel &&
      deleteLen > 0 &&
      pathEquals(curActiveSel.anchor.path, curActiveSel.focus.path) &&
      Math.min(curActiveSel.anchor.offset, curActiveSel.focus.offset) ===
        startDomOff &&
      Math.max(curActiveSel.anchor.offset, curActiveSel.focus.offset) ===
        endDomOff
    ) {
      pt = { offset: startDomOff, path: curActiveSel.anchor.path };
    } else {
      pt = fromDOMPoint(
        editable,
        getBlock,
        tn,
        startDomOff,
        getSelectionHintIdx()
      );
    }
    if (!pt || pt.path.length < 2 || pt.offset !== startDomOff) return false;
    if (
      !isDeleteBack &&
      pt.offset === 0 &&
      deleteLen === 0 &&
      (pt.path.at(-1) ?? 0) > 0
    ) {
      return false;
    }
    const modelLeaf = readNode(pt.path);
    if (!modelLeaf || !isTextNode(modelLeaf) || modelLeaf.text !== beforeData) {
      return false;
    }
    if (
      isReadOnlyElementPath(pt.path) ||
      findEnclosingVoidPath(pt.path) !== null
    ) {
      return false;
    }
    if (
      !isDeleteBack &&
      ((deleteLen === 0 &&
        pt.offset === modelLeaf.text.length &&
        (getStrippedMarksAtLeafEnd(modelLeaf).hadNonInclusive ||
          findInlineLinkEndExit(editor.read.value(), pt) !== null)) ||
        (deleteLen > 0 && getStrippedMarksAtLeafEnd(modelLeaf).hadNonInclusive))
    ) {
      return false;
    }
    const curSession = editor.getSession();
    pendingNativeInsert = [
      tn,
      beforeData,
      pt.path,
      isDeleteBack ? pt.offset - 1 : pt.offset,
      isDeleteBack ? '' : text,
      origin,
      isDeleteBack ? true : merge,
      parentEl.childNodes.length,
      curSession,
      curSession.epoch,
      deleteLen,
    ];
    return true;
  };
  const tryArmNativeInsertText = (
    event: Event,
    text: string,
    origin = ORIGIN_INSERT,
    merge = true
  ): boolean => tryArmNativeEdit(event, text, origin, merge, false);
  const tryArmNativeDeleteBackward = (
    event: Event,
    origin: string,
    activeSel: TextSelection | null
  ): boolean => tryArmNativeEdit(event, '', origin, true, true, activeSel);

  const isCodeBlockType = (type: string): boolean =>
    type === 'codeBlock' || type === 'code_block' || type === 'code-block';

  const isInsideCodeBlock = (path: Path): boolean => {
    for (let len = 1; len < path.length; len += 1) {
      const ancestor = readNode(path.slice(0, len));
      if (
        ancestor &&
        isElementNode(ancestor) &&
        isCodeBlockType(ancestor.type)
      ) {
        return true;
      }
    }
    return false;
  };

  const isInsidePlainTextBlock = (path: Path): boolean => {
    if (isInsideCodeBlock(path)) return true;
    const getSlicePolicy = editor.kit.schema.getElementSlicePolicy;
    if (typeof getSlicePolicy !== 'function') return false;
    for (let len = 1; len < path.length; len += 1) {
      const ancestor = readNode(path.slice(0, len));
      if (
        ancestor &&
        isElementNode(ancestor) &&
        getSlicePolicy(ancestor.type).plainText
      ) {
        return true;
      }
    }
    return false;
  };

  const runInputRules = (
    caretAfter: Point,
    trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
    overrideText?: string
  ): boolean => {
    if (editor.kit.inputRules.length === 0) return false;
    if (isInsideCodeBlock(caretAfter.path)) return false;
    let textToMatch: string;
    if (trigger === 'paste' || trigger === 'beforeInsert') {
      if (typeof overrideText !== 'string' || overrideText.length === 0) {
        return false;
      }
      textToMatch = overrideText;
    } else {
      const leaf = readNode(caretAfter.path);
      if (!leaf || !isTextNode(leaf)) return false;
      textToMatch = leaf.text.slice(0, caretAfter.offset);
    }
    for (const rule of editor.kit.inputRules) {
      if (
        !rule ||
        !(rule.match instanceof RegExp) ||
        typeof rule.run !== 'function'
      ) {
        continue;
      }
      const ruleTrigger = (rule as { readonly on?: string }).on ?? 'insert';
      if (ruleTrigger !== trigger) continue;
      const match = textToMatch.match(rule.match);
      if (match && rule.run(editor, match, caretAfter)) return true;
    }
    return false;
  };

  const runNativeCommit = (
    fn: () => ReturnType<Editor['tx']>,
    expectedPt: Point | null = null
  ) => {
    committingNativeInsert = true;
    nativeInsertExpectedPt = expectedPt;
    try {
      return fn();
    } finally {
      committingNativeInsert = false;
      nativeInsertExpectedPt = null;
    }
  };

  const repairRejectedInputDom = (
    primaryBlockIdx: number | null,
    sel?: TextSelection | null,
    forceSelectionSync = false
  ) => {
    const repaired = new Set<number>();
    const repairIdx = (idx: number | null | undefined) => {
      if (typeof idx === 'number' && !repaired.has(idx)) {
        repaired.add(idx);
        resyncBlock(idx);
      }
    };
    repairIdx(primaryBlockIdx);
    repairIdx(sel?.anchor.path[0]);
    repairIdx(sel?.focus.path[0]);
    if (repaired.size > 0) {
      if (forceSelectionSync) setCachedDomSel(null, 0, null, 0);
      syncSelectionToDOM(undefined, forceSelectionSync);
    }
  };

  const applyTextInsertWithMw = (
    data: string,
    effectiveSel: TextSelection | null,
    basePt: Point | null,
    storedMarks: Readonly<Record<string, unknown>> | null,
    origin = ORIGIN_INSERT,
    merge: boolean | undefined = false
  ): Point | null => {
    const isRange =
      effectiveSel !== null && !isCollapsedSelection(effectiveSel);
    const apply = (nextText: string): Point | null => {
      if (storedMarks !== null) {
        let nextCaret: Point | null = null;
        const committed = runTx(
          (tx) => {
            const pt = isRange
              ? deleteSelectionInTx(tx, effectiveSel, 'replace')
              : (basePt as Point);
            nextCaret = insertTextWithStoredMarks(
              tx,
              pt,
              nextText,
              storedMarks
            );
          },
          origin,
          merge
        );
        return committed || activeOuterCmdTxDepth > 0 ? nextCaret : null;
      }
      return commitInsertText(nextText, origin, merge, effectiveSel, basePt);
    };
    if (hasCmdMw('insertText')) {
      return (
        runCmdMwInTx(
          'insertText',
          { text: data },
          (resolved) => apply(resolveInsertTextArg(resolved, data)),
          { merge, origin, tags: ['semantic-command'] }
        ).result ?? null
      );
    }
    return apply(data);
  };

  const onInput = (rawEvent: Event) => {
    const pendingNonCancel = pendingNonCancelableInsert;
    if (pendingNonCancel) pendingNonCancelableInsert = null;
    const pending = pendingNonCancel ? null : pendingNativeInsert;
    if (pendingNonCancel || !pending) {
      const rich = getDomRichModule();
      if (rich) {
        rich.handleOnInputFallbackRich(ctrlCtx, rawEvent, pendingNonCancel);
        return;
      }
      if (
        !pendingNonCancel &&
        !lastBeforeInputHandled &&
        !compLease.active &&
        !readOnly &&
        !isForeign(rawEvent.target)
      ) {
        const data =
          typeof (rawEvent as InputEvent).data === 'string'
            ? (rawEvent as InputEvent).data
            : null;
        const activeSel = getActiveSelection();
        const activePt = getActiveTextPoint();
        if (
          data &&
          (activePt || (activeSel && !isCollapsedSelection(activeSel)))
        ) {
          const caretAfter = applyTextInsertWithMw(
            data,
            activeSel,
            activePt,
            editor.read.marks()
          );
          if (caretAfter) {
            resyncBlock(caretAfter.path[0]);
            runInputRules(caretAfter);
            syncSelectionToDOM();
          }
        }
      }
      return;
    }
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
      deleteLen,
    ] = pending;
    if (!isSessionBound(boundSession, boundEpoch)) return;
    const parentIntact =
      textNode.isConnected &&
      (textNode.parentNode?.childNodes.length ?? 0) === parentChildCount;
    const actualData = textNode.data;
    const matchesExpected =
      parentIntact &&
      actualData.length === beforeData.length - deleteLen + text.length &&
      (text.length === 0 || actualData.startsWith(text, offset)) &&
      actualData.slice(0, offset) === beforeData.slice(0, offset) &&
      actualData.slice(offset + text.length) ===
        beforeData.slice(offset + deleteLen);

    if (matchesExpected) {
      const caretAfter: Point = { offset: offset + text.length, path };
      const prevSel = [
        selAnchorNode,
        selAnchorOffset,
        selFocusNode,
        selFocusOffset,
      ] as const;
      setCachedDomSel(textNode, caretAfter.offset, textNode, caretAfter.offset);
      const committed = runNativeCommit(
        () =>
          runTx(
            (tx) => {
              if (deleteLen > 0) tx.deleteText(path, offset, deleteLen, root);
              if (text.length > 0) tx.insertText(path, offset, text, root);
              commitCollapsedSelection(tx, caretAfter);
            },
            origin,
            merge
          ),
        caretAfter
      );
      if (!committed) {
        setCachedDomSel(...prevSel);
        textNode.data = beforeData;
        syncSelectionToDOM();
        return;
      }
      if (text.length > 0 && origin === ORIGIN_INSERT) {
        runInputRules(caretAfter);
      }
      scheduleCaretReveal();
      maybeScrollForSoftKeyboard();
      return;
    }
    if (text.length === 0) {
      if (parentIntact) {
        textNode.data = beforeData;
      } else {
        resyncBlock(path[0]);
      }
      handleCharDelete(false, getActiveSelection(), false);
      syncSelectionToDOM();
      return;
    }

    // Browser autocorrect / spellcheck diverged on intact textNode: reconcile actual text diff instead of wiping it!
    if (parentIntact && actualData !== beforeData) {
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

  const sameTextMarks = sameTextLeafMarks;

  const cleanupEmptiedLeaf = (
    tx: Transaction,
    path: Path
  ): {
    readonly marks: Record<string, unknown> | null;
    readonly point: Point;
  } | null => {
    const leaf = getNodeAtDoc(tx.getValue(), path, root);
    if (!leaf || !isTextNode(leaf) || leaf.text.length > 0) return null;
    const parentPath = path.slice(0, -1);
    const parent = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!parent || !isElementNode(parent)) {
      return null;
    }
    const marks: Record<string, unknown> = {};
    let hasMarks = false;
    for (const [k, v] of Object.entries(leaf)) {
      if (k !== 'text' && v !== undefined && v !== false) {
        marks[k] = v;
        hasMarks = true;
      }
    }
    const leafIdx = path.at(-1) ?? 0;
    const prevSib = leafIdx > 0 ? parent.children[leafIdx - 1] : undefined;
    const nextSib =
      leafIdx + 1 < parent.children.length
        ? parent.children[leafIdx + 1]
        : undefined;
    const isInlineSib = (sib: Descendant | undefined): boolean =>
      Boolean(
        sib && isElementNode(sib) && isInlineTypeName(sib.type, isSchemaInline)
      );
    const hasTextSib =
      (prevSib !== undefined && isTextNode(prevSib)) ||
      (nextSib !== undefined && isTextNode(nextSib));
    if (
      parent.children.length <= 1 ||
      ((isInlineSib(prevSib) || isInlineSib(nextSib)) && !hasTextSib)
    ) {
      if (!hasMarks) return null;
      const clearPatch: Record<string, unknown> = {};
      for (const k of Object.keys(marks)) {
        clearPatch[k] = undefined;
      }
      tx.setLeafMarks(path, clearPatch, root);
      return {
        marks,
        point: { offset: 0, path },
      };
    }
    tx.removeNodes(parentPath, leafIdx, 1, root);
    const afterParent = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (afterParent && isElementNode(afterParent)) {
      if (leafIdx > 0) {
        const prev = afterParent.children[leafIdx - 1];
        const next = afterParent.children[leafIdx];
        if (prev && isTextNode(prev)) {
          const anchorOffset = prev.text.length;
          if (next && isTextNode(next) && sameTextMarks(prev, next)) {
            if (next.text.length > 0) {
              tx.insertText(
                [...parentPath, leafIdx - 1],
                anchorOffset,
                next.text,
                root
              );
            }
            tx.removeNodes(parentPath, leafIdx, 1, root);
          }
          return {
            marks: hasMarks ? marks : null,
            point: { offset: anchorOffset, path: [...parentPath, leafIdx - 1] },
          };
        }
      }
      if (leafIdx < afterParent.children.length) {
        const next = afterParent.children[leafIdx];
        if (next && isTextNode(next)) {
          return {
            marks: null,
            point: { offset: 0, path: [...parentPath, leafIdx] },
          };
        }
      }
    }
    return null;
  };

  const isPlainParaBlock = (b: Descendant | null): b is ElementNode =>
    Boolean(
      b &&
      isElementNode(b) &&
      (b.type === 'paragraph' || b.type === 'p') &&
      !isVoidType(b.type) &&
      !isObjectBlock(b) &&
      !isTableCellNode(b) &&
      !isIsolatingBlock(b)
    );

  const handleCharDelete = (
    forward: boolean,
    activeSel: TextSelection | null,
    isRange: boolean
  ) => {
    const origin = forward ? 'input:deleteForward' : 'input:deleteBackward';
    if (isRange && activeSel) {
      if (isPointOrSelectionReadOnly(activeSel)) return;
      if (
        !forward &&
        ps.tripleClickedBlockPath &&
        getDomRichModule()?.handleRichCharDeletePre(ctrlCtx, activeSel, origin)
      ) {
        return;
      }
      ps.tripleClickedBlockPath = null;
      deleteRangeTx(activeSel, origin);
      return;
    }
    const pt = getActiveTextPoint();
    if (!pt) return;
    if (isReadOnlyElementPath(pt.path)) return;
    const enclosingVoid = findEnclosingVoidPath(pt.path);
    if (enclosingVoid) {
      deleteVoidPaths([enclosingVoid], forward, origin);
      return;
    }
    const leaf = readNode(pt.path);
    if (
      leaf &&
      isTextNode(leaf) &&
      (forward ? pt.offset < leaf.text.length : pt.offset > 0)
    ) {
      const delLen = codePointStep(leaf.text, pt.offset, forward);
      const delOff = forward ? pt.offset : pt.offset - delLen;
      runTx(
        (tx) => {
          tx.deleteText(pt.path, delOff, delLen, root);
          const fallbackPt = { offset: delOff, path: pt.path };
          const cleaned = cleanupEmptiedLeaf(tx, pt.path);
          commitCollapsedSelection(tx, cleaned ? cleaned.point : fallbackPt);
          if (cleaned) tx.setStoredMarks(cleaned.marks);
        },
        origin,
        true
      );
      return;
    }

    const parentPath = pt.path.slice(0, -1);
    const leafIdx = pt.path.at(-1) ?? 0;
    const parentNode = readNode(parentPath);
    const step = forward ? 1 : -1;

    if (
      !forward &&
      parentPath.length === 1 &&
      leafIdx === 0 &&
      parentPath[0] > 0 &&
      !isSuggestingModeActive() &&
      isPlainParaBlock(parentNode) &&
      Object.keys(parentNode).length === 2 &&
      !hasHiddenCoverageBoundary(parentPath)
    ) {
      const prevIdx = parentPath[0] - 1;
      const leftBlock = getBlock(prevIdx);
      if (
        isPlainParaBlock(leftBlock) &&
        Object.keys(leftBlock).length === 2 &&
        !hasHiddenCoverageBoundary([prevIdx]) &&
        leftBlock.children.length === 1 &&
        isTextNode(leftBlock.children[0])
      ) {
        const joinPt: Point = {
          offset: leftBlock.children[0].text.length,
          path: [prevIdx, 0],
        };
        runTx((tx) => {
          tx.joinNodes(parentPath, root);
          commitCollapsedSelection(tx, joinPt);
        }, `${origin}Join`);
        return;
      }
    }

    let blockPath: Path = parentPath;
    const richBound = getDomRichModule()?.handleRichCharDeleteBoundary(
      ctrlCtx,
      {
        forward,
        origin,
        parentNode: parentNode && isElementNode(parentNode) ? parentNode : null,
        parentPath,
        pt,
      }
    );
    if (richBound) {
      if (richBound.handled) return;
      ({ blockPath } = richBound);
    } else if (parentNode && isElementNode(parentNode)) {
      for (
        let sibIdx = leafIdx + step;
        forward ? sibIdx < parentNode.children.length : sibIdx >= 0;
        sibIdx += step
      ) {
        const sib = parentNode.children[sibIdx];
        if (!sib) continue;
        if (isElementNode(sib) && isVoidBlock(sib)) {
          deleteVoidPaths([[...parentPath, sibIdx]], forward, origin);
          return;
        }
        if (isTextNode(sib) && sib.text.length > 0) {
          const delLen = codePointStep(
            sib.text,
            forward ? 0 : sib.text.length,
            forward
          );
          const delOff = forward ? 0 : sib.text.length - delLen;
          deleteTextTx(
            [...parentPath, sibIdx],
            delOff,
            delLen,
            forward ? pt : { offset: delOff, path: [...parentPath, sibIdx] },
            origin,
            true
          );
          return;
        }
      }
    }
    if (!forward && (blockPath.at(-1) ?? 0) <= 0) return;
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
      isTableCellNode(leftBlock) ||
      isTableCellNode(rightBlock) ||
      isTableRowNode(leftBlock) ||
      isTableRowNode(rightBlock) ||
      isIsolatingBlock(leftBlock) ||
      isIsolatingBlock(rightBlock) ||
      (!forward && hasHiddenCoverageBoundary(leftPath)) ||
      (forward && hasHiddenCoverageBoundary(rightPath))
    ) {
      return;
    }
    const adjacentBlock = forward ? rightBlock : leftBlock;
    const adjacentPath = forward ? rightPath : leftPath;
    if (isObjectBlock(adjacentBlock)) {
      editor.tx(
        (tx) => {
          commitObjectNodeSelection(tx, adjacentPath);
        },
        { origin, save: false }
      );
      syncSelectionToDOM();
      return;
    }
    if (isVoidBlock(adjacentBlock)) {
      if (!forward && isVoidBlock(leftBlock)) {
        const isRightEmpty =
          rightBlock.children.length === 1 &&
          isTextNode(rightBlock.children[0]) &&
          rightBlock.children[0].text.length === 0;
        if (isRightEmpty) {
          runTx((tx) => {
            tx.removeNodes(
              rightPath.slice(0, -1),
              rightPath.at(-1) ?? 0,
              1,
              root
            );
            commitCollapsedSelection(tx, {
              offset: 0,
              path: findFirstLeafPath(leftBlock.children, leftPath),
            });
          }, origin);
          syncSelectionToDOM();
        }
      }
      return;
    }
    const joinTarget = forward ? pt : findLastLeafPoint(leftBlock, leftPath);
    const canJoin = canJoinElements(
      leftBlock,
      rightBlock,
      isSchemaInline,
      isVoidType
    );
    if (
      getDomRichModule()?.handleRichCharDeleteJoin(ctrlCtx, {
        canJoin,
        forward,
        joinTarget,
        leftBlock,
        leftPath,
        origin,
        rightBlock,
        rightPath,
      })
    ) {
      return;
    }
    if (!canJoin) {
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
    if (
      !forward &&
      (leftBlock.type === 'heading' || /^h[1-6]$/.test(leftBlock.type)) &&
      leftBlock.children.length > 0 &&
      leftBlock.children.every((ch) => isTextNode(ch) && ch.text.length === 0)
    ) {
      const nextCaret: Point = {
        offset: 0,
        path: findFirstLeafPath(rightBlock.children, leftPath),
      };
      runTx((tx) => {
        tx.removeNodes(leftPath.slice(0, -1), leftPath.at(-1) ?? 0, 1, root);
        commitCollapsedSelection(tx, nextCaret);
      }, `${origin}RemoveEmpty`);
      return;
    }
    runTx((tx) => {
      tx.joinNodes(rightPath, root);
      commitCollapsedSelection(tx, joinTarget);
    }, `${origin}Join`);
  };

  const markBeforeInputHandled = () => {
    lastBeforeInputHandled = true;
    queueMicrotask(() => {
      lastBeforeInputHandled = false;
    });
  };

  const resolveBlockPathForPoint = (pt: Point): Path => {
    let blockPath = pt.path.slice(0, -1);
    while (blockPath.length > 1) {
      const node = readNode(blockPath);
      if (
        node &&
        isElementNode(node) &&
        !isInlineTypeName(node.type, isSchemaInline)
      ) {
        break;
      }
      blockPath = blockPath.slice(0, -1);
    }
    return blockPath;
  };

  const isPathInsidePrefix = (path: Path, prefix: Path): boolean => {
    if (path.length < prefix.length) return false;
    for (let i = 0; i < prefix.length; i += 1) {
      if (path[i] !== prefix[i]) return false;
    }
    return true;
  };

  const resolveBeforeInputTargetRange = (
    event: InputEvent,
    cachedActiveSel?: TextSelection | null
  ): TextSelection | null =>
    getDomRichModule()?.resolveBeforeInputTargetRangeRich(
      ctrlCtx,
      event,
      cachedActiveSel
    ) ?? null;

  const performInsertLineBreak = (
    isRange: boolean,
    activeSel: TextSelection | null
  ): void => {
    const rawVoidCheckPt = !isRange ? getActiveTextPoint() : null;
    const voidBlockPath = rawVoidCheckPt
      ? findEnclosingVoidPath(rawVoidCheckPt.path)
      : null;
    if (
      voidBlockPath &&
      voidBlockPath.length === 1 &&
      !isInlineTypeName(
        (readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
        isSchemaInline
      )
    ) {
      insertParagraphAfterVoid(voidBlockPath, 'input:insertLineBreak');
      return;
    }
    const runSoftBreak = () => {
      const storedMarks = editor.read.marks();
      if (storedMarks !== null) {
        const basePt = getActiveTextPoint();
        if (!isRange && !basePt) return null;
        let caretAfter: Point | null = null;
        const committed = runTx((tx) => {
          const pt =
            isRange && activeSel
              ? deleteSelectionInTx(tx, activeSel, 'replace')
              : (basePt as Point);
          caretAfter = insertTextWithStoredMarks(tx, pt, '\n', storedMarks);
          tx.setStoredMarks(storedMarks);
        }, 'input:insertLineBreak');
        scheduleCaretReveal();
        maybeScrollForSoftKeyboard();
        return committed ? caretAfter : null;
      }
      const res = commitInsertText(
        '\n',
        'input:insertLineBreak',
        false,
        activeSel,
        getActiveTextPoint()
      );
      scheduleCaretReveal();
      maybeScrollForSoftKeyboard();
      return res;
    };
    if (hasCmdMw('insertSoftBreak')) {
      runCmdMw('insertSoftBreak', {}, runSoftBreak);
    } else {
      runSoftBreak();
    }
  };

  const executeInsertParagraph = (
    activeSel = getActiveSelection(),
    isRange = activeSel !== null && !isCollapsedSelection(activeSel)
  ): void => {
    let pt: Point | null = null;
    if (
      !isRange &&
      activeSel &&
      isCollapsedSelection(activeSel) &&
      activeSel.anchor.path.length === 2 &&
      !hasCmdMw('insertBreak') &&
      editor.kit.inputRules.length === 0 &&
      editor.read.marks() === null
    ) {
      const a = activeSel.anchor;
      const b = getBlock(a.path[0]);
      const leaf =
        isPlainParaBlock(b) &&
        Object.keys(b).length === 2 &&
        !isSuggestingModeActive()
          ? b.children[a.path[1]]
          : null;
      if (
        leaf &&
        isTextNode(leaf) &&
        leaf.text[a.offset] !== '\n' &&
        (a.offset < leaf.text.length || Object.keys(leaf).length === 1)
      ) {
        pt = a;
      }
    }
    if (!pt) {
      const rich = getDomRichModule();
      if (rich) {
        rich.executeInsertParagraphRich(ctrlCtx, activeSel, isRange);
        return;
      }
      pt = getActiveTextPoint();
      if (!isRange && !pt) return;
    }
    const basePt = pt;
    runTx((tx) => {
      const target =
        isRange && activeSel
          ? deleteSelectionInTx(tx, activeSel, 'replace')
          : (basePt as Point);
      const blockPath = target.path.slice(0, -1);
      tx.splitNode(target.path, target.offset, undefined, root);
      const nextBlockPath = nextSiblingPath(blockPath);
      if (isRange || blockPath.length !== 1) {
        const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
        if (
          nextBlock &&
          isElementNode(nextBlock) &&
          nextBlock.children.length === 0
        ) {
          tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
        }
      }
      commitCollapsedSelection(tx, { offset: 0, path: [...nextBlockPath, 0] });
    }, 'input:insertParagraph');
    scheduleCaretReveal();
    maybeScrollForSoftKeyboard();
  };

  const onBeforeInput = (rawEvent: Event) => {
    lastBeforeInputHandled = false;
    const event = rawEvent as InputEvent;
    if (event.inputType === 'insertFromPaste' && pendingNativePaste !== null) {
      const commitStashedPaste = pendingNativePaste;
      clearPendingNativePaste();
      pendingNativeInsert = null;
      pendingNonCancelableInsert = null;
      // native-override: apply stashed clipboard paste payload in beforeinput so native paste event sequence completes
      event.preventDefault();
      if (!readOnly && !isForeignEditTarget(rawEvent.target)) {
        commitStashedPaste();
        markBeforeInputHandled();
      }
      return;
    }
    clearPendingNativePaste();
    if (
      event.inputType === 'insertFromPaste' &&
      pendingNativeInsert?.[5] === ORIGIN_PASTE
    ) {
      return;
    }
    pendingNativeInsert = null;
    pendingNonCancelableInsert = null;
    if (isForeignEditTarget(rawEvent.target)) return;
    if (readOnly) {
      // native-override: block DOM text mutation while editor is in read-only mode
      event.preventDefault();
      return;
    }
    if (
      event.inputType.startsWith('insert') ||
      event.inputType.startsWith('delete') ||
      event.inputType === 'historyUndo' ||
      event.inputType === 'historyRedo'
    ) {
      armPendingKeyboardCaretScroll();
      claimParkedCaretIfNeeded();
    }
    const rawCurSel = editor.read.selection();
    if (rawCurSel && rawCurSel.kind !== 'text') {
      keydownAdv?.handleBeforeInputNonText(event, rawCurSel);
      return;
    }
    if (
      !compLease.active &&
      (event.inputType === 'insertFromComposition' ||
        (event.inputType === '' &&
          settledCompEndData !== null &&
          event.data === settledCompEndData))
    ) {
      if (event.inputType === '') {
        settledCompEndData = null;
        settledCompEndSeq += 1;
      }
      // native-override: composition end already committed composed text so duplicate beforeinput must not double-insert
      event.preventDefault();
      markBeforeInputHandled();
      return;
    }
    if (!compLease.active) {
      const domSelNow = getDomSel();
      if (!domSelNow || domSelNow.rangeCount === 0) {
        const activeSelNow = getActiveSelection();
        const hasUnmountedVirtualSelection =
          slotView.isVirtualized &&
          activeSelNow !== null &&
          (!slotView.getBlockElement(activeSelNow.anchor.path[0] ?? 0) ||
            !slotView.getBlockElement(activeSelNow.focus.path[0] ?? 0));
        if (
          !hasUnmountedVirtualSelection &&
          (editable.isConnected || activeSelNow === null)
        ) {
          return;
        }
      }
    }
    if (
      event.inputType === 'insertReplacementText' ||
      event.inputType === 'insertCompositionText' ||
      event.inputType === 'deleteCompositionText'
    ) {
      const imeSel = getActiveSelection();
      const imePt = getActiveTextPoint();
      const imeTargetRange = resolveBeforeInputTargetRange(event);
      if (
        isPointOrSelectionReadOnly(imeSel, imePt) ||
        isPointOrSelectionReadOnly(imeTargetRange)
      ) {
        // native-override: block IME/autocorrect mutation when active selection or target range lies inside read-only element
        event.preventDefault();
        markBeforeInputHandled();
        return;
      }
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
      if (
        event.defaultPrevented ||
        event.inputType === 'insertReplacementText'
      ) {
        markBeforeInputHandled();
      }
      if (compLease.active && !compBoundSession) {
        const curSession = editor.getSession();
        compBoundSession = curSession;
        compBoundEpoch = curSession.epoch;
        if (compSelection === null) captureCompositionState();
      }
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
    const preDomSel = getDomSel();
    if (
      ps.pointerDownInEditable ||
      ps.pointerDownInDoc ||
      !matchesCachedDomSel(preDomSel)
    ) {
      const activeEl = getEditableActiveElement();
      if (
        activeEl &&
        (activeEl === editable || editable.contains(activeEl)) &&
        !isForeign(activeEl) &&
        (editor.read.marks() === null || !preDomSel?.isCollapsed)
      ) {
        onSelectionChange();
      }
    }
    const { inputType } = event;
    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);

    // Android Gboard physical Ctrl+Z sends a spurious deleteContentBackward/deleteWordBackward
    // beforeinput before releasing KeyZ; defer briefly until keyup disambiguates KeyZ vs Backspace.
    if (
      isAndroid &&
      androidCtrlSawUnidentified &&
      (inputType === 'deleteContentBackward' ||
        inputType === 'deleteWordBackward')
    ) {
      // native-override: defer spurious Android Gboard delete beforeinput until keyup disambiguates Ctrl+Z vs Backspace
      event.preventDefault();
      if (pendingAndroidCtrlDelete) {
        clearTimeout(pendingAndroidCtrlDelete.timer);
      }
      const deferredType = inputType;
      pendingAndroidCtrlDelete = {
        inputType: deferredType,
        timer: setTimeout(() => {
          pendingAndroidCtrlDelete = null;
          androidCtrlSeqActive = false;
          androidCtrlSawUnidentified = false;
          if (destroyed || readOnly) return;
          keydownAdv?.runDeferredAndroidCtrlDelete(deferredType);
        }, 80),
      };
      return;
    }

    const skipBeforeInputTargetRange =
      (!isRange &&
        (inputType === 'insertParagraph' ||
          inputType === 'insertLineBreak' ||
          inputType === 'historyUndo' ||
          inputType === 'historyRedo')) ||
      (inputType === 'deleteContentBackward' &&
        !isRange &&
        activeSel !== null &&
        isCollapsedSelection(activeSel) &&
        activeSel.anchor.offset === 0 &&
        !isReadOnlyElementPath(activeSel.anchor.path));
    const beforeInputTargetRange = skipBeforeInputTargetRange
      ? null
      : resolveBeforeInputTargetRange(event, activeSel);

    const isMutatingBeforeInputType =
      inputType.startsWith('insert') || inputType.startsWith('delete');

    const activePt = getActiveTextPoint();
    const skipTargetRangeReadOnlyCheck =
      !isRange &&
      (inputType === 'deleteContentBackward' ||
        inputType === 'deleteContentForward') &&
      activePt !== null &&
      !isReadOnlyElementPath(activePt.path);

    if (
      isMutatingBeforeInputType &&
      (isPointOrSelectionReadOnly(activeSel, activePt) ||
        (!skipTargetRangeReadOnlyCheck &&
          isPointOrSelectionReadOnly(beforeInputTargetRange)))
    ) {
      // native-override: block native DOM mutation when active selection or target range lies inside read-only element
      event.preventDefault();
      markBeforeInputHandled();
      return;
    }

    const runDefaultInsertText = (
      inserted: string,
      targetOverride?: TextSelection | null,
      deferPostCommit = false
    ): Point | null => {
      const effectiveSel = targetOverride ?? activeSel;
      const effectiveIsRange =
        effectiveSel !== null && !isCollapsedSelection(effectiveSel);
      const basePt = targetOverride
        ? targetOverride.anchor
        : getActiveTextPoint();
      if (
        (!effectiveIsRange && !basePt) ||
        isPointOrSelectionReadOnly(effectiveSel, basePt) ||
        (!effectiveIsRange && basePt && findEnclosingVoidPath(basePt.path))
      ) {
        return null;
      }
      if (
        !effectiveIsRange &&
        basePt &&
        runInputRules(basePt, 'beforeInsert', inserted)
      ) {
        if (!deferPostCommit) {
          scheduleCaretReveal();
          maybeScrollForSoftKeyboard();
        }
        return null;
      }
      const storedMarks = getExplicitStoredMarks();
      const merge = !effectiveIsRange && !targetOverride;
      let resultCaret: Point | null = null;
      if (storedMarks === null) {
        resultCaret = commitInsertText(
          inserted,
          ORIGIN_INSERT,
          merge,
          effectiveSel,
          basePt
        );
      } else {
        let caretAfter: Point = basePt ?? { offset: 0, path: [0, 0] };
        const committed = runTx(
          (tx) => {
            const pt = effectiveIsRange
              ? deleteSelectionInTx(tx, effectiveSel, 'replace')
              : (basePt as Point);
            caretAfter = insertTextWithStoredMarks(
              tx,
              pt,
              inserted,
              storedMarks
            );
          },
          ORIGIN_INSERT,
          merge
        );
        resultCaret =
          committed || activeOuterCmdTxDepth > 0 ? caretAfter : null;
      }
      if (!deferPostCommit) {
        if (resultCaret) runInputRules(resultCaret);
        scheduleCaretReveal();
        maybeScrollForSoftKeyboard();
      }
      return resultCaret;
    };

    const insertTextData =
      typeof event.data === 'string'
        ? event.data
        : inputType === 'insertReplacementText'
          ? (event.dataTransfer?.getData('text/plain') ?? null)
          : null;

    if (
      (inputType === 'insertText' || inputType === 'insertReplacementText') &&
      insertTextData !== null
    ) {
      const explicitInsertTarget =
        beforeInputTargetRange &&
        (!isCollapsedSelection(beforeInputTargetRange) ||
          !activeSel ||
          inputType === 'insertReplacementText')
          ? beforeInputTargetRange
          : null;
      if (!event.cancelable) {
        const curSession = editor.getSession();
        pendingNonCancelableInsert = {
          boundEpoch: curSession.epoch,
          boundSession: curSession,
          data: insertTextData,
          targetRange: explicitInsertTarget,
        };
        return;
      }
      if (hasCmdMw('insertText')) {
        // native-override: plugin insertText command middleware owns text insertion transaction instead of native DOM mutation
        event.preventDefault();
        markBeforeInputHandled();
        let insertedCaret: Point | null = null;
        const { committed } = runCmdMwInTx(
          'insertText',
          { text: insertTextData },
          (resolved) => {
            const nextText =
              typeof resolved === 'string'
                ? resolved
                : resolved &&
                    typeof resolved === 'object' &&
                    typeof (resolved as { readonly text?: unknown }).text ===
                      'string'
                  ? (resolved as { readonly text: string }).text
                  : insertTextData;
            insertedCaret = runDefaultInsertText(
              nextText,
              explicitInsertTarget,
              true
            );
            return insertedCaret;
          },
          {
            merge: isRange || explicitInsertTarget ? false : undefined,
            origin: ORIGIN_INSERT,
            tags: ['semantic-command'],
          }
        );
        if (committed && insertedCaret) {
          runInputRules(insertedCaret);
        }
        if (committed) {
          syncSelectionToDOM();
        }
        scheduleCaretReveal();
        maybeScrollForSoftKeyboard();
        return;
      }
      if (
        inputType === 'insertText' &&
        (!isRange ||
          (activeSel !== null &&
            pathEquals(activeSel.anchor.path, activeSel.focus.path))) &&
        (!explicitInsertTarget ||
          (activeSel !== null &&
            pathEquals(
              explicitInsertTarget.anchor.path,
              activeSel.anchor.path
            ) &&
            pathEquals(explicitInsertTarget.focus.path, activeSel.focus.path) &&
            Math.min(
              explicitInsertTarget.anchor.offset,
              explicitInsertTarget.focus.offset
            ) === Math.min(activeSel.anchor.offset, activeSel.focus.offset) &&
            Math.max(
              explicitInsertTarget.anchor.offset,
              explicitInsertTarget.focus.offset
            ) === Math.max(activeSel.anchor.offset, activeSel.focus.offset))) &&
        tryArmNativeInsertText(event, insertTextData, ORIGIN_INSERT, !isRange)
      ) {
        return;
      }
      // native-override: vNext DOM controller routes beforeinput text inserts through canonical steps
      event.preventDefault();
      markBeforeInputHandled();
      runDefaultInsertText(insertTextData, explicitInsertTarget);
      return;
    }

    if (
      inputType === 'deleteContentBackward' ||
      inputType === 'deleteContentForward'
    ) {
      const forward = inputType === 'deleteContentForward';
      if (
        !forward &&
        !isRange &&
        (!beforeInputTargetRange ||
          (activeSel &&
            pathEquals(
              beforeInputTargetRange.anchor.path,
              activeSel.anchor.path
            ) &&
            pathEquals(
              beforeInputTargetRange.focus.path,
              activeSel.anchor.path
            ) &&
            beforeInputTargetRange.focus.offset === activeSel.anchor.offset &&
            beforeInputTargetRange.anchor.offset ===
              activeSel.anchor.offset - 1)) &&
        tryArmNativeDeleteBackward(event, 'input:deleteBackward', activeSel)
      ) {
        return;
      }
      // native-override: canonical backward/forward deletion through vNext steps
      event.preventDefault();
      markBeforeInputHandled();
      const sameLeafTargetRange =
        !isRange &&
        beforeInputTargetRange &&
        !isCollapsedSelection(beforeInputTargetRange) &&
        pathEquals(
          beforeInputTargetRange.anchor.path,
          beforeInputTargetRange.focus.path
        ) &&
        activeSel &&
        pathEquals(beforeInputTargetRange.anchor.path, activeSel.anchor.path) &&
        !isPointOrSelectionReadOnly(beforeInputTargetRange)
          ? beforeInputTargetRange
          : null;
      const delSel = sameLeafTargetRange ?? activeSel;
      const delIsRange = sameLeafTargetRange !== null || isRange;
      if (hasCmdMw('delete')) {
        runCmdMwInTx(
          'delete',
          {
            direction: forward ? 'forward' : 'backward',
            unit: 'character',
          },
          () => handleCharDelete(forward, delSel, delIsRange),
          {
            merge: delIsRange ? false : undefined,
            origin: forward ? 'input:deleteForward' : 'input:deleteBackward',
            tags: ['semantic-command'],
          }
        );
        ps.tripleClickedBlockPath = null;
        syncSelectionToDOM();
      } else {
        handleCharDelete(forward, delSel, delIsRange);
      }
      return;
    }

    if (
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward' ||
      inputType === 'deleteByCut'
    ) {
      keydownAdv?.handleBeforeInputWordLineDelete(
        event,
        inputType,
        activeSel,
        isRange,
        beforeInputTargetRange
      );
      return;
    }
    if (inputType === 'insertLineBreak') {
      // native-override: insert soft newline inside active text leaf via canonical step
      event.preventDefault();
      markBeforeInputHandled();
      performInsertLineBreak(isRange, activeSel);
      return;
    }

    if (inputType === 'insertParagraph') {
      // native-override: canonical paragraph split preserving nested block paths and inline safety
      event.preventDefault();
      markBeforeInputHandled();
      executeInsertParagraph(activeSel, isRange);
      return;
    }

    if (inputType === 'insertTranspose') {
      keydownAdv?.handleBeforeInputTranspose(event, isRange);
      return;
    }
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      // native-override: replay undo and redo through editor history port instead of browser native DOM undo stack
      event.preventDefault();
      markBeforeInputHandled();
      const hist = editor.getPort(HistoryReplayPort);
      if (hist) {
        const replayed =
          inputType === 'historyRedo' ? hist.redo() : hist.undo();
        if (replayed) {
          syncSelectionToDOM();
          const afterSel = getActiveSelection();
          if (afterSel && isInsideCodeBlock(afterSel.focus.path)) {
            scheduleCaretReveal();
          }
        }
      }
      return;
    }

    // Prevent browser native DOM mutation for remaining unhandled mutating inputTypes
    if (
      inputType.startsWith('insert') ||
      inputType.startsWith('delete') ||
      inputType.startsWith('format') ||
      inputType.startsWith('history')
    ) {
      // native-override: block unhandled mutating beforeinput so DOM never drifts from model
      event.preventDefault();
    }
  };

  const collectShortcutCombos = (event: KeyboardEvent): readonly string[] => {
    const isApple = usesAppleDOMHotkeys(editable.ownerDocument);
    const keyCandidates: string[] = [];
    if (typeof event.key === 'string' && event.key.length > 0) {
      const rawKey =
        event.key === ' '
          ? 'space'
          : event.key.length === 1
            ? event.key.toLowerCase()
            : event.key;
      keyCandidates.push(rawKey);
      const lowerKey = rawKey.toLowerCase();
      if (lowerKey !== rawKey) keyCandidates.push(lowerKey);
    }
    if (event.code) {
      const lowerCode = event.code.toLowerCase();
      if (!keyCandidates.includes(lowerCode)) keyCandidates.push(lowerCode);
      if (lowerCode.startsWith('key') && lowerCode.length === 4) {
        const ch = lowerCode.slice(3);
        if (!keyCandidates.includes(ch)) keyCandidates.push(ch);
      }
    }
    const modCombos: string[][] = [];
    const pushMod = (head: string) => {
      const a = [head];
      if (event.altKey) a.push('Alt');
      if (event.shiftKey) a.push('Shift');
      modCombos.push(a);
    };
    const primaryMod = isApple ? event.metaKey : event.ctrlKey;
    const secondaryMod = isApple ? event.ctrlKey : event.metaKey;
    if (primaryMod && !secondaryMod) pushMod('Mod');
    const explicit: string[] = [];
    if (event.metaKey) explicit.push('Meta');
    if (event.ctrlKey) explicit.push('Ctrl');
    if (event.altKey) explicit.push('Alt');
    if (event.shiftKey) explicit.push('Shift');
    modCombos.push(explicit);
    if (!primaryMod && secondaryMod) pushMod('Mod');
    const out: string[] = [];
    for (const mods of modCombos) {
      for (const k of keyCandidates) {
        const combo = mods.length > 0 ? `${mods.join('+')}+${k}` : k;
        if (!out.includes(combo)) out.push(combo);
      }
    }
    return out;
  };

  const dispatchShortcutEvent = (
    event: KeyboardEvent,
    phase: 'all' | 'history' | 'non-history' = 'all',
    precomputedCombos?: readonly string[] | null
  ): readonly string[] | null => {
    if (event.defaultPrevented) return precomputedCombos ?? null;
    const kitShortcuts = editor.kit.shortcuts;
    const rtShortcuts = editor._runtimeShortcuts;
    if (kitShortcuts.size === 0 && (!rtShortcuts || rtShortcuts.size === 0)) {
      return null;
    }
    if (
      precomputedCombos === undefined &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      const k = event.key;
      const lk = k === ' ' ? 'space' : k.toLowerCase();
      const lc = event.code?.toLowerCase();
      const has = (m: ReadonlyMap<string, unknown> | undefined) =>
        Boolean(m && (m.has(k) || m.has(lk) || (lc && m.has(lc))));
      if (!has(kitShortcuts) && !has(rtShortcuts)) return null;
    }
    const combos =
      precomputedCombos === undefined
        ? collectShortcutCombos(event)
        : precomputedCombos;
    if (!combos || combos.length === 0) return null;
    const seen = new Set<unknown>();
    const bindings: Array<{
      readonly handler: (ctx: any) => boolean | void;
      readonly pluginKey: string;
      readonly readOnly: boolean;
    }> = [];
    for (const combo of combos) {
      for (const map of [kitShortcuts, rtShortcuts]) {
        const list = map?.get(combo);
        if (!list) continue;
        for (const b of list) {
          if (phase === 'history' && b.pluginKey !== 'history') continue;
          if (phase === 'non-history' && b.pluginKey === 'history') continue;
          if (seen.has(b.handler)) continue;
          seen.add(b.handler);
          bindings.push(b);
        }
      }
    }
    if (bindings.length === 0) return combos;

    const rawSel = editor.read.selection();
    for (const b of bindings) {
      if (readOnly && !b.readOnly) continue;
      const entry = editor.kit.pluginsByKey.get(b.pluginKey);
      if (!entry) continue;
      const isMarkShortcut =
        TABLE_MULTI_CELL_MARK_KEYS.has(b.pluginKey) ||
        Boolean(
          (
            entry.handle.spec as {
              readonly node?: { readonly isLeaf?: boolean };
            }
          ).node?.isLeaf
        );
      if (
        rawSel &&
        isMarkShortcut &&
        !readOnly &&
        clipboardCtrl?.tryToggleTableMultiCellMark(b.pluginKey, rawSel)
      ) {
        // native-override: mark shortcut applied across selected table cells so suppress browser default action
        event.preventDefault();
        return combos;
      }
      let access: ReturnType<typeof editor.use> | null = null;
      const handled = b.handler({
        editor,
        get options() {
          return (access ??= editor.use(entry.handle)).options;
        },
        get state() {
          return (access ??= editor.use(entry.handle)).state;
        },
      });
      if (handled !== false) {
        if (editor.read.selection()?.kind === 'grid') {
          syncSelectionToDOM();
        }
        // native-override: plugin shortcut handled the keystroke so suppress browser default action
        event.preventDefault();
        break;
      }
    }
    return combos;
  };

  let cachedShortcutKit: unknown = null;
  let cachedKitHasBareCharShortcut = false;
  const hasBareCharShortcut = (): boolean => {
    const checkMap = (map: ReadonlyMap<string, unknown> | undefined) => {
      if (!map || map.size === 0) return false;
      for (const combo of map.keys()) {
        if (
          !combo.includes('Mod+') &&
          !combo.includes('Ctrl+') &&
          !combo.includes('Meta+') &&
          !combo.includes('Alt+')
        ) {
          const bare = combo.startsWith('Shift+') ? combo.slice(6) : combo;
          if (bare.length === 1 || bare === 'space' || bare.startsWith('key')) {
            return true;
          }
        }
      }
      return false;
    };
    if (editor.kit !== cachedShortcutKit) {
      cachedShortcutKit = editor.kit;
      cachedKitHasBareCharShortcut = checkMap(editor.kit.shortcuts);
    }
    return cachedKitHasBareCharShortcut || checkMap(editor._runtimeShortcuts);
  };

  const onKeyDown = (rawEvent: Event) => {
    const curSel = editor.read.selection();
    if (curSel?.kind === 'text') {
      ps.focusNonTextGuardUntil = 0;
    }
    clearProgrammaticExportGuard();
    const event = rawEvent as KeyboardEvent;
    if (isComposingKeyEvent(event, compLease.active)) {
      if (!event.defaultPrevented) {
        runEditableKeyDownHandler(editable, event);
      }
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
    if (isForeign(rawEvent.target)) return;
    if (typeof event.key !== 'string') return;
    const isModifierKey = MODIFIER_KEYS.has(event.key);
    if (!isAndroid && isModifierKey) {
      ps.touchPointerDownInEditable = false;
      runEditableKeyDownHandler(editable, event);
      return;
    }
    if (
      !readOnly &&
      !isAndroid &&
      event.key.length === 1 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      curSel?.kind === 'text' &&
      (isCollapsedSelection(curSel) ||
        pathEquals(curSel.anchor.path, curSel.focus.path)) &&
      !hasBareCharShortcut() &&
      !findEnclosingVoidPath(curSel.anchor.path)
    ) {
      ps.lastExportedCollapsedModelPt = null;
      ps.touchPointerDownInEditable = false;
      (
        editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
      armPendingKeyboardCaretScroll();
      return;
    }
    const isApple = usesAppleDOMHotkeys(editable.ownerDocument);
    if (NAV_KEYS.has(event.key)) {
      selectionClaims.openKeyGesture();
    } else if (
      event.key === 'Backspace' ||
      event.key === 'Delete' ||
      event.key === 'Enter'
    ) {
      claimParkedCaretIfNeeded();
    }
    if (
      !isModifierKey &&
      event.key !== 'Escape' &&
      !((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a')
    ) {
      ps.lastExportedCollapsedModelPt = null;
      armPendingKeyboardCaretScroll();
    }
    if (isAndroid) {
      if (event.key === 'Control') {
        androidCtrlSeqActive = true;
        androidCtrlSawUnidentified = false;
      } else if (androidCtrlSeqActive && event.key === 'Unidentified') {
        androidCtrlSawUnidentified = true;
      } else if (!isModifierKey) {
        androidCtrlSeqActive = false;
        androidCtrlSawUnidentified = false;
      }
    }
    const getLiveOrActiveTextPoint = (): Point | null => {
      const domSel = getDomSel();
      if (
        domSel &&
        domSel.isCollapsed &&
        domSel.focusNode &&
        inEditable(domSel.focusNode)
      ) {
        const livePt = resolveDOMSelectionPoint(
          domSel.focusNode,
          domSel.focusOffset,
          getSelectionHintIdx(),
          true
        );
        if (livePt) return livePt;
      }
      return getActiveTextPoint();
    };
    if (!isModifierKey) {
      (
        editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
    }
    ps.touchPointerDownInEditable = false;
    const hasExternalTextHeldSel = Boolean(
      (editor as unknown as { readonly __externalTextHeldSelection?: boolean })
        .__externalTextHeldSelection
    );
    const domSelBeforeShortcut = getDomSel();
    if (
      !isModifierKey &&
      curSel?.kind !== 'grid' &&
      curSel?.kind !== 'node' &&
      !hasActiveProjectedViewSelection() &&
      !hasExternalTextHeldSel &&
      !hasUnmountedVirtualizedSelection() &&
      domSelBeforeShortcut &&
      domSelBeforeShortcut.rangeCount > 0
    ) {
      let alreadyMatchesCached = false;
      if (
        selAnchorNode !== null &&
        selAnchorNode === selFocusNode &&
        selAnchorOffset === selFocusOffset
      ) {
        alreadyMatchesCached = matchesCollapsedDOMSelection(
          domSelBeforeShortcut,
          selAnchorNode,
          selAnchorOffset
        );
      }
      if (
        !alreadyMatchesCached &&
        domSelBeforeShortcut.anchorNode &&
        domSelBeforeShortcut.focusNode &&
        inEditable(domSelBeforeShortcut.anchorNode) &&
        !isInsideNestedEditorRoot(editable, domSelBeforeShortcut.anchorNode) &&
        !isForeign(domSelBeforeShortcut.anchorNode) &&
        !matchesCachedDomSel(domSelBeforeShortcut)
      ) {
        onSelectionChange();
      }
    }
    const shortcutCombos = dispatchShortcutEvent(event, 'non-history');
    if (event.defaultPrevented) return;
    runEditableKeyDownHandler(editable, event);
    if (event.defaultPrevented) return;
    if (shortcutCombos !== null) {
      dispatchShortcutEvent(event, 'history', shortcutCombos);
      if (event.defaultPrevented) return;
    }
    // Always suppress browser native contenteditable undo/redo when editor owns history,
    // even after the editor's undo/redo stack is drained (prevents restoring undone DOM text).
    if (
      !event.defaultPrevented &&
      !readOnly &&
      !event.altKey &&
      (event.metaKey || event.ctrlKey) &&
      (event.key.toLowerCase() === 'z' ||
        (!event.shiftKey && event.key.toLowerCase() === 'y')) &&
      editor.getPort(HistoryReplayPort)
    ) {
      // native-override: block browser native undo or redo shortcut when editor HistoryReplayPort owns history replay
      event.preventDefault();
      return;
    }
    if (
      event.key === 'Home' ||
      event.key === 'End' ||
      (isApple && event.ctrlKey && !event.metaKey && !event.altKey)
    ) {
      keydownAdv?.handleKeyDownPre(event, isApple, getLiveOrActiveTextPoint);
      if (event.defaultPrevented) return;
    }
    if (
      !event.defaultPrevented &&
      !event.altKey &&
      !event.shiftKey &&
      (isApple
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey) &&
      event.key.toLowerCase() === 'a'
    ) {
      const children = editor.read.children(root);
      const lastChild = children.at(-1);
      let startPt: Point | null =
        children.length > 0
          ? { offset: 0, path: findFirstLeafPath(children, []) }
          : null;
      let endPt: Point | null = lastChild
        ? findLastLeafPoint(lastChild, [children.length - 1])
        : null;
      if (isSetRoot()) {
        const domSel = getDomSel();
        const livePt =
          domSel?.anchorNode &&
          inEditable(domSel.anchorNode) &&
          !isForeign(domSel.anchorNode)
            ? fromDOMPoint(
                editable,
                getBlock,
                domSel.anchorNode,
                domSel.anchorOffset,
                getSelectionHintIdx()
              )
            : null;
        const memberIdx =
          livePt?.path[0] ?? getActiveSelection()?.anchor.path[0];
        if (
          typeof memberIdx === 'number' &&
          memberIdx >= 0 &&
          memberIdx < children.length
        ) {
          startPt = getMemberEdgePoint(memberIdx, false);
          endPt = getMemberEdgePoint(memberIdx, true);
        }
      }
      if (startPt && endPt) {
        // native-override: select full active root or isolated member in model instead of leaking browser Select All outside editor
        event.preventDefault();
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: withRoot(startPt),
              focus: withRoot(endPt),
              kind: 'text',
              ...(root ? { root } : {}),
            });
          },
          { merge: false, origin: 'input:selectAll', save: false }
        );
        syncSelectionToDOM();
        return;
      }
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      (event.key === 'Backspace' ||
        event.key === 'Delete' ||
        event.key === 'Enter') &&
      isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      // native-override: block Backspace, Delete, and Enter mutations while selection is inside read-only element
      event.preventDefault();
      return;
    }
    let skipPlainKeyDownPost = event.key.length === 1;
    if (
      !skipPlainKeyDownPost &&
      (event.key === 'Enter' || event.key === 'Backspace') &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      const postSel = editor.read.selection();
      skipPlainKeyDownPost =
        postSel?.kind === 'text' && !findEnclosingVoidPath(postSel.anchor.path);
    }
    if (!skipPlainKeyDownPost) {
      keydownAdv?.handleKeyDownPost(event, isApple, getLiveOrActiveTextPoint);
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      !event.isTrusted &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'Enter'
    ) {
      const sel = getActiveSelection();
      if (sel && !isPointOrSelectionReadOnly(sel)) {
        // native-override: synthetic keydown Enter does not fire beforeinput in DOM/happy-dom, so split paragraph in model
        event.preventDefault();
        executeInsertParagraph(sel, !isCollapsedSelection(sel));
        syncSelectionToDOM();
      }
    }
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

  if (
    editor.kit.pluginsByKey.has('table') ||
    editor.read.children(root).some((n) => isTableGridNode(n))
  ) {
    void ensureDomTableModule();
  }
  const hasRichFeature =
    root !== undefined ||
    isSetRoot() ||
    isAndroid ||
    editable.hasAttribute('data-editor-owner-root') ||
    editor.kit.schema.nodes.size > 0 ||
    editor.kit.codecs.has('html') ||
    Boolean(editor.getPort(AuthoredPolicyPort)) ||
    editor.kit.pluginsOrdered.length > 0;
  if (hasRichFeature) {
    void ensureDomRichModule();
  }

  const ctrlCtx: any = {
    ATTR_NODE,
    ATTR_WIDGET_KEY,
    FORM_TAGS,
    LEGACY_PL_FRAGMENT_MIME,
    ORIGIN_INSERT,
    ORIGIN_PASTE,
    applyClampedSelection,
    applyTextInsertWithMw,
    cleanupEmptiedLeaf,
    clearAndroidCtrlState,
    clearNonTextDomSelection,
    clearPendingKeyboardCaretScroll,
    clearPendingNativePaste,
    clearProgrammaticExportGuard,
    codePointStep,
    commitCollapsedSelection,
    commitInsertText,
    commitObjectNodeSelection,
    compLease,
    comparePoints,
    computeTextDiff,
    deleteRangeTx,
    deleteSelectedRange,
    deleteSelectionInTx,
    deleteTextTx,
    deleteVoidPaths,
    doc,
    editable,
    editor,
    findEnclosingBlockEl,
    findEnclosingTableCellPath,
    findEnclosingTablePath,
    findEnclosingVoidPath,
    findFirstLeafPath,
    findLastLeafPoint,
    foreignSurfaces,
    fromDOMPoint,
    getActiveOuterCmdTxDepth: () => activeOuterCmdTxDepth,
    getActiveSelection,
    getActiveTextPoint,
    getAttr,
    getBlock,
    getCachedDomSel: () => ({
      aNode: selAnchorNode,
      aOff: selAnchorOffset,
      fNode: selFocusNode,
      fOff: selFocusOffset,
    }),
    getDefaultParagraphType,
    getDomSel,
    getEditableActiveElement,
    getExplicitStoredMarks,
    getLastBeforeInputHandled: () => lastBeforeInputHandled,
    getLastInteractedEditable: () => lastInteractedEditable,
    getMemberEdgePoint,
    getNodeSelectionFocus: () => nodeSelectionFocus,
    getOnPasteResult: () => onPasteResult,
    getPendingAndroidCtrlDelete: () => pendingAndroidCtrlDelete,
    getPendingNativePaste: () => pendingNativePaste,
    getSelectionHintIdx,
    handleCharDelete,
    handledClipboardEvents,
    hasActiveDragSession,
    hasActiveProjectedViewSelection,
    hasAttr,
    hasCmdMw,
    hasEqualTextMarks,
    hasExternalTextHeldSelection,
    hasHiddenCoverageBoundary,
    hasUnmountedVirtualizedSelection,
    inEditable,
    insertParagraphAfterVoid,
    insertTextExitingInlineLink,
    insertTextWithStoredMarks,
    isAndroid,
    isCodeBlockType,
    isCollapsedSelection,
    isCrossCellSelection,
    isDestroyed: () => destroyed,
    isElOrWidgetDom,
    isForeign,
    isHardForeignTarget,
    isIgnoredNonTextComposition: () => ignoredNonTextComposition,
    isInlineTypeName,
    isInsideNestedEditorRoot,
    isInsidePlainTextBlock,
    isInteractiveExternalTarget,
    isIsolatingBlock,
    isObjectBlock,
    isPathInsideHiddenSkipBoundary,
    isPathInsidePrefix,
    isPointOrSelectionReadOnly,
    isReadOnly: () => readOnly,
    isReadOnlyElement,
    isRecentlyIgnoredNonTextComposition: () =>
      recentlyIgnoredNonTextComposition,
    isSchemaInline,
    isSessionBound,
    isSetRoot,
    isTableCellNode,
    isTableGridNode,
    isTableRowNode,
    isTextOnlyCellNode,
    isVoidBlock,
    isVoidType,
    markBeforeInputHandled,
    maybeScrollForSoftKeyboard,
    nextSiblingPath,
    onSelectionChange,
    options,
    performInsertLineBreak,
    pluginRuntime,
    ps,
    readNode,
    readPointRoot,
    removeInlineAndMergeSiblings,
    repairRejectedInputDom,
    resolveBlockPathForPoint,
    resolveDOMSelectionPoint,
    resolveNodeSelectionFocusTarget,
    resyncBlock,
    root,
    runCmdMw,
    runCmdMwInTx,
    runInputRules,
    runTx,
    sameTextMarks,
    scheduleCaretReveal,
    selectionClaims: selectionClaims as unknown as ViewSelectionClaims,
    setCachedDomSel,
    setCancelPreeditCaretInput: (fn: (() => void) | null) => {
      cancelPreeditCaretInput = fn;
    },
    setCompStartedWithStartTx: (v: boolean) => {
      compStartedWithStartTx = v;
    },
    setLastInteractedEditable: (el: HTMLElement | null) => {
      lastInteractedEditable = el;
    },
    setPendingNativePaste: (
      fn: (() => void) | null,
      timer: ReturnType<typeof setTimeout> | null
    ) => {
      pendingNativePaste = fn;
      pendingNativePasteTimer = timer;
    },
    shouldGuardProjectedSelection,
    slotView,
    stripReviewMarks,
    syncSelectionToDOM,
    tryArmNativeInsertText,
    withRoot,
  };

  keydownAdv = createInputKeydownAdvancedController(ctrlCtx);

  clipboardCtrl = createInputClipboardController(ctrlCtx);

  let unregisterDomClipboardViews: (() => void) | null =
    clipboardCtrl.registerDomClipboardViews();

  const onPaste = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignEditTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    clipboardCtrl?.handlePaste(rawEvent, true);
  };

  Object.assign(ctrlCtx, clipboardCtrl);
  pointerDrag = createInputPointerDragController(ctrlCtx);

  let lastPortalCtrlTarget: EventTarget | null = null;
  let lastPortalCtrlResult = false;
  const isWidgetPortalControlTarget = (target: EventTarget | null): boolean => {
    if (target === lastPortalCtrlTarget) return lastPortalCtrlResult;
    lastPortalCtrlTarget = target;
    lastPortalCtrlResult =
      target instanceof HTMLElement &&
      (target.tagName === 'BUTTON' || FORM_TAGS.has(target.tagName)) &&
      target.closest('[data-widget-portal="true"]') !== null;
    return lastPortalCtrlResult;
  };
  const { onPointerMoveDoc } = pointerDrag;
  let dynMask = 0;
  const setDynListener = (
    bit: number,
    target: EventTarget,
    type: string,
    fn: EventListener,
    on: boolean
  ) => {
    if (Boolean(dynMask & bit) === on) return;
    dynMask = on ? dynMask | bit : dynMask & ~bit;
    target[on ? 'addEventListener' : 'removeEventListener'](type, fn);
  };
  const setDocPointerActive = (on: boolean) => {
    if (Boolean(dynMask & 1) === on) return;
    dynMask = on ? dynMask | 1 : dynMask & ~1;
    const fn = on ? 'addEventListener' : 'removeEventListener';
    doc[fn]('pointermove', onPointerMoveDoc);
    doc[fn]('pointerup', onPointerUpDoc);
    doc[fn]('mouseup', onPointerUpDoc);
  };
  const onPointerDown = (fn: (ev: Event) => void) => (ev: Event) => {
    if (!isWidgetPortalControlTarget(ev.target)) {
      setDocPointerActive(true);
      fn(ev);
    }
  };
  const onPointerDownCaptureEditable = onPointerDown(
    pointerDrag.onPointerDownCaptureEditable
  );
  const onPointerDownEditable = onPointerDown(
    pointerDrag.onPointerDownEditable
  );
  const onPointerDownDoc = onPointerDown(pointerDrag.onPointerDownDoc);
  const onPointerUpDoc = (rawEvent: Event) => {
    setDocPointerActive(false);
    pointerDrag?.onPointerUpDoc(rawEvent);
  };

  // Lane 2 delegated root click handler for DOM-owned semantic spans & links
  const onClick = (rawEvent: Event) => {
    if (
      !onSemanticClick ||
      isWidgetPortalControlTarget(rawEvent.target) ||
      isForeign(rawEvent.target)
    ) {
      return;
    }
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

  const onKeyUpEditable = (rawEvent: Event) => {
    ps.pendingKeyNavClamp = null;
    if (!keydownAdv || deferredSelWrite) return;
    if (!compLease.active && !isAndroid && !pendingAndroidCtrlDelete) {
      const k = (rawEvent as KeyboardEvent).key;
      if (!isKeyUpNavKey(k) && editor.read.selection()?.kind === 'text') {
        return;
      }
      if (
        selAnchorNode !== null &&
        selAnchorNode === selFocusNode &&
        selAnchorOffset === selFocusOffset &&
        editor.read.selection()?.kind === 'text'
      ) {
        const domSel = getDomSel();
        if (
          matchesCollapsedDOMSelection(domSel, selAnchorNode, selAnchorOffset)
        ) {
          return;
        }
      }
    }
    keydownAdv.onKeyUpEditable(rawEvent);
  };
  const onFocusEditable = () => {
    lastInteractedEditable = editable;
    if (ps.pointerDownInEditable || destroyed) return;
    if (ps.touchPointerDownInEditable) {
      const domSel = getDomSel();
      if (
        domSel &&
        !domSel.isCollapsed &&
        domSel.anchorNode &&
        inEditable(domSel.anchorNode)
      ) {
        return;
      }
    }
    const rawSel = editor.read.selection();
    if (rawSel?.kind === 'text') {
      syncSelectionToDOM(undefined, true);
    } else if (rawSel) {
      const rawSelRoot = (rawSel as { readonly root?: string }).root;
      const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      if (normRawSelRoot === root) {
        ps.focusNonTextGuardUntil = performance.now() + 500;
        syncSelectionToDOM();
      }
    }
  };

  const win = doc.defaultView;
  const visualViewport = win?.visualViewport ?? null;
  let lastVisualViewportHeight =
    visualViewport?.height ?? win?.innerHeight ?? 0;
  const onVisualViewportResize = () => {
    if (destroyed || !visualViewport) return;
    const nextHeight = visualViewport.height;
    const shrank = nextHeight < lastVisualViewportHeight - 1;
    lastVisualViewportHeight = nextHeight;
    if (
      shrank ||
      (win && nextHeight > 0 && nextHeight < win.innerHeight - 40)
    ) {
      scrollCaretIntoVisualViewport(16);
    }
  };
  visualViewport?.addEventListener('resize', onVisualViewportResize);

  const editableRootNode = editable.getRootNode();
  const dragStartTarget: EventTarget =
    editableRootNode.nodeType === 11 ? editableRootNode : doc;

  const onDocumentFocusIn = (rawEvent: Event) => {
    const nsf = resolveNodeSelectionFocusTarget(nodeSelectionFocus);
    if (
      nsf &&
      rawEvent.target instanceof Node &&
      (rawEvent.target === nsf || nsf.contains(rawEvent.target))
    ) {
      lastInteractedEditable = editable;
    }
  };

  const syncClickListener = () =>
    setDynListener(2, editable, 'click', onClick, Boolean(onSemanticClick));
  const syncDocFocusInListener = () =>
    setDynListener(
      4,
      doc,
      'focusin',
      onDocumentFocusIn,
      Boolean(nodeSelectionFocus)
    );

  const onPtrDown = withDeferredFlush(onPointerDownEditable);
  const listeners: ReadonlyArray<
    readonly [EventTarget, string, EventListener, boolean?]
  > = [
    [editable, 'pointerdown', onPointerDownCaptureEditable, true],
    [editable, 'pointerdown', onPtrDown],
    [editable, 'mousedown', onPtrDown],
    [editable, 'focus', onFocusEditable],
    [editable, 'blur', onBlur],
    [editable, 'compositionstart', withDeferredFlush(onCompositionStart)],
    [editable, 'compositionupdate', onCompositionUpdate],
    [editable, 'compositionend', onCompositionEnd],
    [editable, 'beforeinput', withDeferredFlush(onBeforeInput, true)],
    [editable, 'input', withDeferredFlush(onInput)],
    [editable, 'keydown', withDeferredFlush(onKeyDown, true)],
    [editable, 'keyup', onKeyUpEditable],
    [editable, 'copy', withDeferredFlush(clipboardCtrl.onCopy)],
    [editable, 'cut', withDeferredFlush(clipboardCtrl.onCut)],
    [editable, 'paste', withDeferredFlush(onPaste)],
    [dragStartTarget, 'dragstart', pointerDrag.onDragStart],
    [editable, 'dragover', pointerDrag.onDragOverText],
    [editable, 'dragleave', pointerDrag.onDragLeaveEditable],
    [editable, 'drop', pointerDrag.onDropText],
    [editable, 'dragend', pointerDrag.onDragEndText],
    [doc, 'pointerdown', onPointerDownDoc],
    [doc, 'mousedown', onPointerDownDoc],
    [doc, 'copy', clipboardCtrl.onDocumentCopy],
    [doc, 'cut', clipboardCtrl.onDocumentCut],
    [doc, 'paste', clipboardCtrl.handleDocumentPaste],
    [doc, 'keydown', onDocumentReadOnlyKeyDown],
    [doc, 'selectionchange', onDocumentSelectionChange],
  ];
  for (const [target, type, fn, capture] of listeners) {
    target.addEventListener(type, fn, capture);
  }
  syncClickListener();
  syncDocFocusInListener();

  const unsubCompositionTrack = editor.subscribe((commit) => {
    if (!compLease.active || !compSelection) return;
    const rich = getDomRichModule();
    if (!rich) return;
    compSelection = rich.trackCompositionCommit(ctrlCtx, commit, compSelection);
  });

  const resetRuntimeState = () => {
    stopDragAutoScroll();
    clearPendingNativePaste();
    clearPendingSelectionImport();
    clearPendingKeyboardCaretScroll();
    cancelCaretReveal();
    cancelTimers();
    ps.pointerDownShiftKey = false;
    ps.sawMarqueeDuringPointer = false;
    ps.allowVirtualizedPointerUp = false;
    ps.tripleClickedBlockPath = null;
    ps.focusNonTextGuardUntil = 0;
    pendingNonCancelableInsert = null;
    settledCompEndData = null;
    settledCompEndSeq += 1;
    selAnchorNode = null;
    selFocusNode = null;
    lastSyncedSelectionRef = null;
    lastSyncedSession = null;
    lastSyncedEpoch = -1;
  };

  return {
    destroy: () => {
      destroyed = true;
      resetRuntimeState();
      if (ps.touchPointerResetTimer !== null) {
        clearTimeout(ps.touchPointerResetTimer);
        ps.touchPointerResetTimer = null;
      }
      if (ps.pointerUpSelectionSyncTimer !== null) {
        clearTimeout(ps.pointerUpSelectionSyncTimer);
        ps.pointerUpSelectionSyncTimer = null;
      }
      ps.pointerUpSelectionSync = false;
      ps.hasDragClientPos = false;
      ps.touchPointerDownInEditable = false;
      cancelPreeditCaretInput?.();
      cancelPreeditCaretInput = null;
      deferredSelWrite = null;
      selSyncChannel?.port1.close();
      selSyncChannel?.port2.close();
      selSyncChannel = null;
      clearProgrammaticExportGuard();
      unsubCompositionTrack();
      unregisterDomClipboardViews?.();
      unregisterDomClipboardViews = null;
      if (lastInteractedEditable === editable) lastInteractedEditable = null;
      visualViewport?.removeEventListener('resize', onVisualViewportResize);
      setDocPointerActive(false);
      setDynListener(2, editable, 'click', onClick, false);
      setDynListener(4, doc, 'focusin', onDocumentFocusIn, false);
      pointerDrag?.destroy();
      pointerDrag = null;
      clipboardCtrl = null;
      keydownAdv = null;
      selectionClaims.destroy();
      for (const [target, type, fn, capture] of listeners) {
        target.removeEventListener(type, fn, capture);
      }
    },
    captureUnclaimedPress: () =>
      selectionClaims.captureUnclaimedPress((points: DOMSelectionPoints) => {
        const [aNode, aOff] = points.anchor;
        const [fNode, fOff] = points.focus;
        if (!inEditable(aNode) || !inEditable(fNode)) return null;
        const collapsed = aNode === fNode && aOff === fOff;
        const hintIdx = getSelectionHintIdx();
        const aPt = resolveDOMSelectionPoint(aNode, aOff, hintIdx, collapsed);
        if (!aPt) return null;
        const fPt = collapsed
          ? aPt
          : resolveDOMSelectionPoint(
              fNode,
              fOff,
              aPt.path[0] ?? hintIdx,
              false
            );
        if (!fPt) return null;
        return {
          anchor: withRoot(aPt),
          focus: withRoot(fPt),
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        };
      }),
    clearNonTextFocusGuard: () => {
      ps.focusNonTextGuardUntil = 0;
    },
    ensureCodeBlockSelectionVisible: () => {
      const activeSel = getActiveSelection();
      if (activeSel && isInsideCodeBlock(activeSel.focus.path)) {
        scheduleCaretReveal();
      }
    },
    ensurePeerTracking: () => {
      selectionClaims.ensureAttached();
    },
    getCachedSelectionAnchor: () => selAnchorNode,
    onDocClip: (ev: Event) => {
      if (ev.type === 'copy') clipboardCtrl?.onDocumentCopy(ev);
      else if (ev.type === 'cut') clipboardCtrl?.onDocumentCut(ev);
      else if (ev.type === 'paste') clipboardCtrl?.handleDocumentPaste(ev);
    },
    hasPendingDOMSelectionImport: () => pendingSelectionImportTimer !== null,
    invalidatePendingNativeInsert: () => {
      if (!committingNativeInsert) pendingNativeInsert = null;
    },
    isCommittingNativeInsert: () => committingNativeInsert,
    isComposing: () => compLease.active,
    isPointerPressed: () =>
      ps.pointerDownInEditable ||
      ps.touchPointerDownInEditable ||
      selectionClaims.isPointerPressed(),
    markDeferredCompositionBlock: (blockIndex: number) => {
      if (compLease.active && compLease.blockIndex === blockIndex) {
        compLease.deferredResync = true;
      }
    },
    onOwnCaretPreserved: () => {
      selectionClaims.onOwnCaretPreserved();
    },
    onSessionSwapped: () => {
      resetRuntimeState();
      lastRevealedCaretKey = '';
      pendingNativeInsert = null;
      ps.pendingKeyNavClamp = null;
      ps.pointerDownTableAnchor = null;
      ps.pointerDownDragAnchor = null;
      resetComposition();
      options.dragRuntime?.resetDrag();
      pointerDrag?.onSessionSwapped();
    },
    syncSelectionToDOM,
    updateNodeSelectionFocus: (next) => {
      nodeSelectionFocus = next;
      syncDocFocusInListener();
    },
    updatePasteResult: (handler) => {
      onPasteResult = handler;
    },
    updateReadOnly: (next) => {
      readOnly = next;
    },
    updateSemanticClick: (handler) => {
      onSemanticClick = handler;
      syncClickListener();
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

/** Creates a named DataTransfer format plugin descriptor compatible with `dependencies` and kit registration. */
export function dataTransferFormats<TFormat = unknown>(
  key: string,
  formats: readonly TFormat[]
): DataTransferFormatsDescriptor<TFormat> {
  const formatList = Object.freeze([...formats]);
  const plugin = definePlugin({
    dataTransferFormats: formatList,
    key,
  } as PluginSpec<string>);
  return Object.freeze(
    Object.create(plugin, {
      formats: { enumerable: true, value: formatList },
      key: { enumerable: true, value: key },
    })
  ) as DataTransferFormatsDescriptor<TFormat>;
}

export { writeDataTransferFragment } from './html-clipboard-write';
