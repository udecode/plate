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
import type {
  FlowLineBox,
  FlowLineBreakPlan,
} from '../../../pagination/solver';

const CUT_ATTR = 'data-editor-cut';
const CUT_MEASURING_ATTR = 'data-editor-cut-measuring';
const CHILD_GAP_ATTR = 'data-editor-child-gap';
const CHROME_IGNORE_ATTR = 'data-editor-root-chrome-ignore';
const LINE_CLUSTER_TOLERANCE_PX = 3;

type ExclusionCutKind = 'code' | 'li' | 'p';

interface LineLeafOwner {
  readonly contentBottom: number;
  readonly contentTop: number;
  readonly cutKind: ExclusionCutKind | null;
  readonly el: HTMLElement;
  readonly naturalMarginTop: number;
}

export interface ProbedBlockLines {
  readonly containerPadBottom: number;
  readonly containerPadTop: number;
  readonly lineOwners: readonly LineLeafOwner[];
  readonly lines: readonly FlowLineBox[];
  readonly naturalHeight: number;
}

interface ActiveBand {
  readonly cutY: number;
  readonly leafEl: HTMLElement;
  readonly resumeY: number;
}

interface ActiveBlockProjection {
  readonly bands: readonly ActiveBand[];
  readonly childGaps: readonly HTMLElement[];
  readonly cutElements: readonly HTMLElement[];
  readonly totalAdvance: number;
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
  if (
    d === 'flex' ||
    d === 'inline-flex' ||
    d === 'grid' ||
    d === 'inline-grid' ||
    d === 'table'
  ) {
    return null;
  }
  return 'p';
}

function findOwningLeafElement(
  node: Node,
  blockEl: HTMLElement,
  win: Window | null
): HTMLElement {
  let cur: HTMLElement | null =
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  while (cur && cur !== blockEl) {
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
    if (win?.getComputedStyle) {
      const d = win.getComputedStyle(cur).display;
      if (d === 'block' || d === 'list-item' || d === 'flow-root') return cur;
    }
    cur = cur.parentElement;
  }
  return blockEl;
}

function hasAncestorAttr(
  node: Node | null,
  blockEl: HTMLElement,
  attr: string,
  val: string
): boolean {
  let cur = node;
  while (cur && cur !== blockEl) {
    if (cur.nodeType === 1 && (cur as Element).getAttribute(attr) === val) {
      return true;
    }
    cur = cur.parentNode;
  }
  return false;
}

function readLeafInsets(el: HTMLElement, win: Window | null) {
  if (!win?.getComputedStyle) return { marginTop: 0, padBottom: 0, padTop: 0 };
  const cs = win.getComputedStyle(el);
  return {
    marginTop: Number.parseFloat(cs.marginTop) || 0,
    padBottom:
      (Number.parseFloat(cs.borderBottomWidth) || 0) +
      (Number.parseFloat(cs.paddingBottom) || 0),
    padTop:
      (Number.parseFloat(cs.borderTopWidth) || 0) +
      (Number.parseFloat(cs.paddingTop) || 0),
  };
}

