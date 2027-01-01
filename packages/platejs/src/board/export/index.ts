import { boardShapes, type BoardMemberEntry } from '..';
import {
  compilePlugins,
  contributionFacet,
  definePlugin,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  provide,
  schemaFacet,
  suggestionFacet,
  type Doc,
} from '../../core';
import { boardOutlineOf, boardTargetsOn } from '../boardArrow.internal';
import { drawArrow } from '../boardIndex.internal';
import {
  BOARD_OFF_PAGE,
  type BoardPictureWarning,
  type DrawBoardPicture,
  endTransform,
  svgNode,
} from '../boardPicture.internal';
import {
  boardStrokePath,
  boardStrokePointsOf,
  boardStrokeWidthOf,
} from '../boardStroke.internal';
import { parseBoardStyle } from '../boardStyle.internal';
import { boardTypesOf } from '../boardTypes.internal';
import { type BoardBox, edgesOf, spanOf } from '../lib/boardBounds.internal';

export type {
  BoardPicture,
  BoardPictureOptions,
  BoardPictureSource,
  BoardPictureWarning,
  DrawBoardPicture,
} from '../boardPicture.internal';

const palette: Record<string, readonly [string, string]> = {
  blue: ['#4263eb', '#5c7cfa'],
  green: ['#2f9e44', '#51cf66'],
  grey: ['#868e96', '#adb5bd'],
  orange: ['#f76707', '#ff922b'],
  red: ['#e03131', '#ff6b6b'],
  violet: ['#7048e8', '#9775fa'],
  yellow: ['#fab005', '#fcc419'],
};
const color = (value: unknown, fallback: string, dark: boolean) => {
  if (typeof value !== 'string' || value === 'currentColor') return fallback;
  if (Object.hasOwn(palette, value)) {
    return palette[value][Number(dark)];
  }
  return /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?|oklch|oklab)\([\d.,% /+-]+\))$/i.test(
    value
  )
    ? value
    : fallback;
};

const isXmlControl = (code: number) =>
  code <= 0x08 ||
  code === 0x0b ||
  code === 0x0c ||
  (code >= 0x0e && code <= 0x1f) ||
  code === 0xff_fe ||
  code === 0xff_ff;

const stripXmlControl = (value: string) => {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (!isXmlControl(code)) out += value[i];
  }
  return out;
};

type StyledSpan = Readonly<{
  bold?: boolean;
  code?: boolean;
  color?: string;
  italic?: boolean;
  link?: boolean;
  strikethrough?: boolean;
  text: string;
  underline?: boolean;
}>;

type ExportLine = Readonly<{
  indentPx: number;
  scale: number;
  spans: readonly StyledSpan[];
  text: string;
  width: number;
}>;

const NUMBERED_LIST_TYPES = new Set([
  'numbered',
  'number',
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'upper-alpha',
  'lower-roman',
  'upper-roman',
]);

const TASK_LIST_TYPES = new Set(['task', 'todo']);

const INLINE_LABEL_KEYS = [
  'value',
  'label',
  'texExpression',
  'date',
  'name',
  'alt',
] as const;

const HEADING_SCALE: Readonly<Record<string, number>> = {
  h1: 1.5,
  h2: 1.35,
  h3: 1.2,
  h4: 1.1,
  h5: 1.05,
  h6: 1,
};

const headingScaleOf = (node: ElementNode): number | undefined => {
  if (node.type === 'heading') {
    const { level } = node as Readonly<Record<string, unknown>>;
    return HEADING_SCALE[`h${typeof level === 'number' ? level : 1}`] ?? 1.2;
  }
  return HEADING_SCALE[node.type];
};

