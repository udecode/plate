import { crc32 } from '../../../core/crc32';

export interface RasterRect {
  readonly b: number;
  readonly fillOpacity?: number;
  readonly g: number;
  readonly height: number;
  readonly opacity: number;
  readonly r: number;
  readonly shape: 'diamond' | 'ellipse' | 'rectangle' | 'triangle';
  readonly strokeB: number;
  readonly strokeG: number;
  readonly strokeOpacity?: number;
  readonly strokeR: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

export interface RasterLine {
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

const MAX_PNG_DIMENSION = 4096;
const MAX_STROKE_RADIUS = 64;

const NAMED_COLORS: Readonly<
  Record<string, readonly [number, number, number]>
> = {
  amber: [254, 243, 199],
  aqua: [0, 255, 255],
  black: [24, 24, 27],
  blue: [219, 234, 254],
  coral: [255, 127, 80],
  crimson: [220, 20, 60],
  cyan: [0, 255, 255],
  fuchsia: [255, 0, 255],
  gold: [255, 215, 0],
  gray: [228, 228, 231],
  green: [220, 252, 231],
  grey: [228, 228, 231],
  indigo: [75, 0, 130],
  lime: [0, 255, 0],
  magenta: [255, 0, 255],
  maroon: [128, 0, 0],
  navy: [0, 0, 128],
  olive: [128, 128, 0],
  orange: [255, 237, 213],
  pink: [252, 231, 243],
  purple: [243, 232, 255],
  red: [254, 226, 226],
  silver: [192, 192, 192],
  slate: [100, 116, 139],
  teal: [0, 128, 128],
  violet: [238, 130, 238],
  white: [255, 255, 255],
  yellow: [254, 249, 195],
};

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

function normalizeOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return 1;
  if (opacity <= 0) return 0;
  if (opacity >= 1) return 1;
  return opacity;
}

function clampDimension(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_PNG_DIMENSION, Math.max(1, Math.round(value)));
}

function parseRgbChannel(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? clampByte((pct / 100) * 255) : null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? clampByte(num) : null;
}

function parseAlphaChannel(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? normalizeOpacity(pct / 100) : null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? normalizeOpacity(num) : null;
}

