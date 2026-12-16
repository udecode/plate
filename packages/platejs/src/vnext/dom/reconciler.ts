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
import { getSelectionForEditable } from './selection-writes';
import {
  type DOMSpec,
  type DOMSyncTrack,
  type EditorDomElement,
  type MountedBlockSlotView,
  SLOT_DIRTY_ALL,
  type SlotPinReason,
  type WidgetHoleHooks,
  type WidgetHoleInfo,
} from './types';

function pinBit(reason: SlotPinReason): number {
  return reason === 'composition' ? 1 : reason === 'selection' ? 2 : 4;
}

export interface SlotPinRegistry {
  readonly clearPins: (reason: SlotPinReason) => void;
  readonly isPinned: (index: number, reason: SlotPinReason) => boolean;
  readonly masks: Map<number, number>;
  readonly pinBlock: (index: number, reason: SlotPinReason) => void;
  readonly unpinBlock: (index: number, reason: SlotPinReason) => void;
}

export function createSlotPinRegistry(): SlotPinRegistry {
  const masks = new Map<number, number>();
  return {
    clearPins: (reason) => {
      const bit = pinBit(reason);
      for (const [idx, mask] of masks) {
        const next = mask & ~bit;
        if (next === 0) masks.delete(idx);
        else masks.set(idx, next);
      }
    },
    isPinned: (index, reason) =>
      ((masks.get(index) ?? 0) & pinBit(reason)) !== 0,
    masks,
    pinBlock: (index, reason) => {
      masks.set(index, (masks.get(index) ?? 0) | pinBit(reason));
    },
    unpinBlock: (index, reason) => {
      const next = (masks.get(index) ?? 0) & ~pinBit(reason);
      if (next === 0) masks.delete(index);
      else masks.set(index, next);
    },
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
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (k === 'children') continue;
    if (a[k] !== b[k]) return false;
  }
  return true;
}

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
  domEl: EditorDomElement,
  track?: DOMSyncTrack
): void {
  const cur = tn.data;
  if (cur === nextText) return;
  const { insert, prefix, remLen } = computeTextDiff(cur, nextText);
  // Live-range-preserving prefix insert advances Blink caret in C++ without setBaseAndExtent/collapse
  if (
    prefix === 0 &&
    remLen === 0 &&
    insert.length > 0 &&
    tn.parentNode &&
    tn.previousSibling?.nodeType !== 3 &&
    tn.nextSibling?.nodeType !== 3
  ) {
    const domSel = getSelectionForEditable(domEl);
    if (
      domSel &&
      domSel.isCollapsed &&
      domSel.anchorNode === tn &&
      domSel.anchorOffset === 0
    ) {
      const parent = tn.parentNode;
      const prefixNode = domEl.ownerDocument.createTextNode(insert);
      tn.before(prefixNode);
      parent.normalize();
      if (prefixNode.isConnected && prefixNode.data === nextText) {
        if (parent === domEl && parent.childNodes.length === 1) {
          domEl.__edTextNode = prefixNode;
        }
        return;
      }
    }
  }
  tn.replaceData(prefix, remLen, insert);
  if (tn.data !== nextText) tn.data = nextText;
  if (track && track.node === tn) track.written = true;
}

function findReparentedContent(parent: HTMLElement): HTMLElement | null {
  for (const sub of parent.children as unknown as Iterable<HTMLElement>) {
    if (sub.hasAttribute('data-widget-key')) continue;
    if (sub.getAttribute('data-widget-content') === 'true') return sub;
    const nested = findReparentedContent(sub);
    if (nested) return nested;
  }
  return null;
}

function extractWidgetContainers(widgetEl: HTMLElement): {
  readonly contentDOM: HTMLElement | null;
  readonly portalEl: HTMLElement;
} {
  let portalEl: HTMLElement | null = null;
  let contentDOM: HTMLElement | null = null;
  for (const sub of widgetEl.children as unknown as Iterable<HTMLElement>) {
    if (!portalEl && sub.getAttribute('data-widget-portal') === 'true') {
      portalEl = sub;
    } else if (
      !contentDOM &&
      sub.getAttribute('data-widget-content') === 'true'
    ) {
      contentDOM = sub;
    }
  }
  if (!contentDOM && portalEl) {
    contentDOM = findReparentedContent(portalEl);
  }
  return { contentDOM, portalEl: portalEl ?? widgetEl };
}

function getContentContainer(el: HTMLElement): HTMLElement {
  if (el.hasAttribute('data-widget-key')) {
    const { contentDOM } = extractWidgetContainers(el);
    if (contentDOM) return contentDOM;
  }
  if (el.hasAttribute('data-dom-wrappers')) {
    let cur: HTMLElement = el;
    while (cur.firstElementChild) {
      const next = cur.firstElementChild as HTMLElement;
      if (next.getAttribute('data-editor-node') === 'element') break;
      if (next.getAttribute('data-dom-content') === 'true') return next;
      cur = next;
    }
  }
  if (el.tagName === 'TABLE' && el.firstElementChild?.tagName === 'TBODY') {
    return el.firstElementChild as HTMLElement;
  }
  return el;
}

function findDirectChildElementAtOrdinal(
  container: HTMLElement,
  ordinal: number
): HTMLElement | null {
  let seen = 0;
  for (const child of container.children as unknown as Iterable<HTMLElement>) {
    if (child.hasAttribute('data-widget-portal')) continue;
    if (child.getAttribute('data-editor-node') === 'element') {
      if (seen === ordinal) return child;
      seen += 1;
    }
  }
  return null;
}

