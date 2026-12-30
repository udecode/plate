import type { InkCopy, InkMark, InkPassage } from '..';
import type { Editor, NodeJSON } from '../../core';
import type {
  InkImagesOptions,
  InkPassageImages,
} from '../inkImageRendererPort.internal';
import { createBaseInkRead } from '../lib/baseInkRuntime.internal';
import {
  inkHolds,
  inkText,
  lineStart,
  type InkLiveBlock,
} from '../lib/inkMatch.internal';
import {
  INK_CROP_PADDING,
  computePassageCrop,
  formatVoidMeta,
  passageBounds,
  preparePassageMarks,
  resolvePassageMarks,
  resolvePassageScale,
  type InkBounds4,
  type PreparedPassageMark,
  voidLabelOf,
} from '../lib/inkPassageScene.internal';
import { findBlockById } from '../lib/inkRecords.internal';
import {
  SUBFRAME_DIVIDER_PX,
  drawCapturedPassage,
  type AuthoredVisual,
  type AuthoredVisualKind,
  type CapturedFrame,
  type CapturedPassage,
  type CapturedVoidMedia,
  type DrawableMark,
  type DrawableRun,
} from './inkCanvas.internal';
import { resolveInkDOMNode } from './inkLayerHost.internal';
import {
  inkBoxIn,
  inkElementSpans,
  inkLayerOriginOf,
  inkVoidBlockOf,
  inkVoidBoxOf,
  measureInkBlock,
  type InkLayerOrigin,
  type InkMeasuredBlock,
} from './inkMeasure.internal';
import { inkStrokeOutlinesPoints } from './inkPaint.internal';

const MAX_OFFSCREEN_CANDIDATES = 3;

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

type OffscreenBlockMeasurement = Readonly<{
  clone: HTMLElement;
  measured: InkMeasuredBlock;
  origin: InkLayerOrigin;
}>;

type OffscreenCtx = {
  host: HTMLElement;
  siblingCache: Map<string, OffscreenBlockMeasurement | null>;
};

const voidLiveOf = (
  schema: Editor['state']['schema'],
  node: NodeJSON,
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

const spacing = (value: string) =>
  value && value !== 'normal' ? value : '0px';
const textStyleOf = (element: Element, view: Window | null) => {
  const s = view?.getComputedStyle(element);

  return s
    ? {
        font: `${s.fontStyle || 'normal'} ${s.fontWeight || '400'} ${s.fontSize || '16px'} ${s.fontFamily || 'sans-serif'}`,
        letterSpacing: spacing(s.letterSpacing),
        wordSpacing: spacing(s.wordSpacing),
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
  node: NodeJSON,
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

    const bounds = passageBounds(outlines, item.dx, item.dy);
    if (bounds) out.push({ bounds, item, outlines });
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
  const holder = findBlockById(view, blockId);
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
      const sibling = findBlockById(view, copy.block);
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

    for (const width of offscreenWidths) {
      const frame = offscreenFrameFor(width, resolvedMarks);

      if (frame && frame.driftedActiveCount === 0 && fits(frame)) {
        return toCapturedPassage([frame], false);
      }
    }

    if (uniformActiveWidth) {
      return liveFrame ? toCapturedPassage([liveFrame], false) : null;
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

export const renderInkPassageImages = (
  view: Editor,
  passages: readonly InkPassage[],
  { maxSide, priorMarkIds }: InkImagesOptions
): Promise<ReadonlyArray<InkPassageImages | null>> => {
  const priorSet: ReadonlySet<string> = new Set(priorMarkIds);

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
