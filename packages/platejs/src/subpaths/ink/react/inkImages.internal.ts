import { type Descendant, type Editor, nodesById } from '../../../core';
import type { InkCopy, InkMark, InkPassage } from '../../../features/ink';
import { createBaseInkRead } from '../../../features/ink/lib/baseInkRuntime.internal';
import {
  type InkLiveBlock,
  inkHolds,
  inkText,
  lineStart,
} from '../../../features/ink/lib/inkMatch.internal';
import {
  computePassageCrop,
  formatVoidMeta,
  INK_AUTHORED_COLORS,
  INK_CROP_PADDING,
  INK_PRIOR_OPACITY,
  INK_TEXT_COLOR,
  INK_VOID_PILL_COLOR,
  type InkBounds4,
  orderPassageMarks,
  type PreparedPassageMark,
  preparePassageMarks,
  resolvePassageMarks,
  resolvePassageScale,
  voidLabelOf,
} from '../../../features/ink/lib/inkPassageScene.internal';
import { resolveInkDOMNode } from './inkLayerHost.internal';
import {
  type InkLayerOrigin,
  type InkMeasuredBlock,
  inkBoxIn,
  inkElementSpans,
  inkLayerOriginOf,
  inkVoidBlockOf,
  inkVoidBoxOf,
  measureInkBlock,
} from './inkMeasure.internal';
import { inkStrokeOutlinesPoints } from './inkPaint.internal';
import type { InkImagesOptions, InkPassageImages } from './inkPlugin.internal';

const MAX_OFFSCREEN_CANDIDATES = 3;
const SUBFRAME_DIVIDER_COLOR = '#e5e7eb';
const SUBFRAME_DIVIDER_PX = 1;
const WIDTH_BUCKET_EPSILON = 2;
const COPY_STYLE_PROPS =
  'background-color border-bottom-style border-bottom-width border-left-style border-left-width border-radius border-right-style border-right-width border-top-style border-top-width box-sizing color direction display font-family font-size font-stretch font-style font-variant font-weight hyphens letter-spacing line-break line-height overflow-wrap padding-bottom padding-left padding-right padding-top tab-size text-align text-decoration-color text-indent text-transform text-wrap vertical-align white-space word-break word-spacing'.split(
    ' '
  );
const MARGIN_STYLE_PROPS = [
  'margin-bottom',
  'margin-left',
  'margin-right',
  'margin-top',
];

type AuthoredVisualKind = 'delete' | 'insert';

type DrawableMark = Readonly<{
  bounds: InkBounds4;
  item: PreparedPassageMark;
  outlines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}>;

type AuthoredVisual = Readonly<{
  bg?: string;
  color?: string;
  kind: AuthoredVisualKind;
  lineColor?: string;
}>;

type DrawableRun = Readonly<{
  authored?: AuthoredVisual;
  bg?: string;
  borderRadius?: number;
  color?: string;
  font: string;
  height: number;
  isVoid: boolean;
  left: number;
  letterSpacing: string;
  text: string;
  textOffsetX?: number;
  top: number;
  width: number;
  wordSpacing: string;
}>;

type CapturedVoidMedia = Readonly<{
  height: number;
  image?: HTMLCanvasElement;
  imageBox?: Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }>;
  label: string;
  left: number;
  metadata: string;
  top: number;
  width: number;
}>;

type CapturedFrame = Readonly<{
  cropLeft: number;
  cropTop: number;
  cssHeight: number;
  cssWidth: number;
  driftedActiveCount: number;
  marks: readonly DrawableMark[];
  runs: readonly DrawableRun[];
  voidMedia?: CapturedVoidMedia;
  voids: Readonly<Record<number, string>>;
}>;

type CapturedPassage = Readonly<{
  doc: Document;
  frames: readonly CapturedFrame[];
  height: number;
  priorMarkIds: ReadonlySet<string>;
  scale: number;
  width: number;
}>;

type OffscreenBlockMeasurement = Readonly<{
  clone: HTMLElement;
  measured: InkMeasuredBlock;
  origin: InkLayerOrigin;
}>;

type OffscreenCtx = {
  host: HTMLElement;
  siblingCache: Map<string, OffscreenBlockMeasurement | null>;
};

type CanvasSpacingContext = CanvasRenderingContext2D & {
  letterSpacing?: string;
  wordSpacing?: string;
};

