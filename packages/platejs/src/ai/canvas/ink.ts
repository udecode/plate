import { isRecord } from '../../internal/engine-kit';
import {
  isFiniteNumber,
  clamp,
  sanitizeBoundedText,
  isSafeCanvasColor,
  escapeCanvasXml,
  formatCoord,
} from './drawing';

const MAX_CANVAS_INK_STROKES = 128;

const MAX_CANVAS_STROKE_POINTS = 512;

const MAX_CANVAS_STROKE_LABEL_CHARS = 160;

const MAX_CANVAS_INSTRUCTION_CHARS = 2000;

const MAX_CANVAS_SCREENSHOT_BYTES = 4 * 1024 * 1024;

const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;

const INK_STEER_TOOLS = new Set([
  'arrow',
  'callout',
  'circle',
  'pen',
  'scratchout',
]);

/** Annotation stroke tool supported on the agent ink-steer overlay. */
export type InkSteerTool =
  | 'arrow'
  | 'callout'
  | 'circle'
  | 'pen'
  | 'scratchout';

/** Normalized canvas coordinate and optional stylus pressure sample along an ink steer stroke. */
export type InkSteerPoint = Readonly<{
  pressure?: number;
  x: number;
  y: number;
}>;

/** Single hand-drawn steer annotation attached to an assistant reply block or screenshot. */
export type InkSteerStroke = Readonly<{
  blockId?: string;
  color: string;
  id: string;
  label?: string;
  points: readonly InkSteerPoint[];
  tool: InkSteerTool;
  width: number;
}>;

/** Structured steer payload bundling drawn strokes, target blocks, and user instruction for the next model turn. */
export type AgentCanvasInkSteerPacket = Readonly<{
  createdAt: number;
  documentId?: string;
  instruction: string;
  packetId: string;
  revision?: string;
  roundId?: string;
  screenshotHeight?: number;
  screenshotWidth?: number;
  strokes: readonly InkSteerStroke[];
  targetBlockIds: readonly string[];
  targetKind: 'reply' | 'screenshot';
}>;

/** Rendered SVG artifacts pairing user ink strokes alone and composited over a vetted screenshot. */
export type ScreenshotSteerSvgResult = Readonly<{
  embeddedScreenshot: boolean;
  height: number;
  inkAloneSvg: string;
  inkOnContextSvg: string;
  strokeCount: number;
  width: number;
}>;

/** Validates that a screenshot data URL uses an allowed raster image MIME type within byte limits. */
export function isSafeScreenshotDataUrl(
  url: unknown,
  maxBytes = MAX_CANVAS_SCREENSHOT_BYTES
): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  const match = SAFE_RASTER_DATA_URL_RE.exec(trimmed);
  if (!match) return false;
  const base64Body = match[2] ?? '';
  if (base64Body.length === 0 || base64Body.length % 4 !== 0) return false;
  const padding = base64Body.endsWith('==')
    ? 2
    : base64Body.endsWith('=')
      ? 1
      : 0;
  const decodedBytes = Math.floor((base64Body.length * 3) / 4) - padding;
  return decodedBytes > 0 && decodedBytes <= maxBytes;
}

function sanitizeInkSteerStroke(
  raw: unknown,
  fallbackIndex = 0
): InkSteerStroke | null {
  if (!isRecord(raw)) return null;
  const tool =
    typeof raw.tool === 'string' && INK_STEER_TOOLS.has(raw.tool)
      ? (raw.tool as InkSteerTool)
      : null;
  if (!tool) return null;
  if (!Array.isArray(raw.points) || raw.points.length === 0) return null;

  const points: InkSteerPoint[] = [];
  for (const pt of raw.points) {
    if (points.length >= MAX_CANVAS_STROKE_POINTS) break;
    if (!isRecord(pt) || !isFiniteNumber(pt.x) || !isFiniteNumber(pt.y)) {
      continue;
    }
    const pressure = isFiniteNumber(pt.pressure)
      ? clamp(pt.pressure, 0.05, 1)
      : undefined;
    points.push({
      ...(pressure === undefined ? {} : { pressure }),
      x: clamp(pt.x, 0, 1),
      y: clamp(pt.y, 0, 1),
    });
  }
  if (points.length === 0) return null;

  const id = sanitizeBoundedText(raw.id, 64) ?? `stroke-${fallbackIndex + 1}`;
  const color = isSafeCanvasColor(raw.color) ? raw.color.trim() : '#dc2626';
  const width = isFiniteNumber(raw.width) ? clamp(raw.width, 1, 24) : 3;
  const blockId = sanitizeBoundedText(raw.blockId, 96);
  const label = sanitizeBoundedText(raw.label, MAX_CANVAS_STROKE_LABEL_CHARS);

  return {
    ...(blockId ? { blockId } : {}),
    color,
    id,
    ...(label ? { label } : {}),
    points,
    tool,
    width,
  };
}

