import type {
  InkCopy,
  InkMark,
  InkMarkBlock,
  InkPassageCluster,
  InkPassageMark,
  InkRun,
  InkSample,
} from './BaseInkPlugin';
import { inkWorkMetrics } from './inkDiff.internal';
import {
  avgLineHeightOf as linesAvgHeight,
  boundsOfSamples,
} from './inkGeometry.internal';
import { placedPolylinesOf } from './inkMatch.internal';
import { byMark } from './inkPlaces.internal';
import { classifyInkMark } from './inkReflow.internal';

/** Max gap (px) between two touching/overlapping same-author strokes in passage clustering. */
const OVERLAP_GAP_PX = 20;
/** Temporal burst window (ms) uniting sequential strokes of one annotation gesture. */
const CLUSTER_BURST_MS = 4000;
/** Vertical line-height multiplier for sequential margin strokes on the same side. */
const MARGIN_BURST_LINE_GAP = 0.65;
/** Horizontal line-height multiplier for multi-word margin notes on the same side. */
const MARGIN_BURST_X_GAP = 3.5;
/** Horizontal/vertical line-height multipliers for multi-stroke inline glyphs/arrows. */
const INLINE_BURST_X_GAP = 0.85;
const INLINE_BURST_Y_GAP = 0.65;
/** Horizontal/vertical line-height multipliers bridging an inline leader to a margin note. */
const MIXED_BURST_X_GAP = 1.75;
const MIXED_BURST_Y_GAP = 0.9;
/** Minimum left inset inside the ink layer (matches `inkMatch.internal.ts`). */
const LAYER_CLAMP_INSET = 4;

type Box = Readonly<{
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
}>;

type BlockProjection = Readonly<{
  avgLh: number;
  block: InkMarkBlock;
  box: Box;
  is1DFlow: boolean;
  runs: readonly InkRun[];
}>;

type InkClusterMember = Readonly<{
  copies: ReadonlyArray<InkCopy | undefined>;
  mark: InkMark;
}>;

type InkStrokeCluster = Readonly<{
  indices: readonly number[];
  kind: 'inline' | 'margin' | 'mixed';
}>;

type ClusterMode = 'passage' | 'placement';

export type InkClusterPlacedItem = Readonly<{
  drifted?: true;
  dx: number;
  dy: number;
  mark: InkMark;
  strokes?: ReadonlyArray<readonly InkSample[]>;
  wrapSplit?: true;
}>;

/** Memoize immutable `(mark, copy)` projections keyed by object identity. */
const projectionCache = new WeakMap<
  InkMark,
  WeakMap<InkCopy, BlockProjection | null>
>();

const sampleBounds = (
  samples: readonly InkSample[],
  offsetX: number,
  offsetY: number,
  radius: number
): Box | null => {
  if (samples.length === 0) return null;

  const b = boundsOfSamples(samples);

  return {
    maxX: b.maxX - offsetX + radius,
    maxY: b.maxY - offsetY + radius,
    minX: b.minX - offsetX - radius,
    minY: b.minY - offsetY - radius,
  };
};

const avgLineHeightOf = (copy: InkCopy): number =>
  copy.lines.length > 0 ? linesAvgHeight(copy.lines) : 24;

const runsOverlap = (a: readonly InkRun[], b: readonly InkRun[]): boolean => {
  for (const ra of a) {
    for (const rb of b) {
      const aEmpty = ra.start === ra.end;
      const bEmpty = rb.start === rb.end;

      if (aEmpty && bEmpty) {
        if (ra.start === rb.start) return true;
      } else if (aEmpty) {
        if (ra.start >= rb.start && ra.start <= rb.end) return true;
      } else if (bEmpty) {
        if (rb.start >= ra.start && rb.start <= ra.end) return true;
      } else if (ra.start < rb.end && rb.start < ra.end) {
        return true;
      }
    }
  }

  return false;
};

const hasOwnTextRuns = (mark: InkMark): boolean =>
  mark.blocks.some((b) => b.runs.length > 0);

