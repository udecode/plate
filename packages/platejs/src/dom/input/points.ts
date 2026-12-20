import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isProtectedEditorAttr,
  isTextNode,
  type Path,
  type Point,
  resolveSanitizedAttrs,
  sanitizeTag,
  type TextNode,
  VOID_TAGS,
} from '../../core';
import {
  ATTR_NODE,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  ATTR_WIDGET_CONTENT,
  ATTR_DECORATED_BLOCK,
  ATTR_DECORATION_WIDGET,
  ATTR_DECORATION_REPLACE,
  ATTR_LEAF_SLICE,
  ATTR_FOREIGN,
  getAttr,
  hasAttr,
  isElDom,
  getDirectEditorElements,
  isReparentedCellContent,
  isEditorElementHost,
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
  getContentContainer,
  resolveLeafTextNode,
  isSelfHostWrapper,
} from '../reconciler';
import type { EditorDomElement } from '../types';
import type { InputHandlers } from './handler-types';

const resolveCoverageBoundaryDomPoint: InputHandlers['resolveCoverageBoundaryDomPoint'] =
  (editable, node, resolveElementChain) => {
    const boundaryStartEl =
      node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    const coverageBoundaryEl = boundaryStartEl?.closest<HTMLElement>(
      '[data-editor-dom-coverage-boundary]'
    );
    if (!coverageBoundaryEl || !editable.contains(coverageBoundaryEl)) {
      return null;
    }
    const edge = coverageBoundaryEl.getAttribute(
      'data-editor-dom-coverage-edge'
    );
    if (edge === 'anchor') {
      const firstHiddenSlot = coverageBoundaryEl.querySelector<HTMLElement>(
        '[data-editor-hidden-slot="true"]'
      );
      if (firstHiddenSlot) {
        const resolvedHidden = resolveElementChain(firstHiddenSlot);
        if (resolvedHidden && isElementNode(resolvedHidden.model)) {
          return {
            offset: 0,
            path: findFirstLeafPath(
              resolvedHidden.model.children,
              resolvedHidden.path
            ),
          };
        }
      }
    } else if (edge === 'owner') {
      const resolvedOwner = resolveElementChain(coverageBoundaryEl);
      if (resolvedOwner && isElementNode(resolvedOwner.model)) {
        return {
          offset: 0,
          path: findFirstLeafPath(
            resolvedOwner.model.children,
            resolvedOwner.path
          ),
        };
      }
    }
    return null;
  };

const ATTR_DECORATED_CONTENT_R = 'data-editor-decorated-content';
const ATTR_LEAF_SLICE_R = 'data-editor-leaf-slice';
const ATTR_LEAF_REL_PATH_R = 'data-editor-leaf-rel-path';

function parseSliceRangeR(
  raw: string | null
): readonly [number, number] | null {
  if (!raw) return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const start = Number(raw.slice(0, colon));
  const end = Number(raw.slice(colon + 1));
  return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
}

function parseRelPathR(raw: string | null): Path {
  if (!raw) return [0];
  const parts = raw.split(',').map(Number);
  return parts.length > 0 && parts.every(Number.isFinite) ? parts : [0];
}

function findFirstTextNodeR(node: Node): globalThis.Text | null {
  if (node.nodeType === 3) return node as globalThis.Text;
  for (const child of node.childNodes as unknown as Iterable<Node>) {
    const found = findFirstTextNodeR(child);
    if (found) return found;
  }
  return null;
}

export const findDecoratedContentContainer: InputHandlers['findDecoratedContentContainer'] =
  (parent) => {
    if (parent.getAttribute(ATTR_DECORATED_CONTENT_R) === 'true') return parent;
    const walk = (el: HTMLElement): HTMLElement | null => {
      for (const sub of el.children as unknown as Iterable<HTMLElement>) {
        if (sub.getAttribute(ATTR_DECORATED_CONTENT_R) === 'true') return sub;
        if (
          sub.hasAttribute('data-widget-key') ||
          sub.getAttribute('data-editor-widget') === 'element'
        ) {
          continue;
        }
        const nested = walk(sub);
        if (nested) return nested;
      }
      return null;
    };
    return walk(parent);
  };

