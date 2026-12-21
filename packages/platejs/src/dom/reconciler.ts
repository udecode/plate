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
  syncExtraEditorSpecAttrs,
  TileFlag,
} from './create-dom';
import {
  canRenderPlainText,
  createLeafDomNode,
  isPlainTextLeaf,
} from './create-leaf';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  clampOffset,
  isWidgetHost,
  isOutsideContent,
  isTextDOM,
  isTextHost,
  isZeroWidth,
  getSingleTextChild,
  syncAttr,
  ATTR_TYPE,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  ATTR_WIDGET_CONTENT,
  ATTR_DECORATED_BLOCK,
  ATTR_DECORATED_CONTENT,
  ATTR_FOREIGN,
  ATTR_WRAPPERS,
  ATTR_CE,
  getAttr,
  hasAttr,
  isElDom,
  isReparentedCellContent,
  isEditorElementHost,
  isDecorationChrome,
  collectTextNodesInSubtree,
} from './dom-tree';
import { estimateBlockHeight } from './height-map';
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
  type WidgetHoleInfo,
} from './types';

const KIT_INJECT_PATH_DEPENDENCE = new WeakMap<CompiledKit, boolean>();

function kitHasPathDependentInject(kit: CompiledKit | undefined): boolean {
  if (!kit || kit.injects.length === 0) return false;
  const cached = KIT_INJECT_PATH_DEPENDENCE.get(kit);
  if (cached !== undefined) return cached;
  const depends = kit.injects.some(({ inject }) => {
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
  return depends;
}

const TABLE_SECTIONS = new Set(['TBODY', 'TFOOT', 'THEAD']);

function safeRemoveNode(node: ChildNode | null | undefined): void {
  if (!node?.parentNode) return;
  const doc = node.ownerDocument;
  const active = doc?.activeElement;
  if (
    active instanceof HTMLElement &&
    active !== doc?.body &&
    active !== doc?.documentElement &&
    node.contains(active) &&
    !active.closest('[data-editor-external-text]')
  ) {
    try {
      active.blur();
    } catch {
      // Ignore blur errors on detached/inert nodes.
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

function findWidgetChild(el: HTMLElement, attr: string): HTMLElement | null {
  for (const child of el.children as unknown as Iterable<HTMLElement>) {
    if (getAttr(child, attr) === 'true') return child;
  }
  return null;
}

function getTableWidgetContentDOM(el: HTMLElement): HTMLElement | null {
  return el.tagName === 'TABLE'
    ? findWidgetChild(el, ATTR_WIDGET_CONTENT)
    : null;
}

function isReactOwnedNode(node: Node): boolean {
  return Object.keys(node).some((key) =>
    /^__react(Fiber|Props|InternalInstance)\$/.test(key)
  );
}

const isRootChrome = (el: Element) =>
  getAttr(el, 'data-editor-root-chrome-ignore') === 'true';

const isEditorChrome = (el: Element) =>
  isRootChrome(el) || hasAttr(el, 'data-node-selection-highlight');

function stripStrayWidgetPortalTextNodes(
  portalEl: HTMLElement,
  contentDOM: HTMLElement | null
): void {
  if (!contentDOM || !portalEl.contains(contentDOM)) return;
  for (
    let parent = contentDOM === portalEl ? portalEl : contentDOM.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const host =
      parent !== portalEl &&
      getAttr(parent, 'data-editor-content-host') === 'true';
    for (const child of Array.from(parent.childNodes)) {
      if (
        child === contentDOM ||
        (!host && !isTextDOM(child)) ||
        isReactOwnedNode(child) ||
        (child.nodeType === 1 && isEditorChrome(child as Element))
      ) {
        continue;
      }
      safeRemoveNode(child);
    }
    if (parent === portalEl) break;
  }
}

function stripStrayWidgetHostChildren(
  widgetEl: HTMLElement,
  portalEl: HTMLElement
): void {
  if (portalEl === widgetEl) return;
  for (const child of Array.from(widgetEl.childNodes)) {
    if (
      child.nodeType === 1 &&
      (child === portalEl ||
        getAttr(child as HTMLElement, ATTR_WIDGET_CONTENT) === 'true' ||
        isEditorChrome(child as Element) ||
        getTableWidgetContentDOM(child as HTMLElement) !== null)
    ) {
      continue;
    }
    safeRemoveNode(child);
  }
}

function styleVoidContentDOM(
  el: HTMLElement,
  readOnly: boolean,
  inline: boolean
) {
  const styles = {
    display: inline ? 'inline' : 'block',
    height: inline ? '' : '0px',
    overflow: inline ? '' : 'hidden',
    lineHeight: inline ? '' : '0',
    fontSize: inline ? '' : '0',
    caretColor: inline ? '' : 'transparent',
    color: 'transparent',
    outline: 'none',
    pointerEvents: 'none',
    ...(inline ? { width: '', verticalAlign: '' } : {}),
  };
  for (const [key, value] of Object.entries(styles)) {
    if (Reflect.get(el.style, key) !== value) Reflect.set(el.style, key, value);
  }
  syncAttr(el, ATTR_CE, inline || readOnly ? 'false' : null);
  syncAttr(el, 'data-editor-spacer', inline ? null : 'true');
  el.removeAttribute('aria-hidden');
}

function ensureVoidSpacer(
  isInline: boolean,
  readOnly: boolean,
  widgetEl: HTMLElement,
  portalEl: HTMLElement,
  existing: HTMLElement | null,
  modelNode: ElementNode,
  resolveKey: (node: Descendant) => NodeKey
): HTMLElement | null {
  const doc = widgetEl.ownerDocument;
  if (isInline) syncAttr(widgetEl, ATTR_CE, 'false');
  if (portalEl !== widgetEl) {
    syncAttr(portalEl, ATTR_CE, 'false');
    if (!isInline) {
      if (portalEl.style.display === 'contents') portalEl.style.display = '';
      if (!readOnly && getAttr(widgetEl, ATTR_CE) === 'false') {
        widgetEl.removeAttribute(ATTR_CE);
      }
    }
  }
  const contentEl = existing ?? doc.createElement(isInline ? 'span' : 'div');
  if (!existing) {
    contentEl.setAttribute(ATTR_WIDGET_CONTENT, 'true');
    widgetEl.appendChild(contentEl);
  }
  styleVoidContentDOM(contentEl, readOnly, isInline);
  const leaf = modelNode.children[0];
  let host = contentEl.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (!host) {
    host = createEmptyTextSpan(doc, { text: '' });
    contentEl.prepend(host);
  }
  if (
    !isInline &&
    !contentEl.lastElementChild?.hasAttribute('data-editor-slot')
  ) {
    // WebKit needs a selectable boundary beyond the non-editable decorator.
    const end = doc.createElement('span');
    end.setAttribute('data-editor-slot', 'end');
    end.setAttribute('aria-hidden', 'true');
    end.contentEditable = 'false';
    end.style.cssText =
      'display:inline-block;position:absolute;width:0;height:0;pointer-events:none';
    contentEl.append(end);
  }
  if (modelNode.children.length === 1 && isTextNode(leaf)) {
    syncAttr(host, ATTR_NODE_KEY, String(resolveKey(leaf)));
  }
  const zw = host.querySelector<HTMLElement>('[data-editor-zero-width]');
  if (zw) {
    if (zw.style.caretColor !== 'transparent') {
      zw.style.caretColor = 'transparent';
    }
    if (zw.style.userSelect !== 'text') {
      zw.style.userSelect = 'text';
      zw.style.setProperty('-webkit-user-select', 'text');
    }
  }
  return isInline ? null : contentEl;
}

function wrapTrailingSoftBreak(tn: Text, text: string) {
  const parent = tn.parentElement;
  if (!parent) return;
  if (getAttr(parent, 'data-editor-string') === 'true') {
    syncAttr(parent, 'data-editor-length', String(text.length));
    return;
  }
  const doc = tn.ownerDocument;
  const textSpan = doc.createElement('span');
  textSpan.setAttribute(ATTR_NODE, 'text');
  const stringSpan = doc.createElement('span');
  stringSpan.setAttribute('data-editor-string', 'true');
  stringSpan.setAttribute('data-editor-length', String(text.length));
  tn.before(textSpan);
  textSpan.appendChild(stringSpan);
  stringSpan.appendChild(tn);
}

const getChildAt = (
  chunks: ChunkedList<Descendant> | null,
  arr: readonly Descendant[] | null | undefined,
  i: number
): Descendant | undefined => (chunks ? chunkedGet(chunks, i) : arr?.[i]);

function pinBit(reason: SlotPinReason): number {
  return reason === 'composition' ? 1 : reason === 'selection' ? 2 : 4;
}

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
  const clearBit = (idx: number, bit: number) => {
    const next = (masks.get(idx) ?? 0) & ~bit;
    if (next === 0) masks.delete(idx);
    else masks.set(idx, next);
  };
  return {
    clearPins: (reason) => {
      const bit = pinBit(reason);
      for (const idx of masks.keys()) clearBit(idx, bit);
    },
    isPinned: (index, reason) =>
      ((masks.get(index) ?? 0) & pinBit(reason)) !== 0,
    masks,
    pinBlock: (index, reason) => {
      masks.set(index, (masks.get(index) ?? 0) | pinBit(reason));
    },
    unpinBlock: (index, reason) => clearBit(index, pinBit(reason)),
  };
}

function sameBlockProps(a: ElementNode, b: ElementNode): boolean {
  if (a.type !== b.type) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const k of aKeys) {
    if (k !== 'children' && a[k] !== b[k]) return false;
  }
  return true;
}

/** Computes the minimal single-span prefix, removal, and insertion diff between two strings. */
export function computeTextDiff(
  prev: string,
  next: string
): {
  readonly insert: string;
  readonly prefix: number;
  readonly remLen: number;
} {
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

function findReparentedContent(
  parent: HTMLElement,
  ownerWidgetEl?: HTMLElement
): HTMLElement | null {
  for (const sub of parent.children as unknown as Iterable<HTMLElement>) {
    if (
      isWidgetHost(sub) ||
      getAttr(sub, ATTR_DECORATED_CONTENT) === 'true' ||
      hasAttr(sub, 'data-editor-root') ||
      getAttr(sub, 'data-editor') === 'true'
    ) {
      continue;
    }
    if (getAttr(sub, ATTR_WIDGET_CONTENT) === 'true') {
      const logicalParent = (
        sub as { readonly __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent;
      if (ownerWidgetEl && logicalParent && logicalParent !== ownerWidgetEl) {
        const ownerKey = getAttr(ownerWidgetEl, ATTR_WIDGET_KEY);
        const logicalKey = getAttr(logicalParent, ATTR_WIDGET_KEY);
        if (!ownerKey || logicalKey !== ownerKey) {
          continue;
        }
      }
      return sub;
    }
    const nested = findReparentedContent(sub, ownerWidgetEl);
    if (nested) return nested;
  }
  return null;
}

function isLogicallyConnected(el: HTMLElement): boolean {
  let cur: HTMLElement | null | undefined = el;
  for (let depth = 0; cur && depth < 64; depth += 1) {
    if (cur.isConnected) return true;
    cur =
      cur.parentElement ??
      (cur as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent;
  }
  return false;
}

function extractWidgetContainers(widgetEl: EditorDomElement): {
  readonly contentDOM: HTMLElement | null;
  readonly portalEl: HTMLElement;
} {
  const portalEl = findWidgetChild(widgetEl, ATTR_WIDGET_PORTAL);
  let contentDOM = findWidgetChild(widgetEl, ATTR_WIDGET_CONTENT);
  if (!contentDOM) {
    for (const child of widgetEl.children) {
      contentDOM = getTableWidgetContentDOM(child as HTMLElement);
      if (contentDOM) break;
    }
  }
  if (!contentDOM) {
    const tracked = widgetEl.__edWidgetContent;
    if (
      tracked &&
      (widgetEl.contains(tracked) ||
        ((tracked as { readonly __edLogicalParent?: HTMLElement | null })
          .__edLogicalParent === widgetEl &&
          (tracked.isConnected ||
            (isLogicallyConnected(widgetEl) &&
              (Boolean((tracked as SlicedContentDOM).__edSliceState) ||
                (hasAttr(tracked, ATTR_WIDGET_CONTENT) &&
                  !hasAttr(widgetEl, 'data-editor-void')))))))
    ) {
      contentDOM = tracked;
    }
    if (!contentDOM && portalEl) {
      contentDOM = findReparentedContent(portalEl, widgetEl);
    }
  }
  if (contentDOM) {
    widgetEl.__edWidgetContent = contentDOM;
    (
      contentDOM as { __edLogicalParent?: HTMLElement | null }
    ).__edLogicalParent = widgetEl;
  }
  return { contentDOM, portalEl: portalEl ?? widgetEl };
}

function isIgnoredWrapperSibling(el: Element): boolean {
  return (
    el.tagName === 'COLGROUP' ||
    hasAttr(el, 'data-table-overlay') ||
    hasAttr(el, 'data-table-floating-toolbar') ||
    hasAttr(el, 'data-editor-ignore') ||
    isRootChrome(el)
  );
}

function findContent(
  parent: HTMLElement,
  wrapped: boolean
): HTMLElement | null {
  for (const child of parent.children as Iterable<HTMLElement>) {
    if (
      isEditorElementHost(child) ||
      (wrapped ? isIgnoredWrapperSibling(child) : isOutsideContent(child))
    ) {
      continue;
    }
    if (
      wrapped
        ? getAttr(child, 'data-dom-content') === 'true'
        : isReparentedCellContent(child)
    ) {
      return child;
    }
    const nested = findContent(child, wrapped);
    if (nested) return nested;
  }
  return null;
}

/** Returns the inner DOM element holding a rendered block or widget's direct children. */
export function getContentContainer(el: HTMLElement): HTMLElement {
  if (hasAttr(el, ATTR_DECORATED_BLOCK)) return el;
  if (isWidgetHost(el)) {
    const { contentDOM } = extractWidgetContainers(el);
    if (contentDOM) return contentDOM;
  }
  if (hasAttr(el, ATTR_WRAPPERS)) {
    const wrapped = findContent(el, true);
    if (wrapped) return wrapped;
  }
  if (el.tagName === 'TABLE') {
    for (const child of el.children as unknown as Iterable<HTMLElement>) {
      if (isIgnoredWrapperSibling(child)) continue;
      if (child.tagName === 'TBODY') return child;
      break;
    }
  }
  if (
    (el.tagName === 'TD' ||
      el.tagName === 'TH' ||
      getAttr(el, ATTR_TYPE) === 'td' ||
      getAttr(el, ATTR_TYPE) === 'th') &&
    isElDom(el) &&
    !isReparentedCellContent(el)
  ) {
    const reparented = findContent(el, false);
    if (reparented) return reparented;
  }
  return el;
}

/** Returns true when a DOM element is an internal structural wrapper belonging to its host node. */
export function isSelfHostWrapper(
  el: HTMLElement,
  hostEl?: HTMLElement
): boolean {
  if (TABLE_SECTIONS.has(el.tagName)) return true;
  const hostKey = hostEl && domKey(hostEl);
  return !!hostKey && domKey(el) === hostKey;
}

const domKey = (el: Element) =>
  getAttr(el, ATTR_NODE_KEY) ??
  getAttr(el, 'data-node-key') ??
  getAttr(el, ATTR_WIDGET_KEY);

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
      } else {
        if (seen === target) return child;
        seen += 1;
      }
    }
    return null;
  };
  return scan(container);
}

function createEmptyTextSpan(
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

function isNonLeafChromeNode(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const h = node as HTMLElement;
  return (
    isEditorElementHost(h) ||
    hasAttr(h, ATTR_WIDGET_PORTAL) ||
    hasAttr(h, 'data-editor-slot') ||
    isDecorationChrome(h) ||
    hasAttr(h, 'data-editor-placeholder') ||
    isEditorChrome(h) ||
    isReactOwnedNode(h)
  );
}

/** Ensures empty text siblings beside inline elements carry spacer nodes for caret placement. */
export function ensureMixedEmptyTextSpacers(
  el: HTMLElement,
  model: Descendant,
  key?: (node: Descendant) => NodeKey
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
      ensureMixedEmptyTextSpacers(element, node, key);
      child = element.nextSibling;
    } else {
      const end = elements[at] ?? null;
      while (child && child !== end && isNonLeafChromeNode(child)) {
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
    const widgetParts = isWidgetHost(curDom)
      ? extractWidgetContainers(curDom)
      : null;
    const container = widgetParts?.contentDOM ?? getContentContainer(curDom);
    let elemOrdinal = childIdx;
    if (curModel && isElementNode(curModel)) {
      elemOrdinal = 0;
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) elemOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    }
    const portalTarget =
      widgetParts &&
      widgetParts.portalEl !== curDom &&
      widgetParts.contentDOM &&
      (!widgetParts.contentDOM.isConnected ||
        widgetParts.contentDOM.style.display === 'none')
        ? widgetParts.portalEl
        : null;
    const first = portalTarget ?? container;
    const fallback = portalTarget ? container : widgetParts?.portalEl;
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
    if (blockEl.firstChild?.nodeType === 3) {
      return (blockEl.__edTextNode = blockEl.firstChild as globalThis.Text);
    }
    if (blockEl.firstChild?.nodeType === 1) {
      const wrapped = getWrappedPlainTextNode(
        blockEl.firstChild as HTMLElement
      );
      if (wrapped) return (blockEl.__edTextNode = wrapped);
    }
  }

  const descended = descendDomPath(blockEl, blockModel, leafPathInBlock, true);
  if (!descended) return null;
  const { dom: curDom, model: curModel } = descended;
  const ownTextNodes = collectOwnLeafTextNodes(getContentContainer(curDom));
  const leafIdx = leafPathInBlock.at(-1) ?? 0;

  if (curModel && isElementNode(curModel)) {
    const targetLeaf = curModel.children[leafIdx];
    if (
      !targetLeaf ||
      !isTextNode(targetLeaf) ||
      targetLeaf.text.length === 0
    ) {
      return null;
    }
    const nonZwTextNodes = ownTextNodes.filter(
      (tn) => !tn.parentElement || !isZeroWidth(tn.parentElement)
    );
    let textOrdinal = 0;
    for (let i = 0; i < leafIdx && i < curModel.children.length; i += 1) {
      const sibling = curModel.children[i];
      if (isTextNode(sibling) && sibling.text.length > 0) textOrdinal += 1;
    }
    return nonZwTextNodes[textOrdinal] ?? null;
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
  if (point.path.length === 0) return null;
  const blockIdx = point.path[0];
  const blockEl = slotView.getBlockElement(blockIdx);
  if (!blockEl) return null;
  const blockModel = getBlock
    ? (getBlock(blockIdx) ?? undefined)
    : children?.[blockIdx];
  const isDecoratedBlock = hasAttr(blockEl, ATTR_DECORATED_BLOCK);
  if (
    point.path.length === 2 &&
    !isDecoratedBlock &&
    point.path[1] === 0 &&
    blockEl.__edTextNode &&
    blockEl.contains(blockEl.__edTextNode)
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

const PRESERVED_TEXT_HOST_ATTRS = new Set([
  'data-editor-dom-sync',
  'data-editor-leaf',
  'data-editor-length',
  'data-editor-string',
  'data-editor-text-flow',
  'data-editor-text-flow-host',
]);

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
    if (!el.firstElementChild || el.firstElementChild.tagName !== 'SPAN') {
      return null;
    }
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

// Keep the live IME range when a string changes between wrapped and bare text.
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
    for (const name of [
      'left',
      'right',
      'position',
      'top',
      'transform',
      'inset-inline',
    ]) {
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
  const selector = `[${ATTR_NODE_KEY}="${key}"]`;
  const innerOwner =
    key &&
    (el.querySelector(
      `[${ATTR_WIDGET_PORTAL}] ${selector}:not([data-editor-node="text"])`
    ) ||
      el.parentElement?.closest(selector));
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
  // A mark portal owns its wrapper. Only its reparented leaf is ours to patch.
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
  if (!isElementNode(node)) return false;
  return (
    types.has(node.type) ||
    node.children.some((c) => subtreeContainsAnyType(c, types))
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

function walkWidgets(
  el: EditorDomElement,
  visit: (host: EditorDomElement, key: NodeKey) => HTMLElement | null
) {
  const key = getAttr(el, ATTR_WIDGET_KEY);
  const content = key ? visit(el, key) : el;
  if (
    !content ||
    hasAttr(el, ATTR_FOREIGN) ||
    hasAttr(el, ATTR_WIDGET_PORTAL)
  ) {
    return;
  }
  // A table cell can lend its children to a React slice without being a widget itself.
  const children = (content as SlicedContentDOM).__edSliceState
    ? collectContentDOMChildren(content)
    : content.children;
  for (const child of children) {
    walkWidgets(child as EditorDomElement, visit);
  }
}

/** Internal DOM reconciler interface for patching elements and syncing widget holes. */
export interface DomReconcilerCore {
  readonly activeHoles: Map<NodeKey, WidgetHoleInfo>;
  readonly clearHoles: () => boolean;
  readonly emitHolesSynced: (force?: boolean) => void;
  readonly hasActiveWidgets: () => boolean;
  readonly cursor: (
    parent: HTMLElement,
    track?: DOMSyncTrack,
    first?: ChildNode | null,
    end?: ChildNode | null
  ) => ChildPatch;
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
  readonly removeHolesInSubtree: (
    rootEl: HTMLElement,
    preservePortals?: boolean
  ) => boolean;
  readonly syncHolesInSubtree: (
    rootEl: HTMLElement,
    modelNode: Descendant,
    resolveKey: (n: Descendant) => NodeKey
  ) => boolean;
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
  const activeHoles = new Map<NodeKey, WidgetHoleInfo>();
  const portalCache = new Map<NodeKey, HTMLElement>();
  let holesDirtyInPass = false;

  const hasActiveWidgets = () =>
    !!widgetHooks && widgetHooks.widgetTypes?.()?.size !== 0;

  const emitHolesSynced = (force = false): void => {
    for (const key of portalCache.keys()) {
      if (activeHoles.delete(key)) {
        widgetHooks?.onHoleRemoved?.(key);
        holesDirtyInPass = true;
      }
    }
    portalCache.clear();
    if (!force && !holesDirtyInPass) return;
    holesDirtyInPass = false;
    widgetHooks?.onSyncHoles?.(activeHoles);
  };

  const clearHoles = (): boolean => {
    const hadHoles = activeHoles.size > 0;
    for (const k of activeHoles.keys()) widgetHooks?.onHoleRemoved?.(k);
    activeHoles.clear();
    portalCache.clear();
    return hadHoles;
  };

  const syncHolesInSubtree = (
    rootEl: HTMLElement,
    modelNode: Descendant,
    resolveKey: (n: Descendant) => NodeKey
  ): boolean => {
    if (!hasActiveWidgets()) return false;
    if (
      isElementNode(modelNode) &&
      !hasAttr(rootEl, ATTR_WIDGET_KEY) &&
      modelNode.children.every(isTextNode)
    ) {
      return false;
    }
    let changed = false;
    walkWidgets(rootEl, (el, key) => {
      const matched = el.__edNode;
      if (!matched || !isElementNode(matched)) return el;
      const extracted = extractWidgetContainers(el);
      const { portalEl } = extracted;
      stripStrayWidgetHostChildren(el, portalEl);
      const prevHole = activeHoles.get(key);
      const cachedPortal =
        portalCache.get(key) ??
        (prevHole &&
        prevHole.container !== portalEl &&
        !el.contains(prevHole.container)
          ? prevHole.container
          : undefined);
      let { contentDOM } = extracted;
      if (!contentDOM && cachedPortal && cachedPortal !== portalEl) {
        contentDOM = findReparentedContent(cachedPortal, el);
      }
      if (hasAttr(el, 'data-editor-void')) {
        contentDOM = ensureVoidSpacer(
          getSchema()?.isInline(matched.type) ?? false,
          isReadOnly(),
          el,
          portalEl,
          contentDOM,
          matched,
          resolveKey
        );
      } else if (contentDOM) {
        if (isReadOnly()) syncAttr(contentDOM, ATTR_CE, 'false');
        else if (
          getAttr(contentDOM, ATTR_CE) === 'false' ||
          hasAttr(contentDOM, 'data-editor-spacer')
        ) {
          contentDOM.removeAttribute(ATTR_CE);
        }
        (
          contentDOM as { __edLogicalParent?: HTMLElement | null }
        ).__edLogicalParent = el;
        el.__edWidgetContent = contentDOM;
      }
      let activePortal = portalEl;
      if (
        cachedPortal &&
        cachedPortal !== portalEl &&
        !hasAttr(cachedPortal, 'data-widget-static')
      ) {
        if (contentDOM) {
          const oldContent = findReparentedContent(cachedPortal, el);
          if (oldContent && oldContent !== contentDOM) {
            oldContent.replaceWith(contentDOM);
          }
        }
        portalEl.replaceWith(cachedPortal);
        activePortal = cachedPortal;
      }
      if (activePortal !== el) {
        stripStrayWidgetPortalTextNodes(activePortal, contentDOM);
        (
          activePortal as { __edLogicalParent?: HTMLElement | null }
        ).__edLogicalParent = el;
      }
      portalCache.delete(key);
      const hole: WidgetHoleInfo = {
        container: activePortal,
        contentDOM,
        key,
        node: matched,
      };
      if (
        !prevHole ||
        prevHole.container !== activePortal ||
        prevHole.contentDOM !== contentDOM ||
        prevHole.node !== matched
      ) {
        activeHoles.set(key, hole);
        (prevHole ? widgetHooks?.onHoleUpdated : widgetHooks?.onHoleAdded)?.(
          hole
        );
        changed = true;
      }
      return contentDOM && matched.children.some(isElementNode)
        ? contentDOM
        : null;
    });
    if (changed) holesDirtyInPass = true;
    return changed;
  };

  const removeHolesInSubtree = (
    rootEl: HTMLElement,
    preservePortals = false
  ): boolean => {
    if (activeHoles.size === 0) return false;
    let changed = false;
    walkWidgets(rootEl, (el, key) => {
      const hole = activeHoles.get(key);
      const { contentDOM } = extractWidgetContainers(el);
      // A cross-block move may already have transferred the live portal.
      if (hole && rootEl.contains(hole.container)) {
        if (preservePortals) {
          portalCache.set(key, hole.container);
        } else {
          activeHoles.delete(key);
          portalCache.delete(key);
          widgetHooks?.onHoleRemoved?.(key);
          changed = true;
        }
      }
      return contentDOM;
    });
    if (changed) holesDirtyInPass = true;
    return changed;
  };

  // Keep the portal alive until all destinations have been patched. A widget
  // can leave one parent and enter another in the same commit.
  const detach = (child: ChildNode, track?: DOMSyncTrack) => {
    if (child.nodeType === 1) removeHolesInSubtree(child as HTMLElement, true);
    if (track) {
      track.structural = true;
      if (track.node && child.contains(track.node)) track.written = true;
    }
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
      // React rows share the editor attributes of model rows, but not their binding.
      while (
        child &&
        child !== end &&
        !(child as EditorDomElement).__edNode &&
        isNonLeafChromeNode(child)
      ) {
        child = child.nextSibling;
      }
    };
    return {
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
        if (track) {
          track.structural = true;
          if (track.node && part.contains(track.node)) track.written = true;
        }
        if (part.parentNode === parent && parent.moveBefore) {
          parent.moveBefore(part, child);
        } else if (child) child.before(part);
        else parent.append(part);
      },
      finish() {
        skipChrome();
        while (child && child !== end) {
          const next = child.nextSibling;
          detach(child, track);
          child = next;
          skipChrome();
        }
      },
    };
  }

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
    const result = createBlockElement(
      doc,
      node,
      top ? path[0] : undefined,
      domSpec,
      widgetHooks,
      resolveKey,
      getSchema(),
      kit,
      path,
      isReadOnly(),
      insideInline,
      editor,
      {
        current: domEl,
        refresh,
        open(el, shell, content, model) {
          const target: SlicedContentDOM = getContentContainer(el);
          // Chromium can replace even the portal's content host with a bare break on IME cancellation.
          if (
            refresh &&
            model.children.length === 1 &&
            isTextNode(model.children[0]) &&
            !model.children[0].text &&
            (target.querySelector(':scope > br') ||
              (!target.isConnected &&
                el.querySelector('[data-editor-node="element"] > br')))
          ) {
            if (!target.isConnected) removeHolesInSubtree(el);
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
            // Void content is a selection spacer maintained by the hole owner.
            return { take: () => undefined, place: () => {}, finish: () => {} };
          }
          const slices = target.__edSliceState;
          if (slices) {
            const order: HTMLElement[] = [];
            const previous = new Map(
              slices.ordered.map((item: EditorDomElement) => [
                item.__edKey,
                item,
              ])
            );
            return {
              take: (key) => previous.get(key),
              place(child) {
                order.push(child as HTMLElement);
                previous.delete((child as EditorDomElement).__edKey);
              },
              finish() {
                for (const old of previous.values()) detach(old, track);
                slices.ordered = order;
                slices.reslice();
              },
            };
          }
          return cursor(target, track);
        },
      }
    );
    if (result !== domEl) {
      domEl.before(result);
      detach(domEl, track);
    }
    syncHolesInSubtree(result, node, resolveKey);
    return result;
  };

  return {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    hasActiveWidgets,
    patchElementInPlace,
    cursor,
    removeHolesInSubtree,
    syncHolesInSubtree,
  };
}

/**
 * Patch the changed root range or the visible window using the same keyed cursor as nested content.
 */
export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getSchema: () => CompiledSchema | undefined = () => undefined,
  getKit: () => CompiledKit | undefined = () => undefined,
  isReadOnly: () => boolean = () => false,
  editor?: Editor,
  options?: MountOptions
): MountedBlockSlotView {
  const {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    hasActiveWidgets,
    patchElementInPlace,
    cursor,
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

  const setSnapshot = (
    children: readonly Descendant[] | null | undefined,
    chunks: ChunkedList<Descendant> | null | undefined
  ) => {
    prevChunks = chunks ?? null;
    prevChildren = prevChunks ? [] : (children ?? prevChildren);
    mountedCount = prevChunks
      ? prevChunks.length
      : (children?.length ?? mountedCount);
    if (spacer) {
      for (let i = 0; i < mountedCount; i++) {
        const node = at(i);
        offsets[i + 1] =
          offsets[i] +
          Math.max(
            1,
            options?.estimatedBlockSize ??
              (node ? estimateBlockHeight(node) : 32)
          );
      }
      spacer.style.height = `${offsets[mountedCount]}px`;
    }
  };

  const doc = editable.ownerDocument;
  const spacer = options?.virtualize ? doc.createElement('div') : null;
  spacer?.setAttribute('data-virtual-spacer', 'true');
  const offsets = [0];
  const mounted = new Map<number, EditorDomElement>();
  let scroller: HTMLElement | null = null;
  let changed: (() => void) | undefined;
  const { position } = editable.style;
  const at = (index: number) => getChildAt(prevChunks, prevChildren, index);
  const positionRow = (el: EditorDomElement, index: number) => {
    el.style.position = 'absolute';
    el.style.top = '0';
    el.style.insetInline = '0';
    el.style.transform = `translateY(${offsets[index]}px)`;
    el.setAttribute('data-virtual-slot', 'true');
    mounted.set(index, el);
  };
  const tracked = (el: Element) =>
    !isRootChrome(el) &&
    ((el as EditorDomElement).__edKey != null || isEditorElementHost(el));
  const getBlockElement = (i: number): EditorDomElement | null => {
    if (spacer) return mounted.get(i) ?? null;
    if (i < 0 || i >= mountedCount) return null;
    const kids = editable.children;
    const list =
      kids.length === mountedCount && tracked(kids[i])
        ? kids
        : Array.from(kids).filter(tracked);
    const el = (list.length ? list : kids)[i] as EditorDomElement | undefined;
    if (!el) return null;
    el.__edBlockIdx = i;
    return el;
  };
  const draw = (
    startIndex = 0,
    prevEnd = mountedCount,
    endIndex = mountedCount,
    track?: DOMSyncTrack
  ) => {
    let indices: number[] | undefined;
    const resolveKey = lastResolveKey;
    if (spacer) {
      const top = scroller?.scrollTop ?? 0;
      const bottom =
        top + (options?.viewportHeightPx || scroller?.clientHeight || 600);
      const overscan = Math.max(0, options?.overscan ?? 8);
      let i = 0;
      while (i < mountedCount && offsets[i + 1] <= top) i += 1;
      const from = Math.max(0, i - overscan);
      while (i < mountedCount && offsets[i] < bottom) i += 1;
      const visible = new Set(pins.masks.keys());
      for (let j = from; j < Math.min(mountedCount, i + overscan); j++) {
        visible.add(j);
      }
      indices = [...visible].sort((a, b) => a - b);
      mounted.clear();
    }
    const start = indices ? 0 : startIndex;
    const nextEnd = indices?.length ?? endIndex;
    const first = spacer
      ? spacer.nextSibling
      : start === 0
        ? editable.firstChild
        : (editable.children[start] ?? null);
    const end = spacer ? null : (editable.children[prevEnd] ?? null);
    const range = cursor(editable, track, first, end);
    for (let n = start; n < nextEnd; n++) {
      const i = indices?.[n] ?? n;
      const node = at(i);
      if (!node) continue;
      const old = resolveKey && range.take(resolveKey(node));
      let el: EditorDomElement;
      if (old && resolveKey) {
        el = pins.isPinned(i, 'composition')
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
            );
      } else {
        el = createBlockElement(
          doc,
          node,
          i,
          domSpec,
          widgetHooks,
          resolveKey,
          getSchema(),
          getKit(),
          [i],
          isReadOnly(),
          false,
          editor
        );
      }
      range.place(el);
      if (!old && resolveKey) syncHolesInSubtree(el, node, resolveKey);
      if (spacer) positionRow(el, i);
    }
    range.finish();
    emitHolesSynced();
  };
  const scroll = () => {
    draw();
    changed?.();
  };
  const mountAll: MountedBlockSlotView['mountAll'] = (
    children,
    resolveKey,
    chunks
  ) => {
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);
    if (spacer) editable.replaceChildren(spacer);
    else editable.replaceChildren();
    draw();
    if (hadHoles && !activeHoles.size) emitHolesSynced(true);
  };
  const adoptAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const widgets = hasActiveWidgets() && resolveKey;
    const kit = getKit();
    const schema = getSchema();
    const readOnly = isReadOnly();
    // SSR keys belong to a different editor. Verify model order before publishing holes.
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
        kit?.injects.length || domSpec?.element || widgets
          ? resolveTile(
              node,
              path,
              domSpec,
              kit,
              schema,
              widgetHooks,
              insideInline,
              readOnly,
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
        if (
          widget &&
          extractWidgetContainers(el).portalEl.querySelector(
            `[${ATTR_NODE_KEY}="${key}"]:not([data-editor-node="text"])`
          )
        ) {
          el.removeAttribute(ATTR_NODE_KEY);
          el.removeAttribute(ATTR_NODE);
          el.removeAttribute('data-node-key');
        } else syncAttr(el, ATTR_NODE_KEY, key);
      }
      if (tile) syncExtraEditorSpecAttrs(el, tile.spec, node);
      const kids = node.children;
      const last = kids.findLast((k) => !isTextNode(k) || k.text);
      if (last && isTextNode(last) && last.text.endsWith('\n')) {
        const tn = collectOwnLeafTextNodes(el).at(-1);
        if (tn) {
          if (tn.data === last.text) tn.appendData('\n');
          wrapTrailingSoftBreak(tn, last.text);
        }
      }
      if (!kids.some(isElementNode)) return true;
      if (kids.some((k) => isTextNode(k) && !k.text)) {
        ensureMixedEmptyTextSpacers(el, node, resolveKey);
      }
      const elements = collectDirectChildElements(getContentContainer(el), el);
      let index = 0;
      const inline = Boolean(
        tile && tile.flags & (TileFlag.Inline | TileFlag.Phrasing)
      );
      for (let i = 0; i < kids.length; i++) {
        if (!isElementNode(kids[i])) continue;
        if (!adopt(elements[index], kids[i], [...path, i], inline)) {
          return false;
        }
        index += 1;
      }
      return index === elements.length;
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

  const reconcileRange: NonNullable<MountedBlockSlotView['reconcileRange']> = (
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
    if (!spacer && editable.children.length !== oldCount) {
      draw(0, editable.children.length, mountedCount, track);
    } else if (
      !spacer &&
      nextEnd !== prevEnd &&
      kitHasPathDependentInject(getKit())
    ) {
      draw(start, oldCount, mountedCount, track);
    } else draw(start, prevEnd, nextEnd, track);
    return true;
  };

  const patchBlock = (
    index: number,
    node: Descendant,
    dirtyFlags = SLOT_DIRTY_ALL,
    resolveKey?: (n: Descendant) => NodeKey
  ) => {
    const el = getBlockElement(index);
    if (!el || pins.isPinned(index, 'composition')) return;
    const result = patchElementInPlace(
      el,
      el.__edNode ?? at(index),
      node,
      [index],
      resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey),
      undefined,
      (dirtyFlags & SLOT_DIRTY_ALL) !== 0,
      true,
      false
    );
    if (spacer) positionRow(result, index);
    emitHolesSynced();
  };

  return {
    adoptAll,
    attach(_, target) {
      if (!spacer) return;
      scroller = target ?? editable;
      editable.style.position = 'relative';
      scroller.addEventListener('scroll', scroll, { passive: true });
    },
    onViewportChange(fn) {
      changed = fn;
      return () => {
        changed = undefined;
      };
    },
    getMountedBlockIndices: spacer ? () => mounted.keys() : undefined,
    scrollTo: spacer
      ? (top) => {
          if (scroller) scroller.scrollTop = top;
          scroll();
        }
      : undefined,
    clearPins: pins.clearPins,
    destroy: () => {
      scroller?.removeEventListener('scroll', scroll);
      if (spacer) editable.style.position = position;
      mounted.clear();
      clearHoles();
      pins.masks.clear();
      prevChildren = [];
      prevChunks = null;
    },
    getActiveHoles: () => activeHoles,
    getBlockElement,
    getMountedCount: () => (spacer ? mounted.size : mountedCount),
    getPrevChildren: () =>
      prevChunks ? chunkedToArray(prevChunks) : prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount: () => mountedCount,
    isPinned: pins.isPinned,
    isVirtualized: !!spacer,
    mountAll,
    patchBlock,
    pinBlock: pins.pinBlock,
    reconcileRange,
    setPrevSnapshot: setSnapshot,
    unpinBlock: pins.unpinBlock,
  };
}

function diffArraysRange(
  prev: readonly Descendant[],
  next: readonly Descendant[]
): {
  readonly nextEnd: number;
  readonly prevEnd: number;
  readonly start: number;
} | null {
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

  if (commit.sessionSwapped) {
    slotView.mountAll(
      nextChildren ?? editor.read.children(root),
      resolveKey,
      nextChunks
    );
    return true;
  }

  if (commit.kitChanged) {
    const { affectedNodeTypes, hasNewLeafSpecs } = commit.kitChanged;
    if (affectedNodeTypes.length === 0 && !hasNewLeafSpecs) return false;
    const typeSet = new Set(affectedNodeTypes);
    const kitDirtyFlags = hasNewLeafSpecs
      ? SLOT_DIRTY_ALL
      : SLOT_DIRTY_ALL & ~SLOT_DIRTY_MARKS;
    let patchedAny = false;
    const patchIfAffected = (i: number) => {
      const block = getChildAt(nextChunks, nextChildren, i);
      if (
        block &&
        (hasNewLeafSpecs || subtreeContainsAnyType(block, typeSet))
      ) {
        slotView.patchBlock(i, block, kitDirtyFlags, resolveKey);
        patchedAny = true;
      }
    };
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        patchIfAffected(i);
      }
    } else {
      const total = nextChunks
        ? nextChunks.length
        : (nextChildren?.length ?? 0);
      for (let i = 0; i < total; i += 1) patchIfAffected(i);
    }
    return patchedAny;
  }

  const prevChunks = slotView.getPrevChunks?.() ?? null;
  const diff =
    prevChunks && nextChunks
      ? diffChunkedLists(prevChunks, nextChunks)
      : diffArraysRange(
          slotView.getPrevChildren?.() ?? [],
          nextChildren ?? editor.read.children(root)
        );
  if (!diff) return false;

  const { nextEnd, prevEnd, start } = diff;
  if (
    prevEnd - start === 1 &&
    nextEnd - start === 1 &&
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
      if (index < 0 || slotView.isPinned?.(index, 'composition')) continue;
      const block = getChildAt(nextChunks, nextChildren, index);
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

  // Virtualized slotView fallback
  const oldSpan = prevEnd - start;
  const single =
    oldSpan === 1 && nextEnd - start === 1
      ? getChildAt(nextChunks, nextChildren, start)
      : undefined;
  if (single) {
    slotView.patchBlock(start, single, 0, resolveKey);
  } else {
    const inserted: Descendant[] = [];
    for (let i = start; i < nextEnd; i += 1) {
      const b = getChildAt(nextChunks, nextChildren, i);
      if (b) inserted.push(b);
    }
    slotView.spliceBlocks?.(start, oldSpan, inserted, resolveKey);
    if (track) track.structural = true;
  }
  slotView.setPrevSnapshot?.(nextChildren, nextChunks);
  refreshNeighbors();
  return true;
}
