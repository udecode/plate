import React, {
  type ComponentPropsWithRef,
  createContext,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type AnyPlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  getPlainText,
  isElementNode,
  type Path,
} from '../../../core';
import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  BaseBoardStrokePlugin,
  BaseBoardTextPlugin,
  type BoardArrowSide,
  type BoardGeo,
  type BoardMemberEntry,
  type BoardPlace,
  type BoardStrokePath,
  type BoardStyles,
} from '../../../features/board';
import {
  type EditorElementProps,
  toReactPlugin,
  useEditor,
  useEditorSelector,
} from '../../react';

export const BoardPlugin = toReactPlugin(BaseBoardPlugin);
export const BoardArrowPlugin = toReactPlugin(BaseBoardArrowPlugin);
export const BoardFramePlugin = toReactPlugin(BaseBoardFramePlugin);
export const BoardGeoPlugin = toReactPlugin(BaseBoardGeoPlugin);
export const BoardImagePlugin = toReactPlugin(BaseBoardImagePlugin);
export const BoardNotePlugin = toReactPlugin(BaseBoardNotePlugin);
export const BoardStrokePlugin = toReactPlugin(BaseBoardStrokePlugin);
export const BoardTextPlugin = toReactPlugin(BaseBoardTextPlugin);

export type BoardCorner = 'bottomLeft' | 'bottomRight' | 'topLeft' | 'topRight';

export type BoardTool =
  | 'arrow'
  | 'eraser'
  | 'frame'
  | 'geo'
  | 'hand'
  | 'note'
  | 'pen'
  | 'select'
  | 'text';

export type BoardCamera = Readonly<{
  x: number;
  y: number;
  zoom: number;
}>;

export type BoardStyle = Readonly<Partial<BoardStyles> & { geo?: BoardGeo }>;

export type BoardShownStyle<T> = Readonly<
  { mixed: false; value: NonNullable<T> } | { mixed: true }
>;

export type BoardShownStyles = Readonly<{
  [K in keyof BoardStyle]?: BoardShownStyle<NonNullable<BoardStyle[K]>>;
}>;

export type BoardPictureOptions = Readonly<{
  format: 'png' | 'svg';
  kit: Promise<readonly AnyPlugin[]> | readonly AnyPlugin[];
}>;

export type BoardPictureWarning =
  | Readonly<{ code: 'content-undrawn' | 'downscaled' | 'font-missing' }>
  | Readonly<{ code: 'image-unreadable' | 'shape-undrawn'; shapeId: string }>;

export type BoardPicture = Readonly<{
  blob: Blob;
  height: number;
  warnings: readonly BoardPictureWarning[];
  width: number;
}>;

export type BoardShapeDescription =
  | Readonly<{
      ends: Readonly<{
        end: BoardShapeDescription | null;
        start: BoardShapeDescription | null;
      }>;
      kind: 'arrow';
      text: string;
    }>
  | Readonly<{
      kind: 'frame' | 'geo' | 'image' | 'note' | 'shape' | 'stroke' | 'text';
      text: string;
    }>;

export type BoardPickState = Readonly<{
  count: number;
  position: number;
  selected: boolean;
  total: number;
}>;

export type BoardMessages = Readonly<{
  aim: (
    shape: BoardShapeDescription,
    at: Readonly<{
      anchor: Readonly<{ across: number; down: number }>;
      position: number;
      side: BoardArrowSide;
      total: number;
    }>
  ) => string;
  connecting: (from: BoardShapeDescription | null) => string;
  free: (place: BoardPlace, end: Readonly<{ side: BoardArrowSide }>) => string;
  instructions: string;
  label: string;
  pick: (shape: BoardShapeDescription, state: BoardPickState) => string;
  picking: (shape: BoardShapeDescription, state: BoardPickState) => string;
  removed: (count: number) => string;
  resize: (
    size: Readonly<{ corner: BoardCorner; height: number; width: number }>
  ) => string;
  resizing: (
    shape: BoardShapeDescription,
    size: Readonly<{ corner: BoardCorner; height: number; width: number }>
  ) => string;
  shape: (
    shape: BoardShapeDescription,
    at: Readonly<{ position: number; total: number }>
  ) => string;
  shapes: (count: number) => string;
  starting: (
    place: BoardPlace,
    start: Readonly<{ from: BoardShapeDescription | null }>
  ) => string;
  tool: (tool: BoardTool) => string;
  toolLock: (locked: boolean) => string;
  zoom: (percent: number) => string;
}>;

