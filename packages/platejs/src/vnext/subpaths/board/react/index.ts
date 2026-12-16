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
  decideInterchangeUrl,
  hasAsciiControl,
  isSafeRasterDataImageUrl,
} from '../../../interchange/url-policy';
import {
  type EditorElementProps,
  toReactPlugin,
  useEditor,
  useEditorSelector,
} from '../../react';
import {
  encodeMinimalRgbaPng,
  parseColorRgb,
  type RasterLine,
  type RasterRect,
} from './rasterizer';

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
  prefix: Path,
  skipNestedBoards = false
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    if (skipNestedBoards && node.type === 'board') continue;
    const path = [...prefix, i];
    const rec = node as Record<string, unknown>;
    if (
      isBoardFrameElement(node) &&
      (rec.shapeId === shapeId || rec.id === shapeId)
    ) {
      return path;
    }
    const nested = findFramePathInNodes(
      node.children,
      shapeId,
      path,
      skipNestedBoards || node.type === 'board'
    );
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
  let root: string | undefined;
  if (boardElement) {
    const boardPath = findBoardElementPath(
      editor.read.children(),
      boardElement
    );
    if (boardPath) {
      const boardNode = editor.read.node(boardPath);
      if (boardNode && isElementNode(boardNode)) {
        path = findFramePathInNodes(boardNode.children, id, boardPath, true);
      }
    }
    if (!path) {
      const { roots } = editor.read.value();
      if (roots) {
        for (const [rk, rv] of Object.entries(roots)) {
          if (!Array.isArray(rv)) continue;
          const namedBoardPath = findBoardElementPath(rv, boardElement);
          if (!namedBoardPath) continue;
          const boardNode = editor.read.node(namedBoardPath, rk);
          if (boardNode && isElementNode(boardNode)) {
            const found = findFramePathInNodes(
              boardNode.children,
              id,
              namedBoardPath,
              true
            );
            if (found) {
              path = found;
              root = rk;
              break;
            }
          }
        }
      }
    }
    if (!path) {
      const boardId =
        typeof boardElement.id === 'string' && boardElement.id
          ? boardElement.id
          : null;
      if (boardId) {
        const { roots } = editor.read.value();
        const boardRoot =
          roots && Object.hasOwn(roots, boardId) ? roots[boardId] : undefined;
        if (Array.isArray(boardRoot)) {
          path = findFramePathInNodes(boardRoot, id, [], true);
          if (path) root = boardId;
        }
      }
    }
  } else {
    path = findFramePathInNodes(editor.read.children(), id, []);
    if (!path) {
      const { roots } = editor.read.value();
      if (roots) {
        for (const [rk, rv] of Object.entries(roots)) {
          if (!Array.isArray(rv)) continue;
          const found = findFramePathInNodes(rv, id, [], true);
          if (found) {
            path = found;
            root = rk;
            break;
          }
        }
      }
    }
  }
  if (!path || path.length === 0) return;
  const parentPath = path.slice(0, -1);
  const index = path.at(-1);
  if (index === undefined) return;
  editor.tx(
    (tx) => {
      tx.removeNodes(parentPath, index, 1, root);
    },
    { merge: false, origin: 'board:remove-frame' }
  );
}

const SAFE_HEX_COLOR_RE =
  /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
