import {
  type Editor,
  HistoryPlugin,
  type Path,
  type Point,
  type Transaction,
  isElementNode,
  isTextNode,
  pathEquals,
  historySnapshot,
  nodesById,
  nodesSet,
  nodesSplit,
  textDelete,
  textInsert,
  undo,
} from 'platejs';
import { pointAtOffset } from 'platejs/ai/artifacts';
import { authoredPropose } from 'platejs/authored';
import { History } from 'platejs/history';
import {
  type InkBox,
  type InkCopy,
  type InkLine,
  type InkMark,
  type InkSample,
  inkRemove,
  inkMark,
} from 'platejs/ink';

export type InkGestureKind = 'circle' | 'scratch-out' | 'split';
export type InkGestureBox = InkBox;
export type InkGestureWord = InkBox &
  Readonly<{ end: number; lineIndex: number; start: number; text: string }>;
export type InkGestureMatch =
  | Readonly<{
      blockId: string;
      end: number;
      kind: 'scratch-out';
      markId: string;
      start: number;
      text: string;
    }>
  | Readonly<{
      blockId: string;
      kind: 'split';
      markId: string;
      offset: number;
      trimEnd: number;
      trimStart: number;
    }>
  | Readonly<{
      blockId: string;
      end: number;
      kind: 'circle';
      markId: string;
      rect: InkBox;
      start: number;
      text: string;
    }>;
export type ClassifyInkGestureInput = Readonly<{
  blockId: string;
  blockLeft: number;
  blockTop: number;
  copy: InkCopy;
  mark: InkMark;
  words: readonly InkGestureWord[];
}>;
export type InkInlineSuggestion = Readonly<{
  description: string;
  label: string;
  replacement: string;
}>;

type Vec2 = readonly [number, number];
type SpanTarget = Readonly<{ blockId: string; end: number; start: number }>;

const FILLER_RE =
  /\b(?:actually|basically|completely|extremely|just|literally|really|simply|totally|very)\s+/giu;

const trimPunct = (text: string, s: number, e: number) => {
  const slice = text.slice(s, e);
  const start = s + (slice.match(/^["'([{“‘]+/)?.[0].length ?? 0);
  const end = e - (slice.match(/[.,!?;:)\]}”’]+$/)?.[0].length ?? 0);

  return start < end ? ([start, end] as const) : ([s, e] as const);
};

const unionBoxes = (boxes: readonly InkBox[]): InkBox => {
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));

  return {
    height: Math.max(...boxes.map((b) => b.top + b.height)) - top,
    left,
    top,
    width: Math.max(...boxes.map((b) => b.left + b.width)) - left,
  };
};

const ccw = (a: Vec2, b: Vec2, c: Vec2) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

const hasSelfIntersection = (points: readonly Vec2[]) => {
  const stride = Math.max(1, Math.floor(points.length / 48));
  const pts = points.filter((_, i) => i % stride === 0);

  const lastPt = points.at(-1);

  if (lastPt && pts.at(-1) !== lastPt) pts.push(lastPt);
  for (let i = 0; i < pts.length - 3; i += 1) {
    for (let j = i + 2; j < pts.length - 1; j += 1) {
      if (
        ccw(pts[i], pts[i + 1], pts[j]) * ccw(pts[i], pts[i + 1], pts[j + 1]) <
          0 &&
        ccw(pts[j], pts[j + 1], pts[i]) * ccw(pts[j], pts[j + 1], pts[i + 1]) <
          0
      ) {
        return true;
      }
    }
  }

  return false;
};