const projectSingle = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock
): BlockProjection | null => {
  let byCopy = projectionCache.get(mark);
  const cached = byCopy?.get(copy);

  if (cached !== undefined && (cached === null || cached.block === block)) {
    return cached;
  }
  inkWorkMetrics.projectionsComputed += 1;

  const box = sampleBounds(
    mark.samples,
    block.left,
    block.top,
    mark.brush.size / 2
  );
  const computed: BlockProjection | null = box
    ? {
        avgLh: avgLineHeightOf(copy),
        block,
        box,
        is1DFlow:
          !mark.margin &&
          copy.lines.length > 0 &&
          block.runs.length > 0 &&
          classifyInkMark(mark, copy, block) === 'flow',
        runs: block.runs,
      }
    : null;

  if (!byCopy) {
    byCopy = new WeakMap();
    projectionCache.set(mark, byCopy);
  }
  byCopy.set(copy, computed);

  return computed;
};

const projectOnBlock = (
  member: InkClusterMember,
  targetBlockId?: string
): ReadonlyArray<readonly [blockId: string, proj: BlockProjection]> => {
  const out: Array<readonly [string, BlockProjection]> = [];
  const { copies, mark } = member;

  for (let i = 0; i < mark.blocks.length; i += 1) {
    const copy = copies[i];
    const block = mark.blocks[i];

    if (!copy || !block) continue;
    if (targetBlockId !== undefined && copy.block !== targetBlockId) continue;

    const proj = projectSingle(mark, copy, block);

    if (proj) out.push([copy.block, proj]);
  }

  return out;
};

const pairCompatible = (
  markA: InkMark,
  a: BlockProjection,
  markB: InkMark,
  b: BlockProjection,
  mode: ClusterMode
): boolean => {
  const marginA = markA.margin;
  const marginB = markB.margin;

  if (marginA && marginB && marginA.side !== marginB.side) return false;
  if (a.is1DFlow && b.is1DFlow && !runsOverlap(a.runs, b.runs)) return false;

  if (mode === 'placement') {
    if (a.block.copy !== b.block.copy) return false;
    if (
      !marginA &&
      !marginB &&
      a.runs.length > 0 &&
      b.runs.length > 0 &&
      !runsOverlap(a.runs, b.runs)
    ) {
      return false;
    }
  }

  return true;
};

const shouldClusterPair = (
  markA: InkMark,
  a: BlockProjection,
  markB: InkMark,
  b: BlockProjection,
  mode: ClusterMode
): boolean => {
  if (!pairCompatible(markA, a, markB, b, mode)) return false;

  const gapX = Math.max(0, a.box.minX - b.box.maxX, b.box.minX - a.box.maxX);
  const gapY = Math.max(0, a.box.minY - b.box.maxY, b.box.minY - a.box.maxY);

  // Any-time spatial overlap applies only to semantic passage clustering; live
  // placement always requires the temporal burst window so unrelated strokes
  // drawn >4s apart never hijack each other's anchors.
  if (mode === 'passage' && gapX <= OVERLAP_GAP_PX && gapY <= OVERLAP_GAP_PX) {
    return true;
  }

  if (Math.abs(markA.at - markB.at) > CLUSTER_BURST_MS) return false;

  const avgLh = (a.avgLh + b.avgLh) / 2;
  const marginA = markA.margin;
  const marginB = markB.margin;

  if (marginA && marginB) {
    return (
      gapY <= MARGIN_BURST_LINE_GAP * avgLh &&
      gapX <= MARGIN_BURST_X_GAP * avgLh
    );
  }
  if (marginA || marginB) {
    return (
      gapX <= MIXED_BURST_X_GAP * avgLh && gapY <= MIXED_BURST_Y_GAP * avgLh
    );
  }

  return (
    gapX <= INLINE_BURST_X_GAP * avgLh && gapY <= INLINE_BURST_Y_GAP * avgLh
  );
};

/**
 * Partition ink marks into unified temporal+spatial stroke clusters across
 * inline and margin marks while preserving strict per-author isolation.
 */
