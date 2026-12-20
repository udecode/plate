import {
  type ChunkedList,
  type Commit,
  type CompiledKit,
  type CompiledSchema,
  chunkedGet,
  chunkedToArray,
  type Descendant,
  diffChunkedLists,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  isElementNode,
  isProtectedEditorAttr,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  resolveSanitizedAttrs,
  sameValue,
  type TextNode,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../core';
import {
  createBlockElement,
  hydrateNewBlockElement,
  resolveTile,
  syncExtraEditorSpecAttrs,
  TileFlag,
  voidSlot,
} from './create-dom';
import { createLeafDomNode, isPlainTextLeaf } from './create-leaf';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET,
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
  getDirectEditorElements,
  isReparentedCellContent,
  isEditorElementHost,
  isDecorationChrome,
  collectTextNodesInSubtree,
} from './dom-tree';
import { sameTextLeafMarks } from './input-helpers';
import * as points from './input/points';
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

const ALIGN_VALUES = VALID_ALIGNS;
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
  const removeStrayText = (el: HTMLElement) => {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3 && !isReactOwnedNode(child)) {
        safeRemoveNode(child);
      }
    }
  };
  removeStrayText(portalEl);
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
      removeStrayText(cur);
    }
    cur = cur.parentElement;
  }
}