/** Probes exact CSS line-box intervals inside `blockEl` (1 Range call per text node). */
export function probeBlockLineMetrics(
  blockEl: HTMLElement,
  zoom: number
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

    const range = doc.createRange();
    const leafOwnerCache = new Map<HTMLElement, LineLeafOwner>();
    const getLeafOwner = (leafEl: HTMLElement): LineLeafOwner => {
      const cached = leafOwnerCache.get(leafEl);
      if (cached) return cached;
      const lr =
        leafEl === blockEl ? blockRect : leafEl.getBoundingClientRect();
      const insets = readLeafInsets(leafEl, win);
      const owner: LineLeafOwner = {
        contentBottom: Math.max(
          0,
          (lr.bottom - blockRect.top) / zoom - insets.padBottom
        ),
        contentTop: Math.max(
          0,
          (lr.top - blockRect.top) / zoom + insets.padTop
        ),
        cutKind: resolveCutKind(leafEl, win),
        el: leafEl,
        naturalMarginTop: insets.marginTop,
      };
      leafOwnerCache.set(leafEl, owner);
      return owner;
    };

    const rawRects: Array<{
      bottom: number;
      charOffset: number;
      owner: LineLeafOwner;
      top: number;
    }> = [];
    const walker = doc.createTreeWalker(blockEl, 5);
    let utf16Cursor = 0;
    let cur = walker.nextNode();
    while (cur) {
      if (hasAncestorAttr(cur, blockEl, CHROME_IGNORE_ATTR, 'true')) {
        cur = walker.nextNode();
        continue;
      }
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
                    win?.getComputedStyle?.(owner.el).lineHeight ?? ''
                  ) || 20;
            rawRects.push({
              bottom: top + h,
              charOffset: utf16Cursor,
              owner,
              top,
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
              charOffset: utf16Cursor,
              owner: getLeafOwner(findOwningLeafElement(el, blockEl, win)),
              top: (r.top - blockRect.top) / zoom,
            });
          }
        }
      } else if (
        !hasAncestorAttr(cur.parentNode, blockEl, 'contenteditable', 'false')
      ) {
        const textNode = cur as Text;
        const len = textNode.data.length;
        if (len > 0) {
          range.selectNodeContents(textNode);
          const rects = range.getClientRects();
          const owner = getLeafOwner(
            findOwningLeafElement(textNode, blockEl, win)
          );
          for (let ri = 0; ri < rects.length; ri += 1) {
            const r = rects[ri];
            if (!r || r.height <= 0.5 || r.width <= 0.5) continue;
            rawRects.push({
              bottom: (r.bottom - blockRect.top) / zoom,
              charOffset:
                rects.length <= 1
                  ? utf16Cursor
                  : utf16Cursor + Math.round((ri / rects.length) * len),
              owner,
              top: (r.top - blockRect.top) / zoom,
            });
          }
          utf16Cursor += len;
        }
      }
      cur = walker.nextNode();
    }

    if (rawRects.length < 2) return null;
    rawRects.sort((a, b) => a.top - b.top || a.charOffset - b.charOffset);

    const clusters: Array<{
      breakOffset: number;
      maxBottom: number;
      minTop: number;
      owner: LineLeafOwner;
    }> = [];
    for (const r of rawRects) {
      const last = clusters.at(-1);
      if (
        last &&
        last.owner.el === r.owner.el &&
        Math.abs(r.top - last.minTop) <= LINE_CLUSTER_TOLERANCE_PX
      ) {
        if (r.top < last.minTop) last.minTop = r.top;
        if (r.bottom > last.maxBottom) last.maxBottom = r.bottom;
        if (r.charOffset < last.breakOffset) last.breakOffset = r.charOffset;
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
      while (end < clusters.length && clusters[end].owner.el === owner.el) {
        end += 1;
      }
      const leafStart = Math.min(owner.contentTop, clusters[idx].minTop);
      let prevBottom = leafStart;
      for (let j = idx; j < end; j += 1) {
        const c = clusters[j];
        const nextC = j + 1 < end ? clusters[j + 1] : null;
        const lineTop = j === idx ? leafStart : prevBottom;
        const lineBottom = nextC
          ? Math.max(c.maxBottom, (c.maxBottom + nextC.minTop) / 2)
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

    const outerInsets = readLeafInsets(blockEl, win);
    return {
      containerPadBottom: outerInsets.padBottom,
      containerPadTop: outerInsets.padTop,
      lineOwners,
      lines,
      naturalHeight,
    };
  } finally {
    for (const el of hiddenCuts) el.removeAttribute(CUT_MEASURING_ATTR);
    for (const entry of hiddenChildGaps) {
      entry.el.setAttribute(CHILD_GAP_ATTR, 'true');
      if (entry.prev) {
        setRuntimeStyle(entry.el, 'pagination', {
          '--editor-child-gap': entry.prev,
        });
      }
    }
  }
}

function clearLeafExclusion(el: HTMLElement): void {
  el.removeAttribute(CUT_ATTR);
  el.removeAttribute(CUT_MEASURING_ATTR);
  setRuntimeStyle(el, 'pagination', {
    '--editor-cut-h': null,
    '--editor-cut-poly': null,
  });
}

function clearChildGap(el: HTMLElement): void {
  el.removeAttribute(CHILD_GAP_ATTR);
  setRuntimeStyle(el, 'pagination', { '--editor-child-gap': null });
}

function applyExclusionsToDom(
  blockEl: HTMLElement,
  breaks: readonly FlowLineBreakPlan[],
  probed: ProbedBlockLines | undefined,
  prevProjection: ActiveBlockProjection | undefined
): ActiveBlockProjection | null {
  const nextCutMap = new Map<
    HTMLElement,
    {
      bands: Array<{ cutY: number; resumeY: number }>;
      cutKind: ExclusionCutKind;
    }
  >();
  const nextChildGaps = new Map<HTMLElement, number>();
  const activeBands: ActiveBand[] = [];
  let totalAdvance = 0;

  if (probed && breaks.length > 0) {
    const { lineOwners, lines } = probed;
    let cumulativeShift = 0;
    for (const br of breaks) {
      if (br.advance <= 0.5) continue;
      let k = lines.findIndex((l, li) => li > 0 && l.breakOffset === br.offset);
      if (k < 1) {
        const targetNatY = br.cutY - cumulativeShift;
        k = lines.findIndex((l, li) => li > 0 && l.top >= targetNatY - 2);
      }
      if (k < 1 || k >= lineOwners.length) continue;
      const prevOwner = lineOwners[k - 1];
      const nextOwner = lineOwners[k];
      if (!prevOwner || !nextOwner) continue;

      if (prevOwner.el === nextOwner.el && nextOwner.cutKind !== null) {
        const localCutY = Math.max(0, br.cutY - nextOwner.contentTop);
        const localResumeY = Math.max(
          localCutY,
          br.resumeY - nextOwner.contentTop
        );
        if (localResumeY > localCutY + 0.5) {
          let entry = nextCutMap.get(nextOwner.el);
          if (!entry) {
            entry = { bands: [], cutKind: nextOwner.cutKind };
            nextCutMap.set(nextOwner.el, entry);
          }
          entry.bands.push({ cutY: localCutY, resumeY: localResumeY });
          activeBands.push({
            cutY: localCutY,
            leafEl: nextOwner.el,
            resumeY: localResumeY,
          });
          totalAdvance += br.advance;
          cumulativeShift += br.advance;
        }
      } else if (prevOwner.el !== nextOwner.el && nextOwner.el !== blockEl) {
        nextChildGaps.set(
          nextOwner.el,
          Math.max(
            0,
            Math.round((nextOwner.naturalMarginTop + br.advance) * 2) / 2
          )
        );
        totalAdvance += br.advance;
        cumulativeShift += br.advance;
      }
    }
  }

  if (prevProjection) {
    for (const el of prevProjection.cutElements) {
      if (!nextCutMap.has(el)) clearLeafExclusion(el);
    }
    for (const el of prevProjection.childGaps) {
      if (!nextChildGaps.has(el)) clearChildGap(el);
    }
  }
  if (nextCutMap.size === 0 && nextChildGaps.size === 0) return null;

  const cutElements: HTMLElement[] = [];
  for (const [leafEl, { bands, cutKind }] of nextCutMap) {
    const sorted = bands
      .filter((b) => b.resumeY > b.cutY + 0.5)
      .sort((a, b) => a.cutY - b.cutY);
    if (sorted.length === 0) {
      clearLeafExclusion(leafEl);
      continue;
    }
    const pts = ['0 0'];
    let maxH = 0;
    for (const band of sorted) {
      const cutY = Math.max(0, Math.ceil(band.cutY * 2) / 2);
      const resumeY = Math.max(cutY + 0.5, Math.round(band.resumeY * 2) / 2);
      pts.push(
        `0 ${cutY}px`,
        `100% ${cutY}px`,
        `100% ${resumeY}px`,
        `0 ${resumeY}px`
      );
      if (resumeY > maxH) maxH = resumeY;
    }
    if (leafEl.getAttribute(CUT_ATTR) !== cutKind) {
      leafEl.setAttribute(CUT_ATTR, cutKind);
    }
    setRuntimeStyle(leafEl, 'pagination', {
      '--editor-cut-h': `${maxH}px`,
      '--editor-cut-poly': `polygon(${pts.join(', ')})`,
    });
    cutElements.push(leafEl);
  }

  const childGapElements: HTMLElement[] = [];
  for (const [childEl, gapPx] of nextChildGaps) {
    childEl.setAttribute(CHILD_GAP_ATTR, 'true');
    setRuntimeStyle(childEl, 'pagination', {
      '--editor-child-gap': `${gapPx}px`,
    });
    childGapElements.push(childEl);
  }
  return {
    bands: activeBands,
    childGaps: childGapElements,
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
  readonly applyExclusions: (
    nextBreaksByKey: ReadonlyMap<
      string,
      Readonly<{
        blockEl: HTMLElement;
        breaks: readonly FlowLineBreakPlan[];
        probed: ProbedBlockLines;
      }>
    >
  ) => void;
  readonly clearAll: () => void;
  readonly getTotalBreakHeight: (key: NodeKey) => number;
  readonly hasActiveExclusions: () => boolean;
  readonly slots: () => readonly BreakSlot[];
}

const mapOffset = (off: number, at: number, rem: number, ins: number) =>
  off <= at ? off : rem > 0 && off < at + rem ? at + ins : off - rem + ins;

const sanitizeBreaks = (
  breaks: readonly BlockBreak[],
  maxLen: number | undefined
): readonly BlockBreak[] =>
  breaks.filter(
    (br, idx, arr) =>
      br.offset > 0 &&
      (maxLen === undefined || br.offset < maxLen) &&
      arr[idx - 1]?.offset !== br.offset
  );

/** View-scoped `FragmentPort` using zero-DOM-split paragraph-local `::before` CSS exclusions. */
export function createFragmentPort(
  options: CreateFragmentPortOptions = {}
): FragmentPortRuntime {
  const breaksByKey = new Map<NodeKey, readonly BlockBreak[]>();
  const projectionsByKey = new Map<string, ActiveBlockProjection>();
  const rootName = options.root ?? 'main';
  let localDocVersion = 0;

  const clearProj = (keyStr: string) => {
    const prev = projectionsByKey.get(keyStr);
    if (!prev) return;
    for (const el of prev.cutElements) clearLeafExclusion(el);
    for (const el of prev.childGaps) clearChildGap(el);
    projectionsByKey.delete(keyStr);
  };

  const setKeyBreaks = (key: NodeKey, next: readonly BlockBreak[]) => {
    const cleaned = sanitizeBreaks(next, options.getBlockTextLength?.(key));
    if (cleaned.length === 0) {
      breaksByKey.delete(key);
      clearProj(String(key));
    } else {
      breaksByKey.set(key, cleaned);
    }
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
          const { after, before } = eff;
          const cur = breaksByKey.get(eff.owner);
          if (cur) {
            const rem = Math.max(0, before.to - before.from);
            const ins = Math.max(0, after.to - after.from);
            setKeyBreaks(
              eff.owner,
              cur.map((b) => ({
                ...b,
                offset: mapOffset(b.offset, before.from, rem, ins),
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

  const write = (
    next: ReadonlyMap<NodeKey, readonly BlockBreak[]>,
    docVersion: number
  ) => {
    if (
      docVersion !==
      (options.getDocVersion ? options.getDocVersion() : localDocVersion)
    ) {
      return { status: 'stale' as const };
    }
    const deferred: NodeKey[] = [];
    for (const [key, raw] of next) {
      if (options.isBlockComposing?.(key)) deferred.push(key);
      else setKeyBreaks(key, raw);
    }
    for (const key of Array.from(breaksByKey.keys())) {
      if (next.has(key)) continue;
      if (options.isBlockComposing?.(key)) deferred.push(key);
      else setKeyBreaks(key, []);
    }
    return { deferred, status: 'applied' as const };
  };

  const applyExclusions: FragmentPortRuntime['applyExclusions'] = (
    nextBreaksByKey
  ) => {
    for (const existingKey of Array.from(projectionsByKey.keys())) {
      if (!nextBreaksByKey.has(existingKey)) {
        clearProj(existingKey);
        breaksByKey.delete(existingKey);
      }
    }
    for (const [keyStr, entry] of nextBreaksByKey) {
      const nextProj = applyExclusionsToDom(
        entry.blockEl,
        entry.breaks,
        entry.probed,
        projectionsByKey.get(keyStr)
      );
      if (nextProj) {
        projectionsByKey.set(keyStr, nextProj);
        breaksByKey.set(
          keyStr,
          entry.breaks.map((b) => ({
            advance: b.advance,
            hyphen: b.hyphen,
            offset: b.offset,
          }))
        );
      } else {
        projectionsByKey.delete(keyStr);
        breaksByKey.delete(keyStr);
      }
    }
  };

  const crossVertical = (ctx: VerticalCrossContext): Point | null => {
    if (projectionsByKey.size === 0 || !options.getBlock) return null;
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

    const lineStep = Math.max(12, caretRect.height || 18);
    let targetTop = 0;
    let targetBottom = 0;
    let found = false;
    let bestDist = lineStep * 1.6;

    for (const proj of projectionsByKey.values()) {
      for (const band of proj.bands) {
        if (!band.leafEl.isConnected) continue;
        const contentTop =
          band.leafEl.getBoundingClientRect().top +
          readLeafInsets(band.leafEl, win).padTop;
        const bandTop = contentTop + band.cutY;
        const bandBottom = contentTop + band.resumeY;
        if (bandBottom - bandTop <= 1) continue;
        const dist = ctx.forward
          ? bandTop - caretRect.bottom
          : caretRect.top - bandBottom;
        if (dist >= -lineStep * 0.5 && dist <= bestDist) {
          bestDist = dist;
          targetTop = bandTop;
          targetBottom = bandBottom;
          found = true;
        }
      }
    }
    if (!found) return null;

    const hit = caretPointFromCoords(
      ctx.editable.ownerDocument,
      ctx.goalX,
      ctx.forward ? targetBottom + lineStep * 0.5 : targetTop - lineStep * 0.5,
      ctx.editable
    );
    return hit
      ? fromDOMPoint(ctx.editable, options.getBlock, hit.node, hit.offset)
      : null;
  };

  const clearAll = () => {
    for (const k of Array.from(projectionsByKey.keys())) clearProj(k);
    breaksByKey.clear();
  };

  return {
    applyExclusions,
    breaksOf: (key) => breaksByKey.get(key),
    clearAll,
    crossVertical,
    destroy: clearAll,
    getTotalBreakHeight: (key) => {
      const proj = projectionsByKey.get(String(key));
      if (proj) return proj.totalAdvance;
      return (
        breaksByKey.get(key)?.reduce((s, b) => s + Math.max(0, b.advance), 0) ??
        0
      );
    },
    hasActiveExclusions: () => projectionsByKey.size > 0,
    mapCommit,
    slots: () => {
      const out: BreakSlot[] = [];
      for (const [key, breaks] of breaksByKey) {
        const host = options.getBlockElement?.(key);
        if (host && breaks.length > 0) out.push({ breaks, host, key });
      }
      return out;
    },
    write,
  };
}