const clusterInkMarks = (
  members: readonly InkClusterMember[],
  mode: ClusterMode,
  blockId?: string
): readonly InkStrokeCluster[] => {
  const count = members.length;

  if (count === 0) return Object.freeze([]);

  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    let cur = i;

    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }

    return cur;
  };

  // Bucket strictly by (blockId, author) so different authors never unite.
  const buckets = new Map<
    string,
    Array<Readonly<{ index: number; proj: BlockProjection }>>
  >();

  for (let i = 0; i < count; i += 1) {
    const member = members[i];

    for (const [bid, proj] of projectOnBlock(member, blockId)) {
      const key = `${bid}\u0000${member.mark.author}`;
      let list = buckets.get(key);

      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push({ index: i, proj });
    }
  }

  // Track component members per bucket so transitive merges cannot unite
  // incompatible marks (e.g. a bridging dot between two disjoint 1D flows).
  const compMembers = Array.from({ length: count }, (_, i) => [i]);
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);

    if (ra === rb) return;

    const keep = Math.min(ra, rb);
    const drop = Math.max(ra, rb);

    parent[drop] = keep;
    for (const memberIdx of compMembers[drop]) {
      compMembers[keep].push(memberIdx);
    }
    compMembers[drop] = [];
  };

  for (const entries of buckets.values()) {
    if (entries.length < 2) continue;

    // Sort by minY so the inner loop breaks once gapY exceeds the bucket max.
    entries.sort((a, b) => a.proj.box.minY - b.proj.box.minY);

    let maxAvgLh = 24;
    const projByIndex = new Map<number, BlockProjection>();

    for (const entry of entries) {
      if (entry.proj.avgLh > maxAvgLh) maxAvgLh = entry.proj.avgLh;
      projByIndex.set(entry.index, entry.proj);
    }

    const maxReachY = Math.max(OVERLAP_GAP_PX, MIXED_BURST_Y_GAP * maxAvgLh);

    const canMergeComponents = (idxA: number, idxB: number): boolean => {
      const ra = find(idxA);
      const rb = find(idxB);

      if (ra === rb) return false;

      for (const ma of compMembers[ra]) {
        const markA = members[ma].mark;
        const pa = projByIndex.get(ma);

        for (const mb of compMembers[rb]) {
          const markB = members[mb].mark;

          if (
            markA.margin &&
            markB.margin &&
            markA.margin.side !== markB.margin.side
          ) {
            return false;
          }
          const pb = projByIndex.get(mb);

          if (!pa || !pb) continue;
          if (!pairCompatible(markA, pa, markB, pb, mode)) {
            return false;
          }
        }
      }

      return true;
    };

    for (let i = 0; i < entries.length; i += 1) {
      const ei = entries[i];
      const mi = members[ei.index].mark;

      for (let j = i + 1; j < entries.length; j += 1) {
        const ej = entries[j];

        if (ej.proj.box.minY - ei.proj.box.maxY > maxReachY) break;
        if (find(ei.index) === find(ej.index)) continue;
        inkWorkMetrics.pairChecks += 1;
        if (
          shouldClusterPair(
            mi,
            ei.proj,
            members[ej.index].mark,
            ej.proj,
            mode
          ) &&
          canMergeComponents(ei.index, ej.index)
        ) {
          union(ei.index, ej.index);
        }
      }
    }
  }

  const groups = new Map<number, number[]>();

  for (let i = 0; i < count; i += 1) {
    const root = find(i);
    let list = groups.get(root);

    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(i);
  }

  const clusters: InkStrokeCluster[] = [];

  for (const indices of groups.values()) {
    indices.sort((a, b) => byMark(members[a].mark, members[b].mark));

    let hasInline = false;
    let hasMargin = false;

    for (const idx of indices) {
      if (members[idx].mark.margin) hasMargin = true;
      else hasInline = true;
    }

    clusters.push(
      Object.freeze({
        indices: Object.freeze(indices),
        kind:
          hasInline && hasMargin ? 'mixed' : hasMargin ? 'margin' : 'inline',
      })
    );
  }

  return Object.freeze(clusters);
};

const sharedBlockOrigins = (
  a: InkClusterMember,
  b: InkClusterMember,
  blockId?: string
): readonly [InkMarkBlock, InkCopy, InkMarkBlock] | null => {
  for (let i = 0; i < a.copies.length; i += 1) {
    const ca = a.copies[i];
    const ba = a.mark.blocks[i];

    if (!ca || !ba) continue;
    if (blockId !== undefined && ca.block !== blockId) continue;
    for (let j = 0; j < b.copies.length; j += 1) {
      const cb = b.copies[j];
      const bb = b.mark.blocks[j];

      if (cb && bb && cb.block === ca.block) return [ba, ca, bb];
    }
  }

  return null;
};

