import {
  type ChunkDiffSpan,
  type ChunkedList,
  type Commit,
  type CompiledPlugins,
  type CompiledSchema,
  childrenGet,
  chunkedGet,
  chunkedToArray,
  chunksGet,
  contributionFacet,
  type Descendant,
  diffArraySpans,
  diffChunkedListSpans,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type TextNode,
} from '../core';
import { type ChildPatch, createBlockElement } from './create-dom';
import {
  canRenderPlainText,
  createLeafDomNode,
  isPlainTextLeaf,
  KIT_INJECT_PATH,
  KIT_INJECT_SIBLINGS,
  KIT_INJECT_UNKEYED_NODE,
  kitInjectFlags,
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
  setRuntimeStyle,
  syncAttr,
} from './dom-tree';
import {
  createBaseHoleTracker,
  extractWidgetParts,
} from './hole-tracker.internal';
import * as points from './input/points';
import { getActiveElement } from './platform';
import { createDOMSlot } from './render/dom-slot';
import {
  createCompiledTileTable,
  isPlainBlockProps,
  patchAttrs,
  resolveBlockDirAttr,
} from './render/tiles';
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

export { kitInjectFlags };

const TABLE_SECTIONS =
  /*#__PURE__*/
  new Set(['TBODY', 'TFOOT', 'THEAD']);
const SYNC_REASON = 'data-editor-dom-sync-reason';
const PRESERVED_TEXT_HOST_ATTR_RE =
  /^data-editor-(?:node(?:-key)?|dom-sync|leaf|length|string|text-flow(?:-host)?)$/;

const keyOf = (
  el: EditorDomElement | null | undefined,
  rk?: (n: Descendant) => NodeKey
): NodeKey | undefined =>
  el
    ? (el.__edKey ??
      (el.__edNode && rk ? (el.__edKey = rk(el.__edNode)) : undefined))
    : undefined;

export function safeRemoveNode(node: ChildNode | null | undefined): void {
  if (!node?.parentNode) return;
  const doc = node.ownerDocument;
  const active = doc?.activeElement;
  if (
    active instanceof HTMLElement &&
    !isIdleEl(active, doc) &&
    node.contains(active) &&
    !active.closest('[data-editor-external-text]')
  ) {
    try {
      active.blur();
    } catch {
      // Ignore detached active element blur errors.
    }
  }
  try {
    node.remove();
  } catch {
    // Ignore already detached nodes.
  }
}

const isRootChrome = (el: Element) =>
  getAttr(el, 'data-editor-root-chrome-ignore') === 'true';

export const isEditorChrome = (el: Element) =>
  isRootChrome(el) || hasAttr(el, 'data-node-selection-highlight');

export function wrapTrailingSoftBreak(tn: Text, text: string) {
  const p = tn.parentElement;
  if (!p) return;
  const len = String(text.length);
  if (getAttr(p, 'data-editor-string') === 'true') {
    syncAttr(p, 'data-editor-length', len);
    return;
  }
  const d = tn.ownerDocument;
  const ts = d.createElement('span');
  const ss = d.createElement('span');
  ts.setAttribute(ATTR_NODE, 'text');
  ss.setAttribute('data-editor-string', 'true');
  ss.setAttribute('data-editor-length', len);
  tn.before(ts);
  ts.appendChild(ss).appendChild(tn);
}

const getChildAt = (
  chunks: ChunkedList<Descendant> | null,
  arr: readonly Descendant[] | null | undefined,
  i: number
): Descendant | undefined => (chunks ? chunkedGet(chunks, i) : arr?.[i]);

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

