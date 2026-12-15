import {
  type Commit,
  type CompiledSchema,
  type Descendant,
  type Editor,
  getNodeAt,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Step,
} from '../core';
import { createBlockElementFromHtml, renderNodeHtml } from './html-render';
import {
  type DOMSpec,
  type EditorDomElement,
  type MountedBlockSlotView,
  SLOT_DIRTY_ALL,
  SLOT_DIRTY_TEXT,
  type WidgetHoleHooks,
  type WidgetHoleInfo,
} from './types';

function rewriteBlockIndexInWidgetPaths(
  blockEl: HTMLElement,
  nextBlockIdx: number
): void {
  const rewrite = (el: HTMLElement) => {
    const raw = el.getAttribute('data-widget-path');
    if (raw) {
      const parts = raw.split(',');
      if (parts.length > 0) {
        parts[0] = String(nextBlockIdx);
        el.setAttribute('data-widget-path', parts.join(','));
      }
    }
  };
  rewrite(blockEl);
  const walk = (el: HTMLElement) => {
    for (const child of el.children as unknown as Iterable<HTMLElement>) {
      if (child.hasAttribute('data-widget-portal')) {
        continue;
      }
      rewrite(child);
      if (child.hasAttribute('data-foreign-surface')) {
        continue;
      }
      walk(child);
    }
  };
  walk(blockEl);
}

function preserveWidgetPortals(
  existing: HTMLElement,
  nextEl: HTMLElement
): void {
  const existingPortals = new Map<string, HTMLElement>();
  const collect = (root: HTMLElement) => {
    const key = root.getAttribute('data-widget-key');
    if (key) {
      for (const sub of root.children as unknown as Iterable<HTMLElement>) {
        if (sub.getAttribute('data-widget-portal') === 'true') {
          existingPortals.set(key, sub);
          break;
        }
      }
    }
    for (const child of root.children as unknown as Iterable<HTMLElement>) {
      if (child.getAttribute('data-widget-portal') === 'true') continue;
      collect(child);
    }
  };
  collect(existing);
  if (existingPortals.size === 0) return;
  const restore = (root: HTMLElement) => {
    const key = root.getAttribute('data-widget-key');
    if (key) {
      const saved = existingPortals.get(key);
      if (saved) {
        for (const sub of root.children as unknown as Iterable<HTMLElement>) {
          if (sub.getAttribute('data-widget-portal') === 'true') {
            sub.replaceWith(saved);
            break;
          }
        }
      }
    }
    for (const child of root.children as unknown as Iterable<HTMLElement>) {
      if (child.getAttribute('data-widget-portal') === 'true') continue;
      restore(child);
    }
  };
  restore(nextEl);
}

