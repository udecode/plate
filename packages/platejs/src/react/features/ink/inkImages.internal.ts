import {
  BaseInkPlugin,
  type InkMark,
  type InkPassage,
} from '../../../features/ink/lib';
import {
  type InkLiveBlock,
  inkHolds,
  inkText,
  lineStart,
  placeMark,
} from '../../../features/ink/lib/inkMatch.internal';
import { paperColor } from '../../../features/ink/lib/inkSvg.internal';
import type { Editor } from '../../core';
import {
  type InkLayerOrigin,
  type InkMeasuredBlock,
  inkBoxIn,
  inkElementSpans,
  inkLayerOriginOf,
  inkVoidBoxOf,
  measureInkBlock,
} from './inkMeasure.internal';
import { inkOutlinePoints, inkStrokeOutlinesPoints } from './inkPaint.internal';
import type { InkImagesOptions, InkPassageImages } from './InkPlugin';

const AUTHORED_TEXT_COLOR: Record<AuthoredVisualKind, string> = {
  delete: '#b91c1c',
  insert: '#15803d',
};
const AUTHORED_PILL_COLOR: Record<AuthoredVisualKind, string> = {
  delete: '#fee2e2',
  insert: '#dcfce7',
};
const CROP_PADDING = 8;
const WIDTH_BUCKET_EPSILON = 2;
const COPY_STYLE_PROPS =
  'border-bottom-style border-bottom-width border-left-style border-left-width border-right-style border-right-width border-top-style border-top-width box-sizing direction display font-family font-size font-stretch font-style font-variant font-weight hyphens letter-spacing line-break line-height overflow-wrap padding-bottom padding-left padding-right padding-top tab-size text-align text-indent text-transform text-wrap vertical-align white-space word-break word-spacing'.split(
    ' '
  );
const MARGIN_STYLE_PROPS =
  'margin-bottom margin-left margin-right margin-top'.split(' ');

type AuthoredVisualKind = 'delete' | 'insert';

type DrawableRun = Readonly<{
  authoredKind?: AuthoredVisualKind;
  font: string;
  height: number;
  isVoid: boolean;
  left: number;
  letterSpacing: string;
  text: string;
  top: number;
  width: number;
  wordSpacing: string;
}>;

type DrawableMark = Readonly<{
  bounds: readonly [minX: number, minY: number, maxX: number, maxY: number];
  dx: number;
  dy: number;
  mark: InkMark;
  outlines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}>;

type CapturedFrame = Readonly<{
  cropLeft: number;
  cropTop: number;
  cssHeight: number;
  cssWidth: number;
  driftedActiveCount: number;
  marks: readonly DrawableMark[];
  runs: readonly DrawableRun[];
  voids: Readonly<Record<number, string>>;
}>;

type CapturedPassage = Readonly<{
  doc: Document;
  frames: readonly CapturedFrame[];
  height: number;
  priorMarkIds: ReadonlySet<string>;
  scale: 1 | 2;
  width: number;
}>;

type OffscreenBlockMeasurement = Readonly<{
  clone: HTMLElement;
  measured: InkMeasuredBlock;
  origin: InkLayerOrigin;
}>;

type CanvasSpacingContext = CanvasRenderingContext2D & {
  letterSpacing?: string;
  wordSpacing?: string;
};

const authoredKindOf = (
  start: Node | null,
  stopAt: Element
): AuthoredVisualKind | undefined => {
  let found: AuthoredVisualKind | undefined;
  let current: Element | null =
    start instanceof Element ? start : (start?.parentElement ?? null);

  while (current) {
    const raw = current.getAttribute('data-editor-authored-kind');

    if (raw) {
      const tokens = raw.split(/\s+/);

      if (tokens.includes('delete')) return 'delete';
      if (tokens.includes('insert')) found = 'insert';
    }
    if (current === stopAt) break;
    current = current.parentElement;
  }

  return found;
};

const textStyleOf = (element: Element, view: Window | null) => {
  const s = view?.getComputedStyle(element);

  if (!s) {
    return {
      font: '16px sans-serif',
      letterSpacing: '0px',
      wordSpacing: '0px',
    };
  }

  return {
    font: `${s.fontStyle || 'normal'} ${s.fontWeight || '400'} ${s.fontSize || '16px'} ${s.fontFamily || 'sans-serif'}`,
    letterSpacing:
      !s.letterSpacing || s.letterSpacing === 'normal'
        ? '0px'
        : s.letterSpacing,
    wordSpacing:
      !s.wordSpacing || s.wordSpacing === 'normal' ? '0px' : s.wordSpacing,
  };
};