/**
 * Build a validated, client-SVG-free Ink steer packet for either an assistant
 * reply (block-anchored) or a screenshot/UI card (normalized `[0..1]` vector
 * strokes). Call `renderScreenshotSteerSvg` to derive SVG on demand.
 */
export function buildInkSteerPacket(
  input: Readonly<{
    createdAt?: number;
    documentId?: string;
    instruction: string;
    packetId?: string;
    revision?: string;
    roundId?: string;
    screenshotHeight?: number;
    screenshotWidth?: number;
    strokes: readonly unknown[];
    targetBlockIds?: readonly string[];
    targetKind: 'reply' | 'screenshot';
  }>
): AgentCanvasInkSteerPacket {
  const strokes: InkSteerStroke[] = [];
  for (let i = 0; i < input.strokes.length; i += 1) {
    if (strokes.length >= MAX_CANVAS_INK_STROKES) break;
    const stroke = sanitizeInkSteerStroke(input.strokes[i], i);
    if (stroke) strokes.push(stroke);
  }

  const blockIdSet = new Set<string>();
  for (const id of input.targetBlockIds ?? []) {
    const cleaned = sanitizeBoundedText(id, 96);
    if (cleaned) blockIdSet.add(cleaned);
  }
  for (const stroke of strokes) {
    if (stroke.blockId) blockIdSet.add(stroke.blockId);
  }

  const instruction =
    sanitizeBoundedText(input.instruction, MAX_CANVAS_INSTRUCTION_CHARS) ??
    'Apply the marked edits.';
  const createdAt = isFiniteNumber(input.createdAt)
    ? Math.trunc(input.createdAt)
    : Date.now();
  const packetId =
    sanitizeBoundedText(input.packetId, 96) ?? `ink-steer-${createdAt}`;
  const documentId = sanitizeBoundedText(input.documentId, 128);
  const revision = sanitizeBoundedText(input.revision, 128);
  const roundId = sanitizeBoundedText(input.roundId, 128);
  const screenshotWidth = isFiniteNumber(input.screenshotWidth)
    ? clamp(Math.round(input.screenshotWidth), 64, 4096)
    : undefined;
  const screenshotHeight = isFiniteNumber(input.screenshotHeight)
    ? clamp(Math.round(input.screenshotHeight), 64, 4096)
    : undefined;

  return {
    createdAt,
    ...(documentId ? { documentId } : {}),
    instruction,
    packetId,
    ...(revision ? { revision } : {}),
    ...(roundId ? { roundId } : {}),
    ...(screenshotHeight === undefined ? {} : { screenshotHeight }),
    ...(screenshotWidth === undefined ? {} : { screenshotWidth }),
    strokes,
    targetBlockIds: [...blockIdSet],
    targetKind: input.targetKind,
  };
}