const inPoly = ([px, py]: Vec2, poly: readonly Vec2[]) => {
  let inside = false;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [[xi, yi], [xj, yj]] = [poly[i], poly[j]];

    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

const crossesBox = (points: readonly Vec2[], box: InkBox, pad: number) =>
  points.some(([ax, ay], i) => {
    const [bx, by] = points[i + 1] ?? points[i];
    let [lo, hi] = [0, 1];

    for (const [p, q] of [
      [ax - bx, ax - (box.left - pad)],
      [bx - ax, box.left + box.width + pad - ax],
      [ay - by, ay - (box.top - pad)],
      [by - ay, box.top + box.height + pad - ay],
    ]) {
      if (p === 0) {
        if (q < 0) return false;
      } else {
        const k = q / p;

        if (p < 0) lo = Math.max(lo, k);
        else hi = Math.min(hi, k);
        if (lo > hi) return false;
      }
    }

    return true;
  });

const analyzeStroke = (
  samples: readonly InkSample[],
  ox: number,
  oy: number,
  avgLh: number
) => {
  const points: Vec2[] = [];

  for (const [x, y] of samples) {
    const pt: Vec2 = [x - ox, y - oy];
    const prev = points.at(-1);

    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 0.5) {
      points.push(pt);
    }
  }
  if (points.length < 3) return null;

  const minTurn = Math.max(6, 0.25 * avgLh);
  let [minX, minY, maxX, maxY, pathLen, dir, extX, xRev] = [
    points[0][0],
    points[0][1],
    points[0][0],
    points[0][1],
    0,
    0,
    points[0][0],
    0,
  ];

  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = points[i];

    pathLen += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    if (dir === 0) {
      if (Math.abs(x - extX) >= minTurn) [dir, extX] = [x > extX ? 1 : -1, x];
    } else if (dir > 0 ? x > extX : x < extX) {
      extX = x;
    } else if (Math.abs(x - extX) >= minTurn) {
      [xRev, dir, extX] = [xRev + 1, -dir, x];
    }
  }
  if (pathLen < 16) return null;

  const [w, h] = [maxX - minX, maxY - minY];
  const [cx, cy] = [minX + w / 2, minY + h / 2];
  let [winding, prev] = [0, null as number | null];

  for (const [x, y] of points) {
    if (Math.hypot(x - cx, y - cy) < 2) continue;
    const angle = Math.atan2(y - cy, x - cx);

    if (prev !== null) {
      const d = angle - prev;

      winding +=
        d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
    }
    prev = angle;
  }

  const last = points.at(-1);

  if (!last) return null;

  return {
    cx,
    diag: Math.hypot(w, h),
    endGap: Math.hypot(last[0] - points[0][0], last[1] - points[0][1]),
    first: points[0],
    h,
    last,
    maxX,
    maxY,
    minX,
    minY,
    pathLen,
    points,
    w,
    winding: Math.abs(winding),
    xRev,
  };
};

export const extractInkWords = (text: string, lines: readonly InkLine[]) =>
  [...text.matchAll(/\S+/gu)].flatMap((m) => {
    if (m.index === undefined) return [];
    const idx = lines.findIndex((line) => m.index < line.end);

    return [
      {
        end: m.index + m[0].length,
        lineIndex: idx === -1 ? Math.max(0, lines.length - 1) : idx,
        start: m.index,
        text: m[0],
      },
    ];
  });

export const pickDominantInkBlock = (
  mark: InkMark,
  readCopy: (copyId: string) => InkCopy | undefined
) => {
  if (mark.blocks.length === 0 || mark.blocks.length > 2) return null;
  if (mark.blocks.length === 1) {
    const copy = readCopy(mark.blocks[0].copy);

    return copy ? { block: mark.blocks[0], copy } : null;
  }
  const scored = mark.blocks
    .flatMap((block) => {
      const copy = readCopy(block.copy);

      return copy
        ? [
            {
              block,
              copy,
              hits: mark.samples.filter(
                ([x, y]) =>
                  x >= block.left - 4 &&
                  x <= block.left + copy.width + 4 &&
                  y >= block.top &&
                  y <= block.top + copy.height
              ).length,
            },
          ]
        : [];
    })
    .sort((a, b) => b.hits - a.hits);
  const total = scored.reduce((s, item) => s + item.hits, 0);

  return scored[0] && total > 0 && scored[0].hits / total >= 0.6
    ? { block: scored[0].block, copy: scored[0].copy }
    : null;
};

