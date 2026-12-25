import {
  type ChunkDiffSpan,
  type ChunkedList,
  type Commit,
  type CompiledPlugins,
  type CompiledSchema,
  chunkedGet,
  chunkedToArray,
  type Descendant,
  diffArraySpans,
  diffChunkedListSpans,
  type Editor,
  type ElementNode,
  injectFacet,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type TextNode,
  childrenGet,
  chunksGet,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import { isProtectedEditorAttr } from '../core/render-spec';
import { getTextBlockDirection } from '../core/text-direction';
import {
  type ChildPatch,
  createBlockElement,
  extraAttrs,
  hydrateNewBlockElement,
  resolveTile,
  TileFlag,
} from './create-dom';
import {
  canRenderPlainText,
  createLeafDomNode,
  isPlainTextLeaf,
} from './create-leaf';
import {
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  ATTR_WRAPPERS,
  clampOffset,
  collectTextNodesInSubtree,
  getAttr,
  getSingleTextChild,
  hasAttr,
  isDecorationChrome,
  isEditorElementHost,
  isElDom,
  isIdleEl,
  isOutsideContent,
  isReparentedCellContent,
  isTextDOM,
  isTextHost,
  isWidgetHost,
  isZeroWidth,
  syncAttr,
} from './dom-tree';
import {
  createMinimalHoleTracker,
  extractWidgetParts,
} from './hole-tracker.internal';
import * as points from './input/points';
import { getActiveElement } from './platform';
import {
  type DOMSpec,
  type DOMSyncTrack,
  type EditorDomElement,
  type MountedBlockSlotView,
  type MountOptions,
  SLOT_DIRTY_ALL,
  SLOT_DIRTY_MARKS,
  type SlotPinReason,
  type WidgetHoleHooks,
  type WidgetHoleTracker,
} from './types';

const KIT_INJECT_PATH = 1;
const KIT_INJECT_SIBLINGS = 2;
const KIT_INJECT_FLAGS =
  /*#__PURE__*/
  new WeakMap<CompiledPlugins, number>();

/** Returns cached bitmask flags indicating whether plugin injects depend on node path or sibling order. */
export function kitInjectFlags(plugins: CompiledPlugins | undefined): number {
  const injects = plugins?.getFacet(injectFacet);
  if (!plugins || !injects?.length) return 0;
  return getOrInit(KIT_INJECT_FLAGS, plugins, () => {
    let flags = 0;
    for (const { inject } of injects) {
      const { dependsOnPath, nodeProps } = inject as {
        dependsOnPath?: boolean;
        nodeProps?: { dependsOnPath?: boolean; dependsOnSiblings?: boolean };
      };
      if (dependsOnPath || nodeProps?.dependsOnPath) flags |= KIT_INJECT_PATH;
      if (nodeProps?.dependsOnSiblings) flags |= KIT_INJECT_SIBLINGS;
    }
    return flags;
  });
}

const TABLE_SECTIONS =
  /*#__PURE__*/
  new Set(['TBODY', 'TFOOT', 'THEAD']);

/** Safely detaches a DOM node, blurring active descendants outside external text hosts. */
export function safeRemoveNode(node: ChildNode | null | undefined): void {
  if (!node?.parentNode) return;
  const doc = node.ownerDocument;
  const active = doc?.activeElement;
  if (
    doc &&
    !isIdleEl(active, doc) &&
    active instanceof HTMLElement &&
    node.contains(active) &&
    !active.closest('[data-editor-external-text]')
  ) {
    try {
      active.blur();
    } catch {
      // ignore focus blur errors during detach
    }
  }
  if (!node.parentNode) return;
  try {
    node.remove();
  } catch (error) {
    if ((error as { name?: unknown } | null)?.name !== 'NotFoundError') {
      throw error;
    }
  }
}

const isRootChrome = (el: Element) =>
  getAttr(el, 'data-editor-root-chrome-ignore') === 'true';

/** Returns whether an element is editor-managed chrome ignored during DOM reconciliation. */
export const isEditorChrome = (el: Element) =>
  isRootChrome(el) || hasAttr(el, 'data-node-selection-highlight');

/** Wraps a text node ending in a soft break in a tracked string span so trailing newlines render visibly. */
export function wrapTrailingSoftBreak(tn: Text, text: string) {
  const p = tn.parentElement;
  if (!p) return;
  if (getAttr(p, 'data-editor-string') === 'true') {
    syncAttr(p, 'data-editor-length', String(text.length));
    return;
  }
  const d = tn.ownerDocument;
  const ts = d.createElement('span');
  const ss = d.createElement('span');
  ts.setAttribute(ATTR_NODE, 'text');
  ss.setAttribute('data-editor-string', 'true');
  ss.setAttribute('data-editor-length', String(text.length));
  tn.before(ts);
  ts.appendChild(ss).appendChild(tn);
}

const getChildAt = (
  chunks: ChunkedList<Descendant> | null,
  arr: readonly Descendant[] | null | undefined,
  i: number
): Descendant | undefined => (chunks ? chunkedGet(chunks, i) : arr?.[i]);

/** Registry tracking block indices pinned from virtualization eviction by reason. */
export interface SlotPinRegistry {
  readonly clearPins: (reason: SlotPinReason) => void;
  readonly firstPin: (reason: SlotPinReason) => number;
  readonly isPinned: (index: number, reason: SlotPinReason) => boolean;
  readonly masks: Map<number, number>;
  readonly pinBlock: (index: number, reason: SlotPinReason) => void;
  readonly shiftPins: (
    index: number,
    deleteCount: number,
    insertCount: number
  ) => void;
  readonly unpinBlock: (index: number, reason: SlotPinReason) => void;
}

/** Creates a bitmask-backed registry for pinning mounted block slots. */
export function createSlotPinRegistry(): SlotPinRegistry {
  const masks = new Map<number, number>();
  const bit = (r: SlotPinReason) =>
    r === 'composition' ? 1 : r === 'selection' ? 2 : 4;
  const get = (i: number) => masks.get(i) ?? 0;
  const set = (i: number, m: number) => (m ? masks.set(i, m) : masks.delete(i));
  return {
    clearPins: (r) => {
      const keep = ~bit(r);
      for (const [i, m] of masks) set(i, m & keep);
    },
    firstPin: (r) => {
      const b = bit(r);
      for (const [i, m] of masks) if (m & b) return i;
      return -1;
    },
    isPinned: (i, r) => Boolean(get(i) & bit(r)),
    masks,
    pinBlock: (i, r) => set(i, get(i) | bit(r)),
    shiftPins: (index, deleteCount, insertCount) => {
      const d = insertCount - deleteCount;
      const end = index + deleteCount;
      const prev = [...masks];
      masks.clear();
      for (const [i, m] of prev) {
        if (i < index || i >= end) masks.set(i < index ? i : i + d, m);
      }
    },
    unpinBlock: (i, r) => set(i, get(i) & ~bit(r)),
  };
}

/** Resolves each composition-pinned block's surviving index in the next snapshot by NodeKey. */
export function resolvePinnedKeys(
  pins: SlotPinRegistry,
  spans: readonly ChunkDiffSpan[],
  getOldKey: (oldIndex: number) => NodeKey | undefined,
  getNextNode: (nextIndex: number) => Descendant | undefined,
  resolveKey: (node: Descendant) => NodeKey
): Map<NodeKey, { readonly nextIdx: number; readonly oldIdx: number }> | null {
  let out: Map<
    NodeKey,
    { readonly nextIdx: number; readonly oldIdx: number }
  > | null = null;
  for (const [oldIdx, mask] of pins.masks) {
    const key = mask & 1 ? getOldKey(oldIdx) : undefined;
    if (key === undefined) continue;
    out ??= new Map();
    const map = out;
    let cand = oldIdx;
    for (const s of spans) {
      if (oldIdx < s.prevStart) break;
      if (oldIdx < s.prevEnd) {
        cand = -1;
        break;
      }
      cand += s.nextEnd - s.nextStart - (s.prevEnd - s.prevStart);
    }
    const match = (j: number) => {
      const n = getNextNode(j);
      return Boolean(
        n && resolveKey(n) === key && map.set(key, { nextIdx: j, oldIdx })
      );
    };
    if (cand < 0 || !match(cand)) {
      spans.some((s) => {
        for (let j = s.nextStart; j < s.nextEnd; j += 1) {
          if (match(j)) return true;
        }
        return false;
      });
    }
  }
  return out;
}

function sameBlockProps(a: ElementNode, b: ElementNode): boolean {
  if (a.type !== b.type) return false;
  let count = 0;
  for (const k in a) {
    if (k === 'children') continue;
    count += 1;
    if (!Object.hasOwn(b, k) || a[k] !== b[k]) return false;
  }
  for (const k in b) {
    if (k !== 'children') count -= 1;
  }
  return count === 0;
}

/** Computes the minimal single-span prefix, removal, and insertion diff between two strings. */
export function computeTextDiff(prev: string, next: string) {
  let prefix = 0;
  const minLen = Math.min(prev.length, next.length);
  while (
    prefix < minLen &&
    prev.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    prev.charCodeAt(prev.length - 1 - suffix) ===
      next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return {
    insert: next.slice(prefix, next.length - suffix),
    prefix,
    remLen: prev.length - prefix - suffix,
  };
}

function patchTextNodeMinimal(
  tn: globalThis.Text,
  nextText: string,
  track?: DOMSyncTrack
): void {
  const cur = tn.data;
  if (cur === nextText) return;
  const { insert, prefix, remLen } = computeTextDiff(cur, nextText);
  tn.replaceData(prefix, remLen, insert);
  if (tn.data !== nextText) tn.data = nextText;
  if (track && track.node === tn) track.written = true;
}

/** Finds the first descendant element matching `match`, pruning subtrees where `skip` returns true. */
export function findDescendantEl(
  parent: HTMLElement,
  skip: (el: HTMLElement) => boolean,
  match: (el: HTMLElement) => boolean
): HTMLElement | null {
  for (const sub of parent.children as Iterable<HTMLElement>) {
    if (skip(sub)) continue;
    if (match(sub)) return sub;
    const nested = findDescendantEl(sub, skip, match);
    if (nested) return nested;
  }
  return null;
}

/** Extracts the portal container and content DOM child elements from a widget host. */
function findWidgetParts(el: EditorDomElement): {
  readonly contentDOM: HTMLElement | null;
  readonly portalEl: HTMLElement;
} {
  const { contentDOM, portalEl } = extractWidgetParts(el);
  return {
    contentDOM: contentDOM ?? el.__edWidgetContent ?? null,
    portalEl,
  };
}

const isIgnoredWrapperSibling = (el: Element): boolean =>
  el.tagName === 'COLGROUP' ||
  isRootChrome(el) ||
  hasAttr(el, 'data-table-overlay') ||
  hasAttr(el, 'data-table-floating-toolbar') ||
  hasAttr(el, 'data-editor-ignore');

const findContent = (parent: HTMLElement, wrapped: boolean) =>
  findDescendantEl(
    parent,
    (child) =>
      isEditorElementHost(child) ||
      (wrapped ? isIgnoredWrapperSibling(child) : isOutsideContent(child)),
    (child) =>
      wrapped
        ? getAttr(child, 'data-dom-content') === 'true'
        : isReparentedCellContent(child)
  );

function nonWidgetContentContainer(el: HTMLElement): HTMLElement {
  if (hasAttr(el, ATTR_WRAPPERS)) return findContent(el, true) ?? el;
  if (el.tagName === 'TABLE') {
    for (const c of el.children as unknown as Iterable<HTMLElement>) {
      if (!isIgnoredWrapperSibling(c)) return c.tagName === 'TBODY' ? c : el;
    }
  }
  return /^(?:TD|TH)$/i.test(el.tagName || getAttr(el, ATTR_TYPE) || '') &&
    isElDom(el) &&
    !isReparentedCellContent(el)
    ? (findContent(el, false) ?? el)
    : el;
}

/** Returns the inner DOM element holding a rendered block or widget's direct children. */
export function getContentContainer(el: HTMLElement): HTMLElement {
  if (isWidgetHost(el)) {
    const { contentDOM } = findWidgetParts(el);
    if (contentDOM) return contentDOM;
  }
  return nonWidgetContentContainer(el);
}

const domKey = (el: Element) =>
  getAttr(el, ATTR_NODE_KEY) ??
  getAttr(el, 'data-node-key') ??
  getAttr(el, ATTR_WIDGET_KEY);

/** Returns true when a DOM element is an internal structural wrapper belonging to its host node. */
export function isSelfHostWrapper(
  el: HTMLElement,
  hostEl?: HTMLElement
): boolean {
  if (TABLE_SECTIONS.has(el.tagName)) return true;
  const hostKey = hostEl && domKey(hostEl);
  return Boolean(hostKey && domKey(el) === hostKey);
}

/** Collects direct model child elements from a container, skipping portals and chrome. */
export function collectDirectChildElements(
  container: HTMLElement,
  hostEl?: HTMLElement
): HTMLElement[] {
  const out: HTMLElement[] = [];
  scanDirectChildren(container, hostEl, out);
  return out;
}

function scanDirectChildren(
  container: HTMLElement,
  hostEl: HTMLElement | undefined,
  target: HTMLElement[] | number
): HTMLElement | null {
  let seen = 0;
  const scan = (parent: HTMLElement): HTMLElement | null => {
    for (const child of holeChildren(parent) as Iterable<HTMLElement>) {
      if (isOutsideContent(child)) continue;
      if (
        (!isWidgetHost(child) && isReparentedCellContent(child)) ||
        isSelfHostWrapper(child, hostEl) ||
        (!isEditorElementHost(child) &&
          !hasAttr(child, 'data-editor-hidden-slot'))
      ) {
        const nested = scan(child);
        if (nested) return nested;
      } else if (typeof target !== 'number') {
        target.push(child);
      } else {
        if (seen === target) return child;
        seen += 1;
      }
    }
    return null;
  };
  return scan(container);
}

/** Creates the DOM span representing an empty text leaf with a zero-width placeholder. */
export function createEmptyTextSpan(
  doc: Document,
  leaf: TextNode,
  resolveKey?: (node: Descendant) => NodeKey
) {
  return createLeafDomNode(
    doc,
    leaf,
    [],
    undefined,
    false,
    undefined,
    false,
    true,
    resolveKey
  );
}

const isNonLeafChromeNode = (
  node: Node,
  isFrameworkNode?: (node: Node) => boolean
): boolean => {
  if (node.nodeType !== 1) return false;
  const h = node as HTMLElement;
  return (
    isEditorElementHost(h) ||
    hasAttr(h, ATTR_WIDGET_PORTAL) ||
    hasAttr(h, 'data-editor-slot') ||
    isDecorationChrome(h) ||
    hasAttr(h, 'data-editor-placeholder') ||
    isEditorChrome(h) ||
    Boolean(isFrameworkNode?.(h))
  );
};

/** Ensures empty text siblings beside inline elements carry spacer nodes for caret placement. */
export function ensureMixedEmptyTextSpacers(
  el: HTMLElement,
  model: Descendant,
  key?: (node: Descendant) => NodeKey,
  isFrameworkNode?: (node: Node) => boolean
): void {
  if (
    !isElementNode(model) ||
    hasAttr(el, 'data-editor-void') ||
    hasAttr(el, ATTR_FOREIGN) ||
    !model.children.some(isElementNode)
  ) {
    return;
  }
  const container = getContentContainer(el);
  const elements = collectDirectChildElements(container, el);
  let at = 0;
  let child = container.firstChild;
  for (const node of model.children) {
    if (isElementNode(node)) {
      const element = elements[at];
      at += 1;
      if (!element) return;
      ensureMixedEmptyTextSpacers(element, node, key, isFrameworkNode);
      child = element.nextSibling;
    } else {
      const end = elements[at] ?? null;
      while (
        child &&
        child !== end &&
        isNonLeafChromeNode(child, isFrameworkNode)
      ) {
        child = child.nextSibling;
      }
      if (
        !node.text &&
        (child === end ||
          child?.nodeType !== 1 ||
          !(child as Element).querySelector('[data-editor-zero-width]'))
      ) {
        const span = createEmptyTextSpan(el.ownerDocument, node, key);
        if (child) child.before(span);
        else container.append(span);
      } else if (child && child !== end) {
        child = child.nextSibling;
      }
    }
  }
}

/** Collects DOM text nodes owned directly by an element's editable content subtree. */
export function collectOwnLeafTextNodes(
  container: HTMLElement
): globalThis.Text[] {
  const out: globalThis.Text[] = [];
  collectTextNodesInSubtree(getContentContainer(container), out);
  return out;
}

/** Follows a block-relative model path through wrappers and widget slots to the leaf's parent. */
export function descendDomPath(
  blockEl: HTMLElement,
  blockModel: Descendant | undefined,
  relPath: Path,
  stopOnMissing: boolean
): {
  readonly dom: HTMLElement;
  readonly model: Descendant | undefined;
} | null {
  let curDom = blockEl;
  let curModel = blockModel;
  for (let depth = 0; depth < relPath.length - 1; depth += 1) {
    const childIdx = relPath[depth];
    const parts = isWidgetHost(curDom) ? findWidgetParts(curDom) : null;
    const container = parts?.contentDOM ?? nonWidgetContentContainer(curDom);
    let elemOrdinal = childIdx;
    if (isElementNode(curModel)) {
      elemOrdinal = 0;
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) elemOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    }
    const portal =
      parts &&
      parts.portalEl !== curDom &&
      parts.contentDOM &&
      (!parts.contentDOM.isConnected ||
        parts.contentDOM.style.display === 'none')
        ? parts.portalEl
        : null;
    const first = portal ?? container;
    const fallback = portal ? container : parts?.portalEl;
    const nextDom =
      scanDirectChildren(first, curDom, elemOrdinal) ??
      (fallback && fallback !== first && (portal || fallback !== curDom)
        ? scanDirectChildren(fallback, curDom, elemOrdinal)
        : null);
    if (!nextDom) {
      if (stopOnMissing) return null;
      break;
    }
    curDom = nextDom;
  }
  return { dom: curDom, model: curModel };
}

/** Resolves the DOM text node corresponding to a leaf path inside a mounted block element. */
export function resolveLeafTextNode(
  blockEl: EditorDomElement,
  leafPathInBlock: Path,
  blockModel?: Descendant
): globalThis.Text | null {
  if (
    leafPathInBlock.length === 1 &&
    !leafPathInBlock[0] &&
    blockEl.childNodes.length === 1
  ) {
    if (blockEl.__edTextNode && blockEl.contains(blockEl.__edTextNode)) {
      return blockEl.__edTextNode;
    }
    const fc = blockEl.firstChild;
    const found =
      fc?.nodeType === 3
        ? (fc as globalThis.Text)
        : fc?.nodeType === 1
          ? getWrappedPlainTextNode(fc as HTMLElement)
          : null;
    if (found) return (blockEl.__edTextNode = found);
  }
  const descended = descendDomPath(blockEl, blockModel, leafPathInBlock, true);
  if (!descended) return null;
  const { dom, model } = descended;
  const ownTextNodes = collectOwnLeafTextNodes(getContentContainer(dom));
  const leafIdx = leafPathInBlock.at(-1) ?? 0;
  if (!isElementNode(model)) {
    return ownTextNodes[leafIdx] ?? ownTextNodes[0] ?? null;
  }
  const targetLeaf = model.children[leafIdx];
  if (!isTextNode(targetLeaf) || !targetLeaf.text) return null;
  let textOrdinal = 0;
  for (let i = 0; i < leafIdx && i < model.children.length; i += 1) {
    const sibling = model.children[i];
    if (isTextNode(sibling) && sibling.text) textOrdinal += 1;
  }
  for (const tn of ownTextNodes) {
    if (tn.parentElement && isZeroWidth(tn.parentElement)) continue;
    if (!textOrdinal) return tn;
    textOrdinal -= 1;
  }
  return null;
}

/** Converts a model document point into a browser DOM node and offset tuple. */
export function toDOMPoint(
  slotView: MountedBlockSlotView,
  point: Point,
  children?: readonly Descendant[] | null,
  getBlock?: (index: number) => Descendant | null,
  preferAfterBoundary = false
): readonly [Node, number] | null {
  if (!point.path.length) return null;
  const blockIdx = point.path[0];
  const blockEl = slotView.getBlockElement(blockIdx);
  if (!blockEl) return null;
  const blockModel = getBlock
    ? (getBlock(blockIdx) ?? undefined)
    : children?.[blockIdx];
  if (
    point.path.length === 2 &&
    point.path[1] === 0 &&
    blockEl.__edTextNode &&
    blockEl.childNodes.length === 1 &&
    blockEl.firstChild === blockEl.__edTextNode
  ) {
    const tn = blockEl.__edTextNode;
    const maxOff =
      blockModel &&
      isElementNode(blockModel) &&
      isTextNode(blockModel.children[0])
        ? blockModel.children[0].text.length
        : tn.data.length;
    return [tn, clampOffset(point.offset, maxOff)];
  }
  return points.toDOMPointRich(
    blockEl,
    blockModel,
    point.path.slice(1),
    point.offset,
    preferAfterBoundary
  );
}

const PRESERVED_TEXT_HOST_ATTRS =
  /*#__PURE__*/
  new Set([
    ATTR_NODE,
    ATTR_NODE_KEY,
    ...'data-editor-dom-sync data-editor-leaf data-editor-length data-editor-string data-editor-text-flow data-editor-text-flow-host'.split(
      ' '
    ),
  ]);

// Order matches toroidal applySlotPosition so patchAttrs keeps style text identical.
const VIRTUAL_STYLE_PROPS =
  /*#__PURE__*/
  'position --editor-page-gap left right top margin-top margin-bottom transform inset-inline'.split(
    ' '
  );

function getWrappedPlainTextNode(host: HTMLElement): globalThis.Text | null {
  let el = host;
  if (el.tagName !== 'SPAN' || el.childNodes.length !== 1) return null;
  if (isTextHost(el)) {
    for (const { name } of el.attributes) {
      if (!PRESERVED_TEXT_HOST_ATTRS.has(name)) return null;
    }
    if (el.firstChild?.nodeType === 3) return el.firstChild as globalThis.Text;
    if (el.firstElementChild?.tagName !== 'SPAN') return null;
    el = el.firstElementChild as HTMLElement;
  }
  if (getAttr(el, 'data-editor-string') !== 'true') return null;
  for (const { name } of el.attributes) {
    if (name !== 'data-editor-string' && name !== 'data-editor-length') {
      return null;
    }
  }
  return getSingleTextChild(el) ?? null;
}

function patchWrappedText(host: HTMLElement, next: Text, track?: DOMSyncTrack) {
  const text = getWrappedPlainTextNode(host);
  if (!text?.parentElement) return false;
  patchTextNodeMinimal(text, next.data, track);
  syncAttr(
    text.parentElement,
    'data-editor-length',
    next.parentElement
      ? getAttr(next.parentElement, 'data-editor-length')
      : null
  );
  return true;
}

function patchAttrs(el: HTMLElement, next: HTMLElement) {
  const virtual = hasAttr(el, 'data-virtual-slot');
  for (let i = 0; i < (virtual ? VIRTUAL_STYLE_PROPS.length : 2); i += 1) {
    const p = VIRTUAL_STYLE_PROPS[i];
    const v = el.style.getPropertyValue(p);
    if (v && (virtual || !next.style.getPropertyValue(p))) {
      next.style.setProperty(p, v);
    }
  }
  const elHost = isEditorElementHost(el);
  const elExtra = elHost ? extraAttrs.get(el) : undefined;
  const nextText = isTextHost(next);
  const keepCompactTextHost = isTextHost(el) && !next.attributes.length;
  for (const name of el.getAttributeNames()) {
    if (
      !hasAttr(next, name) &&
      !(virtual && (name === 'data-index' || name === 'data-virtual-slot')) &&
      !(nextText && name.startsWith('data-editor-text-flow')) &&
      !(
        keepCompactTextHost &&
        (name === ATTR_NODE || name === ATTR_NODE_KEY)
      ) &&
      !(
        elHost &&
        isProtectedEditorAttr(name) &&
        !elExtra?.has(name) &&
        !name.startsWith('data-editor-authored-')
      )
    ) {
      el.removeAttribute(name);
    }
  }
  const updated = extraAttrs.get(next);
  if (updated) extraAttrs.set(el, updated);
  else extraAttrs.delete(el);
  const key = !hasAttr(el, ATTR_NODE_KEY) && getAttr(next, ATTR_NODE_KEY);
  const sel = key ? `[${ATTR_NODE_KEY}="${key}"]` : '';
  const innerOwner =
    sel &&
    (el.querySelector(
      `[${ATTR_WIDGET_PORTAL}] ${sel}:not([data-editor-node="text"])`
    ) ||
      el.parentElement?.closest(sel));
  for (const { name, value } of next.attributes) {
    if (innerOwner && (name === ATTR_NODE_KEY || name === ATTR_NODE)) continue;
    syncAttr(el, name, value);
  }
}

const markTrack = (track: DOMSyncTrack | undefined, node?: Node) => {
  if (!track) return;
  track.structural = true;
  if (node && track.node && node.contains(track.node)) track.written = true;
};

function createChildPatcher(
  parent: HTMLElement,
  track?: DOMSyncTrack,
  markHosts?: Set<HTMLElement>,
  first: ChildNode | null = parent.firstChild,
  end: ChildNode | null = null,
  skip?: (node: ChildNode) => boolean,
  onDetach?: (child: ChildNode) => void,
  keep?: (child: ChildNode) => boolean
): ChildPatch {
  let child = first;
  let keyed: Map<NodeKey, EditorDomElement> | undefined;
  const advance = () => {
    if (!skip) return;
    while (child && child !== end && skip(child)) child = child.nextSibling;
  };
  const move = (n: Node, ref: ChildNode | null) => {
    if (n.parentNode === parent && parent.moveBefore) {
      parent.moveBefore(n, ref);
    } else if (ref) ref.before(n);
    else parent.append(n);
  };
  return {
    finish() {
      advance();
      while (child && child !== end) {
        const next = child.nextSibling;
        if (!keep?.(child)) {
          onDetach?.(child);
          markTrack(track, child);
          safeRemoveNode(child);
        }
        child = next;
        advance();
      }
    },
    place(part, stationary) {
      advance();
      if (
        child === part ||
        (child && child.parentNode !== parent && part.parentNode === parent)
      ) {
        child = part.nextSibling;
        return;
      }
      if (child && child !== end) {
        if (
          child.nodeType === 1 &&
          isTextDOM(part) &&
          patchWrappedText(child as HTMLElement, part, track)
        ) {
          child = child.nextSibling;
          return;
        }
        if (
          child.nodeName === part.nodeName &&
          (child.nodeType === 3 ||
            (!isEditorElementHost(child as Element) &&
              !isEditorElementHost(part as Element) &&
              !(child as EditorDomElement).__edDr &&
              !(part as EditorDomElement).__edDr))
        ) {
          const sibling = child.nextSibling;
          patchLeaf(child, part, track, markHosts);
          child = sibling;
          return;
        }
      }
      markTrack(track, part);
      const doc = parent.ownerDocument;
      const active = getActiveElement(doc);
      const focusedInside = Boolean(
        active && active !== parent && part.contains(active)
      );
      if (
        (focusedInside || stationary) &&
        part.parentNode === parent &&
        child?.parentNode === parent
      ) {
        let cur: ChildNode | null = child;
        while (cur && cur !== end && cur !== part) cur = cur.nextSibling;
        if (cur === part) {
          const ref = part.nextSibling;
          for (let n: ChildNode | null = child; n && n !== part;) {
            const next: ChildNode | null = n.nextSibling;
            if (!skip?.(n)) move(n, ref);
            n = next;
          }
          child = part.nextSibling;
          return;
        }
      }
      move(part, child);
      if (
        focusedInside &&
        active?.isConnected &&
        getActiveElement(doc) !== active
      ) {
        (active as HTMLElement).focus?.({ preventScroll: true });
      }
    },
    take(key) {
      advance();
      if (
        child !== end &&
        (child as EditorDomElement | null)?.__edKey === key
      ) {
        return child as EditorDomElement;
      }
      if (!keyed) {
        keyed = new Map();
        for (let n = child; n && n !== end; n = n.nextSibling) {
          const el = n as EditorDomElement;
          if (el.__edKey !== undefined) keyed.set(el.__edKey, el);
        }
      }
      return keyed.get(key);
    },
  };
}

const SYNC_REASON = 'data-editor-dom-sync-reason';

function patchLeaf(
  current: ChildNode,
  next: Node,
  track?: DOMSyncTrack,
  markHosts?: Set<HTMLElement>
): void {
  if (isTextDOM(current)) {
    patchTextNodeMinimal(current, next.nodeValue ?? '', track);
    return;
  }
  const host = current as HTMLElement;
  const fresh = next as HTMLElement;
  if (hasAttr(host, SYNC_REASON)) {
    const leaf = host.querySelector('[data-editor-leaf]');
    const updated = fresh.firstElementChild;
    if (
      leaf &&
      updated &&
      hasAttr(updated, 'data-editor-leaf') &&
      hasAttr(fresh, SYNC_REASON)
    ) {
      patchAttrs(host, fresh);
      patchLeaf(leaf, updated, track, markHosts);
    } else {
      host.replaceWith(fresh);
      if (track) track.structural = true;
    }
    return;
  }
  if (
    host.firstElementChild &&
    isTextHost(host) &&
    getAttr(fresh, 'data-editor-string') === 'true'
  ) {
    const flat = getSingleTextChild(fresh);
    if (flat && patchWrappedText(host, flat, track)) {
      fresh.removeAttribute('data-editor-string');
      fresh.removeAttribute('data-editor-length');
      patchAttrs(host, fresh);
      return;
    }
  }
  patchAttrs(host, fresh);
  if (markHosts && hasAttr(host, SYNC_REASON)) markHosts.add(host);
  const children = createChildPatcher(host, track, markHosts);
  for (const part of [...next.childNodes]) {
    const p = part as EditorDomElement;
    const hit =
      p.__edDr && p.__edKey !== undefined
        ? children.take(p.__edKey)
        : undefined;
    if (hit) {
      patchAttrs(hit, p);
      hit.__edDr = p.__edDr;
    }
    children.place(hit ?? part);
  }
  children.finish();
}

function subtreeContainsAnyType(
  node: Descendant,
  types: ReadonlySet<string>
): boolean {
  return (
    isElementNode(node) &&
    (types.has(node.type) ||
      node.children.some((c) => subtreeContainsAnyType(c, types)))
  );
}

/** Slice range entry mapping a child index window to a mounted host element. */
interface SlicedContentHostEntry {
  readonly from: number;
  readonly host: HTMLElement;
  readonly to: number;
}

/** Runtime state managing child elements partitioned across multiple sliced host containers. */
interface SlicedContentState {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedContentHostEntry>;
}

/** Content DOM element optionally augmented with sliced container state. */
export interface SlicedContentDOM extends HTMLElement {
  __edSliceState?: SlicedContentState;
}

/** Returns logical child elements of a content DOM container, accounting for sliced hosts. */
export function collectContentDOMChildren(
  contentDOM: HTMLElement
): HTMLElement[] {
  const state = (contentDOM as SlicedContentDOM).__edSliceState;
  const children = Array.from(contentDOM.children) as HTMLElement[];
  return state ? [...new Set([...state.ordered, ...children])] : children;
}

const holeChildren = (el: HTMLElement): Iterable<Element> =>
  (el as SlicedContentDOM).__edSliceState
    ? collectContentDOMChildren(el)
    : el.children;

/** Internal DOM reconciler interface for patching elements and syncing widget holes. */
export interface DomReconcilerCore extends WidgetHoleTracker {
  readonly buildBlock: (
    node: Descendant,
    path: Path,
    resolveKey: ((n: Descendant) => NodeKey) | undefined,
    top?: boolean,
    insideInline?: boolean,
    patch?: import('./create-dom').BlockPatch
  ) => EditorDomElement;
  readonly cursor: (
    parent: HTMLElement,
    track?: DOMSyncTrack,
    first?: ChildNode | null,
    end?: ChildNode | null,
    keep?: (child: ChildNode) => boolean
  ) => ChildPatch;
  readonly detach: (child: ChildNode, track?: DOMSyncTrack) => void;
  readonly hasActiveWidgets: () => boolean;
  readonly patchElementInPlace: (
    domEl: EditorDomElement,
    oldNode: Descendant | undefined,
    newNode: Descendant,
    path: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track?: DOMSyncTrack,
    forceSpecRefresh?: boolean,
    isTopLevel?: boolean,
    insideInline?: boolean
  ) => EditorDomElement;
}

/** Shared DOM patching and widget-hole reconciliation core used by both linear and toroidal slot views. */
export function createDomReconcilerCore(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getSchema: () => CompiledSchema | undefined = () => undefined,
  getPlugins: () => CompiledPlugins | undefined = () => undefined,
  isReadOnly: () => boolean = () => false,
  editor?: Editor
): DomReconcilerCore {
  const doc = editable.ownerDocument;
  const tracker = widgetHooks?.createHoleTracker
    ? widgetHooks.createHoleTracker({
        getSchema,
        hooks: widgetHooks,
        isReadOnly,
      })
    : createMinimalHoleTracker(widgetHooks, holeChildren);
  const hasActiveWidgets = () =>
    Boolean(widgetHooks) && widgetHooks?.widgetTypes?.()?.size !== 0;

  const removeHoles = (child: ChildNode) => {
    if (child.nodeType === 1) {
      tracker.removeHolesInSubtree(child as HTMLElement, true);
    }
  };
  const detach = (child: ChildNode, track?: DOMSyncTrack) => {
    removeHoles(child);
    markTrack(track, child);
    safeRemoveNode(child);
  };
  const isSkippableChrome = (child: ChildNode) =>
    !(child as EditorDomElement).__edNode &&
    isNonLeafChromeNode(child, widgetHooks?.isFrameworkNode);
  const markHosts = (
    domSpec as { readonly __edMarkHosts?: Set<HTMLElement> } | undefined
  )?.__edMarkHosts;
  const cursor: DomReconcilerCore['cursor'] = (
    parent,
    track,
    first,
    end,
    keep
  ) =>
    createChildPatcher(
      parent,
      track,
      markHosts,
      first === undefined ? parent.firstChild : first,
      end ?? null,
      isSkippableChrome,
      removeHoles,
      keep
    );

  const buildBlock: DomReconcilerCore['buildBlock'] = (
    node,
    path,
    resolveKey,
    top,
    insideInline,
    patch
  ) =>
    createBlockElement(
      doc,
      node,
      top ? path[0] : undefined,
      domSpec,
      widgetHooks,
      resolveKey,
      getSchema(),
      getPlugins(),
      path,
      isReadOnly(),
      insideInline ?? false,
      editor,
      patch
    );

  const patchElementInPlace: DomReconcilerCore['patchElementInPlace'] = (
    domEl,
    oldNode,
    node,
    path,
    resolveKey,
    track,
    force,
    top,
    insideInline
  ) => {
    const plugins = getPlugins();
    const refresh = Boolean(force || kitInjectFlags(plugins) & KIT_INJECT_PATH);
    if (top) domEl.__edBlockIdx = path[0];
    if (node === oldNode && !refresh) return domEl;
    const first = isElementNode(node) ? node.children[0] : null;
    if (
      !refresh &&
      domEl.__edTextNode &&
      isElementNode(node) &&
      isElementNode(oldNode) &&
      node.children.length === 1 &&
      isTextNode(first) &&
      first.text &&
      isPlainTextLeaf(first) &&
      domEl.childNodes.length === 1 &&
      domEl.firstChild === domEl.__edTextNode &&
      canRenderPlainText(domSpec, plugins) &&
      sameBlockProps(node, oldNode) &&
      domEl.__edKey === resolveKey(node)
    ) {
      const tn = domEl.__edTextNode;
      const raw = first.text;
      const extra = raw.endsWith('\n');
      patchTextNodeMinimal(tn, extra ? `${raw}\n` : raw, track);
      if (extra) wrapTrailingSoftBreak(tn, raw);
      syncAttr(domEl, 'dir', getTextBlockDirection(node) ?? null);
      domEl.__edNode = node;
      return domEl;
    }
    const result = buildBlock(node, path, resolveKey, top, insideInline, {
      current: domEl,
      open(el, shell, content, model) {
        const target = getContentContainer(el);
        const sole = model.children.length === 1 ? model.children[0] : null;
        if (
          refresh &&
          isTextNode(sole) &&
          !sole.text &&
          (target.querySelector(':scope > br') ||
            (!target.isConnected &&
              el.querySelector('[data-editor-node="element"] > br')))
        ) {
          if (!target.isConnected) tracker.removeHolesInSubtree(el);
          return undefined;
        }
        const widget = hasAttr(el, ATTR_WIDGET_KEY);
        const wrapped = hasAttr(el, ATTR_WRAPPERS);
        if (
          el.nodeName !== shell.nodeName ||
          el.__edKey !== resolveKey(model) ||
          getAttr(el, ATTR_WIDGET_KEY) !== getAttr(shell, ATTR_WIDGET_KEY) ||
          hasAttr(el, 'data-editor-void') !==
            hasAttr(shell, 'data-editor-void') ||
          wrapped !== hasAttr(shell, ATTR_WRAPPERS) ||
          el.tagName === 'FIGURE' ||
          (widget &&
            ((el.firstElementChild &&
              hasAttr(el.firstElementChild, 'data-widget-static')) ||
              (target === el && content !== shell && shell.contains(content))))
        ) {
          return undefined;
        }
        if (wrapped) {
          let from: HTMLElement | null = content;
          let to: HTMLElement | null = target;
          for (; from && from !== shell && to && to !== el;) {
            if (from.tagName !== to.tagName) return undefined;
            for (const { name, value } of from.attributes) {
              syncAttr(to, name, value);
            }
            from = from.parentElement;
            to = to.parentElement;
          }
          if (from !== shell || to !== el) return undefined;
        }
        patchAttrs(el, shell);
        if (widget && !shell.contains(content)) {
          return { finish() {}, place() {}, take: () => undefined };
        }
        return (
          widgetHooks?.openSliceCursor?.(target, (old) => detach(old, track)) ??
          cursor(target, track)
        );
      },
      refresh,
    });
    if (result !== domEl) {
      domEl.before(result);
      detach(domEl, track);
    }
    tracker.syncHolesInSubtree(result, node, resolveKey);
    return result;
  };

  return {
    ...tracker,
    buildBlock,
    cursor,
    detach,
    hasActiveWidgets,
    patchElementInPlace,
  };
}

/**
 * Patch the changed root range or the visible window using the same keyed cursor as nested content.
 */
export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getSchema?: () => CompiledSchema | undefined,
  getPlugins?: () => CompiledPlugins | undefined,
  isReadOnly?: () => boolean,
  editor?: Editor,
  options?: Pick<
    MountOptions,
    'estimatedBlockSize' | 'overscan' | 'viewportHeightPx' | 'virtualize'
  >
): MountedBlockSlotView {
  const {
    activeHoles,
    buildBlock,
    clearHoles,
    cursor,
    detach,
    emitHolesSynced,
    hasActiveWidgets,
    patchElementInPlace,
    syncHolesInSubtree,
  } = createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    getSchema,
    getPlugins,
    isReadOnly,
    editor
  );
  const pins = createSlotPinRegistry();
  const kids = editable.children;
  let mountedCount = 0;
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;
  const spacer = options?.virtualize
    ? editable.ownerDocument.createElement('div')
    : null;
  spacer?.setAttribute('data-virtual-spacer', 'true');
  const step = Math.max(1, options?.estimatedBlockSize ?? 32);
  const mounted = spacer ? new Map<number, EditorDomElement>() : null;
  let scroller: HTMLElement | null = null;

  const setSnapshot = (
    children: readonly Descendant[] | null | undefined,
    chunks: ChunkedList<Descendant> | null | undefined
  ) => {
    prevChunks = chunks ?? null;
    prevChildren = prevChunks ? [] : (children ?? prevChildren);
    mountedCount = prevChunks
      ? prevChunks.length
      : (children?.length ?? mountedCount);
    if (spacer) spacer.style.height = `${mountedCount * step}px`;
  };
  const at = (index: number) => getChildAt(prevChunks, prevChildren, index);
  const tracked = (el: Element) =>
    !isRootChrome(el) &&
    ((el as EditorDomElement).__edKey != null || isEditorElementHost(el));
  const getBlockElement = (i: number): EditorDomElement | null => {
    if (i < 0 || i >= mountedCount) return null;
    if (mounted) return mounted.get(i) ?? null;
    const el = (
      kids.length === mountedCount && tracked(kids[i])
        ? kids[i]
        : (Array.from(kids).filter(tracked)[i] ?? kids[i])
    ) as EditorDomElement | undefined;
    return el ? ((el.__edBlockIdx = i), el) : null;
  };
  const draw = (
    rawStart = 0,
    rawNextEnd = mountedCount,
    track?: DOMSyncTrack,
    firstNode: ChildNode | null = editable.firstChild,
    endNode: ChildNode | null = null,
    pool?: Map<NodeKey, EditorDomElement>,
    syncHoles = true
  ) => {
    let start = rawStart;
    let nextEnd = rawNextEnd;
    if (mounted) {
      const top = scroller?.scrollTop ?? 0;
      const vh = options?.viewportHeightPx || scroller?.clientHeight || 600;
      const os = Math.max(0, options?.overscan ?? 8);
      start = Math.max(0, Math.floor(top / step) - os);
      nextEnd = Math.min(mountedCount, Math.ceil((top + vh) / step) + os);
      mounted.clear();
    }
    const range = cursor(
      editable,
      track,
      spacer ? spacer.nextSibling : firstNode,
      spacer ? null : endNode,
      pool
        ? (c) => pool.get((c as EditorDomElement).__edKey as NodeKey) === c
        : undefined
    );
    let y = start * step;
    let mutated = false;
    for (let i = start; i < nextEnd; i++) {
      const node = at(i);
      if (!node) continue;
      const key = lastResolveKey?.(node);
      const old =
        key !== undefined ? (range.take(key) ?? pool?.get(key)) : undefined;
      if (old && key !== undefined) pool?.delete(key);
      const pinned = old && pins.isPinned(i, 'composition') ? old : null;
      if (pinned) pinned.__edBlockIdx = i;
      else mutated = true;
      const el =
        pinned ??
        (old && lastResolveKey
          ? patchElementInPlace(
              old,
              old.__edNode,
              node,
              [i],
              lastResolveKey,
              track,
              false,
              true
            )
          : buildBlock(node, [i], lastResolveKey, true));
      range.place(el, Boolean(pinned));
      if (!old && lastResolveKey) syncHolesInSubtree(el, node, lastResolveKey);
      if (mounted) {
        el.style.cssText = `position:absolute;inset-inline:0;top:0;transform:translateY(${y}px)`;
        y += step * Math.max(1, (el.textContent ?? '').split('\n').length);
        el.setAttribute('data-virtual-slot', 'true');
        mounted.set(i, el);
      }
    }
    range.finish();
    if (syncHoles && mutated) emitHolesSynced();
    return mutated;
  };
  const resetSnapshot = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);
    return hadHoles;
  };
  const mountAll: MountedBlockSlotView['mountAll'] = (
    children,
    resolveKey,
    chunks
  ) => {
    const hadHoles = resetSnapshot(children, resolveKey, chunks);
    editable.replaceChildren(...(spacer ? [spacer] : []));
    draw();
    if (hadHoles && !activeHoles.size) emitHolesSynced(true);
  };
  const adoptAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const widgets = hasActiveWidgets() && resolveKey;
    const curKit = getPlugins?.();
    const curSchema = getSchema?.();
    const curRo = isReadOnly?.() ?? false;
    const adopt = (
      el: EditorDomElement | undefined,
      node: Descendant,
      path: Path,
      insideInline = false
    ): boolean => {
      if (!el) return false;
      if (!isElementNode(node)) return true;
      if (!isEditorElementHost(el) || getAttr(el, ATTR_TYPE) !== node.type) {
        return false;
      }
      const tile =
        curKit?.getFacet(injectFacet).length || domSpec?.element || widgets
          ? resolveTile(
              node,
              path,
              domSpec,
              curKit,
              curSchema,
              widgetHooks,
              insideInline,
              curRo,
              editor
            )
          : undefined;
      const widget = Boolean(tile && tile.flags & TileFlag.Widget);
      if (widgets && widget !== hasAttr(el, ATTR_WIDGET_KEY)) return false;
      hydrateNewBlockElement(
        el,
        node,
        path.length === 1 ? path[0] : undefined,
        resolveKey
      );
      if (el.__edKey != null) {
        const k = String(el.__edKey);
        if (widget) syncAttr(el, ATTR_WIDGET_KEY, k);
        syncAttr(el, ATTR_NODE_KEY, k);
      }
      widgetHooks?.adoptElement?.({ el, node, path, resolveKey, widget });
      if (!node.children.some(isElementNode)) return true;
      const elements = collectDirectChildElements(getContentContainer(el), el);
      let idx = 0;
      const inline = Boolean(
        tile && tile.flags & (TileFlag.Inline | TileFlag.Phrasing)
      );
      for (let i = 0; i < node.children.length; i += 1) {
        const k = node.children[i];
        if (isElementNode(k)) {
          const ok = adopt(elements[idx], k, [...path, i], inline);
          idx += 1;
          if (!ok) return false;
        }
      }
      return idx === elements.length;
    };
    if (
      kids.length !== children.length ||
      !children.every((n, i) => adopt(kids[i] as EditorDomElement, n, [i]))
    ) {
      mountAll(children, resolveKey, chunks);
      return;
    }
    const hadHoles = resetSnapshot(children, resolveKey, chunks);
    if (widgets) {
      children.forEach((n, i) =>
        syncHolesInSubtree(kids[i] as HTMLElement, n, widgets)
      );
    }
    emitHolesSynced(hadHoles || activeHoles.size > 0);
  };
  const onScroll = () => draw();
  const reconcileSpans: NonNullable<MountedBlockSlotView['reconcileSpans']> = (
    spans,
    nodes,
    list,
    resolveKey,
    track,
    deferComposingBlock
  ) => {
    lastResolveKey = resolveKey;
    const oldCount = mountedCount;
    const resized = (s: ChunkDiffSpan) =>
      s.prevEnd - s.prevStart !== s.nextEnd - s.nextStart;
    if (pins.masks.size) {
      const compResolved = resolvePinnedKeys(
        pins,
        spans,
        (i) => {
          const n = at(i);
          return getBlockElement(i)?.__edKey ?? (n ? resolveKey(n) : undefined);
        },
        (i) => getChildAt(list, nodes, i),
        resolveKey
      );
      for (const s of spans) {
        if (resized(s)) {
          pins.shiftPins(
            s.nextStart,
            s.prevEnd - s.prevStart,
            s.nextEnd - s.nextStart
          );
        }
      }
      if (compResolved) {
        pins.clearPins('composition');
        for (const { nextIdx } of compResolved.values()) {
          pins.pinBlock(nextIdx, 'composition');
          deferComposingBlock?.(nextIdx);
        }
      }
    }
    setSnapshot(nodes, list);
    const bulkStart =
      kids.length !== oldCount
        ? 0
        : kitInjectFlags(getPlugins?.()) & KIT_INJECT_PATH &&
            spans.some(resized)
          ? spans[0].prevStart
          : -1;
    if (spacer || bulkStart >= 0) {
      const from = Math.max(bulkStart, 0);
      draw(
        from,
        mountedCount,
        track,
        from ? (kids[from] ?? null) : editable.firstChild
      );
      return true;
    }
    const pool =
      spans.length > 1 ? new Map<NodeKey, EditorDomElement>() : undefined;
    const anchors = spans.map((s) => {
      if (pool) {
        for (let i = s.prevStart; i < s.prevEnd; i += 1) {
          const el = kids[i] as EditorDomElement | undefined;
          if (el?.__edKey !== undefined) pool.set(el.__edKey, el);
        }
      }
      return [
        s,
        s.prevStart ? (kids[s.prevStart - 1] ?? null) : null,
        kids[s.prevEnd] ?? null,
      ] as const;
    });
    let changed = false;
    for (const [s, before, after] of anchors) {
      if (
        draw(
          s.nextStart,
          s.nextEnd,
          track,
          before ? before.nextSibling : editable.firstChild,
          after,
          pool,
          false
        ) ||
        resized(s)
      ) {
        changed = true;
      }
    }
    pool?.forEach((el) => detach(el, track));
    if (changed) emitHolesSynced();
    return changed;
  };
  return {
    adoptAll,
    attach: spacer
      ? (_, target) => {
          scroller = target ?? editable;
          editable.style.position = 'relative';
          scroller.addEventListener('scroll', onScroll, { passive: true });
        }
      : undefined,
    clearPins: pins.clearPins,
    destroy: () => {
      scroller?.removeEventListener('scroll', onScroll);
      mounted?.clear();
      clearHoles();
      pins.masks.clear();
      prevChildren = [];
      prevChunks = null;
    },
    firstPin: pins.firstPin,
    getActiveHoles: () => activeHoles,
    getBlockElement,
    getMountedCount: () => mounted?.size ?? mountedCount,
    getPrevChildren: () =>
      prevChunks ? chunkedToArray(prevChunks) : prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount: () => mountedCount,
    isPinned: pins.isPinned,
    isVirtualized: Boolean(spacer),
    mountAll,
    patchBlock: (index, node, dirtyFlags, resolveKey) => {
      const el = getBlockElement(index);
      if (!el || pins.isPinned(index, 'composition')) return;
      patchElementInPlace(
        el,
        el.__edNode ?? at(index),
        node,
        [index],
        resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey),
        undefined,
        dirtyFlags !== 0,
        true
      );
      if (spacer) draw();
      else emitHolesSynced();
    },
    pinBlock: pins.pinBlock,
    reconcileSpans,
    scrollTo: spacer
      ? (top) => {
          if (scroller) scroller.scrollTop = top;
          draw();
        }
      : undefined,
    unpinBlock: pins.unpinBlock,
  };
}

