import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import {
  resolveInlineReplaceWinners,
  type LeafDecorationSpan,
} from '../html/core-html';
import { applyAttrs, createEmptyZeroWidthSpan } from './create-leaf';
import {
  ATTR_DECORATION_REPLACE,
  ATTR_DECORATION_WIDGET,
  ATTR_LEAF_SLICE,
  childIndex,
  clampOffset,
  collectTextNodesInSubtree,
  elOf,
  getAttr,
  hasAttr,
  isTextDOM,
  isTextHost,
  isZeroWidth,
  resolveTextHostPoint,
} from './dom-tree';
import {
  codePointStep,
  comparePoints,
  findLastLeafPoint,
  firstLeafPoint,
  lineBounds,
} from './input-helpers';
import {
  domTextLength,
  type InlineDecoOps,
  isElOrWidgetDom,
  setDeco,
} from './input/points';
import { wordDeleteOffset } from './motion';
import { descendDomPath, getContentContainer } from './reconciler';
import { collapsedRangeRect, getCaretViewportRect } from './selection-writes';
import type { EditorDomElement } from './types';

export const docsWithInlinePortals = new WeakSet<Document>();

export const orderPts = (a: Point, b: Point): readonly [Point, Point] =>
  comparePoints(a, b) <= 0 ? [a, b] : [b, a];

const commentAttr = /^data-comment(?:-ids?|-active)?$/;
const BLOCK_OR_HIDDEN_DISPLAY_RE = /(?:^|;)\s*display\s*:\s*(?:block|none)\b/i;
const BLANK_GIF =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const DECO_INLINE_SEL = `[${ATTR_LEAF_SLICE}],[${ATTR_DECORATION_REPLACE}],[${ATTR_DECORATION_WIDGET}]`;

const createEdgeBuffer = (
  doc: Document,
  side: 'after' | 'before',
  offset: number
) => {
  const img = doc.createElement('img');
  for (const [k, v] of [
    ['data-editor-deco-buffer', side],
    ['data-editor-slice-offset', String(offset)],
    ['aria-hidden', 'true'],
    ['alt', ''],
  ]) {
    img.setAttribute(k, v);
  }
  img.src = BLANK_GIF;
  img.style.cssText =
    'display:inline;width:0;height:0;vertical-align:top;pointer-events:none';
  return img;
};

const textHostAt = (
  container: HTMLElement,
  children: readonly Descendant[],
  index: number
) => leafHostsIn(container)[textOrdinalForChildIndex(children, index)];

function leafHostsIn(container: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const walk = (el: HTMLElement) => {
    for (const ch of el.children as Iterable<HTMLElement>) {
      if (isTextHost(ch)) out.push(ch);
      else if (!isElOrWidgetDom(ch)) walk(ch);
    }
  };
  walk(container);
  return out;
}

function textChildIndexAtOrdinal(
  children: readonly Descendant[],
  ordinal: number
): number {
  for (let i = 0, rem = ordinal; i < children.length; i += 1) {
    if (!isElementNode(children[i])) {
      if (rem === 0) return i;
      rem -= 1;
    }
  }
  return -1;
}

function textOrdinalForChildIndex(
  children: readonly Descendant[],
  childIdx: number
): number {
  let ord = 0;
  for (let i = 0; i < childIdx && i < children.length; i += 1) {
    if (!isElementNode(children[i])) ord += 1;
  }
  return ord;
}