const withVoids = (measured: InkMeasuredBlock, voids?: string): InkLiveBlock =>
  voids !== undefined ? { ...measured, voids } : measured;

const copySubtreeStyles = (
  src: Element,
  dst: Element,
  win: Window | null,
  isRoot: boolean,
  scaleX: number,
  scaleY: number
) => {
  dst.removeAttribute('id');
  if (isRoot || dst.getAttribute('contenteditable') === 'true') {
    dst.removeAttribute('contenteditable');
  }

  const dstStyle =
    'style' in dst && dst.style instanceof Object
      ? (dst.style as CSSStyleDeclaration)
      : null;

  if (win && dstStyle) {
    const computed = win.getComputedStyle(src);
    const props = isRoot
      ? COPY_STYLE_PROPS
      : [...COPY_STYLE_PROPS, ...MARGIN_STYLE_PROPS];

    for (const prop of props) {
      const value = computed.getPropertyValue(prop);

      if (value) dstStyle.setProperty(prop, value);
    }

    if (!isRoot) {
      const tag = src.tagName.toLowerCase();
      const { display } = computed;

      if (
        tag === 'svg' ||
        tag === 'img' ||
        display === 'inline-block' ||
        display === 'inline-flex' ||
        src.getAttribute('data-editor-void') === 'true'
      ) {
        const rect = src.getBoundingClientRect();

        if (rect.width > 0 && rect.height > 0) {
          dstStyle.setProperty('width', `${rect.width / scaleX}px`);
          dstStyle.setProperty('height', `${rect.height / scaleY}px`);
        }
      }
    }
  }

  for (let i = 0; i < Math.min(src.children.length, dst.children.length); i++) {
    copySubtreeStyles(
      src.children[i],
      dst.children[i],
      win,
      false,
      scaleX,
      scaleY
    );
  }
};

const measureOffscreenBlock = (
  host: HTMLElement,
  source: Element,
  sourceOrigin: InkLayerOrigin,
  targetWidth: number,
  text: string,
  voids: string | undefined,
  win: Window | null
): OffscreenBlockMeasurement | null => {
  const clone = source.cloneNode(true) as HTMLElement;

  copySubtreeStyles(
    source,
    clone,
    win,
    true,
    sourceOrigin.scaleX ?? 1,
    sourceOrigin.scaleY ?? 1
  );
  Object.assign(clone.style, {
    boxSizing: 'border-box',
    left: '0px',
    margin: '0px',
    maxWidth: 'none',
    minWidth: '0px',
    position: 'absolute',
    top: '0px',
    width: `${targetWidth}px`,
  });
  host.append(clone);

  const origin = inkLayerOriginOf(clone);

  if (!origin) return null;

  const measured = measureInkBlock(clone, text, origin);

  if (
    !measured ||
    measured.lines.length === 0 ||
    Math.abs(measured.box.width - targetWidth) > WIDTH_BUCKET_EPSILON
  ) {
    return null;
  }

  return {
    clone,
    measured: voids !== undefined ? { ...measured, voids } : measured,
    origin,
  };
};

const createOffscreenHost = (doc: Document): HTMLElement | null => {
  if (!doc.body) return null;

  const host = doc.createElement('div');

  Object.assign(host.style, {
    contain: 'style',
    left: '-100000px',
    overflow: 'visible',
    pointerEvents: 'none',
    position: 'fixed',
    top: '0px',
    visibility: 'hidden',
  });
  doc.body.append(host);

  return host;
};