export function collectOwnLeafTextNodes(
  container: HTMLElement
): globalThis.Text[] {
  const out: globalThis.Text[] = [];
  const walk = (parent: Node) => {
    for (const child of parent.childNodes as unknown as Iterable<Node>) {
      if (child.nodeType === 3) {
        out.push(child as globalThis.Text);
      } else if (child.nodeType === 1) {
        const el = child as HTMLElement;
        if (
          el.getAttribute('data-editor-node') === 'element' ||
          el.hasAttribute('data-widget-portal') ||
          el.hasAttribute('data-foreign-surface')
        ) {
          continue;
        }
        walk(el);
      }
    }
  };
  walk(container);
  return out;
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
    const container = getContentContainer(curDom);
    let elemOrdinal = childIdx;
    if (curModel && isElementNode(curModel)) {
      elemOrdinal = 0;
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) elemOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    }
    const nextDom = findDirectChildElementAtOrdinal(container, elemOrdinal);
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
    leafPathInBlock[0] === 0 &&
    blockEl.__edTextNode &&
    blockEl.__edTextNode.parentNode === blockEl &&
    blockEl.childNodes.length === 1
  ) {
    return blockEl.__edTextNode;
  }
  if (
    leafPathInBlock.length === 1 &&
    leafPathInBlock[0] === 0 &&
    blockEl.childNodes.length === 1 &&
    blockEl.firstChild?.nodeType === 3
  ) {
    const tn = blockEl.firstChild as globalThis.Text;
    blockEl.__edTextNode = tn;
    return tn;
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
    let textOrdinal = 0;
    for (let i = 0; i < leafIdx && i < curModel.children.length; i += 1) {
      const sibling = curModel.children[i];
      if (isTextNode(sibling) && sibling.text.length > 0) textOrdinal += 1;
    }
    return ownTextNodes[textOrdinal] ?? null;
  }

  return ownTextNodes[leafIdx] ?? ownTextNodes[0] ?? null;
}

export function toDOMPoint(
  slotView: MountedBlockSlotView,
  point: Point,
  children?: readonly Descendant[] | null,
  getBlock?: (index: number) => Descendant | null
): readonly [Node, number] | null {
  if (point.path.length === 0) return null;
  const blockIdx = point.path[0];
  const blockEl = slotView.getBlockElement(blockIdx);
  if (!blockEl) return null;
  const relPath = point.path.slice(1);
  const blockModel = getBlock
    ? (getBlock(blockIdx) ?? undefined)
    : children?.[blockIdx];
  const tn = resolveLeafTextNode(blockEl, relPath, blockModel);
  if (tn) {
    return [tn, Math.min(point.offset, tn.data.length)];
  }
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  const finalContainer = getContentContainer(
    descended ? descended.dom : blockEl
  );
  return [finalContainer, finalContainer.childNodes.length];
}

function getStandardMarkTag(leaf: TextNode): string | null | undefined {
  let tag: string | null = null;
  for (const k in leaf) {
    if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
    const v = leaf[k];
    if (v === undefined || v === false) continue;
    let nextTag: string | null = null;
    if (k === 'bold') nextTag = 'STRONG';
    else if (k === 'italic') nextTag = 'EM';
    else if (k === 'underline') nextTag = 'U';
    else if (k === 'strikethrough') nextTag = 'S';
    else if (k === 'code') nextTag = 'CODE';
    else if (k === 'highlight') nextTag = 'MARK';
    else if (k === 'subscript') nextTag = 'SUB';
    else if (k === 'superscript') nextTag = 'SUP';
    else return undefined;
    if (tag !== null) return undefined;
    tag = nextTag;
  }
  return tag;
}

function leafMatchesSimpleDom(
  domNode: Node,
  leaf: TextNode,
  domSpec?: DOMSpec,
  kit?: CompiledKit
): boolean {
  if (domSpec?.leaf || kit?.domLeafSpecs.length || leaf.text.length === 0) {
    return false;
  }
  const tag = getStandardMarkTag(leaf);
  if (tag === undefined) return false;
  if (tag === null) {
    return domNode.nodeType === 3;
  }
  return (
    domNode.nodeType === 1 &&
    (domNode as HTMLElement).tagName === tag &&
    (domNode as HTMLElement).attributes.length === 0 &&
    domNode.childNodes.length === 1 &&
    domNode.firstChild?.nodeType === 3
  );
}

function createLeafDomNode(
  doc: Document,
  leaf: TextNode,
  domSpec: DOMSpec | undefined,
  soleChild: boolean,
  forceSpan: boolean,
  kit?: CompiledKit
): Node | null {
  if (
    !domSpec?.leaf &&
    !kit?.domLeafSpecs.length &&
    !forceSpan &&
    leaf.text.length > 0
  ) {
    const tag = getStandardMarkTag(leaf);
    if (tag === null) return doc.createTextNode(leaf.text);
    if (tag !== undefined) {
      const el = doc.createElement(tag.toLowerCase());
      el.textContent = leaf.text;
      return el;
    }
  }
  const html = renderLeafToHtml(leaf, [], {
    domSpec,
    emitEmptyBr: soleChild,
    forceLeafSpan: forceSpan,
    includeEditorAttrs: true,
    kit,
  });
  if (!html) return null;
  const tpl = doc.createElement('template');
  if ('content' in tpl && tpl.content) {
    tpl.innerHTML = html;
    return tpl.content.firstChild;
  }
  const fallback = doc.createElement('span');
  fallback.innerHTML = html;
  return fallback.firstChild;
}

