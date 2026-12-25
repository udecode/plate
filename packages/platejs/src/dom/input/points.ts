import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../core';
import { getOrInit } from '../../core/plugin-utils';
import { normalizeRoot } from '../../core/step-validate';
import {
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  childIndex,
  clampOffset,
  collectTextNodesInSubtree,
  elOf,
  getAttr,
  hasAttr,
  isDecorationChrome,
  isElDom,
  isTextDOM,
  isTextHost,
  isWidgetHost,
  isZeroWidth,
  resolveContainerPoint,
  resolveTextHostPoint,
} from '../dom-tree';
import { findWidgetChild } from '../hole-tracker.internal';
import {
  findEnclosingBlockEl,
  findLastLeafPoint,
  firstLeafPoint,
} from '../input-helpers';
import {
  collectDirectChildElements,
  collectOwnLeafTextNodes,
  descendDomPath,
  getContentContainer,
  isSelfHostWrapper,
} from '../reconciler';
import type { WidgetHoleHooks } from '../types';

export interface InlineDecoOps {
  readonly del: (
    getBlockEl: (i: number) => HTMLElement | null,
    getBlock: (i: number) => Descendant | null,
    sel: { readonly anchor: Point; readonly focus: Point },
    forward: boolean,
    word: boolean
  ) => {
    readonly anchor: Point;
    readonly focus: Point;
    readonly kind: 'text';
  } | null;
  readonly fromDOM: (
    blockEl: HTMLElement,
    node: Node,
    offset: number,
    resolveChain: (
      startEl: HTMLElement | null
    ) => { domEl: HTMLElement; model: ElementNode; path: number[] } | null
  ) => Point | null;
  readonly slice: (
    node: Node | null | undefined
  ) => readonly [number, number | undefined] | null;
  readonly step: (
    blockEl: HTMLElement | null,
    blockModel: Descendant | null,
    p: Point,
    forward: boolean,
    word: boolean
  ) => Point | null;
  readonly toDOM: (
    container: HTMLElement,
    model: ElementNode,
    index: number,
    offset: number,
    preferAfter: boolean
  ) => readonly [Node, number] | null;
}

let decoOps: InlineDecoOps | null = null;
export const getDeco = () => decoOps;
export const setDeco = (ops: InlineDecoOps) => {
  decoOps = ops;
};

const EXCLUDED_COPY =
  /*#__PURE__*/
  new WeakMap<object, Map<string, ReadonlySet<number>>>();

const normExcludedRoot = (root: string | undefined): string =>
  normalizeRoot(root) ?? '';

/** Registers view-scoped excluded block indices so virtualized folds stay excluded on copy/cut. */
export function setExcludedCopyBlocks(
  editor: object,
  root: string | undefined,
  indices: ReadonlySet<number> | null
): void {
  const k = normExcludedRoot(root);
  if (!indices?.size) {
    EXCLUDED_COPY.get(editor)?.delete(k);
    return;
  }
  getOrInit(EXCLUDED_COPY, editor, () => new Map()).set(k, indices);
}

/** Returns whether a block index is excluded from copy/cut for the given editor view and root. */
export const isExcludedCopyBlock = (
  editor: object,
  root: string | undefined,
  blockIdx: number
): boolean =>
  Boolean(
    EXCLUDED_COPY.get(editor)?.get(normExcludedRoot(root))?.has(blockIdx)
  );

function elementIndex(children: readonly Descendant[], ordinal: number) {
  for (let i = 0, rem = ordinal; i < children.length; i += 1) {
    if (isElementNode(children[i])) {
      if (rem === 0) return i;
      rem -= 1;
    }
  }
  return -1;
}

const COV_ATTR = 'data-editor-dom-coverage-boundary';
const HIDDEN_SLOT_ATTR = 'data-editor-hidden-slot';

export const isElOrWidgetDom = (el: Element): boolean =>
  isElDom(el) || isWidgetHost(el) || getAttr(el, HIDDEN_SLOT_ATTR) === 'true';

