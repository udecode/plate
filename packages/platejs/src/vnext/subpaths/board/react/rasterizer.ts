import { crc32 } from '../../../core/crc32';

export interface RasterRect {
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

const MAX_STROKE_RADIUS = 64;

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

export function parseColorRgb(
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
    for (let i = 0; i < len; i += 1) {
      const b = raw[pos + i];
      out[offset] = b;
      offset += 1;
      s1 = (s1 + b) % 65_521;
      s2 = (s2 + s1) % 65_521;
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
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;

  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (!Number.isFinite(r)) return false;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !clip(-dx, x0 - minX) ||
    !clip(dx, maxX - x0) ||
    !clip(-dy, y0 - minY) ||
    !clip(dy, maxY - y0)
  ) {
    return null;
  }
  const cx0 = x0 + t0 * dx;
  const cy0 = y0 + t0 * dy;
  const cx1 = x0 + t1 * dx;
  const cy1 = y0 + t1 * dy;
  if (
    !Number.isFinite(cx0) ||
    !Number.isFinite(cy0) ||
    !Number.isFinite(cx1) ||
    !Number.isFinite(cy1)
  ) {
    return null;
  }
  return [
    Math.max(minX, Math.min(maxX, Math.round(cx0))),
    Math.max(minY, Math.min(maxY, Math.round(cy0))),
    Math.max(minX, Math.min(maxX, Math.round(cx1))),
    Math.max(minY, Math.min(maxY, Math.round(cy1))),
  ];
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
  const maxRadius = Math.min(MAX_STROKE_RADIUS, Math.max(w, h));
  const radius = Number.isFinite(strokeWidth)
    ? Math.min(maxRadius, Math.max(0, Math.floor((strokeWidth - 1) / 2)))
    : 0;
  const clipped = clipSegment(
    startX,
    startY,
    endX,
    endY,
    -radius,
    -radius,
    w - 1 + radius,
    h - 1 + radius
  );
  if (!clipped) return;

  let x0 = clipped[0];
  let y0 = clipped[1];
  const x1 = clipped[2];
  const y1 = clipped[3];
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    const oyMin = Math.max(-radius, -y0);
    const oyMax = Math.min(radius, h - 1 - y0);
    const oxMin = Math.max(-radius, -x0);
    const oxMax = Math.min(radius, w - 1 - x0);
    for (let oy = oyMin; oy <= oyMax; oy += 1) {
      for (let ox = oxMin; ox <= oxMax; ox += 1) {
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

export function encodeMinimalRgbaPng(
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
    raw.fill(255, rowStart + 1, rowStart + rowBytes);
  }

  for (const rect of rects) {
    const rawX0 = (rect.x - offsetX) * scale;
    const rawY0 = (rect.y - offsetY) * scale;
    const rawX1 = (rect.x + rect.width - offsetX) * scale;
    const rawY1 = (rect.y + rect.height - offsetY) * scale;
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
        rect.opacity,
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
            rect.opacity
          );
        }
      }
      strokeEdge(cx, y0, x1 - 1, cy);
      strokeEdge(x1 - 1, cy, cx, y1 - 1);
      strokeEdge(cx, y1 - 1, x0, cy);
      strokeEdge(x0, cy, cx, y0);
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
            rect.opacity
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
    const scaledWidth = Number.isFinite(line.width * scale)
      ? Math.min(maxLineWidth, Math.max(1, Math.round(line.width * scale)))
      : 1;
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
