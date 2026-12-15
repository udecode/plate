import {
  type Commit,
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

export function createLinearSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks
): MountedBlockSlotView {
  const doc = editable.ownerDocument;
  let blockEls: EditorDomElement[] = [];

  const mountAll = (
    children: readonly Descendant[],
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    // Single-pass HTML batch mount into detached fragment before attaching
    let html = '';
    for (let i = 0; i < children.length; i += 1) {
      html += renderNodeHtml(
        children[i],
        [i],
        domSpec,
        widgetHooks,
        resolveKey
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
      resolveKey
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
        resolveKey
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

export function resolveLeafTextNode(
  blockEl: EditorDomElement,
  leafPathInBlock: Path
): globalThis.Text | null {
  if (
    leafPathInBlock.length === 1 &&
    leafPathInBlock[0] === 0 &&
    blockEl.__edTextNode &&
    blockEl.__edTextNode.isConnected
  ) {
    return blockEl.__edTextNode;
  }
  // Walk text nodes inside blockEl in document order
  const textNodes: globalThis.Text[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      textNodes.push(n as globalThis.Text);
      return;
    }
    if (n.nodeType === 1) {
      const el = n as HTMLElement;
      if (el.hasAttribute('data-widget-portal')) return;
      for (const child of n.childNodes) {
        walk(child);
      }
    }
  };
  walk(blockEl);
  const targetIdx = leafPathInBlock.at(-1) ?? 0;
  return textNodes[targetIdx] ?? textNodes[0] ?? null;
}

export function toDOMPoint(
  slotView: MountedBlockSlotView,
  point: Point
): readonly [Node, number] | null {
  if (point.path.length === 0) return null;
  const blockEl = slotView.getBlockElement(point.path[0]);
  if (!blockEl) return null;
  const tn = resolveLeafTextNode(blockEl, point.path.slice(1));
  if (tn) {
    return [tn, Math.min(point.offset, tn.data.length)];
  }
  return [blockEl, 0];
}

// Scans arbitrary-depth widget holes (top-level void, inline, and nested widgets).
export function collectWidgetHoles(
  editable: HTMLElement,
  children: readonly Descendant[]
): Map<NodeKey, WidgetHoleInfo> {
  const holes = new Map<NodeKey, WidgetHoleInfo>();
  const widgetEls = editable.querySelectorAll('[data-widget-key]');
  for (const el of widgetEls as unknown as Iterable<HTMLElement>) {
    const rawKey = el.getAttribute('data-widget-key');
    const rawPath = el.getAttribute('data-widget-path');
    if (!rawKey || !rawPath) continue;
    const key = Number(rawKey) as NodeKey;
    const path = rawPath
      .split(',')
      .filter((s) => s.length > 0)
      .map(Number);
    const node = getNodeAt(children, path);
    if (!node || !isElementNode(node)) continue;
    const container =
      (el.querySelector('[data-widget-portal="true"]') as HTMLElement | null) ??
      el;
    holes.set(key, {
      container,
      contentDOM: el,
      key,
      node,
      path,
    });
  }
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
  // Empty <-> non-empty transition changes <br> sentinel; patch block once
  if (modelLeaf.text.length === 0) return false;

  const tn = resolveLeafTextNode(blockEl, step.path.slice(1));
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

  // Fast lane 1: single spliceText -> surgical CharacterData.replaceData() (zero element churn!)
  if (relevantSteps.length === 1 && relevantSteps[0].kind === 'spliceText') {
    const ok = tryFastTextSplice(slotView, relevantSteps[0], children);
    if (ok) {
      // Text patched in place; widget holes unchanged.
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

  // Fast lane 3: single-block edits (marks / props / nested edits within known blocks)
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
    } else if (s.kind === 'spliceChildren' && s.path.length > 0) {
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

  // Structural fallback (split, join, move, rootOp)
  slotView.mountAll(children, resolveKey);
  return true;
}
