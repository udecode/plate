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
  readonly group?: number;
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

function parseChannel(
  token: string,
  pctScale: number,
  clamp: (v: number) => number
): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const isPct = trimmed.endsWith('%');
  const num = Number(isPct ? trimmed.slice(0, -1) : trimmed);
  return Number.isFinite(num)
    ? clamp(isPct ? (num / 100) * pctScale : num)
    : null;
}

function parseFuncArgs(
  body: string
): { readonly alpha?: string; readonly channels: readonly string[] } | null {
  if (body.includes(',')) {
    if (body.includes('/')) return null;
    const parts = body.split(',').map((s) => s.trim());
    return parts.length === 3 || parts.length === 4
      ? { alpha: parts[3], channels: parts.slice(0, 3) }
      : null;
  }
  const slashParts = body.split('/');
  if (slashParts.length > 2) return null;
  const channels = slashParts[0].trim().split(/\s+/u).filter(Boolean);
  const alpha = slashParts.length === 2 ? slashParts[1].trim() : undefined;
  return channels.length === 3 && alpha !== '' ? { alpha, channels } : null;
}

function parseHueDegrees(token: string): number | null {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/u.exec(
    token.trim()
  );
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return null;
  const scale =
    m[2] === 'rad'
      ? 180 / Math.PI
      : m[2] === 'grad'
        ? 0.9
        : m[2] === 'turn'
          ? 360
          : 1;
  return (((val * scale) % 360) + 360) % 360;
}

function parsePercentUnit(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed.endsWith('%')) return null;
  const pct = Number(trimmed.slice(0, -1));
  return Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : null;
}