const extremePointOf = (
  points: ReadonlyArray<readonly [number, number]>,
  mode: 'center' | 'left' | 'right'
): readonly [number, number] | null => {
  if (points.length === 0) return null;
  if (mode === 'center') {
    const b = boundsOfSamples(points);

    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  }

  let best = points[0];

  for (let i = 1; i < points.length; i += 1) {
    if (mode === 'right' ? points[i][0] > best[0] : points[i][0] < best[0]) {
      best = points[i];
    }
  }

  return best;
};

const lerp2d = (
  a: readonly [number, number],
  b: readonly [number, number],
  u: number
): readonly [number, number] => [
  a[0] + (b[0] - a[0]) * u,
  a[1] + (b[1] - a[1]) * u,
];

/**
 * For wrapped 1D flow leaders, map the follower's attachment point by
 * source-sample timestamp (or arc-length fallback) onto the split flow
 * polylines so an arrowhead on line 1 stays on line 1 instead of snapping
 * back to the spatial maxX on line 0.
 */
const flowLeaderDelta = (
  leader: InkClusterPlacedItem,
  leaderBlock: InkMarkBlock,
  followerMark: InkMark,
  followerBlock: InkMarkBlock
): readonly [dx: number, dy: number] | null => {
  const placedPolys = placedPolylinesOf(leader.mark, {
    dx: leader.dx,
    dy: leader.dy,
    strokes: leader.strokes,
    type: 'ink',
  }).filter((poly) => poly.length > 0);
  const orig = leader.mark.samples;
  const fBox = sampleBounds(
    followerMark.samples,
    followerBlock.left,
    followerBlock.top,
    0
  );

  if (placedPolys.length === 0 || orig.length === 0 || !fBox) return null;

  const fCx = (fBox.minX + fBox.maxX) / 2;
  const fCy = (fBox.minY + fBox.maxY) / 2;
  let origRefX = orig[0][0] - leaderBlock.left;
  let origRefY = orig[0][1] - leaderBlock.top;
  let targetT = orig[0][3];
  let bestArc = 0;
  let bestDistSq = (origRefX - fCx) ** 2 + (origRefY - fCy) ** 2;
  let origTotal = 0;

  for (let i = 1; i < orig.length; i += 1) {
    const ax = orig[i - 1][0] - leaderBlock.left;
    const ay = orig[i - 1][1] - leaderBlock.top;
    const vx = orig[i][0] - leaderBlock.left - ax;
    const vy = orig[i][1] - leaderBlock.top - ay;
    const lenSq = vx * vx + vy * vy;
    const segLen = Math.sqrt(lenSq);
    const u =
      lenSq > 0
        ? Math.min(1, Math.max(0, ((fCx - ax) * vx + (fCy - ay) * vy) / lenSq))
        : 0;
    const px = ax + vx * u;
    const py = ay + vy * u;
    const dSq = (px - fCx) ** 2 + (py - fCy) ** 2;

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      origRefX = px;
      origRefY = py;
      targetT = orig[i - 1][3] + (orig[i][3] - orig[i - 1][3]) * u;
      bestArc = origTotal + segLen * u;
    }
    origTotal += segLen;
  }

  const strokes = leader.strokes ?? [];
  let placedRef: readonly [number, number] | null = null;

  if (
    (orig.at(-1)?.[3] ?? orig[0][3]) > orig[0][3] &&
    strokes.length === placedPolys.length
  ) {
    let closestT = Number.POSITIVE_INFINITY;

    for (let s = 0; s < strokes.length && closestT > 0; s += 1) {
      const src = strokes[s];
      const dst = placedPolys[s];

      for (let i = 0; i < src.length && i < dst.length; i += 1) {
        if (i + 1 < src.length && i + 1 < dst.length) {
          const tA = src[i][3];
          const tB = src[i + 1][3];

          if (
            (tA <= targetT && targetT <= tB) ||
            (tB <= targetT && targetT <= tA)
          ) {
            placedRef = lerp2d(
              dst[i],
              dst[i + 1],
              tB === tA ? 0 : (targetT - tA) / (tB - tA)
            );
            closestT = 0;
            break;
          }
        }
        const dt = Math.abs(src[i][3] - targetT);

        if (dt < closestT) {
          closestT = dt;
          placedRef = dst[i];
        }
      }
    }
  }

  if (!placedRef) {
    let placedTotal = 0;

    for (const poly of placedPolys) {
      for (let i = 1; i < poly.length; i += 1) {
        placedTotal += Math.hypot(
          poly[i][0] - poly[i - 1][0],
          poly[i][1] - poly[i - 1][1]
        );
      }
    }

    const targetArc = (origTotal > 0 ? bestArc / origTotal : 0) * placedTotal;
    let acc = 0;

    for (const poly of placedPolys) {
      for (let i = 1; i < poly.length; i += 1) {
        const seg = Math.hypot(
          poly[i][0] - poly[i - 1][0],
          poly[i][1] - poly[i - 1][1]
        );

        if (acc + seg >= targetArc && seg > 0) {
          placedRef = lerp2d(poly[i - 1], poly[i], (targetArc - acc) / seg);
          break;
        }
        acc += seg;
      }
      if (placedRef) break;
    }

    placedRef ??= placedPolys.at(-1)?.at(-1) ?? placedPolys[0][0];
  }

  return [
    placedRef[0] - (origRefX + followerBlock.left),
    placedRef[1] - (origRefY + followerBlock.top),
  ];
};

