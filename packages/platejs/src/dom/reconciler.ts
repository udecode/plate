import {
  applyKitInjectsToSpec,
  type ChunkedList,
  type Commit,
  type CompiledKit,
  type CompiledSchema,
  chunkedGet,
  chunkedToArray,
  defaultElementSpec,
  type Descendant,
  diffChunkedLists,
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  type Editor,
  type ElementNode,
  INLINE_CONTENT_TAGS,
  isElementNode,
  isProtectedEditorAttr,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  renderLeafToHtml,
  resolveSanitizedAttrs,
  sanitizeTag,
  type TextNode,
  VOID_TAGS,
} from '../core';
import {
  createBlockElementFromHtml,
  hydrateNewBlockElement,
  parseHtmlElements,
  renderNodeHtml,
  renderNodesBatchHtml,
} from './html-render';
import {
  type DOMSpec,
  type DOMSyncTrack,
  type EditorDomElement,
  type MountedBlockSlotView,
  SLOT_DIRTY_ALL,
  SLOT_DIRTY_MARKS,
  type SlotPinReason,
  type WidgetHoleHooks,
  type WidgetHoleInfo,
} from './types';

const ATTR_NODE = 'data-editor-node';
const ATTR_NODE_KEY = 'data-editor-node-key';
const ATTR_WIDGET = 'data-editor-widget';
const ATTR_TYPE = 'data-node-type';
const ATTR_WIDGET_KEY = 'data-widget-key';
const ATTR_WIDGET_PORTAL = 'data-widget-portal';
const ATTR_WIDGET_CONTENT = 'data-widget-content';
const ATTR_DECORATED_BLOCK = 'data-editor-decorated-block';
const ATTR_DECORATED_CONTENT = 'data-editor-decorated-content';
const ATTR_LEAF_SLICE = 'data-editor-leaf-slice';
const ATTR_LEAF_REL_PATH = 'data-editor-leaf-rel-path';
const ATTR_DECORATION_WIDGET = 'data-editor-decoration-widget';
const ATTR_DECORATION_REPLACE = 'data-editor-decoration-replace';
const ATTR_FOREIGN = 'data-foreign-surface';
const ATTR_WRAPPERS = 'data-dom-wrappers';
const ATTR_CE = 'contenteditable';
const ATTR_ALIGN = 'data-align';

const KIT_INJECT_PATH_DEPENDENCE = new WeakMap<CompiledKit, boolean>();

function kitHasPathDependentInject(kit: CompiledKit | undefined): boolean {
  if (!kit || kit.injects.length === 0) return false;
  const cached = KIT_INJECT_PATH_DEPENDENCE.get(kit);
  if (cached !== undefined) return cached;
  let depends = false;
  for (const entry of kit.injects) {
    const injectObj = entry.inject as {
      readonly dependsOnPath?: boolean;
      readonly nodeProps?:
        | { readonly dependsOnPath?: boolean }
        | ((...args: unknown[]) => unknown);
    };
    if (
      injectObj.dependsOnPath === true ||
      (typeof injectObj.nodeProps === 'object' &&
        injectObj.nodeProps !== null &&
        injectObj.nodeProps.dependsOnPath === true)
    ) {
      depends = true;
      break;
    }
  }
  KIT_INJECT_PATH_DEPENDENCE.set(kit, depends);
  return depends;
}

const STANDARD_MARK_TAGS: Record<string, string> = {
  bold: 'STRONG',
  code: 'CODE',
  highlight: 'MARK',
  italic: 'EM',
  strikethrough: 'S',
  subscript: 'SUB',
  superscript: 'SUP',
  underline: 'U',
};

const ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify']);
const TABLE_SECTIONS = new Set(['TBODY', 'TFOOT', 'THEAD']);

const renderedLeafDomText = (
  text: string,
  isTrailingBlockLeaf: boolean
): string => (isTrailingBlockLeaf && text.endsWith('\n') ? `${text}\n` : text);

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

function getTableWidgetContentDOM(el: HTMLElement): HTMLElement | null {
  if (el.tagName !== 'TABLE') return null;
  const first = el.firstElementChild as HTMLElement | null;
  if (first && getAttr(first, ATTR_WIDGET_CONTENT) === 'true') return first;
  for (const sub of el.children as unknown as Iterable<HTMLElement>) {
    if (getAttr(sub, ATTR_WIDGET_CONTENT) === 'true') return sub;
  }
  return null;
}

function isReactOwnedNode(node: Node): boolean {
  for (const key of Object.keys(node)) {
    if (
      key.startsWith('__reactFiber$') ||
      key.startsWith('__reactProps$') ||
      key.startsWith('__reactInternalInstance$')
    ) {
      return true;
    }
  }
  return false;
}

function stripStrayWidgetPortalTextNodes(
  widgetEl: HTMLElement,
  portalEl: HTMLElement,
  contentDOM: HTMLElement | null
): void {
  if (
    portalEl === widgetEl ||
    !contentDOM ||
    !portalEl.contains(contentDOM) ||
    hasAttr(widgetEl, 'data-editor-void')
  ) {
    return;
  }
  for (const child of Array.from(portalEl.childNodes)) {
    if (child.nodeType === 3 && !isReactOwnedNode(child)) {
      safeRemoveNode(child);
    }
  }
  let cur: HTMLElement | null = contentDOM.parentElement;
  while (cur && cur !== portalEl) {
    if (getAttr(cur, 'data-editor-content-host') === 'true') {
      for (const child of Array.from(cur.childNodes)) {
        if (
          child !== contentDOM &&
          !isReactOwnedNode(child) &&
          !(
            child.nodeType === 1 &&
            (getAttr(child as HTMLElement, 'data-editor-root-chrome-ignore') ===
              'true' ||
              hasAttr(child as HTMLElement, 'data-node-selection-highlight'))
          )
        ) {
          safeRemoveNode(child);
        }
      }
    } else {
      for (const child of Array.from(cur.childNodes)) {
        if (child.nodeType === 3 && !isReactOwnedNode(child)) {
          safeRemoveNode(child);
        }
      }
    }
    cur = cur.parentElement;
  }
}

function stripStrayWidgetHostChildren(widgetEl: HTMLElement): void {
  let portalEl: HTMLElement | null = null;
  for (const sub of widgetEl.children as unknown as Iterable<HTMLElement>) {
    if (getAttr(sub, ATTR_WIDGET_PORTAL) === 'true') {
      portalEl = sub;
      break;
    }
  }
  if (!portalEl) return;
  for (const child of Array.from(widgetEl.childNodes)) {
    if (
      child.nodeType === 1 &&
      (getAttr(child as HTMLElement, ATTR_WIDGET_PORTAL) === 'true' ||
        getAttr(child as HTMLElement, ATTR_WIDGET_CONTENT) === 'true' ||
        getAttr(child as HTMLElement, 'data-editor-root-chrome-ignore') ===
          'true' ||
        getAttr(child as HTMLElement, 'data-node-selection-highlight') ===
          'true' ||
        getTableWidgetContentDOM(child as HTMLElement) !== null)
    ) {
      continue;
    }
    safeRemoveNode(child);
  }
  if (!hasAttr(widgetEl, 'data-editor-void')) {
    const contentDOM =
      (widgetEl as { readonly __edWidgetContent?: HTMLElement | null })
        .__edWidgetContent ?? findReparentedContent(portalEl, widgetEl);
    stripStrayWidgetPortalTextNodes(widgetEl, portalEl, contentDOM);
  }
}

function styleVoidContentDOM(
  contentEl: HTMLElement,
  readOnly: boolean,
  isInline: boolean
): void {
  if (isInline) {
    if (contentEl.style.display !== 'inline') {
      contentEl.style.display = 'inline';
    }
    if (contentEl.style.width) contentEl.style.width = '';
    if (contentEl.style.height) contentEl.style.height = '';
    if (contentEl.style.overflow) contentEl.style.overflow = '';
    if (contentEl.style.lineHeight) contentEl.style.lineHeight = '';
    if (contentEl.style.fontSize) contentEl.style.fontSize = '';
    if (contentEl.style.verticalAlign) contentEl.style.verticalAlign = '';
    if (contentEl.style.color !== 'transparent') {
      contentEl.style.color = 'transparent';
    }
    if (contentEl.style.outline !== 'none') {
      contentEl.style.outline = 'none';
    }
    if (contentEl.style.pointerEvents !== 'none') {
      contentEl.style.pointerEvents = 'none';
    }
    setAttrIfChanged(contentEl, ATTR_CE, 'false');
    if (hasAttr(contentEl, 'aria-hidden')) {
      contentEl.removeAttribute('aria-hidden');
    }
    if (hasAttr(contentEl, 'data-editor-spacer')) {
      contentEl.removeAttribute('data-editor-spacer');
    }
    return;
  }
  if (contentEl.style.display !== 'block') {
    contentEl.style.display = 'block';
  }
  if (contentEl.style.height !== '0px') {
    contentEl.style.height = '0px';
    contentEl.style.overflow = 'hidden';
    contentEl.style.lineHeight = '0';
    contentEl.style.fontSize = '0';
    contentEl.style.color = 'transparent';
    contentEl.style.caretColor = 'transparent';
    contentEl.style.outline = 'none';
    contentEl.style.pointerEvents = 'none';
  } else if (contentEl.style.caretColor !== 'transparent') {
    contentEl.style.caretColor = 'transparent';
  }
  if (readOnly) {
    setAttrIfChanged(contentEl, ATTR_CE, 'false');
  } else if (hasAttr(contentEl, ATTR_CE)) {
    contentEl.removeAttribute(ATTR_CE);
  }
  if (hasAttr(contentEl, 'aria-hidden')) {
    contentEl.removeAttribute('aria-hidden');
  }
  setAttrIfChanged(contentEl, 'data-editor-spacer', 'true');
}

function ensureVoidContentDOM(
  doc: Document,
  activeSchema: CompiledSchema | undefined,
  readOnly: boolean,
  widgetEl: HTMLElement,
  modelNode: ElementNode,
  existingContentDOM: HTMLElement | null,
  resolveKey?: (node: Descendant) => NodeKey
): HTMLElement | null {
  if (!activeSchema?.isVoid(modelNode.type)) {
    return existingContentDOM;
  }
  const isInline = activeSchema.isInline(modelNode.type);
  if (isInline) {
    setAttrIfChanged(widgetEl, ATTR_CE, 'false');
  }
  let contentEl =
    existingContentDOM &&
    existingContentDOM.closest('[data-editor-root]') ===
      widgetEl.closest('[data-editor-root]')
      ? existingContentDOM
      : null;
  if (!contentEl) {
    contentEl = doc.createElement(isInline ? 'span' : 'div');
    contentEl.setAttribute(ATTR_WIDGET_CONTENT, 'true');
    widgetEl.appendChild(contentEl);
    (widgetEl as { __edWidgetContent?: HTMLElement | null }).__edWidgetContent =
      contentEl;
    (
      contentEl as { __edLogicalParent?: HTMLElement | null }
    ).__edLogicalParent = widgetEl;
  }
  styleVoidContentDOM(contentEl, readOnly, isInline);
  const leaf =
    modelNode.children.length === 1 && isTextNode(modelNode.children[0])
      ? modelNode.children[0]
      : null;
  const leafKeyStr = leaf && resolveKey ? String(resolveKey(leaf)) : '';
  let voidTextHost = contentEl.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (!voidTextHost) {
    voidTextHost = doc.createElement('span');
    voidTextHost.setAttribute(ATTR_NODE, 'text');
    if (leafKeyStr) voidTextHost.setAttribute(ATTR_NODE_KEY, leafKeyStr);
    const zw = doc.createElement('span');
    zw.setAttribute('data-editor-zero-width', 'z');
    zw.style.caretColor = 'transparent';
    zw.style.userSelect = 'text';
    zw.style.setProperty('-webkit-user-select', 'text');
    zw.textContent = '\uFEFF';
    voidTextHost.appendChild(zw);
    contentEl.appendChild(voidTextHost);
  } else {
    if (leafKeyStr) {
      setAttrIfChanged(voidTextHost, ATTR_NODE_KEY, leafKeyStr);
    }
    const existingZw = voidTextHost.querySelector<HTMLElement>(
      '[data-editor-zero-width]'
    );
    if (existingZw) {
      if (existingZw.style.caretColor !== 'transparent') {
        existingZw.style.caretColor = 'transparent';
      }
      if (existingZw.style.userSelect !== 'text') {
        existingZw.style.userSelect = 'text';
        existingZw.style.setProperty('-webkit-user-select', 'text');
      }
    }
  }
  return contentEl;
}

function normalizeBlockVoidPortal(
  activeSchema: CompiledSchema | undefined,
  modelNode: ElementNode,
  portalEl: HTMLElement,
  widgetEl: HTMLElement,
  readOnly = false
): void {
  if (portalEl !== widgetEl && activeSchema?.isVoid(modelNode.type)) {
    const isInline = activeSchema.isInline(modelNode.type);
    setAttrIfChanged(portalEl, ATTR_CE, 'false');
    if (!isInline) {
      if (portalEl.style.display === 'contents') {
        portalEl.style.display = '';
      }
      if (!readOnly && getAttr(widgetEl, ATTR_CE) === 'false') {
        widgetEl.removeAttribute(ATTR_CE);
      }
    } else {
      setAttrIfChanged(widgetEl, ATTR_CE, 'false');
    }
  }
}

function syncTrailingSoftBreakLength(
  tn: globalThis.Text,
  logicalText: string,
  domText: string
): void {
  const needsLength = domText.length !== logicalText.length;
  const parent = tn.parentElement;
  if (parent && getAttr(parent, 'data-editor-string') === 'true') {
    if (needsLength) {
      setAttrIfChanged(
        parent,
        'data-editor-length',
        String(logicalText.length)
      );
    } else if (hasAttr(parent, 'data-editor-length')) {
      parent.removeAttribute('data-editor-length');
    }
    return;
  }
  if (!needsLength || !parent) return;
  const doc = tn.ownerDocument;
  const textSpan = doc.createElement('span');
  textSpan.setAttribute(ATTR_NODE, 'text');
  const stringSpan = doc.createElement('span');
  stringSpan.setAttribute('data-editor-string', 'true');
  stringSpan.setAttribute('data-editor-length', String(logicalText.length));
  tn.before(textSpan);
  textSpan.appendChild(stringSpan);
  stringSpan.appendChild(tn);
}

const getAttr = (el: Element, k: string): string | null => el.getAttribute(k);
const hasAttr = (el: Element, k: string): boolean => el.hasAttribute(k);
const isElDom = (el: Element): boolean => getAttr(el, ATTR_NODE) === 'element';

const setAttrIfChanged = (el: Element, name: string, val: string): void => {
  if (getAttr(el, name) !== val) el.setAttribute(name, val);
};

const syncAttr = (
  el: Element,
  name: string,
  val: string | null | undefined
): boolean => {
  if (val) {
    if (getAttr(el, name) === val) return false;
    el.setAttribute(name, val);
    return true;
  }
  if (!hasAttr(el, name)) return false;
  el.removeAttribute(name);
  return true;
};

const getDirectEditorElements = (
  container: HTMLElement
): EditorDomElement[] => {
  const out: EditorDomElement[] = [];
  for (const ch of container.children as unknown as Iterable<HTMLElement>) {
    if (isEditorElementHost(ch)) out.push(ch);
  }
  return out;
};

const insertBeforeOrAppend = (
  container: HTMLElement,
  node: Node,
  ref: ChildNode | null
): void => {
  if (ref) ref.before(node);
  else container.append(node);
};

const getChildAt = (
  chunks: ChunkedList<Descendant> | null,
  arr: readonly Descendant[] | null | undefined,
  i: number
): Descendant | undefined => (chunks ? chunkedGet(chunks, i) : arr?.[i]);

const getSingleTextChild = (el: Element): globalThis.Text | undefined =>
  el.childNodes.length === 1 && el.firstChild?.nodeType === 3
    ? (el.firstChild as globalThis.Text)
    : undefined;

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

