import * as C from '../core';
import { orderRangePoints as orderPts } from '../core/tx-delete';
import * as DT from './dom-tree';
import { codePointStep } from './input-helpers';
import * as PT from './input/points';
import { wordDeleteOffset } from './motion';
import { descendDomPath, getContentContainer } from './render/dom-queries';

const DECO_INLINE_SEL = `[${DT.ATTR_LEAF_SLICE}],[${DT.ATTR_DECORATION_REPLACE}],[${DT.ATTR_DECORATION_WIDGET}]`;

const textHostAt = (
  container: HTMLElement,
  children: readonly C.Descendant[],
  index: number
) => leafHostsIn(container)[textOrdinalForChildIndex(children, index)];

function leafHostsIn(container: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const walk = (el: HTMLElement) => {
    for (const ch of el.children as Iterable<HTMLElement>) {
      if (DT.isTextHost(ch)) out.push(ch);
      else if (!PT.isElOrWidgetDom(ch)) walk(ch);
    }
  };
  walk(container);
  return out;
}

function textChildIndexAtOrdinal(
  children: readonly C.Descendant[],
  ordinal: number
): number {
  for (let i = 0, rem = ordinal; i < children.length; i += 1) {
    if (!C.isElementNode(children[i])) {
      if (rem === 0) return i;
      rem -= 1;
    }
  }
  return -1;
}

function textOrdinalForChildIndex(
  children: readonly C.Descendant[],
  childIdx: number
): number {
  let ord = 0;
  for (let i = 0; i < childIdx && i < children.length; i += 1) {
    if (!C.isElementNode(children[i])) ord += 1;
  }
  return ord;
}

const numAttr = (el: Element, name: string): number => {
  const raw = DT.getAttr(el, name);
  const v = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(v) ? v : -1;
};

const attrRange = (
  el: Element,
  kind: 'replace' | 'slice'
): readonly [number, number] => [
  numAttr(el, `data-editor-${kind}-start`),
  numAttr(el, `data-editor-${kind}-end`),
];

function textOffsetInSubtree(
  container: HTMLElement,
  target: globalThis.Text,
  offset: number,
  zeroForEmpty: boolean
): number | null {
  const texts: globalThis.Text[] = [];
  DT.collectTextNodesInSubtree(container, texts);
  let acc = 0;
  for (const t of texts) {
    if (t === target) {
      return acc + (zeroForEmpty && !PT.domTextLength(t) ? 0 : offset);
    }
    acc += PT.domTextLength(t);
  }
  return null;
}

function domPointInSubtree(
  container: HTMLElement,
  localOffset: number,
  preferAfter: boolean,
  emptyToLength = false
): readonly [Node, number] | null {
  const texts: globalThis.Text[] = [];
  DT.collectTextNodesInSubtree(container, texts);
  if (!texts.length) return null;
  let rem = localOffset;
  for (let i = 0; i < texts.length; i += 1) {
    const t = texts[i];
    const len = PT.domTextLength(t);
    if (
      rem < len ||
      (rem === len && (!preferAfter || i === texts.length - 1))
    ) {
      return [t, emptyToLength && !len ? t.length : Math.min(rem, t.length)];
    }
    rem -= len;
  }
  const last = texts.at(-1);
  return last ? [last, last.length] : null;
}

function resolveSlicePartOffset(part: Element, atEnd: boolean): number {
  const buf = numAttr(part, 'data-editor-slice-offset');
  if (buf >= 0) return buf;
  if (DT.hasAttr(part, DT.ATTR_LEAF_SLICE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-slice-end' : 'data-editor-slice-start'
    );
  }
  if (DT.hasAttr(part, DT.ATTR_DECORATION_REPLACE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-replace-end' : 'data-editor-replace-start'
    );
  }
  if (DT.hasAttr(part, DT.ATTR_DECORATION_WIDGET)) {
    return numAttr(part, 'data-editor-widget-offset');
  }
  if (DT.hasAttr(part, 'data-live-markdown-cell')) {
    const kids = part.childNodes;
    for (
      let i = atEnd ? kids.length - 1 : 0;
      atEnd ? i >= 0 : i < kids.length;
      i += atEnd ? -1 : 1
    ) {
      const ch = kids[i];
      if (ch.nodeType === 1) {
        const v = resolveSlicePartOffset(ch as Element, atEnd);
        if (v >= 0) return v;
      }
    }
  }
  return DT.isZeroWidth(part) ? 0 : -1;
}

