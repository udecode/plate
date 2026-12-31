import {
  inkAdd,
  inkStrokeText,
  type InkBox,
  type InkBrush,
  type InkDirection,
  type InkLine,
  type InkMargin,
  type InkRun,
  type InkSample,
} from '..';
import {
  chainAt,
  type Doc,
  type Editor,
  ends,
  historyOf,
  isElementNode,
  isTextNode,
  type NodeJSON,
  point,
  type Span,
  type TextQuoteAnchor,
  type UpdateMeta,
} from '../../core';
import {
  measureLineBoxAnchors,
  measureRangeAnchors,
} from '../../subpaths/anchors/react/geometry';
import type {
  AnchorGeometry,
  LineBox,
  LineBoxAnchors,
  RangeAnchorGeometry,
} from '../../subpaths/anchors/react/types';
import {
  captureTextQuoteAnchor,
  isRelativeAnchorOffset,
  type RelativeAnchorOffset,
  relocateTextQuoteAnchor,
  type TextQuoteSelector,
} from '../lib/inkAnchor.internal';
import { roundSample } from '../lib/inkCodec.internal';
import { unionBoxes } from '../lib/inkGeometry.internal';
import {
  inkTouchedWords,
  inkWords,
  pointOffsetInBlock,
} from '../lib/inkMatch.internal';
import {
  findBlockById,
  type InkPath,
  readShownPreview,
  schemaIsInline,
  schemaIsVoid,
} from '../lib/inkRecords.internal';
import {
  measureElementAnchorGeometry,
  registerInkLayerHost,
  resolveAnchorElement,
  resolveInkHost,
} from './inkLayerHost.internal';
import {
  directionOf,
  type InkMeasuredBlock,
  inkElementSpans,
  inkLayerOriginOf,
  inkTextBlockOf,
  inkVoidBlockOf,
  measureInkBlock,
} from './inkMeasure.internal';

type EditorUpdatePolicy = Readonly<{
  history?: 'isolate' | 'merge' | 'push' | 'skip';
}>;

/**
 * Target of a layout-relative ink anchor inside one leaf block:
 * - `'block'`: the whole text block or a void/object block's `[data-ink-box]`
 * - `'range'`: character offsets `[start, end)` inside a text block
 * - `'text'`: the `occurrence`-th match (0-based, default `0`) of `text` inside a text block (falls back to fuzzy `TextQuoteSelector` relocation when `occurrence` is omitted)
 * - `'quote'`: a resilient `#22` `TextQuoteAnchor` or `TextQuoteSelector` relocated across edits
 * - `'offset'`: a neutral `#22` `RelativeAnchorOffset` (`{ textAnchor, dx, dy }`) anchored to the first line rect of `textAnchor`
 */
export type InkAnchorTarget =
  | Readonly<{ blockId: string; kind: 'block' }>
  | Readonly<{ blockId: string; end: number; kind: 'range'; start: number }>
  | Readonly<{
      blockId: string;
      kind: 'text';
      maxErrorRatio?: number;
      occurrence?: number;
      text: string;
    }>
  | Readonly<{
      blockId?: string;
      kind: 'quote';
      maxErrorRatio?: number;
      quote: TextQuoteAnchor | TextQuoteSelector;
    }>
  | Readonly<{
      blockId?: string;
      kind: 'offset';
      maxErrorRatio?: number;
      offset: RelativeAnchorOffset;
    }>;

/** Options for `InkPlugin`'s `api.measureAnchor(target, options)`. */
export type InkAnchorMeasureOptions = Readonly<{
  /** Container element for `geometry.relativeRect`; defaults to the mounted ink layer or editable. */
  container?: HTMLElement | null;
}>;

/** Measured container-relative layout geometry for an anchored block or text span. */
export type InkAnchorLayout = Readonly<{
  blockBox: InkBox;
  blockId: string;
  box: InkBox;
  geometry: AnchorGeometry;
  isVoid: boolean;
  lineBoxes?: readonly LineBox[];
  rangeGeometry?: RangeAnchorGeometry | null;
  segmentBoxes: readonly InkBox[];
  textAnchor?: TextQuoteAnchor | null;
}>;

/**
 * One layout-relative stroke sample inside the measured target box:
 * `u` runs `0..1` across target width, `v` runs `0..1` across target height
 * (values outside `[0, 1]` are allowed for overshoot).
 */
