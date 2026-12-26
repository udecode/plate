import * as React from 'react';

import {
  childrenGet,
  compilePlugins,
  componentFacet,
  createView,
  type Editor,
  type ElementNode as EditorElement,
  facet,
  isElementNode,
  pluginElementType,
  slotFacet,
} from '../../../core';
import { boardArrowEnds, boardShape } from '../../../features/board';
import {
  arrowEndsOf,
  isBoundArrowEnd,
} from '../../../features/board/boardArrow.internal';
import { shapeIdOf } from '../../../features/board/boardCopy.internal';
import {
  type BoardPictureMeasuredSize,
  bindBoardPictureHeights,
  isAutoSizeBoardText,
} from '../../../features/board/boardHeights.internal';
import {
  type BoardBox,
  spanOf,
} from '../../../features/board/boardIndex.internal';
import {
  type BoardSize,
  isBoardSize,
} from '../../../features/board/boardShape.internal';
import { boardTypesOf } from '../../../features/board/boardTypes.internal';
import { EditorStatic } from '../../../static';
import type { BasePluginInput } from '../../root';
import {
  PICTURE_ROOT,
  pictureFrameOf,
  pictureSheetOf,
  readPictureStyles,
} from './boardPictureStyles.internal';
import type {
  BoardPicture,
  BoardPictureOptions,
  BoardPictureWarning,
  BoardView,
} from './boardView.internal';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PADDING = 32;
const UNDRAWN_FOREGROUND_WEIGHT = 0.14;
const PNG_SCALE = 2;
const PNG_SIDE = 16_384;
const PNG_AREA = 16_777_216;
const FETCHES = 6;
const FETCH_LIMIT_MS = 5000;
const FONT_WAIT_MS = 250;
const COLOR = /(?:oklab|oklch|lab|lch|color)\([^()]*\)/gu;
const QUOTED = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/u;

type Drawing = Readonly<{ box: BoardBox; drawing: Element | null; id: string }>;

const loadStaticRenderer = async (): Promise<{
  readonly renderToStaticMarkup: (element: React.ReactElement) => string;
}> => {
  const mod = (await import('react-dom/server')) as {
    readonly default?: {
      readonly renderToStaticMarkup?: (element: React.ReactElement) => string;
    };
    readonly renderToStaticMarkup?: (element: React.ReactElement) => string;
  };
  const renderToStaticMarkup =
    mod.renderToStaticMarkup ?? mod.default?.renderToStaticMarkup;

  if (typeof renderToStaticMarkup !== 'function') {
    throw new Error('react-dom/server did not expose renderToStaticMarkup.');
  }

  return { renderToStaticMarkup };
};

function PictureShapes({
  kit,
  root,
  shapes,
}: Readonly<{
  kit: readonly BasePluginInput[];
  root: string;
  shapes: Editor;
}>) {
  const ids = childrenGet(shapes).map((node) =>
    isElementNode(node) ? shapeIdOf(node) : ''
  );

  return (
    <div
      data-board-picture-shapes={JSON.stringify(ids)}
      data-editor-root={root}
    >
      <EditorStatic editor={shapes} presentation={kit} root={root} />
    </div>
  );
}

const boxIn = (drawing: Element): BoardBox => {
  const [x = 0, y = 0, width = 0, height = 0] = (
    drawing.getAttribute('data-board-box') ?? ''
  )
    .split(' ')
    .map(Number);

  return { height, width, x, y };
};

const inOrUnder = (element: Element, selector: string) =>
  element.matches(selector) || element.querySelector(selector) !== null;

const stripEditor = (drawing: Element) => {
  for (const node of [drawing, ...drawing.querySelectorAll('*')]) {
    for (const { name } of [...node.attributes]) {
      if (name === 'contenteditable' || name.startsWith('data-editor')) {
        node.removeAttribute(name);
      }
    }
  }
};

const srgbCache = new Map<string, string>();

const srgbOf = (document: Document) => {
  let paint: CanvasRenderingContext2D | null | undefined;

  const converted = (color: string) => {
    let srgb = srgbCache.get(color);

    if (srgb !== undefined) return srgb;

    paint ??= document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });

    if (!paint || typeof paint.clearRect !== 'function') return color;

    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);

    const [r, g, b, a = 0] = paint.getImageData(0, 0, 1, 1).data;

    srgb = `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 1000) / 1000})`;
    srgbCache.set(color, srgb);

    return srgb;
  };

  // Generated text keeps its quoted words, such as content: "color(srgb 1 0 0)".
  return (value: string) =>
    value
      .split(QUOTED)
      .map((part, at) => (at % 2 === 1 ? part : part.replace(COLOR, converted)))
      .join('');
};