const resynthesizedLeaderDelta = (
  leader: InkClusterPlacedItem,
  leaderBlock: InkMarkBlock,
  leaderCopy: InkCopy,
  followerMark: InkMark,
  followerBlock: InkMarkBlock
): readonly [dx: number, dy: number] | null => {
  const leaderProj = projectSingle(leader.mark, leaderCopy, leaderBlock);

  if (leaderProj?.is1DFlow) {
    return flowLeaderDelta(leader, leaderBlock, followerMark, followerBlock);
  }

  const placedPts = placedPolylinesOf(leader.mark, {
    dx: leader.dx,
    dy: leader.dy,
    strokes: leader.strokes,
    type: 'ink',
  }).flat();

  if (placedPts.length === 0 || leader.mark.samples.length === 0) return null;

  const origPts = leader.mark.samples.map(
    ([x, y]) => [x - leaderBlock.left, y - leaderBlock.top] as const
  );
  let mode: 'center' | 'left' | 'right' = 'center';

  if (followerMark.margin?.side === 'right') {
    mode = 'right';
  } else if (followerMark.margin?.side === 'left') {
    mode = 'left';
  } else {
    const origCenter = extremePointOf(origPts, 'center');
    const fBox = sampleBounds(
      followerMark.samples,
      followerBlock.left,
      followerBlock.top,
      0
    );

    if (origCenter && fBox) {
      const fCx = (fBox.minX + fBox.maxX) / 2;

      if (fCx > origCenter[0] + 12) mode = 'right';
      else if (fCx < origCenter[0] - 12) mode = 'left';
    }
  }

  const origRef = extremePointOf(origPts, mode);
  const placedRef = extremePointOf(placedPts, mode);

  if (!origRef || !placedRef) return null;

  return [
    placedRef[0] - (origRef[0] + followerBlock.left),
    placedRef[1] - (origRef[1] + followerBlock.top),
  ];
};

const pickClusterLeaderIndex = <T extends InkClusterPlacedItem>(
  items: readonly T[],
  cluster: InkStrokeCluster
): number => {
  const pool =
    cluster.kind === 'margin'
      ? cluster.indices.filter((i) => items[i].strokes === undefined)
      : cluster.kind === 'mixed'
        ? cluster.indices.filter((i) => !items[i].mark.margin)
        : cluster.indices;
  if (cluster.kind !== 'margin') {
    const withRuns = pool.filter((i) => hasOwnTextRuns(items[i].mark));

    if (withRuns.length > 0) {
      return withRuns.find((i) => !items[i].drifted) ?? withRuns[0];
    }
  }

  const nonDrifted = pool.filter((i) => !items[i].drifted);
  const candidates = nonDrifted.length > 0 ? nonDrifted : pool;

  return candidates[0] ?? cluster.indices[0];
};

