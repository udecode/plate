import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../core';
import {
  childIndex,
  clampOffset,
  isTextHost,
  isTextDOM,
  isZeroWidth,
  isWidgetHost,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  ATTR_WIDGET_CONTENT,
  ATTR_DECORATED_CONTENT,
  getAttr,
  hasAttr,
  isElDom,
  isDecorationChrome,
  resolveTextHostPoint,
  resolveContainerPoint,
  collectTextNodesInSubtree,
} from '../dom-tree';
import {
  findFirstLeafPath,
  findLastLeafPoint,
  findEnclosingBlockEl,
} from '../input-helpers';
import {
  collectDirectChildElements,
  collectOwnLeafTextNodes,
  descendDomPath,
  getContentContainer,
  isSelfHostWrapper,
} from '../reconciler';

export const decoratedPoints =
  /*#__PURE__*/
  new WeakMap<
    HTMLElement,
    {
      fromDOM: typeof import('./decorated-points').resolveDecoratedDOMPoint;
      toDOM: (
        container: HTMLElement,
        path: Path,
        offset: number,
        after: boolean
      ) => readonly [Node, number] | null;
    }
  >();

export function findDecoratedContentContainer(
  parent: HTMLElement
): HTMLElement | null {
  if (getAttr(parent, ATTR_DECORATED_CONTENT) === 'true') return parent;
  for (const child of parent.children) {
    if (
      isWidgetHost(child) &&
      getAttr(child, ATTR_DECORATED_CONTENT) !== 'true'
    ) {
      continue;
    }
    const found = findDecoratedContentContainer(child as HTMLElement);
    if (found) return found;
  }
  return null;
}

function elementIndex(children: readonly Descendant[], ordinal: number) {
  let rem = ordinal;
  for (let i = 0; i < children.length; i += 1) {
    if (isElementNode(children[i])) {
      if (rem === 0) return i;
      rem -= 1;
    }
  }
  return -1;
}

