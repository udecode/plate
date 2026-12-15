import {
  type ChunkedList,
  chunkedGet,
  type Commit,
  type CompiledSchema,
  type Descendant,
  diffChunkedLists,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  renderLeafToHtml,
  type TextNode,
} from '../core';
import {
  createBlockElementFromHtml,
  defaultElementSpec,
  hydrateNewBlockElement,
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

function getContentContainer(el: HTMLElement): HTMLElement {
  let portalEl: HTMLElement | null = null;
  for (const child of el.children as unknown as Iterable<HTMLElement>) {
    if (child.getAttribute('data-widget-content') === 'true') {
      return child;
    }
    if (!portalEl && child.getAttribute('data-widget-portal') === 'true') {
      portalEl = child;
    }
  }
  if (portalEl) {
    const reparented = findReparentedContent(portalEl);
    if (reparented) return reparented;
  }
  if (el.tagName === 'TABLE') {
    for (const child of el.children as unknown as Iterable<HTMLElement>) {
      if (
        (child.tagName === 'TBODY' ||
          child.tagName === 'THEAD' ||
          child.tagName === 'TFOOT') &&
        !child.hasAttribute('data-editor-node')
      ) {
        return child;
      }
    }
  }
  return el;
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
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

function computeTextDiff(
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
  // Live-range-preserving prefix insert advances Blink caret in C++ without setBaseAndExtent()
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

function collectOwnLeafTextNodes(container: HTMLElement): globalThis.Text[] {
  const out: globalThis.Text[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      out.push(n as globalThis.Text);
      return;
    }
    if (n.nodeType === 1) {
      const el = n as HTMLElement;
      if (
        el.hasAttribute('data-widget-portal') ||
        el.hasAttribute('data-foreign-surface') ||
        el.getAttribute('data-editor-node') === 'element'
      ) {
        return;
      }
      for (const child of n.childNodes) walk(child);
    }
  };
  for (const child of container.childNodes) walk(child);
  return out;
}

/** Resolves a leaf DOM Text node structurally along leafPathInBlock. */
export function resolveLeafTextNode(
  blockEl: EditorDomElement,
  leafPathInBlock: Path,
  blockModel?: Descendant
): globalThis.Text | null {
  if (
    leafPathInBlock.length === 1 &&
    leafPathInBlock[0] === 0 &&
    blockEl.__edTextNode &&
    blockEl.__edTextNode.isConnected
  ) {
    return blockEl.__edTextNode;
  }

  let curDom: HTMLElement = blockEl;
  let curModel: Descendant | undefined = blockModel ?? blockEl.__edNode;

  for (let d = 0; d < leafPathInBlock.length - 1; d += 1) {
    const childIdx = leafPathInBlock[d];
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
    if (!nextDom) return null;
    curDom = nextDom;
  }

  const leafContainer = getContentContainer(curDom);
  const ownTextNodes = collectOwnLeafTextNodes(leafContainer);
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
  let curDom: HTMLElement = blockEl;
  let curModel: Descendant | undefined = blockModel;
  for (let depth = 0; depth < relPath.length - 1; depth += 1) {
    const childIdx = relPath[depth];
    const container = getContentContainer(curDom);
    let elementOrdinal = 0;
    if (curModel && isElementNode(curModel)) {
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) elementOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    } else {
      elementOrdinal = childIdx;
    }
    const nextDom = findDirectChildElementAtOrdinal(container, elementOrdinal);
    if (!nextDom) break;
    curDom = nextDom;
  }
  const finalContainer = getContentContainer(curDom);
  return [finalContainer, finalContainer.childNodes.length];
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

function findElementByKeyInTree(
  node: Descendant,
  targetKey: NodeKey,
  resolveKey: (n: Descendant) => NodeKey
): ElementNode | null {
  if (!isElementNode(node)) return null;
  if (resolveKey(node) === targetKey) return node;
  for (const child of node.children) {
    const found = findElementByKeyInTree(child, targetKey, resolveKey);
    if (found) return found;
  }
  return null;
}

function createLeafDomNode(
  doc: Document,
  leaf: TextNode,
  domSpec?: DOMSpec,
  emitEmptyBr = false,
  forceLeafSpan = false
): Node | null {
  if (
    leaf.text.length === 0 &&
    !emitEmptyBr &&
    isPlainTextLeaf(leaf) &&
    !domSpec?.leaf
  ) {
    return null;
  }
  if (isPlainTextLeaf(leaf) && !domSpec?.leaf && !forceLeafSpan) {
    if (leaf.text.length === 0) {
      const br = doc.createElement('br');
      br.setAttribute('data-editor-br', 'true');
      return br;
    }
    return doc.createTextNode(leaf.text);
  }
  const tpl = doc.createElement('span');
  tpl.innerHTML = renderLeafToHtml(leaf, [], {
    domSpec,
    emitEmptyBr,
    forceLeafSpan,
    includeEditorAttrs: true,
  });
  return tpl.firstChild;
}

function leafMatchesSimpleDom(
  domNode: Node,
  leaf: TextNode,
  domSpec?: DOMSpec
): boolean {
  if (domSpec?.leaf) return false;
  if (isPlainTextLeaf(leaf)) {
    return domNode.nodeType === 3 && leaf.text.length > 0;
  }
  // Single standard mark tag (bold/italic/underline/strikethrough/code/highlight)
  if (domNode.nodeType !== 1) return false;
  const el = domNode as HTMLElement;
  if (el.childNodes.length !== 1 || el.firstChild?.nodeType !== 3) return false;
  let markCount = 0;
  let expectedTag = '';
  for (const k in leaf) {
    if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
    const v = leaf[k];
    if (v === undefined || v === false) continue;
    markCount += 1;
    if (markCount > 1) return false;
    if (k === 'bold' && v === true) expectedTag = 'STRONG';
    else if (k === 'italic' && v === true) expectedTag = 'EM';
    else if (k === 'underline' && v === true) expectedTag = 'U';
    else if (k === 'strikethrough' && v === true) expectedTag = 'S';
    else if (k === 'code' && v === true) expectedTag = 'CODE';
    else if (k === 'highlight' && v === true) expectedTag = 'MARK';
    else return false;
  }
  return markCount === 1 && el.tagName === expectedTag;
}

function patchInlineLeavesInPlace(
  doc: Document,
  container: HTMLElement,
  leaves: readonly TextNode[],
  domSpec?: DOMSpec,
  track?: DOMSyncTrack
): void {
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
      !domSpec?.leaf
    ) {
      continue;
    }
    const prevEntry = emitted.at(-1);
    const prevWasPlainText =
      prevEntry !== undefined &&
      isPlainTextLeaf(prevEntry.leaf) &&
      !domSpec?.leaf;
    emitted.push({
      forceSpan: prevWasPlainText && isPlainTextLeaf(leaf),
      leaf,
    });
  }

  const domKids = Array.from(container.childNodes);
  let start = 0;
  let oldEnd = domKids.length;
  let newEnd = emitted.length;

  // Match reusable prefix DOM nodes (Reused.DOM)
  while (
    start < oldEnd &&
    start < newEnd &&
    !emitted[start].forceSpan &&
    leafMatchesSimpleDom(domKids[start], emitted[start].leaf, domSpec)
  ) {
    const domNode = domKids[start];
    const tn =
      domNode.nodeType === 3
        ? (domNode as globalThis.Text)
        : (domNode.firstChild as globalThis.Text);
    if (tn.data !== emitted[start].leaf.text) {
      const { insert, prefix, remLen } = computeTextDiff(
        tn.data,
        emitted[start].leaf.text
      );
      tn.replaceData(prefix, remLen, insert);
      if (track && track.node === tn) track.written = true;
    }
    start += 1;
  }

  // Match reusable suffix DOM nodes (Reused.DOM)
  while (
    oldEnd > start &&
    newEnd > start &&
    !emitted[newEnd - 1].forceSpan &&
    leafMatchesSimpleDom(domKids[oldEnd - 1], emitted[newEnd - 1].leaf, domSpec)
  ) {
    const domNode = domKids[oldEnd - 1];
    const tn =
      domNode.nodeType === 3
        ? (domNode as globalThis.Text)
        : (domNode.firstChild as globalThis.Text);
    if (tn.data !== emitted[newEnd - 1].leaf.text) {
      const { insert, prefix, remLen } = computeTextDiff(
        tn.data,
        emitted[newEnd - 1].leaf.text
      );
      tn.replaceData(prefix, remLen, insert);
      if (track && track.node === tn) track.written = true;
    }
    oldEnd -= 1;
    newEnd -= 1;
  }

  // Replace only the unmatched middle slice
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
      emitted[i].forceSpan
    );
    if (created) {
      if (refNode) refNode.before(created);
      else container.append(created);
      if (track) track.written = true;
    }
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

