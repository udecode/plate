import { type EditorState, isTextNode, type NodeJSON } from '../../core';
import { escapeHtmlAttr } from '../../core/render-values';
import {
  averageHeight,
  boundsOf,
  clamp,
  edges,
  type InkRect,
  shifted,
  unionOf,
} from '../lib/inkGeometry.internal';
import {
  inkBrushOpacity,
  inkPath,
  isInkHighlighter,
} from '../lib/inkPen.internal';
import {
  type InkLiveBlock,
  type InkPlacement,
  marginLinesOf,
  matchMargin,
  matchRuns,
  placeMark,
} from '../lib/inkReflow.internal';
import {
  byTime,
  copiesOf,
  findBlock,
  type InkBlock,
  inkMark,
} from '../lib/inkStore.internal';
import {
  holdsText,
  INK_VOID,
  inkText,
  isVoidBlock,
  lineOf,
  lineStart,
  readStretches,
} from '../lib/inkText.internal';
import type {
  InkBox,
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgBlockLayout,
  InkPassageSvgOptions,
  InkPassageSvgSuggestion,
} from '../types';
import { lettersOf, type Offsets, readRuns } from './inkBidi.internal';

/** The characters shown on both sides of marked words when the lines of their text are not known. */
const AROUND = 160;
const PADDING = 8;
const PILL = '#f3f4f6';
const PILL_TEXT = '#374151';
const SUGGESTED = {
  delete: { at: 0.54, back: '#fee2e2', text: '#b91c1c' },
  insert: { at: 0.9, back: '#dcfce7', text: '#15803d' },
} as const;
const ARABIC = /[\u0620-\u065F\u066E-\u06D3\u0750-\u077F\u08A0-\u08FF]/;
type Item = Readonly<{ block: InkMarkBlock; copy: InkCopy; mark: InkMark }>;

/** A stretch of one block's text with the marks on it, each with its words there. */
type InkPassageSpan = Offsets &
  Readonly<{
    at: InkBlock;
    copy: InkCopy;
    marks: ReadonlyArray<Item & Readonly<{ runs: readonly Offsets[] }>>;
    text: string;
  }>;
const wordsAround = (text: string, start: number, end: number): Offsets => {
  let from = Math.max(0, start - AROUND);
  let to = Math.min(text.length, end + AROUND);
  while (from > 0 && !/\s/u.test(text[from - 1])) from -= 1;
  while (to < text.length && !/\s/u.test(text[to])) to += 1;
  return { end: to, start: from };
};
const spansOf = (
  state: EditorState,
  items: readonly Item[]
): readonly InkPassageSpan[] => {
  const [{ copy }] = items;
  const at = findBlock(state, copy.block);
  if (!at) return [];
  const now = inkText(state.schema, at.node);
  const { text } = now;
  // The saved lines are only right while nothing changed.
  const isSaved =
    items.every((item) => item.copy.id === copy.id) && holdsText(copy, now);
  const lines = isSaved ? copy.lines : [];
  const linesAround = (from: number, to: number): Offsets => ({
    end: lines[Math.min(lines.length - 1, to + 1)].end,
    start: lineStart(lines, Math.max(0, from - 1)),
  });
  const parts = items.flatMap(
    (item): Array<Offsets & Readonly<{ item: Item; run?: Offsets }>> => {
      const { block, copy: own, mark } = item;
      if (mark.margin && lines.length > 0) {
        const { from, to } = marginLinesOf(lines, mark, block.top);
        return [{ item, ...linesAround(from, to) }];
      }
      if (mark.margin) {
        const { line, span } = matchMargin(own, block, mark, now);
        const [start, end] = span ?? line ?? [0, text.length];
        return [{ item, ...wordsAround(text, start, end) }];
      }
      if (block.runs.length === 0) return [{ end: 0, item, start: 0 }];
      return (matchRuns(own, block, now) ?? []).map((run) => {
        const { end, start } = run;
        const last = Math.max(start, end - 1);
        const around =
          lines.length > 0
            ? linesAround(lineOf(lines, start), lineOf(lines, last))
            : wordsAround(text, start, end);
        return { item, run, ...around };
      });
    }
  );
  parts.sort((a, b) => a.start - b.start || a.end - b.end);
  const spans: InkPassageSpan[] = [];
  for (let i = 0; i < parts.length;) {
    const { start } = parts[i];
    let { end } = parts[i];
    const found = new Map<string, InkPassageSpan['marks'][number]>();
    for (; i < parts.length && parts[i].start <= end; i += 1) {
      const { item, run } = parts[i];
      const runs = found.get(item.mark.id)?.runs ?? [];
      end = Math.max(end, parts[i].end);
      found.set(item.mark.id, { ...item, runs: run ? [...runs, run] : runs });
    }
    const marks = [...found.values()].sort((a, b) => byTime(a.mark, b.mark));
    const [{ copy: own }] = marks;
    spans.push({
      at,
      copy: own,
      end,
      marks,
      start,
      text: text.slice(start, end),
    });
  }
  return spans;
};

