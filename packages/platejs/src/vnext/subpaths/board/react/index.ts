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
  sanitizeUrl,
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

const isBoardFrameElement = (node: ElementNode): boolean =>
  node.type === 'board_frame' || node.type === 'boardFrame';

function findBoardElementPath(
  nodes: readonly unknown[],
  boardElement: ElementNode,
  prefix: Path = []
): Path | null {
  const targetId =
    typeof boardElement.id === 'string' && boardElement.id
      ? boardElement.id
      : null;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path = [...prefix, i];
    if (
      node === boardElement ||
      (targetId !== null && node.type === 'board' && node.id === targetId)
    ) {
      return path;
    }
    const nested = findBoardElementPath(node.children, boardElement, path);
    if (nested) return nested;
  }
  return null;
}

function findFramePathInNodes(
  nodes: readonly unknown[],
  shapeId: string,
  prefix: Path
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path = [...prefix, i];
    const rec = node as Record<string, unknown>;
    if (
      isBoardFrameElement(node) &&
      (rec.shapeId === shapeId || rec.id === shapeId)
    ) {
      return path;
    }
    const nested = findFramePathInNodes(node.children, shapeId, path);
    if (nested) return nested;
  }
  return null;
}

function removeBoardFrameById(
  editor: Editor,
  id: string,
  boardElement?: ElementNode | null
): void {
  if (editor.read.view.isReadOnly() || editor.read.readOnly?.()) return;
  let path: Path | null = null;
  if (boardElement) {
    const boardPath = findBoardElementPath(
      editor.read.children(),
      boardElement
    );
    if (!boardPath) return;
    const boardNode = editor.read.node(boardPath);
    if (!boardNode || !isElementNode(boardNode)) return;
    path = findFramePathInNodes(boardNode.children, id, boardPath);
  } else {
    path = findFramePathInNodes(editor.read.children(), id, []);
  }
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

const SAFE_HEX_COLOR_RE =
  /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
const SAFE_NAMED_COLOR_RE = /^[a-z]{3,20}$/iu;
const SAFE_FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/iu;
const SAFE_BOARD_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/]+=*$/iu;

function hasAsciiControl(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripXmlInvalidControls(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0x7f)
    ) {
      out += value[i];
    }
  }
  return out;
}

function escapeXmlText(text: string): string {
  return stripXmlInvalidControls(text)
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;');
}