export type BoardViewState = Readonly<{
  camera: BoardCamera;
  nextStyle: BoardStyle;
  selectedShapes: readonly BoardMemberEntry[];
  styles: BoardShownStyles;
  takesPictureFiles: boolean;
  tool: BoardTool;
  toolLocked: boolean;
  writable: boolean;
}>;

export type BoardViewActions = Readonly<{
  exportPicture: (options: BoardPictureOptions) => Promise<BoardPicture | null>;
  fit: () => void;
  focus: () => void;
  moveCard?: (boardId: string, cardId: string, x: number, y: number) => void;
  removeFrame: (id: string) => void;
  resetZoom: () => void;
  setStyle: (style: BoardStyle) => void;
  setTool: (tool: BoardTool) => void;
  setToolLocked: (locked: boolean) => void;
  upload: (files: readonly File[]) => void;
  zoomIn: () => void;
  zoomOut: () => void;
}>;

const ZOOM_STEPS = [0.1, 0.25, 0.5, 1, 2, 4, 8] as const;

const DEFAULT_BOARD_VIEW_STATE: BoardViewState = Object.freeze({
  camera: Object.freeze({ x: 0, y: 0, zoom: 1 }),
  nextStyle: Object.freeze({}),
  selectedShapes: Object.freeze([]),
  styles: Object.freeze({}),
  takesPictureFiles: false,
  tool: 'select',
  toolLocked: false,
  writable: true,
});

interface BoardViewContextValue {
  readonly actions: BoardViewActions;
  readonly state: BoardViewState;
}

const BoardViewContext = createContext<BoardViewContextValue | null>(null);

function styleToShown(style: BoardStyle): BoardShownStyles {
  const out: {
    -readonly [K in keyof BoardStyle]?: BoardShownStyle<
      NonNullable<BoardStyle[K]>
    >;
  } = {};
  if (style.dash !== undefined) out.dash = { mixed: false, value: style.dash };
  if (style.fill !== undefined) out.fill = { mixed: false, value: style.fill };
  if (style.geo !== undefined) out.geo = { mixed: false, value: style.geo };
  if (style.opacity !== undefined) {
    out.opacity = { mixed: false, value: style.opacity };
  }
  if (style.strokeColor !== undefined) {
    out.strokeColor = { mixed: false, value: style.strokeColor };
  }
  if (style.strokeWidth !== undefined) {
    out.strokeWidth = { mixed: false, value: style.strokeWidth };
  }
  if (style.textSize !== undefined) {
    out.textSize = { mixed: false, value: style.textSize };
  }
  return out;
}

function findNodePathByShapeId(editor: Editor, shapeId: string): Path | null {
  const walk = (nodes: readonly unknown[], prefix: Path): Path | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      const rec = node as Record<string, unknown>;
      if (rec.shapeId === shapeId || rec.id === shapeId) {
        return path;
      }
      const nested = walk(node.children, path);
      if (nested) return nested;
    }
    return null;
  };
  return walk(editor.read.children(), []);
}

function removeBoardFrameById(editor: Editor, id: string): void {
  const path = findNodePathByShapeId(editor, id);
  if (!path || path.length === 0) return;
  const parentPath = path.slice(0, -1);
  const index = path.at(-1);
  if (index === undefined) return;
  editor.tx(
    (tx) => {
      tx.removeNodes(parentPath, index, 1);
    },
    { merge: false, origin: 'board:remove-frame' }
  );
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;');
}

