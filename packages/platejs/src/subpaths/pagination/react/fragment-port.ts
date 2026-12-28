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
import type { FlowLineBreakPlan } from '../../../pagination/solver';
import { resolveZoom } from './dom-helpers';
import {
  CHILD_GAP_ATTR,
  CUT_ATTR,
  CUT_MEASURING_ATTR,
  type ExclusionCutKind,
  type ProbedBlockLines,
  readLeafInsets,
  resolveChildPath,
} from './line-metrics';

export { probeBlockLineMetrics, type ProbedBlockLines } from './line-metrics';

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
  prev: ActiveBlockProjection | undefined,
  carryIn = 0
): Readonly<{ carryOut: number; projection: ActiveBlockProjection | null }> {
  const validPrev =
    prev && prev.blockEl === blockEl && blockEl.isConnected ? prev : undefined;
  const nextCuts = new Map<
    HTMLElement,
    {
      bands: Array<{ cutY: number; lineTop: number; resumeY: number }>;
      cutKind: ExclusionCutKind;
    }
  >();
  const nextGaps = new Map<HTMLElement, number>();
  const activeBands: ActiveBand[] = [];
  let totalAdvance = 0;
  let carry = carryIn;

  if (probed && breaks.length > 0 && blockEl.isConnected) {
    const { lineOwners, lines } = probed;
    let cumShift = 0;
    let leafOriginShift = 0;
    let leafActualDelta = 0;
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
        leafActualDelta = 0;
        lastOwnerKey = nextOwner.pathKey;
      }

      if (
        prevOwner.pathKey === nextOwner.pathKey &&
        nextOwner.cutKind !== null
      ) {
        const shiftedTop = nextOwner.contentTop + leafOriginShift;
        const localCutY = Math.max(0, br.cutY - shiftedTop + leafActualDelta);
        const localResumeY = Math.max(localCutY, br.resumeY - shiftedTop);
        const localLineTop = Math.max(
          0,
          lines[k].top -
            nextOwner.contentTop +
            (cumShift - leafOriginShift) +
            leafActualDelta
        );
        if (localResumeY > localCutY + 0.5) {
          // Align resumeY to an integer step from the resumed line's top and diffuse sub-pixel rounding across downstream breaks so drift stays within +/-0.5px over hundreds of pages.
          const snappedAdv = Math.max(
            1,
            Math.round(localResumeY - carry - localLineTop)
          );
          const snappedResumeY =
            Math.round((localLineTop + snappedAdv) * 100) / 100;
          let entry = nextCuts.get(nextLeafEl);
          if (!entry) {
            entry = { bands: [], cutKind: nextOwner.cutKind };
            nextCuts.set(nextLeafEl, entry);
          }
          entry.bands.push({
            cutY: localCutY,
            lineTop: localLineTop,
            resumeY: snappedResumeY,
          });
          activeBands.push({
            cutY: localCutY,
            leafEl: nextLeafEl,
            resumeY: snappedResumeY,
          });
          const stepDelta = snappedAdv - br.advance;
          totalAdvance += snappedAdv;
          leafActualDelta += stepDelta;
          carry += stepDelta;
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
        leafActualDelta = 0;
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
  if (nextCuts.size === 0 && nextGaps.size === 0) {
    return { carryOut: carry, projection: null };
  }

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
      const resumeY = Math.max(1, Math.round(b.resumeY * 100) / 100);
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
    carryOut: carry,
    projection: {
      bands: activeBands,
      blockEl,
      childGapEntries,
      childGaps: childGapElements,
      cutBands,
      cutElements,
      totalAdvance,
    },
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
        blockIndex?: number;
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
    >,
    options?: Readonly<{
      onBeforeBlock?: (blockIndex: number, carry: number) => number;
      preservedKeys?: ReadonlySet<string>;
    }>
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
            const rawStep = perLeaf * ((bi + 1) / bands.length);
            const step =
              Math.abs(rawStep) >= 0.5
                ? Math.round(rawStep)
                : Math.round(rawStep * 2) / 2;
            const next = Math.max(
              b.cutY + 1,
              Math.round((b.resumeY + step) * 100) / 100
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
    applyExclusions: (nextBreaksByKey, retainedBreakPlans, applyOptions) => {
      const preservedKeys = applyOptions?.preservedKeys;
      const onBeforeBlock = applyOptions?.onBeforeBlock;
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
      let carry = 0;
      for (const [k, entry] of nextBreaksByKey) {
        if (options.isBlockComposing?.(k)) {
          deferredKeys.add(k);
          continue;
        }
        if (preservedKeys?.has(k)) {
          const existing = projections.get(k);
          if (
            existing &&
            existing.blockEl === entry.blockEl &&
            existing.blockEl.isConnected &&
            existing.bands.length + existing.childGapEntries.length ===
              entry.breaks.length
          ) {
            cachedPlans.set(k, { breaks: entry.breaks, probed: entry.probed });
            continue;
          }
        }
        if (onBeforeBlock && entry.blockIndex !== undefined) {
          carry = onBeforeBlock(entry.blockIndex, carry);
        }
        const { carryOut, projection: nextProj } = applyExclusionsToDom(
          entry.blockEl,
          entry.breaks,
          entry.probed,
          projections.get(k),
          onBeforeBlock ? carry : 0
        );
        if (onBeforeBlock) carry = carryOut;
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
      if (onBeforeBlock && Math.abs(carry) > 0.01) {
        onBeforeBlock(Number.POSITIVE_INFINITY, carry);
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
      const { projection: nextProj } = applyExclusionsToDom(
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
