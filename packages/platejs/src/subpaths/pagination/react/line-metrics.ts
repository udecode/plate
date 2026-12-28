import { setRuntimeStyle } from '../../../dom/dom-tree';
import {
  createUniformLineGrid,
  type FlowLineBox,
} from '../../../pagination/solver';

export const CUT_ATTR = 'data-editor-page-cut';
export const CUT_MEASURING_ATTR = 'data-editor-page-cut-measuring';
export const CHILD_GAP_ATTR = 'data-editor-child-gap';
const CHROME_IGNORE_ATTR = 'data-editor-root-chrome-ignore';
const LINE_TOL_PX = 3;

export type ExclusionCutKind = 'code' | 'li' | 'p';

interface LineLeafOwner {
  readonly childPath: readonly number[];
  readonly contentBottom: number;
  readonly contentTop: number;
  readonly cutKind: ExclusionCutKind | null;
  readonly naturalMarginTop: number;
  readonly pathKey: string;
}

export interface ProbedBlockLines {
  readonly containerPadBottom: number;
  readonly containerPadTop: number;
  readonly lineOwners: readonly LineLeafOwner[];
  readonly lines: readonly FlowLineBox[];
  readonly naturalHeight: number;
}

interface ProbeBlockLineOptions {
  readonly needOffsets?: boolean;
}

function computeChildPath(
  blockEl: HTMLElement,
  leafEl: HTMLElement
): readonly number[] {
  if (leafEl === blockEl) return [];
  const rev: number[] = [];
  let cur: Element | null = leafEl;
  while (cur && cur !== blockEl) {
    const parent: HTMLElement | null = cur.parentElement;
    if (!parent) return [];
    let idx = 0;
    for (
      let sib = parent.firstElementChild;
      sib;
      sib = sib.nextElementSibling
    ) {
      if (sib === cur) break;
      idx += 1;
    }
    rev.push(idx);
    cur = parent;
  }
  return cur === blockEl ? rev.reverse() : [];
}

export function resolveChildPath(
  blockEl: HTMLElement,
  path: readonly number[]
): HTMLElement | null {
  let cur: Element = blockEl;
  for (const idx of path) {
    const child = cur.children[idx];
    if (!child) return null;
    cur = child;
  }
  return cur instanceof HTMLElement ? cur : null;
}

const UNIFORM_INLINE_TAGS = new Set([
  'A',
  'B',
  'CODE',
  'DEL',
  'EM',
  'I',
  'INS',
  'KBD',
  'MARK',
  'S',
  'SMALL',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'U',
]);

function canUseUniformLineGrid(
  blockEl: HTMLElement,
  win: Window | null
): Readonly<{ lineHeight: number }> | null {
  if (!win?.getComputedStyle) return null;
  const tag = blockEl.tagName;
  if (
    tag !== 'P' &&
    tag !== 'DIV' &&
    tag !== 'LI' &&
    tag !== 'PRE' &&
    !(tag.length === 2 && tag.startsWith('H') && tag[1] >= '1' && tag[1] <= '6')
  ) {
    return null;
  }
  const cs = win.getComputedStyle(blockEl);
  const lh = Number.parseFloat(cs.lineHeight);
  if (!Number.isFinite(lh) || lh < 10) return null;
  const firstLetter = win.getComputedStyle(blockEl, '::first-letter');
  if (
    firstLetter &&
    ((firstLetter.float && firstLetter.float !== 'none') ||
      (firstLetter.fontSize && firstLetter.fontSize !== cs.fontSize))
  ) {
    return null;
  }
  const stack: Element[] = Array.from(blockEl.children);
  while (stack.length > 0) {
    const child = stack.pop();
    if (!child) continue;
    if (child.getAttribute(CHROME_IGNORE_ATTR) === 'true') continue;
    if (
      !UNIFORM_INLINE_TAGS.has(child.tagName) ||
      child.getAttribute('contenteditable') === 'false' ||
      child.getAttribute('data-editor-node') === 'element'
    ) {
      return null;
    }
    const childCs = win.getComputedStyle(child);
    if (
      childCs.display !== 'inline' ||
      childCs.fontSize !== cs.fontSize ||
      childCs.lineHeight !== cs.lineHeight
    ) {
      return null;
    }
    for (const grand of child.children) stack.push(grand);
  }
  return { lineHeight: lh };
}