export type InkAnchoredSample =
  | readonly [u: number, v: number]
  | readonly [u: number, v: number, pressure: number]
  | readonly [u: number, v: number, pressure: number, time: number];

/** Input accepted by `InkPlugin`'s `api.addAnchoredMark(input)`. */
export type InkAnchoredMarkInput =
  | Readonly<{
      at?: number;
      brush: InkBrush;
      direction?: InkDirection;
      history?: EditorUpdatePolicy['history'];
      margin?: InkMargin;
      samples: readonly InkAnchoredSample[];
      target: Readonly<{ blockId: string; kind: 'block' }>;
    }>
  | Readonly<{
      at?: number;
      brush: InkBrush;
      direction?: InkDirection;
      history?: EditorUpdatePolicy['history'];
      margin?: never;
      samples: readonly InkAnchoredSample[];
      target: Exclude<
        InkAnchorTarget,
        Readonly<{ blockId: string; kind: 'block' }>
      >;
    }>;

export { registerInkLayerHost };

type MeasuredInkAnchorInternal = InkAnchorLayout &
  Readonly<{
    direction: InkDirection;
    lines: readonly InkLine[];
    measured: InkMeasuredBlock | undefined;
    runs: readonly InkRun[];
    text: string;
    voids?: string;
  }>;

const blockOffsetsToRange = (
  doc: Doc,
  schema: Editor['state']['schema'],
  block: NodeJSON,
  blockPath: InkPath,
  startOffset: number,
  endOffset: number
): Span | null => {
  if (startOffset < 0 || endOffset <= startOffset) return null;

  let offset = 0;
  const found: {
    anchor?: Readonly<{ offset: number; path: InkPath }>;
    focus?: Readonly<{ offset: number; path: InkPath }>;
  } = {};

  const walk = (node: NodeJSON, path: InkPath) => {
    if (found.anchor && found.focus) return;
    if (isTextNode(node)) {
      const next = offset + node.text.length;

      if (
        !found.anchor &&
        startOffset >= offset &&
        startOffset <= next &&
        (startOffset < next || node.text.length === 0)
      ) {
        found.anchor = { offset: startOffset - offset, path };
      }
      if (!found.focus && endOffset >= offset && endOffset <= next) {
        found.focus = { offset: endOffset - offset, path };
      }
      offset = next;

      return;
    }
    if (!isElementNode(node)) return;
    if (schemaIsInline(schema, node) && schemaIsVoid(schema, node)) {
      offset += 1;

      return;
    }
    for (let index = 0; index < node.children.length; index++) {
      walk(node.children[index], [...path, index]);
    }
  };

  if (isElementNode(block)) {
    for (let index = 0; index < block.children.length; index++) {
      walk(block.children[index], [...blockPath, index]);
    }
  }

  if (!found.anchor || !found.focus) return null;
  const startPt = doc.point(found.anchor.path, found.anchor.offset);
  const endPt = doc.point(found.focus.path, found.focus.offset, undefined, -1);

  return startPt && endPt ? { anchor: startPt, focus: endPt } : null;
};

const linesFromLineBoxAnchors = (
  anchors: LineBoxAnchors | null,
  blockBox: InkBox,
  textLength: number
): readonly InkLine[] | null => {
  if (!anchors || anchors.lines.length === 0) return null;

  const lines: InkLine[] = [];
  let hasPainted = false;

  for (const line of anchors.lines) {
    const rect = line.relativeRect;

    if (!rect) return null;
    if (rect.width > 0 || rect.height > 0) hasPainted = true;
    lines.push({
      end: Math.max(0, Math.min(textLength, line.endOffset)),
      height: rect.height,
      left: rect.left - blockBox.left,
      top: rect.top - blockBox.top,
      width: rect.width,
    });
  }

  if (textLength > 0 && !hasPainted) return null;

  return lines;
};

const shiftBoxes = (
  boxes: readonly InkBox[],
  dx: number,
  dy: number
): InkBox[] =>
  boxes.map((box) => ({
    height: box.height,
    left: box.left + dx,
    top: box.top + dy,
    width: box.width,
  }));

