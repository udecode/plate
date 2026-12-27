import * as C from '../../core';
import { getOrInit } from '../../core/plugin-utils';
import { normalizeRoot } from '../../core/step-validate';
import * as DT from '../dom-tree';
import { findWidgetChild } from '../hole-tracker.internal';
import * as IH from '../input-helpers';
import * as Q from '../render/dom-queries';
import type { WidgetHoleHooks } from '../types';

export interface InlineDecoOps {
  readonly del: (
    getBlockEl: (i: number) => HTMLElement | null,
    getBlock: (i: number) => C.Descendant | null,
    sel: { readonly anchor: C.Point; readonly focus: C.Point },
    forward: boolean,
    word: boolean
  ) => {
    readonly anchor: C.Point;
    readonly focus: C.Point;
    readonly kind: 'text';
  } | null;
  readonly fromDOM: (
    blockEl: HTMLElement,
    node: Node,
    offset: number,
    resolveChain: (
      startEl: HTMLElement | null
    ) => { domEl: HTMLElement; model: C.ElementNode; path: number[] } | null
  ) => C.Point | null;
  readonly slice: (
    node: Node | null | undefined
  ) => readonly [number, number | undefined] | null;
  readonly step: (
    blockEl: HTMLElement | null,
    blockModel: C.Descendant | null,
    p: C.Point,
    forward: boolean,
    word: boolean
  ) => C.Point | null;
  readonly toDOM: (
    container: HTMLElement,
    model: C.ElementNode,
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
const normRoot = (r: string | undefined) => normalizeRoot(r) ?? '';

/** Registers view-scoped excluded block indices so virtualized folds stay excluded on copy/cut. */
export function setExcludedCopyBlocks(
  editor: object,
  root: string | undefined,
  indices: ReadonlySet<number> | null
): void {
  const k = normRoot(root);
  if (!indices?.size) EXCLUDED_COPY.get(editor)?.delete(k);
  else getOrInit(EXCLUDED_COPY, editor, () => new Map()).set(k, indices);
}

/** Returns whether a block index is excluded from copy/cut for the given editor view and root. */
export const isExcludedCopyBlock = (
  editor: object,
  root: string | undefined,
  blockIdx: number
): boolean =>
  Boolean(EXCLUDED_COPY.get(editor)?.get(normRoot(root))?.has(blockIdx));

const COV_ATTR = 'data-editor-dom-coverage-boundary';
const HIDDEN_SLOT_ATTR = 'data-editor-hidden-slot';

const isEl = (n: Node | null | undefined): n is HTMLElement =>
  n?.nodeType === 1;

export const isElOrWidgetDom = (el: Element): boolean =>
  DT.isElDom(el) ||
  DT.isWidgetHost(el) ||
  DT.getAttr(el, HIDDEN_SLOT_ATTR) === 'true';

const elemIdx = (children: readonly C.Descendant[], ord: number) => {
  for (let i = 0, rem = ord; i < children.length; i += 1) {
    if (C.isElementNode(children[i])) {
      if (rem === 0) return i;
      rem -= 1;
    }
  }
  return -1;
};

const gapText = (
  c: { model: C.ElementNode; path: number[] } | null,
  parent: Node,
  limit: number
): C.Point | null => {
  if (!c) return null;
  let count = 0;
  for (let i = 0; i < limit; i += 1) {
    const ch = parent.childNodes[i];
    if (isEl(ch) && isElOrWidgetDom(ch)) count += 1;
  }
  const i = count ? elemIdx(c.model.children, count - 1) + 1 : 0;
  return i && C.isTextNode(c.model.children[i])
    ? { offset: 0, path: [...c.path, i] }
    : null;
};

/** Converts a DOM node and offset inside an editable host to a model Point. */
export function fromDOMPoint(
  editable: HTMLElement,
  getBlock: (index: number) => C.Descendant | null,
  node: Node | null,
  offset: number,
  hintIdx?: number
): C.Point | null {
  if (!node || !editable.contains(node)) return null;
  if (node === editable) {
    const kids = editable.childNodes;
    for (let i = offset; i < kids.length; i += 1) {
      const pt = isEl(kids[i])
        ? fromDOMPoint(editable, getBlock, kids[i], 0, hintIdx)
        : null;
      if (pt) return pt;
    }
    for (let i = Math.min(offset, kids.length) - 1; i >= 0; i -= 1) {
      const idx = isEl(kids[i])
        ? IH.findEnclosingBlockEl(editable, kids[i], hintIdx)?.__edBlockIdx
        : undefined;
      const b = idx != null ? getBlock(idx) : null;
      if (b && idx != null) return IH.findLastLeafPoint(b, [idx]);
    }
    return null;
  }
  const blockEl = IH.findEnclosingBlockEl(editable, node, hintIdx);
  const blockIdx = blockEl?.__edBlockIdx;
  const blockNode = blockIdx != null ? getBlock(blockIdx) : null;
  if (!blockEl || blockIdx == null || !blockNode) return null;
  const hooks = (
    editable as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
  ).__edWidgetHooks;
  if (hooks?.isStaticNodeHidden?.(node, editable)) return null;
  if (node === blockEl.__edTextNode && blockEl.childNodes.length === 1) {
    const first = C.isElementNode(blockNode) ? blockNode.children[0] : null;
    return {
      offset: DT.clampOffset(
        offset,
        C.isTextNode(first)
          ? first.text.length
          : blockEl.__edTextNode.data.length
      ),
      path: [blockIdx, 0],
    };
  }
  const visEdge = (
    r: {
      readonly domEl: HTMLElement;
      readonly model: C.ElementNode;
      readonly path: C.Path;
    },
    fromEnd = false
  ): C.Point | null =>
    hooks?.resolveVisibleStaticPoint?.(
      editable,
      r.domEl,
      r.model,
      r.path,
      fromEnd
    ) ??
    (fromEnd
      ? IH.findLastLeafPoint(r.model, r.path)
      : IH.firstLeafPoint(r.model.children, r.path));
  const chain = (startEl: HTMLElement | null) => {
    if (!startEl || !C.isElementNode(blockNode)) return null;
    const stack: HTMLElement[] = [];
    const bc = Q.getContentContainer(blockEl);
    const stop =
      bc !== blockEl && !DT.hasAttr(bc, DT.ATTR_WIDGET_CONTENT) ? bc : null;
    for (
      let cur: HTMLElement | null = startEl;
      cur && cur !== blockEl && cur !== stop;
    ) {
      const lp: HTMLElement | null | undefined = (
        cur as { readonly __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent;
      if (lp) {
        cur = lp.contains(cur) ? lp : cur.parentElement;
        continue;
      }
      if (
        DT.getAttr(cur, DT.ATTR_WIDGET_CONTENT) !== 'true' &&
        !DT.hasAttr(cur, 'data-editor-content-slice') &&
        DT.getAttr(cur, DT.ATTR_WIDGET_PORTAL) !== 'true' &&
        isElOrWidgetDom(cur) &&
        !Q.isSelfHostWrapper(cur, blockEl)
      ) {
        const enc: HTMLElement | null | undefined =
          cur.parentElement?.closest<HTMLElement>(`[${DT.ATTR_WIDGET_KEY}]`);
        if (
          !(
            enc &&
            enc !== cur &&
            blockEl.contains(enc) &&
            Q.isSelfHostWrapper(cur, enc)
          )
        ) {
          stack.push(cur);
        }
      }
      cur = cur.parentElement;
    }
    let m: C.ElementNode = blockNode;
    let d: HTMLElement = blockEl;
    const path = [blockIdx];
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const t = stack[i];
      let ord = Q.collectDirectChildElements(
        Q.getContentContainer(d),
        d
      ).indexOf(t);
      if (ord < 0) {
        const portal = findWidgetChild(d, DT.ATTR_WIDGET_PORTAL);
        if (portal) ord = Q.collectDirectChildElements(portal, d).indexOf(t);
      }
      const ci = elemIdx(m.children, ord);
      if (ci < 0) return null;
      path.push(ci);
      m = m.children[ci] as C.ElementNode;
      d = t;
    }
    return { domEl: d, model: m, path };
  };

  const boundary = DT.elOf(node)?.closest<HTMLElement>(`[${COV_ATTR}]`);
  if (boundary && editable.contains(boundary)) {
    const edge = DT.getAttr(boundary, 'data-editor-dom-coverage-edge');
    const owner = chain(
      edge === 'owner'
        ? boundary
        : edge === 'anchor'
          ? boundary.querySelector<HTMLElement>(`[${HIDDEN_SLOT_ATTR}="true"]`)
          : null
    );
    if (owner) return IH.firstLeafPoint(owner.model.children, owner.path);
  }
  const sliceHit = decoOps?.fromDOM(blockEl, node, offset, chain);
  if (sliceHit) return sliceHit;

  if (DT.isTextDOM(node)) {
    const owner = chain(node.parentElement);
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
          offset: DT.clampOffset(local, g.lengths[i]),
          path: [...owner.path, g.indices[i]],
        };
      }
      return (
        hooks?.resolveStaticTextPoint?.(
          owner.domEl,
          owner.model,
          owner.path,
          node,
          offset
        ) ?? visEdge(owner)
      );
    }
  } else if (isEl(node)) {
    const kids = node.childNodes;
    const rec = (n: Node, off: number) =>
      fromDOMPoint(editable, getBlock, n, off, blockIdx);
    if (DT.isZeroWidth(node) && DT.isTextDOM(node.firstChild)) {
      return rec(node.firstChild, offset > 0 ? node.firstChild.length : 0);
    }
    if (offset > 0 && kids.length) {
      if (offset >= kids.length) {
        const last = node.lastChild;
        if (DT.isTextDOM(last)) return rec(last, last.length);
        if (isEl(last) && last.tagName !== 'BR') {
          if (
            (DT.isZeroWidth(last) && DT.isTextDOM(last.firstChild)) ||
            (DT.isTextHost(last) && last.lastChild)
          ) {
            return rec(last, last.childNodes.length);
          }
          const fc = last.firstElementChild;
          const cov = DT.hasAttr(last, COV_ATTR)
            ? last
            : DT.hasAttr(last, DT.ATTR_WIDGET_PORTAL) &&
                fc &&
                DT.hasAttr(fc, COV_ATTR)
              ? fc
              : null;
          if (cov) return rec(cov, 0);
          const pt = isElOrWidgetDom(last)
            ? gapText(chain(node), node, kids.length)
            : null;
          if (pt) return pt;
          const rl =
            chain(last) ??
            (C.isElementNode(blockNode)
              ? { domEl: blockEl, model: blockNode, path: [blockIdx] }
              : null);
          if (rl) return visEdge(rl, true);
        }
      } else {
        const at = kids[offset];
        if (DT.isTextDOM(at)) return rec(at, 0);
        const prev = kids[offset - 1];
        if (DT.isTextDOM(prev)) return rec(prev, prev.length);
        if (
          isEl(prev) &&
          isElOrWidgetDom(prev) &&
          isEl(at) &&
          isElOrWidgetDom(at)
        ) {
          const between = gapText(chain(node), node, offset);
          if (between) return between;
        }
        if (isEl(at) && at.tagName !== 'BR' && !DT.isDecorationChrome(at)) {
          return rec(at, 0);
        }
      }
    }
    if (node !== blockEl) {
      const res = chain(node);
      if (res) {
        const root = Q.getContentContainer(res.domEl);
        let dir: Node | null = node;
        while (dir && dir.parentNode !== root) dir = dir.parentNode;
        return (
          (dir ? gapText(res, root, DT.childIndex(root, dir)) : null) ??
          visEdge(res)
        );
      }
    }
  }
  return C.isElementNode(blockNode)
    ? visEdge({ domEl: blockEl, model: blockNode, path: [blockIdx] })
    : IH.firstLeafPoint([blockNode], [blockIdx]);
}