export function createSlotPinRegistry(): SlotPinRegistry {
  const masks = new Map<number, number>();
  const bit = (r: SlotPinReason) =>
    r === 'composition' ? 1 : r === 'selection' ? 2 : 4;
  const set = (i: number, m: number) => (m ? masks.set(i, m) : masks.delete(i));
  const get = (i: number) => masks.get(i) ?? 0;
  return {
    clearPins: (r) => {
      const keep = ~bit(r);
      masks.forEach((m, i) => set(i, m & keep));
    },
    firstPin: (r) => {
      const b = bit(r);
      for (const [i, m] of masks) if (m & b) return i;
      return -1;
    },
    isPinned: (i, r) => Boolean(get(i) & bit(r)),
    masks,
    pinBlock: (i, r) => set(i, get(i) | bit(r)),
    shiftPins: (index, del, ins) => {
      const prev = [...masks];
      masks.clear();
      const d = ins - del;
      for (const [i, m] of prev) {
        if (i < index || i >= index + del) masks.set(i < index ? i : i + d, m);
      }
    },
    unpinBlock: (i, r) => set(i, get(i) & ~bit(r)),
  };
}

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
    if (!out) out = new Map();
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
  let n = 0;
  for (const k in a) {
    if (k === 'children') continue;
    n += 1;
    if (!Object.hasOwn(b, k) || a[k] !== b[k]) return false;
  }
  for (const k in b) if (k !== 'children') n -= 1;
  return !n;
}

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
  if (track?.node === tn) track.written = true;
}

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

const findWidgetParts = (el: EditorDomElement) => {
  const { contentDOM, portalEl } = extractWidgetParts(el);
  return [contentDOM ?? el.__edWidgetContent ?? null, portalEl] as const;
};

const isIgnoredWrapperSibling = (el: Element): boolean =>
  el.tagName === 'COLGROUP' ||
  isRootChrome(el) ||
  hasAttr(el, 'data-table-overlay') ||
  hasAttr(el, 'data-table-floating-toolbar') ||
  hasAttr(el, 'data-editor-ignore');

const findContent = (parent: HTMLElement, wrapped: boolean) =>
  findDescendantEl(
    parent,
    (c) =>
      isEditorElementHost(c) ||
      (wrapped ? isIgnoredWrapperSibling(c) : isOutsideContent(c)),
    (c) =>
      wrapped
        ? getAttr(c, 'data-dom-content') === 'true'
        : isReparentedCellContent(c)
  );

const nonWidgetContentContainer = (el: HTMLElement): HTMLElement => {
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
};

export const getContentContainer = (el: HTMLElement): HTMLElement =>
  (isWidgetHost(el) ? findWidgetParts(el)[0] : null) ??
  nonWidgetContentContainer(el);

const domKey = (el: Element) =>
  getAttr(el, ATTR_NODE_KEY) ??
  getAttr(el, 'data-node-key') ??
  getAttr(el, ATTR_WIDGET_KEY);

export function isSelfHostWrapper(
  el: HTMLElement,
  hostEl?: HTMLElement
): boolean {
  if (TABLE_SECTIONS.has(el.tagName)) return true;
  const hostKey = hostEl && domKey(hostEl);
  return Boolean(hostKey && domKey(el) === hostKey);
}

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
      } else if (typeof target !== 'number') target.push(child);
      else if (seen === target) return child;
      else seen += 1;
    }
    return null;
  };
  return scan(container);
}

export const createEmptyTextSpan = (
  doc: Document,
  leaf: TextNode,
  resolveKey?: (node: Descendant) => NodeKey
) =>
  createLeafDomNode(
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
      } else if (child && child !== end) child = child.nextSibling;
    }
  }
}