/** Converts a DOM node and offset inside an editable host to a model Point. */
export function fromDOMPoint(
  editable: HTMLElement,
  getBlock: (index: number) => Descendant | null,
  node: Node | null,
  offset: number,
  hintIdx?: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  if (node === editable) {
    const kids = editable.childNodes;
    for (let i = offset; i < kids.length; i += 1) {
      if (kids[i].nodeType === 1) {
        const pt = fromDOMPoint(editable, getBlock, kids[i], 0, hintIdx);
        if (pt) return pt;
      }
    }
    for (let i = Math.min(offset, kids.length) - 1; i >= 0; i -= 1) {
      if (kids[i].nodeType === 1) {
        const idx = findEnclosingBlockEl(
          editable,
          kids[i],
          hintIdx
        )?.__edBlockIdx;
        if (typeof idx === 'number') {
          const b = getBlock(idx);
          if (b) return findLastLeafPoint(b, [idx]);
        }
      }
    }
    return null;
  }
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  const blockIdx = blockEl?.__edBlockIdx;
  if (!blockEl || typeof blockIdx !== 'number') return null;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;

  const widgetHooks = (
    editable as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
  ).__edWidgetHooks;
  if (widgetHooks?.isStaticNodeHidden?.(node, editable)) return null;

  if (node === blockEl.__edTextNode) {
    const first = isElementNode(blockNode) ? blockNode.children[0] : null;
    return {
      offset: clampOffset(
        offset,
        isTextNode(first) ? first.text.length : blockEl.__edTextNode.data.length
      ),
      path: [blockIdx, 0],
    };
  }

  const resolveChain = (
    startEl: HTMLElement | null
  ): { domEl: HTMLElement; model: ElementNode; path: number[] } | null => {
    if (!startEl || !isElementNode(blockNode)) return null;
    const chain: HTMLElement[] = [];
    const blockContent = getContentContainer(blockEl);
    const stopEl =
      blockContent !== blockEl && !hasAttr(blockContent, ATTR_WIDGET_CONTENT)
        ? blockContent
        : null;
    for (
      let cur: HTMLElement | null = startEl;
      cur && cur !== blockEl && cur !== stopEl;
    ) {
      const lp: HTMLElement | null | undefined = (
        cur as { readonly __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent;
      if (lp) {
        cur = lp.contains(cur) ? lp : cur.parentElement;
        continue;
      }
      if (
        getAttr(cur, ATTR_WIDGET_CONTENT) !== 'true' &&
        !hasAttr(cur, 'data-editor-content-slice') &&
        getAttr(cur, ATTR_WIDGET_PORTAL) !== 'true' &&
        isElOrWidgetDom(cur)
      ) {
        const enc: HTMLElement | null =
          cur.parentElement?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
          null;
        if (
          !isSelfHostWrapper(cur, blockEl) &&
          !(
            enc &&
            enc !== cur &&
            blockEl.contains(enc) &&
            isSelfHostWrapper(cur, enc)
          )
        ) {
          chain.push(cur);
        }
      }
      cur = cur.parentElement;
    }
    let curModel: Descendant = blockNode;
    let curDom: HTMLElement = blockEl;
    const path: number[] = [blockIdx];
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (!isElementNode(curModel)) return null;
      const targetEl = chain[i];
      let ordinal = collectDirectChildElements(
        getContentContainer(curDom),
        curDom
      ).indexOf(targetEl);
      if (ordinal < 0) {
        const portal = findWidgetChild(curDom, ATTR_WIDGET_PORTAL);
        if (portal) {
          ordinal = collectDirectChildElements(portal, curDom).indexOf(
            targetEl
          );
        }
      }
      const childIdx = elementIndex(curModel.children, ordinal);
      if (childIdx === -1) return null;
      path.push(childIdx);
      curModel = curModel.children[childIdx];
      curDom = targetEl;
    }
    return isElementNode(curModel)
      ? { domEl: curDom, model: curModel, path }
      : null;
  };

  const trailingText = (
    c: NonNullable<ReturnType<typeof resolveChain>>,
    count: number
  ): Point | null => {
    const index = count ? elementIndex(c.model.children, count - 1) + 1 : 0;
    return index && isTextNode(c.model.children[index])
      ? { offset: 0, path: [...c.path, index] }
      : null;
  };

  const inlineCount = (parent: Node, limit: number) => {
    let count = 0;
    for (let i = 0; i < limit; i++) {
      const ch = parent.childNodes[i];
      if (ch.nodeType === 1 && isElOrWidgetDom(ch as Element)) count += 1;
    }
    return count;
  };

  const firstLeaf = (m: ElementNode, p: Path): Point =>
    firstLeafPoint(m.children, p);
  const visibleEdge = (
    domEl: HTMLElement,
    m: ElementNode,
    p: Path,
    fromEnd = false
  ): Point | null => {
    const hit = widgetHooks?.resolveVisibleStaticPoint?.(
      editable,
      domEl,
      m,
      p,
      fromEnd
    );
    return hit !== undefined
      ? hit
      : fromEnd
        ? findLastLeafPoint(m, p)
        : firstLeaf(m, p);
  };

  const boundary = elOf(node)?.closest<HTMLElement>(`[${COV_ATTR}]`);
  if (boundary && editable.contains(boundary)) {
    const edge = getAttr(boundary, 'data-editor-dom-coverage-edge');
    const owner = resolveChain(
      edge === 'owner'
        ? boundary
        : edge === 'anchor'
          ? boundary.querySelector<HTMLElement>(`[${HIDDEN_SLOT_ATTR}="true"]`)
          : null
    );
    if (owner) return firstLeaf(owner.model, owner.path);
  }
  const sliceHit = decoOps?.fromDOM(blockEl, node, offset, resolveChain);
  if (sliceHit) return sliceHit;

  if (isTextDOM(node)) {
    const owner = resolveChain(node.parentElement);
    if (owner) {
      for (const g of textGroups(owner.domEl, owner.model)) {
        const idx = g.nodes.indexOf(node);
        if (idx === -1) continue;
        if (!g.indices.length) break;
        const [i, local] = mapOffset(
          g.nodes,
          g.lengths,
          idx,
          offset,
          offset > 0 || !idx
        );
        return {
          offset: clampOffset(local, g.lengths[i]),
          path: [...owner.path, g.indices[i]],
        };
      }
      const staticHit = widgetHooks?.resolveStaticTextPoint?.(
        owner.domEl,
        owner.model,
        owner.path,
        node,
        offset
      );
      if (staticHit) return staticHit;
      return visibleEdge(owner.domEl, owner.model, owner.path);
    }
  }

  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    const kids = el.childNodes;
    const recurse = (n: Node, off: number) =>
      fromDOMPoint(editable, getBlock, n, off, blockIdx);
    if (isZeroWidth(el) && isTextDOM(el.firstChild)) {
      return recurse(el.firstChild, offset > 0 ? el.firstChild.length : 0);
    }
    const afterInline = (limit: number) => {
      const owner = resolveChain(el);
      return owner && trailingText(owner, inlineCount(el, limit));
    };
    if (offset > 0 && kids.length > 0) {
      if (offset >= kids.length) {
        const last = el.lastChild;
        if (isTextDOM(last)) return recurse(last, last.length);
        if (last?.nodeType === 1 && (last as HTMLElement).tagName !== 'BR') {
          const lastEl = last as HTMLElement;
          if (
            (isZeroWidth(lastEl) && isTextDOM(lastEl.firstChild)) ||
            (isTextHost(lastEl) && lastEl.lastChild)
          ) {
            return recurse(lastEl, lastEl.childNodes.length);
          }
          const fc = lastEl.firstElementChild;
          const cov = hasAttr(lastEl, COV_ATTR)
            ? lastEl
            : hasAttr(lastEl, ATTR_WIDGET_PORTAL) && fc && hasAttr(fc, COV_ATTR)
              ? fc
              : null;
          if (cov) return recurse(cov, 0);
          if (isElOrWidgetDom(lastEl)) {
            const point = afterInline(kids.length);
            if (point) return point;
          }
          const resolvedLast = resolveChain(lastEl);
          if (resolvedLast || isElementNode(blockNode)) {
            return visibleEdge(
              resolvedLast ? resolvedLast.domEl : blockEl,
              resolvedLast ? resolvedLast.model : (blockNode as ElementNode),
              resolvedLast ? resolvedLast.path : [blockIdx],
              true
            );
          }
        }
      } else {
        const at = kids[offset];
        if (at.nodeType === 3) return recurse(at, 0);
        const prev = kids[offset - 1];
        if (isTextDOM(prev)) return recurse(prev, prev.length);
        if (
          prev?.nodeType === 1 &&
          isElOrWidgetDom(prev as Element) &&
          at.nodeType === 1 &&
          isElOrWidgetDom(at as Element)
        ) {
          const between = afterInline(offset);
          if (between) return between;
        }
        if (
          at.nodeType === 1 &&
          (at as HTMLElement).tagName !== 'BR' &&
          !isDecorationChrome(at as Element)
        ) {
          return recurse(at, 0);
        }
      }
    }
    if (el !== blockEl) {
      const resolved = resolveChain(el);
      if (resolved) {
        const root = getContentContainer(resolved.domEl);
        let direct: Node | null = el;
        while (direct && direct.parentNode !== root) direct = direct.parentNode;
        const point = direct
          ? trailingText(resolved, inlineCount(root, childIndex(root, direct)))
          : null;
        return (
          point ?? visibleEdge(resolved.domEl, resolved.model, resolved.path)
        );
      }
    }
  }

  return isElementNode(blockNode)
    ? visibleEdge(blockEl, blockNode, [blockIdx])
    : firstLeafPoint([blockNode], [blockIdx]);
}