const voidLiveOf = (
  schema: Editor['state']['schema'],
  node: Descendant,
  element: Element,
  origin: InkLayerOrigin
): InkLiveBlock | undefined => {
  if (!inkVoidBlockOf(schema, node)) return undefined;
  const box = inkVoidBoxOf(element, origin);

  return (
    box && { box, line: () => undefined, measure: () => undefined, text: '' }
  );
};

const isTransparentColor = (value: string | undefined | null) => {
  if (!value) return true;
  const trimmed = value.trim().toLowerCase();

  return (
    trimmed === '' ||
    trimmed === 'transparent' ||
    trimmed === 'rgba(0, 0, 0, 0)' ||
    /\/\s*0(?:\.0+)?\s*\)$/.test(trimmed)
  );
};

const authoredVisualOf = (
  start: Node | null,
  stopAt: Element,
  win: Window | null
): AuthoredVisual | undefined => {
  let foundEl: Element | null = null;
  let foundKind: AuthoredVisualKind | undefined;

  for (
    let cur: Element | null =
      start instanceof Element ? start : (start?.parentElement ?? null);
    cur;
    cur = cur.parentElement
  ) {
    const raw = cur.getAttribute('data-editor-authored-kind');

    if (raw) {
      const tokens = raw.split(/\s+/);

      if (tokens.includes('delete')) {
        foundEl = cur;
        foundKind = 'delete';
        break;
      }
      if (tokens.includes('insert') && !foundEl) {
        foundEl = cur;
        foundKind = 'insert';
      }
    }
    if (cur === stopAt) break;
  }

  if (!foundKind) return undefined;

  const computed = foundEl ? win?.getComputedStyle(foundEl) : null;
  const color =
    computed?.color && !isTransparentColor(computed.color)
      ? computed.color
      : undefined;
  const bg =
    computed?.backgroundColor && !isTransparentColor(computed.backgroundColor)
      ? computed.backgroundColor
      : undefined;
  const lineColor =
    computed?.textDecorationColor &&
    !isTransparentColor(computed.textDecorationColor)
      ? computed.textDecorationColor
      : color;

  return {
    ...(bg ? { bg } : {}),
    ...(color ? { color } : {}),
    kind: foundKind,
    ...(lineColor ? { lineColor } : {}),
  };
};

const firstVisibleTextNodeOf = (root: Element): Text | null => {
  for (const child of root.childNodes) {
    if (child.nodeType === 3) {
      if ((child.textContent ?? '').trim().length > 0) return child as Text;
    } else if (child instanceof Element) {
      const nested = firstVisibleTextNodeOf(child);

      if (nested) return nested;
    }
  }

  return null;
};