export const stripZW = (s: string) =>
  s.includes('\uFEFF') ? s.replaceAll('\uFEFF', '') : s;

export const domTextLength = (n: Text | number) => {
  if (typeof n === 'number') return n;
  const p = n.parentElement;
  if (p && DT.isZeroWidth(p)) return stripZW(n.data).length;
  const d = p && DT.getAttr(p, 'data-editor-length');
  return d != null && +d >= 0 ? +d : n.length;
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
  for (let i = 0; i < index; i += 1) local += domTextLength(from[i]);
  let target = 0;
  while (target + 1 < to.length) {
    const len = domTextLength(to[target]);
    if (local < len || (local === len && preferLeft)) break;
    local -= len;
    target += 1;
  }
  return [target, local];
}

function textGroups(host: HTMLElement, model: C.ElementNode) {
  const segs: globalThis.Text[][] = [[]];
  DT.collectTextNodesInSubtree(Q.getContentContainer(host), segs[0], segs);
  const groups = segs.map((nodes) => ({
    indices: [] as number[],
    lengths: [] as number[],
    nodes,
  }));
  let g = 0;
  for (let i = 0; i < model.children.length; i += 1) {
    const ch = model.children[i];
    if (C.isElementNode(ch)) g += 1;
    else {
      groups[g]?.indices.push(i);
      groups[g]?.lengths.push(ch.text.length);
    }
  }
  return groups;
}