function renderStrokeSvgElement(
  stroke: InkSteerStroke,
  width: number,
  height: number
): string {
  const scaled = stroke.points.map((pt) => ({
    x: pt.x * width,
    y: pt.y * height,
  }));
  const first = scaled[0];
  if (!first) return '';
  const last = scaled.at(-1) ?? first;
  const color = escapeCanvasXml(stroke.color);
  const sw = formatCoord(stroke.width);

  if (stroke.tool === 'circle' && scaled.length >= 2) {
    let minX = first.x;
    let maxX = first.x;
    let minY = first.y;
    let maxY = first.y;
    for (const pt of scaled) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = Math.max(6, (maxX - minX) / 2);
    const ry = Math.max(6, (maxY - minY) / 2);
    return `<ellipse cx="${formatCoord(cx)}" cy="${formatCoord(cy)}" rx="${formatCoord(rx)}" ry="${formatCoord(ry)}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" />`;
  }

  if (stroke.tool === 'arrow' && scaled.length >= 2) {
    const angle = Math.atan2(last.y - first.y, last.x - first.x);
    const headLen = Math.max(10, stroke.width * 3.5);
    const leftX = last.x - headLen * Math.cos(angle - Math.PI / 6);
    const leftY = last.y - headLen * Math.sin(angle - Math.PI / 6);
    const rightX = last.x - headLen * Math.cos(angle + Math.PI / 6);
    const rightY = last.y - headLen * Math.sin(angle + Math.PI / 6);
    const path = `M ${formatCoord(first.x)} ${formatCoord(first.y)} L ${formatCoord(last.x)} ${formatCoord(last.y)} M ${formatCoord(leftX)} ${formatCoord(leftY)} L ${formatCoord(last.x)} ${formatCoord(last.y)} L ${formatCoord(rightX)} ${formatCoord(rightY)}`;
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`;
  }

  const d = scaled
    .map(
      (pt, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${formatCoord(pt.x)} ${formatCoord(pt.y)}`
    )
    .join(' ');
  const dash = stroke.tool === 'scratchout' ? ' stroke-dasharray="6 4"' : '';
  const pathEl = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${dash} />`;

  if (!stroke.label) return pathEl;
  const labelX = clamp(last.x + 8, 8, Math.max(8, width - 160));
  const labelY = clamp(last.y - 6, 16, Math.max(16, height - 8));
  return `${pathEl}<text x="${formatCoord(labelX)}" y="${formatCoord(labelY)}" fill="${color}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">${escapeCanvasXml(stroke.label)}</text>`;
}

/**
 * Derive deterministic, XML-escaped vector SVGs (`inkAloneSvg` and
 * `inkOnContextSvg`) strictly from validated strokes. Only verified base64
 * raster screenshots (`data:image/(png|jpeg|webp);base64,...`) are embedded.
 */
export function renderScreenshotSteerSvg(
  input: Readonly<{
    contextLabel?: string;
    height?: number;
    screenshotDataUrl?: string;
    strokes: readonly InkSteerStroke[];
    width?: number;
  }>
): ScreenshotSteerSvgResult {
  const width = clamp(Math.round(input.width ?? 800), 64, 4096);
  const height = clamp(Math.round(input.height ?? 500), 64, 4096);
  const validStrokes: InkSteerStroke[] = [];
  for (let i = 0; i < input.strokes.length; i += 1) {
    if (validStrokes.length >= MAX_CANVAS_INK_STROKES) break;
    const cleaned = sanitizeInkSteerStroke(input.strokes[i], i);
    if (cleaned) validStrokes.push(cleaned);
  }

  const markup = validStrokes
    .map((stroke) => renderStrokeSvgElement(stroke, width, height))
    .join('');

  const inkAloneSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${markup}</svg>`;

  const safeScreenshotUrl =
    typeof input.screenshotDataUrl === 'string' &&
    isSafeScreenshotDataUrl(input.screenshotDataUrl)
      ? input.screenshotDataUrl.trim()
      : null;
  const embeddedScreenshot = safeScreenshotUrl !== null;
  const safeLabel = sanitizeBoundedText(input.contextLabel, 120);
  const contextBg = safeScreenshotUrl
    ? `<image href="${escapeCanvasXml(safeScreenshotUrl)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet" />`
    : `<rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="#f8fafc" stroke="#e2e8f0" />${
        safeLabel
          ? `<text x="16" y="28" fill="#475569" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">${escapeCanvasXml(safeLabel)}</text>`
          : ''
      }`;

  const inkOnContextSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${contextBg}${markup}</svg>`;

  return {
    embeddedScreenshot,
    height,
    inkAloneSvg,
    inkOnContextSvg,
    strokeCount: validStrokes.length,
    width,
  };
}