const SAFE_NAMED_COLOR_RE = /^[a-z]{3,20}$/iu;
const SAFE_FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/iu;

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
  if (isSafeRasterDataImageUrl(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
    return trimmed;
  }
  if (/^https?:\/\//iu.test(trimmed)) {
    const decision = decideInterchangeUrl('image', trimmed);
    return decision.ok ? sanitizeUrl(decision.url) : null;
  }
  return null;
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
  const { roots } = editor.read.value();
  const addShape = (node: unknown, descendBoards = false) => {
    if (!isElementNode(node) || seen.has(node)) return;
    seen.add(node);
    if (node.type === 'board') {
      if (!descendBoards) return;
      const boardId = typeof node.id === 'string' && node.id ? node.id : null;
      if (boardId && roots && Object.hasOwn(roots, boardId)) {
        const boardRoot = roots[boardId];
        if (Array.isArray(boardRoot)) {
          for (const rn of boardRoot as readonly Descendant[]) {
            addShape(rn, false);
          }
        }
      }
    } else if (
      typeof node.type === 'string' &&
      (node.type.startsWith('board') || node.type.startsWith('board_'))
    ) {
      out.push(node);
    }
    if (Array.isArray(node.children)) {
      const nextDescend = descendBoards && node.type !== 'board';
      for (const child of node.children) addShape(child, nextDescend);
    }
  };

  if (boardElement) {
    const rec = boardElement as Record<string, unknown>;
    for (const key of ['children', 'nodes', 'shapes'] as const) {
      const list = rec[key];
      if (Array.isArray(list)) {
        for (const child of list) addShape(child, false);
      }
    }
    const boardId =
      typeof boardElement.id === 'string' && boardElement.id
        ? boardElement.id
        : null;
    if (boardId && roots && Object.hasOwn(roots, boardId)) {
      const boardRoot = roots[boardId];
      if (Array.isArray(boardRoot)) {
        for (const n of boardRoot as readonly Descendant[]) addShape(n, false);
      }
    }
    return out;
  }
  for (const n of editor.read.children()) addShape(n, true);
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
      const [r, g, b, fillOpacity] = parseColorRgb(fill);
      const [strokeR, strokeG, strokeB, strokeOpacity] =
        parseColorRgb('#ca8a04');
      rasterRects.push({
        b,
        fillOpacity,
        g,
        height,
        opacity,
        r,
        shape: 'rectangle',
        strokeB,
        strokeG,
        strokeOpacity,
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
      const [r, g, b, fillOpacity] = parseColorRgb(fill);
      const [strokeR, strokeG, strokeB, strokeOpacity] = parseColorRgb(stroke);
      const rasterShape =
        geo === 'ellipse' || geo === 'diamond' || geo === 'triangle'
          ? geo
          : 'rectangle';
      rasterRects.push({
        b,
        fillOpacity,
        g,
        height,
        opacity,
        r,
        shape: rasterShape,
        strokeB,
        strokeG,
        strokeOpacity,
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
      const [r, g, b, fillOpacity] = parseColorRgb(fill);
      const [strokeR, strokeG, strokeB, strokeOpacity] = parseColorRgb(stroke);
      rasterRects.push({
        b,
        fillOpacity,
        g,
        height,
        opacity,
        r,
        shape: 'rectangle',
        strokeB,
        strokeG,
        strokeOpacity,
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
      const [r, g, b, strokeAlpha] = parseColorRgb(stroke);
      const lineOpacity = opacity * strokeAlpha;
      includeBounds(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.max(2, Math.abs(end.x - start.x)),
        Math.max(2, Math.abs(end.y - start.y))
      );
      rasterLines.push({
        b,
        g,
        opacity: lineOpacity,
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
            opacity: lineOpacity,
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
        const [r, g, b, strokeAlpha] = parseColorRgb(stroke);
        const lineOpacity = opacity * strokeAlpha;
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
          includeBounds(px, py, 0, 0);
          cmds.push(`${cmds.length === 0 ? 'M' : 'L'} ${px} ${py}`);
          if (prevX !== null && prevY !== null) {
            rasterLines.push({
              b,
              g,
              opacity: lineOpacity,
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
              opacity: lineOpacity,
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
      const rawUrl =
        typeof rec.url === 'string' && rec.url.trim().length > 0
          ? rec.url
          : rec.src;
      const safeUrl = sanitizeBoardImageUrl(rawUrl);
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
  const spanW = hasShapes ? maxX - minX + padding * 2 : safeFallbackW;
  const spanH = hasShapes ? maxY - minY + padding * 2 : safeFallbackH;
  const validSpanW = Number.isFinite(spanW) && spanW > 0;
  const validSpanH = Number.isFinite(spanH) && spanH > 0;
  const rawViewX = hasShapes && validSpanW ? Math.floor(minX - padding) : 0;
  const rawViewY = hasShapes && validSpanH ? Math.floor(minY - padding) : 0;
  const viewX = Number.isFinite(rawViewX) ? rawViewX : 0;
  const viewY = Number.isFinite(rawViewY) ? rawViewY : 0;
  const rawW = validSpanW
    ? Math.max(1, Math.ceil(spanW))
    : Math.max(1, Math.round(safeFallbackW));
  const rawH = validSpanH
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