const resolveTargetRange = (
  editor: Editor,
  _blockId: string,
  blockNode: NodeJSON,
  blockPath: InkPath,
  text: string,
  target: Extract<InkAnchorTarget, { kind: 'range' | 'text' }>
): readonly [start: number, end: number] | null => {
  if (target.kind === 'range') {
    const { end, start } = target;

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length
    ) {
      return null;
    }

    return [start, end];
  }

  const needle = target.text;
  const occurrence = target.occurrence ?? 0;

  if (needle.length === 0 || !Number.isInteger(occurrence) || occurrence < 0) {
    return null;
  }

  let from = 0;
  let found = -1;

  for (let count = 0; count <= occurrence; count += 1) {
    found = text.indexOf(needle, from);
    if (found === -1) break;
    from = found + needle.length;
  }

  if (found !== -1) return [found, found + needle.length];

  if (target.occurrence !== undefined) return null;

  const relocated = relocateTextQuoteAnchor(
    editor,
    { exact: needle },
    target.maxErrorRatio === undefined
      ? undefined
      : { maxErrorRatio: target.maxErrorRatio }
  );

  if (relocated.status === 'orphaned') return null;

  const { from: rangeFrom, root, to: rangeTo } = ends(relocated.range);
  const startOffset = pointOffsetInBlock(
    editor.state.schema,
    blockNode,
    blockPath,
    editor.doc.path(point(rangeFrom, root))
  );
  const endOffset = pointOffsetInBlock(
    editor.state.schema,
    blockNode,
    blockPath,
    editor.doc.path(point(rangeTo, root, rangeFrom === rangeTo ? 1 : -1))
  );

  if (startOffset === null || endOffset === null || endOffset <= startOffset) {
    return null;
  }

  return [startOffset, endOffset];
};

const runsForSpans = (
  live: InkMeasuredBlock,
  spans: ReadonlyArray<readonly [start: number, end: number]>
): InkRun[] => {
  const runs: InkRun[] = [];

  for (const [start, end] of spans) {
    let cursor = start;

    while (cursor < end) {
      const line = live.line(cursor);

      if (!line || line.end <= cursor) break;

      const segmentEnd = Math.min(end, line.end);
      const box = live.measure(cursor, segmentEnd);

      if (box) {
        runs.push({
          end: segmentEnd,
          left: box.left,
          start: cursor,
          width: box.width,
        });
      }
      cursor = segmentEnd;
    }
  }

  return runs;
};

const segmentBoxesForRange = (
  live: InkMeasuredBlock,
  start: number,
  end: number
): InkBox[] => {
  const boxes: InkBox[] = [];
  let cursor = start;

  while (cursor < end) {
    const line = live.line(cursor);

    if (!line || line.end <= cursor) break;

    const segmentEnd = Math.min(end, line.end);
    const local = live.measure(cursor, segmentEnd);

    if (local && (local.width > 0 || local.height > 0)) {
      boxes.push({
        height: local.height,
        left: live.box.left + local.left,
        top: live.box.top + local.top,
        width: local.width,
      });
    }
    cursor = segmentEnd;
  }

  return boxes;
};