function resolveCutKind(
  el: HTMLElement,
  win: Window | null
): ExclusionCutKind | null {
  const tag = el.tagName;
  if (tag === 'PRE' || (tag === 'CODE' && el.closest('pre'))) return 'code';
  if (tag === 'LI') return 'li';
  if (!win?.getComputedStyle) return 'p';
  const d = win.getComputedStyle(el).display;
  if (d === 'list-item') return 'li';
  return d === 'flex' ||
    d === 'inline-flex' ||
    d === 'grid' ||
    d === 'inline-grid' ||
    d === 'table'
    ? null
    : 'p';
}

function findOwningLeafElement(
  node: Node,
  blockEl: HTMLElement,
  win: Window | null
): HTMLElement {
  for (
    let cur = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
    cur && cur !== blockEl;
    cur = cur.parentElement
  ) {
    const tag = cur.tagName;
    if (
      tag === 'P' ||
      tag === 'LI' ||
      tag === 'PRE' ||
      tag === 'BLOCKQUOTE' ||
      (tag === 'CODE' && cur.parentElement?.tagName === 'PRE') ||
      (tag.length === 2 &&
        tag.startsWith('H') &&
        tag[1] >= '1' &&
        tag[1] <= '6') ||
      (tag === 'DIV' && cur.getAttribute('data-editor-node') === 'element')
    ) {
      return cur;
    }
    const d = win?.getComputedStyle?.(cur).display;
    if (d === 'block' || d === 'list-item' || d === 'flow-root') return cur;
  }
  return blockEl;
}

function hasAncestorAttr(
  node: Node | null,
  blockEl: HTMLElement,
  attr: string,
  val: string
): boolean {
  for (let cur = node; cur && cur !== blockEl; cur = cur.parentNode) {
    if (cur.nodeType === 1 && (cur as Element).getAttribute(attr) === val) {
      return true;
    }
  }
  return false;
}

export function readLeafInsets(el: HTMLElement, win: Window | null) {
  if (!win?.getComputedStyle) return { marginTop: 0, padBottom: 0, padTop: 0 };
  const cs = win.getComputedStyle(el);
  const pf = (v: string) => Number.parseFloat(v) || 0;
  return {
    marginTop: pf(cs.marginTop),
    padBottom: pf(cs.borderBottomWidth) + pf(cs.paddingBottom),
    padTop: pf(cs.borderTopWidth) + pf(cs.paddingTop),
  };
}