const capturePassage = (
  view: Editor,
  passage: InkPassage,
  maxSide: number,
  priorMarkIds: ReadonlySet<string>
): CapturedPassage | null => {
  if (!Number.isFinite(maxSide) || maxSide <= 0) return null;

  const { read } = view.plugin(BaseInkPlugin);
  const blockId = passage.block;

  if (!blockId) return null;

  const holder = view.read((state) => state.nodes.byId(blockId));

  if (!holder) return null;

  const now = inkText(view.read.schema, holder.node);
  const element = view.api.dom.resolveDOMNode(holder.key);

  if (!element) return null;

  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const blockOrigin = inkLayerOriginOf(element);

  if (!blockOrigin) return null;

  const measuredLive = measureInkBlock(element, now.text, blockOrigin);
  const voidBox =
    !measuredLive || measuredLive.lines.length === 0
      ? inkVoidBoxOf(element, blockOrigin)
      : undefined;
  const voidLive: InkLiveBlock | undefined = voidBox && {
    box: voidBox,
    line: () => undefined,
    measure: () => undefined,
    text: '',
  };

  if (!measuredLive?.lines.length && !voidLive) return null;

  const liveWidth = measuredLive?.lines.length
    ? measuredLive.box.width
    : (voidLive?.box.width ?? 0);
  const range = doc.createRange();
  const passageStart = passage.start;
  const passageEnd = passage.start + passage.text.length;

  const resolvedMarks = passage.marks.flatMap((entry) => {
    const mark = read.mark(entry.id);

    if (!mark) return [];

    const copies = mark.blocks.flatMap((block) => {
      const copy = read.copy(block.copy);

      return copy ? [copy] : [];
    });

    if (copies.length !== mark.blocks.length) return [];

    return [{ copies, mark }];
  });

  const buildFrame = (
    measureElement: Element,
    measuredPrimary: InkMeasuredBlock | null,
    measureOrigin: InkLayerOrigin,
    marksToDraw: ReadonlyArray<(typeof resolvedMarks)[number]>,
    offscreenCtx: {
      host: HTMLElement;
      siblingCache: Map<string, OffscreenBlockMeasurement | null>;
    } | null
  ): CapturedFrame | null => {
    const spans = measuredPrimary
      ? inkElementSpans(measureElement, now.text)
      : null;
    const lines = measuredPrimary?.lines ?? [];

    if (!voidLive && (!spans || lines.length === 0)) return null;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    const includeBox = (
      left: number,
      top: number,
      width: number,
      height: number
    ) => {
      if (width <= 0 && height <= 0) return;
      minX = Math.min(minX, left);
      minY = Math.min(minY, top);
      maxX = Math.max(maxX, left + width);
      maxY = Math.max(maxY, top + height);
    };

    const runs: DrawableRun[] = [];
    const voids: Record<number, string> = {};
    const pushRun = (
      box: Readonly<{
        height: number;
        left: number;
        top: number;
        width: number;
      }>,
      text: string,
      isVoid: boolean,
      style: ReturnType<typeof textStyleOf>,
      authoredKind?: AuthoredVisualKind
    ) => {
      includeBox(box.left, box.top, box.width, box.height);
      runs.push({
        ...(authoredKind ? { authoredKind } : {}),
        ...box,
        ...style,
        isVoid,
        text,
      });
    };

    if (!measuredPrimary && voidLive) {
      const label =
        measureElement.querySelector('img')?.getAttribute('alt')?.trim() ||
        (typeof holder.node.type === 'string' ? holder.node.type : 'media');

      voids[0] = label;
      pushRun(voidLive.box, label, true, textStyleOf(measureElement, win));
    } else {
      for (const [index, line] of lines.entries()) {
        const lStart = lineStart(lines, index);

        if (line.end <= passageStart || lStart >= passageEnd) continue;
        includeBox(line.left, line.top, line.width, line.height);
      }

      for (const span of spans ?? []) {
        if (span.end <= passageStart || span.start >= passageEnd) continue;

        if (span.piece instanceof Element) {
          const visible = (span.piece.textContent ?? '').trim();

          voids[span.start] = visible;
          pushRun(
            inkBoxIn(span.piece.getBoundingClientRect(), measureOrigin),
            visible,
            true,
            textStyleOf(span.piece, win),
            authoredKindOf(span.piece, measureElement)
          );
          continue;
        }

        const { node } = span.piece;
        const style = textStyleOf(node.parentElement ?? measureElement, win);
        const authoredKind = authoredKindOf(node, measureElement);

        for (const [lineIndex, line] of lines.entries()) {
          const from = Math.max(
            span.start,
            passageStart,
            lineStart(lines, lineIndex)
          );
          const to = Math.min(span.end, passageEnd, line.end);

          if (to <= from) continue;

          const text = node.data.slice(from - span.start, to - span.start);

          if (text.length === 0) continue;

          range.setStart(node, from - span.start);
          range.setEnd(node, to - span.start);
          pushRun(
            inkBoxIn(range.getBoundingClientRect(), measureOrigin),
            text,
            false,
            style,
            authoredKind
          );
        }
      }
    }

    const drawableMarks: DrawableMark[] = [];
    let driftedActiveCount = 0;

    for (const { copies, mark } of marksToDraw) {
      const primaryIndex = copies.findIndex((copy) => copy.block === blockId);
      const primaryMarkBlock =
        primaryIndex !== -1 ? mark.blocks[primaryIndex] : mark.blocks[0];

      const liveList: Array<InkLiveBlock | undefined> = copies.map(
        (copy, copyIndex) => {
          if (copy.block === blockId) {
            return measuredPrimary
              ? withVoids(measuredPrimary, now.voids)
              : voidLive;
          }

          const sibling = view.read((state) => state.nodes.byId(copy.block));
          const siblingElement =
            sibling && view.api.dom.resolveDOMNode(sibling.key);

          if (!sibling || !siblingElement) return undefined;

          const siblingNow = inkText(view.read.schema, sibling.node);

          if (offscreenCtx && inkHolds(copy, siblingNow) && copy.width > 0) {
            const sibMarkBlock = mark.blocks[copyIndex];
            const cacheKey = `${copy.block}:${Math.round(copy.width)}`;
            let offscreenSib = offscreenCtx.siblingCache.get(cacheKey);

            if (offscreenSib === undefined) {
              const sibOrigin = inkLayerOriginOf(siblingElement);

              offscreenSib = sibOrigin
                ? measureOffscreenBlock(
                    offscreenCtx.host,
                    siblingElement,
                    sibOrigin,
                    copy.width,
                    siblingNow.text,
                    siblingNow.voids,
                    win
                  )
                : null;
              offscreenCtx.siblingCache.set(cacheKey, offscreenSib);
            }

            if (offscreenSib && primaryMarkBlock && sibMarkBlock) {
              const moved = offscreenSib.measured.movedTo(
                {
                  ...offscreenSib.measured.box,
                  left: sibMarkBlock.left - primaryMarkBlock.left,
                  top: sibMarkBlock.top - primaryMarkBlock.top,
                },
                measureOrigin
              );

              return withVoids(moved, siblingNow.voids);
            }
          }

          const siblingMeasured = measureInkBlock(
            siblingElement,
            siblingNow.text,
            blockOrigin
          );

          return (
            siblingMeasured && withVoids(siblingMeasured, siblingNow.voids)
          );
        }
      );

      const placement = placeMark({
        copies,
        live: liveList,
        margins: {
          left: Number.POSITIVE_INFINITY,
          right: Number.POSITIVE_INFINITY,
        },
        mark,
        nearby: [],
      });

      if (!placement) continue;
      if (
        (placement.drifted || placement.resynthesized) &&
        !priorMarkIds.has(mark.id)
      ) {
        driftedActiveCount += 1;
      }

      const { dx, dy } = placement;
      const outlines = placement.strokes
        ? inkStrokeOutlinesPoints(mark.brush, placement.strokes)
        : [inkOutlinePoints(mark)];
      const nonEmpty = outlines.filter((poly) => poly.length > 0);

      if (nonEmpty.length === 0) continue;

      let mMinX = Number.POSITIVE_INFINITY;
      let mMinY = Number.POSITIVE_INFINITY;
      let mMaxX = Number.NEGATIVE_INFINITY;
      let mMaxY = Number.NEGATIVE_INFINITY;

      for (const outline of nonEmpty) {
        for (const [x, y] of outline) {
          const lx = x + dx;
          const ly = y + dy;

          mMinX = Math.min(mMinX, lx);
          mMinY = Math.min(mMinY, ly);
          mMaxX = Math.max(mMaxX, lx);
          mMaxY = Math.max(mMaxY, ly);
        }
      }

      includeBox(mMinX, mMinY, mMaxX - mMinX, mMaxY - mMinY);
      drawableMarks.push({
        bounds: [mMinX, mMinY, mMaxX, mMaxY],
        dx,
        dy,
        mark,
        outlines: nonEmpty,
      });
    }

    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(maxY)
    ) {
      return null;
    }

    return {
      cropLeft: minX - CROP_PADDING,
      cropTop: minY - CROP_PADDING,
      cssHeight: Math.max(1, Math.ceil(maxY - minY + CROP_PADDING * 2)),
      cssWidth: Math.max(1, Math.ceil(maxX - minX + CROP_PADDING * 2)),
      driftedActiveCount,
      marks: drawableMarks,
      runs,
      voids,
    };
  };

  const fitsMaxSide = (frame: CapturedFrame) =>
    Math.max(frame.cssWidth, frame.cssHeight) <= maxSide;

  const toCapturedPassage = (
    frames: readonly CapturedFrame[]
  ): CapturedPassage | null => {
    if (frames.length === 0) return null;

    const cssWidth = Math.max(...frames.map((frame) => frame.cssWidth));
    const cssHeight =
      frames.reduce((sum, frame) => sum + frame.cssHeight, 0) +
      (frames.length - 1);
    const longSide = Math.max(cssWidth, cssHeight);

    if (longSide > maxSide) return null;

    const scale: 1 | 2 = longSide * 2 <= maxSide ? 2 : 1;

    return {
      doc,
      frames,
      height: Math.round(cssHeight * scale),
      priorMarkIds,
      scale,
      width: Math.round(cssWidth * scale),
    };
  };

  const buildLiveFrame = (
    marksToDraw: ReadonlyArray<(typeof resolvedMarks)[number]>
  ) =>
    buildFrame(
      element,
      measuredLive?.lines.length ? measuredLive : null,
      blockOrigin,
      marksToDraw,
      null
    );
  const liveFrame = buildLiveFrame(resolvedMarks);

  if (voidLive && !measuredLive?.lines.length) {
    return liveFrame ? toCapturedPassage([liveFrame]) : null;
  }

  const activeWidthByMarkId = new Map<string, number>();
  const offscreenCandidateWidths: number[] = [];
  const allBucketWidths: number[] = [];
  const hasWidth = (list: readonly number[], width: number) =>
    list.some((w) => Math.abs(w - width) <= WIDTH_BUCKET_EPSILON);

  for (const { copies, mark } of resolvedMarks) {
    if (priorMarkIds.has(mark.id)) continue;

    const primaryCopy = copies.find((copy) => copy.block === blockId);

    if (!primaryCopy || !inkHolds(primaryCopy, now) || primaryCopy.width <= 0) {
      continue;
    }

    activeWidthByMarkId.set(mark.id, primaryCopy.width);
    if (!hasWidth(allBucketWidths, primaryCopy.width)) {
      allBucketWidths.push(primaryCopy.width);
    }
    if (
      Math.abs(primaryCopy.width - liveWidth) > 1 &&
      !hasWidth(offscreenCandidateWidths, primaryCopy.width) &&
      offscreenCandidateWidths.length < 3
    ) {
      offscreenCandidateWidths.push(primaryCopy.width);
    }
  }

  if (offscreenCandidateWidths.length === 0) {
    return liveFrame ? toCapturedPassage([liveFrame]) : null;
  }

  const host = createOffscreenHost(doc);

  if (!host) {
    return liveFrame ? toCapturedPassage([liveFrame]) : null;
  }

  try {
    const offscreenPrimaryCache = new Map<
      number,
      OffscreenBlockMeasurement | null
    >();
    const offscreenSiblingCache = new Map<
      string,
      OffscreenBlockMeasurement | null
    >();
    const getOffscreenPrimary = (targetWidth: number) => {
      let cached = offscreenPrimaryCache.get(targetWidth);

      if (cached === undefined) {
        cached = measureOffscreenBlock(
          host,
          element,
          blockOrigin,
          targetWidth,
          now.text,
          now.voids,
          win
        );
        offscreenPrimaryCache.set(targetWidth, cached);
      }

      return cached;
    };

    const offscreenCtx = { host, siblingCache: offscreenSiblingCache };
    const buildOffscreenFrame = (
      measured: OffscreenBlockMeasurement,
      marksToDraw: ReadonlyArray<(typeof resolvedMarks)[number]>
    ) =>
      buildFrame(
        measured.clone,
        measured.measured,
        measured.origin,
        marksToDraw,
        offscreenCtx
      );

    const singleOffscreenFrames: Array<{
      frame: CapturedFrame;
      width: number;
    }> = [];

    for (const targetWidth of offscreenCandidateWidths) {
      const measured = getOffscreenPrimary(targetWidth);
      const frame = measured && buildOffscreenFrame(measured, resolvedMarks);

      if (frame) singleOffscreenFrames.push({ frame, width: targetWidth });
    }

    const uniformActiveWidth =
      allBucketWidths.length === 1 &&
      offscreenCandidateWidths.length === 1 &&
      activeWidthByMarkId.size > 0;

    if (uniformActiveWidth) {
      const [only] = singleOffscreenFrames;

      if (
        only &&
        only.frame.driftedActiveCount === 0 &&
        fitsMaxSide(only.frame)
      ) {
        return toCapturedPassage([only.frame]);
      }

      return liveFrame ? toCapturedPassage([liveFrame]) : null;
    }

    if (
      liveFrame &&
      liveFrame.driftedActiveCount === 0 &&
      fitsMaxSide(liveFrame)
    ) {
      return toCapturedPassage([liveFrame]);
    }

    const zeroDriftOffscreen = singleOffscreenFrames.find(
      ({ frame }) => frame.driftedActiveCount === 0 && fitsMaxSide(frame)
    );

    if (zeroDriftOffscreen) {
      return toCapturedPassage([zeroDriftOffscreen.frame]);
    }

    const priorMarks = resolvedMarks.filter(({ mark }) =>
      priorMarkIds.has(mark.id)
    );
    const activeMarks = resolvedMarks.filter(
      ({ mark }) => !priorMarkIds.has(mark.id)
    );
    const buckets: Array<{
      marks: Array<(typeof resolvedMarks)[number]>;
      width: number;
    }> = [];

    for (const item of activeMarks) {
      const width = activeWidthByMarkId.get(item.mark.id) ?? liveWidth;
      const existing = buckets.find(
        (bucket) => Math.abs(bucket.width - width) <= WIDTH_BUCKET_EPSILON
      );

      if (existing) existing.marks.push(item);
      else buckets.push({ marks: [item], width });
    }

    if (buckets.length > 1) {
      const stackedFrames: CapturedFrame[] = [];

      for (const bucket of buckets) {
        const subset = [...priorMarks, ...bucket.marks];
        const offscreen =
          Math.abs(bucket.width - liveWidth) > 1
            ? getOffscreenPrimary(bucket.width)
            : null;
        const frame = offscreen
          ? buildOffscreenFrame(offscreen, subset)
          : buildLiveFrame(subset);

        if (frame) stackedFrames.push(frame);
      }

      if (stackedFrames.length === buckets.length) {
        return toCapturedPassage(stackedFrames);
      }
    }

    return liveFrame ? toCapturedPassage([liveFrame]) : null;
  } finally {
    host.remove();
  }
};