const toDecoratedDOMPoint: InputHandlers['toDecoratedDOMPoint'] = (
  decoratedRoot,
  relPath,
  offset,
  preferAfterBoundary = false
) => {
  const relKey = relPath.join(',');
  const slices = Array.from(
    decoratedRoot.querySelectorAll<HTMLElement>(`[${ATTR_LEAF_SLICE_R}]`)
  ).filter((el) => (el.getAttribute(ATTR_LEAF_REL_PATH_R) ?? '0') === relKey);
  if (slices.length === 0) return null;
  let bestFallback: readonly [Node, number] | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < slices.length; i += 1) {
    const sliceEl = slices[i];
    const bounds = parseSliceRangeR(sliceEl.getAttribute(ATTR_LEAF_SLICE_R));
    if (!bounds) continue;
    const [start, end] = bounds;
    const tn = findFirstTextNodeR(sliceEl);
    if (offset >= start && offset <= end) {
      if (preferAfterBoundary && offset === end && i + 1 < slices.length) {
        const nextBounds = parseSliceRangeR(
          slices[i + 1].getAttribute(ATTR_LEAF_SLICE_R)
        );
        if (nextBounds && nextBounds[0] === end) continue;
      }
      return tn
        ? [tn, Math.max(0, Math.min(offset - start, tn.data.length))]
        : [sliceEl, 0];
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

export const resolveDecoratedDOMPoint: InputHandlers['resolveDecoratedDOMPoint'] =
  (editable, node, offset) => {
    if (!node || !editable.contains(node)) return null;
    const startEl =
      node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    if (!startEl) return null;
    const decoratedRoot = startEl.closest<HTMLElement>(
      `[${ATTR_DECORATED_CONTENT_R}="true"]`
    );
    if (!decoratedRoot || !editable.contains(decoratedRoot)) return null;
    let blockEl: HTMLElement | null = decoratedRoot;
    while (blockEl && blockEl.parentElement !== editable) {
      blockEl = blockEl.parentElement;
    }
    if (!blockEl) return null;
    let blockIdx = (blockEl as EditorDomElement).__edBlockIdx;
    if (
      typeof blockIdx !== 'number' ||
      editable.children[blockIdx] !== blockEl
    ) {
      blockIdx = Array.prototype.indexOf.call(editable.children, blockEl);
      if (blockIdx < 0) return null;
      (blockEl as EditorDomElement).__edBlockIdx = blockIdx;
    }
    const sliceEl = startEl.closest<HTMLElement>(`[${ATTR_LEAF_SLICE_R}]`);
    if (sliceEl && decoratedRoot.contains(sliceEl)) {
      const bounds = parseSliceRangeR(sliceEl.getAttribute(ATTR_LEAF_SLICE_R));
      if (bounds) {
        const [start, end] = bounds;
        const relPath = parseRelPathR(
          sliceEl.getAttribute(ATTR_LEAF_REL_PATH_R)
        );
        const localOff =
          node.nodeType === 3
            ? Math.max(0, offset)
            : offset > 0
              ? end - start
              : 0;
        return {
          offset: Math.max(start, Math.min(end, start + localOff)),
          path: [blockIdx, ...relPath],
        };
      }
    }
    const replaceEl = startEl.closest<HTMLElement>(
      `[${ATTR_DECORATION_REPLACE}="true"]`
    );
    if (replaceEl && decoratedRoot.contains(replaceEl)) {
      const rStart = Number(
        replaceEl.getAttribute('data-editor-replace-start')
      );
      const rEnd = Number(replaceEl.getAttribute('data-editor-replace-end'));
      if (Number.isFinite(rStart) && Number.isFinite(rEnd)) {
        return {
          offset: offset > 0 ? rEnd : rStart,
          path: [
            blockIdx,
            ...parseRelPathR(replaceEl.getAttribute(ATTR_LEAF_REL_PATH_R)),
          ],
        };
      }
    }
    const widgetEl = startEl.closest<HTMLElement>(
      `[${ATTR_DECORATION_WIDGET}="true"]`
    );
    if (widgetEl && decoratedRoot.contains(widgetEl)) {
      const wOff = Number(
        widgetEl.getAttribute('data-editor-decoration-offset')
      );
      if (Number.isFinite(wOff)) {
        return {
          offset: wOff,
          path: [
            blockIdx,
            ...parseRelPathR(widgetEl.getAttribute(ATTR_LEAF_REL_PATH_R)),
          ],
        };
      }
    }
    if (node === decoratedRoot) {
      const kids = decoratedRoot.childNodes;
      const target =
        offset < kids.length
          ? kids.item(offset)
          : kids.length > 0
            ? kids.item(kids.length - 1)
            : null;
      if (target instanceof HTMLElement) {
        const bounds = parseSliceRangeR(target.getAttribute(ATTR_LEAF_SLICE_R));
        if (bounds) {
          return {
            offset: offset >= kids.length ? bounds[1] : bounds[0],
            path: [
              blockIdx,
              ...parseRelPathR(target.getAttribute(ATTR_LEAF_REL_PATH_R)),
            ],
          };
        }
        const rStart = Number(target.getAttribute('data-editor-replace-start'));
        const rEnd = Number(target.getAttribute('data-editor-replace-end'));
        if (Number.isFinite(rStart) && Number.isFinite(rEnd)) {
          return {
            offset: offset >= kids.length ? rEnd : rStart,
            path: [
              blockIdx,
              ...parseRelPathR(target.getAttribute(ATTR_LEAF_REL_PATH_R)),
            ],
          };
        }
      }
    }
    return null;
  };

export const wrappersMatchDom: InputHandlers['wrappersMatchDom'] = (
  domEl,
  rawWrappers
) => {
  const validWrappers = Array.isArray(rawWrappers)
    ? rawWrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
    : [];
  if (validWrappers.length > 0 !== domEl.hasAttribute('data-dom-wrappers')) {
    return false;
  }
  let cur: HTMLElement = domEl;
  for (let i = 0; i < validWrappers.length; i += 1) {
    let child: HTMLElement | null = null;
    for (const candidate of cur.children as unknown as Iterable<HTMLElement>) {
      if (
        candidate.hasAttribute('data-foreign-surface') ||
        candidate.hasAttribute('data-table-overlay') ||
        candidate.hasAttribute('data-editor-root-chrome-ignore') ||
        candidate.getAttribute('data-editor-decoration-widget') === 'true'
      ) {
        continue;
      }
      if (child !== null) return false;
      child = candidate;
    }
    const w = validWrappers[i];
    if (
      !child ||
      child.getAttribute('data-editor-node') === 'element' ||
      child.hasAttribute('data-widget-key') ||
      child.getAttribute('data-editor-widget') === 'element' ||
      child.tagName !== sanitizeTag(w.tag, 'div').toUpperCase() ||
      (i === validWrappers.length - 1) !==
        (child.getAttribute('data-dom-content') === 'true')
    ) {
      return false;
    }
    const resolved = resolveSanitizedAttrs(w.attrs, w.className, w.style);
    const ignorePassiveTableRuntimeStyle =
      resolved.style === '' &&
      child.tagName === 'TABLE' &&
      child.getAttribute('data-table-passive') === 'true';
    if (
      (child.className || '') !== resolved.className ||
      (!ignorePassiveTableRuntimeStyle &&
        (child.getAttribute('style') ?? '') !== resolved.style)
    ) {
      return false;
    }
    let matchedSpecAttrCount = 0;
    for (const attr of Array.from(child.attributes)) {
      const lower = attr.name.toLowerCase();
      if (
        lower === 'class' ||
        lower === 'style' ||
        isProtectedEditorAttr(lower)
      ) {
        continue;
      }
      const specEntry = resolved.attrs.get(lower);
      if (specEntry !== undefined) {
        if (specEntry.value !== attr.value) return false;
        matchedSpecAttrCount += 1;
        continue;
      }
      if (lower === 'dir' || lower.startsWith('data-table-')) continue;
      return false;
    }
    if (matchedSpecAttrCount !== resolved.attrs.size) return false;
    cur = child;
  }
  return true;
};

export const patchMixedInlineRefreshRich: InputHandlers['patchMixedInlineRefreshRich'] =
  (
    container,
    directEls,
    isChrome,
    lastNonEmptyIdx,
    newNode,
    patchEl,
    path,
    pushLeaf,
    reconcileSlice
  ) => {
    const modelElems: Array<{
      readonly child: ElementNode;
      readonly index: number;
    }> = [];
    const modelSegments: Array<
      Array<{ readonly index: number; readonly leaf: TextNode }>
    > = [[]];
    for (let i = 0; i < newNode.children.length; i += 1) {
      const ch = newNode.children[i];
      if (isElementNode(ch)) {
        modelElems.push({ child: ch, index: i });
        modelSegments.push([]);
      } else {
        modelSegments.at(-1)?.push({ index: i, leaf: ch });
      }
    }
    if (
      directEls.length !== modelElems.length ||
      !directEls.every((el) => el.parentNode === container)
    ) {
      return false;
    }
    const patchedEls = modelElems.map((m, k) =>
      patchEl(directEls[k], m.child, [...path, m.index])
    );
    for (let s = 0; s < modelSegments.length; s += 1) {
      const segLeaves = modelSegments[s];
      const prevEl = s > 0 ? patchedEls[s - 1] : null;
      const nextEl = s < patchedEls.length ? patchedEls[s] : null;
      const segDom: ChildNode[] = [];
      for (
        let cur: ChildNode | null = prevEl
          ? prevEl.nextSibling
          : container.firstChild;
        cur && cur !== nextEl;
        cur = cur.nextSibling
      ) {
        if (cur.nodeType === 3 || (cur.nodeType === 1 && !isChrome(cur))) {
          segDom.push(cur);
        }
      }
      const createdNodes: Node[] = [];
      for (let j = 0; j < segLeaves.length; j += 1) {
        const { index, leaf } = segLeaves[j];
        pushLeaf(
          createdNodes,
          leaf,
          [...path, index],
          j > 0 ? segLeaves[j - 1].leaf : undefined,
          index === lastNonEmptyIdx
        );
      }
      reconcileSlice(segDom, createdNodes, nextEl);
    }
    return true;
  };

export const isElOrWidgetDom = (el: Element): boolean =>
  isElDom(el) ||
  hasAttr(el, ATTR_WIDGET_KEY) ||
  getAttr(el, 'data-editor-widget') === 'element' ||
  getAttr(el, 'data-editor-hidden-slot') === 'true';
export const fromDOMPointRich: InputHandlers['fromDOMPointRich'] = (
  editable,
  getBlock,
  node,
  offset,
  hintIdx,
  h
) => {
  const { fromDOMPoint } = h;
  const decoratedPt = resolveDecoratedDOMPoint(editable, node, offset);
  if (decoratedPt) return decoratedPt;
  const blockEl = findEnclosingBlockEl(editable, node, hintIdx);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (!blockNode) return null;

  if (blockEl.__edTextNode && node === blockEl.__edTextNode) {
    const maxOff =
      isElementNode(blockNode) && isTextNode(blockNode.children[0])
        ? blockNode.children[0].text.length
        : blockEl.__edTextNode.data.length;
    return {
      offset: Math.max(0, Math.min(offset, maxOff)),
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
      let ordinal = -1;
      let seen = 0;
      const scan = (parent: HTMLElement): boolean => {
        for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
          if (
            hasAttr(ch, ATTR_WIDGET_PORTAL) ||
            hasAttr(ch, 'data-editor-root') ||
            isDecorationChrome(ch)
          ) {
            continue;
          }
          if (isReparentedCellContent(ch) || isSelfHostWrapper(ch, curDom)) {
            if (scan(ch)) return true;
            continue;
          }
          if (isElOrWidgetDom(ch)) {
            if (ch === targetEl) {
              ordinal = seen;
              return true;
            }
            seen += 1;
          } else if (scan(ch)) {
            return true;
          }
        }
        return false;
      };
      scan(getContentContainer(curDom));
      if (
        ordinal < 0 &&
        (hasAttr(curDom, ATTR_WIDGET_KEY) ||
          getAttr(curDom, 'data-editor-widget') === 'element')
      ) {
        for (const ch of curDom.children as unknown as Iterable<HTMLElement>) {
          if (getAttr(ch, ATTR_WIDGET_PORTAL) === 'true') {
            seen = 0;
            if (scan(ch)) break;
          }
        }
      }
      if (ordinal < 0) return null;
      let elemSeen = 0;
      let childIdx = -1;
      for (let i = 0; i < curModel.children.length; i += 1) {
        if (isElementNode(curModel.children[i])) {
          if (elemSeen === ordinal) {
            childIdx = i;
            break;
          }
          elemSeen += 1;
        }
      }
      if (childIdx < 0) return null;
      resolvedPath.push(childIdx);
      curModel = curModel.children[childIdx];
      curDom = targetEl;
    }
    return { domEl: curDom, model: curModel, path: resolvedPath };
  };

  const resolveTrailingTextAfterInline = (
    container: { domEl: HTMLElement; model: Descendant; path: number[] } | null,
    elemBefore: number
  ): Point | null => {
    if (!container || !isElementNode(container.model) || elemBefore <= 0) {
      return null;
    }
    let seen = 0;
    for (let i = 0; i < container.model.children.length; i += 1) {
      if (!isElementNode(container.model.children[i])) continue;
      if (seen === elemBefore - 1) {
        const nextChild = container.model.children[i + 1];
        return nextChild && isTextNode(nextChild)
          ? { offset: 0, path: [...container.path, i + 1] }
          : null;
      }
      seen += 1;
    }
    return null;
  };

  const countPrecedingInlineElements = (
    target: Node,
    contentRoot: HTMLElement
  ): number => {
    let direct: Node | null = target;
    while (direct && direct.parentNode !== contentRoot) {
      direct = direct.parentNode;
    }
    if (!direct) return 0;
    let count = 0;
    for (let sib = direct.previousSibling; sib; sib = sib.previousSibling) {
      if (sib.nodeType === 1 && isElOrWidgetDom(sib as Element)) {
        count += 1;
      }
    }
    return count;
  };

  const covPt = resolveCoverageBoundaryDomPoint(
    editable,
    node,
    resolveElementChain
  );
  if (covPt) return covPt;

  if (node.nodeType === 3) {
    const container = resolveElementChain(node.parentElement);
    if (container && isElementNode(container.model)) {
      const contentRoot = getContentContainer(container.domEl);
      if (node.parentElement?.hasAttribute('data-editor-zero-width')) {
        const elemBefore = countPrecedingInlineElements(node, contentRoot);
        let seenElems = 0;
        const segLeafIndices: number[] = [];
        for (let i = 0; i < container.model.children.length; i += 1) {
          const ch = container.model.children[i];
          if (isElementNode(ch)) seenElems += 1;
          else if (seenElems === elemBefore) segLeafIndices.push(i);
        }
        if (segLeafIndices.length >= 1) {
          const modelChildren = container.model.children;
          const emptyIdx =
            segLeafIndices.length > 1
              ? segLeafIndices.find((leafIdx) => {
                  const ch = modelChildren[leafIdx];
                  return isTextNode(ch) && ch.text.length === 0;
                })
              : undefined;
          return {
            offset: 0,
            path: [...container.path, emptyIdx ?? segLeafIndices[0]],
          };
        }
      }
      const ownTextNodes = collectOwnLeafTextNodes(container.domEl).filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      const idx = ownTextNodes.indexOf(node as globalThis.Text);
      if (idx !== -1) {
        let nonEmptyCount = 0;
        for (const ch of container.model.children) {
          if (isTextNode(ch) && ch.text.length > 0) nonEmptyCount += 1;
        }
        if (ownTextNodes.length !== nonEmptyCount && nonEmptyCount > 0) {
          let totalCharOffset = Math.max(0, offset);
          for (let i = 0; i < idx; i += 1) {
            totalCharOffset += ownTextNodes[i].data.length;
          }
          let rem = totalCharOffset;
          let lastLeafIdx = -1;
          let seenNonEmpty = 0;
          for (let i = 0; i < container.model.children.length; i += 1) {
            const ch = container.model.children[i];
            if (isTextNode(ch) && ch.text.length > 0) {
              seenNonEmpty += 1;
              lastLeafIdx = i;
              if (
                rem < ch.text.length ||
                (rem === ch.text.length &&
                  (offset > 0 || idx === 0 || seenNonEmpty === nonEmptyCount))
              ) {
                return { offset: rem, path: [...container.path, i] };
              }
              rem -= ch.text.length;
            }
          }
          if (lastLeafIdx >= 0) {
            const lastCh = container.model.children[lastLeafIdx];
            return {
              offset: isTextNode(lastCh) ? lastCh.text.length : 0,
              path: [...container.path, lastLeafIdx],
            };
          }
        }
        let leafSeen = 0;
        for (let i = 0; i < container.model.children.length; i += 1) {
          const ch = container.model.children[i];
          if (isTextNode(ch) && ch.text.length > 0) {
            if (leafSeen === idx) {
              return {
                offset: Math.max(0, Math.min(offset, ch.text.length)),
                path: [...container.path, i],
              };
            }
            leafSeen += 1;
          }
        }
        const afterInline = resolveTrailingTextAfterInline(
          container,
          countPrecedingInlineElements(node, contentRoot)
        );
        if (afterInline) return afterInline;
      }
    }
  }

  if (node.nodeType === 1) {
    const el = node as HTMLElement;
    const kids = el.childNodes;
    const recurse = (n: Node, off: number) =>
      fromDOMPoint(editable, getBlock, n, off, blockIdx);
    if (
      hasAttr(el, 'data-editor-zero-width') &&
      el.firstChild?.nodeType === 3
    ) {
      return recurse(
        el.firstChild,
        offset > 0 ? (el.firstChild as globalThis.Text).data.length : 0
      );
    }
    const resolveContainerBoundaryAfterInline = (
      childOffset: number
    ): Point | null => {
      let elemBefore = 0;
      const limit = Math.min(childOffset, kids.length);
      for (let i = 0; i < limit; i += 1) {
        const kid = kids[i];
        if (kid.nodeType === 1 && isElOrWidgetDom(kid as Element)) {
          elemBefore += 1;
        }
      }
      if (elemBefore === 0) return null;
      const container =
        el === blockEl
          ? isElementNode(blockNode)
            ? { domEl: blockEl, model: blockNode, path: [blockIdx] }
            : null
          : resolveElementChain(el);
      return resolveTrailingTextAfterInline(container, elemBefore);
    };
    if (offset > 0 && kids.length > 0) {
      if (offset >= kids.length) {
        const last = el.lastChild;
        if (last?.nodeType === 3) {
          return recurse(last, (last as globalThis.Text).data.length);
        }
        if (last?.nodeType === 1 && (last as HTMLElement).tagName !== 'BR') {
          const lastEl = last as HTMLElement;
          if (
            hasAttr(lastEl, 'data-editor-zero-width') &&
            lastEl.firstChild?.nodeType === 3
          ) {
            return recurse(
              lastEl.firstChild,
              (lastEl.firstChild as globalThis.Text).data.length
            );
          }
          if (getAttr(lastEl, ATTR_NODE) === 'text' && lastEl.lastChild) {
            return recurse(lastEl, lastEl.childNodes.length);
          }
          if (hasAttr(lastEl, 'data-editor-dom-coverage-boundary')) {
            return recurse(last, 0);
          }
          if (isElOrWidgetDom(lastEl)) {
            const afterInline = resolveContainerBoundaryAfterInline(
              kids.length
            );
            if (afterInline) return afterInline;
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
        if (prev?.nodeType === 3) {
          return recurse(prev, (prev as globalThis.Text).data.length);
        }
        if (
          prev?.nodeType === 1 &&
          isElOrWidgetDom(prev as Element) &&
          at.nodeType === 1 &&
          isElOrWidgetDom(at as Element)
        ) {
          const betweenInlines = resolveContainerBoundaryAfterInline(offset);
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
        const afterInline = resolveTrailingTextAfterInline(
          resolved,
          countPrecedingInlineElements(el, getContentContainer(resolved.domEl))
        );
        if (afterInline) return afterInline;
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
};

function collectDomTextSegments(container: HTMLElement): globalThis.Text[][] {
  const segments: globalThis.Text[][] = [[]];
  const visit = (parent: HTMLElement) => {
    for (const child of parent.childNodes as unknown as Iterable<Node>) {
      if (child.nodeType === 3) {
        segments.at(-1)?.push(child as globalThis.Text);
      } else if (child.nodeType === 1) {
        const el = child as HTMLElement;
        if (
          hasAttr(el, ATTR_WIDGET_PORTAL) ||
          hasAttr(el, 'data-editor-root') ||
          isDecorationChrome(el)
        ) {
          continue;
        }
        if (isReparentedCellContent(el)) {
          visit(el);
          continue;
        }
        if (isEditorElementHost(el)) {
          segments.push([]);
          continue;
        }
        if (getAttr(el, 'data-editor-void') === 'true') {
          continue;
        }
        const currentSeg = segments.at(-1);
        if (currentSeg) {
          collectTextNodesInSubtree(el, currentSeg);
        }
      }
    }
  };
  visit(container);
  return segments;
}

function walkTextNodesToOffset(
  nodes: readonly globalThis.Text[],
  charOffset: number,
  preferBeforeBoundary: boolean
): readonly [Node, number] | null {
  let rem = charOffset;
  for (let i = 0; i < nodes.length; i += 1) {
    const candidate = nodes[i];
    if (
      rem < candidate.data.length ||
      (rem === candidate.data.length &&
        (i === nodes.length - 1 || preferBeforeBoundary))
    ) {
      return [candidate, Math.max(0, rem)];
    }
    rem -= candidate.data.length;
  }
  const last = nodes.at(-1);
  return last ? [last, last.data.length] : null;
}

export const toDOMPointRich: InputHandlers['toDOMPointRich'] = (
  blockEl,
  blockModel,
  relPath,
  offset,
  preferAfterBoundary,
  descendDomPath
) => {
  const isDecoratedBlock = hasAttr(blockEl, ATTR_DECORATED_BLOCK);
  if (isDecoratedBlock) {
    const decoratedRoot = findDecoratedContentContainer(blockEl);
    const decoratedPt = decoratedRoot
      ? toDecoratedDOMPoint(decoratedRoot, relPath, offset, preferAfterBoundary)
      : null;
    if (decoratedPt) return decoratedPt;
  } else if (blockEl.querySelector(`[${ATTR_LEAF_SLICE}]`)) {
    const decoratedPt = toDecoratedDOMPoint(
      blockEl,
      relPath,
      offset,
      preferAfterBoundary
    );
    if (decoratedPt) return decoratedPt;
  }
  const descendedForDecorated = descendDomPath(
    blockEl,
    blockModel,
    relPath,
    true
  );
  let skipCrossSegmentFallbacks = false;
  if (descendedForDecorated && isElementNode(descendedForDecorated.model)) {
    const contentContainer = getContentContainer(descendedForDecorated.dom);
    const leafIdx = relPath.at(-1) ?? 0;
    const modelChildren = descendedForDecorated.model.children;
    const targetLeaf = modelChildren[leafIdx];

    const modelSegments: Array<
      Array<{ readonly idx: number; readonly len: number }>
    > = [[]];
    let targetSegIdx = -1;
    let targetPosInSeg = -1;
    for (let i = 0; i < modelChildren.length; i += 1) {
      const ch = modelChildren[i];
      if (isElementNode(ch)) {
        modelSegments.push([]);
      } else if (isTextNode(ch)) {
        const seg = modelSegments.at(-1);
        if (!seg) continue;
        if (i === leafIdx) {
          targetSegIdx = modelSegments.length - 1;
          targetPosInSeg = seg.length;
        }
        if (ch.text.length > 0) seg.push({ idx: i, len: ch.text.length });
      }
    }
    const targetModelSeg =
      targetSegIdx >= 0 ? modelSegments[targetSegIdx] : undefined;
    const isEmptyLeafAdjacentToInline = Boolean(
      targetLeaf &&
      isTextNode(targetLeaf) &&
      targetLeaf.text.length === 0 &&
      modelSegments.length > 1 &&
      targetModelSeg?.length === 0
    );
    const domSegments = collectDomTextSegments(contentContainer);
    const rawSegDom =
      targetSegIdx >= 0 && domSegments.length === modelSegments.length
        ? domSegments[targetSegIdx]
        : undefined;
    if (rawSegDom && rawSegDom.length > 0 && targetModelSeg) {
      if (
        targetLeaf &&
        isTextNode(targetLeaf) &&
        targetLeaf.text.length === 0
      ) {
        const zwTn = rawSegDom.find((tn: globalThis.Text) =>
          tn.parentElement?.hasAttribute('data-editor-zero-width')
        );
        if (zwTn) return [zwTn, zwTn.data.length];
      }
      const segDom = rawSegDom.filter(
        (tn: globalThis.Text) =>
          !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      if (targetModelSeg.length > 0 && segDom.length > 0) {
        if (
          targetLeaf &&
          isTextNode(targetLeaf) &&
          targetLeaf.text.length > 0 &&
          segDom.length === targetModelSeg.length
        ) {
          const tn = segDom[targetPosInSeg];
          if (tn) return [tn, Math.max(0, Math.min(offset, tn.data.length))];
        }
        let targetCharOffset = 0;
        for (const entry of targetModelSeg) {
          if (entry.idx < leafIdx) targetCharOffset += entry.len;
          else if (entry.idx === leafIdx) {
            targetCharOffset += Math.max(0, Math.min(offset, entry.len));
            break;
          }
        }
        const hit = walkTextNodesToOffset(
          segDom,
          targetCharOffset,
          !preferAfterBoundary && (offset > 0 || targetPosInSeg === 0)
        );
        if (hit) return hit;
      }
    }

    if (isEmptyLeafAdjacentToInline) {
      skipCrossSegmentFallbacks = true;
    } else {
      const ownTextNodes = collectOwnLeafTextNodes(contentContainer).filter(
        (tn) => !tn.parentElement?.hasAttribute('data-editor-zero-width')
      );
      let nonEmptyLeafCount = 0;
      let targetCharOffset = 0;
      for (let i = 0; i < modelChildren.length; i += 1) {
        const ch = modelChildren[i];
        if (isTextNode(ch) && ch.text.length > 0) {
          if (i < leafIdx) targetCharOffset += ch.text.length;
          else if (i === leafIdx) {
            targetCharOffset += Math.min(offset, ch.text.length);
          }
          nonEmptyLeafCount += 1;
        }
      }
      if (
        ownTextNodes.length !== nonEmptyLeafCount &&
        ownTextNodes.length > 0 &&
        nonEmptyLeafCount > 0
      ) {
        const hit = walkTextNodesToOffset(
          ownTextNodes,
          targetCharOffset,
          !preferAfterBoundary && offset > 0
        );
        if (hit) return hit;
      }
    }
  }
  const leafIdx = relPath.at(-1) ?? 0;
  if (!skipCrossSegmentFallbacks) {
    const tn = resolveLeafTextNode(blockEl, relPath, blockModel);
    if (tn) return [tn, Math.min(offset, tn.data.length)];
    if (leafIdx > 0) {
      const prevTn = resolveLeafTextNode(
        blockEl,
        [...relPath.slice(0, -1), leafIdx - 1],
        blockModel
      );
      if (prevTn) return [prevTn, prevTn.data.length];
    }
  }
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  const finalContainer = getContentContainer(
    descended ? descended.dom : blockEl
  );
  if (descended && isElementNode(descended.model)) {
    const modelChildren = descended.model.children;
    let elemBefore = 0;
    let totalElems = 0;
    for (let i = 0; i < modelChildren.length; i += 1) {
      if (isElementNode(modelChildren[i])) {
        if (i < leafIdx) elemBefore += 1;
        totalElems += 1;
      }
    }
    if (totalElems > 0) {
      const direct = getDirectEditorElements(finalContainer);
      const directEls =
        direct.length > 0
          ? direct
          : collectDirectChildElements(finalContainer, descended.dom);
      const refElDom =
        elemBefore > 0 ? directEls[elemBefore - 1] : directEls[0];
      const elParent = refElDom?.parentNode ?? null;
      if (refElDom && elParent && finalContainer.contains(refElDom)) {
        const resolvedSib = resolveTextHostPoint(
          elemBefore > 0 ? refElDom.nextSibling : refElDom.previousSibling,
          offset
        );
        if (resolvedSib) return resolvedSib;
        const childIdx = Array.prototype.indexOf.call(
          elParent.childNodes,
          refElDom
        );
        if (childIdx >= 0) {
          return [elParent, elemBefore > 0 ? childIdx + 1 : childIdx];
        }
      }
    }
  }
  return resolveContainerPoint(finalContainer, offset);
};

export const ensureMixedEmptyTextSpacersRich: InputHandlers['ensureMixedEmptyTextSpacersRich'] =
  (domEl, modelNode, resolveKey, h) => {
    const {
      createEmptyZeroWidthTextSpan,
      insertBeforeOrAppend,
      isNonLeafChromeNode,
    } = h;
    if (
      !isElementNode(modelNode) ||
      modelNode.children.length <= 1 ||
      hasAttr(domEl, 'data-editor-void') ||
      hasAttr(domEl, ATTR_FOREIGN)
    ) {
      return;
    }
    let hasElement = false;
    let hasEmptyText = false;
    for (const ch of modelNode.children) {
      if (isElementNode(ch)) hasElement = true;
      else if (ch.text.length === 0) hasEmptyText = true;
    }
    const container = getContentContainer(domEl);
    if (hasElement && hasEmptyText) {
      const doc = domEl.ownerDocument;
      const directEls = getDirectEditorElements(container);
      const modelSegments: TextNode[][] = [[]];
      const modelElems: ElementNode[] = [];
      for (const ch of modelNode.children) {
        if (isElementNode(ch)) {
          modelElems.push(ch);
          modelSegments.push([]);
        } else {
          modelSegments.at(-1)?.push(ch);
        }
      }
      if (directEls.length === modelElems.length) {
        for (let segIdx = 0; segIdx < modelSegments.length; segIdx += 1) {
          const segLeaves = modelSegments[segIdx];
          if (!segLeaves.some((l) => l.text.length === 0)) continue;
          const prevEl = segIdx > 0 ? directEls[segIdx - 1] : null;
          const nextEl = segIdx < directEls.length ? directEls[segIdx] : null;
          const segDomNodes: ChildNode[] = [];
          for (
            let cur: ChildNode | null = prevEl
              ? prevEl.nextSibling
              : container.firstChild;
            cur && cur !== nextEl;
            cur = cur.nextSibling
          ) {
            if (cur.nodeType === 3) segDomNodes.push(cur);
            else if (cur.nodeType === 1 && !isNonLeafChromeNode(cur)) {
              segDomNodes.push(cur);
            }
          }
          if (segDomNodes.length === 0) {
            for (const leaf of segLeaves) {
              if (leaf.text.length === 0) {
                insertBeforeOrAppend(
                  container,
                  createEmptyZeroWidthTextSpan(doc, leaf, resolveKey),
                  nextEl
                );
              }
            }
          } else if (segDomNodes.length < segLeaves.length) {
            let domCursor = 0;
            for (const leaf of segLeaves) {
              if (leaf.text.length === 0) {
                const curDom = segDomNodes[domCursor] ?? null;
                const isExistingZw =
                  curDom?.nodeType === 1 &&
                  Boolean(
                    (curDom as HTMLElement).querySelector(
                      '[data-editor-zero-width]'
                    )
                  );
                if (isExistingZw) domCursor += 1;
                else {
                  insertBeforeOrAppend(
                    container,
                    createEmptyZeroWidthTextSpan(doc, leaf, resolveKey),
                    curDom ?? nextEl
                  );
                }
              } else {
                domCursor += 1;
              }
            }
          }
        }
      }
    }
    if (hasElement) {
      const directChildEls = collectDirectChildElements(container, domEl);
      let elemOrd = 0;
      for (const ch of modelNode.children) {
        if (!isElementNode(ch)) continue;
        const childDom = directChildEls[elemOrd];
        elemOrd += 1;
        if (childDom) {
          ensureMixedEmptyTextSpacersRich(childDom, ch, resolveKey, h);
        }
      }
    }
  };