const measureInkAnchorInternal = (
  editor: Editor,
  target: InkAnchorTarget,
  options?: InkAnchorMeasureOptions
): MeasuredInkAnchorInternal | null => {
  const host = resolveInkHost(editor);
  const view = host.view ?? editor;
  const { schema } = view.state;

  let blockId = target.blockId ?? '';
  let relocatedDocRange: Span | null = null;
  let offsetDelta: readonly [dx: number, dy: number] | null = null;

  if (target.kind === 'quote' || target.kind === 'offset') {
    let quoteInput: TextQuoteAnchor | TextQuoteSelector;

    if (target.kind === 'offset') {
      if (!isRelativeAnchorOffset(target.offset)) return null;
      quoteInput = target.offset.textAnchor;
      offsetDelta = [target.offset.dx, target.offset.dy];
    } else {
      quoteInput = target.quote;
    }

    const relocated = relocateTextQuoteAnchor(
      view,
      quoteInput,
      target.maxErrorRatio === undefined
        ? undefined
        : { maxErrorRatio: target.maxErrorRatio }
    );

    if (relocated.status === 'orphaned') return null;

    relocatedDocRange = relocated.range;
    const { from: rangeFrom, root } = ends(relocatedDocRange);
    const lowest = chainAt(view, point(rangeFrom, root)).findLast(
      ({ node }) => isElementNode(node) && !schemaIsInline(schema, node)
    );

    if (!lowest) return null;

    const lowestNode = lowest.node;
    const foundId =
      isElementNode(lowestNode) && typeof lowestNode.id === 'string'
        ? lowestNode.id
        : '';

    if (!foundId) return null;
    if (blockId && blockId !== foundId) return null;
    blockId = foundId;
  }

  if (!blockId) return null;

  const entry = findBlockById(view, blockId);

  if (!entry) return null;

  const textBlock = inkTextBlockOf(schema, entry.node);
  const voidBlock = textBlock ? undefined : inkVoidBlockOf(schema, entry.node);

  if (!textBlock && !voidBlock) return null;
  if (voidBlock && target.kind !== 'block') return null;

  const element =
    resolveAnchorElement(
      view,
      { id: blockId, kind: 'node-id' },
      host.editable
    ) ??
    resolveAnchorElement(
      view,
      { key: entry.key, kind: 'node-key' },
      host.editable
    );

  if (!element?.isConnected) return null;

  const container =
    options?.container ?? host.layer ?? host.editable ?? element;

  if (!container.isConnected) return null;

  const origin = inkLayerOriginOf(container);

  if (!origin) return null;

  const direction = directionOf(element);

  if (voidBlock) {
    const visual =
      element.querySelector<HTMLElement>('[data-ink-box]') ?? element;
    const geometry = measureElementAnchorGeometry(visual, { container });
    const rect = geometry.relativeRect;

    if (!rect || rect.width <= 0 || rect.height <= 0) return null;

    const blockBox: InkBox = {
      height: rect.height,
      left: rect.left,
      top: rect.top,
      width: rect.width,
    };

    return {
      blockBox,
      blockId,
      box: blockBox,
      direction,
      geometry,
      isVoid: true,
      lines: [],
      measured: undefined,
      runs: [],
      segmentBoxes: [blockBox],
      text: '',
    };
  }

  if (!textBlock) return null;

  const lineBoxSnapshot =
    measureLineBoxAnchors(
      view,
      { id: blockId, kind: 'node-id' },
      { container, editable: host.editable }
    ) ??
    measureLineBoxAnchors(
      view,
      { key: entry.key, kind: 'node-key' },
      { container, editable: host.editable }
    );
  const geometry =
    !lineBoxSnapshot?.blockGeometry ||
    (target.kind === 'block' &&
      element.hasAttribute('data-editor-decorated-block'))
      ? measureElementAnchorGeometry(element, { container })
      : lineBoxSnapshot.blockGeometry;
  const rect = geometry.relativeRect;

  if (!rect || rect.width <= 0 || rect.height <= 0) return null;

  const measured = measureInkBlock(element, textBlock.text, origin);
  const blockBoxFromRect: InkBox = {
    height: rect.height,
    left: rect.left,
    top: rect.top,
    width: rect.width,
  };
  const substrateLines = linesFromLineBoxAnchors(
    lineBoxSnapshot,
    measured?.box ?? blockBoxFromRect,
    textBlock.text.length
  );

  if (target.kind === 'block') {
    const blockBox = measured?.box ?? blockBoxFromRect;

    if (blockBox.width <= 0 || blockBox.height <= 0) return null;

    return {
      blockBox,
      blockId,
      box: blockBox,
      direction,
      geometry,
      isVoid: false,
      lineBoxes: lineBoxSnapshot?.lines,
      lines: substrateLines ??
        measured?.lines ?? [
          {
            end: textBlock.text.length,
            height: blockBox.height,
            left: 0,
            top: 0,
            width: blockBox.width,
          },
        ],
      measured,
      runs: [],
      segmentBoxes: [blockBox],
      text: textBlock.text,
      ...(textBlock.voids !== undefined ? { voids: textBlock.voids } : {}),
    };
  }

  const binding = inkStrokeText(view, blockId);
  if (binding?.mode === 'stroke' && !binding.textModified) return null;
  if (!measured || !inkElementSpans(element, textBlock.text)) return null;

  const blockBox = measured.box;

  if (blockBox.width <= 0 || blockBox.height <= 0) return null;

  let start: number;
  let end: number;

  if (relocatedDocRange) {
    const { from: rangeFrom, root, to: rangeTo } = ends(relocatedDocRange);
    const s = pointOffsetInBlock(
      schema,
      entry.node,
      entry.path,
      view.doc.path(point(rangeFrom, root))
    );
    const e = pointOffsetInBlock(
      schema,
      entry.node,
      entry.path,
      view.doc.path(point(rangeTo, root, rangeFrom === rangeTo ? 1 : -1))
    );

    if (s === null || e === null || e <= s) return null;
    start = s;
    end = e;
  } else if (target.kind === 'range' || target.kind === 'text') {
    const resolvedRange = resolveTargetRange(
      view,
      blockId,
      entry.node,
      entry.path,
      textBlock.text,
      target
    );

    if (!resolvedRange) return null;
    [start, end] = resolvedRange;
  } else {
    return null;
  }

  const docRange =
    relocatedDocRange ??
    blockOffsetsToRange(view.doc, schema, entry.node, entry.path, start, end);
  const rangeGeometry = docRange
    ? (measureRangeAnchors(view, [{ kind: 'range', range: docRange }], {
        container,
        editable: host.editable,
      })[0] ?? null)
    : null;
  const substrateSegmentBoxes =
    rangeGeometry?.relativeRects
      ?.filter((box) => box.width > 0 || box.height > 0)
      .map((box): InkBox => ({
        height: box.height,
        left: box.left,
        top: box.top,
        width: box.width,
      })) ?? [];
  const rawSegmentBoxes =
    substrateSegmentBoxes.length > 0
      ? substrateSegmentBoxes
      : segmentBoxesForRange(measured, start, end);

  if (rawSegmentBoxes.length === 0) return null;

  const segmentBoxes = offsetDelta
    ? shiftBoxes(rawSegmentBoxes, offsetDelta[0], offsetDelta[1])
    : rawSegmentBoxes;
  const box = unionBoxes(segmentBoxes);

  if (!box || box.width <= 0 || box.height <= 0) return null;

  const wordSpans = inkWords(textBlock.text).flatMap(
    ([wordStart, wordEnd]): Array<readonly [number, number]> => {
      const from = Math.max(start, wordStart);
      const to = Math.min(end, wordEnd);

      return to > from ? [[from, to]] : [];
    }
  );
  const runs = runsForSpans(
    measured,
    wordSpans.length > 0 ? wordSpans : [[start, end]]
  );
  const textAnchor = docRange ? captureTextQuoteAnchor(view, docRange) : null;

  return {
    blockBox,
    blockId,
    box,
    direction,
    geometry,
    isVoid: false,
    lineBoxes: lineBoxSnapshot?.lines,
    lines: substrateLines ?? measured.lines,
    measured,
    rangeGeometry,
    runs,
    segmentBoxes,
    text: textBlock.text,
    textAnchor,
    ...(textBlock.voids !== undefined ? { voids: textBlock.voids } : {}),
  };
};

