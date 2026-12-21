import {
  type ChunkedList,
  type Commit,
  type CompiledKit,
  type CompiledSchema,
  chunkedGet,
  chunkedToArray,
  type Descendant,
  diffChunkedLists,
  type Editor,
  type ElementNode,
  isElementNode,
  isProtectedEditorAttr,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type TextNode,
} from '../core';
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
  ATTR_DECORATED_BLOCK,
  ATTR_DECORATED_CONTENT,
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET_CONTENT,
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

const KIT_INJECT_PATH_DEPENDENCE =
  /*#__PURE__*/
  new WeakMap<CompiledKit, boolean>();

function kitHasPathDependentInject(kit: CompiledKit | undefined): boolean {
  if (!kit?.injects.length) return false;
  let depends = KIT_INJECT_PATH_DEPENDENCE.get(kit);
  if (depends === undefined) {
    depends = kit.injects.some(({ inject }) => {
      const { dependsOnPath, nodeProps } = inject as {
        dependsOnPath?: boolean;
        nodeProps?: { dependsOnPath?: boolean };
      };
      return (
        dependsOnPath === true ||
        (typeof nodeProps === 'object' && nodeProps?.dependsOnPath === true)
      );
    });
    KIT_INJECT_PATH_DEPENDENCE.set(kit, depends);
  }
  return depends;
}

const TABLE_SECTIONS =
  /*#__PURE__*/
  new Set(['TBODY', 'TFOOT', 'THEAD']);

export { initEditorDomElementSlots } from './create-dom';

