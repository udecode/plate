import { isRecord } from '../../internal/engine-kit';
import { clamp, defined, isFiniteNumber } from '../shared';
import {
  clampSide,
  escapeCanvasXml,
  formatCoord,
  safeCanvasColor,
  sanitizeBoundedText,
  svgDocument,
  svgLabel,
} from './svg';

const MAX_INK_STROKES = 128;
const MAX_STROKE_POINTS = 512;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const RASTER_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;

const INK_STEER_TOOLS = [
  'arrow',
  'callout',
  'circle',
  'pen',
  'scratchout',
] as const;

/** Tool that draws one mark on a reply or a screenshot. */
export type InkSteerTool = (typeof INK_STEER_TOOLS)[number];

/** One sample of a stroke. Both coordinates go from 0 to 1. */
export type InkSteerPoint = Readonly<{
  pressure?: number;
  x: number;
  y: number;
}>;

/** One hand-drawn mark, on a block of a reply or on a screenshot. */
export type InkSteerStroke = Readonly<{
  blockId?: string;
  color: string;
  id: string;
  label?: string;
  points: readonly InkSteerPoint[];
  tool: InkSteerTool;
  width: number;
}>;

type InkSteerTarget = Readonly<{
  documentId?: string;
  instruction: string;
  revision?: string;
  roundId?: string;
  screenshotHeight?: number;
  screenshotWidth?: number;
  targetKind: 'reply' | 'screenshot';
}>;

/** The marks, their target blocks and the instruction for the next model turn. */
export type AgentCanvasInkSteerPacket = InkSteerTarget &
  Readonly<{
    createdAt: number;
    packetId: string;
    strokes: readonly InkSteerStroke[];
    targetBlockIds: readonly string[];
  }>;

/** The marks as SVG, alone and on top of the screenshot. */
export type ScreenshotSteerSvgResult = Readonly<{
  embeddedScreenshot: boolean;
  height: number;
  inkAloneSvg: string;
  inkOnContextSvg: string;
  strokeCount: number;
  width: number;
}>;

/** Whether a URL is an inline PNG, JPEG or WebP image within the size limit. */
export function isSafeScreenshotDataUrl(
  url: unknown,
  maxBytes = MAX_SCREENSHOT_BYTES
): url is string {
  const body =
    typeof url === 'string' ? RASTER_DATA_URL_RE.exec(url.trim())?.[1] : null;

  if (!body || body.length % 4 !== 0) return false;
  const padding = body.endsWith('==') ? 2 : Number(body.endsWith('='));
  const bytes = (body.length * 3) / 4 - padding;

  return bytes > 0 && bytes <= maxBytes;
}

function sanitizeStroke(raw: unknown, index: number): InkSteerStroke | null {
  if (!isRecord(raw) || !Array.isArray(raw.points)) return null;
  const tool = INK_STEER_TOOLS.find((name) => name === raw.tool);
  const points: InkSteerPoint[] = [];

  if (!tool) return null;
  for (const point of raw.points) {
    if (points.length >= MAX_STROKE_POINTS) break;
    if (!isRecord(point)) continue;
    const { pressure, x, y } = point;

    if (!isFiniteNumber(x) || !isFiniteNumber(y)) continue;
    points.push(
      defined({
        pressure: isFiniteNumber(pressure)
          ? clamp(pressure, 0.05, 1)
          : undefined,
        x: clamp(x, 0, 1),
        y: clamp(y, 0, 1),
      })
    );
  }
  if (!points.length) return null;

  return defined({
    blockId: sanitizeBoundedText(raw.blockId, 96),
    color: safeCanvasColor(raw.color) ?? '#dc2626',
    id: sanitizeBoundedText(raw.id, 64) ?? `stroke-${index + 1}`,
    label: sanitizeBoundedText(raw.label, 160),
    points,
    tool,
    width: isFiniteNumber(raw.width) ? clamp(raw.width, 1, 24) : 3,
  });
}

function sanitizeStrokes(raw: readonly unknown[]): InkSteerStroke[] {
  const strokes: InkSteerStroke[] = [];

  for (const [index, item] of raw.entries()) {
    if (strokes.length >= MAX_INK_STROKES) break;
    const stroke = sanitizeStroke(item, index);

    if (stroke) strokes.push(stroke);
  }

  return strokes;
}

/**
 * Bounds and cleans what a user drew on a reply or a screenshot. The packet
 * holds no SVG: `renderScreenshotSteerSvg` derives it from the strokes.
 */
