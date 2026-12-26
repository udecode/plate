import type { ChangeSet } from '../../../core/contracts';
import type { Commit, Descendant, NodeKey, Point } from '../../../core/types';
import type {
  BlockBreak,
  BreakSlot,
  FragmentPort,
  VerticalCrossContext,
} from '../../../dom/contracts';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import { fromDOMPoint } from '../../../dom/input/points';
import { caretPointFromCoords } from '../../../dom/pointer';
import { readDOMSelectionRange } from '../../../dom/selection-writes';
import {
  createUniformLineGrid,
  type FlowLineBox,
  type FlowLineBreakPlan,
} from '../../../pagination/solver';
import { resolveZoom } from './dom-helpers';

const CUT_ATTR = 'data-editor-page-cut';
const CUT_MEASURING_ATTR = 'data-editor-page-cut-measuring';
const CHILD_GAP_ATTR = 'data-editor-child-gap';
const CHROME_IGNORE_ATTR = 'data-editor-root-chrome-ignore';
const LINE_TOL_PX = 3;

type ExclusionCutKind = 'code' | 'li' | 'p';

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

export interface ProbeBlockLineOptions {
  readonly needOffsets?: boolean;
}

interface ActiveBand {
  cutY: number;
  readonly leafEl: HTMLElement;
  resumeY: number;
}
interface ActiveChildGap {
  readonly el: HTMLElement;
  gapPx: number;
}
interface ActiveBlockProjection {
  readonly bands: ActiveBand[];
  readonly blockEl: HTMLElement;
  readonly childGapEntries: ActiveChildGap[];
  readonly childGaps: readonly HTMLElement[];
  readonly cutBands: Map<HTMLElement, Array<{ cutY: number; resumeY: number }>>;
  readonly cutElements: readonly HTMLElement[];
  totalAdvance: number;
}