function hslToRgb(
  h: number,
  s: number,
  l: number
): readonly [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const ch = (n: number) => {
    const k = (n + h / 30) % 12;
    return clampByte((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return [ch(0), ch(8), ch(4)];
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
  if (normalized.startsWith('#')) {
    const rawHex = normalized.slice(1);
    if (/^[0-9a-f]{3,8}$/u.test(rawHex)) {
      const hex =
        rawHex.length === 3 || rawHex.length === 4
          ? rawHex.replace(/./gu, '$&$&')
          : rawHex;
      if (hex.length === 6 || hex.length === 8) {
        return [
          Number.parseInt(hex.slice(0, 2), 16),
          Number.parseInt(hex.slice(2, 4), 16),
          Number.parseInt(hex.slice(4, 6), 16),
          hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1,
        ];
      }
    }
  }
  const funcMatch = /^(rgba?|hsla?)\(\s*([^)]+?)\s*\)$/u.exec(normalized);
  if (funcMatch) {
    const parsed = parseFuncArgs(funcMatch[2]);
    const a = parsed
      ? parsed.alpha !== undefined
        ? parseChannel(parsed.alpha, 1, normalizeOpacity)
        : 1
      : null;
    if (parsed && a !== null) {
      if (funcMatch[1].startsWith('rgb')) {
        const r = parseChannel(parsed.channels[0], 255, clampByte);
        const g = parseChannel(parsed.channels[1], 255, clampByte);
        const b = parseChannel(parsed.channels[2], 255, clampByte);
        if (r !== null && g !== null && b !== null) return [r, g, b, a];
      } else {
        const h = parseHueDegrees(parsed.channels[0]);
        const s = parsePercentUnit(parsed.channels[1]);
        const l = parsePercentUnit(parsed.channels[2]);
        if (h !== null && s !== null && l !== null) {
          return [...hslToRgb(h, s, l), a];
        }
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

// Unit-scaled midpoint Liang-Barsky clipping: immune to float64 delta/slope overflow
// and corner-grazing ping-pong across the full finite float64 coordinate range.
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
  const mx = x0 * 0.5 + x1 * 0.5;
  const my = y0 * 0.5 + y1 * 0.5;
  const hdx = x1 * 0.5 - x0 * 0.5;
  const hdy = y1 * 0.5 - y0 * 0.5;
  const scale = Math.max(Math.abs(hdx), Math.abs(hdy));
  if (scale === 0) {
    return x0 >= minX && x0 <= maxX && y0 >= minY && y0 <= maxY
      ? [x0, y0, x0, y0]
      : null;
  }

  const ux = hdx / scale;
  const uy = hdy / scale;
  let s0 = -scale;
  let s1 = scale;

  for (const [m, u, loB, hiB] of [
    [mx, ux, minX, maxX],
    [my, uy, minY, maxY],
  ] as const) {
    if (u === 0) {
      if (m < loB || m > hiB) return null;
      continue;
    }
    const a = (loB - m) / u;
    const b = (hiB - m) / u;
    if (Math.min(a, b) > s0) s0 = Math.min(a, b);
    if (Math.max(a, b) < s1) s1 = Math.max(a, b);
  }

  if (s0 > s1) {
    const sMid = s0 * 0.5 + s1 * 0.5;
    if (sMid < -scale || sMid > scale) return null;
    const px = mx + sMid * ux;
    const py = my + sMid * uy;
    if (
      px < minX - 1e-6 ||
      px > maxX + 1e-6 ||
      py < minY - 1e-6 ||
      py > maxY + 1e-6
    ) {
      return null;
    }
    s0 = sMid;
    s1 = sMid;
  }

  const ax = Math.max(minX, Math.min(maxX, mx + s0 * ux));
  const ay = Math.max(minY, Math.min(maxY, my + s0 * uy));
  const bx = Math.max(minX, Math.min(maxX, mx + s1 * ux));
  const by = Math.max(minY, Math.min(maxY, my + s1 * uy));
  return Number.isFinite(ax) &&
    Number.isFinite(ay) &&
    Number.isFinite(bx) &&
    Number.isFinite(by)
    ? [ax, ay, bx, by]
    : null;
}

function resolveLineGeometry(
  strokeWidth: number,
  w: number,
  h: number
): { readonly evenShift: number; readonly radius: number } {
  const maxRadius = Math.min(MAX_STROKE_RADIUS, Math.max(w, h));
  const sw = Number.isFinite(strokeWidth)
    ? Math.max(1, Math.round(strokeWidth))
    : 1;
  if (sw <= 1) return { evenShift: 0, radius: 0 };
  if (sw % 2 === 0) {
    return { evenShift: -0.5, radius: Math.min(maxRadius, sw / 2 - 1e-6) };
  }
  return { evenShift: 0, radius: Math.min(maxRadius, (sw - 1) / 2) };
}

function rasterizeCapsule(
  w: number,
  h: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  strokeWidth: number,
  onSpan: (y: number, xLo: number, xHi: number) => void
): void {
  const { evenShift, radius } = resolveLineGeometry(strokeWidth, w, h);
  const pad = Math.ceil(radius) + 1;
  const clipped = clipSegment(
    startX + evenShift,
    startY + evenShift,
    endX + evenShift,
    endY + evenShift,
    -pad,
    -pad,
    w - 1 + pad,
    h - 1 + pad
  );
  if (!clipped) return;

  const [ax, ay, bx, by] = clipped;
  if (radius <= 0) {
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
      if (x0 >= 0 && x0 < w && y0 >= 0 && y0 < h) onSpan(y0, x0, x0);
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

  // Analytical convex capsule scanline rasterization.
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  const rSq = radius * radius;
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - radius));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by) + radius));
  if (minY > maxY) return;

  const nx = len > 0 ? dx / len : 0;
  const ny = len > 0 ? dy / len : 0;
  const absNx = Math.abs(nx);
  const absNy = Math.abs(ny);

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
    if (rowMinX <= rowMaxX) onSpan(y, rowMinX, rowMaxX);
  }
}