const isCellWrap = (node: Node): node is Element =>
  node.nodeType === 1 &&
  DT.hasAttr(node as Element, 'data-live-markdown-cell') &&
  !DT.hasAttr(node as Element, DT.ATTR_DECORATION_WIDGET);

function collectLeafParts(host: HTMLElement): ChildNode[] {
  const out: ChildNode[] = [];
  for (const ch of host.childNodes) {
    if (isCellWrap(ch)) out.push(...ch.childNodes);
    else out.push(ch);
  }
  return out;
}

function domBoundaryPoint(
  el: Element,
  after: boolean,
  fallbackHost: HTMLElement
): readonly [Node, number] {
  const parent = el.parentNode ?? fallbackHost;
  const idx = DT.childIndex(parent, el);
  return [parent, after ? idx + 1 : idx];
}

function fromSliceHost(
  host: HTMLElement,
  node: Node,
  offset: number
): number | null {
  if (node === host || (isCellWrap(node) && host.contains(node))) {
    const kids = node.childNodes;
    if (!kids.length) return 0;
    const at = offset < kids.length ? kids[offset] : null;
    if (at?.nodeType === 1) {
      const v = resolveSlicePartOffset(at as Element, false);
      if (v >= 0) return v;
    }
    const prev = offset > 0 ? kids[Math.min(offset, kids.length) - 1] : null;
    const pv =
      prev?.nodeType === 1 ? resolveSlicePartOffset(prev as Element, true) : -1;
    return Math.max(pv, 0);
  }
  const part = DT.elOf(node)?.closest<HTMLElement>(DECO_INLINE_SEL);
  if (!part || !host.contains(part)) return null;
  if (DT.hasAttr(part, DT.ATTR_LEAF_SLICE)) {
    const [start, end] = attrRange(part, 'slice');
    if (start < 0 || end < 0) return null;
    return DT.isTextDOM(node)
      ? Math.max(
          start,
          Math.min(
            end,
            start + (textOffsetInSubtree(part, node, offset, false) ?? offset)
          )
        )
      : offset > 0
        ? end
        : start;
  }
  const v = resolveSlicePartOffset(part, offset > 0);
  return v >= 0 ? v : null;
}

function toSliceHost(
  host: HTMLElement,
  offset: number,
  preferAfter: boolean
): readonly [Node, number] | null {
  const kids = collectLeafParts(host);
  let fallback: readonly [Node, number] | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  const noteFallback = (dist: number, pt: readonly [Node, number]) => {
    if (dist < bestDist) {
      bestDist = dist;
      fallback = pt;
    }
  };
  const isSliceAt = (n: ChildNode | undefined, start: number) =>
    Boolean(
      n?.nodeType === 1 &&
      DT.hasAttr(n as Element, DT.ATTR_LEAF_SLICE) &&
      numAttr(n as Element, 'data-editor-slice-start') === start
    );
  for (let i = 0; i < kids.length; i += 1) {
    const ch = kids[i];
    if (ch.nodeType !== 1) continue;
    const el = ch as HTMLElement;
    const bufSide = DT.getAttr(el, 'data-editor-deco-buffer');
    if (bufSide) {
      const bo = numAttr(el, 'data-editor-slice-offset');
      if (bo >= 0) {
        const pt = domBoundaryPoint(el, bufSide === 'after', host);
        if (
          offset === bo &&
          !(preferAfter && bufSide === 'before' && isSliceAt(kids[i + 1], bo))
        ) {
          return pt;
        }
        noteFallback(Math.abs(offset - bo), pt);
      }
      continue;
    }
    if (DT.hasAttr(el, DT.ATTR_LEAF_SLICE)) {
      const [s, e] = attrRange(el, 'slice');
      if (s < 0 || e < 0) continue;
      const pointAtLocal = (local: number): readonly [Node, number] =>
        domPointInSubtree(el, local, preferAfter) ?? [el, 0];
      if (offset >= s && offset <= e) {
        if (preferAfter && offset === e) {
          let hasLater = false;
          for (let j = i + 1; j < kids.length && !hasLater; j += 1) {
            hasLater = isSliceAt(kids[j], e);
          }
          if (hasLater) continue;
        }
        return pointAtLocal(offset - s);
      }
      noteFallback(
        offset < s ? s - offset : offset - e,
        pointAtLocal(offset < s ? 0 : e - s)
      );
      continue;
    }
    if (DT.hasAttr(el, DT.ATTR_DECORATION_REPLACE)) {
      const [rs, re] = attrRange(el, 'replace');
      if (rs >= 0 && re >= 0) {
        noteFallback(
          offset < rs ? rs - offset : offset > re ? offset - re : 0,
          domBoundaryPoint(el, offset > rs, host)
        );
      }
      continue;
    }
    if (DT.isZeroWidth(el)) {
      const zwPt = DT.resolveTextHostPoint(el, 0);
      if (zwPt) return zwPt;
    }
  }
  return fallback ?? [host, 0];
}