export const collectOwnLeafTextNodes = (
  container: HTMLElement
): globalThis.Text[] =>
  collectTextNodesInSubtree(getContentContainer(container), []);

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
    const [c, p] = isWidgetHost(curDom)
      ? findWidgetParts(curDom)
      : [null, null];
    const container = c ?? nonWidgetContentContainer(curDom);
    let elemOrdinal = childIdx;
    if (isElementNode(curModel)) {
      elemOrdinal = 0;
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) elemOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    }
    const portal =
      p && p !== curDom && c && (!c.isConnected || c.style.display === 'none')
        ? p
        : null;
    const first = portal ?? container;
    const fallback = portal ? container : p;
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
  const ownTextNodes = collectOwnLeafTextNodes(
    getContentContainer(descended.dom)
  );
  const leafIdx = leafPathInBlock.at(-1) ?? 0;
  const { model } = descended;
  if (!isElementNode(model)) {
    return ownTextNodes[leafIdx] ?? ownTextNodes[0] ?? null;
  }
  const targetLeaf = model.children[leafIdx];
  if (!isTextNode(targetLeaf) || !targetLeaf.text) return null;
  let textOrdinal = 0;
  for (let i = 0; i < leafIdx && i < model.children.length; i += 1) {
    const s = model.children[i];
    if (isTextNode(s) && s.text) textOrdinal += 1;
  }
  for (const tn of ownTextNodes) {
    if (tn.parentElement && isZeroWidth(tn.parentElement)) continue;
    if (!textOrdinal) return tn;
    textOrdinal -= 1;
  }
  return null;
}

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
    !point.path[1] &&
    blockEl.__edTextNode &&
    blockEl.childNodes.length === 1 &&
    blockEl.firstChild === blockEl.__edTextNode
  ) {
    const tn = blockEl.__edTextNode;
    const maxOff =
      isElementNode(blockModel) && isTextNode(blockModel.children[0])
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

const attrsOk = (el: Element, ok: (n: string) => boolean) =>
  el.getAttributeNames().every(ok);

function getWrappedPlainTextNode(host: HTMLElement): globalThis.Text | null {
  let el = host;
  if (el.tagName !== 'SPAN' || el.childNodes.length !== 1) return null;
  if (isTextHost(el)) {
    if (!attrsOk(el, (n) => PRESERVED_TEXT_HOST_ATTR_RE.test(n))) return null;
    if (isTextDOM(el.firstChild)) return el.firstChild;
    el = el.firstElementChild as HTMLElement;
    if (el?.tagName !== 'SPAN') return null;
  }
  return getAttr(el, 'data-editor-string') === 'true' &&
    attrsOk(el, (n) => n === 'data-editor-string' || n === 'data-editor-length')
    ? (getSingleTextChild(el) ?? null)
    : null;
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
  keep?: (child: ChildNode) => boolean,
  resolveKey?: (node: Descendant) => NodeKey
): ChildPatch {
  let child = first;
  let keyed: Map<NodeKey, EditorDomElement> | undefined;
  const slot = createDOMSlot(parent, end);
  const advance = () => {
    if (skip) {
      while (child && child !== end && skip(child)) child = child.nextSibling;
    }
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
            if (!skip?.(n)) slot.insertChild(n, ref);
            n = next;
          }
          child = ref;
          return;
        }
      }
      slot.insertChild(part, child);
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
        child &&
        child !== end &&
        keyOf(child as EditorDomElement, resolveKey) === key
      ) {
        return child as EditorDomElement;
      }
      if (!keyed) {
        keyed = new Map();
        for (let n = child; n && n !== end; n = n.nextSibling) {
          const k = keyOf(n as EditorDomElement, resolveKey);
          if (k !== undefined) keyed.set(k, n as EditorDomElement);
        }
      }
      return keyed.get(key);
    },
  };
}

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
      host.before(fresh);
      host.remove();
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

const subtreeContainsAnyType = (
  node: Descendant,
  types: ReadonlySet<string>
): boolean =>
  isElementNode(node) &&
  (types.has(node.type) ||
    node.children.some((c) => subtreeContainsAnyType(c, types)));

interface SlicedContentState {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<{
    readonly from: number;
    readonly host: HTMLElement;
    readonly to: number;
  }>;
}

export interface SlicedContentDOM extends HTMLElement {
  __edSliceState?: SlicedContentState;
}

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
    keep?: (child: ChildNode) => boolean,
    resolveKey?: (node: Descendant) => NodeKey
  ) => ChildPatch;
  readonly detach: (child: ChildNode, track?: DOMSyncTrack) => void;
  readonly hasActiveWidgets: () => boolean;
  readonly isInsideRtl: () => boolean;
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