const rgbChannelsOf = (
  value: string
): readonly [number, number, number, number] | null => {
  const trimmed = value.trim();

  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);

    if (hex.length === 3 || hex.length === 4) {
      const pair = (index: number) =>
        Number.parseInt(`${hex[index]}${hex[index]}`, 16);
      const r = pair(0);
      const g = pair(1);
      const b = pair(2);
      const a = hex.length === 4 ? pair(3) : 255;

      return Number.isNaN(r + g + b + a) ? null : [r, g, b, a / 255];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255;

      return Number.isNaN(r + g + b + a) ? null : [r, g, b, a / 255];
    }

    return null;
  }

  const rgbMatch = /^rgba?\(([^)]+)\)$/iu.exec(trimmed);

  if (!rgbMatch) return null;

  const numbers = rgbMatch[1].match(/[\d.]+%?/gu);

  if (!numbers || numbers.length < 3) return null;

  const channel = (part: string, scale: number) =>
    part.endsWith('%')
      ? (Number.parseFloat(part) / 100) * scale
      : Number.parseFloat(part);
  const r = channel(numbers[0], 255);
  const g = channel(numbers[1], 255);
  const b = channel(numbers[2], 255);
  const a = numbers[3] === undefined ? 1 : channel(numbers[3], 1);

  return Number.isFinite(r + g + b + a) ? [r, g, b, a] : null;
};

const isDarkScheme = (value: string, host: Element) => {
  const tokens = value.trim().toLowerCase().split(/\s+/u);

  if (!tokens.includes('dark')) return false;
  if (!tokens.includes('light')) return true;

  return (
    host.ownerDocument.defaultView?.matchMedia?.('(prefers-color-scheme: dark)')
      ?.matches ?? false
  );
};

const backgroundOf = (host: Element, srgb: (value: string) => string) => {
  const layers: Array<readonly [number, number, number, number]> = [];
  let darkScheme: boolean | undefined;

  for (
    let element: Element | null = host;
    element;
    element = element.parentElement
  ) {
    const computed = getComputedStyle(element);
    const scheme =
      computed.colorScheme ||
      (element instanceof HTMLElement ? element.style.colorScheme : '');

    if (darkScheme === undefined && scheme) {
      const trimmed = scheme.trim().toLowerCase();

      if (trimmed && trimmed !== 'normal') {
        darkScheme = isDarkScheme(trimmed, host);
      }
    }

    const parsed = rgbChannelsOf(srgb(computed.backgroundColor));

    if (parsed) {
      const [r, g, b, a] = parsed;

      if (a > 0) layers.unshift([r, g, b, a]);
      if (a >= 1) break;
    }
  }

  let [red, green, blue] = darkScheme ? [0, 0, 0] : [255, 255, 255];

  for (const [r, g, b, a] of layers) {
    red = r * a + red * (1 - a);
    green = g * a + green * (1 - a);
    blue = b * a + blue * (1 - a);
  }

  const rgb: readonly [number, number, number] = [red, green, blue];

  return {
    css: `rgb(${Math.round(red)}, ${Math.round(green)}, ${Math.round(blue)})`,
    rgb,
  };
};

const undrawnFillOf = (
  host: Element,
  backgroundRgb: readonly [number, number, number],
  srgb: (value: string) => string
) => {
  const fg = rgbChannelsOf(srgb(getComputedStyle(host).color));
  const [br, bg, bb] = backgroundRgb;
  const [fr, fgG, fb] =
    fg && fg[3] > 0
      ? fg
      : (br * 299 + bg * 587 + bb * 114) / 1000 < 128
        ? ([255, 255, 255] as const)
        : ([0, 0, 0] as const);
  const w = UNDRAWN_FOREGROUND_WEIGHT;

  return `rgb(${Math.round(fr * w + br * (1 - w))}, ${Math.round(
    fgG * w + bg * (1 - w)
  )}, ${Math.round(fb * w + bb * (1 - w))})`;
};

