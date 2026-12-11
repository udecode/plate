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
  LAYER_CLAMP_INSET,
  lerp2d,
  pathLengthOf,
  projectPointToSegment,
} from './inkGeometry.internal';
import { placedPolylinesOf } from './inkMatch.internal';
import { byMark } from './inkPlaces.internal';
import { classifyInkMark } from './inkReflow.internal';

const OVERLAP_GAP_PX = 20;
const CLUSTER_BURST_MS = 4000;
const MARGIN_BURST_LINE_GAP = 0.65;
const MARGIN_BURST_X_GAP = 3.5;
const INLINE_BURST_X_GAP = 0.85;
const INLINE_BURST_Y_GAP = 0.65;
const MIXED_BURST_X_GAP = 1.75;
const MIXED_BURST_Y_GAP = 0.9;

type Bounds2D = Pick<
  ReturnType<typeof boundsOfSamples>,
  'maxX' | 'maxY' | 'minX' | 'minY'
>;

type BlockProjection = Readonly<{
  avgLh: number;
  block: InkMarkBlock;
  box: Bounds2D;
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

const projectionCache = new WeakMap<
  InkMark,
  WeakMap<InkCopy, BlockProjection | null>
>();

const sampleBounds = (
  samples: readonly InkSample[],
  ox: number,
  oy: number,
  radius: number
): Bounds2D | null => {
  if (samples.length === 0) return null;
  const b = boundsOfSamples(samples);

  return {
    maxX: b.maxX - ox + radius,
    maxY: b.maxY - oy + radius,
    minX: b.minX - ox - radius,
    minY: b.minY - oy - radius,
  };
};

const runsOverlap = (a: readonly InkRun[], b: readonly InkRun[]): boolean =>
  a.some((ra) =>
    b.some((rb) =>
      ra.start === ra.end
        ? rb.start === rb.end
          ? ra.start === rb.start
          : ra.start >= rb.start && ra.start <= rb.end
        : rb.start === rb.end
          ? rb.start >= ra.start && rb.start <= ra.end
          : ra.start < rb.end && rb.start < ra.end
    )
  );

const hasOwnTextRuns = (mark: InkMark): boolean =>
  mark.blocks.some((b) => b.runs.length > 0);

const projectSingle = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock
): BlockProjection | null => {
  let byCopy = projectionCache.get(mark);
  const hit = byCopy?.get(copy);

  if (hit !== undefined && (hit === null || hit.block === block)) return hit;
  inkWorkMetrics.projectionsComputed += 1;

  const box = sampleBounds(
    mark.samples,
    block.left,
    block.top,
    mark.brush.size / 2
  );
  const computed: BlockProjection | null = box
    ? {
        avgLh: copy.lines.length > 0 ? linesAvgHeight(copy.lines) : 24,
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

  if (!byCopy) projectionCache.set(mark, (byCopy = new WeakMap()));
  byCopy.set(copy, computed);

  return computed;
};

const pairCompatible = (
  markA: InkMark,
  a: BlockProjection,
  markB: InkMark,
  b: BlockProjection,
  mode: ClusterMode
): boolean => {
  if (markA.margin && markB.margin && markA.margin.side !== markB.margin.side) {
    return false;
  }
  if (a.is1DFlow && b.is1DFlow && !runsOverlap(a.runs, b.runs)) return false;
  if (mode === 'placement') {
    if (a.block.copy !== b.block.copy) return false;
    if (
      !markA.margin &&
      !markB.margin &&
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

  // Any-time spatial overlap applies only to passage clustering; placement
  // always requires the temporal burst window so later strokes never hijack anchors.
  if (mode === 'passage' && gapX <= OVERLAP_GAP_PX && gapY <= OVERLAP_GAP_PX) {
    return true;
  }
  if (Math.abs(markA.at - markB.at) > CLUSTER_BURST_MS) return false;

  const avgLh = (a.avgLh + b.avgLh) / 2;

  if (markA.margin && markB.margin) {
    return (
      gapY <= MARGIN_BURST_LINE_GAP * avgLh &&
      gapX <= MARGIN_BURST_X_GAP * avgLh
    );
  }
  if (markA.margin || markB.margin) {
    return (
      gapX <= MIXED_BURST_X_GAP * avgLh && gapY <= MIXED_BURST_Y_GAP * avgLh
    );
  }

  return (
    gapX <= INLINE_BURST_X_GAP * avgLh && gapY <= INLINE_BURST_Y_GAP * avgLh
  );
};

const clusterInkMarks = (
  members: readonly InkClusterMember[],
  mode: ClusterMode,
  blockId?: string
): readonly InkStrokeCluster[] => {
  const count = members.length;

  if (count === 0) return Object.freeze([]);

  const parent = Array.from({ length: count }, (_, i) => i);
  const compMembers = Array.from({ length: count }, (_, i) => [i]);
  const find = (i: number): number => {
    let cur = i;

    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }

    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);

    if (ra === rb) return;
    const keep = Math.min(ra, rb);
    const drop = Math.max(ra, rb);

    parent[drop] = keep;
    compMembers[keep].push(...compMembers[drop]);
    compMembers[drop] = [];
  };

  // Bucket strictly by (blockId, author) so different authors never unite.
  const buckets = new Map<
    string,
    Array<Readonly<{ index: number; proj: BlockProjection }>>
  >();

  for (let i = 0; i < count; i += 1) {
    const { copies, mark } = members[i];

    for (let b = 0; b < mark.blocks.length; b += 1) {
      const copy = copies[b];
      const block = mark.blocks[b];

      if (
        !copy ||
        !block ||
        (blockId !== undefined && copy.block !== blockId)
      ) {
        continue;
      }
      const proj = projectSingle(mark, copy, block);

      if (!proj) continue;
      const key = `${copy.block}\u0000${mark.author}`;
      let list = buckets.get(key);

      if (!list) buckets.set(key, (list = []));
      list.push({ index: i, proj });
    }
  }

  for (const entries of buckets.values()) {
    if (entries.length < 2) continue;
    entries.sort((a, b) => a.proj.box.minY - b.proj.box.minY);

    let maxAvgLh = 24;
    const projByIndex = new Map<number, BlockProjection>();

    for (const entry of entries) {
      if (entry.proj.avgLh > maxAvgLh) maxAvgLh = entry.proj.avgLh;
      projByIndex.set(entry.index, entry.proj);
    }

    const maxReachY = Math.max(OVERLAP_GAP_PX, MIXED_BURST_Y_GAP * maxAvgLh);
    const canMerge = (ra: number, rb: number): boolean => {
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

          if (pa && pb && !pairCompatible(markA, pa, markB, pb, mode)) {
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
        const ra = find(ei.index);
        const rb = find(ej.index);

        if (ra === rb) continue;
        inkWorkMetrics.pairChecks += 1;
        if (
          shouldClusterPair(
            mi,
            ei.proj,
            members[ej.index].mark,
            ej.proj,
            mode
          ) &&
          canMerge(ra, rb)
        ) {
          union(ra, rb);
        }
      }
    }
  }

  const clusters: InkStrokeCluster[] = [];

  for (const indices of compMembers) {
    if (indices.length === 0) continue;
    indices.sort((a, b) => byMark(members[a].mark, members[b].mark));
    const hasMargin = indices.some((idx) => Boolean(members[idx].mark.margin));
    const hasInline = indices.some((idx) => !members[idx].mark.margin);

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

    if (!ca || !ba || (blockId !== undefined && ca.block !== blockId)) continue;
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

  return points.reduce((best, p) =>
    (mode === 'right' ? p[0] > best[0] : p[0] < best[0]) ? p : best
  );
};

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
    const proj = projectPointToSegment(
      [fCx, fCy],
      [orig[i - 1][0] - leaderBlock.left, orig[i - 1][1] - leaderBlock.top],
      [orig[i][0] - leaderBlock.left, orig[i][1] - leaderBlock.top]
    );

    if (proj.distSq < bestDistSq) {
      bestDistSq = proj.distSq;
      [origRefX, origRefY] = proj.point;
      targetT = orig[i - 1][3] + (orig[i][3] - orig[i - 1][3]) * proj.t;
      bestArc = origTotal + proj.segLen * proj.t;
    }
    origTotal += proj.segLen;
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
      const len = Math.min(src.length, dst.length);

      for (let i = 0; i < len; i += 1) {
        if (i + 1 < len) {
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
    const targetArc =
      (origTotal > 0 ? bestArc / origTotal : 0) *
      placedPolys.reduce((sum, poly) => sum + pathLengthOf(poly), 0);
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
  if (projectSingle(leader.mark, leaderCopy, leaderBlock)?.is1DFlow) {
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
  let mode: 'center' | 'left' | 'right' = followerMark.margin?.side ?? 'center';

  if (!followerMark.margin) {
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

  return origRef && placedRef
    ? [
        placedRef[0] - (origRef[0] + followerBlock.left),
        placedRef[1] - (origRef[1] + followerBlock.top),
      ]
    : null;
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

  return pool.find((i) => !items[i].drifted) ?? pool[0] ?? cluster.indices[0];
};

const boundMarginDx = (
  mark: InkMark,
  indivDx: number,
  targetDx: number
): number => {
  const rawBox = sampleBounds(mark.samples, 0, 0, mark.brush.size / 2);

  return rawBox && rawBox.minX + indivDx >= LAYER_CLAMP_INSET
    ? Math.max(targetDx, LAYER_CLAMP_INSET - rawBox.minX)
    : targetDx;
};

const applyAligned = <T extends InkClusterPlacedItem>(
  items: T[],
  idx: number,
  nextDx: number,
  nextDy: number,
  leaderDrifted: true | undefined
): void => {
  const item = items[idx];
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

  for (const cluster of clusterInkMarks(members, 'placement', blockId)) {
    if (cluster.indices.length < 2) continue;

    const leaderIdx = pickClusterLeaderIndex(items, cluster);
    const leader = items[leaderIdx];
    const leaderMember = members[leaderIdx];
    const isMarginCluster = cluster.kind === 'margin';

    if (isMarginCluster && leader.strokes !== undefined) continue;

    const originsFor = (idx: number) => {
      const origins = sharedBlockOrigins(leaderMember, members[idx], blockId);

      return origins &&
        (leader.strokes !== undefined ||
          leader.mark.blocks.length <= 1 ||
          origins[0] === leader.mark.blocks[0])
        ? origins
        : null;
    };

    const marginDxForSide = new Map<'left' | 'right', number>();

    if (cluster.kind !== 'inline') {
      const sides = isMarginCluster
        ? leader.mark.margin
          ? ([leader.mark.margin.side] as const)
          : ([] as const)
        : (['left', 'right'] as const);

      for (const side of sides) {
        const dxs: number[] = [];

        for (const idx of cluster.indices) {
          const item = items[idx];

          if (
            (!isMarginCluster && idx === leaderIdx) ||
            item.strokes !== undefined ||
            item.mark.margin?.side !== side ||
            (!isMarginCluster &&
              leader.drifted === true &&
              item.drifted === undefined)
          ) {
            continue;
          }
          const origins = originsFor(idx);

          if (origins) dxs.push(item.dx - (origins[0].left - origins[2].left));
        }
        if (dxs.length >= 2) {
          marginDxForSide.set(
            side,
            side === 'right' ? Math.min(...dxs) : Math.max(...dxs)
          );
        }
      }
      if (isMarginCluster && marginDxForSide.size === 0) continue;
    }

    for (const idx of cluster.indices) {
      if (!isMarginCluster && idx === leaderIdx) continue;
      const item = items[idx];

      if (
        item.strokes !== undefined ||
        (!isMarginCluster &&
          item.mark.margin &&
          item.drifted === undefined &&
          leader.drifted === true)
      ) {
        continue;
      }
      const origins = originsFor(idx);

      if (!origins) continue;

      const [leaderBlock, leaderCopy, itemBlock] = origins;

      if (
        !item.mark.margin &&
        leaderBlock.runs.length > 0 &&
        itemBlock.runs.length > 0 &&
        !runsOverlap(leaderBlock.runs, itemBlock.runs)
      ) {
        continue;
      }

      const delta =
        leader.strokes !== undefined
          ? resynthesizedLeaderDelta(
              leader,
              leaderBlock,
              leaderCopy,
              item.mark,
              itemBlock
            )
          : ([
              leader.dx + (leaderBlock.left - itemBlock.left),
              leader.dy + (leaderBlock.top - itemBlock.top),
            ] as const);

      if (!delta) continue;

      const side = item.mark.margin?.side;
      const sharedMarginDx = side ? marginDxForSide.get(side) : undefined;
      const nextDx = side
        ? sharedMarginDx !== undefined
          ? boundMarginDx(
              item.mark,
              item.dx,
              sharedMarginDx + (leaderBlock.left - itemBlock.left)
            )
          : item.dx
        : delta[0];

      applyAligned(items, idx, nextDx, delta[1], leader.drifted);
    }
  }
};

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
    const copies = mark?.blocks.map((b) => copyOf(b.copy));

    if (!mark || !copies?.some((c) => c?.block === blockId)) continue;
    members.push({ copies, mark });
    validIndices.push(i);
  }

  return Object.freeze(
    clusterInkMarks(members, 'passage', blockId).map(
      (cluster, idx): InkPassageCluster => {
        const words = new Set<number>();
        const markIds = cluster.indices.map((memberIdx) => {
          const pm = passageMarks[validIndices[memberIdx]];

          for (const w of pm.words) words.add(w);

          return pm.id;
        });

        return Object.freeze({
          id: `c${idx + 1}`,
          markIds: Object.freeze(markIds),
          position: cluster.kind === 'margin' ? 'margin' : 'text',
          words: Object.freeze([...words].sort((a, b) => a - b)),
        });
      }
    )
  );
};
