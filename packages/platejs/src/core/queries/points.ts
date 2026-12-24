import { comparePoints, pathCompare } from '../clone';
import { enclosingBlockPath, stepTextPoint } from '../node-query';
import { isString } from '../plugin-utils';
import { type Reader, readStateOf } from '../reader';
import { graphemeStep } from '../render-values';
import { trySelectionRoot } from '../selection-root';
import {
  findAdjacentNode,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import { optRoot } from '../tx-utils';
import { type Descendant, isTextNode, type Path, type Point } from '../types';
import { nodeGet, nodesChildren, nodesPath, resolveEdgePoint } from './nodes';
import { type QueryLocation, rangesGet } from './ranges';

/** Options for stepping text points in `pointsBefore` and `pointsAfter`. */
export interface QueryPointStepOptions {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
  readonly voids?: boolean;
}

const cjk = String.raw`[\u2E80-\u2FFF\u3007\u3040-\u312F\u31A0-\u31BF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2EE5F}\u{2F800}-\u{2FA1F}\u{30000}-\u{3347F}]`;
const combining = String.raw`[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\u302A-\u302F\u3099-\u309A\uFE00-\uFE0F\uFE20-\uFE2F\u{16FE4}\u{16FF0}-\u{16FF1}\u{E0100}-\u{E01EF}]`;
const emojiBase = String.raw`[\u00A9\u00AE\u203C\u2049\u2122\u2139\u2194-\u21FF\u2300-\u23FF\u2500-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]`;
const emojiMark = String.raw`[\u20E3\uFE00-\uFE0F\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]`;
const separator = String.raw`[\u0000-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u00BF\u00D7\u00F7\u2000-\u20CF\u2100-\u23FF\u2500-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\uFFF0-\uFFFF]`;
const core = `(?!${cjk}|${emojiBase}|${separator}).`;
const wordUnits =
  /*#__PURE__*/
  (() =>
    new RegExp(
      `(?:[#*0-9]\\uFE0F?\\u20E3|${emojiBase}(?:${emojiMark}|\\u200d${emojiBase})*)+|${cjk}${combining}*|${core}(?:${combining}|['\u2019]?${core})*`,
      'gu'
    ))();

function wordPositions(text: string, reverse: boolean): number[] {
  const pos: number[] = reverse ? [] : [0];
  for (const m of text.matchAll(wordUnits)) {
    pos.push(reverse ? m.index : m.index + m[0].length);
  }
  if (reverse) {
    pos.push(text.length);
    pos.reverse();
  }
  const end = reverse ? 0 : text.length;
  if (pos.at(-1) !== end) pos.push(end);
  return pos;
}

const stepCharOffset = (text: string, offset: number, reverse: boolean) => {
  const delta = graphemeStep(text, offset, !reverse);
  return reverse
    ? Math.max(0, offset - delta)
    : Math.min(text.length, offset + delta);
};

const locationRoot = (t: unknown) =>
  isPointLike(t)
    ? t.root
    : isRangeLike(t)
      ? (t.root ?? trySelectionRoot(t))
      : undefined;

const resolveEdgeLocation = (
  reader: Reader,
  end: boolean,
  target?: QueryLocation | null,
  root?: string | null
): Point | null =>
  isPointLike(target)
    ? resolveEdgePoint(reader, end, target.path, root ?? target.root)
    : isRangeLike(target)
      ? resolveEdgePoint(
          reader,
          end,
          target.anchor.path,
          root ?? locationRoot(target)
        )
      : resolveEdgePoint(
          reader,
          end,
          (target ?? undefined) as Path | Descendant | undefined,
          root ?? undefined
        );

/** Returns the first text point inside `target` (or the root when omitted). */
export const pointsStart = (
  reader: Reader,
  target?: QueryLocation | null,
  root?: string | null
): Point | null => resolveEdgeLocation(reader, false, target, root);

/** Returns the last text point inside `target` (or the root when omitted). */
export const pointsEnd = (
  reader: Reader,
  target?: QueryLocation | null,
  root?: string | null
): Point | null => resolveEdgeLocation(reader, true, target, root);

function stepPoint(
  reader: Reader,
  reverse: boolean,
  target: QueryLocation,
  optsOrRoot?: string | QueryPointStepOptions
): Point | null {
  const state = readStateOf(reader);
  if (state.destroyed) return null;
  const opts = isString(optsOrRoot) ? { root: optsOrRoot } : (optsOrRoot ?? {});
  const targetRoot = opts.root ?? locationRoot(target);
  const unit = opts.unit ?? 'offset';
  const distance = Math.max(1, opts.distance ?? 1);
  const voids = Boolean(opts.voids);
  const withRoot = (pt: Point): Point => ({ ...pt, ...optRoot(targetRoot) });
  const { schema } = state;

  const findAdjacentLeaf = (fromPath: Path) => {
    let crossedVoid = false;
    return findAdjacentNode(
      fromPath,
      reverse,
      (p) => nodesChildren(reader, p, targetRoot),
      (leaf, path) => [leaf, path, crossedVoid] as const,
      (el) =>
        !voids && schema.isVoid(el.type)
          ? ((crossedVoid = true), null)
          : undefined
    );
  };

  const resolvedRange = rangesGet(reader, target, undefined, targetRoot);
  const origin: Point | null = resolvedRange
    ? orderRangePoints(resolvedRange.anchor, resolvedRange.focus)[
        reverse ? 0 : 1
      ]
    : null;
  if (!origin) {
    if (isPointLike(target) || isRangeLike(target)) return null;
    const p = Array.isArray(target)
      ? target
      : nodesPath(reader, target as any, targetRoot);
    const adj = p?.length ? findAdjacentLeaf(p) : null;
    return adj
      ? withRoot({ offset: reverse ? adj[0].text.length : 0, path: adj[1] })
      : null;
  }
  const originPt: Point = { offset: origin.offset, path: origin.path };

  if (unit === 'offset' || unit === 'character') {
    const isChar = unit === 'character';
    const next = stepTextPoint(originPt, distance, reverse, {
      advanceAcrossLeaves: isChar,
      enclosingBlock: (p) =>
        enclosingBlockPath(
          (x, r) => nodeGet(reader, x, r),
          schema,
          p,
          targetRoot
        ),
      findNextLeaf: findAdjacentLeaf,
      getNode: (p) => nodeGet(reader, p, targetRoot),
      stepOffset: (text, off) =>
        isChar ? stepCharOffset(text, off, reverse) : off + (reverse ? -1 : 1),
    });
    return next ? withRoot(next) : null;
  }

  const isSpan = unit === 'line' || unit === 'block';
  let d = 0;
  let best: Point | null = null;
  let curLeafPath: Path | null = originPt.path;
  for (let first = true; curLeafPath && d <= distance; first = false) {
    const blockPath = enclosingBlockPath(
      (x, r) => nodeGet(reader, x, r),
      schema,
      curLeafPath,
      targetRoot
    );
    const block = nodeGet(reader, blockPath, targetRoot);
    let edgePath: Path = curLeafPath;
    const runs: Array<Array<readonly [Path, number, number, string]>> = [];
    let segs: Array<readonly [Path, number, number, string]> = [];
    const flush = () => {
      if (segs.length) {
        runs.push(segs);
        segs = [];
      }
    };
    const visit = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        const cmp = first ? pathCompare(path, originPt.path) : undefined;
        if (cmp !== undefined && (reverse ? cmp > 0 : cmp < 0)) return;
        const s = cmp === 0 && !reverse ? originPt.offset : 0;
        const e = cmp === 0 && reverse ? originPt.offset : node.text.length;
        segs.push([
          path,
          s,
          e,
          isSpan ? '' : cmp === 0 ? node.text.slice(s, e) : node.text,
        ]);
      } else if (
        (!voids && schema.isVoid(node.type)) ||
        (path.length > blockPath.length && !schema.isInline(node.type))
      ) {
        flush();
      } else {
        node.children.forEach((child, i) => visit(child, [...path, i]));
      }
    };
    if (block) visit(block, blockPath);
    flush();

    for (const rSegs of reverse ? runs.reverse() : runs) {
      const firstSeg = rSegs[0];
      const lastSeg = rSegs.at(-1) ?? firstSeg;
      edgePath = (reverse ? firstSeg : lastSeg)[0];
      const pts: Point[] = isSpan
        ? (() => {
            const s: Point = { offset: firstSeg[1], path: firstSeg[0] };
            const e: Point = { offset: lastSeg[2], path: lastSeg[0] };
            return comparePoints(s, e) === 0 ? [s] : reverse ? [e, s] : [s, e];
          })()
        : wordPositions(rSegs.map((s) => s[3]).join(''), reverse).map(
            (logical): Point => {
              let consumed = 0;
              for (let i = 0; i < rSegs.length; i += 1) {
                const [path, start, endOff, text] = rSegs[i];
                const end = consumed + text.length;
                if (logical < end) {
                  return { offset: start + logical - consumed, path };
                }
                if (logical === end) {
                  return i === rSegs.length - 1 || !reverse
                    ? { offset: endOff, path }
                    : { offset: rSegs[i + 1][1], path: rSegs[i + 1][0] };
                }
                consumed = end;
              }
              return { offset: lastSeg[2], path: lastSeg[0] };
            }
          );
      for (const pt of pts) {
        if (!d) {
          d = 1;
          if (!comparePoints(pt, originPt)) continue;
        }
        if (d > distance) break;
        best = pt;
        d += 1;
      }
      if (d > distance) break;
    }
    if (d > distance) break;
    curLeafPath = findAdjacentLeaf(edgePath)?.[1] ?? null;
  }
  return best ? withRoot(best) : null;
}

/** Returns the text point immediately before `target` (respecting unit, distance, and voids). */
export function pointsBefore(
  reader: Reader,
  target: QueryLocation,
  opts?: string | QueryPointStepOptions
): Point | null {
  return stepPoint(reader, true, target, opts);
}

/** Returns the text point immediately after `target` (respecting unit, distance, and voids). */
export function pointsAfter(
  reader: Reader,
  target: QueryLocation,
  opts?: string | QueryPointStepOptions
): Point | null {
  return stepPoint(reader, false, target, opts);
}