const clipRectOf = (
  node: Element,
  drawing: Element,
  origin: DOMRect,
  scaleX: number,
  scaleY: number
): BoardBox | null => {
  let clip: BoardBox | null = null;

  for (
    let element: Element | null = node;
    element && element !== drawing.parentElement;
    element = element.parentElement
  ) {
    const raw = element.getAttribute('clip-path');
    const match = raw && /^url\(\s*#([^)\s]+)\s*\)$/u.exec(raw);

    if (!match) continue;

    const svg = element.closest('svg');

    if (!svg || svg.getAttribute('viewBox')) continue;

    const clipPath = Array.from(svg.querySelectorAll('clipPath')).find(
      (candidate) => candidate.getAttribute('id') === match[1]
    );
    const rect = clipPath?.querySelector('rect');

    if (!rect) continue;

    const rx = Number(rect.getAttribute('x') ?? 0);
    const ry = Number(rect.getAttribute('y') ?? 0);
    const rw = Number(rect.getAttribute('width') ?? 0);
    const rh = Number(rect.getAttribute('height') ?? 0);

    if (!Number.isFinite(rx + ry + rw + rh)) continue;

    const svgRect = svg.getBoundingClientRect();
    const next: BoardBox = {
      height: rh,
      width: rw,
      x: (svgRect.left - origin.left) / scaleX + rx,
      y: (svgRect.top - origin.top) / scaleY + ry,
    };

    if (!clip) {
      clip = next;
    } else {
      const left = Math.max(clip.x, next.x);
      const top = Math.max(clip.y, next.y);
      const right = Math.min(clip.x + clip.width, next.x + next.width);
      const bottom = Math.min(clip.y + clip.height, next.y + next.height);

      clip = {
        height: Math.max(0, bottom - top),
        width: Math.max(0, right - left),
        x: left,
        y: top,
      };
    }
  }

  return clip;
};

const paintedIn = (
  drawing: Element,
  origin: DOMRect,
  scaleX: number,
  scaleY: number
): BoardBox[] =>
  [drawing, ...drawing.querySelectorAll('*')].flatMap((node) => {
    if (node.closest('defs')) return [];

    const { height, left, top, width } = node.getBoundingClientRect();

    if (width <= 0 && height <= 0) return [];

    const box: BoardBox = {
      height: height / scaleY,
      width: width / scaleX,
      x: (left - origin.left) / scaleX,
      y: (top - origin.top) / scaleY,
    };
    const clip = clipRectOf(node, drawing, origin, scaleX, scaleY);

    if (!clip) return [box];

    const clippedLeft = Math.max(box.x, clip.x);
    const clippedTop = Math.max(box.y, clip.y);
    const clippedRight = Math.min(box.x + box.width, clip.x + clip.width);
    const clippedBottom = Math.min(box.y + box.height, clip.y + clip.height);
    const clippedWidth = Math.max(0, clippedRight - clippedLeft);
    const clippedHeight = Math.max(0, clippedBottom - clippedTop);

    return clippedWidth > 0 || clippedHeight > 0
      ? [
          {
            height: clippedHeight,
            width: clippedWidth,
            x: clippedLeft,
            y: clippedTop,
          },
        ]
      : [];
  });

const edgesOf = (boxes: readonly BoardBox[]) => {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const { height, width, x, y } of boxes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }

  return { bottom, left, right, top };
};

const rectAt = (document: Document, box: BoardBox, fill: string) => {
  const rect = document.createElementNS(SVG_NS, 'rect');

  rect.setAttribute('fill', fill);
  rect.setAttribute('height', String(box.height));
  rect.setAttribute('width', String(box.width));
  rect.setAttribute('x', String(box.x));
  rect.setAttribute('y', String(box.y));

  return rect;
};

const sourceOf = (image: Element) =>
  image.localName === 'img' ? 'src' : 'href';

const inSixes = async (tasks: ReadonlyArray<() => Promise<void>>) => {
  const queue = [...tasks];

  await Promise.all(
    Array.from({ length: FETCHES }, async () => {
      for (let task = queue.shift(); task; task = queue.shift()) {
        await task();
      }
    })
  );
};

const fetched = async (url: string) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_LIMIT_MS),
  });

  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);

  return response.blob();
};

const dataUrlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();

    reader.addEventListener('load', () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('The file did not read as a data URL.'))
    );
    reader.addEventListener('error', () =>
      reject(reader.error ?? new Error('The file did not read.'))
    );
    reader.readAsDataURL(blob);
  });