/** The stretches of text that some marks are on, in document order. Each has the lines beside its marks. */
export const readPassageSpans = (
  state: EditorState,
  ids: readonly string[]
): readonly InkPassageSpan[] => {
  const onBlock = new Map<string, Item[]>();
  for (const id of new Set(ids)) {
    const mark = inkMark(state, id);
    const copies = mark ? copiesOf(mark) : [];
    if (!mark || copies.length < mark.blocks.length) continue;
    for (const [i, copy] of copies.entries()) {
      const items = onBlock.get(copy.block) ?? [];
      items.push({ block: mark.blocks[i], copy, mark });
      onBlock.set(copy.block, items);
    }
  }
  const roots = state.doc.roots();
  const rootOf = ({ at: { root } }: InkPassageSpan) =>
    root === undefined ? -1 : roots.indexOf(root);
  return [...onBlock.values()]
    .flatMap((items) => spansOf(state, items))
    .sort(
      (a, b) => rootOf(a) - rootOf(b) || a.at.at - b.at.at || a.start - b.start
    );
};
/** What XML cannot hold, which is most control characters and half of a surrogate pair. */
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
export const escapeXml = (text: string): string =>
  escapeHtmlAttr(text.replaceAll(NOT_XML, '\uFFFD'));
const round = (value: number): number => Math.round(value * 100) / 100;