function findLineStartOffset(
  range: Range,
  textNode: Text,
  targetTop: number,
  loStart: number,
  len: number
): number {
  let lo = loStart;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    range.setStart(textNode, mid);
    range.setEnd(textNode, Math.min(len, mid + 1));
    const r = range.getBoundingClientRect();
    if (r.height > 0 && r.top >= targetTop - LINE_TOL_PX) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Probes CSS line-box intervals inside `blockEl` using 0-Range uniform grids when safe and deferred UTF-16 offsets. */
export function probeBlockLineMetrics(
  blockEl: HTMLElement,
  zoom: number,
  options?: ProbeBlockLineOptions
): ProbedBlockLines | null {
  const doc = blockEl.ownerDocument;
  const win = doc?.defaultView ?? null;
  if (!doc || typeof doc.createRange !== 'function') return null;

  const hiddenCuts: HTMLElement[] = [];
  const hiddenChildGaps: Array<{ el: HTMLElement; prev: string }> = [];
  if (blockEl.hasAttribute(CUT_ATTR)) {
    blockEl.setAttribute(CUT_MEASURING_ATTR, 'true');
    hiddenCuts.push(blockEl);
  }
  for (const el of blockEl.querySelectorAll<HTMLElement>(`[${CUT_ATTR}]`)) {
    el.setAttribute(CUT_MEASURING_ATTR, 'true');
    hiddenCuts.push(el);
  }
  for (const el of blockEl.querySelectorAll<HTMLElement>(
    `[${CHILD_GAP_ATTR}="true"]`
  )) {
    hiddenChildGaps.push({
      el,
      prev: el.style.getPropertyValue('--editor-child-gap'),
    });
    el.removeAttribute(CHILD_GAP_ATTR);
  }

  try {
    const blockRect = blockEl.getBoundingClientRect();
    const naturalHeight = blockRect.height / zoom;
    if (naturalHeight <= 24 || blockRect.width <= 0) return null;

    const outer = readLeafInsets(blockEl, win);
    if (!options?.needOffsets) {
      const uniform = canUseUniformLineGrid(blockEl, win);
      if (uniform) {
        const bodyH = Math.max(
          0,
          naturalHeight - outer.padTop - outer.padBottom
        );
        const count = Math.round(bodyH / uniform.lineHeight);
        if (
          count >= 2 &&
          Math.abs(bodyH - count * uniform.lineHeight) <=
            Math.max(1.5, uniform.lineHeight * 0.08)
        ) {
          const lines = createUniformLineGrid(
            naturalHeight,
            uniform.lineHeight,
            outer.padTop,
            outer.padBottom
          );
          if (lines.length >= 2) {
            const owner: LineLeafOwner = {
              childPath: [],
              contentBottom: Math.max(0, naturalHeight - outer.padBottom),
              contentTop: outer.padTop,
              cutKind: resolveCutKind(blockEl, win),
              naturalMarginTop: outer.marginTop,
              pathKey: '',
            };
            return {
              containerPadBottom: outer.padBottom,
              containerPadTop: outer.padTop,
              lineOwners: Array.from({ length: lines.length }, () => owner),
              lines,
              naturalHeight,
            };
          }
        }
      }
    }

    const needOffsets = Boolean(options?.needOffsets);
    const range = doc.createRange();
    const leafCache = new Map<HTMLElement, LineLeafOwner>();
    const getLeafOwner = (leafEl: HTMLElement): LineLeafOwner => {
      const hit = leafCache.get(leafEl);
      if (hit) return hit;
      const lr =
        leafEl === blockEl ? blockRect : leafEl.getBoundingClientRect();
      const ins = readLeafInsets(leafEl, win);
      const childPath = computeChildPath(blockEl, leafEl);
      const owner: LineLeafOwner = {
        childPath,
        contentBottom: Math.max(
          0,
          (lr.bottom - blockRect.top) / zoom - ins.padBottom
        ),
        contentTop: Math.max(0, (lr.top - blockRect.top) / zoom + ins.padTop),
        cutKind: resolveCutKind(leafEl, win),
        naturalMarginTop: ins.marginTop,
        pathKey: childPath.join('.'),
      };
      leafCache.set(leafEl, owner);
      return owner;
    };

    const rawRects: Array<{
      bottom: number;
      charOffset: number;
      owner: LineLeafOwner;
      top: number;
      width: number;
    }> = [];
    const walker = doc.createTreeWalker(blockEl, 5);
    let utf16Cursor = 0;
    for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
      if (hasAncestorAttr(cur, blockEl, CHROME_IGNORE_ATTR, 'true')) continue;
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        if (el.tagName === 'BR') {
          const r = el.getBoundingClientRect();
          const owner = getLeafOwner(findOwningLeafElement(el, blockEl, win));
          if (r.top !== 0 || r.bottom !== 0) {
            const top = (r.top - blockRect.top) / zoom;
            const h =
              r.height > 1
                ? r.height / zoom
                : Number.parseFloat(
                    win?.getComputedStyle?.(el.parentElement ?? blockEl)
                      .lineHeight ?? ''
                  ) || 20;
            rawRects.push({
              bottom: top + h,
              charOffset: needOffsets ? utf16Cursor : -1,
              owner,
              top,
              width: Math.max(0, r.width / zoom),
            });
          }
        } else if (
          el !== blockEl &&
          el.getAttribute('contenteditable') === 'false'
        ) {
          const r = el.getBoundingClientRect();
          if (r.height > 0.5 && r.width > 0.5) {
            rawRects.push({
              bottom: (r.bottom - blockRect.top) / zoom,
              charOffset: needOffsets ? utf16Cursor : -1,
              owner: getLeafOwner(findOwningLeafElement(el, blockEl, win)),
              top: (r.top - blockRect.top) / zoom,
              width: r.width / zoom,
            });
          }
        }
      } else if (
        !hasAncestorAttr(cur.parentNode, blockEl, 'contenteditable', 'false')
      ) {
        const tn = cur as Text;
        const len = tn.data.length;
        if (len > 0) {
          range.selectNodeContents(tn);
          const rects = Array.from(range.getClientRects()).filter(
            (r) => r.height > 0.5 && r.width > 0.5
          );
          const owner = getLeafOwner(findOwningLeafElement(tn, blockEl, win));
          let searchLo = 0;
          for (let ri = 0; ri < rects.length; ri += 1) {
            const r = rects[ri];
            const localOff = !needOffsets
              ? ri === 0 && utf16Cursor === 0
                ? 0
                : -1
              : ri === 0
                ? 0
                : findLineStartOffset(range, tn, r.top, searchLo, len);
            if (needOffsets) searchLo = localOff;
            rawRects.push({
              bottom: (r.bottom - blockRect.top) / zoom,
              charOffset: needOffsets ? utf16Cursor + localOff : localOff,
              owner,
              top: (r.top - blockRect.top) / zoom,
              width: r.width / zoom,
            });
          }
          utf16Cursor += len;
        }
      }
    }
    if (rawRects.length < 2) return null;

    // Exclude floated/raised ::first-letter drop-cap rects that span across following lines so they never count as an extra line.
    const blockCssW = blockRect.width / zoom;
    const medianH =
      rawRects.map((r) => r.bottom - r.top).sort((a, b) => a - b)[
        Math.floor(rawRects.length / 2)
      ] ?? 20;
    const filteredRects = rawRects.filter((r) => {
      const h = r.bottom - r.top;
      if (h <= medianH * 1.45 || r.width >= blockCssW * 0.25) return true;
      return !rawRects.some(
        (other) =>
          other !== r &&
          other.owner.pathKey === r.owner.pathKey &&
          other.top > r.top + LINE_TOL_PX &&
          other.top < r.bottom - LINE_TOL_PX
      );
    });
    if (filteredRects.length < 2) return null;

    filteredRects.sort((a, b) => a.top - b.top || a.charOffset - b.charOffset);

    const clusters: Array<{
      breakOffset: number;
      maxBottom: number;
      minTop: number;
      owner: LineLeafOwner;
    }> = [];
    for (const r of filteredRects) {
      const last = clusters.at(-1);
      if (
        last &&
        last.owner.pathKey === r.owner.pathKey &&
        Math.abs(r.top - last.minTop) <= LINE_TOL_PX
      ) {
        if (r.top < last.minTop) last.minTop = r.top;
        if (r.bottom > last.maxBottom) last.maxBottom = r.bottom;
        if (
          r.charOffset >= 0 &&
          (last.breakOffset < 0 || r.charOffset < last.breakOffset)
        ) {
          last.breakOffset = r.charOffset;
        }
      } else {
        clusters.push({
          breakOffset: r.charOffset,
          maxBottom: r.bottom,
          minTop: r.top,
          owner: r.owner,
        });
      }
    }
    if (clusters.length < 2) return null;

    const lines: FlowLineBox[] = [];
    const lineOwners: LineLeafOwner[] = [];
    for (let idx = 0; idx < clusters.length;) {
      const { owner } = clusters[idx];
      let end = idx + 1;
      while (
        end < clusters.length &&
        clusters[end].owner.pathKey === owner.pathKey
      ) {
        end += 1;
      }
      const leafStart = Math.min(owner.contentTop, clusters[idx].minTop);
      let prevBottom = leafStart;
      for (let j = idx; j < end; j += 1) {
        const c = clusters[j];
        const nextC = j + 1 < end ? clusters[j + 1] : null;
        const lineTop = j === idx ? leafStart : prevBottom;
        const lineBottom = nextC
          ? Math.max(
              c.maxBottom,
              lineTop + Math.max(4, nextC.minTop - c.minTop)
            )
          : Math.max(c.maxBottom, owner.contentBottom);
        const lineHeight = Math.max(4, lineBottom - lineTop);
        lines.push({
          breakOffset: c.breakOffset,
          height: lineHeight,
          top: lineTop,
        });
        lineOwners.push(owner);
        prevBottom = lineTop + lineHeight;
      }
      idx = end;
    }

    return {
      containerPadBottom: outer.padBottom,
      containerPadTop: outer.padTop,
      lineOwners,
      lines,
      naturalHeight,
    };
  } finally {
    for (const el of hiddenCuts) el.removeAttribute(CUT_MEASURING_ATTR);
    for (const e of hiddenChildGaps) {
      e.el.setAttribute(CHILD_GAP_ATTR, 'true');
      if (e.prev) {
        setRuntimeStyle(e.el, 'pagination', { '--editor-child-gap': e.prev });
      }
    }
  }
}
