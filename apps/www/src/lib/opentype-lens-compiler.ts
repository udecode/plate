import type { GuardrailRulepack } from 'platejs/guardrails';

const ASCII_START = 0x20;
const ASCII_END = 0x7e;
const EXTRA_CODE_POINTS = [
  0x00_b7, 0x20_18, 0x20_19, 0x20_1c, 0x20_1d, 0x20_14, 0x20_13,
];
const XRAY_ZERO_WIDTH_CODE_POINTS = [0x20_0b, 0xfe_ff];
const XRAY_HOMOGLYPH_CODE_POINTS = [
  0x04_10, 0x04_15, 0x04_1e, 0x04_20, 0x04_21, 0x04_25, 0x04_30, 0x04_35,
  0x04_3e, 0x04_40, 0x04_41, 0x04_45,
];
const FOREGROUND_COLOR_INDEX = 0xff_ff;

export type OpenTypeLensPhraseRule = Readonly<{
  exceptions?: readonly string[];
  severity?: 'error' | 'warning';
  terms: readonly string[];
}>;

export type OpenTypeLensRewriteRule = Readonly<{
  from: string;
  to: string;
}>;

export type OpenTypeLensOptions = Readonly<{
  boldTtfBytes?: Uint8Array | null;
  defaultCalt?: boolean;
  familyName?: string;
  markdown?: boolean;
  phrases?: readonly OpenTypeLensPhraseRule[];
  redactPhrases?: readonly string[];
  rewrites?: readonly OpenTypeLensRewriteRule[];
  secrets?: boolean;
  theme?: 'dark' | 'light';
  xray?: boolean;
}>;

export type OpenTypeLensStats = Readonly<{
  addedGlyphs: number;
  baseBytes: number;
  colrGlyphs: number;
  compiledBytes: number;
  lookups: number;
  truncatedRules: number;
}>;

export type CompiledOpenTypeLensFont = Readonly<{
  bytes: Uint8Array;
  stats: OpenTypeLensStats;
}>;

type RgbaColor = readonly [number, number, number, number];

type ColrEntry = {
  gid: number;
  layers: Array<{ gid: number; paletteIndex: number }>;
};

type GsubLookup = {
  subtables: Uint8Array[];
  type: number;
};

class BinaryWriter {
  private buf: Uint8Array;
  private view: DataView;
  len = 0;

