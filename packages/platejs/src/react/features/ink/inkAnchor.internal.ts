import {
  type EditorUpdatePolicy,
  getInternalEditorRuntimeOwner,
  readShownPreview,
} from '../../../facade';
import {
  BaseInkPlugin,
  type InkBox,
  type InkBrush,
  type InkDirection,
  type InkLine,
  type InkMargin,
  type InkRun,
  type InkSample,
} from '../../../features/ink/lib';
import { roundSample } from '../../../features/ink/lib/inkCodec.internal';
import {
  inkTouchedWords,
  inkWords,
} from '../../../features/ink/lib/inkMatch.internal';
import type { Editor } from '../../core';
import {
  type AnchorGeometry,
  measureElementAnchorGeometry,
  resolveAnchorElement,
} from '../../plite-react';
import {
  type InkMeasuredBlock,
  inkLayerOriginOf,
  inkTextBlockOf,
  inkVoidBlockOf,
  measureInkBlock,
} from './inkMeasure.internal';

/**
 * Target of a layout-relative ink anchor inside one leaf block:
 * - `'block'`: the whole text block or a void/object block's `[data-ink-box]`
 * - `'range'`: character offsets `[start, end)` inside a text block
 * - `'text'`: the `occurrence`-th match (0-based, default `0`) of `text` inside a text block
 */
export type InkAnchorTarget =
  | Readonly<{ blockId: string; kind: 'block' }>
  | Readonly<{ blockId: string; end: number; kind: 'range'; start: number }>
  | Readonly<{
      blockId: string;
      kind: 'text';
      occurrence?: number;
      text: string;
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
  segmentBoxes: readonly InkBox[];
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
      target:
        | Readonly<{
            blockId: string;
            end: number;
            kind: 'range';
            start: number;
          }>
        | Readonly<{
            blockId: string;
            kind: 'text';
            occurrence?: number;
            text: string;
          }>;
    }>;

type InkLayerHost = Readonly<{
  editable: HTMLElement | null;
  layer: HTMLElement | null;
  view?: Editor | null;
}>;

const INK_LAYER_HOSTS = new WeakMap<object, InkLayerHost>();

const ownerKeyOf = (editor: Editor): object =>
  getInternalEditorRuntimeOwner(editor) ?? editor;

/**
 * Synchronously register or clear the mounted ink layer and editable host for
 * `view` (and its model owner fallback) so `measureAnchor` and `addAnchoredMark`
 * work immediately on mount without waiting for an effect commit.
 */
export const registerInkLayerHost = (
  view: Editor,
  modelEditor: Editor,
  host: InkLayerHost | null,
  expectedLayer?: HTMLElement | null
): void => {
  const keys = new Set<object>([view, modelEditor, ownerKeyOf(view)]);

  if (host) {
    for (const key of keys) INK_LAYER_HOSTS.set(key, host);

    return;
  }
  for (const key of keys) {
    const current = INK_LAYER_HOSTS.get(key);

    if (
      current &&
      (expectedLayer === undefined || current.layer === expectedLayer)
    ) {
      INK_LAYER_HOSTS.delete(key);
    }
  }
};

const resolveInkHost = (editor: Editor): InkLayerHost => {
  const registered =
    INK_LAYER_HOSTS.get(editor) ?? INK_LAYER_HOSTS.get(ownerKeyOf(editor));

  if (registered?.layer?.isConnected) {
    return {
      editable: registered.editable?.isConnected
        ? registered.editable
        : (registered.view ?? editor).api.dom.editable(),
      layer: registered.layer,
      view: registered.view ?? editor,
    };
  }

  const editable = editor.api.dom.editable();

  return {
    editable: editable?.isConnected ? editable : null,
    layer: null,
    view: editor,
  };
};

