import type { InkBrush, InkSample } from './BaseInkPlugin';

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

const computeCrc32 = (bytes: Uint8Array): number => {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

const writeU32BE = (buf: Uint8Array, offset: number, value: number) => {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
};

const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);

  writeU32BE(out, 0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  writeU32BE(
    out,
    8 + data.length,
    computeCrc32(out.subarray(4, 8 + data.length))
  );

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
    const isFinal = i === blockCount - 1 ? 1 : 0;

    out[pos] = isFinal;
    out[pos + 1] = len & 0xff;
    out[pos + 2] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xff_ff;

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

/** Encode an RGBA pixel buffer into a standard passive PNG byte array. */
const encodeRgbaPng = (
  width: number,
  height: number,
  rgba: Uint8Array
): Uint8Array => {
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));

  for (let y = 0; y < height; y += 1) {
    const rowOut = y * (1 + stride);

    raw[rowOut] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOut + 1);
  }

  const ihdr = new Uint8Array(13);

  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const ihdrChunk = makeChunk('IHDR', ihdr);
  const idatChunk = makeChunk('IDAT', encodeZlibStored(raw));
  const iendChunk = makeChunk('IEND', new Uint8Array(0));
  const png = new Uint8Array(
    PNG_SIGNATURE.length +
      ihdrChunk.length +
      idatChunk.length +
      iendChunk.length
  );
  let cursor = 0;

  png.set(PNG_SIGNATURE, cursor);
  cursor += PNG_SIGNATURE.length;
  png.set(ihdrChunk, cursor);
  cursor += ihdrChunk.length;
  png.set(idatChunk, cursor);
  cursor += idatChunk.length;
  png.set(iendChunk, cursor);

  return png;
};

export type InkRasterStroke = Readonly<{
  brush: InkBrush;
  dx: number;
  dy: number;
  opacity: number;
  rgb: readonly [number, number, number];
  strokes: ReadonlyArray<readonly InkSample[]>;
}>;

const blendPixel = (
  rgba: Uint8Array,
  idx: number,
  rgb: readonly [number, number, number],
  alpha: number
) => {
  if (alpha <= 0) return;

  const inv = 1 - alpha;

  rgba[idx] = Math.round(rgb[0] * alpha + rgba[idx] * inv);
  rgba[idx + 1] = Math.round(rgb[1] * alpha + rgba[idx + 1] * inv);
  rgba[idx + 2] = Math.round(rgb[2] * alpha + rgba[idx + 2] * inv);
  rgba[idx + 3] = 255;
};

const paintCapsule = (
  rgba: Uint8Array,
  width: number,
  height: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  radius: number,
  rgb: readonly [number, number, number],
  alpha: number
) => {
  const pad = Math.ceil(radius) + 1;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + pad));
  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;

  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5;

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

      blendPixel(rgba, (y * width + x) * 4, rgb, alpha * coverage);
    }
  }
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
  const scale = Math.min(1, MAX_RASTER_SIDE / Math.max(1, width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const rgba = new Uint8Array(outW * outH * 4);

  rgba.fill(255);

  const ordered = [
    ...strokes.filter((s) => s.opacity < 1),
    ...strokes.filter((s) => s.opacity >= 1),
  ];

  for (const item of ordered) {
    const radius = Math.max(0.75, (item.brush.size * scale) / 2);

    for (const polyline of item.strokes) {
      if (polyline.length === 0) continue;
      if (polyline.length === 1) {
        const px = (polyline[0][0] + item.dx - originX) * scale;
        const py = (polyline[0][1] + item.dy - originY) * scale;

        paintCapsule(
          rgba,
          outW,
          outH,
          px,
          py,
          px,
          py,
          radius,
          item.rgb,
          item.opacity
        );
        continue;
      }

      for (let i = 0; i < polyline.length - 1; i += 1) {
        const ax = (polyline[i][0] + item.dx - originX) * scale;
        const ay = (polyline[i][1] + item.dy - originY) * scale;
        const bx = (polyline[i + 1][0] + item.dx - originX) * scale;
        const by = (polyline[i + 1][1] + item.dy - originY) * scale;

        paintCapsule(
          rgba,
          outW,
          outH,
          ax,
          ay,
          bx,
          by,
          radius,
          item.rgb,
          item.opacity
        );
      }
    }
  }

  return { bytes: encodeRgbaPng(outW, outH, rgba), height: outH, width: outW };
};