export function buildInkSteerPacket(
  input: InkSteerTarget &
    Readonly<{
      createdAt?: number;
      packetId?: string;
      strokes: readonly unknown[];
      targetBlockIds?: readonly string[];
    }>
): AgentCanvasInkSteerPacket {
  const strokes = sanitizeStrokes(input.strokes);
  const createdAt = isFiniteNumber(input.createdAt)
    ? Math.trunc(input.createdAt)
    : Date.now();
  const blockIds = [
    ...(input.targetBlockIds ?? []).map((id) => sanitizeBoundedText(id, 96)),
    ...strokes.map(({ blockId }) => blockId),
  ].filter((id) => id !== undefined);
  const side = (value?: number) =>
    isFiniteNumber(value) ? clampSide(value) : undefined;

  return defined({
    createdAt,
    documentId: sanitizeBoundedText(input.documentId, 128),
    instruction:
      sanitizeBoundedText(input.instruction, 2000) ?? 'Apply the marked edits.',
    packetId:
      sanitizeBoundedText(input.packetId, 96) ?? `ink-steer-${createdAt}`,
    revision: sanitizeBoundedText(input.revision, 128),
    roundId: sanitizeBoundedText(input.roundId, 128),
    screenshotHeight: side(input.screenshotHeight),
    screenshotWidth: side(input.screenshotWidth),
    strokes,
    targetBlockIds: [...new Set(blockIds)],
    targetKind: input.targetKind,
  });
}

function strokeSvg(
  stroke: InkSteerStroke,
  width: number,
  height: number
): string {
  const { label, tool } = stroke;
  const xs = stroke.points.map(({ x }) => x * width);
  const ys = stroke.points.map(({ y }) => y * height);
  const pointAt = (x: number, y: number) =>
    `${formatCoord(x)} ${formatCoord(y)}`;
  const color = escapeCanvasXml(stroke.color);
  const paint = `fill="none" stroke="${color}" stroke-width="${formatCoord(stroke.width)}" stroke-linecap="round"`;
  const [startX] = xs;
  const [startY] = ys;
  const endX = xs.at(-1) ?? startX;
  const endY = ys.at(-1) ?? startY;

  if (tool === 'circle' && xs.length > 1) {
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
    const rx = formatCoord(Math.max(6, (right - left) / 2));
    const ry = formatCoord(Math.max(6, (bottom - top) / 2));

    return `<ellipse cx="${formatCoord((left + right) / 2)}" cy="${formatCoord((top + bottom) / 2)}" rx="${rx}" ry="${ry}" ${paint} />`;
  }
  if (tool === 'arrow' && xs.length > 1) {
    const angle = Math.atan2(endY - startY, endX - startX);
    const size = Math.max(10, stroke.width * 3.5);
    const barb = (turn: number) =>
      pointAt(
        endX - size * Math.cos(angle + turn),
        endY - size * Math.sin(angle + turn)
      );
    const tip = pointAt(endX, endY);

    return `<path d="M ${pointAt(startX, startY)} L ${tip} M ${barb(-Math.PI / 6)} L ${tip} L ${barb(Math.PI / 6)}" ${paint} stroke-linejoin="round" />`;
  }
  const path = xs.map((x, i) => `${i ? 'L' : 'M'} ${pointAt(x, ys[i])}`);
  const dash = tool === 'scratchout' ? ' stroke-dasharray="6 4"' : '';
  const line = `<path d="${path.join(' ')}" ${paint} stroke-linejoin="round"${dash} />`;

  if (!label) return line;
  const labelX = clamp(endX + 8, 8, Math.max(8, width - 160));
  const labelY = clamp(endY - 6, 16, Math.max(16, height - 8));

  return line + svgLabel(labelX, labelY, color, 13, label);
}

/** Draws validated strokes as escaped SVG. Only inline raster images get in. */
export function renderScreenshotSteerSvg(
  input: Readonly<{
    contextLabel?: string;
    height?: number;
    screenshotDataUrl?: string;
    strokes: readonly InkSteerStroke[];
    width?: number;
  }>
): ScreenshotSteerSvgResult {
  const width = clampSide(input.width ?? 800);
  const height = clampSide(input.height ?? 500);
  const strokes = sanitizeStrokes(input.strokes);
  const ink = strokes.map((item) => strokeSvg(item, width, height)).join('');
  const { screenshotDataUrl: url } = input;
  const image = isSafeScreenshotDataUrl(url) ? url.trim() : null;
  const label = sanitizeBoundedText(input.contextLabel, 120);
  const box = `x="0" y="0" width="${width}" height="${height}"`;
  const context = image
    ? `<image href="${escapeCanvasXml(image)}" ${box} preserveAspectRatio="xMidYMid meet" />`
    : `<rect ${box} rx="8" fill="#f8fafc" stroke="#e2e8f0" />${
        label ? svgLabel(16, 28, '#475569', 13, label) : ''
      }`;

  return {
    embeddedScreenshot: image !== null,
    height,
    inkAloneSvg: svgDocument(width, height, ink),
    inkOnContextSvg: svgDocument(width, height, context + ink),
    strokeCount: strokes.length,
    width,
  };
}