export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  schema?: CompiledSchema | (() => CompiledSchema)
): MountedBlockSlotView {
  const getSchema = (): CompiledSchema | undefined =>
    typeof schema === 'function' ? schema() : schema;
  const doc = editable.ownerDocument;
  let blockEls: EditorDomElement[] | null = null;
  let mountedCount = 0;
  let mountedChildren: readonly Descendant[] = [];
  let mountedResolveKey: ((node: Descendant) => NodeKey) | undefined;

  const hydrateBlockEl = (
    el: EditorDomElement,
    index: number
  ): EditorDomElement => {
    if (el.__edBlockIdx !== index) {
      el.__edBlockIdx = index;
      const node = mountedChildren[index];
      if (node) {
        el.__edNode = node;
        if (mountedResolveKey && el.__edKey === undefined) {
          el.__edKey = mountedResolveKey(node);
        }
        if (
          el.__edTextNode === undefined &&
          isElementNode(node) &&
          node.children.length === 1 &&
          isTextNode(node.children[0]) &&
          el.childNodes.length === 1 &&
          el.firstChild?.nodeType === 3
        ) {
          el.__edTextNode = el.firstChild as globalThis.Text;
        }
      }
    }
    return el;
  };

  const ensureBlockEls = (): EditorDomElement[] => {
    if (blockEls !== null) return blockEls;
    const domKids = editable.children;
    const next: EditorDomElement[] = new Array(domKids.length);
    for (let i = 0; i < domKids.length; i += 1) {
      next[i] = hydrateBlockEl(domKids[i] as EditorDomElement, i);
    }
    blockEls = next;
    return next;
  };

  const mountAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    const parts: string[] = new Array(children.length);
    const sharedPath: number[] = [0];
    const activeWidgetHooks =
      widgetHooks && (!widgetHooks.hasWidgets || widgetHooks.hasWidgets())
        ? widgetHooks
        : undefined;
    const hasCustom = Boolean(
      domSpec?.element || domSpec?.leaf || activeWidgetHooks?.isWidgetElement
    );
    for (let i = 0; i < children.length; i += 1) {
      sharedPath[0] = i;
      parts[i] = renderNodeHtml(
        children[i],
        hasCustom ? [i] : sharedPath,
        domSpec,
        activeWidgetHooks,
        resolveKey,
        getSchema()
      );
    }
    editable.innerHTML = parts.join('');
    mountedChildren = children;
    mountedResolveKey = resolveKey;
    mountedCount = children.length;
    blockEls = null;
  };

  const patchBlock = (
    index: number,
    node: Descendant,
    _dirtyFlags = SLOT_DIRTY_ALL,
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    const existing = blockEls
      ? blockEls[index]
      : (editable.children[index] as EditorDomElement | undefined);
    const nextEl = createBlockElementFromHtml(
      doc,
      node,
      index,
      domSpec,
      widgetHooks,
      resolveKey,
      getSchema()
    );
    if (existing && existing.parentNode === editable) {
      preserveWidgetPortals(existing, nextEl);
      existing.replaceWith(nextEl);
    } else {
      editable.appendChild(nextEl);
      mountedCount = editable.children.length;
    }
    if (blockEls) {
      blockEls[index] = nextEl;
    }
  };

  const hasActiveWidgets = (): boolean =>
    Boolean(
      widgetHooks && (!widgetHooks.hasWidgets || widgetHooks.hasWidgets())
    );

  const spliceBlocks = (
    index: number,
    deleteCount: number,
    inserted: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    const needWidgetRewrite = hasActiveWidgets();
    if (blockEls === null && !needWidgetRewrite) {
      for (let i = 0; i < deleteCount; i += 1) {
        const el = editable.children[index];
        if (el) el.remove();
      }
      const refNode = editable.children[index] ?? null;
      for (let i = 0; i < inserted.length; i += 1) {
        const el = createBlockElementFromHtml(
          doc,
          inserted[i],
          index + i,
          domSpec,
          undefined,
          resolveKey,
          getSchema()
        );
        if (refNode) {
          refNode.before(el);
        } else {
          editable.appendChild(el);
        }
      }
      mountedCount = editable.children.length;
      return;
    }
    const list = ensureBlockEls();
    for (let i = 0; i < deleteCount; i += 1) {
      const el = list[index + i];
      if (el && el.parentNode === editable) {
        el.remove();
      }
    }
    const refNode = list[index + deleteCount] ?? null;
    const insertedEls: EditorDomElement[] = [];
    for (let i = 0; i < inserted.length; i += 1) {
      const el = createBlockElementFromHtml(
        doc,
        inserted[i],
        index + i,
        domSpec,
        needWidgetRewrite ? widgetHooks : undefined,
        resolveKey,
        getSchema()
      );
      if (refNode) {
        refNode.before(el);
      } else {
        editable.appendChild(el);
      }
      insertedEls.push(el);
    }
    list.splice(index, deleteCount, ...insertedEls);
    mountedCount = list.length;
    if (needWidgetRewrite) {
      for (let i = index + insertedEls.length; i < list.length; i += 1) {
        list[i].__edBlockIdx = i;
        rewriteBlockIndexInWidgetPaths(list[i], i);
      }
    } else {
      for (let i = index + insertedEls.length; i < list.length; i += 1) {
        list[i].__edBlockIdx = i;
      }
    }
  };

  return {
    destroy: () => {
      blockEls = [];
      mountedChildren = [];
      mountedCount = 0;
    },
    getBlockElement: (index) => {
      if (blockEls !== null) return blockEls[index] ?? null;
      const el = editable.children[index] as EditorDomElement | undefined;
      return el ? hydrateBlockEl(el, index) : null;
    },
    getMountedCount: () => (blockEls !== null ? blockEls.length : mountedCount),
    getTotalCount: () => (blockEls !== null ? blockEls.length : mountedCount),
    isVirtualized: false,
    mountAll,
    patchBlock,
    spliceBlocks,
  };
}

