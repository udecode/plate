import {
  AuthoredPolicyPort,
  claimViewCaret,
  type CompiledSchema,
  ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  extractSlice,
  getNodeAtDoc,
  hasPeerViews,
  HistoryReplayPort,
  holdsViewCaret,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  isElementNode,
  isTextNode,
  type NodeKey,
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
import { EDITOR_INTERNALS, getRawSession } from '../core/commit-pipeline';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { getEditorViewAuthored } from '../core/editor-view';
import { definePlugin, type PluginSpec } from '../core/plugins';
import { mapPoint } from '../core/step-mapping';
import {
  beginDragSession,
  endActiveDragSession,
  isCopyModifierActive,
  readActiveDragSession,
  readMatchingDragSession,
  recordDragOverCoordinates,
  resolveDropCoordinates,
} from './drag-runtime';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import { usesAppleDOMHotkeys } from './hotkeys';
import {
  attachFragmentMetadataToHtml,
  serializeClipboardSliceHtml,
} from './html-render';
import {
  createCompositionLease,
  delayAndroidKey,
  ensureSelectionVisible,
  getCaretViewportRect,
  handleBeforeInputIme,
  isComposingKeyEvent,
  scheduleFlushSoon,
} from './ime-runtime';
import {
  collectOwnLeafTextNodes,
  computeTextDiff,
  getContentContainer,
  resolveDecoratedDOMPoint,
  toDOMPoint,
} from './reconciler';
import { ViewSelectionClaims } from './selection-claims';
import {
  clearDOMSelection,
  type DOMSelectionPoints,
  getSelectionForEditable,
  isOwnedBlockVoidContentNode,
  modifyDOMSelection,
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
const BIDI_RTL_RE =
  /[\u0590-\u08FF\u200F\u202B\u202E\uFB1D-\uFDFF\uFE70-\uFEFC]/;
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

function decodeBuiltInClipboardSlicePayload(raw: string): {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
} | null {
  const normalize = (
    parsed: unknown
  ): {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly records?: Readonly<Record<string, unknown>>;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const outer = parsed as Record<string, unknown>;
    const rec =
      outer.slice &&
      typeof outer.slice === 'object' &&
      !Array.isArray(outer.slice)
        ? (outer.slice as Record<string, unknown>)
        : outer;
    const rawContent = Array.isArray(rec.content)
      ? rec.content
      : Array.isArray(rec.fragment)
        ? rec.fragment
        : null;
    if (!rawContent || rawContent.length === 0) return null;
    const openStart =
      typeof rec.openStart === 'number' &&
      Number.isSafeInteger(rec.openStart) &&
      rec.openStart >= 0
        ? rec.openStart
        : 0;
    const openEnd =
      typeof rec.openEnd === 'number' &&
      Number.isSafeInteger(rec.openEnd) &&
      rec.openEnd >= 0
        ? rec.openEnd
        : 0;
    const roots =
      rec.roots && typeof rec.roots === 'object' && !Array.isArray(rec.roots)
        ? (rec.roots as Readonly<Record<string, readonly Descendant[]>>)
        : undefined;
    const records =
      rec.records &&
      typeof rec.records === 'object' &&
      !Array.isArray(rec.records)
        ? (rec.records as Readonly<Record<string, unknown>>)
        : undefined;
    return {
      content: rawContent as readonly Descendant[],
      openEnd,
      openStart,
      ...(records ? { records } : {}),
      ...(roots ? { roots } : {}),
    };
  };
  const tryParse = (text: string) => {
    try {
      return normalize(JSON.parse(text));
    } catch {
      return null;
    }
  };
  const direct = tryParse(raw);
  if (direct) return direct;
  try {
    const bytes =
      typeof globalThis.atob === 'function' ? globalThis.atob(raw) : '';
    if (!bytes) return null;
    return tryParse(bytes) ?? tryParse(decodeURIComponent(bytes));
  } catch {
    return null;
  }
}

const LEGACY_SLICE_MIME = [
  'application/x',
  'platejs'.slice(0, 5),
  'slice',
].join('-');
const LEGACY_FRAGMENT_MIME = [
  'application/x',
  'platejs'.slice(0, 5),
  'fragment',
].join('-');
const LEGACY_PL_FRAGMENT_MIME = [
  'application/x',
  ['pl', 'ite'].join(''),
  'fragment',
].join('-');

function readPointRoot(point: { readonly root?: string }): string | undefined {
  return point.root;
}

function parseClipboardHtmlDoc(doc: Document, html: string): Document | null {
  const docCtor =
    doc.defaultView?.Document ??
    (typeof Document === 'function' ? Document : undefined);
  if (typeof docCtor?.parseHTMLUnsafe === 'function') {
    return docCtor.parseHTMLUnsafe(html);
  }
  const inertDoc = doc.implementation?.createHTMLDocument?.('');
  if (!inertDoc) return null;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  inertDoc.body.innerHTML = bodyMatch
    ? bodyMatch[1]
    : html.replace(/<meta\b[^>]*>/gi, '');
  return inertDoc;
}

function decodeBuiltInClipboardSlice(
  clipboardData: DataTransfer | null | undefined,
  html: string
) {
  if (clipboardData && typeof clipboardData.getData === 'function') {
    const rawSlice =
      clipboardData.getData(LEGACY_SLICE_MIME) ||
      clipboardData.getData(LEGACY_FRAGMENT_MIME) ||
      clipboardData.getData('application/x-editor-fragment');
    if (rawSlice) {
      const parsed = decodeBuiltInClipboardSlicePayload(rawSlice);
      if (parsed) return parsed;
    }
  }
  const effectiveHtml =
    html ||
    (clipboardData && typeof clipboardData.getData === 'function'
      ? clipboardData.getData('text/html')
      : '');
  if (effectiveHtml) {
    const attrMatch =
      /data-(?:plate-slice|plate-fragment|editor-fragment)=(?:"([^"]*)"|'([^']*)')/i.exec(
        effectiveHtml
      );
    const rawAttr = attrMatch?.[1] ?? attrMatch?.[2];
    if (rawAttr) {
      const decoded = rawAttr
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&');
      const parsed = decodeBuiltInClipboardSlicePayload(decoded);
      if (parsed) return parsed;
    }
  }
  return null;
}