type MeasuredInkAnchorInternal = InkAnchorLayout &
  Readonly<{
    direction: InkDirection;
    lines: readonly InkLine[];
    measured: InkMeasuredBlock | undefined;
    runs: readonly InkRun[];
    text: string;
    voids?: string;
  }>;

const unionBoxes = (boxes: readonly InkBox[]): InkBox => {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const box of boxes) {
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.left + box.width);
    bottom = Math.max(bottom, box.top + box.height);
  }

  return {
    height: bottom - top,
    left,
    top,
    width: right - left,
  };
};

const resolveTargetRange = (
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
    if (found === -1) return null;
    from = found + needle.length;
  }

  return [found, found + needle.length];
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

const directionOf = (element: HTMLElement): InkDirection =>
  element.ownerDocument.defaultView?.getComputedStyle(element).direction ===
  'rtl'
    ? 'rtl'
    : 'ltr';

const measureInkAnchorInternal = (
  editor: Editor,
  target: InkAnchorTarget,
  options?: InkAnchorMeasureOptions
): MeasuredInkAnchorInternal | null => {
  if (!target.blockId) return null;

  const entry = editor.read((state) => state.nodes.byId(target.blockId));

  if (!entry) return null;

  const { schema } = editor.read;
  const textBlock = inkTextBlockOf(schema, entry.node);
  const voidBlock = textBlock ? undefined : inkVoidBlockOf(schema, entry.node);

  if (!textBlock && !voidBlock) return null;
  if (voidBlock && target.kind !== 'block') return null;

  const host = resolveInkHost(editor);
  const view = host.view ?? editor;
  const element =
    resolveAnchorElement(
      view,
      { id: target.blockId, kind: 'node-id' },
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
      blockId: target.blockId,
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

  const geometry = measureElementAnchorGeometry(element, { container });
  const rect = geometry.relativeRect;

  if (!rect || rect.width <= 0 || rect.height <= 0) return null;

  const measured = measureInkBlock(element, textBlock.text, origin);

  if (target.kind === 'block') {
    const blockBox: InkBox = measured?.box ?? {
      height: rect.height,
      left: rect.left,
      top: rect.top,
      width: rect.width,
    };

    if (blockBox.width <= 0 || blockBox.height <= 0) return null;

    return {
      blockBox,
      blockId: target.blockId,
      box: blockBox,
      direction,
      geometry,
      isVoid: false,
      lines: measured?.lines ?? [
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

  if (!measured) return null;

  const blockBox = measured.box;

  if (blockBox.width <= 0 || blockBox.height <= 0) return null;

  const resolvedRange = resolveTargetRange(textBlock.text, target);

  if (!resolvedRange) return null;

  const [start, end] = resolvedRange;
  const segmentBoxes = segmentBoxesForRange(measured, start, end);

  if (segmentBoxes.length === 0) return null;

  const box = unionBoxes(segmentBoxes);

  if (box.width <= 0 || box.height <= 0) return null;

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

  return {
    blockBox,
    blockId: target.blockId,
    box,
    direction,
    geometry,
    isVoid: false,
    lines: measured.lines,
    measured,
    runs,
    segmentBoxes,
    text: textBlock.text,
    ...(textBlock.voids !== undefined ? { voids: textBlock.voids } : {}),
  };
};

/**
 * Measure container-relative layout geometry for a block, `[data-ink-box]`
 * void, or text span on top of `#12` `AnchorGeometry`. Returns `null` when the
 * target is unmounted, has zero size, sits inside a non-axis-aligned transform,
 * or targets text currently replaced by an `InkStrokeTextWidget`.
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
    segmentBoxes: resolved.segmentBoxes,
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
    editor.read.view.isReadOnly() ||
    view.read.view.isReadOnly() ||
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
  const policy = input.history === undefined ? {} : { history: input.history };

  editor.update(policy, (tx) => {
    if (!tx.nodes.byId(anchor.blockId)) return;

    markId = tx.plugin(BaseInkPlugin).add({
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
  });

  return markId;
};
