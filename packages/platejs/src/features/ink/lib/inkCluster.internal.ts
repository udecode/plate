import type {
  InkCopy,
  InkMark,
  InkMarkBlock,
  InkPassageCluster,
  InkPassageMark,
  InkRun,
  InkSample,
} from './BaseInkPlugin';
import { placedPolylinesOf } from './inkMatch.internal';
import { byMark } from './inkPlaces.internal';
import { classifyInkMark } from './inkReflow.internal';

/** Max gap (px) between two touching/overlapping same-author strokes on a block. */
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
  copies: readonly InkCopy[];
  mark: InkMark;
}>;

type InkStrokeCluster = Readonly<{
  indices: readonly number[];
  kind: 'inline' | 'margin' | 'mixed';
}>;

export type InkClusterPlacedItem = Readonly<{
  drifted?: true;
  dx: number;
  dy: number;
  mark: InkMark;
  strokes?: ReadonlyArray<readonly InkSample[]>;
}>;

const sampleBounds = (
  samples: readonly InkSample[],
  offsetX: number,
  offsetY: number,
  radius: number
): Box | null => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [rawX, rawY] of samples) {
    const x = rawX - offsetX;
    const y = rawY - offsetY;

    if (x - radius < minX) minX = x - radius;
    if (y - radius < minY) minY = y - radius;
    if (x + radius > maxX) maxX = x + radius;
    if (y + radius > maxY) maxY = y + radius;
  }

  return Number.isFinite(minX) ? { maxX, maxY, minX, minY } : null;
};

const avgLineHeightOf = (copy: InkCopy): number =>
  copy.lines.length > 0
    ? copy.lines.reduce((sum, line) => sum + line.height, 0) / copy.lines.length
    : 24;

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

const projectOnBlock = (
  member: InkClusterMember,
  targetBlockId?: string
): ReadonlyArray<readonly [blockId: string, proj: BlockProjection]> => {
  const out: Array<readonly [string, BlockProjection]> = [];
  const { copies, mark } = member;
  const radius = mark.brush.size / 2;

  for (let i = 0; i < mark.blocks.length; i += 1) {
    const copy = copies[i];
    const block = mark.blocks[i];

    if (!copy || !block) continue;
    if (targetBlockId !== undefined && copy.block !== targetBlockId) continue;

    const box = sampleBounds(mark.samples, block.left, block.top, radius);

    if (!box) continue;

    const is1DFlow =
      !mark.margin &&
      copy.lines.length > 0 &&
      block.runs.length > 0 &&
      classifyInkMark(mark, copy, block) === 'flow';

    out.push([
      copy.block,
      {
        avgLh: avgLineHeightOf(copy),
        block,
        box,
        is1DFlow,
        runs: block.runs,
      },
    ]);
  }

  return out;
};