function escapeSvgAttr(value: string): string {
  return escapeHtmlAttr(stripXmlInvalidControls(value));
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function sanitizeSvgColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  if (hasAsciiControl(raw) || /["'<>\\;]/u.test(raw)) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'none' ||
    lower === 'transparent' ||
    lower === 'currentcolor' ||
    SAFE_HEX_COLOR_RE.test(trimmed) ||
    SAFE_NAMED_COLOR_RE.test(trimmed) ||
    SAFE_FUNC_COLOR_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return fallback;
}

function sanitizeBoardImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (hasAsciiControl(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (SAFE_BOARD_RASTER_DATA_IMAGE_RE.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
    return trimmed;
  }
  if (/^https?:\/\//iu.test(trimmed)) {
    return sanitizeUrl(trimmed);
  }
  return null;
}

interface RasterRect {
  readonly b: number;
  readonly g: number;
  readonly height: number;
  readonly opacity: number;
  readonly r: number;
  readonly shape: 'diamond' | 'ellipse' | 'rectangle' | 'triangle';
  readonly strokeB: number;
  readonly strokeG: number;
  readonly strokeR: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

interface RasterLine {
  readonly b: number;
  readonly g: number;
  readonly opacity: number;
  readonly r: number;
  readonly width: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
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

function blendPixel(
  raw: Uint8Array,
  rowBytes: number,
  w: number,
  h: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  opacity: number
): void {
  if (x < 0 || x >= w || y < 0 || y >= h || opacity <= 0) return;
  const p = y * rowBytes + 1 + x * 4;
  if (opacity >= 1) {
    raw[p] = r;
    raw[p + 1] = g;
    raw[p + 2] = b;
    raw[p + 3] = 255;
    return;
  }
  const inv = 1 - opacity;
  raw[p] = Math.round(r * opacity + raw[p] * inv);
  raw[p + 1] = Math.round(g * opacity + raw[p + 1] * inv);
  raw[p + 2] = Math.round(b * opacity + raw[p + 2] * inv);
  raw[p + 3] = 255;
}

function drawRasterLine(
  raw: Uint8Array,
  rowBytes: number,
  w: number,
  h: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  r: number,
  g: number,
  b: number,
  opacity: number,
  strokeWidth: number
): void {
  let x0 = Math.round(startX);
  let y0 = Math.round(startY);
  const x1 = Math.round(endX);
  const y1 = Math.round(endY);
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  const radius = Math.max(0, Math.floor((strokeWidth - 1) / 2));
  let err = dx - dy;

  while (true) {
    for (let oy = -radius; oy <= radius; oy += 1) {
      for (let ox = -radius; ox <= radius; ox += 1) {
        blendPixel(raw, rowBytes, w, h, x0 + ox, y0 + oy, r, g, b, opacity);
      }
    }
    if (x0 === x1 && y0 === y1) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
}

function encodeMinimalRgbaPng(
  width: number,
  height: number,
  rects: readonly RasterRect[],
  lines: readonly RasterLine[],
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
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) continue;

    if (rect.shape === 'ellipse') {
      const cx = x0 + rw / 2;
      const cy = y0 + rh / 2;
      const rx = Math.max(0.5, rw / 2);
      const ry = Math.max(0.5, rh / 2);
      const innerRx = Math.max(0.5, rx - 1.5);
      const innerRy = Math.max(0.5, ry - 1.5);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          const norm = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
          if (norm > 1) continue;
          const innerNorm =
            (dx * dx) / (innerRx * innerRx) + (dy * dy) / (innerRy * innerRy);
          const isBorder = innerNorm > 1;
          blendPixel(
            raw,
            rowBytes,
            w,
            h,
            x,
            y,
            isBorder ? rect.strokeR : rect.r,
            isBorder ? rect.strokeG : rect.g,
            isBorder ? rect.strokeB : rect.b,
            rect.opacity
          );
        }
      }
    } else if (rect.shape === 'diamond') {
      const cx = x0 + rw / 2;
      const cy = y0 + rh / 2;
      const rx = Math.max(0.5, rw / 2);
      const ry = Math.max(0.5, rh / 2);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const dist =
            Math.abs(x + 0.5 - cx) / rx + Math.abs(y + 0.5 - cy) / ry;
          if (dist > 1) continue;
          blendPixel(
            raw,
            rowBytes,
            w,
            h,
            x,
            y,
            rect.r,
            rect.g,
            rect.b,
            rect.opacity
          );
        }
      }
      const topX = cx;
      const topY = y0;
      const rightX = x1 - 1;
      const rightY = cy;
      const bottomX = cx;
      const bottomY = y1 - 1;
      const leftX = x0;
      const leftY = cy;
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        topX,
        topY,
        rightX,
        rightY,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        rightX,
        rightY,
        bottomX,
        bottomY,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        bottomX,
        bottomY,
        leftX,
        leftY,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        leftX,
        leftY,
        topX,
        topY,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
    } else if (rect.shape === 'triangle') {
      const cx = x0 + rw / 2;
      for (let y = y0; y < y1; y += 1) {
        const t = rh > 1 ? (y - y0) / (rh - 1) : 1;
        const halfSpan = (rw / 2) * t;
        const minTx = Math.max(x0, Math.floor(cx - halfSpan));
        const maxTx = Math.min(x1 - 1, Math.ceil(cx + halfSpan));
        for (let x = minTx; x <= maxTx; x += 1) {
          blendPixel(
            raw,
            rowBytes,
            w,
            h,
            x,
            y,
            rect.r,
            rect.g,
            rect.b,
            rect.opacity
          );
        }
      }
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        cx,
        y0,
        x1 - 1,
        y1 - 1,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        x1 - 1,
        y1 - 1,
        x0,
        y1 - 1,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        x0,
        y1 - 1,
        cx,
        y0,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        rect.opacity,
        2
      );
    } else {
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const isBorder = x === x0 || x === x1 - 1 || y === y0 || y === y1 - 1;
          blendPixel(
            raw,
            rowBytes,
            w,
            h,
            x,
            y,
            isBorder ? rect.strokeR : rect.r,
            isBorder ? rect.strokeG : rect.g,
            isBorder ? rect.strokeB : rect.b,
            rect.opacity
          );
        }
      }
    }
  }

  for (const line of lines) {
    drawRasterLine(
      raw,
      rowBytes,
      w,
      h,
      (line.x0 - offsetX) * scale,
      (line.y0 - offsetY) * scale,
      (line.x1 - offsetX) * scale,
      (line.y1 - offsetY) * scale,
      line.r,
      line.g,
      line.b,
      line.opacity,
      Math.max(1, Math.round(line.width * scale))
    );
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
    const sumX = x + ox;
    const sumY = y + oy;
    return {
      x: Number.isFinite(sumX) ? sumX : 0,
      y: Number.isFinite(sumY) ? sumY : 0,
    };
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
    if (Array.isArray(node.children)) {
      for (const child of node.children) addShape(child);
    }
  };

  if (boardElement) {
    const rec = boardElement as Record<string, unknown>;
    for (const key of ['children', 'nodes', 'shapes'] as const) {
      const list = rec[key];
      if (Array.isArray(list)) {
        for (const child of list) addShape(child);
      }
    }
    const boardId =
      typeof boardElement.id === 'string' && boardElement.id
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
    return out;
  }
  for (const n of editor.read.children()) addShape(n);
  return out;
}