const RICH_DRAWABLE_BLOCKS = new Set([
  'paragraph',
  'p',
  'heading',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

const RICH_DRAWABLE_INLINES = new Set(['a', 'link', 'mention', 'date']);

const inlinePlainLabel = (node: ElementNode): string => {
  for (const key of INLINE_LABEL_KEYS) {
    const raw = (node as Readonly<Record<string, unknown>>)[key];
    if (typeof raw === 'string' && raw.length > 0) return stripXmlControl(raw);
  }
  return '';
};

const collectStyledSpans = (
  node: NodeJSON,
  inheritedLink = false,
  out: StyledSpan[] = []
): StyledSpan[] => {
  if (isTextNode(node)) {
    const text = stripXmlControl(node.text);
    if (text) {
      const rec = node as Readonly<Record<string, unknown>>;
      out.push({
        bold: Boolean(rec.bold),
        code: Boolean(rec.code),
        color: typeof rec.color === 'string' ? rec.color : undefined,
        italic: Boolean(rec.italic),
        link: inheritedLink,
        strikethrough: Boolean(rec.strikethrough),
        text,
        underline: Boolean(rec.underline),
      });
    }
    return out;
  }
  if (!isElementNode(node)) return out;
  const isLink = inheritedLink || node.type === 'a' || node.type === 'link';
  const before = out.length;
  for (const child of node.children) {
    collectStyledSpans(child, isLink, out);
  }
  if (out.length === before) {
    const label = inlinePlainLabel(node);
    if (label) {
      out.push({ link: isLink, text: label });
    }
  }
  return out;
};

function wrapStyledSpans(
  spans: readonly StyledSpan[],
  scale: number,
  indentPx: number,
  maxWidth: number,
  measureRun: (span: StyledSpan, text: string, scale: number) => number
): ExportLine[] {
  const availWidth = Math.max(1, maxWidth - indentPx);
  const lines: ExportLine[] = [];
  let current: StyledSpan[] = [];
  let lineText = '';
  let lineWidth = 0;
  const flush = () => {
    const trimmed = lineText.trimEnd();
    const trimDelta = lineText.length - trimmed.length;
    let width = lineWidth;
    const last = current.at(-1);
    if (trimDelta > 0 && last) {
      const cut = Math.min(trimDelta, last.text.length);
      width = Math.max(
        0,
        width - measureRun(last, last.text.slice(last.text.length - cut), scale)
      );
    }
    lines.push({
      indentPx,
      scale,
      spans: current,
      text: trimmed,
      width,
    });
    current = [];
    lineText = '';
    lineWidth = 0;
  };
  const pushPiece = (span: StyledSpan, piece: string, pieceWidth: number) => {
    if (!piece) return;
    const prev = current.at(-1);
    if (
      prev &&
      prev.bold === span.bold &&
      prev.italic === span.italic &&
      prev.underline === span.underline &&
      prev.strikethrough === span.strikethrough &&
      prev.code === span.code &&
      prev.color === span.color &&
      prev.link === span.link
    ) {
      current[current.length - 1] = { ...prev, text: prev.text + piece };
    } else {
      current.push({ ...span, text: piece });
    }
    lineText += piece;
    lineWidth += pieceWidth;
  };

  for (const span of spans) {
    const parts = span.text.split('\n');
    for (let p = 0; p < parts.length; p += 1) {
      if (p > 0) flush();
      for (const word of parts[p].split(/(\s+)/)) {
        if (!word) continue;
        const wordWidth = measureRun(span, word, scale);
        if (lineText && lineWidth + wordWidth > availWidth) {
          flush();
          if (/^\s+$/.test(word)) continue;
        }
        if (wordWidth <= availWidth) {
          pushPiece(span, word, wordWidth);
        } else {
          for (const letter of word) {
            const letterWidth = measureRun(span, letter, scale);
            if (lineText && lineWidth + letterWidth > availWidth) {
              flush();
            }
            pushPiece(span, letter, letterWidth);
          }
        }
      }
    }
  }
  flush();
  return lines;
}

function collectExportLines(
  member: BoardMemberEntry,
  width: number,
  measureRun: (span: StyledSpan, text: string, scale: number) => number
): ExportLine[] {
  if (member.kind === 'frame') {
    const raw =
      typeof member.node.name === 'string' && member.node.name.trim()
        ? stripXmlControl(member.node.name)
        : 'Frame';
    const span: StyledSpan = { text: raw };
    return [
      {
        indentPx: 0,
        scale: 1,
        spans: [span],
        text: raw,
        width: measureRun(span, raw, 1),
      },
    ];
  }
  const lines: ExportLine[] = [];
  const counters = new Map<number, number>();
  for (const child of member.node.children) {
    const headingScale = isElementNode(child)
      ? headingScaleOf(child)
      : undefined;
    const scale = headingScale ?? 1;
    const boldHeading = headingScale !== undefined;
    const rec = isElementNode(child)
      ? (child as Readonly<Record<string, unknown>>)
      : undefined;
    const rawType =
      typeof rec?.listType === 'string'
        ? rec.listType
        : typeof rec?.listStyleType === 'string'
          ? rec.listStyleType
          : undefined;
    const hasList =
      rawType !== undefined ||
      (isElementNode(child) && child.type === 'list') ||
      rec?.checked !== undefined;
    const indent =
      typeof rec?.indent === 'number' && rec.indent > 0
        ? Math.floor(rec.indent)
        : hasList
          ? 1
          : 0;
    const indentPx = Math.max(0, indent - (hasList ? 1 : 0)) * 16;

    let prefix = '';
    if (hasList) {
      for (const level of [...counters.keys()]) {
        if (level > indent) counters.delete(level);
      }
      if (
        (rawType !== undefined && TASK_LIST_TYPES.has(rawType)) ||
        (rawType === undefined && rec?.checked !== undefined)
      ) {
        counters.delete(indent);
        prefix = rec?.checked ? '\u2611 ' : '\u2610 ';
      } else if (rawType !== undefined && NUMBERED_LIST_TYPES.has(rawType)) {
        const restart =
          typeof rec?.listRestart === 'number'
            ? rec.listRestart
            : typeof rec?.listRestartPolite === 'number' &&
                !counters.has(indent)
              ? rec.listRestartPolite
              : undefined;
        const start = typeof rec?.listStart === 'number' ? rec.listStart : 1;
        const prev = counters.get(indent);
        const next =
          restart !== undefined
            ? restart
            : prev !== undefined
              ? prev + 1
              : start;
        counters.set(indent, next);
        prefix = `${next}. `;
      } else {
        counters.delete(indent);
        prefix = '\u2022 ';
      }
    } else {
      counters.clear();
    }

    const rawSpans = collectStyledSpans(child).map((s) =>
      boldHeading ? { ...s, bold: true } : s
    );
    const spans = prefix ? [{ text: prefix }, ...rawSpans] : rawSpans;
    if (spans.length === 0) {
      lines.push({ indentPx, scale, spans: [], text: '', width: 0 });
    } else {
      lines.push(...wrapStyledSpans(spans, scale, indentPx, width, measureRun));
    }
  }
  return lines;
}

async function raster(
  document: Document,
  svg: Blob,
  width: number,
  height: number
) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable');
  const source = URL.createObjectURL(svg);
  try {
    const image = document.createElement('img');
    image.src = source;
    await image.decode();
    ctx.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error('Cannot encode PNG')),
        'image/png'
      );
    });
  } finally {
    URL.revokeObjectURL(source);
  }
}