const decodedDataUrl = async (
  document: Document,
  blob: Blob,
  size: BoardSize,
  scale: number | null
) => {
  const url = URL.createObjectURL(blob);

  try {
    const image = document.createElement('img');

    image.src = url;
    await image.decode();

    const { naturalHeight, naturalWidth } = image;
    const fit =
      scale === null
        ? 1
        : scale *
          Math.max(size.width / naturalWidth, size.height / naturalHeight);
    const canvas = document.createElement('canvas');
    const paint = fit > 0 && fit < 1 ? canvas.getContext('2d') : null;

    if (!paint) return await dataUrlOf(blob);

    canvas.height = Math.max(1, Math.round(naturalHeight * fit));
    canvas.width = Math.max(1, Math.round(naturalWidth * fit));
    paint.drawImage(image, 0, 0, canvas.width, canvas.height);

    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
};

const grayOf = (
  document: Document,
  image: HTMLElement | SVGElement,
  undrawnFill: string
) => {
  if (image.namespaceURI === SVG_NS) {
    const rect = document.createElementNS(SVG_NS, 'rect');

    for (const name of ['height', 'width', 'x', 'y']) {
      const value = image.getAttribute(name);

      if (value !== null) rect.setAttribute(name, value);
    }
    rect.setAttribute('fill', undrawnFill);

    return rect;
  }

  const box = document.createElement('span');

  box.style.cssText = image.style.cssText;
  box.style.backgroundColor = undrawnFill;
  box.style.display ||= 'inline-block';

  return box;
};

const pngSizeOf = (width: number, height: number) => {
  const scale = Math.min(
    PNG_SCALE,
    PNG_SIDE / width,
    PNG_SIDE / height,
    Math.sqrt(PNG_AREA / (width * height))
  );

  return {
    height: Math.max(1, Math.floor(height * scale)),
    scale,
    width: Math.max(1, Math.floor(width * scale)),
  };
};

const isWebKit = (document: Document) => {
  const ua = document.defaultView?.navigator?.userAgent ?? '';

  return (
    /AppleWebKit/iu.test(ua) && !/Chrome|Chromium|Edg|CriOS|FxiOS/iu.test(ua)
  );
};

const pngBlobFromDataUrl = (dataUrl: string) => {
  const prefix = 'data:image/png;base64,';

  if (!dataUrl.startsWith(prefix)) return null;

  const binary = atob(dataUrl.slice(prefix.length));
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return new Blob([bytes], { type: 'image/png' });
};

const pngOf = async (
  document: Document,
  svg: string,
  { height, width }: Readonly<{ height: number; width: number }>,
  { waitForFonts }: Readonly<{ waitForFonts: boolean }>
) => {
  const image = document.createElement('img');
  let fallback: string | undefined;

  try {
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode().catch(() => {
      fallback = URL.createObjectURL(
        new Blob([svg], { type: 'image/svg+xml' })
      );
      image.src = fallback;

      return image.decode();
    });
    if (waitForFonts && isWebKit(document)) {
      // WebKit applies an SVG image's embedded fonts some time after decode()
      // resolves, so the canvas waits before it draws.
      await new Promise((resolve) => {
        setTimeout(resolve, FONT_WAIT_MS);
      });
    }

    const canvas = document.createElement('canvas');

    canvas.height = height;
    canvas.width = width;

    const paint = canvas.getContext('2d');

    if (!paint) throw new Error('The browser gave no 2D canvas for the PNG.');

    paint.drawImage(image, 0, 0, width, height);

    // Blink's canvas.toBlob() queues large PNG encodes onto main-thread idle
    // tasks, stalling ~6.7s when a tab lacks BeginMainFrame idle periods.
    const encoded =
      typeof canvas.toDataURL === 'function'
        ? pngBlobFromDataUrl(canvas.toDataURL('image/png'))
        : null;

    if (encoded) return encoded;

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error('The PNG did not encode.')),
        'image/png'
      );
    });
  } finally {
    if (fallback) URL.revokeObjectURL(fallback);
  }
};

// WebKit paints positioned HTML inside a foreignObject from the picture's
// origin, past every x, y and transform of the svg around it, unless a fixed
// box inside the foreignObject holds that HTML.
const pin = (document: Document, object: Element) => {
  const box = document.createElement('div');
  const size = (name: 'height' | 'width') => {
    const value = Number(object.getAttribute(name));

    return Number.isFinite(value) && value > 0 ? `${value}px` : '100%';
  };

  box.style.cssText = `position: fixed; left: 0px; top: 0px; width: ${size('width')}; height: ${size('height')};`;
  box.append(...object.childNodes);
  object.append(box);
};