export const domTextLength = (n: Text | number) => {
  if (typeof n === 'number') return n;
  const p = n.parentElement;
  if (!p) return n.length;
  if (isZeroWidth(p)) return 0;
  const d = getAttr(p, 'data-editor-length');
  const v = d === null ? -1 : +d;
  return v >= 0 ? v : n.length;
};

function mapOffset(
  from: ReadonlyArray<Text | number>,
  to: ReadonlyArray<Text | number>,
  index: number,
  offset: number,
  preferLeft: boolean
): [number, number] {
  if (from.length === to.length) return [index, offset];
  let local = offset;
  for (let i = 0; i < index; i++) local += domTextLength(from[i]);
  let target = 0;
  while (target + 1 < to.length) {
    const len = domTextLength(to[target]);
    if (local < len || (local === len && preferLeft)) break;
    local -= len;
    target += 1;
  }
  return [target, local];
}

function textGroups(host: HTMLElement, model: ElementNode) {
  const segments: globalThis.Text[][] = [[]];
  collectTextNodesInSubtree(getContentContainer(host), segments[0], segments);
  const groups = segments.map((nodes) => ({
    indices: [] as number[],
    lengths: [] as number[],
    nodes,
  }));
  let group = 0;
  for (const [i, ch] of model.children.entries()) {
    if (isElementNode(ch)) group += 1;
    else {
      groups[group]?.indices.push(i);
      groups[group]?.lengths.push(ch.text.length);
    }
  }
  return groups;
}