export const isElOrWidgetDom = (el: Element): boolean =>
  isElDom(el) ||
  isWidgetHost(el) ||
  getAttr(el, 'data-editor-hidden-slot') === 'true';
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
        const el = findEnclosingBlockEl(editable, kids[i], hintIdx);
        const idx = el?.__edBlockIdx;
        const b = typeof idx === 'number' ? getBlock(idx) : null;
        if (b && typeof idx === 'number') return findLastLeafPoint(b, [idx]);
      }
    }
    return null;
  }
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const decorated = decoratedPoints
    .get(blockEl)
    ?.fromDOM(editable, node, offset);
  if (decorated) return decorated;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;

  if (node === blockEl.__edTextNode) {
    const maxOff =
      isElementNode(blockNode) && isTextNode(blockNode.children[0])
        ? blockNode.children[0].text.length
        : blockEl.__edTextNode.data.length;
    return {
      offset: clampOffset(offset, maxOff),
      path: [blockIdx, 0],
    };
  }

  const resolveElementChain = (
    startEl: HTMLElement | null
  ): { domEl: HTMLElement; model: Descendant; path: number[] } | null => {
    if (!startEl || !isElementNode(blockNode)) return null;
    const chain: HTMLElement[] = [];
    const blockContentContainer = getContentContainer(blockEl);
    const stopEl =
      blockContentContainer !== blockEl &&
      !hasAttr(blockContentContainer, ATTR_WIDGET_CONTENT)
        ? blockContentContainer
        : null;
    let cur: HTMLElement | null = startEl;
    while (cur && cur !== blockEl && cur !== stopEl) {
      const logicalParent: HTMLElement | null | undefined = (
        cur as { readonly __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent;
      if (logicalParent) {
        cur = logicalParent.contains(cur) ? logicalParent : cur.parentElement;
        continue;
      }
      if (
        getAttr(cur, ATTR_WIDGET_CONTENT) !== 'true' &&
        !hasAttr(cur, 'data-editor-content-slice') &&
        getAttr(cur, ATTR_WIDGET_PORTAL) !== 'true' &&
        isElOrWidgetDom(cur)
      ) {
        const enclosingWidget =
          cur.parentElement?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
          null;
        const isTransparentSelf =
          isSelfHostWrapper(cur, blockEl) ||
          (enclosingWidget !== null &&
            enclosingWidget !== cur &&
            blockEl.contains(enclosingWidget) &&
            isSelfHostWrapper(cur, enclosingWidget));
        if (!isTransparentSelf) chain.push(cur);
      }
      cur = cur.parentElement;
    }
    chain.reverse();
    let curModel: Descendant = blockNode;
    let curDom: HTMLElement = blockEl;
    const resolvedPath: number[] = [blockIdx];
    for (const targetEl of chain) {
      if (!isElementNode(curModel)) return null;
      let ordinal = collectDirectChildElements(
        getContentContainer(curDom),
        curDom
      ).indexOf(targetEl);
      if (ordinal < 0) {
        const portal = curDom.querySelector<HTMLElement>(
          `:scope > [${ATTR_WIDGET_PORTAL}]`
        );
        if (portal) {
          ordinal = collectDirectChildElements(portal, curDom).indexOf(
            targetEl
          );
        }
      }
      const childIdx = elementIndex(curModel.children, ordinal);
      if (childIdx === -1) return null;
      resolvedPath.push(childIdx);
      curModel = curModel.children[childIdx];
      curDom = targetEl;
    }
    return { domEl: curDom, model: curModel, path: resolvedPath };
  };

  const trailingText = (
    container: NonNullable<ReturnType<typeof resolveElementChain>>,
    count: number
  ): Point | null => {
    if (!isElementNode(container.model) || !count) return null;
    const { children } = container.model;
    const index = elementIndex(children, count - 1) + 1;
    return index && isTextNode(children[index])
      ? { offset: 0, path: [...container.path, index] }
      : null;
  };

  const inlineCount = (parent: Node, limit: number) => {
    let count = 0;
    for (let i = 0; i < limit; i++) {
      const child = parent.childNodes[i];
      if (child.nodeType === 1 && isElOrWidgetDom(child as Element)) count += 1;
    }
    return count;
  };

  const firstLeaf = (m: ElementNode, p: Path): Point => ({
    offset: 0,
    path: findFirstLeafPath(m.children, p),
  });
  const boundary = (
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement
  )?.closest<HTMLElement>('[data-editor-dom-coverage-boundary]');
  if (boundary && editable.contains(boundary)) {
    const edge = getAttr(boundary, 'data-editor-dom-coverage-edge');
    const owner = resolveElementChain(
      edge === 'owner'
        ? boundary
        : edge === 'anchor'
          ? boundary.querySelector<HTMLElement>(
              '[data-editor-hidden-slot="true"]'
            )
          : null
    );
    if (owner && isElementNode(owner.model)) {
      return firstLeaf(owner.model, owner.path);
    }
  }
  if (isTextDOM(node)) {
    const owner = resolveElementChain(node.parentElement);
    if (owner && isElementNode(owner.model)) {
      for (const group of textGroups(owner.domEl, owner.model)) {
        const index = group.nodes.indexOf(node);
        if (index === -1) continue;
        if (!group.indices.length) break;
        const [i, local] = mapOffset(
          group.nodes,
          group.lengths,
          index,
          offset,
          offset > 0 || !index
        );
        return {
          offset: clampOffset(local, group.lengths[i]),
          path: [...owner.path, group.indices[i]],
        };
      }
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
      const owner = resolveElementChain(el);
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
          if (hasAttr(lastEl, 'data-editor-dom-coverage-boundary')) {
            return recurse(last, 0);
          }
          if (isElOrWidgetDom(lastEl)) {
            const point = afterInline(kids.length);
            if (point) return point;
          }
          const resolvedLast = resolveElementChain(lastEl);
          if (resolvedLast && isElementNode(resolvedLast.model)) {
            return findLastLeafPoint(resolvedLast.model, resolvedLast.path);
          }
          if (isElementNode(blockNode)) {
            return findLastLeafPoint(blockNode, [blockIdx]);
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
          const betweenInlines = afterInline(offset);
          if (betweenInlines) return betweenInlines;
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
      const resolved = resolveElementChain(el);
      if (resolved && isElementNode(resolved.model)) {
        const root = getContentContainer(resolved.domEl);
        let direct: Node | null = el;
        while (direct && direct.parentNode !== root) direct = direct.parentNode;
        const point = direct
          ? trailingText(resolved, inlineCount(root, childIndex(root, direct)))
          : null;
        return point ?? firstLeaf(resolved.model, resolved.path);
      }
    }
  }

  return {
    offset: 0,
    path: findFirstLeafPath(
      isElementNode(blockNode) ? blockNode.children : [blockNode],
      [blockIdx]
    ),
  };
}

function textLength(node: Text | number) {
  if (typeof node === 'number') return node;
  return node.parentElement && isZeroWidth(node.parentElement)
    ? 0
    : node.length;
}

function mapOffset(
  from: ReadonlyArray<Text | number>,
  to: ReadonlyArray<Text | number>,
  index: number,
  offset: number,
  preferLeft: boolean
): [number, number] {
  if (from.length === to.length) return [index, offset];
  let local = offset;
  for (let i = 0; i < index; i++) local += textLength(from[i]);
  let target = 0;
  while (target + 1 < to.length) {
    const length = textLength(to[target]);
    if (local < length || (local === length && preferLeft)) break;
    local -= length;
    target += 1;
  }
  return [target, local];
}

// Inline elements separate text runs. Decorations can split one model leaf
// across DOM nodes, and native editing can join adjacent text nodes.
function textGroups(host: HTMLElement, model: ElementNode) {
  const container = getContentContainer(host);
  const segments: globalThis.Text[][] = [[]];
  collectTextNodesInSubtree(container, segments[0], segments);
  const groups = segments.map((nodes) => ({
    nodes,
    indices: [] as number[],
    lengths: [] as number[],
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
  const mapping = decoratedPoints.get(blockEl);
  if (mapping) {
    const point = mapping.toDOM(
      findDecoratedContentContainer(blockEl) ?? blockEl,
      relPath,
      offset,
      preferAfterBoundary
    );
    if (point) return point;
  }
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  const finalContainer = getContentContainer(descended?.dom ?? blockEl);
  const index = relPath.at(-1) ?? 0;
  if (descended && isElementNode(descended.model)) {
    const groups = textGroups(descended.dom, descended.model);
    const group = groups.find((g) => g.indices.includes(index));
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
        textLength(text) ? Math.min(local, text.length) : text.length,
      ];
    }
    const model = descended.model.children;
    const leaf = model[index];
    if (leaf && isTextNode(leaf) && !leaf.text && model.some(isElementNode)) {
      const before = model.slice(0, index).filter(isElementNode).length;
      const ref = collectDirectChildElements(finalContainer, descended.dom)[
        Math.max(0, before - 1)
      ];
      if (ref?.parentNode) {
        const point = resolveTextHostPoint(
          before ? ref.nextSibling : ref.previousSibling,
          offset
        );
        if (point) return point;
        return [
          ref.parentNode,
          childIndex(ref.parentNode, ref) + (before ? 1 : 0),
        ];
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