const groupOf = (
  document: Document,
  { box, drawing, id }: Drawing,
  labels: ReadonlyMap<Element, BoardSize>,
  offsets: ReadonlyMap<Element, Readonly<{ left: number; top: number }>>,
  undrawnFill: string
) => {
  const group = document.createElementNS(SVG_NS, 'g');

  group.setAttribute('data-board-picture', id);
  if (!drawing) {
    group.append(rectAt(document, box, undrawnFill));

    return group;
  }
  for (const svg of drawing.querySelectorAll<SVGSVGElement>(':scope > svg')) {
    svg.setAttribute('x', String(box.x + (offsets.get(svg)?.left ?? 0)));
    svg.setAttribute('y', String(box.y + (offsets.get(svg)?.top ?? 0)));
    group.append(svg);
  }

  const label = drawing.querySelector<HTMLElement>(
    ':scope > [data-board-arrow-label]'
  );

  if (label) {
    const object = document.createElementNS(SVG_NS, 'foreignObject');
    const size = labels.get(label);
    const height = Math.max(1, Math.ceil(size?.height ?? 0));
    const width = Math.max(1, Math.ceil(size?.width ?? 0));

    object.setAttribute('height', String(height));
    object.setAttribute('overflow', 'visible');
    object.setAttribute('width', String(width));
    object.setAttribute(
      'x',
      String(box.x + (offsets.get(label)?.left ?? 0) - width / 2)
    );
    object.setAttribute(
      'y',
      String(box.y + (offsets.get(label)?.top ?? 0) - height / 2)
    );
    object.append(label);
    group.append(object);
  }
  for (const object of group.querySelectorAll('foreignObject')) {
    pin(document, object);
  }

  return group;
};