export const classifyInkGesture = ({
  blockId,
  blockLeft,
  blockTop,
  copy,
  mark,
  words,
}: ClassifyInkGestureInput): InkGestureMatch | null => {
  if (
    mark.brush.opacity < 1 ||
    mark.margin !== undefined ||
    mark.blocks.length === 0 ||
    mark.blocks.length > 2 ||
    words.length === 0 ||
    copy.lines.length === 0
  ) {
    return null;
  }

  const avgLh =
    copy.lines.reduce((sum, l) => sum + l.height, 0) / copy.lines.length || 24;
  const s = analyzeStroke(mark.samples, blockLeft, blockTop, avgLh);

  if (!s) return null;
  const { first, last } = s;

  if (
    s.h >= Math.max(18, 0.85 * avgLh) &&
    s.h <= 2.8 * avgLh &&
    s.w <= Math.max(22, 0.55 * s.h) &&
    Math.abs(last[1] - first[1]) >= 0.72 * s.pathLen &&
    s.endGap >= 0.65 * s.h &&
    s.xRev <= 1
  ) {
    const [hit] = copy.lines
      .map((line, i) => ({
        i,
        line,
        ov:
          Math.min(s.maxY, line.top + line.height) - Math.max(s.minY, line.top),
      }))
      .sort((a, b) => b.ov - a.ov);
    const lw = hit ? words.filter((w) => w.lineIndex === hit.i) : [];

    if (hit && hit.ov >= 0.45 * hit.line.height && lw.length > 0) {
      const band = s.points.filter(
        ([, y]) =>
          y >= hit.line.top - 4 && y <= hit.line.top + hit.line.height + 4
      );
      const sx = band.length
        ? band.reduce((sum, [x]) => sum + x, 0) / band.length
        : s.cx;

      if (
        sx >= hit.line.left - 16 &&
        sx <= hit.line.left + hit.line.width + 16
      ) {
        const cands = lw.slice(0, -1).map((w, i) => ({
          d: Math.abs(sx - (w.left + w.width + lw[i + 1].left) / 2),
          offset: lw[i + 1].start,
          trimStart: w.end,
        }));
        const firstIdx = words.indexOf(lw[0]);

        if (firstIdx > 0) {
          cands.push({
            d: Math.abs(sx - lw[0].left),
            offset: lw[0].start,
            trimStart: words[firstIdx - 1].end,
          });
        }
        const [best] = cands.sort((a, b) => a.d - b.d);

        if (best && best.offset > 0 && best.offset < copy.text.length) {
          return {
            blockId,
            kind: 'split',
            markId: mark.id,
            offset: best.offset,
            trimEnd: best.offset,
            trimStart: best.trimStart,
          };
        }
      }
    }
  }

  if (
    s.w >= Math.max(20, 0.75 * avgLh) &&
    s.h >= Math.max(15, 0.65 * avgLh) &&
    s.xRev <= 3 &&
    s.winding >= 3.5 &&
    ((s.diag > 0 && s.endGap <= 0.62 * s.diag) || hasSelfIntersection(s.points))
  ) {
    const enclosed = words
      .filter((w) => {
        const ox = Math.max(
          0,
          Math.min(w.left + w.width, s.maxX) - Math.max(w.left, s.minX)
        );
        const oy = Math.max(
          0,
          Math.min(w.top + w.height, s.maxY) - Math.max(w.top, s.minY)
        );

        return (
          inPoly([w.left + w.width / 2, w.top + w.height / 2], s.points) ||
          (ox * oy) / Math.max(1, w.width * w.height) >= 0.55
        );
      })
      .sort((a, b) => a.start - b.start);

    const lastWord = enclosed.at(-1);

    if (lastWord) {
      const [start, end] = trimPunct(
        copy.text,
        enclosed[0].start,
        lastWord.end
      );

      return {
        blockId,
        end,
        kind: 'circle',
        markId: mark.id,
        rect: unionBoxes(enclosed),
        start,
        text: copy.text.slice(start, end),
      };
    }
  }

  const direct = words.filter((w) =>
    crossesBox(s.points, w, Math.max(2, mark.brush.size / 2))
  );

  if (direct.length === 0) return null;

  const ranges = new Map<number, [number, number]>();

  for (const w of direct) {
    const p = ranges.get(w.lineIndex);

    ranges.set(
      w.lineIndex,
      p
        ? [Math.min(p[0], w.left), Math.max(p[1], w.left + w.width)]
        : [w.left, w.left + w.width]
    );
  }
  const covered = words
    .filter((w) => {
      if (direct.includes(w)) return true;
      const r = ranges.get(w.lineIndex);
      const mid = w.left + w.width / 2;

      return r !== undefined && mid >= r[0] && mid <= r[1];
    })
    .sort((a, b) => a.start - b.start);

  const box = unionBoxes(covered);
  const inBand = s.points.filter(
    ([, y]) =>
      y >= box.top - 0.25 * avgLh && y <= box.top + box.height + 0.15 * avgLh
  ).length;
  const isZigzag =
    (s.xRev >= 2 || s.pathLen / Math.max(1, s.w) >= 1.85) &&
    inBand / s.points.length >= 0.35;
  const lines = new Set(covered.map((w) => w.lineIndex));
  const strikeLine =
    !isZigzag && lines.size === 1 ? copy.lines[[...lines][0]] : undefined;
  const meanY = s.points.reduce((sum, [, y]) => sum + y, 0) / s.points.length;
  // Require meanY through the text body (<= 0.72 of line height) so an
  // underline drawn below the baseline stays normal ink.
  const isStrike =
    strikeLine !== undefined &&
    s.w >= Math.max(22, 1.8 * s.h) &&
    s.h <= 1.05 * strikeLine.height &&
    Math.abs(last[0] - first[0]) >= 0.72 * s.pathLen &&
    meanY >= strikeLine.top + 0.12 * strikeLine.height &&
    meanY <= strikeLine.top + 0.72 * strikeLine.height;

  const lastCovered = covered.at(-1);

  if (!lastCovered || (!isZigzag && !isStrike)) return null;

  let [start, end] = trimPunct(copy.text, covered[0].start, lastCovered.end);

  if (copy.text[end] === ' ' && (start === 0 || copy.text[start - 1] === ' ')) {
    end += 1;
  } else if (
    start > 0 &&
    copy.text[start - 1] === ' ' &&
    (end === copy.text.length || /^[.,!?;:)\]]/.test(copy.text[end] ?? ''))
  ) {
    start -= 1;
  }

  return {
    blockId,
    end,
    kind: 'scratch-out',
    markId: mark.id,
    start,
    text: copy.text.slice(start, end),
  };
};