  constructor(initial = 4096) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number) {
    this.ensure(1);
    this.view.setUint8(this.len, v & 0xff);
    this.len += 1;
  }

  u16(v: number) {
    this.ensure(2);
    this.view.setUint16(this.len, v & 0xff_ff, false);
    this.len += 2;
  }

  i16(v: number) {
    this.ensure(2);
    this.view.setInt16(this.len, v, false);
    this.len += 2;
  }

  u32(v: number) {
    this.ensure(4);
    this.view.setUint32(this.len, v >>> 0, false);
    this.len += 4;
  }

  bytes(arr: Uint8Array) {
    this.ensure(arr.length);
    this.buf.set(arr, this.len);
    this.len += arr.length;
  }

  tag(str: string) {
    for (let i = 0; i < 4; i++) this.u8(str.charCodeAt(i));
  }

  pad4() {
    while (this.len % 4 !== 0) this.u8(0);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

function calcTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const full = Math.floor(bytes.byteLength / 4) * 4;
  for (let i = 0; i < full; i += 4) {
    sum = (sum + view.getUint32(i, false)) >>> 0;
  }
  if (full < bytes.byteLength) {
    let tail = 0;
    for (let i = full; i < bytes.byteLength; i++) {
      tail |= bytes[i] << ((3 - (i - full)) * 8);
    }
    sum = (sum + (tail >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function parseSfnt(bytes: Uint8Array) {
  // Always copy via pure Uint8Array view so Node Buffers with non-zero byteOffset stay aligned.
  const raw = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const sfntVersion = view.getUint32(0, false);
  const numTables = view.getUint16(4, false);
  const tables = new Map<string, Uint8Array>();

  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(
      raw[off],
      raw[off + 1],
      raw[off + 2],
      raw[off + 3]
    );
    const offset = view.getUint32(off + 8, false);
    const length = view.getUint32(off + 12, false);
    tables.set(tag, raw.slice(offset, offset + length));
  }

  return { sfntVersion, tables };
}

function buildSfnt(
  sfntVersion: number,
  tablesMap: Map<string, Uint8Array>
): Uint8Array {
  const tags = [...tablesMap.keys()].sort();
  const numTables = tags.length;
  let entrySelector = 0;
  let searchRange = 16;
  while (searchRange * 2 <= numTables * 16) {
    searchRange *= 2;
    entrySelector += 1;
  }
  const rangeShift = numTables * 16 - searchRange;

  const headOrig = tablesMap.get('head');
  if (!headOrig) throw new Error('Base font is missing head table');
  const head = new Uint8Array(headOrig);
  new DataView(head.buffer).setUint32(8, 0, false);

  const finalTables = new Map(tablesMap);
  finalTables.set('head', head);

  let offset = 12 + numTables * 16;
  const records: Array<{
    checksum: number;
    data: Uint8Array;
    length: number;
    offset: number;
    tag: string;
  }> = [];

  for (const tag of tags) {
    const data = finalTables.get(tag);
    if (!data) continue;
    records.push({
      checksum: calcTableChecksum(data),
      data,
      length: data.byteLength,
      offset,
      tag,
    });
    offset += Math.ceil(data.byteLength / 4) * 4;
  }

  const out = new BinaryWriter(offset);
  out.u32(sfntVersion);
  out.u16(numTables);
  out.u16(searchRange);
  out.u16(entrySelector);
  out.u16(rangeShift);

  for (const rec of records) {
    out.tag(rec.tag);
    out.u32(rec.checksum);
    out.u32(rec.offset);
    out.u32(rec.length);
  }

  let headFileOffset = 0;
  for (const rec of records) {
    if (rec.tag === 'head') headFileOffset = out.len;
    out.bytes(rec.data);
    out.pad4();
  }

  const result = out.toUint8Array();
  const adj = (0xb1_b0_af_ba - calcTableChecksum(result)) >>> 0;
  new DataView(result.buffer).setUint32(headFileOffset + 8, adj, false);
  return result;
}

function parseCmap(cmapBytes: Uint8Array): Map<number, number> {
  const view = new DataView(
    cmapBytes.buffer,
    cmapBytes.byteOffset,
    cmapBytes.byteLength
  );
  const numTables = view.getUint16(2, false);
  let fmt12Off = -1;
  let fmt4Off = -1;

  for (let i = 0; i < numTables; i++) {
    const off = 4 + i * 8;
    const pid = view.getUint16(off, false);
    const eid = view.getUint16(off + 2, false);
    const subOff = view.getUint32(off + 4, false);
    const fmt = view.getUint16(subOff, false);
    if ((pid === 3 && eid === 10) || (pid === 0 && fmt === 12)) {
      fmt12Off = subOff;
    }
    if (((pid === 3 && eid === 1) || (pid === 0 && fmt === 4)) && fmt4Off < 0) {
      fmt4Off = subOff;
    }
  }

  const map = new Map<number, number>();
  if (fmt12Off >= 0) {
    const nGroups = view.getUint32(fmt12Off + 12, false);
    for (let i = 0; i < nGroups; i++) {
      const gOff = fmt12Off + 16 + i * 12;
      const start = view.getUint32(gOff, false);
      const end = view.getUint32(gOff + 4, false);
      const startGid = view.getUint32(gOff + 8, false);
      if (start <= 0x25_00) {
        for (let cp = start; cp <= Math.min(end, 0x25_00); cp++) {
          map.set(cp, startGid + (cp - start));
        }
      }
      if (start <= 0xfe_ff && end >= 0xfe_ff) {
        map.set(0xfe_ff, startGid + (0xfe_ff - start));
      }
    }
  } else if (fmt4Off >= 0) {
    const segCount = view.getUint16(fmt4Off + 6, false) / 2;
    const endOff = fmt4Off + 14;
    const startOff = endOff + segCount * 2 + 2;
    const deltaOff = startOff + segCount * 2;
    const rangeOff = deltaOff + segCount * 2;

    for (let i = 0; i < segCount; i++) {
      const end = view.getUint16(endOff + i * 2, false);
      const start = view.getUint16(startOff + i * 2, false);
      const delta = view.getInt16(deltaOff + i * 2, false);
      const ro = view.getUint16(rangeOff + i * 2, false);
      if (start === 0xff_ff) break;
      const pushCp = (cp: number) => {
        let gid: number;
        if (ro === 0) {
          gid = (cp + delta) & 0xff_ff;
        } else {
          const idxOff = rangeOff + i * 2 + ro + (cp - start) * 2;
          const val = view.getUint16(idxOff, false);
          gid = val === 0 ? 0 : (val + delta) & 0xff_ff;
        }
        if (gid !== 0) map.set(cp, gid);
      };
      if (start <= 0x25_00) {
        for (let cp = start; cp <= Math.min(end, 0x25_00); cp++) pushCp(cp);
      }
      if (start <= 0xfe_ff && end >= 0xfe_ff) pushCp(0xfe_ff);
    }
  }

  return map;
}

function parseHmtx(
  hmtxBytes: Uint8Array,
  numGlyphs: number,
  numberOfHMetrics: number
) {
  const view = new DataView(
    hmtxBytes.buffer,
    hmtxBytes.byteOffset,
    hmtxBytes.byteLength
  );
  const adv = new Array<number>(numGlyphs);
  const lsb = new Array<number>(numGlyphs);
  let lastAdv = 0;

  for (let i = 0; i < numGlyphs; i++) {
    if (i < numberOfHMetrics) {
      lastAdv = view.getUint16(i * 4, false);
      adv[i] = lastAdv;
      lsb[i] = view.getInt16(i * 4 + 2, false);
    } else {
      adv[i] = lastAdv;
      lsb[i] = view.getInt16(
        numberOfHMetrics * 4 + (i - numberOfHMetrics) * 2,
        false
      );
    }
  }

  return { adv, lsb };
}

function parseLoca(
  locaBytes: Uint8Array,
  numGlyphs: number,
  indexToLocFormat: number
): number[] {
  const view = new DataView(
    locaBytes.buffer,
    locaBytes.byteOffset,
    locaBytes.byteLength
  );
  const offsets = new Array<number>(numGlyphs + 1);
  for (let i = 0; i <= numGlyphs; i++) {
    offsets[i] =
      indexToLocFormat === 0
        ? view.getUint16(i * 2, false) * 2
        : view.getUint32(i * 4, false);
  }
  return offsets;
}

function encodeSimpleGlyph(points: ReadonlyArray<readonly [number, number]>) {
  if (points.length === 0) return new Uint8Array(0);
  let xMin = Number.POSITIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;

  for (const [x, y] of points) {
    if (x < xMin) xMin = x;
    if (y < yMin) yMin = y;
    if (x > xMax) xMax = x;
    if (y > yMax) yMax = y;
  }

  const w = new BinaryWriter(128);
  w.i16(1);
  w.i16(Math.round(xMin));
  w.i16(Math.round(yMin));
  w.i16(Math.round(xMax));
  w.i16(Math.round(yMax));
  w.u16(points.length - 1);
  w.u16(0);

  for (const _pt of points) w.u8(0x01);

  let px = 0;
  for (const [x] of points) {
    const rx = Math.round(x);
    w.i16(rx - px);
    px = rx;
  }

  let py = 0;
  for (const [, y] of points) {
    const ry = Math.round(y);
    w.i16(ry - py);
    py = ry;
  }

  w.pad4();
  return w.toUint8Array();
}

function makeRectGlyph(x0: number, y0: number, x1: number, y1: number) {
  return encodeSimpleGlyph([
    [x0, y0],
    [x0, y1],
    [x1, y1],
    [x1, y0],
  ]);
}

function makeWaveGlyph(
  width: number,
  yBase: number,
  amp: number,
  thickness: number,
  fullCycles: number
) {
  // Full integer sine cycles start and end at yBase with identical slope for smooth joins across glyphs.
  const steps = Math.max(8, fullCycles * 8);
  const top: Array<readonly [number, number]> = [];
  const bot: Array<readonly [number, number]> = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = t * width;
    const y = yBase + Math.sin(t * 2 * Math.PI * fullCycles) * amp;
    top.push([x, y + thickness / 2]);
    bot.push([x, y - thickness / 2]);
  }
  bot.reverse();
  return encodeSimpleGlyph([...top, ...bot]);
}

type ParsedSimpleGlyph = Readonly<{
  endPts: number[];
  flags: number[];
  xs: number[];
  ys: number[];
}>;

function parseSimpleGlyph(rawGlyf: Uint8Array): ParsedSimpleGlyph | null {
  if (rawGlyf.length < 12) return null;
  const view = new DataView(
    rawGlyf.buffer,
    rawGlyf.byteOffset,
    rawGlyf.byteLength
  );
  const numContours = view.getInt16(0, false);
  if (numContours <= 0) return null;

  let pos = 10;
  const endPts: number[] = [];
  for (let i = 0; i < numContours; i++) {
    endPts.push(view.getUint16(pos, false));
    pos += 2;
  }
  const lastEndPt = endPts.at(-1);
  if (lastEndPt === undefined) return null;
  const numPoints = lastEndPt + 1;

  const instructionLen = view.getUint16(pos, false);
  pos += 2 + instructionLen;
  if (pos > rawGlyf.length) return null;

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

  const xs: number[] = [];
  let curX = 0;
  for (const flag of flags) {
    if ((flag & 0x02) !== 0) {
      if (pos >= rawGlyf.length) return null;
      const dx = rawGlyf[pos];
      pos += 1;
      curX += (flag & 0x10) !== 0 ? dx : -dx;
    } else if ((flag & 0x10) === 0) {
      if (pos + 2 > rawGlyf.length) return null;
      curX += view.getInt16(pos, false);
      pos += 2;
    }
    xs.push(curX);
  }

  const ys: number[] = [];
  let curY = 0;
  for (const flag of flags) {
    if ((flag & 0x04) !== 0) {
      if (pos >= rawGlyf.length) return null;
      const dy = rawGlyf[pos];
      pos += 1;
      curY += (flag & 0x20) !== 0 ? dy : -dy;
    } else if ((flag & 0x20) === 0) {
      if (pos + 2 > rawGlyf.length) return null;
      curY += view.getInt16(pos, false);
      pos += 2;
    }
    ys.push(curY);
  }

  return { endPts, flags, xs, ys };
}

function encodeParsedSimpleGlyph(parsed: ParsedSimpleGlyph): {
  bytes: Uint8Array;
  contours: number;
  points: number;
  xMax: number;
  xMin: number;
} {
  const { endPts, flags, xs, ys } = parsed;
  const numContours = endPts.length;
  const numPoints = xs.length;
  let xMin = Number.POSITIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < numPoints; i++) {
    if (xs[i] < xMin) xMin = xs[i];
    if (ys[i] < yMin) yMin = ys[i];
    if (xs[i] > xMax) xMax = xs[i];
    if (ys[i] > yMax) yMax = ys[i];
  }

  // Preserve OVERLAP_SIMPLE (0x40) for CoreText while zeroing instructions so curves stay clean.
  const w = new BinaryWriter(16 + numContours * 2 + numPoints * 5);
  w.i16(numContours);
  w.i16(xMin);
  w.i16(yMin);
  w.i16(xMax);
  w.i16(yMax);
  for (const pt of endPts) w.u16(pt);
  w.u16(0);
  for (const flag of flags) w.u8(flag & 0x41);

  let prevX = 0;
  for (const x of xs) {
    w.i16(x - prevX);
    prevX = x;
  }
  let prevY = 0;
  for (const y of ys) {
    w.i16(y - prevY);
    prevY = y;
  }
  w.pad4();
  return {
    bytes: w.toUint8Array(),
    contours: numContours,
    points: numPoints,
    xMax,
    xMin,
  };
}

function scaleSimpleGlyph(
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

function composeTextGlyph(
  parts: ReadonlyArray<{ adv: number; raw: Uint8Array }>
): {
  adv: number;
  bytes: Uint8Array;
  contours: number;
  lsb: number;
  points: number;
  xMax: number;
} | null {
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

function buildNameTable(familyName: string): Uint8Array {
  const entries: ReadonlyArray<readonly [number, string]> = [
    [1, familyName],
    [2, 'Regular'],
    [3, `PlateLens-${familyName.replace(/\s+/g, '')}`],
    [4, familyName],
    [5, 'Version 1.0'],
    [6, familyName.replace(/[^A-Za-z0-9-]/g, '')],
    [16, familyName],
    [17, 'Regular'],
  ];

  const records: Array<{
    eid: number;
    len: number;
    lid: number;
    nameID: number;
    off: number;
    pid: number;
  }> = [];
  const stringBytes: Uint8Array[] = [];
  let strOff = 0;

  for (const [nameID, text] of entries) {
    const mac = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) mac[i] = text.charCodeAt(i) & 0x7f;
    records.push({
      eid: 0,
      len: mac.length,
      lid: 0,
      nameID,
      off: strOff,
      pid: 1,
    });
    stringBytes.push(mac);
    strOff += mac.length;
  }

  for (const [nameID, text] of entries) {
    const utf16 = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      utf16[i * 2] = (c >> 8) & 0xff;
      utf16[i * 2 + 1] = c & 0xff;
    }
    records.push({
      eid: 1,
      len: utf16.length,
      lid: 0x04_09,
      nameID,
      off: strOff,
      pid: 3,
    });
    stringBytes.push(utf16);
    strOff += utf16.length;
  }

  records.sort(
    (a, b) =>
      a.pid - b.pid || a.eid - b.eid || a.lid - b.lid || a.nameID - b.nameID
  );

  const w = new BinaryWriter(512);
  w.u16(0);
  w.u16(records.length);
  w.u16(6 + records.length * 12);
  for (const rec of records) {
    w.u16(rec.pid);
    w.u16(rec.eid);
    w.u16(rec.lid);
    w.u16(rec.nameID);
    w.u16(rec.len);
    w.u16(rec.off);
  }
  for (const bytes of stringBytes) w.bytes(bytes);
  return w.toUint8Array();
}

function buildPostV3(postOrig: Uint8Array | undefined): Uint8Array {
  // Post v3.0 omits per-glyph name strings so OTS accepts newly appended glyph IDs.
  const out = new Uint8Array(32);
  if (postOrig && postOrig.length >= 32) out.set(postOrig.subarray(0, 32));
  new DataView(out.buffer).setUint32(0, 0x00_03_00_00, false);
  return out;
}

function buildGdef(numGlyphs: number): Uint8Array {
  const w = new BinaryWriter(32);
  w.u32(0x00_01_00_00);
  w.u16(12);
  w.u16(0);
  w.u16(0);
  w.u16(0);
  w.u16(2);
  w.u16(1);
  w.u16(0);
  w.u16(numGlyphs - 1);
  w.u16(1);
  return w.toUint8Array();
}

function buildCpal(colors: readonly RgbaColor[]): Uint8Array {
  const w = new BinaryWriter(64);
  w.u16(0);
  w.u16(colors.length);
  w.u16(1);
  w.u16(colors.length);
  w.u32(14);
  w.u16(0);
  for (const [r, g, b, a] of colors) {
    // OpenType CPAL ColorRecord stores channels in BGRA order.
    w.u8(b);
    w.u8(g);
    w.u8(r);
    w.u8(a);
  }
  return w.toUint8Array();
}

function buildColr(colrEntries: readonly ColrEntry[]): Uint8Array {
  const sorted = [...colrEntries].sort((a, b) => a.gid - b.gid);
  const layers: Array<{ gid: number; paletteIndex: number }> = [];
  const bases: Array<{
    firstLayerIndex: number;
    gid: number;
    numLayers: number;
  }> = [];

  for (const entry of sorted) {
    bases.push({
      firstLayerIndex: layers.length,
      gid: entry.gid,
      numLayers: entry.layers.length,
    });
    for (const layer of entry.layers) layers.push(layer);
  }

  const baseOffset = 14;
  const layerOffset = baseOffset + bases.length * 6;
  const w = new BinaryWriter(layerOffset + layers.length * 4);
  w.u16(0);
  w.u16(bases.length);
  w.u32(baseOffset);
  w.u32(layerOffset);
  w.u16(layers.length);

  for (const base of bases) {
    w.u16(base.gid);
    w.u16(base.firstLayerIndex);
    w.u16(base.numLayers);
  }
  for (const layer of layers) {
    w.u16(layer.gid);
    w.u16(layer.paletteIndex);
  }
  return w.toUint8Array();
}

function encodeCoverage(gids: readonly number[]): Uint8Array {
  const unique = [...new Set(gids)].sort((a, b) => a - b);
  const ranges: Array<{
    end: number;
    start: number;
    startCoverageIndex: number;
  }> = [];

  for (let i = 0; i < unique.length; i++) {
    const g = unique[i];
    const last = ranges.at(-1);
    if (last && g === last.end + 1) {
      last.end = g;
    } else {
      ranges.push({ end: g, start: g, startCoverageIndex: i });
    }
  }

  const fmt1Len = 4 + unique.length * 2;
  const fmt2Len = 4 + ranges.length * 6;

  if (fmt2Len < fmt1Len) {
    const w = new BinaryWriter(fmt2Len);
    w.u16(2);
    w.u16(ranges.length);
    for (const r of ranges) {
      w.u16(r.start);
      w.u16(r.end);
      w.u16(r.startCoverageIndex);
    }
    return w.toUint8Array();
  }

  const w = new BinaryWriter(fmt1Len);
  w.u16(1);
  w.u16(unique.length);
  for (const g of unique) w.u16(g);
  return w.toUint8Array();
}

function encodeSingleSubstSubtable(
  pairs: ReadonlyArray<readonly [number, number]>
): Uint8Array {
  const deduped = new Map<number, number>();
  for (const [from, to] of pairs) deduped.set(from, to);
  const sorted = [...deduped.entries()].sort((a, b) => a[0] - b[0]);
  const cov = encodeCoverage(sorted.map(([from]) => from));
  const headerLen = 6 + sorted.length * 2;
  const w = new BinaryWriter(headerLen + cov.length);
  w.u16(2);
  w.u16(headerLen);
  w.u16(sorted.length);
  for (const [, toGid] of sorted) w.u16(toGid);
  w.bytes(cov);
  return w.toUint8Array();
}

function encodeLigatureSubstSubtable(
  ligatures: ReadonlyArray<{
    components: readonly number[];
    ligatureGlyph: number;
  }>
): Uint8Array {
  const byFirst = new Map<
    number,
    Array<{ components: readonly number[]; ligatureGlyph: number }>
  >();
  for (const lig of ligatures) {
    if (lig.components.length < 2) continue;
    const first = lig.components[0];
    const bucket = byFirst.get(first) ?? [];
    bucket.push(lig);
    byFirst.set(first, bucket);
  }

  const firstGlyphs = [...byFirst.keys()].sort((a, b) => a - b);
  const cov = encodeCoverage(firstGlyphs);
  const ligSets = firstGlyphs.map((first) => {
    const items = (byFirst.get(first) ?? []).sort(
      (a, b) => b.components.length - a.components.length
    );
    const setHeaderLen = 2 + items.length * 2;
    let cursor = setHeaderLen;
    const ligOffs = items.map((item) => {
      const o = cursor;
      cursor += 4 + (item.components.length - 1) * 2;
      return o;
    });
    const sw = new BinaryWriter(cursor);
    sw.u16(items.length);
    for (const o of ligOffs) sw.u16(o);
    for (const item of items) {
      sw.u16(item.ligatureGlyph);
      sw.u16(item.components.length);
      for (let i = 1; i < item.components.length; i++) {
        sw.u16(item.components[i]);
      }
    }
    return sw.toUint8Array();
  });

  const headerLen = 6 + ligSets.length * 2;
  const covOff = headerLen;
  let setCursor = covOff + cov.length;
  const setOffs = ligSets.map((bytes) => {
    const o = setCursor;
    setCursor += bytes.length;
    return o;
  });

  const w = new BinaryWriter(setCursor);
  w.u16(1);
  w.u16(covOff);
  w.u16(ligSets.length);
  for (const o of setOffs) w.u16(o);
  w.bytes(cov);
  for (const bytes of ligSets) w.bytes(bytes);
  return w.toUint8Array();
}

function encodeChainContext3Subtable({
  backtrack = [],
  input,
  lookahead = [],
  substs = [],
}: {
  backtrack?: ReadonlyArray<readonly number[]>;
  input: ReadonlyArray<readonly number[]>;
  lookahead?: ReadonlyArray<readonly number[]>;
  substs?: ReadonlyArray<{ lookupIndex: number; seqIndex: number }>;
}): Uint8Array {
  // OpenType ChainingContext Format 3 orders backtrack coverages right-to-left.
  const btCovs = [...backtrack].reverse().map(encodeCoverage);
  const inCovs = input.map(encodeCoverage);
  const laCovs = lookahead.map(encodeCoverage);

  const headerLen =
    2 +
    2 +
    btCovs.length * 2 +
    2 +
    inCovs.length * 2 +
    2 +
    laCovs.length * 2 +
    2 +
    substs.length * 4;

  let covCursor = headerLen;
  const btOffs = btCovs.map((c) => {
    const o = covCursor;
    covCursor += c.length;
    return o;
  });
  const inOffs = inCovs.map((c) => {
    const o = covCursor;
    covCursor += c.length;
    return o;
  });
  const laOffs = laCovs.map((c) => {
    const o = covCursor;
    covCursor += c.length;
    return o;
  });

  const w = new BinaryWriter(covCursor);
  w.u16(3);
  w.u16(btCovs.length);
  for (const o of btOffs) w.u16(o);
  w.u16(inCovs.length);
  for (const o of inOffs) w.u16(o);
  w.u16(laCovs.length);
  for (const o of laOffs) w.u16(o);
  w.u16(substs.length);
  for (const s of substs) {
    w.u16(s.seqIndex);
    w.u16(s.lookupIndex);
  }
  for (const c of btCovs) w.bytes(c);
  for (const c of inCovs) w.bytes(c);
  for (const c of laCovs) w.bytes(c);
  return w.toUint8Array();
}

function encodeDirectLookup(
  lookupType: number,
  subtables: readonly Uint8Array[]
): Uint8Array {
  const headerLen = 6 + subtables.length * 2;
  let cursor = headerLen;
  const offs = subtables.map((st) => {
    const o = cursor;
    cursor += st.length;
    return o;
  });
  const w = new BinaryWriter(cursor);
  w.u16(lookupType);
  w.u16(0);
  w.u16(subtables.length);
  for (const o of offs) w.u16(o);
  for (const st of subtables) w.bytes(st);
  return w.toUint8Array();
}

function buildLookupList(lookups: readonly GsubLookup[]): Uint8Array {
  const directTotal =
    2 +
    lookups.length * 2 +
    lookups.reduce(
      (sum, lk) =>
        sum +
        6 +
        lk.subtables.length * 2 +
        lk.subtables.reduce((s, st) => s + st.length, 0),
      0
    );

  const canUseDirect =
    directTotal <= 65_000 &&
    lookups.every(
      (lk) =>
        6 +
          lk.subtables.length * 2 +
          lk.subtables.reduce((s, st) => s + st.length, 0) <=
        65_000
    );

  if (canUseDirect) {
    const encoded = lookups.map((lk) =>
      encodeDirectLookup(lk.type, lk.subtables)
    );
    const headerLen = 2 + encoded.length * 2;
    let cursor = headerLen;
    const offs = encoded.map((b) => {
      const o = cursor;
      cursor += b.length;
      return o;
    });
    const w = new BinaryWriter(cursor);
    w.u16(encoded.length);
    for (const o of offs) w.u16(o);
    for (const b of encoded) w.bytes(b);
    return w.toUint8Array();
  }

  // Pack compact ExtensionSubst (LookupType 7) headers first so 16-bit LookupList
  // offsets stay tiny while 32-bit extensionOffset jumps to subtable payloads after them.
  const llHeader = 2 + lookups.length * 2;
  let headerCursor = llHeader;
  const lookupOffsets: number[] = [];
  const extTableOffsets: number[][] = [];

  for (const lk of lookups) {
    lookupOffsets.push(headerCursor);
    const lkHeaderLen = 6 + lk.subtables.length * 2;
    const subOffsets: number[] = [];
    for (let i = 0; i < lk.subtables.length; i++) {
      subOffsets.push(headerCursor + lkHeaderLen + i * 8);
    }
    extTableOffsets.push(subOffsets);
    headerCursor += lkHeaderLen + lk.subtables.length * 8;
  }

  if (headerCursor > 65_530) {
    throw new Error(
      `GSUB extension header block exceeded 64KB (${headerCursor})`
    );
  }

  let payloadCursor = headerCursor;
  const payloadOffsets: number[][] = [];
  for (const lk of lookups) {
    const offs: number[] = [];
    for (const st of lk.subtables) {
      offs.push(payloadCursor);
      payloadCursor += st.length;
    }
    payloadOffsets.push(offs);
  }

  const w = new BinaryWriter(payloadCursor);
  w.u16(lookups.length);
  for (const o of lookupOffsets) w.u16(o);

  for (let i = 0; i < lookups.length; i++) {
    const lk = lookups[i];
    const lkHeaderLen = 6 + lk.subtables.length * 2;
    w.u16(7);
    w.u16(0);
    w.u16(lk.subtables.length);
    for (let j = 0; j < lk.subtables.length; j++) {
      w.u16(lkHeaderLen + j * 8);
    }
    for (let j = 0; j < lk.subtables.length; j++) {
      w.u16(1);
      w.u16(lk.type);
      w.u32(payloadOffsets[i][j] - extTableOffsets[i][j]);
    }
  }

  for (const lk of lookups) {
    for (const st of lk.subtables) {
      w.bytes(st);
    }
  }

  return w.toUint8Array();
}

function buildGsub(
  lookups: readonly GsubLookup[],
  features: ReadonlyArray<{ lookupIndices: readonly number[]; tag: string }>
): Uint8Array {
  const activeFeatures = features
    .filter((f) => f.lookupIndices.length > 0)
    .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const langSys = new BinaryWriter(6 + activeFeatures.length * 2);
  langSys.u16(0);
  langSys.u16(0xff_ff);
  langSys.u16(activeFeatures.length);
  for (let i = 0; i < activeFeatures.length; i++) langSys.u16(i);
  const langSysBytes = langSys.toUint8Array();

  const scriptTable = new BinaryWriter(4 + langSysBytes.length);
  scriptTable.u16(4);
  scriptTable.u16(0);
  scriptTable.bytes(langSysBytes);
  const scriptTableBytes = scriptTable.toUint8Array();

  const scriptList = new BinaryWriter(14 + scriptTableBytes.length);
  scriptList.u16(2);
  scriptList.tag('DFLT');
  scriptList.u16(14);
  scriptList.tag('latn');
  scriptList.u16(14);
  scriptList.bytes(scriptTableBytes);
  const scriptListBytes = scriptList.toUint8Array();

  const featureTables = activeFeatures.map((feat) => {
    const unique = [...new Set(feat.lookupIndices)].sort((a, b) => a - b);
    const ft = new BinaryWriter(4 + unique.length * 2);
    ft.u16(0);
    ft.u16(unique.length);
    for (const idx of unique) ft.u16(idx);
    return { bytes: ft.toUint8Array(), tag: feat.tag };
  });

  const flHeader = 2 + featureTables.length * 6;
  let flCursor = flHeader;
  const flOffs = featureTables.map((ft) => {
    const o = flCursor;
    flCursor += ft.bytes.length;
    return o;
  });

  const featureList = new BinaryWriter(flCursor);
  featureList.u16(featureTables.length);
  for (let i = 0; i < featureTables.length; i++) {
    featureList.tag(featureTables[i].tag);
    featureList.u16(flOffs[i]);
  }
  for (const ft of featureTables) featureList.bytes(ft.bytes);
  const featureListBytes = featureList.toUint8Array();

  const lookupListBytes = buildLookupList(lookups);

  const slOff = 10;
  const flOff = slOff + scriptListBytes.length;
  const llOff = flOff + featureListBytes.length;
  const gsub = new BinaryWriter(llOff + lookupListBytes.length);
  gsub.u32(0x00_01_00_00);
  gsub.u16(slOff);
  gsub.u16(flOff);
  gsub.u16(llOff);
  gsub.bytes(scriptListBytes);
  gsub.bytes(featureListBytes);
  gsub.bytes(lookupListBytes);
  return gsub.toUint8Array();
}

const LIGHT_PALETTE: readonly RgbaColor[] = [
  [239, 68, 68, 255],
  [245, 158, 11, 255],
  [59, 130, 246, 255],
  [156, 163, 175, 255],
  [190, 24, 93, 255],
  [252, 231, 243, 255],
  [100, 116, 139, 255],
  [148, 163, 184, 255],
  [254, 226, 226, 255],
];

const DARK_PALETTE: readonly RgbaColor[] = [
  [248, 113, 113, 255],
  [251, 191, 36, 255],
  [96, 165, 250, 255],
  [113, 113, 122, 255],
  [244, 114, 182, 255],
  [80, 7, 36, 255],
  [161, 161, 170, 255],
  [113, 113, 122, 255],
  [127, 29, 29, 255],
];

export function extractGuardrailLensPhrases(
  pack: GuardrailRulepack
): OpenTypeLensPhraseRule[] {
  const result: OpenTypeLensPhraseRule[] = [];

  for (const rule of pack.rules) {
    if (rule.kind === 'term') {
      if (rule.terms.length === 0) continue;
      result.push({
        exceptions: rule.exceptions,
        severity: rule.severity === 'error' ? 'error' : 'warning',
        terms: rule.terms,
      });
    } else if (rule.kind === 'banned-claim') {
      if (rule.phrases.length === 0) continue;
      result.push({
        exceptions: rule.exceptions,
        severity: rule.severity === 'error' ? 'error' : 'warning',
        terms: rule.phrases,
      });
    }
  }

  return result;
}

export function hasGuardrailSecretRules(pack: GuardrailRulepack): boolean {
  return pack.rules.some(
    (rule) =>
      rule.kind === 'dlp' &&
      (rule.detector === 'api-token' || rule.detector === 'aws-key')
  );
}

export function compileOpenTypeLensFont(
  baseTtfBytes: Uint8Array,
  options: OpenTypeLensOptions = {}
): CompiledOpenTypeLensFont {
  const {
    boldTtfBytes = null,
    defaultCalt = true,
    familyName = 'Plate Lens Sans',
    markdown = true,
    phrases = [],
    redactPhrases = [],
    rewrites = [],
    secrets = true,
    theme = 'light',
    xray = true,
  } = options;
  const hasRedaction = secrets || redactPhrases.length > 0;

  const { sfntVersion, tables } = parseSfnt(baseTtfBytes);
  const headOrig = tables.get('head');
  const hheaOrig = tables.get('hhea');
  const maxpOrig = tables.get('maxp');
  const cmapOrig = tables.get('cmap');
  const hmtxOrig = tables.get('hmtx');
  const locaOrig = tables.get('loca');
  const origGlyf = tables.get('glyf');

  if (
    !headOrig ||
    !hheaOrig ||
    !maxpOrig ||
    !cmapOrig ||
    !hmtxOrig ||
    !locaOrig ||
    !origGlyf
  ) {
    throw new Error('Base font is missing required TrueType tables');
  }

  const headBytes = new Uint8Array(headOrig);
  const hheaBytes = new Uint8Array(hheaOrig);
  const maxpBytes = new Uint8Array(maxpOrig);
  const headView = new DataView(headBytes.buffer);
  const hheaView = new DataView(hheaBytes.buffer);
  const maxpView = new DataView(maxpBytes.buffer);

  const upm = headView.getUint16(18, false);
  const indexToLocFormat = headView.getInt16(50, false);
  const origNumGlyphs = maxpView.getUint16(4, false);
  const origNumHMetrics = hheaView.getUint16(34, false);

  const cmap = parseCmap(cmapOrig);
  const { adv, lsb } = parseHmtx(hmtxOrig, origNumGlyphs, origNumHMetrics);
  const origLoca = parseLoca(locaOrig, origNumGlyphs, indexToLocFormat);

  let boldOutlineForCp:
    | ((cp: number) => { adv: number; lsb: number; raw: Uint8Array } | null)
    | null = null;

  if (boldTtfBytes) {
    const b = parseSfnt(boldTtfBytes);
    const bHeadBuf = b.tables.get('head');
    const bHheaBuf = b.tables.get('hhea');
    const bMaxpBuf = b.tables.get('maxp');
    const bCmapBuf = b.tables.get('cmap');
    const bHmtxBuf = b.tables.get('hmtx');
    const bLocaBuf = b.tables.get('loca');
    const bGlyf = b.tables.get('glyf');

    if (
      bHeadBuf &&
      bHheaBuf &&
      bMaxpBuf &&
      bCmapBuf &&
      bHmtxBuf &&
      bLocaBuf &&
      bGlyf
    ) {
      const bHead = new DataView(
        bHeadBuf.buffer,
        bHeadBuf.byteOffset,
        bHeadBuf.byteLength
      );
      const bHhea = new DataView(
        bHheaBuf.buffer,
        bHheaBuf.byteOffset,
        bHheaBuf.byteLength
      );
      const bMaxp = new DataView(
        bMaxpBuf.buffer,
        bMaxpBuf.byteOffset,
        bMaxpBuf.byteLength
      );
      const bLocaFmt = bHead.getInt16(50, false);
      const bNumG = bMaxp.getUint16(4, false);
      const bNumHMetrics = bHhea.getUint16(34, false);
      const bCmap = parseCmap(bCmapBuf);
      const bHmtx = parseHmtx(bHmtxBuf, bNumG, bNumHMetrics);
      const bLoca = parseLoca(bLocaBuf, bNumG, bLocaFmt);

      boldOutlineForCp = (cp) => {
        const bgid = bCmap.get(cp);
        if (bgid === undefined) return null;
        const raw = bGlyf.slice(bLoca[bgid], bLoca[bgid + 1]);
        if (raw.length >= 2) {
          const contours = new DataView(
            raw.buffer,
            raw.byteOffset,
            raw.byteLength
          ).getInt16(0, false);
          // Skip composite glyphs because their component GIDs belong to the bold font.
          if (contours < 0) return null;
        }
        return { adv: bHmtx.adv[bgid], lsb: bHmtx.lsb[bgid], raw };
      };
    }
  }

  const trackedCps: number[] = [];
  for (let cp = ASCII_START; cp <= ASCII_END; cp++) {
    if (cmap.has(cp)) trackedCps.push(cp);
  }
  for (const cp of EXTRA_CODE_POINTS) {
    if (cmap.has(cp)) trackedCps.push(cp);
  }

  const newGlyfChunks: Uint8Array[] = [];
  const newAdv = [...adv];
  const newLsb = [...lsb];
  let nextGid = origNumGlyphs;
  let maxAddedPoints = 0;
  let maxAddedContours = 0;
  let maxAddedXMax = 0;
  let maxAddedAdv = 0;

  function addGlyph(
    glyfBytes: Uint8Array,
    advanceWidth: number,
    leftSideBearing = 0
  ): number {
    const gid = nextGid;
    nextGid += 1;
    const padLen = Math.ceil(glyfBytes.length / 4) * 4;
    const chunk = new Uint8Array(padLen);
    chunk.set(glyfBytes);
    newGlyfChunks.push(chunk);
    newAdv.push(advanceWidth);
    newLsb.push(leftSideBearing);
    return gid;
  }

  const palette = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  const scale = upm / 2048;
  const ceilBucket = (w: number, step = 80) =>
    Math.max(step, Math.ceil(w / step) * step);

  const waveByW = new Map<number, number>();
  const strikeByW = new Map<number, number>();
  const codeBgByW = new Map<number, number>();
  const redactByW = new Map<number, number>();

  function getOverlay(
    map: Map<number, number>,
    rawW: number,
    factory: (bw: number) => Uint8Array
  ): number {
    const bw = ceilBucket(rawW, 80);
    const cached = map.get(bw);
    if (cached !== undefined) return cached;
    const gid = addGlyph(factory(bw), bw, 0);
    map.set(bw, gid);
    return gid;
  }

  const getWave = (w: number) =>
    getOverlay(waveByW, w, (bw) =>
      makeWaveGlyph(
        bw,
        -220 * scale,
        55 * scale,
        85 * scale,
        Math.max(1, Math.round(bw / (780 * scale)))
      )
    );
  const getStrike = (w: number) =>
    getOverlay(strikeByW, w, (bw) =>
      makeRectGlyph(-20 * scale, 560 * scale, bw + 20 * scale, 670 * scale)
    );
  const getCodeBg = (w: number) =>
    getOverlay(codeBgByW, w, (bw) =>
      makeRectGlyph(-30 * scale, -320 * scale, bw + 30 * scale, 1680 * scale)
    );
  const getRedact = (w: number) =>
    getOverlay(redactByW, w, (bw) =>
      makeRectGlyph(-40 * scale, -240 * scale, bw + 50 * scale, 1620 * scale)
    );
  const redactTallByW = new Map<number, number>();
  const getRedactTall = (w: number) =>
    getOverlay(redactTallByW, w, (bw) =>
      makeRectGlyph(-40 * scale, -240 * scale, bw + 50 * scale, 2080 * scale)
    );

  const colrEntries: ColrEntry[] = [];
  const banks = {
    bold: new Map<number, number>(),
    boldErr: new Map<number, number>(),
    boldWarn: new Map<number, number>(),
    code: new Map<number, number>(),
    dim: new Map<number, number>(),
    err: new Map<number, number>(),
    heading: new Map<number, number>(),
    heading2: new Map<number, number>(),
    heading2Err: new Map<number, number>(),
    heading2Warn: new Map<number, number>(),
    heading3: new Map<number, number>(),
    heading3Err: new Map<number, number>(),
    heading3Warn: new Map<number, number>(),
    headingErr: new Map<number, number>(),
    headingWarn: new Map<number, number>(),
    quote: new Map<number, number>(),
    redact: new Map<number, number>(),
    redactH1: new Map<number, number>(),
    strike: new Map<number, number>(),
    warn: new Map<number, number>(),
  };

  const mustCmap = (cp: number): number => {
    const g = cmap.get(cp);
    if (g === undefined) {
      throw new Error(`Missing cmap glyph for U+${cp.toString(16)}`);
    }
    return g;
  };
  const boldBaseByCp = new Map<
    number,
    { adv: number; gid: number; lsb: number }
  >();
  const h1BaseByCp = new Map<
    number,
    { adv: number; gid: number; lsb: number }
  >();
  const h2BaseByCp = new Map<
    number,
    { adv: number; gid: number; lsb: number }
  >();
  const h3BaseByCp = new Map<
    number,
    { adv: number; gid: number; lsb: number }
  >();
  const mustEntry = (
    map: Map<number, { adv: number; gid: number; lsb: number }>,
    cp: number
  ) => {
    const entry = map.get(cp);
    if (!entry) {
      throw new Error(`Missing glyph variant for U+${cp.toString(16)}`);
    }
    return entry;
  };

  const H1_SCALE = 1.3;
  const H2_SCALE = 1.15;
  const H3_SCALE = 1.06;

  // Allocate each variant bank contiguously so OpenType Coverage Format 2 compresses each bank into 1 range.
  if (markdown) {
    for (const cp of trackedCps) {
      const baseGid = mustCmap(cp);
      const w = adv[baseGid];
      const l = lsb[baseGid];
      const boldInfo = boldOutlineForCp?.(cp);
      const bw = boldInfo ? boldInfo.adv : w;
      const bl = boldInfo ? boldInfo.lsb : l;
      const sourceRaw =
        boldInfo && boldInfo.raw.length > 0
          ? boldInfo.raw
          : origGlyf.slice(origLoca[baseGid], origLoca[baseGid + 1]);
      const boldBaseGid =
        boldInfo && boldInfo.raw.length > 0
          ? addGlyph(boldInfo.raw, bw, bl)
          : baseGid;
      boldBaseByCp.set(cp, { adv: bw, gid: boldBaseGid, lsb: bl });

      const addScaled = (
        target: Map<number, { adv: number; gid: number; lsb: number }>,
        factor: number
      ) => {
        const scaled = scaleSimpleGlyph(sourceRaw, factor);
        const sw = Math.round(bw * factor);
        if (scaled && scaled.length > 0) {
          const sl = Math.round(bl * factor);
          target.set(cp, { adv: sw, gid: addGlyph(scaled, sw, sl), lsb: sl });
        } else {
          target.set(cp, {
            adv: cp === 0x20 ? sw : bw,
            gid: boldBaseGid,
            lsb: bl,
          });
        }
      };
      addScaled(h1BaseByCp, H1_SCALE);
      addScaled(h2BaseByCp, H2_SCALE);
      addScaled(h3BaseByCp, H3_SCALE);
    }
  }

  const allocBank = (
    target: Map<number, number>,
    build: (
      cp: number,
      baseGid: number,
      w: number,
      l: number
    ) => {
      adv?: number;
      layers: Array<{ gid: number; paletteIndex: number }>;
      lsb?: number;
    }
  ) => {
    for (const cp of trackedCps) {
      const baseGid = mustCmap(cp);
      const w = adv[baseGid];
      const l = lsb[baseGid];
      const spec = build(cp, baseGid, w, l);
      const gid = addGlyph(new Uint8Array(0), spec.adv ?? w, spec.lsb ?? l);
      target.set(cp, gid);
      colrEntries.push({ gid, layers: spec.layers });
    }
  };

  allocBank(banks.err, (_cp, baseGid, w) => ({
    layers: [
      { gid: baseGid, paletteIndex: FOREGROUND_COLOR_INDEX },
      { gid: getWave(w), paletteIndex: 0 },
    ],
  }));

  allocBank(banks.warn, (_cp, baseGid, w) => ({
    layers: [
      { gid: baseGid, paletteIndex: FOREGROUND_COLOR_INDEX },
      { gid: getWave(w), paletteIndex: 1 },
    ],
  }));

  if (hasRedaction) {
    // Foreground color index adapts one .ttf automatically to both light and dark mode apps.
    allocBank(banks.redact, (_cp, _baseGid, w) => ({
      layers: [{ gid: getRedact(w), paletteIndex: FOREGROUND_COLOR_INDEX }],
      lsb: 0,
    }));
    if (markdown) {
      allocBank(banks.redactH1, (cp) => {
        const h1 = mustEntry(h1BaseByCp, cp);
        return {
          adv: h1.adv,
          layers: [
            {
              gid: getRedactTall(h1.adv),
              paletteIndex: FOREGROUND_COLOR_INDEX,
            },
          ],
          lsb: 0,
        };
      });
    }
  }

  if (markdown) {
    allocBank(banks.dim, (_cp, baseGid) => ({
      layers: [{ gid: baseGid, paletteIndex: 3 }],
    }));
    allocBank(banks.heading, (cp) => {
      const h = mustEntry(h1BaseByCp, cp);
      return {
        adv: h.adv,
        layers: [{ gid: h.gid, paletteIndex: 2 }],
        lsb: h.lsb,
      };
    });
    allocBank(banks.heading2, (cp) => {
      const h = mustEntry(h2BaseByCp, cp);
      return {
        adv: h.adv,
        layers: [{ gid: h.gid, paletteIndex: 2 }],
        lsb: h.lsb,
      };
    });
    allocBank(banks.heading3, (cp) => {
      const h = mustEntry(h3BaseByCp, cp);
      return {
        adv: h.adv,
        layers: [{ gid: h.gid, paletteIndex: 2 }],
        lsb: h.lsb,
      };
    });
    allocBank(banks.quote, (_cp, baseGid) => ({
      layers: [{ gid: baseGid, paletteIndex: 6 }],
    }));
    allocBank(banks.code, (_cp, baseGid, w) => ({
      layers: [
        { gid: getCodeBg(w), paletteIndex: 5 },
        { gid: baseGid, paletteIndex: 4 },
      ],
    }));
    allocBank(banks.bold, (cp) => {
      const b = mustEntry(boldBaseByCp, cp);
      return {
        adv: b.adv,
        layers: [{ gid: b.gid, paletteIndex: FOREGROUND_COLOR_INDEX }],
        lsb: b.lsb,
      };
    });
    allocBank(banks.boldErr, (cp) => {
      const b = mustEntry(boldBaseByCp, cp);
      return {
        adv: b.adv,
        layers: [
          { gid: b.gid, paletteIndex: FOREGROUND_COLOR_INDEX },
          { gid: getWave(b.adv), paletteIndex: 0 },
        ],
        lsb: b.lsb,
      };
    });
    allocBank(banks.boldWarn, (cp) => {
      const b = mustEntry(boldBaseByCp, cp);
      return {
        adv: b.adv,
        layers: [
          { gid: b.gid, paletteIndex: FOREGROUND_COLOR_INDEX },
          { gid: getWave(b.adv), paletteIndex: 1 },
        ],
        lsb: b.lsb,
      };
    });
    const allocHeadingSquiggles = (
      srcMap: Map<number, { adv: number; gid: number; lsb: number }>,
      errBank: Map<number, number>,
      warnBank: Map<number, number>
    ) => {
      allocBank(errBank, (cp) => {
        const h = mustEntry(srcMap, cp);
        return {
          adv: h.adv,
          layers: [
            { gid: h.gid, paletteIndex: 2 },
            { gid: getWave(h.adv), paletteIndex: 0 },
          ],
          lsb: h.lsb,
        };
      });
      allocBank(warnBank, (cp) => {
        const h = mustEntry(srcMap, cp);
        return {
          adv: h.adv,
          layers: [
            { gid: h.gid, paletteIndex: 2 },
            { gid: getWave(h.adv), paletteIndex: 1 },
          ],
          lsb: h.lsb,
        };
      });
    };
    allocHeadingSquiggles(h1BaseByCp, banks.headingErr, banks.headingWarn);
    allocHeadingSquiggles(h2BaseByCp, banks.heading2Err, banks.heading2Warn);
    allocHeadingSquiggles(h3BaseByCp, banks.heading3Err, banks.heading3Warn);
    allocBank(banks.strike, (_cp, baseGid, w) => ({
      layers: [
        { gid: baseGid, paletteIndex: 7 },
        { gid: getStrike(w), paletteIndex: 7 },
      ],
    }));
  }

  let btOpenGid = 0;
  let btCloseGid = 0;
  let starOpenGid = 0;
  let starCloseGid = 0;
  let tildeOpenGid = 0;
  let tildeCloseGid = 0;

  if (markdown) {
    const mkDelim = (cp: number) => {
      const base = cmap.get(cp);
      if (base === undefined) return 0;
      const g = addGlyph(new Uint8Array(0), adv[base], lsb[base]);
      colrEntries.push({
        gid: g,
        layers: [{ gid: base, paletteIndex: 3 }],
      });
      return g;
    };
    btOpenGid = mkDelim(0x60);
    btCloseGid = mkDelim(0x60);
    starOpenGid = mkDelim(0x2a);
    starCloseGid = mkDelim(0x2a);
    tildeOpenGid = mkDelim(0x7e);
    tildeCloseGid = mkDelim(0x7e);
  }

  const lookups: GsubLookup[] = [];
  const caltLookups: number[] = [];
  const markdownLookups: number[] = [];
  const rewriteLookups: number[] = [];
  const streamerLookups: number[] = [];
  const guardrailLookups: number[] = [];
  const xrayLookups: number[] = [];
  let extHeaderBytes = 2;
  let truncatedRules = 0;

  const addSingleLookup = (pairs: ReadonlyArray<readonly [number, number]>) => {
    const st = encodeSingleSubstSubtable(pairs);
    const idx = lookups.length;
    lookups.push({ subtables: [st], type: 1 });
    extHeaderBytes += 2 + 6 + 10;
    return idx;
  };

  const addChainLookup = (
    subtables: Uint8Array[],
    bucket?: number[]
  ): boolean => {
    const delta = 2 + 6 + subtables.length * 10;
    if (extHeaderBytes + delta > 60_000) {
      return false;
    }
    const idx = lookups.length;
    lookups.push({ subtables, type: 6 });
    caltLookups.push(idx);
    bucket?.push(idx);
    extHeaderBytes += delta;
    return true;
  };

  const bankPairs = (
    bank: Map<number, number>
  ): Array<readonly [number, number]> =>
    [...bank.entries()].map(([cp, toGid]) => [mustCmap(cp), toGid] as const);

  const gidOf = (ch: string) => cmap.get(ch.charCodeAt(0));
  const charsOf = (str: string): string[] => {
    const out: string[] = [];
    for (const ch of str) out.push(ch);
    return out;
  };

  const ciGids = (ch: string): number[] => {
    const cps: number[] = [];
    const lo = ch.toLowerCase().charCodeAt(0);
    const hi = ch.toUpperCase().charCodeAt(0);
    cps.push(lo);
    if (hi !== lo) cps.push(hi);
    if (ch === "'" && cmap.has(0x20_19)) cps.push(0x20_19);

    const out: number[] = [];
    for (const cp of cps) {
      const base = cmap.get(cp);
      if (base !== undefined) out.push(base);
      if (markdown) {
        const bG = banks.bold.get(cp);
        if (bG !== undefined) out.push(bG);
        const h1 = banks.heading.get(cp);
        if (h1 !== undefined) out.push(h1);
        const h2 = banks.heading2.get(cp);
        if (h2 !== undefined) out.push(h2);
        const h3 = banks.heading3.get(cp);
        if (h3 !== undefined) out.push(h3);
      }
    }
    return out;
  };

  const wordGids: number[] = [];
  const pushWordCp = (cp: number) => {
    const base = cmap.get(cp);
    if (base !== undefined) wordGids.push(base);
    if (markdown) {
      const bG = banks.bold.get(cp);
      if (bG !== undefined) wordGids.push(bG);
      const h1 = banks.heading.get(cp);
      if (h1 !== undefined) wordGids.push(h1);
      const h2 = banks.heading2.get(cp);
      if (h2 !== undefined) wordGids.push(h2);
      const h3 = banks.heading3.get(cp);
      if (h3 !== undefined) wordGids.push(h3);
    }
  };
  for (let cp = 0x30; cp <= 0x39; cp++) pushWordCp(cp);
  for (let cp = 0x41; cp <= 0x5a; cp++) pushWordCp(cp);
  for (let cp = 0x61; cp <= 0x7a; cp++) pushWordCp(cp);
  pushWordCp(0x5f);

  const allBaseGids = trackedCps.map((cp) => mustCmap(cp));

  if (markdown) {
    const lkDim = addSingleLookup(bankPairs(banks.dim));
    const lkHeading = addSingleLookup(bankPairs(banks.heading));
    const lkHeading2 = addSingleLookup(bankPairs(banks.heading2));
    const lkHeading3 = addSingleLookup(bankPairs(banks.heading3));
    const lkQuote = addSingleLookup(bankPairs(banks.quote));
    const lkCode = addSingleLookup(bankPairs(banks.code));
    const lkBold = addSingleLookup(bankPairs(banks.bold));
    const lkStrike = addSingleLookup(bankPairs(banks.strike));

    const hashG = gidOf('#');
    const spaceG = gidOf(' ');
    const gtG = gidOf('>');
    const btG = gidOf('`');
    const starG = gidOf('*');
    const tildeG = gidOf('~');
    const heading1All = [...banks.heading.values()];
    const heading2All = [...banks.heading2.values()];
    const heading3All = [...banks.heading3.values()];
    const quoteAll = [...banks.quote.values()];
    const codeAll = [...banks.code.values()];
    const boldAll = [...banks.bold.values()];
    const strikeAll = [...banks.strike.values()];

    if (hashG !== undefined && spaceG !== undefined) {
      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [allBaseGids],
            input: [[hashG]],
            substs: [],
          }),
          encodeChainContext3Subtable({
            input: [[hashG], [hashG], [hashG], [spaceG]],
            substs: [
              { lookupIndex: lkDim, seqIndex: 0 },
              { lookupIndex: lkDim, seqIndex: 1 },
              { lookupIndex: lkDim, seqIndex: 2 },
              { lookupIndex: lkHeading3, seqIndex: 3 },
            ],
          }),
          encodeChainContext3Subtable({
            input: [[hashG], [hashG], [spaceG]],
            substs: [
              { lookupIndex: lkDim, seqIndex: 0 },
              { lookupIndex: lkDim, seqIndex: 1 },
              { lookupIndex: lkHeading2, seqIndex: 2 },
            ],
          }),
          encodeChainContext3Subtable({
            input: [[hashG], [spaceG]],
            substs: [
              { lookupIndex: lkDim, seqIndex: 0 },
              { lookupIndex: lkHeading, seqIndex: 1 },
            ],
          }),
        ],
        markdownLookups
      );

      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [heading1All],
            input: [allBaseGids],
            substs: [{ lookupIndex: lkHeading, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            backtrack: [heading2All],
            input: [allBaseGids],
            substs: [{ lookupIndex: lkHeading2, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            backtrack: [heading3All],
            input: [allBaseGids],
            substs: [{ lookupIndex: lkHeading3, seqIndex: 0 }],
          }),
        ],
        markdownLookups
      );
    }

    if (gtG !== undefined && spaceG !== undefined) {
      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [allBaseGids],
            input: [[gtG]],
            substs: [],
          }),
          encodeChainContext3Subtable({
            input: [[gtG], [spaceG]],
            substs: [
              { lookupIndex: lkDim, seqIndex: 0 },
              { lookupIndex: lkQuote, seqIndex: 1 },
            ],
          }),
        ],
        markdownLookups
      );

      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [quoteAll],
            input: [allBaseGids],
            substs: [{ lookupIndex: lkQuote, seqIndex: 0 }],
          }),
        ],
        markdownLookups
      );
    }

    if (btG !== undefined && btOpenGid > 0 && btCloseGid > 0) {
      const lkBtOpen = addSingleLookup([[btG, btOpenGid]]);
      const lkBtClose = addSingleLookup([[btG, btCloseGid]]);
      const nonBtBase = allBaseGids.filter((g) => g !== btG);
      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [codeAll],
            input: [[btG]],
            substs: [{ lookupIndex: lkBtClose, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            backtrack: [[btOpenGid, ...codeAll]],
            input: [nonBtBase],
            substs: [{ lookupIndex: lkCode, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            input: [[btG]],
            lookahead: [nonBtBase],
            substs: [{ lookupIndex: lkBtOpen, seqIndex: 0 }],
          }),
        ],
        markdownLookups
      );
    }

    if (starG !== undefined && starOpenGid > 0 && starCloseGid > 0) {
      const lkStarOpen = addSingleLookup([[starG, starOpenGid]]);
      const lkStarClose = addSingleLookup([[starG, starCloseGid]]);
      const nonStarBase = allBaseGids.filter((g) => g !== starG);
      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [boldAll],
            input: [[starG], [starG]],
            substs: [
              { lookupIndex: lkStarClose, seqIndex: 0 },
              { lookupIndex: lkStarClose, seqIndex: 1 },
            ],
          }),
          encodeChainContext3Subtable({
            backtrack: [[starOpenGid, ...boldAll]],
            input: [nonStarBase],
            substs: [{ lookupIndex: lkBold, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            backtrack: [boldAll],
            input: [[starG]],
            lookahead: [nonStarBase],
            substs: [{ lookupIndex: lkBold, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            input: [[starG], [starG]],
            lookahead: [nonStarBase],
            substs: [
              { lookupIndex: lkStarOpen, seqIndex: 0 },
              { lookupIndex: lkStarOpen, seqIndex: 1 },
            ],
          }),
        ],
        markdownLookups
      );
    }

    if (tildeG !== undefined && tildeOpenGid > 0 && tildeCloseGid > 0) {
      const lkTildeOpen = addSingleLookup([[tildeG, tildeOpenGid]]);
      const lkTildeClose = addSingleLookup([[tildeG, tildeCloseGid]]);
      const nonTildeBase = allBaseGids.filter((g) => g !== tildeG);
      addChainLookup(
        [
          encodeChainContext3Subtable({
            backtrack: [strikeAll],
            input: [[tildeG], [tildeG]],
            substs: [
              { lookupIndex: lkTildeClose, seqIndex: 0 },
              { lookupIndex: lkTildeClose, seqIndex: 1 },
            ],
          }),
          encodeChainContext3Subtable({
            backtrack: [[tildeOpenGid, ...strikeAll]],
            input: [nonTildeBase],
            substs: [{ lookupIndex: lkStrike, seqIndex: 0 }],
          }),
          encodeChainContext3Subtable({
            input: [[tildeG], [tildeG]],
            lookahead: [nonTildeBase],
            substs: [
              { lookupIndex: lkTildeOpen, seqIndex: 0 },
              { lookupIndex: lkTildeOpen, seqIndex: 1 },
            ],
          }),
        ],
        markdownLookups
      );
    }
  }

  if (rewrites.length > 0) {
    const ligatureEntries: Array<{
      components: readonly number[];
      ligatureGlyph: number;
    }> = [];
    const rewriteChainSubs: Uint8Array[] = [];
    const seenKeys = new Set<string>();

    const sortedRewrites = [...rewrites]
      .map((rule) => ({ from: rule.from.trim(), to: rule.to }))
      .filter((rule) => rule.from.length >= 2 && rule.to.length > 0)
      .sort((a, b) => b.from.length - a.from.length);

    for (const rule of sortedRewrites) {
      const toParts: Array<{ adv: number; raw: Uint8Array }> = [];
      let canCompose = true;
      for (const ch of charsOf(rule.to)) {
        const g = gidOf(ch);
        if (g === undefined) {
          canCompose = false;
          break;
        }
        toParts.push({
          adv: adv[g],
          raw: origGlyf.slice(origLoca[g], origLoca[g + 1]),
        });
      }
      if (!canCompose) continue;
      const composed = composeTextGlyph(toParts);
      if (!composed) continue;

      const ligGid = addGlyph(composed.bytes, composed.adv, composed.lsb);
      if (composed.points > maxAddedPoints) maxAddedPoints = composed.points;
      if (composed.contours > maxAddedContours) {
        maxAddedContours = composed.contours;
      }
      if (composed.xMax > maxAddedXMax) maxAddedXMax = composed.xMax;
      if (composed.adv > maxAddedAdv) maxAddedAdv = composed.adv;

      const lower = rule.from.toLowerCase();
      const titled =
        lower.length > 0 ? lower[0].toUpperCase() + lower.slice(1) : lower;
      const variants = [...new Set([rule.from, lower, titled])];

      for (const variant of variants) {
        if (seenKeys.has(variant)) continue;
        const comps: number[] = [];
        let ok = true;
        for (const ch of charsOf(variant)) {
          const g = gidOf(ch);
          if (g === undefined) {
            ok = false;
            break;
          }
          comps.push(g);
        }
        if (!ok || comps.length < 2) continue;
        seenKeys.add(variant);
        ligatureEntries.push({ components: comps, ligatureGlyph: ligGid });
      }
    }

    if (ligatureEntries.length > 0) {
      const ligSubtable = encodeLigatureSubstSubtable(ligatureEntries);
      const lkLig = lookups.length;
      lookups.push({ subtables: [ligSubtable], type: 4 });
      extHeaderBytes += 2 + 6 + 10;

      for (const entry of ligatureEntries) {
        const input = entry.components.map((g) => [g]);
        const firstIsWord = wordGids.includes(entry.components[0]);
        const lastComp = entry.components.at(-1);
        const lastIsWord =
          lastComp !== undefined && wordGids.includes(lastComp);
        if (firstIsWord) {
          rewriteChainSubs.push(
            encodeChainContext3Subtable({
              backtrack: [wordGids],
              input,
              substs: [],
            })
          );
        }
        if (lastIsWord) {
          rewriteChainSubs.push(
            encodeChainContext3Subtable({
              input,
              lookahead: [wordGids],
              substs: [],
            })
          );
        }
        rewriteChainSubs.push(
          encodeChainContext3Subtable({
            input,
            substs: [{ lookupIndex: lkLig, seqIndex: 0 }],
          })
        );
      }

      if (
        rewriteChainSubs.length > 0 &&
        !addChainLookup(rewriteChainSubs, rewriteLookups)
      ) {
        truncatedRules += 1;
      }
    }
  }

  if (hasRedaction) {
    const redactPairs = bankPairs(banks.redact);
    if (markdown) {
      for (const cp of trackedCps) {
        const redactG = banks.redact.get(cp);
        if (redactG === undefined) continue;
        const bG = banks.bold.get(cp);
        if (bG !== undefined) redactPairs.push([bG, redactG]);
        const h1G = banks.heading.get(cp);
        const h1RedactG = banks.redactH1.get(cp) ?? redactG;
        if (h1G !== undefined) redactPairs.push([h1G, h1RedactG]);
        const h2G = banks.heading2.get(cp);
        if (h2G !== undefined) redactPairs.push([h2G, redactG]);
        const h3G = banks.heading3.get(cp);
        if (h3G !== undefined) redactPairs.push([h3G, redactG]);
        const qG = banks.quote.get(cp);
        if (qG !== undefined) redactPairs.push([qG, redactG]);
        const cG = banks.code.get(cp);
        if (cG !== undefined) redactPairs.push([cG, redactG]);
      }
    }
    const lkRedact = addSingleLookup(redactPairs);
    const redactAll = [...banks.redact.values(), ...banks.redactH1.values()];

    const variantsOfCp = (cp: number): number[] => {
      const out: number[] = [];
      const base = cmap.get(cp);
      if (base !== undefined) out.push(base);
      if (markdown) {
        const bG = banks.bold.get(cp);
        if (bG !== undefined) out.push(bG);
        const h1 = banks.heading.get(cp);
        if (h1 !== undefined) out.push(h1);
        const h2 = banks.heading2.get(cp);
        if (h2 !== undefined) out.push(h2);
        const h3 = banks.heading3.get(cp);
        if (h3 !== undefined) out.push(h3);
        const qG = banks.quote.get(cp);
        if (qG !== undefined) out.push(qG);
        const cG = banks.code.get(cp);
        if (cG !== undefined) out.push(cG);
      }
      return out;
    };

    const digitGids: number[] = [];
    for (let cp = 0x30; cp <= 0x39; cp++) digitGids.push(...variantsOfCp(cp));

    const emailBodyGids: number[] = [];
    for (let cp = 0x30; cp <= 0x39; cp++) {
      emailBodyGids.push(...variantsOfCp(cp));
    }
    for (let cp = 0x41; cp <= 0x5a; cp++) {
      emailBodyGids.push(...variantsOfCp(cp));
    }
    for (let cp = 0x61; cp <= 0x7a; cp++) {
      emailBodyGids.push(...variantsOfCp(cp));
    }
    for (const ch of ['_', '-', '+']) {
      emailBodyGids.push(...variantsOfCp(ch.charCodeAt(0)));
    }
    const dotVariants = variantsOfCp(0x2e);
    const atVariants = variantsOfCp(0x40);

    if (secrets) {
      // 1. Emails (user@domain.tld) run first so backward local-part expansion only sees email redacts.
      if (atVariants.length > 0 && emailBodyGids.length > 0) {
        addChainLookup(
          [
            encodeChainContext3Subtable({
              backtrack: [emailBodyGids],
              input: [atVariants],
              lookahead: [emailBodyGids],
              substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
            }),
          ],
          streamerLookups
        );
        const forwardEmailSubs = [
          encodeChainContext3Subtable({
            backtrack: [redactAll],
            input: [emailBodyGids],
            substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
          }),
        ];
        if (dotVariants.length > 0) {
          forwardEmailSubs.push(
            encodeChainContext3Subtable({
              backtrack: [redactAll],
              input: [dotVariants],
              lookahead: [emailBodyGids],
              substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
            })
          );
        }
        addChainLookup(forwardEmailSubs, streamerLookups);
        const emailLeftChars = [...emailBodyGids, ...dotVariants];
        for (let pass = 0; pass < 18; pass++) {
          addChainLookup(
            [
              encodeChainContext3Subtable({
                input: [emailLeftChars],
                lookahead: [redactAll],
                substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
              }),
            ],
            streamerLookups
          );
        }
      }

      // 2. IPv4 addresses (a.b.c.d): require 3 numeric dots so semver (54.0.0) stays untouched.
      const baseDot = gidOf('.');
      if (
        baseDot !== undefined &&
        dotVariants.length > 0 &&
        digitGids.length > 0
      ) {
        const dotW = adv[baseDot];
        const dotL = lsb[baseDot];
        const mkDotMarker = () => {
          const g = addGlyph(new Uint8Array(0), dotW, dotL);
          colrEntries.push({
            gid: g,
            layers: [{ gid: baseDot, paletteIndex: FOREGROUND_COLOR_INDEX }],
          });
          return g;
        };
        const ipDot1 = mkDotMarker();
        const ipDot2 = mkDotMarker();
        const ipDot3 = mkDotMarker();
        const lkIpDot1 = addSingleLookup(
          dotVariants.map((g) => [g, ipDot1] as const)
        );
        const lkIpDot2 = addSingleLookup([[ipDot1, ipDot2]]);
        const lkIpDot3 = addSingleLookup([[ipDot2, ipDot3]]);
        const lkIpDotRedact = addSingleLookup([
          [ipDot1, banks.redact.get(0x2e) ?? ipDot1],
          [ipDot2, banks.redact.get(0x2e) ?? ipDot2],
          [ipDot3, banks.redact.get(0x2e) ?? ipDot3],
        ]);

        addChainLookup(
          [
            encodeChainContext3Subtable({
              backtrack: [digitGids],
              input: [dotVariants],
              lookahead: [digitGids],
              substs: [{ lookupIndex: lkIpDot1, seqIndex: 0 }],
            }),
          ],
          streamerLookups
        );
        addChainLookup(
          [
            encodeChainContext3Subtable({
              input: [[ipDot1]],
              lookahead: [digitGids, [ipDot1]],
              substs: [{ lookupIndex: lkIpDot2, seqIndex: 0 }],
            }),
            encodeChainContext3Subtable({
              input: [[ipDot1]],
              lookahead: [digitGids, digitGids, [ipDot1]],
              substs: [{ lookupIndex: lkIpDot2, seqIndex: 0 }],
            }),
            encodeChainContext3Subtable({
              input: [[ipDot1]],
              lookahead: [digitGids, digitGids, digitGids, [ipDot1]],
              substs: [{ lookupIndex: lkIpDot2, seqIndex: 0 }],
            }),
          ],
          streamerLookups
        );
        addChainLookup(
          [
            encodeChainContext3Subtable({
              input: [[ipDot2]],
              lookahead: [digitGids, [ipDot2]],
              substs: [{ lookupIndex: lkIpDot3, seqIndex: 0 }],
            }),
            encodeChainContext3Subtable({
              input: [[ipDot2]],
              lookahead: [digitGids, digitGids, [ipDot2]],
              substs: [{ lookupIndex: lkIpDot3, seqIndex: 0 }],
            }),
            encodeChainContext3Subtable({
              input: [[ipDot2]],
              lookahead: [digitGids, digitGids, digitGids, [ipDot2]],
              substs: [{ lookupIndex: lkIpDot3, seqIndex: 0 }],
            }),
          ],
          streamerLookups
        );
        addChainLookup(
          [
            encodeChainContext3Subtable({
              input: [digitGids, digitGids, digitGids, [ipDot3]],
              substs: [
                { lookupIndex: lkRedact, seqIndex: 0 },
                { lookupIndex: lkRedact, seqIndex: 1 },
                { lookupIndex: lkRedact, seqIndex: 2 },
                { lookupIndex: lkIpDotRedact, seqIndex: 3 },
              ],
            }),
            encodeChainContext3Subtable({
              input: [digitGids, digitGids, [ipDot3]],
              substs: [
                { lookupIndex: lkRedact, seqIndex: 0 },
                { lookupIndex: lkRedact, seqIndex: 1 },
                { lookupIndex: lkIpDotRedact, seqIndex: 2 },
              ],
            }),
            encodeChainContext3Subtable({
              input: [digitGids, [ipDot3]],
              substs: [
                { lookupIndex: lkRedact, seqIndex: 0 },
                { lookupIndex: lkIpDotRedact, seqIndex: 1 },
              ],
            }),
          ],
          streamerLookups
        );
        addChainLookup(
          [
            encodeChainContext3Subtable({
              backtrack: [redactAll],
              input: [digitGids],
              substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
            }),
            encodeChainContext3Subtable({
              backtrack: [redactAll],
              input: [[ipDot1, ipDot2, ipDot3]],
              substs: [{ lookupIndex: lkIpDotRedact, seqIndex: 0 }],
            }),
          ],
          streamerLookups
        );
      }

      // 3. API keys, tokens, and JWTs (sk_, pk_, sk-ant-, sk-proj-, ghp_, AKIA, xoxb-, eyJ).
      const tokenChars = [...wordGids];
      for (const ch of ['-', '_', '=']) {
        tokenChars.push(...variantsOfCp(ch.charCodeAt(0)));
      }

      const prefixes = [
        'sk_live_',
        'sk_test_',
        'pk_live_',
        'pk_test_',
        'sk-proj-',
        'sk-ant-',
        'sk-',
        'ghp_',
        'gho_',
        'AKIA',
        'xoxb-',
        'eyJ',
      ];
      const secretSubs = [
        encodeChainContext3Subtable({
          backtrack: [redactAll],
          input: [tokenChars],
          substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
        }),
      ];
      if (dotVariants.length > 0) {
        secretSubs.push(
          encodeChainContext3Subtable({
            backtrack: [redactAll],
            input: [dotVariants],
            lookahead: [tokenChars],
            substs: [{ lookupIndex: lkRedact, seqIndex: 0 }],
          })
        );
      }

      for (const pfx of prefixes) {
        const input = charsOf(pfx)
          .map((ch) => variantsOfCp(ch.charCodeAt(0)))
          .filter((a) => a.length > 0);
        if (input.length !== pfx.length) continue;
        secretSubs.push(
          encodeChainContext3Subtable({
            backtrack: [wordGids],
            input,
            substs: [],
          }),
          encodeChainContext3Subtable({
            input,
            lookahead: [tokenChars, tokenChars, tokenChars, tokenChars],
            substs: input.map((_, i) => ({
              lookupIndex: lkRedact,
              seqIndex: i,
            })),
          })
        );
      }
      if (tokenChars.length > 0) {
        addChainLookup(secretSubs, streamerLookups);
      }
    }

    // 4. Custom Streamer Mode blackout phrases (client names, internal codenames, sidebar items).
    if (redactPhrases.length > 0) {
      const sortedRedact = [...redactPhrases]
        .map((t) => t.trim())
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
      const customRedactSubs: Uint8Array[] = [];

      const ciAllVariants = (ch: string): number[] => {
        const cps: number[] = [];
        const lo = ch.toLowerCase().charCodeAt(0);
        const hi = ch.toUpperCase().charCodeAt(0);
        cps.push(lo);
        if (hi !== lo) cps.push(hi);
        if (ch === "'" && cmap.has(0x20_19)) cps.push(0x20_19);
        return cps.flatMap(variantsOfCp);
      };

      for (const term of sortedRedact) {
        const input = charsOf(term)
          .map(ciAllVariants)
          .filter((a) => a.length > 0);
        if (input.length !== term.length) continue;
        customRedactSubs.push(
          encodeChainContext3Subtable({
            input,
            substs: input.map((_, i) => ({
              lookupIndex: lkRedact,
              seqIndex: i,
            })),
          })
        );
      }
      if (
        customRedactSubs.length > 0 &&
        !addChainLookup(customRedactSubs, streamerLookups)
      ) {
        truncatedRules += 1;
      }
    }
  }

  // 5. Homoglyph & invisible zero-width X-Ray (reveals Cyrillic spoofs and hidden format chars).
  if (xray) {
    const xrayPairs: Array<readonly [number, number]> = [];
    const pillW = Math.round(520 * scale);
    const zwDiamond = addGlyph(
      encodeSimpleGlyph([
        [60 * scale, 560 * scale],
        [pillW / 2, 1120 * scale],
        [pillW - 60 * scale, 560 * scale],
        [pillW / 2, 0],
      ]),
      pillW,
      0
    );

    for (const cp of XRAY_ZERO_WIDTH_CODE_POINTS) {
      const baseGid = cmap.get(cp);
      if (baseGid === undefined) continue;
      const g = addGlyph(new Uint8Array(0), pillW, 0);
      colrEntries.push({
        gid: g,
        layers: [
          { gid: getCodeBg(pillW), paletteIndex: 8 },
          { gid: zwDiamond, paletteIndex: 0 },
        ],
      });
      xrayPairs.push([baseGid, g]);
    }

    for (const cp of XRAY_HOMOGLYPH_CODE_POINTS) {
      const baseGid = cmap.get(cp);
      if (baseGid === undefined) continue;
      const w = adv[baseGid];
      const l = lsb[baseGid];
      const g = addGlyph(new Uint8Array(0), w, l);
      colrEntries.push({
        gid: g,
        layers: [
          { gid: getCodeBg(w), paletteIndex: 8 },
          { gid: baseGid, paletteIndex: 0 },
          { gid: getWave(w), paletteIndex: 0 },
        ],
      });
      xrayPairs.push([baseGid, g]);
    }

    if (xrayPairs.length > 0) {
      const lkXray = addSingleLookup(xrayPairs);
      caltLookups.push(lkXray);
      xrayLookups.push(lkXray);
    }
  }

  if (phrases.length > 0) {
    const errPairs = bankPairs(banks.err);
    const warnPairs = bankPairs(banks.warn);

    if (markdown) {
      const headingBanks: ReadonlyArray<
        readonly [Map<number, number>, Map<number, number>, Map<number, number>]
      > = [
        [banks.bold, banks.boldErr, banks.boldWarn],
        [banks.heading, banks.headingErr, banks.headingWarn],
        [banks.heading2, banks.heading2Err, banks.heading2Warn],
        [banks.heading3, banks.heading3Err, banks.heading3Warn],
      ];
      for (const cp of trackedCps) {
        for (const [baseBank, errBank, warnBank] of headingBanks) {
          const bG = baseBank.get(cp);
          const eG = errBank.get(cp);
          const wG = warnBank.get(cp);
          if (bG !== undefined && eG !== undefined && wG !== undefined) {
            errPairs.push([bG, eG]);
            warnPairs.push([bG, wG]);
          }
        }
      }
    }

    const lkErr = addSingleLookup(errPairs);
    const lkWarn = addSingleLookup(warnPairs);

    for (const rule of phrases) {
      const targetLk = rule.severity === 'warning' ? lkWarn : lkErr;
      const subtables: Uint8Array[] = [];

      for (const exc of rule.exceptions ?? []) {
        const clean = exc.trim();
        if (!clean) continue;
        const input = charsOf(clean)
          .map(ciGids)
          .filter((a) => a.length > 0);
        if (input.length !== clean.length) continue;
        subtables.push(encodeChainContext3Subtable({ input, substs: [] }));
      }

      const sortedTerms = [...rule.terms]
        .map((t) => t.trim())
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);

      for (const term of sortedTerms) {
        const input = charsOf(term)
          .map(ciGids)
          .filter((a) => a.length > 0);
        if (input.length !== term.length) continue;
        const startsWord = /[A-Za-z0-9_]/.test(term[0] ?? '');
        const endsWord = /[A-Za-z0-9_]/.test(term.at(-1) ?? '');
        if (startsWord) {
          subtables.push(
            encodeChainContext3Subtable({
              backtrack: [wordGids],
              input,
              substs: [],
            })
          );
        }
        if (endsWord) {
          subtables.push(
            encodeChainContext3Subtable({
              input,
              lookahead: [wordGids],
              substs: [],
            })
          );
        }
        subtables.push(
          encodeChainContext3Subtable({
            input,
            substs: input.map((_, i) => ({
              lookupIndex: targetLk,
              seqIndex: i,
            })),
          })
        );
      }

      if (
        subtables.length > 0 &&
        !addChainLookup(subtables, guardrailLookups)
      ) {
        truncatedRules += 1;
      }
    }
  }

  const newNumGlyphs = nextGid;
  const totalNewGlyf = newGlyfChunks.reduce((acc, c) => acc + c.length, 0);
  const startCursor = origLoca[origNumGlyphs];
  const finalGlyf = new Uint8Array(startCursor + totalNewGlyf);
  finalGlyf.set(origGlyf.subarray(0, startCursor));

  const finalLoca = new BinaryWriter((newNumGlyphs + 1) * 4);
  for (let i = 0; i <= origNumGlyphs; i++) finalLoca.u32(origLoca[i]);
  let gCursor = startCursor;
  for (const chunk of newGlyfChunks) {
    gCursor += chunk.length;
    finalLoca.u32(gCursor);
    finalGlyf.set(chunk, gCursor - chunk.length);
  }

  const hmtxOut = new BinaryWriter(newNumGlyphs * 4);
  for (let i = 0; i < newNumGlyphs; i++) {
    hmtxOut.u16(newAdv[i]);
    hmtxOut.i16(newLsb[i]);
  }

  if (markdown) {
    const origYMax = headView.getInt16(42, false);
    const minNeededYMax = Math.round(2080 * scale);
    if (origYMax < minNeededYMax) {
      headView.setInt16(42, minNeededYMax, false);
    }
  }
  if (maxAddedXMax > headView.getInt16(40, false)) {
    headView.setInt16(40, Math.min(32_767, maxAddedXMax), false);
  }
  if (maxAddedAdv > hheaView.getUint16(10, false)) {
    hheaView.setUint16(10, Math.min(65_535, maxAddedAdv), false);
  }
  if (maxpBytes.length >= 10) {
    if (maxAddedPoints > maxpView.getUint16(6, false)) {
      maxpView.setUint16(6, Math.min(65_535, maxAddedPoints), false);
    }
    if (maxAddedContours > maxpView.getUint16(8, false)) {
      maxpView.setUint16(8, Math.min(65_535, maxAddedContours), false);
    }
  }
  headView.setInt16(50, 1, false);
  hheaView.setUint16(34, newNumGlyphs, false);
  maxpView.setUint16(4, newNumGlyphs, false);

  const outTables = new Map(tables);
  outTables.set('head', headBytes);
  outTables.set('hhea', hheaBytes);
  outTables.set('maxp', maxpBytes);
  outTables.set('hmtx', hmtxOut.toUint8Array());
  outTables.set('loca', finalLoca.toUint8Array());
  outTables.set('glyf', finalGlyf);
  outTables.set('name', buildNameTable(familyName));
  outTables.set('post', buildPostV3(tables.get('post')));
  outTables.set('GDEF', buildGdef(newNumGlyphs));
  outTables.set('CPAL', buildCpal(palette));
  outTables.set('COLR', buildColr(colrEntries));
  outTables.set(
    'GSUB',
    buildGsub(lookups, [
      ...(defaultCalt ? [{ lookupIndices: caltLookups, tag: 'calt' }] : []),
      { lookupIndices: markdownLookups, tag: 'ss01' },
      { lookupIndices: streamerLookups, tag: 'ss02' },
      { lookupIndices: guardrailLookups, tag: 'ss03' },
      { lookupIndices: xrayLookups, tag: 'ss04' },
      { lookupIndices: rewriteLookups, tag: 'ss05' },
    ])
  );
  // Drop AAT morx/mort if present so Apple CoreText shapes via GSUB calt.
  outTables.delete('morx');
  outTables.delete('mort');

  const compiled = buildSfnt(sfntVersion, outTables);

  return {
    bytes: compiled,
    stats: {
      addedGlyphs: newNumGlyphs - origNumGlyphs,
      baseBytes: baseTtfBytes.length,
      colrGlyphs: colrEntries.length,
      compiledBytes: compiled.length,
      lookups: lookups.length,
      truncatedRules,
    },
  };
}