const inlineSlicePointOps: Pick<PT.InlineDecoOps, 'fromDOM' | 'toDOM'> = {
  fromDOM(blockEl, node, offset, resolveChain) {
    const directTextHost = DT.elOf(node)?.closest<HTMLElement>(
      '[data-editor-node="text"]'
    );
    if (!directTextHost || !blockEl.contains(directTextHost)) return null;
    const owner = resolveChain(directTextHost.parentElement);
    if (!owner) return null;
    const ord = leafHostsIn(getContentContainer(owner.domEl)).indexOf(
      directTextHost
    );
    const childIdx =
      ord !== -1 ? textChildIndexAtOrdinal(owner.model.children, ord) : -1;
    const leaf = childIdx >= 0 ? owner.model.children[childIdx] : null;
    if (!leaf || !C.isTextNode(leaf)) return null;
    const resolved = directTextHost.querySelector(DECO_INLINE_SEL)
      ? fromSliceHost(directTextHost, node, offset)
      : DT.isTextDOM(node)
        ? textOffsetInSubtree(directTextHost, node, offset, true)
        : null;
    return resolved !== null
      ? {
          offset: DT.clampOffset(resolved, leaf.text.length),
          path: [...owner.path, childIdx],
        }
      : null;
  },
  toDOM(container, model, index, offset, preferAfter) {
    const targetLeaf = model.children[index];
    if (!targetLeaf || !C.isTextNode(targetLeaf)) return null;
    const textHost = textHostAt(container, model.children, index);
    if (!textHost) return null;
    const clamped = DT.clampOffset(offset, targetLeaf.text.length);
    if (textHost.querySelector(DECO_INLINE_SEL)) {
      const slicePt = toSliceHost(textHost, clamped, preferAfter);
      if (slicePt) return slicePt;
    }
    return domPointInSubtree(textHost, clamped, preferAfter, true);
  },
};

type ReplaceInterval = {
  readonly atomic: boolean;
  readonly end: number;
  readonly start: number;
};

function readReplaceIntervals(
  blockEl: HTMLElement | null,
  blockModel: C.Descendant | null,
  path: C.Path
): {
  readonly intervals: readonly ReplaceInterval[];
  readonly text: string;
} | null {
  if (!blockEl || !blockModel || path.length < 2) return null;
  const relPath = path.slice(1);
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  if (!descended || !C.isElementNode(descended.model)) return null;
  const index = relPath.at(-1) ?? 0;
  const leaf = descended.model.children[index];
  if (!leaf || !C.isTextNode(leaf)) return null;
  const textHost = textHostAt(
    getContentContainer(descended.dom),
    descended.model.children,
    index
  );
  const els = textHost?.querySelectorAll<HTMLElement>(
    `[${DT.ATTR_DECORATION_REPLACE}="true"]`
  );
  if (!els?.length) return null;
  const intervals: ReplaceInterval[] = [];
  for (const el of els) {
    const [start, end] = attrRange(el, 'replace');
    if (start >= 0 && end > start) {
      intervals.push({
        atomic: DT.getAttr(el, 'data-editor-replace-atomic') !== 'false',
        end,
        start,
      });
    }
  }
  return intervals.length ? { intervals, text: leaf.text } : null;
}