export function parseColorRgb(
  color: string | undefined
): readonly [number, number, number, number] {
  if (!color) return [254, 249, 195, 1];
  const normalized = color.trim().toLowerCase();
  if (normalized === 'transparent' || normalized === 'none') {
    return [0, 0, 0, 0];
  }
  if (Object.hasOwn(NAMED_COLORS, normalized)) {
    const [r, g, b] = NAMED_COLORS[normalized];
    return [r, g, b, 1];
  }
  const hex = normalized.startsWith('#') ? normalized.slice(1) : '';
  if (hex.length === 3 && /^[0-9a-f]{3}$/u.test(hex)) {
    return [
      Number.parseInt(hex[0] + hex[0], 16),
      Number.parseInt(hex[1] + hex[1], 16),
      Number.parseInt(hex[2] + hex[2], 16),
      1,
    ];
  }
  if (hex.length === 4 && /^[0-9a-f]{4}$/u.test(hex)) {
    return [
      Number.parseInt(hex[0] + hex[0], 16),
      Number.parseInt(hex[1] + hex[1], 16),
      Number.parseInt(hex[2] + hex[2], 16),
      Number.parseInt(hex[3] + hex[3], 16) / 255,
    ];
  }
  if (hex.length === 6 && /^[0-9a-f]{6}$/u.test(hex)) {
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      1,
    ];
  }
  if (hex.length === 8 && /^[0-9a-f]{8}$/u.test(hex)) {
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      Number.parseInt(hex.slice(6, 8), 16) / 255,
    ];
  }
  const rgbMatch = /^rgba?\(\s*([^)]+?)\s*\)$/u.exec(normalized);
  if (rgbMatch) {
    const body = rgbMatch[1];
    let rgbParts: string[];
    let alphaPart: string | undefined;
    if (body.includes(',')) {
      const parts = body.split(',').map((s) => s.trim());
      if (parts.length === 3 || parts.length === 4) {
        rgbParts = parts.slice(0, 3);
        alphaPart = parts[3];
      } else {
        rgbParts = [];
      }
    } else {
      const [left, right] = body.split('/');
      rgbParts = left ? left.trim().split(/\s+/u) : [];
      alphaPart = right?.trim();
    }
    if (rgbParts.length === 3) {
      const r = parseRgbChannel(rgbParts[0]);
      const g = parseRgbChannel(rgbParts[1]);
      const b = parseRgbChannel(rgbParts[2]);
      const a = alphaPart !== undefined ? parseAlphaChannel(alphaPart) : 1;
      if (r !== null && g !== null && b !== null && a !== null) {
        return [r, g, b, a];
      }
    }
  }
  return [226, 232, 240, 1];
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(
    8 + data.length,
    crc32(out.subarray(4, 8 + data.length)),
    false
  );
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
    const nlen = ~len & 0xff_ff;
    out[offset] = pos + len >= raw.length ? 1 : 0;
    offset += 1;
    out[offset] = len & 0xff;
    offset += 1;
    out[offset] = (len >>> 8) & 0xff;
    offset += 1;
    out[offset] = nlen & 0xff;
    offset += 1;
    out[offset] = (nlen >>> 8) & 0xff;
    offset += 1;
    out.set(raw.subarray(pos, pos + len), offset);
    offset += len;
    let i = pos;
    const end = pos + len;
    while (i < end) {
      const chunkEnd = Math.min(end, i + 5552);
      for (; i < chunkEnd; i += 1) {
        s1 += raw[i];
        s2 += s1;
      }
      s1 %= 65_521;
      s2 %= 65_521;
    }
    if (raw.length === 0) break;
  }

  new DataView(out.buffer).setUint32(offset, ((s2 << 16) | s1) >>> 0, false);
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
  rawOpacity: number
): void {
  const opacity = normalizeOpacity(rawOpacity);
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

const OUTCODE_INSIDE = 0;
const OUTCODE_LEFT = 1;
const OUTCODE_RIGHT = 2;
const OUTCODE_BOTTOM = 4;
const OUTCODE_TOP = 8;

function computeOutcode(
  x: number,
  y: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): number {
  let code = OUTCODE_INSIDE;
  if (x < minX) code |= OUTCODE_LEFT;
  else if (x > maxX) code |= OUTCODE_RIGHT;
  if (y < minY) code |= OUTCODE_TOP;
  else if (y > maxY) code |= OUTCODE_BOTTOM;
  return code;
}

function clipSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): readonly [number, number, number, number] | null {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1)
  ) {
    return null;
  }
  // Halved deltas stay finite across the entire finite float64 range (no Infinity overflow).
  const hdx = x1 * 0.5 - x0 * 0.5;
  const hdy = y1 * 0.5 - y0 * 0.5;
  const bcx = (minX + maxX) * 0.5;
  const bcy = (minY + maxY) * 0.5;
  const mx = x0 * 0.5 + x1 * 0.5;
  const my = y0 * 0.5 + y1 * 0.5;

  let refX = mx;
  let refY = my;
  let bestDist = Math.abs(mx - bcx) + Math.abs(my - bcy);
  const d0 = Math.abs(x0 - bcx) + Math.abs(y0 - bcy);
  if (d0 < bestDist) {
    bestDist = d0;
    refX = x0;
    refY = y0;
  }
  const d1 = Math.abs(x1 - bcx) + Math.abs(y1 - bcy);
  if (d1 < bestDist) {
    refX = x1;
    refY = y1;
  }

  let ax = x0;
  let ay = y0;
  let bx = x1;
  let by = y1;
  let code0 = computeOutcode(ax, ay, minX, minY, maxX, maxY);
  let code1 = computeOutcode(bx, by, minX, minY, maxX, maxY);

  for (let iter = 0; iter < 16; iter += 1) {
    if ((code0 | code1) === 0) {
      return [
        Math.max(minX, Math.min(maxX, ax)),
        Math.max(minY, Math.min(maxY, ay)),
        Math.max(minX, Math.min(maxX, bx)),
        Math.max(minY, Math.min(maxY, by)),
      ];
    }
    if ((code0 & code1) !== 0) return null;

    const outCode = code0 !== 0 ? code0 : code1;
    let nx = 0;
    let ny = 0;
    if ((outCode & OUTCODE_TOP) !== 0) {
      if (hdy === 0) return null;
      ny = minY;
      nx = refX + (minY - refY) * (hdx / hdy);
    } else if ((outCode & OUTCODE_BOTTOM) !== 0) {
      if (hdy === 0) return null;
      ny = maxY;
      nx = refX + (maxY - refY) * (hdx / hdy);
    } else if ((outCode & OUTCODE_RIGHT) !== 0) {
      if (hdx === 0) return null;
      nx = maxX;
      ny = refY + (maxX - refX) * (hdy / hdx);
    } else {
      if (hdx === 0) return null;
      nx = minX;
      ny = refY + (minX - refX) * (hdy / hdx);
    }
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;

    if (outCode === code0) {
      ax = nx;
      ay = ny;
      code0 = computeOutcode(ax, ay, minX, minY, maxX, maxY);
    } else {
      bx = nx;
      by = ny;
      code1 = computeOutcode(bx, by, minX, minY, maxX, maxY);
    }
  }
  return null;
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
  rawOpacity: number,
  strokeWidth: number
): void {
  const opacity = normalizeOpacity(rawOpacity);
  if (opacity <= 0) return;

  const maxRadius = Math.min(MAX_STROKE_RADIUS, Math.max(w, h));
  const radius = Number.isFinite(strokeWidth)
    ? Math.min(maxRadius, Math.max(0, (strokeWidth - 1) / 2))
    : 0;
  const pad = Math.ceil(radius);
  const clipped = clipSegment(
    startX,
    startY,
    endX,
    endY,
    -pad,
    -pad,
    w - 1 + pad,
    h - 1 + pad
  );
  if (!clipped) return;

  const ax = clipped[0];
  const ay = clipped[1];
  const bx = clipped[2];
  const by = clipped[3];

  if (radius <= 0.5) {
    let x0 = Math.round(ax);
    let y0 = Math.round(ay);
    const x1 = Math.round(bx);
    const y1 = Math.round(by);
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      blendPixel(raw, rowBytes, w, h, x0, y0, r, g, b, opacity);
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
    return;
  }

  // Analytical convex capsule scanline rasterization: computes the exact [xLo, xHi]
  // covered span per scanline in O(1) without per-pixel distance checks, blending each
  // covered pixel at most once per segment.
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const len = Math.sqrt(lenSq);
  const rSq = radius * radius;
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - radius));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by) + radius));
  if (minY > maxY) return;

  const nx = len > 0 ? dx / len : 0;
  const ny = len > 0 ? dy / len : 0;
  const absNx = Math.abs(nx);
  const absNy = Math.abs(ny);
  const opaque = opacity >= 1;
  const invOpacity = 1 - opacity;

  for (let y = minY; y <= maxY; y += 1) {
    let spanMin = Number.POSITIVE_INFINITY;
    let spanMax = Number.NEGATIVE_INFINITY;

    const dyA = y - ay;
    const remA = rSq - dyA * dyA;
    if (remA >= 0) {
      const hSpan = Math.sqrt(remA);
      if (ax - hSpan < spanMin) spanMin = ax - hSpan;
      if (ax + hSpan > spanMax) spanMax = ax + hSpan;
    }

    if (len > 0) {
      const dyB = y - by;
      const remB = rSq - dyB * dyB;
      if (remB >= 0) {
        const hSpan = Math.sqrt(remB);
        if (bx - hSpan < spanMin) spanMin = bx - hSpan;
        if (bx + hSpan > spanMax) spanMax = bx + hSpan;
      }

      // Oriented rectangle between endpoints: |-(x-ax)*ny + (y-ay)*nx| <= r and 0 <= (x-ax)*nx + (y-ay)*ny <= len
      let stripLo = Number.NEGATIVE_INFINITY;
      let stripHi = Number.POSITIVE_INFINITY;
      let validStrip = true;
      if (absNy > 1e-9) {
        const center = ax + (dyA * nx) / ny;
        const half = radius / absNy;
        stripLo = center - half;
        stripHi = center + half;
      } else if (Math.abs(dyA) > radius) {
        validStrip = false;
      }
      if (validStrip) {
        if (absNx > 1e-9) {
          const p0 = ax - (dyA * ny) / nx;
          const p1 = ax + (len - dyA * ny) / nx;
          const lo2 = Math.min(p0, p1);
          const hi2 = Math.max(p0, p1);
          if (lo2 > stripLo) stripLo = lo2;
          if (hi2 < stripHi) stripHi = hi2;
        } else {
          const proj = dyA * ny;
          if (proj < 0 || proj > len) validStrip = false;
        }
      }
      if (validStrip && stripLo <= stripHi) {
        if (stripLo < spanMin) spanMin = stripLo;
        if (stripHi > spanMax) spanMax = stripHi;
      }
    }

    if (spanMin > spanMax) continue;
    const rowMinX = Math.max(0, Math.ceil(spanMin));
    const rowMaxX = Math.min(w - 1, Math.floor(spanMax));
    if (rowMinX > rowMaxX) continue;
    const rowBase = y * rowBytes + 1;
    if (opaque) {
      for (let x = rowMinX; x <= rowMaxX; x += 1) {
        const p = rowBase + x * 4;
        raw[p] = r;
        raw[p + 1] = g;
        raw[p + 2] = b;
        raw[p + 3] = 255;
      }
    } else {
      for (let x = rowMinX; x <= rowMaxX; x += 1) {
        const p = rowBase + x * 4;
        raw[p] = Math.round(r * opacity + raw[p] * invOpacity);
        raw[p + 1] = Math.round(g * opacity + raw[p + 1] * invOpacity);
        raw[p + 2] = Math.round(b * opacity + raw[p + 2] * invOpacity);
        raw[p + 3] = 255;
      }
    }
  }
}