const shouldClusterPair = (
  markA: InkMark,
  a: BlockProjection,
  markB: InkMark,
  b: BlockProjection
): boolean => {
  const gapX = Math.max(0, a.box.minX - b.box.maxX, b.box.minX - a.box.maxX);
  const gapY = Math.max(0, a.box.minY - b.box.maxY, b.box.minY - a.box.maxY);
  const disjointFlows =
    a.is1DFlow && b.is1DFlow && !runsOverlap(a.runs, b.runs);

  if (!disjointFlows && gapX <= OVERLAP_GAP_PX && gapY <= OVERLAP_GAP_PX) {
    return true;
  }

  if (Math.abs(markA.at - markB.at) > CLUSTER_BURST_MS) return false;

  const avgLh = (a.avgLh + b.avgLh) / 2;
  const marginA = markA.margin;
  const marginB = markB.margin;

  if (marginA && marginB) {
    return (
      marginA.side === marginB.side &&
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
    !disjointFlows &&
    gapX <= INLINE_BURST_X_GAP * avgLh &&
    gapY <= INLINE_BURST_Y_GAP * avgLh
  );
};

/**
 * Partition ink marks into unified temporal+spatial stroke clusters across
 * inline and margin marks while preserving strict per-author isolation.
 */
const clusterInkMarks = (
  members: readonly InkClusterMember[],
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
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);

    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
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

  for (const entries of buckets.values()) {
    if (entries.length < 2) continue;

    for (let i = 0; i < entries.length; i += 1) {
      const ei = entries[i];
      const mi = members[ei.index].mark;

      for (let j = i + 1; j < entries.length; j += 1) {
        const ej = entries[j];

        if (find(ei.index) === find(ej.index)) continue;
        if (shouldClusterPair(mi, ei.proj, members[ej.index].mark, ej.proj)) {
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
  b: InkClusterMember
): readonly [InkMarkBlock, InkMarkBlock] | null => {
  for (let i = 0; i < a.copies.length; i += 1) {
    const ca = a.copies[i];
    const ba = a.mark.blocks[i];

    if (!ca || !ba) continue;
    for (let j = 0; j < b.copies.length; j += 1) {
      const cb = b.copies[j];
      const bb = b.mark.blocks[j];

      if (cb && bb && cb.block === ca.block) return [ba, bb];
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
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    return [(minX + maxX) / 2, (minY + maxY) / 2];
  }

  let best = points[0];

  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];

    if (mode === 'right' ? pt[0] > best[0] : pt[0] < best[0]) {
      best = pt;
    }
  }

  return best;
};

const resynthesizedLeaderDelta = (
  leader: InkClusterPlacedItem,
  leaderBlock: InkMarkBlock,
  followerMark: InkMark,
  followerBlock: InkMarkBlock
): readonly [dx: number, dy: number] | null => {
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
    cluster.kind === 'mixed'
      ? cluster.indices.filter((i) => !items[i].mark.margin)
      : cluster.indices;
  const nonDrifted = pool.filter((i) => !items[i].drifted);
  const candidates = nonDrifted.length > 0 ? nonDrifted : pool;

  if (cluster.kind !== 'margin') {
    const withRuns = candidates.filter((i) =>
      items[i].mark.blocks.some((b) => b.runs.length > 0)
    );

    if (withRuns.length > 0) return withRuns[0];
  }

  return candidates[0] ?? cluster.indices[0];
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
  const clusters = clusterInkMarks(members, blockId);

  for (const cluster of clusters) {
    if (cluster.indices.length < 2) continue;

    const leaderIdx = pickClusterLeaderIndex(items, cluster);
    const leader = items[leaderIdx];
    const leaderMember = members[leaderIdx];

    if (cluster.kind === 'margin') {
      const side = leader.mark.margin?.side;
      const rigidIndices = cluster.indices.filter(
        (i) => items[i].strokes === undefined
      );

      if (rigidIndices.length < 2) continue;

      const dxInLeaderFrame = (i: number) => {
        const origins = sharedBlockOrigins(leaderMember, members[i]);

        return origins
          ? items[i].dx - (origins[0].left - origins[1].left)
          : items[i].dx;
      };
      const clusterDx =
        side === 'right'
          ? Math.min(...rigidIndices.map(dxInLeaderFrame))
          : Math.max(...rigidIndices.map(dxInLeaderFrame));

      for (const idx of rigidIndices) {
        const item = items[idx];
        const origins = sharedBlockOrigins(leaderMember, members[idx]);
        const targetDy = origins
          ? leader.dy + (origins[0].top - origins[1].top)
          : leader.dy;
        const targetDx = origins
          ? clusterDx + (origins[0].left - origins[1].left)
          : clusterDx;
        const clearDrifted =
          item.drifted === true && leader.drifted === undefined;

        if (item.dx !== targetDx || item.dy !== targetDy || clearDrifted) {
          const next: T = { ...item, dx: targetDx, dy: targetDy };

          if (clearDrifted) delete (next as { drifted?: true }).drifted;
          items[idx] = next;
        }
      }
      continue;
    }

    const marginDxForSide = new Map<'left' | 'right', number>();

    if (cluster.kind === 'mixed') {
      for (const side of ['left', 'right'] as const) {
        const sideIndices = cluster.indices.filter(
          (i) =>
            i !== leaderIdx &&
            items[i].strokes === undefined &&
            items[i].mark.margin?.side === side
        );

        if (sideIndices.length < 2) continue;

        const dxs = sideIndices.map((i) => {
          const origins = sharedBlockOrigins(leaderMember, members[i]);

          return origins
            ? items[i].dx - (origins[0].left - origins[1].left)
            : items[i].dx;
        });

        marginDxForSide.set(
          side,
          side === 'right' ? Math.min(...dxs) : Math.max(...dxs)
        );
      }
    }

    for (const idx of cluster.indices) {
      if (idx === leaderIdx) continue;

      const follower = items[idx];

      // Never clobber resynthesized Bubble Sets contours or 1D split strokes.
      if (follower.strokes !== undefined) continue;

      const origins = sharedBlockOrigins(leaderMember, members[idx]);

      if (!origins) continue;

      const [leaderBlock, followerBlock] = origins;
      let targetDx: number;
      let targetDy: number;

      if (leader.strokes !== undefined) {
        const delta = resynthesizedLeaderDelta(
          leader,
          leaderBlock,
          follower.mark,
          followerBlock
        );

        if (!delta) continue;
        [targetDx, targetDy] = delta;
      } else {
        targetDx = leader.dx + (leaderBlock.left - followerBlock.left);
        targetDy = leader.dy + (leaderBlock.top - followerBlock.top);
      }

      // Margin followers in a mixed cluster keep their clamped margin-column X
      // (sharing the tightest same-side clamp so multi-stroke margin notes stay
      // rigid) while locking Y to the inline leader.
      const side = follower.mark.margin?.side;
      const sharedMarginDx = side ? marginDxForSide.get(side) : undefined;
      const nextDx = side
        ? sharedMarginDx !== undefined
          ? sharedMarginDx + (leaderBlock.left - followerBlock.left)
          : follower.dx
        : targetDx;
      const nextDy = targetDy;
      const clearDrifted =
        follower.drifted === true && leader.drifted === undefined;

      if (follower.dx !== nextDx || follower.dy !== nextDy || clearDrifted) {
        const next: T = { ...follower, dx: nextDx, dy: nextDy };

        if (clearDrifted) delete (next as { drifted?: true }).drifted;
        items[idx] = next;
      }
    }
  }
};

/**
 * Group passage marks into `InkPassageCluster`s using the exact same unified
 * temporal+spatial cluster engine as live DOM, SVG, and VLM PNG placement.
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

    if (copies.some((c) => c === undefined)) continue;
    members.push({ copies: copies as InkCopy[], mark });
    validIndices.push(i);
  }

  const clusters = clusterInkMarks(members, blockId);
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
