import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../core';
import {
  clampOffset,
  isTextHost,
  isTextDOM,
  isZeroWidth,
  isWidgetHost,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  ATTR_WIDGET_CONTENT,
  ATTR_DECORATED_CONTENT,
  ATTR_DECORATED_BLOCK,
  ATTR_DECORATION_WIDGET,
  ATTR_DECORATION_REPLACE,
  ATTR_LEAF_SLICE,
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
  descendDomPath,
  getContentContainer,
  resolveLeafTextNode,
  isSelfHostWrapper,
} from '../reconciler';

const ATTR_LEAF_REL_PATH = 'data-editor-leaf-rel-path';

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

const toDecoratedDOMPoint = (
  decoratedRoot: HTMLElement,
  relPath: Path,
  offset: number,
  preferAfterBoundary = false
): readonly [Node, number] | null => {
  const relKey = relPath.join(',');
  const slices = Array.from(
    decoratedRoot.querySelectorAll<HTMLElement>(`[${ATTR_LEAF_SLICE}]`)
  ).filter((el) => (el.getAttribute(ATTR_LEAF_REL_PATH) ?? '0') === relKey);
  let bestFallback: readonly [Node, number] | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < slices.length; i += 1) {
    const sliceEl = slices[i];
    const bounds = parseSliceRange(sliceEl.getAttribute(ATTR_LEAF_SLICE));
    if (!bounds) continue;
    const [start, end] = bounds;
    const tn = sliceEl.ownerDocument
      .createTreeWalker(sliceEl, NodeFilter.SHOW_TEXT)
      .nextNode() as Text | null;
    if (offset >= start && offset <= end) {
      if (preferAfterBoundary && offset === end && i + 1 < slices.length) {
        const nextBounds = parseSliceRange(
          slices[i + 1].getAttribute(ATTR_LEAF_SLICE)
        );
        if (nextBounds && nextBounds[0] === end) continue;
      }
      return tn ? [tn, clampOffset(offset - start, tn.length)] : [sliceEl, 0];
    }
    const dist = offset < start ? start - offset : offset - end;
    if (dist < bestDist) {
      bestDist = dist;
      const clamped = offset < start ? 0 : tn ? tn.data.length : 0;
      bestFallback = tn ? [tn, clamped] : [sliceEl, 0];
    }
  }
  return bestFallback;
};

/** Maps an offset inside a decorated leaf slice back to its model point. */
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
  const index = findEnclosingBlockEl(editable, decoratedRoot)?.__edBlockIdx;
  if (index === undefined) return null;
  const target =
    node === decoratedRoot
      ? decoratedRoot.childNodes[
          Math.min(offset, decoratedRoot.childNodes.length - 1)
        ]
      : startEl;
  if (!target || target.nodeType !== 1) return null;
  const part = (target as HTMLElement).closest<HTMLElement>(
    `[${ATTR_LEAF_SLICE}],[${ATTR_DECORATION_REPLACE}],[${ATTR_DECORATION_WIDGET}]`
  );
  if (!part || !decoratedRoot.contains(part)) return null;
  const path = [index, ...parseRelPath(getAttr(part, ATTR_LEAF_REL_PATH))];
  const end =
    node === decoratedRoot ? offset >= node.childNodes.length : offset > 0;
  const range = parseSliceRange(getAttr(part, ATTR_LEAF_SLICE));
  if (range) {
    const [a, b] = range;
    return {
      path,
      offset:
        node.nodeType === 3
          ? Math.max(a, Math.min(b, a + offset))
          : end
            ? b
            : a,
    };
  }
  const value = Number(
    getAttr(
      part,
      hasAttr(part, ATTR_DECORATION_WIDGET)
        ? 'data-editor-decoration-offset'
        : end
          ? 'data-editor-replace-end'
          : 'data-editor-replace-start'
    )
  );
  return Number.isFinite(value) ? { path, offset: value } : null;
}

function elementIndex(children: readonly Descendant[], ordinal: number) {
  let index = -1;
  return children.findIndex((child) => {
    if (!isElementNode(child)) return false;
    index += 1;
    return index === ordinal;
  });
}

export const isElOrWidgetDom = (el: Element): boolean =>
  isElDom(el) ||
  isWidgetHost(el) ||
  getAttr(el, 'data-editor-hidden-slot') === 'true';
export function fromDOMPointRich(
  editable: HTMLElement,
  getBlock: (index: number) => Descendant | null,
  node: Node,
  offset: number,
  hintIdx: number | undefined,
  h: {
    fromDOMPoint: (
      editable: HTMLElement,
      getBlock: (index: number) => Descendant | null,
      node: Node,
      offset: number,
      hintIdx?: number
    ) => Point | null;
  }
): Point | null {
  const { fromDOMPoint } = h;
  const decoratedPt = resolveDecoratedDOMPoint(editable, node, offset);
  if (decoratedPt) return decoratedPt;
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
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

  const boundary = (
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement
  )?.closest<HTMLElement>('[data-editor-dom-coverage-boundary]');
  if (boundary && editable.contains(boundary)) {
    const edge = getAttr(boundary, 'data-editor-dom-coverage-edge');
    const target =
      edge === 'owner'
        ? boundary
        : edge === 'anchor'
          ? boundary.querySelector<HTMLElement>(
              '[data-editor-hidden-slot="true"]'
            )
          : null;
    const owner = resolveElementChain(target);
    if (owner && isElementNode(owner.model)) {
      return {
        offset: 0,
        path: findFirstLeafPath(owner.model.children, owner.path),
      };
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
        if (direct) {
          const point = trailingText(
            resolved,
            inlineCount(
              root,
              Array.prototype.indexOf.call(root.childNodes, direct)
            )
          );
          if (point) return point;
        }
        return {
          offset: 0,
          path: findFirstLeafPath(resolved.model.children, resolved.path),
        };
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
  const decorated = hasAttr(blockEl, ATTR_DECORATED_BLOCK)
    ? findDecoratedContentContainer(blockEl)
    : blockEl.querySelector(`[${ATTR_LEAF_SLICE}]`) && blockEl;
  if (decorated) {
    const point = toDecoratedDOMPoint(
      decorated,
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
          Array.prototype.indexOf.call(ref.parentNode.childNodes, ref) +
            (before ? 1 : 0),
        ];
      }
    }
  }
  const text = resolveLeafTextNode(blockEl, relPath, blockModel);
  if (text) return [text, Math.min(offset, text.length)];
  if (index > 0) {
    const previous = resolveLeafTextNode(
      blockEl,
      [...relPath.slice(0, -1), index - 1],
      blockModel
    );
    if (previous) return [previous, previous.length];
  }
  return resolveContainerPoint(finalContainer, offset);
}