function createCore(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getSchema: () => CompiledSchema | undefined = () => undefined,
  getPlugins: () => CompiledPlugins | undefined = () => undefined,
  isReadOnly: () => boolean = () => false,
  editor?: Editor,
  rtlHost?: HTMLElement
) {
  const doc = editable.ownerDocument;
  const isInsideRtl = () => {
    const h = editable.isConnected ? editable : (rtlHost ?? editable);
    return Boolean(
      h.closest ? h.closest('[dir="rtl"]') : getAttr(h, 'dir') === 'rtl'
    );
  };
  const tracker = widgetHooks?.createHoleTracker
    ? widgetHooks.createHoleTracker({
        getSchema,
        hooks: widgetHooks,
        isReadOnly,
      })
    : createBaseHoleTracker(widgetHooks, holeChildren);
  const hasActiveWidgets = () =>
    Boolean(widgetHooks) && widgetHooks?.widgetTypes?.()?.size !== 0;
  const removeHoles = (c: ChildNode) => {
    if (c.nodeType === 1) tracker.removeHolesInSubtree(c as HTMLElement, true);
  };
  const detach = (child: ChildNode, track?: DOMSyncTrack) => {
    removeHoles(child);
    markTrack(track, child);
    safeRemoveNode(child);
  };
  const markHosts = (
    domSpec as { readonly __edMarkHosts?: Set<HTMLElement> } | undefined
  )?.__edMarkHosts;
  const cursor: DomReconcilerCore['cursor'] = (
    parent,
    track,
    first,
    end,
    keep,
    resolveKey
  ) =>
    createChildPatcher(
      parent,
      track,
      markHosts,
      first === undefined ? parent.firstChild : first,
      end ?? null,
      (c) =>
        !(c as EditorDomElement).__edNode &&
        isNonLeafChromeNode(c, widgetHooks?.isFrameworkNode),
      removeHoles,
      keep,
      resolveKey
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
      patch,
      (isInsideRtl() ? 1 : 0) | (top && !hasActiveWidgets() ? 2 : 0)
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
    const schema = getSchema();
    const insideRtl = isInsideRtl();
    const refresh = Boolean(force || kitInjectFlags(plugins) & KIT_INJECT_PATH);
    if (top) domEl.__edBlockIdx = path[0];
    if (node === oldNode && !refresh) return domEl;
    const oldKey = keyOf(domEl, resolveKey);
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
      canRenderPlainText(domSpec, plugins, schema, editor, isReadOnly()) &&
      sameBlockProps(node, oldNode) &&
      oldKey === resolveKey(node)
    ) {
      const tn = domEl.__edTextNode;
      const raw = first.text;
      const extra = raw.endsWith('\n');
      patchTextNodeMinimal(tn, extra ? `${raw}\n` : raw, track);
      if (extra) wrapTrailingSoftBreak(tn, raw);
      syncAttr(domEl, 'dir', resolveBlockDirAttr(node, insideRtl, schema));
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
              el.querySelector(`[${ATTR_NODE}="element"] > br`)))
        ) {
          if (!target.isConnected) tracker.removeHolesInSubtree(el);
          return undefined;
        }
        const openTarget = () =>
          widgetHooks?.openSliceCursor?.(target, (old) => detach(old, track)) ??
          cursor(target, track, undefined, undefined, undefined, resolveKey);
        if (shell === el) return target === el ? openTarget() : undefined;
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
          for (
            let f: HTMLElement | null = content, t: HTMLElement | null = target;
            f !== shell || t !== el;
            f = f.parentElement, t = t.parentElement
          ) {
            if (
              !f ||
              !t ||
              f === shell ||
              t === el ||
              f.tagName !== t.tagName
            ) {
              return undefined;
            }
            for (const { name, value } of f.attributes) {
              syncAttr(t, name, value);
            }
          }
        }
        patchAttrs(el, shell);
        return widget && !shell.contains(content)
          ? { finish() {}, place() {}, take: () => undefined }
          : openTarget();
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
  return [
    tracker,
    buildBlock,
    cursor,
    detach,
    hasActiveWidgets,
    isInsideRtl,
    patchElementInPlace,
  ] as const;
}

