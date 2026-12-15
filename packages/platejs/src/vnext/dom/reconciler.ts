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
      if (
        child.hasAttribute('data-widget-portal') ||
        child.hasAttribute('data-foreign-surface')
      ) {
        continue;
      }
      rewrite(child);
      walk(child);
    }
  };
  walk(blockEl);
}

export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  schema?: CompiledSchema
): MountedBlockSlotView {
  const doc = editable.ownerDocument;
  let blockEls: EditorDomElement[] = [];

  const mountAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    let html = '';
    for (let i = 0; i < children.length; i += 1) {
      html += renderNodeHtml(
        children[i],
        [i],
        domSpec,
        widgetHooks,
        resolveKey,
        schema
      );
    }
    editable.innerHTML = html;
    const next: EditorDomElement[] = [];
    const domKids = editable.children;
    for (let i = 0; i < domKids.length; i += 1) {
      const el = domKids[i] as EditorDomElement;
      const node = children[i];
      el.__edBlockIdx = i;
      el.__edNode = node;
      if (node && resolveKey) el.__edKey = resolveKey(node);
      if (
        node &&
        isElementNode(node) &&
        node.children.length === 1 &&
        isTextNode(node.children[0]) &&
        el.childNodes.length === 1 &&
        el.firstChild?.nodeType === 3
      ) {
        el.__edTextNode = el.firstChild as globalThis.Text;
      }
      next.push(el);
    }
    blockEls = next;
  };

  const patchBlock = (
    index: number,
    node: Descendant,
    _dirtyFlags = SLOT_DIRTY_ALL,
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    const existing = blockEls[index];
    const nextEl = createBlockElementFromHtml(
      doc,
      node,
      index,
      domSpec,
      widgetHooks,
      resolveKey,
      schema
    );
    if (existing && existing.parentNode === editable) {
      existing.replaceWith(nextEl);
    } else {
      editable.appendChild(nextEl);
    }
    blockEls[index] = nextEl;
  };

  const spliceBlocks = (
    index: number,
    deleteCount: number,
    inserted: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    for (let i = 0; i < deleteCount; i += 1) {
      const el = blockEls[index + i];
      if (el && el.parentNode === editable) {
        el.remove();
      }
    }
    const refNode = blockEls[index + deleteCount] ?? null;
    const insertedEls: EditorDomElement[] = [];
    for (let i = 0; i < inserted.length; i += 1) {
      const el = createBlockElementFromHtml(
        doc,
        inserted[i],
        index + i,
        domSpec,
        widgetHooks,
        resolveKey,
        schema
      );
      if (refNode) {
        refNode.before(el);
      } else {
        editable.appendChild(el);
      }
      insertedEls.push(el);
    }
    blockEls.splice(index, deleteCount, ...insertedEls);
    for (let i = index + insertedEls.length; i < blockEls.length; i += 1) {
      blockEls[i].__edBlockIdx = i;
      rewriteBlockIndexInWidgetPaths(blockEls[i], i);
    }
  };

  return {
    destroy: () => {
      blockEls = [];
    },
    getBlockElement: (index) => blockEls[index] ?? null,
    getMountedCount: () => blockEls.length,
    getTotalCount: () => blockEls.length,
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
  for (const child of container.children as unknown as Iterable<HTMLElement>) {
    if (
      child.hasAttribute('data-widget-portal') ||
      child.hasAttribute('data-foreign-surface')
    ) {
      continue;
    }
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
  const tn = resolveLeafTextNode(
    blockEl,
    point.path.slice(1),
    children?.[point.path[0]]
  );
  if (tn) {
    return [tn, Math.min(point.offset, tn.data.length)];
  }
  return [blockEl, 0];
}

// Scans arbitrary-depth widget holes while stopping at nested [data-widget-portal] and [data-foreign-surface].
export function collectWidgetHoles(
  editable: HTMLElement,
  children: readonly Descendant[]
): Map<NodeKey, WidgetHoleInfo> {
  const holes = new Map<NodeKey, WidgetHoleInfo>();

  const walk = (rootEl: HTMLElement) => {
    for (const child of rootEl.children as unknown as Iterable<HTMLElement>) {
      if (
        child.hasAttribute('data-widget-portal') ||
        child.hasAttribute('data-foreign-surface')
      ) {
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
          holes.set(key, {
            container: portalEl ?? child,
            contentDOM: contentEl,
            key,
            node,
            path,
          });
          if (contentEl) {
            walk(contentEl);
          }
          continue;
        }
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

  // Fast lane 3: top-level splitNode (single split or leaf-split + block-split pair) -> surgical patch + insert
  const topSplit =
    relevantSteps.length === 1 &&
    relevantSteps[0].kind === 'splitNode' &&
    relevantSteps[0].path.length === 1
      ? relevantSteps[0]
      : relevantSteps.length === 2 &&
          relevantSteps[0].kind === 'splitNode' &&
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

  // Fast lane 4: top-level joinNodes (single join or block-join + boundary-leaf-join pair) -> surgical patch + remove
  const topJoin =
    relevantSteps.length === 1 &&
    relevantSteps[0].kind === 'joinNodes' &&
    relevantSteps[0].path.length === 1
      ? relevantSteps[0]
      : relevantSteps.length === 2 &&
          relevantSteps[0].kind === 'joinNodes' &&
          relevantSteps[1].kind === 'joinNodes' &&
          relevantSteps[0].path.length === 1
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

  // Fast lane 5: top-level moveNode within same root -> surgical remove + insert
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
      slotView.spliceBlocks(fromIdx, 1, [], resolveKey);
      slotView.spliceBlocks(toIdx, 0, [children[toIdx]], resolveKey);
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
        s.kind === 'setProps') &&
      s.path.length > 0
    ) {
      dirtyBlocks.add(s.path[0]);
    } else if (
      (s.kind === 'spliceChildren' ||
        s.kind === 'splitNode' ||
        s.kind === 'joinNodes') &&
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

  // Structural fallback (rootOp, cross-root move, complex multi-block batch)
  slotView.mountAll(children, resolveKey);
  return true;
}