/**
 * Measure container-relative layout geometry for a block, `[data-ink-box]`
 * void, text span, `TextQuoteSelector` / `TextQuoteAnchor`, or
 * `RelativeAnchorOffset` on top of `#22` `LineBoxAnchors` and
 * `RangeAnchorGeometry`. Returns `null` when the target is unmounted, has zero
 * size, sits inside a non-axis-aligned transform, or targets text currently
 * replaced by an `InkStrokeTextWidget`.
 */
export const measureInkAnchor = (
  editor: Editor,
  target: InkAnchorTarget,
  options?: InkAnchorMeasureOptions
): InkAnchorLayout | null => {
  const resolved = measureInkAnchorInternal(editor, target, options);

  if (!resolved) return null;

  return {
    blockBox: resolved.blockBox,
    blockId: resolved.blockId,
    box: resolved.box,
    geometry: resolved.geometry,
    isVoid: resolved.isVoid,
    ...(resolved.lineBoxes !== undefined
      ? { lineBoxes: resolved.lineBoxes }
      : {}),
    ...(resolved.rangeGeometry !== undefined
      ? { rangeGeometry: resolved.rangeGeometry }
      : {}),
    segmentBoxes: resolved.segmentBoxes,
    ...(resolved.textAnchor !== undefined
      ? { textAnchor: resolved.textAnchor }
      : {}),
  };
};