/**
 * Single O(changed-path) NodeKey tree-diff reconciler entrypoint.
 * Diffs structural-sharing ChunkedLists (O(N/64)) or root arrays and delegates to slotView.
 */
export function reconcileCommitToDOM(
  slotView: MountedBlockSlotView,
  editor: Editor,
  commit: Commit,
  root: string | undefined,
  resolveKey: (node: Descendant) => NodeKey,
  track?: DOMSyncTrack,
  deferComposingBlock?: (blockIndex: number) => void
): boolean {
  const nextChunks = chunksGet(editor, root);
  const nextChildren = nextChunks ? null : childrenGet(editor, root);
  const blockAt = (i: number) => getChildAt(nextChunks, nextChildren, i);
  const allNext = () => nextChildren ?? childrenGet(editor, root);
  if (commit.sessionSwapped) {
    slotView.mountAll(allNext(), resolveKey, nextChunks);
    return true;
  }
  if (commit.kitChanged) {
    const { affectedNodeTypes, hasNewLeafSpecs } = commit.kitChanged;
    if (!affectedNodeTypes.length && !hasNewLeafSpecs) return false;
    const typeSet = new Set(affectedNodeTypes);
    const flags = hasNewLeafSpecs
      ? SLOT_DIRTY_ALL
      : SLOT_DIRTY_ALL & ~SLOT_DIRTY_MARKS;
    let patched = false;
    const len = (nextChunks ?? nextChildren)?.length ?? 0;
    const patchIfAffected = (i: number) => {
      const block = blockAt(i);
      if (
        block &&
        (hasNewLeafSpecs || subtreeContainsAnyType(block, typeSet))
      ) {
        slotView.patchBlock(i, block, flags, resolveKey);
        patched = true;
      }
    };
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of slotView.getMountedBlockIndices()) patchIfAffected(i);
    } else {
      for (let i = 0; i < len; i++) patchIfAffected(i);
    }
    return patched;
  }
  const prevChunks = slotView.getPrevChunks?.() ?? null;
  const pinIdx = slotView.firstPin?.('composition') ?? -1;
  let spans: readonly ChunkDiffSpan[];
  if (prevChunks && nextChunks) {
    spans = diffChunkedListSpans(
      prevChunks,
      nextChunks,
      chunkedGet(prevChunks, pinIdx)
    );
  } else {
    const prev = slotView.getPrevChildren?.() ?? [];
    spans = diffArraySpans(prev, allNext(), prev[pinIdx]);
  }
  if (!spans.length) return false;
  const changed =
    slotView.reconcileSpans?.(
      spans,
      nextChildren,
      nextChunks,
      resolveKey,
      track,
      deferComposingBlock
    ) ?? false;
  if (track) track.spans = spans;
  if (kitInjectFlags(editor.state.plugins) & KIT_INJECT_SIBLINGS) {
    for (const i of new Set(
      spans.flatMap((s) => [s.nextStart - 1, s.nextEnd])
    )) {
      const b = i >= 0 && !slotView.isPinned?.(i, 'composition') && blockAt(i);
      if (b) slotView.patchBlock(i, b, SLOT_DIRTY_ALL, resolveKey);
    }
  }
  return changed;
}