export function toDOMPointRich(
  blockEl: HTMLElement,
  blockModel: C.Descendant | undefined,
  relPath: C.Path,
  offset: number,
  preferAfter: boolean
): readonly [Node, number] | null {
  const desc = Q.descendDomPath(blockEl, blockModel, relPath, false);
  const box = Q.getContentContainer(desc?.dom ?? blockEl);
  const idx = relPath.at(-1) ?? 0;
  if (desc && C.isElementNode(desc.model)) {
    const slicePt = decoOps?.toDOM(box, desc.model, idx, offset, preferAfter);
    if (slicePt) return slicePt;
    const g = textGroups(desc.dom, desc.model).find((x) =>
      x.indices.includes(idx)
    );
    if (g?.nodes.length) {
      const i = g.indices.indexOf(idx);
      const [t, loc] = mapOffset(
        g.lengths,
        g.nodes,
        i,
        DT.clampOffset(offset, g.lengths[i]),
        !preferAfter && (offset > 0 || !i)
      );
      const text = g.nodes[t];
      return [
        text,
        domTextLength(text) ? Math.min(loc, text.length) : text.length,
      ];
    }
    const ch = desc.model.children;
    const leaf = ch[idx];
    if (leaf && C.isTextNode(leaf) && !leaf.text && ch.some(C.isElementNode)) {
      let before = 0;
      for (let i = 0; i < idx; i += 1) if (C.isElementNode(ch[i])) before += 1;
      const ref = Q.collectDirectChildElements(box, desc.dom)[
        Math.max(0, before - 1)
      ];
      if (ref?.parentNode) {
        return (
          DT.resolveTextHostPoint(
            before ? ref.nextSibling : ref.previousSibling,
            offset
          ) ?? [
            ref.parentNode,
            DT.childIndex(ref.parentNode, ref) + (before ? 1 : 0),
          ]
        );
      }
    }
  }
  if (!desc?.model) {
    const own = Q.collectOwnLeafTextNodes(box);
    const text = own[idx] ?? own[0];
    if (text) return [text, Math.min(offset, text.length)];
  }
  return DT.resolveContainerPoint(box, offset);
}