function stripStrayWidgetHostChildren(widgetEl: HTMLElement): void {
  const portalEl = findWidgetChild(widgetEl, ATTR_WIDGET_PORTAL);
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
  }
  styleVoidContentDOM(contentEl, readOnly, isInline);
  const leaf = modelNode.children[0];
  const slot = isInline
    ? { container: contentEl, anchor: null }
    : voidSlot(contentEl);
  let host = contentEl.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (!host) {
    host = createEmptyTextSpan(doc, { text: '' });
    slot.container.insertBefore(host, slot.anchor);
  }
  if (resolveKey && modelNode.children.length === 1 && isTextNode(leaf)) {
    setAttrIfChanged(host, ATTR_NODE_KEY, String(resolveKey(leaf)));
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
  return points.findDecoratedContentContainer(parent) ?? null;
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

/** Returns true when a DOM element is an internal structural wrapper belonging to its host node. */
export function isSelfHostWrapper(
  el: HTMLElement,
  hostEl?: HTMLElement
): boolean {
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

/** Collects direct model child elements from a container, skipping portals and chrome. */
export function collectDirectChildElements(
  container: HTMLElement,
  hostEl?: HTMLElement
): HTMLElement[] {
  const out: HTMLElement[] = [];
  scanDirectChildren(container, hostEl, out);
  return out;
}

function findDirectChildElementAtOrdinal(
  container: HTMLElement,
  ordinal: number,
  hostEl?: HTMLElement
): HTMLElement | null {
  return scanDirectChildren(container, hostEl, ordinal);
}

function scanDirectChildren(
  container: HTMLElement,
  hostEl: HTMLElement | undefined,
  target: HTMLElement[] | number
): HTMLElement | null {
  let seen = 0;
  const scan = (
    parent: HTMLElement,
    useSliceOrder: boolean
  ): HTMLElement | null => {
    const children =
      useSliceOrder || typeof target !== 'number'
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
        isSelfHostWrapper(child, hostEl) ||
        !isEditorElementHost(child)
      ) {
        const nested = scan(child, false);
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
  return scan(container, true);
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
  points.ensureMixedEmptyTextSpacersRich(domEl, modelNode, resolveKey, {
    createEmptyZeroWidthTextSpan: createEmptyTextSpan,
    insertBeforeOrAppend,
    isNonLeafChromeNode,
  });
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
    collectTextNodesInSubtree(decorated, out);
    return out;
  }
  collectTextNodesInSubtree(getContentContainer(container), out);
  return out;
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
  return points.resolveDecoratedDOMPoint(editable, node, offset) ?? null;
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
    blockEl.__edTextNode
  ) {
    const tn = blockEl.__edTextNode;
    const maxOff =
      blockModel &&
      isElementNode(blockModel) &&
      isTextNode(blockModel.children[0])
        ? blockModel.children[0].text.length
        : tn.data.length;
    return [tn, Math.max(0, Math.min(point.offset, maxOff))];
  }
  const relPath = point.path.slice(1);
  return points.toDOMPointRich(
    blockEl,
    blockModel,
    relPath,
    point.offset,
    preferAfterBoundary,
    descendDomPath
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
  if (getAttr(el, ATTR_NODE) === 'text') {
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

function canPatchLeafTextInPlace(
  oldLeaf: TextNode,
  newLeaf: TextNode,
  leafPath: Path,
  domSpec: DOMSpec | undefined,
  kit: CompiledKit | undefined
): boolean {
  if (oldLeaf.text.length === 0 || newLeaf.text.length === 0) return false;
  if (!sameTextLeafMarks(oldLeaf, newLeaf)) return false;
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
    !sameValue(
      domSpec.leaf(oldLeaf, oldLeaf, leafPath),
      domSpec.leaf(newLeaf, newLeaf, leafPath)
    )
  ) {
    return false;
  }
  if (kit?.domLeafSpecs.length) {
    for (const fn of kit.domLeafSpecs) {
      if (
        !sameValue(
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

function getSingleOwnLeafTextNode(domNode: Node): Text | null {
  let found: Text | null = null;
  const visit = (node: Node): boolean => {
    if (node.nodeType === 3) {
      if (found) return false;
      found = node as Text;
    } else if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (
        el.tagName === 'BR' ||
        hasAttr(el, 'data-editor-zero-width') ||
        isEditorElementHost(el) ||
        isDecorationChrome(el)
      ) {
        return false;
      }
      for (const child of el.childNodes) if (!visit(child)) return false;
    }
    return true;
  };
  return visit(domNode) ? found : null;
}

function sameLeafDomStructure(a: Node, b: Node): boolean {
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
  if (existing.nodeType !== 1 || next.nodeType !== 1) return;
  const exEl = existing as HTMLElement;
  const nxEl = next as HTMLElement;
  const preserveTextHostAttrs = getAttr(exEl, ATTR_NODE) === 'text';
  for (const attr of nxEl.attributes) {
    setAttrIfChanged(exEl, attr.name, attr.value);
  }
  for (const { name } of Array.from(exEl.attributes)) {
    if (
      !nxEl.hasAttribute(name) &&
      !(preserveTextHostAttrs && PRESERVED_TEXT_HOST_ATTRS.has(name))
    ) {
      exEl.removeAttribute(name);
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
  editor?: Editor,
  readOnly = false
): void {
  const soleChild = leaves.length === 1;
  const lastNonEmptyLeafIdx = leaves.findLastIndex(
    (leaf) => leaf.text.length > 0
  );

  const domKids = Array.from(container.childNodes).filter(
    (child) => !isNonLeafChromeNode(child)
  );
  const aligned =
    !disableCustomInPlace &&
    domKids.length === leaves.length &&
    oldLeaves?.length === leaves.length;
  let start = 0;
  let oldEnd = domKids.length;
  let newEnd = leaves.length;
  const patchLeaf = (index: number): boolean => {
    const leaf = leaves[index];
    if (
      !aligned ||
      !canPatchLeafTextInPlace(
        oldLeaves[index],
        leaf,
        [...blockPath, index],
        domSpec,
        kit
      )
    ) {
      return false;
    }
    const tn = getSingleOwnLeafTextNode(domKids[index]);
    if (!tn) return false;
    const domText = renderedLeafDomText(
      leaf.text,
      index === lastNonEmptyLeafIdx
    );
    if (tn.data !== domText) {
      patchTextNodeMinimal(tn, domText, container, track);
    }
    syncTrailingSoftBreakLength(tn, leaf.text, domText);
    return true;
  };

  while (start < newEnd && patchLeaf(start)) {
    start += 1;
  }
  while (newEnd > start && patchLeaf(newEnd - 1)) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const refNode = oldEnd < domKids.length ? domKids[oldEnd] : null;
  const createdNodes: Node[] = [];
  for (let i = start; i < newEnd; i += 1) {
    createdNodes.push(
      createLeafDomNode(
        doc,
        leaves[i],
        [...blockPath, i],
        domSpec,
        soleChild,
        kit,
        i === lastNonEmptyLeafIdx,
        isInlineHost,
        resolveKey,
        editor,
        readOnly
      )
    );
  }
  reconcileLeafDomSlice(
    container,
    domKids.slice(start, oldEnd),
    createdNodes,
    refNode,
    track
  );
}

function syncMatchingLeaf(existing: ChildNode, next: Node): boolean {
  if (!sameLeafDomStructure(existing, next)) {
    // A flat string host can reuse a wrapped string from an earlier render.
    // Replacing the live text here would detach the browser's composition range.
    if (existing.nodeType !== 1 || next.nodeType !== 1) return false;
    const host = existing as HTMLElement;
    const flat = next as HTMLElement;
    const inner = host.firstElementChild;
    if (
      !inner ||
      getAttr(host, ATTR_NODE) !== 'text' ||
      getAttr(flat, ATTR_NODE) !== 'text' ||
      getAttr(flat, 'data-editor-string') !== 'true' ||
      !getSingleTextChild(flat) ||
      getWrappedPlainTextNode(host)?.data !== flat.textContent
    ) {
      return false;
    }
    syncAttr(inner, 'data-editor-length', getAttr(flat, 'data-editor-length'));
    flat.removeAttribute('data-editor-string');
    flat.removeAttribute('data-editor-length');
  }
  syncLeafDomAttrsInPlace(existing, next);
  return true;
}

function reconcileLeafDomSlice(
  container: HTMLElement,
  oldSlice: readonly ChildNode[],
  createdNodes: readonly Node[],
  tailRef: ChildNode | null,
  track?: DOMSyncTrack
): void {
  let mStart = 0;
  let mOldEnd = oldSlice.length;
  let mNewEnd = createdNodes.length;
  while (
    mStart < mOldEnd &&
    mStart < mNewEnd &&
    syncMatchingLeaf(oldSlice[mStart], createdNodes[mStart])
  ) {
    mStart += 1;
  }
  while (
    mOldEnd > mStart &&
    mNewEnd > mStart &&
    syncMatchingLeaf(oldSlice[mOldEnd - 1], createdNodes[mNewEnd - 1])
  ) {
    mOldEnd -= 1;
    mNewEnd -= 1;
  }
  const mRefNode = mOldEnd < oldSlice.length ? oldSlice[mOldEnd] : tailRef;
  for (let i = mStart; i < mOldEnd; i += 1) {
    if (track?.node && oldSlice[i].contains(track.node)) track.written = true;
    safeRemoveNode(oldSlice[i]);
  }
  for (let i = mStart; i < mNewEnd; i += 1) {
    insertBeforeOrAppend(container, createdNodes[i], mRefNode);
    if (track) track.written = true;
  }
}

function wrappersMatchDom(
  domEl: HTMLElement,
  rawWrappers: DOMElementSpecHint['wrappers']
): boolean {
  const hasSpecWrappers = Array.isArray(rawWrappers) && rawWrappers.length > 0;
  if (!hasSpecWrappers && !hasAttr(domEl, ATTR_WRAPPERS)) return true;
  return points.wrappersMatchDom(domEl, rawWrappers) ?? false;
}

const VIRTUAL_SLOT_STYLE_PROPS = new Set([
  'left',
  'position',
  'right',
  'top',
  'transform',
]);

function applySanitizedSpecToElement(
  domEl: HTMLElement,
  spec: DOMElementSpecHint,
  track?: DOMSyncTrack,
  preserveAlign = false,
  node?: ElementNode
): void {
  const resolved = resolveSanitizedAttrs(
    spec.attrs,
    spec.className,
    spec.style
  );
  const isVirtualSlot = getAttr(domEl, 'data-virtual-slot') === 'true';

  // Remove stale non-protected user attributes (including initial/SSR attrs and default href/colspan/rowspan)
  for (const { name } of Array.from(domEl.attributes)) {
    if (
      name === 'class' ||
      name === 'style' ||
      (isVirtualSlot &&
        (name === 'data-virtual-slot' || name === 'data-index')) ||
      (preserveAlign && name === ATTR_ALIGN) ||
      isProtectedEditorAttr(name) ||
      resolved.attrs.has(name)
    ) {
      continue;
    }
    domEl.removeAttribute(name);
  }
  for (const entry of resolved.attrs.values()) {
    setAttrIfChanged(domEl, entry.name, entry.value);
  }
  syncExtraEditorSpecAttrs(domEl, spec, node);

  syncAttr(domEl, 'class', resolved.className);
  if (isVirtualSlot) {
    if (
      resolved.style ||
      Array.from(domEl.style).some(
        (name) => !VIRTUAL_SLOT_STYLE_PROPS.has(name)
      )
    ) {
      const kept = Array.from(VIRTUAL_SLOT_STYLE_PROPS, (name) => {
        const value = domEl.style.getPropertyValue(name);
        return value && `${name}: ${value}`;
      });
      syncAttr(
        domEl,
        'style',
        [...kept, resolved.style].filter(Boolean).join('; ')
      );
    }
  } else syncAttr(domEl, 'style', resolved.style);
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
      keys.push(rawKey);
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
  ): EditorDomElement =>
    createBlockElement(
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

  const removeDetachedHole = (oldKey: NodeKey) => {
    const liveHole = activeHoles.get(oldKey);
    if (liveHole && editable.contains(liveHole.container)) return;
    portalCache.delete(oldKey);
    if (activeHoles.delete(oldKey)) {
      widgetHooks?.onHoleRemoved?.(oldKey);
      holesDirtyInPass = true;
    }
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
      removeDetachedHole(oldKey);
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

    let nextSibling: Element | null =
      prevEnd < domCount ? (getDomChild(prevEnd) ?? null) : trailingAnchor;

    const keyToOld = new Map<
      NodeKey,
      { readonly el: EditorDomElement; readonly node: Descendant | undefined }
    >();
    const oldEntries: Array<{
      readonly el: EditorDomElement;
      readonly key: NodeKey | undefined;
    }> = [];
    for (let i = start; i < prevEnd; i += 1) {
      const el = getDomChild(i);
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

    for (let i = nextEnd - 1; i >= start; i--) {
      const node = getNewNode(i);
      if (!node) continue;
      const path = [...parentPath, i];
      const reused = keyToOld.get(resolveKey(node));
      if (!reused) {
        const el = createBlock(
          node,
          resolveKey,
          isTopLevel ? i : undefined,
          path,
          insideInline
        );
        insertBeforeOrAppend(container, el, nextSibling);
        if (hasActiveWidgets()) syncHolesInSubtree(el, node, resolveKey);
        nextSibling = el;
        continue;
      }
      if (reused.el.nextElementSibling !== nextSibling) {
        insertBeforeOrAppend(container, reused.el, nextSibling);
        if (track?.node && reused.el.contains(track.node)) track.written = true;
      }
      nextSibling = patchElementInPlace(
        reused.el,
        reused.node,
        node,
        path,
        resolveKey,
        track,
        forceSpecRefresh,
        isTopLevel,
        insideInline,
        Boolean(forceSpecRefresh && domSpec?.decorateTextLeaf),
        deferredOldKeys
      );
    }

    if (deferredOldKeys && deferredOldKeys.size > 0) {
      for (const oldKey of deferredOldKeys) {
        removeDetachedHole(oldKey);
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
    let isWidget = isWidgetElementNode(newNode, path);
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
        const portal = findWidgetChild(domEl, ATTR_WIDGET_PORTAL);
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

    const {
      flags,
      hostTag: nextTagLower,
      spec: nextSpec,
    } = resolveTile(
      newNode,
      path,
      domSpec,
      kit,
      activeSchema,
      activeWidgets(),
      insideInline,
      isReadOnly(),
      editor
    );
    isWidget = Boolean(flags & TileFlag.Widget);
    const hasOwnComp = Boolean(flags & TileFlag.Component);
    const childInsideInline = Boolean(
      flags & (TileFlag.Inline | TileFlag.Phrasing)
    );
    const domWidgetKey = wasWidget ? getAttr(domEl, ATTR_WIDGET_KEY) : null;
    const isSpecVoid = Boolean(flags & TileFlag.Void);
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
      applySanitizedSpecToElement(
        domEl,
        nextSpec,
        track,
        nextAlign !== null,
        newNode
      );
    } else if (specUpdated && hasOwnComp) {
      syncExtraEditorSpecAttrs(domEl, nextSpec, newNode);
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
        editor,
        isReadOnly()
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
      const patchChildren = (elements: EditorDomElement[]) => {
        for (let i = 0; i < newKids.length; i++) {
          elements[i] = patchElementInPlace(
            elements[i],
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
      };
      if (sliceState) {
        if (
          sliceState.ordered.length === oldKids.length &&
          oldKids.length === newKids.length &&
          oldKids.every(
            (child, i) => resolveKey(child) === resolveKey(newKids[i])
          )
        ) {
          patchChildren(sliceState.ordered);
          return finish();
        }
        if (track) track.structural = true;
        sliceState.restore();
      }
      const domKids = getDirectEditorElements(container);
      if (domKids.length === oldKids.length) {
        if (forceSpecRefresh && newKids.length === domKids.length) {
          patchChildren(domKids);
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
          sliceState.ordered = getDirectEditorElements(container);
          sliceState.reslice();
        }
        return finish();
      }
      if (sliceState) sliceState.reslice();
    }

    if (!allNewElements && !allNewLeaves) {
      const lastNonEmptyIdx = newNode.children.findLastIndex(
        (node) => !isTextNode(node) || node.text.length > 0
      );
      if (oldEl === newNode) {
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
                false
              );
            }
          }
          return finish(isWidget);
        }
        const inInline = Boolean(
          insideInline || activeSchema?.isInline(newNode.type)
        );
        if (
          points.patchMixedInlineRefreshRich(
            container,
            getDirectEditorElements(container),
            isNonLeafChromeNode,
            lastNonEmptyIdx,
            newNode,
            (childDom, child, childPath) =>
              patchElementInPlace(
                childDom,
                child,
                child,
                childPath,
                resolveKey,
                track,
                true,
                false,
                childInsideInline,
                hasLeafRefresh
              ),
            path,
            (out, leaf, leafPath, _prevLeaf, isTrailing) =>
              out.push(
                createLeafDomNode(
                  doc,
                  leaf,
                  leafPath,
                  domSpec,
                  false,
                  kit,
                  isTrailing,
                  inInline,
                  resolveKey,
                  editor,
                  isReadOnly()
                )
              ),
            (oldSlice, createdNodes, tailRef) =>
              reconcileLeafDomSlice(
                container,
                oldSlice,
                createdNodes,
                tailRef,
                track
              )
          )
        ) {
          return finish(isWidget);
        }
      }
      if (
        oldEl &&
        !forceSpecRefresh &&
        !hasLeafRefresh &&
        oldEl.children.length === newNode.children.length
      ) {
        let ok = true;
        let nonEmptyCount = 0;
        const changed: Array<readonly [number, string, string]> = [];
        for (let i = 0; i < newNode.children.length; i += 1) {
          const oldCh = oldEl.children[i];
          const newCh = newNode.children[i];
          if (isTextNode(newCh) && newCh.text.length > 0) {
            const ord = nonEmptyCount;
            nonEmptyCount += 1;
            if (oldCh !== newCh) {
              if (
                isTextNode(oldCh) &&
                canPatchLeafTextInPlace(
                  oldCh,
                  newCh,
                  [...path, i],
                  domSpec,
                  kit
                )
              ) {
                changed.push([
                  ord,
                  newCh.text,
                  renderedLeafDomText(newCh.text, i === lastNonEmptyIdx),
                ]);
              } else {
                ok = false;
                break;
              }
            }
          } else if (oldCh !== newCh) {
            ok = false;
            break;
          }
        }
        if (ok && changed.length > 0) {
          const ownText = collectOwnLeafTextNodes(container).filter(
            (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
          );
          if (ownText.length === nonEmptyCount) {
            for (const [ord, rawText, nextText] of changed) {
              const tn = ownText[ord];
              if (tn) {
                patchTextNodeMinimal(tn, nextText, container, track);
                syncTrailingSoftBreakLength(tn, rawText, nextText);
              }
            }
            return finish(isWidget);
          }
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
 * Reuses live DOM nodes in place, inserts new children with a backwards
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

  const mountAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    setSnapshot(children, chunks);

    const doc = editable.ownerDocument;
    const frag = doc.createDocumentFragment();
    const hooks = hasActiveWidgets() ? widgetHooks : undefined;
    const schema = getSchema();
    const kit = getKit();
    const readOnly = isReadOnly();
    for (let i = 0; i < children.length; i++) {
      frag.appendChild(
        createBlockElement(
          doc,
          children[i],
          i,
          domSpec,
          hooks,
          resolveKey,
          schema,
          kit,
          [i],
          readOnly,
          false,
          editor
        )
      );
    }
    editable.replaceChildren(frag);
    if (hooks && resolveKey) {
      for (let i = 0; i < children.length; i++) {
        syncHolesInSubtree(
          editable.children[i] as HTMLElement,
          children[i],
          resolveKey
        );
      }
    }
    emitHolesSynced(hadHoles || activeHoles.size > 0);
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
      if (path.length === 1 || widget) {
        hydrateNewBlockElement(
          el,
          node,
          path.length === 1 ? path[0] : undefined,
          resolveKey
        );
        if (el.__edKey != null) {
          const key = String(el.__edKey);
          if (widget) setAttrIfChanged(el, ATTR_WIDGET_KEY, key);
          if (
            widget &&
            extractWidgetContainers(el).portalEl.querySelector(
              `[${ATTR_NODE_KEY}="${key}"]:not([data-editor-node="text"])`
            )
          ) {
            el.removeAttribute(ATTR_NODE_KEY);
            el.removeAttribute(ATTR_NODE);
            el.removeAttribute('data-node-key');
          } else setAttrIfChanged(el, ATTR_NODE_KEY, key);
        }
      }
      if (tile) syncExtraEditorSpecAttrs(el, tile.spec, node);
      const kids = node.children;
      const last = kids.findLast((k) => !isTextNode(k) || k.text);
      if (last && isTextNode(last) && last.text.endsWith('\n')) {
        const tn = collectOwnLeafTextNodes(el).at(-1);
        if (tn) {
          const value = renderedLeafDomText(last.text, true);
          if (tn.data === last.text) tn.data = value;
          syncTrailingSoftBreakLength(tn, last.text, value);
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

    const total = nextChunks?.length ?? nextChildren?.length ?? 0;
    const rootSlot = (expected: number, end: number) => {
      const ignored = (el: Element) =>
        getAttr(el, 'data-editor-root-chrome-ignore') === 'true';
      const list = editable.children;
      let count = list.length;
      let anchor: Element | null = null;
      for (
        let el = editable.lastElementChild;
        el && ignored(el);
        el = el.previousElementSibling
      ) {
        anchor = el;
        count -= 1;
      }
      let direct = count === expected;
      if (direct && anchor) {
        for (let i = start; i < Math.min(end + 1, count); i++) {
          if (ignored(list[i])) direct = false;
        }
      }
      const blocks = direct
        ? list
        : Array.from(list).filter((el) => !ignored(el));
      return {
        anchor,
        count: direct ? count : blocks.length,
        at: (i: number) => blocks[i] as EditorDomElement | undefined,
      };
    };
    const before = rootSlot(mountedCount, prevEnd);
    let repair = before.count !== mountedCount;
    const from = repair ? 0 : start;
    const end = repair ? total : nextEnd;
    let remount = false;
    if (repair) {
      for (const child of Array.from(editable.childNodes)) {
        if (child.nodeType !== 1) safeRemoveNode(child);
      }
      const first = getNew(0);
      remount =
        !before.count ||
        !total ||
        (before.count === 1 &&
          total === 1 &&
          !!first &&
          before.at(0)?.__edKey !== resolveKey(first));
      if (!remount) {
        let keyed = false;
        for (let i = 0; i < before.count; i++) {
          if (before.at(i)?.__edKey !== undefined) {
            keyed = true;
            break;
          }
        }
        remount = !keyed;
      }
    }
    if (!remount) {
      reconcileKeyedChildren(
        editable,
        before.at,
        before.count,
        repair ? (i) => before.at(i)?.__edNode : getOld,
        getNew,
        from,
        repair ? before.count : prevEnd,
        end,
        [],
        resolveKey,
        track,
        true,
        repair,
        false,
        before.anchor
      );
      const after = rootSlot(total, end);
      remount = after.count !== total;
      for (let i = from; !remount && i < end; i++) {
        const el = after.at(i);
        const node = getNew(i);
        if (!el || !node) {
          remount = true;
          break;
        }
        const key = resolveKey(node);
        const attr = getAttr(el, ATTR_NODE_KEY);
        remount =
          el.__edKey !== undefined
            ? el.__edKey !== key
            : repair || (attr !== null && attr !== String(key));
        if (!remount && activeHoles.size) {
          if (hasAttr(el, ATTR_WIDGET_KEY)) stripStrayWidgetHostChildren(el);
          else {
            for (const child of el.querySelectorAll<HTMLElement>(
              `[${ATTR_WIDGET_KEY}]`
            )) {
              stripStrayWidgetHostChildren(child);
            }
          }
        }
      }
      if (
        !remount &&
        !repair &&
        prevEnd !== nextEnd &&
        kitHasPathDependentInject(getKit())
      ) {
        for (let i = end; i < total; i++) {
          const el = after.at(i);
          const node = getNew(i);
          if (el && node) {
            patchElementInPlace(
              el,
              node,
              node,
              [i],
              resolveKey,
              track,
              true,
              true
            );
          }
        }
      }
    }
    if (remount) {
      mountAll(
        nextChildren ?? (nextChunks ? chunkedToArray(nextChunks) : []),
        resolveKey,
        nextChunks
      );
      repair = true;
    } else {
      setSnapshot(nextChildren ?? [], nextChunks, total);
      emitHolesSynced();
    }
    if (repair && track) {
      track.written = true;
      track.structural = true;
    }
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