interface CachedExclusionPlan {
  readonly breaks: readonly FlowLineBreakPlan[];
  readonly probed: ProbedBlockLines;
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

function resolveChildPath(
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

function readLeafInsets(el: HTMLElement, win: Window | null) {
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

const clearLeafExclusion = (el: HTMLElement) => {
  el.removeAttribute(CUT_ATTR);
  el.removeAttribute(CUT_MEASURING_ATTR);
  setRuntimeStyle(el, 'pagination', {
    '--editor-cut-h': null,
    '--editor-cut-poly': null,
  });
};

const clearChildGap = (el: HTMLElement) => {
  el.removeAttribute(CHILD_GAP_ATTR);
  setRuntimeStyle(el, 'pagination', { '--editor-child-gap': null });
};

const writeBandPolygon = (
  leafEl: HTMLElement,
  bands: ReadonlyArray<{ cutY: number; resumeY: number }>
) => {
  const pts = ['0 0'];
  let maxH = 0;
  for (const b of bands) {
    pts.push(
      `0 ${b.cutY}px`,
      `100% ${b.cutY}px`,
      `100% ${b.resumeY}px`,
      `0 ${b.resumeY}px`
    );
    if (b.resumeY > maxH) maxH = b.resumeY;
  }
  setRuntimeStyle(leafEl, 'pagination', {
    '--editor-cut-h': `${maxH}px`,
    '--editor-cut-poly': `polygon(${pts.join(', ')})`,
  });
};

function applyExclusionsToDom(
  blockEl: HTMLElement,
  breaks: readonly FlowLineBreakPlan[],
  probed: ProbedBlockLines | undefined,
  prev: ActiveBlockProjection | undefined
): ActiveBlockProjection | null {
  const validPrev =
    prev && prev.blockEl === blockEl && blockEl.isConnected ? prev : undefined;
  const nextCuts = new Map<
    HTMLElement,
    {
      bands: Array<{ cutY: number; resumeY: number }>;
      cutKind: ExclusionCutKind;
    }
  >();
  const nextGaps = new Map<HTMLElement, number>();
  const activeBands: ActiveBand[] = [];
  let totalAdvance = 0;

  if (probed && breaks.length > 0 && blockEl.isConnected) {
    const { lineOwners, lines } = probed;
    let cumShift = 0;
    let leafOriginShift = 0;
    let lastOwnerKey: string | null = null;
    for (const br of breaks) {
      if (br.advance <= 0.5) continue;
      let k =
        br.offset > 0
          ? lines.findIndex((l, li) => li > 0 && l.breakOffset === br.offset)
          : -1;
      if (k < 1) {
        k = lines.findIndex(
          (l, li) => li > 0 && l.top >= br.cutY - cumShift - 2
        );
      }
      if (k < 1 || k >= lineOwners.length) continue;
      const prevOwner = lineOwners[k - 1];
      const nextOwner = lineOwners[k];
      if (!prevOwner || !nextOwner) continue;
      const nextLeafEl = resolveChildPath(blockEl, nextOwner.childPath);
      if (!nextLeafEl) continue;
      if (nextOwner.pathKey !== lastOwnerKey) {
        leafOriginShift = cumShift;
        lastOwnerKey = nextOwner.pathKey;
      }

      if (
        prevOwner.pathKey === nextOwner.pathKey &&
        nextOwner.cutKind !== null
      ) {
        const shiftedTop = nextOwner.contentTop + leafOriginShift;
        const localCutY = Math.max(0, br.cutY - shiftedTop);
        const localResumeY = Math.max(localCutY, br.resumeY - shiftedTop);
        if (localResumeY > localCutY + 0.5) {
          let entry = nextCuts.get(nextLeafEl);
          if (!entry) {
            entry = { bands: [], cutKind: nextOwner.cutKind };
            nextCuts.set(nextLeafEl, entry);
          }
          entry.bands.push({ cutY: localCutY, resumeY: localResumeY });
          activeBands.push({
            cutY: localCutY,
            leafEl: nextLeafEl,
            resumeY: localResumeY,
          });
          totalAdvance += br.advance;
          cumShift += br.advance;
        }
      } else if (
        prevOwner.pathKey !== nextOwner.pathKey &&
        nextLeafEl !== blockEl
      ) {
        nextGaps.set(
          nextLeafEl,
          Math.max(
            0,
            Math.round((nextOwner.naturalMarginTop + br.advance) * 2) / 2
          )
        );
        totalAdvance += br.advance;
        cumShift += br.advance;
        leafOriginShift = cumShift;
        lastOwnerKey = nextOwner.pathKey;
      }
    }
  }

  if (prev) {
    for (const el of prev.cutElements) {
      if (!nextCuts.has(el)) clearLeafExclusion(el);
    }
    for (const el of prev.childGaps) if (!nextGaps.has(el)) clearChildGap(el);
  }
  if (nextCuts.size === 0 && nextGaps.size === 0) return null;

  const cutElements: HTMLElement[] = [];
  const cutBands = new Map<
    HTMLElement,
    Array<{ cutY: number; resumeY: number }>
  >();
  for (const [leafEl, { bands, cutKind }] of nextCuts) {
    const sorted = bands
      .filter((b) => b.resumeY > b.cutY + 0.5)
      .sort((a, b) => a.cutY - b.cutY);
    if (sorted.length === 0) {
      clearLeafExclusion(leafEl);
      continue;
    }
    const applied = sorted.map((b) => {
      const resumeY = Math.max(1, Math.floor(b.resumeY * 2) / 2);
      return {
        cutY: Math.max(0, Math.min(resumeY - 0.5, Math.ceil(b.cutY) + 1)),
        resumeY,
      };
    });
    const prevBands = validPrev?.cutBands.get(leafEl);
    const unchangedCut =
      leafEl.getAttribute(CUT_ATTR) === cutKind &&
      prevBands !== undefined &&
      prevBands.length === applied.length &&
      prevBands.every(
        (pb, bi) =>
          Math.abs(pb.cutY - applied[bi].cutY) <= 0.25 &&
          Math.abs(pb.resumeY - applied[bi].resumeY) <= 0.25
      );
    if (!unchangedCut) {
      if (leafEl.getAttribute(CUT_ATTR) !== cutKind) {
        leafEl.setAttribute(CUT_ATTR, cutKind);
      }
      writeBandPolygon(leafEl, applied);
    }
    cutElements.push(leafEl);
    cutBands.set(leafEl, applied);
  }

  const childGapElements: HTMLElement[] = [];
  const childGapEntries: ActiveChildGap[] = [];
  const prevGapByEl =
    validPrev && validPrev.childGapEntries.length > 0
      ? new Map(
          validPrev.childGapEntries.map((entry) => [entry.el, entry.gapPx])
        )
      : null;
  for (const [el, gapPx] of nextGaps) {
    const prevGap = prevGapByEl?.get(el);
    if (
      prevGap === undefined ||
      Math.abs(prevGap - gapPx) > 0.25 ||
      el.getAttribute(CHILD_GAP_ATTR) !== 'true'
    ) {
      el.setAttribute(CHILD_GAP_ATTR, 'true');
      setRuntimeStyle(el, 'pagination', { '--editor-child-gap': `${gapPx}px` });
    }
    childGapElements.push(el);
    childGapEntries.push({ el, gapPx });
  }
  return {
    bands: activeBands,
    blockEl,
    childGapEntries,
    childGaps: childGapElements,
    cutBands,
    cutElements,
    totalAdvance,
  };
}

interface CreateFragmentPortOptions {
  readonly getBlock?: (index: number) => Descendant | null;
  readonly getBlockElement?: (key: NodeKey) => HTMLElement | null;
  readonly getBlockTextLength?: (key: NodeKey) => number | undefined;
  readonly getDocVersion?: () => number;
  readonly isBlockComposing?: (key: NodeKey) => boolean;
  readonly resolveBlockKeyByIndex?: (index: number) => NodeKey | undefined;
  readonly root?: string;
}

export interface FragmentPortRuntime extends FragmentPort {
  readonly adjustExclusionResume: (key: string, deltaPx: number) => number;
  readonly applyExclusions: (
    nextBreaksByKey: ReadonlyMap<
      string,
      Readonly<{
        blockEl: HTMLElement;
        breaks: readonly FlowLineBreakPlan[];
        probed: ProbedBlockLines;
      }>
    >,
    retainedBreakPlans?: ReadonlyMap<
      string,
      Readonly<{
        breaks: readonly FlowLineBreakPlan[];
        probed: ProbedBlockLines;
      }>
    >
  ) => void;
  readonly clearAll: () => void;
  readonly consumeDeferredKeys: () => readonly string[];
  readonly getTotalBreakHeight: (key: NodeKey) => number;
  readonly hasActiveExclusions: () => boolean;
  readonly releaseBlock: (key: string) => void;
  readonly reprojectSlot: (key: string, blockEl: HTMLElement) => boolean;
  readonly slots: () => readonly BreakSlot[];
}

const mapOffset = (off: number, at: number, rem: number, ins: number) =>
  off <= at ? off : rem > 0 && off < at + rem ? at + ins : off - rem + ins;

const sanitizeBreaks = (
  breaks: readonly BlockBreak[],
  maxLen: number | undefined
): readonly BlockBreak[] =>
  breaks.filter(
    (br, i, arr) =>
      br.offset > 0 &&
      (maxLen === undefined || br.offset < maxLen) &&
      arr[i - 1]?.offset !== br.offset
  );

/** View-scoped `FragmentPort` using zero-DOM-split paragraph-local `::before` CSS exclusions. */
export function createFragmentPort(
  options: CreateFragmentPortOptions = {}
): FragmentPortRuntime {
  const breaksByKey = new Map<NodeKey, readonly BlockBreak[]>();
  const projections = new Map<string, ActiveBlockProjection>();
  const cachedPlans = new Map<string, CachedExclusionPlan>();
  const deferredKeys = new Set<string>();
  const rootName = options.root ?? 'main';
  let localDocVersion = 0;

  const clearProj = (keyStr: string) => {
    const prev = projections.get(keyStr);
    if (!prev) return;
    for (const el of prev.cutElements) clearLeafExclusion(el);
    for (const el of prev.childGaps) clearChildGap(el);
    projections.delete(keyStr);
  };

  const setKeyBreaks = (key: NodeKey, next: readonly BlockBreak[]) => {
    const cleaned = sanitizeBreaks(next, options.getBlockTextLength?.(key));
    if (cleaned.length === 0) {
      breaksByKey.delete(key);
      cachedPlans.delete(String(key));
      clearProj(String(key));
    } else breaksByKey.set(key, cleaned);
  };

  const mapCommit = (commit: Commit | ChangeSet) => {
    localDocVersion += 1;
    if (breaksByKey.size === 0) return;
    if ('effects' in commit && !('steps' in commit)) {
      for (const eff of commit.effects) {
        if ('tombstones' in eff && eff.tombstones) {
          for (const k of eff.tombstones) {
            breaksByKey.delete(k);
            clearProj(String(k));
          }
        }
        if (
          eff.unit === 'utf16' &&
          eff.before &&
          eff.after &&
          typeof eff.owner !== 'string'
        ) {
          const cur = breaksByKey.get(eff.owner);
          if (cur) {
            const beforeFrom = eff.before.from;
            const rem = Math.max(0, eff.before.to - beforeFrom);
            const ins = Math.max(0, eff.after.to - eff.after.from);
            setKeyBreaks(
              eff.owner,
              cur.map((b) => ({
                ...b,
                offset: mapOffset(b.offset, beforeFrom, rem, ins),
              }))
            );
          }
        } else if (eff.unit === 'children' || eff.unit === 'move') {
          for (const [k, v] of Array.from(breaksByKey)) setKeyBreaks(k, v);
        }
      }
      return;
    }
    for (const step of commit.steps) {
      if ('root' in step && step.root !== undefined && step.root !== rootName) {
        continue;
      }
      const key =
        'path' in step && step.path.length >= 1
          ? options.resolveBlockKeyByIndex?.(step.path[0])
          : undefined;
      if (step.kind === 'spliceText' && key) {
        const cur = breaksByKey.get(key);
        if (cur) {
          setKeyBreaks(
            key,
            cur.map((b) => ({
              ...b,
              offset: mapOffset(
                b.offset,
                step.offset,
                step.removed.length,
                step.insert.length
              ),
            }))
          );
        }
      } else if (step.kind === 'splitNode' && key) {
        const cur = breaksByKey.get(key);
        const splitPos =
          step.path.length === 1 ? step.position : Number.POSITIVE_INFINITY;
        if (cur) {
          setKeyBreaks(
            key,
            cur.filter((b) => b.offset < splitPos)
          );
        }
      } else if (step.kind === 'joinNodes' && key) {
        setKeyBreaks(key, []);
      } else if (step.kind === 'spliceChildren' && step.path.length === 0) {
        for (const [k, v] of Array.from(breaksByKey)) setKeyBreaks(k, v);
      }
    }
  };

  const clearAll = () => {
    for (const k of Array.from(projections.keys())) clearProj(k);
    breaksByKey.clear();
    cachedPlans.clear();
    deferredKeys.clear();
  };

  return {
    adjustExclusionResume: (key, deltaPx) => {
      const proj = projections.get(key);
      if (!proj || Math.abs(deltaPx) < 0.25) return 0;
      if (proj.cutBands.size > 0) {
        let totalApplied = 0;
        const perLeaf = deltaPx / proj.cutBands.size;
        for (const [leafEl, bands] of proj.cutBands) {
          if (bands.length === 0) continue;
          let leafApplied = 0;
          for (let bi = 0; bi < bands.length; bi += 1) {
            const b = bands[bi];
            const next = Math.max(
              b.cutY + 1,
              Math.round(
                (b.resumeY + perLeaf * ((bi + 1) / bands.length)) * 2
              ) / 2
            );
            if (bi === bands.length - 1) leafApplied = next - b.resumeY;
            b.resumeY = next;
          }
          writeBandPolygon(leafEl, bands);
          totalApplied += leafApplied;
        }
        if (totalApplied !== 0) {
          let i = 0;
          for (const [, bands] of proj.cutBands) {
            for (const b of bands) {
              if (proj.bands[i]) proj.bands[i].resumeY = b.resumeY;
              i += 1;
            }
          }
          proj.totalAdvance = Math.max(0, proj.totalAdvance + totalApplied);
        }
        return totalApplied;
      }
      const last = proj.childGapEntries.at(-1);
      if (!last) return 0;
      const next = Math.max(0, Math.round((last.gapPx + deltaPx) * 2) / 2);
      const applied = next - last.gapPx;
      if (applied !== 0) {
        last.gapPx = next;
        setRuntimeStyle(last.el, 'pagination', {
          '--editor-child-gap': `${next}px`,
        });
        proj.totalAdvance = Math.max(0, proj.totalAdvance + applied);
      }
      return applied;
    },
    applyExclusions: (nextBreaksByKey, retainedBreakPlans) => {
      for (const k of Array.from(projections.keys())) {
        if (!nextBreaksByKey.has(k)) {
          if (options.isBlockComposing?.(k)) {
            deferredKeys.add(k);
          } else {
            clearProj(k);
            breaksByKey.delete(k);
            if (!retainedBreakPlans?.has(k)) cachedPlans.delete(k);
          }
        }
      }
      for (const k of Array.from(breaksByKey.keys())) {
        if (!nextBreaksByKey.has(k) && !options.isBlockComposing?.(k)) {
          breaksByKey.delete(k);
        }
      }
      for (const k of Array.from(cachedPlans.keys())) {
        if (
          !nextBreaksByKey.has(k) &&
          !retainedBreakPlans?.has(k) &&
          !options.isBlockComposing?.(k)
        ) {
          cachedPlans.delete(k);
        }
      }
      if (retainedBreakPlans) {
        for (const [k, plan] of retainedBreakPlans) {
          if (!options.isBlockComposing?.(k)) cachedPlans.set(k, plan);
        }
      }
      for (const [k, entry] of nextBreaksByKey) {
        if (options.isBlockComposing?.(k)) {
          deferredKeys.add(k);
          continue;
        }
        const nextProj = applyExclusionsToDom(
          entry.blockEl,
          entry.breaks,
          entry.probed,
          projections.get(k)
        );
        if (nextProj) {
          projections.set(k, nextProj);
          cachedPlans.set(k, { breaks: entry.breaks, probed: entry.probed });
          breaksByKey.set(
            k,
            entry.breaks.map((b) => ({
              advance: b.advance,
              hyphen: b.hyphen,
              offset: b.offset,
            }))
          );
        } else {
          projections.delete(k);
          cachedPlans.delete(k);
          breaksByKey.delete(k);
        }
      }
    },
    breaksOf: (key: NodeKey) => breaksByKey.get(key),
    clearAll,
    consumeDeferredKeys: () => {
      if (deferredKeys.size === 0) return [];
      const out = Array.from(deferredKeys);
      deferredKeys.clear();
      return out;
    },
    crossVertical: (ctx: VerticalCrossContext): Point | null => {
      if (projections.size === 0 || !options.getBlock) return null;
      const win = ctx.editable.ownerDocument?.defaultView ?? null;
      const range = readDOMSelectionRange(win?.getSelection() ?? null, 0);
      if (!range) return null;
      const caretRect = range.getBoundingClientRect();
      if (
        caretRect.height <= 0 &&
        caretRect.top === 0 &&
        caretRect.bottom === 0
      ) {
        return null;
      }

      const zoom = resolveZoom(ctx.editable);
      const lineStep = Math.max(12, caretRect.height || 18);
      let targetTop = 0;
      let targetBottom = 0;
      let found = false;
      let bestDist = lineStep * 1.6;
      for (const proj of projections.values()) {
        for (const band of proj.bands) {
          if (!band.leafEl.isConnected) continue;
          const contentTop =
            band.leafEl.getBoundingClientRect().top +
            readLeafInsets(band.leafEl, win).padTop * zoom;
          const top = contentTop + band.cutY * zoom;
          const bottom = contentTop + band.resumeY * zoom;
          if (bottom - top <= 1) continue;
          const dist = ctx.forward
            ? top - caretRect.bottom
            : caretRect.top - bottom;
          if (dist >= -lineStep * 0.5 && dist <= bestDist) {
            bestDist = dist;
            targetTop = top;
            targetBottom = bottom;
            found = true;
          }
        }
      }
      if (!found) return null;
      const hit = caretPointFromCoords(
        ctx.editable.ownerDocument,
        ctx.goalX,
        ctx.forward
          ? targetBottom + lineStep * 0.5
          : targetTop - lineStep * 0.5,
        ctx.editable
      );
      return hit
        ? fromDOMPoint(ctx.editable, options.getBlock, hit.node, hit.offset)
        : null;
    },
    destroy: clearAll,
    getTotalBreakHeight: (key: NodeKey): number => {
      const proj = projections.get(String(key));
      if (proj) return proj.totalAdvance;
      const list = breaksByKey.get(key);
      return list
        ? list.reduce((sum, b) => sum + Math.max(0, b.advance), 0)
        : 0;
    },
    hasActiveExclusions: () => projections.size > 0,
    mapCommit,
    releaseBlock: (key: string) => {
      const prev = projections.get(key);
      if (prev) {
        if (prev.blockEl.isConnected) {
          for (const el of prev.cutElements) clearLeafExclusion(el);
          for (const el of prev.childGaps) clearChildGap(el);
        }
        projections.delete(key);
      }
    },
    reprojectSlot: (key: string, blockEl: HTMLElement): boolean => {
      if (options.isBlockComposing?.(key)) {
        deferredKeys.add(key);
        return false;
      }
      const plan = cachedPlans.get(key);
      if (!plan) return false;
      const nextProj = applyExclusionsToDom(
        blockEl,
        plan.breaks,
        plan.probed,
        projections.get(key)
      );
      if (nextProj) {
        projections.set(key, nextProj);
        breaksByKey.set(
          key,
          plan.breaks.map((b) => ({
            advance: b.advance,
            hyphen: b.hyphen,
            offset: b.offset,
          }))
        );
        return true;
      }
      projections.delete(key);
      breaksByKey.delete(key);
      return false;
    },
    slots: (): readonly BreakSlot[] => {
      const out: BreakSlot[] = [];
      for (const [key, breaks] of breaksByKey) {
        const host = options.getBlockElement?.(key) ?? null;
        if (host && breaks.length > 0) out.push({ breaks, host, key });
      }
      return out;
    },
    write: (next, docVersion) => {
      if (
        docVersion !==
        (options.getDocVersion ? options.getDocVersion() : localDocVersion)
      ) {
        return { status: 'stale' as const };
      }
      const deferred: NodeKey[] = [];
      for (const [k, raw] of next) {
        if (options.isBlockComposing?.(k)) deferred.push(k);
        else setKeyBreaks(k, raw);
      }
      for (const k of Array.from(breaksByKey.keys())) {
        if (!next.has(k)) {
          if (options.isBlockComposing?.(k)) deferred.push(k);
          else setKeyBreaks(k, []);
        }
      }
      return { deferred, status: 'applied' as const };
    },
  };
}