async function inlineImage(url: URL) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Image fetch failed');
  const blob = await response.blob();
  if (
    !/^image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml)(?:;|$)/i.test(blob.type)
  ) {
    throw new Error('Unsupported image format');
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () =>
      reject(reader.error ?? new Error('Cannot read image'))
    );
    reader.addEventListener('load', () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Cannot read image'))
    );
    reader.readAsDataURL(blob);
  });
}

/** Draws shapes of a mounted board as an SVG or PNG picture, or resolves `null` without any. */
export const drawBoardPicture: DrawBoardPicture = async (
  { editor, host, ids, root },
  { format, kit }
) => {
  if (!ids.length) return null;
  const document = host.ownerDocument;
  const make = svgNode(document);
  const measure = document.createElement('canvas').getContext('2d');
  const types = boardTypesOf(editor);
  const supported = compilePlugins(kit).getFacet(schemaFacet).nodes;
  const dark = !!host.closest('.dark,[data-theme="dark"]');
  const foreground = dark ? '#fafafa' : '#202124';
  const background = dark ? '#171717' : 'white';
  const measureRun = (span: StyledSpan, value: string, lineSize: number) => {
    if (!value) return 0;
    if (!measure) {
      const factor = span.code ? 0.62 : span.bold ? 0.6 : 0.55;
      return value.length * lineSize * factor;
    }
    measure.font = `${span.italic ? 'italic ' : ''}${span.bold ? '700 ' : ''}${lineSize}px ${span.code ? 'monospace' : 'sans-serif'}`;
    return measure.measureText(value).width;
  };
  const entries = new Map(
    boardShapes(editor, root).map((entry) => [entry.id, entry])
  );
  const warnings: BoardPictureWarning[] = [];
  const text = new Map<string, ExportLine[]>();
  const sizes = new Map<string, BoardBox>();
  const fontSize = (node: ElementNode) =>
    ({ s: 12, m: 14, l: 18, xl: 24 })[
      parseBoardStyle('textSize', node.textSize) ?? 'm'
    ];
  for (const member of entries.values()) {
    const { id, node } = member;
    const arrow = member.kind === 'arrow';
    const box = arrow ? undefined : { ...member.place, ...member.size };
    const size = fontSize(node);
    const measureStyled = (span: StyledSpan, value: string, scale: number) =>
      measureRun(span, value, size * scale);

    const auto = node.type === types.text() && node.autoSize !== false;
    if (box && auto) {
      const probeLines = collectExportLines(
        member,
        Number.POSITIVE_INFINITY,
        measureStyled
      );
      for (const line of probeLines) {
        box.width = Math.max(
          box.width,
          Math.ceil(line.width + line.indentPx) + 16
        );
      }
    }
    const lines = collectExportLines(
      member,
      Math.max(1, (box?.width ?? 200) - 16),
      measureStyled
    );
    if (
      box &&
      (auto || node.type === types.note() || node.type === types.text())
    ) {
      const totalH = lines.reduce(
        (sum, line) => sum + size * line.scale * 1.35,
        0
      );
      box.height = Math.max(box.height, Math.ceil(totalH) + 16);
    }
    if (box) sizes.set(id, box);
    text.set(id, lines);
  }
  const target = boardTargetsOn(
    (id) => entries.get(id) ?? null,
    root,
    (entry) => sizes.get(entry.id) ?? entry.size
  );
  let baseDoc: Doc | undefined;
  const groups: Element[] = [];
  const extents: BoardBox[] = [];
  const images: Array<() => Promise<void>> = [];
  function warnOnce(code: 'content-undrawn' | 'font-missing') {
    if (!warnings.some((w) => w.code === code)) warnings.push({ code });
  }
  function checkContent(node: NodeJSON) {
    if (isElementNode(node)) {
      const isDrawable =
        RICH_DRAWABLE_BLOCKS.has(node.type) ||
        RICH_DRAWABLE_INLINES.has(node.type);
      if (
        node.type !== 'paragraph' &&
        (!supported.has(node.type) || !isDrawable)
      ) {
        warnOnce('content-undrawn');
      }
      node.children.forEach(checkContent);
    } else if (node.fontFamily) warnOnce('font-missing');
  }
  function draw(member: BoardMemberEntry) {
    const { id, node } = member;
    const ends =
      member.kind === 'arrow' ? drawArrow(member, target) : undefined;
    const box = ends ? spanOf(ends) : sizes.get(id);
    if (!box) return;
    const { x, y, width, height } = box;
    const cx = x + width / 2;
    const cy = y + height / 2;
    const group = make('g', {
      'data-board-picture': id,
      opacity: parseBoardStyle('opacity', node.opacity),
    });
    groups.push(group);
    extents.push(box);
    const stroke = color(node.strokeColor, foreground, dark);
    const fill = color(node.fill, 'none', dark);
    const weight = { s: 1, m: 2, l: 3.5, xl: 5 }[
      parseBoardStyle('strokeWidth', node.strokeWidth) ?? 'm'
    ];
    const line = {
      stroke,
      'stroke-width': weight,
      'stroke-linecap': 'round',
      'stroke-dasharray':
        node.dash === 'dashed'
          ? `${weight * 3} ${weight * 2}`
          : node.dash === 'dotted'
            ? `0 ${weight * 2}`
            : undefined,
    };
    const placeholder = () =>
      group.append(make('rect', { ...box, fill: '#dee2e6' }));
    const ink = boardStrokePointsOf(member, types.stroke());
    if (!supported.has(node.type)) {
      placeholder();
      warnings.push({ code: 'shape-undrawn', shapeId: id });
      return;
    } else if (ends) {
      group.append(
        make('path', {
          ...line,
          d: ends.path,
        }),
        make('polygon', {
          fill: stroke,
          points: '0,0 -10.81,-5.22 -10.81,5.22',
          transform: endTransform(ends),
        })
      );
    } else if (ink) {
      const { path } = boardStrokePath(ink, box, boardStrokeWidthOf(member));
      group.append(
        make('path', {
          fill: stroke,
          d: path,
          transform: `translate(${x} ${y})`,
        })
      );
    } else if (node.type === types.image()) {
      const image = node.children.find(isElementNode);
      const src = image?.url ?? node.url;
      const paint = (href: string) =>
        group.append(
          make('image', {
            ...box,
            href,
            'aria-label':
              typeof image?.alt === 'string' ? stripXmlControl(image.alt) : '',
          })
        );
      const url =
        typeof src === 'string' && src && URL.canParse(src, document.baseURI)
          ? new URL(src, document.baseURI)
          : null;
      const web =
        url && (url.protocol === 'http:' || url.protocol === 'https:');
      let inert = hasPlugin(editor, 'inertRemoteMedia');
      const review = editor.plugins.getFacet(suggestionFacet)[0];
      if (web && review) {
        // Only fetch a remote URL that exists in the accepted document.
        baseDoc ??= review.ledger(editor).project({ kind: 'base' }).doc;
        const base = baseDoc.node(member.key)?.value;
        inert ||=
          !base ||
          !isElementNode(base) ||
          (base.children.find(isElementNode)?.url ?? base.url) !== src;
      }
      images.push(async () => {
        if (
          url &&
          ((web && !inert) ||
            url.protocol === 'blob:' ||
            url.protocol === 'data:')
        ) {
          try {
            paint(await inlineImage(url));
            return;
          } catch {
            if (web && format === 'svg') paint(url.href);
            else placeholder();
          }
        } else placeholder();
        warnings.push({ code: 'image-unreadable', shapeId: id });
      });
      return;
    } else if (node.type === types.geo()) {
      const style = { ...line, fill, 'fill-opacity': 0.3 };
      if (node.geo === 'ellipse') {
        group.append(
          make('ellipse', { ...style, cx, cy, rx: width / 2, ry: height / 2 })
        );
      } else if (node.geo === 'diamond' || node.geo === 'triangle') {
        const corners = boardOutlineOf(
          { place: box, size: box, outline: node.geo },
          1
        );
        group.append(
          make('polygon', {
            ...style,
            points: corners.map((p) => `${p.x},${p.y}`).join(' '),
          })
        );
      } else group.append(make('rect', { ...style, ...box, rx: 8 }));
    } else if (member.kind === 'frame') {
      group.append(make('rect', { ...box, fill: 'none', stroke: '#868e96' }));
    } else if (node.type !== types.text()) {
      group.append(make('rect', { ...box, fill, 'fill-opacity': 0.3, rx: 8 }));
    }
    node.children.forEach(checkContent);
    const lines = text.get(id);
    if (!lines?.some((entry) => entry.text.length > 0)) return;
    const size = fontSize(node);
    const centered = !!ends || node.type === types.geo();
    const left = centered ? cx : x + 8;
    const totalH = lines.reduce(
      (sum, entry) => sum + size * entry.scale * 1.35,
      0
    );
    let cursorY =
      member.kind === 'frame'
        ? y - 6
        : centered
          ? cy - totalH / 2 + size * lines[0].scale
          : y + 8 + size * lines[0].scale;
    const label = make('text', {
      'font-family': 'sans-serif',
      'font-size': size,
      'text-anchor': centered ? 'middle' : 'start',
      fill: foreground,
    });
    let maxLineW = 0;
    const labelStartY = cursorY;
    for (const [i, lineItem] of lines.entries()) {
      const lineSize = size * lineItem.scale;
      if (i > 0) cursorY += lineSize * 1.35;
      const lineX = centered ? left : left + lineItem.indentPx;
      const lineNode = make('tspan', {
        x: lineX,
        y: cursorY,
        ...(lineItem.scale !== 1 ? { 'font-size': lineSize } : {}),
      });
      if (lineItem.spans.length === 0) {
        lineNode.textContent = '';
      } else {
        for (const run of lineItem.spans) {
          const deco = [
            run.underline || run.link ? 'underline' : '',
            run.strikethrough ? 'line-through' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const runFill = run.color
            ? color(run.color, foreground, dark)
            : run.link
              ? dark
                ? '#74c0fc'
                : '#1971c2'
              : undefined;
          const runSpan = make('tspan', {
            ...(run.bold ? { 'font-weight': '700' } : {}),
            ...(run.italic ? { 'font-style': 'italic' } : {}),
            ...(deco ? { 'text-decoration': deco } : {}),
            ...(run.code ? { 'font-family': 'monospace' } : {}),
            ...(runFill ? { fill: runFill } : {}),
          });
          runSpan.textContent = run.text;
          lineNode.append(runSpan);
        }
      }
      label.append(lineNode);
      const w = lineItem.width;
      if (w > maxLineW) maxLineW = w;
      extents.push({
        x: centered ? lineX - w / 2 : lineX,
        y: cursorY - lineSize,
        width: w,
        height: lineSize * 1.35,
      });
    }
    if (ends && maxLineW > 0) {
      const padX = 6;
      const padY = 3;
      group.append(
        make('rect', {
          fill: background,
          height: totalH + padY * 2,
          rx: 4,
          width: maxLineW + padX * 2,
          x: left - maxLineW / 2 - padX,
          y: labelStartY - size * lines[0].scale - padY,
        })
      );
    }
    group.append(label);
  }
  for (const id of ids) {
    const entry = entries.get(id);
    if (entry) draw(entry);
  }
  if (!groups.length) return null;
  for (let i = 0; i < images.length; i += 6) {
    await Promise.all(images.slice(i, i + 6).map((load) => load()));
  }
  const edges = edgesOf(extents);
  const x = Math.floor(edges.minX) - 32;
  const y = Math.floor(edges.minY) - 32;
  const width = Math.ceil(edges.maxX) + 32 - x;
  const height = Math.ceil(edges.maxY) + 32 - y;
  const svg = make('svg', {
    width,
    height,
    viewBox: [x, y, width, height].join(' '),
  });
  svg.append(
    make('rect', { x, y, width, height, fill: background }),
    ...groups
  );
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], {
    type: 'image/svg+xml',
  });
  if (!host.isConnected) throw new Error(BOARD_OFF_PAGE);
  if (format === 'svg') return { blob, width, height, warnings };
  const scale = Math.min(
    2,
    16_384 / width,
    16_384 / height,
    Math.sqrt(16_777_216 / (width * height))
  );
  if (scale < 2) warnings.push({ code: 'downscaled' });
  const pixels = {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
  return raster(document, blob, pixels.width, pixels.height).then((png) => {
    if (!host.isConnected) throw new Error(BOARD_OFF_PAGE);
    return { ...pixels, blob: png, warnings };
  });
};

/** Gives `exportPicture` its drawing code, from the editor or from the kit that it is called with. */
export const BoardExportPlugin = definePlugin({
  build: () => [
    provide(contributionFacet, {
      id: 'board.exportPicture',
      value: drawBoardPicture,
    }),
  ],
  key: 'board-export',
});