function compositeShapeMask(
  raw: Uint8Array,
  rowBytes: number,
  mask: Uint8Array,
  offX: number,
  offY: number,
  boxW: number,
  boxH: number,
  palette: ReadonlyArray<readonly [number, number, number, number]>
): void {
  for (let ly = 0; ly < boxH; ly += 1) {
    const rowBase = (offY + ly) * rowBytes + 1 + offX * 4;
    const mRow = ly * boxW;
    for (let lx = 0; lx < boxW; lx += 1) {
      const bits = mask[mRow + lx];
      if (bits === 0) continue;
      const [r, g, b, rawOp] = palette[bits - 1];
      const op = normalizeOpacity(rawOp);
      if (op <= 0) continue;
      const p = rowBase + lx * 4;
      if (op >= 1) {
        raw[p] = r;
        raw[p + 1] = g;
        raw[p + 2] = b;
      } else {
        const inv = 1 - op;
        raw[p] = Math.round(r * op + raw[p] * inv);
        raw[p + 1] = Math.round(g * op + raw[p + 1] * inv);
        raw[p + 2] = Math.round(b * op + raw[p + 2] * inv);
      }
      raw[p + 3] = 255;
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

  const makeMaskWriter =
    (buf: Uint8Array, offX: number, offY: number, boxW: number, bit: number) =>
    (y: number, xLo: number, xHi: number) => {
      const mRow = (y - offY) * boxW;
      for (let x = xLo; x <= xHi; x += 1) buf[mRow + (x - offX)] |= bit;
    };
  const makePixelWriter = (r: number, g: number, b: number, op: number) => {
    if (op >= 1) {
      return (y: number, xLo: number, xHi: number) => {
        const rowBase = y * rowBytes + 1;
        for (let x = xLo; x <= xHi; x += 1) {
          const p = rowBase + x * 4;
          raw[p] = r;
          raw[p + 1] = g;
          raw[p + 2] = b;
          raw[p + 3] = 255;
        }
      };
    }
    const inv = 1 - op;
    return (y: number, xLo: number, xHi: number) => {
      const rowBase = y * rowBytes + 1;
      for (let x = xLo; x <= xHi; x += 1) {
        const p = rowBase + x * 4;
        raw[p] = Math.round(r * op + raw[p] * inv);
        raw[p + 1] = Math.round(g * op + raw[p + 1] * inv);
        raw[p + 2] = Math.round(b * op + raw[p + 2] * inv);
        raw[p + 3] = 255;
      }
    };
  };

  for (const rect of rects) {
    const baseOpacity = normalizeOpacity(rect.opacity);
    const fillAlpha =
      rect.fillOpacity !== undefined ? normalizeOpacity(rect.fillOpacity) : 1;
    const strokeAlpha =
      rect.strokeOpacity !== undefined
        ? normalizeOpacity(rect.strokeOpacity)
        : 1;
    if (baseOpacity <= 0 || (fillAlpha <= 0 && strokeAlpha <= 0)) continue;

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

    const pad =
      strokeAlpha > 0 && (rect.shape === 'diamond' || rect.shape === 'triangle')
        ? 2
        : 0;
    const offX = Math.max(0, x0 - pad);
    const offY = Math.max(0, y0 - pad);
    const boxW = Math.min(w, x1 + pad) - offX;
    const boxH = Math.min(h, y1 + pad) - offY;
    const mask = new Uint8Array(boxW * boxH);
    const strokeWriter = makeMaskWriter(mask, offX, offY, boxW, 2);
    const strokeEdge = (ex0: number, ey0: number, ex1: number, ey1: number) =>
      rasterizeCapsule(w, h, ex0, ey0, ex1, ey1, 2, strokeWriter);

    if (rect.shape === 'ellipse') {
      const cx = x0 + rw / 2;
      const cy = y0 + rh / 2;
      const rx = Math.max(0.5, rw / 2);
      const ry = Math.max(0.5, rh / 2);
      const innerRx = Math.max(0.5, rx - 1.5);
      const innerRy = Math.max(0.5, ry - 1.5);
      for (let y = y0; y < y1; y += 1) {
        const mRow = (y - offY) * boxW;
        for (let x = x0; x < x1; x += 1) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) > 1) continue;
          mask[mRow + (x - offX)] =
            (fillAlpha > 0 ? 1 : 0) |
            (strokeAlpha > 0 &&
            (dx * dx) / (innerRx * innerRx) + (dy * dy) / (innerRy * innerRy) >
              1
              ? 2
              : 0);
        }
      }
    } else if (rect.shape === 'diamond') {
      const cx = x0 + rw / 2;
      const cy = y0 + rh / 2;
      const rx = Math.max(0.5, rw / 2);
      const ry = Math.max(0.5, rh / 2);
      if (fillAlpha > 0) {
        for (let y = y0; y < y1; y += 1) {
          const mRow = (y - offY) * boxW;
          for (let x = x0; x < x1; x += 1) {
            if (
              Math.abs(x + 0.5 - cx) / rx + Math.abs(y + 0.5 - cy) / ry <=
              1
            ) {
              mask[mRow + (x - offX)] |= 1;
            }
          }
        }
      }
      if (strokeAlpha > 0) {
        strokeEdge(cx, y0, x1 - 1, cy);
        strokeEdge(x1 - 1, cy, cx, y1 - 1);
        strokeEdge(cx, y1 - 1, x0, cy);
        strokeEdge(x0, cy, cx, y0);
      }
    } else if (rect.shape === 'triangle') {
      const cx = x0 + rw / 2;
      if (fillAlpha > 0) {
        for (let y = y0; y < y1; y += 1) {
          const t = rh > 1 ? (y - y0) / (rh - 1) : 1;
          const halfSpan = (rw / 2) * t;
          const minTx = Math.max(x0, Math.floor(cx - halfSpan));
          const maxTx = Math.min(x1 - 1, Math.ceil(cx + halfSpan));
          const mRow = (y - offY) * boxW;
          for (let x = minTx; x <= maxTx; x += 1) mask[mRow + (x - offX)] |= 1;
        }
      }
      if (strokeAlpha > 0) {
        strokeEdge(cx, y0, x1 - 1, y1 - 1);
        strokeEdge(x1 - 1, y1 - 1, x0, y1 - 1);
        strokeEdge(x0, y1 - 1, cx, y0);
      }
    } else {
      for (let y = y0; y < y1; y += 1) {
        const mRow = (y - offY) * boxW;
        for (let x = x0; x < x1; x += 1) {
          mask[mRow + (x - offX)] =
            (fillAlpha > 0 ? 1 : 0) |
            (strokeAlpha > 0 &&
            (x === x0 || x === x1 - 1 || y === y0 || y === y1 - 1)
              ? 2
              : 0);
        }
      }
    }

    const combA = strokeAlpha + fillAlpha * (1 - strokeAlpha);
    const over = (sc: number, fc: number) =>
      combA > 0
        ? Math.round(
            (sc * strokeAlpha + fc * fillAlpha * (1 - strokeAlpha)) / combA
          )
        : 0;
    compositeShapeMask(raw, rowBytes, mask, offX, offY, boxW, boxH, [
      [rect.r, rect.g, rect.b, fillAlpha * baseOpacity],
      [rect.strokeR, rect.strokeG, rect.strokeB, strokeAlpha * baseOpacity],
      [
        over(rect.strokeR, rect.r),
        over(rect.strokeG, rect.g),
        over(rect.strokeB, rect.b),
        combA * baseOpacity,
      ],
    ]);
  }

  const maxLineWidth = Math.min(
    MAX_STROKE_RADIUS * 2 + 1,
    Math.max(w, h) * 2 + 1
  );
  const scaleWidth = (lw: number) =>
    Number.isFinite(lw * safeScale)
      ? Math.min(maxLineWidth, Math.max(1, Math.round(lw * safeScale)))
      : 1;
  const toCanvas = (v: number, off: number) => (v - off) * safeScale;

  const drawLineWith = (
    seg: RasterLine,
    onSpan: (y: number, xLo: number, xHi: number) => void
  ) =>
    rasterizeCapsule(
      w,
      h,
      toCanvas(seg.x0, safeOffsetX),
      toCanvas(seg.y0, safeOffsetY),
      toCanvas(seg.x1, safeOffsetX),
      toCanvas(seg.y1, safeOffsetY),
      scaleWidth(seg.width),
      onSpan
    );

  for (let i = 0; i < lines.length;) {
    const first = lines[i];
    const opacity = normalizeOpacity(first.opacity);
    if (opacity <= 0) {
      i += 1;
      continue;
    }
    if (opacity >= 1) {
      drawLineWith(first, makePixelWriter(first.r, first.g, first.b, 1));
      i += 1;
      continue;
    }

    let endIdx = i + 1;
    const vertices =
      first.group === undefined
        ? new Set<string>([
            `${first.x0},${first.y0}`,
            `${first.x1},${first.y1}`,
          ])
        : null;
    while (endIdx < lines.length) {
      const next = lines[endIdx];
      if (
        next.r !== first.r ||
        next.g !== first.g ||
        next.b !== first.b ||
        normalizeOpacity(next.opacity) !== opacity
      ) {
        break;
      }
      if (first.group !== undefined) {
        if (next.group !== first.group) break;
      } else if (vertices) {
        if (next.group !== undefined || next.width !== first.width) break;
        const k0 = `${next.x0},${next.y0}`;
        const k1 = `${next.x1},${next.y1}`;
        if (!vertices.has(k0) && !vertices.has(k1)) break;
        vertices.add(k0);
        vertices.add(k1);
      }
      endIdx += 1;
    }

    if (endIdx - i === 1) {
      drawLineWith(first, makePixelWriter(first.r, first.g, first.b, opacity));
      i = endIdx;
      continue;
    }

    let minBx = w;
    let minBy = h;
    let maxBx = -1;
    let maxBy = -1;
    for (let k = i; k < endIdx; k += 1) {
      const seg = lines[k];
      const { evenShift, radius } = resolveLineGeometry(
        scaleWidth(seg.width),
        w,
        h
      );
      const pad = Math.ceil(radius) + 1;
      const c = clipSegment(
        toCanvas(seg.x0, safeOffsetX) + evenShift,
        toCanvas(seg.y0, safeOffsetY) + evenShift,
        toCanvas(seg.x1, safeOffsetX) + evenShift,
        toCanvas(seg.y1, safeOffsetY) + evenShift,
        -pad,
        -pad,
        w - 1 + pad,
        h - 1 + pad
      );
      if (!c) continue;
      minBx = Math.min(
        minBx,
        Math.max(0, Math.floor(Math.min(c[0], c[2]) - pad))
      );
      minBy = Math.min(
        minBy,
        Math.max(0, Math.floor(Math.min(c[1], c[3]) - pad))
      );
      maxBx = Math.max(
        maxBx,
        Math.min(w - 1, Math.ceil(Math.max(c[0], c[2]) + pad))
      );
      maxBy = Math.max(
        maxBy,
        Math.min(h - 1, Math.ceil(Math.max(c[1], c[3]) + pad))
      );
    }
    if (minBx <= maxBx && minBy <= maxBy) {
      const boxW = maxBx - minBx + 1;
      const boxH = maxBy - minBy + 1;
      const buf = new Uint8Array(boxW * boxH);
      const writer = makeMaskWriter(buf, minBx, minBy, boxW, 1);
      for (let k = i; k < endIdx; k += 1) drawLineWith(lines[k], writer);
      compositeShapeMask(raw, rowBytes, buf, minBx, minBy, boxW, boxH, [
        [first.r, first.g, first.b, opacity],
      ]);
    }
    i = endIdx;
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