const textStyleOf = (element: Element, view: Window | null) => {
  const s = view?.getComputedStyle(element);

  return s
    ? {
        font: `${s.fontStyle || 'normal'} ${s.fontWeight || '400'} ${s.fontSize || '16px'} ${s.fontFamily || 'sans-serif'}`,
        letterSpacing:
          !s.letterSpacing || s.letterSpacing === 'normal'
            ? '0px'
            : s.letterSpacing,
        wordSpacing:
          !s.wordSpacing || s.wordSpacing === 'normal' ? '0px' : s.wordSpacing,
      }
    : { font: '16px sans-serif', letterSpacing: '0px', wordSpacing: '0px' };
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

      if (
        tag === 'svg' ||
        tag === 'img' ||
        computed.display === 'inline-block' ||
        computed.display === 'inline-flex' ||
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
  const measured = origin ? measureInkBlock(clone, text, origin) : undefined;

  if (
    !origin ||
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

const captureVoidMedia = (
  element: Element,
  node: Descendant,
  doc: Document,
  box: InkLiveBlock['box'],
  blockOrigin: InkLayerOrigin,
  scale: number
): CapturedVoidMedia => {
  const scope = element.querySelector('[data-ink-box]') ?? element;
  const win = doc.defaultView;
  let visibleImg: HTMLImageElement | undefined;
  let bestArea = -1;

  for (const img of scope.querySelectorAll('img')) {
    if (
      !img.complete ||
      img.naturalWidth <= 0 ||
      img.naturalHeight <= 0 ||
      img.hidden ||
      img.getAttribute('aria-hidden') === 'true'
    ) {
      continue;
    }
    const style = win?.getComputedStyle(img);

    if (
      style &&
      (style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number.parseFloat(style.opacity) === 0)
    ) {
      continue;
    }
    const rect = img.getBoundingClientRect();
    const area =
      rect.width > 0 && rect.height > 0
        ? rect.width * rect.height
        : img.naturalWidth * img.naturalHeight;

    if (area > bestArea) {
      visibleImg = img;
      bestArea = area;
    }
  }

  const label =
    visibleImg?.getAttribute('alt')?.trim() ||
    voidLabelOf(node, 'media', ['alt', 'name', 'title', 'type']);
  const metadata = formatVoidMeta(
    (node as Readonly<Record<string, unknown>>).url,
    box.width,
    box.height,
    'x'
  );

  let imageBox: CapturedVoidMedia['imageBox'];

  if (visibleImg) {
    const rect = visibleImg.getBoundingClientRect();

    if (rect.width > 0 && rect.height > 0) {
      const imgBox = inkBoxIn(rect, blockOrigin);
      const left = Math.max(box.left, imgBox.left);
      const top = Math.max(box.top, imgBox.top);
      const right = Math.min(box.left + box.width, imgBox.left + imgBox.width);
      const bottom = Math.min(box.top + box.height, imgBox.top + imgBox.height);

      if (right > left && bottom > top) {
        imageBox = { height: bottom - top, left, top, width: right - left };
      }
    }
  }

  let image: HTMLCanvasElement | undefined;

  if (visibleImg) {
    const targetBox = imageBox ?? box;
    const scratch = doc.createElement('canvas');

    scratch.width = Math.max(1, Math.round(targetBox.width * scale));
    scratch.height = Math.max(1, Math.round(targetBox.height * scale));
    const ctx = scratch.getContext('2d');

    if (ctx) {
      try {
        ctx.drawImage(visibleImg, 0, 0, scratch.width, scratch.height);
        // 1x1 pixel readback probes CORS taint without encoding a full PNG.
        ctx.getImageData(0, 0, 1, 1);
        image = scratch;
      } catch {
        scratch.width = 0;
        scratch.height = 0;
      }
    } else {
      scratch.width = 0;
      scratch.height = 0;
    }
  }

  return {
    height: box.height,
    ...(image ? { image } : {}),
    ...(imageBox ? { imageBox } : {}),
    label,
    left: box.left,
    metadata,
    top: box.top,
    width: box.width,
  };
};

const toDrawableMarks = (
  prepared: readonly PreparedPassageMark[]
): DrawableMark[] => {
  const out: DrawableMark[] = [];

  for (const item of prepared) {
    const outlines = inkStrokeOutlinesPoints(
      item.mark.brush,
      item.strokes ?? [item.mark.samples]
    ).filter((poly) => poly.length > 0);

    if (outlines.length === 0) continue;

    let [minX, minY, maxX, maxY] = [
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const outline of outlines) {
      for (const [x, y] of outline) {
        const lx = x + item.dx;
        const ly = y + item.dy;

        if (lx < minX) minX = lx;
        if (ly < minY) minY = ly;
        if (lx > maxX) maxX = lx;
        if (ly > maxY) maxY = ly;
      }
    }

    out.push({ bounds: [minX, minY, maxX, maxY], item, outlines });
  }

  return out;
};

const capturePassage = (
  view: Editor,
  passage: InkPassage,
  maxSide: number,
  priorMarkIds: ReadonlySet<string>
): CapturedPassage | null => {
  if (!Number.isFinite(maxSide) || maxSide <= 0 || !passage.block) return null;

  const read = createBaseInkRead(view);
  const blockId = passage.block;
  const holder = nodesById(view, blockId);
  const element = holder
    ? resolveInkDOMNode(view, holder.key, holder.path)
    : null;
  const blockOrigin = element ? inkLayerOriginOf(element) : null;
  const resolvedMarks =
    holder && element && blockOrigin
      ? resolvePassageMarks(passage.marks, read, blockId)
      : [];

  if (!holder || !element || !blockOrigin || resolvedMarks.length === 0) {
    return null;
  }

  const doc = element.ownerDocument;
  const win = doc.defaultView;

  const resolveSiblingFor =
    (measureOrigin: InkLayerOrigin, offscreenCtx: OffscreenCtx | null) =>
    (
      copy: InkCopy,
      mark: InkMark,
      copyIndex: number,
      primaryIndex: number
    ): InkLiveBlock | undefined => {
      const sibling = nodesById(view, copy.block);
      const siblingEl =
        sibling && resolveInkDOMNode(view, sibling.key, sibling.path);

      if (!sibling || !siblingEl) return undefined;
      if (copy.lines.length === 0) {
        return voidLiveOf(
          view.state.schema,
          sibling.node,
          siblingEl,
          blockOrigin
        );
      }

      const siblingNow = inkText(view.state.schema, sibling.node);

      if (offscreenCtx && inkHolds(copy, siblingNow) && copy.width > 0) {
        const primaryMarkBlock =
          primaryIndex !== -1 ? mark.blocks[primaryIndex] : mark.blocks[0];
        const sibMarkBlock = mark.blocks[copyIndex];
        const cacheKey = `${copy.block}:${Math.round(copy.width)}`;
        let offscreenSib = offscreenCtx.siblingCache.get(cacheKey);

        if (offscreenSib === undefined) {
          const sibOrigin = inkLayerOriginOf(siblingEl);

          offscreenSib = sibOrigin
            ? measureOffscreenBlock(
                offscreenCtx.host,
                siblingEl,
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
          return withVoids(
            offscreenSib.measured.movedTo(
              {
                ...offscreenSib.measured.box,
                left: sibMarkBlock.left - primaryMarkBlock.left,
                top: sibMarkBlock.top - primaryMarkBlock.top,
              },
              measureOrigin
            ),
            siblingNow.voids
          );
        }
      }

      const siblingMeasured = measureInkBlock(
        siblingEl,
        siblingNow.text,
        blockOrigin
      );

      return siblingMeasured && withVoids(siblingMeasured, siblingNow.voids);
    };

  const toCapturedPassage = (
    frames: readonly CapturedFrame[],
    allowDownscale: boolean
  ): CapturedPassage | null => {
    if (frames.length === 0) return null;
    const cssWidth = Math.max(...frames.map((f) => f.cssWidth));
    const cssHeight =
      frames.reduce((sum, f) => sum + f.cssHeight, 0) +
      (frames.length - 1) * SUBFRAME_DIVIDER_PX;

    if (!allowDownscale && Math.max(cssWidth, cssHeight) > maxSide) return null;
    const scale = resolvePassageScale(cssWidth, cssHeight, maxSide, true);

    return {
      doc,
      frames,
      height: Math.max(1, Math.round(cssHeight * scale)),
      priorMarkIds,
      scale,
      width: Math.max(1, Math.round(cssWidth * scale)),
    };
  };

  const buildSceneFrame = ({
    initialBounds,
    marksToDraw,
    measureOrigin,
    offscreenCtx,
    primaryLive,
    runs,
    voids,
  }: Readonly<{
    initialBounds: InkBounds4;
    marksToDraw: typeof resolvedMarks;
    measureOrigin: InkLayerOrigin;
    offscreenCtx: OffscreenCtx | null;
    primaryLive: InkLiveBlock;
    runs: readonly DrawableRun[];
    voids: Readonly<Record<number, string>>;
  }>): CapturedFrame | null => {
    const prepared = preparePassageMarks({
      blockId,
      marks: marksToDraw,
      primaryLive,
      priorMarkIds,
      resolveSiblingLive: resolveSiblingFor(measureOrigin, offscreenCtx),
    });
    const marks = toDrawableMarks(prepared.marks);
    const crop =
      marks.length > 0
        ? computePassageCrop(
            initialBounds,
            marks.map((m) => m.bounds),
            INK_CROP_PADDING,
            true
          )
        : null;

    return crop
      ? {
          ...crop,
          driftedActiveCount: prepared.driftedActiveCount,
          marks,
          runs,
          voids,
        }
      : null;
  };

  const voidLive = voidLiveOf(
    view.state.schema,
    holder.node,
    element,
    blockOrigin
  );

  if (voidLive) {
    const base = buildSceneFrame({
      initialBounds: [
        voidLive.box.left,
        voidLive.box.top,
        voidLive.box.left + voidLive.box.width,
        voidLive.box.top + voidLive.box.height,
      ],
      marksToDraw: resolvedMarks,
      measureOrigin: blockOrigin,
      offscreenCtx: null,
      primaryLive: voidLive,
      runs: [],
      voids: {},
    });

    if (!base) return null;
    const scale = resolvePassageScale(
      base.cssWidth,
      base.cssHeight,
      maxSide,
      true
    );
    const voidMedia = captureVoidMedia(
      element,
      holder.node,
      doc,
      voidLive.box,
      blockOrigin,
      scale
    );

    return toCapturedPassage(
      [{ ...base, voidMedia, voids: { 0: voidMedia.label } }],
      true
    );
  }

  const now = inkText(view.state.schema, holder.node);
  const measuredLive = measureInkBlock(element, now.text, blockOrigin);

  if (!measuredLive || measuredLive.lines.length === 0) return null;

  const liveWidth = measuredLive.box.width;
  const range = doc.createRange();
  const passageStart = passage.start;
  const passageEnd = passage.start + passage.text.length;

  const buildTextFrame = (
    measureEl: Element,
    measuredPrimary: InkMeasuredBlock,
    measureOrigin: InkLayerOrigin,
    marksToDraw: typeof resolvedMarks,
    offscreenCtx: OffscreenCtx | null
  ): CapturedFrame | null => {
    const spans = inkElementSpans(measureEl, now.text);
    const { lines } = measuredPrimary;

    if (!spans || lines.length === 0) return null;

    let [minX, minY, maxX, maxY] = [
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    const includeBox = (l: number, t: number, w: number, h: number) => {
      if (w <= 0 && h <= 0) return;
      if (l < minX) minX = l;
      if (t < minY) minY = t;
      if (l + w > maxX) maxX = l + w;
      if (t + h > maxY) maxY = t + h;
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
      authored?: AuthoredVisual,
      extra?: Readonly<{
        bg?: string;
        borderRadius?: number;
        color?: string;
        textOffsetX?: number;
      }>
    ) => {
      includeBox(box.left, box.top, box.width, box.height);
      runs.push({
        ...(authored ? { authored } : {}),
        ...extra,
        ...box,
        ...style,
        isVoid,
        text,
      });
    };

    for (const [i, line] of lines.entries()) {
      if (line.end > passageStart && lineStart(lines, i) < passageEnd) {
        includeBox(line.left, line.top, line.width, line.height);
      }
    }
    for (const span of spans) {
      if (span.end <= passageStart || span.start >= passageEnd) continue;
      if (span.piece instanceof Element) {
        const visible = (span.piece.textContent ?? '').trim();
        const textNode = firstVisibleTextNodeOf(span.piece);
        const labelEl = textNode?.parentElement ?? span.piece;
        const labelRect = labelEl.getBoundingClientRect();
        const pillRect =
          labelRect.width > 0 && labelRect.height > 0
            ? labelRect
            : span.piece.getBoundingClientRect();
        const pillBox = inkBoxIn(pillRect, measureOrigin);
        const labelComputed = win?.getComputedStyle(labelEl);
        let textOffsetX = 0;

        if (textNode) {
          range.selectNodeContents(textNode);
          const textRect = range.getBoundingClientRect();

          if (textRect.width > 0) {
            const textBox = inkBoxIn(textRect, measureOrigin);

            textOffsetX = Math.max(
              0,
              Math.min(pillBox.width, textBox.left - pillBox.left)
            );
          }
        }
        if (textOffsetX === 0 && labelComputed) {
          const padLeft = Number.parseFloat(labelComputed.paddingLeft);

          if (Number.isFinite(padLeft) && padLeft > 0) textOffsetX = padLeft;
        }
        const radius = labelComputed
          ? Number.parseFloat(labelComputed.borderRadius)
          : Number.NaN;
        const bg =
          labelComputed?.backgroundColor &&
          !isTransparentColor(labelComputed.backgroundColor)
            ? labelComputed.backgroundColor
            : undefined;
        const color =
          labelComputed?.color && !isTransparentColor(labelComputed.color)
            ? labelComputed.color
            : undefined;

        voids[span.start] = visible;
        pushRun(
          pillBox,
          visible,
          true,
          textStyleOf(labelEl, win),
          authoredVisualOf(labelEl, measureEl, win),
          {
            ...(bg ? { bg } : {}),
            ...(Number.isFinite(radius) && radius > 0
              ? { borderRadius: radius }
              : {}),
            ...(color ? { color } : {}),
            ...(textOffsetX > 0 ? { textOffsetX } : {}),
          }
        );
        continue;
      }
      const { node } = span.piece;
      const style = textStyleOf(node.parentElement ?? measureEl, win);
      const authored = authoredVisualOf(node, measureEl, win);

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
          authored
        );
      }
    }

    return buildSceneFrame({
      initialBounds: [minX, minY, maxX, maxY],
      marksToDraw,
      measureOrigin,
      offscreenCtx,
      primaryLive: withVoids(measuredPrimary, now.voids),
      runs,
      voids,
    });
  };

  const fits = (f: CapturedFrame) =>
    Math.max(f.cssWidth, f.cssHeight) <= maxSide;
  const buildLive = (subset: typeof resolvedMarks) =>
    buildTextFrame(element, measuredLive, blockOrigin, subset, null);
  const liveFrame = buildLive(resolvedMarks);

  const activeWidthByMarkId = new Map<string, number>();
  const offscreenWidths: number[] = [];
  const allBucketWidths: number[] = [];
  const hasWidth = (list: readonly number[], width: number) =>
    list.some((w) => Math.abs(w - width) <= WIDTH_BUCKET_EPSILON);

  for (const { copies, mark } of resolvedMarks) {
    if (priorMarkIds.has(mark.id)) continue;
    const primaryCopy = copies.find((c) => c.block === blockId);

    if (!primaryCopy || !inkHolds(primaryCopy, now) || primaryCopy.width <= 0) {
      continue;
    }
    activeWidthByMarkId.set(mark.id, primaryCopy.width);
    if (!hasWidth(allBucketWidths, primaryCopy.width)) {
      allBucketWidths.push(primaryCopy.width);
    }
    if (
      Math.abs(primaryCopy.width - liveWidth) > 1 &&
      !hasWidth(offscreenWidths, primaryCopy.width) &&
      offscreenWidths.length < MAX_OFFSCREEN_CANDIDATES
    ) {
      offscreenWidths.push(primaryCopy.width);
    }
  }

  const uniformActiveWidth =
    allBucketWidths.length === 1 &&
    offscreenWidths.length === 1 &&
    activeWidthByMarkId.size > 0;

  if (
    offscreenWidths.length === 0 ||
    !doc.body ||
    (!uniformActiveWidth &&
      liveFrame &&
      liveFrame.driftedActiveCount === 0 &&
      fits(liveFrame))
  ) {
    return liveFrame ? toCapturedPassage([liveFrame], false) : null;
  }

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

  try {
    const primaryCache = new Map<number, OffscreenBlockMeasurement | null>();
    const offscreenCtx: OffscreenCtx = { host, siblingCache: new Map() };
    const offscreenFrameFor = (
      targetWidth: number,
      subset: typeof resolvedMarks
    ) => {
      let m = primaryCache.get(targetWidth);

      if (m === undefined) {
        m = measureOffscreenBlock(
          host,
          element,
          blockOrigin,
          targetWidth,
          now.text,
          now.voids,
          win
        );
        primaryCache.set(targetWidth, m);
      }

      return m
        ? buildTextFrame(m.clone, m.measured, m.origin, subset, offscreenCtx)
        : null;
    };

    if (uniformActiveWidth) {
      const only = offscreenFrameFor(offscreenWidths[0], resolvedMarks);

      return only && only.driftedActiveCount === 0 && fits(only)
        ? toCapturedPassage([only], false)
        : liveFrame
          ? toCapturedPassage([liveFrame], false)
          : null;
    }

    for (const width of offscreenWidths) {
      const frame = offscreenFrameFor(width, resolvedMarks);

      if (frame && frame.driftedActiveCount === 0 && fits(frame)) {
        return toCapturedPassage([frame], false);
      }
    }

    const priorMarks = resolvedMarks.filter(({ mark }) =>
      priorMarkIds.has(mark.id)
    );
    const buckets: Array<{ marks: typeof resolvedMarks; width: number }> = [];

    for (const entry of resolvedMarks) {
      if (priorMarkIds.has(entry.mark.id)) continue;
      const width = activeWidthByMarkId.get(entry.mark.id) ?? liveWidth;
      const existing = buckets.find(
        (b) => Math.abs(b.width - width) <= WIDTH_BUCKET_EPSILON
      );

      if (existing) existing.marks.push(entry);
      else buckets.push({ marks: [entry], width });
    }

    if (buckets.length > 1) {
      const stacked = buckets.flatMap((b) => {
        const subset = [...priorMarks, ...b.marks];
        const frame =
          Math.abs(b.width - liveWidth) > 1
            ? offscreenFrameFor(b.width, subset)
            : buildLive(subset);

        return frame ? [frame] : [];
      });

      if (stacked.length === buckets.length) {
        return toCapturedPassage(stacked, false);
      }
    }

    return liveFrame ? toCapturedPassage([liveFrame], false) : null;
  } finally {
    host.remove();
  }
};

const paintInkMarks = (
  ctx: CanvasRenderingContext2D,
  cropLeft: number,
  cropTop: number,
  marks: readonly DrawableMark[],
  yOffset: number
) => {
  const ordered = orderPassageMarks(
    marks.map((m) => ({
      ...m,
      isHighlighter: m.item.isHighlighter,
      prior: m.item.prior,
    }))
  );

  for (const { item, outlines } of ordered) {
    const shiftX = item.dx - cropLeft;
    const shiftY = item.dy - cropTop + yOffset;

    ctx.save();
    if (item.isHighlighter) ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = item.color;
    ctx.globalAlpha = item.prior
      ? item.effectiveOpacity * INK_PRIOR_OPACITY
      : item.effectiveOpacity;
    for (const outline of outlines) {
      if (outline.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(outline[0][0] + shiftX, outline[0][1] + shiftY);
      for (let i = 1; i < outline.length; i += 1) {
        ctx.lineTo(outline[i][0] + shiftX, outline[i][1] + shiftY);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
};

const paintVoidMedia = (
  ctx: CanvasRenderingContext2D,
  media: CapturedVoidMedia,
  x: number,
  y: number
) => {
  ctx.save();
  ctx.strokeStyle = '#d1d5db';
  ctx.lineWidth = 1;
  if (media.image) {
    const imgX = media.imageBox ? x + (media.imageBox.left - media.left) : x;
    const imgY = media.imageBox ? y + (media.imageBox.top - media.top) : y;
    const imgW = media.imageBox ? media.imageBox.width : media.width;
    const imgH = media.imageBox ? media.imageBox.height : media.height;

    ctx.drawImage(media.image, imgX, imgY, imgW, imgH);
    ctx.strokeRect(imgX, imgY, imgW, imgH);
    ctx.restore();

    return;
  }
  ctx.fillStyle = INK_VOID_PILL_COLOR;
  ctx.fillRect(x, y, media.width, media.height);
  ctx.strokeRect(x, y, media.width, media.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillStyle = INK_TEXT_COLOR;
  ctx.fillText(
    media.label,
    x + media.width / 2,
    y + media.height / 2 - (media.metadata ? 9 : 0)
  );
  if (media.metadata) {
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = '#6b7280';
    ctx.fillText(
      media.metadata,
      x + media.width / 2,
      y + media.height / 2 + 11
    );
  }
  ctx.restore();
};

const drawCapturedPassage = (
  captured: CapturedPassage
): InkPassageImages | null => {
  const makeCanvas = () => {
    const canvas = captured.doc.createElement('canvas');

    canvas.width = captured.width;
    canvas.height = captured.height;
    const ctx = canvas.getContext('2d');

    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;

      return null;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, captured.width, captured.height);
    ctx.scale(captured.scale, captured.scale);

    return { canvas, ctx };
  };

  const alone = makeCanvas();
  const onText = makeCanvas();
  const releaseCanvases = () => {
    for (const c of [alone?.canvas, onText?.canvas]) {
      if (c) {
        c.width = 0;
        c.height = 0;
      }
    }
    for (const frame of captured.frames) {
      if (frame.voidMedia?.image) {
        frame.voidMedia.image.width = 0;
        frame.voidMedia.image.height = 0;
      }
    }
  };

  if (!alone || !onText) {
    releaseCanvases();

    return null;
  }

  try {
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
        for (const ctx of [alone.ctx, onText.ctx]) {
          ctx.fillStyle = SUBFRAME_DIVIDER_COLOR;
          ctx.fillRect(0, yOffset, cssWidth, SUBFRAME_DIVIDER_PX);
        }
        yOffset += SUBFRAME_DIVIDER_PX;
      }

      paintInkMarks(
        alone.ctx,
        frame.cropLeft,
        frame.cropTop,
        frame.marks,
        yOffset
      );
      if (frame.voidMedia) {
        paintVoidMedia(
          onText.ctx,
          frame.voidMedia,
          frame.voidMedia.left - frame.cropLeft,
          frame.voidMedia.top - frame.cropTop + yOffset
        );
      }

      for (const run of frame.runs) {
        const x = run.left - frame.cropLeft;
        const y = run.top - frame.cropTop + yOffset;
        const fallbackColors = run.authored
          ? INK_AUTHORED_COLORS[run.authored.kind]
          : null;
        const fillRounded = (
          bx: number,
          by: number,
          bw: number,
          bh: number,
          radius: number
        ) => {
          if (radius > 0 && typeof onText.ctx.roundRect === 'function') {
            onText.ctx.beginPath();
            onText.ctx.roundRect(bx, by, bw, bh, radius);
            onText.ctx.fill();
          } else {
            onText.ctx.fillRect(bx, by, bw, bh);
          }
        };

        if (run.isVoid) {
          onText.ctx.fillStyle = fallbackColors?.bg ?? INK_VOID_PILL_COLOR;
          if (run.authored?.bg) onText.ctx.fillStyle = run.authored.bg;
          else if (run.bg) onText.ctx.fillStyle = run.bg;
          fillRounded(x, y, run.width, run.height, run.borderRadius ?? 4);
        } else if (run.authored?.bg) {
          onText.ctx.fillStyle = fallbackColors?.bg ?? 'transparent';
          onText.ctx.fillStyle = run.authored.bg;
          fillRounded(x, y, run.width, run.height, 3);
        }
        onText.ctx.font = run.font;
        if ('letterSpacing' in onText.ctx) {
          onTextSpacing.letterSpacing = run.letterSpacing;
        }
        if ('wordSpacing' in onText.ctx) {
          onTextSpacing.wordSpacing = run.wordSpacing;
        }
        onText.ctx.fillStyle = fallbackColors?.text ?? INK_TEXT_COLOR;
        if (run.authored?.color) onText.ctx.fillStyle = run.authored.color;
        else if (run.color) onText.ctx.fillStyle = run.color;
        onText.ctx.fillText(
          run.text,
          x + (run.textOffsetX ?? 0),
          y + run.height / 2
        );

        if (run.authored) {
          const lineY =
            run.authored.kind === 'delete'
              ? y + run.height / 2
              : y + Math.max(1, run.height - 2);

          onText.ctx.save();
          onText.ctx.strokeStyle = fallbackColors?.text ?? INK_TEXT_COLOR;
          if (run.authored.lineColor) {
            onText.ctx.strokeStyle = run.authored.lineColor;
          }
          onText.ctx.lineWidth = 1.5;
          onText.ctx.beginPath();
          onText.ctx.moveTo(x, lineY);
          onText.ctx.lineTo(x + run.width, lineY);
          onText.ctx.stroke();
          onText.ctx.restore();
        }
      }

      paintInkMarks(
        onText.ctx,
        frame.cropLeft,
        frame.cropTop,
        frame.marks,
        yOffset
      );
      Object.assign(voids, frame.voids);

      const { height: canvasH, scale, width: canvasW } = captured;
      const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

      for (const {
        bounds: [x0, y0, x1, y1],
        item: { mark },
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
  } finally {
    releaseCanvases();
  }
};

export const renderInkPassageImages = (
  view: Editor,
  passages: readonly InkPassage[],
  { maxSide, priorMarkIds }: InkImagesOptions
): Promise<ReadonlyArray<InkPassageImages | null>> => {
  const priorSet: ReadonlySet<string> =
    priorMarkIds && priorMarkIds.length > 0 ? new Set(priorMarkIds) : new Set();

  return Promise.resolve(
    passages.map((passage) => {
      const snapshot = capturePassage(view, passage, maxSide, priorSet);

      if (!snapshot) return null;
      try {
        return drawCapturedPassage(snapshot);
      } finally {
        for (const frame of snapshot.frames) {
          if (frame.voidMedia?.image) {
            frame.voidMedia.image.width = 0;
            frame.voidMedia.image.height = 0;
          }
        }
      }
    })
  );
};