/**
 * Unified O(changed-path) NodeKey structural-sharing tree-diff reconciler.
 * Replaces the 7 fragile step-shape lanes with one deterministic tree diff,
 * in-place mark/text patching (Reused.DOM), contiguous insertAdjacentHTML batching,
 * incremental holeAdded/holeRemoved tracking, and zero O(N) block-index rewrites.
 */
export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  schema?: CompiledSchema | (() => CompiledSchema)
): MountedBlockSlotView {
  const getSchema = (): CompiledSchema | undefined =>
    typeof schema === 'function' ? schema() : schema;
  const doc = editable.ownerDocument;
  const activeHoles = new Map<NodeKey, WidgetHoleInfo>();
  const portalCache = new Map<NodeKey, HTMLElement>();
  const pinMasks = new Map<number, number>();
  let mountedCount = 0;
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;

  const hasActiveWidgets = (): boolean => {
    if (!widgetHooks) return false;
    if (widgetHooks.hasWidgets) return widgetHooks.hasWidgets();
    const wt = widgetHooks.widgetTypes?.();
    if (wt) return wt.size > 0;
    return Boolean(widgetHooks.isWidgetElement);
  };

  const getPrevBlock = (idx: number): Descendant | undefined =>
    prevChunks ? chunkedGet(prevChunks, idx) : prevChildren[idx];

  let holesDirtyInPass = false;

  const markHolesChanged = (changed: boolean): boolean => {
    if (changed) holesDirtyInPass = true;
    return changed;
  };

  const emitHolesSynced = () => {
    holesDirtyInPass = false;
    widgetHooks?.onSyncHoles?.(activeHoles);
  };

  const registerHolesInSubtree = (
    rootEl: HTMLElement,
    modelNode: Descendant,
    resolveKey?: (n: Descendant) => NodeKey
  ): boolean => {
    if (!hasActiveWidgets() || !resolveKey) return false;
    let changed = false;
    const visit = (el: HTMLElement) => {
      const rawKey = el.getAttribute('data-widget-key');
      if (rawKey) {
        const key = Number(rawKey) as NodeKey;
        const foundNode = findElementByKeyInTree(modelNode, key, resolveKey);
        if (foundNode) {
          const { contentDOM, portalEl } = extractWidgetContainers(el);
          // Reuse preserved portal container across patches/moves when available
          const cachedPortal = portalCache.get(key);
          let container = portalEl;
          if (cachedPortal && cachedPortal !== portalEl && portalEl !== el) {
            portalEl.replaceWith(cachedPortal);
            container = cachedPortal;
          } else {
            portalCache.set(key, container);
          }
          const prev = activeHoles.get(key);
          const hole: WidgetHoleInfo = {
            container,
            contentDOM,
            key,
            node: foundNode,
          };
          if (!prev) {
            activeHoles.set(key, hole);
            widgetHooks?.onHoleAdded?.(hole);
            changed = true;
          } else if (
            prev.container !== hole.container ||
            prev.contentDOM !== hole.contentDOM ||
            prev.node !== hole.node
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
    return markHolesChanged(changed);
  };

  const unregisterHolesInSubtree = (
    rootEl: HTMLElement,
    preservePortals = false
  ): boolean => {
    if (activeHoles.size === 0) return false;
    let changed = false;
    const visit = (el: HTMLElement) => {
      const rawKey = el.getAttribute('data-widget-key');
      if (rawKey) {
        const key = Number(rawKey) as NodeKey;
        const hole = activeHoles.get(key);
        if (hole) {
          if (preservePortals) {
            portalCache.set(key, hole.container);
          } else {
            activeHoles.delete(key);
            portalCache.delete(key);
            widgetHooks?.onHoleRemoved?.(key);
            changed = true;
          }
        }
        const contentDOM = hole?.contentDOM ?? null;
        if (contentDOM) {
          for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
            visit(ch);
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
    return markHolesChanged(changed);
  };

  const isWidgetElementNode = (el: ElementNode): boolean => {
    if (!hasActiveWidgets()) return false;
    const wt = widgetHooks?.widgetTypes?.();
    if (wt) return wt.has(el.type);
    return widgetHooks?.isWidgetElement?.(el, []) === true;
  };

  const patchElementInPlace = (
    domEl: EditorDomElement,
    oldNode: Descendant | undefined,
    newNode: Descendant,
    blockIndex: number,
    resolveKey: (n: Descendant) => NodeKey,
    track?: DOMSyncTrack
  ): EditorDomElement => {
    if (!isElementNode(newNode)) {
      const replacement = createBlockElementFromHtml(
        doc,
        newNode,
        blockIndex,
        domSpec,
        hasActiveWidgets() ? widgetHooks : undefined,
        resolveKey,
        getSchema()
      );
      domEl.replaceWith(replacement);
      if (track) track.written = true;
      return replacement;
    }

    const oldEl = oldNode && isElementNode(oldNode) ? oldNode : undefined;
    const activeSchema = getSchema();
    const isWidget = isWidgetElementNode(newNode);
    const wasWidget = domEl.hasAttribute('data-widget-key');
    const isVoid = activeSchema?.isVoid(newNode.type) === true;
    const wasVoid = domEl.hasAttribute('data-editor-void');

    // Fast path 1: single plain text leaf element with unchanged type/props -> surgical CharacterData patch
    if (
      !isWidget &&
      !wasWidget &&
      !isVoid &&
      !domSpec?.element &&
      !domSpec?.leaf &&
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
      domEl.__edBlockIdx = blockIndex;
      domEl.__edKey = resolveKey(newNode);
      domEl.__edTextNode = tn;
      return domEl;
    }

    // Check if element tag/kind is reusable (Reused.DOM)
    const nextTag = domSpec?.element
      ? domSpec.element(newNode, [blockIndex]).tag.toUpperCase()
      : defaultElementSpec(newNode, { schema: activeSchema }).tag.toUpperCase();

    if (
      domEl.tagName !== nextTag ||
      isWidget !== wasWidget ||
      isVoid !== wasVoid ||
      (domSpec?.element && (!oldEl || !sameBlockProps(oldEl, newNode))) ||
      isVoid
    ) {
      unregisterHolesInSubtree(domEl, true);
      const nextEl = createBlockElementFromHtml(
        doc,
        newNode,
        blockIndex,
        domSpec,
        hasActiveWidgets() ? widgetHooks : undefined,
        resolveKey,
        activeSchema
      );
      domEl.replaceWith(nextEl);
      if (hasActiveWidgets()) {
        registerHolesInSubtree(nextEl, newNode, resolveKey);
      }
      if (track) track.written = true;
      return nextEl;
    }

    // Reuse DOM element in-place: update standard attrs (data-node-type, data-align, etc.)
    if (domEl.getAttribute('data-node-type') !== newNode.type) {
      domEl.setAttribute('data-node-type', newNode.type);
    }
    const nextAlign = typeof newNode.align === 'string' ? newNode.align : null;
    if (nextAlign) {
      if (domEl.getAttribute('data-align') !== nextAlign) {
        domEl.setAttribute('data-align', nextAlign);
      }
    } else if (domEl.hasAttribute('data-align')) {
      domEl.removeAttribute('data-align');
    }

    const container = getContentContainer(domEl);
    const allNewLeaves = newNode.children.every(isTextNode);
    const allOldLeaves = !oldEl || oldEl.children.every(isTextNode);

    if (allNewLeaves && allOldLeaves) {
      // In-place mark & text leaf patching (zero tpl.innerHTML teardown on format-bold / P0-7!)
      patchInlineLeavesInPlace(
        doc,
        container,
        newNode.children,
        domSpec,
        track
      );
      domEl.__edNode = newNode;
      domEl.__edBlockIdx = blockIndex;
      domEl.__edKey = resolveKey(newNode);
      domEl.__edTextNode =
        newNode.children.length === 1 &&
        isTextNode(newNode.children[0]) &&
        domEl.childNodes.length === 1 &&
        domEl.firstChild?.nodeType === 3
          ? (domEl.firstChild as globalThis.Text)
          : undefined;
      if (isWidget && (!oldEl || !sameBlockProps(oldEl, newNode))) {
        registerHolesInSubtree(domEl, newNode, resolveKey);
      }
      return domEl;
    }

    // Nested element children (tables, blockquotes, lists, containers): O(changed-child) recursion!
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
        let cStart = 0;
        let cOldEnd = oldKids.length;
        let cNewEnd = newKids.length;
        while (
          cStart < cOldEnd &&
          cStart < cNewEnd &&
          oldKids[cStart] === newKids[cStart]
        ) {
          cStart += 1;
        }
        while (
          cOldEnd > cStart &&
          cNewEnd > cStart &&
          oldKids[cOldEnd - 1] === newKids[cNewEnd - 1]
        ) {
          cOldEnd -= 1;
          cNewEnd -= 1;
        }
        if (cOldEnd - cStart === 1 && cNewEnd - cStart === 1) {
          patchElementInPlace(
            domKids[cStart],
            oldKids[cStart],
            newKids[cStart],
            cStart,
            resolveKey,
            track
          );
          domEl.__edNode = newNode;
          domEl.__edKey = resolveKey(newNode);
          if (isWidget && !sameBlockProps(oldEl, newNode)) {
            registerHolesInSubtree(domEl, newNode, resolveKey);
          }
          return domEl;
        }
        // Keyed child splice inside container
        const refDom = cOldEnd < domKids.length ? domKids[cOldEnd] : null;
        const oldByKey = new Map<
          NodeKey,
          { dom: EditorDomElement; node: Descendant }
        >();
        for (let i = cStart; i < cOldEnd; i += 1) {
          oldByKey.set(resolveKey(oldKids[i]), {
            dom: domKids[i],
            node: oldKids[i],
          });
        }
        const nextKeys = new Set<NodeKey>();
        for (let i = cStart; i < cNewEnd; i += 1) {
          nextKeys.add(resolveKey(newKids[i]));
        }
        for (const [k, entry] of oldByKey) {
          if (!nextKeys.has(k)) {
            unregisterHolesInSubtree(entry.dom, false);
            entry.dom.remove();
            if (track) track.written = true;
          }
        }
        for (let i = cStart; i < cNewEnd; i += 1) {
          const nk = resolveKey(newKids[i]);
          const reused = oldByKey.get(nk);
          if (reused) {
            if (reused.dom.nextSibling !== refDom) {
              if (refDom) refDom.before(reused.dom);
              else container.append(reused.dom);
            }
            if (reused.node !== newKids[i]) {
              patchElementInPlace(
                reused.dom,
                reused.node,
                newKids[i],
                i,
                resolveKey,
                track
              );
            }
          } else {
            const created = createBlockElementFromHtml(
              doc,
              newKids[i],
              i,
              domSpec,
              hasActiveWidgets() ? widgetHooks : undefined,
              resolveKey,
              activeSchema
            );
            if (refDom) refDom.before(created);
            else container.append(created);
            if (hasActiveWidgets()) {
              registerHolesInSubtree(created, newKids[i], resolveKey);
            }
            if (track) track.written = true;
          }
        }
        domEl.__edNode = newNode;
        domEl.__edKey = resolveKey(newNode);
        if (isWidget) registerHolesInSubtree(domEl, newNode, resolveKey);
        return domEl;
      }
    }

    // Mixed inline element fallback (e.g. paragraph containing inline links/mentions):
    // rebuild only this element's inner children while preserving widget portals & outer DOM element!
    unregisterHolesInSubtree(domEl, true);
    const nextEl = createBlockElementFromHtml(
      doc,
      newNode,
      blockIndex,
      domSpec,
      hasActiveWidgets() ? widgetHooks : undefined,
      resolveKey,
      activeSchema
    );
    domEl.replaceWith(nextEl);
    if (hasActiveWidgets()) registerHolesInSubtree(nextEl, newNode, resolveKey);
    if (track) track.written = true;
    return nextEl;
  };

  const buildBatchHtml = (
    nodes: readonly Descendant[],
    startIdx: number,
    resolveKey?: (n: Descendant) => NodeKey
  ): string =>
    renderNodesBatchHtml(
      nodes,
      startIdx,
      domSpec,
      hasActiveWidgets() ? widgetHooks : undefined,
      resolveKey,
      getSchema()
    );

  const scanMountedWidgetHoles = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    if (!hasActiveWidgets() || !resolveKey) return;
    // Fast C++ querySelectorAll('[data-widget-key]') avoids walking 10k non-widget blocks in JS!
    const widgetEls = editable.querySelectorAll('[data-widget-key]');
    if (widgetEls.length === 0) return;
    const touchedRoots = new Set<HTMLElement>();
    for (const widgetEl of widgetEls) {
      let cur: HTMLElement | null = widgetEl as HTMLElement;
      while (cur && cur.parentElement !== editable) {
        cur = cur.parentElement;
      }
      if (cur && !touchedRoots.has(cur)) {
        touchedRoots.add(cur);
      }
    }
    const domKids = editable.children;
    for (let i = 0; i < domKids.length && i < children.length; i += 1) {
      const el = domKids[i] as HTMLElement;
      if (touchedRoots.has(el)) {
        registerHolesInSubtree(el, children[i], resolveKey);
      }
    }
    emitHolesSynced();
  };

  const mountAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    // Clear existing holes
    if (activeHoles.size > 0) {
      for (const k of activeHoles.keys()) {
        widgetHooks?.onHoleRemoved?.(k);
      }
      activeHoles.clear();
      portalCache.clear();
    }
    editable.innerHTML = buildBatchHtml(children, 0, resolveKey);
    prevChildren = children;
    prevChunks = chunks ?? null;
    lastResolveKey = resolveKey;
    mountedCount = children.length;
    scanMountedWidgetHoles(children, resolveKey);
  };

  const adoptAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey,
    chunks?: ChunkedList<Descendant> | null
  ) => {
    if (editable.childElementCount === children.length && children.length > 0) {
      prevChildren = children;
      prevChunks = chunks ?? null;
      lastResolveKey = resolveKey;
      mountedCount = children.length;
      scanMountedWidgetHoles(children, resolveKey);
      return;
    }
    mountAll(children, resolveKey, chunks);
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
    const getNextBlock = (idx: number): Descendant | undefined =>
      nextChunks ? chunkedGet(nextChunks, idx) : nextChildren?.[idx];
    const nextTotal = nextChunks
      ? nextChunks.length
      : (nextChildren?.length ?? 0);
    const oldSpan = prevEnd - start;
    const newSpan = nextEnd - start;

    // Fast path: 1-to-1 single block edit (typing, bold, marks, props, nested table edit, P0-7)
    if (oldSpan === 1 && newSpan === 1) {
      const existing = editable.children[start] as EditorDomElement | undefined;
      const oldNode = getPrevBlock(start);
      const newNode = getNextBlock(start);
      if (existing && newNode) {
        holesDirtyInPass = false;
        const oldKey = oldNode ? resolveKey(oldNode) : existing.__edKey;
        const newKey = resolveKey(newNode);
        if (oldKey === newKey) {
          patchElementInPlace(
            existing,
            oldNode,
            newNode,
            start,
            resolveKey,
            track
          );
        } else {
          unregisterHolesInSubtree(existing, false);
          const created = createBlockElementFromHtml(
            doc,
            newNode,
            start,
            domSpec,
            hasActiveWidgets() ? widgetHooks : undefined,
            resolveKey,
            getSchema()
          );
          existing.replaceWith(created);
          if (hasActiveWidgets()) {
            registerHolesInSubtree(created, newNode, resolveKey);
          }
          if (track) track.written = true;
        }
        if (nextChildren) prevChildren = nextChildren;
        prevChunks = nextChunks;
        mountedCount = nextTotal;
        if (holesDirtyInPass) {
          emitHolesSynced();
        }
        return true;
      }
    }

    // Fast path: Live-range-preserving Enter split (1 block -> 2 blocks)
    if (oldSpan === 1 && newSpan === 2) {
      const existing = editable.children[start] as EditorDomElement | undefined;
      const oldNode = getPrevBlock(start);
      const leftNode = getNextBlock(start);
      const rightNode = getNextBlock(start + 1);
      if (
        existing &&
        oldNode &&
        leftNode &&
        rightNode &&
        !existing.hasAttribute('data-widget-key') &&
        existing.firstChild?.nodeType === 3 &&
        existing.firstChild.nextSibling?.nodeType !== 3 &&
        isElementNode(oldNode) &&
        isElementNode(rightNode) &&
        sameBlockProps(oldNode, rightNode) &&
        rightNode.children.length === 1 &&
        isTextNode(rightNode.children[0]) &&
        rightNode.children[0].text.length > 0 &&
        isPlainTextLeaf(rightNode.children[0]) &&
        existing.childNodes.length === 1
      ) {
        const tn = existing.firstChild as globalThis.Text;
        const cur = tn.data;
        const rightText = rightNode.children[0].text;
        const splitOff = cur.length - rightText.length;
        if (splitOff > 0 && cur.endsWith(rightText)) {
          const domSel = getSelectionForEditable(existing);
          if (
            domSel &&
            domSel.isCollapsed &&
            domSel.anchorNode === tn &&
            domSel.anchorOffset === splitOff
          ) {
            const leftEl = createBlockElementFromHtml(
              doc,
              leftNode,
              start,
              domSpec,
              hasActiveWidgets() ? widgetHooks : undefined,
              resolveKey,
              getSchema()
            );
            existing.before(leftEl);
            tn.replaceData(0, splitOff, '');
            existing.__edNode = rightNode;
            existing.__edBlockIdx = start + 1;
            existing.__edKey = resolveKey(rightNode);
            existing.__edTextNode = tn;
            if (nextChildren) prevChildren = nextChildren;
            prevChunks = nextChunks;
            mountedCount = nextTotal;
            return true;
          }
        }
      }
    }

    // Fast path: Live-range-preserving Backspace join (2 blocks -> 1 block)
    if (oldSpan === 2 && newSpan === 1) {
      const leftEl = editable.children[start] as EditorDomElement | undefined;
      const rightEl = editable.children[start + 1] as
        | EditorDomElement
        | undefined;
      const oldRight = getPrevBlock(start + 1);
      const mergedNode = getNextBlock(start);
      if (
        leftEl &&
        rightEl &&
        oldRight &&
        mergedNode &&
        !rightEl.hasAttribute('data-widget-key') &&
        rightEl.firstChild?.nodeType === 3 &&
        rightEl.firstChild.nextSibling?.nodeType !== 3 &&
        isElementNode(oldRight) &&
        isElementNode(mergedNode) &&
        sameBlockProps(oldRight, mergedNode) &&
        mergedNode.children.length === 1 &&
        isTextNode(mergedNode.children[0]) &&
        isPlainTextLeaf(mergedNode.children[0]) &&
        rightEl.childNodes.length === 1
      ) {
        const rightTn = rightEl.firstChild as globalThis.Text;
        const rightText = rightTn.data;
        const mergedText = mergedNode.children[0].text;
        const prefixLen = mergedText.length - rightText.length;
        if (prefixLen > 0 && mergedText.endsWith(rightText)) {
          const domSel = getSelectionForEditable(rightEl);
          if (
            domSel &&
            domSel.isCollapsed &&
            domSel.anchorNode === rightTn &&
            domSel.anchorOffset === 0
          ) {
            unregisterHolesInSubtree(leftEl, false);
            leftEl.remove();
            const prefix = doc.createTextNode(mergedText.slice(0, prefixLen));
            rightTn.before(prefix);
            rightEl.normalize();
            if (prefix.isConnected && prefix.data === mergedText) {
              rightEl.__edTextNode = prefix;
              rightEl.__edNode = mergedNode;
              rightEl.__edBlockIdx = start;
              rightEl.__edKey = resolveKey(mergedNode);
              if (nextChildren) prevChildren = nextChildren;
              prevChunks = nextChunks;
              mountedCount = nextTotal;
              return true;
            }
          }
        }
      }
    }

    // General keyed range diff with contiguous insertAdjacentHTML batching (ZERO O(N) tail loop!)
    const refAfter =
      (editable.children[prevEnd] as EditorDomElement | undefined) ?? null;
    const oldEntries = new Map<
      NodeKey,
      { dom: EditorDomElement; node: Descendant }
    >();
    for (let i = start; i < prevEnd; i += 1) {
      const domEl = editable.children[i] as EditorDomElement | undefined;
      const oldNode = getPrevBlock(i);
      if (domEl && oldNode) {
        oldEntries.set(resolveKey(oldNode), { dom: domEl, node: oldNode });
      }
    }

    const nextKeys = new Set<NodeKey>();
    for (let i = start; i < nextEnd; i += 1) {
      const n = getNextBlock(i);
      if (n) nextKeys.add(resolveKey(n));
    }

    let holesChanged = false;
    for (const [k, entry] of oldEntries) {
      if (!nextKeys.has(k)) {
        if (unregisterHolesInSubtree(entry.dom, false)) holesChanged = true;
        entry.dom.remove();
        if (track) track.written = true;
      }
    }

    let i = start;
    while (i < nextEnd) {
      const newNode = getNextBlock(i);
      if (!newNode) {
        i += 1;
        continue;
      }
      const key = resolveKey(newNode);
      const reused = oldEntries.get(key);
      if (reused) {
        let liveEl = reused.dom;
        if (liveEl.nextSibling !== refAfter) {
          if (refAfter) refAfter.before(liveEl);
          else editable.append(liveEl);
          if (track) track.written = true;
        }
        if (reused.node !== newNode) {
          liveEl = patchElementInPlace(
            liveEl,
            reused.node,
            newNode,
            i,
            resolveKey,
            track
          );
        } else {
          liveEl.__edBlockIdx = i;
        }
        i += 1;
        continue;
      }

      // Collect contiguous run of brand-new blocks for Pierre insertAdjacentHTML batching
      const runStart = i;
      const runNodes: Descendant[] = [];
      while (i < nextEnd) {
        const cand = getNextBlock(i);
        if (!cand || oldEntries.has(resolveKey(cand))) break;
        runNodes.push(cand);
        i += 1;
      }

      if (runNodes.length >= 2) {
        const batchHtml = buildBatchHtml(runNodes, runStart, resolveKey);
        if (refAfter) {
          refAfter.insertAdjacentHTML('beforebegin', batchHtml);
        } else {
          editable.insertAdjacentHTML('beforeend', batchHtml);
        }
        const checkWidgets = hasActiveWidgets();
        for (let j = 0; j < runNodes.length; j += 1) {
          const domIdx = runStart + j;
          const el = editable.children[domIdx] as EditorDomElement | undefined;
          if (el) {
            hydrateNewBlockElement(el, runNodes[j], domIdx, resolveKey);
            if (
              checkWidgets &&
              registerHolesInSubtree(el, runNodes[j], resolveKey)
            ) {
              holesChanged = true;
            }
          }
        }
        if (track) track.written = true;
      } else if (runNodes.length === 1) {
        const el = createBlockElementFromHtml(
          doc,
          runNodes[0],
          runStart,
          domSpec,
          hasActiveWidgets() ? widgetHooks : undefined,
          resolveKey,
          getSchema()
        );
        if (refAfter) refAfter.before(el);
        else editable.append(el);
        if (
          hasActiveWidgets() &&
          registerHolesInSubtree(el, runNodes[0], resolveKey)
        ) {
          holesChanged = true;
        }
        if (track) track.written = true;
      }
    }

    if (nextChildren) prevChildren = nextChildren;
    prevChunks = nextChunks;
    mountedCount = nextTotal;
    if (holesChanged || holesDirtyInPass) {
      emitHolesSynced();
    }
    return true;
  };

  const patchBlock = (
    index: number,
    node: Descendant,
    _dirtyFlags = SLOT_DIRTY_ALL,
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    const rk = resolveKey ?? lastResolveKey ?? (() => 0 as NodeKey);
    const existing = editable.children[index] as EditorDomElement | undefined;
    if (existing) {
      patchElementInPlace(existing, getPrevBlock(index), node, index, rk);
      if (hasActiveWidgets()) emitHolesSynced();
      return;
    }
    const created = createBlockElementFromHtml(
      doc,
      node,
      index,
      domSpec,
      hasActiveWidgets() ? widgetHooks : undefined,
      rk,
      getSchema()
    );
    editable.appendChild(created);
    mountedCount = editable.children.length;
    if (hasActiveWidgets()) {
      registerHolesInSubtree(created, node, rk);
      emitHolesSynced();
    }
  };

  const spliceBlocks = (
    index: number,
    deleteCount: number,
    inserted: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    const rk = resolveKey ?? lastResolveKey ?? (() => 0 as NodeKey);
    for (let i = 0; i < deleteCount; i += 1) {
      const el = editable.children[index] as EditorDomElement | undefined;
      if (el) {
        unregisterHolesInSubtree(el, false);
        el.remove();
      }
    }
    const refNode =
      (editable.children[index] as EditorDomElement | undefined) ?? null;
    if (inserted.length >= 2) {
      const batchHtml = buildBatchHtml(inserted, index, rk);
      if (refNode) refNode.insertAdjacentHTML('beforebegin', batchHtml);
      else editable.insertAdjacentHTML('beforeend', batchHtml);
      for (let i = 0; i < inserted.length; i += 1) {
        const el = editable.children[index + i] as EditorDomElement | undefined;
        if (el) {
          hydrateNewBlockElement(el, inserted[i], index + i, rk);
          if (hasActiveWidgets()) registerHolesInSubtree(el, inserted[i], rk);
        }
      }
    } else if (inserted.length === 1) {
      const el = createBlockElementFromHtml(
        doc,
        inserted[0],
        index,
        domSpec,
        hasActiveWidgets() ? widgetHooks : undefined,
        rk,
        getSchema()
      );
      if (refNode) refNode.before(el);
      else editable.append(el);
      if (hasActiveWidgets()) registerHolesInSubtree(el, inserted[0], rk);
    }
    mountedCount = editable.children.length;
    if (hasActiveWidgets()) emitHolesSynced();
  };

  const pinBit = (reason: SlotPinReason): number =>
    reason === 'selection' ? 1 : reason === 'composition' ? 2 : 4;

  return {
    adoptAll,
    clearPins: (reason) => {
      const bit = pinBit(reason);
      for (const [idx, mask] of pinMasks) {
        const next = mask & ~bit;
        if (next === 0) pinMasks.delete(idx);
        else pinMasks.set(idx, next);
      }
    },
    destroy: () => {
      for (const k of activeHoles.keys()) {
        widgetHooks?.onHoleRemoved?.(k);
      }
      activeHoles.clear();
      portalCache.clear();
      pinMasks.clear();
      prevChildren = [];
      prevChunks = null;
      mountedCount = 0;
    },
    getActiveHoles: () => activeHoles,
    getBlockElement: (index) => {
      const el = editable.children[index] as EditorDomElement | undefined;
      if (!el) return null;
      if (el.__edBlockIdx !== index) {
        el.__edBlockIdx = index;
        const node = el.__edNode ?? getPrevBlock(index);
        if (node) {
          el.__edNode = node;
          if (lastResolveKey && el.__edKey === undefined) {
            el.__edKey = lastResolveKey(node);
          }
        }
      }
      return el;
    },
    getMountedCount: () => mountedCount,
    getPrevChildren: () => prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount: () => mountedCount,
    isPinned: (index, reason) =>
      ((pinMasks.get(index) ?? 0) & pinBit(reason)) !== 0,
    isVirtualized: false,
    mountAll,
    patchBlock,
    pinBlock: (index, reason) => {
      pinMasks.set(index, (pinMasks.get(index) ?? 0) | pinBit(reason));
    },
    reconcileRange,
    setPrevSnapshot: (children, chunks) => {
      if (children) prevChildren = children;
      prevChunks = chunks;
      mountedCount = chunks
        ? chunks.length
        : (children?.length ?? mountedCount);
    },
    spliceBlocks,
    unpinBlock: (index, reason) => {
      const next = (pinMasks.get(index) ?? 0) & ~pinBit(reason);
      if (next === 0) pinMasks.delete(index);
      else pinMasks.set(index, next);
    },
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

  // 1. Session swap -> full mount
  if (commit.sessionSwapped) {
    const kids = nextChildren ?? editor.read.children(root);
    slotView.mountAll(kids, resolveKey, nextChunks);
    return true;
  }

  // 2. Targeted kitChanged (editor.attach) -> touch ONLY affected node types, never mountAll()!
  if (commit.kitChanged) {
    const { affectedNodeTypes, hasNewLeafSpecs } = commit.kitChanged;
    if (affectedNodeTypes.length === 0 && !hasNewLeafSpecs) {
      return false;
    }
    const typeSet = new Set(affectedNodeTypes);
    const total = nextChunks ? nextChunks.length : (nextChildren?.length ?? 0);
    let patchedAny = false;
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

  // 3. Structural-sharing ChunkedList / array diff
  const prevChunks = slotView.getPrevChunks?.() ?? null;
  const diff =
    prevChunks && nextChunks
      ? diffChunkedLists(prevChunks, nextChunks)
      : diffArraysRange(
          slotView.getPrevChildren?.() ?? [],
          nextChildren ?? editor.read.children(root)
        );

  if (!diff) return false;

  // Defer DOM patching on pinned composing block until compositionend
  if (
    diff.prevEnd - diff.start === 1 &&
    diff.nextEnd - diff.start === 1 &&
    slotView.isPinned?.(diff.start, 'composition')
  ) {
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

  // Fallback for custom MountedBlockSlotView implementations (e.g. toroidal)
  const oldSpan = diff.prevEnd - diff.start;
  const newSpan = diff.nextEnd - diff.start;
  if (oldSpan === 1 && newSpan === 1) {
    const block = nextChunks
      ? chunkedGet(nextChunks, diff.start)
      : nextChildren?.[diff.start];
    if (block) {
      slotView.patchBlock(diff.start, block, SLOT_DIRTY_ALL, resolveKey);
      slotView.setPrevSnapshot?.(nextChildren, nextChunks);
      return true;
    }
  }
  const inserted: Descendant[] = [];
  for (let i = diff.start; i < diff.nextEnd; i += 1) {
    const b = nextChunks ? chunkedGet(nextChunks, i) : nextChildren?.[i];
    if (b) inserted.push(b);
  }
  slotView.spliceBlocks(diff.start, oldSpan, inserted, resolveKey);
  slotView.setPrevSnapshot?.(nextChildren, nextChunks);
  return true;
}