function getContentContainer(el: HTMLElement): HTMLElement {
  for (const child of el.children as unknown as Iterable<HTMLElement>) {
    if (child.getAttribute('data-widget-content') === 'true') {
      return child;
    }
  }
  return el;
}

function findDirectChildElementAtOrdinal(
  container: HTMLElement,
  ordinal: number
): HTMLElement | null {
  let seen = 0;
  const scan = (parent: HTMLElement): HTMLElement | null => {
    for (const child of parent.children as unknown as Iterable<HTMLElement>) {
      if (child.hasAttribute('data-widget-portal')) {
        continue;
      }
      // HTML5 auto-wraps <tr> inside implicit <tbody>/<thead>/<tfoot> under <table>
      if (
        parent.tagName === 'TABLE' &&
        (child.tagName === 'TBODY' ||
          child.tagName === 'THEAD' ||
          child.tagName === 'TFOOT') &&
        !child.hasAttribute('data-editor-node')
      ) {
        const hit = scan(child);
        if (hit) return hit;
        continue;
      }
      if (child.getAttribute('data-editor-node') === 'element') {
        if (seen === ordinal) return child;
        seen += 1;
      }
    }
    return null;
  };
  return scan(container);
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
      for (const child of n.childNodes) {
        walk(child);
      }
    }
  };
  for (const child of container.childNodes) {
    walk(child);
  }
  return out;
}

// Resolves a leaf DOM Text node structurally along leafPathInBlock (never flat-indexing across nested blocks).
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

  // Descend through nested ElementNode ancestors along leafPathInBlock[0 .. len-2].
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
      if (isTextNode(sibling) && sibling.text.length > 0) {
        textOrdinal += 1;
      }
    }
    return ownTextNodes[textOrdinal] ?? null;
  }

  return ownTextNodes[leafIdx] ?? ownTextNodes[0] ?? null;
}