const numAttr = (el: Element, name: string): number => {
  const raw = getAttr(el, name);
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
  collectTextNodesInSubtree(container, texts);
  let acc = 0;
  for (const t of texts) {
    if (t === target) {
      return acc + (zeroForEmpty && !domTextLength(t) ? 0 : offset);
    }
    acc += domTextLength(t);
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
  collectTextNodesInSubtree(container, texts);
  if (!texts.length) return null;
  let rem = localOffset;
  for (let i = 0; i < texts.length; i += 1) {
    const t = texts[i];
    const len = domTextLength(t);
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
  if (hasAttr(part, ATTR_LEAF_SLICE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-slice-end' : 'data-editor-slice-start'
    );
  }
  if (hasAttr(part, ATTR_DECORATION_REPLACE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-replace-end' : 'data-editor-replace-start'
    );
  }
  if (hasAttr(part, ATTR_DECORATION_WIDGET)) {
    return numAttr(part, 'data-editor-widget-offset');
  }
  if (hasAttr(part, 'data-live-markdown-cell')) {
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
  return isZeroWidth(part) ? 0 : -1;
}

const isCellWrap = (node: Node): node is Element =>
  node.nodeType === 1 &&
  hasAttr(node as Element, 'data-live-markdown-cell') &&
  !hasAttr(node as Element, ATTR_DECORATION_WIDGET);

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
  const idx = childIndex(parent, el);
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
  const part = elOf(node)?.closest<HTMLElement>(DECO_INLINE_SEL);
  if (!part || !host.contains(part)) return null;
  if (hasAttr(part, ATTR_LEAF_SLICE)) {
    const [start, end] = attrRange(part, 'slice');
    if (start < 0 || end < 0) return null;
    return isTextDOM(node)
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
      hasAttr(n as Element, ATTR_LEAF_SLICE) &&
      numAttr(n as Element, 'data-editor-slice-start') === start
    );
  for (let i = 0; i < kids.length; i += 1) {
    const ch = kids[i];
    if (ch.nodeType !== 1) continue;
    const el = ch as HTMLElement;
    const bufSide = getAttr(el, 'data-editor-deco-buffer');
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
    if (hasAttr(el, ATTR_LEAF_SLICE)) {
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
    if (hasAttr(el, ATTR_DECORATION_REPLACE)) {
      const [rs, re] = attrRange(el, 'replace');
      if (rs >= 0 && re >= 0) {
        noteFallback(
          offset < rs ? rs - offset : offset > re ? offset - re : 0,
          domBoundaryPoint(el, offset > rs, host)
        );
      }
      continue;
    }
    if (isZeroWidth(el)) {
      const zwPt = resolveTextHostPoint(el, 0);
      if (zwPt) return zwPt;
    }
  }
  return fallback ?? [host, 0];
}

const inlineSlicePointOps: Pick<InlineDecoOps, 'fromDOM' | 'toDOM'> = {
  fromDOM(blockEl, node, offset, resolveChain) {
    const directTextHost = elOf(node)?.closest<HTMLElement>(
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
    if (!leaf || !isTextNode(leaf)) return null;
    const resolved = directTextHost.querySelector(DECO_INLINE_SEL)
      ? fromSliceHost(directTextHost, node, offset)
      : isTextDOM(node)
        ? textOffsetInSubtree(directTextHost, node, offset, true)
        : null;
    return resolved !== null
      ? {
          offset: clampOffset(resolved, leaf.text.length),
          path: [...owner.path, childIdx],
        }
      : null;
  },
  toDOM(container, model, index, offset, preferAfter) {
    const targetLeaf = model.children[index];
    if (!targetLeaf || !isTextNode(targetLeaf)) return null;
    const textHost = textHostAt(container, model.children, index);
    if (!textHost) return null;
    const clamped = clampOffset(offset, targetLeaf.text.length);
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
  blockModel: Descendant | null,
  path: Path
): {
  readonly intervals: readonly ReplaceInterval[];
  readonly text: string;
} | null {
  if (!blockEl || !blockModel || path.length < 2) return null;
  const relPath = path.slice(1);
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  if (!descended || !isElementNode(descended.model)) return null;
  const index = relPath.at(-1) ?? 0;
  const leaf = descended.model.children[index];
  if (!leaf || !isTextNode(leaf)) return null;
  const textHost = textHostAt(
    getContentContainer(descended.dom),
    descended.model.children,
    index
  );
  const els = textHost?.querySelectorAll<HTMLElement>(
    `[${ATTR_DECORATION_REPLACE}="true"]`
  );
  if (!els?.length) return null;
  const intervals: ReplaceInterval[] = [];
  for (const el of els) {
    const [start, end] = attrRange(el, 'replace');
    if (start >= 0 && end > start) {
      intervals.push({
        atomic: getAttr(el, 'data-editor-replace-atomic') !== 'false',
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

const inlineDecoOpsImpl: InlineDecoOps = {
  ...inlineSlicePointOps,
  del(getBlockEl, getBlock, sel, forward, word) {
    const readAt = (path: Path) =>
      readReplaceIntervals(getBlockEl(path[0]), getBlock(path[0]), path);
    if (
      !pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset
    ) {
      const [from, to] = orderPts(sel.anchor, sel.focus);
      const expandEdge = (pt: Point, isEnd: boolean) => {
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
      `[${ATTR_LEAF_SLICE}]`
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
  vertEntry(el, p, forward, blk, get, getBlockEl, toDOM, hitPoint) {
    const curIdx = p.path[0];
    const nextIdx = curIdx + (forward ? 1 : -1);
    const curBlock = blk(curIdx);
    const nextBlock = blk(nextIdx);
    const nextEl = nextBlock ? getBlockEl(nextIdx) : null;
    if (
      !isElementNode(curBlock) ||
      !isElementNode(nextBlock) ||
      (!nextEl?.matches('pre,code') &&
        !nextEl?.querySelector('[data-editor-decoration="true"],pre,code'))
    ) {
      return null;
    }
    const edge = (node: typeof curBlock, idx: number, end: boolean): Point =>
      end
        ? findLastLeafPoint(node, [idx])
        : firstLeafPoint(node.children, [idx]);
    const { path } = edge(nextBlock, nextIdx, !forward);
    const leaf = get(path);
    if (!isTextNode(leaf) || !leaf.text.includes('\n')) return null;
    const doc = el.ownerDocument;
    const rect = (pt: Point) => {
      const dp = toDOM(pt);
      return dp && collapsedRangeRect(doc, dp[0], dp[1]);
    };
    const caret = getCaretViewportRect(el) ?? rect(p);
    const ce = rect(edge(curBlock, curIdx, forward));
    if (
      !caret ||
      (ce && (forward ? caret.bottom < ce.top - 2 : caret.top > ce.bottom + 2))
    ) {
      return null;
    }
    const [start, end] = lineBounds(leaf.text, forward ? 0 : leaf.text.length);
    const sr = rect({ offset: start, path });
    if (!sr || caret.left <= sr.left + 1) return { offset: start, path };
    const er = end > start ? rect({ offset: end, path }) : sr;
    if (er && caret.left >= er.right - 1) return { offset: end, path };
    const hit = hitPoint(caret.left, (sr.top + sr.bottom) / 2);
    return {
      offset:
        hit && pathEquals(hit.path, path)
          ? Math.max(start, Math.min(end, hit.offset))
          : start,
      path,
    };
  },
};

function createInlineDecoHost(
  doc: Document,
  span: LeafDecorationSpan,
  key: string,
  extraSemantic: Record<string, string | undefined>
): EditorDomElement {
  const el = doc.createElement('span') as EditorDomElement;
  const semantic: Record<string, string | undefined> = {
    contenteditable: 'false',
    'data-editor-decoration': 'true',
    'data-editor-decoration-key': key,
    ...extraSemantic,
  };
  if (typeof span.render === 'function') {
    semantic['data-editor-decoration-portal'] = 'true';
    semantic['data-foreign-surface'] = 'foreign-widget';
    el.__edKey = key;
    el.__edDr = span.render;
    docsWithInlinePortals.add(doc);
  }
  applyAttrs(el, { attrs: span.attrs, className: span.className }, semantic);
  return el;
}

export function renderDecoratedLeaf(
  doc: Document,
  text: string,
  spans: readonly LeafDecorationSpan[],
  ids: Set<string>,
  emptyBlock = false
): DocumentFragment {
  setDeco(inlineDecoOpsImpl);
  const frag = doc.createDocumentFragment();
  const markSpans: LeafDecorationSpan[] = [];
  const rawReplaces: Array<{
    readonly end: number;
    readonly key: string;
    readonly span: LeafDecorationSpan;
    readonly start: number;
  }> = [];
  const rawWidgets: Array<{
    readonly key: string;
    readonly offset: number;
    readonly side: number;
    readonly span: LeafDecorationSpan;
  }> = [];
  const clampRange = (span: LeafDecorationSpan) =>
    [
      clampOffset(Math.min(span.anchorOffset, span.focusOffset), text.length),
      clampOffset(Math.max(span.anchorOffset, span.focusOffset), text.length),
    ] as const;
  let autoKey = 0;
  for (const span of spans) {
    if (span.kind === 'replace') {
      const [start, end] = clampRange(span);
      if (end > start) {
        rawReplaces.push({
          end,
          key: span.key ?? `ir-${start}-${end}-${(autoKey += 1)}`,
          span,
          start,
        });
      }
    } else if (span.kind === 'widget') {
      const offset = clampOffset(span.anchorOffset, text.length);
      rawWidgets.push({
        key: span.key ?? `iw-${offset}-${(autoKey += 1)}`,
        offset,
        side: typeof span.side === 'number' ? span.side : 1,
        span,
      });
    } else {
      markSpans.push(span);
    }
  }

  const replaces = resolveInlineReplaceWinners(rawReplaces);
  const hasInlineItems = replaces.length > 0 || rawWidgets.length > 0;
  const widgets = hasInlineItems
    ? rawWidgets
        .filter(
          (w) =>
            !replaces.some(
              (r) =>
                (w.offset > r.start && w.offset < r.end) ||
                (w.offset === r.start && w.side > 0) ||
                (w.offset === r.end && w.side < 0)
            )
        )
        .sort((a, b) => a.offset - b.offset || a.side - b.side)
    : [];

  const createWidgetHost = (w: (typeof widgets)[number]) =>
    createInlineDecoHost(doc, w.span, w.key, {
      'data-editor-decoration-side': String(w.side),
      'data-editor-decoration-widget': 'true',
      'data-editor-widget-offset': String(w.offset),
    });

  const createReplaceHost = (r: (typeof replaces)[number]) =>
    createInlineDecoHost(doc, r.span, r.key, {
      'data-editor-decoration-replace': 'true',
      'data-editor-replace-atomic': r.span.atomic === false ? 'false' : 'true',
      'data-editor-replace-end': String(r.end),
      'data-editor-replace-start': String(r.start),
    });

  if (!text) {
    for (const w of widgets) if (w.side < 0) frag.append(createWidgetHost(w));
    frag.append(createEmptyZeroWidthSpan(doc, emptyBlock));
    for (const w of widgets) if (w.side >= 0) frag.append(createWidgetHost(w));
    return frag;
  }

  const markRanges = markSpans
    .flatMap((span, order) => {
      const [start, end] = clampRange(span);
      if (end <= start) return [];
      const comments =
        span.attrs?.['data-comment-id']?.split(/\s+/).filter(Boolean) ?? [];
      for (const id of comments) ids.add(id);
      return [{ comments, end, order, span, start }];
    })
    .sort((a, b) => a.start - b.start);

  const emitMarkSegment = (
    segStart: number,
    segEnd: number,
    annotateSlice: boolean
  ) => {
    if (segEnd <= segStart) return;
    const cuts = new Set([segStart, segEnd]);
    for (const r of markRanges) {
      if (r.end > segStart && r.start < segEnd) {
        cuts.add(Math.max(segStart, r.start));
        cuts.add(Math.min(segEnd, r.end));
      }
    }
    let start = segStart;
    for (const end of [...cuts].sort((a, b) => a - b)) {
      if (end <= start) continue;
      const active = markRanges
        .filter((r) => r.start <= start && r.end >= end)
        .sort((a, b) => a.order - b.order);
      const layers = new Map<
        string,
        {
          attrs: Record<string, string | undefined>;
          classes: string[];
          semantic: Record<string, string | undefined>;
        }
      >();
      for (const { comments, span } of active) {
        for (const id of comments.length ? comments : ['']) {
          const layer = getOrInit(layers, id, () => ({
            attrs: {},
            classes: [],
            semantic: id
              ? {
                  'data-comment': 'true',
                  'data-comment-id': id,
                  'data-editor-decoration': 'true',
                }
              : { 'data-editor-decoration': 'true' },
          }));
          if (span.className) layer.classes.push(span.className);
          for (const [key, value] of Object.entries(span.attrs ?? {})) {
            if (value === undefined) continue;
            if (id && commentAttr.test(key)) {
              if (
                key === 'data-comment-active' &&
                (value === 'true' || value === '')
              ) {
                layer.semantic[key] = 'true';
              }
            } else if (
              commentAttr.test(key) ||
              /^data-(editor-(node$|inactive-selection$|authored-)|authored(-|$))/.test(
                key
              )
            ) {
              const prev = layer.semantic[key];
              layer.semantic[key] =
                !id &&
                prev &&
                /^data-(editor-authored-(kind|groups|author|change)|authored-changes)$/.test(
                  key
                )
                  ? [
                      ...new Set(`${prev} ${value}`.split(' ').filter(Boolean)),
                    ].join(' ')
                  : value;
            } else {
              layer.attrs[key] = value;
            }
          }
        }
      }
      let chunk: Node = doc.createTextNode(text.slice(start, end));
      const wrap = (id: string) => {
        const layer = layers.get(id);
        if (!layer) return;
        const span = doc.createElement('span');
        applyAttrs(
          span,
          { attrs: layer.attrs, className: layer.classes.join(' ') },
          layer.semantic
        );
        span.append(chunk);
        chunk = span;
      };
      wrap('');
      for (const id of [...layers.keys()].reverse()) if (id) wrap(id);
      if (annotateSlice) {
        const sliceEl =
          chunk.nodeType === 1
            ? (chunk as HTMLElement)
            : doc.createElement('span');
        if (sliceEl !== chunk) sliceEl.append(chunk);
        sliceEl.setAttribute('data-editor-leaf-slice', 'true');
        sliceEl.setAttribute('data-editor-slice-start', String(start));
        sliceEl.setAttribute('data-editor-slice-end', String(end));
        chunk = sliceEl;
      }
      frag.append(chunk);
      start = end;
    }
  };

  const groupTableCells = (sourceFrag: DocumentFragment): DocumentFragment => {
    const cellSpans = markRanges.filter(
      (r) => r.span.attrs?.['data-live-markdown-cell'] !== undefined
    );
    if (!cellSpans.length) return sourceFrag;
    const grouped = doc.createDocumentFragment();
    const cellsByKey = new Map<string, HTMLElement>();
    for (const child of [...sourceFrag.childNodes]) {
      let cellKey: string | undefined;
      let cellAlign: string | null = null;
      if (child.nodeType === 1) {
        const el = child as HTMLElement;
        const directCell = getAttr(el, 'data-live-markdown-cell');
        if (directCell !== null) {
          cellKey = directCell;
          cellAlign = el.getAttribute('data-live-markdown-align');
          el.removeAttribute('data-live-markdown-cell');
          if (cellAlign) el.removeAttribute('data-live-markdown-align');
          if (getAttr(el, 'data-live-markdown') === 'table-cell') {
            el.removeAttribute('data-live-markdown');
          }
        } else {
          const s =
            getAttr(el, 'data-editor-slice-start') ??
            getAttr(el, 'data-editor-replace-start');
          const e =
            getAttr(el, 'data-editor-slice-end') ??
            getAttr(el, 'data-editor-replace-end');
          if (s !== null && e !== null) {
            const hit = cellSpans.find(
              (c) => Number(s) >= c.start && Number(e) <= c.end
            );
            cellKey = hit?.span.attrs?.['data-live-markdown-cell'];
            cellAlign = hit?.span.attrs?.['data-live-markdown-align'] ?? null;
          }
        }
      }
      if (cellKey === undefined) {
        grouped.append(child);
        continue;
      }
      const cellEl = getOrInit(cellsByKey, cellKey, () => {
        const span = doc.createElement('span');
        span.setAttribute('data-editor-decoration', 'true');
        span.setAttribute('data-live-markdown', 'table-cell');
        span.setAttribute('data-live-markdown-cell', cellKey);
        if (cellAlign) span.setAttribute('data-live-markdown-align', cellAlign);
        grouped.append(span);
        return span;
      });
      cellEl.append(child);
    }
    return grouped;
  };

  if (!hasInlineItems) {
    emitMarkSegment(0, text.length, false);
    return groupTableCells(frag);
  }

  const widgetsByOffset = new Map<number, Array<(typeof widgets)[number]>>();
  for (const w of widgets) {
    getOrInit(widgetsByOffset, w.offset, () => []).push(w);
  }
  const emitWidgetsAt = (offset: number, pred: (side: number) => boolean) => {
    for (const w of widgetsByOffset.get(offset) ?? []) {
      if (pred(w.side)) frag.append(createWidgetHost(w));
    }
  };
  const emitGapWithWidgets = (gapStart: number, gapEnd: number) => {
    if (gapEnd <= gapStart) return;
    const cuts = new Set([gapStart, gapEnd]);
    for (const w of widgets) {
      if (w.offset > gapStart && w.offset < gapEnd) cuts.add(w.offset);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      if (i > 0) emitWidgetsAt(sorted[i], () => true);
      emitMarkSegment(sorted[i], sorted[i + 1], true);
    }
  };

  let cursor = 0;
  let prevWasReplace = false;
  for (const r of replaces) {
    if (r.start > cursor) {
      if (cursor === 0) emitWidgetsAt(0, () => true);
      emitGapWithWidgets(cursor, r.start);
      prevWasReplace = false;
    }
    emitWidgetsAt(r.start, (side) =>
      cursor === 0 && r.start === 0 ? true : side < 0
    );
    const blockOrHidden = BLOCK_OR_HIDDEN_DISPLAY_RE.test(
      r.span.attrs?.style ?? ''
    );
    if (!blockOrHidden && (r.start === 0 || prevWasReplace)) {
      frag.append(createEdgeBuffer(doc, 'before', r.start));
    }
    frag.append(createReplaceHost(r));
    if (!blockOrHidden && r.end === text.length) {
      frag.append(createEdgeBuffer(doc, 'after', r.end));
    }
    emitWidgetsAt(r.end, (side) => (r.end === text.length ? true : side >= 0));
    cursor = r.end;
    prevWasReplace = true;
  }
  if (cursor < text.length) {
    if (cursor === 0) emitWidgetsAt(0, () => true);
    emitGapWithWidgets(cursor, text.length);
    emitWidgetsAt(text.length, () => true);
  }
  return groupTableCells(frag);
}
