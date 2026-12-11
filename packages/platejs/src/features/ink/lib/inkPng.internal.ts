import type { InkBrush, InkSample } from './BaseInkPlugin';
import { inkWorkMetrics } from './inkDiff.internal';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_RASTER_SIDE = 800;
const MAX_STORE_BLOCK = 65_535;
const ADLER_MOD = 65_521;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let i = 0; i < 256; i += 1) {
    let c = i;

    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }

  return table;
})();

const writeU32BE = (buf: Uint8Array, offset: number, value: number) => {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
};

const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);

  writeU32BE(out, 0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);

  let crc = 0xff_ff_ff_ff;

  for (let i = 4; i < 8 + data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  }
  writeU32BE(out, 8 + data.length, (crc ^ 0xff_ff_ff_ff) >>> 0);

  return out;
};

const encodeZlibStored = (raw: Uint8Array): Uint8Array => {
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_STORE_BLOCK));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);

  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let offset = 0;

  for (let i = 0; i < blockCount; i += 1) {
    const len = Math.min(MAX_STORE_BLOCK, raw.length - offset);
    const nlen = ~len & 0xff_ff;

    out[pos] = i === blockCount - 1 ? 1 : 0;
    out[pos + 1] = len & 0xff;
    out[pos + 2] = (len >>> 8) & 0xff;
    out[pos + 3] = nlen & 0xff;
    out[pos + 4] = (nlen >>> 8) & 0xff;
    pos += 5;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
    offset += len;
  }

  let s1 = 1;
  let s2 = 0;

  for (const byte of raw) {
    s1 = (s1 + byte) % ADLER_MOD;
    s2 = (s2 + s1) % ADLER_MOD;
  }
  writeU32BE(out, pos, ((s2 << 16) | s1) >>> 0);

  return out;
};

const encodeRgbaPng = (
  width: number,
  height: number,
  rgba: Uint8Array
): Uint8Array => {
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));

  for (let y = 0; y < height; y += 1) {
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }

  const ihdr = new Uint8Array(13);

  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const chunks = [
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', encodeZlibStored(raw)),
    makeChunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let cursor = 0;

  for (const chunk of chunks) {
    png.set(chunk, cursor);
    cursor += chunk.length;
  }

  return png;
};

export type InkRasterStroke = Readonly<{
  brush: InkBrush;
  dx: number;
  dy: number;
  isHighlighter: boolean;
  opacity: number;
  rgb: readonly [number, number, number];
  strokes: ReadonlyArray<readonly InkSample[]>;
}>;

const stampCapsuleMask = (
  mask: Float32Array,
  width: number,
  height: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  radius: number
): readonly [minX: number, minY: number, maxX: number, maxY: number] | null => {
  const pad = Math.ceil(radius) + 1;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + pad));

  if (minX > maxX || minY > maxY) return null;

  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;

  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5;
    const row = y * width;

    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5;
      const t =
        abLenSq > 1e-6
          ? Math.max(
              0,
              Math.min(1, ((px - ax) * abx + (py - ay) * aby) / abLenSq)
            )
          : 0;
      const dist = Math.hypot(px - (ax + abx * t), py - (ay + aby * t));

      if (dist > radius + 0.75) continue;

      const coverage =
        dist <= radius - 0.5
          ? 1
          : Math.max(0, Math.min(1, radius + 0.5 - dist));
      const at = row + x;

      if (coverage > mask[at]) mask[at] = coverage;
    }
  }

  return [minX, minY, maxX, maxY];
};

/** Rasterize placed ink strokes into a white-backed passive PNG without DOM or Canvas. */
export const rasterizeInkStrokesToPng = ({
  height,
  originX,
  originY,
  strokes,
  width,
}: Readonly<{
  height: number;
  originX: number;
  originY: number;
  strokes: readonly InkRasterStroke[];
  width: number;
}>): Readonly<{ bytes: Uint8Array; height: number; width: number }> => {
  inkWorkMetrics.pngRasterizations += 1;

  const scale = Math.min(1, MAX_RASTER_SIDE / Math.max(1, width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const rgba = new Uint8Array(outW * outH * 4);
  const mask = new Float32Array(outW * outH);

  rgba.fill(255);

  const ordered = [
    ...strokes.filter((s) => s.isHighlighter),
    ...strokes.filter((s) => !s.isHighlighter),
  ];

  for (const item of ordered) {
    const radius = Math.max(0.75, (item.brush.size * scale) / 2);
    let dirtyMinX = outW;
    let dirtyMinY = outH;
    let dirtyMaxX = -1;
    let dirtyMaxY = -1;

    for (const polyline of item.strokes) {
      if (polyline.length === 0) continue;
      const count = Math.max(1, polyline.length - 1);

      for (let i = 0; i < count; i += 1) {
        const a = polyline[i];
        const b = polyline[Math.min(i + 1, polyline.length - 1)];
        const bounds = stampCapsuleMask(
          mask,
          outW,
          outH,
          (a[0] + item.dx - originX) * scale,
          (a[1] + item.dy - originY) * scale,
          (b[0] + item.dx - originX) * scale,
          (b[1] + item.dy - originY) * scale,
          radius
        );

        if (!bounds) continue;
        if (bounds[0] < dirtyMinX) dirtyMinX = bounds[0];
        if (bounds[1] < dirtyMinY) dirtyMinY = bounds[1];
        if (bounds[2] > dirtyMaxX) dirtyMaxX = bounds[2];
        if (bounds[3] > dirtyMaxY) dirtyMaxY = bounds[3];
      }
    }

    if (dirtyMinX > dirtyMaxX || dirtyMinY > dirtyMaxY) continue;

    for (let y = dirtyMinY; y <= dirtyMaxY; y += 1) {
      const row = y * outW;

      for (let x = dirtyMinX; x <= dirtyMaxX; x += 1) {
        const at = row + x;
        const cov = mask[at];

        if (cov <= 0) continue;
        mask[at] = 0;

        const a = item.opacity * cov;

        if (a <= 0) continue;

        const idx = at * 4;
        const inv = 1 - a;

        for (let c = 0; c < 3; c += 1) {
          const dst = rgba[idx + c];
          const src = item.isHighlighter
            ? (item.rgb[c] * dst) / 255
            : item.rgb[c];

          rgba[idx + c] = Math.round(src * a + dst * inv);
        }
        rgba[idx + 3] = 255;
      }
    }
  }

  return { bytes: encodeRgbaPng(outW, outH, rgba), height: outH, width: outW };
};
