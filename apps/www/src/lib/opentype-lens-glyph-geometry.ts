import { BinaryWriter, viewOf } from './opentype-lens-binary';
import type { ParsedSimpleGlyph } from './opentype-lens-sfnt';

export function encodeSimpleGlyph(
  points: ReadonlyArray<readonly [number, number]>
) {
  if (points.length === 0) return new Uint8Array(0);
  return encodeParsedSimpleGlyph({
    endPts: [points.length - 1],
    flags: points.map(() => 0x01),
    xs: points.map(([x]) => Math.round(x)),
    ys: points.map(([, y]) => Math.round(y)),
  }).bytes;
}

export const makeRectGlyph = (x0: number, y0: number, x1: number, y1: number) =>
  encodeSimpleGlyph([
    [x0, y0],
    [x0, y1],
    [x1, y1],
    [x1, y0],
  ]);

export function makeWaveGlyph(
  width: number,
  yBase: number,
  amp: number,
  thickness: number,
  fullCycles: number
) {
  // Full integer sine cycles keep slope continuous across adjacent glyphs.
  const safeCycles = Number.isFinite(fullCycles)
    ? Math.min(256, Math.max(1, Math.floor(fullCycles)))
    : 1;
  const steps = Math.max(8, safeCycles * 8);
  const top: Array<readonly [number, number]> = [];
  const bot: Array<readonly [number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = t * width;
    const y = yBase + Math.sin(t * 2 * Math.PI * safeCycles) * amp;
    top.push([x, y + thickness / 2]);
    bot.push([x, y - thickness / 2]);
  }
  bot.reverse();
  return encodeSimpleGlyph([...top, ...bot]);
}

function parseSimpleGlyph(rawGlyf: Uint8Array): ParsedSimpleGlyph | null {
  if (rawGlyf.length < 12) return null;
  const view = viewOf(rawGlyf);
  const numContours = view.getInt16(0, false);
  if (numContours <= 0) return null;

  let pos = 10;
  const endPts: number[] = [];
  for (let i = 0; i < numContours; i++) {
    endPts.push(view.getUint16(pos, false));
    pos += 2;
  }
  const numPoints = (endPts.at(-1) ?? -1) + 1;
  pos += 2 + view.getUint16(pos, false);
  if (numPoints <= 0 || pos > rawGlyf.length) return null;

  const flags: number[] = [];
  while (flags.length < numPoints && pos < rawGlyf.length) {
    const flag = rawGlyf[pos];
    pos += 1;
    flags.push(flag);
    if ((flag & 0x08) !== 0 && pos < rawGlyf.length) {
      const repeat = rawGlyf[pos];
      pos += 1;
      for (let r = 0; r < repeat && flags.length < numPoints; r++) {
        flags.push(flag);
      }
    }
  }
  if (flags.length !== numPoints) return null;

  const readAxis = (shortBit: number, sameBit: number): number[] | null => {
    const coords: number[] = [];
    let cur = 0;
    for (const flag of flags) {
      if ((flag & shortBit) !== 0) {
        if (pos >= rawGlyf.length) return null;
        const delta = rawGlyf[pos];
        pos += 1;
        cur += (flag & sameBit) !== 0 ? delta : -delta;
      } else if ((flag & sameBit) === 0) {
        if (pos + 2 > rawGlyf.length) return null;
        cur += view.getInt16(pos, false);
        pos += 2;
      }
      coords.push(cur);
    }
    return coords;
  };

  const xs = readAxis(0x02, 0x10);
  const ys = xs ? readAxis(0x04, 0x20) : null;
  return xs && ys ? { endPts, flags, xs, ys } : null;
}

function encodeParsedSimpleGlyph(parsed: ParsedSimpleGlyph) {
  const { endPts, flags, xs, ys } = parsed;
  let xMin = Number.POSITIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] < xMin) xMin = xs[i];
    if (ys[i] < yMin) yMin = ys[i];
    if (xs[i] > xMax) xMax = xs[i];
    if (ys[i] > yMax) yMax = ys[i];
  }

  // Preserve OVERLAP_SIMPLE (0x40) for CoreText and zero instructions.
  const w = new BinaryWriter(16 + endPts.length * 2 + xs.length * 5);
  w.i16(endPts.length, xMin, yMin, xMax, yMax);
  w.u16(...endPts, 0);
  for (const flag of flags) w.u8(flag & 0x41);
  let prev = 0;
  for (const x of xs) {
    w.i16(x - prev);
    prev = x;
  }
  prev = 0;
  for (const y of ys) {
    w.i16(y - prev);
    prev = y;
  }
  w.pad4();
  return {
    bytes: w.toUint8Array(),
    contours: endPts.length,
    points: xs.length,
    xMax,
    xMin,
  };
}

export function scaleSimpleGlyph(
  rawGlyf: Uint8Array,
  scaleFactor: number
): Uint8Array | null {
  const parsed = parseSimpleGlyph(rawGlyf);
  if (!parsed) return null;
  return encodeParsedSimpleGlyph({
    endPts: parsed.endPts,
    flags: parsed.flags,
    xs: parsed.xs.map((x) => Math.round(x * scaleFactor)),
    ys: parsed.ys.map((y) => Math.round(y * scaleFactor)),
  }).bytes;
}

export function composeTextGlyph(
  parts: ReadonlyArray<{ adv: number; raw: Uint8Array }>
) {
  const endPts: number[] = [];
  const flags: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  let cursorX = 0;

  for (const part of parts) {
    if (part.raw.length > 0) {
      const parsed = parseSimpleGlyph(part.raw);
      if (!parsed) return null;
      const ptOffset = xs.length;
      for (const ep of parsed.endPts) endPts.push(ep + ptOffset);
      for (let i = 0; i < parsed.xs.length; i++) {
        flags.push(parsed.flags[i] & 0x01);
        xs.push(parsed.xs[i] + cursorX);
        ys.push(parsed.ys[i]);
      }
    }
    cursorX += part.adv;
  }

  if (xs.length === 0) {
    return {
      adv: cursorX,
      bytes: new Uint8Array(0),
      contours: 0,
      lsb: 0,
      points: 0,
      xMax: 0,
    };
  }
  flags[0] |= 0x40;
  const encoded = encodeParsedSimpleGlyph({ endPts, flags, xs, ys });
  return {
    adv: cursorX,
    bytes: encoded.bytes,
    contours: encoded.contours,
    lsb: encoded.xMin,
    points: encoded.points,
    xMax: encoded.xMax,
  };
}