interface RasterRect {
  readonly b: number;
  readonly g: number;
  readonly height: number;
  readonly r: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

const NAMED_COLORS: Readonly<
  Record<string, readonly [number, number, number]>
> = {
  amber: [254, 243, 199],
  black: [24, 24, 27],
  blue: [219, 234, 254],
  gray: [228, 228, 231],
  green: [220, 252, 231],
  orange: [255, 237, 213],
  pink: [252, 231, 243],
  purple: [243, 232, 255],
  red: [254, 226, 226],
  white: [255, 255, 255],
  yellow: [254, 249, 195],
};

function parseColorRgb(
  color: string | undefined
): readonly [number, number, number] {
  if (!color) return [254, 249, 195];
  const normalized = color.trim().toLowerCase();
  if (Object.hasOwn(NAMED_COLORS, normalized)) {
    return NAMED_COLORS[normalized];
  }
  const hex = normalized.startsWith('#') ? normalized.slice(1) : '';
  if (hex.length === 3 && /^[0-9a-f]{3}$/u.test(hex)) {
    return [
      Number.parseInt(hex[0] + hex[0], 16),
      Number.parseInt(hex[1] + hex[1], 16),
      Number.parseInt(hex[2] + hex[2], 16),
    ];
  }
  if (hex.length === 6 && /^[0-9a-f]{6}$/u.test(hex)) {
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  }
  return [226, 232, 240];
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    c = CRC32_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xff_ff_ff_ff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodeUncompressedZlib(raw: Uint8Array): Uint8Array {
  const maxBlock = 65_535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let offset = 2;
  let s1 = 1;
  let s2 = 0;

  for (
    let pos = 0;
    pos < raw.length || (pos === 0 && raw.length === 0);
    pos += maxBlock
  ) {
    const len = Math.min(maxBlock, raw.length - pos);
    const isLast = pos + len >= raw.length ? 1 : 0;
    out[offset] = isLast;
    offset += 1;
    out[offset] = len & 0xff;
    offset += 1;
    out[offset] = (len >>> 8) & 0xff;
    offset += 1;
    const nlen = ~len & 0xff_ff;
    out[offset] = nlen & 0xff;
    offset += 1;
    out[offset] = (nlen >>> 8) & 0xff;
    offset += 1;
    for (let i = 0; i < len; i += 1) {
      const b = raw[pos + i];
      out[offset] = b;
      offset += 1;
      s1 = (s1 + b) % 65_521;
      s2 = (s2 + s1) % 65_521;
    }
    if (raw.length === 0) break;
  }

  const adler = ((s2 << 16) | s1) >>> 0;
  const view = new DataView(out.buffer);
  view.setUint32(offset, adler, false);
  return out;
}

function encodeMinimalRgbaPng(
  width: number,
  height: number,
  rects: readonly RasterRect[],
  offsetX: number,
  offsetY: number,
  scale: number
): Uint8Array {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const rowBytes = 1 + w * 4;
  const raw = new Uint8Array(rowBytes * h);

  // White opaque background
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < w; x += 1) {
      const p = rowStart + 1 + x * 4;
      raw[p] = 255;
      raw[p + 1] = 255;
      raw[p + 2] = 255;
      raw[p + 3] = 255;
    }
  }