const OFF_PAGE = 'The board is not on the page.';
const CSS_TOKEN =
  /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\\.?|[(),;]|[^"'\\(),;]+/gsu;
const URL_SOURCE =
  /^url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|((?:[^"'()\s\\]|\\.)*))\s*\)/isu;

const splitTopLevel = (text: string, separator: ',' | ';') => {
  const parts = [''];
  let depth = 0;

  for (const [token] of text.matchAll(CSS_TOKEN)) {
    if (token === '(') depth += 1;
    if (token === ')') depth = Math.max(0, depth - 1);
    if (token === separator && depth === 0) parts.push('');
    else parts[parts.length - 1] += token;
  }

  return parts;
};

const inlinedFace = async (face: string, base: string) => {
  const open = face.indexOf('{') + 1;
  const close = face.lastIndexOf('}');
  const declarations = splitTopLevel(face.slice(open, close), ';');
  const at = declarations.findIndex((declaration) =>
    /^\s*src\s*:/iu.test(declaration)
  );

  if (at === -1) return { css: face, missing: false };

  const colon = declarations[at].indexOf(':') + 1;
  const kept: string[] = [];
  let urls = 0;
  let loaded = 0;

  // A face's src is a priority list, and a browser uses the first source it
  // can load, which need not be the first one that downloads.
  for (const source of splitTopLevel(declarations[at].slice(colon), ',')) {
    const written = source.trim();
    const url = URL_SOURCE.exec(written);

    if (!url) {
      if (written) kept.push(written);
      continue;
    }
    urls += 1;
    try {
      const href = (url[1] ?? url[2] ?? url[3] ?? '').replaceAll(
        /\\(.)/gsu,
        '$1'
      );
      const inlined = /^data:/iu.test(href)
        ? href
        : await dataUrlOf(await fetched(new URL(href, base).href));

      kept.push(
        `url("${inlined.replaceAll(/["\\]/gu, '\\$&')}")${written.slice(url[0].length)}`
      );
      loaded += 1;
    } catch {
      continue;
    }
  }
  if (urls === 0) return { css: face, missing: false };
  declarations[at] = `${declarations[at].slice(0, colon)} ${kept.join(', ')}`;

  return {
    css:
      kept.length === 0
        ? ''
        : `${face.slice(0, open)}${declarations.join(';')}${face.slice(close)}`,
    missing: loaded === 0,
  };
};

const pageUrlOf = (href: string, base: string) =>
  URL.canParse(href, base) ? new URL(href, base) : null;

const pixelsOf = (value: string) => {
  const number = Number.parseFloat(value);

  return Number.isFinite(number) ? number : 0;
};

const SCALE_PROBE_PX = 1000;
const EMPTY_BOX: BoardBox = { height: 0, width: 0, x: 0, y: 0 };

const scaleProbeOf = (document: Document) => {
  const probe = document.createElement('div');

  probe.setAttribute(
    'style',
    `position: absolute; left: 0px; top: 0px; box-sizing: border-box; border: 0px; margin: 0px; padding: 0px; width: ${SCALE_PROBE_PX}px; height: ${SCALE_PROBE_PX}px; pointer-events: none; visibility: hidden;`
  );

  return probe;
};

const ownTextOf = (drawing: Element, root: string): Element | null => {
  for (const candidate of drawing.querySelectorAll('[data-board-text]')) {
    const rootEl = candidate.closest('[data-editor-root]');
    const ancestorRoot =
      rootEl && drawing.contains(rootEl)
        ? (rootEl.getAttribute('data-editor-root') ?? undefined)
        : undefined;

    if (
      candidate.closest('[data-board-picture]') === drawing &&
      (ancestorRoot === undefined || ancestorRoot === root)
    ) {
      return candidate;
    }
  }

  return null;
};

const measuredTextSize = (
  drawing: Element,
  root: string,
  scaleX: number,
  scaleY: number
): BoardSize | null => {
  const text = ownTextOf(drawing, root);

  if (!text) return null;

  const rect = text.getBoundingClientRect();
  const contentHeight = rect.height / scaleY;
  const contentWidth = rect.width / scaleX;

  if (!Number.isFinite(contentHeight) || !Number.isFinite(contentWidth)) {
    return null;
  }

  const card = text.parentElement;
  const viewWindow = card?.ownerDocument.defaultView ?? globalThis;
  const style = card ? viewWindow.getComputedStyle(card) : null;
  const verticalChrome = style
    ? pixelsOf(style.paddingTop) +
      pixelsOf(style.paddingBottom) +
      pixelsOf(style.borderTopWidth) +
      pixelsOf(style.borderBottomWidth)
    : 0;
  const horizontalChrome = style
    ? pixelsOf(style.paddingLeft) +
      pixelsOf(style.paddingRight) +
      pixelsOf(style.borderLeftWidth) +
      pixelsOf(style.borderRightWidth)
    : 0;

  return {
    height: contentHeight + verticalChrome,
    width: contentWidth + horizontalChrome,
  };
};

export const drawBoardPicture = async (
  view: Pick<BoardView, 'pictureSource'>,
  selected: readonly string[],
  format: BoardPictureOptions['format'],
  kit: readonly BasePluginInput[]
): Promise<BoardPicture | null> => {
  const { renderToStaticMarkup } = await loadStaticRenderer();
  const source = view.pictureSource(selected);

  if (!source) throw new Error(OFF_PAGE);

  const { editor, host, ids, projection, root } = source;
  const picture = createView(editor, {
    readOnly: true,
    ...(projection ? { projection } : {}),
  });
  const shapes = createView(picture, { root });
  const presentation = compilePlugins(kit);
  const missing = new Map<string, Set<string>>();
  const types = boardTypesOf(picture);
  const arrowType = types.arrow();
  const noteType = types.note();
  const textType = types.text();
  const document = host.ownerDocument;
  const { baseURI } = document;
  const nodesById = new Map<string, EditorElement>();
  const storedBoxes = new Map<string, BoardBox>();
  const storedBoxOf = (id: string): BoardBox => {
    const cached = storedBoxes.get(id);

    if (cached) return cached;

    const entry = boardShape(picture, id);
    let box = EMPTY_BOX;

    if (entry?.kind === 'arrow') {
      const ends = boardArrowEnds(picture, id);

      if (ends) box = spanOf(ends);
    } else if (entry) {
      box = { ...entry.place, ...entry.size };
    }

    storedBoxes.set(id, box);

    return box;
  };
  const renderPass = () => {
    const data = renderToStaticMarkup(
      <PictureShapes kit={kit} root={root} shapes={shapes} />
    );
    const template = document.createElement('template');

    template.innerHTML = data;

    const kept = new Set<string>(
      JSON.parse(
        template.content
          .querySelector('[data-board-picture-shapes]')
          ?.getAttribute('data-board-picture-shapes') ?? '[]'
      )
    );
    const shown = new Map(
      [...template.content.querySelectorAll('[data-board-picture]')].flatMap(
        (node) => {
          const id = node.getAttribute('data-board-picture');
          const parentPicture = node.parentElement?.closest(
            '[data-board-picture]'
          );

          return id === null || parentPicture !== null
            ? []
            : [[id, node] as const];
        }
      )
    );
    const passWarnings: BoardPictureWarning[] = [];
    const passDrawings: Drawing[] = [];

    for (const id of ids) {
      if (!kept.has(id)) continue;

      const drawing = shown.get(id);

      if (drawing) {
        if (inOrUnder(drawing, '[data-board-image-unreadable]')) {
          passWarnings.push({ code: 'image-unreadable', shapeId: id });
        }
        passDrawings.push({ box: boxIn(drawing), drawing, id });
      } else {
        passWarnings.push({ code: 'shape-undrawn', shapeId: id });
        passDrawings.push({ box: storedBoxOf(id), drawing: null, id });
      }
    }

    return { drawings: passDrawings, shown, warnings: passWarnings };
  };

  const firstPass = renderPass();
  const { shown } = firstPass;
  let { drawings, warnings } = firstPass;

  if (drawings.length === 0) return null;

  for (const node of childrenGet(shapes)) {
    if (!isElementNode(node)) continue;

    const id = shapeIdOf(node);

    if (id) nodesById.set(id, node);
  }

  const editorComponents = facet(editor, componentFacet);
  const presComponents = presentation.getFacet(componentFacet);
  for (const [key] of editorComponents) {
    if (presComponents.has(key)) continue;
    const type = pluginElementType(editor, key) ?? key;
    missing.set(type, new Set(['node']));
  }
  const editorSlots = facet(editor, slotFacet);
  const presSlots = presentation.getFacet(slotFacet);
  for (const name of ['afterNodeChildren', 'wrapNodeChildren']) {
    for (const slot of editorSlots.get(name) ?? []) {
      if (
        !presSlots.get(name)?.some((peer) => peer.pluginKey === slot.pluginKey)
      ) {
        missing.set(slot.pluginKey, new Set(['slots']));
      }
    }
  }

  const drawnIds = new Set(drawings.map(({ id }) => id));
  const measureCandidates = new Map<
    string,
    Readonly<{ autoWidth: boolean; drawing: Element; storedSize: BoardSize }>
  >();
  const extraTargets: Element[] = [];
  const considerText = (id: string, drawing: Element, extra: boolean) => {
    if (measureCandidates.has(id)) return;

    const node = nodesById.get(id);

    if (
      !node ||
      (node.type !== noteType &&
        (textType === undefined || node.type !== textType))
    ) {
      return;
    }

    const box = boxIn(drawing);
    const storedSize = isBoardSize(node.size)
      ? node.size
      : { height: box.height, width: box.width };

    measureCandidates.set(id, {
      autoWidth: isAutoSizeBoardText(node, textType),
      drawing,
      storedSize,
    });
    if (extra) extraTargets.push(drawing);
  };

  for (const { drawing, id } of drawings) {
    if (!drawing) continue;

    const node = nodesById.get(id);

    if (!node) continue;

    const arrow = arrowEndsOf(node, arrowType);

    if (arrow) {
      for (const end of [arrow.start, arrow.end]) {
        if (!isBoundArrowEnd(end) || drawnIds.has(end.shape)) continue;

        const targetDrawing = shown.get(end.shape);

        if (targetDrawing) considerText(end.shape, targetDrawing, true);
      }
    } else {
      considerText(id, drawing, false);
    }
  }

  const srgb = srgbOf(document);
  const { background, edges, images, labels, placed, styles, undrawnFill } =
    (() => {
      let frame = pictureFrameOf(document);
      const probe = scaleProbeOf(document);

      try {
        host.append(probe);
        const probed = probe.getBoundingClientRect();
        const scaleX =
          Number.isFinite(probed.width) && probed.width > 0
            ? probed.width / SCALE_PROBE_PX
            : 1;
        const scaleY =
          Number.isFinite(probed.height) && probed.height > 0
            ? probed.height / SCALE_PROBE_PX
            : 1;

        probe.remove();
        host.append(
          ...drawings.flatMap(({ drawing }) => drawing ?? []),
          frame,
          ...extraTargets
        );

        const grownSizes = new Map<string, BoardPictureMeasuredSize>();

        for (const [
          id,
          { autoWidth, drawing, storedSize },
        ] of measureCandidates) {
          const measured = measuredTextSize(drawing, root, scaleX, scaleY);

          if (!measured) continue;

          const height =
            measured.height > storedSize.height ? measured.height : undefined;
          const width =
            autoWidth && measured.width > storedSize.width
              ? Math.ceil(measured.width)
              : undefined;

          if (height !== undefined || width !== undefined) {
            grownSizes.set(id, {
              ...(height !== undefined ? { height } : {}),
              ...(width !== undefined ? { width } : {}),
            });
          }
        }

        if (grownSizes.size > 0) {
          host.replaceChildren();
          bindBoardPictureHeights(shapes, grownSizes);
          ({ drawings, warnings } = renderPass());
          frame = pictureFrameOf(document);
          host.append(
            ...drawings.flatMap(({ drawing }) => drawing ?? []),
            frame
          );
        } else {
          for (const extra of extraTargets) extra.remove();
        }

        if (
          [...missing].some(([name, features]) => {
            const cls = name ? `editor-${name}` : undefined;

            return drawings.some(
              ({ drawing }) =>
                drawing &&
                (features.has('slots') ||
                  (cls && inOrUnder(drawing, `.${CSS.escape(cls)}`)) ||
                  inOrUnder(drawing, `[data-node-type="${CSS.escape(name)}"]`))
            );
          })
        ) {
          warnings.push({ code: 'content-undrawn' });
        }

        const elements = drawings.flatMap(({ drawing }) => [
          ...(drawing?.querySelectorAll<HTMLElement | SVGElement>(
            ':scope > svg, :scope > [data-board-arrow-label]'
          ) ?? []),
        ]);
        const origin = host.getBoundingClientRect();
        const resolvedBackground = backgroundOf(host, srgb);

        return {
          background: resolvedBackground.css,
          edges: edgesOf(
            drawings.flatMap(({ box, drawing }) => [
              box,
              ...(drawing ? paintedIn(drawing, origin, scaleX, scaleY) : []),
            ])
          ),
          images: elements.flatMap((drawn) =>
            [...drawn.querySelectorAll<HTMLElement | SVGElement>('image, img')]
              .filter((image) => image.getAttribute(sourceOf(image)))
              .map((image) => {
                const rect = image.getBoundingClientRect();

                return {
                  id:
                    image
                      .closest('[data-board-picture]')
                      ?.getAttribute('data-board-picture') ?? '',
                  image,
                  size: {
                    height: rect.height / scaleY,
                    width: rect.width / scaleX,
                  },
                };
              })
          ),
          labels: new Map(
            elements
              .filter((element) =>
                element.hasAttribute('data-board-arrow-label')
              )
              .map((label) => {
                const rect = label.getBoundingClientRect();

                return [
                  label,
                  { height: rect.height / scaleY, width: rect.width / scaleX },
                ] as const;
              })
          ),
          placed: elements,
          styles: readPictureStyles(frame, host, elements),
          undrawnFill: undrawnFillOf(host, resolvedBackground.rgb, srgb),
        };
      } finally {
        host.replaceChildren();
      }
    })();
  // A node removed from the editor stays watched until its observer's next
  // delivery, so the attribute removal and the styles wait for that delivery.
  // The reads came first because a page style sheet can match the editor's
  // attributes.
  await Promise.resolve();

  for (const { drawing } of drawings) {
    if (drawing) stripEditor(drawing);
  }
  for (const link of placed.flatMap((drawn) => [
    ...drawn.querySelectorAll('a[href]'),
  ])) {
    const url = pageUrlOf(link.getAttribute('href') ?? '', baseURI);

    if (url) link.setAttribute('href', url.href);
  }

  const nonce = Math.random().toString(36).slice(2, 10);
  const rules = styles.write(srgb, nonce);

  const left = Math.floor(edges.left - PADDING);
  const top = Math.floor(edges.top - PADDING);
  const width = Math.max(1, Math.ceil(edges.right + PADDING) - left);
  const height = Math.max(1, Math.ceil(edges.bottom + PADDING) - top);
  const png = format === 'png' ? pngSizeOf(width, height) : null;
  const css: string[] = [];
  let fontMissing = false;

  await inSixes([
    ...images.map(({ id, image, size }) => async () => {
      const name = sourceOf(image);
      const href = image.getAttribute(name) ?? '';

      try {
        const blob = await fetched(new URL(href, baseURI).href);

        image.setAttribute(
          name,
          await decodedDataUrl(document, blob, size, png?.scale ?? null)
        );
      } catch {
        const link = pageUrlOf(href, baseURI);

        warnings.push({ code: 'image-unreadable', shapeId: id });
        if (!png && link && /^https?:$/u.test(link.protocol)) {
          image.setAttribute(name, link.href);
        } else {
          image.replaceWith(grayOf(document, image, undrawnFill));
        }
      }
    }),
    ...styles.faces.map(({ base, css: face }, at) => async () => {
      const inlined = await inlinedFace(face, base);

      if (inlined.missing) fontMissing = true;
      css[at] = inlined.css;
    }),
  ]);
  if (fontMissing) warnings.push({ code: 'font-missing' });

  const svg = document.createElementNS(SVG_NS, 'svg');
  const sheet = document.createElementNS(SVG_NS, 'style');

  sheet.textContent = pictureSheetOf(nonce, css, rules);
  svg.setAttribute(PICTURE_ROOT, nonce);
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `${left} ${top} ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.append(
    sheet,
    rectAt(document, { height, width, x: left, y: top }, background),
    ...drawings.map((drawing) =>
      groupOf(document, drawing, labels, styles.offsets, undrawnFill)
    )
  );

  const text = new XMLSerializer().serializeToString(svg);

  if (png && png.scale < PNG_SCALE) warnings.push({ code: 'downscaled' });

  const blob = png
    ? await pngOf(document, text, png, {
        waitForFonts: css.some(Boolean),
      })
    : new Blob([text], { type: 'image/svg+xml' });

  if (host.isConnected) {
    return {
      blob,
      height: png?.height ?? height,
      warnings,
      width: png?.width ?? width,
    };
  }

  throw new Error(OFF_PAGE);
};