function clampAtomicWordTarget(
  text: string,
  offset: number,
  forward: boolean,
  intervals: readonly ReplaceInterval[]
): number {
  let target = wordDeleteOffset(text, offset, forward);
  for (const iv of intervals) {
    if (iv.atomic && target > iv.start && target < iv.end) {
      target = forward ? iv.end : iv.start;
    }
  }
  return target;
}

const findAtomicBoundary = (
  intervals: readonly ReplaceInterval[],
  offset: number,
  forward: boolean
) =>
  intervals.find(
    (iv) =>
      iv.atomic &&
      (forward
        ? offset >= iv.start && offset < iv.end
        : offset > iv.start && offset <= iv.end)
  );

export const inlineDecoOpsImpl: PT.InlineDecoOps = {
  ...inlineSlicePointOps,
  del(getBlockEl, getBlock, sel, forward, word) {
    const readAt = (path: C.Path) =>
      readReplaceIntervals(getBlockEl(path[0]), getBlock(path[0]), path);
    if (
      !C.pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset
    ) {
      const [from, to] = orderPts(sel.anchor, sel.focus);
      const expandEdge = (pt: C.Point, isEnd: boolean) => {
        const hit = readAt(pt.path)?.intervals.find(
          (iv) => iv.atomic && pt.offset > iv.start && pt.offset < iv.end
        );
        return hit
          ? { offset: isEnd ? hit.end : hit.start, path: pt.path }
          : pt;
      };
      const [nextFrom, nextTo] = [
        expandEdge(from, false),
        expandEdge(to, true),
      ];
      return nextFrom !== from || nextTo !== to
        ? { anchor: nextFrom, focus: nextTo, kind: 'text' }
        : null;
    }
    const p = sel.focus;
    const data = readAt(p.path);
    if (!data) return null;
    if (word) {
      const target = clampAtomicWordTarget(
        data.text,
        p.offset,
        forward,
        data.intervals
      );
      if (target === p.offset) return null;
      const tPt = { offset: target, path: p.path };
      return {
        anchor: forward ? p : tPt,
        focus: forward ? tPt : p,
        kind: 'text',
      };
    }
    const iv = findAtomicBoundary(data.intervals, p.offset, forward);
    return iv
      ? {
          anchor: { offset: iv.start, path: p.path },
          focus: { offset: iv.end, path: p.path },
          kind: 'text',
        }
      : null;
  },
  slice(node) {
    const sl = node?.parentElement?.closest<HTMLElement>(
      `[${DT.ATTR_LEAF_SLICE}]`
    );
    if (!sl) return null;
    const [s, e] = attrRange(sl, 'slice');
    return [Math.max(s, 0), e >= 0 ? e : undefined];
  },
  step(blockEl, blockModel, p, forward, word) {
    const data = readReplaceIntervals(blockEl, blockModel, p.path);
    if (!data) return null;
    if (word) {
      const target = clampAtomicWordTarget(
        data.text,
        p.offset,
        forward,
        data.intervals
      );
      return target === p.offset ? null : { offset: target, path: p.path };
    }
    const atomic = findAtomicBoundary(data.intervals, p.offset, forward);
    if (atomic) {
      return { offset: forward ? atomic.end : atomic.start, path: p.path };
    }
    const nonAtomic = data.intervals.find(
      (iv) =>
        !iv.atomic &&
        p.offset >= iv.start &&
        p.offset <= iv.end &&
        (forward ? p.offset < data.text.length : p.offset > 0)
    );
    if (!nonAtomic) return null;
    const step = codePointStep(data.text, p.offset, forward);
    return { offset: p.offset + (forward ? step : -step), path: p.path };
  },
};