const isValidBrush = (brush: InkBrush): boolean =>
  typeof brush.color === 'string' &&
  brush.color.length > 0 &&
  Number.isFinite(brush.size) &&
  brush.size > 0 &&
  Number.isFinite(brush.opacity) &&
  brush.opacity > 0 &&
  brush.opacity <= 1;

const isValidMargin = (margin: InkMargin): boolean =>
  (margin.side === 'left' || margin.side === 'right') &&
  Number.isFinite(margin.reach) &&
  margin.reach >= 0;

/**
 * Add an ink mark authored in layout-relative `(u, v)` coordinates against a
 * live block, `[data-ink-box]` void, or text target measured via `#12`
 * `AnchorGeometry`. Returns the new mark id, or `null` when refused.
 */
export const addAnchoredInkMark = (
  editor: Editor,
  input: InkAnchoredMarkInput
): string | null => {
  const view = resolveInkHost(editor).view ?? editor;

  if (
    editor.readOnly ||
    view.readOnly ||
    readShownPreview(editor) !== undefined ||
    readShownPreview(view) !== undefined ||
    !Array.isArray(input.samples) ||
    input.samples.length === 0 ||
    !isValidBrush(input.brush)
  ) {
    return null;
  }

  if (
    input.margin !== undefined &&
    (input.target.kind !== 'block' || !isValidMargin(input.margin))
  ) {
    return null;
  }

  const at = input.at ?? Date.now();

  if (!Number.isFinite(at)) return null;

  const anchor = measureInkAnchorInternal(editor, input.target);

  if (!anchor) return null;
  if (input.margin !== undefined && anchor.isVoid) return null;

  const samples: InkSample[] = [];
  let prevTime = 0;

  for (const [index, sample] of input.samples.entries()) {
    const [u, v, rawPressure, rawTime] = sample;

    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;

    const pressure = rawPressure ?? 0.5;

    if (!Number.isFinite(pressure) || pressure < 0 || pressure > 1) return null;

    let time: number;

    if (rawTime === undefined) {
      time = Math.max(prevTime, index * 16);
    } else {
      if (!Number.isFinite(rawTime) || rawTime < 0 || rawTime < prevTime) {
        return null;
      }
      time = rawTime;
    }
    prevTime = time;

    const x = input.margin
      ? input.margin.side === 'right'
        ? anchor.blockBox.left + anchor.blockBox.width + u * input.margin.reach
        : anchor.blockBox.left - (1 - u) * input.margin.reach
      : anchor.box.left + u * anchor.box.width;
    const y = input.margin
      ? anchor.blockBox.top + v * anchor.blockBox.height
      : anchor.box.top + v * anchor.box.height;

    samples.push(roundSample([x, y, pressure, time]));
  }

  let runs: readonly InkRun[];

  if (input.margin !== undefined || anchor.isVoid) {
    runs = [];
  } else if (input.target.kind === 'block' && anchor.measured) {
    const points = samples.map(([x, y]): readonly [number, number] => [x, y]);
    const touched =
      inkTouchedWords(anchor.measured, points, input.brush.size / 2) ?? [];
    const fallbackWords = touched.length > 0 ? touched : inkWords(anchor.text);

    runs = runsForSpans(anchor.measured, fallbackWords);
  } else {
    ({ runs } = anchor);
  }

  let markId: string | null = null;
  const meta: UpdateMeta | undefined =
    input.history === 'skip'
      ? { save: false }
      : input.history === 'merge'
        ? { merge: true }
        : undefined;

  if (input.history === 'isolate') historyOf(editor)?.boundary();

  const commit = editor.updateResult((tx) => {
    if (!findBlockById(tx, anchor.blockId)) return;

    markId = inkAdd(tx, {
      at,
      blocks: [
        {
          block: anchor.blockId,
          height: anchor.blockBox.height,
          left: anchor.blockBox.left,
          lines: anchor.lines,
          runs,
          text: anchor.text,
          top: anchor.blockBox.top,
          ...(anchor.voids !== undefined ? { voids: anchor.voids } : {}),
          width: anchor.blockBox.width,
        },
      ],
      brush: input.brush,
      direction: input.direction ?? anchor.direction,
      ...(input.margin ? { margin: input.margin } : {}),
      samples,
    });
  }, meta);

  if (commit.status !== 'committed') return null;

  if (input.history === 'isolate') historyOf(editor)?.boundary();

  return markId;
};