export function toDOMPoint(
  slotView: MountedBlockSlotView,
  point: Point,
  children?: readonly Descendant[]
): readonly [Node, number] | null {
  if (point.path.length === 0) return null;
  const blockEl = slotView.getBlockElement(point.path[0]);
  if (!blockEl) return null;
  const relPath = point.path.slice(1);
  const tn = resolveLeafTextNode(blockEl, relPath, children?.[point.path[0]]);
  if (tn) {
    return [tn, Math.min(point.offset, tn.data.length)];
  }
  // Walk down to the deepest enclosing element so empty nested blocks/links don't snap to outer blockEl
  let curDom: HTMLElement = blockEl;
  let curModel: Descendant | undefined = children?.[point.path[0]];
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

// Scans arbitrary-depth widget holes while stopping at nested [data-widget-portal] and [data-foreign-surface].
export function collectWidgetHoles(
  editable: HTMLElement,
  children: readonly Descendant[]
): Map<NodeKey, WidgetHoleInfo> {
  const holes = new Map<NodeKey, WidgetHoleInfo>();

  const walk = (rootEl: HTMLElement) => {
    for (const child of rootEl.children as unknown as Iterable<HTMLElement>) {
      if (child.hasAttribute('data-widget-portal')) {
        continue;
      }
      const rawKey = child.getAttribute('data-widget-key');
      const rawPath = child.getAttribute('data-widget-path');
      if (rawKey && rawPath) {
        const key = Number(rawKey) as NodeKey;
        const path = rawPath
          .split(',')
          .filter((s) => s.length > 0)
          .map(Number);
        const node = getNodeAt(children, path);
        if (node && isElementNode(node)) {
          let portalEl: HTMLElement | null = null;
          let contentEl: HTMLElement | null = null;
          for (const sub of child.children as unknown as Iterable<HTMLElement>) {
            if (
              !portalEl &&
              sub.getAttribute('data-widget-portal') === 'true'
            ) {
              portalEl = sub;
            } else if (
              !contentEl &&
              sub.getAttribute('data-widget-content') === 'true'
            ) {
              contentEl = sub;
            }
          }
          if (!contentEl && portalEl) {
            const findReparentedContent = (
              parent: HTMLElement
            ): HTMLElement | null => {
              for (const sub of parent.children as unknown as Iterable<HTMLElement>) {
                if (sub.hasAttribute('data-widget-key')) continue;
                if (sub.getAttribute('data-widget-content') === 'true') {
                  return sub;
                }
                const nested = findReparentedContent(sub);
                if (nested) return nested;
              }
              return null;
            };
            contentEl = findReparentedContent(portalEl);
          }
          holes.set(key, {
            container: portalEl ?? child,
            contentDOM: contentEl,
            key,
            node,
            path,
          });
          if (contentEl && !child.hasAttribute('data-foreign-surface')) {
            walk(contentEl);
          }
          continue;
        }
      }
      if (child.hasAttribute('data-foreign-surface')) {
        continue;
      }
      walk(child);
    }
  };

  walk(editable);
  return holes;
}

function tryFastTextSplice(
  slotView: MountedBlockSlotView,
  step: Extract<Step, { kind: 'spliceText' }>,
  children: readonly Descendant[]
): boolean {
  if (step.path.length < 2) return false;
  const blockIdx = step.path[0];
  const blockEl = slotView.getBlockElement(blockIdx);
  if (!blockEl) return false;
  const modelLeaf = getNodeAt(children, step.path);
  if (!modelLeaf || !isTextNode(modelLeaf)) return false;
  if (modelLeaf.text.length === 0) return false;

  // Resolve against the OLD model before updating blockEl.__edNode so empty/non-empty transitions don't misindex.
  const tn = resolveLeafTextNode(blockEl, step.path.slice(1), blockEl.__edNode);
  if (!tn) return false;

  if (tn.data === modelLeaf.text) {
    blockEl.__edNode = children[blockIdx];
    return true;
  }

  if (
    step.offset >= 0 &&
    step.offset + step.removed.length <= tn.data.length &&
    tn.data.length - step.removed.length + step.insert.length ===
      modelLeaf.text.length
  ) {
    tn.replaceData(step.offset, step.removed.length, step.insert);
    if (tn.data !== modelLeaf.text) {
      tn.data = modelLeaf.text;
    }
    blockEl.__edNode = children[blockIdx];
    return true;
  }

  tn.data = modelLeaf.text;
  blockEl.__edNode = children[blockIdx];
  return true;
}

export function reconcileCommitToDOM(
  slotView: MountedBlockSlotView,
  editor: Editor,
  commit: Commit,
  root: string | undefined,
  resolveKey: (node: Descendant) => NodeKey
): boolean {
  const children = editor.read.children(root);

  if (commit.sessionSwapped) {
    slotView.mountAll(children, resolveKey);
    return true;
  }

  const relevantSteps = commit.steps.filter((s) => {
    if (
      s.kind === 'setSelection' ||
      s.kind === 'recordOp' ||
      s.kind === 'setMeta'
    ) {
      return false;
    }
    if (s.kind === 'rootOp') return s.root === root;
    if (s.kind === 'moveNode') return s.fromRoot === root || s.toRoot === root;
    return s.root === root;
  });

  if (relevantSteps.length === 0) return false;

  // Fast lane 1: single spliceText -> surgical CharacterData.replaceData()
  if (relevantSteps.length === 1 && relevantSteps[0].kind === 'spliceText') {
    const ok = tryFastTextSplice(slotView, relevantSteps[0], children);
    if (ok) {
      const bIdx = relevantSteps[0].path[0];
      if (
        slotView.isVirtualized &&
        bIdx !== undefined &&
        bIdx < children.length
      ) {
        slotView.updateBlockHeight?.(bIdx, children[bIdx]);
      }
      // If the edited block contains a widget hole, notify so React portals receive the fresh node prop.
      const editedEl =
        bIdx !== undefined ? slotView.getBlockElement(bIdx) : null;
      if (
        editedEl &&
        (editedEl.hasAttribute('data-widget-key') ||
          editedEl.querySelector?.('[data-widget-key]') !== null)
      ) {
        return true;
      }
      return false;
    }
    const bIdx = relevantSteps[0].path[0];
    if (bIdx !== undefined && bIdx < children.length) {
      slotView.patchBlock(bIdx, children[bIdx], SLOT_DIRTY_TEXT, resolveKey);
      return true;
    }
  }

  // Fast lane 2: single top-level spliceChildren -> O(1) spliceBlocks
  if (
    relevantSteps.length === 1 &&
    relevantSteps[0].kind === 'spliceChildren' &&
    relevantSteps[0].path.length === 0
  ) {
    const s = relevantSteps[0];
    slotView.spliceBlocks(s.index, s.removed.length, s.insert, resolveKey);
    return true;
  }

  // Fast lane 3: top-level splitNode (single split or child-leaf-split + block-split pair) -> surgical patch + insert
  const topSplit =
    relevantSteps.length === 1 &&
    relevantSteps[0].kind === 'splitNode' &&
    relevantSteps[0].path.length === 1
      ? relevantSteps[0]
      : relevantSteps.length === 2 &&
          relevantSteps[0].kind === 'splitNode' &&
          relevantSteps[0].path.length > 1 &&
          relevantSteps[1].kind === 'splitNode' &&
          relevantSteps[1].path.length === 1 &&
          relevantSteps[0].path[0] === relevantSteps[1].path[0]
        ? relevantSteps[1]
        : null;
  if (topSplit) {
    const idx = topSplit.path[0];
    if (idx >= 0 && idx + 1 < children.length) {
      slotView.patchBlock(idx, children[idx], SLOT_DIRTY_ALL, resolveKey);
      slotView.spliceBlocks(idx + 1, 0, [children[idx + 1]], resolveKey);
      return true;
    }
  }

  // Fast lane 4: top-level joinNodes (single join or block-join + boundary-child-leaf-join pair) -> surgical patch + remove
  const topJoin =
    relevantSteps.length === 1 &&
    relevantSteps[0].kind === 'joinNodes' &&
    relevantSteps[0].path.length === 1
      ? relevantSteps[0]
      : relevantSteps.length === 2 &&
          relevantSteps[0].kind === 'joinNodes' &&
          relevantSteps[0].path.length === 1 &&
          relevantSteps[1].kind === 'joinNodes' &&
          relevantSteps[1].path.length > 1 &&
          relevantSteps[1].path[0] === relevantSteps[0].path[0] - 1
        ? relevantSteps[0]
        : null;
  if (topJoin) {
    const idx = topJoin.path[0];
    if (idx > 0 && idx - 1 < children.length) {
      slotView.spliceBlocks(idx, 1, [], resolveKey);
      slotView.patchBlock(
        idx - 1,
        children[idx - 1],
        SLOT_DIRTY_ALL,
        resolveKey
      );
      return true;
    }
  }

  // Fast lane 5: top-level moveNode within same root -> preserve existing DOM/widget portals when non-virtualized
  if (
    relevantSteps.length === 1 &&
    relevantSteps[0].kind === 'moveNode' &&
    relevantSteps[0].fromRoot === root &&
    relevantSteps[0].toRoot === root &&
    relevantSteps[0].from.length === 1 &&
    relevantSteps[0].to.length === 1
  ) {
    const fromIdx = relevantSteps[0].from[0];
    const toIdx = relevantSteps[0].to[0];
    if (toIdx >= 0 && toIdx < children.length) {
      const existingMoved = !slotView.isVirtualized
        ? slotView.getBlockElement(fromIdx)
        : null;
      slotView.spliceBlocks(fromIdx, 1, [], resolveKey);
      slotView.spliceBlocks(toIdx, 0, [children[toIdx]], resolveKey);
      if (existingMoved) {
        const inserted = slotView.getBlockElement(toIdx);
        if (inserted) preserveWidgetPortals(existingMoved, inserted);
      }
      return true;
    }
  }

  // Fast lane 6: block-local edits (marks / props / nested edits within known blocks)
  let canPatchBlocks = true;
  const dirtyBlocks = new Set<number>();
  for (const s of relevantSteps) {
    if (
      (s.kind === 'spliceText' ||
        s.kind === 'setLeafMarks' ||
        s.kind === 'setProps' ||
        s.kind === 'spliceChildren') &&
      s.path.length >= 1
    ) {
      dirtyBlocks.add(s.path[0]);
    } else if (
      (s.kind === 'splitNode' || s.kind === 'joinNodes') &&
      s.path.length > 1
    ) {
      dirtyBlocks.add(s.path[0]);
    } else {
      canPatchBlocks = false;
      break;
    }
  }

  if (canPatchBlocks && dirtyBlocks.size > 0) {
    for (const idx of dirtyBlocks) {
      if (idx < children.length) {
        slotView.patchBlock(idx, children[idx], SLOT_DIRTY_ALL, resolveKey);
      }
    }
    return true;
  }

  // Fast lane 7: bounded top-level range splice for multi-step same-root edits (e.g. cross-block replace/paste)
  if (!slotView.isVirtualized) {
    const oldTotal = slotView.getTotalCount();
    const newTotal = children.length;
    let canRangeSplice = true;
    let minIdx = Number.POSITIVE_INFINITY;
    let curMaxEnd = -1;
    let curDelta = 0;
    for (const s of relevantSteps) {
      if (s.kind === 'rootOp' || s.kind === 'moveNode') {
        canRangeSplice = false;
        break;
      }
      if (s.kind === 'spliceChildren' && s.path.length === 0) {
        const start = s.index;
        const oldEnd = start + s.removed.length;
        const stepDelta = s.insert.length - s.removed.length;
        if (start < minIdx) minIdx = start;
        const endAfter = Math.max(
          curMaxEnd + stepDelta,
          start + s.insert.length
        );
        curMaxEnd = Math.max(endAfter, oldEnd + stepDelta);
        curDelta += stepDelta;
      } else if (s.kind === 'joinNodes' && s.path.length === 1) {
        const start = Math.max(0, s.path[0] - 1);
        if (start < minIdx) minIdx = start;
        curMaxEnd = Math.max(curMaxEnd - 1, start + 1);
        curDelta -= 1;
      } else if (s.kind === 'splitNode' && s.path.length === 1) {
        const start = s.path[0];
        if (start < minIdx) minIdx = start;
        curMaxEnd = Math.max(curMaxEnd + 1, start + 2);
        curDelta += 1;
      } else if ('path' in s && s.path.length >= 1) {
        const idx = s.path[0];
        if (idx < minIdx) minIdx = idx;
        if (idx + 1 > curMaxEnd) curMaxEnd = idx + 1;
      } else {
        canRangeSplice = false;
        break;
      }
    }
    if (
      canRangeSplice &&
      minIdx !== Number.POSITIVE_INFINITY &&
      curMaxEnd >= minIdx &&
      oldTotal + curDelta === newTotal
    ) {
      const clampedStart = Math.max(0, Math.min(minIdx, oldTotal, newTotal));
      const clampedNewEnd = Math.max(
        clampedStart,
        Math.min(curMaxEnd, newTotal)
      );
      const oldSpan = Math.max(0, clampedNewEnd - clampedStart - curDelta);
      if (clampedStart + oldSpan <= oldTotal) {
        slotView.spliceBlocks(
          clampedStart,
          oldSpan,
          children.slice(clampedStart, clampedNewEnd),
          resolveKey
        );
        return true;
      }
    }
  }

  // Structural fallback (rootOp, cross-root move, complex multi-block batch)
  slotView.mountAll(children, resolveKey);
  return true;
}