function patchInlineLeavesInPlace(
  doc: Document,
  container: HTMLElement,
  leaves: readonly TextNode[],
  domSpec?: DOMSpec,
  track?: DOMSyncTrack,
  kit?: CompiledKit
): void {
  const hasCustomLeaf = Boolean(domSpec?.leaf || kit?.domLeafSpecs.length);
  const soleChild = leaves.length === 1;
  const emitted: Array<{
    readonly forceSpan: boolean;
    readonly leaf: TextNode;
  }> = [];
  for (const leaf of leaves) {
    if (
      leaf.text.length === 0 &&
      !soleChild &&
      isPlainTextLeaf(leaf) &&
      !hasCustomLeaf
    ) {
      continue;
    }
    const prev = emitted.at(-1);
    const prevPlain =
      prev !== undefined && isPlainTextLeaf(prev.leaf) && !hasCustomLeaf;
    emitted.push({
      forceSpan: prevPlain && isPlainTextLeaf(leaf),
      leaf,
    });
  }

  const domKids = Array.from(container.childNodes);
  let start = 0;
  let oldEnd = domKids.length;
  let newEnd = emitted.length;

  while (
    start < oldEnd &&
    start < newEnd &&
    !emitted[start].forceSpan &&
    leafMatchesSimpleDom(domKids[start], emitted[start].leaf, domSpec, kit)
  ) {
    const domNode = domKids[start];
    const tn =
      domNode.nodeType === 3
        ? (domNode as globalThis.Text)
        : (domNode.firstChild as globalThis.Text);
    if (tn.data !== emitted[start].leaf.text) {
      patchTextNodeMinimal(tn, emitted[start].leaf.text, container, track);
    }
    start += 1;
  }

  while (
    oldEnd > start &&
    newEnd > start &&
    !emitted[newEnd - 1].forceSpan &&
    leafMatchesSimpleDom(
      domKids[oldEnd - 1],
      emitted[newEnd - 1].leaf,
      domSpec,
      kit
    )
  ) {
    const domNode = domKids[oldEnd - 1];
    const tn =
      domNode.nodeType === 3
        ? (domNode as globalThis.Text)
        : (domNode.firstChild as globalThis.Text);
    if (tn.data !== emitted[newEnd - 1].leaf.text) {
      patchTextNodeMinimal(tn, emitted[newEnd - 1].leaf.text, container, track);
    }
    oldEnd -= 1;
    newEnd -= 1;
  }

  const refNode = oldEnd < domKids.length ? domKids[oldEnd] : null;
  for (let i = start; i < oldEnd; i += 1) {
    if (track && track.node && domKids[i].contains(track.node)) {
      track.written = true;
    }
    domKids[i].remove();
  }
  for (let i = start; i < newEnd; i += 1) {
    const created = createLeafDomNode(
      doc,
      emitted[i].leaf,
      domSpec,
      soleChild,
      emitted[i].forceSpan,
      kit
    );
    if (created) {
      if (refNode) refNode.before(created);
      else container.append(created);
      if (track) track.written = true;
    }
  }
}

function wrappersMatchDom(
  domEl: HTMLElement,
  rawWrappers: DOMElementSpecHint['wrappers']
): boolean {
  const validWrappers = Array.isArray(rawWrappers)
    ? rawWrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
    : [];
  const hasNext = validWrappers.length > 0;
  const hadWrappers = domEl.hasAttribute('data-dom-wrappers');
  if (hasNext !== hadWrappers) return false;
  if (!hasNext) return true;

  let cur: HTMLElement = domEl;
  for (let i = 0; i < validWrappers.length; i += 1) {
    if (cur.children.length !== 1) return false;
    const child = cur.firstElementChild as HTMLElement | null;
    if (!child || child.getAttribute('data-editor-node') === 'element') {
      return false;
    }
    const w = validWrappers[i];
    if (child.tagName !== sanitizeTag(w.tag, 'div').toUpperCase()) {
      return false;
    }
    const isInnermost = i === validWrappers.length - 1;
    if (isInnermost !== (child.getAttribute('data-dom-content') === 'true')) {
      return false;
    }
    const resolved = resolveSanitizedAttrs(w.attrs, w.className, w.style);
    if ((child.className || '') !== resolved.className) return false;
    if ((child.getAttribute('style') ?? '') !== resolved.style) return false;
    let nonProtectedCount = 0;
    for (const attr of Array.from(child.attributes)) {
      const lower = attr.name.toLowerCase();
      if (
        lower === 'class' ||
        lower === 'style' ||
        isProtectedEditorAttr(lower)
      ) {
        continue;
      }
      nonProtectedCount += 1;
      const expected = resolved.attrs.get(lower);
      if (!expected || expected.value !== attr.value) return false;
    }
    if (nonProtectedCount !== resolved.attrs.size) return false;
    cur = child;
  }
  return true;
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
  const attrNamesToRemove: string[] = [];
  for (const attr of Array.from(domEl.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower === 'class' || lower === 'style') continue;
    if (preserveAlign && lower === 'data-align') continue;
    if (isProtectedEditorAttr(lower)) continue;
    if (!resolved.attrs.has(lower)) {
      attrNamesToRemove.push(attr.name);
    }
  }
  for (const name of attrNamesToRemove) {
    domEl.removeAttribute(name);
  }
  for (const entry of resolved.attrs.values()) {
    if (domEl.getAttribute(entry.name) !== entry.value) {
      domEl.setAttribute(entry.name, entry.value);
    }
  }

  if (resolved.className) {
    if (domEl.className !== resolved.className) {
      domEl.className = resolved.className;
    }
  } else if (domEl.hasAttribute('class')) {
    domEl.removeAttribute('class');
  }

  if (resolved.style) {
    if (domEl.getAttribute('style') !== resolved.style) {
      domEl.setAttribute('style', resolved.style);
    }
  } else if (domEl.hasAttribute('style')) {
    domEl.removeAttribute('style');
  }

  if (spec.foreignSurface) {
    if (domEl.getAttribute('data-foreign-surface') !== spec.foreignSurface) {
      domEl.setAttribute('data-foreign-surface', spec.foreignSurface);
      if (track) track.structural = true;
    }
  } else if (domEl.hasAttribute('data-foreign-surface')) {
    domEl.removeAttribute('data-foreign-surface');
    if (track) track.structural = true;
  }
}

function subtreeContainsAnyType(
  node: Descendant,
  types: ReadonlySet<string>
): boolean {
  if (!isElementNode(node)) return false;
  if (types.has(node.type)) return true;
  for (const child of node.children) {
    if (subtreeContainsAnyType(child, types)) return true;
  }
  return false;
}

export function collectWidgetKeysInSubtree(rootEl: HTMLElement): NodeKey[] {
  const keys: NodeKey[] = [];
  const visit = (el: HTMLElement) => {
    const rawKey = el.getAttribute('data-widget-key');
    if (rawKey) {
      keys.push(Number(rawKey) as unknown as NodeKey);
      if (!el.hasAttribute('data-foreign-surface')) {
        const { contentDOM } = extractWidgetContainers(el);
        if (contentDOM) {
          for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
            visit(ch);
          }
        }
      }
      return;
    }
    if (
      el.hasAttribute('data-widget-portal') ||
      el.hasAttribute('data-foreign-surface')
    ) {
      return;
    }
    for (const ch of el.children as unknown as Iterable<HTMLElement>) {
      visit(ch);
    }
  };
  visit(rootEl);
  return keys;
}