export function encodeMinimalRgbaPng(
  width: number,
  height: number,
  rects: readonly RasterRect[],
  lines: readonly RasterLine[],
  offsetX: number,
  offsetY: number,
  scale: number
): Uint8Array {
  const w = clampDimension(width);
  const h = clampDimension(height);
  const safeOffsetX = Number.isFinite(offsetX) ? offsetX : 0;
  const safeOffsetY = Number.isFinite(offsetY) ? offsetY : 0;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const rowBytes = 1 + w * 4;
  const raw = new Uint8Array(rowBytes * h);

  // White opaque background
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    raw.fill(255, rowStart + 1, rowStart + rowBytes);
  }

  for (const rect of rects) {
    const baseOpacity = normalizeOpacity(rect.opacity);
    const fillOpacity =
      baseOpacity *
      (rect.fillOpacity !== undefined ? normalizeOpacity(rect.fillOpacity) : 1);
    const strokeOpacity =
      baseOpacity *
      (rect.strokeOpacity !== undefined
        ? normalizeOpacity(rect.strokeOpacity)
        : 1);
    if (fillOpacity <= 0 && strokeOpacity <= 0) continue;

    const rawX0 = (rect.x - safeOffsetX) * safeScale;
    const rawY0 = (rect.y - safeOffsetY) * safeScale;
    const rawX1 = (rect.x + rect.width - safeOffsetX) * safeScale;
    const rawY1 = (rect.y + rect.height - safeOffsetY) * safeScale;
    if (
      !Number.isFinite(rawX0) ||
      !Number.isFinite(rawY0) ||
      !Number.isFinite(rawX1) ||
      !Number.isFinite(rawY1)
    ) {
      continue;
    }
    const x0 = Math.max(0, Math.floor(rawX0));
    const y0 = Math.max(0, Math.floor(rawY0));
    const x1 = Math.min(w, Math.ceil(rawX1));
    const y1 = Math.min(h, Math.ceil(rawY1));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) continue;

    const strokeEdge = (ex0: number, ey0: number, ex1: number, ey1: number) =>
      drawRasterLine(
        raw,
        rowBytes,
        w,
        h,
        ex0,
        ey0,
        ex1,
        ey1,
        rect.strokeR,
        rect.strokeG,
        rect.strokeB,
        strokeOpacity,
        2
      );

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
          if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) > 1) continue;
          const isBorder =
            (dx * dx) / (innerRx * innerRx) + (dy * dy) / (innerRy * innerRy) >
            1;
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
            isBorder ? strokeOpacity : fillOpacity
          );
        }
      }
    } else if (rect.shape === 'diamond') {
      const cx = x0 + rw / 2;
      const cy = y0 + rh / 2;
      const rx = Math.max(0.5, rw / 2);
      const ry = Math.max(0.5, rh / 2);
      if (fillOpacity > 0) {
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            if (Math.abs(x + 0.5 - cx) / rx + Math.abs(y + 0.5 - cy) / ry > 1) {
              continue;
            }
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
              fillOpacity
            );
          }
        }
      }
      strokeEdge(cx, y0, x1 - 1, cy);
      strokeEdge(x1 - 1, cy, cx, y1 - 1);
      strokeEdge(cx, y1 - 1, x0, cy);
      strokeEdge(x0, cy, cx, y0);
    } else if (rect.shape === 'triangle') {
      const cx = x0 + rw / 2;
      if (fillOpacity > 0) {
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
              fillOpacity
            );
          }
        }
      }
      strokeEdge(cx, y0, x1 - 1, y1 - 1);
      strokeEdge(x1 - 1, y1 - 1, x0, y1 - 1);
      strokeEdge(x0, y1 - 1, cx, y0);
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
            isBorder ? strokeOpacity : fillOpacity
          );
        }
      }
    }
  }

  const maxLineWidth = Math.min(
    MAX_STROKE_RADIUS * 2 + 1,
    Math.max(w, h) * 2 + 1
  );
  for (const line of lines) {
    const scaledWidth = Number.isFinite(line.width * safeScale)
      ? Math.min(maxLineWidth, Math.max(1, Math.round(line.width * safeScale)))
      : 1;
    drawRasterLine(
      raw,
      rowBytes,
      w,
      h,
      (line.x0 - safeOffsetX) * safeScale,
      (line.y0 - safeOffsetY) * safeScale,
      (line.x1 - safeOffsetX) * safeScale,
      (line.y1 - safeOffsetY) * safeScale,
      line.r,
      line.g,
      line.b,
      line.opacity,
      scaledWidth
    );
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', encodeUncompressedZlib(raw));
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let cursor = 0;
  for (const part of [sig, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