function isPlainTextLeaf(leaf: TextNode): boolean {
  for (const k in leaf) {
    if (k !== 'text' && Object.hasOwn(leaf, k)) {
      const v = leaf[k];
      if (v !== undefined && v !== false) return false;
    }
  }
  return true;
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
  _domEl: EditorDomElement,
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
      hasAttr(sub, ATTR_WIDGET_KEY) ||
      getAttr(sub, ATTR_WIDGET) === 'element' ||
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

function findDecoratedContentContainer(
  parent: HTMLElement
): HTMLElement | null {
  if (getAttr(parent, ATTR_DECORATED_CONTENT) === 'true') return parent;
  const walk = (el: HTMLElement): HTMLElement | null => {
    for (const sub of el.children as unknown as Iterable<HTMLElement>) {
      if (getAttr(sub, ATTR_DECORATED_CONTENT) === 'true') return sub;
      if (
        hasAttr(sub, ATTR_WIDGET_KEY) ||
        getAttr(sub, ATTR_WIDGET) === 'element'
      ) {
        continue;
      }
      const nested = walk(sub);
      if (nested) return nested;
    }
    return null;
  };
  return walk(parent);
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

function extractWidgetContainers(widgetEl: HTMLElement): {
  readonly contentDOM: HTMLElement | null;
  readonly portalEl: HTMLElement;
} {
  const first = widgetEl.firstElementChild as HTMLElement | null;
  const second = first?.nextElementSibling as HTMLElement | null;
  if (
    first &&
    second &&
    second.nextElementSibling === null &&
    hasAttr(first, ATTR_WIDGET_PORTAL) &&
    hasAttr(second, ATTR_WIDGET_CONTENT)
  ) {
    return { contentDOM: second, portalEl: first };
  }
  let portalEl: HTMLElement | null = null;
  let contentDOM: HTMLElement | null = null;
  for (
    let sub = first;
    sub !== null;
    sub = sub.nextElementSibling as HTMLElement | null
  ) {
    if (!portalEl && getAttr(sub, ATTR_WIDGET_PORTAL) === 'true') {
      portalEl = sub;
    } else if (!contentDOM && getAttr(sub, ATTR_WIDGET_CONTENT) === 'true') {
      contentDOM = sub;
    } else if (!contentDOM && sub.tagName === 'TABLE') {
      const tableContent = getTableWidgetContentDOM(sub);
      if (tableContent) contentDOM = tableContent;
    }
  }
  if (!contentDOM) {
    const tracked = (
      widgetEl as { readonly __edWidgetContent?: HTMLElement | null }
    ).__edWidgetContent;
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
    (widgetEl as { __edWidgetContent?: HTMLElement | null }).__edWidgetContent =
      contentDOM;
    (
      contentDOM as { __edLogicalParent?: HTMLElement | null }
    ).__edLogicalParent = widgetEl;
  }
  return { contentDOM, portalEl: portalEl ?? widgetEl };
}

function isReparentedCellContent(el: HTMLElement): boolean {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
}

function findReparentedCellContent(parent: HTMLElement): HTMLElement | null {
  for (const sub of parent.children as unknown as Iterable<HTMLElement>) {
    if (
      hasAttr(sub, ATTR_WIDGET_PORTAL) ||
      hasAttr(sub, ATTR_FOREIGN) ||
      hasAttr(sub, 'data-editor-root') ||
      isDecorationChrome(sub)
    ) {
      continue;
    }
    if (isEditorElementHost(sub)) continue;
    if (isReparentedCellContent(sub)) return sub;
    const nested = findReparentedCellContent(sub);
    if (nested) return nested;
  }
  return null;
}

function isIgnoredWrapperSibling(el: Element): boolean {
  return (
    el.tagName === 'COLGROUP' ||
    hasAttr(el, 'data-table-overlay') ||
    hasAttr(el, 'data-table-floating-toolbar') ||
    hasAttr(el, 'data-editor-ignore') ||
    getAttr(el, 'data-editor-root-chrome-ignore') === 'true'
  );
}

function findWrappedContentContainer(parent: HTMLElement): HTMLElement | null {
  for (const child of parent.children as unknown as Iterable<HTMLElement>) {
    if (isIgnoredWrapperSibling(child) || isEditorElementHost(child)) {
      continue;
    }
    if (getAttr(child, 'data-dom-content') === 'true') return child;
    const nested = findWrappedContentContainer(child);
    if (nested) return nested;
  }
  return null;
}

/** Returns the inner DOM element holding a rendered block or widget's direct children. */
export function getContentContainer(el: HTMLElement): HTMLElement {
  if (hasAttr(el, ATTR_DECORATED_BLOCK)) return el;
  if (hasAttr(el, ATTR_WIDGET_KEY) || getAttr(el, ATTR_WIDGET) === 'element') {
    const { contentDOM } = extractWidgetContainers(el);
    if (contentDOM) return contentDOM;
  }
  if (hasAttr(el, ATTR_WRAPPERS)) {
    const wrapped = findWrappedContentContainer(el);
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
    const reparented = findReparentedCellContent(el);
    if (reparented) return reparented;
  }
  return el;
}

function isEditorElementHost(el: Element): boolean {
  if (el.getAttribute(ATTR_FOREIGN) === 'sliced-slot') return false;
  return (
    el.getAttribute('data-editor-node') === 'element' ||
    el.getAttribute(ATTR_WIDGET) === 'element' ||
    el.hasAttribute('data-widget-key')
  );
}

function isSelfHostWrapper(el: HTMLElement, hostEl?: HTMLElement): boolean {
  if (TABLE_SECTIONS.has(el.tagName)) return true;
  if (!hostEl) return false;
  const hostKey =
    getAttr(hostEl, 'data-editor-node-key') ??
    getAttr(hostEl, 'data-node-key') ??
    getAttr(hostEl, ATTR_WIDGET_KEY);
  if (!hostKey) return false;
  const elKey =
    getAttr(el, 'data-editor-node-key') ??
    getAttr(el, 'data-node-key') ??
    getAttr(el, ATTR_WIDGET_KEY);
  return elKey === hostKey;
}

function isDecorationChrome(el: Element): boolean {
  return (
    hasAttr(el, ATTR_DECORATION_WIDGET) ||
    hasAttr(el, ATTR_DECORATION_REPLACE) ||
    hasAttr(el, ATTR_FOREIGN)
  );
}

/** Collects direct model child elements from a container, skipping portals and chrome. */
export function collectDirectChildElements(
  container: HTMLElement,
  hostEl?: HTMLElement
): HTMLElement[] {
  const out: HTMLElement[] = [];
  const scan = (parent: HTMLElement): void => {
    for (const child of collectContentDOMChildren(parent)) {
      if (
        hasAttr(child, ATTR_WIDGET_PORTAL) ||
        hasAttr(child, 'data-editor-root') ||
        isDecorationChrome(child)
      ) {
        continue;
      }
      const isWidgetChild =
        hasAttr(child, ATTR_WIDGET_KEY) ||
        getAttr(child, ATTR_WIDGET) === 'element';
      if (
        (!isWidgetChild && isReparentedCellContent(child)) ||
        isSelfHostWrapper(child, hostEl)
      ) {
        scan(child);
        continue;
      }
      if (isEditorElementHost(child)) {
        out.push(child);
      } else {
        scan(child);
      }
    }
  };
  scan(container);
  return out;
}

function findDirectChildElementAtOrdinal(
  container: HTMLElement,
  ordinal: number,
  hostEl?: HTMLElement
): HTMLElement | null {
  let seen = 0;
  const scan = (
    parent: HTMLElement,
    useSliceOrder: boolean
  ): HTMLElement | null => {
    const children = useSliceOrder
      ? collectContentDOMChildren(parent)
      : (Array.from(parent.children) as HTMLElement[]);
    for (const child of children) {
      if (
        hasAttr(child, ATTR_WIDGET_PORTAL) ||
        hasAttr(child, 'data-editor-root') ||
        isDecorationChrome(child)
      ) {
        continue;
      }
      const isWidgetChild =
        hasAttr(child, ATTR_WIDGET_KEY) ||
        getAttr(child, ATTR_WIDGET) === 'element';
      if (
        (!isWidgetChild && isReparentedCellContent(child)) ||
        isSelfHostWrapper(child, hostEl)
      ) {
        const nested = scan(child, false);
        if (nested) return nested;
        continue;
      }
      if (isEditorElementHost(child)) {
        if (seen === ordinal) return child;
        seen += 1;
      } else {
        const nested = scan(child, false);
        if (nested) return nested;
      }
    }
    return null;
  };
  return scan(container, true);
}

function createEmptyZeroWidthTextSpan(
  doc: Document,
  leaf: TextNode,
  resolveKey?: (node: Descendant) => NodeKey
): HTMLSpanElement {
  const textSpan = doc.createElement('span');
  textSpan.setAttribute(ATTR_NODE, 'text');
  if (resolveKey) {
    const key = resolveKey(leaf);
    if (key !== undefined && key !== null) {
      textSpan.setAttribute(ATTR_NODE_KEY, String(key));
    }
  }
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', 'z');
  zw.setAttribute('data-editor-length', '0');
  zw.textContent = '\uFEFF';
  textSpan.appendChild(zw);
  return textSpan;
}

function createEmptyBlockBreakTextSpan(
  doc: Document,
  leaf: TextNode,
  resolveKey?: (node: Descendant) => NodeKey
): HTMLSpanElement {
  const textSpan = doc.createElement('span');
  textSpan.setAttribute(ATTR_NODE, 'text');
  if (resolveKey) {
    const key = resolveKey(leaf);
    if (key !== undefined && key !== null) {
      textSpan.setAttribute(ATTR_NODE_KEY, String(key));
    }
  }
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', 'n');
  zw.setAttribute('data-editor-length', '0');
  zw.appendChild(doc.createElement('br'));
  textSpan.appendChild(zw);
  return textSpan;
}

function ensureEmptyBlockTextHosts(
  domEl: HTMLElement,
  modelNode: Descendant,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema
): void {
  if (
    !isElementNode(modelNode) ||
    modelNode.children.length === 0 ||
    hasAttr(domEl, 'data-editor-void') ||
    hasAttr(domEl, ATTR_FOREIGN) ||
    schema?.isVoid(modelNode.type)
  ) {
    return;
  }
  const container = getContentContainer(domEl);
  if (
    !schema?.isInline(modelNode.type) &&
    !hasAttr(domEl, 'data-editor-inline') &&
    modelNode.children.length === 1 &&
    isTextNode(modelNode.children[0]) &&
    modelNode.children[0].text.length === 0
  ) {
    const bareBr = Array.from(container.children).find(
      (ch): ch is HTMLElement =>
        ch.tagName === 'BR' && getAttr(ch, 'data-editor-br') === 'true'
    );
    if (
      bareBr &&
      !container.querySelector(':scope > [data-editor-node="text"]')
    ) {
      bareBr.replaceWith(
        createEmptyBlockBreakTextSpan(
          domEl.ownerDocument,
          modelNode.children[0],
          resolveKey
        )
      );
    }
    return;
  }
  let elemOrd = 0;
  for (const ch of modelNode.children) {
    if (!isElementNode(ch)) continue;
    const childDom = findDirectChildElementAtOrdinal(container, elemOrd, domEl);
    elemOrd += 1;
    if (childDom) ensureEmptyBlockTextHosts(childDom, ch, resolveKey, schema);
  }
}

function isNonLeafChromeNode(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const h = node as HTMLElement;
  return (
    isEditorElementHost(h) ||
    hasAttr(h, ATTR_WIDGET_PORTAL) ||
    hasAttr(h, ATTR_FOREIGN) ||
    isDecorationChrome(h) ||
    hasAttr(h, 'data-editor-placeholder') ||
    getAttr(h, 'data-editor-root-chrome-ignore') === 'true' ||
    hasAttr(h, 'data-node-selection-highlight') ||
    isReactOwnedNode(h)
  );
}

/** Ensures empty text siblings beside inline elements carry spacer nodes for caret placement. */
export function ensureMixedEmptyTextSpacers(
  domEl: HTMLElement,
  modelNode: Descendant,
  resolveKey?: (node: Descendant) => NodeKey
): void {
  if (
    !isElementNode(modelNode) ||
    modelNode.children.length <= 1 ||
    hasAttr(domEl, 'data-editor-void') ||
    hasAttr(domEl, ATTR_FOREIGN)
  ) {
    return;
  }
  let hasElement = false;
  let hasEmptyText = false;
  for (const ch of modelNode.children) {
    if (isElementNode(ch)) hasElement = true;
    else if (ch.text.length === 0) hasEmptyText = true;
  }
  const container = getContentContainer(domEl);
  if (hasElement && hasEmptyText) {
    const doc = domEl.ownerDocument;
    const directEls = getDirectEditorElements(container);
    const modelSegments: TextNode[][] = [[]];
    const modelElems: ElementNode[] = [];
    for (const ch of modelNode.children) {
      if (isElementNode(ch)) {
        modelElems.push(ch);
        modelSegments.push([]);
      } else {
        modelSegments.at(-1)?.push(ch);
      }
    }
    if (directEls.length === modelElems.length) {
      for (let segIdx = 0; segIdx < modelSegments.length; segIdx += 1) {
        const segLeaves = modelSegments[segIdx];
        if (!segLeaves.some((l) => l.text.length === 0)) continue;
        const prevEl = segIdx > 0 ? directEls[segIdx - 1] : null;
        const nextEl = segIdx < directEls.length ? directEls[segIdx] : null;
        const segDomNodes: ChildNode[] = [];
        for (
          let cur: ChildNode | null = prevEl
            ? prevEl.nextSibling
            : container.firstChild;
          cur && cur !== nextEl;
          cur = cur.nextSibling
        ) {
          if (cur.nodeType === 3) {
            segDomNodes.push(cur);
          } else if (cur.nodeType === 1 && !isNonLeafChromeNode(cur)) {
            segDomNodes.push(cur);
          }
        }
        if (segDomNodes.length === 0) {
          for (const leaf of segLeaves) {
            if (leaf.text.length === 0) {
              insertBeforeOrAppend(
                container,
                createEmptyZeroWidthTextSpan(doc, leaf, resolveKey),
                nextEl
              );
            }
          }
        } else if (segDomNodes.length < segLeaves.length) {
          let domCursor = 0;
          for (const leaf of segLeaves) {
            if (leaf.text.length === 0) {
              const curDom = segDomNodes[domCursor] ?? null;
              const isExistingZw =
                curDom?.nodeType === 1 &&
                Boolean(
                  (curDom as HTMLElement).querySelector(
                    '[data-editor-zero-width]'
                  )
                );
              if (isExistingZw) {
                domCursor += 1;
              } else {
                insertBeforeOrAppend(
                  container,
                  createEmptyZeroWidthTextSpan(doc, leaf, resolveKey),
                  curDom ?? nextEl
                );
              }
            } else {
              domCursor += 1;
            }
          }
        }
      }
    }
  }
  if (hasElement) {
    const directChildEls = collectDirectChildElements(container, domEl);
    let elemOrd = 0;
    for (const ch of modelNode.children) {
      if (!isElementNode(ch)) continue;
      const childDom = directChildEls[elemOrd];
      elemOrd += 1;
      if (childDom) ensureMixedEmptyTextSpacers(childDom, ch, resolveKey);
    }
  }
}

function nodeNeedsTrailingSoftBreakOrMixedSpacer(node: Descendant): boolean {
  if (!isElementNode(node) || node.children.length === 0) return false;
  const kids = node.children;
  let hasElement = false;
  let hasEmptyText = false;
  let lastNonEmptyIdx = -1;
  for (let i = 0; i < kids.length; i += 1) {
    const ch = kids[i];
    if (isTextNode(ch)) {
      if (ch.text.length === 0) {
        hasEmptyText = true;
      } else {
        lastNonEmptyIdx = i;
      }
    } else {
      hasElement = true;
      lastNonEmptyIdx = i;
    }
  }
  if (hasElement && hasEmptyText) return true;
  if (lastNonEmptyIdx >= 0) {
    const last = kids[lastNonEmptyIdx];
    if (isTextNode(last) && last.text.endsWith('\n')) return true;
  }
  if (hasElement) {
    for (const ch of kids) {
      if (isElementNode(ch) && nodeNeedsTrailingSoftBreakOrMixedSpacer(ch)) {
        return true;
      }
    }
  }
  return false;
}

function ensureTrailingSoftBreakSentinel(
  domEl: HTMLElement,
  modelNode: Descendant,
  resolveKey?: (node: Descendant) => NodeKey
): void {
  if (!isElementNode(modelNode) || modelNode.children.length === 0) return;
  ensureMixedEmptyTextSpacers(domEl, modelNode, resolveKey);
  let lastNonEmptyIdx = -1;
  let hasElementChild = false;
  for (let i = modelNode.children.length - 1; i >= 0; i -= 1) {
    const ch = modelNode.children[i];
    if (isTextNode(ch)) {
      if (lastNonEmptyIdx < 0 && ch.text.length > 0) {
        lastNonEmptyIdx = i;
      }
    } else {
      hasElementChild = true;
      if (lastNonEmptyIdx < 0) lastNonEmptyIdx = i;
    }
  }
  if (lastNonEmptyIdx >= 0) {
    const lastChild = modelNode.children[lastNonEmptyIdx];
    if (isTextNode(lastChild) && lastChild.text.endsWith('\n')) {
      const ownTexts = collectOwnLeafTextNodes(domEl);
      const lastTn = ownTexts.at(-1);
      if (lastTn) {
        const domText = `${lastChild.text}\n`;
        if (lastTn.data === lastChild.text) {
          lastTn.data = domText;
        }
        syncTrailingSoftBreakLength(lastTn, lastChild.text, domText);
      }
      return;
    }
  }
  if (!hasElementChild) return;
  const container = getContentContainer(domEl);
  const directChildEls = collectDirectChildElements(container, domEl);
  let elemOrd = 0;
  for (const ch of modelNode.children) {
    if (!isElementNode(ch)) continue;
    const childDom = directChildEls[elemOrd];
    elemOrd += 1;
    if (childDom) ensureTrailingSoftBreakSentinel(childDom, ch, resolveKey);
  }
}

function collectTextNodesInSubtree(
  root: Node,
  out: globalThis.Text[],
  skipElementHosts: boolean
): void {
  for (const child of root.childNodes as unknown as Iterable<Node>) {
    if (child.nodeType === 3) {
      out.push(child as globalThis.Text);
    } else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (
        (skipElementHosts &&
          isEditorElementHost(el) &&
          !isReparentedCellContent(el)) ||
        getAttr(el, 'data-editor-void') === 'true' ||
        hasAttr(el, ATTR_WIDGET_PORTAL) ||
        hasAttr(el, 'data-editor-root') ||
        isDecorationChrome(el)
      ) {
        continue;
      }
      collectTextNodesInSubtree(el, out, skipElementHosts);
    }
  }
}

/** Collects DOM text nodes owned directly by an element's editable content subtree. */
export function collectOwnLeafTextNodes(
  container: HTMLElement
): globalThis.Text[] {
  const out: globalThis.Text[] = [];
  const decorated = hasAttr(container, ATTR_DECORATED_BLOCK)
    ? findDecoratedContentContainer(container)
    : getAttr(container, ATTR_DECORATED_CONTENT) === 'true'
      ? container
      : null;
  if (decorated) {
    collectTextNodesInSubtree(decorated, out, true);
    return out;
  }
  collectTextNodesInSubtree(getContentContainer(container), out, true);
  return out;
}

function collectDomTextSegments(container: HTMLElement): globalThis.Text[][] {
  const segments: globalThis.Text[][] = [[]];
  const visit = (parent: HTMLElement) => {
    for (const child of parent.childNodes as unknown as Iterable<Node>) {
      if (child.nodeType === 3) {
        segments.at(-1)?.push(child as globalThis.Text);
      } else if (child.nodeType === 1) {
        const el = child as HTMLElement;
        if (
          hasAttr(el, ATTR_WIDGET_PORTAL) ||
          hasAttr(el, 'data-editor-root') ||
          isDecorationChrome(el)
        ) {
          continue;
        }
        if (isReparentedCellContent(el)) {
          visit(el);
          continue;
        }
        if (isEditorElementHost(el)) {
          segments.push([]);
          continue;
        }
        if (getAttr(el, 'data-editor-void') === 'true') {
          continue;
        }
        const currentSeg = segments.at(-1);
        if (currentSeg) {
          collectTextNodesInSubtree(el, currentSeg, true);
        }
      }
    }
  };
  visit(container);
  return segments;
}

function parseSliceRange(raw: string | null): readonly [number, number] | null {
  if (!raw) return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const start = Number(raw.slice(0, colon));
  const end = Number(raw.slice(colon + 1));
  return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
}

function parseRelPath(raw: string | null): Path {
  if (!raw) return [0];
  const parts = raw.split(',').map(Number);
  return parts.length > 0 && parts.every(Number.isFinite) ? parts : [0];
}

function findFirstTextNode(node: Node): globalThis.Text | null {
  if (node.nodeType === 3) return node as globalThis.Text;
  for (const child of node.childNodes as unknown as Iterable<Node>) {
    const found = findFirstTextNode(child);
    if (found) return found;
  }
  return null;
}

function toDecoratedDOMPoint(
  decoratedRoot: HTMLElement,
  relPath: Path,
  offset: number,
  preferAfterBoundary = false
): readonly [Node, number] | null {
  const relKey = relPath.join(',');
  const slices = Array.from(
    decoratedRoot.querySelectorAll<HTMLElement>(`[${ATTR_LEAF_SLICE}]`)
  ).filter((el) => (getAttr(el, ATTR_LEAF_REL_PATH) ?? '0') === relKey);
  if (slices.length === 0) return null;

  let bestFallback: readonly [Node, number] | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < slices.length; i += 1) {
    const sliceEl = slices[i];
    const bounds = parseSliceRange(getAttr(sliceEl, ATTR_LEAF_SLICE));
    if (!bounds) continue;
    const [start, end] = bounds;
    const tn = findFirstTextNode(sliceEl);
    if (offset >= start && offset <= end) {
      if (preferAfterBoundary && offset === end && i + 1 < slices.length) {
        const nextBounds = parseSliceRange(
          getAttr(slices[i + 1], ATTR_LEAF_SLICE)
        );
        if (nextBounds && nextBounds[0] === end) {
          continue;
        }
      }
      if (tn) {
        return [tn, Math.max(0, Math.min(offset - start, tn.data.length))];
      }
      return [sliceEl, 0];
    }
    const dist = offset < start ? start - offset : offset - end;
    if (dist < bestDist) {
      bestDist = dist;
      const clamped = offset < start ? 0 : tn ? tn.data.length : 0;
      bestFallback = tn ? [tn, clamped] : [sliceEl, 0];
    }
  }
  return bestFallback;
}

/**
 * Resolves a DOM selection point inside a decorated block (inline widgets / inline replaces)
 * back to its exact model `Point` using `data-editor-leaf-slice` metadata.
 */
export function resolveDecoratedDOMPoint(
  editable: HTMLElement,
  node: Node | null,
  offset: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  const startEl =
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  if (!startEl) return null;
  const decoratedRoot = startEl.closest<HTMLElement>(
    `[${ATTR_DECORATED_CONTENT}="true"]`
  );
  if (!decoratedRoot || !editable.contains(decoratedRoot)) return null;

  let blockEl: HTMLElement | null = decoratedRoot;
  while (blockEl && blockEl.parentElement !== editable) {
    blockEl = blockEl.parentElement;
  }
  if (!blockEl) return null;
  let blockIdx = (blockEl as EditorDomElement).__edBlockIdx;
  if (typeof blockIdx !== 'number' || editable.children[blockIdx] !== blockEl) {
    blockIdx = Array.prototype.indexOf.call(editable.children, blockEl);
    if (blockIdx < 0) return null;
    (blockEl as EditorDomElement).__edBlockIdx = blockIdx;
  }

  const sliceEl = startEl.closest<HTMLElement>(`[${ATTR_LEAF_SLICE}]`);
  if (sliceEl && decoratedRoot.contains(sliceEl)) {
    const bounds = parseSliceRange(getAttr(sliceEl, ATTR_LEAF_SLICE));
    if (bounds) {
      const [start, end] = bounds;
      const relPath = parseRelPath(getAttr(sliceEl, ATTR_LEAF_REL_PATH));
      const localOff =
        node.nodeType === 3
          ? Math.max(0, offset)
          : offset > 0
            ? end - start
            : 0;
      return {
        offset: Math.max(start, Math.min(end, start + localOff)),
        path: [blockIdx, ...relPath],
      };
    }
  }

  const replaceEl = startEl.closest<HTMLElement>(
    `[${ATTR_DECORATION_REPLACE}="true"]`
  );
  if (replaceEl && decoratedRoot.contains(replaceEl)) {
    const rStart = Number(getAttr(replaceEl, 'data-editor-replace-start'));
    const rEnd = Number(getAttr(replaceEl, 'data-editor-replace-end'));
    if (Number.isFinite(rStart) && Number.isFinite(rEnd)) {
      const relPath = parseRelPath(getAttr(replaceEl, ATTR_LEAF_REL_PATH));
      return {
        offset: offset > 0 ? rEnd : rStart,
        path: [blockIdx, ...relPath],
      };
    }
  }

  const widgetEl = startEl.closest<HTMLElement>(
    `[${ATTR_DECORATION_WIDGET}="true"]`
  );
  if (widgetEl && decoratedRoot.contains(widgetEl)) {
    const wOff = Number(getAttr(widgetEl, 'data-editor-decoration-offset'));
    if (Number.isFinite(wOff)) {
      const relPath = parseRelPath(getAttr(widgetEl, ATTR_LEAF_REL_PATH));
      return { offset: wOff, path: [blockIdx, ...relPath] };
    }
  }

  if (node === decoratedRoot) {
    const kids = decoratedRoot.childNodes;
    const target =
      offset < kids.length
        ? kids.item(offset)
        : kids.length > 0
          ? kids.item(kids.length - 1)
          : null;
    if (target instanceof HTMLElement) {
      const bounds = parseSliceRange(getAttr(target, ATTR_LEAF_SLICE));
      if (bounds) {
        const relPath = parseRelPath(getAttr(target, ATTR_LEAF_REL_PATH));
        return {
          offset: offset >= kids.length ? bounds[1] : bounds[0],
          path: [blockIdx, ...relPath],
        };
      }
      const rStart = Number(getAttr(target, 'data-editor-replace-start'));
      const rEnd = Number(getAttr(target, 'data-editor-replace-end'));
      if (Number.isFinite(rStart) && Number.isFinite(rEnd)) {
        const relPath = parseRelPath(getAttr(target, ATTR_LEAF_REL_PATH));
        return {
          offset: offset >= kids.length ? rEnd : rStart,
          path: [blockIdx, ...relPath],
        };
      }
    }
  }
  return null;
}