/**
 * Clamp a shared margin `targetDx` so a sibling stroke whose individual
 * placement sat at or right of `LAYER_CLAMP_INSET` is never pushed past
 * `LAYER_CLAMP_INSET` into negative X.
 */
const boundMarginDx = (
  mark: InkMark,
  indivDx: number,
  targetDx: number
): number => {
  const rawBox = sampleBounds(mark.samples, 0, 0, mark.brush.size / 2);

  if (!rawBox) return targetDx;

  const indivMinX = rawBox.minX + indivDx;

  if (indivMinX >= LAYER_CLAMP_INSET) {
    return Math.max(targetDx, LAYER_CLAMP_INSET - rawBox.minX);
  }

  return targetDx;
};

const applyAligned = <T extends InkClusterPlacedItem>(
  items: T[],
  idx: number,
  nextDx: number,
  nextDy: number,
  leaderDrifted: true | undefined
): void => {
  const item = items[idx];
  // Only clear drift on unanchored helper strokes (no text runs) or single-block
  // line-wrap splits; never mask real text-anchor drift on word-anchored marks.
  const clearDrifted =
    item.drifted === true &&
    leaderDrifted === undefined &&
    (!hasOwnTextRuns(item.mark) || item.wrapSplit === true);

  if (item.dx !== nextDx || item.dy !== nextDy || clearDrifted) {
    const next: T = { ...item, dx: nextDx, dy: nextDy };

    if (clearDrifted) delete (next as { drifted?: true }).drifted;
    items[idx] = next;
  }
};

/**
 * Align placed stroke items in-place so every temporal+spatial cluster moves
 * coherently across live DOM placement, headless AI SVG, and offscreen VLM PNG
 * without clobbering resynthesized Bubble Sets contours (`strokes !== undefined`).
 */