const paintMarks = (
  ctx: CanvasRenderingContext2D,
  frame: CapturedFrame,
  priorMarkIds: ReadonlySet<string>,
  yOffset: number
) => {
  const ordered = [
    ...frame.marks.filter((item) => priorMarkIds.has(item.mark.id)),
    ...frame.marks.filter((item) => !priorMarkIds.has(item.mark.id)),
  ];

  for (const { dx, dy, mark, outlines } of ordered) {
    const shiftX = dx - frame.cropLeft;
    const shiftY = dy - frame.cropTop + yOffset;
    const isPrior = priorMarkIds.has(mark.id);

    ctx.save();
    ctx.fillStyle = paperColor(mark.brush.color, mark.brush.opacity);
    ctx.globalAlpha = isPrior ? mark.brush.opacity * 0.4 : mark.brush.opacity;
    for (const outline of outlines) {
      if (outline.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(outline[0][0] + shiftX, outline[0][1] + shiftY);
      for (let index = 1; index < outline.length; index += 1) {
        ctx.lineTo(outline[index][0] + shiftX, outline[index][1] + shiftY);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
};

const drawCapturedPassage = (
  captured: CapturedPassage
): InkPassageImages | null => {
  const makeCanvas = () => {
    const canvas = captured.doc.createElement('canvas');

    canvas.width = captured.width;
    canvas.height = captured.height;

    const ctx = canvas.getContext('2d');

    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, captured.width, captured.height);
    ctx.scale(captured.scale, captured.scale);

    return { canvas, ctx };
  };

  const alone = makeCanvas();
  const onText = makeCanvas();

  if (!alone || !onText) return null;

  const onTextSpacing = onText.ctx as CanvasSpacingContext;
  const cssWidth = captured.width / captured.scale;
  const boxes: Record<
    string,
    readonly [left: number, top: number, right: number, bottom: number]
  > = {};
  const voids: Record<number, string> = {};
  let yOffset = 0;

  onText.ctx.textBaseline = 'middle';

  for (const [frameIndex, frame] of captured.frames.entries()) {
    if (frameIndex > 0) {
      alone.ctx.fillStyle = '#e5e7eb';
      alone.ctx.fillRect(0, yOffset, cssWidth, 1);
      onText.ctx.fillStyle = '#e5e7eb';
      onText.ctx.fillRect(0, yOffset, cssWidth, 1);
      yOffset += 1;
    }

    paintMarks(alone.ctx, frame, captured.priorMarkIds, yOffset);

    for (const run of frame.runs) {
      const x = run.left - frame.cropLeft;
      const y = run.top - frame.cropTop + yOffset;
      const textColor = run.authoredKind
        ? AUTHORED_TEXT_COLOR[run.authoredKind]
        : '#111111';

      if (run.isVoid) {
        onText.ctx.fillStyle = run.authoredKind
          ? AUTHORED_PILL_COLOR[run.authoredKind]
          : '#f3f4f6';
        onText.ctx.fillRect(x, y, run.width, run.height);
      }
      onText.ctx.font = run.font;
      if ('letterSpacing' in onText.ctx) {
        onTextSpacing.letterSpacing = run.letterSpacing;
      }
      if ('wordSpacing' in onText.ctx) {
        onTextSpacing.wordSpacing = run.wordSpacing;
      }
      onText.ctx.fillStyle = textColor;
      onText.ctx.fillText(run.text, x, y + run.height / 2);

      if (run.authoredKind) {
        const lineY =
          run.authoredKind === 'delete'
            ? y + run.height / 2
            : y + Math.max(1, run.height - 2);

        onText.ctx.save();
        onText.ctx.strokeStyle = textColor;
        onText.ctx.lineWidth = 1.5;
        onText.ctx.beginPath();
        onText.ctx.moveTo(x, lineY);
        onText.ctx.lineTo(x + run.width, lineY);
        onText.ctx.stroke();
        onText.ctx.restore();
      }
    }

    paintMarks(onText.ctx, frame, captured.priorMarkIds, yOffset);
    Object.assign(voids, frame.voids);

    const { height: canvasH, scale, width: canvasW } = captured;
    const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

    for (const {
      bounds: [x0, y0, x1, y1],
      mark,
    } of frame.marks) {
      if (captured.priorMarkIds.has(mark.id) && boxes[mark.id]) continue;

      boxes[mark.id] = [
        clamp(Math.floor((x0 - frame.cropLeft) * scale), canvasW),
        clamp(Math.floor((y0 - frame.cropTop + yOffset) * scale), canvasH),
        clamp(Math.ceil((x1 - frame.cropLeft) * scale), canvasW),
        clamp(Math.ceil((y1 - frame.cropTop + yOffset) * scale), canvasH),
      ];
    }

    yOffset += frame.cssHeight;
  }

  return {
    boxes,
    inkAlone: alone.canvas.toDataURL('image/png'),
    inkOnText: onText.canvas.toDataURL('image/png'),
    voids,
  };
};

export const renderInkPassageImages = (
  view: Editor,
  passages: readonly InkPassage[],
  { maxSide, priorMarkIds }: InkImagesOptions
): Promise<ReadonlyArray<InkPassageImages | null>> => {
  const priorSet: ReadonlySet<string> =
    priorMarkIds && priorMarkIds.length > 0 ? new Set(priorMarkIds) : new Set();
  const snapshots = passages.map((passage) =>
    capturePassage(view, passage, maxSide, priorSet)
  );

  return Promise.resolve(
    snapshots.map((snapshot) =>
      snapshot ? drawCapturedPassage(snapshot) : null
    )
  );
};