function descendDomPath(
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
    const isWidgetHost =
      hasAttr(curDom, ATTR_WIDGET_KEY) ||
      getAttr(curDom, ATTR_WIDGET) === 'element';
    const widgetParts = isWidgetHost ? extractWidgetContainers(curDom) : null;
    const container = getContentContainer(curDom);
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
    const preferPortal = portalTarget !== null;
    let nextDom = portalTarget
      ? findDirectChildElementAtOrdinal(portalTarget, elemOrdinal, curDom)
      : findDirectChildElementAtOrdinal(container, elemOrdinal, curDom);
    if (
      !nextDom &&
      !preferPortal &&
      widgetParts &&
      widgetParts.portalEl !== curDom &&
      widgetParts.portalEl !== container
    ) {
      nextDom = findDirectChildElementAtOrdinal(
        widgetParts.portalEl,
        elemOrdinal,
        curDom
      );
    }
    if (!nextDom && preferPortal) {
      nextDom = findDirectChildElementAtOrdinal(container, elemOrdinal, curDom);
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
      (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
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

function unwrapSingleInlineTextNode(
  node: Node | null,
  rejectLeafSlice = false
): globalThis.Text | null {
  let cur: Node | null = node;
  while (cur) {
    if (cur.nodeType === 3) return cur as globalThis.Text;
    if (cur.nodeType === 1) {
      const curEl = cur as HTMLElement;
      if (
        curEl.tagName === 'BR' ||
        curEl.childNodes.length !== 1 ||
        hasAttr(curEl, 'data-editor-zero-width') ||
        (rejectLeafSlice && hasAttr(curEl, ATTR_LEAF_SLICE)) ||
        isEditorElementHost(curEl) ||
        isDecorationChrome(curEl)
      ) {
        return null;
      }
      cur = curEl.firstChild;
      continue;
    }
    return null;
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
  if (point.path.length === 0) return null;
  const blockIdx = point.path[0];
  const blockEl = slotView.getBlockElement(blockIdx);
  if (!blockEl) return null;
  const blockModel = getBlock
    ? (getBlock(blockIdx) ?? undefined)
    : children?.[blockIdx];
  const isDecoratedBlock = hasAttr(blockEl, ATTR_DECORATED_BLOCK);
  if (point.path.length === 2 && !isDecoratedBlock) {
    const leafIdx = point.path[1];
    if (leafIdx === 0 && blockEl.__edTextNode) {
      const tn = blockEl.__edTextNode;
      const maxOff =
        blockModel &&
        isElementNode(blockModel) &&
        isTextNode(blockModel.children[0])
          ? blockModel.children[0].text.length
          : tn.data.length;
      return [tn, Math.max(0, Math.min(point.offset, maxOff))];
    }
    if (
      blockModel &&
      isElementNode(blockModel) &&
      blockEl.childNodes.length === blockModel.children.length &&
      !hasAttr(blockEl, ATTR_WRAPPERS) &&
      !hasAttr(blockEl, ATTR_WIDGET_KEY) &&
      getAttr(blockEl, ATTR_WIDGET) !== 'element' &&
      blockEl.tagName !== 'TABLE' &&
      blockEl.tagName !== 'TD' &&
      blockEl.tagName !== 'TH'
    ) {
      const targetLeaf = blockModel.children[leafIdx];
      if (targetLeaf && isTextNode(targetLeaf) && targetLeaf.text.length > 0) {
        const targetTn = unwrapSingleInlineTextNode(
          blockEl.childNodes[leafIdx] ?? null,
          true
        );
        if (
          targetTn &&
          (targetTn.data === targetLeaf.text ||
            (targetLeaf.text.endsWith('\n') &&
              targetTn.data === `${targetLeaf.text}\n`))
        ) {
          return [
            targetTn,
            Math.max(0, Math.min(point.offset, targetLeaf.text.length)),
          ];
        }
      }
    }
    if (
      leafIdx === 0 &&
      blockModel &&
      isElementNode(blockModel) &&
      blockModel.children.length === 1 &&
      isTextNode(blockModel.children[0]) &&
      blockModel.children[0].text.length > 0
    ) {
      const contentEl = (
        blockEl as { readonly __edWidgetContent?: HTMLElement | null }
      ).__edWidgetContent;
      if (
        contentEl &&
        contentEl.childNodes.length === 1 &&
        contentEl.firstChild?.nodeType === 3
      ) {
        const tn = contentEl.firstChild as globalThis.Text;
        if (tn.data === blockModel.children[0].text) {
          return [
            tn,
            Math.max(
              0,
              Math.min(point.offset, blockModel.children[0].text.length)
            ),
          ];
        }
      }
    }
  }
  if (
    point.path.length === 3 &&
    point.path[2] === 0 &&
    !isDecoratedBlock &&
    blockModel &&
    isElementNode(blockModel)
  ) {
    const childIdx = point.path[1];
    const childModel = blockModel.children[childIdx];
    const contentEl = (
      blockEl as { readonly __edWidgetContent?: HTMLElement | null }
    ).__edWidgetContent;
    if (
      contentEl &&
      childModel &&
      isElementNode(childModel) &&
      childModel.children.length === 1 &&
      isTextNode(childModel.children[0]) &&
      childModel.children[0].text.length > 0 &&
      contentEl.children.length === blockModel.children.length &&
      !hasAttr(contentEl, 'data-editor-content-slice')
    ) {
      const childEl = contentEl.children[childIdx] as
        | EditorDomElement
        | undefined;
      if (
        childEl &&
        getAttr(childEl, ATTR_NODE) === 'element' &&
        !hasAttr(childEl, ATTR_WIDGET_KEY) &&
        !hasAttr(childEl, ATTR_DECORATED_BLOCK) &&
        childEl.childNodes.length === 1 &&
        childEl.firstChild?.nodeType === 3
      ) {
        const tn = childEl.firstChild as globalThis.Text;
        if (tn.data === childModel.children[0].text) {
          return [
            tn,
            Math.max(
              0,
              Math.min(point.offset, childModel.children[0].text.length)
            ),
          ];
        }
      }
    }
  }
  const relPath = point.path.slice(1);
  if (isDecoratedBlock) {
    const decoratedRoot = findDecoratedContentContainer(blockEl);
    if (decoratedRoot) {
      const decoratedPt = toDecoratedDOMPoint(
        decoratedRoot,
        relPath,
        point.offset,
        preferAfterBoundary
      );
      if (decoratedPt) return decoratedPt;
    }
  } else if (blockEl.querySelector(`[${ATTR_LEAF_SLICE}]`)) {
    const decoratedPt = toDecoratedDOMPoint(
      blockEl,
      relPath,
      point.offset,
      preferAfterBoundary
    );
    if (decoratedPt) return decoratedPt;
  }
  const descendedForDecorated = descendDomPath(
    blockEl,
    blockModel,
    relPath,
    true
  );
  let skipCrossSegmentFallbacks = false;
  if (descendedForDecorated && isElementNode(descendedForDecorated.model)) {
    const contentContainer = getContentContainer(descendedForDecorated.dom);
    const leafIdx = relPath.at(-1) ?? 0;
    const modelChildren = descendedForDecorated.model.children;
    const targetLeaf = modelChildren[leafIdx];

    // Segment-aware mapping isolates text runs between inline elements (e.g. link widgets)
    // so decorated/split or merged text leaves never bleed across inline element boundaries.
    const modelSegments: Array<
      Array<{ readonly idx: number; readonly len: number }>
    > = [[]];
    let targetSegIdx = -1;
    let targetPosInSeg = -1;
    for (let i = 0; i < modelChildren.length; i += 1) {
      const ch = modelChildren[i];
      if (isElementNode(ch)) {
        modelSegments.push([]);
      } else if (isTextNode(ch)) {
        const seg = modelSegments.at(-1);
        if (seg) {
          if (i === leafIdx) {
            targetSegIdx = modelSegments.length - 1;
            targetPosInSeg = seg.length;
          }
          if (ch.text.length > 0) {
            seg.push({ idx: i, len: ch.text.length });
          }
        }
      }
    }
    const targetModelSeg =
      targetSegIdx >= 0 ? modelSegments[targetSegIdx] : undefined;
    const isEmptyLeafAdjacentToInline = Boolean(
      targetLeaf &&
      isTextNode(targetLeaf) &&
      targetLeaf.text.length === 0 &&
      modelSegments.length > 1 &&
      targetModelSeg !== undefined &&
      targetModelSeg.length === 0
    );
    const domSegments = collectDomTextSegments(contentContainer);
    const rawSegDom =
      targetSegIdx >= 0 && domSegments.length === modelSegments.length
        ? domSegments[targetSegIdx]
        : undefined;
    if (rawSegDom && rawSegDom.length > 0 && targetModelSeg) {
      if (
        targetLeaf &&
        isTextNode(targetLeaf) &&
        targetLeaf.text.length === 0
      ) {
        const zwTn = rawSegDom.find((tn) =>
          tn.parentElement?.hasAttribute('data-editor-zero-width')
        );
        if (zwTn) {
          return [zwTn, zwTn.data.length];
        }
      }
      const segModel = targetModelSeg;
      const segDom = rawSegDom.filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      if (segModel.length > 0 && segDom.length > 0) {
        if (
          targetLeaf &&
          isTextNode(targetLeaf) &&
          targetLeaf.text.length > 0 &&
          segDom.length === segModel.length
        ) {
          const tn = segDom[targetPosInSeg];
          if (tn) {
            return [tn, Math.max(0, Math.min(point.offset, tn.data.length))];
          }
        }
        let targetCharOffset = 0;
        for (const entry of segModel) {
          if (entry.idx < leafIdx) {
            targetCharOffset += entry.len;
          } else if (entry.idx === leafIdx) {
            targetCharOffset += Math.max(0, Math.min(point.offset, entry.len));
            break;
          }
        }
        let remaining = targetCharOffset;
        for (let i = 0; i < segDom.length; i += 1) {
          const candidate = segDom[i];
          const isLast = i === segDom.length - 1;
          if (
            remaining < candidate.data.length ||
            (remaining === candidate.data.length &&
              (isLast ||
                (!preferAfterBoundary &&
                  (point.offset > 0 || targetPosInSeg === 0))))
          ) {
            return [candidate, Math.max(0, remaining)];
          }
          remaining -= candidate.data.length;
        }
        const last = segDom.at(-1);
        if (last) return [last, last.data.length];
      }
    }

    if (isEmptyLeafAdjacentToInline) {
      skipCrossSegmentFallbacks = true;
    } else {
      const ownTextNodes = collectOwnLeafTextNodes(contentContainer).filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      let nonEmptyLeafCount = 0;
      let targetCharOffset = 0;
      for (let i = 0; i < modelChildren.length; i += 1) {
        const ch = modelChildren[i];
        if (isTextNode(ch) && ch.text.length > 0) {
          if (i < leafIdx) {
            targetCharOffset += ch.text.length;
          } else if (i === leafIdx) {
            targetCharOffset += Math.min(point.offset, ch.text.length);
          }
          nonEmptyLeafCount += 1;
        }
      }
      if (
        ownTextNodes.length !== nonEmptyLeafCount &&
        ownTextNodes.length > 0 &&
        nonEmptyLeafCount > 0
      ) {
        let remaining = targetCharOffset;
        for (let i = 0; i < ownTextNodes.length; i += 1) {
          const candidate = ownTextNodes[i];
          const isLast = i === ownTextNodes.length - 1;
          if (
            remaining < candidate.data.length ||
            (remaining === candidate.data.length &&
              (isLast || (!preferAfterBoundary && point.offset > 0)))
          ) {
            return [candidate, Math.max(0, remaining)];
          }
          remaining -= candidate.data.length;
        }
        const last = ownTextNodes.at(-1);
        if (last) return [last, last.data.length];
      }
    }
  }
  const leafIdx = relPath.at(-1) ?? 0;
  if (!skipCrossSegmentFallbacks) {
    const tn = resolveLeafTextNode(blockEl, relPath, blockModel);
    if (tn) return [tn, Math.min(point.offset, tn.data.length)];
    if (leafIdx > 0) {
      const prevRelPath = [...relPath.slice(0, -1), leafIdx - 1];
      const prevTn = resolveLeafTextNode(blockEl, prevRelPath, blockModel);
      if (prevTn) {
        return [prevTn, prevTn.data.length];
      }
    }
  }
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  const finalContainer = getContentContainer(
    descended ? descended.dom : blockEl
  );
  if (descended && isElementNode(descended.model)) {
    const modelChildren = descended.model.children;
    let elemBefore = 0;
    let totalElems = 0;
    for (let i = 0; i < modelChildren.length; i += 1) {
      if (isElementNode(modelChildren[i])) {
        if (i < leafIdx) elemBefore += 1;
        totalElems += 1;
      }
    }
    if (totalElems > 0) {
      const directEls = (() => {
        const direct = getDirectEditorElements(finalContainer);
        return direct.length > 0
          ? direct
          : collectDirectChildElements(finalContainer, descended.dom);
      })();
      const resolveAdjacentTextSib = (
        sib: Node | null
      ): readonly [Node, number] | null => {
        if (!sib) return null;
        if (sib.nodeType === 3) {
          const sibTn = sib as globalThis.Text;
          return [
            sibTn,
            Math.max(0, Math.min(point.offset, sibTn.data.length)),
          ];
        }
        if (sib.nodeType === 1) {
          const sibEl = sib as HTMLElement;
          if (
            isEditorElementHost(sibEl) ||
            getAttr(sibEl, 'data-editor-void') === 'true'
          ) {
            return null;
          }
          if (hasAttr(sibEl, 'data-editor-zero-width')) {
            if (
              sibEl.firstChild?.nodeType === 3 &&
              (sibEl.firstChild as globalThis.Text).data.length > 0
            ) {
              return [sibEl.firstChild, 1];
            }
            return [sibEl, 0];
          }
          if (getAttr(sibEl, ATTR_NODE) === 'text') {
            const stringSpan = sibEl.querySelector<HTMLElement>(
              '[data-editor-string="true"], [data-editor-zero-width]'
            );
            if (stringSpan) {
              if (
                hasAttr(stringSpan, 'data-editor-zero-width') &&
                stringSpan.firstChild?.nodeType === 3 &&
                (stringSpan.firstChild as globalThis.Text).data.length > 0
              ) {
                return [stringSpan.firstChild, 1];
              }
              if (stringSpan.firstChild?.nodeType === 3) {
                const strTn = stringSpan.firstChild as globalThis.Text;
                return [
                  strTn,
                  Math.max(0, Math.min(point.offset, strTn.data.length)),
                ];
              }
              return [stringSpan, 0];
            }
            return [sibEl, 0];
          }
        }
        return null;
      };
      if (elemBefore > 0) {
        const prevElDom = directEls[elemBefore - 1];
        const elParent = prevElDom?.parentNode ?? null;
        if (prevElDom && elParent && finalContainer.contains(prevElDom)) {
          const resolvedSib = resolveAdjacentTextSib(prevElDom.nextSibling);
          if (resolvedSib) return resolvedSib;
          const childIdx = Array.prototype.indexOf.call(
            elParent.childNodes,
            prevElDom
          );
          if (childIdx >= 0) {
            return [elParent, childIdx + 1];
          }
        }
      } else {
        const firstElDom = directEls[0];
        const elParent = firstElDom?.parentNode ?? null;
        if (firstElDom && elParent && finalContainer.contains(firstElDom)) {
          const resolvedSib = resolveAdjacentTextSib(
            firstElDom.previousSibling
          );
          if (resolvedSib) return resolvedSib;
          const childIdx = Array.prototype.indexOf.call(
            elParent.childNodes,
            firstElDom
          );
          if (childIdx >= 0) {
            return [elParent, childIdx];
          }
        }
      }
    }
  }
  const directTextHost = finalContainer.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (directTextHost) {
    const stringSpan = directTextHost.querySelector<HTMLElement>(
      '[data-editor-string="true"], [data-editor-zero-width]'
    );
    if (stringSpan) {
      if (
        hasAttr(stringSpan, 'data-editor-zero-width') &&
        stringSpan.firstChild?.nodeType === 3 &&
        (stringSpan.firstChild as globalThis.Text).data.length > 0
      ) {
        if (hasAttr(finalContainer, ATTR_WIDGET_CONTENT)) {
          const voidHost = finalContainer.closest<HTMLElement>(
            '[data-editor-void="true"]'
          );
          if (voidHost) {
            const isInlineVoid =
              hasAttr(voidHost, 'data-editor-inline') ||
              finalContainer.tagName === 'SPAN';
            if (isInlineVoid && voidHost.parentNode) {
              const parent = voidHost.parentNode;
              const nextSib = voidHost.nextSibling;
              if (nextSib) {
                if (nextSib.nodeType === 3) {
                  return [nextSib, 0];
                }
                if (
                  nextSib.nodeType === 1 &&
                  getAttr(nextSib as HTMLElement, ATTR_NODE) === 'text'
                ) {
                  const s = (nextSib as HTMLElement).querySelector<HTMLElement>(
                    '[data-editor-string="true"], [data-editor-zero-width]'
                  );
                  if (s?.firstChild?.nodeType === 3) {
                    return [
                      s.firstChild,
                      hasAttr(s, 'data-editor-zero-width') ? 1 : 0,
                    ];
                  }
                }
              }
              const idxInParent = Array.prototype.indexOf.call(
                parent.childNodes,
                voidHost
              );
              if (idxInParent >= 0) {
                return [parent, idxInParent + 1];
              }
            }
          }
        }
        return [stringSpan.firstChild, 1];
      }
      if (stringSpan.firstChild?.nodeType === 3) {
        const strTn = stringSpan.firstChild as globalThis.Text;
        return [strTn, Math.max(0, Math.min(point.offset, strTn.data.length))];
      }
      const br =
        stringSpan.firstChild?.nodeType === 1 &&
        (stringSpan.firstChild as HTMLElement).tagName === 'BR'
          ? stringSpan.firstChild
          : stringSpan.querySelector('br');
      if (br) return [br, 0];
      return [stringSpan, 0];
    }
    const hostBr = directTextHost.querySelector('br');
    if (hostBr) return [hostBr, 0];
    return [directTextHost, 0];
  }
  const fallbackTexts: globalThis.Text[] = [];
  collectTextNodesInSubtree(finalContainer, fallbackTexts, true);
  if (fallbackTexts.length > 0) {
    const tn = point.offset === 0 ? fallbackTexts[0] : fallbackTexts.at(-1);
    if (tn) {
      if (
        tn.parentElement &&
        hasAttr(tn.parentElement, 'data-editor-zero-width') &&
        tn.data.length > 0
      ) {
        return [tn, 1];
      }
      return [tn, Math.max(0, Math.min(point.offset, tn.data.length))];
    }
  }
  const fallbackBr = finalContainer.querySelector('br');
  if (
    fallbackBr &&
    !fallbackBr.closest(
      '[data-editor-root], [data-foreign-surface], [data-editor-void="true"]'
    )
  ) {
    return [fallbackBr, 0];
  }
  return [
    finalContainer,
    point.offset === 0 ? 0 : finalContainer.childNodes.length,
  ];
}

function getStandardMarkTag(leaf: TextNode): string | null | undefined {
  let tag: string | null = null;
  for (const k in leaf) {
    if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
    const v = leaf[k];
    if (v === undefined || v === false) continue;
    const nextTag = STANDARD_MARK_TAGS[k];
    if (!nextTag || tag !== null) return undefined;
    tag = nextTag;
  }
  return tag;
}

const PRESERVED_TEXT_HOST_ATTRS = new Set([
  ATTR_NODE,
  ATTR_NODE_KEY,
  'data-editor-text-flow',
  'data-editor-text-flow-host',
]);

function isPlainTextHostWrapper(el: HTMLElement): boolean {
  if (el.tagName !== 'SPAN' || getAttr(el, ATTR_NODE) !== 'text') return false;
  if (el.childNodes.length !== 1) return false;
  for (const attr of Array.from(el.attributes)) {
    if (!PRESERVED_TEXT_HOST_ATTRS.has(attr.name)) return false;
  }
  return true;
}

function isPlainStringSpanWrapper(el: HTMLElement): boolean {
  if (
    el.tagName !== 'SPAN' ||
    getAttr(el, 'data-editor-string') !== 'true' ||
    el.childNodes.length !== 1 ||
    el.firstChild?.nodeType !== 3
  ) {
    return false;
  }
  for (const attr of Array.from(el.attributes)) {
    if (
      attr.name !== 'data-editor-string' &&
      attr.name !== 'data-editor-length'
    ) {
      return false;
    }
  }
  return true;
}

function getWrappedPlainTextNode(el: HTMLElement): globalThis.Text | null {
  if (isPlainStringSpanWrapper(el)) {
    return el.firstChild as globalThis.Text;
  }
  if (!isPlainTextHostWrapper(el)) {
    return null;
  }
  const only = el.firstChild;
  if (!only) return null;
  if (only.nodeType === 3) return only as globalThis.Text;
  if (only.nodeType === 1 && isPlainStringSpanWrapper(only as HTMLElement)) {
    return (only as HTMLElement).firstChild as globalThis.Text;
  }
  return null;
}

function getSimpleLeafTextNode(
  domNode: Node,
  leaf: TextNode,
  hasCustomLeaf: boolean
): globalThis.Text | null {
  if (hasCustomLeaf || leaf.text.length === 0) return null;
  const tag = getStandardMarkTag(leaf);
  if (tag === undefined) return null;
  if (tag === null) {
    if (domNode.nodeType === 3) return domNode as globalThis.Text;
    if (domNode.nodeType === 1) {
      return getWrappedPlainTextNode(domNode as HTMLElement);
    }
    return null;
  }
  if (domNode.nodeType !== 1) return null;
  const el = domNode as HTMLElement;
  if (el.tagName === tag && el.attributes.length === 0) {
    return getSingleTextChild(el) ?? null;
  }
  if (isPlainTextHostWrapper(el) && el.firstChild?.nodeType === 1) {
    const markEl = el.firstChild as HTMLElement;
    if (markEl.tagName === tag && markEl.attributes.length === 0) {
      const direct = getSingleTextChild(markEl);
      if (direct) return direct;
      if (
        markEl.childNodes.length === 1 &&
        markEl.firstChild?.nodeType === 1 &&
        isPlainStringSpanWrapper(markEl.firstChild as HTMLElement)
      ) {
        return (markEl.firstChild as HTMLElement).firstChild as globalThis.Text;
      }
    }
  }
  return null;
}

function createLeafDomNode(
  doc: Document,
  leaf: TextNode,
  leafPath: Path,
  domSpec: DOMSpec | undefined,
  soleChild: boolean,
  forceSpan: boolean,
  hasCustomLeaf: boolean,
  kit?: CompiledKit,
  isTrailingBlockLeaf = false,
  isInlineHost = false,
  resolveKey?: (node: Descendant) => NodeKey,
  editor?: Editor
): Node | null {
  const domText = renderedLeafDomText(leaf.text, isTrailingBlockLeaf);
  const hasTrailingSentinel = domText.length !== leaf.text.length;
  if (isInlineHost && soleChild && leaf.text.length === 0 && !hasCustomLeaf) {
    const textSpan = doc.createElement('span');
    textSpan.setAttribute(ATTR_NODE, 'text');
    if (resolveKey) {
      const k = resolveKey(leaf);
      if (k !== undefined && k !== null) {
        textSpan.setAttribute(ATTR_NODE_KEY, String(k));
      }
    }
    const zw = doc.createElement('span');
    zw.setAttribute('data-editor-zero-width', 'n');
    zw.setAttribute('data-editor-length', '0');
    zw.textContent = '\uFEFF';
    textSpan.appendChild(zw);
    return textSpan;
  }
  if (!soleChild && leaf.text.length === 0 && !hasCustomLeaf) {
    return createEmptyZeroWidthTextSpan(doc, leaf, resolveKey);
  }
  if (
    soleChild &&
    !isInlineHost &&
    leaf.text.length === 0 &&
    !hasCustomLeaf &&
    isPlainTextLeaf(leaf)
  ) {
    return createEmptyBlockBreakTextSpan(doc, leaf, resolveKey);
  }
  if (!hasCustomLeaf && !forceSpan && leaf.text.length > 0) {
    const tag = getStandardMarkTag(leaf);
    if (tag === null) {
      const textSpan = doc.createElement('span');
      textSpan.setAttribute(ATTR_NODE, 'text');
      if (resolveKey) {
        const k = resolveKey(leaf);
        if (k !== undefined && k !== null) {
          textSpan.setAttribute(ATTR_NODE_KEY, String(k));
        }
      }
      const stringSpan = doc.createElement('span');
      stringSpan.setAttribute('data-editor-string', 'true');
      if (hasTrailingSentinel) {
        stringSpan.setAttribute('data-editor-length', String(leaf.text.length));
      }
      stringSpan.textContent = domText;
      textSpan.appendChild(stringSpan);
      return textSpan;
    }
    if (tag !== undefined) {
      const el = doc.createElement(tag.toLowerCase());
      if (hasTrailingSentinel) {
        const stringSpan = doc.createElement('span');
        stringSpan.setAttribute('data-editor-string', 'true');
        stringSpan.setAttribute('data-editor-length', String(leaf.text.length));
        stringSpan.textContent = domText;
        el.appendChild(stringSpan);
      } else {
        el.textContent = domText;
      }
      return el;
    }
  }
  const renderLeaf =
    domText !== leaf.text ? ({ ...leaf, text: domText } as TextNode) : leaf;
  const emitEmptyZeroWidth =
    (isInlineHost || !soleChild) && leaf.text.length === 0;
  const isEmptySoleBlockLeaf =
    soleChild && !isInlineHost && leaf.text.length === 0;
  const html = renderLeafToHtml(renderLeaf, leafPath, {
    domSpec,
    editor,
    emitEmptyBr: isEmptySoleBlockLeaf,
    emitEmptyZeroWidth,
    forceLeafSpan: forceSpan,
    includeEditorAttrs: true,
    kit,
    nodeKey:
      emitEmptyZeroWidth && resolveKey ? String(resolveKey(leaf)) : undefined,
  });
  if (!html) return null;
  if (isEmptySoleBlockLeaf && html === '<br data-editor-br="true">') {
    return createEmptyBlockBreakTextSpan(doc, leaf, resolveKey);
  }
  const tpl = doc.createElement('template');
  let result: Node | null;
  if ('content' in tpl && tpl.content) {
    tpl.innerHTML = html;
    result =
      tpl.content.childNodes.length <= 1 ? tpl.content.firstChild : tpl.content;
  } else {
    const fallback = doc.createElement('span');
    fallback.innerHTML = html;
    if (fallback.childNodes.length <= 1) {
      result = fallback.firstChild;
    } else {
      const frag = doc.createDocumentFragment();
      while (fallback.firstChild) frag.appendChild(fallback.firstChild);
      result = frag;
    }
  }
  if (isEmptySoleBlockLeaf && result) {
    if (result.nodeType === 1 && (result as HTMLElement).tagName === 'BR') {
      return createEmptyBlockBreakTextSpan(doc, leaf, resolveKey);
    }
    if (result.nodeType === 1) {
      const rootEl = result as HTMLElement;
      const br = rootEl.querySelector('br[data-editor-br="true"]');
      if (br) {
        const zw = doc.createElement('span');
        zw.setAttribute('data-editor-zero-width', 'n');
        zw.setAttribute('data-editor-length', '0');
        zw.appendChild(doc.createElement('br'));
        br.replaceWith(zw);
      }
      if (getAttr(rootEl, ATTR_NODE) === 'text') {
        if (resolveKey && !hasAttr(rootEl, ATTR_NODE_KEY)) {
          const k = resolveKey(leaf);
          if (k !== undefined && k !== null) {
            rootEl.setAttribute(ATTR_NODE_KEY, String(k));
          }
        }
        return rootEl;
      }
      const textSpan = doc.createElement('span');
      textSpan.setAttribute(ATTR_NODE, 'text');
      if (resolveKey) {
        const k = resolveKey(leaf);
        if (k !== undefined && k !== null) {
          textSpan.setAttribute(ATTR_NODE_KEY, String(k));
        }
      }
      textSpan.appendChild(rootEl);
      return textSpan;
    }
  }
  return result;
}

function shallowRecordEqual(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((k) => Object.is(a[k], b[k]));
}

function sameLeafSpecHint(
  a: DOMLeafSpecHint | undefined,
  b: DOMLeafSpecHint | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.className !== b.className) return false;
  if (!shallowRecordEqual(a.attrs, b.attrs)) return false;
  if (!shallowRecordEqual(a.style, b.style)) return false;
  const aTags = a.tags;
  const bTags = b.tags;
  if (aTags === bTags) return true;
  if (!aTags || !bTags || aTags.length !== bTags.length) return false;
  for (let i = 0; i < aTags.length; i += 1) {
    const at = aTags[i];
    const bt = bTags[i];
    if (at === bt) continue;
    if (typeof at === 'string' || typeof bt === 'string') return false;
    if (
      at.tag !== bt.tag ||
      at.className !== bt.className ||
      !shallowRecordEqual(at.attrs, bt.attrs) ||
      !shallowRecordEqual(at.style, bt.style)
    ) {
      return false;
    }
  }
  return true;
}

function sameLeafMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  return (
    aKeys.length === bKeys.length && aKeys.every((k) => Object.is(a[k], b[k]))
  );
}

function canPatchLeafTextInPlace(
  oldLeaf: TextNode,
  newLeaf: TextNode,
  leafPath: Path,
  domSpec: DOMSpec | undefined,
  kit: CompiledKit | undefined
): boolean {
  if (oldLeaf.text.length === 0 || newLeaf.text.length === 0) return false;
  if (!sameLeafMarks(oldLeaf, newLeaf)) return false;
  if (domSpec?.decorateTextLeaf) {
    const oldDecos = domSpec.decorateTextLeaf(oldLeaf, leafPath);
    const newDecos = domSpec.decorateTextLeaf(newLeaf, leafPath);
    if (
      (oldDecos && oldDecos.length > 0) ||
      (newDecos && newDecos.length > 0)
    ) {
      return false;
    }
  }
  if (
    domSpec?.leaf &&
    !sameLeafSpecHint(
      domSpec.leaf(oldLeaf, oldLeaf, leafPath),
      domSpec.leaf(newLeaf, newLeaf, leafPath)
    )
  ) {
    return false;
  }
  if (kit?.domLeafSpecs.length) {
    for (const fn of kit.domLeafSpecs) {
      if (
        !sameLeafSpecHint(
          fn(oldLeaf, oldLeaf, leafPath),
          fn(newLeaf, newLeaf, leafPath)
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function getSingleOwnLeafTextNode(domNode: Node): globalThis.Text | null {
  if (domNode.nodeType === 3) return domNode as globalThis.Text;
  if (domNode.nodeType !== 1) return null;
  const el = domNode as HTMLElement;
  if (
    el.tagName === 'BR' ||
    hasAttr(el, 'data-editor-zero-width') ||
    isEditorElementHost(el) ||
    isDecorationChrome(el)
  ) {
    return null;
  }
  let found: globalThis.Text | null = null;
  const walk = (parent: HTMLElement): boolean => {
    for (const child of parent.childNodes as unknown as Iterable<Node>) {
      if (child.nodeType === 3) {
        if (found) return false;
        found = child as globalThis.Text;
      } else if (child.nodeType === 1) {
        const chEl = child as HTMLElement;
        if (
          chEl.tagName === 'BR' ||
          hasAttr(chEl, 'data-editor-zero-width') ||
          isEditorElementHost(chEl) ||
          isDecorationChrome(chEl)
        ) {
          return false;
        }
        if (!walk(chEl)) return false;
      }
    }
    return true;
  };
  return walk(el) ? found : null;
}

function sameLeafDomStructure(a: Node, b: Node): boolean {
  if (
    a.nodeType === 1 &&
    isPlainTextHostWrapper(a as HTMLElement) &&
    !(b.nodeType === 1 && getAttr(b as HTMLElement, ATTR_NODE) === 'text') &&
    a.firstChild
  ) {
    return sameLeafDomStructure(a.firstChild, b);
  }
  if (
    b.nodeType === 3 &&
    a.nodeType === 1 &&
    isPlainStringSpanWrapper(a as HTMLElement)
  ) {
    return (
      (a.firstChild as globalThis.Text).data === (b as globalThis.Text).data
    );
  }
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType === 3) {
    return (a as globalThis.Text).data === (b as globalThis.Text).data;
  }
  if (a.nodeType !== 1) return false;
  const aEl = a as HTMLElement;
  const bEl = b as HTMLElement;
  if (
    aEl.tagName !== bEl.tagName ||
    isEditorElementHost(aEl) ||
    isEditorElementHost(bEl) ||
    aEl.childNodes.length !== bEl.childNodes.length
  ) {
    return false;
  }
  for (let k = 0; k < aEl.childNodes.length; k += 1) {
    if (!sameLeafDomStructure(aEl.childNodes[k], bEl.childNodes[k])) {
      return false;
    }
  }
  return true;
}

function syncLeafDomAttrsInPlace(existing: Node, next: Node): void {
  if (
    existing.nodeType === 1 &&
    isPlainTextHostWrapper(existing as HTMLElement) &&
    !(
      next.nodeType === 1 && getAttr(next as HTMLElement, ATTR_NODE) === 'text'
    ) &&
    existing.firstChild
  ) {
    syncLeafDomAttrsInPlace(existing.firstChild, next);
    return;
  }
  if (existing.nodeType !== 1 || next.nodeType !== 1) return;
  const exEl = existing as HTMLElement;
  const nxEl = next as HTMLElement;
  const preserveTextHostAttrs = getAttr(exEl, ATTR_NODE) === 'text';
  const nextNames = new Set<string>();
  for (const attr of Array.from(nxEl.attributes)) {
    nextNames.add(attr.name);
    if (exEl.getAttribute(attr.name) !== attr.value) {
      exEl.setAttribute(attr.name, attr.value);
    }
  }
  for (const attr of Array.from(exEl.attributes)) {
    if (!nextNames.has(attr.name)) {
      if (preserveTextHostAttrs && PRESERVED_TEXT_HOST_ATTRS.has(attr.name)) {
        continue;
      }
      exEl.removeAttribute(attr.name);
    }
  }
  for (let k = 0; k < exEl.childNodes.length; k += 1) {
    syncLeafDomAttrsInPlace(exEl.childNodes[k], nxEl.childNodes[k]);
  }
}

function patchInlineLeavesInPlace(
  doc: Document,
  container: HTMLElement,
  leaves: readonly TextNode[],
  blockPath: Path,
  domSpec?: DOMSpec,
  track?: DOMSyncTrack,
  kit?: CompiledKit,
  isInlineHost = false,
  oldLeaves?: readonly TextNode[],
  disableCustomInPlace = false,
  resolveKey?: (node: Descendant) => NodeKey,
  editor?: Editor
): void {
  const hasCustomLeaf = Boolean(
    domSpec?.leaf || domSpec?.decorateTextLeaf || kit?.domLeafSpecs.length
  );
  const soleChild = leaves.length === 1;
  let lastNonEmptyLeafIdx = leaves.length - 1;
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    if (leaves[i].text.length > 0) {
      lastNonEmptyLeafIdx = i;
      break;
    }
  }
  const emitted: Array<{
    readonly forceSpan: boolean;
    readonly index: number;
    readonly isTrailing: boolean;
    readonly leaf: TextNode;
  }> = [];
  for (let leafIdx = 0; leafIdx < leaves.length; leafIdx += 1) {
    const leaf = leaves[leafIdx];
    const prev = emitted.at(-1);
    emitted.push({
      forceSpan:
        prev !== undefined &&
        !hasCustomLeaf &&
        isPlainTextLeaf(prev.leaf) &&
        isPlainTextLeaf(leaf),
      index: leafIdx,
      isTrailing: leafIdx === lastNonEmptyLeafIdx,
      leaf,
    });
  }

  const domKids = Array.from(container.childNodes).filter(
    (child) => !isNonLeafChromeNode(child)
  );
  let oldAligned: readonly TextNode[] | null = null;
  if (
    oldLeaves &&
    !disableCustomInPlace &&
    domKids.length === emitted.length &&
    oldLeaves.length === emitted.length
  ) {
    oldAligned = oldLeaves;
  }

  let start = 0;
  let oldEnd = domKids.length;
  let newEnd = emitted.length;
  const syncSimpleLeaf = (
    tn: globalThis.Text,
    leaf: TextNode,
    isTrailing: boolean
  ) => {
    const domText = renderedLeafDomText(leaf.text, isTrailing);
    if (tn.data !== domText) {
      patchTextNodeMinimal(tn, domText, container, track);
    }
    syncTrailingSoftBreakLength(tn, leaf.text, domText);
  };

  const getPatchableLeafText = (
    domIdx: number,
    emittedIdx: number
  ): globalThis.Text | null => {
    const entry = emitted[emittedIdx];
    if (!entry.forceSpan) {
      const simple = getSimpleLeafTextNode(
        domKids[domIdx],
        entry.leaf,
        hasCustomLeaf
      );
      if (simple) return simple;
    }
    if (
      oldAligned &&
      domIdx === emittedIdx &&
      canPatchLeafTextInPlace(
        oldAligned[emittedIdx],
        entry.leaf,
        [...blockPath, entry.index],
        domSpec,
        kit
      )
    ) {
      return getSingleOwnLeafTextNode(domKids[domIdx]);
    }
    return null;
  };

  while (start < oldEnd && start < newEnd) {
    const tn = getPatchableLeafText(start, start);
    if (!tn) break;
    syncSimpleLeaf(tn, emitted[start].leaf, emitted[start].isTrailing);
    start += 1;
  }

  while (oldEnd > start && newEnd > start) {
    const tn = getPatchableLeafText(oldEnd - 1, newEnd - 1);
    if (!tn) break;
    syncSimpleLeaf(
      tn,
      emitted[newEnd - 1].leaf,
      emitted[newEnd - 1].isTrailing
    );
    oldEnd -= 1;
    newEnd -= 1;
  }

  const refNode = oldEnd < domKids.length ? domKids[oldEnd] : null;
  const createdNodes: Node[] = [];
  for (let i = start; i < newEnd; i += 1) {
    const created = createLeafDomNode(
      doc,
      emitted[i].leaf,
      [...blockPath, emitted[i].index],
      domSpec,
      soleChild,
      emitted[i].forceSpan,
      hasCustomLeaf,
      kit,
      emitted[i].isTrailing,
      isInlineHost,
      resolveKey,
      editor
    );
    if (!created) continue;
    if (created.nodeType === 11) {
      while (created.firstChild) {
        const child = created.firstChild;
        child.remove();
        createdNodes.push(child);
      }
    } else {
      createdNodes.push(created);
    }
  }

  const oldSlice = domKids.slice(start, oldEnd);
  let mStart = 0;
  let mOldEnd = oldSlice.length;
  let mNewEnd = createdNodes.length;
  while (
    mStart < mOldEnd &&
    mStart < mNewEnd &&
    sameLeafDomStructure(oldSlice[mStart], createdNodes[mStart])
  ) {
    syncLeafDomAttrsInPlace(oldSlice[mStart], createdNodes[mStart]);
    mStart += 1;
  }
  while (
    mOldEnd > mStart &&
    mNewEnd > mStart &&
    sameLeafDomStructure(oldSlice[mOldEnd - 1], createdNodes[mNewEnd - 1])
  ) {
    syncLeafDomAttrsInPlace(oldSlice[mOldEnd - 1], createdNodes[mNewEnd - 1]);
    mOldEnd -= 1;
    mNewEnd -= 1;
  }

  const mRefNode = mOldEnd < oldSlice.length ? oldSlice[mOldEnd] : refNode;
  for (let i = mStart; i < mOldEnd; i += 1) {
    if (track?.node && oldSlice[i].contains(track.node)) track.written = true;
    safeRemoveNode(oldSlice[i]);
  }
  for (let i = mStart; i < mNewEnd; i += 1) {
    insertBeforeOrAppend(container, createdNodes[i], mRefNode);
    if (track) track.written = true;
  }
}

function isIgnoredRuntimeWrapperAttr(lower: string): boolean {
  return lower === 'dir' || lower.startsWith('data-table-');
}

function wrappersMatchDom(
  domEl: HTMLElement,
  rawWrappers: DOMElementSpecHint['wrappers']
): boolean {
  const validWrappers = Array.isArray(rawWrappers)
    ? rawWrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
    : [];
  if (validWrappers.length > 0 !== hasAttr(domEl, ATTR_WRAPPERS)) {
    return false;
  }
  let cur: HTMLElement = domEl;
  for (let i = 0; i < validWrappers.length; i += 1) {
    let child: HTMLElement | null = null;
    for (const candidate of cur.children as unknown as Iterable<HTMLElement>) {
      if (isIgnoredWrapperSibling(candidate)) continue;
      if (child !== null) return false;
      child = candidate;
    }
    const w = validWrappers[i];
    if (
      !child ||
      isEditorElementHost(child) ||
      child.tagName !== sanitizeTag(w.tag, 'div').toUpperCase() ||
      (i === validWrappers.length - 1) !==
        (getAttr(child, 'data-dom-content') === 'true')
    ) {
      return false;
    }
    const resolved = resolveSanitizedAttrs(w.attrs, w.className, w.style);
    const ignorePassiveTableRuntimeStyle =
      resolved.style === '' &&
      child.tagName === 'TABLE' &&
      getAttr(child, 'data-table-passive') === 'true';
    if (
      (child.className || '') !== resolved.className ||
      (!ignorePassiveTableRuntimeStyle &&
        (getAttr(child, 'style') ?? '') !== resolved.style)
    ) {
      return false;
    }
    let matchedSpecAttrCount = 0;
    for (const attr of Array.from(child.attributes)) {
      const lower = attr.name.toLowerCase();
      if (
        lower === 'class' ||
        lower === 'style' ||
        isProtectedEditorAttr(lower)
      ) {
        continue;
      }
      const specEntry = resolved.attrs.get(lower);
      if (specEntry !== undefined) {
        if (specEntry.value !== attr.value) return false;
        matchedSpecAttrCount += 1;
        continue;
      }
      if (isIgnoredRuntimeWrapperAttr(lower)) {
        continue;
      }
      return false;
    }
    if (matchedSpecAttrCount !== resolved.attrs.size) return false;
    cur = child;
  }
  return true;
}

const CORE_INTERNAL_EDITOR_ATTRS = new Set([
  'data-editor',
  'data-editor-align',
  'data-editor-external-text',
  'data-editor-external-text-path',
  'data-editor-inline',
  'data-editor-length',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-root',
  'data-editor-string',
  'data-editor-type',
  'data-editor-virtualized',
  'data-editor-void',
  'data-editor-zero-width',
]);
const SAFE_EXTRA_EDITOR_ATTR_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const appliedExtraEditorAttrs = new WeakMap<HTMLElement, Set<string>>();

function syncExtraEditorSpecAttrs(
  domEl: HTMLElement,
  spec: DOMElementSpecHint
): void {
  const prev = appliedExtraEditorAttrs.get(domEl);
  let nextSet: Set<string> | undefined;
  if (spec.attrs) {
    for (const [k, v] of Object.entries(spec.attrs)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (
        !lower.startsWith('data-editor-') ||
        lower === 'data-editor-value' ||
        CORE_INTERNAL_EDITOR_ATTRS.has(lower) ||
        !SAFE_EXTRA_EDITOR_ATTR_RE.test(k)
      ) {
        continue;
      }
      setAttrIfChanged(domEl, k, v);
      (nextSet ??= new Set()).add(k);
    }
  }
  if (prev) {
    for (const oldKey of prev) {
      if (!nextSet?.has(oldKey)) {
        domEl.removeAttribute(oldKey);
      }
    }
  }
  if (nextSet && nextSet.size > 0) {
    appliedExtraEditorAttrs.set(domEl, nextSet);
  } else if (prev) {
    appliedExtraEditorAttrs.delete(domEl);
  }
}

function syncInjectedEditorAttrsInSubtree(
  domEl: HTMLElement,
  node: Descendant,
  path: Path,
  domSpec?: DOMSpec,
  kit?: CompiledKit,
  schema?: CompiledSchema,
  editor?: Editor,
  insideInline = false
): void {
  if (!isElementNode(node)) return;
  if (!kit?.injects.length && !domSpec?.element && !kit?.domElementSpecs.size) {
    return;
  }
  const kitElFn = kit?.domElementSpecs.get(node.type);
  const rawSpec: DOMElementSpecHint = domSpec?.element
    ? domSpec.element(node, path)
    : kitElFn
      ? kitElFn(node, path)
      : defaultElementSpec(node, {
          includeEditorAttrs: true,
          insideInline,
          schema,
        });
  const injectedSpec = kit?.injects.length
    ? applyKitInjectsToSpec(rawSpec, node, path, kit, editor)
    : rawSpec;
  syncExtraEditorSpecAttrs(domEl, injectedSpec);
  const childElements = node.children.filter(isElementNode);
  if (childElements.length === 0) return;
  const container = getContentContainer(domEl);
  const domKids = getDirectEditorElements(container);
  if (domKids.length !== childElements.length) return;
  const childInsideInline =
    insideInline ||
    Boolean(schema?.isInline(node.type)) ||
    INLINE_CONTENT_TAGS.has(sanitizeTag(injectedSpec.tag, 'div'));
  let elemOrd = 0;
  for (let i = 0; i < node.children.length; i += 1) {
    const ch = node.children[i];
    if (!isElementNode(ch)) continue;
    const chDom = domKids[elemOrd];
    elemOrd += 1;
    if (chDom) {
      syncInjectedEditorAttrsInSubtree(
        chDom,
        ch,
        [...path, i],
        domSpec,
        kit,
        schema,
        editor,
        childInsideInline
      );
    }
  }
}

function applySanitizedSpecToElement(
  domEl: HTMLElement,
  spec: DOMElementSpecHint,
  track?: DOMSyncTrack,
  preserveAlign = false
): void {
  const resolved = resolveSanitizedAttrs(
    spec.attrs,
    spec.className,
    spec.style
  );

  // Remove stale non-protected user attributes (including initial/SSR attrs and default href/colspan/rowspan)
  const toRemove: string[] = [];
  for (const attr of Array.from(domEl.attributes)) {
    const lower = attr.name.toLowerCase();
    if (
      lower === 'class' ||
      lower === 'style' ||
      (preserveAlign && lower === ATTR_ALIGN) ||
      isProtectedEditorAttr(lower) ||
      resolved.attrs.has(lower)
    ) {
      continue;
    }
    toRemove.push(attr.name);
  }
  for (const name of toRemove) domEl.removeAttribute(name);
  for (const entry of resolved.attrs.values()) {
    setAttrIfChanged(domEl, entry.name, entry.value);
  }
  syncExtraEditorSpecAttrs(domEl, spec);

  if (resolved.className) {
    if (domEl.className !== resolved.className) {
      domEl.className = resolved.className;
    }
  } else if (hasAttr(domEl, 'class')) {
    domEl.removeAttribute('class');
  }

  syncAttr(domEl, 'style', resolved.style);
  if (syncAttr(domEl, ATTR_FOREIGN, spec.foreignSurface) && track) {
    track.structural = true;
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

function parseWidgetKey(rawKey: string): NodeKey {
  const num = Number(rawKey);
  if (Number.isFinite(num) && String(num) === rawKey) {
    return num as unknown as NodeKey;
  }
  return rawKey;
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
  if (!state) {
    return Array.from(contentDOM.children) as HTMLElement[];
  }
  const seen = new Set<HTMLElement>();
  const out: HTMLElement[] = [];
  for (const ch of state.ordered) {
    if (!seen.has(ch)) {
      seen.add(ch);
      out.push(ch);
    }
  }
  for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
    if (!seen.has(ch)) {
      seen.add(ch);
      out.push(ch);
    }
  }
  return out;
}

/** Collects all widget node keys mounted within a DOM subtree. */
export function collectWidgetKeysInSubtree(rootEl: HTMLElement): NodeKey[] {
  const keys: NodeKey[] = [];
  const visit = (el: HTMLElement) => {
    const rawKey = getAttr(el, ATTR_WIDGET_KEY);
    if (rawKey) {
      keys.push(parseWidgetKey(rawKey));
      if (!hasAttr(el, ATTR_FOREIGN)) {
        const { contentDOM } = extractWidgetContainers(el);
        if (contentDOM) {
          for (const ch of collectContentDOMChildren(contentDOM)) {
            visit(ch);
          }
        }
      }
      return;
    }
    if (hasAttr(el, ATTR_WIDGET_PORTAL) || hasAttr(el, ATTR_FOREIGN)) return;
    for (const ch of el.children as unknown as Iterable<HTMLElement>) visit(ch);
  };
  visit(rootEl);
  return keys;
}

/** Internal DOM reconciler interface for patching elements and syncing widget holes. */
export interface DomReconcilerCore {
  readonly activeHoles: Map<NodeKey, WidgetHoleInfo>;
  readonly clearHoles: () => boolean;
  readonly emitHolesSynced: (force?: boolean) => void;
  readonly fastUpdateWidgetHole: (
    widgetEl: HTMLElement,
    contentDOM: HTMLElement,
    key: NodeKey,
    node: ElementNode
  ) => boolean;
  readonly hasActiveWidgets: () => boolean;
  readonly isWidgetElementNode: (el: ElementNode, path?: Path) => boolean;
  readonly markHolesDirty: () => void;
  readonly patchElementInPlace: (
    domEl: EditorDomElement,
    oldNode: Descendant | undefined,
    newNode: Descendant,
    path: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track?: DOMSyncTrack,
    forceSpecRefresh?: boolean,
    isTopLevel?: boolean,
    insideInline?: boolean,
    hasLeafRefresh?: boolean
  ) => EditorDomElement;
  readonly portalCache: Map<NodeKey, HTMLElement>;
  readonly reconcileKeyedChildren: (
    container: HTMLElement,
    getDomChild: (i: number) => EditorDomElement | undefined,
    domCount: number,
    getOldNode: (i: number) => Descendant | undefined,
    getNewNode: (i: number) => Descendant | undefined,
    start: number,
    prevEnd: number,
    nextEnd: number,
    parentPath: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track: DOMSyncTrack | undefined,
    isTopLevel: boolean,
    forceSpecRefresh?: boolean,
    insideInline?: boolean,
    trailingAnchor?: Element | null
  ) => void;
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

  const hasActiveWidgets = (): boolean => {
    if (!widgetHooks) return false;
    const wt = widgetHooks.widgetTypes?.();
    return wt !== undefined ? wt.size > 0 : true;
  };
  const activeWidgets = () => (hasActiveWidgets() ? widgetHooks : undefined);

  const emitHolesSynced = (force = false): void => {
    if (!force && !holesDirtyInPass) return;
    holesDirtyInPass = false;
    widgetHooks?.onSyncHoles?.(activeHoles);
  };

  const clearHoles = (): boolean => {
    const hadHoles = activeHoles.size > 0;
    if (hadHoles) {
      for (const k of activeHoles.keys()) widgetHooks?.onHoleRemoved?.(k);
    }
    activeHoles.clear();
    portalCache.clear();
    return hadHoles;
  };

  const fastUpdateWidgetHole = (
    widgetEl: HTMLElement,
    contentDOM: HTMLElement,
    key: NodeKey,
    node: ElementNode
  ): boolean => {
    if (!hasActiveWidgets() || portalCache.has(key)) return false;
    const prevHole = activeHoles.get(key);
    if (
      !prevHole ||
      prevHole.contentDOM !== contentDOM ||
      !widgetEl.contains(prevHole.container)
    ) {
      return false;
    }
    if (prevHole.node !== node) {
      const updatedHole: WidgetHoleInfo = {
        container: prevHole.container,
        contentDOM: prevHole.contentDOM,
        key,
        node,
      };
      activeHoles.set(key, updatedHole);
      widgetHooks?.onHoleUpdated?.(updatedHole);
      holesDirtyInPass = true;
    }
    return true;
  };

  const indexWidgetModelByKey = (
    node: Descendant,
    resolveKey: (n: Descendant) => NodeKey,
    out: Map<string, { readonly key: NodeKey; readonly node: ElementNode }>
  ): void => {
    if (!isElementNode(node)) return;
    const key = resolveKey(node);
    out.set(String(key), { key, node });
    for (const child of node.children) {
      indexWidgetModelByKey(child, resolveKey, out);
    }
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
    let modelByKey: Map<
      string,
      { readonly key: NodeKey; readonly node: ElementNode }
    > | null = null;
    let changed = false;
    const visit = (el: HTMLElement) => {
      const rawKey = getAttr(el, ATTR_WIDGET_KEY);
      if (rawKey) {
        let entry:
          | { readonly key: NodeKey; readonly node: ElementNode }
          | undefined;
        if (el === rootEl && isElementNode(modelNode)) {
          const rootKey = resolveKey(modelNode);
          if (String(rootKey) === rawKey) {
            entry = { key: rootKey, node: modelNode };
          }
        }
        if (!entry) {
          if (!modelByKey) {
            modelByKey = new Map();
            indexWidgetModelByKey(modelNode, resolveKey, modelByKey);
          }
          entry = modelByKey.get(rawKey);
        }
        if (entry) {
          const { key, node: matched } = entry;
          stripStrayWidgetHostChildren(el);
          const extracted = extractWidgetContainers(el);
          const { portalEl } = extracted;
          const liveHoleForMove = activeHoles.get(key);
          const cachedPortal =
            portalCache.get(key) ??
            (liveHoleForMove &&
            liveHoleForMove.container !== portalEl &&
            !el.contains(liveHoleForMove.container)
              ? liveHoleForMove.container
              : undefined);
          let { contentDOM } = extracted;
          if (!contentDOM && cachedPortal && cachedPortal !== portalEl) {
            contentDOM = findReparentedContent(cachedPortal, el);
          }
          const activeSchema = getSchema();
          const isVoid = Boolean(activeSchema?.isVoid(matched.type));
          normalizeBlockVoidPortal(
            activeSchema,
            matched,
            portalEl,
            el,
            isReadOnly()
          );
          contentDOM = ensureVoidContentDOM(
            doc,
            activeSchema,
            isReadOnly(),
            el,
            matched,
            contentDOM,
            resolveKey
          );
          if (contentDOM && !isVoid) {
            if (isReadOnly()) {
              setAttrIfChanged(contentDOM, ATTR_CE, 'false');
            } else if (
              getAttr(contentDOM, ATTR_CE) === 'false' ||
              hasAttr(contentDOM, 'data-editor-spacer')
            ) {
              contentDOM.removeAttribute(ATTR_CE);
            }
          }
          if (contentDOM) {
            (
              contentDOM as { __edLogicalParent?: HTMLElement | null }
            ).__edLogicalParent = el;
            (
              el as { __edWidgetContent?: HTMLElement | null }
            ).__edWidgetContent = contentDOM;
          }
          let activePortal = portalEl;
          if (cachedPortal && cachedPortal !== portalEl) {
            if (contentDOM) {
              const oldContent = findReparentedContent(cachedPortal, el);
              if (oldContent && oldContent !== contentDOM) {
                oldContent.replaceWith(contentDOM);
              }
            }
            portalEl.replaceWith(cachedPortal);
            activePortal = cachedPortal;
            portalCache.delete(key);
            if (!isVoid) {
              stripStrayWidgetPortalTextNodes(el, activePortal, contentDOM);
            }
          }
          if (activePortal !== el) {
            (
              activePortal as { __edLogicalParent?: HTMLElement | null }
            ).__edLogicalParent = el;
          }
          const prevHole = activeHoles.get(key);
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
            (prevHole
              ? widgetHooks?.onHoleUpdated
              : widgetHooks?.onHoleAdded)?.(hole);
            changed = true;
          }
          if (
            contentDOM &&
            !hasAttr(el, ATTR_FOREIGN) &&
            matched.children.some(isElementNode)
          ) {
            for (const ch of collectContentDOMChildren(contentDOM)) {
              visit(ch);
            }
          }
          return;
        }
      }
      if (hasAttr(el, ATTR_WIDGET_PORTAL) || hasAttr(el, ATTR_FOREIGN)) return;
      for (const ch of el.children as unknown as Iterable<HTMLElement>) {
        visit(ch);
      }
    };
    visit(rootEl);
    if (changed) holesDirtyInPass = true;
    return changed;
  };

  const removeHolesInSubtree = (
    rootEl: HTMLElement,
    preservePortals = false
  ): boolean => {
    if (activeHoles.size === 0) return false;
    let changed = false;
    for (const key of collectWidgetKeysInSubtree(rootEl)) {
      const hole = activeHoles.get(key);
      // Only remove/preserve if this subtree still owns the live portal container (cross-block moveNode safety)
      if (!hole || !rootEl.contains(hole.container)) continue;
      if (preservePortals) {
        portalCache.set(key, hole.container);
      } else {
        activeHoles.delete(key);
        portalCache.delete(key);
        widgetHooks?.onHoleRemoved?.(key);
        changed = true;
      }
    }
    if (changed) holesDirtyInPass = true;
    return changed;
  };

  const isWidgetElementNode = (el: ElementNode, path?: Path): boolean => {
    if (!hasActiveWidgets()) return false;
    const wt = widgetHooks?.widgetTypes?.();
    return wt
      ? wt.has(el.type)
      : widgetHooks?.isWidgetElement?.(el, path ?? []) === true;
  };

  const createBlock = (
    node: Descendant,
    resolveKey: (n: Descendant) => NodeKey,
    topIdx: number | undefined,
    path: Path,
    insideInline = false
  ): EditorDomElement => {
    const created = createBlockElementFromHtml(
      doc,
      node,
      topIdx,
      domSpec,
      activeWidgets(),
      resolveKey,
      getSchema(),
      getKit(),
      path,
      isReadOnly(),
      insideInline,
      editor
    );
    if (isElementNode(node)) {
      setAttrIfChanged(created, ATTR_NODE_KEY, String(resolveKey(node)));
      syncInjectedEditorAttrsInSubtree(
        created,
        node,
        path,
        domSpec,
        getKit(),
        getSchema(),
        editor,
        insideInline
      );
    }
    ensureTrailingSoftBreakSentinel(created, node, resolveKey);
    ensureEmptyBlockTextHosts(created, node, resolveKey, getSchema());
    return created;
  };

  const replaceElementPreservingSurvivors = (
    domEl: EditorDomElement,
    newNode: Descendant,
    path: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track?: DOMSyncTrack,
    isTopLevel = false,
    insideInline = false,
    deferredOldKeys?: Set<NodeKey>
  ): EditorDomElement => {
    const oldKeys =
      activeHoles.size > 0 ? collectWidgetKeysInSubtree(domEl) : [];
    if (oldKeys.length > 0) removeHolesInSubtree(domEl, true);
    const nextEl = createBlock(
      newNode,
      resolveKey,
      isTopLevel ? path[0] : undefined,
      path,
      insideInline
    );
    if (isTopLevel) {
      nextEl.__edBlockIdx = path[0];
    }
    const parent = domEl.parentNode;
    if (!parent) return nextEl;
    domEl.after(nextEl);
    safeRemoveNode(domEl);
    const survivingKeys = new Set<NodeKey>();
    if (hasActiveWidgets()) {
      for (const k of collectWidgetKeysInSubtree(nextEl)) survivingKeys.add(k);
      syncHolesInSubtree(nextEl, newNode, resolveKey);
    }
    for (const oldKey of oldKeys) {
      if (survivingKeys.has(oldKey)) continue;
      if (deferredOldKeys) {
        deferredOldKeys.add(oldKey);
        continue;
      }
      const liveHole = activeHoles.get(oldKey);
      if (liveHole && editable.contains(liveHole.container)) continue;
      portalCache.delete(oldKey);
      if (activeHoles.delete(oldKey)) {
        widgetHooks?.onHoleRemoved?.(oldKey);
        holesDirtyInPass = true;
      }
    }
    if (track) {
      track.written = true;
      track.structural = true;
    }
    return nextEl;
  };

  const reconcileKeyedChildren = (
    container: HTMLElement,
    getDomChild: (i: number) => EditorDomElement | undefined,
    domCount: number,
    getOldNode: (i: number) => Descendant | undefined,
    getNewNode: (i: number) => Descendant | undefined,
    start: number,
    prevEnd: number,
    nextEnd: number,
    parentPath: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track: DOMSyncTrack | undefined,
    isTopLevel: boolean,
    forceSpecRefresh = false,
    insideInline = false,
    trailingAnchor: Element | null = null
  ): void => {
    const kit = getKit();
    const schema = getSchema();
    const oldSpan = prevEnd - start;
    const newSpan = nextEnd - start;

    // Fast path: 1-to-1 in-place patch (O(1), zero array allocation on 10k-block docs)
    if (oldSpan === 1 && newSpan === 1) {
      const domEl = getDomChild(start);
      const newNode = getNewNode(start);
      if (domEl && newNode) {
        patchElementInPlace(
          domEl,
          getOldNode(start) ?? domEl.__edNode,
          newNode,
          [...parentPath, start],
          resolveKey,
          track,
          forceSpecRefresh,
          isTopLevel,
          insideInline
        );
        return;
      }
    }

    // Fast path: 1-to-2 top-level block split (Enter key on 10k-block docs: O(1), zero HTMLCollection.length/Map overhead)
    if (oldSpan === 1 && newSpan === 2 && isTopLevel) {
      const domEl = getDomChild(start);
      const oldNode0 = getOldNode(start) ?? domEl?.__edNode;
      const newNode0 = getNewNode(start);
      const newNode1 = getNewNode(start + 1);
      const oldKey0 =
        domEl?.__edKey ??
        (oldNode0 !== undefined ? resolveKey(oldNode0) : undefined);
      if (
        domEl &&
        newNode0 &&
        newNode1 &&
        oldKey0 !== undefined &&
        oldKey0 === resolveKey(newNode0)
      ) {
        const patched0 = patchElementInPlace(
          domEl,
          oldNode0,
          newNode0,
          [start],
          resolveKey,
          track,
          forceSpecRefresh,
          true
        );
        const hasCustomLeafOrInject = Boolean(
          domSpec?.decorateTextLeaf ||
          kit?.domLeafSpecs.length ||
          kit?.injects.length ||
          kit?.slots.get('wrapNodeChildren')?.length
        );
        const isPlainOwnParagraph = (n: ElementNode): boolean => {
          for (const k in n) {
            if (k !== 'type' && k !== 'children') return false;
          }
          return true;
        };
        const newLeaf1 =
          isElementNode(newNode1) &&
          newNode1.children.length === 1 &&
          isTextNode(newNode1.children[0]) &&
          isPlainTextLeaf(newNode1.children[0])
            ? newNode1.children[0]
            : null;
        const plainLeafSpec =
          newLeaf1 !== null && domSpec?.leaf
            ? domSpec.leaf({}, newLeaf1, [start + 1, 0])
            : null;
        const hasPlainLeafWrapper = Boolean(
          plainLeafSpec &&
          ((plainLeafSpec.tags && plainLeafSpec.tags.length > 0) ||
            plainLeafSpec.attrs ||
            plainLeafSpec.className ||
            plainLeafSpec.style)
        );
        const canClonePlainParagraph =
          !hasCustomLeafOrInject &&
          !hasPlainLeafWrapper &&
          newLeaf1 !== null &&
          isElementNode(newNode0) &&
          isElementNode(newNode1) &&
          newNode0.type === newNode1.type &&
          (newNode1.type === 'paragraph' || newNode1.type === 'p') &&
          !isWidgetElementNode(newNode0, [start]) &&
          !isWidgetElementNode(newNode1, [start + 1]) &&
          !kit?.domElementSpecs.has(newNode1.type) &&
          isPlainOwnParagraph(newNode0) &&
          isPlainOwnParagraph(newNode1) &&
          (!domSpec?.element ||
            domSpec.element(newNode1, [start + 1]) ===
              domSpec.element(newNode0, [start])) &&
          (patched0.childNodes.length === 0 ||
            (patched0.childNodes.length === 1 &&
              (patched0.firstChild?.nodeType === 3 ||
                (patched0.firstChild as Element | null)?.tagName === 'BR')));
        let nextEl: EditorDomElement;
        if (canClonePlainParagraph && newLeaf1 !== null) {
          const pEl = patched0.cloneNode(false) as EditorDomElement;
          const newKey1 = resolveKey(newNode1);
          pEl.setAttribute(ATTR_NODE_KEY, String(newKey1));
          const rawTxt = newLeaf1.text;
          const txt = renderedLeafDomText(rawTxt, true);
          if (txt.length > 0) {
            const tn = doc.createTextNode(txt);
            pEl.appendChild(tn);
            syncTrailingSoftBreakLength(tn, rawTxt, txt);
            pEl.__edTextNode = tn;
          } else {
            pEl.appendChild(doc.createElement('br'));
          }
          pEl.__edNode = newNode1;
          pEl.__edBlockIdx = start + 1;
          pEl.__edKey = newKey1;
          nextEl = pEl;
        } else {
          nextEl = createBlock(newNode1, resolveKey, start + 1, [start + 1]);
          if (hasActiveWidgets()) {
            syncHolesInSubtree(nextEl, newNode1, resolveKey);
          }
        }
        patched0.after(nextEl);
        if (track) track.structural = true;
        return;
      }
    }

    // Fast path: 2-to-1 top-level block merge (Backspace merge / Undo of Enter split: O(1), zero Map/Set overhead)
    if (oldSpan === 2 && newSpan === 1 && isTopLevel) {
      const domEl0 = getDomChild(start);
      const domEl1 = getDomChild(start + 1);
      const oldNode0 = getOldNode(start) ?? domEl0?.__edNode;
      const newNode0 = getNewNode(start);
      const oldKey0 =
        domEl0?.__edKey ??
        (oldNode0 !== undefined ? resolveKey(oldNode0) : undefined);
      if (
        domEl0 &&
        domEl1 &&
        newNode0 &&
        oldKey0 !== undefined &&
        oldKey0 === resolveKey(newNode0) &&
        (!hasActiveWidgets() ||
          (!hasAttr(domEl1, ATTR_WIDGET_KEY) &&
            domEl1.querySelector(`[${ATTR_WIDGET_KEY}]`) === null))
      ) {
        if (track?.node && domEl1.contains(track.node)) track.written = true;
        safeRemoveNode(domEl1);
        patchElementInPlace(
          domEl0,
          oldNode0,
          newNode0,
          [start],
          resolveKey,
          track,
          forceSpecRefresh,
          true
        );
        if (track) track.structural = true;
        return;
      }
    }

    // Snapshot live DOM children for [start, prevEnd) and refAfter BEFORE mutating container.
    const liveDomChildren = new Array<EditorDomElement | undefined>(
      Math.max(0, prevEnd - start)
    );
    for (let i = start; i < prevEnd; i += 1) {
      liveDomChildren[i - start] = getDomChild(i);
    }
    let nextSibling: Element | null =
      prevEnd < domCount ? (getDomChild(prevEnd) ?? null) : trailingAnchor;

    // Build old NodeKey -> DOM map across [start, prevEnd)
    const keyToOld = new Map<
      NodeKey,
      { readonly el: EditorDomElement; readonly node: Descendant | undefined }
    >();
    const oldEntries: Array<{
      readonly el: EditorDomElement;
      readonly key: NodeKey | undefined;
    }> = [];
    for (let i = start; i < prevEnd; i += 1) {
      const el = liveDomChildren[i - start];
      if (!el) continue;
      const oldNode = getOldNode(i) ?? el.__edNode;
      const key =
        el.__edKey ?? (oldNode !== undefined ? resolveKey(oldNode) : undefined);
      oldEntries.push({ el, key });
      if (key !== undefined && !keyToOld.has(key)) {
        keyToOld.set(key, { el, node: oldNode });
      }
    }

    // Determine reused keys; remove unmatched old elements first while preserving moved widget portals until pass end.
    const deferredOldKeys =
      activeHoles.size > 0 ? new Set<NodeKey>() : undefined;
    const usedKeys = new Set<NodeKey>();
    for (let i = start; i < nextEnd; i += 1) {
      const n = getNewNode(i);
      if (!n) continue;
      const key = resolveKey(n);
      if (keyToOld.has(key)) usedKeys.add(key);
    }
    for (const entry of oldEntries) {
      if (entry.key !== undefined && usedKeys.has(entry.key)) continue;
      if (track?.node && entry.el.contains(track.node)) track.written = true;
      if (deferredOldKeys) {
        for (const k of collectWidgetKeysInSubtree(entry.el)) {
          deferredOldKeys.add(k);
        }
        removeHolesInSubtree(entry.el, true);
      }
      safeRemoveNode(entry.el);
    }

    const prevBeforeNext = () =>
      nextSibling
        ? nextSibling.previousElementSibling
        : container.lastElementChild;
    const finalizeInserted = (
      el: EditorDomElement,
      node: Descendant,
      blockIdx: number | undefined,
      childPath?: Path
    ) => {
      hydrateNewBlockElement(el, node, blockIdx, resolveKey);
      if (isElementNode(node)) {
        setAttrIfChanged(el, ATTR_NODE_KEY, String(resolveKey(node)));
        syncInjectedEditorAttrsInSubtree(
          el,
          node,
          blockIdx !== undefined ? [blockIdx] : (childPath ?? parentPath),
          domSpec,
          kit,
          schema,
          editor,
          insideInline
        );
      }
      ensureTrailingSoftBreakSentinel(el, node, resolveKey);
      if (hasActiveWidgets()) syncHolesInSubtree(el, node, resolveKey);
      nextSibling = el;
    };

    // Backwards nextSibling cursor: stationary reused siblings stay put; contiguous new runs batch-insert cleanly.
    let cursor = nextEnd - 1;
    while (cursor >= start) {
      const node = getNewNode(cursor);
      if (!node) {
        cursor -= 1;
        continue;
      }
      const reused = keyToOld.get(resolveKey(node));
      if (reused) {
        if (reused.el.nextElementSibling !== nextSibling) {
          insertBeforeOrAppend(container, reused.el, nextSibling);
          if (track) {
            track.structural = true;
            if (track.node && reused.el.contains(track.node)) {
              track.written = true;
            }
          }
        }
        nextSibling = patchElementInPlace(
          reused.el,
          reused.node,
          node,
          [...parentPath, cursor],
          resolveKey,
          track,
          forceSpecRefresh,
          isTopLevel,
          insideInline,
          Boolean(forceSpecRefresh && domSpec?.decorateTextLeaf),
          deferredOldKeys
        );
        cursor -= 1;
        continue;
      }

      // Collect contiguous new run [runStart..runEnd]
      const runEnd = cursor;
      let runStart = cursor;
      while (runStart > start) {
        const prevNode = getNewNode(runStart - 1);
        if (!prevNode || keyToOld.has(resolveKey(prevNode))) break;
        runStart -= 1;
      }
      const runNodes: Descendant[] = [];
      for (let j = runStart; j <= runEnd; j += 1) {
        const rn = getNewNode(j);
        if (rn) runNodes.push(rn);
      }

      if (isTopLevel) {
        const batchHtml = renderNodesBatchHtml(
          runNodes,
          runStart,
          domSpec,
          activeWidgets(),
          resolveKey,
          schema,
          kit,
          isReadOnly(),
          editor
        );
        const anchorBeforeEl = prevBeforeNext();
        const anchorBeforeNode = nextSibling
          ? nextSibling.previousSibling
          : container.lastChild;
        if (nextSibling) {
          nextSibling.insertAdjacentHTML('beforebegin', batchHtml);
        } else {
          container.insertAdjacentHTML('beforeend', batchHtml);
        }
        // O(runNodes.length) count check avoids O(N) live HTMLCollection.length walk on 10k-block docs
        let insertedCount = 0;
        let scanEl = prevBeforeNext();
        while (
          scanEl &&
          scanEl !== anchorBeforeEl &&
          insertedCount <= runNodes.length
        ) {
          insertedCount += 1;
          scanEl = scanEl.previousElementSibling;
        }
        if (insertedCount === runNodes.length && scanEl === anchorBeforeEl) {
          let walkEl = prevBeforeNext();
          for (let j = runNodes.length - 1; j >= 0 && walkEl; j -= 1) {
            const insertedEl = walkEl as EditorDomElement;
            walkEl = insertedEl.previousElementSibling;
            finalizeInserted(insertedEl, runNodes[j], runStart + j);
          }
        } else {
          // Context-sensitive tag fallback: remove partial HTML nodes and mount each block via <template>
          let rem = nextSibling
            ? nextSibling.previousSibling
            : container.lastChild;
          while (rem && rem !== anchorBeforeNode) {
            const prevRem = rem.previousSibling;
            safeRemoveNode(rem);
            rem = prevRem;
          }
          for (let j = runNodes.length - 1; j >= 0; j -= 1) {
            const created = createBlock(runNodes[j], resolveKey, runStart + j, [
              runStart + j,
            ]);
            insertBeforeOrAppend(container, created, nextSibling);
            if (hasActiveWidgets()) {
              syncHolesInSubtree(created, runNodes[j], resolveKey);
            }
            nextSibling = created;
          }
        }
      } else {
        const parts: string[] = [];
        for (let j = 0; j < runNodes.length; j += 1) {
          parts.push(
            renderNodeHtml(
              runNodes[j],
              [...parentPath, runStart + j],
              domSpec,
              activeWidgets(),
              resolveKey,
              schema,
              kit,
              isReadOnly(),
              insideInline,
              editor
            )
          );
        }
        const createdEls = parseHtmlElements(doc, parts.join(''));
        if (createdEls.length === runNodes.length) {
          for (let j = createdEls.length - 1; j >= 0; j -= 1) {
            const insertedEl = createdEls[j] as EditorDomElement;
            insertBeforeOrAppend(container, insertedEl, nextSibling);
            finalizeInserted(insertedEl, runNodes[j], undefined, [
              ...parentPath,
              runStart + j,
            ]);
          }
        } else {
          for (let j = runNodes.length - 1; j >= 0; j -= 1) {
            const childPath = [...parentPath, runStart + j];
            const singleEls = parseHtmlElements(doc, parts[j]);
            const insertedEl = (singleEls[0] ??
              createBlock(
                runNodes[j],
                resolveKey,
                undefined,
                childPath
              )) as EditorDomElement;
            insertBeforeOrAppend(container, insertedEl, nextSibling);
            finalizeInserted(insertedEl, runNodes[j], undefined, childPath);
          }
        }
      }
      cursor = runStart - 1;
    }

    if (deferredOldKeys && deferredOldKeys.size > 0) {
      for (const oldKey of deferredOldKeys) {
        const liveHole = activeHoles.get(oldKey);
        if (liveHole && editable.contains(liveHole.container)) continue;
        portalCache.delete(oldKey);
        if (activeHoles.delete(oldKey)) {
          widgetHooks?.onHoleRemoved?.(oldKey);
          holesDirtyInPass = true;
        }
      }
    }

    if (track) track.structural = true;
  };

  const patchElementInPlace = (
    domEl: EditorDomElement,
    oldNode: Descendant | undefined,
    newNode: Descendant,
    path: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track?: DOMSyncTrack,
    forceSpecRefresh = false,
    isTopLevel = false,
    insideInline = false,
    hasLeafRefresh = false,
    deferredOldKeys?: Set<NodeKey>
  ): EditorDomElement => {
    const kit = getKit();
    const hasKitInjects = Boolean(kit?.injects.length);
    const hasPathInjects = kitHasPathDependentInject(kit);
    const pathChanged =
      isTopLevel &&
      domEl.__edBlockIdx !== undefined &&
      domEl.__edBlockIdx !== path[0];
    if (
      oldNode === newNode &&
      !forceSpecRefresh &&
      !(hasPathInjects && pathChanged)
    ) {
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      return domEl;
    }

    const replaceSelf = () =>
      replaceElementPreservingSurvivors(
        domEl,
        newNode,
        path,
        resolveKey,
        track,
        isTopLevel,
        insideInline,
        deferredOldKeys
      );

    if (!isElementNode(newNode)) return replaceSelf();

    const oldEl = oldNode && isElementNode(oldNode) ? oldNode : undefined;
    const activeSchema = getSchema();
    const isWidget = isWidgetElementNode(newNode, path);
    const wasWidget = hasAttr(domEl, ATTR_WIDGET_KEY);
    const isVoid = activeSchema?.isVoid(newNode.type) === true;
    const wasVoid = hasAttr(domEl, 'data-editor-void');
    const hasCustomLeaf = Boolean(
      domSpec?.leaf || domSpec?.decorateTextLeaf || kit?.domLeafSpecs.length
    );
    const nextKey = resolveKey(newNode);
    const nextKeyStr = String(nextKey);
    const hasPortalOwnedKey = (): boolean => {
      if (isWidget) {
        let portal: HTMLElement | null = null;
        for (const sub of domEl.children as unknown as Iterable<HTMLElement>) {
          if (getAttr(sub, ATTR_WIDGET_PORTAL) === 'true') {
            portal = sub;
            break;
          }
        }
        if (portal) {
          const checkPortal = (el: HTMLElement): boolean => {
            for (const sub of el.children as unknown as Iterable<HTMLElement>) {
              if (
                getAttr(sub, ATTR_NODE_KEY) === nextKeyStr &&
                getAttr(sub, ATTR_NODE) !== 'text'
              ) {
                return true;
              }
              if (
                getAttr(sub, ATTR_WIDGET_CONTENT) === 'true' ||
                hasAttr(sub, ATTR_WIDGET_KEY) ||
                hasAttr(sub, ATTR_FOREIGN)
              ) {
                continue;
              }
              if (sub.childElementCount > 0 && checkPortal(sub)) return true;
            }
            return false;
          };
          if (checkPortal(portal)) return true;
        }
      }
      let anc = domEl.parentElement;
      while (anc && getAttr(anc, 'data-editor') !== 'true') {
        if (
          getAttr(anc, ATTR_NODE_KEY) === nextKeyStr &&
          getAttr(anc, 'data-editor-node') !== 'text'
        ) {
          return true;
        }
        if (hasAttr(anc, ATTR_WIDGET_PORTAL)) break;
        anc = anc.parentElement;
      }
      return false;
    };

    const finish = (
      syncWidget = isWidget && (forceSpecRefresh || oldEl !== newNode)
    ): EditorDomElement => {
      domEl.__edNode = newNode;
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      domEl.__edKey = nextKey;
      if (hasPortalOwnedKey()) {
        if (hasAttr(domEl, ATTR_NODE_KEY)) domEl.removeAttribute(ATTR_NODE_KEY);
        if (isWidget && hasAttr(domEl, ATTR_NODE)) {
          domEl.removeAttribute(ATTR_NODE);
        }
        if (isWidget && hasAttr(domEl, 'data-node-key')) {
          domEl.removeAttribute('data-node-key');
        }
      } else {
        setAttrIfChanged(domEl, ATTR_NODE_KEY, nextKeyStr);
      }
      if (syncWidget) syncHolesInSubtree(domEl, newNode, resolveKey);
      return domEl;
    };

    // Fast path 1: single plain text leaf with unchanged block props -> surgical CharacterData or <br> patch
    const getDirectOrWrappedSingleText = (
      el: HTMLElement
    ): globalThis.Text | undefined =>
      getSingleTextChild(el) ??
      (el.childNodes.length === 1 && el.firstChild?.nodeType === 1
        ? (getWrappedPlainTextNode(el.firstChild as HTMLElement) ?? undefined)
        : undefined);
    const singleTextChild = getDirectOrWrappedSingleText(domEl);
    if (
      !forceSpecRefresh &&
      !isWidget &&
      !wasWidget &&
      !isVoid &&
      !hasCustomLeaf &&
      !hasAttr(domEl, ATTR_WRAPPERS) &&
      oldEl &&
      sameBlockProps(oldEl, newNode) &&
      newNode.children.length === 1 &&
      isTextNode(newNode.children[0]) &&
      isPlainTextLeaf(newNode.children[0])
    ) {
      const rawText = newNode.children[0].text;
      if (
        rawText.length > 0 &&
        singleTextChild &&
        (!hasKitInjects ||
          ((!pathChanged || !hasPathInjects) &&
            oldEl.children.length === 1 &&
            isTextNode(oldEl.children[0]) &&
            oldEl.children[0].text.length > 0 &&
            isPlainTextLeaf(oldEl.children[0]) &&
            !hasAttr(domEl, 'data-editor-authored-kind') &&
            !hasAttr(domEl, 'data-editor-authored-change')))
      ) {
        const domText = renderedLeafDomText(rawText, true);
        patchTextNodeMinimal(singleTextChild, domText, domEl, track);
        syncTrailingSoftBreakLength(singleTextChild, rawText, domText);
        domEl.__edTextNode = singleTextChild;
        return finish(false);
      }
      if (
        !hasKitInjects &&
        !hasAttr(domEl, ATTR_DECORATED_BLOCK) &&
        domEl.tagName !== 'TABLE' &&
        domEl.tagName !== 'TD' &&
        domEl.tagName !== 'TH' &&
        domEl.childNodes.length === 1
      ) {
        if (rawText.length === 0 && domEl.firstChild === singleTextChild) {
          singleTextChild.replaceWith(doc.createElement('br'));
          domEl.__edTextNode = undefined;
          if (track) track.written = true;
          return finish(false);
        }
        if (
          rawText.length > 0 &&
          domEl.firstChild?.nodeType === 1 &&
          (domEl.firstChild as Element).tagName === 'BR'
        ) {
          const domText = renderedLeafDomText(rawText, true);
          const tn = doc.createTextNode(domText);
          domEl.firstChild.replaceWith(tn);
          syncTrailingSoftBreakLength(tn, rawText, domText);
          domEl.__edTextNode = tn;
          if (track) track.written = true;
          return finish(false);
        }
      }
    }

    // Fast path 2: multi-leaf block where exactly one non-empty leaf changed text with identical marks
    if (
      !forceSpecRefresh &&
      !isWidget &&
      !wasWidget &&
      !isVoid &&
      !hasCustomLeaf &&
      !hasKitInjects &&
      !hasAttr(domEl, ATTR_WRAPPERS) &&
      !hasAttr(domEl, ATTR_DECORATED_BLOCK) &&
      domEl.tagName !== 'TABLE' &&
      domEl.tagName !== 'TD' &&
      domEl.tagName !== 'TH' &&
      oldEl &&
      oldEl.children.length === newNode.children.length &&
      newNode.children.length > 1 &&
      domEl.childNodes.length === newNode.children.length &&
      sameBlockProps(oldEl, newNode)
    ) {
      const oldKids = oldEl.children;
      const newKids = newNode.children;
      const kidLen = newKids.length;
      let changedIdx = -1;
      for (let i = 0; i < kidLen; i += 1) {
        if (oldKids[i] !== newKids[i]) {
          if (changedIdx !== -1) {
            changedIdx = -2;
            break;
          }
          changedIdx = i;
        }
      }
      if (changedIdx >= 0) {
        const oldChild = oldKids[changedIdx];
        const newChild = newKids[changedIdx];
        if (
          isTextNode(oldChild) &&
          isTextNode(newChild) &&
          oldChild.text.length > 0 &&
          newChild.text.length > 0 &&
          !oldChild.text.endsWith('\n') &&
          !newChild.text.endsWith('\n') &&
          sameLeafMarks(oldChild, newChild)
        ) {
          const targetTn = unwrapSingleInlineTextNode(
            domEl.childNodes[changedIdx] ?? null,
            true
          );
          if (
            targetTn &&
            (targetTn.data === oldChild.text || targetTn.data === newChild.text)
          ) {
            patchTextNodeMinimal(targetTn, newChild.text, domEl, track);
            domEl.__edTextNode = undefined;
            return finish(false);
          }
        }
      }
    }

    // Fast path 3: element container where exactly one child changed -> O(1) direct patch without full child scan or subtree widget walk
    if (
      !forceSpecRefresh &&
      !isVoid &&
      !wasVoid &&
      !hasKitInjects &&
      !hasAttr(domEl, ATTR_DECORATED_BLOCK) &&
      !insideInline &&
      !activeSchema?.isInline(newNode.type) &&
      !INLINE_CONTENT_TAGS.has(domEl.tagName.toLowerCase()) &&
      isWidget === wasWidget &&
      (!isWidget ||
        (getAttr(domEl, ATTR_WIDGET_KEY) === nextKeyStr &&
          domEl.children.length === domEl.childNodes.length)) &&
      (isWidget || (!hasAttr(domEl, ATTR_WRAPPERS) && !domSpec?.element)) &&
      oldEl &&
      oldEl.children.length === newNode.children.length &&
      newNode.children.length >= 1 &&
      sameBlockProps(oldEl, newNode)
    ) {
      const oldKids = oldEl.children;
      const newKids = newNode.children;
      const kidLen = newKids.length;
      let changedIdx = -1;
      let allElements = true;
      for (let i = 0; i < kidLen; i += 1) {
        const ok = oldKids[i];
        const nk = newKids[i];
        if (!isElementNode(nk)) {
          allElements = false;
          break;
        }
        if (ok !== nk) {
          if (!isElementNode(ok) || changedIdx !== -1) {
            changedIdx = -2;
            break;
          }
          changedIdx = i;
        }
      }
      if (allElements && changedIdx >= 0) {
        const container = getContentContainer(domEl);
        if (
          !(isWidget && container === domEl) &&
          !(container as SlicedContentDOM).__edSliceState &&
          container.children.length === kidLen
        ) {
          const childDom = container.children[changedIdx] as
            | EditorDomElement
            | undefined;
          const oldChild = oldKids[changedIdx] as ElementNode;
          const newChild = newKids[changedIdx] as ElementNode;
          const childKey = resolveKey(newChild);
          if (
            childDom &&
            isEditorElementHost(childDom) &&
            resolveKey(oldChild) === childKey &&
            (!childDom.__edKey || childDom.__edKey === childKey)
          ) {
            patchElementInPlace(
              childDom,
              oldChild,
              newChild,
              [...path, changedIdx],
              resolveKey,
              track,
              false,
              false,
              false,
              hasLeafRefresh
            );
            if (!isWidget) return finish(false);
            const childHasNoWidgets =
              !isWidgetElementNode(oldChild) &&
              !isWidgetElementNode(newChild) &&
              oldChild.children.every(isTextNode) &&
              newChild.children.every(isTextNode);
            if (
              childHasNoWidgets &&
              fastUpdateWidgetHole(domEl, container, nextKey, newNode)
            ) {
              return finish(false);
            }
            return finish(true);
          }
        }
      }
    }

    const kitElFn = kit?.domElementSpecs.get(newNode.type);
    const rawNextSpec: DOMElementSpecHint = domSpec?.element
      ? domSpec.element(newNode, path)
      : kitElFn
        ? kitElFn(newNode, path)
        : defaultElementSpec(newNode, {
            includeEditorAttrs: true,
            insideInline,
            schema: activeSchema,
          });
    const injectedNextSpec = kit?.injects.length
      ? applyKitInjectsToSpec(rawNextSpec, newNode, path, kit, editor)
      : rawNextSpec;
    const nextSpec =
      newNode.type === 'paragraph' || newNode.type === 'p'
        ? injectedNextSpec.className?.split(/\s+/).includes('editor-paragraph')
          ? injectedNextSpec
          : {
              ...injectedNextSpec,
              className: injectedNextSpec.className
                ? `editor-paragraph ${injectedNextSpec.className}`
                : 'editor-paragraph',
            }
        : injectedNextSpec;
    const fallbackTag =
      insideInline || activeSchema?.isInline(newNode.type) ? 'span' : 'div';
    const rawNextTagLower = sanitizeTag(nextSpec.tag, fallbackTag);
    const hasOwnComp =
      isWidget &&
      (widgetHooks?.hasWidgetComponent
        ? widgetHooks.hasWidgetComponent(newNode)
        : true);
    const nextTagLower = hasOwnComp ? fallbackTag : rawNextTagLower;
    const childInsideInline =
      insideInline || INLINE_CONTENT_TAGS.has(rawNextTagLower);
    const domWidgetKey = wasWidget ? getAttr(domEl, ATTR_WIDGET_KEY) : null;
    const isSpecVoid = nextSpec.void === true || isVoid;
    const canPatchVoidInPlace =
      isSpecVoid &&
      wasVoid &&
      (VOID_TAGS.has(nextTagLower) ||
        oldEl === newNode ||
        (isWidget && wasWidget && domWidgetKey === String(nextKey)));

    if (
      domEl.tagName !== nextTagLower.toUpperCase() ||
      isWidget !== wasWidget ||
      (isWidget && domWidgetKey !== String(nextKey)) ||
      isSpecVoid !== wasVoid ||
      (isSpecVoid && !canPatchVoidInPlace) ||
      (!isWidget && !wrappersMatchDom(domEl, nextSpec.wrappers))
    ) {
      return replaceSelf();
    }

    // Reuse DOM element in place: update standard + sanitized element spec attrs/class/style
    setAttrIfChanged(domEl, ATTR_TYPE, newNode.type);
    const nextAlign =
      typeof newNode.align === 'string' && ALIGN_VALUES.has(newNode.align)
        ? newNode.align
        : null;
    const specUpdated =
      forceSpecRefresh ||
      hasKitInjects ||
      !oldEl ||
      !sameBlockProps(oldEl, newNode);
    if (specUpdated && !hasOwnComp) {
      applySanitizedSpecToElement(domEl, nextSpec, track, nextAlign !== null);
    } else if (specUpdated && hasOwnComp) {
      syncExtraEditorSpecAttrs(domEl, nextSpec);
    }
    if (nextAlign) {
      setAttrIfChanged(domEl, ATTR_ALIGN, nextAlign);
    } else if (!specUpdated && hasAttr(domEl, ATTR_ALIGN)) {
      domEl.removeAttribute(ATTR_ALIGN);
    }

    if (isWidget) stripStrayWidgetHostChildren(domEl);
    if (isSpecVoid) return finish();

    const container = getContentContainer(domEl);
    if (isWidget && container === domEl) {
      domEl.__edNode = newNode;
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      domEl.__edKey = nextKey;
      if (forceSpecRefresh || oldEl !== newNode) {
        syncHolesInSubtree(domEl, newNode, resolveKey);
      }
      return domEl;
    }
    const sliceState = (container as SlicedContentDOM).__edSliceState;
    const allNewLeaves = newNode.children.every(isTextNode);
    const allOldLeaves = !oldEl || oldEl.children.every(isTextNode);

    if (allNewLeaves && allOldLeaves) {
      patchInlineLeavesInPlace(
        doc,
        container,
        newNode.children,
        path,
        domSpec,
        track,
        kit,
        Boolean(insideInline || activeSchema?.isInline(newNode.type)),
        oldEl?.children as readonly TextNode[] | undefined,
        hasLeafRefresh,
        resolveKey,
        editor
      );
      domEl.__edTextNode =
        !hasCustomLeaf &&
        newNode.children.length === 1 &&
        isTextNode(newNode.children[0])
          ? getDirectOrWrappedSingleText(container)
          : undefined;
      if (
        isWidget &&
        wasWidget &&
        !isVoid &&
        !wasVoid &&
        !forceSpecRefresh &&
        fastUpdateWidgetHole(domEl, container, nextKey, newNode)
      ) {
        return finish(false);
      }
      return finish();
    }

    // Nested element children (tables, blockquotes, lists, containers): unified recursive keyed diff
    const allNewElements = newNode.children.every(isElementNode);
    if (allNewElements && oldEl && oldEl.children.every(isElementNode)) {
      const oldKids = oldEl.children;
      const newKids = newNode.children;
      if (sliceState) {
        if (
          sliceState.ordered.length === oldKids.length &&
          oldKids.length === newKids.length &&
          oldKids.every(
            (oldKid, i) => resolveKey(oldKid) === resolveKey(newKids[i])
          )
        ) {
          for (let i = 0; i < newKids.length; i += 1) {
            sliceState.ordered[i] = patchElementInPlace(
              sliceState.ordered[i],
              oldKids[i],
              newKids[i],
              [...path, i],
              resolveKey,
              track,
              forceSpecRefresh,
              false,
              childInsideInline,
              hasLeafRefresh
            );
          }
          return finish();
        }
        if (track) track.structural = true;
        sliceState.restore();
      }
      const domKids = getDirectEditorElements(container);
      if (domKids.length === oldKids.length) {
        if (forceSpecRefresh && newKids.length === domKids.length) {
          for (let i = 0; i < newKids.length; i += 1) {
            patchElementInPlace(
              domKids[i],
              oldKids[i],
              newKids[i],
              [...path, i],
              resolveKey,
              track,
              true,
              false,
              childInsideInline,
              hasLeafRefresh
            );
          }
        } else {
          const diff = forceSpecRefresh
            ? { nextEnd: newKids.length, prevEnd: oldKids.length, start: 0 }
            : diffArraysRange(oldKids, newKids);
          if (diff) {
            reconcileKeyedChildren(
              container,
              (i) => domKids[i],
              domKids.length,
              (i) => oldKids[i],
              (i) => newKids[i],
              diff.start,
              diff.prevEnd,
              diff.nextEnd,
              path,
              resolveKey,
              track,
              false,
              forceSpecRefresh,
              childInsideInline
            );
            if (
              hasPathInjects &&
              diff.prevEnd !== diff.nextEnd &&
              diff.nextEnd < newKids.length
            ) {
              const updatedDomKids = getDirectEditorElements(container);
              for (
                let i = diff.nextEnd;
                i < newKids.length && i < updatedDomKids.length;
                i += 1
              ) {
                patchElementInPlace(
                  updatedDomKids[i],
                  newKids[i],
                  newKids[i],
                  [...path, i],
                  resolveKey,
                  track,
                  true,
                  false,
                  childInsideInline
                );
              }
            }
          }
        }
        if (sliceState) {
          sliceState.ordered = Array.from(container.children).filter(
            (ch): ch is HTMLElement =>
              ch instanceof HTMLElement && isEditorElementHost(ch)
          );
          sliceState.reslice();
        }
        return finish();
      }
      if (sliceState) sliceState.reslice();
    }

    // Unchanged mixed-inline node whose path/spec shifted (e.g. sibling insert/delete with kit.injects)
    // or whose decorators/leaves refreshed (e.g. SLOT_DIRTY_ALL from CommentsPlugin.decorate.observe):
    // reuse this element, patch nested inline elements in place, and reconcile text-leaf segments in place
    // so existing <span>/<a> DOM identity stays mounted.
    if (oldEl === newNode && !allNewElements && !allNewLeaves) {
      if (!hasCustomLeaf && !hasLeafRefresh) {
        let elemOrdinal = 0;
        for (let i = 0; i < newNode.children.length; i += 1) {
          const child = newNode.children[i];
          if (!isElementNode(child)) continue;
          const childDom = findDirectChildElementAtOrdinal(
            container,
            elemOrdinal,
            domEl
          );
          elemOrdinal += 1;
          if (childDom) {
            patchElementInPlace(
              childDom,
              child,
              child,
              [...path, i],
              resolveKey,
              track,
              true,
              false,
              childInsideInline,
              hasLeafRefresh
            );
          }
        }
        return finish(isWidget);
      }
      const modelElems: Array<{
        readonly child: ElementNode;
        readonly index: number;
      }> = [];
      const modelSegments: Array<
        Array<{ readonly index: number; readonly leaf: TextNode }>
      > = [[]];
      for (let i = 0; i < newNode.children.length; i += 1) {
        const ch = newNode.children[i];
        if (isElementNode(ch)) {
          modelElems.push({ child: ch, index: i });
          modelSegments.push([]);
        } else {
          modelSegments.at(-1)?.push({ index: i, leaf: ch });
        }
      }
      const directEls = getDirectEditorElements(container);
      if (
        directEls.length === modelElems.length &&
        directEls.every((el) => el.parentNode === container)
      ) {
        const patchedEls: HTMLElement[] = new Array(directEls.length);
        for (let k = 0; k < modelElems.length; k += 1) {
          patchedEls[k] = patchElementInPlace(
            directEls[k],
            modelElems[k].child,
            modelElems[k].child,
            [...path, modelElems[k].index],
            resolveKey,
            track,
            true,
            false,
            childInsideInline,
            hasLeafRefresh
          );
        }
        let lastNonEmptyIdx = newNode.children.length - 1;
        for (let i = newNode.children.length - 1; i >= 0; i -= 1) {
          const ch = newNode.children[i];
          if (!isTextNode(ch) || ch.text.length > 0) {
            lastNonEmptyIdx = i;
            break;
          }
        }
        const isInlineHost = Boolean(
          insideInline || activeSchema?.isInline(newNode.type)
        );
        for (let segIdx = 0; segIdx < modelSegments.length; segIdx += 1) {
          const segLeaves = modelSegments[segIdx];
          const prevEl = segIdx > 0 ? patchedEls[segIdx - 1] : null;
          const nextEl = segIdx < patchedEls.length ? patchedEls[segIdx] : null;
          const segDomNodes: ChildNode[] = [];
          for (
            let cur: ChildNode | null = prevEl
              ? prevEl.nextSibling
              : container.firstChild;
            cur && cur !== nextEl;
            cur = cur.nextSibling
          ) {
            if (cur.nodeType === 3) {
              segDomNodes.push(cur);
            } else if (cur.nodeType === 1 && !isNonLeafChromeNode(cur)) {
              segDomNodes.push(cur);
            }
          }
          const createdNodes: Node[] = [];
          for (let j = 0; j < segLeaves.length; j += 1) {
            const { index, leaf } = segLeaves[j];
            const prevLeaf = j > 0 ? segLeaves[j - 1].leaf : undefined;
            const forceSpan =
              prevLeaf !== undefined &&
              !hasCustomLeaf &&
              isPlainTextLeaf(prevLeaf) &&
              isPlainTextLeaf(leaf);
            const created = createLeafDomNode(
              doc,
              leaf,
              [...path, index],
              domSpec,
              false,
              forceSpan,
              hasCustomLeaf,
              kit,
              index === lastNonEmptyIdx,
              isInlineHost,
              resolveKey,
              editor
            );
            if (!created) continue;
            if (created.nodeType === 11) {
              while (created.firstChild) {
                const child = created.firstChild;
                child.remove();
                createdNodes.push(child);
              }
            } else {
              createdNodes.push(created);
            }
          }
          let mStart = 0;
          let mOldEnd = segDomNodes.length;
          let mNewEnd = createdNodes.length;
          while (
            mStart < mOldEnd &&
            mStart < mNewEnd &&
            sameLeafDomStructure(segDomNodes[mStart], createdNodes[mStart])
          ) {
            syncLeafDomAttrsInPlace(segDomNodes[mStart], createdNodes[mStart]);
            mStart += 1;
          }
          while (
            mOldEnd > mStart &&
            mNewEnd > mStart &&
            sameLeafDomStructure(
              segDomNodes[mOldEnd - 1],
              createdNodes[mNewEnd - 1]
            )
          ) {
            syncLeafDomAttrsInPlace(
              segDomNodes[mOldEnd - 1],
              createdNodes[mNewEnd - 1]
            );
            mOldEnd -= 1;
            mNewEnd -= 1;
          }
          const mRefNode =
            mOldEnd < segDomNodes.length ? segDomNodes[mOldEnd] : nextEl;
          for (let i = mStart; i < mOldEnd; i += 1) {
            if (track?.node && segDomNodes[i].contains(track.node)) {
              track.written = true;
            }
            safeRemoveNode(segDomNodes[i]);
          }
          for (let i = mStart; i < mNewEnd; i += 1) {
            insertBeforeOrAppend(container, createdNodes[i], mRefNode);
            if (track) track.written = true;
          }
        }
        return finish(isWidget);
      }
    }

    // Mixed-inline block where only unchanged-spec non-empty text leaf(s) changed in place
    // (e.g. typing next to an inline link): patch the existing Text node(s) directly
    // so text-host spans, data-editor-node-key attributes, and sibling inline elements stay mounted.
    if (
      oldEl &&
      !forceSpecRefresh &&
      !allNewElements &&
      !allNewLeaves &&
      !hasLeafRefresh &&
      oldEl.children.length === newNode.children.length
    ) {
      let canPatchMixedTextOnly = true;
      let nonEmptyTextCount = 0;
      const changedTextOrdinals: Array<readonly [number, string, string]> = [];
      let lastNonEmptyIdx = newNode.children.length - 1;
      for (let i = newNode.children.length - 1; i >= 0; i -= 1) {
        const ch = newNode.children[i];
        if (!isTextNode(ch) || ch.text.length > 0) {
          lastNonEmptyIdx = i;
          break;
        }
      }
      for (let i = 0; i < newNode.children.length; i += 1) {
        const oldChild = oldEl.children[i];
        const newChild = newNode.children[i];
        if (isTextNode(newChild) && newChild.text.length > 0) {
          const ord = nonEmptyTextCount;
          nonEmptyTextCount += 1;
          if (oldChild !== newChild) {
            if (
              isTextNode(oldChild) &&
              canPatchLeafTextInPlace(
                oldChild,
                newChild,
                [...path, i],
                domSpec,
                kit
              )
            ) {
              changedTextOrdinals.push([
                ord,
                newChild.text,
                renderedLeafDomText(newChild.text, i === lastNonEmptyIdx),
              ]);
            } else {
              canPatchMixedTextOnly = false;
              break;
            }
          }
        } else if (oldChild !== newChild) {
          canPatchMixedTextOnly = false;
          break;
        }
      }
      if (canPatchMixedTextOnly && changedTextOrdinals.length > 0) {
        const ownTextNodes = collectOwnLeafTextNodes(container).filter(
          (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
        );
        if (ownTextNodes.length === nonEmptyTextCount) {
          for (const [ord, rawText, nextText] of changedTextOrdinals) {
            const textNode = ownTextNodes[ord];
            if (textNode) {
              patchTextNodeMinimal(textNode, nextText, container, track);
              syncTrailingSoftBreakLength(textNode, rawText, nextText);
            }
          }
          return finish(isWidget);
        }
      }
    }

    return replaceSelf();
  };

  return {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    fastUpdateWidgetHole,
    hasActiveWidgets,
    isWidgetElementNode,
    markHolesDirty: () => {
      holesDirtyInPass = true;
    },
    patchElementInPlace,
    portalCache,
    reconcileKeyedChildren,
    removeHolesInSubtree,
    syncHolesInSubtree,
  };
}

/**
 * Unified O(changed-path) NodeKey structural-sharing tree-diff reconciler.
 * Reuses live DOM nodes in place, batches contiguous inserts with a backwards
 * nextSibling cursor, and tracks widget holes without full-tree scans.
 */
export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getSchema: () => CompiledSchema | undefined = () => undefined,
  getKit: () => CompiledKit | undefined = () => undefined,
  isReadOnly: () => boolean = () => false,
  editor?: Editor
): MountedBlockSlotView {
  const {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    fastUpdateWidgetHole,
    hasActiveWidgets,
    isWidgetElementNode,
    patchElementInPlace,
    portalCache,
    reconcileKeyedChildren,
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
    chunks: ChunkedList<Descendant> | null | undefined,
    fallbackCount?: number
  ) => {
    prevChunks = chunks ?? null;
    prevChildren = prevChunks ? [] : (children ?? prevChildren);
    mountedCount = prevChunks
      ? prevChunks.length
      : (children?.length ?? fallbackCount ?? mountedCount);
  };

  const hydrateSmall = (
    domKids: HTMLCollection,
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    if (children.length > 256) return;
    for (let i = 0; i < children.length && i < domKids.length; i += 1) {
      const domEl = domKids[i] as EditorDomElement;
      const child = children[i];
      hydrateNewBlockElement(domEl, child, i, resolveKey);
      if (resolveKey && isElementNode(child)) {
        setAttrIfChanged(domEl, ATTR_NODE_KEY, String(resolveKey(child)));
      }
    }
  };

  /**
   * Rebinds SSR-adopted widget DOM elements deterministically by verified model tree position
   * instead of trusting server-allocated numeric `data-widget-key` IDs.
   */
  const collectAdoptedWidgetsByModelOrder = (
    domKids: HTMLCollection,
    children: readonly Descendant[],
    resolveKey: (node: Descendant) => NodeKey
  ): Array<{
    readonly domEl: EditorDomElement;
    readonly hole: WidgetHoleInfo;
  }> | null => {
    const collected: Array<{
      readonly domEl: EditorDomElement;
      readonly hole: WidgetHoleInfo;
    }> = [];
    const visitPair = (
      domEl: EditorDomElement,
      modelNode: Descendant,
      path: Path
    ): boolean => {
      if (!isElementNode(modelNode)) return true;
      if (
        !isEditorElementHost(domEl) ||
        getAttr(domEl, ATTR_TYPE) !== modelNode.type
      ) {
        return false;
      }
      const isWidget = isWidgetElementNode(modelNode, path);
      if (isWidget !== hasAttr(domEl, ATTR_WIDGET_KEY)) return false;

      if (isWidget) {
        const { contentDOM, portalEl } = extractWidgetContainers(domEl);
        collected.push({
          domEl,
          hole: {
            container: portalEl,
            contentDOM,
            key: resolveKey(modelNode),
            node: modelNode,
          },
        });
      }

      let hasElKids = false;
      for (const child of modelNode.children) {
        if (isElementNode(child)) {
          hasElKids = true;
          break;
        }
      }
      if (!hasElKids) return true;
      const modelElKids = modelNode.children.filter(isElementNode);
      const domElKids = getDirectEditorElements(getContentContainer(domEl));
      if (domElKids.length !== modelElKids.length) return false;
      for (let i = 0; i < modelElKids.length; i += 1) {
        const childIdx = modelNode.children.indexOf(modelElKids[i]);
        if (
          !visitPair(domElKids[i], modelElKids[i], [
            ...path,
            childIdx === -1 ? i : childIdx,
          ])
        ) {
          return false;
        }
      }
      return true;
    };

    for (let i = 0; i < children.length; i += 1) {
      const domEl = domKids[i] as EditorDomElement | undefined;
      if (!domEl || !visitPair(domEl, children[i], [i])) return null;
    }
    return collected;
  };

  const mountAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);

    editable.innerHTML = renderNodesBatchHtml(
      children,
      0,
      domSpec,
      hasActiveWidgets() ? widgetHooks : undefined,
      resolveKey,
      getSchema(),
      getKit(),
      isReadOnly(),
      editor
    );
    const domKids = editable.children;
    hydrateSmall(domKids, children, resolveKey);
    const activeKit = getKit();
    const activeSchema = getSchema();
    const shouldSyncInjected = Boolean(
      activeKit?.injects.length || domSpec?.element
    );
    if (shouldSyncInjected) {
      const domLen = domKids.length;
      for (let i = 0; i < children.length && i < domLen; i += 1) {
        syncInjectedEditorAttrsInSubtree(
          domKids[i] as HTMLElement,
          children[i],
          [i],
          domSpec,
          activeKit,
          activeSchema,
          editor
        );
      }
    }
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (nodeNeedsTrailingSoftBreakOrMixedSpacer(child)) {
        const domEl = domKids[i] as HTMLElement | undefined;
        if (domEl) ensureTrailingSoftBreakSentinel(domEl, child, resolveKey);
      }
    }
    if (hasActiveWidgets() && resolveKey) {
      for (let i = 0; i < children.length && i < domKids.length; i += 1) {
        syncHolesInSubtree(domKids[i] as HTMLElement, children[i], resolveKey);
      }
    }
    emitHolesSynced(hadHoles || activeHoles.size > 0);
  };

  const adoptAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const domKids = editable.children;
    const widgets = hasActiveWidgets() && resolveKey;
    const adoptedWidgets =
      domKids.length === children.length && widgets
        ? collectAdoptedWidgetsByModelOrder(domKids, children, resolveKey)
        : null;
    if (
      domKids.length !== children.length ||
      (widgets
        ? adoptedWidgets === null
        : !children.every((child, i) => {
            const domEl = domKids[i] as HTMLElement | undefined;
            return (
              domEl !== undefined &&
              (!isElementNode(child) ||
                (isEditorElementHost(domEl) &&
                  getAttr(domEl, ATTR_TYPE) === child.type))
            );
          }))
    ) {
      mountAll(children, resolveKey, chunks);
      return;
    }
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);
    hydrateSmall(domKids, children, resolveKey);
    const adoptKit = getKit();
    const adoptSchema = getSchema();
    const shouldSyncAdoptInjected = Boolean(
      adoptKit?.injects.length || domSpec?.element
    );
    if (shouldSyncAdoptInjected) {
      const domLen = domKids.length;
      for (let i = 0; i < children.length && i < domLen; i += 1) {
        syncInjectedEditorAttrsInSubtree(
          domKids[i] as HTMLElement,
          children[i],
          [i],
          domSpec,
          adoptKit,
          adoptSchema,
          editor
        );
      }
    }
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (nodeNeedsTrailingSoftBreakOrMixedSpacer(child)) {
        const domEl = domKids[i] as HTMLElement | undefined;
        if (domEl) ensureTrailingSoftBreakSentinel(domEl, child, resolveKey);
      }
    }
    if (adoptedWidgets) {
      const ro = isReadOnly();
      const activeSchema = getSchema();
      for (const { domEl, hole } of adoptedWidgets) {
        const holeKeyStr = String(hole.key);
        setAttrIfChanged(domEl, ATTR_WIDGET_KEY, holeKeyStr);
        const portalOwnsKey =
          hole.container.childElementCount > 0 &&
          Boolean(
            hole.container.querySelector(
              `[${ATTR_NODE_KEY}="${holeKeyStr}"]:not([data-editor-node="text"])`
            )
          );
        if (portalOwnsKey) {
          if (hasAttr(domEl, ATTR_NODE_KEY)) {
            domEl.removeAttribute(ATTR_NODE_KEY);
          }
          if (hasAttr(domEl, ATTR_NODE)) {
            domEl.removeAttribute(ATTR_NODE);
          }
          if (hasAttr(domEl, 'data-node-key')) {
            domEl.removeAttribute('data-node-key');
          }
        } else if (domEl.__edKey !== hole.key) {
          setAttrIfChanged(domEl, ATTR_NODE_KEY, holeKeyStr);
        }
        domEl.__edKey = hole.key;
        domEl.__edNode = hole.node;
        const isVoid = Boolean(activeSchema?.isVoid(hole.node.type));
        let ensuredContentDOM = hole.contentDOM;
        if (isVoid || ro || !ensuredContentDOM) {
          normalizeBlockVoidPortal(
            activeSchema,
            hole.node,
            hole.container,
            domEl,
            ro
          );
          ensuredContentDOM = ensureVoidContentDOM(
            domEl.ownerDocument,
            activeSchema,
            ro,
            domEl,
            hole.node,
            hole.contentDOM,
            resolveKey
          );
        }
        const finalHole =
          ensuredContentDOM !== hole.contentDOM
            ? { ...hole, contentDOM: ensuredContentDOM }
            : hole;
        if (finalHole.contentDOM) {
          (
            finalHole.contentDOM as { __edLogicalParent?: HTMLElement | null }
          ).__edLogicalParent = domEl;
          (
            domEl as { __edWidgetContent?: HTMLElement | null }
          ).__edWidgetContent = finalHole.contentDOM;
        }
        if (finalHole.container !== domEl) {
          (
            finalHole.container as { __edLogicalParent?: HTMLElement | null }
          ).__edLogicalParent = domEl;
        }
        if (finalHole.contentDOM && !isVoid) {
          if (ro) setAttrIfChanged(finalHole.contentDOM, ATTR_CE, 'false');
          else if (
            getAttr(finalHole.contentDOM, ATTR_CE) === 'false' ||
            hasAttr(finalHole.contentDOM, 'data-editor-spacer')
          ) {
            finalHole.contentDOM.removeAttribute(ATTR_CE);
          }
        }
        activeHoles.set(finalHole.key, finalHole);
        widgetHooks?.onHoleAdded?.(finalHole);
      }
    }
    emitHolesSynced(hadHoles || activeHoles.size > 0);
  };

  const reconcileRange = (
    start: number,
    prevEnd: number,
    nextEnd: number,
    nextChildren: readonly Descendant[] | null,
    nextChunks: ChunkedList<Descendant> | null,
    resolveKey: (node: Descendant) => NodeKey,
    track?: DOMSyncTrack
  ): boolean => {
    lastResolveKey = resolveKey;
    const getOld = (i: number) => getChildAt(prevChunks, prevChildren, i);
    const getNew = (i: number) => getChildAt(nextChunks, nextChildren, i);

    const isIgnoredRootChrome = (el: Element): boolean =>
      getAttr(el, 'data-editor-root-chrome-ignore') === 'true';
    const collectLiveRootChildren = (): EditorDomElement[] => {
      const out: EditorDomElement[] = [];
      for (const child of editable.children as unknown as Iterable<EditorDomElement>) {
        if (!isIgnoredRootChrome(child)) out.push(child);
      }
      return out;
    };
    const countLiveRootChildren = (): number => {
      let count = 0;
      for (const child of editable.children as unknown as Iterable<Element>) {
        if (!isIgnoredRootChrome(child)) count += 1;
      }
      return count;
    };
    const countTrailingIgnoredChrome = (): {
      readonly count: number;
      readonly firstTrailing: Element | null;
    } => {
      let count = 0;
      let firstTrailing: Element | null = null;
      let cur = editable.lastElementChild;
      while (cur && isIgnoredRootChrome(cur)) {
        firstTrailing = cur;
        count += 1;
        cur = cur.previousElementSibling;
      }
      return { count, firstTrailing };
    };
    const stripActiveWidgetHostStrayChildren = (
      scopeBlocks?: ReadonlySet<HTMLElement>
    ) => {
      if (!hasActiveWidgets() || activeHoles.size === 0) return;
      if (scopeBlocks) {
        for (const b of scopeBlocks) {
          if (hasAttr(b, ATTR_WIDGET_KEY)) {
            stripStrayWidgetHostChildren(b);
          }
          if (b.childElementCount > 0) {
            const nested = b.querySelectorAll(`[${ATTR_WIDGET_KEY}]`);
            for (const el of nested) {
              stripStrayWidgetHostChildren(el as HTMLElement);
            }
          }
        }
        return;
      }
      for (const hole of activeHoles.values()) {
        const hostEl = hasAttr(hole.container, ATTR_WIDGET_KEY)
          ? hole.container
          : hole.container.parentElement;
        if (!hostEl || !hasAttr(hostEl, ATTR_WIDGET_KEY)) continue;
        stripStrayWidgetHostChildren(hostEl);
      }
    };

    const rawChildCount = editable.children.length;
    const trailingBefore = countTrailingIgnoredChrome();
    let useDirectIndexed =
      rawChildCount - trailingBefore.count === mountedCount;
    if (useDirectIndexed && trailingBefore.count > 0) {
      // Verify edited window has no unexpected interleaved chrome (O(edited) instead of O(N))
      const checkEnd = Math.min(mountedCount, prevEnd + 1);
      for (let i = start; i < checkEnd; i += 1) {
        const el = editable.children[i];
        if (!el || isIgnoredRootChrome(el)) {
          useDirectIndexed = false;
          break;
        }
      }
    }
    const liveRootChildrenBefore = useDirectIndexed
      ? null
      : collectLiveRootChildren();
    const liveDomCount = liveRootChildrenBefore
      ? liveRootChildrenBefore.length
      : mountedCount;
    if (liveDomCount !== mountedCount) {
      const nextTotal = nextChunks
        ? nextChunks.length
        : (nextChildren?.length ?? 0);
      for (const child of Array.from(editable.childNodes)) {
        if (child.nodeType !== 1) safeRemoveNode(child);
      }
      const liveNodes = collectLiveRootChildren();
      const cleanLiveCount = liveNodes.length;
      const materializeNext = () =>
        nextChildren ?? (nextChunks ? chunkedToArray(nextChunks) : []);
      if (cleanLiveCount === 0 || nextTotal === 0) {
        mountAll(materializeNext(), resolveKey, nextChunks);
      } else {
        const canKeyedReconcile = liveNodes.some(
          (el) => el.__edKey !== undefined
        );
        const firstNew = getNew(0);
        const singleKeyMismatch =
          cleanLiveCount === 1 &&
          nextTotal === 1 &&
          firstNew !== undefined &&
          liveNodes[0].__edKey !== resolveKey(firstNew);
        if (canKeyedReconcile && !singleKeyMismatch) {
          reconcileKeyedChildren(
            editable,
            (i) => liveNodes[i],
            cleanLiveCount,
            (i) => liveNodes[i]?.__edNode,
            getNew,
            0,
            cleanLiveCount,
            nextTotal,
            [],
            resolveKey,
            track,
            true,
            true,
            false,
            countTrailingIgnoredChrome().firstTrailing
          );
          const liveAfterRepair = collectLiveRootChildren();
          const repairAligned =
            liveAfterRepair.length === nextTotal &&
            liveAfterRepair.every((el, idx) => {
              const expected = getNew(idx);
              return (
                expected !== undefined && el.__edKey === resolveKey(expected)
              );
            });
          if (!repairAligned) {
            mountAll(materializeNext(), resolveKey, nextChunks);
          }
        } else {
          mountAll(materializeNext(), resolveKey, nextChunks);
        }
      }
      stripActiveWidgetHostStrayChildren();
      if (track) {
        track.written = true;
        track.structural = true;
      }
      setSnapshot(nextChildren ?? [], nextChunks, countLiveRootChildren());
      emitHolesSynced();
      return true;
    }

    const isMultiBlock = prevEnd - start > 1 || nextEnd - start > 1;
    const snapBefore =
      liveRootChildrenBefore ??
      (isMultiBlock && !useDirectIndexed ? collectLiveRootChildren() : null);
    reconcileKeyedChildren(
      editable,
      snapBefore
        ? (i) => snapBefore[i]
        : (i) => editable.children[i] as EditorDomElement | undefined,
      snapBefore ? snapBefore.length : mountedCount,
      getOld,
      getNew,
      start,
      prevEnd,
      nextEnd,
      [],
      resolveKey,
      track,
      true,
      false,
      false,
      trailingBefore.firstTrailing
    );

    const nextTotal = nextChunks
      ? nextChunks.length
      : (nextChildren?.length ?? 0);
    const trailingAfter = countTrailingIgnoredChrome();
    const directAfterOk =
      useDirectIndexed &&
      editable.children.length - trailingAfter.count === nextTotal;
    const liveRootChildrenAfter = directAfterOk
      ? null
      : collectLiveRootChildren();
    const liveCountAfter = liveRootChildrenAfter
      ? liveRootChildrenAfter.length
      : nextTotal;
    let aligned = liveCountAfter === nextTotal;
    if (aligned) {
      const checkList = liveRootChildrenAfter ?? editable.children;
      const checkFrom = Math.max(0, start);
      const checkTo = Math.min(nextTotal, nextEnd);
      for (let i = checkFrom; i < checkTo; i += 1) {
        const blockEl = checkList[i] as EditorDomElement | undefined;
        const expectedNode = getNew(i);
        if (!blockEl || !expectedNode) {
          aligned = false;
          break;
        }
        const expectedKey = resolveKey(expectedNode);
        if (blockEl.__edKey !== undefined) {
          if (blockEl.__edKey !== expectedKey) {
            aligned = false;
            break;
          }
        } else {
          const domKey = getAttr(blockEl, ATTR_NODE_KEY);
          if (domKey !== null && domKey !== String(expectedKey)) {
            aligned = false;
            break;
          }
        }
      }
    }
    if (!aligned) {
      const materializeNext = () =>
        nextChildren ?? (nextChunks ? chunkedToArray(nextChunks) : []);
      mountAll(materializeNext(), resolveKey, nextChunks);
      stripActiveWidgetHostStrayChildren();
      if (track) {
        track.written = true;
        track.structural = true;
      }
      setSnapshot(nextChildren ?? [], nextChunks, countLiveRootChildren());
      emitHolesSynced();
      return true;
    }

    if (hasActiveWidgets() && activeHoles.size > 0) {
      const widgetList = liveRootChildrenAfter ?? editable.children;
      const touchedBlocks = new Set<HTMLElement>();
      for (let i = start; i < nextEnd && i < liveCountAfter; i += 1) {
        const blockEl = widgetList[i] as HTMLElement | undefined;
        if (blockEl) touchedBlocks.add(blockEl);
      }
      stripActiveWidgetHostStrayChildren(touchedBlocks);
    }

    setSnapshot(nextChildren ?? [], nextChunks, liveCountAfter);
    if (
      prevEnd !== nextEnd &&
      kitHasPathDependentInject(getKit()) &&
      nextEnd < mountedCount
    ) {
      const nextDomChildren = liveRootChildrenAfter ?? editable.children;
      for (let i = nextEnd; i < mountedCount; i += 1) {
        const shiftedEl = nextDomChildren[i] as EditorDomElement | undefined;
        const shiftedNode = getNew(i);
        if (shiftedEl && shiftedNode) {
          patchElementInPlace(
            shiftedEl,
            shiftedNode,
            shiftedNode,
            [i],
            resolveKey,
            track,
            true,
            true
          );
        }
      }
    }
    emitHolesSynced();
    return true;
  };

  const isTrackedRootBlock = (el: Element): boolean => {
    if (getAttr(el, 'data-editor-root-chrome-ignore') === 'true') return false;
    const ed = el as EditorDomElement;
    return (
      ed.__edKey !== undefined ||
      isEditorElementHost(el) ||
      hasAttr(el, ATTR_WIDGET_KEY)
    );
  };

  const getBlockElement = (index: number): EditorDomElement | null => {
    let el: EditorDomElement | null = null;
    if (index >= 0 && index < mountedCount) {
      const direct = editable.children[index] as EditorDomElement | undefined;
      if (
        direct &&
        isTrackedRootBlock(direct) &&
        (editable.children.length === mountedCount ||
          direct.__edBlockIdx === index ||
          (editable.lastElementChild !== null &&
            getAttr(
              editable.lastElementChild,
              'data-editor-root-chrome-ignore'
            ) === 'true'))
      ) {
        el = direct;
      }
    }
    if (!el) {
      let blockOrd = 0;
      let sawTracked = false;
      for (const child of editable.children as unknown as Iterable<EditorDomElement>) {
        if (!isTrackedRootBlock(child)) continue;
        sawTracked = true;
        if (blockOrd === index) {
          el = child;
          break;
        }
        blockOrd += 1;
      }
      if (!el && !sawTracked) {
        el = (editable.children[index] as EditorDomElement) ?? null;
      }
    }
    if (el) {
      el.__edBlockIdx = index;
      if (el.__edNode === undefined) {
        const node = getChildAt(prevChunks, prevChildren, index);
        if (node) {
          el.__edNode = node;
          if (lastResolveKey && el.__edKey === undefined) {
            el.__edKey = lastResolveKey(node);
          }
        }
      }
    }
    return el;
  };

  const patchBlock = (
    index: number,
    node: Descendant,
    dirtyFlags = SLOT_DIRTY_ALL,
    resolveKey?: (n: Descendant) => NodeKey
  ) => {
    const el = getBlockElement(index);
    if (!el) return;
    patchElementInPlace(
      el,
      el.__edNode ?? getChildAt(prevChunks, prevChildren, index),
      node,
      [index],
      resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey),
      undefined,
      (dirtyFlags & SLOT_DIRTY_ALL) !== 0,
      true,
      false,
      (dirtyFlags & SLOT_DIRTY_MARKS) !== 0
    );
    emitHolesSynced();
  };

  return {
    adoptAll,
    clearPins: pins.clearPins,
    destroy: () => {
      activeHoles.clear();
      portalCache.clear();
      pins.masks.clear();
      prevChildren = [];
      prevChunks = null;
    },
    fastUpdateHole: (widgetEl, node, resolveKey) => {
      const contentDOM = getContentContainer(widgetEl);
      if (!fastUpdateWidgetHole(widgetEl, contentDOM, resolveKey(node), node)) {
        return false;
      }
      emitHolesSynced();
      return true;
    },
    getActiveHoles: () => activeHoles,
    getBlockElement,
    getMountedCount: () => mountedCount,
    getPrevChildren: () =>
      prevChunks ? chunkedToArray(prevChunks) : prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount: () => mountedCount,
    isPinned: pins.isPinned,
    isVirtualized: false,
    mountAll,
    patchBlock,
    pinBlock: pins.pinBlock,
    reconcileRange,
    setPrevSnapshot: (children, chunks) => setSnapshot(children, chunks),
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

  if (slotView.reconcileRange) {
    return slotView.reconcileRange(
      start,
      prevEnd,
      nextEnd,
      nextChildren,
      nextChunks,
      resolveKey,
      track
    );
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
  return true;
}