export interface DomReconcilerCore {
  readonly activeHoles: Map<NodeKey, WidgetHoleInfo>;
  readonly clearHoles: () => boolean;
  readonly emitHolesSynced: (force?: boolean) => void;
  readonly hasActiveWidgets: () => boolean;
  readonly isWidgetElementNode: (el: ElementNode) => boolean;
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
    insideInline?: boolean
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
    insideInline?: boolean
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
  isReadOnly: () => boolean = () => false
): DomReconcilerCore {
  const doc = editable.ownerDocument;
  const activeHoles = new Map<NodeKey, WidgetHoleInfo>();
  const portalCache = new Map<NodeKey, HTMLElement>();
  let holesDirtyInPass = false;

  const activeKit = (): CompiledKit | undefined => getKit();
  const hasActiveWidgets = (): boolean => {
    if (!widgetHooks) return false;
    const wt = widgetHooks.widgetTypes?.();
    if (wt !== undefined) return wt.size > 0;
    return true;
  };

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

  const indexWidgetModelByKey = (
    node: Descendant,
    resolveKey: (n: Descendant) => NodeKey,
    out: Map<NodeKey, ElementNode>
  ): void => {
    if (!isElementNode(node)) return;
    out.set(resolveKey(node), node);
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
    let modelByKey: Map<NodeKey, ElementNode> | null = null;
    let changed = false;
    const visit = (el: HTMLElement) => {
      const rawKey = el.getAttribute('data-widget-key');
      if (rawKey) {
        const key = Number(rawKey) as unknown as NodeKey;
        if (!modelByKey) {
          modelByKey = new Map();
          indexWidgetModelByKey(modelNode, resolveKey, modelByKey);
        }
        const matched = modelByKey.get(key);
        if (matched) {
          const { contentDOM, portalEl } = extractWidgetContainers(el);
          if (contentDOM) {
            const ceVal = isReadOnly() ? 'false' : 'true';
            if (contentDOM.getAttribute('contenteditable') !== ceVal) {
              contentDOM.setAttribute('contenteditable', ceVal);
            }
          }
          const cachedPortal = portalCache.get(key);
          let activePortal = portalEl;
          if (cachedPortal && cachedPortal !== portalEl) {
            if (contentDOM) {
              const oldContent = findReparentedContent(cachedPortal);
              if (oldContent && oldContent !== contentDOM) {
                oldContent.replaceWith(contentDOM);
              }
            }
            portalEl.replaceWith(cachedPortal);
            activePortal = cachedPortal;
            portalCache.delete(key);
          }
          const prevHole = activeHoles.get(key);
          const hole: WidgetHoleInfo = {
            container: activePortal,
            contentDOM,
            key,
            node: matched,
          };
          if (!prevHole) {
            activeHoles.set(key, hole);
            widgetHooks?.onHoleAdded?.(hole);
            changed = true;
          } else if (
            prevHole.container !== activePortal ||
            prevHole.contentDOM !== contentDOM ||
            prevHole.node !== matched
          ) {
            activeHoles.set(key, hole);
            widgetHooks?.onHoleUpdated?.(hole);
            changed = true;
          }
          if (contentDOM && !el.hasAttribute('data-foreign-surface')) {
            for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
              visit(ch);
            }
          }
          return;
        }
      }
      if (
        el.hasAttribute('data-widget-portal') ||
        el.hasAttribute('data-foreign-surface')
      ) {
        return;
      }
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
      if (!hole) continue;
      // Only remove/preserve if this subtree still owns the live portal container (cross-block moveNode safety)
      if (!rootEl.contains(hole.container)) continue;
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

  const isWidgetElementNode = (el: ElementNode): boolean => {
    if (!hasActiveWidgets()) return false;
    const wt = widgetHooks?.widgetTypes?.();
    if (wt) return wt.has(el.type);
    return widgetHooks?.isWidgetElement?.(el, []) === true;
  };

  const replaceElementPreservingSurvivors = (
    domEl: EditorDomElement,
    newNode: Descendant,
    path: Path,
    resolveKey: (n: Descendant) => NodeKey,
    track?: DOMSyncTrack,
    isTopLevel = false,
    insideInline = false
  ): EditorDomElement => {
    const oldKeys =
      activeHoles.size > 0 ? collectWidgetKeysInSubtree(domEl) : [];
    if (oldKeys.length > 0) {
      removeHolesInSubtree(domEl, true);
    }
    const nextEl = createBlockElementFromHtml(
      doc,
      newNode,
      isTopLevel ? path[0] : undefined,
      domSpec,
      hasActiveWidgets() ? widgetHooks : undefined,
      resolveKey,
      getSchema(),
      activeKit(),
      path,
      isReadOnly(),
      insideInline
    );
    domEl.replaceWith(nextEl);
    const survivingKeys = new Set<NodeKey>();
    if (hasActiveWidgets()) {
      for (const k of collectWidgetKeysInSubtree(nextEl)) {
        survivingKeys.add(k);
      }
      syncHolesInSubtree(nextEl, newNode, resolveKey);
    }
    for (const oldKey of oldKeys) {
      if (survivingKeys.has(oldKey)) continue;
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
    insideInline = false
  ): void => {
    const kit = activeKit();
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
        const hasCustom = Boolean(
          domSpec?.element ||
          domSpec?.leaf ||
          kit?.domElementSpecs.size ||
          kit?.domLeafSpecs.length ||
          kit?.injects.length
        );
        let nextEl: EditorDomElement;
        if (
          !hasCustom &&
          !hasActiveWidgets() &&
          isElementNode(newNode1) &&
          newNode1.type === 'paragraph' &&
          newNode1.align === undefined &&
          newNode1.children.length === 1 &&
          isTextNode(newNode1.children[0]) &&
          isPlainTextLeaf(newNode1.children[0])
        ) {
          const pEl = doc.createElement('p') as EditorDomElement;
          pEl.setAttribute('data-editor-node', 'element');
          pEl.setAttribute('data-node-type', 'paragraph');
          const txt = newNode1.children[0].text;
          if (txt.length > 0) {
            const tn = doc.createTextNode(txt);
            pEl.appendChild(tn);
            pEl.__edTextNode = tn;
          } else {
            pEl.appendChild(doc.createElement('br'));
          }
          pEl.__edNode = newNode1;
          pEl.__edBlockIdx = start + 1;
          pEl.__edKey = resolveKey(newNode1);
          nextEl = pEl;
        } else {
          nextEl = createBlockElementFromHtml(
            doc,
            newNode1,
            start + 1,
            domSpec,
            hasActiveWidgets() ? widgetHooks : undefined,
            resolveKey,
            schema,
            kit,
            [start + 1],
            isReadOnly()
          );
        }
        patched0.after(nextEl);
        if (hasActiveWidgets()) {
          syncHolesInSubtree(nextEl, newNode1, resolveKey);
        }
        if (track) track.structural = true;
        return;
      }
    }

    // Capture refAfter BEFORE mutating container (O(1), zero O(N) Array.from)
    let nextSibling: Element | null =
      prevEnd < domCount ? (getDomChild(prevEnd) ?? null) : null;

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

    // Determine reused keys; remove unmatched old elements first
    const usedKeys = new Set<NodeKey>();
    for (let i = start; i < nextEnd; i += 1) {
      const n = getNewNode(i);
      if (!n) continue;
      const key = resolveKey(n);
      if (keyToOld.has(key)) usedKeys.add(key);
    }
    for (const entry of oldEntries) {
      if (entry.key !== undefined && usedKeys.has(entry.key)) continue;
      if (track && track.node && entry.el.contains(track.node)) {
        track.written = true;
      }
      if (activeHoles.size > 0) removeHolesInSubtree(entry.el, false);
      entry.el.remove();
    }

    // Backwards nextSibling cursor: stationary reused siblings stay put; contiguous new runs batch-insert cleanly.
    let cursor = nextEnd - 1;
    while (cursor >= start) {
      const node = getNewNode(cursor);
      if (!node) {
        cursor -= 1;
        continue;
      }
      const key = resolveKey(node);
      const reused = keyToOld.get(key);
      if (reused) {
        if (reused.el.nextElementSibling !== nextSibling) {
          if (nextSibling) nextSibling.before(reused.el);
          else container.append(reused.el);
        }
        const finalEl = patchElementInPlace(
          reused.el,
          reused.node,
          node,
          [...parentPath, cursor],
          resolveKey,
          track,
          forceSpecRefresh || Boolean(kit?.injects.length),
          isTopLevel,
          insideInline
        );
        nextSibling = finalEl;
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
          hasActiveWidgets() ? widgetHooks : undefined,
          resolveKey,
          schema,
          kit,
          isReadOnly()
        );
        const anchorBeforeEl = nextSibling
          ? nextSibling.previousElementSibling
          : container.lastElementChild;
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
        let scanEl: Element | null = nextSibling
          ? nextSibling.previousElementSibling
          : container.lastElementChild;
        while (
          scanEl &&
          scanEl !== anchorBeforeEl &&
          insertedCount <= runNodes.length
        ) {
          insertedCount += 1;
          scanEl = scanEl.previousElementSibling;
        }
        if (insertedCount === runNodes.length && scanEl === anchorBeforeEl) {
          let walkEl: Element | null = nextSibling
            ? nextSibling.previousElementSibling
            : container.lastElementChild;
          for (let j = runNodes.length - 1; j >= 0 && walkEl; j -= 1) {
            const insertedEl = walkEl as EditorDomElement;
            hydrateNewBlockElement(
              insertedEl,
              runNodes[j],
              runStart + j,
              resolveKey
            );
            if (hasActiveWidgets()) {
              syncHolesInSubtree(insertedEl, runNodes[j], resolveKey);
            }
            nextSibling = insertedEl;
            walkEl = insertedEl.previousElementSibling;
          }
        } else {
          // Context-sensitive tag fallback: remove partial HTML nodes and mount each block via <template>
          let rem = nextSibling
            ? nextSibling.previousSibling
            : container.lastChild;
          while (rem && rem !== anchorBeforeNode) {
            const prevRem = rem.previousSibling;
            rem.remove();
            rem = prevRem;
          }
          for (let j = runNodes.length - 1; j >= 0; j -= 1) {
            const created = createBlockElementFromHtml(
              doc,
              runNodes[j],
              runStart + j,
              domSpec,
              hasActiveWidgets() ? widgetHooks : undefined,
              resolveKey,
              schema,
              kit,
              [runStart + j],
              isReadOnly()
            );
            if (nextSibling) nextSibling.before(created);
            else container.append(created);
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
              hasActiveWidgets() ? widgetHooks : undefined,
              resolveKey,
              schema,
              kit,
              isReadOnly(),
              insideInline
            )
          );
        }
        const createdEls = parseHtmlElements(doc, parts.join(''));
        for (let j = createdEls.length - 1; j >= 0; j -= 1) {
          const insertedEl = createdEls[j] as EditorDomElement;
          if (nextSibling) nextSibling.before(insertedEl);
          else container.append(insertedEl);
          hydrateNewBlockElement(
            insertedEl,
            runNodes[j],
            undefined,
            resolveKey
          );
          if (hasActiveWidgets()) {
            syncHolesInSubtree(insertedEl, runNodes[j], resolveKey);
          }
          nextSibling = insertedEl;
        }
      }
      cursor = runStart - 1;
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
    insideInline = false
  ): EditorDomElement => {
    const kit = activeKit();
    const hasKitInjects = Boolean(kit?.injects.length);
    const pathChanged =
      isTopLevel &&
      domEl.__edBlockIdx !== undefined &&
      domEl.__edBlockIdx !== path[0];
    if (
      oldNode === newNode &&
      !forceSpecRefresh &&
      !(hasKitInjects && pathChanged)
    ) {
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      return domEl;
    }

    if (!isElementNode(newNode)) {
      return replaceElementPreservingSurvivors(
        domEl,
        newNode,
        path,
        resolveKey,
        track,
        isTopLevel,
        insideInline
      );
    }

    const oldEl = oldNode && isElementNode(oldNode) ? oldNode : undefined;
    const activeSchema = getSchema();
    const isWidget = isWidgetElementNode(newNode);
    const wasWidget = domEl.hasAttribute('data-widget-key');
    const isVoid = activeSchema?.isVoid(newNode.type) === true;
    const wasVoid = domEl.hasAttribute('data-editor-void');
    const hasCustomLeaf = Boolean(domSpec?.leaf || kit?.domLeafSpecs.length);
    const nextKey = resolveKey(newNode);

    // Fast path 1: single plain text leaf with unchanged block props -> surgical CharacterData patch
    if (
      !forceSpecRefresh &&
      !hasKitInjects &&
      !isWidget &&
      !wasWidget &&
      !isVoid &&
      !hasCustomLeaf &&
      !domEl.hasAttribute('data-dom-wrappers') &&
      oldEl &&
      sameBlockProps(oldEl, newNode) &&
      newNode.children.length === 1 &&
      isTextNode(newNode.children[0]) &&
      newNode.children[0].text.length > 0 &&
      isPlainTextLeaf(newNode.children[0]) &&
      domEl.childNodes.length === 1 &&
      domEl.firstChild?.nodeType === 3
    ) {
      const tn = domEl.firstChild as globalThis.Text;
      patchTextNodeMinimal(tn, newNode.children[0].text, domEl, track);
      domEl.__edNode = newNode;
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      domEl.__edKey = nextKey;
      domEl.__edTextNode =
        domEl.firstChild?.nodeType === 3
          ? (domEl.firstChild as globalThis.Text)
          : undefined;
      return domEl;
    }

    const kitElFn = kit?.domElementSpecs.get(newNode.type);
    const rawNextSpec: DOMElementSpecHint = domSpec?.element
      ? domSpec.element(newNode, path)
      : kitElFn
        ? kitElFn(newNode, path)
        : defaultElementSpec(newNode, { insideInline, schema: activeSchema });
    const nextSpec = kit?.injects.length
      ? applyKitInjectsToSpec(rawNextSpec, newNode, path, kit)
      : rawNextSpec;
    const fallbackTag =
      insideInline || activeSchema?.isInline(newNode.type) ? 'span' : 'div';
    const nextTagLower = sanitizeTag(nextSpec.tag, fallbackTag);
    const nextTag = nextTagLower.toUpperCase();
    const childInsideInline =
      insideInline || INLINE_CONTENT_TAGS.has(nextTagLower);
    const domWidgetKey = wasWidget
      ? Number(domEl.getAttribute('data-widget-key'))
      : -1;
    const isSpecVoid = nextSpec.void === true || isVoid;
    const canPatchVoidInPlace =
      isSpecVoid &&
      wasVoid &&
      (VOID_TAGS.has(nextTagLower) || oldEl === newNode);

    if (
      domEl.tagName !== nextTag ||
      isWidget !== wasWidget ||
      (isWidget && domWidgetKey !== (nextKey as unknown as number)) ||
      isSpecVoid !== wasVoid ||
      (isSpecVoid && !canPatchVoidInPlace) ||
      (!isWidget && !wrappersMatchDom(domEl, nextSpec.wrappers))
    ) {
      return replaceElementPreservingSurvivors(
        domEl,
        newNode,
        path,
        resolveKey,
        track,
        isTopLevel,
        insideInline
      );
    }

    // Reuse DOM element in place: update standard + sanitized element spec attrs/class/style
    if (domEl.getAttribute('data-node-type') !== newNode.type) {
      domEl.setAttribute('data-node-type', newNode.type);
    }
    const nextAlign =
      typeof newNode.align === 'string' &&
      (newNode.align === 'left' ||
        newNode.align === 'center' ||
        newNode.align === 'right' ||
        newNode.align === 'justify')
        ? newNode.align
        : null;
    const specUpdated =
      forceSpecRefresh ||
      hasKitInjects ||
      !oldEl ||
      !sameBlockProps(oldEl, newNode);
    if (specUpdated) {
      applySanitizedSpecToElement(domEl, nextSpec, track, nextAlign !== null);
    }
    if (nextAlign) {
      if (domEl.getAttribute('data-align') !== nextAlign) {
        domEl.setAttribute('data-align', nextAlign);
      }
    } else if (!specUpdated && domEl.hasAttribute('data-align')) {
      domEl.removeAttribute('data-align');
    }

    if (isSpecVoid) {
      domEl.__edNode = newNode;
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      domEl.__edKey = nextKey;
      if (isWidget && (forceSpecRefresh || oldEl !== newNode)) {
        syncHolesInSubtree(domEl, newNode, resolveKey);
      }
      return domEl;
    }

    const container = getContentContainer(domEl);
    const allNewLeaves = newNode.children.every(isTextNode);
    const allOldLeaves = !oldEl || oldEl.children.every(isTextNode);

    if (allNewLeaves && allOldLeaves) {
      patchInlineLeavesInPlace(
        doc,
        container,
        newNode.children,
        domSpec,
        track,
        kit
      );
      domEl.__edNode = newNode;
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      domEl.__edKey = nextKey;
      domEl.__edTextNode =
        !hasCustomLeaf &&
        newNode.children.length === 1 &&
        isTextNode(newNode.children[0]) &&
        domEl.childNodes.length === 1 &&
        domEl.firstChild?.nodeType === 3
          ? (domEl.firstChild as globalThis.Text)
          : undefined;
      if (isWidget && (forceSpecRefresh || oldEl !== newNode)) {
        syncHolesInSubtree(domEl, newNode, resolveKey);
      }
      return domEl;
    }

    // Nested element children (tables, blockquotes, lists, containers): unified recursive keyed diff
    const allNewElements = newNode.children.every(isElementNode);
    const allOldElements = oldEl ? oldEl.children.every(isElementNode) : false;
    if (allNewElements && allOldElements && oldEl) {
      const oldKids = oldEl.children;
      const newKids = newNode.children;
      const domKids: EditorDomElement[] = [];
      for (const ch of container.children as unknown as Iterable<HTMLElement>) {
        if (ch.getAttribute('data-editor-node') === 'element') {
          domKids.push(ch);
        }
      }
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
              childInsideInline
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
              hasKitInjects &&
              diff.prevEnd !== diff.nextEnd &&
              diff.nextEnd < newKids.length
            ) {
              const updatedDomKids: EditorDomElement[] = [];
              for (const ch of container.children as unknown as Iterable<HTMLElement>) {
                if (ch.getAttribute('data-editor-node') === 'element') {
                  updatedDomKids.push(ch);
                }
              }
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
        domEl.__edNode = newNode;
        if (isTopLevel) domEl.__edBlockIdx = path[0];
        domEl.__edKey = nextKey;
        if (isWidget && (forceSpecRefresh || oldEl !== newNode)) {
          syncHolesInSubtree(domEl, newNode, resolveKey);
        }
        return domEl;
      }
    }

    // Unchanged mixed-inline node whose path/spec shifted (e.g. sibling insert/delete with kit.injects):
    // reuse this element and refresh nested element children in place instead of rebuilding the subtree.
    if (oldEl === newNode && !hasCustomLeaf) {
      let elemOrdinal = 0;
      for (let i = 0; i < newNode.children.length; i += 1) {
        const child = newNode.children[i];
        if (!isElementNode(child)) continue;
        const childDom = findDirectChildElementAtOrdinal(
          container,
          elemOrdinal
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
            childInsideInline
          );
        }
      }
      domEl.__edNode = newNode;
      if (isTopLevel) domEl.__edBlockIdx = path[0];
      domEl.__edKey = nextKey;
      if (isWidget) {
        syncHolesInSubtree(domEl, newNode, resolveKey);
      }
      return domEl;
    }

    return replaceElementPreservingSurvivors(
      domEl,
      newNode,
      path,
      resolveKey,
      track,
      isTopLevel,
      insideInline
    );
  };

  return {
    activeHoles,
    clearHoles,
    emitHolesSynced,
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
  isReadOnly: () => boolean = () => false
): MountedBlockSlotView {
  const core = createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    getSchema,
    getKit,
    isReadOnly
  );
  const {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    hasActiveWidgets,
    isWidgetElementNode,
    patchElementInPlace,
    portalCache,
    reconcileKeyedChildren,
    syncHolesInSubtree,
  } = core;
  const pins = createSlotPinRegistry();
  let mountedCount = 0;
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;

  const activeKit = (): CompiledKit | undefined => getKit();

  const scanMountedWidgetHoles = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    if (!hasActiveWidgets() || !resolveKey) return;
    const domKids = editable.children;
    for (let i = 0; i < children.length && i < domKids.length; i += 1) {
      syncHolesInSubtree(domKids[i] as HTMLElement, children[i], resolveKey);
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
      modelNode: Descendant
    ): boolean => {
      if (!isElementNode(modelNode)) return true;
      if (
        domEl.getAttribute('data-editor-node') !== 'element' ||
        domEl.getAttribute('data-node-type') !== modelNode.type
      ) {
        return false;
      }
      const isWidget = isWidgetElementNode(modelNode);
      const hasWidgetAttr = domEl.hasAttribute('data-widget-key');
      if (isWidget !== hasWidgetAttr) return false;

      if (isWidget) {
        const clientKey = resolveKey(modelNode);
        const { contentDOM, portalEl } = extractWidgetContainers(domEl);
        collected.push({
          domEl,
          hole: {
            container: portalEl,
            contentDOM,
            key: clientKey,
            node: modelNode,
          },
        });
      }

      const modelElKids = modelNode.children.filter(isElementNode);
      if (modelElKids.length === 0) return true;
      const container = getContentContainer(domEl);
      const domElKids: EditorDomElement[] = [];
      for (const ch of container.children as unknown as Iterable<HTMLElement>) {
        if (ch.getAttribute('data-editor-node') === 'element') {
          domElKids.push(ch);
        }
      }
      if (domElKids.length !== modelElKids.length) return false;
      for (let i = 0; i < modelElKids.length; i += 1) {
        if (!visitPair(domElKids[i], modelElKids[i])) return false;
      }
      return true;
    };

    for (let i = 0; i < children.length; i += 1) {
      const domEl = domKids[i] as EditorDomElement | undefined;
      if (!domEl || !visitPair(domEl, children[i])) return null;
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
    prevChunks = chunks ?? null;
    prevChildren = prevChunks ? [] : children;
    mountedCount = children.length;

    editable.innerHTML = renderNodesBatchHtml(
      children,
      0,
      domSpec,
      hasActiveWidgets() ? widgetHooks : undefined,
      resolveKey,
      getSchema(),
      activeKit(),
      isReadOnly()
    );
    if (children.length <= 256) {
      const domKids = editable.children;
      for (let i = 0; i < children.length && i < domKids.length; i += 1) {
        hydrateNewBlockElement(
          domKids[i] as EditorDomElement,
          children[i],
          i,
          resolveKey
        );
      }
    }
    scanMountedWidgetHoles(children, resolveKey);
    emitHolesSynced(hadHoles || activeHoles.size > 0);
  };

  const adoptAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    const domKids = editable.children;
    if (domKids.length !== children.length) {
      mountAll(children, resolveKey, chunks);
      return;
    }
    const adoptedWidgets =
      hasActiveWidgets() && resolveKey
        ? collectAdoptedWidgetsByModelOrder(domKids, children, resolveKey)
        : null;
    if (hasActiveWidgets() && resolveKey && adoptedWidgets === null) {
      mountAll(children, resolveKey, chunks);
      return;
    }
    if (!hasActiveWidgets()) {
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        const domEl = domKids[i] as HTMLElement | undefined;
        if (
          !domEl ||
          (isElementNode(child) &&
            (domEl.getAttribute('data-editor-node') !== 'element' ||
              domEl.getAttribute('data-node-type') !== child.type))
        ) {
          mountAll(children, resolveKey, chunks);
          return;
        }
      }
    }
    const hadHoles = clearHoles();
    lastResolveKey = resolveKey;
    prevChunks = chunks ?? null;
    prevChildren = prevChunks ? [] : children;
    mountedCount = children.length;
    if (children.length <= 256) {
      for (let i = 0; i < children.length; i += 1) {
        hydrateNewBlockElement(
          domKids[i] as EditorDomElement,
          children[i],
          i,
          resolveKey
        );
      }
    }
    if (adoptedWidgets) {
      const ceVal = isReadOnly() ? 'false' : 'true';
      for (const { domEl, hole } of adoptedWidgets) {
        domEl.setAttribute('data-widget-key', String(hole.key));
        domEl.__edKey = hole.key;
        domEl.__edNode = hole.node;
        if (
          hole.contentDOM &&
          hole.contentDOM.getAttribute('contenteditable') !== ceVal
        ) {
          hole.contentDOM.setAttribute('contenteditable', ceVal);
        }
        activeHoles.set(hole.key, hole);
        widgetHooks?.onHoleAdded?.(hole);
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
    const getOld = (i: number): Descendant | undefined =>
      prevChunks ? chunkedGet(prevChunks, i) : prevChildren[i];
    const getNew = (i: number): Descendant | undefined =>
      nextChunks ? chunkedGet(nextChunks, i) : nextChildren?.[i];

    const domChildren = editable.children;
    reconcileKeyedChildren(
      editable,
      (i) => domChildren[i] as EditorDomElement | undefined,
      mountedCount,
      getOld,
      getNew,
      start,
      prevEnd,
      nextEnd,
      [],
      resolveKey,
      track,
      true
    );

    prevChunks = nextChunks;
    prevChildren = nextChunks ? [] : (nextChildren ?? []);
    mountedCount = nextChunks
      ? nextChunks.length
      : (nextChildren?.length ?? editable.children.length);
    if (
      prevEnd !== nextEnd &&
      Boolean(activeKit()?.injects.length) &&
      nextEnd < mountedCount
    ) {
      for (let i = nextEnd; i < mountedCount; i += 1) {
        const shiftedEl = domChildren[i] as EditorDomElement | undefined;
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

  const patchBlock = (
    index: number,
    node: Descendant,
    dirtyFlags = SLOT_DIRTY_ALL,
    resolveKey?: (n: Descendant) => NodeKey
  ) => {
    const el = editable.children[index] as EditorDomElement | undefined;
    if (!el) return;
    const rk = resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey);
    patchElementInPlace(
      el,
      el.__edNode ??
        (prevChunks ? chunkedGet(prevChunks, index) : prevChildren[index]),
      node,
      [index],
      rk,
      undefined,
      (dirtyFlags & SLOT_DIRTY_ALL) !== 0,
      true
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
    getActiveHoles: () => activeHoles,
    getBlockElement: (index) => {
      const el = (editable.children[index] as EditorDomElement) ?? null;
      if (el) {
        el.__edBlockIdx = index;
        if (el.__edNode === undefined) {
          const node = prevChunks
            ? chunkedGet(prevChunks, index)
            : prevChildren[index];
          if (node) {
            el.__edNode = node;
            if (lastResolveKey && el.__edKey === undefined) {
              el.__edKey = lastResolveKey(node);
            }
          }
        }
      }
      return el;
    },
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
    setPrevSnapshot: (children, chunks) => {
      prevChunks = chunks ?? null;
      prevChildren = prevChunks ? [] : (children ?? prevChildren);
      mountedCount = prevChunks
        ? prevChunks.length
        : (children?.length ?? mountedCount);
    },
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
  if (start === prevEnd && start === nextEnd) return null;
  return { nextEnd, prevEnd, start };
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
    const kids = nextChildren ?? editor.read.children(root);
    slotView.mountAll(kids, resolveKey, nextChunks);
    return true;
  }

  if (commit.kitChanged) {
    const { affectedNodeTypes, hasNewLeafSpecs } = commit.kitChanged;
    if (affectedNodeTypes.length === 0 && !hasNewLeafSpecs) {
      return false;
    }
    const typeSet = new Set(affectedNodeTypes);
    let patchedAny = false;
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = nextChunks
          ? chunkedGet(nextChunks, i)
          : nextChildren?.[i];
        if (!block) continue;
        if (hasNewLeafSpecs || subtreeContainsAnyType(block, typeSet)) {
          slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
          patchedAny = true;
        }
      }
      return patchedAny;
    }
    const total = nextChunks ? nextChunks.length : (nextChildren?.length ?? 0);
    for (let i = 0; i < total; i += 1) {
      const block = nextChunks ? chunkedGet(nextChunks, i) : nextChildren?.[i];
      if (!block) continue;
      if (hasNewLeafSpecs || subtreeContainsAnyType(block, typeSet)) {
        slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
        patchedAny = true;
      }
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

  if (
    diff.prevEnd - diff.start === 1 &&
    diff.nextEnd - diff.start === 1 &&
    slotView.isPinned?.(diff.start, 'composition')
  ) {
    slotView.setPrevSnapshot?.(nextChildren, nextChunks);
    deferComposingBlock?.(diff.start);
    return false;
  }

  if (slotView.reconcileRange) {
    return slotView.reconcileRange(
      diff.start,
      diff.prevEnd,
      diff.nextEnd,
      nextChildren,
      nextChunks,
      resolveKey,
      track
    );
  }

  // Virtualized slotView fallback
  const oldSpan = diff.prevEnd - diff.start;
  const newSpan = diff.nextEnd - diff.start;
  if (oldSpan === 1 && newSpan === 1) {
    const block = nextChunks
      ? chunkedGet(nextChunks, diff.start)
      : nextChildren?.[diff.start];
    if (block) {
      slotView.patchBlock(diff.start, block, 0, resolveKey);
      slotView.setPrevSnapshot?.(nextChildren, nextChunks);
      return true;
    }
  }
  const inserted: Descendant[] = [];
  for (let i = diff.start; i < diff.nextEnd; i += 1) {
    const b = nextChunks ? chunkedGet(nextChunks, i) : nextChildren?.[i];
    if (b) inserted.push(b);
  }
  slotView.spliceBlocks?.(diff.start, oldSpan, inserted, resolveKey);
  slotView.setPrevSnapshot?.(nextChildren, nextChunks);
  if (track) track.structural = true;
  return true;
}
