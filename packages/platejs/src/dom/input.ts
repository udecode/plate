import {
  AuthoredPolicyPort,
  claimViewCaret,
  type CompiledSchema,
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
import { mapPoint } from '../core/step-mapping';
import { hasActiveDragSession } from './drag-registry';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import { usesAppleDOMHotkeys } from './hotkeys';
import {
  createCompositionLease,
  delayAndroidKey,
  ensureSelectionVisible,
  getCaretViewportRect,
  handleBeforeInputIme,
  isComposingKeyEvent,
  scheduleFlushSoon,
} from './ime-runtime';
import type { InputClipboardController } from './input-clipboard';
import type { InputKeydownAdvancedController } from './input-keydown-advanced';
import type {
  InputPointerDragController,
  InputPointerState,
} from './input-pointer-drag';
import {
  collectOwnLeafTextNodes,
  computeTextDiff,
  getContentContainer,
  resolveDecoratedDOMPoint,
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
  getSelectionForEditable,
  getTreeForEditable,
  isOwnedBlockVoidContentNode,
  readDOMSelectionRange,
  writeDOMSelectionPoints,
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
const FORM_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const INTERACTIVE_TAGS = new Set([
  'A',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
]);
const VOID_BLOCK_TYPES = new Set(['hr']);
const TABLE_SECTIONS = new Set(['TBODY', 'TFOOT', 'THEAD']);
const TABLE_TYPES = new Set(['table']);
const TABLE_ROW_TYPES = new Set(['table-row', 'tableRow', 'tr']);
const TABLE_CELL_TYPES = new Set([
  'table-cell',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'td',
  'th',
]);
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
  getAttr(el, 'data-editor-widget') === 'element';
const isReparentedCellContent = (el: HTMLElement): boolean => {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
};
const isSelfHostWrapper = (el: HTMLElement, hostEl: HTMLElement): boolean => {
  if (TABLE_SECTIONS.has(el.tagName)) return true;
  const hostKey =
    getAttr(hostEl, 'data-editor-node-key') ??
    getAttr(hostEl, 'data-node-key') ??
    getAttr(hostEl, ATTR_WIDGET_KEY);
  if (!hostKey) return false;
  const elKey =
    getAttr(el, 'data-editor-node-key') ?? getAttr(el, 'data-node-key');
  return elKey === hostKey;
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

const LEGACY_PL_FRAGMENT_MIME = [
  'application/x',
  ['pl', 'ite'].join(''),
  'fragment',
].join('-');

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

function findWordBackwardStart(text: string, offset: number): number {
  let i = offset;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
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
    if (offset < kids.length) {
      for (let i = offset; i < kids.length; i += 1) {
        const kid = kids[i];
        if (kid.nodeType === 1) {
          const resolved = fromDOMPoint(editable, getBlock, kid, 0, hintIdx);
          if (resolved) return resolved;
        }
      }
    }
    for (let i = Math.min(offset, kids.length) - 1; i >= 0; i -= 1) {
      const kid = kids[i];
      if (kid.nodeType === 1) {
        const lastBlockEl = findEnclosingBlockEl(editable, kid, hintIdx);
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
  const decoratedPt = resolveDecoratedDOMPoint(editable, node, offset);
  if (decoratedPt) return decoratedPt;
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;

  // Fast lane: direct single-leaf block text node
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

  // Fast lane 2b & 3: direct text leaf inside a widget's contentDOM (depth 2) or single-text child paragraph inside a widget container (depth 3)
  if (
    node.nodeType === 3 &&
    isElementNode(blockNode) &&
    blockNode.children.length > 0 &&
    !hasAttr(blockEl, 'data-editor-decorated-block') &&
    !hasAttr(blockEl, 'data-editor-dom-coverage-boundary') &&
    !hasAttr(blockEl, 'data-editor-void')
  ) {
    const parentEl:
      | (HTMLElement & {
          __edChildIdx?: number;
          readonly __edLogicalParent?: HTMLElement | null;
        })
      | null = node.parentElement;
    if (
      parentEl &&
      parentEl.childNodes.length === 1 &&
      !hasAttr(parentEl, 'data-editor-zero-width') &&
      !hasAttr(parentEl, 'data-editor-dom-coverage-boundary')
    ) {
      if (
        blockNode.children.length === 1 &&
        isTextNode(blockNode.children[0]) &&
        blockNode.children[0].text.length > 0 &&
        parentEl.__edLogicalParent === blockEl &&
        getAttr(parentEl, ATTR_WIDGET_CONTENT) === 'true' &&
        !hasAttr(parentEl, 'data-editor-content-slice')
      ) {
        const leafText = blockNode.children[0].text;
        const domData = (node as globalThis.Text).data;
        if (
          domData === leafText ||
          (leafText.endsWith('\n') && domData === `${leafText}\n`)
        ) {
          return {
            offset: Math.max(0, Math.min(offset, leafText.length)),
            path: [blockIdx, 0],
          };
        }
      }
      const grandParent:
        | (HTMLElement & { readonly __edLogicalParent?: HTMLElement | null })
        | null = parentEl.parentElement;
      if (
        grandParent &&
        getAttr(parentEl, ATTR_NODE) === 'element' &&
        !hasAttr(parentEl, ATTR_WIDGET_KEY) &&
        !hasAttr(parentEl, 'data-editor-decorated-block') &&
        getAttr(grandParent, ATTR_WIDGET_CONTENT) === 'true' &&
        grandParent.__edLogicalParent === blockEl &&
        !hasAttr(grandParent, 'data-editor-content-slice') &&
        grandParent.children.length === blockNode.children.length
      ) {
        let childIdx = -1;
        const cachedIdx = parentEl.__edChildIdx;
        if (
          typeof cachedIdx === 'number' &&
          cachedIdx >= 0 &&
          cachedIdx < grandParent.children.length &&
          grandParent.children[cachedIdx] === parentEl
        ) {
          childIdx = cachedIdx;
        } else {
          let idx = 0;
          for (
            let prev = parentEl.previousElementSibling;
            prev;
            prev = prev.previousElementSibling
          ) {
            idx += 1;
          }
          if (grandParent.children[idx] === parentEl) {
            childIdx = idx;
            parentEl.__edChildIdx = idx;
          }
        }
        if (childIdx >= 0) {
          const childModel = blockNode.children[childIdx];
          if (
            childModel &&
            isElementNode(childModel) &&
            childModel.children.length === 1 &&
            isTextNode(childModel.children[0]) &&
            childModel.children[0].text.length > 0
          ) {
            const leafText = childModel.children[0].text;
            const domData = (node as globalThis.Text).data;
            if (
              domData === leafText ||
              (leafText.endsWith('\n') && domData === `${leafText}\n`)
            ) {
              return {
                offset: Math.max(0, Math.min(offset, leafText.length)),
                path: [blockIdx, childIdx, 0],
              };
            }
          }
        }
      }
    }
  }

  // Fast lane 2: direct or single-wrapped leaf text node in a 1-to-1 flat block
  if (
    node.nodeType === 3 &&
    isElementNode(blockNode) &&
    blockNode.children.length > 0 &&
    blockEl.childNodes.length === blockNode.children.length &&
    blockEl.tagName !== 'TABLE' &&
    blockEl.tagName !== 'TD' &&
    blockEl.tagName !== 'TH' &&
    !hasAttr(blockEl, ATTR_WIDGET_KEY) &&
    getAttr(blockEl, 'data-editor-widget') !== 'element' &&
    !hasAttr(blockEl, 'data-editor-wrappers') &&
    !hasAttr(blockEl, 'data-editor-decorated-block') &&
    !hasAttr(blockEl, 'data-editor-dom-coverage-boundary')
  ) {
    let directChild: Node | null = node;
    let validWrapper = true;
    while (directChild && directChild.parentNode !== blockEl) {
      const parent = directChild.parentNode;
      if (!parent || parent.nodeType !== 1) {
        validWrapper = false;
        break;
      }
      const pEl = parent as HTMLElement;
      if (
        pEl.childNodes.length !== 1 ||
        hasAttr(pEl, 'data-editor-zero-width') ||
        isElOrWidgetDom(pEl) ||
        hasAttr(pEl, ATTR_WIDGET_PORTAL) ||
        hasAttr(pEl, 'data-foreign-surface') ||
        hasAttr(pEl, 'data-editor-dom-coverage-boundary')
      ) {
        validWrapper = false;
        break;
      }
      directChild = pEl;
    }
    if (validWrapper && directChild && directChild.parentNode === blockEl) {
      let leafIdx = 0;
      for (
        let prev = directChild.previousSibling;
        prev;
        prev = prev.previousSibling
      ) {
        leafIdx += 1;
      }
      const modelLeaf = blockNode.children[leafIdx];
      if (modelLeaf && isTextNode(modelLeaf) && modelLeaf.text.length > 0) {
        const domData = (node as globalThis.Text).data;
        if (
          domData === modelLeaf.text ||
          (modelLeaf.text.endsWith('\n') && domData === `${modelLeaf.text}\n`)
        ) {
          return {
            offset: Math.max(0, Math.min(offset, modelLeaf.text.length)),
            path: [blockIdx, leafIdx],
          };
        }
      }
    }
  }

  // Resolve enclosing data-editor-node="element" chain from node up to blockEl so sibling foreign surfaces never shift indices.
  const resolveElementChain = (
    startEl: HTMLElement | null
  ): { domEl: HTMLElement; model: Descendant; path: number[] } | null => {
    if (!startEl || !isElementNode(blockNode)) return null;
    const chain: HTMLElement[] = [];
    const blockContentContainer = getContentContainer(blockEl);
    const stopAtContentContainer =
      blockContentContainer !== blockEl &&
      !hasAttr(blockContentContainer, ATTR_WIDGET_CONTENT);
    const stopEl = stopAtContentContainer ? blockContentContainer : null;
    let cur: HTMLElement | null = startEl;
    while (cur && cur !== blockEl && cur !== stopEl) {
      const logicalParent: HTMLElement | null | undefined = (
        cur as { readonly __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent;
      if (logicalParent) {
        if (logicalParent.contains(cur)) {
          cur = logicalParent;
          continue;
        }
        // Reparented cellContent inside a table portal's React <td>: skip it so the enclosing React <td> -> <tr> chain resolves.
        cur = cur.parentElement;
        continue;
      }
      if (
        getAttr(cur, ATTR_WIDGET_CONTENT) !== 'true' &&
        !hasAttr(cur, 'data-editor-content-slice') &&
        getAttr(cur, ATTR_WIDGET_PORTAL) !== 'true' &&
        isElOrWidgetDom(cur)
      ) {
        const enclosingWidget =
          cur.parentElement?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
          null;
        const isTransparentSelf =
          isSelfHostWrapper(cur, blockEl) ||
          (enclosingWidget !== null &&
            enclosingWidget !== cur &&
            blockEl.contains(enclosingWidget) &&
            isSelfHostWrapper(cur, enclosingWidget));
        if (!isTransparentSelf) {
          chain.push(cur);
        }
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
          if (
            hasAttr(ch, ATTR_WIDGET_PORTAL) ||
            hasAttr(ch, 'data-foreign-surface') ||
            hasAttr(ch, 'data-editor-root') ||
            hasAttr(ch, 'data-editor-decoration-widget') ||
            hasAttr(ch, 'data-editor-decoration-replace')
          ) {
            continue;
          }
          if (isReparentedCellContent(ch) || isSelfHostWrapper(ch, curDom)) {
            if (scan(ch)) return true;
            continue;
          }
          if (isElOrWidgetDom(ch)) {
            if (ch === targetEl) {
              ordinal = seen;
              return true;
            }
            seen += 1;
          } else if (scan(ch)) {
            return true;
          }
        }
        return false;
      };
      scan(getContentContainer(curDom));
      if (
        ordinal < 0 &&
        (hasAttr(curDom, ATTR_WIDGET_KEY) ||
          getAttr(curDom, 'data-editor-widget') === 'element')
      ) {
        for (const ch of curDom.children as unknown as Iterable<HTMLElement>) {
          if (getAttr(ch, ATTR_WIDGET_PORTAL) === 'true') {
            seen = 0;
            if (scan(ch)) break;
          }
        }
      }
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

  const resolveTrailingTextAfterInline = (
    container: { domEl: HTMLElement; model: Descendant; path: number[] } | null,
    elemBefore: number
  ): Point | null => {
    if (!container || !isElementNode(container.model) || elemBefore <= 0) {
      return null;
    }
    let seen = 0;
    for (let i = 0; i < container.model.children.length; i += 1) {
      if (!isElementNode(container.model.children[i])) continue;
      if (seen === elemBefore - 1) {
        const nextChild = container.model.children[i + 1];
        if (nextChild && isTextNode(nextChild)) {
          return { offset: 0, path: [...container.path, i + 1] };
        }
        return null;
      }
      seen += 1;
    }
    return null;
  };

  const countPrecedingInlineElements = (
    target: Node,
    contentRoot: HTMLElement
  ): number => {
    let direct: Node | null = target;
    while (direct && direct.parentNode !== contentRoot) {
      direct = direct.parentNode;
    }
    if (!direct) return 0;
    let count = 0;
    for (let sib = direct.previousSibling; sib; sib = sib.previousSibling) {
      if (sib.nodeType === 1 && isElOrWidgetDom(sib as HTMLElement)) {
        count += 1;
      }
    }
    return count;
  };

  const boundaryStartEl =
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  const coverageBoundaryEl = boundaryStartEl?.closest<HTMLElement>(
    '[data-editor-dom-coverage-boundary]'
  );
  if (coverageBoundaryEl && editable.contains(coverageBoundaryEl)) {
    const edge = getAttr(coverageBoundaryEl, 'data-editor-dom-coverage-edge');
    if (edge === 'anchor') {
      const firstHiddenSlot = coverageBoundaryEl.querySelector<HTMLElement>(
        '[data-editor-hidden-slot="true"]'
      );
      if (firstHiddenSlot) {
        const resolvedHidden = resolveElementChain(firstHiddenSlot);
        if (resolvedHidden && isElementNode(resolvedHidden.model)) {
          return {
            offset: 0,
            path: findFirstLeafPath(
              resolvedHidden.model.children,
              resolvedHidden.path
            ),
          };
        }
      }
    } else if (edge === 'owner') {
      const resolvedOwner = resolveElementChain(coverageBoundaryEl);
      if (resolvedOwner && isElementNode(resolvedOwner.model)) {
        return {
          offset: 0,
          path: findFirstLeafPath(
            resolvedOwner.model.children,
            resolvedOwner.path
          ),
        };
      }
    }
  }

  if (node.nodeType === 3) {
    const container = resolveElementChain(node.parentElement);
    if (container && isElementNode(container.model)) {
      const contentRoot = getContentContainer(container.domEl);
      if (node.parentElement?.hasAttribute('data-editor-zero-width')) {
        const elemBefore = countPrecedingInlineElements(node, contentRoot);
        let seenElems = 0;
        const segLeafIndices: number[] = [];
        for (let i = 0; i < container.model.children.length; i += 1) {
          const ch = container.model.children[i];
          if (isElementNode(ch)) {
            seenElems += 1;
          } else if (seenElems === elemBefore) {
            segLeafIndices.push(i);
          }
        }
        if (segLeafIndices.length === 1) {
          return { offset: 0, path: [...container.path, segLeafIndices[0]] };
        }
        if (segLeafIndices.length > 1) {
          const modelChildren = container.model.children;
          const emptyIdx = segLeafIndices.find((leafIdx) => {
            const ch = modelChildren[leafIdx];
            return isTextNode(ch) && ch.text.length === 0;
          });
          return {
            offset: 0,
            path: [...container.path, emptyIdx ?? segLeafIndices[0]],
          };
        }
      }
      const ownTextNodes = collectOwnLeafTextNodes(container.domEl).filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      const idx = ownTextNodes.indexOf(node as globalThis.Text);
      if (idx !== -1) {
        let nonEmptyCount = 0;
        for (const ch of container.model.children) {
          if (isTextNode(ch) && ch.text.length > 0) nonEmptyCount += 1;
        }
        if (ownTextNodes.length !== nonEmptyCount && nonEmptyCount > 0) {
          let totalCharOffset = Math.max(0, offset);
          for (let i = 0; i < idx; i += 1) {
            totalCharOffset += ownTextNodes[i].data.length;
          }
          let rem = totalCharOffset;
          let lastLeafIdx = -1;
          let seenNonEmpty = 0;
          for (let i = 0; i < container.model.children.length; i += 1) {
            const ch = container.model.children[i];
            if (isTextNode(ch) && ch.text.length > 0) {
              seenNonEmpty += 1;
              lastLeafIdx = i;
              const isLastNonEmpty = seenNonEmpty === nonEmptyCount;
              if (
                rem < ch.text.length ||
                (rem === ch.text.length &&
                  (offset > 0 || idx === 0 || isLastNonEmpty))
              ) {
                return { offset: rem, path: [...container.path, i] };
              }
              rem -= ch.text.length;
            }
          }
          if (lastLeafIdx >= 0) {
            const lastCh = container.model.children[lastLeafIdx];
            return {
              offset: isTextNode(lastCh) ? lastCh.text.length : 0,
              path: [...container.path, lastLeafIdx],
            };
          }
        }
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
        const afterInline = resolveTrailingTextAfterInline(
          container,
          countPrecedingInlineElements(node, contentRoot)
        );
        if (afterInline) return afterInline;
      }
    }
  }

  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    const kids = el.childNodes;
    const recurse = (n: Node, off: number) =>
      fromDOMPoint(editable, getBlock, n, off, blockIdx);
    if (
      hasAttr(el, 'data-editor-zero-width') &&
      el.firstChild?.nodeType === 3
    ) {
      return recurse(
        el.firstChild,
        offset > 0 ? (el.firstChild as globalThis.Text).data.length : 0
      );
    }
    const resolveContainerBoundaryAfterInline = (
      childOffset: number
    ): Point | null => {
      let elemBefore = 0;
      const limit = Math.min(childOffset, kids.length);
      for (let i = 0; i < limit; i += 1) {
        const kid = kids[i];
        if (kid.nodeType === 1 && isElOrWidgetDom(kid as HTMLElement)) {
          elemBefore += 1;
        }
      }
      if (elemBefore === 0) return null;
      const container =
        el === blockEl
          ? isElementNode(blockNode)
            ? { domEl: blockEl, model: blockNode, path: [blockIdx] }
            : null
          : resolveElementChain(el);
      return resolveTrailingTextAfterInline(container, elemBefore);
    };
    if (offset > 0 && kids.length > 0) {
      if (offset >= kids.length) {
        const last = el.lastChild;
        if (last?.nodeType === 3) {
          return recurse(last, (last as globalThis.Text).data.length);
        }
        if (last?.nodeType === 1 && (last as HTMLElement).tagName !== 'BR') {
          const lastEl = last as HTMLElement;
          if (
            hasAttr(lastEl, 'data-editor-zero-width') &&
            lastEl.firstChild?.nodeType === 3
          ) {
            return recurse(
              lastEl.firstChild,
              (lastEl.firstChild as globalThis.Text).data.length
            );
          }
          if (getAttr(lastEl, ATTR_NODE) === 'text' && lastEl.lastChild) {
            return recurse(lastEl, lastEl.childNodes.length);
          }
          if (hasAttr(lastEl, 'data-editor-dom-coverage-boundary')) {
            return recurse(last, 0);
          }
          if (isElOrWidgetDom(lastEl)) {
            const afterInline = resolveContainerBoundaryAfterInline(
              kids.length
            );
            if (afterInline) return afterInline;
          }
          const resolvedLast = resolveElementChain(lastEl);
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
        if (
          prev?.nodeType === 1 &&
          isElOrWidgetDom(prev as HTMLElement) &&
          at.nodeType === 1 &&
          isElOrWidgetDom(at as HTMLElement)
        ) {
          const betweenInlines = resolveContainerBoundaryAfterInline(offset);
          if (betweenInlines) return betweenInlines;
        }
        if (
          at.nodeType === 1 &&
          (at as HTMLElement).tagName !== 'BR' &&
          !hasAttr(at as Element, 'data-foreign-surface') &&
          !hasAttr(at as Element, 'data-editor-decoration-widget') &&
          !hasAttr(at as Element, 'data-editor-decoration-replace')
        ) {
          return recurse(at, 0);
        }
      }
    }
    if (el !== blockEl) {
      const resolved = resolveElementChain(el);
      if (resolved && isElementNode(resolved.model)) {
        const afterInline = resolveTrailingTextAfterInline(
          resolved,
          countPrecedingInlineElements(el, getContentContainer(resolved.domEl))
        );
        if (afterInline) return afterInline;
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
): boolean =>
  type === 'link' ||
  type === 'a' ||
  type === 'inlineEquation' ||
  type === 'inline_equation' ||
  isInline?.(type) === true;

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
  isInline?: (t: string) => boolean,
  isVoid?: (t: string) => boolean
): boolean {
  if (
    TABLE_TYPES.has(left.type) ||
    TABLE_TYPES.has(right.type) ||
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

function findEnclosingGridPath(
  getCurNode: (path: Path) => Descendant | null,
  path: Path,
  match: (el: ElementNode) => boolean
): Path | null {
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const prefix = path.slice(0, len);
    const node = getCurNode(prefix);
    if (node && isElementNode(node) && match(node)) return prefix;
  }
  return null;
}

function collectTableCellPaths(
  node: Descendant,
  prefix: Path,
  isCell: (el: ElementNode) => boolean,
  out: Path[]
): void {
  if (!isElementNode(node)) return;
  if (isCell(node)) {
    out.push(prefix);
    return;
  }
  for (let i = 0; i < node.children.length; i += 1) {
    collectTableCellPaths(node.children[i], [...prefix, i], isCell, out);
  }
}

function clearCellContents(
  tx: Transaction,
  cellPath: Path,
  root: string | undefined,
  isInline?: (t: string) => boolean,
  defaultParagraphType = 'paragraph'
): void {
  const cellNode = getNodeAtDoc(tx.getValue(), cellPath, root);
  if (!cellNode || !isElementNode(cellNode) || cellNode.children.length === 0) {
    return;
  }
  const hasBlockChildren = cellNode.children.some(
    (c) => isElementNode(c) && !isInlineTypeName(c.type, isInline)
  );
  if (hasBlockChildren) {
    tx.removeNodes(cellPath, 0, cellNode.children.length, root);
    const afterCell = getNodeAtDoc(tx.getValue(), cellPath, root);
    const insertAt =
      afterCell && isElementNode(afterCell) ? afterCell.children.length : 0;
    tx.insertNodes(
      cellPath,
      insertAt,
      [{ children: [{ text: '' }], type: defaultParagraphType }],
      root
    );
    return;
  }
  if (cellNode.children.length > 1) {
    tx.removeNodes(cellPath, 1, cellNode.children.length - 1, root);
  }
  const firstLeafPath = [...cellPath, 0];
  const firstLeaf = getNodeAtDoc(tx.getValue(), firstLeafPath, root);
  if (firstLeaf && isTextNode(firstLeaf) && firstLeaf.text.length > 0) {
    tx.deleteText(firstLeafPath, 0, firstLeaf.text.length, root);
  } else if (firstLeaf && isElementNode(firstLeaf)) {
    tx.removeNodes(cellPath, 0, 1, root);
    tx.insertNodes(cellPath, 0, [{ text: '' }], root);
  }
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
  let [from, to] =
    comparePoints(sel.anchor, sel.focus) <= 0
      ? [sel.anchor, sel.focus]
      : [sel.focus, sel.anchor];

  const getCurNode = (path: Path) => getNodeAtDoc(tx.getValue(), path, root);
  const isVoidBranch = (node: Descendant | null): boolean =>
    Boolean(node && isElementNode(node) && isVoidPred?.(node.type) === true);

  if (pathEquals(from.path, to.path)) {
    const len = to.offset - from.offset;
    const prevLeaf = getNodeAtDoc(tx.getValue(), from.path, root);
    const prevLen = prevLeaf && isTextNode(prevLeaf) ? prevLeaf.text.length : 0;
    if (len > 0) tx.deleteText(from.path, from.offset, len, root);
    if (mode === 'replace') {
      return from;
    }
    if (len > 0 && from.path.length >= 3) {
      const parentPath = from.path.slice(0, -1);
      const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
      if (
        parentNode &&
        isElementNode(parentNode) &&
        isInlineTypeName(parentNode.type, isInlinePred)
      ) {
        const blockPath = parentPath.slice(0, -1);
        const inlineIdx = parentPath.at(-1) ?? 0;
        const leafIdx = from.path.at(-1) ?? 0;
        const atStartEdge = from.offset === 0 && leafIdx === 0;
        const atEndEdge =
          to.offset >= prevLen && leafIdx === parentNode.children.length - 1;
        if (atStartEdge && atEndEdge && parentNode.children.length === 1) {
          return { offset: 0, path: from.path };
        }
        if (atStartEdge && inlineIdx > 0) {
          const prevSib = getNodeAtDoc(
            tx.getValue(),
            [...blockPath, inlineIdx - 1],
            root
          );
          if (prevSib && isTextNode(prevSib)) {
            return {
              offset: prevSib.text.length,
              path: [...blockPath, inlineIdx - 1],
            };
          }
        } else if (atEndEdge) {
          const nextSib = getNodeAtDoc(
            tx.getValue(),
            [...blockPath, inlineIdx + 1],
            root
          );
          if (nextSib && isTextNode(nextSib)) {
            return { offset: 0, path: [...blockPath, inlineIdx + 1] };
          }
        }
      }
    }
    return from;
  }

  const isCell =
    isCellPred ?? ((el: ElementNode) => TABLE_CELL_TYPES.has(el.type));
  const isGrid = isGridPred ?? ((el: ElementNode) => TABLE_TYPES.has(el.type));
  const fromCellPath = findEnclosingGridPath(getCurNode, from.path, isCell);
  const toCellPath = findEnclosingGridPath(getCurNode, to.path, isCell);
  if (fromCellPath && toCellPath && !pathEquals(fromCellPath, toCellPath)) {
    const fromTablePath = findEnclosingGridPath(
      getCurNode,
      fromCellPath,
      isGrid
    );
    const toTablePath = findEnclosingGridPath(getCurNode, toCellPath, isGrid);
    if (
      fromTablePath &&
      toTablePath &&
      pathEquals(fromTablePath, toTablePath)
    ) {
      const tableNode = getCurNode(fromTablePath);
      if (tableNode && isElementNode(tableNode)) {
        const allCells: Path[] = [];
        collectTableCellPaths(tableNode, fromTablePath, isCell, allCells);
        const startIdx = allCells.findIndex((p) => pathEquals(p, fromCellPath));
        const endIdx = allCells.findIndex((p) => pathEquals(p, toCellPath));
        if (startIdx !== -1 && endIdx >= startIdx) {
          const isCellCovered = (idx: number, cellPath: Path): boolean => {
            if (mode === 'replace') return true;
            if (idx > startIdx && idx < endIdx) return true;
            const cellNode = getCurNode(cellPath);
            if (!cellNode || !isElementNode(cellNode)) return false;
            if (idx === startIdx) {
              const cellStart: Point = {
                offset: 0,
                path: findFirstLeafPath(cellNode.children, cellPath),
              };
              return comparePoints(from, cellStart) <= 0;
            }
            if (idx === endIdx) {
              const cellEnd = findLastLeafPoint(cellNode, cellPath);
              return comparePoints(to, cellEnd) >= 0;
            }
            return false;
          };
          const endCovered = isCellCovered(endIdx, toCellPath);
          for (let i = endIdx; i >= startIdx; i -= 1) {
            const cellPath = allCells[i];
            if (!cellPath) continue;
            if (isCellCovered(i, cellPath)) {
              clearCellContents(
                tx,
                cellPath,
                root,
                isInlinePred,
                defaultParagraphType
              );
              continue;
            }
            const cellNode = getCurNode(cellPath);
            if (!cellNode || !isElementNode(cellNode)) continue;
            if (i === endIdx) {
              const cellStart: Point = {
                offset: 0,
                path: findFirstLeafPath(cellNode.children, cellPath),
              };
              if (comparePoints(cellStart, to) < 0) {
                deleteSelectedRange(
                  tx,
                  { anchor: cellStart, focus: to, kind: 'text' },
                  root,
                  isCell,
                  isGrid,
                  isInlinePred,
                  isVoidPred,
                  mode,
                  isIsolatingPred,
                  defaultParagraphType,
                  isSkippedHiddenPath,
                  rootPrefixLen,
                  isSuggesting
                );
              }
            } else if (i === startIdx) {
              const cellEnd = findLastLeafPoint(cellNode, cellPath);
              if (comparePoints(from, cellEnd) < 0) {
                deleteSelectedRange(
                  tx,
                  { anchor: from, focus: cellEnd, kind: 'text' },
                  root,
                  isCell,
                  isGrid,
                  isInlinePred,
                  isVoidPred,
                  mode,
                  isIsolatingPred,
                  defaultParagraphType,
                  isSkippedHiddenPath,
                  rootPrefixLen,
                  isSuggesting
                );
              }
            }
          }
          if (endCovered || mode === 'replace') {
            const endCell = getCurNode(toCellPath);
            if (
              endCell &&
              isElementNode(endCell) &&
              endCell.children.length > 0
            ) {
              const isTextOnlyEndCell = endCell.children.every(
                (c) =>
                  isTextNode(c) ||
                  (isElementNode(c) && isInlineTypeName(c.type, isInlinePred))
              );
              if (mode === 'delete' && isTextOnlyEndCell) {
                return from;
              }
              const lastIdx = endCell.children.length - 1;
              const lastChild = endCell.children[lastIdx];
              return {
                offset: 0,
                path:
                  lastChild && isElementNode(lastChild)
                    ? findFirstLeafPath(lastChild.children, [
                        ...toCellPath,
                        lastIdx,
                      ])
                    : [...toCellPath, lastIdx],
              };
            }
          }
          return from;
        }
      }
    }
  }

  // Unhang non-void block-start-to-later-block-start ranges (e.g. Shift+ArrowDown from
  // block start) so deleting does not swallow the untouched trailing block.
  if (
    !pathEquals(from.path, to.path) &&
    from.offset === 0 &&
    to.offset === 0 &&
    (to.path.at(-1) ?? 0) === 0
  ) {
    const valNow = tx.getValue();
    const rootChildren = root
      ? valNow.roots && Object.hasOwn(valNow.roots, root)
        ? valNow.roots[root]
        : []
      : valNow.children;
    const lastRootChild = rootChildren.at(-1);
    const docEndPt = lastRootChild
      ? findLastLeafPoint(lastRootChild, [rootChildren.length - 1])
      : null;
    const toIsDocEnd = docEndPt !== null && comparePoints(to, docEndPt) === 0;
    let fromInsideVoid = false;
    for (let d = 1; d < from.path.length; d += 1) {
      if (isVoidBranch(getCurNode(from.path.slice(0, d)))) {
        fromInsideVoid = true;
        break;
      }
    }
    let toInsideVoid = false;
    for (let d = 1; d < to.path.length; d += 1) {
      if (isVoidBranch(getCurNode(to.path.slice(0, d)))) {
        toInsideVoid = true;
        break;
      }
    }
    if (!fromInsideVoid && !toInsideVoid) {
      if (isSuggesting && mode === 'delete') {
        const fromParent = from.path.slice(0, -1);
        const toParent = to.path.slice(0, -1);
        if (!pathEquals(fromParent, toParent)) {
          tx.text.delete({
            at: {
              anchor: from,
              focus: to,
              ...(root !== undefined ? { root } : {}),
            },
            ...(root !== undefined ? { root } : {}),
          });
          const afterSel = tx.selection();
          if (afterSel?.kind === 'text') {
            return {
              offset: afterSel.anchor.offset,
              path: afterSel.anchor.path,
            };
          }
          return to;
        }
      }
      if (!toIsDocEnd) {
        let curPath = to.path;
        let prevPt: Point | null = null;
        while (curPath.length > 0) {
          const idx = curPath.at(-1) ?? 0;
          const parentP = curPath.slice(0, -1);
          if (idx > 0) {
            const prevSibPath = [...parentP, idx - 1];
            const prevSib = getCurNode(prevSibPath);
            if (prevSib) {
              prevPt = findLastLeafPoint(prevSib, prevSibPath);
              break;
            }
          }
          curPath = parentP;
        }
        if (prevPt && comparePoints(prevPt, from) > 0) {
          to = prevPt;
          if (pathEquals(from.path, to.path)) {
            const len = to.offset - from.offset;
            if (len > 0) tx.deleteText(from.path, from.offset, len, root);
            return from;
          }
        }
      }
    }
  }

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
  const lcaNodeBefore = lcaPath.length > 0 ? getCurNode(lcaPath) : null;
  const hadMultiChildContainer = Boolean(
    mode === 'delete' &&
    lcaNodeBefore &&
    isElementNode(lcaNodeBefore) &&
    lcaNodeBefore.children.length > 1 &&
    !isGrid(lcaNodeBefore) &&
    !isCell(lcaNodeBefore) &&
    !isInlineTypeName(lcaNodeBefore.type, isInlinePred) &&
    !isVoidBranch(lcaNodeBefore) &&
    !isIsolatingPred?.(lcaNodeBefore)
  );

  const fromBranchNode =
    fromBranchIdx !== undefined
      ? getCurNode([...lcaPath, fromBranchIdx])
      : null;
  const toBranchNode =
    toBranchIdx !== undefined ? getCurNode([...lcaPath, toBranchIdx]) : null;
  const fromIsVoid = isVoidBranch(fromBranchNode);
  const toIsVoid = isVoidBranch(toBranchNode);

  // Deleting from a void block A to the exact start of a later sibling block B
  // removes block A (and any intermediate blocks) directly without touching block B.
  if (
    mode === 'delete' &&
    fromIsVoid &&
    fromBranchIdx !== undefined &&
    toBranchIdx !== undefined &&
    toBranchIdx > fromBranchIdx &&
    from.offset === 0 &&
    to.offset === 0 &&
    !toIsVoid &&
    fromBranchNode &&
    isElementNode(fromBranchNode) &&
    !isInlineTypeName(fromBranchNode.type, isInlinePred) &&
    toBranchNode &&
    isElementNode(toBranchNode) &&
    !isInlineTypeName(toBranchNode.type, isInlinePred) &&
    pathEquals(
      from.path,
      findFirstLeafPath(fromBranchNode.children, [...lcaPath, fromBranchIdx])
    ) &&
    pathEquals(
      to.path,
      findFirstLeafPath(toBranchNode.children, [...lcaPath, toBranchIdx])
    )
  ) {
    const getLcaLen = (): number => {
      if (lcaPath.length === 0) {
        const val = tx.getValue();
        return (
          root
            ? val.roots && Object.hasOwn(val.roots, root)
              ? val.roots[root]
              : []
            : val.children
        ).length;
      }
      const pNode = getCurNode(lcaPath);
      return pNode && isElementNode(pNode) ? pNode.children.length : 0;
    };
    const lenBefore = getLcaLen();
    if (isSkippedHiddenPath) {
      for (let idx = toBranchIdx - 1; idx >= fromBranchIdx; idx -= 1) {
        if (!isSkippedHiddenPath([...lcaPath, idx])) {
          tx.removeNodes(lcaPath, idx, 1, root);
        }
      }
    } else {
      tx.removeNodes(lcaPath, fromBranchIdx, toBranchIdx - fromBranchIdx, root);
    }
    const lenAfter = getLcaLen();
    const removedCount = Math.max(0, lenBefore - lenAfter);
    const survivingToPath = [...lcaPath, toBranchIdx - removedCount];
    const survivingTo = getCurNode(survivingToPath);
    if (survivingTo && isElementNode(survivingTo)) {
      return {
        offset: 0,
        path: findFirstLeafPath(survivingTo.children, survivingToPath),
      };
    }
    return from;
  }

  // 1. Trim `to` leaf prefix and remove preceding siblings inside ancestors strictly below LCA.
  if (!toIsVoid) {
    if (to.offset > 0) tx.deleteText(to.path, 0, to.offset, root);
    for (let d = to.path.length - 1; d > lcaDepth; d -= 1) {
      if (to.path[d] > 0) {
        const ancPath = to.path.slice(0, d);
        if (isSkippedHiddenPath) {
          for (let idx = to.path[d] - 1; idx >= 0; idx -= 1) {
            if (!isSkippedHiddenPath([...ancPath, idx])) {
              tx.removeNodes(ancPath, idx, 1, root);
            }
          }
        } else {
          tx.removeNodes(ancPath, 0, to.path[d], root);
        }
      }
    }
  }

  // 2. Remove intermediate children of LCA strictly between fromBranchIdx and toBranchIdx.
  let skippedIntermediateCount = 0;
  if (toBranchIdx > fromBranchIdx + 1) {
    if (isSkippedHiddenPath) {
      for (let idx = toBranchIdx - 1; idx > fromBranchIdx; idx -= 1) {
        if (isSkippedHiddenPath([...lcaPath, idx])) {
          skippedIntermediateCount += 1;
        } else {
          tx.removeNodes(lcaPath, idx, 1, root);
        }
      }
    } else {
      tx.removeNodes(
        lcaPath,
        fromBranchIdx + 1,
        toBranchIdx - fromBranchIdx - 1,
        root
      );
    }
  }

  // 3. Remove trailing siblings inside ancestors of `from` strictly below LCA, then trim `from` leaf suffix.
  if (!fromIsVoid) {
    for (let d = from.path.length - 1; d > lcaDepth; d -= 1) {
      const parentPath = from.path.slice(0, d);
      const parentNode = getCurNode(parentPath);
      if (parentNode && isElementNode(parentNode)) {
        const trailing = parentNode.children.length - (from.path[d] + 1);
        if (trailing > 0) {
          if (isSkippedHiddenPath) {
            for (
              let idx = parentNode.children.length - 1;
              idx > from.path[d];
              idx -= 1
            ) {
              if (!isSkippedHiddenPath([...parentPath, idx])) {
                tx.removeNodes(parentPath, idx, 1, root);
              }
            }
          } else {
            tx.removeNodes(parentPath, from.path[d] + 1, trailing, root);
          }
        }
      }
    }
    const fromLeaf = getCurNode(from.path);
    if (
      fromLeaf &&
      isTextNode(fromLeaf) &&
      fromLeaf.text.length > from.offset
    ) {
      tx.deleteText(
        from.path,
        from.offset,
        fromLeaf.text.length - from.offset,
        root
      );
    }
  }

  // 4. Remove void endpoint branch(es) cleanly, or join compatible adjacent element branches under LCA.
  if (skippedIntermediateCount > 0) {
    return from;
  }
  const nextToBranchIdx = fromBranchIdx + 1;
  if (toIsVoid || fromIsVoid) {
    if (toIsVoid) {
      tx.removeNodes(lcaPath, nextToBranchIdx, 1, root);
    }
    if (fromIsVoid) {
      tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
      if (lcaPath.length === 0) {
        const val = tx.getValue();
        const rootNodes = root
          ? val.roots && Object.hasOwn(val.roots, root)
            ? val.roots[root]
            : []
          : val.children;
        if (rootNodes.length === 0) {
          tx.insertNodes(
            [],
            0,
            [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
          return { offset: 0, path: [0, 0] };
        }
      }
      const nextAtFrom = getCurNode([...lcaPath, fromBranchIdx]);
      if (nextAtFrom) {
        return {
          offset: 0,
          path: isElementNode(nextAtFrom)
            ? findFirstLeafPath(nextAtFrom.children, [
                ...lcaPath,
                fromBranchIdx,
              ])
            : [...lcaPath, fromBranchIdx],
        };
      }
      if (fromBranchIdx > 0) {
        const prevNode = getCurNode([...lcaPath, fromBranchIdx - 1]);
        if (prevNode) {
          return findLastLeafPoint(prevNode, [...lcaPath, fromBranchIdx - 1]);
        }
      }
    }
    return from;
  }

  const isEmptyBranch = (node: Descendant): boolean => {
    if (isTextNode(node)) return node.text.length === 0;
    if (isVoidPred?.(node.type) === true) return false;
    return node.children.length === 1 && isEmptyBranch(node.children[0]);
  };

  const leftBranch = getCurNode([...lcaPath, fromBranchIdx]);
  const rightBranch = getCurNode([...lcaPath, nextToBranchIdx]);
  if (
    leftBranch &&
    rightBranch &&
    isElementNode(leftBranch) &&
    isElementNode(rightBranch) &&
    canJoinElements(leftBranch, rightBranch, isInlinePred, isVoidPred)
  ) {
    const isProtectedRootPrefix =
      lcaPath.length === 0 &&
      (root === undefined || root === 'main') &&
      fromBranchIdx < rootPrefixLen;
    if (
      !isProtectedRootPrefix &&
      from.offset === 0 &&
      leftBranch.type !== rightBranch.type &&
      isEmptyBranch(leftBranch)
    ) {
      tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
      const nextAtFrom = getCurNode([...lcaPath, fromBranchIdx]);
      if (nextAtFrom) {
        return {
          offset: 0,
          path: isElementNode(nextAtFrom)
            ? findFirstLeafPath(nextAtFrom.children, [
                ...lcaPath,
                fromBranchIdx,
              ])
            : [...lcaPath, fromBranchIdx],
        };
      }
      return from;
    }
    const leftChildCountBeforeJoin = leftBranch.children.length;
    tx.joinNodes([...lcaPath, nextToBranchIdx], root);
    const joinedBranch = getCurNode([...lcaPath, fromBranchIdx]);
    if (
      joinedBranch &&
      isElementNode(joinedBranch) &&
      leftChildCountBeforeJoin > 0 &&
      leftChildCountBeforeJoin < joinedBranch.children.length
    ) {
      const leftLeaf = joinedBranch.children[leftChildCountBeforeJoin - 1];
      const rightLeaf = joinedBranch.children[leftChildCountBeforeJoin];
      if (
        leftLeaf &&
        rightLeaf &&
        isTextNode(leftLeaf) &&
        isTextNode(rightLeaf)
      ) {
        const joinedBranchPath = [...lcaPath, fromBranchIdx];
        if (sameTextLeafMarks(leftLeaf, rightLeaf)) {
          const leftPath = [...joinedBranchPath, leftChildCountBeforeJoin - 1];
          const mergeOff = leftLeaf.text.length;
          if (rightLeaf.text.length > 0) {
            tx.insertText(leftPath, mergeOff, rightLeaf.text, root);
          }
          tx.removeNodes(joinedBranchPath, leftChildCountBeforeJoin, 1, root);
        } else if (
          leftLeaf.text.length === 0 &&
          joinedBranch.children.length > 1
        ) {
          tx.removeNodes(
            joinedBranchPath,
            leftChildCountBeforeJoin - 1,
            1,
            root
          );
          if (
            pathEquals(from.path, [
              ...joinedBranchPath,
              leftChildCountBeforeJoin - 1,
            ])
          ) {
            from = {
              offset: 0,
              path: [...joinedBranchPath, leftChildCountBeforeJoin - 1],
            };
          }
        } else if (
          rightLeaf.text.length === 0 &&
          joinedBranch.children.length > 1
        ) {
          tx.removeNodes(joinedBranchPath, leftChildCountBeforeJoin, 1, root);
        }
      }
    }
  } else if (
    leftBranch &&
    rightBranch &&
    isTextNode(leftBranch) &&
    isTextNode(rightBranch)
  ) {
    const leftPath = [...lcaPath, fromBranchIdx];
    if (sameTextLeafMarks(leftBranch, rightBranch)) {
      const mergeOff = leftBranch.text.length;
      if (rightBranch.text.length > 0) {
        tx.insertText(leftPath, mergeOff, rightBranch.text, root);
      }
      tx.removeNodes(lcaPath, nextToBranchIdx, 1, root);
    } else if (leftBranch.text.length === 0 && rightBranch.text.length > 0) {
      const lcaAfter = getCurNode(lcaPath);
      if (lcaAfter && isElementNode(lcaAfter) && lcaAfter.children.length > 1) {
        tx.removeNodes(lcaPath, fromBranchIdx, 1, root);
        from = { offset: 0, path: leftPath };
      }
    } else if (rightBranch.text.length === 0 && leftBranch.text.length > 0) {
      const lcaAfter = getCurNode(lcaPath);
      if (lcaAfter && isElementNode(lcaAfter) && lcaAfter.children.length > 1) {
        tx.removeNodes(lcaPath, nextToBranchIdx, 1, root);
      }
    }
  }

  if (hadMultiChildContainer && lcaPath.length > 0) {
    const lcaAfter = getCurNode(lcaPath);
    if (lcaAfter && isElementNode(lcaAfter) && isEmptyBranch(lcaAfter)) {
      const containerParent = lcaPath.slice(0, -1);
      const containerIdx = lcaPath.at(-1) ?? 0;
      tx.removeNodes(containerParent, containerIdx, 1, root);
      tx.insertNodes(
        containerParent,
        containerIdx,
        [{ children: [{ text: '' }], type: defaultParagraphType }],
        root
      );
      return { offset: 0, path: [...lcaPath, 0] };
    }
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

type DomClipboardApi = {
  insertData?: (dataTransfer?: DataTransfer) => unknown;
  readSlice?: (dataTransfer?: Pick<DataTransfer, 'getData'> | null) => unknown;
  writeSelection?: (dataTransfer?: Pick<DataTransfer, 'setData'>) => unknown;
};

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
  const scheduleCaretReveal = () => {
    if (destroyed) return;
    const sel = editor.read.selection();
    const caretKey =
      sel && sel.kind === 'text'
        ? `${sel.focus.path.join('.')}:${sel.focus.offset}:${editor.getSession().epoch}`
        : '';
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
        const curSel = editor.read.selection();
        const curKey =
          curSel && curSel.kind === 'text'
            ? `${curSel.focus.path.join('.')}:${curSel.focus.offset}:${editor.getSession().epoch}`
            : '';
        if (curKey && curKey === lastRevealedCaretKey) return;
        lastRevealedCaretKey = curKey;
        ensureSelectionVisible(editable, options.scrollContainer, 24);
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
    programmaticExportGuard = true;
    if (programmaticExportTimer !== null) {
      clearTimeout(programmaticExportTimer);
    }
    programmaticExportTimer = setTimeout(() => {
      programmaticExportTimer = null;
      programmaticExportGuard = false;
    }, 0);
  };
  const hasEqualTextMarks = (a: TextNode, b: TextNode): boolean => {
    const aKeys = Object.keys(a).filter(
      (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
    );
    const bKeys = Object.keys(b).filter(
      (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
    );
    return (
      aKeys.length === bKeys.length && aKeys.every((k) => Object.is(a[k], b[k]))
    );
  };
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
  const isVoidType = (t: string) =>
    editor.kit.schema.isVoid(t) || VOID_BLOCK_TYPES.has(t);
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
    if (TABLE_TYPES.has(elType)) return 'grid';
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
  const isSuggestingModeActive = (): boolean => {
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode?: () => 'editing' | 'suggesting';
          readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
        }
      | undefined;
    if (authoredPort) {
      const authoredViewMode = authoredPort.getViewMode?.();
      if (authoredViewMode === 'accepted' || authoredViewMode === 'proposed') {
        return false;
      }
      return authoredPort.getMode?.() === 'suggesting';
    }
    const scopes = EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.();
    if (!scopes || scopes.length === 0) return false;
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      const scope = scopes[i];
      const rawAuthored = scope.rawOptions?.authored as
        | {
            readonly intent?: unknown;
            readonly mode?: unknown;
            readonly preview?: unknown;
            readonly proposeOnly?: unknown;
          }
        | undefined;
      if (
        scope.projectionMode === 'accepted' ||
        scope.projectionMode === 'proposed' ||
        rawAuthored?.preview === 'accepted' ||
        rawAuthored?.preview === 'proposed'
      ) {
        return false;
      }
      if (
        rawAuthored?.intent === 'propose' ||
        rawAuthored?.intent === 'suggest' ||
        scope.rawOptions?.writePolicy === 'propose-only' ||
        scope.rawOptions?.proposeOnly ||
        rawAuthored?.proposeOnly ||
        rawAuthored?.mode === 'propose-only'
      ) {
        return true;
      }
      if (rawAuthored?.intent === 'edit') return false;
    }
    return false;
  };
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
  const isNonInclusiveMark = (markKey: string): boolean => {
    const schema = editor.kit.schema as CompiledSchema & {
      readonly property?: (
        arg: string | { readonly key: string; readonly placement?: string }
      ) =>
        | { readonly lifecycle?: { readonly inclusive?: boolean } }
        | undefined;
    };
    const byObj = schema.property?.({ key: markKey, placement: 'text' });
    if (byObj?.lifecycle?.inclusive === false) return true;
    const byName = schema.property?.(markKey);
    if (byName?.lifecycle?.inclusive === false) return true;
    for (const entry of editor.kit.pluginsOrdered) {
      const spec = entry.handle.spec as unknown as Record<string, unknown>;
      const markSpec = (
        spec.schema as
          | {
              readonly mark?: {
                readonly inclusive?: boolean;
                readonly key?: string;
                readonly lifecycle?: { readonly inclusive?: boolean };
              };
            }
          | undefined
      )?.mark;
      if (!markSpec) continue;
      const mKey = markSpec.key ?? entry.handle.key;
      if (
        mKey === markKey &&
        (markSpec.inclusive === false ||
          markSpec.lifecycle?.inclusive === false)
      ) {
        return true;
      }
    }
    return false;
  };
  const getStrippedMarksAtLeafEnd = (
    leaf: TextNode
  ): {
    readonly hadNonInclusive: boolean;
    readonly keptMarks: Record<string, unknown>;
  } => {
    let hadNonInclusive = false;
    const keptMarks: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(leaf)) {
      if (k === 'text' || v === undefined || v === false) continue;
      if (isNonInclusiveMark(k)) {
        hadNonInclusive = true;
      } else {
        keptMarks[k] = v;
      }
    }
    return { hadNonInclusive, keptMarks };
  };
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
    editor.kit.schema.isVoid(el.type) || VOID_BLOCK_TYPES.has(el.type);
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
  const isPathInsideHiddenSkipBoundary = (path: Path): boolean => {
    if (path.length === 0) return false;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl) return false;
    const boundaryEls: HTMLElement[] = [];
    if (blockEl.hasAttribute('data-editor-dom-coverage-boundary')) {
      boundaryEls.push(blockEl);
    }
    for (const el of blockEl.querySelectorAll<HTMLElement>(
      '[data-editor-dom-coverage-boundary]'
    )) {
      boundaryEls.push(el);
    }
    for (const el of boundaryEls) {
      const selPolicy = el.getAttribute(
        'data-editor-dom-coverage-selection-policy'
      );
      if (selPolicy === 'materialize' || selPolicy === 'model') continue;
      const rawId = el.getAttribute('data-editor-dom-coverage-boundary') ?? '';
      const rangeMatch = /^boundary:([\d.]*):(\d+)-(\d+)$/.exec(rawId);
      if (rangeMatch) {
        const ownerPath =
          rangeMatch[1].length > 0 ? rangeMatch[1].split('.').map(Number) : [];
        const fromIdx = Number(rangeMatch[2]);
        const toIdx = Number(rangeMatch[3]);
        if (
          path.length > ownerPath.length &&
          ownerPath.every((seg, i) => path[i] === seg) &&
          path[ownerPath.length] >= fromIdx &&
          path[ownerPath.length] <= toIdx
        ) {
          return true;
        }
        continue;
      }
      const selfMatch = /^boundary:([\d.]+):self$/.exec(rawId);
      if (selfMatch) {
        const ownerPath = selfMatch[1].split('.').map(Number);
        if (
          path.length >= ownerPath.length &&
          ownerPath.every((seg, i) => path[i] === seg)
        ) {
          return true;
        }
      }
    }
    return false;
  };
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
  let keydownAdvPromise: Promise<InputKeydownAdvancedController | null> | null =
    null;
  const ensureKeydownAdv =
    (): Promise<InputKeydownAdvancedController | null> => {
      if (keydownAdv) return Promise.resolve(keydownAdv);
      if (!keydownAdvPromise) {
        keydownAdvPromise = import('./input-keydown-advanced')
          .then((mod) => {
            if (destroyed) return null;
            if (!keydownAdv) {
              keydownAdv = mod.createInputKeydownAdvancedController({
                ORIGIN_INSERT,
                clearNonTextDomSelection,
                codePointStep,
                commitCollapsedSelection,
                commitObjectNodeSelection,
                comparePoints,
                deleteRangeTx,
                deleteSelectionInTx,
                deleteTextTx,
                doc,
                editable,
                editor,
                findEnclosingTableCellPath,
                findEnclosingTablePath,
                findEnclosingVoidPath,
                findFirstLeafPath,
                findLastLeafPoint,
                findWordBackwardStart,
                fromDOMPoint,
                getActiveSelection,
                getActiveTextPoint,
                getBlock,
                getDefaultParagraphType,
                getDomSel,
                getMemberEdgePoint,
                getSelectionHintIdx,
                hasActiveProjectedViewSelection,
                hasCmdMw,
                hasEqualTextMarks,
                inEditable,
                insertParagraphAfterVoid,
                isForeign,
                isIgnoredNonTextComposition: () => ignoredNonTextComposition,
                isInlineTypeName,
                isObjectBlock,
                isPathInsideHiddenSkipBoundary,
                isPathInsidePrefix,
                isPointOrSelectionReadOnly,
                isReadOnly: () => readOnly,
                isRecentlyIgnoredNonTextComposition: () =>
                  recentlyIgnoredNonTextComposition,
                isSchemaInline,
                isSetRoot,
                isTableCellNode,
                isTableRowNode,
                isTextOnlyCellNode,
                isVoidBlock,
                markBeforeInputHandled,
                nextSiblingPath,
                performInsertLineBreak,
                ps,
                readNode,
                resolveBlockPathForPoint,
                root,
                runCmdMwInTx,
                runTx,
                scheduleCaretReveal,
                slotView,
                syncSelectionToDOM,
                clearAndroidCtrlState,
                compLease,
                getCachedDomSel: () => ({
                  aNode: selAnchorNode,
                  aOff: selAnchorOffset,
                  fNode: selFocusNode,
                  fOff: selFocusOffset,
                }),
                getPendingAndroidCtrlDelete: () => pendingAndroidCtrlDelete,
                handleCharDelete,
                hasExternalTextHeldSelection,
                hasUnmountedVirtualizedSelection,
                isAndroid,
                isInsideNestedEditorRoot,
                onSelectionChange,
                setCachedDomSel,
                shouldGuardProjectedSelection,
                withRoot,
              });
            }
            return keydownAdv;
          })
          .catch(() => {
            keydownAdvPromise = null;
            return null;
          });
      }
      return keydownAdvPromise;
    };
  const deleteVoidPaths = (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ): boolean => {
    if (keydownAdv) return keydownAdv.deleteVoidPaths(paths, forward, origin);
    void ensureKeydownAdv();
    return false;
  };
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
    const win = doc.defaultView;
    if (!win) return;
    const caretRect = getCaretViewportRect(editable);
    if (!caretRect) return;
    const vv = win.visualViewport;
    const vvTop = vv ? vv.offsetTop : 0;
    const vvHeight = vv ? vv.height : win.innerHeight;
    if (vvHeight <= 0) return;
    const vvBottom = vvTop + vvHeight;
    const effMargin = Math.min(
      marginPx,
      Math.max(0, (vvHeight - caretRect.height) / 2)
    );
    let remaining = 0;
    if (caretRect.bottom > vvBottom - effMargin) {
      remaining = caretRect.bottom - (vvBottom - effMargin);
    } else if (caretRect.top < vvTop + effMargin) {
      remaining = caretRect.top - (vvTop + effMargin);
    }
    if (Math.abs(remaining) < 1) return;

    const scrollIfScrollable = (el: HTMLElement): void => {
      if (el.scrollHeight <= el.clientHeight + 1) return;
      const ov =
        typeof win.getComputedStyle === 'function'
          ? win.getComputedStyle(el).overflowY
          : '';
      if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') return;
      const before = el.scrollTop;
      el.scrollTop = before + remaining;
      remaining -= el.scrollTop - before;
    };

    let cur: HTMLElement | null =
      options.scrollContainer && options.scrollContainer !== editable
        ? options.scrollContainer
        : editable.parentElement;
    while (
      cur &&
      cur !== doc.body &&
      cur !== doc.documentElement &&
      Math.abs(remaining) >= 1
    ) {
      scrollIfScrollable(cur);
      cur = cur.parentElement;
    }
    if (Math.abs(remaining) >= 1) scrollIfScrollable(editable);
    if (Math.abs(remaining) >= 1 && typeof win.scrollBy === 'function') {
      win.scrollBy(0, remaining);
    }
  };

  const maybeScrollForSoftKeyboard = (): void => {
    const win = doc.defaultView;
    const vv = win?.visualViewport;
    if (vv && win && vv.height > 0 && vv.height < win.innerHeight - 40) {
      scrollCaretIntoVisualViewport(16);
    }
  };

  const findContentRootOwner = (
    targetRoot: string
  ): { readonly ownerType: string; readonly slot: string } | null => {
    const scanNodes = (
      nodes: readonly Descendant[]
    ): { readonly ownerType: string; readonly slot: string } | null => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        const cr = (n as { readonly childRoots?: unknown }).childRoots;
        if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
          for (const [slot, rootName] of Object.entries(
            cr as Record<string, unknown>
          )) {
            if (rootName === targetRoot) {
              return { ownerType: n.type, slot };
            }
          }
        }
        if (n.children.length > 0) {
          const nested = scanNodes(n.children);
          if (nested) return nested;
        }
      }
      return null;
    };
    const docVal = editor.read.value();
    const inMain = scanNodes(docVal.children);
    if (inMain) return inMain;
    if (docVal.roots) {
      for (const rootList of Object.values(docVal.roots)) {
        if (!Array.isArray(rootList)) continue;
        const found = scanNodes(rootList);
        if (found) return found;
      }
    }
    return null;
  };

  const isSetRoot = (): boolean => {
    if (root === undefined) return false;
    if (getAttr(editable, 'data-editor-root-structure') === 'set') return true;
    const owner = findContentRootOwner(root);
    if (!owner) return false;
    const isSlotSet = (cr: unknown): boolean => {
      if (!cr || typeof cr !== 'object' || Array.isArray(cr)) return false;
      const slotSpec = (cr as Record<string, unknown>)[owner.slot];
      if (!slotSpec || typeof slotSpec !== 'object') return false;
      const { structure } = slotSpec as { readonly structure?: unknown };
      return Boolean(
        structure &&
        typeof structure === 'object' &&
        (structure as { readonly kind?: unknown }).kind === 'set'
      );
    };
    const elDef = editor.kit.schema.element(owner.ownerType);
    if (isSlotSet(elDef?.contentRoots)) return true;
    if (
      isSlotSet(editor.kit.schema.getElementContentRoots?.(owner.ownerType))
    ) {
      return true;
    }
    for (const entry of editor.kit.pluginsOrdered) {
      const rawSchema = entry.handle.spec.schema as
        | {
            readonly elements?: Record<
              string,
              { readonly contentRoots?: unknown }
            >;
          }
        | undefined;
      if (
        rawSchema?.elements &&
        Object.hasOwn(rawSchema.elements, owner.ownerType) &&
        isSlotSet(rawSchema.elements[owner.ownerType]?.contentRoots)
      ) {
        return true;
      }
    }
    return false;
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

  const hasAnyActiveTextMark = (leaf: TextNode): boolean => {
    for (const [k, v] of Object.entries(leaf)) {
      if (k !== 'text' && v !== undefined && v !== false) return true;
    }
    return false;
  };

  const findInlineLinkEndExit = (
    docVal: ReturnType<Transaction['getValue']>,
    pt: Point
  ): {
    readonly afterLinkPath: Path;
    readonly linkIdx: number;
    readonly parentPath: Path;
  } | null => {
    if (
      !editor.kit.pluginsByKey.has('link') &&
      !editor.kit.pluginsByKey.has('a')
    ) {
      return null;
    }
    if (pt.path.length < 3) return null;
    const leaf = getNodeAtDoc(docVal, pt.path, root);
    if (!leaf || !isTextNode(leaf) || leaf.text.length === 0) return null;
    if (pt.offset !== leaf.text.length) return null;
    for (let depth = pt.path.length - 1; depth >= 2; depth -= 1) {
      const ancestorPath = pt.path.slice(0, depth);
      const ancestor = getNodeAtDoc(docVal, ancestorPath, root);
      if (!ancestor || !isElementNode(ancestor)) return null;
      const lastInAncestor = findLastLeafPoint(ancestor, ancestorPath);
      if (!pathEquals(lastInAncestor.path, pt.path)) return null;
      if (ancestor.type === 'link' || ancestor.type === 'a') {
        const parentPath = ancestorPath.slice(0, -1);
        const linkIdx = ancestorPath.at(-1) ?? 0;
        return {
          afterLinkPath: [...parentPath, linkIdx + 1],
          linkIdx,
          parentPath,
        };
      }
      if (!isInlineTypeName(ancestor.type, isSchemaInline)) return null;
    }
    return null;
  };

  const insertTextExitingInlineLink = (
    tx: Transaction,
    pt: Point,
    text: string
  ): Point | null => {
    const exit = findInlineLinkEndExit(tx.getValue(), pt);
    if (!exit) return null;
    const nextSib = getNodeAtDoc(tx.getValue(), exit.afterLinkPath, root);
    if (nextSib && isTextNode(nextSib) && !hasAnyActiveTextMark(nextSib)) {
      tx.insertText(exit.afterLinkPath, 0, text, root);
    } else if (nextSib && isTextNode(nextSib) && nextSib.text.length === 0) {
      const clearPatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(nextSib)) {
        if (k !== 'text' && v !== undefined && v !== false) {
          clearPatch[k] = undefined;
        }
      }
      if (Object.keys(clearPatch).length > 0) {
        tx.setLeafMarks(exit.afterLinkPath, clearPatch, root);
      }
      tx.insertText(exit.afterLinkPath, 0, text, root);
    } else {
      tx.insertNodes(exit.parentPath, exit.linkIdx + 1, [{ text }], root);
    }
    tx.setStoredMarks(null);
    const caretAfter: Point = { offset: text.length, path: exit.afterLinkPath };
    commitCollapsedSelection(tx, caretAfter);
    return caretAfter;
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
          const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
          if (
            leaf &&
            isTextNode(leaf) &&
            leaf.text.length > 0 &&
            pt.offset === leaf.text.length
          ) {
            const { hadNonInclusive, keptMarks } =
              getStrippedMarksAtLeafEnd(leaf);
            if (hadNonInclusive) {
              const parentPath = pt.path.slice(0, -1);
              const leafIdx = pt.path.at(-1) ?? 0;
              const nextLeafPath = [...parentPath, leafIdx + 1];
              const nextSib = getNodeAtDoc(tx.getValue(), nextLeafPath, root);
              const probeLeaf = {
                ...keptMarks,
                text: '',
              } as unknown as TextNode;
              if (
                nextSib &&
                isTextNode(nextSib) &&
                sameTextMarks(nextSib, probeLeaf)
              ) {
                tx.insertText(nextLeafPath, 0, text, root);
              } else {
                tx.insertNodes(
                  parentPath,
                  leafIdx + 1,
                  [{ ...keptMarks, text }],
                  root
                );
              }
              caretAfter = { offset: text.length, path: nextLeafPath };
              commitCollapsedSelection(tx, caretAfter);
              return;
            }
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
    const wasCrossCell = isCrossCellSelection(sel);
    runTx((tx) => {
      const valBefore = tx.getValue();
      const rootNodesBefore = root
        ? valBefore.roots && Object.hasOwn(valBefore.roots, root)
          ? valBefore.roots[root]
          : []
        : valBefore.children;
      let wasWholeRoot = false;
      if (rootNodesBefore.length > 0) {
        const firstTop = rootNodesBefore[0];
        if (
          isElementNode(firstTop) &&
          !isVoidBlock(firstTop) &&
          !isTableGridNode(firstTop)
        ) {
          const [fromPt, toPt] =
            comparePoints(sel.anchor, sel.focus) <= 0
              ? [sel.anchor, sel.focus]
              : [sel.focus, sel.anchor];
          const firstPath = findFirstLeafPath(firstTop.children, [0]);
          const lastTopIdx = rootNodesBefore.length - 1;
          const lastPt = findLastLeafPoint(rootNodesBefore[lastTopIdx], [
            lastTopIdx,
          ]);
          if (
            pathCompare(fromPt.path, firstPath) === 0 &&
            fromPt.offset === 0 &&
            pathCompare(toPt.path, lastPt.path) === 0 &&
            toPt.offset >= lastPt.offset
          ) {
            wasWholeRoot = true;
          }
        }
      }
      let nextPt = deleteSelectionInTx(tx, sel);
      if (origin === 'clipboard:cut' || origin === 'input:deleteByCut') {
        const parentPath = nextPt.path.slice(0, -1);
        const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
        if (
          parentNode &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, isSchemaInline) &&
          !isVoidBlock(parentNode) &&
          !isReadOnlyElement(parentNode) &&
          parentPath.length >= 2 &&
          parentNode.children.every((c) => isTextNode(c) && c.text.length === 0)
        ) {
          const enclosingPath = parentPath.slice(0, -1);
          const inlineIdx = parentPath.at(-1) ?? 0;
          tx.removeNodes(enclosingPath, inlineIdx, 1, root);
          const afterBlock = getNodeAtDoc(tx.getValue(), enclosingPath, root);
          if (afterBlock && isElementNode(afterBlock)) {
            const prevIdx = inlineIdx - 1;
            const prevSib =
              prevIdx >= 0 ? afterBlock.children[prevIdx] : undefined;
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
              nextPt = { offset: mergeOff, path: [...enclosingPath, prevIdx] };
            } else if (prevSib && isTextNode(prevSib)) {
              nextPt = {
                offset: prevSib.text.length,
                path: [...enclosingPath, prevIdx],
              };
            } else if (nextSib && isTextNode(nextSib)) {
              nextPt = { offset: 0, path: [...enclosingPath, inlineIdx] };
            } else {
              nextPt = {
                offset: 0,
                path: findFirstLeafPath(afterBlock.children, enclosingPath),
              };
            }
          }
        }
      }
      const cleaned = cleanupEmptiedLeaf(tx, nextPt.path);
      if (cleaned) {
        nextPt = cleaned.point;
      }
      let resetWholeRootBlock = false;
      if (wasWholeRoot) {
        const valAfter = tx.getValue();
        const rootNodesAfter = root
          ? valAfter.roots && Object.hasOwn(valAfter.roots, root)
            ? valAfter.roots[root]
            : []
          : valAfter.children;
        if (rootNodesAfter.length === 1) {
          while (true) {
            const top = getNodeAtDoc(tx.getValue(), [0], root);
            if (
              !top ||
              !isElementNode(top) ||
              isVoidBlock(top) ||
              isTableGridNode(top) ||
              top.children.length !== 1 ||
              !isElementNode(top.children[0]) ||
              isInlineTypeName(top.children[0].type, isSchemaInline) ||
              isVoidBlock(top.children[0])
            ) {
              break;
            }
            tx.nodes.unwrap({ at: [0], ...(root ? { root } : {}) });
            resetWholeRootBlock = true;
          }
          const kept = getNodeAtDoc(tx.getValue(), [0], root);
          if (
            kept &&
            isElementNode(kept) &&
            !isVoidBlock(kept) &&
            !isTableGridNode(kept) &&
            kept.children.every((c) => isTextNode(c) && c.text.length === 0)
          ) {
            const defaultType = getDefaultParagraphType();
            const patch: Record<string, unknown> = {};
            if (kept.type !== defaultType) {
              patch.type = defaultType;
            }
            for (const k of Object.keys(kept)) {
              if (k !== 'children' && k !== 'id' && k !== 'type') {
                patch[k] = undefined;
              }
            }
            if (Object.keys(patch).length > 0) {
              tx.setNodeProps([0], patch, root);
              resetWholeRootBlock = true;
            }
            nextPt = { offset: 0, path: [0, 0] };
          }
        }
      }
      commitCollapsedSelection(tx, nextPt);
      if (
        cleaned?.marks &&
        !(wasWholeRoot && (rootNodesBefore.length > 1 || resetWholeRootBlock))
      ) {
        tx.setStoredMarks(cleaned.marks);
      }
    }, origin);
    if (wasCrossCell) {
      setCachedDomSel(null, 0, null, 0);
      syncSelectionToDOM(undefined, true);
    }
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
        if (domSelFast) {
          let matchesFast = false;
          const r =
            domSelFast.rangeCount === 1
              ? readDOMSelectionRange(domSelFast)
              : null;
          if (r) {
            matchesFast =
              r.collapsed &&
              r.startContainer === selAnchorNode &&
              r.startOffset === selAnchorOffset;
          } else {
            matchesFast =
              domSelFast.isCollapsed &&
              domSelFast.anchorNode === selAnchorNode &&
              domSelFast.anchorOffset === selAnchorOffset;
          }
          if (matchesFast) {
            const curSess = editor.getSession();
            lastSyncedSession = curSess;
            lastSyncedEpoch = curSess.epoch;
            lastSyncedSelectionRef = curSel;
            return;
          }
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
          let matchesFast = false;
          const r =
            selAnchorNode === selFocusNode && selAnchorOffset === selFocusOffset
              ? readDOMSelectionRange(domSelFast)
              : null;
          if (r) {
            matchesFast =
              r.collapsed &&
              r.startContainer === selAnchorNode &&
              r.startOffset === selAnchorOffset;
          } else {
            matchesFast =
              domSelFast.anchorNode === selAnchorNode &&
              domSelFast.anchorOffset === selAnchorOffset &&
              domSelFast.focusNode === selFocusNode &&
              domSelFast.focusOffset === selFocusOffset;
          }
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
      const domSel = getDomSel();
      const domInThisRoot = Boolean(
        domSel &&
        ((domSel.anchorNode &&
          inEditable(domSel.anchorNode) &&
          !isInsideNestedEditorRoot(editable, domSel.anchorNode)) ||
          (domSel.focusNode &&
            inEditable(domSel.focusNode) &&
            !isInsideNestedEditorRoot(editable, domSel.focusNode)))
      );
      const rawSelRoot = (rawSel as { readonly root?: string }).root;
      const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      if (normRawSelRoot === root) {
        ps.focusNonTextGuardUntil = Math.max(
          ps.focusNonTextGuardUntil,
          performance.now() + 150
        );
      }
      if (
        (normRawSelRoot === root || domInThisRoot) &&
        domSel &&
        domInThisRoot
      ) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
      }
      if (rawSel.kind === 'node' || rawSel.kind === 'grid') {
        if (ps.pointerUpSelectionSyncTimer !== null) {
          clearTimeout(ps.pointerUpSelectionSyncTimer);
          ps.pointerUpSelectionSyncTimer = null;
        }
        ps.pointerUpSelectionSync = false;
        ps.allowVirtualizedPointerUp = false;
      }
      if (rawSel.kind === 'node' && normRawSelRoot === root) {
        const focusEl = resolveNodeSelectionFocusTarget(nodeSelectionFocus);
        const activeEl = getEditableActiveElement();
        const hasExternalFocus = Boolean(
          doc.hasFocus?.() &&
          activeEl &&
          activeEl !== doc.body &&
          activeEl !== doc.documentElement &&
          !editable.contains(activeEl) &&
          activeEl !== focusEl
        );
        if (
          focusEl &&
          focusEl.isConnected &&
          activeEl !== focusEl &&
          !hasExternalFocus &&
          !hasActiveDragSession(doc)
        ) {
          lastInteractedEditable = editable;
          focusEl.focus({ preventScroll: true });
        }
        const postFocusSel = getDomSel();
        if (
          postFocusSel &&
          postFocusSel.rangeCount > 0 &&
          ((postFocusSel.anchorNode &&
            inEditable(postFocusSel.anchorNode) &&
            !isInsideNestedEditorRoot(editable, postFocusSel.anchorNode)) ||
            (postFocusSel.focusNode &&
              inEditable(postFocusSel.focusNode) &&
              !isInsideNestedEditorRoot(editable, postFocusSel.focusNode)))
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(postFocusSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      } else if (rawSel.kind === 'grid' && normRawSelRoot === root) {
        const activeEl = getEditableActiveElement();
        const hasExternalFocus = Boolean(
          doc.hasFocus?.() &&
          activeEl &&
          activeEl !== doc.body &&
          activeEl !== doc.documentElement &&
          !editable.contains(activeEl)
        );
        if (
          editable.isConnected &&
          activeEl !== editable &&
          !hasExternalFocus &&
          !hasActiveDragSession(doc) &&
          (!activeEl ||
            (!editable.contains(activeEl) &&
              !FORM_TAGS.has(activeEl.tagName) &&
              activeEl.getAttribute('contenteditable') !== 'true'))
        ) {
          lastInteractedEditable = editable;
          editable.focus({ preventScroll: true });
        }
        const postFocusSel = getDomSel();
        if (
          postFocusSel &&
          postFocusSel.rangeCount > 0 &&
          ((postFocusSel.anchorNode &&
            inEditable(postFocusSel.anchorNode) &&
            !isInsideNestedEditorRoot(editable, postFocusSel.anchorNode)) ||
            (postFocusSel.focusNode &&
              inEditable(postFocusSel.focusNode) &&
              !isInsideNestedEditorRoot(editable, postFocusSel.focusNode)))
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(postFocusSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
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
    const rawAnchorDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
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
      let matchesFast = false;
      const r = collapsedSel ? readDOMSelectionRange(domSel) : null;
      if (r) {
        matchesFast =
          r.collapsed &&
          r.startContainer === anchorDom[0] &&
          r.startOffset === anchorDom[1];
      } else {
        matchesFast =
          domSel.anchorNode === anchorDom[0] &&
          domSel.anchorOffset === anchorDom[1] &&
          domSel.focusNode === focusDom[0] &&
          domSel.focusOffset === focusDom[1];
      }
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
        const r =
          collapsedSel && domSel.rangeCount === 1
            ? readDOMSelectionRange(domSel)
            : null;
        if (r) {
          postWriteMatches =
            r.collapsed &&
            r.startContainer === anchorDom[0] &&
            r.startOffset === anchorDom[1];
        } else {
          postWriteMatches =
            domSel.anchorNode === anchorDom[0] &&
            domSel.anchorOffset === anchorDom[1];
        }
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
  const selectionClaims = {
    captureUnclaimedPress: (
      resolveModelSelection: (points: DOMSelectionPoints) => Selection | null
    ): boolean => {
      if (realSelectionClaims) {
        return realSelectionClaims.captureUnclaimedPress(resolveModelSelection);
      }
      if (hasPeerViews(editor)) ensureSelectionClaims();
      return false;
    },
    decide: (
      resolveModelSelection: () => Selection | null
    ): ViewSelectionImportDecision => {
      if (realSelectionClaims) {
        return realSelectionClaims.decide(resolveModelSelection);
      }
      if (hasPeerViews(editor)) ensureSelectionClaims();
      return LONE_CLAIM_DECISION;
    },
    destroy: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.destroy();
        realSelectionClaims = null;
      } else {
        forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
      }
    },
    ensureAttached: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.ensureAttached();
      } else if (hasPeerViews(editor)) {
        ensureSelectionClaims();
      }
    },
    isPointerPressed: (): boolean =>
      realSelectionClaims ? realSelectionClaims.isPointerPressed() : false,
    observeSelection: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.observeSelection();
      } else if (hasPeerViews(editor)) {
        ensureSelectionClaims();
      }
    },
    onMouseDown: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.onMouseDown();
      } else if (hasPeerViews(editor)) {
        ensureSelectionClaims();
      }
    },
    onOwnCaretPreserved: (): void => {
      realSelectionClaims?.onOwnCaretPreserved();
    },
    onPointerDown: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.onPointerDown();
      } else if (hasPeerViews(editor)) {
        ensureSelectionClaims();
      }
    },
    openKeyGesture: (): void => {
      if (realSelectionClaims) {
        realSelectionClaims.openKeyGesture();
      } else if (hasPeerViews(editor)) {
        ensureSelectionClaims();
      }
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
    if (compLease.active || ps.suppressSelectionSync) return;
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
      if (
        domSelCheck &&
        (domSelCheck.anchorNode !== selAnchorNode ||
          domSelCheck.anchorOffset !== selAnchorOffset ||
          domSelCheck.focusNode !== selFocusNode ||
          domSelCheck.focusOffset !== selFocusOffset)
      ) {
        syncSelectionToDOM(undefined, true);
      }
      return;
    }
    const domSel = getDomSel();
    if (
      domSel &&
      !ps.pointerDownInEditable &&
      !ps.pointerDownInDoc &&
      selAnchorNode !== null &&
      domSel.anchorNode === selAnchorNode &&
      domSel.anchorOffset === selAnchorOffset &&
      domSel.focusNode === selFocusNode &&
      domSel.focusOffset === selFocusOffset
    ) {
      return;
    }
    if (
      ps.pendingKeyNavClamp !== null &&
      !ps.pointerDownInDoc &&
      isSetRoot() &&
      domSel?.anchorNode &&
      domSel.focusNode &&
      (!inEditable(domSel.anchorNode) || !inEditable(domSel.focusNode))
    ) {
      const clamp = ps.pendingKeyNavClamp;
      ps.pendingKeyNavClamp = null;
      const targetNode = inEditable(domSel.focusNode)
        ? domSel.anchorNode
        : domSel.focusNode;
      const pos = editable.compareDocumentPosition(targetNode);
      const movedBefore = Boolean(pos & 2);
      const edgePt = getMemberEdgePoint(clamp.memberIdx, !movedBefore);
      if (edgePt) {
        applyClampedSelection(clamp.shiftKey ? clamp.anchor : edgePt, edgePt);
      }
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

    if (editable.hasAttribute('data-editor-marquee-active')) {
      ps.sawMarqueeDuringPointer = true;
      const rawMarqueeSel = editor.read.selection();
      if (rawMarqueeSel && rawMarqueeSel.kind !== 'text') {
        const rawSelRoot = (rawMarqueeSel as { readonly root?: string }).root;
        const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
        if (normRawSelRoot === root) {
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

    const rawSelNow = editor.read.selection();
    if (
      rawSelNow &&
      rawSelNow.kind !== 'text' &&
      rawEvent?.isTrusted !== false &&
      ((!ps.pointerDownInEditable &&
        !ps.touchPointerDownInEditable &&
        !ps.pointerUpSelectionSync) ||
        ps.pointerDownSelectedObject) &&
      (domSel.isCollapsed ||
        ps.pointerDownSelectedObject ||
        (rawSelNow.kind === 'grid' && !ps.pointerDownInDoc))
    ) {
      const rawSelRoot = (rawSelNow as { readonly root?: string }).root;
      const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      if (normRawSelRoot === root) {
        ps.suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          ps.suppressSelectionSync = false;
        }
        return;
      }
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

    const nestedFocusRoot = isInsideNestedEditorRoot(
      editable,
      domSel.focusNode
    );
    if (nestedFocusRoot) {
      const nestedBlockEl = findEnclosingBlockEl(
        editable,
        nestedFocusRoot,
        hintIdx
      );
      if (nestedBlockEl && typeof nestedBlockEl.__edBlockIdx === 'number') {
        const nestedIdx = nestedBlockEl.__edBlockIdx;
        const nestedBlock = getBlock(nestedIdx);
        let clampedFocus: Point | null = null;
        if (
          nestedBlock &&
          isElementNode(nestedBlock) &&
          isVoidBlock(nestedBlock) &&
          !isInlineTypeName(nestedBlock.type, isSchemaInline)
        ) {
          clampedFocus = {
            offset: 0,
            path: findFirstLeafPath(nestedBlock.children, [nestedIdx]),
          };
        } else {
          const totalBlocks = editor.read.blockCount(root);
          if (anchor.path[0] < nestedIdx) {
            clampedFocus =
              nestedIdx + 1 < totalBlocks
                ? getMemberEdgePoint(nestedIdx + 1, false)
                : getMemberEdgePoint(anchor.path[0], true);
          } else if (anchor.path[0] > nestedIdx) {
            clampedFocus =
              nestedIdx - 1 >= 0
                ? getMemberEdgePoint(nestedIdx - 1, true)
                : getMemberEdgePoint(anchor.path[0], false);
          }
        }
        if (clampedFocus) {
          applyClampedSelection(anchor, clampedFocus);
          return;
        }
      }
      return;
    }

    const focus = inEditable(domSel.focusNode)
      ? resolveDOMSelectionPoint(
          domSel.focusNode,
          domSel.focusOffset,
          anchor.path[0] ?? hintIdx,
          domSel.isCollapsed
        )
      : null;

    if (isSetRoot()) {
      if (ps.pendingKeyNavClamp !== null && !ps.pointerDownInDoc) {
        const clamp = ps.pendingKeyNavClamp;
        ps.pendingKeyNavClamp = null;
        if (
          !focus ||
          anchor.path[0] !== clamp.memberIdx ||
          focus.path[0] !== clamp.memberIdx
        ) {
          const movedBefore = focus
            ? focus.path[0] < clamp.memberIdx
            : anchor.path[0] !== clamp.memberIdx
              ? anchor.path[0] < clamp.memberIdx
              : Boolean(
                  domSel.anchorNode.compareDocumentPosition(domSel.focusNode) &
                  2
                );
          const edgePt = getMemberEdgePoint(clamp.memberIdx, !movedBefore);
          if (edgePt) {
            applyClampedSelection(
              clamp.shiftKey ? clamp.anchor : edgePt,
              edgePt
            );
            return;
          }
        }
      }
      const memberIdx =
        ps.pointerDownInEditable && ps.pointerAnchorMemberIdx !== null
          ? ps.pointerAnchorMemberIdx
          : anchor.path[0];
      if (!focus) {
        const draggedBefore = Boolean(
          domSel.anchorNode.compareDocumentPosition(domSel.focusNode) & 2
        );
        const edgePt = getMemberEdgePoint(memberIdx, !draggedBefore);
        if (edgePt) {
          applyClampedSelection(anchor, edgePt);
        }
        return;
      }
      if (anchor.path[0] !== memberIdx || focus.path[0] !== memberIdx) {
        if (anchor.path[0] === memberIdx) {
          const draggedBefore = focus.path[0] < memberIdx;
          const edgePt = getMemberEdgePoint(memberIdx, !draggedBefore);
          if (edgePt) {
            applyClampedSelection(anchor, edgePt);
          }
          return;
        }
        if (focus.path[0] === memberIdx) {
          const draggedBefore = anchor.path[0] < memberIdx;
          const edgePt = getMemberEdgePoint(memberIdx, !draggedBefore);
          if (edgePt) {
            applyClampedSelection(edgePt, focus);
          }
          return;
        }
      }
    }

    if (!focus) return;

    let resolvedFocus = focus;
    if (
      !domSel.isCollapsed &&
      comparePoints(anchor, resolvedFocus) < 0 &&
      resolvedFocus.path.length >= 3 &&
      (ps.pointerDownInEditable || ps.pointerUpSelectionSync) &&
      ps.hasDragClientPos
    ) {
      const inlinePath = resolvedFocus.path.slice(0, -1);
      const inlineNode = readNode(inlinePath);
      const leafIdx = resolvedFocus.path.at(-1) ?? 0;
      const focusLeaf = readNode(resolvedFocus.path);
      if (
        inlineNode &&
        isElementNode(inlineNode) &&
        isInlineTypeName(inlineNode.type, isSchemaInline) &&
        leafIdx === inlineNode.children.length - 1 &&
        focusLeaf &&
        isTextNode(focusLeaf) &&
        resolvedFocus.offset >= focusLeaf.text.length
      ) {
        const blockPath = inlinePath.slice(0, -1);
        const inlineIdx = inlinePath.at(-1) ?? 0;
        const trailingSibPath = [...blockPath, inlineIdx + 1];
        const trailingSib = readNode(trailingSibPath);
        if (trailingSib && isTextNode(trailingSib)) {
          const focusEl =
            domSel.focusNode.nodeType === 1
              ? (domSel.focusNode as HTMLElement)
              : domSel.focusNode.parentElement;
          const inlineDomEl =
            focusEl?.closest<HTMLElement>(
              '[data-editor-node="element"], [data-editor-widget="element"], a'
            ) ?? null;
          const rects = inlineDomEl?.getClientRects?.();
          const lastRect =
            rects && rects.length > 0
              ? rects.item(rects.length - 1)
              : inlineDomEl?.getBoundingClientRect?.();
          if (
            lastRect &&
            lastRect.width > 0 &&
            (ps.lastDragClientY > lastRect.bottom ||
              (ps.lastDragClientY >= lastRect.top - 4 &&
                ps.lastDragClientY <= lastRect.bottom + 4 &&
                ps.lastDragClientX >= lastRect.right))
          ) {
            resolvedFocus = withRoot({ offset: 0, path: trailingSibPath });
          }
        }
      }
    }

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
    let startedWithStartTx = false;
    if (event.isTrusted && !readOnly) {
      const activeSel = getActiveSelection();
      if (
        activeSel &&
        !isCollapsedSelection(activeSel) &&
        !pathEquals(activeSel.anchor.path, activeSel.focus.path)
      ) {
        ps.pointerDownInEditable = false;
        ps.pointerDownDragAnchor = null;
        ps.pointerDownTableAnchor = null;
        const startCommit = runTx(
          (tx) => {
            const pt = deleteSelectionInTx(tx, activeSel, 'replace');
            let joinedPt = pt;
            const parentPath = pt.path.slice(0, -1);
            const leafIdx = pt.path.at(-1) ?? 0;
            const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
            if (parentNode && isElementNode(parentNode)) {
              const curLeaf = parentNode.children[leafIdx];
              const nextLeaf = parentNode.children[leafIdx + 1];
              if (
                curLeaf &&
                nextLeaf &&
                isTextNode(curLeaf) &&
                isTextNode(nextLeaf) &&
                hasEqualTextMarks(curLeaf, nextLeaf)
              ) {
                const joinOffset = curLeaf.text.length;
                if (nextLeaf.text.length > 0) {
                  tx.insertText(pt.path, joinOffset, nextLeaf.text, root);
                }
                tx.removeNodes(parentPath, leafIdx + 1, 1, root);
                joinedPt = { offset: pt.offset, path: pt.path };
              }
            }
            commitCollapsedSelection(tx, joinedPt);
          },
          'input:compositionStart',
          false
        );
        startedWithStartTx = startCommit !== null;
        syncSelectionToDOM(undefined, true);
      }
    }
    const curSession = editor.getSession();
    compBoundSession = curSession;
    compBoundEpoch = curSession.epoch;
    compStartedWithStartTx = startedWithStartTx;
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
    if (!compLease.active) return;
    if (!pendingFirstPreeditCaretFix) return;
    const data =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : '';
    if (data.length === 0) return;
    pendingFirstPreeditCaretFix = false;
    cancelPreeditCaretInput?.();
    const keepCaretAfterFirstPreedit = () => {
      cancelPreeditCaretInput = null;
      if (destroyed || !compLease.active) return;
      const domSel = getDomSel();
      if (
        !domSel?.isCollapsed ||
        domSel.anchorNode?.nodeType !== 3 ||
        !inEditable(domSel.anchorNode)
      ) {
        return;
      }
      const tn = domSel.anchorNode as globalThis.Text;
      const off = domSel.anchorOffset;
      const startOff =
        (compLease.startPoint?.offset ?? 0) +
        (tn.data.startsWith('\uFEFF') ? 1 : 0);
      const expectedOff = startOff + data.length;
      if (
        off !== expectedOff &&
        expectedOff <= tn.data.length &&
        tn.data.slice(startOff, expectedOff) === data
      ) {
        try {
          writeDOMSelectionPoints(domSel, tn, expectedOff, tn, expectedOff, {
            collapseWhenEqual: true,
          });
        } catch {
          // Ignore DOM selection collapse errors during active composition.
        }
      }
    };
    editable.addEventListener('input', keepCaretAfterFirstPreedit, {
      once: true,
    });
    cancelPreeditCaretInput = () => {
      editable.removeEventListener('input', keepCaretAfterFirstPreedit);
    };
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
    const activeSel = trackedCompSel ?? getActiveSelection();
    const curPt = activeSel
      ? comparePoints(activeSel.anchor, activeSel.focus) <= 0
        ? activeSel.anchor
        : activeSel.focus
      : getActiveTextPoint();
    if (!curPt) return;
    const blockIdx = curPt.path[0] ?? 0;
    if (data.length === 0) {
      resyncBlock(blockIdx);
      if (deferredIdx >= 0 && trackedCompSel) {
        runTx(
          (tx) => {
            tx.setSelection(trackedCompSel);
          },
          'input:compositionEnd',
          false
        );
      }
      syncSelectionToDOM(undefined, true);
      return;
    }
    settledCompEndData = data;
    settledCompEndSeq += 1;
    const myCompEndSeq = settledCompEndSeq;
    queueMicrotask(() => {
      if (settledCompEndSeq === myCompEndSeq) {
        settledCompEndData = null;
      }
    });
    const commitComposedText = (
      inserted: string,
      usePostMwSelection: boolean
    ): Point | null => {
      const effectiveSel = usePostMwSelection
        ? (getActiveSelection() ?? activeSel)
        : activeSel;
      const effectivePt = usePostMwSelection
        ? (getActiveTextPoint() ?? curPt)
        : curPt;
      if (!effectivePt) return null;
      const storedMarks = usePostMwSelection
        ? getExplicitStoredMarks()
        : trackedCompSel !== null
          ? trackedStoredMarks
          : editor.read.marks();
      if (storedMarks === null) {
        return commitInsertText(
          inserted,
          'input:compositionEnd',
          false,
          effectiveSel,
          effectivePt
        );
      }
      let nextCaret: Point | null = null;
      const hasRange = Boolean(
        effectiveSel && !isCollapsedSelection(effectiveSel)
      );
      const committed = runTx(
        (tx) => {
          const pt = hasRange
            ? deleteSelectionInTx(tx, effectiveSel as TextSelection, 'replace')
            : effectivePt;
          if (!hasRange) {
            const linkExitCaret = insertTextExitingInlineLink(tx, pt, inserted);
            if (linkExitCaret) {
              nextCaret = linkExitCaret;
              return;
            }
          }
          nextCaret = insertTextWithStoredMarks(tx, pt, inserted, storedMarks);
        },
        'input:compositionEnd',
        false
      );
      return committed || activeOuterCmdTxDepth > 0 ? nextCaret : null;
    };

    let caretAfter: Point | null = null;
    if (hasCmdMw('insertText')) {
      const selBeforeMw = getActiveSelection();
      let baseRan = false;
      runCmdMwInTx(
        'insertText',
        { text: data },
        (resolved) => {
          baseRan = true;
          const nextText =
            typeof resolved === 'string'
              ? resolved
              : resolved &&
                  typeof resolved === 'object' &&
                  typeof (resolved as { readonly text?: unknown }).text ===
                    'string'
                ? (resolved as { readonly text: string }).text
                : data;
          const selAfterMw = getActiveSelection();
          const selectionMovedByMw = Boolean(
            selAfterMw &&
            (!selBeforeMw ||
              !pathEquals(selAfterMw.anchor.path, selBeforeMw.anchor.path) ||
              selAfterMw.anchor.offset !== selBeforeMw.anchor.offset ||
              !pathEquals(selAfterMw.focus.path, selBeforeMw.focus.path) ||
              selAfterMw.focus.offset !== selBeforeMw.focus.offset)
          );
          caretAfter = commitComposedText(nextText, selectionMovedByMw);
          return caretAfter;
        },
        {
          merge: false,
          origin: 'input:compositionEnd',
          tags: ['semantic-command'],
        }
      );
      if (!baseRan) {
        caretAfter = getActiveTextPoint();
      }
    } else {
      caretAfter = commitComposedText(data, false);
    }
    if (hadStartTx && caretAfter) {
      const hist = editor.getPort(HistoryReplayPort);
      const rawJson = hist?.toJSON?.() as
        | {
            readonly redos?: readonly unknown[];
            readonly schema?: Record<string, unknown>;
            readonly undos?: ReadonlyArray<Record<string, unknown>>;
            readonly version?: number;
          }
        | undefined;
      if (
        hist?.restore &&
        rawJson &&
        Array.isArray(rawJson.undos) &&
        rawJson.undos.length >= 2
      ) {
        const prevEntry = rawJson.undos.at(-2);
        const lastEntry = rawJson.undos.at(-1);
        if (
          prevEntry?.origin === 'input:compositionStart' &&
          lastEntry?.origin === 'input:compositionEnd'
        ) {
          const mergedEntry = {
            ...lastEntry,
            effects: [
              ...(Array.isArray(prevEntry.effects) ? prevEntry.effects : []),
              ...(Array.isArray(lastEntry.effects) ? lastEntry.effects : []),
            ],
            selectionAfter: lastEntry.selectionAfter,
            selectionBefore: prevEntry.selectionBefore,
            steps: [
              ...(Array.isArray(lastEntry.steps) ? lastEntry.steps : []),
              ...(Array.isArray(prevEntry.steps) ? prevEntry.steps : []),
            ],
          };
          hist.restore({
            ...rawJson,
            undos: [...rawJson.undos.slice(0, -2), mergedEntry],
          });
        }
      }
    }
    if (caretAfter) runInputRules(caretAfter);
    if (!caretAfter) {
      resyncBlock(blockIdx);
      syncSelectionToDOM();
    } else {
      const resyncIdx = caretAfter.path[0] ?? blockIdx;
      const blockNode = getBlock(resyncIdx);
      const blockEl = slotView.getBlockElement(resyncIdx);
      const isSinglePlainLeaf =
        blockNode &&
        isElementNode(blockNode) &&
        blockNode.children.length === 1 &&
        isTextNode(blockNode.children[0]) &&
        Object.keys(blockNode.children[0]).length === 1;
      if (
        (isSinglePlainLeaf && blockEl && blockEl.childNodes.length > 1) ||
        (blockNode && isElementNode(blockNode) && blockNode.children.length > 1)
      ) {
        resyncBlock(resyncIdx);
        syncSelectionToDOM();
      } else if (deferredIdx >= 0) {
        syncSelectionToDOM();
      }
    }
    maybeScrollForSoftKeyboard();
  };

  const tryArmNativeInsertText = (
    event: Event,
    text: string,
    origin = ORIGIN_INSERT,
    merge = true
  ): boolean => {
    // Native-first guard: skip uncontrolled insert when INTERCEPT_TX, BEFORE_COMMIT, or insertText middleware is active
    if (
      hasCmdMw('insertText') ||
      (editor.kit.hookMask & (HOOK_INTERCEPT_TX | HOOK_BEFORE_COMMIT)) !== 0 ||
      !event.isTrusted ||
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
    const deleteLen = endDomOff - startDomOff;
    if (endDomOff > beforeData.length) return false;
    const curActiveSel = getActiveSelection();
    let pt: Point | null = null;
    if (
      curActiveSel &&
      deleteLen === 0 &&
      isCollapsedSelection(curActiveSel) &&
      tn === selAnchorNode &&
      startDomOff === selAnchorOffset &&
      curActiveSel.anchor.offset === startDomOff
    ) {
      pt = curActiveSel.anchor;
    } else if (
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
    const leafIdx = pt.path.at(-1) ?? 0;
    if (pt.offset === 0 && deleteLen === 0 && leafIdx > 0) return false;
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
      deleteLen === 0 &&
      pt.offset === modelLeaf.text.length &&
      (getStrippedMarksAtLeafEnd(modelLeaf).hadNonInclusive ||
        findInlineLinkEndExit(editor.read.value(), pt) !== null)
    ) {
      return false;
    }
    if (deleteLen > 0 && getStrippedMarksAtLeafEnd(modelLeaf).hadNonInclusive) {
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
      deleteLen,
    ];
    return true;
  };

  const tryArmNativeDeleteBackward = (
    event: Event,
    origin: string,
    activeSel: TextSelection | null
  ): boolean => {
    if (
      hasCmdMw('delete') ||
      (editor.kit.hookMask & (HOOK_INTERCEPT_TX | HOOK_BEFORE_COMMIT)) !== 0 ||
      !event.isTrusted ||
      !event.cancelable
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
    const domOff = domSel.anchorOffset;
    if (
      !parentEl ||
      beforeData.length < 2 ||
      domOff < 2 ||
      domOff > beforeData.length
    ) {
      return false;
    }
    const ch = beforeData.charCodeAt(domOff - 1);
    const prevCh = beforeData.charCodeAt(domOff - 2);
    if (
      ch === 10 ||
      ch === 13 ||
      ch === 0xfe_ff ||
      ch >= 0x03_00 ||
      prevCh >= 0x03_00
    ) {
      return false;
    }
    let pt: Point | null = null;
    if (
      activeSel &&
      isCollapsedSelection(activeSel) &&
      tn === selAnchorNode &&
      domOff === selAnchorOffset &&
      activeSel.anchor.offset === domOff
    ) {
      pt = activeSel.anchor;
    } else {
      pt = fromDOMPoint(editable, getBlock, tn, domOff, getSelectionHintIdx());
    }
    if (!pt || pt.path.length < 2 || pt.offset !== domOff) return false;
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
    const curSession = editor.getSession();
    pendingNativeInsert = [
      tn,
      beforeData,
      pt.path,
      pt.offset - 1,
      '',
      origin,
      true,
      parentEl.childNodes.length,
      curSession,
      curSession.epoch,
      1,
    ];
    return true;
  };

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

  const onInput = (rawEvent: Event) => {
    const pendingNonCancel = pendingNonCancelableInsert;
    if (pendingNonCancel) {
      pendingNonCancelableInsert = null;
      if (
        !compLease.active &&
        !readOnly &&
        isSessionBound(
          pendingNonCancel.boundSession,
          pendingNonCancel.boundEpoch
        )
      ) {
        const activeSel = getActiveSelection();
        const effectiveSel = pendingNonCancel.targetRange ?? activeSel;
        const effectiveIsRange =
          effectiveSel !== null && !isCollapsedSelection(effectiveSel);
        const basePt = pendingNonCancel.targetRange
          ? pendingNonCancel.targetRange.anchor
          : getActiveTextPoint();
        const domAnchor = getDomSel()?.anchorNode ?? null;
        const domBlockEl =
          domAnchor && inEditable(domAnchor)
            ? findEnclosingBlockEl(editable, domAnchor, getSelectionHintIdx())
            : null;
        const fallbackBlockIdx =
          (domBlockEl && typeof domBlockEl.__edBlockIdx === 'number'
            ? domBlockEl.__edBlockIdx
            : null) ??
          basePt?.path[0] ??
          effectiveSel?.anchor.path[0] ??
          null;
        if (
          (effectiveIsRange || basePt) &&
          !isPointOrSelectionReadOnly(effectiveSel, basePt) &&
          !(!effectiveIsRange && basePt && findEnclosingVoidPath(basePt.path))
        ) {
          const storedMarks = getExplicitStoredMarks();
          let caretAfter: Point | null = null;
          const commitInserted = (nextText: string): Point | null => {
            if (storedMarks === null) {
              return commitInsertText(
                nextText,
                ORIGIN_INSERT,
                false,
                effectiveSel,
                basePt
              );
            }
            let nextCaret: Point = basePt ?? { offset: 0, path: [0, 0] };
            const committed = runTx(
              (tx) => {
                const pt = effectiveIsRange
                  ? deleteSelectionInTx(tx, effectiveSel, 'replace')
                  : (basePt as Point);
                nextCaret = insertTextWithStoredMarks(
                  tx,
                  pt,
                  nextText,
                  storedMarks
                );
              },
              ORIGIN_INSERT,
              false
            );
            return committed || activeOuterCmdTxDepth > 0 ? nextCaret : null;
          };
          if (hasCmdMw('insertText')) {
            runCmdMwInTx(
              'insertText',
              { text: pendingNonCancel.data },
              (resolved) => {
                const nextText =
                  typeof resolved === 'string'
                    ? resolved
                    : resolved &&
                        typeof resolved === 'object' &&
                        typeof (resolved as { readonly text?: unknown })
                          .text === 'string'
                      ? (resolved as { readonly text: string }).text
                      : pendingNonCancel.data;
                caretAfter = commitInserted(nextText);
                return caretAfter;
              },
              {
                merge: false,
                origin: ORIGIN_INSERT,
                tags: ['semantic-command'],
              }
            );
          } else {
            caretAfter = commitInserted(pendingNonCancel.data);
          }
          if (caretAfter) {
            resyncBlock(caretAfter.path[0]);
            runInputRules(caretAfter);
            setCachedDomSel(null, 0, null, 0);
            syncSelectionToDOM(undefined, true);
            scheduleCaretReveal();
            maybeScrollForSoftKeyboard();
          } else {
            repairRejectedInputDom(fallbackBlockIdx, effectiveSel, true);
          }
        } else {
          repairRejectedInputDom(fallbackBlockIdx, effectiveSel, true);
        }
      }
      return;
    }
    const pending = pendingNativeInsert;
    if (!pending) {
      if (
        ignoredNonTextComposition ||
        recentlyIgnoredNonTextComposition ||
        (!compLease.active &&
          editor.read.selection() !== null &&
          editor.read.selection()?.kind !== 'text')
      ) {
        if (!isForeign(rawEvent.target)) {
          clearNonTextDomSelection(true);
        }
        return;
      }
      if (
        lastBeforeInputHandled ||
        compLease.active ||
        readOnly ||
        isForeign(rawEvent.target)
      ) {
        return;
      }
      const inputEv = rawEvent as InputEvent;
      const evType =
        typeof inputEv.inputType === 'string' ? inputEv.inputType : '';
      if (
        evType &&
        evType !== 'insertText' &&
        evType !== 'insertReplacementText'
      ) {
        return;
      }
      const data = typeof inputEv.data === 'string' ? inputEv.data : null;
      const domSel = getDomSel();
      const activeSel = getActiveSelection();
      const activePt = getActiveTextPoint();

      // Check whether the DOM mutated inside a block (e.g. document.execCommand('insertText')).
      const anchorNode = domSel?.anchorNode ?? null;
      const blockEl =
        anchorNode && inEditable(anchorNode)
          ? findEnclosingBlockEl(editable, anchorNode, getSelectionHintIdx())
          : null;
      const blockIdx =
        blockEl && typeof blockEl.__edBlockIdx === 'number'
          ? blockEl.__edBlockIdx
          : null;

      if (isPointOrSelectionReadOnly(activeSel, activePt)) {
        repairRejectedInputDom(
          blockIdx ?? activePt?.path[0] ?? null,
          activeSel
        );
        return;
      }
      const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
      const storedMarks = editor.read.marks();

      if (isRange && data !== null) {
        let caretAfter: Point | null = null;
        const applyRangeInsert = (nextText: string): Point | null => {
          if (storedMarks !== null) {
            let nextPt: Point | null = null;
            const committed = runTx((tx) => {
              const pt = deleteSelectionInTx(tx, activeSel, 'replace');
              nextPt = insertTextWithStoredMarks(tx, pt, nextText, storedMarks);
            }, ORIGIN_INSERT);
            return committed || activeOuterCmdTxDepth > 0 ? nextPt : null;
          }
          return commitInsertText(
            nextText,
            ORIGIN_INSERT,
            false,
            activeSel,
            null
          );
        };
        if (hasCmdMw('insertText')) {
          runCmdMwInTx(
            'insertText',
            { text: data },
            (resolved) => {
              const nextText =
                typeof resolved === 'string'
                  ? resolved
                  : resolved &&
                      typeof resolved === 'object' &&
                      typeof (resolved as { readonly text?: unknown }).text ===
                        'string'
                    ? (resolved as { readonly text: string }).text
                    : data;
              caretAfter = applyRangeInsert(nextText);
              return caretAfter;
            },
            {
              merge: false,
              origin: ORIGIN_INSERT,
              tags: ['semantic-command'],
            }
          );
        } else {
          caretAfter = applyRangeInsert(data);
        }
        if (caretAfter) {
          resyncBlock(caretAfter.path[0]);
          runInputRules(caretAfter);
          syncSelectionToDOM();
        } else {
          repairRejectedInputDom(blockIdx, activeSel);
        }
        return;
      }

      if (blockEl && blockIdx !== null) {
        const blockNode = getBlock(blockIdx);
        if (
          blockNode &&
          isElementNode(blockNode) &&
          blockNode.children.length === 1 &&
          isTextNode(blockNode.children[0])
        ) {
          const modelText = blockNode.children[0].text;
          const ownTexts = collectOwnLeafTextNodes(blockEl);
          const domText = ownTexts
            .map((t) => t.data.replaceAll('\uFEFF', ''))
            .join('');
          if (modelText.endsWith('\n') && domText === `${modelText}\n`) {
            return;
          }
          if (domText !== modelText) {
            const {
              insert: insStr,
              prefix,
              remLen: delLen,
            } = computeTextDiff(modelText, domText);
            const path: Path = [blockIdx, 0];
            const caretOff = prefix + insStr.length;
            const caretAfter: Point = { offset: caretOff, path };
            const applyDiff = () =>
              runTx((tx) => {
                if (delLen > 0) tx.deleteText(path, prefix, delLen, root);
                if (insStr.length > 0) {
                  tx.insertText(path, prefix, insStr, root);
                }
                commitCollapsedSelection(tx, caretAfter);
              }, ORIGIN_INSERT);
            const committed =
              insStr.length > 0 && hasCmdMw('insertText')
                ? runCmdMwInTx('insertText', { text: insStr }, applyDiff, {
                    origin: ORIGIN_INSERT,
                    tags: ['semantic-command'],
                  }).committed
                : applyDiff();
            if (committed) {
              resyncBlock(blockIdx);
              runInputRules(caretAfter);
              syncSelectionToDOM();
            } else {
              repairRejectedInputDom(blockIdx, activeSel);
            }
            return;
          }
        }
      }

      if (data !== null && data.length > 0) {
        const basePt = activePt;
        if (basePt) {
          let caretAfter: Point | null = null;
          if (hasCmdMw('insertText')) {
            runCmdMwInTx(
              'insertText',
              { text: data },
              (resolved) => {
                const nextText =
                  typeof resolved === 'string'
                    ? resolved
                    : resolved &&
                        typeof resolved === 'object' &&
                        typeof (resolved as { readonly text?: unknown })
                          .text === 'string'
                      ? (resolved as { readonly text: string }).text
                      : data;
                caretAfter = commitInsertText(
                  nextText,
                  ORIGIN_INSERT,
                  false,
                  activeSel,
                  basePt
                );
                return caretAfter;
              },
              {
                origin: ORIGIN_INSERT,
                tags: ['semantic-command'],
              }
            );
          } else {
            caretAfter = commitInsertText(
              data,
              ORIGIN_INSERT,
              false,
              activeSel,
              basePt
            );
          }
          if (caretAfter) {
            resyncBlock(caretAfter.path[0]);
            runInputRules(caretAfter);
            syncSelectionToDOM();
          } else {
            repairRejectedInputDom(blockIdx ?? basePt.path[0], activeSel);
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

  const sameTextMarks = (a: TextNode, b: TextNode): boolean => {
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
  };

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

  const handleCharDelete = (
    forward: boolean,
    activeSel: TextSelection | null,
    isRange: boolean
  ) => {
    const origin = forward ? 'input:deleteForward' : 'input:deleteBackward';
    if (isRange && activeSel) {
      if (isPointOrSelectionReadOnly(activeSel)) return;
      if (!forward && ps.tripleClickedBlockPath) {
        const clickedPath = ps.tripleClickedBlockPath;
        ps.tripleClickedBlockPath = null;
        const clickedNode = readNode(clickedPath);
        if (
          clickedNode &&
          isElementNode(clickedNode) &&
          !isTableCellNode(clickedNode) &&
          !isTableRowNode(clickedNode) &&
          !isTableGridNode(clickedNode) &&
          clickedNode.type !== 'summary' &&
          clickedNode.type !== 'detailsSummary'
        ) {
          const [fromPt, toPt] =
            comparePoints(activeSel.anchor, activeSel.focus) <= 0
              ? [activeSel.anchor, activeSel.focus]
              : [activeSel.focus, activeSel.anchor];
          const blockStart: Point = {
            offset: 0,
            path: findFirstLeafPath(clickedNode.children, clickedPath),
          };
          const blockEnd = findLastLeafPoint(clickedNode, clickedPath);
          const parentPath = clickedPath.slice(0, -1);
          const blockIdx = clickedPath.at(-1) ?? 0;
          const parentChildren =
            parentPath.length === 0
              ? editor.read.children(root)
              : (() => {
                  const p = readNode(parentPath);
                  return p && isElementNode(p) ? p.children : [];
                })();
          const nextSibling =
            blockIdx + 1 < parentChildren.length
              ? parentChildren[blockIdx + 1]
              : null;
          if (
            comparePoints(fromPt, blockStart) === 0 &&
            comparePoints(toPt, blockEnd) === 0 &&
            nextSibling &&
            !isTableGridNode(nextSibling) &&
            !isTableRowNode(nextSibling) &&
            !isTableCellNode(nextSibling) &&
            !(isElementNode(nextSibling) && isVoidBlock(nextSibling))
          ) {
            runTx((tx) => {
              tx.removeNodes(parentPath, blockIdx, 1, root);
              const nextBlock = getNodeAtDoc(tx.getValue(), clickedPath, root);
              const nextCaret: Point = nextBlock
                ? {
                    offset: 0,
                    path: isElementNode(nextBlock)
                      ? findFirstLeafPath(nextBlock.children, clickedPath)
                      : clickedPath,
                  }
                : { offset: 0, path: [0, 0] };
              commitCollapsedSelection(tx, nextCaret);
            }, origin);
            syncSelectionToDOM();
            return;
          }
        }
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

    // Remove an already-empty editable inline when Backspace/Delete is pressed at offset 0.
    if (
      parentNode &&
      isElementNode(parentNode) &&
      isInlineTypeName(parentNode.type, isSchemaInline) &&
      !isReadOnlyElement(parentNode) &&
      parentNode.children.length === 1 &&
      leaf &&
      isTextNode(leaf) &&
      leaf.text.length === 0 &&
      pt.offset === 0 &&
      parentPath.length >= 2
    ) {
      const enclosingPath = parentPath.slice(0, -1);
      const inlineIdx = parentPath.at(-1) ?? 0;
      runTx((tx) => {
        tx.removeNodes(enclosingPath, inlineIdx, 1, root);
        const afterBlock = getNodeAtDoc(tx.getValue(), enclosingPath, root);
        let nextPt: Point = { offset: 0, path: [...enclosingPath, inlineIdx] };
        if (afterBlock && isElementNode(afterBlock)) {
          const prevIdx = inlineIdx - 1;
          const prevSib =
            prevIdx >= 0 ? afterBlock.children[prevIdx] : undefined;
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
            nextPt = { offset: mergeOff, path: [...enclosingPath, prevIdx] };
          } else if (prevSib && isTextNode(prevSib)) {
            nextPt = {
              offset: prevSib.text.length,
              path: [...enclosingPath, prevIdx],
            };
          } else if (nextSib && isTextNode(nextSib)) {
            nextPt = { offset: 0, path: [...enclosingPath, inlineIdx] };
          }
        }
        commitCollapsedSelection(tx, nextPt);
      }, origin);
      syncSelectionToDOM();
      return;
    }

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
        if (isElementNode(sib) && isObjectBlock(sib)) {
          editor.tx(
            (tx) => {
              commitObjectNodeSelection(tx, sibPath);
            },
            { origin, save: false }
          );
          syncSelectionToDOM();
          return true;
        }
        if (isElementNode(sib) && isVoidBlock(sib)) {
          deleteVoidPaths([sibPath], forward, origin);
          return true;
        }
        if (
          isElementNode(sib) &&
          isInlineTypeName(sib.type, isSchemaInline) &&
          isReadOnlyElement(sib)
        ) {
          runTx((tx) => {
            tx.removeNodes(containerPath, sibIdx, 1, root);
            const afterContainer = getNodeAtDoc(
              tx.getValue(),
              containerPath,
              root
            );
            let nextPt: Point = forward
              ? pt
              : { offset: 0, path: [...containerPath, sibIdx] };
            if (afterContainer && isElementNode(afterContainer)) {
              const prevIdx = sibIdx - 1;
              const prevSib =
                prevIdx >= 0 ? afterContainer.children[prevIdx] : undefined;
              const nextSib = afterContainer.children[sibIdx];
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
                    [...containerPath, prevIdx],
                    mergeOff,
                    nextSib.text,
                    root
                  );
                }
                tx.removeNodes(containerPath, sibIdx, 1, root);
                nextPt = {
                  offset: mergeOff,
                  path: [...containerPath, prevIdx],
                };
              } else if (prevSib && isTextNode(prevSib)) {
                nextPt = {
                  offset: prevSib.text.length,
                  path: [...containerPath, prevIdx],
                };
              } else if (nextSib && isTextNode(nextSib)) {
                nextPt = { offset: 0, path: [...containerPath, sibIdx] };
              }
            }
            commitCollapsedSelection(tx, nextPt);
          }, origin);
          syncSelectionToDOM();
          return true;
        }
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

    const startBlockNode = readNode(blockPath);
    if (isTableCellNode(startBlockNode)) return;
    if (isObjectBlock(startBlockNode)) {
      if (!forward) {
        editor.tx(
          (tx) => {
            commitObjectNodeSelection(tx, blockPath);
          },
          { origin, save: false }
        );
        syncSelectionToDOM();
      }
      return;
    }
    if (!forward) {
      // Offset 0 at start of block: reset styled block (heading, blockquote, callout, todo, list) to paragraph before joining
      if (
        startBlockNode &&
        isElementNode(startBlockNode) &&
        (startBlockNode.type === 'heading' ||
          /^h[1-6]$/.test(startBlockNode.type) ||
          startBlockNode.type === 'blockquote' ||
          startBlockNode.type === 'callout' ||
          startBlockNode.type === 'todo' ||
          startBlockNode.type === 'check_list_item' ||
          Boolean(startBlockNode.listStyleType))
      ) {
        runTx((tx) => {
          tx.setNodeProps(
            blockPath,
            {
              ...(startBlockNode.checked !== undefined
                ? { checked: undefined }
                : {}),
              ...(startBlockNode.level !== undefined
                ? { level: undefined }
                : {}),
              ...(startBlockNode.listStyleType !== undefined
                ? { listStyleType: undefined }
                : {}),
              type: 'paragraph',
            },
            root
          );
          commitCollapsedSelection(tx, pt);
        }, 'input:resetBlock');
        return;
      }

      // Offset 0 at start of block: walk up first-child wrapper blocks (e.g. list-item > p) to find joinable block,
      // stopping at table cell/row/grid and isolating boundaries.
      while (blockPath.length > 1 && (blockPath.at(-1) ?? 0) === 0) {
        const upPath = blockPath.slice(0, -1);
        const upNode = readNode(upPath);
        if (
          isTableCellNode(upNode) ||
          isTableRowNode(upNode) ||
          isTableGridNode(upNode) ||
          isIsolatingBlock(upNode) ||
          hasHiddenCoverageBoundary(upPath)
        ) {
          return;
        }
        blockPath = upPath;
      }
      if ((blockPath.at(-1) ?? 0) <= 0) return;
    } else {
      // Forward Delete at end of last child inside a non-isolating container: walk up to join container with next sibling.
      while (blockPath.length > 1) {
        const upPath = blockPath.slice(0, -1);
        const upNode = readNode(upPath);
        if (!upNode || !isElementNode(upNode)) break;
        const idx = blockPath.at(-1) ?? 0;
        if (idx < upNode.children.length - 1) break;
        if (
          isTableCellNode(upNode) ||
          isTableRowNode(upNode) ||
          isTableGridNode(upNode) ||
          isIsolatingBlock(upNode) ||
          hasHiddenCoverageBoundary(upPath)
        ) {
          return;
        }
        blockPath = upPath;
      }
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
    if (!canJoinElements(leftBlock, rightBlock, isSchemaInline, isVoidType)) {
      // Join a non-isolating container (e.g. block-quote) with a sibling text/inline block
      // by merging the sibling's inline children into the container's deepest trailing text block.
      const isInlineContentBlock = (el: ElementNode): boolean =>
        !isVoidBlock(el) &&
        !isTableGridNode(el) &&
        !isTableRowNode(el) &&
        !isTableCellNode(el) &&
        !isIsolatingBlock(el) &&
        el.children.every(
          (ch) =>
            isTextNode(ch) ||
            (isElementNode(ch) && isInlineTypeName(ch.type, isSchemaInline))
        );
      if (
        isInlineContentBlock(rightBlock) &&
        !isInlineContentBlock(leftBlock)
      ) {
        const deepPath: number[] = [...leftPath];
        let deepNode: ElementNode = leftBlock;
        while (
          !isInlineContentBlock(deepNode) &&
          deepNode.children.length > 0 &&
          !isVoidBlock(deepNode) &&
          !isIsolatingBlock(deepNode) &&
          !isTableGridNode(deepNode) &&
          !isTableRowNode(deepNode) &&
          !isTableCellNode(deepNode)
        ) {
          const lastChildIdx = deepNode.children.length - 1;
          const lastChild = deepNode.children[lastChildIdx];
          if (!lastChild || !isElementNode(lastChild)) break;
          deepPath.push(lastChildIdx);
          deepNode = lastChild;
        }
        if (isInlineContentBlock(deepNode)) {
          const targetJoinPt = findLastLeafPoint(deepNode, deepPath);
          const rightChildren = rightBlock.children;
          const isRightSingleEmpty =
            rightChildren.length === 1 &&
            isTextNode(rightChildren[0]) &&
            rightChildren[0].text.length === 0;
          const lastTargetIdx = deepNode.children.length - 1;
          const lastTargetChild = deepNode.children[lastTargetIdx];
          const isTargetSingleEmpty =
            deepNode.children.length === 1 &&
            lastTargetChild &&
            isTextNode(lastTargetChild) &&
            lastTargetChild.text.length === 0;
          runTx((tx) => {
            if (!isRightSingleEmpty) {
              if (
                lastTargetChild &&
                isTextNode(lastTargetChild) &&
                isTextNode(rightChildren[0]) &&
                sameTextMarks(lastTargetChild, rightChildren[0])
              ) {
                if (rightChildren[0].text.length > 0) {
                  tx.insertText(
                    [...deepPath, lastTargetIdx],
                    lastTargetChild.text.length,
                    rightChildren[0].text,
                    root
                  );
                }
                if (rightChildren.length > 1) {
                  tx.insertNodes(
                    deepPath,
                    lastTargetIdx + 1,
                    rightChildren.slice(1).map((n) => stripReviewMarks(n)),
                    root
                  );
                }
              } else if (isTargetSingleEmpty) {
                tx.insertNodes(
                  deepPath,
                  1,
                  rightChildren.map((n) => stripReviewMarks(n)),
                  root
                );
                tx.removeNodes(deepPath, 0, 1, root);
              } else {
                tx.insertNodes(
                  deepPath,
                  deepNode.children.length,
                  rightChildren.map((n) => stripReviewMarks(n)),
                  root
                );
              }
            }
            tx.removeNodes(
              rightPath.slice(0, -1),
              rightPath.at(-1) ?? 0,
              1,
              root
            );
            commitCollapsedSelection(tx, targetJoinPt);
          }, `${origin}Join`);
          return;
        }
      }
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
      forward &&
      isCodeBlockType(rightBlock.type) &&
      rightBlock.children.length > 0 &&
      isTextNode(rightBlock.children[0])
    ) {
      const firstLeaf = rightBlock.children[0];
      const nl = firstLeaf.text.indexOf('\n');
      if (nl !== -1) {
        const lineText = firstLeaf.text.slice(0, nl);
        runTx((tx) => {
          if (lineText.length > 0) {
            tx.insertText(joinTarget.path, joinTarget.offset, lineText, root);
          }
          tx.deleteText([...rightPath, 0], 0, nl + 1, root);
          commitCollapsedSelection(tx, joinTarget);
        }, `${origin}Join`);
        return;
      }
    }
    const isEmptyPlainBlock = (el: ElementNode): boolean =>
      el.children.length > 0 &&
      el.children.every((ch) => isTextNode(ch) && ch.text.length === 0);
    const shouldRemoveEmptyMergeBlock = (
      el: ElementNode,
      elPath: Path
    ): boolean => {
      let explicitDecision: boolean | undefined;
      for (const entry of editor.kit.pluginsOrdered) {
        const spec = entry.handle.spec as unknown as {
          readonly node?: { readonly type?: string };
          readonly options?: {
            readonly rules?: {
              readonly merge?: { readonly removeEmpty?: unknown };
            };
          };
          readonly rules?: {
            readonly merge?: { readonly removeEmpty?: unknown };
          };
        };
        const entryOpts = (
          entry as unknown as {
            readonly options?: {
              readonly rules?: {
                readonly merge?: { readonly removeEmpty?: unknown };
              };
            };
          }
        ).options;
        const matchesType =
          entry.handle.key === el.type || spec.node?.type === el.type;
        if (!matchesType) continue;
        const rule =
          entryOpts?.rules?.merge?.removeEmpty ??
          spec.options?.rules?.merge?.removeEmpty ??
          spec.rules?.merge?.removeEmpty;
        if (typeof rule === 'boolean') {
          explicitDecision = rule;
        } else if (typeof rule === 'function') {
          const res = (
            rule as (ctx: {
              readonly editor: Editor;
              readonly node: ElementNode;
              readonly path: Path;
            }) => unknown
          )({ editor, node: el, path: elPath });
          if (typeof res === 'boolean') explicitDecision = res;
        }
      }
      if (explicitDecision !== undefined) return explicitDecision;
      return el.type === 'heading' || /^h[1-6]$/.test(el.type);
    };
    if (
      !forward &&
      isEmptyPlainBlock(leftBlock) &&
      shouldRemoveEmptyMergeBlock(leftBlock, leftPath)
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
  ): TextSelection | null => {
    const ranges =
      typeof event.getTargetRanges === 'function'
        ? event.getTargetRanges()
        : [];
    if (!ranges || ranges.length === 0) return null;
    const tr = ranges[0];
    if (!tr) return null;
    const isCollapsedRange =
      tr.startContainer === tr.endContainer && tr.startOffset === tr.endOffset;
    if (
      cachedActiveSel &&
      isCollapsedSelection(cachedActiveSel) &&
      selAnchorNode !== null &&
      selAnchorNode === selFocusNode &&
      tr.startContainer === selAnchorNode &&
      tr.endContainer === selAnchorNode
    ) {
      if (isCollapsedRange && tr.startOffset === selAnchorOffset) {
        return cachedActiveSel;
      }
      if (
        !isCollapsedRange &&
        selAnchorNode.nodeType === 3 &&
        tr.endOffset === selAnchorOffset &&
        tr.startOffset < tr.endOffset &&
        cachedActiveSel.anchor.offset === selAnchorOffset
      ) {
        const leaf = readNode(cachedActiveSel.anchor.path);
        if (
          leaf &&
          isTextNode(leaf) &&
          leaf.text.length === (selAnchorNode as globalThis.Text).data.length
        ) {
          return {
            anchor: withRoot({
              offset: tr.startOffset,
              path: cachedActiveSel.anchor.path,
            }),
            focus: cachedActiveSel.anchor,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          };
        }
      }
    }
    if (
      !inEditable(tr.startContainer) ||
      !inEditable(tr.endContainer) ||
      isForeign(tr.startContainer) ||
      isForeign(tr.endContainer)
    ) {
      return null;
    }
    const hintIdx = getSelectionHintIdx();
    const startPt = resolveDOMSelectionPoint(
      tr.startContainer,
      tr.startOffset,
      hintIdx,
      isCollapsedRange
    );
    const endPt = isCollapsedRange
      ? startPt
      : resolveDOMSelectionPoint(
          tr.endContainer,
          tr.endOffset,
          startPt?.path[0] ?? hintIdx,
          false
        );
    if (!startPt || !endPt) return null;
    return {
      anchor: withRoot(startPt),
      focus: withRoot(endPt),
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    };
  };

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
      if (keydownAdv) {
        keydownAdv.handleBeforeInputNonText(event, rawCurSel);
      } else {
        // native-override: block native DOM mutation for non-text selection while keydown controller loads
        event.preventDefault();
        markBeforeInputHandled();
        clearNonTextDomSelection();
        void ensureKeydownAdv();
      }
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
    const activeEl = getEditableActiveElement();
    if (
      activeEl &&
      (activeEl === editable || editable.contains(activeEl)) &&
      !isForeign(activeEl) &&
      (editor.read.marks() === null || !getDomSel()?.isCollapsed)
    ) {
      onSelectionChange();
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
          const curSel = getActiveSelection();
          const curIsRange = curSel !== null && !isCollapsedSelection(curSel);
          if (deferredType === 'deleteContentBackward') {
            handleCharDelete(false, curSel, curIsRange);
          } else {
            const pt = getActiveTextPoint();
            if (pt) {
              const leaf = readNode(pt.path);
              if (leaf && isTextNode(leaf) && pt.offset > 0) {
                const startOff = findWordBackwardStart(leaf.text, pt.offset);
                const delLen = pt.offset - startOff;
                if (delLen > 0) {
                  deleteTextTx(
                    pt.path,
                    startOff,
                    delLen,
                    { offset: startOff, path: pt.path },
                    'input:deleteWordBackward',
                    true
                  );
                }
              }
            }
          }
        }, 80),
      };
      return;
    }

    const skipBlockStartBackTargetRange =
      inputType === 'deleteContentBackward' &&
      !isRange &&
      activeSel !== null &&
      isCollapsedSelection(activeSel) &&
      activeSel.anchor.offset === 0 &&
      !isReadOnlyElementPath(activeSel.anchor.path);
    const beforeInputTargetRange = skipBlockStartBackTargetRange
      ? null
      : resolveBeforeInputTargetRange(event, activeSel);

    const isMutatingBeforeInputType =
      inputType === 'insertText' ||
      inputType === 'insertReplacementText' ||
      inputType === 'insertParagraph' ||
      inputType === 'insertLineBreak' ||
      inputType === 'insertFromPaste' ||
      inputType === 'insertTranspose' ||
      inputType === 'deleteContentBackward' ||
      inputType === 'deleteContentForward' ||
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward' ||
      inputType === 'deleteByCut';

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
      if (!effectiveIsRange && !basePt) return null;
      if (isPointOrSelectionReadOnly(effectiveSel, basePt)) return null;
      if (!effectiveIsRange && basePt && findEnclosingVoidPath(basePt.path)) {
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
      if (storedMarks === null) {
        const caretAfter = commitInsertText(
          inserted,
          ORIGIN_INSERT,
          !effectiveIsRange && !targetOverride,
          effectiveSel,
          basePt
        );
        if (!deferPostCommit) {
          if (caretAfter) runInputRules(caretAfter);
          scheduleCaretReveal();
          maybeScrollForSoftKeyboard();
        }
        return caretAfter;
      }
      let caretAfter: Point = basePt ?? { offset: 0, path: [0, 0] };
      const committed = runTx(
        (tx) => {
          const pt = effectiveIsRange
            ? deleteSelectionInTx(tx, effectiveSel, 'replace')
            : (basePt as Point);
          caretAfter = insertTextWithStoredMarks(tx, pt, inserted, storedMarks);
        },
        ORIGIN_INSERT,
        !effectiveIsRange && !targetOverride
      );
      const resultCaret =
        committed || activeOuterCmdTxDepth > 0 ? caretAfter : null;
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
      if (keydownAdv) {
        keydownAdv.handleBeforeInputWordLineDelete(
          event,
          inputType,
          activeSel,
          isRange,
          beforeInputTargetRange
        );
      } else {
        void ensureKeydownAdv();
      }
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
      const runDefaultInsertParagraph = () => {
        if (isRange && activeSel && isCrossCellSelection(activeSel)) {
          return null;
        }
        const basePt = getActiveTextPoint();
        if (!isRange && !basePt) return null;
        const targetPt = isRange ? activeSel.anchor : (basePt as Point);
        if (!isRange) {
          const voidBlockPath = findEnclosingVoidPath(targetPt.path);
          if (
            voidBlockPath &&
            voidBlockPath.length === 1 &&
            !isInlineTypeName(
              (readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
              isSchemaInline
            )
          ) {
            return insertParagraphAfterVoid(
              voidBlockPath,
              'input:insertParagraph'
            );
          }
        }
        const targetBlockPath = resolveBlockPathForPoint(targetPt);
        const targetBlock = readNode(targetBlockPath);
        if (
          targetBlock &&
          isElementNode(targetBlock) &&
          isTableCellNode(targetBlock) &&
          isTextOnlyCellNode(targetBlock)
        ) {
          return null;
        }
        if (!isRange && basePt && runInputRules(basePt, 'break')) {
          scheduleCaretReveal();
          maybeScrollForSoftKeyboard();
          return null;
        }
        const curSel = getActiveSelection();
        const curIsRange = curSel !== null && !isCollapsedSelection(curSel);
        const curBasePt = getActiveTextPoint();
        if (!curIsRange && !curBasePt) return null;
        const storedMarksBeforeEnter = editor.read.marks();
        const res = runTx((tx) => {
          const pt = curIsRange
            ? deleteSelectionInTx(tx, curSel, 'replace')
            : (curBasePt as Point);
          const parentPath = pt.path.slice(0, -1);
          const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
          const splitInline =
            parentNode &&
            isElementNode(parentNode) &&
            isInlineTypeName(parentNode.type, isSchemaInline) &&
            parentPath.length >= 2;
          const blockPath = splitInline ? parentPath.slice(0, -1) : parentPath;
          const curBlockForEnter = getNodeAtDoc(tx.getValue(), blockPath, root);
          if (
            curBlockForEnter &&
            isElementNode(curBlockForEnter) &&
            isObjectBlock(curBlockForEnter)
          ) {
            const trailingLeaves: Descendant[] = [];
            const leafIdx = pt.path.at(-1) ?? 0;
            const splitLeaf = getNodeAtDoc(tx.getValue(), pt.path, root);
            if (
              splitLeaf &&
              isTextNode(splitLeaf) &&
              pt.offset < splitLeaf.text.length
            ) {
              const tailText = splitLeaf.text.slice(pt.offset);
              tx.deleteText(pt.path, pt.offset, tailText.length, root);
              trailingLeaves.push({ ...splitLeaf, text: tailText });
            }
            if (
              curBlockForEnter.children.length > leafIdx + 1 &&
              !splitInline
            ) {
              for (
                let ci = leafIdx + 1;
                ci < curBlockForEnter.children.length;
                ci += 1
              ) {
                trailingLeaves.push(curBlockForEnter.children[ci]);
              }
              tx.removeNodes(
                blockPath,
                leafIdx + 1,
                curBlockForEnter.children.length - (leafIdx + 1),
                root
              );
            }
            const nextParentPath = blockPath.slice(0, -1);
            const nextInsertIdx = (blockPath.at(-1) ?? 0) + 1;
            const nextBlockPath: Path = [...nextParentPath, nextInsertIdx];
            tx.insertNodes(
              nextParentPath,
              nextInsertIdx,
              [
                {
                  children:
                    trailingLeaves.length > 0 ? trailingLeaves : [{ text: '' }],
                  type: getDefaultParagraphType(),
                },
              ],
              root
            );
            commitCollapsedSelection(tx, {
              offset: 0,
              path: [...nextBlockPath, 0],
            });
            return;
          }
          if (splitInline) {
            tx.splitNode(
              blockPath,
              (parentPath.at(-1) ?? 0) + 1,
              undefined,
              root
            );
          } else {
            const splitLeaf = getNodeAtDoc(tx.getValue(), pt.path, root);
            if (
              splitLeaf &&
              isTextNode(splitLeaf) &&
              splitLeaf.text[pt.offset] === '\n'
            ) {
              tx.deleteText(pt.path, pt.offset, 1, root);
            }
            tx.splitNode(pt.path, pt.offset, undefined, root);
          }
          const nextBlockPath = nextSiblingPath(blockPath);
          const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
          let carriedMarks: Record<string, unknown> | null =
            storedMarksBeforeEnter !== null
              ? { ...storedMarksBeforeEnter }
              : null;
          if (nextBlock && isElementNode(nextBlock)) {
            const isNextEmpty =
              nextBlock.children.length === 0 ||
              (nextBlock.children.length === 1 &&
                isTextNode(nextBlock.children[0]) &&
                nextBlock.children[0].text.length === 0);
            if (nextBlock.children.length === 0) {
              tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
            } else if (isNextEmpty && isTextNode(nextBlock.children[0])) {
              const emptyLeaf = nextBlock.children[0];
              const leafMarks: Record<string, unknown> = {};
              const clearPatch: Record<string, unknown> = {};
              let hasLeafMarks = false;
              for (const [k, v] of Object.entries(emptyLeaf)) {
                if (k !== 'text' && v !== undefined && v !== false) {
                  clearPatch[k] = undefined;
                  if (!isNonInclusiveMark(k)) {
                    leafMarks[k] = v;
                  }
                  hasLeafMarks = true;
                }
              }
              if (hasLeafMarks) {
                tx.setLeafMarks([...nextBlockPath, 0], clearPatch, root);
                if (
                  carriedMarks === null &&
                  Object.keys(leafMarks).length > 0
                ) {
                  carriedMarks = leafMarks;
                }
              }
            }
            if (isNextEmpty && nextBlock.type === 'heading') {
              tx.setNodeProps(
                nextBlockPath,
                { level: undefined, type: 'paragraph' },
                root
              );
            }
          }
          commitCollapsedSelection(tx, {
            offset: 0,
            path: [...nextBlockPath, 0],
          });
          if (carriedMarks !== null) {
            tx.setStoredMarks(carriedMarks);
          }
        }, 'input:insertParagraph');
        scheduleCaretReveal();
        maybeScrollForSoftKeyboard();
        return res;
      };
      if (hasCmdMw('insertBreak')) {
        runCmdMw('insertBreak', {}, runDefaultInsertParagraph);
      } else {
        runDefaultInsertParagraph();
      }
      return;
    }

    if (inputType === 'insertTranspose') {
      if (keydownAdv) {
        keydownAdv.handleBeforeInputTranspose(event, isRange);
      } else {
        void ensureKeydownAdv();
      }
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
    const rawKey =
      event.key === ' '
        ? 'space'
        : event.key.length === 1
          ? event.key.toLowerCase()
          : event.key;
    keyCandidates.push(rawKey);
    const lowerKey = rawKey.toLowerCase();
    if (lowerKey !== rawKey) keyCandidates.push(lowerKey);
    if (event.code) {
      const lowerCode = event.code.toLowerCase();
      if (!keyCandidates.includes(lowerCode)) keyCandidates.push(lowerCode);
      if (lowerCode.startsWith('key') && lowerCode.length === 4) {
        const ch = lowerCode.slice(3);
        if (!keyCandidates.includes(ch)) keyCandidates.push(ch);
      }
    }
    const modCombos: string[][] = [];
    const primaryMod = isApple ? event.metaKey : event.ctrlKey;
    const secondaryMod = isApple ? event.ctrlKey : event.metaKey;
    if (primaryMod && !secondaryMod) {
      const withMod: string[] = ['Mod'];
      if (event.altKey) withMod.push('Alt');
      if (event.shiftKey) withMod.push('Shift');
      modCombos.push(withMod);
    }
    const explicit: string[] = [];
    if (event.metaKey) explicit.push('Meta');
    if (event.ctrlKey) explicit.push('Ctrl');
    if (event.altKey) explicit.push('Alt');
    if (event.shiftKey) explicit.push('Shift');
    modCombos.push(explicit);
    if (!primaryMod && secondaryMod) {
      const fallbackMod: string[] = ['Mod'];
      if (event.altKey) fallbackMod.push('Alt');
      if (event.shiftKey) fallbackMod.push('Shift');
      modCombos.push(fallbackMod);
    }
    const out: string[] = [];
    for (const mods of modCombos) {
      for (const k of keyCandidates) {
        const combo = mods.length > 0 ? `${mods.join('+')}+${k}` : k;
        if (!out.includes(combo)) out.push(combo);
      }
    }
    return out;
  };

  const TABLE_MULTI_CELL_MARK_KEYS = new Set([
    'bold',
    'code',
    'highlight',
    'italic',
    'kbd',
    'strikethrough',
    'subscript',
    'superscript',
    'underline',
  ]);

  const dispatchShortcutEvent = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const kitShortcuts = editor.kit.shortcuts;
    const rtShortcuts = editor._runtimeShortcuts;
    if (kitShortcuts.size === 0 && (!rtShortcuts || rtShortcuts.size === 0)) {
      return;
    }
    let bindings: Array<{
      readonly handler: (ctx: any) => boolean | void;
      readonly pluginKey: string;
      readonly readOnly: boolean;
    }> | null = null;
    if (
      event.key.length === 1 &&
      !event.altKey &&
      (!rtShortcuts || rtShortcuts.size === 0)
    ) {
      const isApple = usesAppleDOMHotkeys(editable.ownerDocument);
      const primaryMod = isApple ? event.metaKey : event.ctrlKey;
      const secondaryMod = isApple ? event.ctrlKey : event.metaKey;
      if (primaryMod && !secondaryMod) {
        const lower = event.key.toLowerCase();
        const directCombo = event.shiftKey
          ? `Mod+Shift+${lower}`
          : `Mod+${lower}`;
        const direct = kitShortcuts.get(directCombo);
        const explicitMod = isApple ? 'Meta' : 'Ctrl';
        const explicitCombo = event.shiftKey
          ? `${explicitMod}+Shift+${lower}`
          : `${explicitMod}+${lower}`;
        if (direct && !kitShortcuts.has(explicitCombo)) {
          bindings = direct;
        }
      }
    }
    if (!bindings) {
      const seen = new Set<unknown>();
      bindings = [];
      for (const combo of collectShortcutCombos(event)) {
        const fromKit = kitShortcuts.get(combo);
        if (fromKit) {
          for (const b of fromKit) {
            if (seen.has(b.handler)) continue;
            seen.add(b.handler);
            bindings.push(b);
          }
        }
        const fromRuntime = rtShortcuts?.get(combo);
        if (fromRuntime) {
          for (const b of fromRuntime) {
            if (seen.has(b.handler)) continue;
            seen.add(b.handler);
            bindings.push(b);
          }
        }
      }
    }
    if (bindings.length === 0) return;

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
        return;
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
    if (
      !isAndroid &&
      (event.key === 'Shift' ||
        event.key === 'Control' ||
        event.key === 'Alt' ||
        event.key === 'Meta' ||
        event.key === 'CapsLock' ||
        event.key === 'AltGraph')
    ) {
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
    if (
      !readOnly &&
      !isAndroid &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'Enter' || event.key === 'Backspace') &&
      curSel?.kind === 'text' &&
      isCollapsedSelection(curSel) &&
      !hasActiveProjectedViewSelection() &&
      !(editor as unknown as { readonly __externalTextHeldSelection?: boolean })
        .__externalTextHeldSelection &&
      !hasUnmountedVirtualizedSelection()
    ) {
      const k = event.key;
      const kLower = k.toLowerCase();
      const codeLower = event.code ? event.code.toLowerCase() : '';
      const kitShortcuts = editor.kit.shortcuts;
      const rtShortcuts = editor._runtimeShortcuts;
      const hasShortcut =
        kitShortcuts.has(k) ||
        kitShortcuts.has(kLower) ||
        (codeLower !== '' && kitShortcuts.has(codeLower)) ||
        Boolean(
          rtShortcuts &&
          (rtShortcuts.has(k) ||
            rtShortcuts.has(kLower) ||
            (codeLower !== '' && rtShortcuts.has(codeLower)))
        );
      if (!hasShortcut) {
        const domSelNow = getDomSel();
        const domSelMatches =
          domSelNow !== null &&
          domSelNow.isCollapsed &&
          selAnchorNode !== null &&
          selAnchorNode === selFocusNode &&
          selAnchorOffset === selFocusOffset &&
          domSelNow.anchorNode === selAnchorNode &&
          domSelNow.anchorOffset === selAnchorOffset;
        if (
          domSelMatches &&
          !isReadOnlyElementPath(curSel.anchor.path) &&
          !findEnclosingVoidPath(curSel.anchor.path)
        ) {
          claimParkedCaretIfNeeded();
          ps.lastExportedCollapsedModelPt = null;
          ps.touchPointerDownInEditable = false;
          (
            editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
          ).__edVirtualHideSuppress = false;
          armPendingKeyboardCaretScroll();
          runEditableKeyDownHandler(editable, event);
          return;
        }
      }
    }
    const isApple = usesAppleDOMHotkeys(editable.ownerDocument);
    if (
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      event.key === 'Home' ||
      event.key === 'End' ||
      event.key === 'PageUp' ||
      event.key === 'PageDown'
    ) {
      selectionClaims.openKeyGesture();
    } else if (
      event.key === 'Backspace' ||
      event.key === 'Delete' ||
      event.key === 'Enter'
    ) {
      claimParkedCaretIfNeeded();
    }
    if (
      event.key !== 'Shift' &&
      event.key !== 'Control' &&
      event.key !== 'Meta' &&
      event.key !== 'Alt' &&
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
      } else if (
        event.key !== 'Shift' &&
        event.key !== 'Alt' &&
        event.key !== 'Meta'
      ) {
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
    const isModifierKey =
      event.key === 'Shift' ||
      event.key === 'Control' ||
      event.key === 'Alt' ||
      event.key === 'Meta' ||
      event.key === 'CapsLock' ||
      event.key === 'AltGraph';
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
        if (
          domSelBeforeShortcut.isCollapsed &&
          domSelBeforeShortcut.anchorNode === selAnchorNode &&
          domSelBeforeShortcut.anchorOffset === selAnchorOffset
        ) {
          alreadyMatchesCached = true;
        } else if (domSelBeforeShortcut.rangeCount === 1) {
          const r = readDOMSelectionRange(domSelBeforeShortcut);
          if (r) {
            alreadyMatchesCached =
              r.collapsed &&
              r.startContainer === selAnchorNode &&
              r.startOffset === selAnchorOffset;
          }
        }
      }
      if (
        !alreadyMatchesCached &&
        domSelBeforeShortcut.anchorNode &&
        domSelBeforeShortcut.focusNode &&
        inEditable(domSelBeforeShortcut.anchorNode) &&
        !isInsideNestedEditorRoot(editable, domSelBeforeShortcut.anchorNode) &&
        !isForeign(domSelBeforeShortcut.anchorNode) &&
        (domSelBeforeShortcut.anchorNode !== selAnchorNode ||
          domSelBeforeShortcut.anchorOffset !== selAnchorOffset ||
          domSelBeforeShortcut.focusNode !== selFocusNode ||
          domSelBeforeShortcut.focusOffset !== selFocusOffset)
      ) {
        onSelectionChange();
      }
    }
    dispatchShortcutEvent(event);
    if (!event.defaultPrevented) {
      runEditableKeyDownHandler(editable, event);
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
    if (keydownAdv) {
      keydownAdv.handleKeyDownPre(event, isApple, getLiveOrActiveTextPoint);
      if (event.defaultPrevented) return;
    } else if (
      event.key === 'Home' ||
      event.key === 'End' ||
      (isApple && event.ctrlKey)
    ) {
      void ensureKeydownAdv();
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
      const findEdge = (
        nodes: readonly Descendant[],
        fromEnd: boolean,
        prefix: number[] = []
      ): Point | null => {
        const startIdx = fromEnd ? nodes.length - 1 : 0;
        const step = fromEnd ? -1 : 1;
        for (let i = startIdx; i >= 0 && i < nodes.length; i += step) {
          const child = nodes[i];
          const path = [...prefix, i];
          if (isTextNode(child)) {
            return { offset: fromEnd ? child.text.length : 0, path };
          }
          if (isElementNode(child)) {
            const hit = findEdge(child.children, fromEnd, path);
            if (hit) return hit;
          }
        }
        return null;
      };
      let startPt = findEdge(children, false);
      let endPt = findEdge(children, true);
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
    if (keydownAdv) {
      keydownAdv.handleKeyDownPost(event, isApple, getLiveOrActiveTextPoint);
    } else if (!event.defaultPrevented) {
      void ensureKeydownAdv();
      if (
        !readOnly &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.shiftKey &&
        event.key === 'Enter'
      ) {
        const sel = getActiveSelection();
        const activePt = getActiveTextPoint();
        if ((sel || activePt) && !isPointOrSelectionReadOnly(sel, activePt)) {
          // native-override: Shift+Enter inserts soft newline through model transaction on keydown
          event.preventDefault();
          performInsertLineBreak(
            sel !== null && !isCollapsedSelection(sel),
            sel
          );
          syncSelectionToDOM();
        }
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

  let clipboardCtrl: InputClipboardController | null = null;
  let clipboardCtrlPromise: Promise<InputClipboardController | null> | null =
    null;
  const ensureClipboard = (): Promise<InputClipboardController | null> => {
    if (clipboardCtrl) return Promise.resolve(clipboardCtrl);
    if (!clipboardCtrlPromise) {
      clipboardCtrlPromise = import('./input-clipboard')
        .then((mod) => {
          if (destroyed) return null;
          if (!clipboardCtrl) {
            clipboardCtrl = mod.createInputClipboardController({
              ORIGIN_PASTE,
              clearPendingNativePaste,
              commitCollapsedSelection,
              commitInsertText,
              comparePoints,
              deleteRangeTx,
              deleteSelectedRange,
              deleteSelectionInTx,
              deleteVoidPaths,
              doc,
              editable,
              editor,
              findEnclosingTableCellPath,
              findEnclosingTablePath,
              findEnclosingVoidPath,
              findFirstLeafPath,
              findLastLeafPoint,
              foreignSurfaces,
              getActiveSelection,
              getActiveTextPoint,
              getDefaultParagraphType,
              getDomSel,
              getEditableActiveElement,
              getLastInteractedEditable: () => lastInteractedEditable,
              getNodeSelectionFocus: () => nodeSelectionFocus,
              getOnPasteResult: () => onPasteResult,
              getPendingNativePaste: () => pendingNativePaste,
              handledClipboardEvents,
              hasCmdMw,
              inEditable,
              insertTextWithStoredMarks,
              isCollapsedSelection,
              isDestroyed: () => destroyed,
              isForeign,
              isInlineTypeName,
              isInsideNestedEditorRoot,
              isInsidePlainTextBlock,
              isInteractiveExternalTarget,
              isPointOrSelectionReadOnly,
              isReadOnly: () => readOnly,
              isSchemaInline,
              isSessionBound,
              isTableCellNode,
              isTableGridNode,
              isTableRowNode,
              isTextOnlyCellNode,
              isVoidBlock,
              isVoidType,
              maybeScrollForSoftKeyboard,
              nextSiblingPath,
              pluginRuntime,
              readNode,
              resolveBlockPathForPoint,
              resolveNodeSelectionFocusTarget,
              root,
              runCmdMw,
              runInputRules,
              runTx,
              setPendingNativePaste: (fn, timer) => {
                pendingNativePaste = fn;
                pendingNativePasteTimer = timer;
              },
              slotView,
              stripReviewMarks,
              syncSelectionToDOM,
              tryArmNativeInsertText,
            });
            const domClipboard =
              root === undefined ? readDomClipboard(editor) : undefined;
            const rootModelEditor =
              root === undefined ? unwrapRootModelEditor(editor) : undefined;
            const rootDomClipboard =
              root === undefined &&
              rootModelEditor &&
              rootModelEditor !== editor
                ? readDomClipboard(rootModelEditor)
                : undefined;
            const extraDomClipboard =
              rootDomClipboard && rootDomClipboard !== domClipboard
                ? rootDomClipboard
                : undefined;
            if (domClipboard || extraDomClipboard) {
              unregisterDomClipboardViews =
                clipboardCtrl.registerDomClipboardViews(
                  domClipboard,
                  extraDomClipboard
                );
            }
          }
          return clipboardCtrl;
        })
        .catch(() => {
          clipboardCtrlPromise = null;
          return null;
        });
    }
    return clipboardCtrlPromise;
  };
  const collectReferencedRoots = (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => clipboardCtrl?.collectReferencedRoots(nodes, docRoots);
  const extractCopySlice = (overrideRoot?: string) =>
    clipboardCtrl?.extractCopySlice(overrideRoot) ?? null;
  const writeSliceToClipboardData = (
    dt: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => clipboardCtrl?.writeSliceToClipboardData(dt, slice) ?? false;
  const writeCopyPayloadToClipboard = (clipboardData: DataTransfer | null) =>
    clipboardCtrl?.writeCopyPayloadToClipboard(clipboardData) ?? false;
  const readDomClipboard = (target: Editor | null | undefined) =>
    (
      target as unknown as
        | {
            readonly api?: {
              readonly dom?: {
                readonly clipboard?: DomClipboardApi;
              };
            };
          }
        | undefined
    )?.api?.dom?.clipboard;

  const unwrapRootModelEditor = (target: Editor): Editor => {
    let cur: Editor = target;
    const seen = new Set<Editor>();
    while (!seen.has(cur)) {
      seen.add(cur);
      const next = EDITOR_INTERNALS.get(cur)?.parentEditor;
      if (!next || next === cur) break;
      cur = next;
    }
    return cur;
  };

  let unregisterDomClipboardViews: (() => void) | null = null;

  const onCopy = (rawEvent: Event) => {
    if (clipboardCtrl) {
      clipboardCtrl.onCopy(rawEvent);
      return;
    }
    void ensureClipboard();
  };
  const onDocumentCopy = (rawEvent: Event) => {
    if (clipboardCtrl) {
      clipboardCtrl.onDocumentCopy(rawEvent);
      return;
    }
    void ensureClipboard();
  };
  const onCut = (rawEvent: Event) => {
    if (clipboardCtrl) {
      clipboardCtrl.onCut(rawEvent);
      return;
    }
    void ensureClipboard();
  };
  const onDocumentCut = (rawEvent: Event) => {
    if (clipboardCtrl) {
      clipboardCtrl.onDocumentCut(rawEvent);
      return;
    }
    void ensureClipboard();
  };

  const snapshotRawClipboard = (
    dt: DataTransfer | null | undefined
  ): DataTransfer | null => {
    if (!dt) return null;
    const dataMap = new Map<string, string>();
    const types = Array.from(dt.types ?? []);
    for (const type of types) {
      try {
        dataMap.set(type, dt.getData(type));
      } catch {
        // ignore
      }
    }
    for (const common of [
      'text/html',
      'text/plain',
      'text/rtf',
      'application/x-editor-fragment',
      'application/x-slate-fragment',
    ]) {
      if (!dataMap.has(common)) {
        try {
          const val = dt.getData(common);
          if (val) dataMap.set(common, val);
        } catch {
          // ignore
        }
      }
    }
    const files = dt.files ? Array.from(dt.files) : [];
    return {
      files: files as unknown as FileList,
      getData: (format: string) => dataMap.get(format) ?? '',
      types,
    } as unknown as DataTransfer;
  };

  const onPaste = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignEditTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    if (clipboardCtrl) {
      clipboardCtrl.handlePaste(rawEvent, true);
      return;
    }
    const event = rawEvent as ClipboardEvent;
    if (
      readOnly ||
      isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      // native-override: block native clipboard paste mutation while editor or target selection is read-only
      event.preventDefault();
      return;
    }
    const html = event.clipboardData?.getData('text/html') ?? '';
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!html && !text && !event.clipboardData) return;
    // native-override: defer clipboard paste into model transaction once lazy clipboard controller loads
    event.preventDefault();
    const boundSession = editor.getSession();
    const boundEpoch = boundSession.epoch;
    const boundDocVersion = editor.read.docVersion();
    const boundSelection = getActiveSelection();
    const fallbackPoint = getActiveTextPoint();
    const snapshotDt = snapshotRawClipboard(event.clipboardData);
    void ensureClipboard().then((ctrl) => {
      ctrl?.handleDeferredPaste({
        boundDocVersion,
        boundEpoch,
        boundSelection,
        boundSession,
        fallbackPoint,
        html,
        snapshotDt,
        text,
      });
    });
  };

  const onDocumentPaste = (rawEvent: Event) => {
    if (clipboardCtrl) {
      clipboardCtrl.handleDocumentPaste(rawEvent);
      return;
    }
    void ensureClipboard();
  };

  let pointerDrag: InputPointerDragController | null = null;
  let pointerDragPromise: Promise<InputPointerDragController | null> | null =
    null;
  const ensurePointerDrag = (): Promise<InputPointerDragController | null> => {
    if (pointerDrag) return Promise.resolve(pointerDrag);
    if (!pointerDragPromise) {
      pointerDragPromise = Promise.all([
        import('./input-pointer-drag'),
        ensureClipboard(),
      ])
        .then(([mod, clip]) => {
          if (destroyed || !clip) return null;
          if (!pointerDrag) {
            pointerDrag = mod.createInputPointerDragController({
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
              decodeBuiltInClipboardSlice: clip.decodeBuiltInClipboardSlice,
              decodeBuiltInClipboardSlicePayload:
                clip.decodeBuiltInClipboardSlicePayload,
              deleteSelectedRange,
              deleteSelectionInTx,
              doc,
              editable,
              editor,
              editorSupportsRichHtml: clip.editorSupportsRichHtml,
              extractCopySlice,
              extractSingleUrlMatchingHtml: clip.extractSingleUrlMatchingHtml,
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
              getUploadSubmitFn: clip.getUploadSubmitFn,
              hasAttr,
              inEditable,
              isCodeBlockType,
              isCollapsedSelection,
              isDestroyed: () => destroyed,
              isElOrWidgetDom,
              isForeign,
              isForeignClipboardTarget: clip.isForeignClipboardTarget,
              isHardForeignTarget,
              isInlineTypeName,
              isInsideNestedEditorRoot,
              isObjectBlock,
              isReadOnly: () => readOnly,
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
              selectionClaims:
                selectionClaims as unknown as ViewSelectionClaims,
              setCachedDomSel,
              setLastInteractedEditable: (el) => {
                lastInteractedEditable = el;
              },
              slotView,
              stripReviewMarks,
              syncSelectionToDOM,
              withRoot,
              writeCopyPayloadToClipboard,
              writeSliceToClipboardData,
            });
            doc.addEventListener('pointermove', onPointerMoveDoc);
          }
          return pointerDrag;
        })
        .catch(() => {
          pointerDragPromise = null;
          return null;
        });
    }
    return pointerDragPromise;
  };
  const hasRichPointerPlugins =
    editor.kit.pluginsByKey.has('table') ||
    editor.kit.pluginsByKey.has('dnd') ||
    editor.kit.pluginsByKey.has('board') ||
    editor.kit.pluginsByKey.has('media') ||
    editor.kit.pluginsByKey.has('image');
  const hasRichKeyPlugins =
    hasRichPointerPlugins ||
    editor.kit.pluginsByKey.has('codeBlock') ||
    editor.kit.pluginsByKey.has('callout') ||
    editor.kit.pluginsByKey.has('toggle') ||
    editor.kit.pluginsByKey.has('blockquote') ||
    editor.kit.pluginsByKey.has('horizontalRule');
  const hasPluginTransferFormats = editor.kit.pluginsOrdered.some((entry) => {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    return Boolean(spec.dataTransferFormats || spec.formats);
  });
  if (hasRichPointerPlugins) {
    void ensurePointerDrag();
  }
  if (hasRichPointerPlugins || hasPluginTransferFormats) {
    void ensureClipboard();
  }
  if (hasRichKeyPlugins) {
    void ensureKeydownAdv();
  }

  const onDragStart = (rawEvent: Event) => {
    if (pointerDrag) {
      pointerDrag.onDragStart(rawEvent);
      return;
    }
    const preTarget = rawEvent.composedPath?.()[0] ?? rawEvent.target;
    void ensurePointerDrag().then((ctrl) => {
      if (!destroyed) ctrl?.onDragStart(rawEvent, preTarget);
    });
  };
  const onDragOverText = (rawEvent: Event) => {
    if (pointerDrag) {
      pointerDrag.onDragOverText(rawEvent);
      return;
    }
    void ensurePointerDrag();
  };
  const onDropText = (rawEvent: Event) => {
    if (pointerDrag) {
      pointerDrag.onDropText(rawEvent);
      return;
    }
    void ensurePointerDrag().then((ctrl) => {
      if (!destroyed) ctrl?.onDropText(rawEvent);
    });
  };
  const onDragEndText = () => {
    pointerDrag?.onDragEndText();
  };
  const onDragLeaveEditable = (rawEvent: Event) => {
    pointerDrag?.onDragLeaveEditable(rawEvent);
  };
  let lastPortalCtrlTarget: EventTarget | null = null;
  let lastPortalCtrlResult = false;
  const isWidgetPortalControlTarget = (target: EventTarget | null): boolean => {
    if (target === lastPortalCtrlTarget) return lastPortalCtrlResult;
    lastPortalCtrlTarget = target;
    if (!(target instanceof HTMLElement)) {
      lastPortalCtrlResult = false;
      return false;
    }
    const tag = target.tagName;
    if (
      tag !== 'BUTTON' &&
      tag !== 'INPUT' &&
      tag !== 'SELECT' &&
      tag !== 'TEXTAREA'
    ) {
      lastPortalCtrlResult = false;
      return false;
    }
    lastPortalCtrlResult =
      target.closest('[data-widget-portal="true"]') !== null;
    return lastPortalCtrlResult;
  };
  const onPointerDownCaptureEditable = (event: Event) => {
    if (isWidgetPortalControlTarget(event.target)) return;
    if (pointerDrag) {
      pointerDrag.onPointerDownCaptureEditable(event);
      return;
    }
    void ensurePointerDrag();
  };
  const onPointerDownEditable = (event: Event) => {
    if (isWidgetPortalControlTarget(event.target)) return;
    if (pointerDrag) {
      pointerDrag.onPointerDownEditable(event);
      return;
    }
    if (isHardForeignTarget(event.target)) return;
    lastInteractedEditable = editable;
    ps.pointerDownInEditable = true;
    if (event.type === 'pointerdown') selectionClaims.onPointerDown();
    else if (event.type === 'mousedown') selectionClaims.onMouseDown();
    void ensurePointerDrag();
  };
  const onPointerDownDoc = (rawEvent: Event) => {
    if (isWidgetPortalControlTarget(rawEvent.target)) return;
    if (pointerDrag) {
      pointerDrag.onPointerDownDoc(rawEvent);
      return;
    }
    ps.pointerDownInDoc = true;
    ps.pendingKeyNavClamp = null;
    ps.focusNonTextGuardUntil = 0;
    clearProgrammaticExportGuard();
  };
  const onPointerMoveDoc = (rawEvent: Event) => {
    pointerDrag?.onPointerMoveDoc(rawEvent);
  };
  const onPointerUpDoc = (rawEvent: Event) => {
    if (
      !ps.pointerDownInEditable &&
      !ps.pointerDownInDoc &&
      isWidgetPortalControlTarget(rawEvent.target)
    ) {
      return;
    }
    if (pointerDrag) {
      pointerDrag.onPointerUpDoc(rawEvent);
      return;
    }
    ps.pointerDownInEditable = false;
    ps.pointerDownInDoc = false;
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
    if (!keydownAdv) return;
    if (
      !compLease.active &&
      !isAndroid &&
      !pendingAndroidCtrlDelete &&
      selAnchorNode !== null &&
      selAnchorNode === selFocusNode &&
      selAnchorOffset === selFocusOffset &&
      editor.read.selection()?.kind === 'text'
    ) {
      const domSel = getDomSel();
      const r =
        domSel && domSel.rangeCount === 1
          ? readDOMSelectionRange(domSel)
          : null;
      if (r) {
        if (
          r.collapsed &&
          r.startContainer === selAnchorNode &&
          r.startOffset === selAnchorOffset
        ) {
          return;
        }
      } else if (
        domSel?.isCollapsed &&
        domSel.anchorNode === selAnchorNode &&
        domSel.anchorOffset === selAnchorOffset
      ) {
        return;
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

  const listeners: ReadonlyArray<
    readonly [EventTarget, string, EventListener, boolean?]
  > = [
    [editable, 'pointerdown', onPointerDownCaptureEditable, true],
    [editable, 'pointerdown', onPointerDownEditable],
    [editable, 'mousedown', onPointerDownEditable],
    [editable, 'focus', onFocusEditable],
    [editable, 'blur', onBlur],
    [editable, 'compositionstart', onCompositionStart],
    [editable, 'compositionupdate', onCompositionUpdate],
    [editable, 'compositionend', onCompositionEnd],
    [editable, 'beforeinput', onBeforeInput],
    [editable, 'input', onInput],
    [editable, 'keydown', onKeyDown],
    [editable, 'keyup', onKeyUpEditable],
    [editable, 'copy', onCopy],
    [editable, 'cut', onCut],
    [editable, 'paste', onPaste],
    [dragStartTarget, 'dragstart', onDragStart],
    [editable, 'dragover', onDragOverText],
    [editable, 'dragleave', onDragLeaveEditable],
    [editable, 'drop', onDropText],
    [editable, 'dragend', onDragEndText],
    [editable, 'click', onClick],
    [doc, 'pointerdown', onPointerDownDoc],
    [doc, 'mousedown', onPointerDownDoc],
    [doc, 'pointerup', onPointerUpDoc],
    [doc, 'mouseup', onPointerUpDoc],
    [doc, 'focusin', onDocumentFocusIn],
    [doc, 'copy', onDocumentCopy],
    [doc, 'cut', onDocumentCut],
    [doc, 'paste', onDocumentPaste],
    [doc, 'keydown', onDocumentReadOnlyKeyDown],
    [doc, 'selectionchange', onDocumentSelectionChange],
  ];
  for (const [target, type, fn, capture] of listeners) {
    target.addEventListener(type, fn, capture);
  }

  const unsubCompositionTrack = editor.subscribe((commit) => {
    if (!compLease.active || !compSelection) return;
    const isRemoteCommit =
      commit.meta.origin === 'remote' ||
      commit.meta.origin === 'sync:remote' ||
      commit.tags.includes('remote');
    const extractMatchingSetSelection = (
      next: Selection | null
    ): TextSelection | null => {
      if (!next || next.kind !== 'text') return null;
      const selRoot = next.root === 'main' ? undefined : next.root;
      const rawAnchorRoot = readPointRoot(next.anchor);
      const anchorRoot =
        selRoot ?? (rawAnchorRoot === 'main' ? undefined : rawAnchorRoot);
      if (anchorRoot !== root) return null;
      return {
        anchor: {
          offset: next.anchor.offset,
          path: [...next.anchor.path],
          ...(root !== undefined ? { root } : {}),
        },
        focus: {
          offset: next.focus.offset,
          path: [...next.focus.path],
          ...(root !== undefined ? { root } : {}),
        },
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      };
    };
    let nextSel: TextSelection | null = compSelection;
    for (let stepIdx = 0; stepIdx < commit.steps.length; stepIdx += 1) {
      const step = commit.steps[stepIdx];
      if (step.kind === 'setSelection') {
        if (!isRemoteCommit) {
          const explicit = extractMatchingSetSelection(step.next);
          if (explicit) nextSel = explicit;
        }
        continue;
      }
      if (!nextSel) break;
      const nextAnchor = mapPoint(nextSel.anchor, step, nextSel.root);
      const nextFocus = mapPoint(nextSel.focus, step, nextSel.root);
      if (!nextAnchor || !nextFocus) {
        const surviving = nextAnchor ?? nextFocus;
        if (surviving) {
          nextSel = {
            anchor: withRoot(surviving),
            focus: withRoot(surviving),
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          };
          continue;
        }
        // Relocate compSelection onto nearest surviving leaf in commit.after instead of dropping it.
        const afterDoc = commit.after;
        const rootChildren = root
          ? afterDoc.roots && Object.hasOwn(afterDoc.roots, root)
            ? afterDoc.roots[root]
            : []
          : afterDoc.children;
        let relocated: Point | null = null;
        let searchPath = nextSel.anchor.path;
        while (searchPath.length > 0 && !relocated) {
          const parentPath = searchPath.slice(0, -1);
          const idx = searchPath.at(-1) ?? 0;
          const siblings =
            parentPath.length === 0
              ? rootChildren
              : (() => {
                  const pNode = getNodeAtDoc(afterDoc, parentPath, root);
                  return pNode && isElementNode(pNode) ? pNode.children : null;
                })();
          if (siblings && siblings.length > 0) {
            if (idx > 0) {
              const prevIdx = Math.min(idx - 1, siblings.length - 1);
              relocated = findLastLeafPoint(siblings[prevIdx], [
                ...parentPath,
                prevIdx,
              ]);
            } else {
              const sib = siblings[0];
              relocated = isTextNode(sib)
                ? { offset: 0, path: [...parentPath, 0] }
                : {
                    offset: 0,
                    path: findFirstLeafPath(sib.children, [...parentPath, 0]),
                  };
            }
            break;
          }
          searchPath = parentPath;
        }
        if (!relocated && rootChildren.length > 0) {
          relocated = {
            offset: 0,
            path: findFirstLeafPath(rootChildren, []),
          };
        }
        nextSel = relocated
          ? {
              anchor: withRoot(relocated),
              focus: withRoot(relocated),
              kind: 'text',
              ...(root !== undefined ? { root } : {}),
            }
          : null;
        if (!isRemoteCommit) {
          for (let j = stepIdx + 1; j < commit.steps.length; j += 1) {
            const later = commit.steps[j];
            if (later.kind === 'setSelection') {
              const explicit = extractMatchingSetSelection(later.next);
              if (explicit) nextSel = explicit;
            }
          }
        }
        break;
      }
      nextSel = {
        ...nextSel,
        anchor: nextAnchor,
        focus: nextFocus,
      };
    }
    compSelection = nextSel;
    if (nextSel) {
      const nextBlockIdx = nextSel.anchor.path[0] ?? 0;
      if (nextBlockIdx !== compLease.blockIndex) {
        slotView.unpinBlock?.(compLease.blockIndex, 'composition');
        compLease.blockIndex = nextBlockIdx;
        slotView.pinBlock?.(nextBlockIdx, 'composition');
      }
    }
  });

  return {
    destroy: () => {
      destroyed = true;
      stopDragAutoScroll();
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
      clearPendingNativePaste();
      ps.touchPointerDownInEditable = false;
      ps.pointerDownShiftKey = false;
      ps.sawMarqueeDuringPointer = false;
      ps.allowVirtualizedPointerUp = false;
      pendingNonCancelableInsert = null;
      settledCompEndData = null;
      settledCompEndSeq += 1;
      ps.tripleClickedBlockPath = null;
      cancelPreeditCaretInput?.();
      cancelPreeditCaretInput = null;
      clearPendingSelectionImport();
      clearProgrammaticExportGuard();
      unsubCompositionTrack();
      unregisterDomClipboardViews?.();
      unregisterDomClipboardViews = null;
      if (lastInteractedEditable === editable) lastInteractedEditable = null;
      clearPendingKeyboardCaretScroll();
      cancelCaretReveal();
      cancelTimers();
      ps.focusNonTextGuardUntil = 0;
      selAnchorNode = null;
      selFocusNode = null;
      lastSyncedSelectionRef = null;
      lastSyncedSession = null;
      lastSyncedEpoch = -1;
      visualViewport?.removeEventListener('resize', onVisualViewportResize);
      pointerDrag?.destroy();
      pointerDrag = null;
      clipboardCtrl = null;
      keydownAdv = null;
      selectionClaims.destroy();
      doc.removeEventListener('pointermove', onPointerMoveDoc);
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
      clearPendingSelectionImport();
      clearPendingNativePaste();
      cancelCaretReveal();
      lastRevealedCaretKey = '';
      stopDragAutoScroll();
      ps.tripleClickedBlockPath = null;
      pendingNativeInsert = null;
      pendingNonCancelableInsert = null;
      settledCompEndData = null;
      settledCompEndSeq += 1;
      ps.pointerDownShiftKey = false;
      ps.sawMarqueeDuringPointer = false;
      ps.allowVirtualizedPointerUp = false;
      ps.pendingKeyNavClamp = null;
      ps.pointerDownTableAnchor = null;
      ps.pointerDownDragAnchor = null;
      ps.focusNonTextGuardUntil = 0;
      clearPendingKeyboardCaretScroll();
      resetComposition();
      cancelTimers();
      options.dragRuntime?.resetDrag();
      pointerDrag?.onSessionSwapped();
      selAnchorNode = null;
      selFocusNode = null;
      lastSyncedSelectionRef = null;
      lastSyncedSession = null;
      lastSyncedEpoch = -1;
    },
    syncSelectionToDOM,
    updateNodeSelectionFocus: (next) => {
      nodeSelectionFocus = next;
    },
    updatePasteResult: (handler) => {
      onPasteResult = handler;
    },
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