export const alignClusterPlacements = <T extends InkClusterPlacedItem>(
  items: T[],
  copiesOf: (mark: InkMark) => readonly InkCopy[],
  blockId?: string
): void => {
  if (items.length < 2) return;

  const members: InkClusterMember[] = items.map((item) => ({
    copies: copiesOf(item.mark),
    mark: item.mark,
  }));
  const clusters = clusterInkMarks(members, 'placement', blockId);

  for (const cluster of clusters) {
    if (cluster.indices.length < 2) continue;

    if (cluster.kind === 'margin') {
      const rigidIndices = cluster.indices.filter(
        (i) => items[i].strokes === undefined
      );

      if (rigidIndices.length < 2) continue;

      const leaderIdx = pickClusterLeaderIndex(items, cluster);
      const leader = items[leaderIdx];
      const leaderMember = members[leaderIdx];
      const side = leader.mark.margin?.side;
      const aligned = rigidIndices.flatMap((idx) => {
        const origins = sharedBlockOrigins(leaderMember, members[idx], blockId);

        if (!origins) return [];

        const [leaderBlock, , itemBlock] = origins;

        if (
          leader.mark.blocks.length > 1 &&
          leaderBlock !== leader.mark.blocks[0]
        ) {
          return [];
        }

        return [
          {
            dxInLeader: items[idx].dx - (leaderBlock.left - itemBlock.left),
            idx,
            itemBlock,
            leaderBlock,
          },
        ];
      });

      if (aligned.length < 2) continue;

      const clusterDx =
        side === 'right'
          ? Math.min(...aligned.map((e) => e.dxInLeader))
          : Math.max(...aligned.map((e) => e.dxInLeader));

      for (const { idx, itemBlock, leaderBlock } of aligned) {
        const targetDx = boundMarginDx(
          items[idx].mark,
          items[idx].dx,
          clusterDx + (leaderBlock.left - itemBlock.left)
        );

        applyAligned(
          items,
          idx,
          targetDx,
          leader.dy + (leaderBlock.top - itemBlock.top),
          leader.drifted
        );
      }
      continue;
    }

    const leaderIdx = pickClusterLeaderIndex(items, cluster);
    const leader = items[leaderIdx];
    const leaderMember = members[leaderIdx];
    const marginDxForSide = new Map<'left' | 'right', number>();

    if (cluster.kind === 'mixed') {
      for (const side of ['left', 'right'] as const) {
        const dxs: number[] = [];

        for (const i of cluster.indices) {
          if (
            i === leaderIdx ||
            items[i].strokes !== undefined ||
            items[i].mark.margin?.side !== side ||
            (leader.drifted === true && items[i].drifted === undefined)
          ) {
            continue;
          }

          const origins = sharedBlockOrigins(leaderMember, members[i], blockId);

          if (!origins) continue;
          dxs.push(items[i].dx - (origins[0].left - origins[2].left));
        }

        if (dxs.length >= 2) {
          marginDxForSide.set(
            side,
            side === 'right' ? Math.min(...dxs) : Math.max(...dxs)
          );
        }
      }
    }

    for (const idx of cluster.indices) {
      if (idx === leaderIdx) continue;

      const follower = items[idx];

      if (follower.strokes !== undefined) continue;
      if (
        follower.mark.margin &&
        follower.drifted === undefined &&
        leader.drifted === true
      ) {
        continue;
      }

      const origins = sharedBlockOrigins(leaderMember, members[idx], blockId);

      if (!origins) continue;

      const [leaderBlock, leaderCopy, followerBlock] = origins;

      if (
        leader.strokes === undefined &&
        leader.mark.blocks.length > 1 &&
        leaderBlock !== leader.mark.blocks[0]
      ) {
        continue;
      }

      if (
        !follower.mark.margin &&
        leaderBlock.runs.length > 0 &&
        followerBlock.runs.length > 0 &&
        !runsOverlap(leaderBlock.runs, followerBlock.runs)
      ) {
        continue;
      }

      const delta =
        leader.strokes !== undefined
          ? resynthesizedLeaderDelta(
              leader,
              leaderBlock,
              leaderCopy,
              follower.mark,
              followerBlock
            )
          : ([
              leader.dx + (leaderBlock.left - followerBlock.left),
              leader.dy + (leaderBlock.top - followerBlock.top),
            ] as const);

      if (!delta) continue;

      const side = follower.mark.margin?.side;
      const sharedMarginDx = side ? marginDxForSide.get(side) : undefined;
      const nextDx = side
        ? sharedMarginDx !== undefined
          ? boundMarginDx(
              follower.mark,
              follower.dx,
              sharedMarginDx + (leaderBlock.left - followerBlock.left)
            )
          : follower.dx
        : delta[0];

      applyAligned(items, idx, nextDx, delta[1], leader.drifted);
    }
  }
};

/**
 * Group passage marks into `InkPassageCluster`s using the unified
 * temporal+spatial cluster engine.
 */
export const clusterPassageMarks = (
  passageMarks: readonly InkPassageMark[],
  markById: ReadonlyMap<string, InkMark>,
  blockId: string,
  copyOf: (id: string) => InkCopy | undefined
): readonly InkPassageCluster[] => {
  if (passageMarks.length === 0) return Object.freeze([]);

  const members: InkClusterMember[] = [];
  const validIndices: number[] = [];

  for (let i = 0; i < passageMarks.length; i += 1) {
    const mark = markById.get(passageMarks[i].id);

    if (!mark) continue;

    const copies = mark.blocks.map((b) => copyOf(b.copy));

    if (!copies.some((c) => c?.block === blockId)) continue;
    members.push({ copies, mark });
    validIndices.push(i);
  }

  const clusters = clusterInkMarks(members, 'passage', blockId);
  let clusterIndex = 0;

  return Object.freeze(
    clusters.map((cluster): InkPassageCluster => {
      clusterIndex += 1;
      const words = new Set<number>();
      const markIds: string[] = [];

      for (const memberIdx of cluster.indices) {
        const pm = passageMarks[validIndices[memberIdx]];

        markIds.push(pm.id);
        for (const w of pm.words) words.add(w);
      }

      return Object.freeze({
        id: `c${clusterIndex}`,
        markIds: Object.freeze(markIds),
        position: cluster.kind === 'margin' ? 'margin' : 'text',
        words: Object.freeze([...words].sort((a, b) => a - b)),
      });
    })
  );
};