/** The colour of a mark on white paper. A pen that is too light to see there, or no plain colour, is drawn dark. */
export const paperRgb = ({
  brush: { color, opacity },
}: InkMark): readonly number[] => {
  const plain = color.trim();
  const [, hex] = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(plain) ?? [];
  const digits = hex?.match(hex.length < 6 ? /./g : /../g);
  const decimals =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\b[^)]*\)$/i.exec(
      plain
    );
  const [red, green, blue] =
    digits?.map((each) => Number.parseInt(each.padStart(2, each), 16)) ??
    decimals?.slice(1).map((each) => Math.min(255, Number(each))) ??
    [];
  const isTooLight =
    opacity === 1 && 0.2126 * red + 0.7152 * green + 0.0722 * blue > 237;
  return blue === undefined || isTooLight ? [26, 26, 26] : [red, green, blue];
};
const labelOf = (node: NodeJSON): string => {
  const props = node as Readonly<Record<string, unknown>>;
  for (const key of ['label', 'value', 'name', 'title', 'alt', 'type']) {
    const value = props[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return 'item';
};

/** The labels of a block's inline voids by their offsets in its text. */
const voidLabelsOf = (
  state: EditorState,
  { end, root, start }: InkBlock
): ReadonlyMap<number, string> =>
  new Map(
    readStretches(state, start, end, root).flatMap(({ node, start: at }) =>
      isTextNode(node) ? [] : [[at, labelOf(node)] as const]
    )
  );
type Laid = Readonly<{ lines: readonly InkLine[]; width: number }>;

/** Lines that a page measured, inside their block. */
const measuredLines = (
  { blockGeometry, lines, text }: InkPassageSvgBlockLayout,
  now: string
): Laid | null => {
  if (lines.length === 0 || (text !== undefined && text !== now)) return null;
  const all = blockGeometry ? [...lines, blockGeometry] : lines;
  const inside = all.flatMap(({ relativeRect }) => relativeRect ?? []);
  const onPage = all.flatMap(({ viewportRect }) => viewportRect ?? []);
  const boxes = inside.length === all.length ? inside : onPage;
  const block = blockGeometry ? boxes.at(-1) : unionOf(boxes);
  if (!block || boxes.length < all.length) return null;
  return {
    lines: lines.map(({ endOffset }, i) => {
      const { height, left, top, width } = boxes[i];
      const end = clamp(endOffset, 0, now.length);
      const [x, y] = [left - block.left, top - block.top];
      return { end, height, left: x, top: y, width };
    }),
    width: block.width,
  };
};

/** Lines for text that changed since it was measured, with characters as wide as they were. */
const estimatedLines = (
  text: string,
  { lines: saved, text: was, width }: InkCopy,
  isRtl: boolean
): readonly InkLine[] => {
  const total = saved.reduce((sum, line) => sum + line.width, 0);
  const height = averageHeight(saved) || 22;
  const character = clamp(total / (was.length || 1) || height / 2, 4, 28);
  const perLine = Math.max(8, Math.floor(width / character));
  const lines: InkLine[] = [];
  const all = lettersOf(text);
  for (let start = 0; start < text.length;) {
    const most = start + perLine;
    const space = most < text.length ? text.lastIndexOf(' ', most) : -1;
    const cut = all.containing(space > start ? space + 1 : most);
    const next =
      cut && cut.index + (cut.index > start ? 0 : cut.segment.length);
    const end = next ?? text.length;
    const wide = (end - start) * character;
    const left = isRtl ? width - wide : 0;
    lines.push({ end, height, left, top: lines.length * height, width: wide });
    start = end;
  }
  return lines;
};

/** Lays a block out without a page: as it was measured, else as it was saved, else by an estimate. */
const layOut = (
  { schema }: EditorState,
  node: NodeJSON,
  copy: InkCopy,
  { left, top }: Readonly<{ left: number; top: number }>,
  isRtl: boolean,
  layout?: InkPassageSvgBlockLayout
): InkLiveBlock & Laid => {
  const now = inkText(schema, node);
  const { text } = now;
  const isMedia = isVoidBlock(schema, node);
  const saved = holdsText(copy, now)
    ? copy.lines
    : estimatedLines(text, copy, isRtl);
  const { lines, width } = (!isMedia &&
    layout &&
    measuredLines(layout, text)) || {
    lines: isMedia ? [] : saved,
    width: copy.width,
  };
  const last = lines.at(-1);
  const bottom = last ? last.top + last.height : 0;
  const isAsSaved = isMedia || lines === copy.lines;
  return {
    ...now,
    box: { height: isAsSaved ? copy.height : bottom, left, top, width },
    line: (offset) => lines[lineOf(lines, offset)],
    lines,
    measure: (start, end) => {
      const index = lineOf(lines, start);
      const line = lines[index];
      if (!line) return undefined;
      const from = lineStart(lines, index);
      const at = start - from;
      const runsOf = readRuns(text.slice(from, line.end), isRtl, line.width);
      const runs = runsOf({ end: Math.min(end, line.end) - from, start: at });
      const [before] = runsOf({ end: at, start: at - 1 });
      const caret = before?.[before.isRtl ? 'left' : 'right'];
      const low = runs[0]?.left ?? caret ?? (isRtl ? line.width : 0);
      const high = runs.at(-1)?.right ?? low;
      return { ...line, left: line.left + low, width: high - low };
    },
    width,
  };
};

/**
 * One line of text, with suggested changes in colour and voids as pills. Each
 * stretch that reads one way is an element of its own on its measured place,
 * because browsers differ in how they fit and order SVG text of two directions.
 */
const textLine = (
  text: string,
  start: number,
  line: InkLine,
  labels: ReadonlyMap<number, string>,
  suggestions: readonly InkPassageSvgSuggestion[],
  isRtl: boolean
): string => {
  const size = Math.round(clamp(line.height * 0.72, 10, 20));
  const base = round(line.top + line.height * 0.78);
  type Part = Offsets &
    Readonly<{ isVoid: boolean; kind?: keyof typeof SUGGESTED }>;
  const parts: Part[] = [];
  for (const { index, segment } of lettersOf(text)) {
    const end = index + segment.length;
    const kinds = suggestions
      .filter((each) => start + end > each.start && start + index < each.end)
      .map(({ kind }) => kind);
    const kind = kinds.includes('delete') ? 'delete' : kinds[0];
    const isVoid = segment.startsWith(INK_VOID);
    const last = parts.at(-1);
    if (last && last.kind === kind && !last.isVoid && !isVoid) {
      parts[parts.length - 1] = { ...last, end };
    } else {
      parts.push({ end, isVoid, kind, start: index });
    }
  }
  const runsOf = readRuns(text, isRtl, line.width);
  // Arabic letters keep their joined shape where a change cuts a word.
  const joinAt = (at: number) =>
    ARABIC.test(text.charAt(at - 1)) && ARABIC.test(text.charAt(at))
      ? '\u200D'
      : '';
  let svg = '';
  for (const part of parts) {
    const { isVoid, kind } = part;
    const colors = kind && SUGGESTED[kind];
    const label = labels.get(start + part.start) ?? 'item';
    for (const { end, isRtl: isLeft, left, right, start: from } of runsOf(
      part
    )) {
      const own = right - left;
      const wide = isVoid
        ? Math.max(own, label.length * size * 0.58 + 10)
        : own;
      const width = round(wide);
      const x = round(line.left + left - (isRtl ? wide - own : 0));
      if (isVoid || colors) {
        svg += `<rect x="${x}" y="${round(line.top + 1)}" width="${width}" height="${round(line.height - 2)}" rx="3" fill="${colors?.back ?? PILL}"/>`;
      }
      const words = `${joinAt(from)}${text.slice(from, end)}${joinAt(end)}`;
      svg += isVoid
        ? `<text x="${round(x + 5)}" y="${base}" font-size="${round(size * 0.85)}" fill="${colors?.text ?? PILL_TEXT}">${escapeXml(label)}</text>`
        : `<text x="${isLeft ? round(x + wide) : x}" y="${base}" font-size="${size}" textLength="${width}" lengthAdjust="spacingAndGlyphs"${isLeft ? ' direction="rtl"' : ''}${colors ? ` fill="${colors.text}"` : ''}${/^\s|\s\s|\s$/.test(words) ? ' xml:space="preserve"' : ''}>${escapeXml(words)}</text>`;
      if (colors) {
        const y = round(line.top + line.height * colors.at);
        svg += `<path d="M${x} ${y}h${width}" stroke="${colors.text}" stroke-width="1.25"/>`;
      }
    }
  }
  return svg;
};

/** The name and size of a void block, with the file it shows. */
const mediaCard = (node: NodeJSON, { height, width }: InkCopy): string => {
  const { url } = node as Readonly<{ url?: unknown }>;
  const [, file = ''] =
    typeof url === 'string'
      ? (/^https?:\/\/[^?#]*\/([^/?#]+)/i.exec(url.trim()) ?? [])
      : [];
  const about = `${file.length > 48 ? `${file.slice(0, 45)}...` : file}${file && ' · '}${Math.round(width)}×${Math.round(height)}`;
  const middle = `x="${round(width / 2)}" text-anchor="middle"`;
  return (
    `<rect width="${round(width)}" height="${round(height)}" rx="6" fill="${PILL}" stroke="#d1d5db"/>` +
    `<text ${middle} y="${round(height / 2 - 3)}" font-size="14" fill="${PILL_TEXT}">${escapeXml(labelOf(node))}</text>` +
    `<text ${middle} y="${round(height / 2 + 15)}" font-size="11" fill="#6b7280">${escapeXml(about)}</text>`
  );
};

/** A mark where it stands on a drawn passage. */
export type InkDrawnMark = Readonly<{
  mark: InkMark;
  placement: InkPlacement;
}>;

/** A drawn passage. `inline` and `overlay` are for a page: the ink on its text, and only the ink, to lay over the block. */
export type InkDrawing = InkPassageSvg &
  Readonly<{
    bounds: InkRect;
    inline: string;
    marks: readonly InkDrawnMark[];
    overlay: string;
  }>;

/**
 * Draws a passage with its ink, or null when none of its marks can be placed.
 * With `isWhole` it also has the lines of other blocks that its marks are on.
 */
export const drawPassage = (
  state: EditorState,
  { at, copy, end, marks: items, start }: InkPassageSpan,
  {
    lineBoxes = {},
    maxSide = 2048,
    priorMarkIds = [],
    suggestions = [],
  }: InkPassageSvgOptions = {},
  isWhole = false
): InkDrawing | null => {
  const { block } = copy;
  const geometryOf = (id: string) => {
    const geometry = lineBoxes[id]?.blockGeometry;
    return geometry?.relativeRect ?? geometry?.viewportRect;
  };
  const isRtl = items.some(({ mark }) => mark.direction === 'rtl');
  const layAt = (
    node: NodeJSON,
    own: InkCopy,
    box: Pick<InkBox, 'left' | 'top'>
  ) => layOut(state, node, own, box, isRtl, lineBoxes[own.block]);
  const main = layAt(at.node, copy, { left: 0, top: 0 });
  const others = new Map<string, () => ReturnType<typeof wordsOf>>();
  const drawn = items.flatMap(({ block: own, mark }) => {
    const { brush, id } = mark;
    const copies = copiesOf(mark);
    const live = copies.map((each, i) => {
      if (each.block === block) return main;
      const other = findBlock(state, each.block);
      const [from, to] = [geometryOf(block), geometryOf(each.block)];
      const [was, is] = from && to ? [from, to] : [own, mark.blocks[i]];
      const box = { left: is.left - was.left, top: is.top - was.top };
      const laid = other && layAt(other.node, each, box);
      if (laid && isWhole) {
        others.set(each.block, () =>
          wordsOf(laid, other, each, (line) =>
            drawn.some(
              ({ bounds: { bottom, top } }) =>
                line.top < bottom && line.top + line.height > top
            )
          )
        );
      }
      return laid;
    });
    const placement = placeMark({ copies, live, mark });
    if (!placement) return [];
    const { drifted, dx, dy, strokes = [mark.samples] } = placement;
    const opacity = round(inkBrushOpacity(brush) * (drifted ? 0.35 : 1));
    const digits = paperRgb(mark).map((value) =>
      value.toString(16).padStart(2, '0')
    );
    const d = strokes.map((stroke) => inkPath(stroke, brush, dx, dy)).join('');
    return [
      {
        bounds: shifted(boundsOf(strokes, brush.size / 2), dx, dy),
        isHighlighter: isInkHighlighter(brush),
        isPrior: priorMarkIds.includes(id),
        mark,
        path: `<path data-ink-id="${escapeXml(id)}" fill="#${digits.join('')}"${opacity < 1 ? ` fill-opacity="${opacity}"` : ''} d="${d}"/>`,
        placement,
      },
    ];
  });
  const labels = voidLabelsOf(state, at);
  /** The words of a block, and the boxes that they take. */
  const wordsOf = (
    { box, lines, text }: InkLiveBlock & Laid,
    holder: InkBlock,
    own: InkCopy,
    isShown: (line: InkLine, from: number) => boolean
  ) => {
    const { node } = holder;
    const pills = holder === at ? labels : voidLabelsOf(state, holder);
    const shown = lines.flatMap((each, i) => {
      const from = lineStart(lines, i);
      const [x, y] = [each.left + box.left, each.top + box.top];
      const line = { ...each, left: x, top: y };
      return isShown(line, from) ? [{ from, line }] : [];
    });
    const words = shown.map(({ from, line }) => {
      const part = text.slice(from, line.end);
      return textLine(part, from, line, pills, suggestions, isRtl);
    });
    const isCard = isVoidBlock(state.schema, node);
    const card = `<g transform="translate(${round(box.left)} ${round(box.top)})">${mediaCard(node, own)}</g>`;
    return {
      areas: lines.length === 0 ? [box] : shown.map(({ line }) => line),
      svg: isCard ? card : words.join(''),
    };
  };
  const texts = [
    wordsOf(main, at, copy, (line, from) => line.end > start && from < end),
    ...[...others.values()].map((read) => read()),
  ];
  const bounds = unionOf([
    ...texts.flatMap(({ areas }) => areas),
    ...drawn.map((each) => each.bounds),
  ]);
  if (!bounds || drawn.length === 0) return null;
  const left = round(bounds.left - PADDING);
  const top = round(bounds.top - PADDING);
  const width = round(Math.max(1, bounds.right + PADDING - left));
  const height = round(Math.max(1, bounds.bottom + PADDING - top));
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const words = texts.map(({ svg }) => svg).join('');
  const layerOf = (isHighlighter: boolean, isPrior: boolean) => {
    const paths = drawn
      .filter(
        (each) =>
          each.isHighlighter === isHighlighter && each.isPrior === isPrior
      )
      .map(({ path }) => path)
      .join('');
    return paths && (isPrior || isHighlighter)
      ? `<g${isPrior ? ' data-ink-prior="true" opacity="0.4"' : ''}${isHighlighter ? ' style="mix-blend-mode:multiply"' : ''}>${paths}</g>`
      : paths;
  };
  const ink = [true, false]
    .flatMap((isUnder) => [layerOf(isUnder, true), layerOf(isUnder, false)])
    .join('');
  const frame = `width="${Math.max(1, Math.round(width * scale))}" height="${Math.max(1, Math.round(height * scale))}" viewBox="${left} ${top} ${width} ${height}"`;
  const picture = (inside: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" ${frame} font-family="system-ui,sans-serif"><path fill="#fff" d="M${left} ${top}h${width}v${height}H${left}z"/>${inside}</svg>`;
  return {
    bounds: edges(left, top, left + width, top + height),
    boxes: Object.fromEntries(
      drawn.map(({ bounds: own, mark }) => [
        mark.id,
        [
          round((own.left - left) * scale),
          round((own.top - top) * scale),
          round((own.right - left) * scale),
          round((own.bottom - top) * scale),
        ],
      ])
    ),
    inkAlone: picture(ink),
    inkOnText: picture(words + ink),
    inline: `<svg ${frame}>${words}${ink}</svg>`,
    marks: drawn,
    overlay: `<svg xmlns="http://www.w3.org/2000/svg" data-ink-overlay="true" data-ink-block="${escapeXml(block)}" viewBox="0 0 ${round(Math.max(1, main.box.width))} ${round(Math.max(1, main.box.height))}" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible">${ink}</svg>`,
    voids: Object.fromEntries(
      [...labels].filter(([offset]) => offset >= start && offset < end)
    ),
  };
};

/** Draws a passage that was read from a document on that document, or returns null when its marks are not there. */
export const drawPassageOn = (
  state: EditorState,
  { block, marks, start }: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null => {
  const ids = marks.map(({ id }) => id);
  const span = readPassageSpans(state, ids).find(
    (each) => each.copy.block === block && each.start === start
  );
  const drawing = span && drawPassage(state, span, options);
  if (!drawing) return null;
  const { boxes, inkAlone, inkOnText, voids } = drawing;
  return { boxes, inkAlone, inkOnText, voids };
};