const matchCase = (src: string, dst: string) => {
  const h = src.charAt(0);

  return h && dst && h === h.toUpperCase() && h !== h.toLowerCase()
    ? dst.charAt(0).toUpperCase() + dst.slice(1)
    : dst;
};

export const suggestInlineEdits = (
  selectedText: string
): readonly InkInlineSuggestion[] => {
  const t = selectedText.trim();

  if (!t) return [];
  if (/awkward lines/i.test(t)) {
    return [
      {
        description: 'Crisper editorial wording',
        label: 'Tighten',
        replacement: matchCase(t, 'rough spots'),
      },
      {
        description: 'Product-focused phrasing',
        label: 'Sharper',
        replacement: matchCase(t, 'clunky copy'),
      },
    ];
  }
  const tight = t
    .replace(FILLER_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return tight && tight.toLowerCase() !== t.toLowerCase()
    ? [
        {
          description: 'Drop filler modifiers',
          label: 'Tighten',
          replacement: matchCase(t, tight),
        },
      ]
    : [
        {
          description: 'Uppercase emphasis',
          label: 'UPPERCASE',
          replacement: t.toUpperCase(),
        },
      ];
};

export const offsetPoint = (
  node: unknown,
  blockPath: Path,
  offset: number
): Point | null => {
  const pt = pointAtOffset(node, blockPath, offset);

  return pt ? { offset: pt.offset, path: [...pt.path] } : null;
};

// Pop the transient ink stroke from undo history without leaving a redo entry
// so one Cmd+Z undoes the resulting suggestion without reviving the stroke.
export const consumeGestureMark = (editor: Editor, markId: string): void => {
  if (!inkMark(editor, markId)) return;
  const history = editor.plugin(HistoryPlugin);

  if (history.installed && historySnapshot(editor).undos.length > 0) {
    const prevRedos = historySnapshot(editor).redos.length;

    undo(editor);
    if (historySnapshot(editor).redos.length > prevRedos) {
      const snap = History.toJSON(editor);

      History.restore(
        editor,
        History.fromJSON(editor, {
          ...snap,
          redos: snap.redos.slice(0, prevRedos),
        })
      );
    }
  }
  if (inkMark(editor, markId)) {
    editor.update((tx) => {
      tx.history.skip();
      inkRemove(tx, [markId]);
    });
  }
};

const proposeSpan = (
  editor: Editor,
  target: SpanTarget,
  reason: string,
  apply: (tx: Transaction, anchor: Point, focus: Point) => boolean | void,
  markId?: string
): boolean => {
  if (markId) consumeGestureMark(editor, markId);
  let applied = false;

  editor.update((tx) => {
    const entry = nodesById(tx, target.blockId);

    if (!entry || !isElementNode(entry.node)) return;
    const anchor = offsetPoint(entry.node, entry.path, target.start);
    const focus = offsetPoint(entry.node, entry.path, target.end);

    if (!anchor || !focus) return;
    authoredPropose(tx, { data: { reason } });
    applied = apply(tx, anchor, focus) !== false;
  });

  return applied;
};

export const applyScratchOutGesture = (
  editor: Editor,
  match: Extract<InkGestureMatch, { kind: 'scratch-out' }>
) =>
  proposeSpan(
    editor,
    match,
    'Scratched out with ink gesture',
    (tx, anchor, focus) => textDelete(tx, { at: { anchor, focus } }),
    match.markId
  );

export const applySplitGesture = (
  editor: Editor,
  match: Extract<InkGestureMatch, { kind: 'split' }>
) => {
  consumeGestureMark(editor, match.markId);
  let applied = false;

  editor.update((tx) => {
    const entry = nodesById(tx, match.blockId);
    const at =
      entry && isElementNode(entry.node)
        ? offsetPoint(entry.node, entry.path, match.offset)
        : null;

    if (!entry || !at) return;
    authoredPropose(tx, {
      data: { reason: 'Sliced with ink gesture' },
    });
    nodesSplit(tx, {
      always: true,
      at,
      match: (_n: unknown, path: Path) => pathEquals(path, entry.path),
    });
    applied = true;
  });

  return applied;
};

export const applyCircleReplace = (
  editor: Editor,
  target: SpanTarget,
  replacement: string,
  reason: string
) =>
  proposeSpan(editor, target, reason, (tx, anchor, focus) => {
    textDelete(tx, { at: { anchor, focus } });
    const after = nodesById(tx, target.blockId);
    const at =
      after && isElementNode(after.node)
        ? offsetPoint(after.node, after.path, target.start)
        : null;

    if (!at) return false;
    textInsert(tx, replacement, { at });

    return true;
  });

export const applyCircleBold = (editor: Editor, target: SpanTarget) =>
  proposeSpan(
    editor,
    target,
    'Bolded circled span with ink gesture',
    (tx, anchor, focus) =>
      nodesSet(
        tx,
        { bold: true },
        { at: { anchor, focus }, match: isTextNode, split: true }
      )
  );

export const applyCircleDelete = (editor: Editor, target: SpanTarget) =>
  proposeSpan(
    editor,
    target,
    'Deleted circled span with ink gesture',
    (tx, anchor, focus) => textDelete(tx, { at: { anchor, focus } })
  );