function hasSurfaceDomContent(surfaceEl: HTMLDivElement | null): boolean {
  if (!surfaceEl) return false;
  for (const child of Array.from(surfaceEl.childNodes)) {
    if (child.nodeType === 3) {
      if ((child.textContent ?? '').trim().length > 0) return true;
    } else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (el.hasAttribute('data-board-toolbar')) continue;
      if ((el.textContent ?? '').trim().length > 0 || el.children.length > 0) {
        return true;
      }
    }
  }
  return false;
}

async function exportBoardPicture(
  editor: Editor,
  boardElement: ElementNode | null | undefined,
  fallbackWidth: number,
  fallbackHeight: number,
  options: BoardPictureOptions,
  hasUndrawnSurfaceContent = false
): Promise<BoardPicture> {
  await Promise.resolve(options?.kit ?? []);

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
  const rasterLines: RasterLine[] = [];
  const pngUndrawnShapeIds: string[] = [];
  const pngUnreadableImageIds: string[] = [];
  let hasTextContent = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includeBounds = (x: number, y: number, w: number, h: number) => {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h)
    ) {
      return;
    }
    const right = x + w;
    const bottom = y + h;
    if (!Number.isFinite(right) || !Number.isFinite(bottom)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (right > maxX) maxX = right;
    if (bottom > maxY) maxY = bottom;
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
    const strokeWidth = positiveFiniteNumber(rec.strokeWidth, 2);
    const text = getPlainText([node]).trim();

    if (type === 'boardNote' || type === 'board_note') {
      const fill = sanitizeSvgColor(rec.fill, '#fef08a');
      includeBounds(x, y, width, height);
      const [r, g, b] = parseColorRgb(fill);
      const [strokeR, strokeG, strokeB] = parseColorRgb('#ca8a04');
      rasterRects.push({
        b,
        g,
        height,
        opacity,
        r,
        shape: 'rectangle',
        strokeB,
        strokeG,
        strokeR,
        width,
        x,
        y,
      });
      if (text) hasTextContent = true;
      const textX = finiteNumber(x + 12, x);
      const textY = finiteNumber(y + 28, y);
      svgParts.push(
        `<g data-board-shape="${escapeSvgAttr(shapeId)}" data-shape-type="note" opacity="${opacity}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="8" fill="${escapeSvgAttr(fill)}" stroke="#ca8a04" stroke-width="1.5" />${
          text
            ? `<text x="${textX}" y="${textY}" fill="#18181b" font-family="sans-serif" font-size="14">${escapeXmlText(text)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardGeo' || type === 'board_geo') {
      const fill = sanitizeSvgColor(rec.fill, '#f8fafc');
      const stroke = sanitizeSvgColor(rec.strokeColor, '#0f172a');
      const geo = typeof rec.geo === 'string' ? rec.geo : 'rectangle';
      includeBounds(x, y, width, height);
      const [r, g, b] = parseColorRgb(fill);
      const [strokeR, strokeG, strokeB] = parseColorRgb(stroke);
      const rasterShape =
        geo === 'ellipse' || geo === 'diamond' || geo === 'triangle'
          ? geo
          : 'rectangle';
      rasterRects.push({
        b,
        g,
        height,
        opacity,
        r,
        shape: rasterShape,
        strokeB,
        strokeG,
        strokeR,
        width,
        x,
        y,
      });
      if (text) hasTextContent = true;
      const midX = finiteNumber(x + width / 2, x);
      const midY = finiteNumber(y + height / 2, y);
      const rightX = finiteNumber(x + width, x);
      const bottomY = finiteNumber(y + height, y);
      let geomSvg = `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${escapeSvgAttr(fill)}" stroke="${escapeSvgAttr(stroke)}" stroke-width="${strokeWidth}" />`;
      if (geo === 'ellipse') {
        geomSvg = `<ellipse cx="${midX}" cy="${midY}" rx="${width / 2}" ry="${height / 2}" fill="${escapeSvgAttr(fill)}" stroke="${escapeSvgAttr(stroke)}" stroke-width="${strokeWidth}" />`;
      } else if (geo === 'diamond') {
        geomSvg = `<polygon points="${midX},${y} ${rightX},${midY} ${midX},${bottomY} ${x},${midY}" fill="${escapeSvgAttr(fill)}" stroke="${escapeSvgAttr(stroke)}" stroke-width="${strokeWidth}" />`;
      } else if (geo === 'triangle') {
        geomSvg = `<polygon points="${midX},${y} ${rightX},${bottomY} ${x},${bottomY}" fill="${escapeSvgAttr(fill)}" stroke="${escapeSvgAttr(stroke)}" stroke-width="${strokeWidth}" />`;
      }
      svgParts.push(
        `<g data-board-shape="${escapeSvgAttr(shapeId)}" data-shape-type="geo" opacity="${opacity}">${geomSvg}${
          text
            ? `<text x="${midX}" y="${midY}" text-anchor="middle" dominant-baseline="middle" fill="#0f172a" font-family="sans-serif" font-size="14">${escapeXmlText(text)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardFrame' || type === 'board_frame') {
      const fill = sanitizeSvgColor(rec.fill, '#ffffff');
      const stroke = sanitizeSvgColor(rec.strokeColor, '#94a3b8');
      const name = typeof rec.name === 'string' ? rec.name : text;
      includeBounds(x, y, width, height);
      const [r, g, b] = parseColorRgb(fill);
      const [strokeR, strokeG, strokeB] = parseColorRgb(stroke);
      rasterRects.push({
        b,
        g,
        height,
        opacity,
        r,
        shape: 'rectangle',
        strokeB,
        strokeG,
        strokeR,
        width,
        x,
        y,
      });
      if (name) hasTextContent = true;
      const labelX = finiteNumber(x + 8, x);
      const labelY = finiteNumber(y - 6, y);
      svgParts.push(
        `<g data-board-shape="${escapeSvgAttr(shapeId)}" data-shape-type="frame" opacity="${opacity}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="6" fill="${escapeSvgAttr(fill)}" stroke="${escapeSvgAttr(stroke)}" stroke-width="1.5" />${
          name
            ? `<text x="${labelX}" y="${labelY}" fill="#475569" font-family="sans-serif" font-size="12">${escapeXmlText(name)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardText' || type === 'board_text') {
      const stroke = sanitizeSvgColor(rec.strokeColor, '#0f172a');
      includeBounds(x, y, width, height);
      hasTextContent = true;
      pngUndrawnShapeIds.push(shapeId);
      const textY = finiteNumber(y + 16, y);
      svgParts.push(
        `<text data-board-shape="${escapeSvgAttr(shapeId)}" x="${x}" y="${textY}" fill="${escapeSvgAttr(stroke)}" opacity="${opacity}" font-family="sans-serif" font-size="14">${escapeXmlText(text)}</text>`
      );
    } else if (type === 'boardArrow' || type === 'board_arrow') {
      const start = readPlaceCoords(rec.start);
      const end = readPlaceCoords(rec.end);
      const stroke = sanitizeSvgColor(rec.strokeColor, '#0f172a');
      const [r, g, b] = parseColorRgb(stroke);
      includeBounds(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.max(2, Math.abs(end.x - start.x)),
        Math.max(2, Math.abs(end.y - start.y))
      );
      rasterLines.push({
        b,
        g,
        opacity,
        r,
        width: strokeWidth,
        x0: start.x,
        x1: end.x,
        y0: start.y,
        y1: end.y,
      });
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const len = Math.hypot(dx, dy);
      if (Number.isFinite(len) && len > 1) {
        const angle = Math.atan2(dy, dx);
        const headLen = Math.min(10, len * 0.4);
        for (const delta of [2.6, -2.6]) {
          rasterLines.push({
            b,
            g,
            opacity,
            r,
            width: strokeWidth,
            x0: end.x,
            x1: end.x + Math.cos(angle + delta) * headLen,
            y0: end.y,
            y1: end.y + Math.sin(angle + delta) * headLen,
          });
        }
      }
      if (text) hasTextContent = true;
      const labelX = finiteNumber((start.x + end.x) / 2, start.x);
      const labelY = finiteNumber((start.y + end.y) / 2 - 6, start.y);
      svgParts.push(
        `<g data-board-shape="${escapeSvgAttr(shapeId)}" data-shape-type="arrow" opacity="${opacity}"><line x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}" stroke="${escapeSvgAttr(stroke)}" stroke-width="${strokeWidth}" />${
          text
            ? `<text x="${labelX}" y="${labelY}" text-anchor="middle" fill="${escapeSvgAttr(stroke)}" font-family="sans-serif" font-size="12">${escapeXmlText(text)}</text>`
            : ''
        }</g>`
      );
    } else if (type === 'boardStroke' || type === 'board_stroke') {
      const rawPoints = Array.isArray(rec.points) ? rec.points : [];
      const stroke = sanitizeSvgColor(rec.strokeColor, '#0f172a');
      if (rawPoints.length >= 3) {
        const [r, g, b] = parseColorRgb(stroke);
        const cmds: string[] = [];
        let prevX: number | null = null;
        let prevY: number | null = null;
        for (let j = 0; j + 2 < rawPoints.length; j += 3) {
          const rawPx = rawPoints[j];
          const rawPy = rawPoints[j + 1];
          if (
            typeof rawPx !== 'number' ||
            !Number.isFinite(rawPx) ||
            typeof rawPy !== 'number' ||
            !Number.isFinite(rawPy)
          ) {
            continue;
          }
          const px = x + rawPx * width;
          const py = y + rawPy * height;
          if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
          cmds.push(`${cmds.length === 0 ? 'M' : 'L'} ${px} ${py}`);
          if (prevX !== null && prevY !== null) {
            rasterLines.push({
              b,
              g,
              opacity,
              r,
              width: strokeWidth,
              x0: prevX,
              x1: px,
              y0: prevY,
              y1: py,
            });
          } else if (rawPoints.length < 6) {
            rasterLines.push({
              b,
              g,
              opacity,
              r,
              width: strokeWidth,
              x0: px,
              x1: px,
              y0: py,
              y1: py,
            });
          }
          prevX = px;
          prevY = py;
        }
        if (cmds.length > 0) {
          includeBounds(x, y, width, height);
          svgParts.push(
            `<path data-board-shape="${escapeSvgAttr(shapeId)}" d="${cmds.join(' ')}" fill="none" stroke="${escapeSvgAttr(stroke)}" stroke-width="${strokeWidth}" opacity="${opacity}" />`
          );
        } else {
          warnings.push({ code: 'shape-undrawn', shapeId });
        }
      } else {
        warnings.push({ code: 'shape-undrawn', shapeId });
      }
    } else if (type === 'boardImage' || type === 'board_image') {
      const safeUrl = sanitizeBoardImageUrl(
        typeof rec.url === 'string' ? rec.url : rec.src
      );
      if (!safeUrl) {
        warnings.push({ code: 'image-unreadable', shapeId });
      } else {
        includeBounds(x, y, width, height);
        rasterRects.push({
          b: 226,
          g: 232,
          height,
          opacity,
          r: 226,
          shape: 'rectangle',
          strokeB: 184,
          strokeG: 163,
          strokeR: 148,
          width,
          x,
          y,
        });
        pngUnreadableImageIds.push(shapeId);
        svgParts.push(
          `<image data-board-shape="${escapeSvgAttr(shapeId)}" href="${escapeSvgAttr(safeUrl)}" x="${x}" y="${y}" width="${width}" height="${height}" opacity="${opacity}" />`
        );
      }
    } else {
      warnings.push({ code: 'shape-undrawn', shapeId });
    }
  }

  for (const card of cards) {
    const cardId = typeof card.id === 'string' ? card.id : '';
    const cardLabel = typeof card.label === 'string' ? card.label : '';
    const cx = finiteNumber(card.x, 0);
    const cy = finiteNumber(card.y, 0);
    const cw = positiveFiniteNumber(card.width, 200);
    const ch = positiveFiniteNumber(card.height, 120);
    includeBounds(cx, cy, cw, ch);
    rasterRects.push({
      b: 248,
      g: 244,
      height: ch,
      opacity: 1,
      r: 241,
      shape: 'rectangle',
      strokeB: 225,
      strokeG: 213,
      strokeR: 203,
      width: cw,
      x: cx,
      y: cy,
    });
    if (cardLabel.trim().length > 0) hasTextContent = true;
    const textX = finiteNumber(cx + 12, cx);
    const textY = finiteNumber(cy + 24, cy);
    svgParts.push(
      `<g data-board-card="${escapeSvgAttr(cardId)}">` +
        `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="6" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1" />` +
        `<text x="${textX}" y="${textY}" fill="#0f172a" font-family="sans-serif" font-size="14">${escapeXmlText(cardLabel)}</text>` +
        `</g>`
    );
  }

  if (shapes.length === 0 && cards.length === 0 && hasUndrawnSurfaceContent) {
    warnings.push({ code: 'content-undrawn' });
  }

  const padding = 24;
  const safeFallbackW = positiveFiniteNumber(fallbackWidth, 800);
  const safeFallbackH = positiveFiniteNumber(fallbackHeight, 600);
  const hasShapes =
    Number.isFinite(minX) &&
    Number.isFinite(minY) &&
    Number.isFinite(maxX) &&
    Number.isFinite(maxY);
  const rawViewX = hasShapes ? Math.floor(minX - padding) : 0;
  const rawViewY = hasShapes ? Math.floor(minY - padding) : 0;
  const viewX = Number.isFinite(rawViewX) ? rawViewX : 0;
  const viewY = Number.isFinite(rawViewY) ? rawViewY : 0;
  const spanW = hasShapes ? maxX - minX + padding * 2 : safeFallbackW;
  const spanH = hasShapes ? maxY - minY + padding * 2 : safeFallbackH;
  const rawW =
    Number.isFinite(spanW) && spanW > 0
      ? Math.max(1, Math.ceil(spanW))
      : Math.max(1, Math.round(safeFallbackW));
  const rawH =
    Number.isFinite(spanH) && spanH > 0
      ? Math.max(1, Math.ceil(spanH))
      : Math.max(1, Math.round(safeFallbackH));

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
    if (hasTextContent) {
      warnings.push({ code: 'font-missing' });
    }
    for (const shapeId of pngUndrawnShapeIds) {
      warnings.push({ code: 'shape-undrawn', shapeId });
    }
    for (const shapeId of pngUnreadableImageIds) {
      warnings.push({ code: 'image-unreadable', shapeId });
    }
    const pngBytes = encodeMinimalRgbaPng(
      outW,
      outH,
      rasterRects,
      rasterLines,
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
      const surfaceEl = surfaceRef.current;
      const rect = surfaceEl?.getBoundingClientRect();
      return exportBoardPicture(
        editor,
        element,
        rect?.width || 800,
        rect?.height || 600,
        options,
        hasSurfaceDomContent(surfaceEl)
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
      if (!writable) return;
      removeBoardFrameById(editor, id, element);
    },
    [editor, element, writable]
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
      if (!writable) return;
      editor.use(BaseBoardPlugin).do.moveCard(boardId, cardId, x, y);
    },
    [editor, writable]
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
        moveCard: (boardId: string, cardId: string, x: number, y: number) => {
          if (editor.read.view.isReadOnly() || editor.read.readOnly?.()) return;
          editor.use(BaseBoardPlugin).do.moveCard(boardId, cardId, x, y);
        },
        removeFrame: (id: string) => removeBoardFrameById(editor, id),
        resetZoom: () => {},
        setStyle: (patch: BoardStyle) =>
          setFallbackStyle((prev) => ({ ...prev, ...patch })),
        setTool: (tool: BoardTool) => setFallbackTool(tool),
        setToolLocked: (locked: boolean) => setFallbackLocked(locked),
        upload: (files: readonly File[]) => {
          if (editor.read.view.isReadOnly() || editor.read.readOnly?.()) return;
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
      const rawPx = rawPoints[i];
      const rawPy = rawPoints[i + 1];
      if (
        typeof rawPx !== 'number' ||
        !Number.isFinite(rawPx) ||
        typeof rawPy !== 'number' ||
        !Number.isFinite(rawPy)
      ) {
        continue;
      }
      const px = rawPx * width;
      const py = rawPy * height;
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      cmds.push(`${cmds.length === 0 ? 'M' : 'L'} ${px} ${py}`);
    }
    return cmds.length > 0
      ? { height, path: cmds.join(' '), width }
      : undefined;
  }, [element]);
}