/** Safely detaches a DOM node, blurring active descendants outside external text hosts. */
export function safeRemoveNode(node: ChildNode | null | undefined): void {
  if (!node?.parentNode) return;
  const doc = node.ownerDocument;
  const a = doc?.activeElement;
  if (
    a instanceof HTMLElement &&
    a !== doc?.body &&
    a !== doc?.documentElement &&
    node.contains(a) &&
    !a.closest('[data-editor-external-text]')
  ) {
    try {
      a.blur();
    } catch {
      // ignore focus blur errors during detach
    }
  }
  if (!node.parentNode) return;
  try {
    node.remove();
  } catch (error) {
    if (
      (error as { readonly name?: unknown } | null)?.name !== 'NotFoundError'
    ) {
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

const pinBit = (reason: SlotPinReason): number =>
  reason === 'composition' ? 1 : reason === 'selection' ? 2 : 4;

/** Registry tracking block indices pinned from virtualization eviction by reason. */
export interface SlotPinRegistry {
  readonly clearPins: (reason: SlotPinReason) => void;
  readonly isPinned: (index: number, reason: SlotPinReason) => boolean;
  readonly masks: Map<number, number>;
  readonly pinBlock: (index: number, reason: SlotPinReason) => void;
  readonly unpinBlock: (index: number, reason: SlotPinReason) => void;
}

/** Creates a bitmask-backed registry for pinning mounted block slots. */
export function createSlotPinRegistry(): SlotPinRegistry {
  const masks = new Map<number, number>();
  const set = (i: number, m: number) => {
    if (m) masks.set(i, m);
    else masks.delete(i);
  };
  return {
    clearPins: (r) => {
      const keep = ~pinBit(r);
      for (const [i, m] of masks) set(i, m & keep);
    },
    isPinned: (i, r) => ((masks.get(i) ?? 0) & pinBit(r)) !== 0,
    masks,
    pinBlock: (i, r) => {
      masks.set(i, (masks.get(i) ?? 0) | pinBit(r));
    },
    unpinBlock: (i, r) => set(i, (masks.get(i) ?? 0) & ~pinBit(r)),
  };
}

const sameBlockProps = (a: ElementNode, b: ElementNode): boolean =>
  a.type === b.type &&
  Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every((k) => k === 'children' || a[k] === b[k]);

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
export function findWidgetParts(el: EditorDomElement): {
  readonly contentDOM: HTMLElement | null;
  readonly portalEl: HTMLElement;
} {
  const { contentDOM, portalEl } = extractWidgetParts(el);
  return {
    contentDOM:
      contentDOM ??
      el.__edWidgetContent ??
      portalEl.querySelector<HTMLElement>(`[${ATTR_WIDGET_CONTENT}="true"]`),
    portalEl,
  };
}

const isIgnoredWrapperSibling = (el: Element): boolean =>
  el.tagName === 'COLGROUP' ||
  hasAttr(el, 'data-table-overlay') ||
  hasAttr(el, 'data-table-floating-toolbar') ||
  hasAttr(el, 'data-editor-ignore') ||
  isRootChrome(el);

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

/** Returns the inner DOM element holding a rendered block or widget's direct children. */
export function getContentContainer(el: HTMLElement): HTMLElement {
  if (hasAttr(el, ATTR_DECORATED_BLOCK)) return el;
  if (isWidgetHost(el)) {
    const { contentDOM } = findWidgetParts(el);
    if (contentDOM) return contentDOM;
  }
  if (hasAttr(el, ATTR_WRAPPERS)) return findContent(el, true) ?? el;
  if (el.tagName === 'TABLE') {
    for (const c of el.children as unknown as Iterable<HTMLElement>) {
      if (!isIgnoredWrapperSibling(c)) return c.tagName === 'TBODY' ? c : el;
    }
  }
  if (
    /^(?:TD|TH)$/i.test(el.tagName || getAttr(el, ATTR_TYPE) || '') &&
    isElDom(el) &&
    !isReparentedCellContent(el)
  ) {
    return findContent(el, false) ?? el;
  }
  return el;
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
    for (const child of collectContentDOMChildren(parent)) {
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
      } else if (seen === target) {
        seen += 1;
        return child;
      } else {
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

function isNonLeafChromeNode(
  node: Node,
  isFrameworkNode?: (node: Node) => boolean
): boolean {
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
}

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
  const decorated = hasAttr(container, ATTR_DECORATED_BLOCK)
    ? points.findDecoratedContentContainer(container)
    : getAttr(container, ATTR_DECORATED_CONTENT) === 'true'
      ? container
      : null;
  collectTextNodesInSubtree(decorated ?? getContentContainer(container), out);
  return out;
}

export { resolveDecoratedDOMPoint } from './input/decorated-points';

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
  let curDom: HTMLElement = blockEl;
  let curModel: Descendant | undefined = blockModel;
  for (let depth = 0; depth < relPath.length - 1; depth += 1) {
    const childIdx = relPath[depth];
    const parts = isWidgetHost(curDom) ? findWidgetParts(curDom) : null;
    const container = parts?.contentDOM ?? getContentContainer(curDom);
    let elemOrdinal = childIdx;
    if (curModel && isElementNode(curModel)) {
      elemOrdinal = 0;
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) elemOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    }
    const portalTarget =
      parts &&
      parts.portalEl !== curDom &&
      parts.contentDOM &&
      (!parts.contentDOM.isConnected ||
        parts.contentDOM.style.display === 'none')
        ? parts.portalEl
        : null;
    const first = portalTarget ?? container;
    const fallback = portalTarget ? container : parts?.portalEl;
    let nextDom = scanDirectChildren(first, curDom, elemOrdinal);
    if (
      !nextDom &&
      fallback &&
      fallback !== first &&
      (portalTarget || fallback !== curDom)
    ) {
      nextDom = scanDirectChildren(fallback, curDom, elemOrdinal);
    }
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
    leafPathInBlock[0] === 0 &&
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
  const { dom: curDom, model: curModel } = descended;
  const ownTextNodes = collectOwnLeafTextNodes(getContentContainer(curDom));
  const leafIdx = leafPathInBlock.at(-1) ?? 0;
  if (curModel && isElementNode(curModel)) {
    const targetLeaf = curModel.children[leafIdx];
    if (!targetLeaf || !isTextNode(targetLeaf) || !targetLeaf.text.length) {
      return null;
    }
    const nonZw = ownTextNodes.filter(
      (tn) => !tn.parentElement || !isZeroWidth(tn.parentElement)
    );
    let textOrdinal = 0;
    for (let i = 0; i < leafIdx && i < curModel.children.length; i += 1) {
      const sibling = curModel.children[i];
      if (isTextNode(sibling) && sibling.text.length > 0) textOrdinal += 1;
    }
    return nonZw[textOrdinal] ?? null;
  }
  return ownTextNodes[leafIdx] ?? ownTextNodes[0] ?? null;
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
    !hasAttr(blockEl, ATTR_DECORATED_BLOCK) &&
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
  new Set(
    'data-editor-dom-sync data-editor-leaf data-editor-length data-editor-string data-editor-text-flow data-editor-text-flow-host'.split(
      ' '
    )
  );

function getWrappedPlainTextNode(host: HTMLElement): globalThis.Text | null {
  let el = host;
  if (el.tagName !== 'SPAN' || el.childNodes.length !== 1) return null;
  if (isTextHost(el)) {
    for (const { name } of el.attributes) {
      if (
        name !== ATTR_NODE &&
        name !== ATTR_NODE_KEY &&
        !PRESERVED_TEXT_HOST_ATTRS.has(name)
      ) {
        return null;
      }
    }
    const child = el.firstChild;
    if (child?.nodeType === 3) return child as globalThis.Text;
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
    next.parentElement?.getAttribute('data-editor-length') ?? null
  );
  return true;
}

function patchAttrs(el: HTMLElement, next: HTMLElement) {
  const virtual = hasAttr(el, 'data-virtual-slot');
  if (virtual) {
    for (const name of 'left right position top transform inset-inline'.split(
      ' '
    )) {
      const value = el.style.getPropertyValue(name);
      if (value) next.style.setProperty(name, value);
    }
  }
  for (const name of el.getAttributeNames()) {
    if (
      !next.hasAttribute(name) &&
      !(virtual && (name === 'data-index' || name === 'data-virtual-slot')) &&
      !(name.startsWith('data-editor-text-flow') && isTextHost(next)) &&
      !(
        isProtectedEditorAttr(name) &&
        isEditorElementHost(el) &&
        !extraAttrs.get(el)?.has(name) &&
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

function patchLeaf(current: ChildNode, next: Node, track?: DOMSyncTrack): void {
  if (isTextDOM(current)) {
    patchTextNodeMinimal(current, next.nodeValue ?? '', track);
    return;
  }
  const host = current as HTMLElement;
  const fresh = next as HTMLElement;
  if (hasAttr(host, 'data-editor-dom-sync-reason')) {
    const leaf = host.querySelector('[data-editor-leaf]');
    const updated = fresh.firstElementChild;
    if (
      leaf &&
      updated?.hasAttribute('data-editor-leaf') &&
      hasAttr(fresh, 'data-editor-dom-sync-reason')
    ) {
      patchAttrs(host, fresh);
      patchLeaf(leaf, updated, track);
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
  let child = current.firstChild;
  for (const part of Array.from(next.childNodes)) {
    if (child && child.nodeName === part.nodeName) {
      const sibling = child.nextSibling;
      patchLeaf(child, part, track);
      child = sibling;
    } else {
      if (child) child.before(part);
      else current.appendChild(part);
      if (track) track.structural = true;
    }
  }
  while (child) {
    const sibling = child.nextSibling;
    if (track) track.structural = true;
    safeRemoveNode(child);
    child = sibling;
  }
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
export interface SlicedContentHostEntry {
  readonly from: number;
  readonly host: HTMLElement;
  readonly to: number;
}

/** Runtime state managing child elements partitioned across multiple sliced host containers. */
export interface SlicedContentState {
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
    end?: ChildNode | null
  ) => ChildPatch;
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
  getKit: () => CompiledKit | undefined = () => undefined,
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

  const markTrack = (track: DOMSyncTrack | undefined, node?: Node) => {
    if (!track) return;
    track.structural = true;
    if (node && track.node && node.contains(track.node)) track.written = true;
  };

  const detach = (child: ChildNode, track?: DOMSyncTrack) => {
    if (child.nodeType === 1) {
      tracker.removeHolesInSubtree(child as HTMLElement, true);
    }
    markTrack(track, child);
    safeRemoveNode(child);
  };

  function cursor(
    parent: HTMLElement,
    track?: DOMSyncTrack,
    first = parent.firstChild,
    end: ChildNode | null = null
  ): ChildPatch {
    let child = first;
    let keyed: Map<NodeKey, EditorDomElement> | undefined;
    const skipChrome = () => {
      while (
        child &&
        child !== end &&
        !(child as EditorDomElement).__edNode &&
        isNonLeafChromeNode(child, widgetHooks?.isFrameworkNode)
      ) {
        child = child.nextSibling;
      }
    };
    return {
      finish() {
        skipChrome();
        while (child && child !== end) {
          const next = child.nextSibling;
          detach(child, track);
          child = next;
          skipChrome();
        }
      },
      place(part) {
        skipChrome();
        if (
          child === part ||
          (child && child.parentNode !== parent && part.parentNode === parent)
        ) {
          child = part.nextSibling;
          return;
        }
        if (
          child &&
          child !== end &&
          child.nodeType === 1 &&
          isTextDOM(part) &&
          patchWrappedText(child as HTMLElement, part, track)
        ) {
          child = child.nextSibling;
          return;
        }
        if (
          child &&
          child !== end &&
          child.nodeName === part.nodeName &&
          (child.nodeType === 3 ||
            (!isEditorElementHost(child as Element) &&
              !isEditorElementHost(part as Element)))
        ) {
          const sibling = child.nextSibling;
          patchLeaf(child, part, track);
          child = sibling;
          return;
        }
        markTrack(track, part);
        if (part.parentNode === parent && parent.moveBefore) {
          parent.moveBefore(part, child);
        } else if (child) child.before(part);
        else parent.append(part);
      },
      take(key) {
        skipChrome();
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
      getKit(),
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
    const kit = getKit();
    const refresh = Boolean(force || kitHasPathDependentInject(kit));
    if (top) domEl.__edBlockIdx = path[0];
    if (node === oldNode && !refresh) return domEl;
    if (
      !refresh &&
      domEl.__edTextNode &&
      isElementNode(node) &&
      oldNode &&
      isElementNode(oldNode) &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      node.children[0].text &&
      isPlainTextLeaf(node.children[0]) &&
      domEl.childNodes.length === 1 &&
      domEl.firstChild === domEl.__edTextNode &&
      canRenderPlainText(domSpec, kit) &&
      sameBlockProps(node, oldNode) &&
      domEl.__edKey === resolveKey(node)
    ) {
      const tn = domEl.__edTextNode;
      const raw = node.children[0].text;
      const extra = raw.endsWith('\n');
      patchTextNodeMinimal(tn, extra ? `${raw}\n` : raw, track);
      if (extra) wrapTrailingSoftBreak(tn, raw);
      domEl.__edNode = node;
      return domEl;
    }
    const result = buildBlock(node, path, resolveKey, top, insideInline, {
      current: domEl,
      open(el, shell, content, model) {
        const target = getContentContainer(el);
        if (
          refresh &&
          model.children.length === 1 &&
          isTextNode(model.children[0]) &&
          !model.children[0].text &&
          (target.querySelector(':scope > br') ||
            (!target.isConnected &&
              el.querySelector('[data-editor-node="element"] > br')))
        ) {
          if (!target.isConnected) tracker.removeHolesInSubtree(el);
          return undefined;
        }
        if (
          el.nodeName !== shell.nodeName ||
          el.__edKey !== resolveKey(model) ||
          getAttr(el, ATTR_WIDGET_KEY) !== getAttr(shell, ATTR_WIDGET_KEY) ||
          hasAttr(el, 'data-editor-void') !==
            hasAttr(shell, 'data-editor-void') ||
          hasAttr(el, ATTR_WRAPPERS) !== hasAttr(shell, ATTR_WRAPPERS) ||
          hasAttr(el, ATTR_DECORATED_BLOCK) ||
          el.tagName === 'FIGURE'
        ) {
          return undefined;
        }
        const widget = hasAttr(el, ATTR_WIDGET_KEY);
        if (
          widget &&
          (el.firstElementChild?.hasAttribute('data-widget-static') ||
            (target === el && content !== shell && shell.contains(content)))
        ) {
          return undefined;
        }
        if (hasAttr(shell, ATTR_WRAPPERS)) {
          let from: HTMLElement | null = content;
          let to: HTMLElement | null = target;
          while (from && from !== shell && to && to !== el) {
            if (from.tagName !== to.tagName) return undefined;
            patchAttrs(to, from);
            from = from.parentElement;
            to = to.parentElement;
          }
          if (from !== shell || to !== el) return undefined;
        }
        patchAttrs(el, shell);
        if (widget && !shell.contains(content)) {
          return { finish: () => {}, place: () => {}, take: () => undefined };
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
  getKit?: () => CompiledKit | undefined,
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
    emitHolesSynced,
    hasActiveWidgets,
    patchElementInPlace,
    syncHolesInSubtree,
  } = createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    getSchema,
    getKit,
    isReadOnly,
    editor
  );
  const pins = createSlotPinRegistry();
  let mountedCount = 0;
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;
  const doc = editable.ownerDocument;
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
  const at = (index: number) => getChildAt(prevChunks, prevChildren, index);
  const tracked = (el: Element) =>
    !isRootChrome(el) &&
    ((el as EditorDomElement).__edKey != null || isEditorElementHost(el));
  const getBlockElement = (i: number): EditorDomElement | null => {
    if (i < 0 || i >= mountedCount) return null;
    if (mounted) return mounted.get(i) ?? null;
    const kids = editable.children;
    const list =
      kids.length === mountedCount && tracked(kids[i])
        ? kids
        : Array.from(kids).filter(tracked);
    const el = (list.length ? list : kids)[i] as EditorDomElement | undefined;
    return el ? ((el.__edBlockIdx = i), el) : null;
  };
  const draw = (
    rawStart = 0,
    prevEnd = mountedCount,
    rawNextEnd = mountedCount,
    track?: DOMSyncTrack
  ) => {
    const resolveKey = lastResolveKey;
    const isVirt = Boolean(mounted);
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
      spacer
        ? spacer.nextSibling
        : start
          ? (editable.children[start] ?? null)
          : editable.firstChild,
      isVirt ? null : (editable.children[prevEnd] ?? null)
    );
    let y = start * step;
    for (let i = start; i < nextEnd; i++) {
      const node = at(i);
      if (!node) continue;
      const old = resolveKey && range.take(resolveKey(node));
      const el =
        old && resolveKey
          ? pins.isPinned(i, 'composition')
            ? old
            : patchElementInPlace(
                old,
                old.__edNode,
                node,
                [i],
                resolveKey,
                track,
                false,
                true
              )
          : buildBlock(node, [i], resolveKey, true);
      range.place(el);
      if (!old && resolveKey) syncHolesInSubtree(el, node, resolveKey);
      if (mounted) {
        el.style.cssText = `position:absolute;inset-inline:0;top:0;transform:translateY(${y}px)`;
        y += step * Math.max(1, (el.textContent ?? '').split('\n').length);
        el.setAttribute('data-virtual-slot', 'true');
        mounted.set(i, el);
      }
    }
    range.finish();
    emitHolesSynced();
  };
  const mountAll: MountedBlockSlotView['mountAll'] = (
    children,
    resolveKey,
    chunks
  ) => {
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);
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
    const [curKit, curSchema, curRo] = [
      getKit?.(),
      getSchema?.(),
      isReadOnly?.() ?? false,
    ];
    const adopt = (
      el: EditorDomElement,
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
        curKit?.injects.length || domSpec?.element || widgets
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
        const key = String(el.__edKey);
        if (widget) syncAttr(el, ATTR_WIDGET_KEY, key);
        syncAttr(el, ATTR_NODE_KEY, key);
      }
      widgetHooks?.adoptElement?.({ el, node, path, resolveKey, widget });
      const kids = node.children;
      if (!kids.some(isElementNode)) return true;
      const elements = collectDirectChildElements(getContentContainer(el), el);
      let idx = 0;
      const inline = Boolean(
        tile && tile.flags & (TileFlag.Inline | TileFlag.Phrasing)
      );
      for (const [i, k] of kids.entries()) {
        if (isElementNode(k)) {
          const ok = adopt(elements[idx], k, [...path, i], inline);
          idx += 1;
          if (!ok) return false;
        }
      }
      return idx === elements.length;
    };
    if (
      editable.children.length !== children.length ||
      !children.every((node, i) =>
        adopt(editable.children[i] as EditorDomElement, node, [i])
      )
    ) {
      mountAll(children, resolveKey, chunks);
      return;
    }
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);
    if (widgets) {
      children.forEach((node, i) =>
        syncHolesInSubtree(editable.children[i] as HTMLElement, node, widgets)
      );
    }
    emitHolesSynced(hadHoles || activeHoles.size > 0);
  };
  const onScroll = () => draw();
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
      const flags = dirtyFlags ?? SLOT_DIRTY_ALL;
      const el = getBlockElement(index);
      if (!el || pins.isPinned(index, 'composition')) return;
      patchElementInPlace(
        el,
        el.__edNode ?? at(index),
        node,
        [index],
        resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey),
        undefined,
        (flags & SLOT_DIRTY_ALL) !== 0,
        true,
        false
      );
      if (spacer) draw();
      else emitHolesSynced();
    },
    pinBlock: pins.pinBlock,
    reconcileRange: (
      start,
      prevEnd,
      nextEnd,
      nodes,
      list,
      resolveKey,
      track
    ) => {
      lastResolveKey = resolveKey;
      const oldCount = mountedCount;
      setSnapshot(nodes, list);
      let next = prevEnd;
      let s = start;
      let e = nextEnd;
      if (spacer) {
        s = 0;
        next = 0;
        e = 0;
      } else if (editable.children.length !== oldCount) {
        s = 0;
        next = editable.children.length;
        e = mountedCount;
      } else if (nextEnd !== prevEnd && kitHasPathDependentInject(getKit?.())) {
        next = oldCount;
        e = mountedCount;
      }
      draw(s, next, e, track);
      return true;
    },
    scrollTo: spacer
      ? (top) => {
          if (scroller) scroller.scrollTop = top;
          draw();
        }
      : undefined,
    setPrevSnapshot: setSnapshot,
    unpinBlock: pins.unpinBlock,
  };
}

function diffArraysRange(
  prev: readonly Descendant[],
  next: readonly Descendant[]
) {
  if (prev === next) return null;
  let start = 0;
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (start < prevEnd && start < nextEnd && prev[start] === next[start]) {
    start += 1;
  }
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev[prevEnd - 1] === next[nextEnd - 1]
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return start === prevEnd && start === nextEnd
    ? null
    : { nextEnd, prevEnd, start };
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
  const nextChunks = editor.read.chunks(root);
  const nextChildren = nextChunks ? null : editor.read.children(root);
  const blockAt = (i: number) => getChildAt(nextChunks, nextChildren, i);
  const allNext = () => nextChildren ?? editor.read.children(root);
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
    const len = nextChunks ? nextChunks.length : (nextChildren?.length ?? 0);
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
  const diff =
    prevChunks && nextChunks
      ? diffChunkedLists(prevChunks, nextChunks)
      : diffArraysRange(slotView.getPrevChildren?.() ?? [], allNext());
  if (!diff) return false;
  const { nextEnd, prevEnd, start } = diff;
  const oldSpan = prevEnd - start;
  const newSpan = nextEnd - start;
  if (
    oldSpan === 1 &&
    newSpan === 1 &&
    slotView.isPinned?.(start, 'composition')
  ) {
    slotView.setPrevSnapshot?.(nextChildren, nextChunks);
    deferComposingBlock?.(start);
    return false;
  }
  const refreshNeighbors = () => {
    if (
      !editor.kit.injects.some(
        ({ inject }) =>
          (inject as { nodeProps?: { dependsOnSiblings?: boolean } }).nodeProps
            ?.dependsOnSiblings
      )
    ) {
      return;
    }
    for (const index of [start - 1, nextEnd]) {
      const block =
        index >= 0 && !slotView.isPinned?.(index, 'composition')
          ? blockAt(index)
          : undefined;
      if (block) slotView.patchBlock(index, block, SLOT_DIRTY_ALL, resolveKey);
    }
  };
  if (slotView.reconcileRange) {
    const changed = slotView.reconcileRange(
      start,
      prevEnd,
      nextEnd,
      nextChildren,
      nextChunks,
      resolveKey,
      track
    );
    refreshNeighbors();
    return changed;
  }
  const single = oldSpan === 1 && newSpan === 1 ? blockAt(start) : undefined;
  if (single) slotView.patchBlock(start, single, 0, resolveKey);
  else {
    const inserted: Descendant[] = [];
    for (let i = start; i < nextEnd; i++) {
      const b = blockAt(i);
      if (b) inserted.push(b);
    }
    slotView.spliceBlocks?.(start, oldSpan, inserted, resolveKey);
    if (track) track.structural = true;
  }
  slotView.setPrevSnapshot?.(nextChildren, nextChunks);
  refreshNeighbors();
  return true;
}