export function createDomReconcilerCore(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getSchema?: () => CompiledSchema | undefined,
  getPlugins?: () => CompiledPlugins | undefined,
  isReadOnly?: () => boolean,
  editor?: Editor,
  rtlHost?: HTMLElement
): DomReconcilerCore {
  const [
    tracker,
    buildBlock,
    cursor,
    detach,
    hasActiveWidgets,
    isInsideRtl,
    patchElementInPlace,
  ] = createCore(
    editable,
    domSpec,
    widgetHooks,
    getSchema,
    getPlugins,
    isReadOnly,
    editor,
    rtlHost
  );
  return {
    ...tracker,
    buildBlock,
    cursor,
    detach,
    hasActiveWidgets,
    isInsideRtl,
    patchElementInPlace,
  };
}

export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  isReadOnly?: () => boolean,
  editor?: Editor,
  options?: Pick<
    MountOptions,
    | 'adoptDom'
    | 'estimatedBlockSize'
    | 'overscan'
    | 'viewportHeightPx'
    | 'virtualize'
  >,
  rtlHost?: HTMLElement
): MountedBlockSlotView {
  const getSchema = () => editor?.state.schema;
  const getPlugins = () => editor?.state.plugins;
  const [
    { activeHoles, clearHoles, emitHolesSynced, syncHolesInSubtree },
    buildBlock,
    cursor,
    detach,
    hasActiveWidgets,
    isInsideRtl,
    patchElementInPlace,
  ] = createCore(
    editable,
    domSpec,
    widgetHooks,
    getSchema,
    getPlugins,
    isReadOnly,
    editor,
    rtlHost
  );
  const doc = editable.ownerDocument;
  const pins = createSlotPinRegistry();
  const { clearPins, isPinned, masks, pinBlock, shiftPins } = pins;
  const kids = editable.children;
  let blocks: EditorDomElement[] = [];
  let mountedCount = 0;
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;
  const spacer = options?.virtualize ? doc.createElement('div') : null;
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
  const at = (i: number) => getChildAt(prevChunks, prevChildren, i);
  const getBlockElement = (i: number): EditorDomElement | null => {
    if (i < 0 || i >= mountedCount) return null;
    if (mounted) return mounted.get(i) ?? null;
    const cached = blocks[i];
    if (cached?.parentNode === editable) return cached;
    const el = (Array.from(kids).filter(
      (c) =>
        !isRootChrome(c) &&
        ((c as EditorDomElement).__edKey != null || isEditorElementHost(c))
    )[i] ?? kids[i]) as EditorDomElement | undefined;
    return el ? ((el.__edBlockIdx = i), (blocks[i] = el)) : null;
  };
  const draw = (
    start = 0,
    nextEnd = mountedCount,
    track?: DOMSyncTrack,
    firstNode: ChildNode | null = editable.firstChild,
    endNode: ChildNode | null = null,
    pool?: Map<NodeKey, EditorDomElement>,
    syncHoles = true
  ) => {
    let rangeStart = start;
    let rangeEnd = nextEnd;
    if (mounted) {
      const top = scroller?.scrollTop ?? 0;
      const vh = options?.viewportHeightPx || scroller?.clientHeight || 600;
      const os = Math.max(0, options?.overscan ?? 8);
      rangeStart = Math.max(0, Math.floor(top / step) - os);
      rangeEnd = Math.min(mountedCount, Math.ceil((top + vh) / step) + os);
      mounted.clear();
    }
    const range = cursor(
      editable,
      track,
      spacer ? spacer.nextSibling : firstNode,
      spacer ? null : endNode,
      pool
        ? (c) => pool.get((c as EditorDomElement).__edKey as NodeKey) === c
        : undefined,
      lastResolveKey
    );
    let y = rangeStart * step;
    let mutated = false;
    for (let i = rangeStart; i < rangeEnd; i++) {
      const node = at(i);
      if (!node) continue;
      const key = lastResolveKey?.(node);
      const old =
        key !== undefined ? (range.take(key) ?? pool?.get(key)) : undefined;
      if (old && key !== undefined) pool?.delete(key);
      const pinned = old && isPinned(i, 'composition') ? old : null;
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
      el.__edBlockIdx = i;
      range.place(el, Boolean(pinned));
      if (!old && lastResolveKey) syncHolesInSubtree(el, node, lastResolveKey);
      if (mounted) {
        setRuntimeStyle(el, 'virtual', {
          'inset-inline': '0',
          position: 'absolute',
          top: '0',
          transform: `translateY(${y}px)`,
        });
        y += step * (el.textContent ?? '').split('\n').length;
        el.setAttribute('data-virtual-slot', 'true');
        mounted.set(i, el);
      } else blocks[i] = el;
    }
    range.finish();
    if (syncHoles && mutated) emitHolesSynced();
    return mutated;
  };
  const reset = (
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
    const hadHoles = reset(children, resolveKey, chunks);
    if (spacer) {
      editable.replaceChildren(spacer);
      draw();
    } else {
      blocks.length = mountedCount;
      if (!mountedCount) editable.replaceChildren();
      else {
        const plugins = getPlugins();
        const schema = getSchema();
        const protos: Record<string, HTMLElement | null> | null =
          !domSpec?.element &&
          !(
            kitInjectFlags(plugins) &
            (KIT_INJECT_PATH | KIT_INJECT_SIBLINGS | KIT_INJECT_UNKEYED_NODE)
          ) &&
          canRenderPlainText(domSpec, plugins, schema, editor, isReadOnly?.())
            ? Object.create(null)
            : null;
        const tileTable =
          protos &&
          plugins
            ?.getFacet(contributionFacet)
            .some((e) => e.id === 'view.block-spec')
            ? createCompiledTileTable(
                doc,
                domSpec,
                plugins,
                schema,
                widgetHooks,
                isReadOnly?.(),
                editor
              )
            : null;
        const insideRtl = isInsideRtl();
        const hasWidgets = hasActiveWidgets();
        const frag = doc.createDocumentFragment();
        let i = 0;
        for (const list of prevChunks ? prevChunks.chunks : [prevChildren]) {
          for (const node of list) {
            const idx = i;
            i += 1;
            if (!node) continue;
            const elNode =
              protos && isElementNode(node) && node.children.length === 1
                ? node
                : null;
            const leaf = elNode ? elNode.children[0] : null;
            const tk =
              elNode &&
              leaf &&
              isTextNode(leaf) &&
              leaf.text &&
              !leaf.text.endsWith('\n') &&
              isPlainTextLeaf(leaf) &&
              isPlainBlockProps(elNode)
                ? typeof elNode.level === 'number' ||
                  typeof elNode.level === 'string'
                  ? `${elNode.type}${elNode.level}`
                  : elNode.type
                : '';
            const proto =
              tk && elNode
                ? (protos?.[tk] ??
                  tileTable?.resolvePlain(elNode)?.proto ??
                  null)
                : null;
            let el: EditorDomElement;
            if (proto) {
              el = proto.cloneNode(false) as EditorDomElement;
              const d = resolveBlockDirAttr(
                node as ElementNode,
                insideRtl,
                schema
              );
              if (d) el.setAttribute('dir', d);
              el.__edTextNode = el.appendChild(
                doc.createTextNode((leaf as TextNode).text)
              );
              if (hasWidgets && resolveKey) {
                el.setAttribute(
                  ATTR_NODE_KEY,
                  String((el.__edKey = resolveKey(node)))
                );
              }
              el.__edBlockIdx = idx;
              el.__edNode = node;
            } else {
              el = buildBlock(node, [idx], resolveKey, true);
              if (hasWidgets && resolveKey) {
                syncHolesInSubtree(el, node, resolveKey);
              }
              if (tk && protos && !(tk in protos)) {
                const p =
                  el.__edTextNode && !hasAttr(el, ATTR_FOREIGN)
                    ? (el.cloneNode(false) as HTMLElement)
                    : null;
                p?.removeAttribute('dir');
                p?.removeAttribute(ATTR_NODE_KEY);
                protos[tk] = p;
              }
            }
            blocks[idx] = el;
            frag.appendChild(el);
          }
        }
        editable.replaceChildren(frag);
        if (activeHoles.size) emitHolesSynced();
      }
    }
    if (hadHoles && !activeHoles.size) emitHolesSynced(true);
  };
  const adoptDom = options?.adoptDom;
  const adoptAll: MountedBlockSlotView['adoptAll'] = adoptDom
    ? (children, resolveKey, chunks) => {
        if (
          !adoptDom(editable, children, resolveKey, {
            domSpec,
            editor,
            getPlugins,
            getSchema,
            hasActiveWidgets,
            isReadOnly,
            widgetHooks,
          })
        ) {
          mountAll(children, resolveKey, chunks);
          return;
        }
        const hadHoles = reset(children, resolveKey, chunks);
        blocks.length = mountedCount;
        const sync = hasActiveWidgets() && resolveKey;
        for (let i = 0; i < mountedCount; i += 1) {
          const el = kids[i] as EditorDomElement;
          blocks[i] = el;
          if (sync && children[i]) syncHolesInSubtree(el, children[i], sync);
        }
        emitHolesSynced(hadHoles || activeHoles.size > 0);
      }
    : undefined;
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
    const spanDelta = (s: ChunkDiffSpan) =>
      s.nextEnd - s.nextStart - (s.prevEnd - s.prevStart);
    if (masks.size) {
      const compResolved = resolvePinnedKeys(
        pins,
        spans,
        (i) => {
          const n = at(i);
          return (
            keyOf(getBlockElement(i), resolveKey) ??
            (n ? resolveKey(n) : undefined)
          );
        },
        (i) => getChildAt(list, nodes, i),
        resolveKey
      );
      for (const s of spans) {
        if (spanDelta(s)) {
          shiftPins(
            s.nextStart,
            s.prevEnd - s.prevStart,
            s.nextEnd - s.nextStart
          );
        }
      }
      if (compResolved) {
        clearPins('composition');
        for (const { nextIdx } of compResolved.values()) {
          pinBlock(nextIdx, 'composition');
          deferComposingBlock?.(nextIdx);
        }
      }
    }
    setSnapshot(nodes, list);
    const hasStructural = spans.some(spanDelta);
    const bulkStart =
      !spacer && oldCount > 0 && blocks[0]?.parentNode !== editable
        ? 0
        : hasStructural && kitInjectFlags(getPlugins?.()) & KIT_INJECT_PATH
          ? spans[0].prevStart
          : -1;
    if (spacer || bulkStart >= 0) {
      const from = Math.max(bulkStart, 0);
      if (!spacer) blocks.length = mountedCount;
      draw(
        from,
        mountedCount,
        track,
        from ? (blocks[from] ?? kids[from] ?? null) : editable.firstChild
      );
      return true;
    }
    const pool =
      spans.length > 1 ? new Map<NodeKey, EditorDomElement>() : undefined;
    if (pool) {
      for (const s of spans) {
        for (let i = s.prevStart; i < s.prevEnd; i += 1) {
          const el = blocks[i];
          const k = keyOf(el, resolveKey);
          if (el && k !== undefined) pool.set(k, el);
        }
      }
    }
    if (hasStructural) {
      const next = new Array<EditorDomElement>(mountedCount);
      let p = 0;
      let n = 0;
      for (const s of spans) {
        while (p < s.prevStart) {
          const el = blocks[p];
          p += 1;
          if (el) el.__edBlockIdx = n;
          next[n] = el;
          n += 1;
        }
        p = s.prevEnd;
        n = s.nextEnd;
      }
      while (p < oldCount) {
        const el = blocks[p];
        p += 1;
        if (el) el.__edBlockIdx = n;
        next[n] = el;
        n += 1;
      }
      blocks = next;
    }
    let changed = false;
    for (const s of spans) {
      const before = blocks[s.nextStart - 1];
      const after = blocks[s.nextEnd];
      if (
        draw(
          s.nextStart,
          s.nextEnd,
          track,
          before?.parentNode === editable
            ? before.nextSibling
            : editable.firstChild,
          after?.parentNode === editable ? after : null,
          pool,
          false
        ) ||
        spanDelta(s)
      ) {
        changed = true;
      }
    }
    pool?.forEach((el) => detach(el, track));
    if (changed) emitHolesSynced();
    return changed;
  };
  return {
    ...pins,
    adoptAll,
    attach: spacer
      ? (_, target) => {
          scroller = target ?? editable;
          editable.style.position = 'relative';
          scroller.addEventListener('scroll', onScroll, { passive: true });
        }
      : undefined,
    destroy: () => {
      scroller?.removeEventListener('scroll', onScroll);
      mounted?.clear();
      blocks.length = 0;
      clearHoles();
      masks.clear();
      prevChildren = [];
      prevChunks = null;
    },
    getActiveHoles: () => activeHoles,
    getBlockElement,
    getMountedCount: () => mounted?.size ?? mountedCount,
    getPrevChildren: () =>
      prevChunks ? chunkedToArray(prevChunks) : prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount: () => mountedCount,
    isVirtualized: Boolean(spacer),
    mountAll,
    patchBlock: (index, node, dirtyFlags, resolveKey) => {
      const el = getBlockElement(index);
      if (!el || isPinned(index, 'composition')) return;
      const rk = resolveKey ?? lastResolveKey;
      if (!rk) return;
      keyOf(el, rk);
      const nextEl = patchElementInPlace(
        el,
        el.__edNode ?? at(index),
        node,
        [index],
        rk,
        undefined,
        dirtyFlags !== 0,
        true
      );
      if (!mounted) blocks[index] = nextEl;
      if (spacer) draw();
      else emitHolesSynced();
    },
    reconcileSpans,
    scrollTo: spacer
      ? (top) => {
          if (scroller) scroller.scrollTop = top;
          draw();
        }
      : undefined,
  };
}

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
  if (commit.sessionSwapped) {
    slotView.mountAll(nextChildren ?? [], resolveKey, nextChunks);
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
    const patchIfAffected = (i: number) => {
      const b = blockAt(i);
      if (b && (hasNewLeafSpecs || subtreeContainsAnyType(b, typeSet))) {
        slotView.patchBlock(i, b, flags, resolveKey);
        patched = true;
      }
    };
    const mountedIdx =
      slotView.isVirtualized && slotView.getMountedBlockIndices?.();
    if (mountedIdx) for (const i of mountedIdx) patchIfAffected(i);
    else {
      for (
        let i = 0, len = (nextChunks ?? nextChildren)?.length ?? 0;
        i < len;
        i++
      ) {
        patchIfAffected(i);
      }
    }
    return patched;
  }
  const prevChunks = slotView.getPrevChunks?.() ?? null;
  const pinIdx = slotView.firstPin?.('composition') ?? -1;
  const prev = prevChunks ? null : (slotView.getPrevChildren?.() ?? []);
  const prevList = prev ?? [];
  const spans =
    prevChunks && nextChunks
      ? diffChunkedListSpans(
          prevChunks,
          nextChunks,
          chunkedGet(prevChunks, pinIdx)
        )
      : diffArraySpans(
          prevList,
          nextChildren ?? childrenGet(editor, root),
          prevList[pinIdx]
        );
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