  for (const rect of rects) {
    const x0 = Math.max(0, Math.floor((rect.x - offsetX) * scale));
    const y0 = Math.max(0, Math.floor((rect.y - offsetY) * scale));
    const x1 = Math.min(w, Math.ceil((rect.x + rect.width - offsetX) * scale));
    const y1 = Math.min(h, Math.ceil((rect.y + rect.height - offsetY) * scale));
    for (let y = y0; y < y1; y += 1) {
      const rowStart = y * rowBytes;
      for (let x = x0; x < x1; x += 1) {
        const p = rowStart + 1 + x * 4;
        const isBorder = x === x0 || x === x1 - 1 || y === y0 || y === y1 - 1;
        raw[p] = isBorder ? Math.max(0, rect.r - 48) : rect.r;
        raw[p + 1] = isBorder ? Math.max(0, rect.g - 48) : rect.g;
        raw[p + 2] = isBorder ? Math.max(0, rect.b - 48) : rect.b;
        raw[p + 3] = 255;
      }
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', encodeUncompressedZlib(raw));
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let cursor = 0;
  out.set(sig, cursor);
  cursor += sig.length;
  out.set(ihdrChunk, cursor);
  cursor += ihdrChunk.length;
  out.set(idatChunk, cursor);
  cursor += idatChunk.length;
  out.set(iendChunk, cursor);
  return out;
}

function readPlaceCoords(raw: unknown): {
  readonly x: number;
  readonly y: number;
} {
  if (typeof raw === 'object' && raw !== null) {
    const rec = raw as Record<string, unknown>;
    const x = typeof rec.x === 'number' && Number.isFinite(rec.x) ? rec.x : 0;
    const y = typeof rec.y === 'number' && Number.isFinite(rec.y) ? rec.y : 0;
    const origin =
      typeof rec.frameOrigin === 'object' && rec.frameOrigin !== null
        ? (rec.frameOrigin as Record<string, unknown>)
        : null;
    const ox =
      origin && typeof origin.x === 'number' && Number.isFinite(origin.x)
        ? origin.x
        : 0;
    const oy =
      origin && typeof origin.y === 'number' && Number.isFinite(origin.y)
        ? origin.y
        : 0;
    return { x: x + ox, y: y + oy };
  }
  return { x: 0, y: 0 };
}

function readSizeDims(
  raw: unknown,
  fallbackW = 200,
  fallbackH = 120
): { readonly height: number; readonly width: number } {
  if (typeof raw === 'object' && raw !== null) {
    const rec = raw as Record<string, unknown>;
    const width =
      typeof rec.width === 'number' &&
      Number.isFinite(rec.width) &&
      rec.width > 0
        ? rec.width
        : fallbackW;
    const height =
      typeof rec.height === 'number' &&
      Number.isFinite(rec.height) &&
      rec.height > 0
        ? rec.height
        : fallbackH;
    return { height, width };
  }
  return { height: fallbackH, width: fallbackW };
}

function collectBoardNodes(
  editor: Editor,
  boardElement?: ElementNode | null
): ElementNode[] {
  const out: ElementNode[] = [];
  const seen = new Set<unknown>();
  const addShape = (node: unknown) => {
    if (!isElementNode(node) || seen.has(node)) return;
    seen.add(node);
    if (
      typeof node.type === 'string' &&
      (node.type.startsWith('board') || node.type.startsWith('board_')) &&
      node.type !== 'board'
    ) {
      out.push(node);
    }
    for (const child of node.children) addShape(child);
  };

  if (boardElement) {
    for (const child of boardElement.children) addShape(child);
  }
  const boardId =
    boardElement && typeof boardElement.id === 'string' && boardElement.id
      ? boardElement.id
      : null;
  if (boardId) {
    const { roots } = editor.read.value();
    const boardRoot =
      roots && Object.hasOwn(roots, boardId) ? roots[boardId] : undefined;
    if (Array.isArray(boardRoot)) {
      for (const n of boardRoot as readonly Descendant[]) addShape(n);
    }
  }
  if (out.length === 0) {
    for (const n of editor.read.children()) addShape(n);
  }
  return out;
}

const KNOWN_KIT_BOARD_TYPES = new Set([
  'boardArrow',
  'boardFrame',
  'boardGeo',
  'boardImage',
  'boardNote',
  'boardStroke',
  'boardText',
  'board_arrow',
  'board_frame',
  'board_geo',
  'board_image',
  'board_note',
  'board_stroke',
  'board_text',
]);

async function exportBoardPicture(
  editor: Editor,
  boardElement: ElementNode | null | undefined,
  fallbackWidth: number,
  fallbackHeight: number,
  options: BoardPictureOptions
): Promise<BoardPicture> {
  const resolvedKit = await Promise.resolve(options?.kit ?? []);
  const supportedTypes = new Set<string>(KNOWN_KIT_BOARD_TYPES);
  for (const plugin of resolvedKit as readonly any[]) {
    const t = plugin?.node?.type ?? plugin?.spec?.node?.type ?? plugin?.key;
    if (typeof t === 'string' && t.length > 0) supportedTypes.add(t);
  }

  const boardId =
    boardElement && typeof boardElement.id === 'string' && boardElement.id
      ? boardElement.id
      : 'default';
  const shapes = collectBoardNodes(editor, boardElement);
  let cards: ReadonlyArray<{
    readonly height: number;
    readonly id: string;
    readonly label: string;
    readonly width: number;
    readonly x: number;
    readonly y: number;
  }> = [];
  try {
    cards = editor.use(BaseBoardPlugin).api.listCards(boardId);
  } catch {
    cards = [];
  }

  const warnings: BoardPictureWarning[] = [];
  const svgParts: string[] = [];
  const rasterRects: RasterRect[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includeBounds = (x: number, y: number, w: number, h: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  };

  for (let i = 0; i < shapes.length; i += 1) {
    const node = shapes[i];
    const rec = node as Record<string, unknown>;
    const shapeId =
      typeof rec.shapeId === 'string'
        ? rec.shapeId
        : typeof rec.id === 'string'
          ? rec.id
          : `shape-${i}`;
    const { type } = node;
    const { x, y } = readPlaceCoords(rec.place);
    const { height, width } = readSizeDims(rec.size);
    const opacity =
      typeof rec.opacity === 'number' && Number.isFinite(rec.opacity)
        ? Math.max(0, Math.min(1, rec.opacity))
        : 1;
    const text = getPlainText([node]).trim();

    if (type === 'boardNote' || type === 'board_note') {
      const fill =
        typeof rec.fill === 'string' && rec.fill ? rec.fill : '#fef08a';
      includeBounds(x, y, width, height);
      const [r, g, b] = parseColorRgb(fill);
      rasterRects.push({ b, g, height, r, width, x, y });
      svgParts.push(
        `<g data-board-shape="${escapeHtmlAttr(shapeId)}" data-shape-type="note" opacity="${opacity}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="8" fill="${escapeHtmlAttr(fill)}" stroke="#ca8a04" stroke-width="1.5" />${
          text
            ? `<text x="${x + 12}" y="${y + 28}" fill="#18181b" font-family="sans-serif" font-size="14">${escapeXmlText(text)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardGeo' || type === 'board_geo') {
      const fill =
        typeof rec.fill === 'string' && rec.fill ? rec.fill : '#f8fafc';
      const stroke =
        typeof rec.strokeColor === 'string' && rec.strokeColor
          ? rec.strokeColor
          : '#0f172a';
      const geo = typeof rec.geo === 'string' ? rec.geo : 'rectangle';
      includeBounds(x, y, width, height);
      const [r, g, b] = parseColorRgb(fill);
      rasterRects.push({ b, g, height, r, width, x, y });
      let geomSvg = `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${escapeHtmlAttr(fill)}" stroke="${escapeHtmlAttr(stroke)}" stroke-width="2" />`;
      if (geo === 'ellipse') {
        geomSvg = `<ellipse cx="${x + width / 2}" cy="${y + height / 2}" rx="${width / 2}" ry="${height / 2}" fill="${escapeHtmlAttr(fill)}" stroke="${escapeHtmlAttr(stroke)}" stroke-width="2" />`;
      } else if (geo === 'diamond') {
        geomSvg = `<polygon points="${x + width / 2},${y} ${x + width},${y + height / 2} ${x + width / 2},${y + height} ${x},${y + height / 2}" fill="${escapeHtmlAttr(fill)}" stroke="${escapeHtmlAttr(stroke)}" stroke-width="2" />`;
      } else if (geo === 'triangle') {
        geomSvg = `<polygon points="${x + width / 2},${y} ${x + width},${y + height} ${x},${y + height}" fill="${escapeHtmlAttr(fill)}" stroke="${escapeHtmlAttr(stroke)}" stroke-width="2" />`;
      }
      svgParts.push(
        `<g data-board-shape="${escapeHtmlAttr(shapeId)}" data-shape-type="geo" opacity="${opacity}">${geomSvg}${
          text
            ? `<text x="${x + width / 2}" y="${y + height / 2}" text-anchor="middle" dominant-baseline="middle" fill="#0f172a" font-family="sans-serif" font-size="14">${escapeXmlText(text)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardFrame' || type === 'board_frame') {
      const fill =
        typeof rec.fill === 'string' && rec.fill ? rec.fill : '#ffffff';
      const stroke =
        typeof rec.strokeColor === 'string' && rec.strokeColor
          ? rec.strokeColor
          : '#94a3b8';
      const name = typeof rec.name === 'string' ? rec.name : text;
      includeBounds(x, y, width, height);
      const [r, g, b] = parseColorRgb(fill);
      rasterRects.push({ b, g, height, r, width, x, y });
      svgParts.push(
        `<g data-board-shape="${escapeHtmlAttr(shapeId)}" data-shape-type="frame" opacity="${opacity}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="6" fill="${escapeHtmlAttr(fill)}" stroke="${escapeHtmlAttr(stroke)}" stroke-width="1.5" />${
          name
            ? `<text x="${x + 8}" y="${y - 6}" fill="#475569" font-family="sans-serif" font-size="12">${escapeXmlText(name)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardText' || type === 'board_text') {
      const stroke =
        typeof rec.strokeColor === 'string' && rec.strokeColor
          ? rec.strokeColor
          : '#0f172a';
      includeBounds(x, y, width, height);
      svgParts.push(
        `<text data-board-shape="${escapeHtmlAttr(shapeId)}" x="${x}" y="${y + 16}" fill="${escapeHtmlAttr(stroke)}" opacity="${opacity}" font-family="sans-serif" font-size="14">${escapeXmlText(text)}</text>`
      );
    } else if (type === 'boardArrow' || type === 'board_arrow') {
      const start = readPlaceCoords(rec.start);
      const end = readPlaceCoords(rec.end);
      const stroke =
        typeof rec.strokeColor === 'string' && rec.strokeColor
          ? rec.strokeColor
          : '#0f172a';
      includeBounds(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.max(2, Math.abs(end.x - start.x)),
        Math.max(2, Math.abs(end.y - start.y))
      );
      svgParts.push(
        `<g data-board-shape="${escapeHtmlAttr(shapeId)}" data-shape-type="arrow" opacity="${opacity}"><line x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}" stroke="${escapeHtmlAttr(stroke)}" stroke-width="2" />${
          text
            ? `<text x="${(start.x + end.x) / 2}" y="${(start.y + end.y) / 2 - 6}" text-anchor="middle" fill="${escapeHtmlAttr(stroke)}" font-family="sans-serif" font-size="12">${escapeXmlText(text)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardStroke' || type === 'board_stroke') {
      const rawPoints = Array.isArray(rec.points) ? rec.points : [];
      const stroke =
        typeof rec.strokeColor === 'string' && rec.strokeColor
          ? rec.strokeColor
          : '#0f172a';
      if (rawPoints.length >= 3) {
        const cmds: string[] = [];
        for (let j = 0; j + 2 < rawPoints.length; j += 3) {
          const px = x + Number(rawPoints[j]) * width;
          const py = y + Number(rawPoints[j + 1]) * height;
          cmds.push(`${j === 0 ? 'M' : 'L'} ${px} ${py}`);
        }
        includeBounds(x, y, width, height);
        svgParts.push(
          `<path data-board-shape="${escapeHtmlAttr(shapeId)}" d="${cmds.join(' ')}" fill="none" stroke="${escapeHtmlAttr(stroke)}" stroke-width="2" opacity="${opacity}" />`
        );
      } else {
        warnings.push({ code: 'shape-undrawn', shapeId });
      }
    } else if (type === 'boardImage' || type === 'board_image') {
      const url =
        typeof rec.url === 'string'
          ? rec.url
          : typeof rec.src === 'string'
            ? rec.src
            : '';
      if (!url || !/^(?:https?:|data:image\/|\/)/iu.test(url)) {
        warnings.push({ code: 'image-unreadable', shapeId });
      } else {
        includeBounds(x, y, width, height);
        rasterRects.push({ b: 226, g: 232, height, r: 226, width, x, y });
        svgParts.push(
          `<image data-board-shape="${escapeHtmlAttr(shapeId)}" href="${escapeHtmlAttr(url)}" x="${x}" y="${y}" width="${width}" height="${height}" opacity="${opacity}" />`
        );
      }
    } else if (!supportedTypes.has(type)) {
      warnings.push({ code: 'shape-undrawn', shapeId });
    } else {
      warnings.push({ code: 'shape-undrawn', shapeId });
    }
  }

  for (const card of cards) {
    includeBounds(card.x, card.y, card.width, card.height);
    rasterRects.push({
      b: 248,
      g: 244,
      height: card.height,
      r: 241,
      width: card.width,
      x: card.x,
      y: card.y,
    });
    svgParts.push(
      `<g data-board-card="${escapeHtmlAttr(card.id)}">` +
        `<rect x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}" rx="6" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1" />` +
        `<text x="${card.x + 12}" y="${card.y + 24}" fill="#0f172a" font-family="sans-serif" font-size="14">${escapeXmlText(card.label)}</text>` +
        `</g>`
    );
  }

  const padding = 24;
  const hasShapes = Number.isFinite(minX) && Number.isFinite(minY);
  const viewX = hasShapes ? Math.floor(minX - padding) : 0;
  const viewY = hasShapes ? Math.floor(minY - padding) : 0;
  const rawW = hasShapes
    ? Math.max(1, Math.ceil(maxX - minX + padding * 2))
    : Math.max(1, Math.round(fallbackWidth));
  const rawH = hasShapes
    ? Math.max(1, Math.ceil(maxY - minY + padding * 2))
    : Math.max(1, Math.round(fallbackHeight));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${rawW}" height="${rawH}" viewBox="${viewX} ${viewY} ${rawW} ${rawH}"><rect x="${viewX}" y="${viewY}" width="${rawW}" height="${rawH}" fill="#ffffff" />${svgParts.join('')}</svg>`;

  if (options?.format === 'png') {
    const MAX_PNG_DIM = 1024;
    let outW = rawW;
    let outH = rawH;
    let scale = 1;
    if (outW > MAX_PNG_DIM || outH > MAX_PNG_DIM) {
      scale = Math.min(MAX_PNG_DIM / outW, MAX_PNG_DIM / outH);
      outW = Math.max(1, Math.round(outW * scale));
      outH = Math.max(1, Math.round(outH * scale));
      warnings.push({ code: 'downscaled' });
    }
    const pngBytes = encodeMinimalRgbaPng(
      outW,
      outH,
      rasterRects,
      viewX,
      viewY,
      scale
    );
    return {
      blob: new Blob([pngBytes as BlobPart], { type: 'image/png' }),
      height: outH,
      warnings,
      width: outW,
    };
  }

  return {
    blob: new Blob([svg], { type: 'image/svg+xml' }),
    height: rawH,
    warnings,
    width: rawW,
  };
}

export function BoardSurface({
  attributes,
  children,
  className,
  element,
  height,
  messages,
  style,
  toolbar,
}: EditorElementProps<typeof BoardPlugin> & {
  readonly className?: string;
  readonly height?: CSSProperties['height'];
  readonly messages: BoardMessages;
  readonly style?: CSSProperties;
  readonly toolbar?: ReactNode;
}): ReactElement {
  const editor = useEditor();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [camera, setCamera] = useState<BoardCamera>({ x: 0, y: 0, zoom: 1 });
  const [tool, setToolState] = useState<BoardTool>('select');
  const [toolLocked, setToolLockedState] = useState(false);
  const [nextStyle, setNextStyle] = useState<BoardStyle>({});

  const writable = useEditorSelector((ed) => !ed.read.view.isReadOnly());
  const selectedShapes = useEditorSelector<readonly BoardMemberEntry[]>(
    (ed) => {
      const boardId =
        element && typeof element.id === 'string' ? element.id : null;
      if (!boardId) return [];
      try {
        return ed.use(BaseBoardPlugin).api.shapes(boardId);
      } catch {
        return [];
      }
    }
  );

  const styles = useMemo(() => styleToShown(nextStyle), [nextStyle]);

  const state: BoardViewState = useMemo(
    () => ({
      camera,
      nextStyle,
      selectedShapes,
      styles,
      takesPictureFiles: writable,
      tool,
      toolLocked,
      writable,
    }),
    [camera, nextStyle, selectedShapes, styles, tool, toolLocked, writable]
  );

  const exportPicture = useCallback(
    (options: BoardPictureOptions): Promise<BoardPicture | null> => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      return exportBoardPicture(
        editor,
        element,
        rect?.width || 800,
        rect?.height || 600,
        options
      );
    },
    [editor, element]
  );
  const fit = useCallback(() => {
    setCamera({ x: 0, y: 0, zoom: 1 });
  }, []);
  const focus = useCallback(() => {
    surfaceRef.current?.focus();
  }, []);
  const removeFrame = useCallback(
    (id: string) => {
      removeBoardFrameById(editor, id);
    },
    [editor]
  );
  const resetZoom = useCallback(() => {
    setCamera((prev) => ({ ...prev, zoom: 1 }));
  }, []);
  const setStyle = useCallback((patch: BoardStyle) => {
    setNextStyle((prev) => ({ ...prev, ...patch }));
  }, []);
  const setTool = useCallback((next: BoardTool) => {
    setToolState(next);
  }, []);
  const setToolLocked = useCallback((locked: boolean) => {
    setToolLockedState(locked);
  }, []);
  const upload = useCallback(
    (files: readonly File[]) => {
      if (!writable || files.length === 0) return;
      const boardId =
        element && typeof element.id === 'string' && element.id
          ? element.id
          : 'default';
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        editor.use(BaseBoardPlugin).do.upsertCard(boardId, {
          height: 180,
          id: `board-img-${Date.now().toString(36)}-${i}`,
          label: file.name,
          width: 240,
          x: i * 24,
          y: i * 24,
        });
      }
    },
    [editor, element, writable]
  );
  const zoomIn = useCallback(() => {
    setCamera((prev) => {
      const next = ZOOM_STEPS.find((z) => z > prev.zoom) ?? prev.zoom;
      return { ...prev, zoom: next };
    });
  }, []);
  const zoomOut = useCallback(() => {
    setCamera((prev) => {
      let next = prev.zoom;
      for (const step of ZOOM_STEPS) {
        if (step < prev.zoom) next = step;
      }
      return { ...prev, zoom: next };
    });
  }, []);
  const moveCard = useCallback(
    (boardId: string, cardId: string, x: number, y: number) => {
      editor.use(BaseBoardPlugin).do.moveCard(boardId, cardId, x, y);
    },
    [editor]
  );

  const actions: BoardViewActions = useMemo(
    () => ({
      exportPicture,
      fit,
      focus,
      moveCard,
      removeFrame,
      resetZoom,
      setStyle,
      setTool,
      setToolLocked,
      upload,
      zoomIn,
      zoomOut,
    }),
    [
      exportPicture,
      fit,
      focus,
      moveCard,
      removeFrame,
      resetZoom,
      setStyle,
      setTool,
      setToolLocked,
      upload,
      zoomIn,
      zoomOut,
    ]
  );

  const ctx = useMemo(() => ({ actions, state }), [actions, state]);

  return React.createElement(
    BoardViewContext.Provider,
    { value: ctx },
    React.createElement(
      'div',
      {
        ...(attributes as Record<string, unknown> | undefined),
        'aria-label': messages.label,
        className,
        'data-board': '',
        'data-board-surface': 'true',
        'data-board-tool': tool,
        ref: surfaceRef,
        style: {
          height,
          overflow: 'clip',
          position: 'relative',
          touchAction: 'none',
          ...style,
        },
        tabIndex: -1,
      },
      toolbar
        ? React.createElement(
            'div',
            { contentEditable: false, 'data-board-toolbar': '' },
            toolbar
          )
        : null,
      children
    )
  );
}

export function BoardShape({
  attributes,
  children,
  className,
  element,
  ref,
  style,
}: EditorElementProps<
  | typeof BoardArrowPlugin
  | typeof BoardFramePlugin
  | typeof BoardGeoPlugin
  | typeof BoardImagePlugin
  | typeof BoardNotePlugin
  | typeof BoardStrokePlugin
  | typeof BoardTextPlugin
> & {
  readonly className?: string;
  readonly ref?: Ref<HTMLDivElement>;
  readonly style?: CSSProperties;
}): ReactElement {
  const shapeId =
    element && typeof (element as Record<string, unknown>).shapeId === 'string'
      ? ((element as Record<string, unknown>).shapeId as string)
      : undefined;
  return React.createElement(
    'div',
    {
      ...(attributes as Record<string, unknown> | undefined),
      className,
      'data-board-shape': shapeId,
      ref,
      style,
    },
    children
  );
}

export function BoardArrowPath({
  ref,
  ...props
}: Omit<ComponentPropsWithRef<'path'>, 'd'>): ReactElement {
  return React.createElement('path', { ...props, ref });
}

export function BoardArrowhead({
  ref,
  ...props
}: Omit<ComponentPropsWithRef<'g'>, 'display' | 'transform'>): ReactElement {
  return React.createElement('g', { ...props, ref });
}

export function BoardArrowLabel({
  ref,
  style,
  ...props
}: Omit<ComponentPropsWithRef<'div'>, 'hidden' | 'style'> & {
  readonly style?: Omit<CSSProperties, 'left' | 'top'>;
}): ReactElement {
  return React.createElement('div', {
    'data-board-arrow-label': '',
    ...props,
    ref,
    style: {
      position: 'absolute',
      translate: '-50% -50%',
      ...style,
    },
  });
}

export function useBoardView<T = BoardViewState>(
  selector?: (view: BoardViewState) => T
): T {
  const ctx = useContext(BoardViewContext);
  const state = ctx?.state ?? DEFAULT_BOARD_VIEW_STATE;
  return (selector ? selector(state) : state) as T;
}

export function useBoardActions(): BoardViewActions {
  const ctx = useContext(BoardViewContext);
  const editor = useEditor();
  const [fallbackTool, setFallbackTool] = useState<BoardTool>('select');
  const [fallbackLocked, setFallbackLocked] = useState(false);
  const [fallbackStyle, setFallbackStyle] = useState<BoardStyle>({});
  void fallbackTool;
  void fallbackLocked;
  void fallbackStyle;

  return useMemo<BoardViewActions>(
    () =>
      ctx?.actions ?? {
        exportPicture: (options: BoardPictureOptions) =>
          exportBoardPicture(editor, null, 800, 600, options),
        fit: () => {},
        focus: () => {},
        moveCard: (boardId: string, cardId: string, x: number, y: number) =>
          editor.use(BaseBoardPlugin).do.moveCard(boardId, cardId, x, y),
        removeFrame: (id: string) => removeBoardFrameById(editor, id),
        resetZoom: () => {},
        setStyle: (patch: BoardStyle) =>
          setFallbackStyle((prev) => ({ ...prev, ...patch })),
        setTool: (tool: BoardTool) => setFallbackTool(tool),
        setToolLocked: (locked: boolean) => setFallbackLocked(locked),
        upload: (files: readonly File[]) => {
          for (let i = 0; i < files.length; i += 1) {
            editor.use(BaseBoardPlugin).do.upsertCard('default', {
              height: 180,
              id: `board-img-${Date.now().toString(36)}-${i}`,
              label: files[i].name,
              width: 240,
              x: i * 24,
              y: i * 24,
            });
          }
        },
        zoomIn: () => {},
        zoomOut: () => {},
      },
    [ctx, editor]
  );
}

export function useStrokePath(
  element: ElementNode
): BoardStrokePath | undefined {
  return useMemo(() => {
    const rec = element as Record<string, unknown>;
    const rawPoints = rec.points;
    const rawSize = rec.size as
      | { readonly height?: unknown; readonly width?: unknown }
      | undefined;
    const width =
      typeof rawSize?.width === 'number' && Number.isFinite(rawSize.width)
        ? rawSize.width
        : 0;
    const height =
      typeof rawSize?.height === 'number' && Number.isFinite(rawSize.height)
        ? rawSize.height
        : 0;

    if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
      return undefined;
    }
    const cmds: string[] = [];
    for (let i = 0; i + 2 < rawPoints.length; i += 3) {
      const px = Number(rawPoints[i]) * width;
      const py = Number(rawPoints[i + 1]) * height;
      cmds.push(`${i === 0 ? 'M' : 'L'} ${px} ${py}`);
    }
    return { height, path: cmds.join(' '), width };
  }, [element]);
}