function encodeEditorFragment(payload: unknown): string {
  const encoded = encodeURIComponent(JSON.stringify(payload));
  return typeof globalThis.btoa === 'function' ? globalThis.btoa(encoded) : '';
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

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function findWordBoundaryBackwardOffset(text: string, offset: number): number {
  let i = Math.max(0, Math.min(offset, text.length));
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  if (i > 0) {
    if (WORD_CHAR_RE.test(text[i - 1])) {
      while (i > 0 && WORD_CHAR_RE.test(text[i - 1])) i -= 1;
    } else {
      while (
        i > 0 &&
        !/\s/.test(text[i - 1]) &&
        !WORD_CHAR_RE.test(text[i - 1])
      ) {
        i -= 1;
      }
    }
  }
  return i;
}

function findWordBoundaryForwardOffset(text: string, offset: number): number {
  let i = Math.max(0, Math.min(offset, text.length));
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (i < text.length) {
    if (WORD_CHAR_RE.test(text[i])) {
      while (i < text.length && WORD_CHAR_RE.test(text[i])) i += 1;
    } else {
      while (
        i < text.length &&
        !/\s/.test(text[i]) &&
        !WORD_CHAR_RE.test(text[i])
      ) {
        i += 1;
      }
    }
  }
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
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      const parent = el.parentNode;
      if (parent === editable) directChild = el;
      const isTopLevelEl =
        parent === editable ||
        (parent instanceof Element &&
          getAttr(parent, 'data-virtual-slot') === 'true' &&
          parent.parentNode === editable);
      const isVirtualDirect = getAttr(el, 'data-virtual-slot') === 'true';
      if (
        isTopLevelEl &&
        typeof el.__edBlockIdx === 'number' &&
        (parent !== editable ||
          isVirtualDirect ||
          editable.children[el.__edBlockIdx] === el)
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

/** Attaches keyboard, pointer, clipboard, and selection input listeners to an editable element. */
export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountEditorOptions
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
  let lastBeforeInputHandled = false;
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
  let tripleClickedBlockPath: Path | null = null;
  let touchPointerDownInEditable = false;
  let touchPointerResetTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerDownShiftKey = false;
  let allowVirtualizedPointerUp = false;
  let dragAutoScrollRafId: number | null = null;
  let dragAutoScrollDirection: -1 | 0 | 1 = 0;
  let dragAutoScrollLastTime = 0;
  let dragAutoScrollRemainder = 0;
  let lastDragClientX = 0;
  let lastDragClientY = 0;
  let hasDragClientPos = false;
  const stopDragAutoScroll = () => {
    if (dragAutoScrollRafId !== null) {
      globalThis.cancelAnimationFrame?.(dragAutoScrollRafId);
      dragAutoScrollRafId = null;
    }
    dragAutoScrollDirection = 0;
    dragAutoScrollLastTime = 0;
    dragAutoScrollRemainder = 0;
  };
  let focusNonTextGuardUntil = 0;
  let pointerUpSelectionSync = false;
  let pointerUpSelectionSyncTimer: ReturnType<typeof setTimeout> | null = null;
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
  const scrollCaretIntoViewIfNeeded = (
    editableEl: HTMLElement,
    domRange: globalThis.Range | null
  ): void => {
    if (!domRange) return;
    const ownerDoc = editableEl.ownerDocument;
    const viewWin = ownerDoc.defaultView;
    if (!viewWin) return;
    let caretRect: DOMRect | null = null;
    try {
      const probe = domRange.cloneRange();
      probe.collapse(false);
      const r = probe.getClientRects()[0] ?? probe.getBoundingClientRect();
      if (r && (r.height > 0 || r.width > 0)) {
        caretRect = r;
      } else {
        const containerNode = probe.endContainer;
        const containerEl =
          containerNode.nodeType === 1
            ? (containerNode as HTMLElement)
            : containerNode.parentElement;
        const elRect = containerEl?.getBoundingClientRect?.();
        if (elRect && (elRect.height > 0 || elRect.width > 0)) {
          caretRect = elRect;
        }
      }
    } catch {
      return;
    }
    if (!caretRect || caretRect.height <= 0) return;

    const isScrollableAncestor = (el: HTMLElement | null): boolean => {
      if (!el || el === ownerDoc.body || el === ownerDoc.documentElement) {
        return false;
      }
      const ov = viewWin.getComputedStyle?.(el)?.overflowY;
      return (
        (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
        el.scrollHeight > el.clientHeight + 1
      );
    };
    let container: HTMLElement | null = null;
    const explicitScroll = options.scrollContainer ?? null;
    if (explicitScroll && isScrollableAncestor(explicitScroll)) {
      container = explicitScroll;
    } else {
      let cur: HTMLElement | null = editableEl;
      while (cur && cur !== ownerDoc.body && cur !== ownerDoc.documentElement) {
        if (isScrollableAncestor(cur)) {
          container = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }
    if (!container) return;

    const box = container.getBoundingClientRect?.();
    if (!box || box.height <= 0) return;
    const margin = Math.max(
      0,
      Math.min(24, Math.max(0, (box.height - caretRect.height) / 2))
    );
    if (caretRect.top < box.top + margin) {
      container.scrollTop -= box.top + margin - caretRect.top;
    } else if (caretRect.bottom > box.bottom - margin) {
      container.scrollTop += caretRect.bottom - (box.bottom - margin);
    }
  };
  let programmaticExportGuard = false;
  let programmaticExportTimer: ReturnType<typeof setTimeout> | null = null;
  let lastExportedCollapsedModelPt: Point | null = null;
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
  let pointerDownInDoc = false;
  let pointerAnchorMemberIdx: number | null = null;
  let pointerDownTableAnchor: Point | null = null;
  let pointerDownDragAnchor: Point | null = null;
  let pendingKeyNavClamp: {
    readonly anchor: Point;
    readonly memberIdx: number;
    readonly shiftKey: boolean;
  } | null = null;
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
  const resolveSelectedTableCells = (
    rawSel: Selection | null,
    targetRoot: string | undefined = root
  ): {
    readonly cellPaths: readonly Path[];
    readonly maxCol: number;
    readonly maxRow: number;
    readonly minCol: number;
    readonly minRow: number;
    readonly tableNode: ElementNode;
    readonly tablePath: Path;
  } | null => {
    if (!rawSel) return null;
    const rawSelRoot =
      'root' in rawSel && typeof rawSel.root === 'string'
        ? rawSel.root === 'main'
          ? undefined
          : rawSel.root
        : undefined;
    if (rawSelRoot !== targetRoot) return null;
    const readNodeAt = (p: Path) => editor.read.node(p, targetRoot);

    let tablePath: Path | null = null;
    let candidatePaths: readonly Path[] = [];

    if (rawSel.kind === 'grid') {
      ({ tablePath } = rawSel);
      const explicitPaths =
        'paths' in rawSel &&
        Array.isArray((rawSel as { readonly paths?: unknown }).paths)
          ? ((rawSel as { readonly paths: readonly Path[] }).paths ?? [])
          : [];
      if (explicitPaths.length > 0) {
        candidatePaths = explicitPaths;
      } else {
        const minR = Math.min(rawSel.anchorCell[0], rawSel.focusCell[0]);
        const maxR = Math.max(rawSel.anchorCell[0], rawSel.focusCell[0]);
        const minC = Math.min(rawSel.anchorCell[1], rawSel.focusCell[1]);
        const maxC = Math.max(rawSel.anchorCell[1], rawSel.focusCell[1]);
        const derived: Path[] = [];
        for (let r = minR; r <= maxR; r += 1) {
          for (let c = minC; c <= maxC; c += 1) {
            derived.push([...tablePath, r, c]);
          }
        }
        candidatePaths = derived;
      }
    } else if (rawSel.kind === 'node' && rawSel.paths.length > 0) {
      const first = rawSel.paths[0];
      if (first.length < 3) return null;
      const firstNode = readNodeAt(first);
      if (!isTableCellNode(firstNode)) return null;
      const commonTablePath = first.slice(0, -2);
      const tbl = readNodeAt(commonTablePath);
      if (!tbl || !isElementNode(tbl) || !isTableGridNode(tbl)) return null;
      for (const p of rawSel.paths) {
        if (p.length !== commonTablePath.length + 2) return null;
        for (let d = 0; d < commonTablePath.length; d += 1) {
          if (p[d] !== commonTablePath[d]) return null;
        }
        if (!isTableCellNode(readNodeAt(p))) return null;
      }
      tablePath = commonTablePath;
      candidatePaths = rawSel.paths;
    } else {
      return null;
    }

    if (!tablePath || candidatePaths.length === 0) return null;
    const tableNode = readNodeAt(tablePath);
    if (
      !tableNode ||
      !isElementNode(tableNode) ||
      !isTableGridNode(tableNode)
    ) {
      return null;
    }

    const depth = tablePath.length;
    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;
    let minCol = Number.POSITIVE_INFINITY;
    let maxCol = Number.NEGATIVE_INFINITY;
    const validPaths: Path[] = [];
    for (const p of candidatePaths) {
      if (p.length !== depth + 2) continue;
      const r = p[depth];
      const c = p[depth + 1];
      if (typeof r !== 'number' || typeof c !== 'number') continue;
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;
      validPaths.push(p);
    }
    if (validPaths.length === 0 || !Number.isFinite(minRow)) return null;
    return {
      cellPaths: validPaths,
      maxCol,
      maxRow,
      minCol,
      minRow,
      tableNode,
      tablePath,
    };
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
    const authoredView = getEditorViewAuthored(editor);
    const authoredPort = authoredView
      ? undefined
      : (editor.getPort(AuthoredPolicyPort) as
          | {
              readonly getMode?: () => 'editing' | 'suggesting';
              readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
            }
          | undefined);
    const authoredViewMode = authoredPort?.getViewMode?.();
    const isAuthoredPreview = authoredView
      ? 'preview' in authoredView && authoredView.preview !== undefined
      : authoredViewMode === 'accepted' || authoredViewMode === 'proposed';
    return authoredView
      ? !isAuthoredPreview &&
          'intent' in authoredView &&
          authoredView.intent === 'propose'
      : !isAuthoredPreview && authoredPort?.getMode?.() === 'suggesting';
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
  const editorSupportsRichHtml = (): boolean => {
    if (editor.kit.schema.nodes.size > 0) return true;
    if (editor.kit.domLeafSpecs.length > 0) return true;
    for (const entry of editor.kit.pluginsOrdered) {
      const rawSchema = entry.handle.spec.schema as
        | { readonly elements?: unknown; readonly properties?: unknown }
        | undefined;
      if (rawSchema?.elements || rawSchema?.properties) return true;
    }
    return false;
  };
  const createPasteTaggedEditor = (): Editor =>
    Object.create(editor, {
      tx: {
        value: (
          fn: (tx: Transaction) => void,
          opts?: Parameters<Editor['tx']>[1]
        ) => {
          const prevTags = opts?.tags;
          const nextTags =
            typeof prevTags === 'string'
              ? prevTags === 'paste'
                ? [prevTags]
                : [prevTags, 'paste']
              : prevTags
                ? prevTags.includes('paste')
                  ? prevTags
                  : [...prevTags, 'paste']
                : ['paste'];
          return editor.tx(fn, {
            ...opts,
            origin:
              opts?.origin && opts.origin !== 'dom:paste-html'
                ? opts.origin
                : ORIGIN_PASTE,
            tags: nextTags,
          });
        },
      },
    }) as Editor;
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
  const findEnclosingObjectBlockPath = (path: Path): Path | null => {
    for (let len = 1; len <= path.length; len += 1) {
      const prefix = path.slice(0, len);
      const node = readNode(prefix);
      if (isObjectBlock(node)) return prefix;
    }
    return null;
  };
  const getObjectBlockTextLength = (node: Descendant): number => {
    if (isTextNode(node)) return node.text.length;
    let total = 0;
    for (const ch of node.children) total += getObjectBlockTextLength(ch);
    return total;
  };
  const findElementDomForPath = (path: Path): HTMLElement | null => {
    if (path.length === 0) return null;
    const blockEl = slotView.getBlockElement(path[0]);
    if (!blockEl || path.length === 1) return blockEl;
    const node = readNode(path);
    const key = node ? editor.read.key(node, root) : null;
    if (key !== null) {
      const keyStr = String(key);
      const found = blockEl.querySelector<HTMLElement>(
        `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"], [data-node-key="${keyStr}"]`
      );
      if (found) return found;
    }
    return blockEl;
  };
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
  const hasEnterableCaption = (
    blockPath: Path,
    blockNode: ElementNode
  ): boolean => {
    const blockEl = findElementDomForPath(blockPath);
    if (!blockEl) return getObjectBlockTextLength(blockNode) > 0;
    const captionEl = findObjectCaptionEl(blockEl);
    if (!captionEl) return false;
    return isCaptionElementVisible(captionEl, blockEl);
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
  const deleteVoidPaths = (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ): boolean => {
    const rawValid = paths
      .filter((p) => p.length > 0 && readNode(p) !== null)
      .sort((a, b) => pathCompare(a, b));
    // Drop descendant paths whose strict ancestor is already being deleted.
    const deduped: Path[] = [];
    for (const p of rawValid) {
      const prev = deduped.at(-1);
      if (
        prev &&
        prev.length <= p.length &&
        prev.every((seg, i) => p[i] === seg)
      ) {
        continue;
      }
      deduped.push(p);
    }
    const validPaths = deduped.reverse();
    if (validPaths.length === 0) return false;
    const removedWereBlocks = new Map<string, boolean>();
    const affectedParentPaths: Path[] = [];
    const seenParents = new Set<string>();
    for (const p of validPaths) {
      const node = readNode(p);
      const pParent = p.slice(0, -1);
      const pKey = pParent.join(',');
      if (!seenParents.has(pKey)) {
        seenParents.add(pKey);
        affectedParentPaths.push(pParent);
      }
      if (
        node &&
        isElementNode(node) &&
        !isInlineTypeName(node.type, isSchemaInline)
      ) {
        removedWereBlocks.set(pKey, true);
      }
    }
    const defaultParaType = getDefaultParagraphType();
    const committed = runTx((tx) => {
      let lastParentPath: Path = [];
      let lastIdx = 0;
      for (const p of validPaths) {
        const parentPath = p.slice(0, -1);
        const idx = p.at(-1) ?? 0;
        tx.removeNodes(parentPath, idx, 1, root);
        lastParentPath = parentPath;
        lastIdx = idx;
      }
      const val = tx.getValue();
      const rootNodes = root
        ? val.roots && Object.hasOwn(val.roots, root)
          ? val.roots[root]
          : []
        : val.children;
      if (lastParentPath.length === 0) {
        if (rootNodes.length === 0) {
          if ((editor.kit.hookMask & HOOK_INTERCEPT_TX) === 0) {
            tx.insertNodes(
              [],
              0,
              [{ children: [{ text: '' }], type: defaultParaType }],
              root
            );
          }
          commitCollapsedSelection(tx, { offset: 0, path: [0, 0] });
        } else if (!forward && lastIdx > 0) {
          const prevIdx = Math.min(lastIdx - 1, rootNodes.length - 1);
          commitCollapsedSelection(
            tx,
            findLastLeafPoint(rootNodes[prevIdx], [prevIdx])
          );
        } else {
          const nextIdx = Math.min(lastIdx, rootNodes.length - 1);
          const nextBlock = rootNodes[nextIdx];
          commitCollapsedSelection(tx, {
            offset: 0,
            path: isElementNode(nextBlock)
              ? findFirstLeafPath(nextBlock.children, [nextIdx])
              : [nextIdx],
          });
        }
        return;
      }
      for (const affParent of affectedParentPaths) {
        if (affParent.length === 0) continue;
        const containerNode = getNodeAtDoc(tx.getValue(), affParent, root);
        if (
          containerNode &&
          isElementNode(containerNode) &&
          containerNode.children.length === 0
        ) {
          const wasBlockRemoval =
            removedWereBlocks.get(affParent.join(',')) === true;
          if (wasBlockRemoval) {
            tx.insertNodes(
              affParent,
              0,
              [{ children: [{ text: '' }], type: defaultParaType }],
              root
            );
          } else {
            tx.insertNodes(affParent, 0, [{ text: '' }], root);
          }
        }
      }
      const parentAfter = getNodeAtDoc(tx.getValue(), lastParentPath, root);
      if (parentAfter && isElementNode(parentAfter)) {
        const deletedInline =
          removedWereBlocks.get(lastParentPath.join(',')) !== true;
        if (
          deletedInline &&
          lastIdx > 0 &&
          lastIdx < parentAfter.children.length
        ) {
          const prevSib = parentAfter.children[lastIdx - 1];
          const nextSib = parentAfter.children[lastIdx];
          if (
            isTextNode(prevSib) &&
            isTextNode(nextSib) &&
            hasEqualTextMarks(prevSib, nextSib)
          ) {
            const joinOffset = prevSib.text.length;
            if (nextSib.text.length > 0) {
              tx.insertText(
                [...lastParentPath, lastIdx - 1],
                joinOffset,
                nextSib.text,
                root
              );
            }
            tx.removeNodes(lastParentPath, lastIdx, 1, root);
            commitCollapsedSelection(tx, {
              offset: joinOffset,
              path: [...lastParentPath, lastIdx - 1],
            });
            return;
          }
        }
        if (
          !forward &&
          lastIdx > 0 &&
          lastIdx - 1 < parentAfter.children.length
        ) {
          const prevIdx = lastIdx - 1;
          commitCollapsedSelection(
            tx,
            findLastLeafPoint(parentAfter.children[prevIdx], [
              ...lastParentPath,
              prevIdx,
            ])
          );
        } else if (lastIdx < parentAfter.children.length) {
          const atSib = parentAfter.children[lastIdx];
          commitCollapsedSelection(
            tx,
            isTextNode(atSib)
              ? { offset: 0, path: [...lastParentPath, lastIdx] }
              : {
                  offset: 0,
                  path: findFirstLeafPath(atSib.children, [
                    ...lastParentPath,
                    lastIdx,
                  ]),
                }
          );
        } else if (parentAfter.children.length > 0) {
          const prevIdx = parentAfter.children.length - 1;
          commitCollapsedSelection(
            tx,
            findLastLeafPoint(parentAfter.children[prevIdx], [
              ...lastParentPath,
              prevIdx,
            ])
          );
        }
      }
    }, origin);
    return committed !== null;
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
      suppressSelectionSync = true;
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
        suppressSelectionSync = false;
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
    if (hasActiveProjectedViewSelection()) return;
    const activeElAtEntry = getEditableActiveElement();
    if (
      activeElAtEntry &&
      activeElAtEntry !== editable &&
      editable.contains(activeElAtEntry) &&
      (FORM_TAGS.has(activeElAtEntry.tagName) || isForeign(activeElAtEntry))
    ) {
      return;
    }
    const rawSel = overrideSel ?? editor.read.selection();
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
        focusNonTextGuardUntil = Math.max(
          focusNonTextGuardUntil,
          performance.now() + 150
        );
      }
      if (
        (normRawSelRoot === root || domInThisRoot) &&
        domSel &&
        domInThisRoot
      ) {
        suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          suppressSelectionSync = false;
        }
      }
      if (rawSel.kind === 'node' || rawSel.kind === 'grid') {
        if (pointerUpSelectionSyncTimer !== null) {
          clearTimeout(pointerUpSelectionSyncTimer);
          pointerUpSelectionSyncTimer = null;
        }
        pointerUpSelectionSync = false;
        allowVirtualizedPointerUp = false;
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
          readActiveDragSession(doc) === null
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
          suppressSelectionSync = true;
          try {
            clearDOMSelection(postFocusSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            suppressSelectionSync = false;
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
          readActiveDragSession(doc) === null &&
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
          suppressSelectionSync = true;
          try {
            clearDOMSelection(postFocusSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            suppressSelectionSync = false;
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
          suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            suppressSelectionSync = false;
          }
        }
      }
      return;
    }
    const rawAnchorDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
    const rawFocusDom = toDOMPoint(slotView, sel.focus, null, getBlock);
    if (!rawAnchorDom || !rawFocusDom) return;
    const [initialAnchorDom, focusDom] = normalizeExpandedRangeDOMEndpoints(
      sel.anchor,
      sel.focus,
      rawAnchorDom,
      rawFocusDom
    );
    let anchorDom = initialAnchorDom;
    const selCmp = comparePoints(sel.anchor, sel.focus);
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

    const domSel = getDomSel();
    if (!domSel) return;

    // CM6 tile.sync(track) + Wordgard DOMSelectionState fast skip: avoid setBaseAndExtent when untouched
    if (
      !forceResetRanges &&
      track &&
      !track.written &&
      !track.structural &&
      selAnchorNode === anchorDom[0] &&
      selAnchorOffset === anchorDom[1] &&
      selFocusNode === focusDom[0] &&
      selFocusOffset === focusDom[1] &&
      anchorDom[0].isConnected &&
      focusDom[0].isConnected &&
      domSel.anchorNode === anchorDom[0] &&
      domSel.anchorOffset === anchorDom[1] &&
      domSel.focusNode === focusDom[0] &&
      domSel.focusOffset === focusDom[1]
    ) {
      return;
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
    if (track?.written || track?.structural || forceResetRanges) {
      armProgrammaticExportGuard();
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
          backward: selCmp > 0,
          foreignSurfaces,
          resetRanges: forceResetRanges,
        }
      );
      if (
        wrote ||
        (domSel.anchorNode === anchorDom[0] &&
          domSel.anchorOffset === anchorDom[1])
      ) {
        setCachedDomSel(anchorDom[0], anchorDom[1], focusDom[0], focusDom[1]);
        lastExportedCollapsedModelPt =
          selCmp === 0
            ? { offset: sel.anchor.offset, path: [...sel.anchor.path] }
            : null;
      }
    } finally {
      suppressSelectionSync = false;
    }
    if (isEditableFocused && pendingKeyboardCaretScroll) {
      try {
        const caretRange = doc.createRange();
        caretRange.setStart(focusDom[0], focusDom[1]);
        caretRange.collapse(true);
        scrollCaretIntoViewIfNeeded(editable, caretRange);
      } catch {
        // Ignore transient DOM range errors while scrolling caret into view.
      }
    }
  };

  const selectionClaims = new ViewSelectionClaims(editor, editable, () => {
    if (destroyed) return;
    if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
      syncSelectionToDOM(undefined, true);
    } else {
      const parked = resolveParkedViewCaret(editor);
      if (parked && parked.kind === 'text') {
        syncSelectionToDOM(undefined, true, parked);
      }
    }
  });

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
    if (compLease.active || suppressSelectionSync) return;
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
      !pointerDownInEditable &&
      !pointerDownInDoc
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
      !pointerDownInEditable &&
      !pointerDownInDoc &&
      selAnchorNode !== null &&
      domSel.anchorNode === selAnchorNode &&
      domSel.anchorOffset === selAnchorOffset &&
      domSel.focusNode === selFocusNode &&
      domSel.focusOffset === selFocusOffset
    ) {
      return;
    }
    if (
      pendingKeyNavClamp !== null &&
      !pointerDownInDoc &&
      isSetRoot() &&
      domSel?.anchorNode &&
      domSel.focusNode &&
      (!inEditable(domSel.anchorNode) || !inEditable(domSel.focusNode))
    ) {
      const clamp = pendingKeyNavClamp;
      pendingKeyNavClamp = null;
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
      if (!pointerDownInEditable) {
        tripleClickedBlockPath = null;
      }
      return;
    }
    if (
      !readOnly &&
      domSel?.isCollapsed &&
      !pointerDownInEditable &&
      !pointerDownInDoc &&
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
      if (!pointerDownInEditable) {
        tripleClickedBlockPath = null;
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
        (pointerDownInEditable || allowVirtualizedPointerUp) &&
        !pointerDownShiftKey
      )
    ) {
      return;
    }

    if (editable.hasAttribute('data-editor-marquee-active')) {
      sawMarqueeDuringPointer = true;
      const rawMarqueeSel = editor.read.selection();
      if (rawMarqueeSel && rawMarqueeSel.kind !== 'text') {
        const rawSelRoot = (rawMarqueeSel as { readonly root?: string }).root;
        const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
        if (normRawSelRoot === root) {
          suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            suppressSelectionSync = false;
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
      ((!pointerDownInEditable &&
        !touchPointerDownInEditable &&
        !pointerUpSelectionSync) ||
        pointerDownSelectedObject) &&
      (domSel.isCollapsed ||
        pointerDownSelectedObject ||
        (rawSelNow.kind === 'grid' && !pointerDownInDoc))
    ) {
      const rawSelRoot = (rawSelNow as { readonly root?: string }).root;
      const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      if (normRawSelRoot === root) {
        suppressSelectionSync = true;
        try {
          clearDOMSelection(domSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          suppressSelectionSync = false;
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
      !pointerDownInEditable &&
      !pointerDownInDoc &&
      rawEvent?.isTrusted !== false &&
      lastExportedCollapsedModelPt !== null &&
      lastExportedCollapsedModelPt.offset > 0 &&
      anchor.offset === 0 &&
      pathEquals(anchor.path, lastExportedCollapsedModelPt.path)
    ) {
      const curModelSel = getActiveSelection();
      if (
        curModelSel &&
        isCollapsedSelection(curModelSel) &&
        pathEquals(
          curModelSel.anchor.path,
          lastExportedCollapsedModelPt.path
        ) &&
        curModelSel.anchor.offset === lastExportedCollapsedModelPt.offset
      ) {
        syncSelectionToDOM(undefined, true);
        return;
      }
    }
    if (
      domSel.isCollapsed &&
      !pointerDownInEditable &&
      !allowVirtualizedPointerUp &&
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
      if (pendingKeyNavClamp !== null && !pointerDownInDoc) {
        const clamp = pendingKeyNavClamp;
        pendingKeyNavClamp = null;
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
        pointerDownInEditable && pointerAnchorMemberIdx !== null
          ? pointerAnchorMemberIdx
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
      (pointerDownInEditable || pointerUpSelectionSync) &&
      hasDragClientPos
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
            (lastDragClientY > lastRect.bottom ||
              (lastDragClientY >= lastRect.top - 4 &&
                lastDragClientY <= lastRect.bottom + 4 &&
                lastDragClientX >= lastRect.right))
          ) {
            resolvedFocus = withRoot({ offset: 0, path: trailingSibPath });
          }
        }
      }
    }

    if (
      pointerDownInEditable &&
      pointerDownDragAnchor &&
      anchor.path[0] === pointerDownDragAnchor.path[0] &&
      comparePoints(anchor, resolvedFocus) === 0
    ) {
      pointerDownDragAnchor = anchor;
    }

    if (pointerDownInEditable && pointerDownTableAnchor) {
      if (
        resolvedFocus.path[0] === pointerDownTableAnchor.path[0] &&
        anchor.path[0] === pointerDownTableAnchor.path[0] &&
        comparePoints(anchor, resolvedFocus) === 0 &&
        findEnclosingTableCellPath(anchor.path)
      ) {
        pointerDownTableAnchor = anchor;
      } else if (
        resolvedFocus.path[0] !== pointerDownTableAnchor.path[0] &&
        anchor.path[0] !== pointerDownTableAnchor.path[0]
      ) {
        applyClampedSelection(pointerDownTableAnchor, resolvedFocus);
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
      allowVirtualizedPointerUp = false;
      return;
    }

    setCachedDomSel(
      domSel.anchorNode,
      domSel.anchorOffset,
      domSel.focusNode,
      domSel.focusOffset
    );

    if (claimDecision.verdict === 'claim') {
      if (!pointerDownInEditable) {
        tripleClickedBlockPath = null;
      }
      allowVirtualizedPointerUp = false;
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
    if (!pointerDownInEditable) {
      tripleClickedBlockPath = null;
    }
    allowVirtualizedPointerUp = false;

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
      suppressSelectionSync ||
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
      suppressSelectionSync = true;
      try {
        clearDOMSelection(domSel);
        setCachedDomSel(null, 0, null, 0);
      } finally {
        suppressSelectionSync = false;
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
        suppressSelectionSync = true;
        try {
          clearDOMSelection(postSel);
          setCachedDomSel(null, 0, null, 0);
        } finally {
          suppressSelectionSync = false;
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
        pointerDownInEditable = false;
        pointerDownDragAnchor = null;
        pointerDownTableAnchor = null;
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
    tripleClickedBlockPath = null;
    pendingKeyNavClamp = null;
    pointerDownTableAnchor = null;
    pointerDownDragAnchor = null;
    pointerDownShiftKey = false;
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
      text.length !== 1 ||
      text.includes('\n') ||
      text.includes('\r') ||
      getExplicitStoredMarks() !== null ||
      editor.kit.inputRules.some(
        (rule) =>
          rule &&
          (rule as { readonly on?: string }).on === 'beforeInsert' &&
          rule.match instanceof RegExp &&
          rule.match.test(text)
      )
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
    const leafIdx = pt.path.at(-1) ?? 0;
    if (pt.offset === 0 && leafIdx > 0) return false;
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
      pt.offset === modelLeaf.text.length &&
      (getStrippedMarksAtLeafEnd(modelLeaf).hadNonInclusive ||
        findInlineLinkEndExit(editor.read.value(), pt) !== null)
    ) {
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

  const runNativeCommit = (fn: () => ReturnType<Editor['tx']>) => {
    committingNativeInsert = true;
    try {
      return fn();
    } finally {
      committingNativeInsert = false;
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
            ensureSelectionVisible(editable, options.scrollContainer);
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
          const domText = ownTexts.map((t) => t.data).join('');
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
      ensureSelectionVisible(editable, options.scrollContainer);
      maybeScrollForSoftKeyboard();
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
      if (!forward && tripleClickedBlockPath) {
        const clickedPath = tripleClickedBlockPath;
        tripleClickedBlockPath = null;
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
      tripleClickedBlockPath = null;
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

  const handleLineBackwardDelete = (
    origin: string,
    activeSel: TextSelection | null,
    isRange: boolean
  ): boolean => {
    if (isRange && activeSel) {
      deleteRangeTx(activeSel, origin);
      return true;
    }
    const domSel = getDomSel();
    const livePt =
      domSel &&
      domSel.isCollapsed &&
      domSel.focusNode &&
      inEditable(domSel.focusNode) &&
      !isForeign(domSel.focusNode)
        ? fromDOMPoint(
            editable,
            getBlock,
            domSel.focusNode,
            domSel.focusOffset,
            getSelectionHintIdx()
          )
        : null;
    const pt = livePt ?? getActiveTextPoint();
    if (!pt) return false;
    const leaf = readNode(pt.path);

    // At the start of a soft-break line (immediately after '\n'), delete only that '\n'.
    if (
      leaf &&
      isTextNode(leaf) &&
      pt.offset > 0 &&
      leaf.text[pt.offset - 1] === '\n'
    ) {
      deleteTextTx(
        pt.path,
        pt.offset - 1,
        1,
        { offset: pt.offset - 1, path: pt.path },
        origin,
        false
      );
      return true;
    }

    const blockPath = resolveBlockPathForPoint(pt);
    const blockNode = readNode(blockPath);
    if (!blockNode || !isElementNode(blockNode)) return false;

    const softLineStartInLeaf =
      leaf && isTextNode(leaf) && pt.offset > 0
        ? leaf.text.lastIndexOf('\n', pt.offset - 1) + 1
        : 0;

    let lineStartPt: Point | null = null;

    if (
      domSel &&
      domSel.anchorNode &&
      domSel.focusNode &&
      inEditable(domSel.focusNode) &&
      !isForeign(domSel.focusNode)
    ) {
      const origAnchorNode = domSel.anchorNode;
      const origAnchorOffset = domSel.anchorOffset;
      const origFocusNode = domSel.focusNode;
      const origFocusOffset = domSel.focusOffset;
      let modified = false;
      suppressSelectionSync = true;
      try {
        modified = modifyDOMSelection(
          domSel,
          'move',
          'backward',
          'lineboundary'
        );
        if (
          modified &&
          domSel.focusNode &&
          inEditable(domSel.focusNode) &&
          !isForeign(domSel.focusNode)
        ) {
          const cand = fromDOMPoint(
            editable,
            getBlock,
            domSel.focusNode,
            domSel.focusOffset,
            pt.path[0]
          );
          if (
            cand &&
            isPathInsidePrefix(cand.path, blockPath) &&
            comparePoints(cand, pt) < 0
          ) {
            if (
              pathEquals(cand.path, pt.path) &&
              cand.offset < softLineStartInLeaf
            ) {
              lineStartPt = { offset: softLineStartInLeaf, path: pt.path };
            } else {
              lineStartPt = cand;
            }
          }
        }
      } catch {
        // Fall through to model-level line boundary resolution.
      } finally {
        try {
          if (
            modified &&
            origAnchorNode.isConnected &&
            origFocusNode.isConnected
          ) {
            writeDOMSelectionPoints(
              domSel,
              origAnchorNode,
              origAnchorOffset,
              origFocusNode,
              origFocusOffset,
              { doc }
            );
          }
        } catch {
          // Ignore selection restore failures on detached nodes.
        }
        suppressSelectionSync = false;
      }
    }

    if (!lineStartPt) {
      if (leaf && isTextNode(leaf) && softLineStartInLeaf > 0) {
        lineStartPt = { offset: softLineStartInLeaf, path: pt.path };
      } else {
        lineStartPt = {
          offset: 0,
          path: findFirstLeafPath(blockNode.children, blockPath),
        };
      }
    }

    if (comparePoints(lineStartPt, pt) >= 0) return false;
    if (pathEquals(lineStartPt.path, pt.path)) {
      deleteTextTx(
        pt.path,
        lineStartPt.offset,
        pt.offset - lineStartPt.offset,
        lineStartPt,
        origin,
        false
      );
    } else {
      deleteRangeTx(
        {
          anchor: lineStartPt,
          focus: pt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        },
        origin
      );
    }
    return true;
  };

  const resolveBeforeInputTargetRange = (
    event: InputEvent
  ): TextSelection | null => {
    const ranges =
      typeof event.getTargetRanges === 'function'
        ? event.getTargetRanges()
        : [];
    if (!ranges || ranges.length === 0) return null;
    const tr = ranges[0];
    if (
      !tr ||
      !inEditable(tr.startContainer) ||
      !inEditable(tr.endContainer) ||
      isForeign(tr.startContainer) ||
      isForeign(tr.endContainer)
    ) {
      return null;
    }
    const hintIdx = getSelectionHintIdx();
    const isCollapsedRange =
      tr.startContainer === tr.endContainer && tr.startOffset === tr.endOffset;
    const startPt = resolveDOMSelectionPoint(
      tr.startContainer,
      tr.startOffset,
      hintIdx,
      isCollapsedRange
    );
    const endPt = resolveDOMSelectionPoint(
      tr.endContainer,
      tr.endOffset,
      startPt?.path[0] ?? hintIdx,
      isCollapsedRange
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
        ensureSelectionVisible(editable, options.scrollContainer);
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
      ensureSelectionVisible(editable, options.scrollContainer);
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
      // native-override: non-text node or grid selection owns editing mutations instead of native contenteditable DOM edits
      event.preventDefault();
      if (
        ignoredNonTextComposition ||
        recentlyIgnoredNonTextComposition ||
        event.isComposing ||
        event.inputType === 'insertCompositionText' ||
        event.inputType === 'insertFromComposition' ||
        event.inputType === 'deleteCompositionText'
      ) {
        markBeforeInputHandled();
        clearNonTextDomSelection(event.inputType === 'insertFromComposition');
        return;
      }
      if (
        rawCurSel.kind === 'node' &&
        (event.inputType === 'deleteContentBackward' ||
          event.inputType === 'deleteContentForward')
      ) {
        const forward = event.inputType === 'deleteContentForward';
        deleteVoidPaths(
          rawCurSel.paths,
          forward,
          forward ? 'input:deleteForward' : 'input:deleteBackward'
        );
      } else if (
        rawCurSel.kind === 'node' &&
        rawCurSel.paths.length > 0 &&
        !isSetRoot() &&
        (event.inputType === 'insertText' ||
          event.inputType === 'insertReplacementText')
      ) {
        const data = event.data ?? '';
        if (data.length > 0) {
          const defaultParaType = getDefaultParagraphType();
          const selPath =
            rawCurSel.paths.length === 1 ? rawCurSel.paths[0] : null;
          const selNode = selPath ? readNode(selPath) : null;
          const parentPath =
            selPath && selPath.length > 1 ? selPath.slice(0, -1) : null;
          const parentNode = parentPath ? readNode(parentPath) : null;
          const isContainerDisallowingParaInParent = Boolean(
            selPath &&
            selNode &&
            isElementNode(selNode) &&
            !isVoidBlock(selNode) &&
            parentNode &&
            isElementNode(parentNode) &&
            (!editor.kit.schema.allowsElementType(
              parentNode.type,
              defaultParaType
            ) ||
              parentNode.type === 'columnGroup' ||
              parentNode.type === 'column_group' ||
              isTableRowNode(parentNode))
          );
          const applyNodeTextReplace = (textToInsert: string) =>
            runTx((tx) => {
              if (
                isContainerDisallowingParaInParent &&
                selPath &&
                selNode &&
                isElementNode(selNode)
              ) {
                tx.insertNodes(
                  selPath,
                  0,
                  [
                    {
                      children: [{ text: textToInsert }],
                      type: defaultParaType,
                    },
                  ],
                  root
                );
                if (selNode.children.length > 0) {
                  tx.removeNodes(selPath, 1, selNode.children.length, root);
                }
                commitCollapsedSelection(tx, {
                  offset: textToInsert.length,
                  path: [...selPath, 0, 0],
                });
                return;
              }
              tx.slice.replace(
                {
                  content: [
                    {
                      children: [{ text: textToInsert }],
                      type: defaultParaType,
                    },
                  ],
                  openEnd: 0,
                  openStart: 0,
                },
                root !== undefined ? { root } : undefined
              );
            }, 'input:insertText');
          const committed = hasCmdMw('insertText')
            ? runCmdMwInTx(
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
                  return applyNodeTextReplace(nextText);
                },
                {
                  merge: false,
                  origin: ORIGIN_INSERT,
                  tags: ['semantic-command'],
                }
              ).committed
            : applyNodeTextReplace(data);
          if (committed) {
            markBeforeInputHandled();
            syncSelectionToDOM();
          }
        }
      } else {
        markBeforeInputHandled();
        clearNonTextDomSelection();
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
        if (!hasUnmountedVirtualSelection) {
          return;
        }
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

    const beforeInputTargetRange = resolveBeforeInputTargetRange(event);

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
          ensureSelectionVisible(editable, options.scrollContainer);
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
          ensureSelectionVisible(editable, options.scrollContainer);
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
        ensureSelectionVisible(editable, options.scrollContainer);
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
        syncSelectionToDOM();
        ensureSelectionVisible(editable, options.scrollContainer);
        maybeScrollForSoftKeyboard();
        return;
      }
      if (
        inputType === 'insertText' &&
        !isRange &&
        !explicitInsertTarget &&
        tryArmNativeInsertText(event, insertTextData)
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
      // native-override: canonical backward/forward deletion through vNext steps
      event.preventDefault();
      markBeforeInputHandled();
      const forward = inputType === 'deleteContentForward';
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
        tripleClickedBlockPath = null;
        syncSelectionToDOM();
      } else {
        handleCharDelete(forward, delSel, delIsRange);
      }
      return;
    }

    const isResettableHeading = (node: Descendant | null): boolean =>
      Boolean(
        node &&
        isElementNode(node) &&
        (node.type === 'heading' || /^h[1-6]$/.test(node.type))
      );

    if (
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteHardLineBackward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineForward' ||
      inputType === 'deleteByCut'
    ) {
      // native-override: canonical word/line/cut deletion through vNext steps
      event.preventDefault();
      const origin = `input:${inputType}`;
      const isForward =
        inputType === 'deleteWordForward' ||
        inputType === 'deleteSoftLineForward' ||
        inputType === 'deleteHardLineForward';
      const isLineForward =
        inputType === 'deleteSoftLineForward' ||
        inputType === 'deleteHardLineForward';
      const isLineBackward =
        inputType === 'deleteSoftLineBackward' ||
        inputType === 'deleteHardLineBackward';
      const runDefaultExtendedDelete = () => {
        if (isRange && activeSel) {
          deleteRangeTx(activeSel, origin);
          return;
        }
        if (inputType === 'deleteByCut') return;
        if (
          beforeInputTargetRange &&
          !isCollapsedSelection(beforeInputTargetRange)
        ) {
          const [from, to] =
            comparePoints(
              beforeInputTargetRange.anchor,
              beforeInputTargetRange.focus
            ) <= 0
              ? [beforeInputTargetRange.anchor, beforeInputTargetRange.focus]
              : [beforeInputTargetRange.focus, beforeInputTargetRange.anchor];
          if (pathEquals(from.path, to.path)) {
            const delLen = to.offset - from.offset;
            const leaf = isLineBackward ? readNode(from.path) : null;
            const crossesSoftBreak =
              isLineBackward &&
              leaf !== null &&
              isTextNode(leaf) &&
              delLen > 1 &&
              leaf.text.slice(from.offset, to.offset).includes('\n');
            if (delLen > 0 && !crossesSoftBreak) {
              deleteTextTx(
                from.path,
                from.offset,
                delLen,
                from,
                origin,
                inputType === 'deleteWordBackward'
              );
              return;
            }
          } else if (
            pathEquals(
              resolveBlockPathForPoint(from),
              resolveBlockPathForPoint(to)
            )
          ) {
            const crossesSoftBreak =
              isLineBackward &&
              serializeCopyPlainText(
                extractSlice(editor.read.children(root), from, to).fragment,
                editor.read.value().roots
              ).includes('\n');
            if (!crossesSoftBreak) {
              deleteRangeTx(beforeInputTargetRange, origin);
              return;
            }
          }
        }
        const pt = getActiveTextPoint();
        if (!pt) return;

        if (isForward) {
          const blockPath = pt.path.slice(0, -1);
          const blockNode = readNode(blockPath);
          const leaf = readNode(pt.path);
          if (!leaf || !isTextNode(leaf)) return;

          if (isLineForward && blockNode && isElementNode(blockNode)) {
            const leafIdx = pt.path.at(-1) ?? 0;
            const tailLen = leaf.text.length - pt.offset;
            const trailingSibs = blockNode.children.length - 1 - leafIdx;
            if (tailLen <= 0 && trailingSibs <= 0) return;
            const becomesEmpty =
              leafIdx === 0 &&
              pt.offset === 0 &&
              blockNode.children.length >= 1;
            runTx((tx) => {
              if (trailingSibs > 0) {
                tx.removeNodes(blockPath, leafIdx + 1, trailingSibs, root);
              }
              if (tailLen > 0) {
                tx.deleteText(pt.path, pt.offset, tailLen, root);
              }
              if (becomesEmpty && isResettableHeading(blockNode)) {
                tx.setNodeProps(
                  blockPath,
                  {
                    ...(blockNode.level !== undefined
                      ? { level: undefined }
                      : {}),
                    type: 'paragraph',
                  },
                  root
                );
              }
              commitCollapsedSelection(tx, pt);
            }, origin);
            return;
          }

          if (pt.offset >= leaf.text.length) return;
          let endOff = pt.offset;
          while (endOff < leaf.text.length && /\s/.test(leaf.text[endOff])) {
            endOff += 1;
          }
          while (endOff < leaf.text.length && !/\s/.test(leaf.text[endOff])) {
            endOff += 1;
          }
          const delLen = endOff - pt.offset;
          if (delLen <= 0) return;
          deleteTextTx(pt.path, pt.offset, delLen, pt, origin, false);
          return;
        }

        if (isLineBackward) {
          handleLineBackwardDelete(origin, activeSel, isRange);
          return;
        }
        const leaf = readNode(pt.path);
        if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return;
        const startOff = findWordBackwardStart(leaf.text, pt.offset);
        const delLen = pt.offset - startOff;
        if (delLen <= 0) return;
        deleteTextTx(
          pt.path,
          startOff,
          delLen,
          { offset: startOff, path: pt.path },
          origin,
          inputType === 'deleteWordBackward'
        );
      };
      markBeforeInputHandled();
      if (inputType !== 'deleteByCut' && hasCmdMw('delete')) {
        runCmdMwInTx(
          'delete',
          {
            direction: isForward ? 'forward' : 'backward',
            unit: isLineForward || isLineBackward ? 'line' : 'word',
          },
          runDefaultExtendedDelete,
          { merge: false, origin, tags: ['semantic-command'] }
        );
        syncSelectionToDOM();
      } else {
        runDefaultExtendedDelete();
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
          ensureSelectionVisible(editable, options.scrollContainer);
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
        ensureSelectionVisible(editable, options.scrollContainer);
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
      // native-override: transpose adjacent characters through model transaction so marks and selection stay canonical
      event.preventDefault();
      markBeforeInputHandled();
      if (isRange) return;
      const pt = getActiveTextPoint();
      if (!pt) return;
      const leaf = readNode(pt.path);
      if (
        !leaf ||
        !isTextNode(leaf) ||
        leaf.text.length < 2 ||
        pt.offset <= 0
      ) {
        return;
      }
      let firstStart: number;
      let splitOff: number;
      let secondEnd: number;
      if (pt.offset < leaf.text.length) {
        const backStep = codePointStep(leaf.text, pt.offset, false);
        const fwdStep = codePointStep(leaf.text, pt.offset, true);
        if (backStep <= 0 || fwdStep <= 0) return;
        firstStart = pt.offset - backStep;
        splitOff = pt.offset;
        secondEnd = pt.offset + fwdStep;
      } else {
        const secondStep = codePointStep(leaf.text, pt.offset, false);
        const firstStep = codePointStep(
          leaf.text,
          pt.offset - secondStep,
          false
        );
        if (secondStep <= 0 || firstStep <= 0) return;
        secondEnd = pt.offset;
        splitOff = pt.offset - secondStep;
        firstStart = splitOff - firstStep;
      }
      const swapped =
        leaf.text.slice(splitOff, secondEnd) +
        leaf.text.slice(firstStart, splitOff);
      const nextCaret: Point = { offset: secondEnd, path: pt.path };
      runTx(
        (tx) => {
          tx.deleteText(pt.path, firstStart, secondEnd - firstStart, root);
          tx.insertText(pt.path, firstStart, swapped, root);
          commitCollapsedSelection(tx, nextCaret);
        },
        'input:insertTranspose',
        false
      );
      return;
    }

    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      // native-override: replay undo and redo through editor history port instead of browser native DOM undo stack
      event.preventDefault();
      markBeforeInputHandled();
      const hist = editor.getPort(HistoryReplayPort);
      if (hist) {
        if (inputType === 'historyRedo') hist.redo();
        else hist.undo();
        syncSelectionToDOM();
        const afterSel = getActiveSelection();
        if (afterSel && isInsideCodeBlock(afterSel.focus.path)) {
          ensureSelectionVisible(editable, options.scrollContainer);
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

  const dispatchShortcutEvent = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const seen = new Set<unknown>();
    const bindings: Array<{
      readonly handler: (ctx: any) => boolean | void;
      readonly pluginKey: string;
      readonly readOnly: boolean;
    }> = [];
    for (const combo of collectShortcutCombos(event)) {
      const fromKit = editor.kit.shortcuts.get(combo);
      if (fromKit) {
        for (const b of fromKit) {
          if (seen.has(b.handler)) continue;
          seen.add(b.handler);
          bindings.push(b);
        }
      }
      const fromRuntime = editor._runtimeShortcuts?.get(combo);
      if (fromRuntime) {
        for (const b of fromRuntime) {
          if (seen.has(b.handler)) continue;
          seen.add(b.handler);
          bindings.push(b);
        }
      }
    }
    if (bindings.length === 0) return;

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
    const rawSel = editor.read.selection();
    const tableSel = resolveSelectedTableCells(rawSel, root);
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
      if (tableSel && rawSel && isMarkShortcut && !readOnly) {
        const markKey = b.pluginKey;
        const leafEntries: Array<{
          readonly leaf: TextNode;
          readonly path: Path;
        }> = [];
        const collectCellLeaves = (node: Descendant, path: Path) => {
          if (isTextNode(node)) {
            leafEntries.push({ leaf: node, path });
            return;
          }
          if (!isElementNode(node) || isVoidBlock(node)) return;
          for (let i = 0; i < node.children.length; i += 1) {
            collectCellLeaves(node.children[i], [...path, i]);
          }
        };
        for (const cellPath of tableSel.cellPaths) {
          const cellNode = readNode(cellPath);
          if (cellNode) collectCellLeaves(cellNode, cellPath);
        }
        if (leafEntries.length > 0) {
          const nonEmptyLeaves = leafEntries.filter(
            (item) => item.leaf.text.length > 0
          );
          const checkLeaves =
            nonEmptyLeaves.length > 0 ? nonEmptyLeaves : leafEntries;
          const allActive = checkLeaves.every((item) =>
            Boolean(item.leaf[markKey])
          );
          const nextVal = allActive ? undefined : true;
          editor.tx(
            (tx) => {
              for (const item of leafEntries) {
                tx.setLeafMarks(item.path, { [markKey]: nextVal }, root);
              }
              tx.setSelection(rawSel);
            },
            { merge: false, origin: 'input:mark' }
          );
          syncSelectionToDOM();
          // native-override: editor mark shortcut already committed leaf mark toggle so browser formatting must not run
          event.preventDefault();
          break;
        }
      }
      const access = editor.use(entry.handle);
      const handled = b.handler({
        editor,
        options: access.options,
        state: access.state,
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

  const onKeyDown = (rawEvent: Event) => {
    if (editor.read.selection()?.kind === 'text') {
      focusNonTextGuardUntil = 0;
    }
    clearProgrammaticExportGuard();
    const event = rawEvent as KeyboardEvent;
    const isApple = usesAppleDOMHotkeys(editable.ownerDocument);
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
      lastExportedCollapsedModelPt = null;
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
    touchPointerDownInEditable = false;
    const hasExternalTextHeldSel = Boolean(
      (editor as unknown as { readonly __externalTextHeldSelection?: boolean })
        .__externalTextHeldSelection
    );
    const domSelBeforeShortcut = getDomSel();
    if (
      !isModifierKey &&
      editor.read.selection()?.kind !== 'grid' &&
      editor.read.selection()?.kind !== 'node' &&
      !hasActiveProjectedViewSelection() &&
      !hasExternalTextHeldSel &&
      !hasUnmountedVirtualizedSelection() &&
      domSelBeforeShortcut?.anchorNode &&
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
    if (
      !event.defaultPrevented &&
      !readOnly &&
      isApple &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'o'
    ) {
      const sel = getActiveSelection();
      if (sel && !isPointOrSelectionReadOnly(sel)) {
        // native-override: macOS Ctrl+O open-line inserts newline after caret while keeping selection on original line
        event.preventDefault();
        if (isCollapsedSelection(sel)) {
          const voidBlockPath = findEnclosingVoidPath(sel.anchor.path);
          if (
            voidBlockPath &&
            voidBlockPath.length === 1 &&
            !isInlineTypeName(
              (readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
              isSchemaInline
            )
          ) {
            insertParagraphAfterVoid(voidBlockPath, 'input:openLine');
            ensureSelectionVisible(editable, options.scrollContainer);
            syncSelectionToDOM();
            return;
          }
          const blockPath = resolveBlockPathForPoint(sel.anchor);
          const blockNode = readNode(blockPath);
          if (
            blockNode &&
            isElementNode(blockNode) &&
            isTableCellNode(blockNode) &&
            isTextOnlyCellNode(blockNode)
          ) {
            return;
          }
          const parentPath = blockPath.slice(0, -1);
          const insertIdx = blockPath.at(-1) ?? 0;
          const defaultType = getDefaultParagraphType();
          runTx((tx) => {
            tx.insertNodes(
              parentPath,
              insertIdx,
              [{ children: [{ text: '' }], type: defaultType }],
              root
            );
            commitCollapsedSelection(tx, {
              offset: 0,
              path: [...blockPath, 0],
            });
          }, 'input:openLine');
        } else {
          runTx((tx) => {
            const pt = deleteSelectionInTx(tx, sel, 'replace');
            tx.splitNode(pt.path, pt.offset, undefined, root);
            const nextBlockPath = nextSiblingPath(resolveBlockPathForPoint(pt));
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
          }, 'input:openLine');
        }
        ensureSelectionVisible(editable, options.scrollContainer);
        syncSelectionToDOM();
        return;
      }
    }
    const isMacLineStart =
      isApple &&
      !event.metaKey &&
      !event.altKey &&
      event.ctrlKey &&
      event.key.toLowerCase() === 'a';
    const isMacLineEnd =
      isApple &&
      !event.metaKey &&
      !event.altKey &&
      event.ctrlKey &&
      event.key.toLowerCase() === 'e';
    if (
      !event.defaultPrevented &&
      ((!event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === 'Home' || event.key === 'End')) ||
        isMacLineStart ||
        isMacLineEnd)
    ) {
      const domSel = getDomSel();
      const isEnd = event.key === 'End' || isMacLineEnd;
      const activeSel = getActiveSelection();
      const liveFocusPt =
        domSel?.focusNode &&
        inEditable(domSel.focusNode) &&
        !isForeign(domSel.focusNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.focusNode,
              domSel.focusOffset,
              getSelectionHintIdx()
            )
          : null;
      const liveAnchorPt =
        domSel?.anchorNode &&
        inEditable(domSel.anchorNode) &&
        !isForeign(domSel.anchorNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.anchorNode,
              domSel.anchorOffset,
              liveFocusPt?.path[0] ?? getSelectionHintIdx()
            )
          : null;
      const effectiveFocus = liveFocusPt ?? activeSel?.focus ?? null;
      const effectiveAnchor =
        liveAnchorPt ?? activeSel?.anchor ?? effectiveFocus;

      const collectBlockPlainText = (n: Descendant): string =>
        isTextNode(n) ? n.text : n.children.map(collectBlockPlainText).join('');
      const focusBlockPath = effectiveFocus
        ? resolveBlockPathForPoint(effectiveFocus)
        : null;
      const focusBlockNode = focusBlockPath ? readNode(focusBlockPath) : null;
      const focusBlockEl =
        domSel?.focusNode instanceof Element
          ? domSel.focusNode
          : (domSel?.focusNode?.parentElement ?? editable);
      const computedDir =
        doc.defaultView?.getComputedStyle?.(focusBlockEl)?.direction ?? 'ltr';
      const hasBidi =
        computedDir === 'rtl' ||
        (focusBlockNode !== null &&
          BIDI_RTL_RE.test(collectBlockPlainText(focusBlockNode)));

      let moved = false;
      if (
        hasBidi &&
        domSel &&
        domSel.focusNode &&
        inEditable(domSel.focusNode) &&
        !isForeign(domSel.focusNode)
      ) {
        const beforeNode = domSel.focusNode;
        const beforeOffset = domSel.focusOffset;
        const beforeMember = isSetRoot() ? effectiveFocus?.path[0] : undefined;
        try {
          if (
            modifyDOMSelection(
              domSel,
              event.shiftKey ? 'extend' : 'move',
              isEnd ? 'forward' : 'backward',
              'lineboundary'
            ) &&
            domSel.anchorNode &&
            domSel.focusNode &&
            inEditable(domSel.anchorNode) &&
            inEditable(domSel.focusNode) &&
            !isForeign(domSel.anchorNode) &&
            !isForeign(domSel.focusNode)
          ) {
            const nextAnchor = fromDOMPoint(
              editable,
              getBlock,
              domSel.anchorNode,
              domSel.anchorOffset,
              getSelectionHintIdx()
            );
            const nextFocus = fromDOMPoint(
              editable,
              getBlock,
              domSel.focusNode,
              domSel.focusOffset,
              nextAnchor?.path[0] ?? getSelectionHintIdx()
            );
            if (
              nextAnchor &&
              nextFocus &&
              (beforeMember === undefined || nextFocus.path[0] === beforeMember)
            ) {
              // native-override: keep line-edge selection clamped inside current member instead of crossing native boundaries
              event.preventDefault();
              moved = true;
              if (
                domSel.focusNode !== beforeNode ||
                domSel.focusOffset !== beforeOffset ||
                !activeSel ||
                comparePoints(activeSel.anchor, nextAnchor) !== 0 ||
                comparePoints(activeSel.focus, nextFocus) !== 0
              ) {
                editor.tx(
                  (tx) => {
                    tx.setSelection({
                      anchor: withRoot(nextAnchor),
                      focus: withRoot(nextFocus),
                      kind: 'text',
                      ...(root && root !== 'main' ? { root } : {}),
                    });
                  },
                  { origin: 'dom:selection', save: false }
                );
              }
            }
          }
        } catch {
          // Fall through to model-level line/block edge resolution
        }
      }
      if (
        !moved &&
        effectiveFocus &&
        effectiveAnchor &&
        focusBlockPath &&
        focusBlockNode
      ) {
        const findSoftBreakEdge = (
          node: Descendant,
          path: Path,
          fromEnd: boolean
        ): Point | null => {
          const leaves: Array<{ readonly path: Path; readonly text: string }> =
            [];
          const walk = (cur: Descendant, p: Path) => {
            if (isTextNode(cur)) {
              leaves.push({ path: p, text: cur.text });
            } else {
              for (let i = 0; i < cur.children.length; i += 1) {
                walk(cur.children[i], [...p, i]);
              }
            }
          };
          walk(node, path);
          if (fromEnd) {
            for (const entry of leaves) {
              const cmp = pathCompare(entry.path, effectiveFocus.path);
              if (cmp < 0) continue;
              const startFrom = cmp === 0 ? effectiveFocus.offset : 0;
              const nlIdx = entry.text.indexOf('\n', startFrom);
              if (nlIdx !== -1) return { offset: nlIdx, path: entry.path };
            }
          } else {
            for (let i = leaves.length - 1; i >= 0; i -= 1) {
              const entry = leaves[i];
              const cmp = pathCompare(entry.path, effectiveFocus.path);
              if (cmp > 0) continue;
              const sliceEnd =
                cmp === 0 ? effectiveFocus.offset : entry.text.length;
              const nlIdx = entry.text.slice(0, sliceEnd).lastIndexOf('\n');
              if (nlIdx !== -1) return { offset: nlIdx + 1, path: entry.path };
            }
          }
          return null;
        };
        const findBlockEdge = (
          node: Descendant,
          path: Path,
          fromEnd: boolean
        ): Point | null => {
          if (isTextNode(node)) {
            return { offset: fromEnd ? node.text.length : 0, path };
          }
          if (isElementNode(node)) {
            const start = fromEnd ? node.children.length - 1 : 0;
            const step = fromEnd ? -1 : 1;
            for (let i = start; i >= 0 && i < node.children.length; i += step) {
              const hit = findBlockEdge(
                node.children[i],
                [...path, i],
                fromEnd
              );
              if (hit) return hit;
            }
          }
          return null;
        };
        const edgePt =
          findSoftBreakEdge(focusBlockNode, focusBlockPath, isEnd) ??
          findBlockEdge(focusBlockNode, focusBlockPath, isEnd);
        if (edgePt) {
          // native-override: move caret to computed soft-break or block edge in model instead of browser line navigation
          event.preventDefault();
          const nextAnchor = event.shiftKey ? effectiveAnchor : edgePt;
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: withRoot(nextAnchor),
                focus: withRoot(edgePt),
                kind: 'text',
                ...(root && root !== 'main' ? { root } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
          syncSelectionToDOM(undefined, true);
        }
      }
      return;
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
    if (
      !event.defaultPrevented &&
      !readOnly &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      event.key === 'Backspace'
    ) {
      const pt = getLiveOrActiveTextPoint();
      if (pt) {
        const leaf = readNode(pt.path);
        if (leaf && isTextNode(leaf) && pt.offset > 0) {
          const startOff = findWordBackwardStart(leaf.text, pt.offset);
          const delLen = pt.offset - startOff;
          if (delLen > 0) {
            // native-override: delete word backward via model transaction so marks and command middleware stay consistent
            event.preventDefault();
            const runWordDel = () =>
              deleteTextTx(
                pt.path,
                startOff,
                delLen,
                { offset: startOff, path: pt.path },
                'input:deleteWordBackward',
                true
              );
            if (hasCmdMw('delete')) {
              runCmdMwInTx(
                'delete',
                { direction: 'backward', unit: 'word' },
                runWordDel,
                {
                  merge: true,
                  origin: 'input:deleteWordBackward',
                  tags: ['semantic-command'],
                }
              );
              syncSelectionToDOM();
            } else {
              runWordDel();
            }
          }
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'Backspace' &&
      usesAppleDOMHotkeys(editable.ownerDocument)
    ) {
      // native-override: macOS Cmd+Backspace deletes to line start via model transaction instead of native DOM deletion
      event.preventDefault();
      const activeSel = getActiveSelection();
      const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
      const runLineDel = () =>
        handleLineBackwardDelete(
          'input:deleteSoftLineBackward',
          activeSel,
          isRange
        );
      if (hasCmdMw('delete')) {
        runCmdMwInTx(
          'delete',
          { direction: 'backward', unit: 'line' },
          runLineDel,
          {
            merge: false,
            origin: 'input:deleteSoftLineBackward',
            tags: ['semantic-command'],
          }
        );
        syncSelectionToDOM();
      } else {
        runLineDel();
      }
      return;
    }
    if (
      !event.defaultPrevented &&
      isSetRoot() &&
      (event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'Home' ||
        event.key === 'End' ||
        event.key === 'PageUp' ||
        event.key === 'PageDown')
    ) {
      const domSel = getDomSel();
      const hintIdx = getSelectionHintIdx();
      const liveAnchor =
        domSel?.anchorNode &&
        inEditable(domSel.anchorNode) &&
        !isForeign(domSel.anchorNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.anchorNode,
              domSel.anchorOffset,
              hintIdx
            )
          : (getActiveSelection()?.anchor ?? null);
      const liveFocus =
        domSel?.focusNode &&
        inEditable(domSel.focusNode) &&
        !isForeign(domSel.focusNode)
          ? fromDOMPoint(
              editable,
              getBlock,
              domSel.focusNode,
              domSel.focusOffset,
              liveAnchor?.path[0] ?? hintIdx
            )
          : (getActiveSelection()?.focus ?? null);
      if (liveAnchor && liveFocus) {
        const memberIdx = liveAnchor.path[0];
        const memberStart = getMemberEdgePoint(memberIdx, false);
        const memberEnd = getMemberEdgePoint(memberIdx, true);
        const collapsed = comparePoints(liveAnchor, liveFocus) === 0;
        const isBackwardKey =
          event.key === 'ArrowUp' ||
          event.key === 'ArrowLeft' ||
          event.key === 'PageUp';
        const isForwardKey =
          event.key === 'ArrowDown' ||
          event.key === 'ArrowRight' ||
          event.key === 'PageDown';
        if (
          memberStart &&
          isBackwardKey &&
          comparePoints(liveFocus, memberStart) <= 0 &&
          (event.shiftKey || collapsed)
        ) {
          // native-override: clamp backward arrow navigation at isolated member start boundary
          event.preventDefault();
          pendingKeyNavClamp = null;
          return;
        }
        if (
          memberEnd &&
          isForwardKey &&
          comparePoints(liveFocus, memberEnd) >= 0 &&
          (event.shiftKey || collapsed)
        ) {
          // native-override: clamp forward arrow navigation at isolated member end boundary
          event.preventDefault();
          pendingKeyNavClamp = null;
          return;
        }
        pendingKeyNavClamp = {
          anchor: liveAnchor,
          memberIdx,
          shiftKey: event.shiftKey,
        };
      }
    }
    if (
      !event.defaultPrevented &&
      !event.altKey &&
      !isSetRoot() &&
      ((event.metaKey &&
        !event.ctrlKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')) ||
        (event.ctrlKey &&
          !event.metaKey &&
          (event.key === 'Home' || event.key === 'End')))
    ) {
      const toEnd = event.key === 'ArrowDown' || event.key === 'End';
      const children = editor.read.children(root);
      if (children.length > 0) {
        const lastChild = children.at(-1);
        const edgePt: Point =
          toEnd && lastChild
            ? findLastLeafPoint(lastChild, [children.length - 1])
            : {
                offset: 0,
                path: isElementNode(children[0])
                  ? findFirstLeafPath(children[0].children, [0])
                  : [0],
              };
        const activeSel = getActiveSelection();
        const nextAnchor =
          event.shiftKey && activeSel ? activeSel.anchor : edgePt;
        // native-override: jump selection to document start or end in model across virtualized or multi-block content
        event.preventDefault();
        editor.tx(
          (tx) => {
            tx.setSelection({
              anchor: withRoot(nextAnchor),
              focus: withRoot(edgePt),
              kind: 'text',
              ...(root && root !== 'main' ? { root } : {}),
            });
          },
          { origin: 'dom:selection', save: false }
        );
        syncSelectionToDOM();
        return;
      }
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key === 'Enter'
    ) {
      const rawSel = editor.read.selection();
      if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
        const lastPath = rawSel.paths.at(-1);
        if (lastPath) {
          const lastNode = readNode(lastPath);
          if (lastPath.length === 1 || isObjectBlock(lastNode)) {
            // native-override: Enter on selected object or block node inserts trailing paragraph through model transaction
            event.preventDefault();
            insertParagraphAfterVoid(
              lastPath,
              event.shiftKey ? 'input:insertLineBreak' : 'input:insertParagraph'
            );
            return;
          }
        }
      }
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const voidPath = findEnclosingVoidPath(sel.anchor.path);
        if (
          voidPath &&
          voidPath.length === 1 &&
          !isInlineTypeName(
            (readNode(voidPath) as ElementNode | null)?.type ?? '',
            isSchemaInline
          )
        ) {
          // native-override: Enter inside void block inserts trailing paragraph through model instead of mutating void DOM
          event.preventDefault();
          insertParagraphAfterVoid(
            voidPath,
            event.shiftKey ? 'input:insertLineBreak' : 'input:insertParagraph'
          );
          return;
        }
      }
      if (event.shiftKey) {
        const activePt = getActiveTextPoint();
        if ((sel || activePt) && !isPointOrSelectionReadOnly(sel, activePt)) {
          // native-override: Shift+Enter inserts soft newline through model transaction on keydown
          event.preventDefault();
          performInsertLineBreak(
            sel !== null && !isCollapsedSelection(sel),
            sel
          );
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'Backspace' || event.key === 'Delete')
    ) {
      const forward = event.key === 'Delete';
      const origin = forward ? 'input:deleteForward' : 'input:deleteBackward';
      const rawSel = editor.read.selection();
      if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
        // native-override: Backspace or Delete on node selection removes selected nodes through model transaction
        event.preventDefault();
        if (hasCmdMw('delete')) {
          runCmdMwInTx(
            'delete',
            { direction: forward ? 'forward' : 'backward', unit: 'character' },
            () => deleteVoidPaths(rawSel.paths, forward, origin),
            { merge: false, origin, tags: ['semantic-command'] }
          );
        } else {
          deleteVoidPaths(rawSel.paths, forward, origin);
        }
        syncSelectionToDOM();
        return;
      }
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const voidPath = findEnclosingVoidPath(sel.anchor.path);
        if (voidPath) {
          // native-override: Backspace or Delete on collapsed selection inside void deletes void node in model
          event.preventDefault();
          if (hasCmdMw('delete')) {
            runCmdMwInTx(
              'delete',
              {
                direction: forward ? 'forward' : 'backward',
                unit: 'character',
              },
              () => deleteVoidPaths([voidPath], forward, origin),
              { merge: false, origin, tags: ['semantic-command'] }
            );
          } else {
            deleteVoidPaths([voidPath], forward, origin);
          }
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.shiftKey &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown')
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const isVertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
        const isForward =
          event.key === 'ArrowRight' || event.key === 'ArrowDown';
        const { focus } = sel;
        const leaf = readNode(focus.path);
        const parentPath = focus.path.slice(0, -1);
        const leafIdx = focus.path.at(-1) ?? 0;
        const parentNode = readNode(parentPath);
        let nextFocus: Point | null = null;
        const focusVoidPath = findEnclosingVoidPath(focus.path);
        if (focusVoidPath && focusVoidPath.length === 1 && !isSetRoot()) {
          const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (adjBlock) {
            nextFocus = isForward
              ? {
                  offset: 0,
                  path: isElementNode(adjBlock)
                    ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                    : [adjBlockIdx],
                }
              : findLastLeafPoint(adjBlock, [adjBlockIdx]);
          }
        } else if (focusVoidPath && focusVoidPath.length > 1) {
          if (!isVertical) {
            const voidParentPath = focusVoidPath.slice(0, -1);
            const voidIdx = focusVoidPath.at(-1) ?? 0;
            const voidParentNode = readNode(voidParentPath);
            if (voidParentNode && isElementNode(voidParentNode)) {
              const adjIdx = voidIdx + (isForward ? 1 : -1);
              if (adjIdx >= 0 && adjIdx < voidParentNode.children.length) {
                const adjChild = voidParentNode.children[adjIdx];
                if (isTextNode(adjChild)) {
                  nextFocus = {
                    offset: isForward ? 0 : adjChild.text.length,
                    path: [...voidParentPath, adjIdx],
                  };
                } else if (isElementNode(adjChild)) {
                  nextFocus =
                    !isForward && !isVoidBlock(adjChild)
                      ? findLastLeafPoint(adjChild, [...voidParentPath, adjIdx])
                      : {
                          offset: 0,
                          path: findFirstLeafPath(adjChild.children, [
                            ...voidParentPath,
                            adjIdx,
                          ]),
                        };
                }
              } else if (voidParentPath.length === 1 && !isSetRoot()) {
                const adjBlockIdx = voidParentPath[0] + (isForward ? 1 : -1);
                const adjBlock =
                  adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
                if (adjBlock) {
                  nextFocus = isForward
                    ? {
                        offset: 0,
                        path: isElementNode(adjBlock)
                          ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                          : [adjBlockIdx],
                      }
                    : findLastLeafPoint(adjBlock, [adjBlockIdx]);
                }
              }
            }
          } else if (!isSetRoot()) {
            const adjBlockIdx = focusVoidPath[0] + (isForward ? 1 : -1);
            const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
            if (adjBlock) {
              nextFocus = isForward
                ? {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  }
                : findLastLeafPoint(adjBlock, [adjBlockIdx]);
            }
          }
        } else if (
          !isVertical &&
          leaf &&
          isTextNode(leaf) &&
          parentNode &&
          isElementNode(parentNode)
        ) {
          const atEdge = isForward
            ? focus.offset >= leaf.text.length
            : focus.offset <= 0;
          if (atEdge) {
            const adjIdx = leafIdx + (isForward ? 1 : -1);
            const adjSib = parentNode.children[adjIdx];
            if (adjSib && isElementNode(adjSib) && isVoidBlock(adjSib)) {
              nextFocus = {
                offset: 0,
                path: findFirstLeafPath(adjSib.children, [
                  ...parentPath,
                  adjIdx,
                ]),
              };
            } else if (
              !isSetRoot() &&
              ((isForward && leafIdx === parentNode.children.length - 1) ||
                (!isForward && leafIdx === 0))
            ) {
              const blockIdx = focus.path[0] ?? 0;
              const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
              const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
              if (
                adjBlock &&
                isElementNode(adjBlock) &&
                isVoidBlock(adjBlock) &&
                !isInlineTypeName(adjBlock.type, isSchemaInline)
              ) {
                nextFocus = {
                  offset: 0,
                  path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
                };
              }
            } else if (
              !event.isTrusted &&
              !hasActiveProjectedViewSelection() &&
              adjSib &&
              isTextNode(adjSib) &&
              adjSib.text.length > 0
            ) {
              const step = isForward
                ? (adjSib.text.codePointAt(0) ?? 0) > 0xff_ff
                  ? 2
                  : 1
                : adjSib.text.length >= 2 &&
                    adjSib.text.charCodeAt(adjSib.text.length - 1) >= 0xdc_00 &&
                    adjSib.text.charCodeAt(adjSib.text.length - 1) <= 0xdf_ff
                  ? 2
                  : 1;
              nextFocus = {
                offset: isForward ? step : adjSib.text.length - step,
                path: [...parentPath, adjIdx],
              };
            }
          } else if (!event.isTrusted && !hasActiveProjectedViewSelection()) {
            if (isForward && focus.offset < leaf.text.length) {
              const step =
                (leaf.text.codePointAt(focus.offset) ?? 0) > 0xff_ff ? 2 : 1;
              nextFocus = {
                offset: Math.min(leaf.text.length, focus.offset + step),
                path: focus.path,
              };
            } else if (!isForward && focus.offset > 0) {
              const prevCode = leaf.text.charCodeAt(focus.offset - 1);
              const step =
                focus.offset >= 2 && prevCode >= 0xdc_00 && prevCode <= 0xdf_ff
                  ? 2
                  : 1;
              nextFocus = {
                offset: Math.max(0, focus.offset - step),
                path: focus.path,
              };
            }
          }
        } else if (isVertical && !isSetRoot()) {
          const blockIdx = focus.path[0] ?? 0;
          const curBlock = getBlock(blockIdx);
          const adjBlockIdx = blockIdx + (isForward ? 1 : -1);
          const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
          if (
            curBlock &&
            isElementNode(curBlock) &&
            adjBlock &&
            isElementNode(adjBlock) &&
            isVoidBlock(adjBlock) &&
            !isInlineTypeName(adjBlock.type, isSchemaInline)
          ) {
            const edgePt: Point = isForward
              ? findLastLeafPoint(curBlock, [blockIdx])
              : {
                  offset: 0,
                  path: findFirstLeafPath(curBlock.children, [blockIdx]),
                };
            let shouldEnterVoid = comparePoints(focus, edgePt) === 0;
            if (!shouldEnterVoid) {
              const focusDom = toDOMPoint(slotView, focus, null, getBlock);
              const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
              if (!focusDom || !edgeDom) {
                shouldEnterVoid = true;
              } else {
                const focusRange = doc.createRange();
                focusRange.setStart(focusDom[0], focusDom[1]);
                focusRange.collapse(true);
                const focusRect =
                  focusRange.getClientRects()[0] ??
                  focusRange.getBoundingClientRect();
                const edgeRange = doc.createRange();
                edgeRange.setStart(edgeDom[0], edgeDom[1]);
                edgeRange.collapse(true);
                const edgeRect =
                  edgeRange.getClientRects()[0] ??
                  edgeRange.getBoundingClientRect();
                if (
                  !focusRect ||
                  !edgeRect ||
                  (focusRect.height === 0 && focusRect.width === 0) ||
                  (edgeRect.height === 0 && edgeRect.width === 0)
                ) {
                  shouldEnterVoid = true;
                } else {
                  const tol = Math.max(4, (focusRect.height || 16) * 0.6);
                  shouldEnterVoid = isForward
                    ? Math.abs(focusRect.bottom - edgeRect.bottom) <= tol
                    : Math.abs(focusRect.top - edgeRect.top) <= tol;
                }
              }
            }
            if (shouldEnterVoid) {
              nextFocus = {
                offset: 0,
                path: findFirstLeafPath(adjBlock.children, [adjBlockIdx]),
              };
            }
          }
        }
        if (!nextFocus && !isSetRoot()) {
          const allLeaves: Array<{
            readonly length: number;
            readonly path: Path;
          }> = [];
          const walkLeaves = (nodes: readonly Descendant[], prefix: Path) => {
            for (let i = 0; i < nodes.length; i += 1) {
              const ch = nodes[i];
              const p = [...prefix, i];
              if (isTextNode(ch)) {
                allLeaves.push({ length: ch.text.length, path: p });
              } else if (isElementNode(ch)) {
                walkLeaves(ch.children, p);
              }
            }
          };
          walkLeaves(editor.read.children(root), []);
          const curIdx = allLeaves.findIndex((l) =>
            pathEquals(l.path, focus.path)
          );
          if (curIdx !== -1) {
            const curLeaf = allLeaves[curIdx];
            const atHorizEdge =
              !isVertical &&
              (isForward ? focus.offset >= curLeaf.length : focus.offset <= 0);
            if (atHorizEdge || isVertical) {
              const stepDir = isForward ? 1 : -1;
              let scanIdx = curIdx + stepDir;
              if (isVertical) {
                const curBlockPath = resolveBlockPathForPoint(focus);
                while (
                  scanIdx >= 0 &&
                  scanIdx < allLeaves.length &&
                  pathEquals(
                    resolveBlockPathForPoint({
                      offset: 0,
                      path: allLeaves[scanIdx].path,
                    }),
                    curBlockPath
                  )
                ) {
                  scanIdx += stepDir;
                }
              }
              if (
                scanIdx >= 0 &&
                scanIdx < allLeaves.length &&
                isPathInsideHiddenSkipBoundary(allLeaves[scanIdx].path)
              ) {
                while (
                  scanIdx >= 0 &&
                  scanIdx < allLeaves.length &&
                  isPathInsideHiddenSkipBoundary(allLeaves[scanIdx].path)
                ) {
                  scanIdx += stepDir;
                }
                if (scanIdx >= 0 && scanIdx < allLeaves.length) {
                  const cand = allLeaves[scanIdx];
                  nextFocus = {
                    offset: isVertical
                      ? isForward
                        ? 0
                        : cand.length
                      : isForward
                        ? Math.min(1, cand.length)
                        : Math.max(0, cand.length - 1),
                    path: cand.path,
                  };
                } else {
                  // native-override: stop horizontal selection expansion cleanly at document boundary without native leak
                  event.preventDefault();
                  return;
                }
              }
            }
          }
        }
        if (nextFocus) {
          // native-override: apply computed Shift+Arrow selection step across grapheme or void boundaries in model
          event.preventDefault();
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: withRoot(sel.anchor),
                focus: withRoot(nextFocus),
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            },
            { origin: 'input:shiftArrowVoid', save: false }
          );
          syncSelectionToDOM();
          return;
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown')
    ) {
      const isBlockElementRtl = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        const win = doc.defaultView;
        return typeof win?.getComputedStyle === 'function'
          ? win.getComputedStyle(el).direction === 'rtl'
          : false;
      };
      const rawNodeSel = editor.read.selection();
      if (rawNodeSel?.kind === 'node' && rawNodeSel.paths.length > 0) {
        const rawNodeRoot =
          'root' in rawNodeSel && typeof rawNodeSel.root === 'string'
            ? rawNodeSel.root === 'main'
              ? undefined
              : rawNodeSel.root
            : undefined;
        if (rawNodeRoot === root) {
          const objPath = rawNodeSel.paths[0];
          const objNode = readNode(objPath);
          if (objNode && isElementNode(objNode) && isObjectBlock(objNode)) {
            const isObjRtl = isBlockElementRtl(
              findElementDomForPath(objPath) ?? editable
            );
            const isBackward =
              event.key === 'ArrowUp' ||
              (isObjRtl
                ? event.key === 'ArrowRight'
                : event.key === 'ArrowLeft');
            if (!isBackward && hasEnterableCaption(objPath, objNode)) {
              const capStart: Point = {
                offset: 0,
                path: findFirstLeafPath(objNode.children, objPath),
              };
              // native-override: forward arrow from selected object enters editable caption instead of skipping node
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, capStart);
                },
                { origin: 'input:arrowIntoCaption', save: false }
              );
              syncSelectionToDOM();
              return;
            }
            const parentPath = objPath.slice(0, -1);
            const curIdx = objPath.at(-1) ?? 0;
            const adjIdx = curIdx + (isBackward ? -1 : 1);
            const adjPath: Path = [...parentPath, adjIdx];
            const adjNode = adjIdx >= 0 ? readNode(adjPath) : null;
            if (adjNode) {
              // native-override: arrow key from selected object moves selection to adjacent sibling block in model
              event.preventDefault();
              editor.tx(
                (tx) => {
                  if (
                    adjNode &&
                    isElementNode(adjNode) &&
                    isObjectBlock(adjNode)
                  ) {
                    if (isBackward && hasEnterableCaption(adjPath, adjNode)) {
                      commitCollapsedSelection(
                        tx,
                        findLastLeafPoint(adjNode, adjPath)
                      );
                    } else {
                      commitObjectNodeSelection(tx, adjPath);
                    }
                  } else if (isBackward) {
                    commitCollapsedSelection(
                      tx,
                      findLastLeafPoint(adjNode, adjPath)
                    );
                  } else {
                    commitCollapsedSelection(tx, {
                      offset: 0,
                      path: isElementNode(adjNode)
                        ? findFirstLeafPath(adjNode.children, adjPath)
                        : adjPath,
                    });
                  }
                },
                { origin: 'input:arrowOutOfObject', save: false }
              );
              syncSelectionToDOM();
              return;
            }
            // native-override: keep object node selected at root edge when no adjacent sibling exists
            event.preventDefault();
            return;
          }
        }
      }
      const sel = getActiveSelection();
      if (sel) {
        if (
          isCollapsedSelection(sel) &&
          (event.key === 'ArrowRight' || event.key === 'ArrowDown') &&
          editable.hasAttribute('data-editor-owner-root')
        ) {
          const rootChildren = editor.read.children(root);
          const lastIdx = rootChildren.length - 1;
          const lastPt =
            lastIdx >= 0
              ? findLastLeafPoint(rootChildren[lastIdx], [lastIdx])
              : null;
          let atTrailingEnd = Boolean(
            lastPt && comparePoints(sel.anchor, lastPt) >= 0
          );
          if (
            !atTrailingEnd &&
            event.key === 'ArrowDown' &&
            lastPt &&
            sel.anchor.path[0] === lastIdx
          ) {
            const leaf = readNode(sel.anchor.path);
            if (
              !leaf ||
              !isTextNode(leaf) ||
              !leaf.text.slice(sel.anchor.offset).includes('\n')
            ) {
              atTrailingEnd = true;
            }
          }
          if (atTrailingEnd) {
            const ownerEditable =
              editable.parentElement?.closest<HTMLElement>(
                '[data-editor="true"]'
              ) ?? null;
            let hasFollowingEditable = false;
            if (ownerEditable) {
              let topChild: HTMLElement | null = editable;
              while (
                topChild &&
                topChild.parentElement &&
                topChild.parentElement !== ownerEditable
              ) {
                topChild = topChild.parentElement;
              }
              if (topChild && topChild.parentElement === ownerEditable) {
                for (
                  let sib = topChild.nextElementSibling as HTMLElement | null;
                  sib;
                  sib = sib.nextElementSibling as HTMLElement | null
                ) {
                  if (
                    sib.hasAttribute('data-editor-spacer') ||
                    sib.hasAttribute('data-virtual-spacer') ||
                    sib.hasAttribute('data-editor-root-chrome-ignore') ||
                    sib.hasAttribute('data-editor-drop-cursor') ||
                    sib.hasAttribute('data-editor-view-selection')
                  ) {
                    continue;
                  }
                  hasFollowingEditable = true;
                  break;
                }
              }
            }
            if (!hasFollowingEditable) {
              // native-override: block native arrow escape when no editable sibling follows current position
              event.preventDefault();
              return;
            }
          }
        }
        const isBackward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
        if (!isCollapsedSelection(sel)) {
          if (
            findEnclosingVoidPath(sel.anchor.path) ||
            findEnclosingVoidPath(sel.focus.path)
          ) {
            const cmp = comparePoints(sel.anchor, sel.focus);
            const targetPt = isBackward
              ? cmp <= 0
                ? sel.anchor
                : sel.focus
              : cmp >= 0
                ? sel.anchor
                : sel.focus;
            // native-override: collapse expanded selection to directional edge in model instead of browser collapse
            event.preventDefault();
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'input:arrowVoidCollapse', save: false }
            );
            syncSelectionToDOM();
            return;
          }
        } else {
          const voidPath = findEnclosingVoidPath(sel.anchor.path);
          const isHorizontalArrow =
            event.key === 'ArrowLeft' || event.key === 'ArrowRight';
          if (voidPath && voidPath.length === 1) {
            const blockIdx = voidPath[0];
            const adjBlockIdx = blockIdx + (isBackward ? -1 : 1);
            const adjBlock = adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
            if (adjBlock) {
              const targetPt: Point = isBackward
                ? findLastLeafPoint(adjBlock, [adjBlockIdx])
                : {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                      : [adjBlockIdx],
                  };
              // native-override: step caret across void block boundary into adjacent block in model
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, targetPt);
                },
                { origin: 'input:arrowOutOfVoid', save: false }
              );
              syncSelectionToDOM();
              return;
            }
          } else if (voidPath && voidPath.length > 1 && isHorizontalArrow) {
            const parentPath = voidPath.slice(0, -1);
            const voidIdx = voidPath.at(-1) ?? 0;
            const parentNode = readNode(parentPath);
            let targetPt: Point | null = null;
            if (parentNode && isElementNode(parentNode)) {
              const adjIdx = voidIdx + (isBackward ? -1 : 1);
              if (adjIdx >= 0 && adjIdx < parentNode.children.length) {
                const adjChild = parentNode.children[adjIdx];
                if (isTextNode(adjChild)) {
                  targetPt = {
                    offset: isBackward ? adjChild.text.length : 0,
                    path: [...parentPath, adjIdx],
                  };
                } else if (isElementNode(adjChild)) {
                  targetPt =
                    isBackward && !isVoidBlock(adjChild)
                      ? findLastLeafPoint(adjChild, [...parentPath, adjIdx])
                      : {
                          offset: 0,
                          path: findFirstLeafPath(adjChild.children, [
                            ...parentPath,
                            adjIdx,
                          ]),
                        };
                }
              } else if (parentPath.length === 1) {
                const adjBlockIdx = parentPath[0] + (isBackward ? -1 : 1);
                const adjBlock =
                  adjBlockIdx >= 0 ? getBlock(adjBlockIdx) : null;
                if (adjBlock) {
                  targetPt = isBackward
                    ? findLastLeafPoint(adjBlock, [adjBlockIdx])
                    : {
                        offset: 0,
                        path: isElementNode(adjBlock)
                          ? findFirstLeafPath(adjBlock.children, [adjBlockIdx])
                          : [adjBlockIdx],
                      };
                }
              }
            }
            if (targetPt) {
              const resolvedTarget = targetPt;
              // native-override: move caret past inline void or block boundary to computed target point in model
              event.preventDefault();
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, resolvedTarget);
                },
                { origin: 'input:arrowOutOfVoid', save: false }
              );
              syncSelectionToDOM();
              return;
            }
          } else if (!voidPath) {
            if (isHorizontalArrow && sel.anchor.path.length >= 2) {
              const leaf = readNode(sel.anchor.path);
              const parentPath = sel.anchor.path.slice(0, -1);
              const leafIdx = sel.anchor.path.at(-1) ?? 0;
              const parentNode = readNode(parentPath);
              if (
                leaf &&
                isTextNode(leaf) &&
                parentNode &&
                isElementNode(parentNode) &&
                (isBackward
                  ? sel.anchor.offset <= 0
                  : sel.anchor.offset >= leaf.text.length)
              ) {
                const adjIdx = leafIdx + (isBackward ? -1 : 1);
                const adjChild =
                  adjIdx >= 0 && adjIdx < parentNode.children.length
                    ? parentNode.children[adjIdx]
                    : null;
                if (
                  adjChild &&
                  isElementNode(adjChild) &&
                  isVoidBlock(adjChild) &&
                  isInlineTypeName(adjChild.type, isSchemaInline)
                ) {
                  const targetPt: Point = {
                    offset: 0,
                    path: findFirstLeafPath(adjChild.children, [
                      ...parentPath,
                      adjIdx,
                    ]),
                  };
                  // native-override: step into adjacent inline element leaf in model without trapping browser caret
                  event.preventDefault();
                  editor.tx(
                    (tx) => {
                      commitCollapsedSelection(tx, targetPt);
                    },
                    { origin: 'input:arrowIntoVoid', save: false }
                  );
                  syncSelectionToDOM();
                  return;
                }
              }
            }
            if (!isSetRoot()) {
              const isAtBlockVisualEdge = (
                blockNodeForEdge: ElementNode,
                blockPathForEdge: Path,
                edgeBackward: boolean
              ): boolean => {
                if (isHorizontalArrow) {
                  const edgePt: Point = edgeBackward
                    ? {
                        offset: 0,
                        path: findFirstLeafPath(
                          blockNodeForEdge.children,
                          blockPathForEdge
                        ),
                      }
                    : findLastLeafPoint(blockNodeForEdge, blockPathForEdge);
                  return comparePoints(sel.anchor, edgePt) === 0;
                }
                const edgePt: Point = edgeBackward
                  ? {
                      offset: 0,
                      path: findFirstLeafPath(
                        blockNodeForEdge.children,
                        blockPathForEdge
                      ),
                    }
                  : findLastLeafPoint(blockNodeForEdge, blockPathForEdge);
                if (comparePoints(sel.anchor, edgePt) === 0) return true;
                const caretRect = getCaretViewportRect(editable);
                const edgeDom = toDOMPoint(slotView, edgePt, null, getBlock);
                if (!caretRect || !edgeDom) return true;
                const edgeRange = doc.createRange();
                edgeRange.setStart(edgeDom[0], edgeDom[1]);
                edgeRange.collapse(true);
                const edgeRect =
                  edgeRange.getClientRects()[0] ??
                  edgeRange.getBoundingClientRect();
                if (
                  !edgeRect ||
                  (edgeRect.height === 0 && edgeRect.width === 0)
                ) {
                  return true;
                }
                const tol = Math.max(4, (caretRect.height || 16) * 0.6);
                return edgeBackward
                  ? Math.abs(caretRect.top - edgeRect.top) <= tol
                  : Math.abs(caretRect.bottom - edgeRect.bottom) <= tol;
              };

              const enclosingObjPath = findEnclosingObjectBlockPath(
                sel.anchor.path
              );
              if (enclosingObjPath) {
                const enclosingObj = readNode(enclosingObjPath);
                const enclosingBlockEl =
                  findElementDomForPath(enclosingObjPath);
                const captionBackward = isHorizontalArrow
                  ? isBlockElementRtl(enclosingBlockEl)
                    ? event.key === 'ArrowRight'
                    : event.key === 'ArrowLeft'
                  : isBackward;
                if (
                  enclosingObj &&
                  isElementNode(enclosingObj) &&
                  isObjectBlock(enclosingObj) &&
                  isAtBlockVisualEdge(
                    enclosingObj,
                    enclosingObjPath,
                    captionBackward
                  )
                ) {
                  if (captionBackward) {
                    // native-override: backward arrow at caption start selects enclosing object node in model
                    event.preventDefault();
                    editor.tx(
                      (tx) => {
                        commitObjectNodeSelection(tx, enclosingObjPath);
                      },
                      { origin: 'input:arrowOutOfCaption', save: false }
                    );
                    syncSelectionToDOM();
                    return;
                  }
                  const nextAdjPath = nextSiblingPath(enclosingObjPath);
                  const nextAdjNode = readNode(nextAdjPath);
                  if (nextAdjNode) {
                    // native-override: forward arrow at caption end exits object block to next sibling in model
                    event.preventDefault();
                    editor.tx(
                      (tx) => {
                        if (isObjectBlock(nextAdjNode)) {
                          commitObjectNodeSelection(tx, nextAdjPath);
                        } else {
                          commitCollapsedSelection(tx, {
                            offset: 0,
                            path: isElementNode(nextAdjNode)
                              ? findFirstLeafPath(
                                  nextAdjNode.children,
                                  nextAdjPath
                                )
                              : nextAdjPath,
                          });
                        }
                      },
                      { origin: 'input:arrowOutOfCaption', save: false }
                    );
                    syncSelectionToDOM();
                    return;
                  }
                }
              }

              const curBlockPath = resolveBlockPathForPoint(sel.anchor);
              const curParentPath = curBlockPath.slice(0, -1);
              const curSibIdx = curBlockPath.at(-1) ?? 0;
              const curBlock = readNode(curBlockPath);
              const curBlockEl = findElementDomForPath(curBlockPath);
              const blockMoveBackward = isHorizontalArrow
                ? isBlockElementRtl(curBlockEl)
                  ? event.key === 'ArrowRight'
                  : event.key === 'ArrowLeft'
                : isBackward;
              const adjSibIdx = curSibIdx + (blockMoveBackward ? -1 : 1);
              const adjBlockPath: Path = [...curParentPath, adjSibIdx];
              const adjBlock = adjSibIdx >= 0 ? readNode(adjBlockPath) : null;
              if (
                curBlock &&
                isElementNode(curBlock) &&
                adjBlock &&
                isElementNode(adjBlock) &&
                (isObjectBlock(adjBlock) ||
                  (isVoidBlock(adjBlock) &&
                    !isInlineTypeName(adjBlock.type, isSchemaInline))) &&
                isAtBlockVisualEdge(curBlock, curBlockPath, blockMoveBackward)
              ) {
                // native-override: select adjacent object or void block in model when crossing visual block edge
                event.preventDefault();
                if (isObjectBlock(adjBlock)) {
                  editor.tx(
                    (tx) => {
                      if (
                        blockMoveBackward &&
                        hasEnterableCaption(adjBlockPath, adjBlock)
                      ) {
                        commitCollapsedSelection(
                          tx,
                          findLastLeafPoint(adjBlock, adjBlockPath)
                        );
                      } else {
                        commitObjectNodeSelection(tx, adjBlockPath);
                      }
                    },
                    { origin: 'input:arrowIntoObject', save: false }
                  );
                } else {
                  const targetPt: Point = {
                    offset: 0,
                    path: findFirstLeafPath(adjBlock.children, adjBlockPath),
                  };
                  editor.tx(
                    (tx) => {
                      commitCollapsedSelection(tx, targetPt);
                    },
                    { origin: 'input:arrowIntoVoid', save: false }
                  );
                }
                syncSelectionToDOM();
                return;
              }
            }
          }
        }
      }
    }
    const stepCollapsedGrapheme = (
      pt: Point,
      isForward: boolean
    ): { readonly handledBoundary: boolean; readonly nextPt: Point | null } => {
      const leaf = readNode(pt.path);
      const parentPath = pt.path.slice(0, -1);
      const parentNode = readNode(parentPath);
      const leafIdx = pt.path.at(-1) ?? 0;
      if (
        findEnclosingVoidPath(pt.path) ||
        !leaf ||
        !isTextNode(leaf) ||
        !parentNode ||
        !isElementNode(parentNode)
      ) {
        return { handledBoundary: false, nextPt: null };
      }
      if (isForward) {
        if (pt.offset < leaf.text.length) {
          const step = codePointStep(leaf.text, pt.offset, true);
          return {
            handledBoundary: false,
            nextPt: {
              offset: Math.min(leaf.text.length, pt.offset + step),
              path: pt.path,
            },
          };
        }
        let nextTextIdx = -1;
        let skippedNonSelectable = false;
        let hitSelectableElement = false;
        for (let i = leafIdx + 1; i < parentNode.children.length; i += 1) {
          const sib = parentNode.children[i];
          if (isTextNode(sib)) {
            if (sib.text.length > 0) {
              nextTextIdx = i;
              break;
            }
          } else if (
            isElementNode(sib) &&
            !editor.kit.schema.getElementBehavior(sib.type).selectable
          ) {
            skippedNonSelectable = true;
            continue;
          } else {
            hitSelectableElement = true;
            break;
          }
        }
        if (nextTextIdx !== -1) {
          const nextLeaf = parentNode.children[nextTextIdx] as TextNode;
          const step = codePointStep(nextLeaf.text, 0, true);
          return {
            handledBoundary: false,
            nextPt: {
              offset: Math.min(nextLeaf.text.length, step),
              path: [...parentPath, nextTextIdx],
            },
          };
        }
        if (
          (leafIdx === parentNode.children.length - 1 ||
            (skippedNonSelectable && !hitSelectableElement)) &&
          !isInlineTypeName(parentNode.type, isSchemaInline) &&
          !isTableCellNode(parentNode) &&
          !findEnclosingTableCellPath(pt.path) &&
          !isSetRoot()
        ) {
          const curBlockPath = resolveBlockPathForPoint(pt);
          if (curBlockPath.length === 1) {
            const nextBlockIdx = curBlockPath[0] + 1;
            const nextBlock = getBlock(nextBlockIdx);
            if (
              nextBlock &&
              !(
                isElementNode(nextBlock) &&
                !editor.kit.schema.getElementBehavior(nextBlock.type).selectable
              )
            ) {
              return {
                handledBoundary: false,
                nextPt: {
                  offset: 0,
                  path: isElementNode(nextBlock)
                    ? findFirstLeafPath(nextBlock.children, [nextBlockIdx])
                    : [nextBlockIdx],
                },
              };
            }
            return { handledBoundary: true, nextPt: null };
          }
        }
        if (skippedNonSelectable) {
          return { handledBoundary: true, nextPt: null };
        }
        return { handledBoundary: false, nextPt: null };
      }
      if (pt.offset > 0) {
        const step = codePointStep(leaf.text, pt.offset, false);
        return {
          handledBoundary: false,
          nextPt: {
            offset: Math.max(0, pt.offset - step),
            path: pt.path,
          },
        };
      }
      let prevTextIdx = -1;
      let skippedNonSelectable = false;
      let hitSelectableElement = false;
      for (let i = leafIdx - 1; i >= 0; i -= 1) {
        const sib = parentNode.children[i];
        if (isTextNode(sib)) {
          if (sib.text.length > 0) {
            prevTextIdx = i;
            break;
          }
        } else if (
          isElementNode(sib) &&
          !editor.kit.schema.getElementBehavior(sib.type).selectable
        ) {
          skippedNonSelectable = true;
          continue;
        } else {
          hitSelectableElement = true;
          break;
        }
      }
      if (prevTextIdx !== -1) {
        const prevLeaf = parentNode.children[prevTextIdx] as TextNode;
        const step = codePointStep(prevLeaf.text, prevLeaf.text.length, false);
        return {
          handledBoundary: false,
          nextPt: {
            offset: Math.max(0, prevLeaf.text.length - step),
            path: [...parentPath, prevTextIdx],
          },
        };
      }
      if (
        (leafIdx === 0 || (skippedNonSelectable && !hitSelectableElement)) &&
        !isInlineTypeName(parentNode.type, isSchemaInline) &&
        !isTableCellNode(parentNode) &&
        !findEnclosingTableCellPath(pt.path) &&
        !isSetRoot()
      ) {
        const curBlockPath = resolveBlockPathForPoint(pt);
        if (curBlockPath.length === 1) {
          const prevBlockIdx = curBlockPath[0] - 1;
          if (prevBlockIdx >= 0) {
            const prevBlock = getBlock(prevBlockIdx);
            if (
              prevBlock &&
              !(
                isElementNode(prevBlock) &&
                !editor.kit.schema.getElementBehavior(prevBlock.type).selectable
              )
            ) {
              return {
                handledBoundary: false,
                nextPt: findLastLeafPoint(prevBlock, [prevBlockIdx]),
              };
            }
            return { handledBoundary: true, nextPt: null };
          }
          return { handledBoundary: true, nextPt: null };
        }
      }
      if (skippedNonSelectable) {
        return { handledBoundary: true, nextPt: null };
      }
      return { handledBoundary: false, nextPt: null };
    };
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const blockElForWm =
          slotView.getBlockElement(sel.focus.path[0] ?? 0) ?? editable;
        const cs = doc.defaultView?.getComputedStyle?.(blockElForWm);
        const wm = cs?.writingMode ?? '';
        if (wm.startsWith('vertical-') || wm.startsWith('sideways-')) {
          const inlineReversed =
            (wm === 'sideways-lr') !== (cs?.direction === 'rtl');
          const isForward = (event.key === 'ArrowDown') !== inlineReversed;
          let nextPt: Point | null = null;
          let handledBoundary = false;
          if (!isCollapsedSelection(sel)) {
            nextPt =
              comparePoints(sel.anchor, sel.focus) <= 0
                ? isForward
                  ? sel.focus
                  : sel.anchor
                : isForward
                  ? sel.anchor
                  : sel.focus;
          } else {
            ({ handledBoundary, nextPt } = stepCollapsedGrapheme(
              sel.anchor,
              isForward
            ));
          }
          if (nextPt || handledBoundary) {
            // native-override: step across grapheme cluster or inline boundary in model so caret never splits emoji or escapes
            event.preventDefault();
            if (nextPt) {
              const resolvedNext = nextPt;
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, resolvedNext);
                },
                { origin: 'dom:selection', save: false }
              );
              syncSelectionToDOM(undefined, true);
              ensureSelectionVisible(editable, options.scrollContainer);
            }
            return;
          }
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'ArrowDown'
    ) {
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const tablePath = findEnclosingTablePath(sel.anchor.path);
        if (
          tablePath &&
          tablePath.length === 1 &&
          tablePath[0] === editor.read.blockCount(root) - 1
        ) {
          const tableNode = readNode(tablePath);
          const cellPath = findEnclosingTableCellPath(sel.anchor.path);
          if (
            tableNode &&
            isElementNode(tableNode) &&
            cellPath &&
            cellPath.length >= 2 &&
            cellPath[1] === tableNode.children.length - 1
          ) {
            const leaf = readNode(sel.anchor.path);
            if (!leaf || !isTextNode(leaf) || !leaf.text.includes('\n')) {
              // native-override: prevent browser ArrowDown from escaping last table row when cell has single visual line
              event.preventDefault();
              return;
            }
          }
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'ArrowLeft'
    ) {
      const sel = getActiveSelection();
      if (
        sel &&
        sel.anchor.offset === 0 &&
        pathCompare(sel.anchor.path, sel.focus.path) === 0 &&
        sel.anchor.offset === sel.focus.offset
      ) {
        const cellPath = findEnclosingTableCellPath(sel.anchor.path);
        if (
          cellPath &&
          cellPath.length >= 3 &&
          sel.anchor.path.length === cellPath.length + 1 &&
          sel.anchor.path[cellPath.length] === 0
        ) {
          const rowPath = cellPath.slice(0, -1);
          const cellIdx = cellPath.at(-1) ?? 0;
          let prevCellPath: Path | null = null;
          if (cellIdx > 0) {
            prevCellPath = [...rowPath, cellIdx - 1];
          } else {
            const rowIdx = rowPath.at(-1) ?? 0;
            if (rowIdx > 0) {
              const prevRowPath = [...rowPath.slice(0, -1), rowIdx - 1];
              const prevRow = readNode(prevRowPath);
              if (
                prevRow &&
                isElementNode(prevRow) &&
                prevRow.children.length > 0
              ) {
                prevCellPath = [...prevRowPath, prevRow.children.length - 1];
              }
            }
          }
          const prevCell = prevCellPath ? readNode(prevCellPath) : null;
          if (
            prevCellPath &&
            prevCell &&
            isElementNode(prevCell) &&
            isTableCellNode(prevCell) &&
            prevCell.children.length === 1 &&
            isTextNode(prevCell.children[0]) &&
            prevCell.children[0].text.length === 0
          ) {
            // native-override: place caret directly into empty previous table cell in model instead of browser skip
            event.preventDefault();
            const targetPt: Point = { offset: 0, path: [...prevCellPath, 0] };
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'input:arrowLeftEmptyCell', save: false }
            );
            syncSelectionToDOM();
            return;
          }
        }
        if (
          sel.anchor.path.length === 2 &&
          sel.anchor.path[0] > 0 &&
          sel.anchor.path[1] === 0
        ) {
          const prevIdx = sel.anchor.path[0] - 1;
          const prevBlock = getBlock(prevIdx);
          if (
            prevBlock &&
            isElementNode(prevBlock) &&
            prevBlock.children.length === 1 &&
            isTextNode(prevBlock.children[0]) &&
            prevBlock.children[0].text.length === 0
          ) {
            // native-override: place caret directly into empty previous block in model so zero-width span is not skipped
            event.preventDefault();
            const targetPt: Point = { offset: 0, path: [prevIdx, 0] };
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'input:arrowLeftEmptyBlock', save: false }
            );
            syncSelectionToDOM();
            return;
          }
        }
      }
    }
    // Model-owned word movement: Option+ArrowLeft/Right on Apple, Ctrl+ArrowLeft/Right (honoring Shift)
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      ((isApple && event.altKey && !event.ctrlKey) ||
        (event.ctrlKey && !event.altKey))
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const isForward = event.key === 'ArrowRight';
        const basePt =
          !event.shiftKey && !isCollapsedSelection(sel)
            ? isForward
              ? comparePoints(sel.anchor, sel.focus) >= 0
                ? sel.anchor
                : sel.focus
              : comparePoints(sel.anchor, sel.focus) <= 0
                ? sel.anchor
                : sel.focus
            : sel.focus;
        const blockPath = resolveBlockPathForPoint(basePt);
        const blockNode = readNode(blockPath);
        if (blockNode && isElementNode(blockNode)) {
          const leaves: Array<{
            readonly end: number;
            readonly path: Path;
            readonly start: number;
            readonly text: string;
          }> = [];
          let fullText = '';
          const walkLeaves = (node: Descendant, p: Path) => {
            if (isTextNode(node)) {
              const start = fullText.length;
              fullText += node.text;
              leaves.push({
                end: fullText.length,
                path: p,
                start,
                text: node.text,
              });
            } else if (isElementNode(node)) {
              for (let i = 0; i < node.children.length; i += 1) {
                walkLeaves(node.children[i], [...p, i]);
              }
            }
          };
          walkLeaves(blockNode, blockPath);
          const curLeafEntry = leaves.find((l) =>
            pathEquals(l.path, basePt.path)
          );
          let nextFocus: Point | null = null;
          if (curLeafEntry) {
            const globalOff = curLeafEntry.start + basePt.offset;
            const atBlockEdge = isForward
              ? globalOff >= fullText.length
              : globalOff <= 0;
            if (!atBlockEdge) {
              const targetOff = isForward
                ? findWordBoundaryForwardOffset(fullText, globalOff)
                : findWordBoundaryBackwardOffset(fullText, globalOff);
              for (let i = 0; i < leaves.length; i += 1) {
                const entry = leaves[i];
                if (isForward) {
                  if (targetOff <= entry.end && targetOff >= entry.start) {
                    if (
                      targetOff === entry.start &&
                      i > 0 &&
                      leaves[i - 1].end === targetOff
                    ) {
                      nextFocus = {
                        offset: leaves[i - 1].text.length,
                        path: leaves[i - 1].path,
                      };
                    } else {
                      nextFocus = {
                        offset: targetOff - entry.start,
                        path: entry.path,
                      };
                    }
                    break;
                  }
                } else if (targetOff >= entry.start && targetOff <= entry.end) {
                  if (
                    targetOff === entry.end &&
                    i + 1 < leaves.length &&
                    leaves[i + 1].start === targetOff &&
                    leaves[i + 1].text.length > 0
                  ) {
                    nextFocus = { offset: 0, path: leaves[i + 1].path };
                  } else {
                    nextFocus = {
                      offset: targetOff - entry.start,
                      path: entry.path,
                    };
                  }
                  break;
                }
              }
            } else if (!isSetRoot()) {
              const curCell = findEnclosingTableCellPath(basePt.path);
              const topIdx = basePt.path[0] ?? 0;
              const adjIdx = topIdx + (isForward ? 1 : -1);
              const adjBlock = adjIdx >= 0 ? getBlock(adjIdx) : null;
              if (!curCell && adjBlock) {
                nextFocus = isForward
                  ? {
                      offset: 0,
                      path: isElementNode(adjBlock)
                        ? findFirstLeafPath(adjBlock.children, [adjIdx])
                        : [adjIdx],
                    }
                  : findLastLeafPoint(adjBlock, [adjIdx]);
              }
            }
          }
          // native-override: move word navigation caret through model word boundaries across blocks and inline nodes
          event.preventDefault();
          if (nextFocus) {
            const resolvedNext = nextFocus;
            const nextAnchor = event.shiftKey ? sel.anchor : resolvedNext;
            editor.tx(
              (tx) => {
                tx.setSelection({
                  anchor: withRoot(nextAnchor),
                  focus: withRoot(resolvedNext),
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
              },
              { origin: 'dom:selection', save: false }
            );
            syncSelectionToDOM(undefined, true);
            ensureSelectionVisible(editable, options.scrollContainer);
          }
          return;
        }
      }
    }
    // Apple Option+(Shift+)ArrowUp/Down: move/extend to paragraph start/end (or prev/next paragraph edge)
    if (
      !event.defaultPrevented &&
      isApple &&
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      const sel = getActiveSelection();
      if (sel) {
        const isDown = event.key === 'ArrowDown';
        const basePt =
          !event.shiftKey && !isCollapsedSelection(sel)
            ? isDown
              ? comparePoints(sel.anchor, sel.focus) >= 0
                ? sel.anchor
                : sel.focus
              : comparePoints(sel.anchor, sel.focus) <= 0
                ? sel.anchor
                : sel.focus
            : sel.focus;
        const blockPath = resolveBlockPathForPoint(basePt);
        const blockNode = readNode(blockPath);
        let nextFocus: Point | null = null;
        if (blockNode && isElementNode(blockNode)) {
          const edgePt: Point = isDown
            ? findLastLeafPoint(blockNode, blockPath)
            : {
                offset: 0,
                path: findFirstLeafPath(blockNode.children, blockPath),
              };
          if (comparePoints(basePt, edgePt) !== 0) {
            nextFocus = edgePt;
          } else if (!isSetRoot()) {
            const curCell = findEnclosingTableCellPath(basePt.path);
            const topIdx = basePt.path[0] ?? 0;
            const adjIdx = topIdx + (isDown ? 1 : -1);
            const adjBlock = adjIdx >= 0 ? getBlock(adjIdx) : null;
            if (!curCell && adjBlock) {
              nextFocus = isDown
                ? findLastLeafPoint(adjBlock, [adjIdx])
                : {
                    offset: 0,
                    path: isElementNode(adjBlock)
                      ? findFirstLeafPath(adjBlock.children, [adjIdx])
                      : [adjIdx],
                  };
            }
          }
        }
        // native-override: move block-level navigation caret through model paragraph boundaries across blocks
        event.preventDefault();
        if (nextFocus) {
          const resolvedNext = nextFocus;
          const nextAnchor = event.shiftKey ? sel.anchor : resolvedNext;
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: withRoot(nextAnchor),
                focus: withRoot(resolvedNext),
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
          syncSelectionToDOM(undefined, true);
          ensureSelectionVisible(editable, options.scrollContainer);
        }
        return;
      }
    }
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      const sel = getActiveSelection();
      if (sel && isCollapsedSelection(sel)) {
        const isForward = event.key === 'ArrowRight';
        const pt = sel.anchor;
        const topBlock = getBlock(pt.path[0] ?? 0);
        const collectText = (n: Descendant): string =>
          isTextNode(n) ? n.text : n.children.map(collectText).join('');
        const blockElForDir =
          slotView.getBlockElement(pt.path[0] ?? 0) ?? editable;
        const isRtlOrBidi =
          (doc.defaultView?.getComputedStyle?.(blockElForDir)?.direction ??
            'ltr') === 'rtl' ||
          (topBlock !== null && BIDI_RTL_RE.test(collectText(topBlock)));
        if (!isRtlOrBidi) {
          const { handledBoundary, nextPt } = stepCollapsedGrapheme(
            pt,
            isForward
          );
          if (nextPt || handledBoundary) {
            // native-override: step collapsed LTR caret by full grapheme cluster in model without splitting surrogates
            event.preventDefault();
            if (nextPt) {
              const resolvedNext = nextPt;
              editor.tx(
                (tx) => {
                  commitCollapsedSelection(tx, resolvedNext);
                },
                { origin: 'dom:selection', save: false }
              );
              syncSelectionToDOM(undefined, true);
              ensureSelectionVisible(editable, options.scrollContainer);
            }
            return;
          }
        }
      }
    }
    if (
      !event.defaultPrevented &&
      !readOnly &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === 'Delete'
    ) {
      const pt = getActiveTextPoint();
      if (pt) {
        const blockPath = pt.path.slice(0, -1);
        const blockNode = readNode(blockPath);
        const leaf = readNode(pt.path);
        if (blockNode && isElementNode(blockNode) && leaf && isTextNode(leaf)) {
          const leafIdx = pt.path.at(-1) ?? 0;
          const tailLen = leaf.text.length - pt.offset;
          const trailingSibs = blockNode.children.length - 1 - leafIdx;
          if (tailLen > 0 || trailingSibs > 0) {
            // native-override: macOS Cmd+Delete removes remainder of line through model transaction instead of native DOM
            event.preventDefault();
            runTx((tx) => {
              if (trailingSibs > 0) {
                tx.removeNodes(blockPath, leafIdx + 1, trailingSibs, root);
              }
              if (tailLen > 0) {
                tx.deleteText(pt.path, pt.offset, tailLen, root);
              }
              commitCollapsedSelection(tx, pt);
            }, 'input:deleteHardLineForward');
          }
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

  const buildTransferRegistry = () => ({
    type: (pluginRef: unknown): string | undefined => {
      if (!pluginRef) return undefined;
      if (typeof pluginRef === 'string') return pluginRef;
      try {
        const inst = editor.plugin(pluginRef as any);
        if (inst?.schema?.type) return inst.schema.type;
      } catch {
        // Fallback to spec inspection below.
      }
      const rec = pluginRef as Record<string, unknown>;
      const spec = (rec.spec ?? rec) as Record<string, unknown>;
      const node = spec.node as { readonly type?: string } | undefined;
      const schemaEl = (
        spec.schema as
          | { readonly element?: { readonly type?: string } }
          | undefined
      )?.element;
      return (
        node?.type ??
        schemaEl?.type ??
        (typeof rec.key === 'string' ? rec.key : undefined)
      );
    },
  });

  const readPluginStateForEntry = (entry: {
    readonly handle: { readonly spec: unknown };
  }): unknown => {
    try {
      const inst = editor.plugin(entry.handle as any);
      if (inst?.store && typeof inst.store.get === 'function') {
        return inst.store.get();
      }
    } catch {
      // Fallback to initialState below.
    }
    return (entry.handle.spec as { readonly initialState?: unknown })
      .initialState;
  };

  interface CollectedTransferFormat {
    readonly entry: { readonly handle: { readonly spec: unknown } };
    readonly fmt: {
      readonly accept?: (ctx: Record<string, unknown>) => boolean;
      readonly decode?: (ctx: Record<string, unknown>) => unknown;
      readonly encode?: (ctx: Record<string, unknown>) => unknown;
      readonly mimeType?: string;
      readonly priority?: number;
    };
    readonly order: number;
  }

  const collectPluginTransferFormatEntries = (): CollectedTransferFormat[] => {
    const out: CollectedTransferFormat[] = [];
    let order = 0;
    const addList = (
      entry: { readonly handle: { readonly spec: unknown } },
      raw: unknown
    ) => {
      if (!Array.isArray(raw)) return;
      for (const item of raw) {
        if (item && typeof item === 'object') {
          const currentOrder = order;
          order += 1;
          out.push({
            entry,
            fmt: item as CollectedTransferFormat['fmt'],
            order: currentOrder,
          });
        }
      }
    };
    for (const entry of editor.kit.pluginsOrdered) {
      const spec = entry.handle.spec as unknown as Record<string, unknown>;
      const entryOpts = (
        entry as unknown as {
          readonly options?: Record<string, unknown>;
        }
      ).options;
      const specOpts =
        spec.options && typeof spec.options === 'object'
          ? (spec.options as Record<string, unknown>)
          : undefined;
      addList(entry, spec.dataTransferFormats);
      addList(entry, spec.formats);
      if (
        entryOpts?.dataTransferFormats !== undefined &&
        entryOpts.dataTransferFormats !== spec.dataTransferFormats
      ) {
        addList(entry, entryOpts.dataTransferFormats);
      }
      if (
        specOpts?.dataTransferFormats !== undefined &&
        specOpts.dataTransferFormats !== spec.dataTransferFormats &&
        specOpts.dataTransferFormats !== entryOpts?.dataTransferFormats
      ) {
        addList(entry, specOpts.dataTransferFormats);
      }
      if (Array.isArray(spec.dependencies)) {
        for (const dep of spec.dependencies) {
          if (dep && typeof dep === 'object' && 'formats' in dep) {
            addList(entry, (dep as { readonly formats?: unknown }).formats);
          }
        }
      }
    }
    out.sort((a, b) => {
      const pa = typeof a.fmt.priority === 'number' ? a.fmt.priority : 0;
      const pb = typeof b.fmt.priority === 'number' ? b.fmt.priority : 0;
      if (pb !== pa) return pb - pa;
      return a.order - b.order;
    });
    return out;
  };

  const reportTransferError = (err: unknown): void => {
    if (typeof globalThis.reportError === 'function') {
      globalThis.reportError(err);
    } else {
      console.error(err);
    }
  };

  const tryDecodePluginTransferFormats = (
    clipboardData: DataTransfer
  ): boolean => {
    const specs = collectPluginTransferFormatEntries().filter(
      (item) => typeof item.fmt.decode === 'function'
    );
    if (specs.length === 0) return false;
    const registry = buildTransferRegistry();
    for (const { entry, fmt } of specs) {
      const mime = fmt.mimeType;
      if (!mime) continue;
      let data = '';
      try {
        data = clipboardData.getData(mime);
      } catch {
        continue;
      }
      if (!data) continue;
      const pluginState = readPluginStateForEntry(entry);
      const diagnostics: unknown[] = [];
      const ctx = {
        data,
        editor,
        pluginState,
        registry,
        report: (diagnostic: unknown) => {
          diagnostics.push(diagnostic);
        },
        snapshot: clipboardData,
      };
      if (typeof fmt.accept === 'function') {
        try {
          if (!fmt.accept(ctx)) continue;
        } catch (error) {
          reportTransferError(error);
          continue;
        }
      }
      let decoded: unknown = null;
      try {
        decoded = fmt.decode?.(ctx);
      } catch (error) {
        reportTransferError(error);
        continue;
      }
      if (decoded && typeof decoded === 'object') {
        const normalizedSlice =
          typeof (decoded as { readonly toJSON?: () => unknown }).toJSON ===
          'function'
            ? (decoded as { readonly toJSON: () => unknown }).toJSON()
            : decoded;
        const sliceContent = (
          normalizedSlice as { readonly content?: readonly unknown[] }
        )?.content;
        const hasContent =
          Array.isArray(sliceContent) && sliceContent.length > 0;
        if (!hasContent) {
          onPasteResult?.({ diagnostics, inserted: false });
          return true;
        }
        editor.tx(
          () => {
            runCmdMw('replaceSlice', { slice: normalizedSlice }, (resolved) => {
              const rec = resolved as { readonly slice?: any } & Record<
                string,
                unknown
              >;
              const nextSlice =
                rec && 'slice' in rec ? rec.slice : normalizedSlice;
              return editor.tx(
                (tx) => {
                  tx.slice.replace(
                    nextSlice,
                    root !== undefined ? { root } : undefined
                  );
                },
                { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
              );
            });
          },
          { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
        );
        onPasteResult?.({ diagnostics, inserted: true });
        return true;
      }
    }
    return false;
  };

  const commitPlainTextPaste = (rawText: string) => {
    const normalized = rawText.replace(/\r\n?/g, '\n');
    if (normalized.length === 0) return;
    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    const basePt = getActiveTextPoint();
    if (!isRange && !basePt) return;

    const lines = normalized.split('\n');
    const targetPt = isRange ? activeSel.anchor : (basePt as Point);
    const targetBlockPath = resolveBlockPathForPoint(targetPt);
    const targetBlock = readNode(targetBlockPath);

    // Refuse multi-line plain text paste into a text-only table cell so grid structure stays intact.
    if (
      lines.length > 1 &&
      targetBlock &&
      isElementNode(targetBlock) &&
      isTableCellNode(targetBlock) &&
      isTextOnlyCellNode(targetBlock)
    ) {
      return;
    }

    const storedMarks = editor.read.marks();
    if (lines.length === 1) {
      if (runInputRules(targetPt, 'paste', normalized)) {
        maybeScrollForSoftKeyboard();
        return;
      }
      if (storedMarks !== null) {
        runTx(
          (tx) => {
            const pt = isRange
              ? deleteSelectionInTx(tx, activeSel, 'replace')
              : (basePt as Point);
            insertTextWithStoredMarks(tx, pt, normalized, storedMarks);
          },
          ORIGIN_PASTE,
          false
        );
      } else {
        commitInsertText(normalized, ORIGIN_PASTE, false, activeSel, basePt);
      }
      return;
    }

    runTx(
      (tx) => {
        let curPt = isRange
          ? deleteSelectionInTx(tx, activeSel, 'replace')
          : (basePt as Point);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (i > 0) {
            const parentPath = curPt.path.slice(0, -1);
            const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
            const splitInline =
              parentNode &&
              isElementNode(parentNode) &&
              isInlineTypeName(parentNode.type, isSchemaInline) &&
              parentPath.length >= 2;
            const blockPath = splitInline
              ? parentPath.slice(0, -1)
              : parentPath;
            if (splitInline) {
              tx.splitNode(
                blockPath,
                (parentPath.at(-1) ?? 0) + 1,
                undefined,
                root
              );
            } else {
              tx.splitNode(curPt.path, curPt.offset, undefined, root);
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
            curPt = { offset: 0, path: [...nextBlockPath, 0] };
          }
          if (line.length > 0) {
            if (storedMarks !== null) {
              curPt = insertTextWithStoredMarks(tx, curPt, line, storedMarks);
            } else {
              tx.insertText(curPt.path, curPt.offset, line, root);
              curPt = { offset: curPt.offset + line.length, path: curPt.path };
            }
          }
        }
        commitCollapsedSelection(tx, curPt);
        if (storedMarks !== null) {
          const finalLeaf = getNodeAtDoc(tx.getValue(), curPt.path, root);
          if (
            !finalLeaf ||
            !isTextNode(finalLeaf) ||
            finalLeaf.text.length === 0
          ) {
            tx.setStoredMarks(storedMarks);
          }
        }
      },
      ORIGIN_PASTE,
      false
    );
  };

  const getUploadSubmitFn = ():
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null => {
    if (!editor.kit.pluginsByKey.has('upload')) return null;
    type UploadSubmitFn = (
      files: FileList | readonly File[],
      opts?: Record<string, unknown>
    ) => boolean;
    const edAny = editor as unknown as {
      readonly api?: {
        readonly upload?: {
          readonly submit?: UploadSubmitFn;
        };
      };
      readonly plugin?: (key: string) => {
        readonly api?: {
          readonly submit?: UploadSubmitFn;
        };
        readonly commands?: {
          readonly submit?: UploadSubmitFn;
        };
        readonly update?: {
          readonly submit?: UploadSubmitFn;
        };
      };
    };
    const uploadPlugin = edAny.plugin?.('upload');
    const fn =
      uploadPlugin?.update?.submit ??
      uploadPlugin?.commands?.submit ??
      uploadPlugin?.api?.submit ??
      edAny.api?.upload?.submit;
    return typeof fn === 'function' ? fn : null;
  };

  const extractSingleUrlMatchingHtml = (
    html: string,
    text: string
  ): string | null => {
    const trimmed = text.trim();
    if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) return null;
    if (!html || !/<[a-z!/]/i.test(html)) return trimmed;
    try {
      const parsed = parseClipboardHtmlDoc(doc, html);
      const body = parsed?.body;
      if (!body || body.textContent?.trim() !== trimmed) return null;
      if (body.children.length === 0) return trimmed;
      if (body.children.length === 1) {
        const only = body.children[0];
        if (only.tagName === 'A') return trimmed;
        if (
          only.tagName === 'P' ||
          only.tagName === 'DIV' ||
          only.tagName === 'SPAN'
        ) {
          if (only.children.length === 0) return trimmed;
          if (only.children.length === 1 && only.children[0].tagName === 'A') {
            return trimmed;
          }
        }
      }
    } catch {
      // Ignore DOMParser errors.
    }
    return null;
  };

  const tryPasteTableRectangle = (slice: {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
  }): boolean => {
    if (slice.content.length !== 1) return false;
    const pastedTable = slice.content[0];
    if (!isElementNode(pastedTable) || !isTableGridNode(pastedTable)) {
      return false;
    }
    const pastedRows: ElementNode[] = [];
    for (const child of pastedTable.children) {
      if (!isElementNode(child)) continue;
      if (isTableRowNode(child)) {
        pastedRows.push(child);
      } else if (
        child.type === 'tbody' ||
        child.type === 'thead' ||
        child.type === 'tfoot'
      ) {
        for (const sub of child.children) {
          if (isElementNode(sub) && isTableRowNode(sub)) {
            pastedRows.push(sub);
          }
        }
      }
    }
    if (pastedRows.length === 0) return false;
    const pasteColCount = pastedRows.reduce(
      (max, row) => Math.max(max, row.children.length),
      0
    );
    if (pasteColCount === 0) return false;

    const rawSel = editor.read.selection();
    let targetTablePath: Path | null = null;
    let anchorRow = 0;
    let anchorCol = 0;

    const tableSel = resolveSelectedTableCells(rawSel, root);
    if (tableSel) {
      targetTablePath = tableSel.tablePath;
      anchorRow = tableSel.minRow;
      anchorCol = tableSel.minCol;
    } else if (rawSel?.kind === 'text') {
      const activeSel = getActiveSelection();
      if (!activeSel) return false;
      const anchorCellPath = findEnclosingTableCellPath(activeSel.anchor.path);
      if (!anchorCellPath) return false;
      const anchorTablePath = findEnclosingTablePath(anchorCellPath);
      if (
        !anchorTablePath ||
        anchorCellPath.length !== anchorTablePath.length + 2
      ) {
        return false;
      }
      if (!isCollapsedSelection(activeSel)) {
        const focusCellPath = findEnclosingTableCellPath(activeSel.focus.path);
        const focusTablePath = focusCellPath
          ? findEnclosingTablePath(focusCellPath)
          : null;
        if (
          !focusCellPath ||
          !focusTablePath ||
          !pathEquals(anchorTablePath, focusTablePath) ||
          focusCellPath.length !== anchorTablePath.length + 2
        ) {
          return false;
        }
        anchorRow = Math.min(
          anchorCellPath[anchorTablePath.length],
          focusCellPath[anchorTablePath.length]
        );
        anchorCol = Math.min(
          anchorCellPath[anchorTablePath.length + 1],
          focusCellPath[anchorTablePath.length + 1]
        );
      } else {
        anchorRow = anchorCellPath[anchorTablePath.length];
        anchorCol = anchorCellPath[anchorTablePath.length + 1];
      }
      targetTablePath = anchorTablePath;
    } else {
      return false;
    }

    const targetTable = readNode(targetTablePath);
    if (
      !targetTable ||
      !isElementNode(targetTable) ||
      !isTableGridNode(targetTable)
    ) {
      return false;
    }

    const anchorRowNode = targetTable.children[anchorRow];
    const targetCell =
      anchorRowNode && isElementNode(anchorRowNode)
        ? anchorRowNode.children[anchorCol]
        : null;
    if (
      targetCell &&
      isElementNode(targetCell) &&
      isTextOnlyCellNode(targetCell) &&
      (pastedRows.length === 1 || !editor.kit.pluginsByKey.has('table'))
    ) {
      return false;
    }

    const existingRows = targetTable.children;
    const existingRowCount = existingRows.length;
    const existingColCount = existingRows.reduce(
      (max, row) =>
        isElementNode(row) && isTableRowNode(row)
          ? Math.max(max, row.children.length)
          : max,
      0
    );
    const firstRow = existingRows.find(
      (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
    );
    const lastRow = [...existingRows]
      .reverse()
      .find(
        (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
      );
    const rowType = firstRow?.type ?? 'tr';
    const sampleCell = lastRow?.children.find(
      (c): c is ElementNode => isElementNode(c) && isTableCellNode(c)
    );
    const defaultCellType =
      sampleCell?.type === 'th'
        ? 'td'
        : sampleCell?.type === 'tableHeader' ||
            sampleCell?.type === 'tableHeaderCell'
          ? 'tableCell'
          : (sampleCell?.type ?? (rowType === 'tableRow' ? 'tableCell' : 'td'));
    const defaultParagraphType = getDefaultParagraphType();
    const makeEmptyCell = (
      cellType: string,
      isHeader = false
    ): ElementNode => ({
      children: [{ children: [{ text: '' }], type: defaultParagraphType }],
      ...(isHeader ? { header: true } : {}),
      type: cellType,
    });
    const clonePastedNode = (node: Descendant): Descendant => {
      const stripped = stripReviewMarks(node);
      if (isTextNode(stripped)) return { ...stripped };
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(stripped)) {
        if (k === 'id' || k === 'children') continue;
        next[k] = v;
      }
      next.children = stripped.children.map(clonePastedNode);
      return next as unknown as ElementNode;
    };

    const neededRows = anchorRow + pastedRows.length;
    const neededCols = anchorCol + pasteColCount;
    const finalColCount = Math.max(existingColCount, neededCols);
    const tablePathFinal = targetTablePath;

    const committed = editor.tx(
      (tx) => {
        if (finalColCount > existingColCount) {
          for (let r = 0; r < existingRowCount; r += 1) {
            const row = existingRows[r];
            if (!isElementNode(row) || !isTableRowNode(row)) continue;
            const missing = finalColCount - row.children.length;
            if (missing <= 0) continue;
            const lastCell = row.children.at(-1);
            const rowCellType =
              lastCell && isElementNode(lastCell) && isTableCellNode(lastCell)
                ? lastCell.type
                : defaultCellType;
            const allHeaders =
              row.children.length > 0 &&
              row.children.every(
                (c) =>
                  isElementNode(c) &&
                  Boolean((c as Record<string, unknown>).header)
              );
            tx.insertNodes(
              [...tablePathFinal, r],
              row.children.length,
              Array.from({ length: missing }, () =>
                makeEmptyCell(rowCellType, allHeaders)
              ),
              root
            );
          }
          const tableRec = targetTable as Record<string, unknown>;
          const extendWidths = (arr: readonly unknown[]): unknown[] => {
            const copy = [...arr];
            let fallback = 120;
            for (let i = arr.length - 1; i >= 0; i -= 1) {
              const w = arr[i];
              if (typeof w === 'number' && Number.isFinite(w) && w >= 48) {
                fallback = w;
                break;
              }
            }
            while (copy.length < finalColCount) copy.push(fallback);
            return copy;
          };
          const widthPatch: Record<string, unknown> = {};
          if (Array.isArray(tableRec.columnWidths)) {
            widthPatch.columnWidths = extendWidths(tableRec.columnWidths);
          }
          if (Array.isArray(tableRec.colSizes)) {
            widthPatch.colSizes = extendWidths(tableRec.colSizes);
          }
          if (Object.keys(widthPatch).length > 0) {
            tx.setNodeProps(tablePathFinal, widthPatch, root);
          }
        }
        if (neededRows > existingRowCount) {
          const missingRows = neededRows - existingRowCount;
          const newRows: ElementNode[] = Array.from(
            { length: missingRows },
            () => ({
              children: Array.from({ length: finalColCount }, () =>
                makeEmptyCell(defaultCellType)
              ),
              type: rowType,
            })
          );
          tx.insertNodes(tablePathFinal, existingRowCount, newRows, root);
        }
        const pastedPaths: Path[] = [];
        for (let dr = 0; dr < pastedRows.length; dr += 1) {
          const srcRow = pastedRows[dr];
          for (let dc = 0; dc < srcRow.children.length; dc += 1) {
            const srcCell = srcRow.children[dc];
            const targetCellPath: Path = [
              ...tablePathFinal,
              anchorRow + dr,
              anchorCol + dc,
            ];
            const liveCell = getNodeAtDoc(tx.getValue(), targetCellPath, root);
            if (!liveCell || !isElementNode(liveCell)) continue;
            const nextChildren: Descendant[] =
              isElementNode(srcCell) && srcCell.children.length > 0
                ? srcCell.children.map(clonePastedNode)
                : [
                    {
                      children: [{ text: '' }],
                      type: defaultParagraphType,
                    },
                  ];
            if (liveCell.children.length > 0) {
              tx.removeNodes(targetCellPath, 0, liveCell.children.length, root);
            }
            tx.insertNodes(targetCellPath, 0, nextChildren, root);
            pastedPaths.push(targetCellPath);
          }
        }
        if (pastedPaths.length > 0) {
          const endRow = anchorRow + pastedRows.length - 1;
          const endCol = anchorCol + pasteColCount - 1;
          tx.setSelection({
            anchorCell: [anchorRow, anchorCol],
            anchorPath: [...tablePathFinal, anchorRow, anchorCol],
            focusCell: [endRow, endCol],
            focusPath: [...tablePathFinal, endRow, endCol],
            kind: 'grid',
            paths: pastedPaths,
            tablePath: tablePathFinal,
            ...(root !== undefined ? { root } : {}),
          } as unknown as Selection);
        }
      },
      {
        merge: false,
        origin: ORIGIN_PASTE,
        tags: ['paste', 'semantic-command'],
      }
    );
    if (committed !== null) {
      syncSelectionToDOM();
      return true;
    }
    return false;
  };

  const runDefaultPaste = (
    event: ClipboardEvent,
    html: string,
    text: string,
    alreadyPrevented: boolean
  ) => {
    const builtInSlice = decodeBuiltInClipboardSlice(event.clipboardData, html);
    if (builtInSlice) {
      // native-override: paste structured editor slice directly through model transaction instead of native DOM paste
      if (!alreadyPrevented) event.preventDefault();
      if (tryPasteTableRectangle(builtInSlice)) {
        return;
      }
      const isInlineOrText = (n: Descendant): boolean =>
        isTextNode(n) ||
        (isElementNode(n) && isInlineTypeName(n.type, isSchemaInline));
      const activeSel = getActiveSelection();
      const targetPt = activeSel ? activeSel.anchor : getActiveTextPoint();
      const targetBlock = targetPt
        ? readNode(resolveBlockPathForPoint(targetPt))
        : null;
      if (
        !hasCmdMw('replaceSlice') &&
        targetBlock &&
        isElementNode(targetBlock) &&
        isTableCellNode(targetBlock) &&
        isTextOnlyCellNode(targetBlock)
      ) {
        const canLandInline =
          builtInSlice.content.every(isInlineOrText) ||
          (builtInSlice.content.length === 1 &&
            builtInSlice.openStart > 0 &&
            builtInSlice.openEnd > 0 &&
            isElementNode(builtInSlice.content[0]) &&
            !isVoidBlock(builtInSlice.content[0]) &&
            !isInlineTypeName(builtInSlice.content[0].type, isSchemaInline) &&
            builtInSlice.content[0].children.every(isInlineOrText));
        if (!canLandInline) {
          if (text) commitPlainTextPaste(text);
          return;
        }
      }
      const firstBuiltIn =
        builtInSlice.content.length === 1 ? builtInSlice.content[0] : null;
      const isSinglePlainParaSlice = Boolean(
        firstBuiltIn &&
        isElementNode(firstBuiltIn) &&
        (firstBuiltIn.type === 'paragraph' || firstBuiltIn.type === 'p') &&
        !firstBuiltIn.listType &&
        !firstBuiltIn.listStyleType &&
        !firstBuiltIn.align &&
        firstBuiltIn.indent === undefined &&
        firstBuiltIn.children.length > 0 &&
        firstBuiltIn.children.every(isInlineOrText)
      );
      const isTargetNonEmptyPara = Boolean(
        targetBlock &&
        isElementNode(targetBlock) &&
        (targetBlock.type === 'paragraph' || targetBlock.type === 'p') &&
        !targetBlock.listType &&
        !targetBlock.listStyleType &&
        !(
          targetBlock.children.length === 1 &&
          isTextNode(targetBlock.children[0]) &&
          targetBlock.children[0].text.length === 0
        )
      );
      const normalizedBuiltInSlice =
        isSinglePlainParaSlice &&
        isTargetNonEmptyPara &&
        !builtInSlice.openStart &&
        !builtInSlice.openEnd
          ? { ...builtInSlice, openEnd: 1, openStart: 1 }
          : builtInSlice;
      editor.tx(
        () => {
          runCmdMw(
            'replaceSlice',
            { slice: normalizedBuiltInSlice },
            (resolved) => {
              const rec = resolved as { readonly slice?: any } & Record<
                string,
                unknown
              >;
              const nextSlice =
                rec && 'slice' in rec ? rec.slice : normalizedBuiltInSlice;
              return editor.tx(
                (tx) => {
                  tx.slice.replace(
                    nextSlice,
                    root !== undefined ? { root } : undefined
                  );
                },
                { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
              );
            }
          );
        },
        { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
      );
      return;
    }
    if (text) {
      const activeSel = getActiveSelection();
      const targetPt = activeSel ? activeSel.anchor : getActiveTextPoint();
      const focusPt = activeSel ? activeSel.focus : targetPt;
      if (
        targetPt &&
        focusPt &&
        isInsidePlainTextBlock(targetPt.path) &&
        isInsidePlainTextBlock(focusPt.path)
      ) {
        // native-override: strip rich formatting when pasting into plain-text code block via model transaction
        if (!alreadyPrevented) event.preventDefault();
        commitPlainTextPaste(text);
        return;
      }
    }
    if (
      event.clipboardData &&
      tryDecodePluginTransferFormats(event.clipboardData)
    ) {
      // native-override: plugin dataTransferFormats decoder already consumed clipboard payload
      if (!alreadyPrevented) event.preventDefault();
      return;
    }
    const pastedFiles = event.clipboardData?.files;
    if (pastedFiles && pastedFiles.length > 0) {
      const submitFn = getUploadSubmitFn();
      if (submitFn) {
        // native-override: editor upload plugin handles pasted files instead of native browser paste
        if (!alreadyPrevented) event.preventDefault();
        submitFn(pastedFiles, { replaceEmpty: true });
        return;
      }
    }
    if (!html && !text) return;

    const singleUrlFromHtml = extractSingleUrlMatchingHtml(html, text);
    if (singleUrlFromHtml) {
      const activeSel = getActiveSelection();
      const targetPt = activeSel ? activeSel.anchor : getActiveTextPoint();
      if (targetPt) {
        const textBeforeCaret = (() => {
          const leaf = readNode(targetPt.path);
          const ownBefore =
            leaf && isTextNode(leaf) ? leaf.text.slice(0, targetPt.offset) : '';
          const parentPath = targetPt.path.slice(0, -1);
          const leafIdx = targetPt.path.at(-1) ?? 0;
          const parentNode = readNode(parentPath);
          if (!parentNode || !isElementNode(parentNode) || leafIdx <= 0) {
            return ownBefore;
          }
          let prefix = '';
          for (let i = 0; i < leafIdx; i += 1) {
            const sib = parentNode.children[i];
            if (isTextNode(sib)) prefix += sib.text;
          }
          return prefix + ownBefore;
        })();
        if (/\[[^\]\n]+\]\($/.test(textBeforeCaret)) {
          // native-override: insert raw URL text inside markdown link syntax instead of pasting formatted anchor HTML
          if (!alreadyPrevented) event.preventDefault();
          commitInsertText(
            singleUrlFromHtml,
            ORIGIN_PASTE,
            false,
            activeSel,
            targetPt
          );
          syncSelectionToDOM();
          maybeScrollForSoftKeyboard();
          return;
        }
        if (runInputRules(targetPt, 'paste', singleUrlFromHtml)) {
          // native-override: paste input rule already handled single pasted URL via model transaction
          if (!alreadyPrevented) event.preventDefault();
          maybeScrollForSoftKeyboard();
          return;
        }
      }
    }

    const isPlainHtmlPayload = (() => {
      if (!text) return false;
      if (html.length > 5 * 1024 * 1024) return true;
      if (!editorSupportsRichHtml() || !/<[a-z!/]/i.test(html)) return true;
      try {
        const parsed = parseClipboardHtmlDoc(doc, html);
        if (parsed?.body) {
          const bodyText = parsed.body.textContent ?? '';
          if (parsed.body.children.length === 0 && bodyText === text) {
            return true;
          }
          if (
            bodyText.trim().length === 0 &&
            !parsed.body.querySelector(
              'img, hr, table, iframe, video, audio, svg'
            )
          ) {
            return true;
          }
        }
      } catch {
        // Fall through to rich HTML path.
      }
      return false;
    })();

    // Rich HTML paste: prefer editor.api.html.parseSlice (with kit codecs) and run replaceSlice middleware
    // so BaseUploadPlugin / MediaGuardPlugin middleware execute, falling back to clipboard-rich.
    if (html && !isPlainHtmlPayload && editorSupportsRichHtml()) {
      // native-override: parse sanitized rich HTML into structured document nodes instead of raw DOM paste
      if (!alreadyPrevented) event.preventDefault();
      const parseSliceFn = (
        editor as unknown as {
          readonly api?: {
            readonly html?: {
              readonly parseSlice?: (source: string) => {
                readonly ok?: boolean;
                readonly slice?: {
                  readonly content?: readonly Descendant[];
                  readonly openEnd?: number;
                  readonly openStart?: number;
                };
              };
            };
          };
        }
      ).api?.html?.parseSlice;
      const containsBlobImageNode = (nodes: readonly Descendant[]): boolean => {
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          if (
            (n.type === 'img' || n.type === 'image') &&
            typeof n.url === 'string' &&
            /^blob:/i.test(n.url.trim())
          ) {
            return true;
          }
          if (n.children.length > 0 && containsBlobImageNode(n.children)) {
            return true;
          }
        }
        return false;
      };
      const parseBlobHtmlNodes = (sourceHtml: string): Descendant[] | null => {
        try {
          const parsedDoc = parseClipboardHtmlDoc(doc, sourceHtml);
          const body = parsedDoc?.body;
          if (!body) return null;
          const imageNodeType =
            editor.kit.schema.nodes.has('image') ||
            editor.kit.pluginsByKey.has('image')
              ? 'image'
              : 'img';
          const buildImgElement = (
            imgEl: Element,
            captionEl?: Element | null
          ): ElementNode | null => {
            const src = (imgEl.getAttribute('src') ?? '').trim();
            if (!src) return null;
            if (
              !/^blob:/i.test(src) &&
              !/^data:image\//i.test(src) &&
              !/^https?:\/\//i.test(src)
            ) {
              return null;
            }
            const alt = imgEl.getAttribute('alt') ?? '';
            const widthNum = Number(imgEl.getAttribute('width'));
            const heightNum = Number(imgEl.getAttribute('height'));
            const captionText = captionEl?.textContent ?? '';
            return {
              ...(alt ? { alt } : {}),
              children: [{ text: captionText }],
              ...(Number.isFinite(heightNum) && heightNum > 0
                ? { naturalHeight: heightNum }
                : {}),
              ...(Number.isFinite(widthNum) && widthNum > 0
                ? { naturalWidth: widthNum }
                : {}),
              type: imageNodeType,
              url: src,
            };
          };
          const out: Descendant[] = [];
          const walk = (container: Node) => {
            for (const child of Array.from(container.childNodes)) {
              if (child.nodeType === 3) {
                const txt = child.textContent ?? '';
                if (txt.trim().length > 0) {
                  out.push({
                    children: [{ text: txt }],
                    type: getDefaultParagraphType(),
                  });
                }
                continue;
              }
              if (child.nodeType !== 1) continue;
              const el = child as Element;
              const tag = el.tagName.toLowerCase();
              if (tag === 'figure') {
                const imgEl = el.querySelector('img');
                if (imgEl) {
                  const built = buildImgElement(
                    imgEl,
                    el.querySelector('figcaption')
                  );
                  if (built) {
                    out.push(built);
                    continue;
                  }
                }
              }
              if (tag === 'img') {
                const built = buildImgElement(el);
                if (built) {
                  out.push(built);
                  continue;
                }
              }
              const nestedBlobImg = el.querySelector('img[src^="blob:"]');
              if (nestedBlobImg) {
                walk(el);
                continue;
              }
              if (typeof parseSliceFn === 'function') {
                const sub = parseSliceFn(el.outerHTML);
                if (
                  sub?.ok &&
                  Array.isArray(sub.slice?.content) &&
                  sub.slice.content.length > 0
                ) {
                  out.push(...sub.slice.content);
                  continue;
                }
              }
              const fallbackText = el.textContent ?? '';
              if (fallbackText.length > 0) {
                out.push({
                  children: [{ text: fallbackText }],
                  type: getDefaultParagraphType(),
                });
              }
            }
          };
          walk(body);
          return out.length > 0 ? out : null;
        } catch {
          return null;
        }
      };
      const hasBlobImgSrc = /src\s*=\s*["']?blob:/i.test(html);
      const hasPlateDescriptorHtml =
        hasBlobImgSrc ||
        html.includes('data-editor-html-') ||
        html.includes('data-schema-') ||
        html.includes('class="editor-image"') ||
        html.includes('class="editor-media-embed"');
      const applyParsedHtmlSlice = (
        targetSelection?: Selection | null
      ): boolean => {
        try {
          const parsed =
            typeof parseSliceFn === 'function' ? parseSliceFn(html) : undefined;
          let rawSlice =
            parsed?.ok &&
            parsed.slice &&
            Array.isArray(parsed.slice.content) &&
            parsed.slice.content.length > 0
              ? parsed.slice
              : null;
          if (
            hasBlobImgSrc &&
            (!rawSlice || !containsBlobImageNode(rawSlice.content ?? []))
          ) {
            const blobNodes = parseBlobHtmlNodes(html);
            if (blobNodes && blobNodes.length > 0) {
              rawSlice = { content: blobNodes, openEnd: 0, openStart: 0 };
            }
          }
          const sliceContent = rawSlice?.content;
          if (
            rawSlice &&
            Array.isArray(sliceContent) &&
            sliceContent.length > 0
          ) {
            const firstNode =
              sliceContent.length === 1 ? sliceContent[0] : null;
            const isSinglePlainPara = Boolean(
              firstNode &&
              isElementNode(firstNode) &&
              firstNode.type === 'paragraph' &&
              !firstNode.listStyleType &&
              !firstNode.align &&
              firstNode.indent === undefined &&
              firstNode.children.length > 0 &&
              firstNode.children.every(
                (c) =>
                  isTextNode(c) ||
                  (isElementNode(c) && isInlineTypeName(c.type, isSchemaInline))
              )
            );
            const finalSlice =
              isSinglePlainPara && !rawSlice.openStart && !rawSlice.openEnd
                ? { ...rawSlice, openEnd: 1, openStart: 1 }
                : rawSlice;
            editor.tx(
              () => {
                runCmdMw('replaceSlice', { slice: finalSlice }, (resolved) => {
                  const rec = resolved as { readonly slice?: any } & Record<
                    string,
                    unknown
                  >;
                  const nextSlice =
                    rec && 'slice' in rec ? rec.slice : finalSlice;
                  return editor.tx(
                    (tx) => {
                      if (targetSelection) {
                        tx.setSelection(targetSelection);
                      }
                      tx.slice.replace(
                        nextSlice,
                        root !== undefined ? { root } : undefined
                      );
                    },
                    { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
                  );
                });
              },
              { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
            );
            syncSelectionToDOM();
            return true;
          }
        } catch {
          // Fall through to clipboard-rich parser.
        }
        return false;
      };
      if (hasPlateDescriptorHtml && applyParsedHtmlSlice()) {
        return;
      }
      const boundSession = editor.getSession();
      const boundEpoch = boundSession.epoch;
      const boundDocVersion = editor.read.docVersion();
      const boundSelection = getActiveSelection();
      const fallbackPoint = getActiveTextPoint() ?? { offset: 0, path: [0, 0] };
      const pasteEditor = createPasteTaggedEditor();
      void import('./clipboard-rich').then((mod) => {
        if (
          destroyed ||
          readOnly ||
          !isSessionBound(boundSession, boundEpoch) ||
          editor.read.docVersion() !== boundDocVersion
        ) {
          return;
        }
        if (applyParsedHtmlSlice(boundSelection)) {
          return;
        }
        const res = mod.applyRichHtmlPasteInPlace({
          boundDocVersion,
          boundEpoch,
          boundSelection,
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
          editor: pasteEditor,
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
          commitPlainTextPaste(text);
        }
      });
      return;
    }

    if (!text) {
      // native-override: suppress empty native paste when no text or structured clipboard payload is available
      if (!alreadyPrevented) event.preventDefault();
      return;
    }
    // native-override: commit plain text paste through canonical paste transaction
    if (!alreadyPrevented) event.preventDefault();
    commitPlainTextPaste(text);
    onPasteResult?.({ diagnostics: [], inserted: true });
  };

  const serializeCopyPlainText = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
    activeRootName: string = root ?? 'main'
  ): string => {
    type PlainTextEncodeCtx = {
      readonly document: {
        readonly children: readonly Descendant[];
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      };
      readonly editor: Editor;
      readonly node: ElementNode;
      readonly parent: ElementNode | null;
      readonly path: readonly number[];
      readonly root: string;
    };
    type PlainTextFormatsObj = {
      readonly plainText?: {
        readonly encode?: (
          ctx: PlainTextEncodeCtx
        ) => string | null | undefined;
      };
    };
    const plainTextEncoders = new Map<
      string,
      (ctx: PlainTextEncodeCtx) => string | null | undefined
    >();
    const defineFormatsIdentity = <T>(formats: T): T => formats;
    for (const entry of editor.kit.pluginsOrdered) {
      const def = entry.handle.spec as {
        readonly formats?:
          | PlainTextFormatsObj
          | ((ctx: {
              readonly defineFormats: typeof defineFormatsIdentity;
              readonly editor: Editor;
              readonly name: string;
              readonly schema: { readonly type: string };
            }) => PlainTextFormatsObj | null | undefined);
        readonly node?: { readonly type?: string };
      };
      const nodeType = def.node?.type ?? entry.key;
      let resolvedFormats: PlainTextFormatsObj | null | undefined;
      if (typeof def.formats === 'function') {
        try {
          resolvedFormats = def.formats({
            defineFormats: defineFormatsIdentity,
            editor,
            name: entry.key,
            schema: { type: nodeType },
          });
        } catch {
          resolvedFormats = undefined;
        }
      } else {
        resolvedFormats = def.formats;
      }
      const encode = resolvedFormats?.plainText?.encode;
      if (
        typeof encode === 'function' &&
        nodeType &&
        !plainTextEncoders.has(nodeType)
      ) {
        plainTextEncoders.set(nodeType, encode);
      }
    }
    const copyDoc = {
      children: nodes,
      ...(allRoots ? { roots: allRoots } : {}),
    };
    const serializeNode = (
      n: Descendant,
      parent: ElementNode | null,
      path: readonly number[]
    ): string => {
      if (isTextNode(n)) return n.text;
      const encoder = plainTextEncoders.get(n.type);
      if (encoder) {
        try {
          const encoded = encoder({
            document: copyDoc,
            editor,
            node: n,
            parent,
            path,
            root: activeRootName,
          });
          if (typeof encoded === 'string') return encoded;
        } catch {
          // Fall through to default child serialization.
        }
      }
      const { childRoots } = n as { readonly childRoots?: unknown };
      if (
        childRoots &&
        typeof childRoots === 'object' &&
        !Array.isArray(childRoots) &&
        allRoots
      ) {
        const rootParts: string[] = [];
        for (const rootName of Object.values(
          childRoots as Record<string, unknown>
        )) {
          if (
            typeof rootName === 'string' &&
            Object.hasOwn(allRoots, rootName)
          ) {
            const rootNodes = allRoots[rootName];
            if (Array.isArray(rootNodes) && rootNodes.length > 0) {
              rootParts.push(
                serializeCopyPlainText(rootNodes, allRoots, rootName)
              );
            }
          }
        }
        if (rootParts.length > 0) return rootParts.join('\n');
      }
      if (isTableRowNode(n)) {
        return n.children
          .map((c, idx) => serializeNode(c, n, [...path, idx]))
          .join('\t');
      }
      if (isTableGridNode(n)) {
        const rowLines = n.children.map((c, idx) =>
          serializeNode(c, n, [...path, idx])
        );
        return rowLines.length > 0 ? `${rowLines.join('\n')}\n` : '';
      }
      const hasBlockChildren = n.children.some(
        (c) => isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
      );
      return hasBlockChildren
        ? serializeNodeList(n.children, n, path)
        : n.children
            .map((c, idx) => serializeNode(c, n, [...path, idx]))
            .join('');
    };
    const getCopyListKind = (
      el: ElementNode
    ): 'bulleted' | 'numbered' | 'task' | null => {
      if (
        el.listType === 'bulleted' ||
        el.listType === 'numbered' ||
        el.listType === 'task'
      ) {
        return el.listType;
      }
      if (typeof el.listStyleType === 'string' && el.listStyleType.length > 0) {
        const t = el.listStyleType.toLowerCase();
        if (t === 'todo' || t === 'task') return 'task';
        if (
          t === 'disc' ||
          t === 'circle' ||
          t === 'square' ||
          t === 'bulleted'
        ) {
          return 'bulleted';
        }
        return 'numbered';
      }
      return null;
    };
    const serializeNodeList = (
      listNodes: readonly Descendant[],
      parent: ElementNode | null,
      parentPath: readonly number[]
    ): string => {
      const counters = new Map<
        number,
        { listId: string | null; ordinal: number }
      >();
      const clearDeeper = (maxDepth: number) => {
        for (const key of [...counters.keys()]) {
          if (key > maxDepth) counters.delete(key);
        }
      };
      const lines: string[] = [];
      for (let idx = 0; idx < listNodes.length; idx += 1) {
        const n = listNodes[idx];
        const body = serializeNode(n, parent, [...parentPath, idx]);
        if (!isElementNode(n)) {
          counters.clear();
          lines.push(body);
          continue;
        }
        const kind = getCopyListKind(n);
        if (!kind) {
          counters.clear();
          lines.push(body);
          continue;
        }
        const indent =
          typeof n.indent === 'number' && n.indent >= 1
            ? Math.floor(n.indent)
            : 1;
        const depth = Math.max(0, indent - 1);
        clearDeeper(depth);
        let marker: string;
        if (kind === 'task') {
          marker = `- [${n.checked === true ? 'x' : ' '}]`;
        } else if (kind === 'bulleted') {
          marker = '-';
        } else {
          const listId =
            typeof n.listId === 'string' && n.listId.length > 0
              ? n.listId
              : null;
          const prev = counters.get(depth);
          const restart =
            typeof n.listRestart === 'number' &&
            Number.isSafeInteger(n.listRestart) &&
            n.listRestart >= 1
              ? n.listRestart
              : null;
          const start =
            typeof n.listStart === 'number' &&
            Number.isSafeInteger(n.listStart) &&
            n.listStart >= 1
              ? n.listStart
              : 1;
          const ordinal =
            restart !== null
              ? restart
              : prev && prev.listId === listId
                ? prev.ordinal + 1
                : start;
          counters.set(depth, { listId, ordinal });
          marker = `${ordinal}.`;
        }
        lines.push(`${'  '.repeat(depth)}${marker} ${body}`);
      }
      return lines.join('\n');
    };
    return serializeNodeList(nodes, null, []);
  };

  const isExcludedCoverageBlock = (blockIdx: number): boolean => {
    const blockEl = slotView.getBlockElement(blockIdx);
    if (!blockEl) return false;
    if (
      blockEl.getAttribute('data-editor-dom-coverage-copy-policy') ===
        'exclude' ||
      blockEl.querySelector(
        '[data-editor-dom-coverage-edge="owner"][data-editor-dom-coverage-copy-policy="exclude"]'
      ) !== null
    ) {
      return true;
    }
    const ownerEl =
      blockEl.getAttribute('data-editor-dom-coverage-edge') === 'owner'
        ? blockEl
        : blockEl.querySelector<HTMLElement>(
            '[data-editor-dom-coverage-edge="owner"]'
          );
    if (!ownerEl) return false;
    return (
      ownerEl.getAttribute('data-editor-dom-coverage-copy-policy') !== 'model'
    );
  };

  const collectReferencedRoots = (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ): Record<string, readonly Descendant[]> | undefined => {
    if (!allRoots) return undefined;
    const collected: Record<string, readonly Descendant[]> = {};
    const visit = (list: readonly Descendant[]): void => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const { childRoots } = n as { readonly childRoots?: unknown };
        if (
          childRoots &&
          typeof childRoots === 'object' &&
          !Array.isArray(childRoots)
        ) {
          for (const rKey of Object.values(
            childRoots as Record<string, unknown>
          )) {
            if (
              typeof rKey === 'string' &&
              Object.hasOwn(allRoots, rKey) &&
              !Object.hasOwn(collected, rKey)
            ) {
              collected[rKey] = allRoots[rKey];
              visit(allRoots[rKey]);
            }
          }
        }
        if (n.children.length > 0) visit(n.children);
      }
    };
    visit(nodes);
    return Object.keys(collected).length > 0 ? collected : undefined;
  };

  const extractCopySlice = (
    targetRoot: string | undefined = root
  ): {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null => {
    const rawSel = editor.read.selection();
    if (!rawSel) return null;
    const rawSelRoot =
      'root' in rawSel && typeof rawSel.root === 'string'
        ? rawSel.root === 'main'
          ? undefined
          : rawSel.root
        : undefined;
    const readNodeInRoot = (p: Path) => editor.read.node(p, targetRoot);
    const tableSel = resolveSelectedTableCells(rawSel, targetRoot);
    if (tableSel) {
      const depth = tableSel.tablePath.length;
      const colsByRow = new Map<number, Set<number>>();
      for (const p of tableSel.cellPaths) {
        const r = p[depth];
        const c = p[depth + 1];
        if (typeof r !== 'number' || typeof c !== 'number') continue;
        let colSet = colsByRow.get(r);
        if (!colSet) {
          colSet = new Set<number>();
          colsByRow.set(r, colSet);
        }
        colSet.add(c);
      }
      const sortedRowIndices = Array.from(colsByRow.keys()).sort(
        (a, b) => a - b
      );
      const slicedRows: ElementNode[] = [];
      for (const r of sortedRowIndices) {
        const rowNode = tableSel.tableNode.children[r];
        if (!rowNode || !isElementNode(rowNode)) continue;
        const sortedColIndices = Array.from(colsByRow.get(r) ?? []).sort(
          (a, b) => a - b
        );
        const slicedCells: Descendant[] = [];
        for (const c of sortedColIndices) {
          const cellNode = rowNode.children[c];
          if (cellNode) slicedCells.push(stripReviewMarks(cellNode));
        }
        if (slicedCells.length > 0) {
          slicedRows.push({ ...rowNode, children: slicedCells });
        }
      }
      if (slicedRows.length === 0) return null;
      const slicedTable: ElementNode = {
        ...tableSel.tableNode,
        children: slicedRows,
      };
      const roots = collectReferencedRoots(
        [slicedTable],
        editor.read.value().roots
      );
      return {
        content: [slicedTable],
        openEnd: 0,
        openStart: 0,
        ...(roots ? { roots } : {}),
      };
    }
    if (rawSel.kind === 'node') {
      if (rawSelRoot !== targetRoot || rawSel.paths.length === 0) return null;
      const nodes: Descendant[] = [];
      for (const p of rawSel.paths) {
        const node = readNodeInRoot(p);
        if (node) nodes.push(stripReviewMarks(node));
      }
      if (nodes.length === 0) return null;
      const roots = collectReferencedRoots(nodes, editor.read.value().roots);
      return {
        content: nodes,
        openEnd: 0,
        openStart: 0,
        ...(roots ? { roots } : {}),
      };
    }
    if (rawSel.kind !== 'text') return null;
    if (rawSelRoot !== targetRoot) return null;
    const sel = targetRoot === root ? getActiveSelection() : rawSel;
    if (!sel) return null;
    if (isCollapsedSelection(sel)) {
      let voidPath: Path | null = null;
      for (let len = 1; len <= sel.anchor.path.length; len += 1) {
        const prefix = sel.anchor.path.slice(0, len);
        const n = readNodeInRoot(prefix);
        if (n && isElementNode(n) && isVoidBlock(n)) {
          voidPath = prefix;
          break;
        }
      }
      if (!voidPath) return null;
      const voidNode = readNodeInRoot(voidPath);
      if (!voidNode) return null;
      let wrapped: Descendant = voidNode;
      const depth = voidPath.length > 1 ? voidPath.length - 1 : 0;
      for (let d = depth; d >= 1; d -= 1) {
        const ancestor = readNodeInRoot(voidPath.slice(0, d));
        if (ancestor && isElementNode(ancestor)) {
          wrapped = { ...ancestor, children: [wrapped] };
        }
      }
      const content = [stripReviewMarks(wrapped)];
      const roots = collectReferencedRoots(content, editor.read.value().roots);
      return {
        content,
        openEnd: depth,
        openStart: depth,
        ...(roots ? { roots } : {}),
      };
    }
    const rootChildren = editor.read.children(targetRoot);
    const [from, to] =
      comparePoints(sel.anchor, sel.focus) <= 0
        ? [sel.anchor, sel.focus]
        : [sel.focus, sel.anchor];
    const startTopIdx = from.path[0] ?? 0;
    const endTopIdx = to.path[0] ?? startTopIdx;
    if (targetRoot === root && endTopIdx > startTopIdx) {
      let hasExcluded = false;
      for (let i = startTopIdx; i <= endTopIdx; i += 1) {
        if (isExcludedCoverageBlock(i)) {
          hasExcluded = true;
          break;
        }
      }
      if (hasExcluded) {
        const kept: Descendant[] = [];
        for (let i = startTopIdx; i <= endTopIdx; i += 1) {
          if (isExcludedCoverageBlock(i)) continue;
          const block = rootChildren[i];
          if (!block) continue;
          if (i === startTopIdx) {
            const part = extractSlice(
              rootChildren,
              from,
              findLastLeafPoint(block, [i]),
              editor.kit.schema
            );
            kept.push(...part.fragment.map(stripReviewMarks));
          } else if (i === endTopIdx) {
            const startPt: Point = isElementNode(block)
              ? { offset: 0, path: findFirstLeafPath(block.children, [i]) }
              : { offset: 0, path: [i] };
            const part = extractSlice(
              rootChildren,
              startPt,
              to,
              editor.kit.schema
            );
            kept.push(...part.fragment.map(stripReviewMarks));
          } else {
            kept.push(stripReviewMarks(block));
          }
        }
        if (kept.length === 0) return null;
        const roots = collectReferencedRoots(kept, editor.read.value().roots);
        return {
          content: kept,
          openEnd: 0,
          openStart: 0,
          ...(roots ? { roots } : {}),
        };
      }
    }
    const slice = extractSlice(
      rootChildren,
      sel.anchor,
      sel.focus,
      editor.kit.schema
    );
    if (slice.fragment.length === 0) return null;
    const content = slice.fragment.map(stripReviewMarks);
    const roots = collectReferencedRoots(content, editor.read.value().roots);
    return {
      content,
      openEnd: slice.openEnd,
      openStart: slice.openStart,
      ...(roots ? { roots } : {}),
    };
  };

  const findLiveVoidDomText = (target: ElementNode): string => {
    const readDomTextForNode = (liveNode: ElementNode): string => {
      const key = editor.read.key(liveNode, root);
      if (key === null) return '';
      const keyStr = String(key);
      const domEl = editable.querySelector<HTMLElement>(
        `[data-widget-key="${keyStr}"], [data-editor-node-key="${keyStr}"]`
      );
      if (!domEl) return '';
      return (domEl.textContent ?? '').replaceAll('\uFEFF', '');
    };
    const direct = readDomTextForNode(target);
    if (direct) return direct;
    const matchesVoidShape = (candidate: ElementNode): boolean => {
      if (candidate.type !== target.type) return false;
      for (const [k, v] of Object.entries(target)) {
        if (k === 'children' || k === 'id') continue;
        if (typeof v !== 'object' && candidate[k] !== v) return false;
      }
      return true;
    };
    const activeSel = getActiveSelection();
    if (activeSel) {
      const vp = findEnclosingVoidPath(activeSel.anchor.path);
      if (vp) {
        const cur = readNode(vp);
        if (cur && isElementNode(cur) && matchesVoidShape(cur)) {
          const t = readDomTextForNode(cur);
          if (t) return t;
        }
      }
    }
    const walk = (nodes: readonly Descendant[]): string => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (isVoidBlock(n) && matchesVoidShape(n)) {
          const t = readDomTextForNode(n);
          if (t) return t;
        }
        const nested = walk(n.children);
        if (nested) return nested;
      }
      return '';
    };
    return walk(editor.read.children(root));
  };

  const enrichVoidNodesForClipboardDisplay = (node: Descendant): Descendant => {
    if (isTextNode(node)) return node;
    if (isVoidBlock(node)) {
      const liveText = findLiveVoidDomText(node);
      if (liveText) {
        return { ...node, children: [{ text: liveText }] };
      }
      return node;
    }
    let changed = false;
    const nextChildren = node.children.map((ch) => {
      const enriched = enrichVoidNodesForClipboardDisplay(ch);
      if (enriched !== ch) changed = true;
      return enriched;
    });
    return changed ? { ...node, children: nextChildren } : node;
  };

  const writeSliceToClipboardData = (
    clipboardData: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): boolean => {
    if (!clipboardData || typeof clipboardData.setData !== 'function') {
      return false;
    }
    if (slice.content.length === 0) return false;
    const slicePayload = {
      content: slice.content,
      openEnd: slice.openEnd,
      openStart: slice.openStart,
      ...(slice.roots ? { roots: slice.roots } : {}),
    };
    const encoded = encodeEditorFragment({
      slice: slicePayload,
      version: 1,
    });
    const sliceJson = JSON.stringify(slicePayload);
    const displayContent = slice.content.map(
      enrichVoidNodesForClipboardDisplay
    );
    const isSingleInlineOpenParagraph =
      displayContent.length === 1 &&
      slice.openStart >= 1 &&
      slice.openEnd >= 1 &&
      isElementNode(displayContent[0]) &&
      (displayContent[0].type === 'paragraph' ||
        displayContent[0].type === 'p') &&
      typeof displayContent[0].listType !== 'string' &&
      typeof displayContent[0].listStyleType !== 'string';
    const htmlBody = serializeClipboardSliceHtml(editor, displayContent, {
      inlineOnly: isSingleInlineOpenParagraph,
    });
    const markedHtml = attachFragmentMetadataToHtml(
      htmlBody,
      encoded,
      'x-editor-fragment',
      isSingleInlineOpenParagraph
    );
    const plainText = serializeCopyPlainText(
      displayContent,
      slice.roots ?? editor.read.value().roots
    ).replaceAll('\uFEFF', '');
    try {
      clipboardData.setData('application/x-editor-fragment', encoded);
      clipboardData.setData(LEGACY_SLICE_MIME, sliceJson);
      clipboardData.setData(LEGACY_FRAGMENT_MIME, sliceJson);
    } catch {
      // Ignore environments disallowing custom clipboard MIME types.
    }
    clipboardData.setData('text/html', markedHtml);
    clipboardData.setData('text/plain', plainText);

    // Run registered plugin `dataTransferFormats` encode hooks (highest priority wins per MIME type).
    const writtenMimes = new Set<string>();
    const registry = buildTransferRegistry();
    for (const { entry, fmt } of collectPluginTransferFormatEntries()) {
      if (typeof fmt.encode !== 'function' || !fmt.mimeType) continue;
      if (writtenMimes.has(fmt.mimeType)) continue;
      try {
        const pluginState = readPluginStateForEntry(entry);
        const result = fmt.encode({
          editor,
          pluginState,
          registry,
          slice: slicePayload,
        });
        if (typeof result === 'string' && result.length > 0) {
          clipboardData.setData(fmt.mimeType, result);
          writtenMimes.add(fmt.mimeType);
        }
      } catch (error) {
        reportTransferError(error);
      }
    }
    return true;
  };

  const writeCopyPayloadToClipboard = (
    clipboardData: DataTransfer | null
  ): boolean => {
    if (!clipboardData) return false;
    const slice = extractCopySlice();
    if (!slice || slice.content.length === 0) return false;
    return writeSliceToClipboardData(clipboardData, slice);
  };

  type DomClipboardApi = {
    insertData?: (dataTransfer?: DataTransfer) => unknown;
    readSlice?: (
      dataTransfer?: Pick<DataTransfer, 'getData'> | null
    ) => unknown;
    writeSelection?: (dataTransfer?: Pick<DataTransfer, 'setData'>) => unknown;
  };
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

  const domClipboard =
    root === undefined ? readDomClipboard(editor) : undefined;
  const rootModelEditor =
    root === undefined ? unwrapRootModelEditor(editor) : undefined;
  const rootDomClipboard =
    root === undefined && rootModelEditor && rootModelEditor !== editor
      ? readDomClipboard(rootModelEditor)
      : undefined;
  const extraDomClipboard =
    rootDomClipboard && rootDomClipboard !== domClipboard
      ? rootDomClipboard
      : undefined;
  const origWriteSelection = domClipboard?.writeSelection;
  const origInsertData = domClipboard?.insertData;
  const origReadSlice = domClipboard?.readSlice;
  const origExtraWriteSelection = extraDomClipboard?.writeSelection;
  const origExtraInsertData = extraDomClipboard?.insertData;
  const origExtraReadSlice = extraDomClipboard?.readSlice;
  const wrappedReadSlice = (
    dataTransfer?: Pick<DataTransfer, 'getData'> | null
  ) => {
    if (!dataTransfer || typeof dataTransfer.getData !== 'function') {
      return typeof origReadSlice === 'function'
        ? origReadSlice(dataTransfer)
        : { kind: 'empty' as const };
    }
    const html = dataTransfer.getData('text/html') ?? '';
    const builtInSlice = decodeBuiltInClipboardSlice(
      dataTransfer as DataTransfer,
      html
    );
    if (builtInSlice) {
      return { kind: 'slice' as const, slice: builtInSlice };
    }
    if (typeof origReadSlice === 'function') {
      return origReadSlice(dataTransfer);
    }
    if (html) {
      return { html, kind: 'html' as const };
    }
    const markdown = dataTransfer.getData('text/markdown');
    if (markdown) {
      return { kind: 'markdown' as const, markdown };
    }
    const text = dataTransfer.getData('text/plain');
    if (text) {
      return { kind: 'text' as const, text };
    }
    return { kind: 'empty' as const };
  };
  const wrappedInsertData = (dataTransfer?: DataTransfer): unknown => {
    if (dataTransfer && typeof dataTransfer.getData === 'function') {
      const html = dataTransfer.getData('text/html') ?? '';
      const builtInSlice = decodeBuiltInClipboardSlice(dataTransfer, html);
      if (builtInSlice) {
        if (tryPasteTableRectangle(builtInSlice)) {
          return true;
        }
        editor.tx(
          (tx) => {
            tx.slice.replace(builtInSlice);
          },
          { merge: false, origin: ORIGIN_PASTE, tags: ['paste'] }
        );
        return true;
      }
      if (tryDecodePluginTransferFormats(dataTransfer)) {
        return true;
      }
    }
    return origInsertData?.(dataTransfer);
  };
  const wrappedWriteSelection = (
    dataTransfer?: Pick<DataTransfer, 'setData'>
  ): unknown => {
    const rawSel = editor.read.selection();
    const selRoot =
      rawSel && 'root' in rawSel && typeof rawSel.root === 'string'
        ? rawSel.root === 'main'
          ? undefined
          : rawSel.root
        : undefined;
    const baseSlice = extractCopySlice(selRoot);
    if ((!baseSlice || baseSlice.content.length === 0) && !pluginRuntime) {
      return origWriteSelection?.(dataTransfer);
    }
    const fallbackSlice = baseSlice ?? ContentSlice.closed([]);
    const exportedSlice = pluginRuntime
      ? pluginRuntime.runWithReadMiddleware(
          'slice.export',
          { selection: rawSel },
          () => fallbackSlice,
          editor
        )
      : fallbackSlice;
    const resolvedSlice =
      exportedSlice &&
      typeof exportedSlice === 'object' &&
      Array.isArray((exportedSlice as { readonly content?: unknown }).content)
        ? exportedSlice
        : fallbackSlice;
    if (resolvedSlice.content.length === 0) {
      return origWriteSelection?.(dataTransfer);
    }
    writeSliceToClipboardData(dataTransfer, resolvedSlice);
    return exportedSlice;
  };
  if (domClipboard && typeof origWriteSelection === 'function') {
    domClipboard.writeSelection = wrappedWriteSelection;
  }
  if (domClipboard && typeof origInsertData === 'function') {
    domClipboard.insertData = wrappedInsertData;
  }
  if (domClipboard) {
    domClipboard.readSlice = wrappedReadSlice;
  }
  if (extraDomClipboard && typeof origExtraWriteSelection === 'function') {
    extraDomClipboard.writeSelection = wrappedWriteSelection;
  }
  if (extraDomClipboard && typeof origExtraInsertData === 'function') {
    extraDomClipboard.insertData = wrappedInsertData;
  }
  if (extraDomClipboard) {
    extraDomClipboard.readSlice = wrappedReadSlice;
  }

  const isForeignClipboardTarget = (target: EventTarget | null): boolean => {
    if (!target) return false;
    if (
      target instanceof Node &&
      isOwnedBlockVoidContentNode(editable, target, foreignSurfaces)
    ) {
      return false;
    }
    const surfaceEntry = foreignSurfaces.contains(target);
    if (surfaceEntry) {
      if (
        surfaceEntry.kind === 'foreign-widget' &&
        !isInsideNestedEditorRoot(editable, target) &&
        getEditableActiveElement() === editable
      ) {
        let isBlockedEl = false;
        let cur: Node | null = target instanceof Node ? target : null;
        while (cur && cur !== editable) {
          if (cur.nodeType === 1) {
            const el = cur as HTMLElement;
            if (
              FORM_TAGS.has(el.tagName) ||
              el.getAttribute('data-editor') === 'true'
            ) {
              isBlockedEl = true;
              break;
            }
          }
          cur = cur.parentNode;
        }
        if (!isBlockedEl) {
          const rawSel = editor.read.selection();
          const hasOuterSelection =
            rawSel !== null &&
            (rawSel.kind === 'node' ||
              rawSel.kind === 'grid' ||
              (rawSel.kind === 'text' && !isCollapsedSelection(rawSel)));
          if (hasOuterSelection) {
            return false;
          }
        }
      }
      return true;
    }
    if (isInsideNestedEditorRoot(editable, target)) return true;
    let cur: Node | null = target instanceof Node ? target : null;
    while (cur && cur !== editable) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        if (FORM_TAGS.has(el.tagName) || hasAttr(el, 'data-foreign-surface')) {
          return true;
        }
        if (getAttr(el, 'data-editor-void') === 'true') {
          return false;
        }
      }
      cur = cur.parentNode;
    }
    return isForeign(target);
  };

  const onCopy = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignClipboardTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    const event = rawEvent as ClipboardEvent;
    if (writeCopyPayloadToClipboard(event.clipboardData)) {
      // native-override: editor wrote canonical fragment, HTML, and plain text clipboard representations
      event.preventDefault();
    }
  };

  const onDocumentCopy = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (handledClipboardEvents.has(rawEvent)) return;
    if (rawEvent.target instanceof Node && inEditable(rawEvent.target)) return;
    const nsf = resolveNodeSelectionFocusTarget(nodeSelectionFocus);
    const isNsfTarget = Boolean(
      nsf &&
      rawEvent.target instanceof Node &&
      (rawEvent.target === nsf || nsf.contains(rawEvent.target))
    );
    if (!isNsfTarget && isInteractiveExternalTarget(rawEvent.target)) return;
    const domSel = getDomSel();
    const domInThis = Boolean(
      domSel?.anchorNode &&
      inEditable(domSel.anchorNode) &&
      !isForeignClipboardTarget(domSel.anchorNode)
    );
    if (!domInThis) {
      const activeEl = getEditableActiveElement();
      const isNsfFocused = Boolean(
        nsf &&
        (activeEl === nsf || (activeEl !== null && nsf.contains(activeEl)))
      );
      const rawSel = editor.read.selection();
      const rawSelRoot =
        rawSel && 'root' in rawSel && typeof rawSel.root === 'string'
          ? rawSel.root === 'main'
            ? undefined
            : rawSel.root
          : undefined;
      const hasOwnNonTextSel = Boolean(
        rawSel &&
        (rawSel.kind === 'node' || rawSel.kind === 'grid') &&
        rawSelRoot === root
      );
      if (!(isNsfFocused && hasOwnNonTextSel)) {
        const anchorEl =
          domSel?.anchorNode instanceof Element
            ? domSel.anchorNode
            : domSel?.anchorNode?.parentElement;
        const otherEditor = anchorEl?.closest?.('[data-editor="true"]');
        if (otherEditor && otherEditor !== editable) return;
        if (lastInteractedEditable !== editable) return;
      }
    }
    const event = rawEvent as ClipboardEvent;
    if (writeCopyPayloadToClipboard(event.clipboardData)) {
      // native-override: document copy listener wrote canonical editor clipboard payload for non-DOM node or grid selection
      event.preventDefault();
    }
  };

  const canHandleDocumentNonTextClipboard = (rawEvent: Event): boolean => {
    if (rawEvent.defaultPrevented) return false;
    if (handledClipboardEvents.has(rawEvent)) return false;
    if (rawEvent.target instanceof Node && inEditable(rawEvent.target)) {
      return false;
    }
    const nsf = resolveNodeSelectionFocusTarget(nodeSelectionFocus);
    const isNsfTarget = Boolean(
      nsf &&
      rawEvent.target instanceof Node &&
      (rawEvent.target === nsf || nsf.contains(rawEvent.target))
    );
    if (!isNsfTarget && isInteractiveExternalTarget(rawEvent.target)) {
      return false;
    }
    const rawSel = editor.read.selection();
    if (!rawSel || (rawSel.kind !== 'grid' && rawSel.kind !== 'node')) {
      return false;
    }
    const rawSelRoot = rawSel.root === 'main' ? undefined : rawSel.root;
    if (rawSelRoot !== root) return false;
    const activeEl = getEditableActiveElement();
    const isNsfFocused = Boolean(
      nsf && (activeEl === nsf || (activeEl !== null && nsf.contains(activeEl)))
    );
    if (
      activeEl !== editable &&
      !isNsfFocused &&
      lastInteractedEditable !== editable
    ) {
      return false;
    }
    const domSel = getDomSel();
    const anchorEl =
      domSel?.anchorNode instanceof Element
        ? domSel.anchorNode
        : domSel?.anchorNode?.parentElement;
    const otherEditor = anchorEl?.closest?.('[data-editor="true"]');
    if (otherEditor && otherEditor !== editable) return false;
    return true;
  };

  const handleCut = (rawEvent: Event) => {
    const event = rawEvent as ClipboardEvent;
    if (
      readOnly ||
      isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      // native-override: block native cut mutation inside read-only editor or read-only element selection
      event.preventDefault();
      return;
    }
    if (!writeCopyPayloadToClipboard(event.clipboardData)) return;
    // native-override: editor wrote canonical cut clipboard payload and owns model deletion transaction
    event.preventDefault();
    const rawSel = editor.read.selection();
    if (rawSel?.kind === 'node' && rawSel.paths.length > 0) {
      deleteVoidPaths(rawSel.paths, false, 'clipboard:cut');
      syncSelectionToDOM();
      return;
    }
    const sel = getActiveSelection();
    if (!sel) return;
    if (isCollapsedSelection(sel)) {
      const voidPath = findEnclosingVoidPath(sel.anchor.path);
      if (voidPath) {
        deleteVoidPaths([voidPath], false, 'clipboard:cut');
        syncSelectionToDOM();
      }
      return;
    }
    deleteRangeTx(sel, 'clipboard:cut');
    syncSelectionToDOM();
  };

  const onCut = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignClipboardTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    handleCut(rawEvent);
  };

  const onDocumentCut = (rawEvent: Event) => {
    if (!canHandleDocumentNonTextClipboard(rawEvent)) return;
    handleCut(rawEvent);
  };

  const snapshotClipboardData = (
    dt: DataTransfer | null | undefined
  ): DataTransfer | null => {
    if (!dt) return null;
    const dataMap = new Map<string, string>();
    const types = Array.from(dt.types ?? []);
    for (const type of types) {
      try {
        dataMap.set(type, dt.getData(type));
      } catch {
        // Ignore unreadable MIME types
      }
    }
    for (const common of [
      'text/html',
      'text/plain',
      'text/rtf',
      'application/x-editor-fragment',
      LEGACY_SLICE_MIME,
      LEGACY_FRAGMENT_MIME,
      'application/x-slate-fragment',
    ]) {
      if (!dataMap.has(common)) {
        try {
          const val = dt.getData(common);
          if (val) dataMap.set(common, val);
        } catch {
          // Ignore unreadable MIME types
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

  const handlePaste = (rawEvent: Event, isFromEditable: boolean) => {
    const event = rawEvent as ClipboardEvent;
    if (
      readOnly ||
      isPointOrSelectionReadOnly(getActiveSelection(), getActiveTextPoint())
    ) {
      // native-override: block clipboard paste mutation while editor or target is read-only
      event.preventDefault();
      return;
    }
    const html = event.clipboardData?.getData('text/html') ?? '';
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!html && !text && !event.clipboardData) return;

    const domSelForPaste = getDomSel();
    const canDeferToBeforeInput = Boolean(
      isFromEditable &&
      event.isTrusted &&
      !readOnly &&
      editor.read.selection()?.kind === 'text' &&
      domSelForPaste &&
      domSelForPaste.rangeCount > 0 &&
      domSelForPaste.anchorNode &&
      inEditable(domSelForPaste.anchorNode)
    );
    if (canDeferToBeforeInput) {
      const snapshotDt = snapshotClipboardData(event.clipboardData);
      const syntheticEv = {
        clipboardData: snapshotDt,
        preventDefault: () => {},
      } as unknown as ClipboardEvent;
      const commitStashedPaste = () => {
        if (snapshotDt && pluginRuntime && hasCmdMw('insertData')) {
          const pasteEditor = createPasteTaggedEditor();
          pluginRuntime.runWithCommandMiddleware(
            'insertData',
            snapshotDt,
            () => runDefaultPaste(syntheticEv, html, text, true),
            pasteEditor
          );
          return;
        }
        runDefaultPaste(syntheticEv, html, text, true);
      };
      clearPendingNativePaste();
      pendingNativePaste = commitStashedPaste;
      // Macrotask fallback so paste finishes bubbling and native beforeinput
      // (insertFromPaste) runs in the same task before the fallback fires.
      pendingNativePasteTimer = setTimeout(() => {
        if (
          pendingNativePaste === commitStashedPaste &&
          !destroyed &&
          !readOnly
        ) {
          clearPendingNativePaste();
          commitStashedPaste();
        }
      }, 0);
      return;
    }

    if (event.clipboardData && pluginRuntime && hasCmdMw('insertData')) {
      // native-override: plugin insertData middleware owns clipboard paste handling over native DOM insertion
      event.preventDefault();
      const pasteEditor = createPasteTaggedEditor();
      pluginRuntime.runWithCommandMiddleware(
        'insertData',
        event.clipboardData,
        () => runDefaultPaste(event, html, text, true),
        pasteEditor
      );
      return;
    }
    runDefaultPaste(event, html, text, false);
  };

  const onPaste = (rawEvent: Event) => {
    if (rawEvent.defaultPrevented) return;
    if (isForeignEditTarget(rawEvent.target)) return;
    handledClipboardEvents.add(rawEvent);
    handlePaste(rawEvent, true);
  };

  const onDocumentPaste = (rawEvent: Event) => {
    if (!canHandleDocumentNonTextClipboard(rawEvent)) return;
    handlePaste(rawEvent, false);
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

  const onDragStart = (rawEvent: Event) => {
    const rawTarget = rawEvent.composedPath?.()[0] ?? rawEvent.target;
    if (
      !(rawTarget instanceof Node) ||
      !inEditable(rawTarget) ||
      isInsideNestedEditorRoot(editable, rawTarget)
    ) {
      return;
    }
    if (readOnly || rawEvent.defaultPrevented) return;
    pendingDraggableInlineVoidClick = null;
    pointerDownInEditable = false;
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

  const onDragOverText = (rawEvent: Event) => {
    if (readOnly) return;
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
          isCancelled: () => destroyed || readOnly,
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
        readOnly ||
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
      if (readOnly) {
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
      if (readOnly || isForeignClipboardTarget(rawEvent.target) || !dropPt) {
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
        readOnly ||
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
    if (readOnly || isForeignClipboardTarget(rawEvent.target)) return;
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
    if (pointerUpSelectionSyncTimer !== null) {
      clearTimeout(pointerUpSelectionSyncTimer);
      pointerUpSelectionSyncTimer = null;
    }
    pointerUpSelectionSync = false;
    allowVirtualizedPointerUp = false;
    hasDragClientPos = false;
    pointerDownSelectedObject = false;
    objectSelectPointerEvent = null;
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

  const TRAILING_CLICK_DRAG_DISTANCE = 4;
  let pointerDownInEditable = false;
  let pointerDownSelectedObject = false;
  let objectSelectPointerEvent: Event | null = null;
  let sawMarqueeDuringPointer = false;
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
      readOnly ||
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
    if (
      editable.hasAttribute('data-editor-marquee-active') ||
      (event.defaultPrevented && event.target === editable)
    ) {
      sawMarqueeDuringPointer = true;
      pendingBottomPaddingClick = { eligible: false };
      return;
    }
    lastInteractedEditable = editable;
    if (event.type === 'pointerdown') {
      selectionClaims.onPointerDown();
    } else if (event.type === 'mousedown') {
      selectionClaims.onMouseDown();
    }
    lastExportedCollapsedModelPt = null;
    clearPendingKeyboardCaretScroll();
    clearProgrammaticExportGuard();
    if (pointerUpSelectionSyncTimer !== null) {
      clearTimeout(pointerUpSelectionSyncTimer);
      pointerUpSelectionSyncTimer = null;
    }
    pointerUpSelectionSync = false;
    allowVirtualizedPointerUp = false;
    hasDragClientPos = false;
    pointerDownSelectedObject = false;
    objectSelectPointerEvent = null;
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
      if (mouseEv.button === 0 && mouseEv.detail >= 3) {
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
              tripleClickedBlockPath = [...targetBlockPath];
            }
            pointerDownInEditable = true;
            pendingKeyNavClamp = null;
            focusNonTextGuardUntil = 0;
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
                  pointerDownInEditable = true;
                  pendingKeyNavClamp = null;
                  focusNonTextGuardUntil = 0;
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
        tripleClickedBlockPath = null;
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
                pointerDownInEditable = true;
                pointerDownSelectedObject = true;
                objectSelectPointerEvent = event;
                pendingKeyNavClamp = null;
                focusNonTextGuardUntil = performance.now() + 300;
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
                  suppressSelectionSync = true;
                  try {
                    clearDOMSelection(domSel);
                    setCachedDomSel(null, 0, null, 0);
                  } finally {
                    suppressSelectionSync = false;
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
            pointerDownInEditable = true;
            pendingKeyNavClamp = null;
            focusNonTextGuardUntil = 0;
            editor.tx(
              (tx) => {
                commitCollapsedSelection(tx, targetPt);
              },
              { origin: 'dom:selection', save: false }
            );
            if (!readOnly) {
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
                pointerDownInEditable = true;
                pendingKeyNavClamp = null;
                focusNonTextGuardUntil = 0;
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
          !readOnly &&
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
                      pointerDownInEditable = true;
                      pendingKeyNavClamp = null;
                      focusNonTextGuardUntil = 0;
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
                    pointerDownInEditable = true;
                    pendingKeyNavClamp = null;
                    focusNonTextGuardUntil = 0;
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
    pointerDownShiftKey = isShiftPointerDown;
    if (!isShiftPointerDown) {
      (
        editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
    }
    const isTouchPointerDown =
      event.type === 'pointerdown' &&
      (event as PointerEvent).pointerType === 'touch';
    if (isTouchPointerDown) {
      touchPointerDownInEditable = true;
      if (touchPointerResetTimer !== null) {
        clearTimeout(touchPointerResetTimer);
        touchPointerResetTimer = null;
      }
    } else {
      pointerDownInEditable = true;
    }
    pendingKeyNavClamp = null;
    focusNonTextGuardUntil = 0;
    if (
      (event.type === 'pointerdown' || event.type === 'mousedown') &&
      (event as MouseEvent).button === 0 &&
      !(event as MouseEvent).shiftKey
    ) {
      const mouseEv = event as MouseEvent;
      if (mouseEv.detail < 3) {
        tripleClickedBlockPath = null;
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
      pointerDownTableAnchor =
        downPt && findEnclosingTableCellPath(downPt.path) ? downPt : null;
      pointerDownDragAnchor =
        downPt && !findEnclosingVoidPath(downPt.path) ? downPt : null;
      if (event.type === 'mousedown' && downPt) {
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
      pointerDownTableAnchor = null;
      tripleClickedBlockPath = null;
      const existingSel = getActiveSelection();
      pointerDownDragAnchor =
        existingSel && !findEnclosingVoidPath(existingSel.anchor.path)
          ? existingSel.anchor
          : null;
    }
    const blockEl =
      event.target instanceof Node
        ? findEnclosingBlockEl(editable, event.target, getSelectionHintIdx())
        : null;
    pointerAnchorMemberIdx =
      blockEl && typeof blockEl.__edBlockIdx === 'number'
        ? blockEl.__edBlockIdx
        : null;
  };
  const extendDragOntoBlockVoid = (rawEvent: Event): boolean => {
    if (!pointerDownInEditable || !pointerDownDragAnchor || isSetRoot()) {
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
      if (idx === pointerDownDragAnchor?.path[0]) return null;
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
    applyClampedSelection(pointerDownDragAnchor, focusPt);
    return true;
  };
  const onPointerDownDoc = (rawEvent: Event) => {
    pointerDownInDoc = true;
    pendingKeyNavClamp = null;
    if (rawEvent !== objectSelectPointerEvent) {
      focusNonTextGuardUntil = 0;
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
    if (destroyed || !pointerDownInEditable || !pointerDownDragAnchor) return;
    const now = typeof timestamp === 'number' ? timestamp : performance.now();
    const container = findActiveDragScrollContainer();
    const winObj = doc.defaultView;
    let delta = 0;
    let clampedY = lastDragClientY;
    if (container) {
      const box = getVisibleDragScrollBounds(container);
      if (!box) return;
      const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
      if (edgeSize <= 0) return;
      const topDistance = lastDragClientY - box.top;
      const bottomDistance = box.bottom - lastDragClientY;
      if (topDistance < edgeSize && container.scrollTop > 0) {
        const intensity = 1 - Math.max(0, topDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(-1, intensity, now);
        clampedY = Math.max(box.top + 4, lastDragClientY);
      } else if (
        bottomDistance < edgeSize &&
        container.scrollTop + container.clientHeight <
          container.scrollHeight - 1
      ) {
        const intensity = 1 - Math.max(0, bottomDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(1, intensity, now);
        clampedY = Math.min(box.bottom - 4, lastDragClientY);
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
          lastDragClientX,
          clampedY
        );
        if (nextFocus) {
          applyClampedSelection(pointerDownDragAnchor, nextFocus);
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
      const topDistance = lastDragClientY;
      const bottomDistance = winObj.innerHeight - lastDragClientY;
      if (topDistance < edgeSize && winObj.scrollY > 0) {
        const intensity = 1 - Math.max(0, topDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(-1, intensity, now);
        clampedY = Math.max(4, lastDragClientY);
      } else if (
        bottomDistance < edgeSize &&
        winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1
      ) {
        const intensity = 1 - Math.max(0, bottomDistance) / edgeSize;
        delta = computeDragAutoScrollDelta(1, intensity, now);
        clampedY = Math.min(winObj.innerHeight - 4, lastDragClientY);
      }
      if (delta === 0) {
        stopDragAutoScroll();
        return;
      }
      const beforeY = winObj.scrollY;
      winObj.scrollBy(0, delta);
      if (winObj.scrollY !== beforeY) {
        const nextFocus = resolveCaretPointFromCoords(
          lastDragClientX,
          clampedY
        );
        if (nextFocus) {
          applyClampedSelection(pointerDownDragAnchor, nextFocus);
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
      sawMarqueeDuringPointer = true;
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
    if (!pointerDownInEditable || !pointerDownDragAnchor) return;
    const mouseEv = rawEvent as MouseEvent;
    if ((mouseEv.buttons & 1) === 0) {
      stopDragAutoScroll();
      return;
    }
    lastDragClientX = mouseEv.clientX;
    lastDragClientY = mouseEv.clientY;
    hasDragClientPos = true;
    extendDragOntoBlockVoid(rawEvent);
    const container = findActiveDragScrollContainer();
    let inEdgeBand = false;
    if (container) {
      const box = getVisibleDragScrollBounds(container);
      if (box) {
        const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
        inEdgeBand =
          (lastDragClientY - box.top < edgeSize && container.scrollTop > 0) ||
          (box.bottom - lastDragClientY < edgeSize &&
            container.scrollTop + container.clientHeight <
              container.scrollHeight - 1);
      }
    } else if (doc.defaultView && doc.defaultView.innerHeight > 0) {
      const winObj = doc.defaultView;
      const scrollingEl = doc.scrollingElement as HTMLElement | null;
      if (scrollingEl && scrollingEl.scrollHeight > winObj.innerHeight + 1) {
        const edgeSize = Math.min(48, winObj.innerHeight / 2);
        inEdgeBand =
          (lastDragClientY < edgeSize && winObj.scrollY > 0) ||
          (winObj.innerHeight - lastDragClientY < edgeSize &&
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
      sawMarqueeDuringPointer ||
      editable.hasAttribute('data-editor-marquee-active');
    sawMarqueeDuringPointer = false;
    const pendingInlineVoid = pendingDraggableInlineVoidClick;
    if (pendingInlineVoid) {
      pendingDraggableInlineVoidClick = null;
      pointerDownInEditable = false;
      pointerDownSelectedObject = false;
      hasDragClientPos = false;
      objectSelectPointerEvent = null;
      pointerDownShiftKey = false;
      pointerDownInDoc = false;
      pointerAnchorMemberIdx = null;
      pointerDownTableAnchor = null;
      pointerDownDragAnchor = null;
      touchPointerDownInEditable = false;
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
          pendingKeyNavClamp = null;
          focusNonTextGuardUntil = 0;
          editor.tx(
            (tx) => {
              commitCollapsedSelection(tx, targetPt);
            },
            { origin: 'dom:selection', save: false }
          );
          if (!readOnly) {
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
        !readOnly &&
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
            pointerDownInEditable = false;
            pointerDownSelectedObject = false;
            objectSelectPointerEvent = null;
            pointerDownShiftKey = false;
            pointerDownInDoc = false;
            pointerAnchorMemberIdx = null;
            pointerDownTableAnchor = null;
            pointerDownDragAnchor = null;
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
            pointerDownInEditable = false;
            pointerDownSelectedObject = false;
            objectSelectPointerEvent = null;
            pointerDownShiftKey = false;
            pointerDownInDoc = false;
            pointerAnchorMemberIdx = null;
            pointerDownTableAnchor = null;
            pointerDownDragAnchor = null;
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
            pointerDownInEditable = false;
            pointerDownSelectedObject = false;
            objectSelectPointerEvent = null;
            pointerDownShiftKey = false;
            pointerDownInDoc = false;
            pointerAnchorMemberIdx = null;
            pointerDownTableAnchor = null;
            pointerDownDragAnchor = null;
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
    const wasPointerDownInEditable = pointerDownInEditable;
    const wasPointerDownSelectedObject = pointerDownSelectedObject;
    const wasShiftPointerDown = pointerDownShiftKey;
    const isTouchUp =
      touchPointerDownInEditable ||
      (rawEvent as PointerEvent).pointerType === 'touch';
    if (!wasMarqueeDrag && pointerDownInEditable && pointerDownDragAnchor) {
      extendDragOntoBlockVoid(rawEvent);
    }
    pointerDownInEditable = false;
    pointerDownSelectedObject = false;
    objectSelectPointerEvent = null;
    pointerDownShiftKey = false;
    pointerDownInDoc = false;
    pointerAnchorMemberIdx = null;
    pointerDownTableAnchor = null;
    pointerDownDragAnchor = null;
    if (isTouchUp) {
      if (touchPointerResetTimer !== null) {
        clearTimeout(touchPointerResetTimer);
      }
      touchPointerResetTimer = setTimeout(() => {
        touchPointerResetTimer = null;
        touchPointerDownInEditable = false;
      }, 50);
    } else {
      touchPointerDownInEditable = false;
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
        hasDragClientPos &&
        typeof upEv.clientX === 'number' &&
        typeof upEv.clientY === 'number' &&
        (upEv.clientX !== 0 || upEv.clientY !== 0)
      ) {
        lastDragClientX = upEv.clientX;
        lastDragClientY = upEv.clientY;
      }
      allowVirtualizedPointerUp = !wasShiftPointerDown;
      if (pointerUpSelectionSyncTimer !== null) {
        clearTimeout(pointerUpSelectionSyncTimer);
        pointerUpSelectionSyncTimer = null;
      }
      pointerUpSelectionSync = true;
      try {
        onSelectionChange();
      } finally {
        pointerUpSelectionSyncTimer = setTimeout(() => {
          pointerUpSelectionSyncTimer = null;
          pointerUpSelectionSync = false;
          allowVirtualizedPointerUp = false;
          hasDragClientPos = false;
        }, 50);
      }
    } else if (
      rawEvent.type === 'mouseup' &&
      pointerUpSelectionSyncTimer !== null &&
      !wasMarqueeDrag &&
      !compLease.active
    ) {
      onSelectionChange();
    } else {
      allowVirtualizedPointerUp = false;
      hasDragClientPos = false;
    }
  };
  const onKeyUpEditable = (rawEvent: Event) => {
    pendingKeyNavClamp = null;
    const curRawSel = editor.read.selection();
    const curRawSelKind = curRawSel?.kind;
    if (
      !compLease.active &&
      (curRawSelKind === 'grid' || curRawSelKind === 'node')
    ) {
      const rawSelRoot = (curRawSel as { readonly root?: string }).root;
      const normRawSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      if (normRawSelRoot === root) {
        const domSel = getDomSel();
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.isCollapsed &&
          domSel.anchorNode &&
          inEditable(domSel.anchorNode) &&
          !isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
          !isForeign(domSel.anchorNode)
        ) {
          suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            setCachedDomSel(null, 0, null, 0);
          } finally {
            suppressSelectionSync = false;
          }
        }
      }
    }
    if (
      !compLease.active &&
      curRawSelKind !== 'grid' &&
      curRawSelKind !== 'node' &&
      !hasActiveProjectedViewSelection() &&
      !hasExternalTextHeldSelection() &&
      !hasUnmountedVirtualizedSelection()
    ) {
      const domSel = getDomSel();
      if (
        !shouldGuardProjectedSelection(domSel) &&
        domSel?.anchorNode &&
        domSel.focusNode &&
        inEditable(domSel.anchorNode) &&
        !isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
        !isForeign(domSel.anchorNode) &&
        (domSel.anchorNode !== selAnchorNode ||
          domSel.anchorOffset !== selAnchorOffset ||
          domSel.focusNode !== selFocusNode ||
          domSel.focusOffset !== selFocusOffset)
      ) {
        onSelectionChange();
      }
    }
    if (!isAndroid || !pendingAndroidCtrlDelete) return;
    const event = rawEvent as KeyboardEvent;
    const lowerKey = event.key.toLowerCase();
    if (lowerKey === 'z' || event.code === 'KeyZ') {
      clearAndroidCtrlState();
      if (!readOnly) {
        const hist = editor.getPort(HistoryReplayPort);
        if (hist) {
          if (event.shiftKey) hist.redo();
          else hist.undo();
          syncSelectionToDOM();
        }
      }
      return;
    }
    if (lowerKey === 'y' || event.code === 'KeyY') {
      clearAndroidCtrlState();
      if (!readOnly) {
        const hist = editor.getPort(HistoryReplayPort);
        if (hist) {
          hist.redo();
          syncSelectionToDOM();
        }
      }
      return;
    }
    if (event.key === 'Backspace' || event.code === 'Backspace') {
      const deferred = pendingAndroidCtrlDelete;
      clearAndroidCtrlState();
      if (!readOnly) {
        const curSel = getActiveSelection();
        const curIsRange = curSel !== null && !isCollapsedSelection(curSel);
        if (deferred.inputType === 'deleteContentBackward') {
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
      }
    }
  };
  const onFocusEditable = () => {
    lastInteractedEditable = editable;
    if (pointerDownInEditable || destroyed) return;
    if (touchPointerDownInEditable) {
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
        focusNonTextGuardUntil = performance.now() + 500;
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
    [doc, 'pointermove', onPointerMoveDoc],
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
      if (touchPointerResetTimer !== null) {
        clearTimeout(touchPointerResetTimer);
        touchPointerResetTimer = null;
      }
      if (pointerUpSelectionSyncTimer !== null) {
        clearTimeout(pointerUpSelectionSyncTimer);
        pointerUpSelectionSyncTimer = null;
      }
      pointerUpSelectionSync = false;
      hasDragClientPos = false;
      clearPendingNativePaste();
      touchPointerDownInEditable = false;
      pointerDownShiftKey = false;
      sawMarqueeDuringPointer = false;
      pendingBottomPaddingClick = null;
      pendingDraggableInlineVoidClick = null;
      allowVirtualizedPointerUp = false;
      pendingNonCancelableInsert = null;
      settledCompEndData = null;
      settledCompEndSeq += 1;
      tripleClickedBlockPath = null;
      cancelPreeditCaretInput?.();
      cancelPreeditCaretInput = null;
      clearPendingSelectionImport();
      clearProgrammaticExportGuard();
      unsubCompositionTrack();
      if (
        domClipboard &&
        domClipboard.writeSelection === wrappedWriteSelection
      ) {
        domClipboard.writeSelection = origWriteSelection;
      }
      if (domClipboard && domClipboard.insertData === wrappedInsertData) {
        domClipboard.insertData = origInsertData;
      }
      if (domClipboard && domClipboard.readSlice === wrappedReadSlice) {
        domClipboard.readSlice = origReadSlice;
      }
      if (
        extraDomClipboard &&
        extraDomClipboard.writeSelection === wrappedWriteSelection
      ) {
        extraDomClipboard.writeSelection = origExtraWriteSelection;
      }
      if (
        extraDomClipboard &&
        extraDomClipboard.insertData === wrappedInsertData
      ) {
        extraDomClipboard.insertData = origExtraInsertData;
      }
      if (
        extraDomClipboard &&
        extraDomClipboard.readSlice === wrappedReadSlice
      ) {
        extraDomClipboard.readSlice = origExtraReadSlice;
      }
      if (lastInteractedEditable === editable) lastInteractedEditable = null;
      clearPendingKeyboardCaretScroll();
      cancelTimers();
      clearDropCursor();
      activeVoidBlockDrag = null;
      focusNonTextGuardUntil = 0;
      visualViewport?.removeEventListener('resize', onVisualViewportResize);
      dragRuntimeHandle?.destroy();
      dragRuntimeHandle = null;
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
      focusNonTextGuardUntil = 0;
    },
    ensureCodeBlockSelectionVisible: () => {
      const activeSel = getActiveSelection();
      if (activeSel && isInsideCodeBlock(activeSel.focus.path)) {
        ensureSelectionVisible(editable, options.scrollContainer);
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
    isComposing: () => compLease.active,
    isPointerPressed: () =>
      pointerDownInEditable ||
      touchPointerDownInEditable ||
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
      stopDragAutoScroll();
      tripleClickedBlockPath = null;
      pendingNativeInsert = null;
      pendingNonCancelableInsert = null;
      settledCompEndData = null;
      settledCompEndSeq += 1;
      pointerDownShiftKey = false;
      sawMarqueeDuringPointer = false;
      pendingBottomPaddingClick = null;
      pendingDraggableInlineVoidClick = null;
      allowVirtualizedPointerUp = false;
      pendingKeyNavClamp = null;
      pointerDownTableAnchor = null;
      pointerDownDragAnchor = null;
      activeTextDrag = null;
      activeVoidBlockDrag = null;
      clearDropCursor();
      focusNonTextGuardUntil = 0;
      clearPendingKeyboardCaretScroll();
      resetComposition();
      cancelTimers();
      dragRuntimeHandle?.resetDrag();
      selAnchorNode = null;
      selFocusNode = null;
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
  const htmlBody = serializeClipboardSliceHtml(editor, nodes);
  const encoded = encodeEditorFragment({ slice: payload, version: 1 });
  try {
    dataTransfer.setData(
      options?.mimeType ?? 'application/x-editor-fragment',
      encoded
    );
  } catch {
    // Ignore non-serializable custom payloads.
  }
  dataTransfer.setData(
    'text/html',
    attachFragmentMetadataToHtml(htmlBody, encoded, 'x-editor-fragment', false)
  );
  dataTransfer.setData('text/plain', collectTransferPlainText(nodes));

  // Run registered plugin `dataTransferFormats` encode hooks (highest priority wins per MIME type).
  const collected: Array<{
    readonly entry: { readonly handle: { readonly spec: unknown } };
    readonly fmt: {
      readonly encode?: (ctx: Record<string, unknown>) => unknown;
      readonly mimeType?: string;
      readonly priority?: number;
    };
    readonly order: number;
  }> = [];
  let order = 0;
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const lists = [spec.dataTransferFormats, spec.formats];
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) {
        if (dep && typeof dep === 'object' && 'formats' in dep) {
          lists.push((dep as { readonly formats?: unknown }).formats);
        }
      }
    }
    for (const raw of lists) {
      if (!Array.isArray(raw)) continue;
      for (const item of raw) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as { encode?: unknown }).encode === 'function'
        ) {
          const currentOrder = order;
          order += 1;
          collected.push({
            entry,
            fmt: item as (typeof collected)[number]['fmt'],
            order: currentOrder,
          });
        }
      }
    }
  }
  collected.sort((a, b) => {
    const pa = typeof a.fmt.priority === 'number' ? a.fmt.priority : 0;
    const pb = typeof b.fmt.priority === 'number' ? b.fmt.priority : 0;
    if (pb !== pa) return pb - pa;
    return a.order - b.order;
  });
  const writtenMimes = new Set<string>();
  for (const { entry, fmt } of collected) {
    if (!fmt.mimeType || writtenMimes.has(fmt.mimeType)) continue;
    try {
      let pluginState: unknown;
      try {
        pluginState = editor.plugin(entry.handle as any)?.store?.get?.();
      } catch {
        pluginState = (entry.handle.spec as { readonly initialState?: unknown })
          .initialState;
      }
      const res = fmt.encode?.({ editor, pluginState, slice: payload });
      if (typeof res === 'string' && res.length > 0) {
        dataTransfer.setData(fmt.mimeType, res);
        writtenMimes.add(fmt.mimeType);
      }
    } catch (error) {
      console.error(error);
    }
  }
}