export function toDOMPointRich(
  blockEl: HTMLElement,
  blockModel: Descendant | undefined,
  relPath: Path,
  offset: number,
  preferAfterBoundary: boolean
): readonly [Node, number] | null {
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  const finalContainer = getContentContainer(descended?.dom ?? blockEl);
  const index = relPath.at(-1) ?? 0;
  if (descended && isElementNode(descended.model)) {
    const slicePt = decoOps?.toDOM(
      finalContainer,
      descended.model,
      index,
      offset,
      preferAfterBoundary
    );
    if (slicePt) return slicePt;
    const group = textGroups(descended.dom, descended.model).find((g) =>
      g.indices.includes(index)
    );
    if (group?.nodes.length) {
      const i = group.indices.indexOf(index);
      const [target, local] = mapOffset(
        group.lengths,
        group.nodes,
        i,
        clampOffset(offset, group.lengths[i]),
        !preferAfterBoundary && (offset > 0 || !i)
      );
      const text = group.nodes[target];
      return [
        text,
        domTextLength(text) ? Math.min(local, text.length) : text.length,
      ];
    }
    const model = descended.model.children;
    const leaf = model[index];
    if (leaf && isTextNode(leaf) && !leaf.text && model.some(isElementNode)) {
      let before = 0;
      for (let i = 0; i < index; i += 1) {
        if (isElementNode(model[i])) before += 1;
      }
      const ref = collectDirectChildElements(finalContainer, descended.dom)[
        Math.max(0, before - 1)
      ];
      if (ref?.parentNode) {
        return (
          resolveTextHostPoint(
            before ? ref.nextSibling : ref.previousSibling,
            offset
          ) ?? [
            ref.parentNode,
            childIndex(ref.parentNode, ref) + (before ? 1 : 0),
          ]
        );
      }
    }
  }
  if (!descended?.model) {
    const own = collectOwnLeafTextNodes(finalContainer);
    const text = own[index] ?? own[0];
    if (text) return [text, Math.min(offset, text.length)];
  }
  return resolveContainerPoint(finalContainer, offset);
}
