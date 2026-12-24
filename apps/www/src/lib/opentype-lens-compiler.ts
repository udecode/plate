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
const FG_PALETTE = 0xff_ff;
const MAX_U16 = 0xff_ff;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

// Aligned with `packages/platejs/src/guardrails/guardrails-02.ts` `api-token`
// plus AWS `AKIA` and JWT `eyJ`; excludes public Stripe `pk_*` and bare `sk-`.
const SECRET_PREFIXES = [
  'sk_live_',
  'sk_test_',
  'sk-proj-',
  'sk-ant-',
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'github_pat_',
  'xoxb-',
  'xoxp-',
  'AKIA',
  'AIza',
  'eyJ',
] as const;

export type OpenTypeLensPhraseRule = Readonly<{
  caseSensitive?: boolean;
  exceptions?: readonly string[];
  severity?: 'error' | 'warning';
  terms: readonly string[];
  wholeWord?: boolean;
}>;

export type OpenTypeLensRewriteRule = Readonly<{ from: string; to: string }>;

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
  bytes: Uint8Array<ArrayBuffer>;
  stats: OpenTypeLensStats;
}>;

type RgbaColor = readonly [number, number, number, number];
type ColrLayer = { gid: number; paletteIndex: number };
type ColrEntry = { gid: number; layers: ColrLayer[] };
type GsubLookup = { subtables: Uint8Array[]; type: number };
type GlyphBank = Map<number, number>;
type StyledFamily = { err: GlyphBank; plain: GlyphBank; warn: GlyphBank };
type GlyphVariant = { adv: number; gid: number; lsb: number };
type ParsedSimpleGlyph = Readonly<{
  endPts: number[];
  flags: number[];
  xs: number[];
  ys: number[];
}>;
type ParsedTrueTypeFont = Readonly<{
  adv: number[];
  cmap: Map<number, number>;
  glyf: Uint8Array;
  headBytes: Uint8Array;
  hheaBytes: Uint8Array;
  loca: number[];
  lsb: number[];
  maxpBytes: Uint8Array;
  numGlyphs: number;
  sfntVersion: number;
  tables: Map<string, Uint8Array>;
  upm: number;
}>;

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

class BinaryWriter {
  private buf: Uint8Array<ArrayBuffer>;
  private view: DataView;
  len = 0;

  constructor(initial = 4096) {
    this.buf = new Uint8Array(new ArrayBuffer(initial));
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(new ArrayBuffer(next));
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number) {
    this.ensure(1);
    this.view.setUint8(this.len, v & 0xff);
    this.len += 1;
  }

  u16(...vals: number[]) {
    this.ensure(vals.length * 2);
    for (const v of vals) {
      this.view.setUint16(this.len, v & MAX_U16, false);
      this.len += 2;
    }
  }

  i16(...vals: number[]) {
    this.ensure(vals.length * 2);
    for (const v of vals) {
      this.view.setInt16(this.len, v, false);
      this.len += 2;
    }
  }

  u32(...vals: number[]) {
    this.ensure(vals.length * 4);
    for (const v of vals) {
      this.view.setUint32(this.len, v >>> 0, false);
      this.len += 4;
    }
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

  toUint8Array(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.len);
  }
}

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function calcTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const view = viewOf(bytes);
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
  // Pure Uint8Array view keeps Node Buffers with non-zero byteOffset aligned.
  const MAX_FONT_BYTES = 16 * 1024 * 1024;
  const MAX_SFNT_TABLES = 64;
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_FONT_BYTES) {
    throw new Error('Font file exceeds supported size bounds.');
  }
  const raw = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const view = viewOf(raw);
  const sfntVersion = view.getUint32(0, false);
  const numTables = view.getUint16(4, false);
  if (numTables === 0 || numTables > MAX_SFNT_TABLES) {
    throw new Error(`Unsupported SFNT table count (${numTables}).`);
  }
  if (12 + numTables * 16 > raw.length) {
    throw new Error('Truncated SFNT table directory.');
  }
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
    if (offset > raw.length || length > raw.length - offset) {
      throw new Error(`SFNT table "${tag}" points outside font bounds.`);
    }
    tables.set(tag, raw.subarray(offset, offset + length));
  }
  return { sfntVersion, tables };
}

function parseCmap(cmapBytes: Uint8Array): Map<number, number> {
  if (cmapBytes.length < 4) return new Map<number, number>();
  const view = viewOf(cmapBytes);
  const numTables = Math.min(view.getUint16(2, false), 64);
  let fmt12Off = -1;
  let fmt4Off = -1;
  for (let i = 0; i < numTables; i++) {
    const off = 4 + i * 8;
    if (off + 8 > cmapBytes.length) break;
    const pid = view.getUint16(off, false);
    const eid = view.getUint16(off + 2, false);
    const subOff = view.getUint32(off + 4, false);
    if (subOff + 2 > cmapBytes.length) continue;
    const fmt = view.getUint16(subOff, false);
    if ((pid === 3 && eid === 10) || (pid === 0 && fmt === 12)) {
      fmt12Off = subOff;
    }
    if (((pid === 3 && eid === 1) || (pid === 0 && fmt === 4)) && fmt4Off < 0) {
      fmt4Off = subOff;
    }
  }

  const map = new Map<number, number>();
  if (fmt12Off >= 0 && fmt12Off + 16 <= cmapBytes.length) {
    const rawGroups = view.getUint32(fmt12Off + 12, false);
    const maxGroups = Math.min(
      65_536,
      Math.floor((cmapBytes.length - (fmt12Off + 16)) / 12)
    );
    const nGroups = Math.min(rawGroups, maxGroups);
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
      if (start === MAX_U16) break;
      const pushCp = (cp: number) => {
        const val =
          ro === 0
            ? 0
            : view.getUint16(rangeOff + i * 2 + ro + (cp - start) * 2, false);
        const gid =
          ro === 0
            ? (cp + delta) & MAX_U16
            : val === 0
              ? 0
              : (val + delta) & MAX_U16;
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

function parseTrueTypeFont(bytes: Uint8Array): ParsedTrueTypeFont | null {
  const { sfntVersion, tables } = parseSfnt(bytes);
  const headOrig = tables.get('head');
  const hheaOrig = tables.get('hhea');
  const maxpOrig = tables.get('maxp');
  const cmapOrig = tables.get('cmap');
  const hmtxOrig = tables.get('hmtx');
  const locaOrig = tables.get('loca');
  const glyf = tables.get('glyf');
  if (
    !headOrig ||
    !hheaOrig ||
    !maxpOrig ||
    !cmapOrig ||
    !hmtxOrig ||
    !locaOrig ||
    !glyf
  ) {
    return null;
  }

  const headBytes = new Uint8Array(headOrig);
  const hheaBytes = new Uint8Array(hheaOrig);
  const maxpBytes = new Uint8Array(maxpOrig);
  if (headBytes.length < 54 || hheaBytes.length < 36 || maxpBytes.length < 6) {
    return null;
  }
  const headView = viewOf(headBytes);
  const upm = headView.getUint16(18, false);
  if (upm < 16 || upm > 16_384) {
    throw new Error(`Invalid unitsPerEm (${upm}); expected 16..16384.`);
  }
  const numGlyphs = viewOf(maxpBytes).getUint16(4, false);
  const numHMetrics = viewOf(hheaBytes).getUint16(34, false);
  const indexToLocFormat = headView.getInt16(50, false);
  if (
    numGlyphs === 0 ||
    numHMetrics === 0 ||
    numHMetrics > numGlyphs ||
    hmtxOrig.length < numHMetrics * 4 + (numGlyphs - numHMetrics) * 2 ||
    locaOrig.length < (numGlyphs + 1) * (indexToLocFormat === 0 ? 2 : 4)
  ) {
    return null;
  }

  const hmtxView = viewOf(hmtxOrig);
  const adv = new Array<number>(numGlyphs);
  const lsb = new Array<number>(numGlyphs);
  let lastAdv = 0;
  for (let i = 0; i < numGlyphs; i++) {
    if (i < numHMetrics) {
      lastAdv = hmtxView.getUint16(i * 4, false);
      adv[i] = lastAdv;
      lsb[i] = hmtxView.getInt16(i * 4 + 2, false);
    } else {
      adv[i] = lastAdv;
      lsb[i] = hmtxView.getInt16(
        numHMetrics * 4 + (i - numHMetrics) * 2,
        false
      );
    }
  }

  const locaView = viewOf(locaOrig);
  const loca = new Array<number>(numGlyphs + 1);
  let prevLoca = 0;
  for (let i = 0; i <= numGlyphs; i++) {
    const offset =
      indexToLocFormat === 0
        ? locaView.getUint16(i * 2, false) * 2
        : locaView.getUint32(i * 4, false);
    if (offset < prevLoca || offset > glyf.length) {
      throw new Error('Invalid loca table offsets.');
    }
    loca[i] = offset;
    prevLoca = offset;
  }

  return {
    adv,
    cmap: parseCmap(cmapOrig),
    glyf,
    headBytes,
    hheaBytes,
    loca,
    lsb,
    maxpBytes,
    numGlyphs,
    sfntVersion,
    tables,
    upm,
  };
}

function buildSfnt(
  sfntVersion: number,
  tablesMap: Map<string, Uint8Array>
): Uint8Array<ArrayBuffer> {
  const tags = [...tablesMap.keys()].sort();
  const numTables = tags.length;
  let entrySelector = 0;
  let searchRange = 16;
  while (searchRange * 2 <= numTables * 16) {
    searchRange *= 2;
    entrySelector += 1;
  }

  const headOrig = tablesMap.get('head');
  if (!headOrig) throw new Error('Base font is missing head table');
  const head = new Uint8Array(headOrig);
  viewOf(head).setUint32(8, 0, false);

  const finalTables = new Map(tablesMap);
  finalTables.set('head', head);

  let offset = 12 + numTables * 16;
  const records: Array<{
    checksum: number;
    data: Uint8Array;
    offset: number;
    tag: string;
  }> = [];
  for (const tag of tags) {
    const data = finalTables.get(tag);
    if (!data) continue;
    records.push({ checksum: calcTableChecksum(data), data, offset, tag });
    offset += Math.ceil(data.byteLength / 4) * 4;
  }

  const out = new BinaryWriter(offset);
  out.u32(sfntVersion);
  out.u16(numTables, searchRange, entrySelector, numTables * 16 - searchRange);
  for (const rec of records) {
    out.tag(rec.tag);
    out.u32(rec.checksum, rec.offset, rec.data.byteLength);
  }

  let headFileOffset = 0;
  for (const rec of records) {
    if (rec.tag === 'head') headFileOffset = out.len;
    out.bytes(rec.data);
    out.pad4();
  }

  const result = out.toUint8Array();
  viewOf(result).setUint32(
    headFileOffset + 8,
    (0xb1_b0_af_ba - calcTableChecksum(result)) >>> 0,
    false
  );
  return result;
}

function encodeSimpleGlyph(points: ReadonlyArray<readonly [number, number]>) {
  if (points.length === 0) return new Uint8Array(0);
  return encodeParsedSimpleGlyph({
    endPts: [points.length - 1],
    flags: points.map(() => 0x01),
    xs: points.map(([x]) => Math.round(x)),
    ys: points.map(([, y]) => Math.round(y)),
  }).bytes;
}

const makeRectGlyph = (x0: number, y0: number, x1: number, y1: number) =>
  encodeSimpleGlyph([
    [x0, y0],
    [x0, y1],
    [x1, y1],
    [x1, y0],
  ]);

function makeWaveGlyph(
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

  const records: Array<[number, number, number, number, number, number]> = [];
  const stringBytes: Uint8Array[] = [];
  let strOff = 0;
  for (const [nameID, text] of entries) {
    const mac = Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0x7f);
    records.push([1, 0, 0, nameID, mac.length, strOff]);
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
    records.push([3, 1, 0x04_09, nameID, utf16.length, strOff]);
    stringBytes.push(utf16);
    strOff += utf16.length;
  }
  records.sort(
    (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]
  );

  const w = new BinaryWriter(512);
  w.u16(0, records.length, 6 + records.length * 12);
  for (const r of records) w.u16(...r);
  for (const b of stringBytes) w.bytes(b);
  return w.toUint8Array();
}

function buildPostV3(postOrig: Uint8Array | undefined): Uint8Array {
  // Post v3.0 omits per-glyph names so OTS accepts appended glyph IDs.
  const out = new Uint8Array(32);
  if (postOrig && postOrig.length >= 32) out.set(postOrig.subarray(0, 32));
  viewOf(out).setUint32(0, 0x00_03_00_00, false);
  return out;
}

function buildGdef(numGlyphs: number): Uint8Array {
  const w = new BinaryWriter(32);
  w.u32(0x00_01_00_00);
  w.u16(12, 0, 0, 0, 2, 1, 0, numGlyphs - 1, 1);
  return w.toUint8Array();
}

function buildCpal(colors: readonly RgbaColor[]): Uint8Array {
  const w = new BinaryWriter(64);
  w.u16(0, colors.length, 1, colors.length);
  w.u32(14);
  w.u16(0);
  for (const [r, g, b, a] of colors) {
    // OpenType CPAL ColorRecord uses BGRA order.
    w.u8(b);
    w.u8(g);
    w.u8(r);
    w.u8(a);
  }
  return w.toUint8Array();
}

function buildColr(colrEntries: readonly ColrEntry[]): Uint8Array {
  const sorted = [...colrEntries].sort((a, b) => a.gid - b.gid);
  const layers: ColrLayer[] = [];
  const bases: Array<[number, number, number]> = [];
  for (const entry of sorted) {
    bases.push([entry.gid, layers.length, entry.layers.length]);
    layers.push(...entry.layers);
  }
  const layerOffset = 14 + bases.length * 6;
  const w = new BinaryWriter(layerOffset + layers.length * 4);
  w.u16(0, bases.length);
  w.u32(14, layerOffset);
  w.u16(layers.length);
  for (const b of bases) w.u16(...b);
  for (const l of layers) w.u16(l.gid, l.paletteIndex);
  return w.toUint8Array();
}

function encodeCoverage(gids: readonly number[]): Uint8Array {
  const unique = [...new Set(gids)].sort((a, b) => a - b);
  const ranges: Array<{ end: number; start: number; startIndex: number }> = [];
  for (let i = 0; i < unique.length; i++) {
    const g = unique[i];
    const last = ranges.at(-1);
    if (last && g === last.end + 1) last.end = g;
    else ranges.push({ end: g, start: g, startIndex: i });
  }
  const fmt1Len = 4 + unique.length * 2;
  const fmt2Len = 4 + ranges.length * 6;
  if (fmt2Len < fmt1Len) {
    const w = new BinaryWriter(fmt2Len);
    w.u16(2, ranges.length);
    for (const r of ranges) w.u16(r.start, r.end, r.startIndex);
    return w.toUint8Array();
  }
  const w = new BinaryWriter(fmt1Len);
  w.u16(1, unique.length, ...unique);
  return w.toUint8Array();
}

function encodeSingleSubstSubtable(
  pairs: ReadonlyArray<readonly [number, number]>
): Uint8Array {
  const sorted = [...new Map(pairs).entries()].sort((a, b) => a[0] - b[0]);
  const cov = encodeCoverage(sorted.map(([from]) => from));
  const headerLen = 6 + sorted.length * 2;
  const w = new BinaryWriter(headerLen + cov.length);
  w.u16(2, headerLen, sorted.length);
  for (const [, toGid] of sorted) w.u16(toGid);
  w.bytes(cov);
  return w.toUint8Array();
}

function encodeLigatureSubstSubtable(
  ligatures: ReadonlyArray<{
    components: readonly number[];
    ligatureGlyph: number;
  }>
): Uint8Array | null {
  const byFirst = new Map<
    number,
    Array<{ components: readonly number[]; ligatureGlyph: number }>
  >();
  for (const lig of ligatures) {
    if (lig.components.length < 2) continue;
    const bucket = byFirst.get(lig.components[0]) ?? [];
    bucket.push(lig);
    byFirst.set(lig.components[0], bucket);
  }
  const firstGlyphs = [...byFirst.keys()].sort((a, b) => a - b);
  const cov = encodeCoverage(firstGlyphs);
  const ligSets: Uint8Array[] = [];

  for (const first of firstGlyphs) {
    const items = (byFirst.get(first) ?? []).sort(
      (a, b) => b.components.length - a.components.length
    );
    let cursor = 2 + items.length * 2;
    const ligOffs: number[] = [];
    for (const item of items) {
      if (cursor > MAX_U16) return null;
      ligOffs.push(cursor);
      cursor += 4 + (item.components.length - 1) * 2;
    }
    const sw = new BinaryWriter(cursor);
    sw.u16(items.length, ...ligOffs);
    for (const item of items) {
      sw.u16(item.ligatureGlyph, item.components.length);
      for (let i = 1; i < item.components.length; i++) {
        sw.u16(item.components[i]);
      }
    }
    ligSets.push(sw.toUint8Array());
  }

  const covOff = 6 + ligSets.length * 2;
  if (covOff > MAX_U16) return null;
  let setCursor = covOff + cov.length;
  const setOffs: number[] = [];
  for (const bytes of ligSets) {
    if (setCursor > MAX_U16) return null;
    setOffs.push(setCursor);
    setCursor += bytes.length;
  }
  const w = new BinaryWriter(setCursor);
  w.u16(1, covOff, ligSets.length, ...setOffs);
  w.bytes(cov);
  for (const bytes of ligSets) w.bytes(bytes);
  return w.toUint8Array();
}

function encodeChainContext3Subtable(
  input: ReadonlyArray<readonly number[]>,
  substs: ReadonlyArray<{ lookupIndex: number; seqIndex: number }> = [],
  backtrack: ReadonlyArray<readonly number[]> = [],
  lookahead: ReadonlyArray<readonly number[]> = []
): Uint8Array | null {
  // OpenType ChainingContext Format 3 orders backtrack coverages right-to-left.
  const btCovs = [...backtrack].reverse().map(encodeCoverage);
  const inCovs = input.map(encodeCoverage);
  const laCovs = lookahead.map(encodeCoverage);
  if (
    btCovs.length > MAX_U16 ||
    inCovs.length > MAX_U16 ||
    laCovs.length > MAX_U16 ||
    substs.length > MAX_U16
  ) {
    return null;
  }

  let covCursor =
    10 +
    (btCovs.length + inCovs.length + laCovs.length) * 2 +
    substs.length * 4;
  const uniqueCovs: Uint8Array[] = [];
  const seenCovs = new Map<string, number>();
  const allocOffsets = (covs: readonly Uint8Array[]): number[] | null => {
    const offs: number[] = [];
    for (const c of covs) {
      const key = String.fromCharCode(...c);
      const existing = seenCovs.get(key);
      if (existing !== undefined) {
        offs.push(existing);
        continue;
      }
      if (covCursor > MAX_U16) return null;
      seenCovs.set(key, covCursor);
      uniqueCovs.push(c);
      offs.push(covCursor);
      covCursor += c.length;
    }
    return offs;
  };
  const btOffs = allocOffsets(btCovs);
  const inOffs = btOffs ? allocOffsets(inCovs) : null;
  const laOffs = inOffs ? allocOffsets(laCovs) : null;
  if (!btOffs || !inOffs || !laOffs) return null;

  const w = new BinaryWriter(covCursor);
  w.u16(
    3,
    btCovs.length,
    ...btOffs,
    inCovs.length,
    ...inOffs,
    laCovs.length,
    ...laOffs,
    substs.length
  );
  for (const s of substs) w.u16(s.seqIndex, s.lookupIndex);
  for (const c of uniqueCovs) w.bytes(c);
  return w.toUint8Array();
}

function buildLookupList(lookups: readonly GsubLookup[]): Uint8Array {
  const lookupSize = (lk: GsubLookup) =>
    6 +
    lk.subtables.length * 2 +
    lk.subtables.reduce((s, st) => s + st.length, 0);
  const directTotal =
    2 +
    lookups.length * 2 +
    lookups.reduce((sum, lk) => sum + lookupSize(lk), 0);

  if (
    directTotal <= 65_000 &&
    lookups.every((lk) => lookupSize(lk) <= 65_000)
  ) {
    const encoded = lookups.map((lk) => {
      let cur = 6 + lk.subtables.length * 2;
      const offs = lk.subtables.map((st) => {
        const o = cur;
        cur += st.length;
        return o;
      });
      const w = new BinaryWriter(cur);
      w.u16(lk.type, 0, lk.subtables.length, ...offs);
      for (const st of lk.subtables) w.bytes(st);
      return w.toUint8Array();
    });
    let cursor = 2 + encoded.length * 2;
    const offs = encoded.map((b) => {
      const o = cursor;
      cursor += b.length;
      return o;
    });
    const w = new BinaryWriter(cursor);
    w.u16(encoded.length, ...offs);
    for (const b of encoded) w.bytes(b);
    return w.toUint8Array();
  }

  // Pack compact ExtensionSubst (LookupType 7) headers first so 16-bit LookupList
  // offsets stay small while 32-bit extensionOffset jumps to subtable payloads.
  let headerCursor = 2 + lookups.length * 2;
  const lookupOffsets: number[] = [];
  const extTableOffsets: number[][] = [];
  for (const lk of lookups) {
    lookupOffsets.push(headerCursor);
    const lkHeaderLen = 6 + lk.subtables.length * 2;
    extTableOffsets.push(
      lk.subtables.map((_, i) => headerCursor + lkHeaderLen + i * 8)
    );
    headerCursor += lkHeaderLen + lk.subtables.length * 8;
  }
  if (headerCursor > 65_530) {
    throw new Error(
      `GSUB extension header block exceeded 64KB (${headerCursor})`
    );
  }

  let payloadCursor = headerCursor;
  const payloadOffsets = lookups.map((lk) =>
    lk.subtables.map((st) => {
      const o = payloadCursor;
      payloadCursor += st.length;
      return o;
    })
  );

  const w = new BinaryWriter(payloadCursor);
  w.u16(lookups.length, ...lookupOffsets);
  for (let i = 0; i < lookups.length; i++) {
    const lk = lookups[i];
    const lkHeaderLen = 6 + lk.subtables.length * 2;
    w.u16(7, 0, lk.subtables.length);
    for (let j = 0; j < lk.subtables.length; j++) w.u16(lkHeaderLen + j * 8);
    for (let j = 0; j < lk.subtables.length; j++) {
      w.u16(1, lk.type);
      w.u32(payloadOffsets[i][j] - extTableOffsets[i][j]);
    }
  }
  for (const lk of lookups) {
    for (const st of lk.subtables) w.bytes(st);
  }
  return w.toUint8Array();
}

function buildGsub(
  lookups: readonly GsubLookup[],
  features: ReadonlyArray<{ lookupIndices: readonly number[]; tag: string }>
): Uint8Array {
  const active = features
    .filter((f) => f.lookupIndices.length > 0)
    .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const scriptList = new BinaryWriter(24 + active.length * 2);
  scriptList.u16(2);
  scriptList.tag('DFLT');
  scriptList.u16(14);
  scriptList.tag('latn');
  scriptList.u16(14, 4, 0, 0, MAX_U16, active.length);
  for (let i = 0; i < active.length; i++) scriptList.u16(i);
  const scriptListBytes = scriptList.toUint8Array();

  const featureTables = active.map((feat) => {
    const unique = [...new Set(feat.lookupIndices)].sort((a, b) => a - b);
    const ft = new BinaryWriter(4 + unique.length * 2);
    ft.u16(0, unique.length, ...unique);
    return { bytes: ft.toUint8Array(), tag: feat.tag };
  });

  let flCursor = 2 + featureTables.length * 6;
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
  gsub.u16(slOff, flOff, llOff);
  gsub.bytes(scriptListBytes);
  gsub.bytes(featureListBytes);
  gsub.bytes(lookupListBytes);
  return gsub.toUint8Array();
}

export function extractGuardrailLensPhrases(
  pack: GuardrailRulepack
): OpenTypeLensPhraseRule[] {
  const result: OpenTypeLensPhraseRule[] = [];
  for (const rule of pack.rules) {
    if (rule.kind === 'term' && rule.terms.length > 0) {
      result.push({
        ...(rule.caseSensitive !== undefined
          ? { caseSensitive: rule.caseSensitive }
          : {}),
        exceptions: rule.exceptions,
        severity: rule.severity === 'error' ? 'error' : 'warning',
        terms: rule.terms,
        ...(rule.wholeWord !== undefined ? { wholeWord: rule.wholeWord } : {}),
      });
    } else if (rule.kind === 'banned-claim' && rule.phrases.length > 0) {
      result.push({
        exceptions: rule.exceptions,
        severity: rule.severity === 'error' ? 'error' : 'warning',
        terms: rule.phrases,
      });
    }
  }
  return result;
}

const charsOf = (str: string): string[] => Array.from(str);
const subst0 = (lookupIndex: number) => [{ lookupIndex, seqIndex: 0 }];
const substAll = (lookupIndex: number, count: number) =>
  Array.from({ length: count }, (_, seqIndex) => ({ lookupIndex, seqIndex }));
const chain = encodeChainContext3Subtable;

function createGlyphRegistry(
  base: ParsedTrueTypeFont,
  bold: ParsedTrueTypeFont | null,
  options: { hasRedaction: boolean; markdown: boolean }
) {
  const { cmap, adv, lsb, glyf, loca } = base;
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
  const colrEntries: ColrEntry[] = [];
  let nextGid = base.numGlyphs;
  const bounds = { adv: 0, contours: 0, points: 0, xMax: 0 };

  const addGlyph = (
    glyfBytes: Uint8Array,
    advanceWidth: number,
    leftSideBearing = 0
  ) => {
    const gid = nextGid;
    nextGid += 1;
    const chunk = new Uint8Array(Math.ceil(glyfBytes.length / 4) * 4);
    chunk.set(glyfBytes);
    newGlyfChunks.push(chunk);
    newAdv.push(advanceWidth);
    newLsb.push(leftSideBearing);
    return gid;
  };

  const scale = base.upm / 2048;
  const overlayCache = (factory: (bw: number) => Uint8Array) => {
    const cache = new Map<number, number>();
    return (rawW: number) => {
      const bw = Math.max(80, Math.ceil(rawW / 80) * 80);
      const cached = cache.get(bw);
      if (cached !== undefined) return cached;
      const gid = addGlyph(factory(bw), bw, 0);
      cache.set(bw, gid);
      return gid;
    };
  };

  const getWave = overlayCache((bw) =>
    makeWaveGlyph(
      bw,
      -220 * scale,
      55 * scale,
      85 * scale,
      Math.max(1, Math.round(bw / (780 * scale)))
    )
  );
  const getStrike = overlayCache((bw) =>
    makeRectGlyph(-20 * scale, 560 * scale, bw + 20 * scale, 670 * scale)
  );
  const getCodeBg = overlayCache((bw) =>
    makeRectGlyph(-30 * scale, -320 * scale, bw + 30 * scale, 1680 * scale)
  );
  const getRedact = overlayCache((bw) =>
    makeRectGlyph(-40 * scale, -240 * scale, bw + 50 * scale, 1620 * scale)
  );
  const getRedactTall = overlayCache((bw) =>
    makeRectGlyph(-40 * scale, -240 * scale, bw + 50 * scale, 2080 * scale)
  );

  const mustCmap = (cp: number) => {
    const g = cmap.get(cp);
    if (g === undefined) {
      throw new Error(`Missing cmap glyph for U+${cp.toString(16)}`);
    }
    return g;
  };

  const baseVariants = new Map<number, GlyphVariant>();
  const boldVariants = new Map<number, GlyphVariant>();
  const headingVariants: [
    Map<number, GlyphVariant>,
    Map<number, GlyphVariant>,
    Map<number, GlyphVariant>,
  ] = [new Map(), new Map(), new Map()];

  for (const cp of trackedCps) {
    const g = mustCmap(cp);
    baseVariants.set(cp, { adv: adv[g], gid: g, lsb: lsb[g] });
  }

  if (options.markdown) {
    const factors = [1.3, 1.15, 1.06] as const;
    for (const cp of trackedCps) {
      const baseGid = mustCmap(cp);
      let boldInfo: { adv: number; lsb: number; raw: Uint8Array } | null = null;
      if (bold) {
        const bgid = bold.cmap.get(cp);
        if (bgid !== undefined) {
          const raw = bold.glyf.slice(bold.loca[bgid], bold.loca[bgid + 1]);
          // Skip composite glyphs because their component GIDs belong to the bold font.
          if (raw.length < 2 || viewOf(raw).getInt16(0, false) >= 0) {
            boldInfo = { adv: bold.adv[bgid], lsb: bold.lsb[bgid], raw };
          }
        }
      }
      const bw = boldInfo ? boldInfo.adv : adv[baseGid];
      const bl = boldInfo ? boldInfo.lsb : lsb[baseGid];
      const boldRaw = boldInfo && boldInfo.raw.length > 0 ? boldInfo.raw : null;
      const sourceRaw = boldRaw ?? glyf.slice(loca[baseGid], loca[baseGid + 1]);
      const boldGid = boldRaw ? addGlyph(boldRaw, bw, bl) : baseGid;
      boldVariants.set(cp, { adv: bw, gid: boldGid, lsb: bl });

      factors.forEach((factor, idx) => {
        const scaled = scaleSimpleGlyph(sourceRaw, factor);
        const sw = Math.round(bw * factor);
        if (scaled && scaled.length > 0) {
          const sl = Math.round(bl * factor);
          headingVariants[idx].set(cp, {
            adv: sw,
            gid: addGlyph(scaled, sw, sl),
            lsb: sl,
          });
        } else {
          headingVariants[idx].set(cp, {
            adv: cp === 0x20 ? sw : bw,
            gid: boldGid,
            lsb: bl,
          });
        }
      });
    }
  }

  // Allocate each variant bank contiguously so Coverage Format 2 compresses it to 1 range.
  const allocBank = (
    build: (
      cp: number,
      baseGid: number,
      w: number,
      l: number
    ) => {
      adv?: number;
      layers: ColrLayer[];
      lsb?: number;
    }
  ): GlyphBank => {
    const bank: GlyphBank = new Map();
    for (const cp of trackedCps) {
      const baseGid = mustCmap(cp);
      const w = adv[baseGid];
      const l = lsb[baseGid];
      const spec = build(cp, baseGid, w, l);
      const gid = addGlyph(new Uint8Array(0), spec.adv ?? w, spec.lsb ?? l);
      bank.set(cp, gid);
      colrEntries.push({ gid, layers: spec.layers });
    }
    return bank;
  };

  const emptyBank = (): GlyphBank => new Map();
  const emptyFamily = (): StyledFamily => ({
    err: emptyBank(),
    plain: emptyBank(),
    warn: emptyBank(),
  });

  const mustVariant = (source: Map<number, GlyphVariant>, cp: number) => {
    const v = source.get(cp);
    if (!v) throw new Error(`Missing glyph variant for U+${cp.toString(16)}`);
    return v;
  };

  const allocFamily = (
    source: Map<number, GlyphVariant>,
    textPalette: number
  ): StyledFamily => {
    const build = (wavePalette?: number) =>
      allocBank((cp) => {
        const v = mustVariant(source, cp);
        const layers: ColrLayer[] = [{ gid: v.gid, paletteIndex: textPalette }];
        if (wavePalette !== undefined) {
          layers.push({ gid: getWave(v.adv), paletteIndex: wavePalette });
        }
        return { adv: v.adv, layers, lsb: v.lsb };
      });
    return { err: build(0), plain: build(), warn: build(1) };
  };

  const err = allocBank((_cp, g, w) => ({
    layers: [
      { gid: g, paletteIndex: FG_PALETTE },
      { gid: getWave(w), paletteIndex: 0 },
    ],
  }));
  const warn = allocBank((_cp, g, w) => ({
    layers: [
      { gid: g, paletteIndex: FG_PALETTE },
      { gid: getWave(w), paletteIndex: 1 },
    ],
  }));

  // Foreground color index adapts one .ttf automatically to both light and dark apps.
  const redact = options.hasRedaction
    ? allocBank((_cp, _g, w) => ({
        layers: [{ gid: getRedact(w), paletteIndex: FG_PALETTE }],
        lsb: 0,
      }))
    : emptyBank();
  const redactH1 =
    options.hasRedaction && options.markdown
      ? allocBank((cp) => {
          const h1 = mustVariant(headingVariants[0], cp);
          return {
            adv: h1.adv,
            layers: [{ gid: getRedactTall(h1.adv), paletteIndex: FG_PALETTE }],
            lsb: 0,
          };
        })
      : emptyBank();

  const dim = options.markdown
    ? allocBank((_cp, g) => ({ layers: [{ gid: g, paletteIndex: 3 }] }))
    : emptyBank();
  const code = options.markdown
    ? allocBank((_cp, g, w) => ({
        layers: [
          { gid: getCodeBg(w), paletteIndex: 5 },
          { gid: g, paletteIndex: 4 },
        ],
      }))
    : emptyBank();
  const strike = options.markdown
    ? allocBank((_cp, g, w) => ({
        layers: [
          { gid: g, paletteIndex: 7 },
          { gid: getStrike(w), paletteIndex: 7 },
        ],
      }))
    : emptyBank();

  const boldFamily = options.markdown
    ? allocFamily(boldVariants, FG_PALETTE)
    : emptyFamily();
  const quoteFamily = options.markdown
    ? allocFamily(baseVariants, 6)
    : emptyFamily();
  const headingFamilies: [StyledFamily, StyledFamily, StyledFamily] =
    options.markdown
      ? [
          allocFamily(headingVariants[0], 2),
          allocFamily(headingVariants[1], 2),
          allocFamily(headingVariants[2], 2),
        ]
      : [emptyFamily(), emptyFamily(), emptyFamily()];

  const mkDelim = (cp: number) => {
    if (!options.markdown) return 0;
    const g = cmap.get(cp);
    if (g === undefined) return 0;
    const gid = addGlyph(new Uint8Array(0), adv[g], lsb[g]);
    colrEntries.push({ gid, layers: [{ gid: g, paletteIndex: 3 }] });
    return gid;
  };

  return {
    addGlyph,
    allBaseGids: trackedCps.map(mustCmap),
    bankPairs: (bank: GlyphBank): Array<readonly [number, number]> =>
      [...bank.entries()].map(([cp, toGid]) => [mustCmap(cp), toGid] as const),
    banks: {
      bold: boldFamily,
      code,
      dim,
      err,
      headings: headingFamilies,
      quote: quoteFamily,
      redact,
      redactH1,
      strike,
      warn,
    },
    bounds,
    colrEntries,
    delims: {
      btClose: mkDelim(0x60),
      btOpen: mkDelim(0x60),
      starClose: mkDelim(0x2a),
      starOpen: mkDelim(0x2a),
      tildeClose: mkDelim(0x7e),
      tildeOpen: mkDelim(0x7e),
    },
    getCodeBg,
    getWave,
    gidOf: (ch: string) => cmap.get(ch.charCodeAt(0)),
    guardrailFamilies: options.markdown
      ? [boldFamily, ...headingFamilies, quoteFamily]
      : ([] as StyledFamily[]),
    newAdv,
    newGlyfChunks,
    newLsb,
    nextGid: () => nextGid,
    scale,
    trackedCps,
  };
}

type GlyphRegistry = ReturnType<typeof createGlyphRegistry>;

function createGsubEmitter() {
  const lookups: GsubLookup[] = [];
  const buckets = {
    calt: [] as number[],
    guardrail: [] as number[],
    markdown: [] as number[],
    rewrite: [] as number[],
    streamer: [] as number[],
    xray: [] as number[],
  };
  let extHeaderBytes = 2;
  let truncatedRules = 0;

  const addRaw = (type: number, subtable: Uint8Array) => {
    const idx = lookups.length;
    lookups.push({ subtables: [subtable], type });
    extHeaderBytes += 18;
    return idx;
  };

  const addChain = (
    subtables: ReadonlyArray<Uint8Array | null>,
    bucket: number[]
  ): boolean => {
    if (subtables.length === 0) return true;
    const valid: Uint8Array[] = [];
    for (const st of subtables) {
      if (st === null) {
        truncatedRules += 1;
        return false;
      }
      valid.push(st);
    }
    const delta = 8 + valid.length * 10;
    if (extHeaderBytes + delta > 60_000) {
      truncatedRules += 1;
      return false;
    }
    const idx = lookups.length;
    lookups.push({ subtables: valid, type: 6 });
    buckets.calt.push(idx);
    bucket.push(idx);
    extHeaderBytes += delta;
    return true;
  };

  return {
    addChain,
    addLigature: (st: Uint8Array) => addRaw(4, st),
    addSingle: (pairs: ReadonlyArray<readonly [number, number]>) =>
      addRaw(1, encodeSingleSubstSubtable(pairs)),
    buckets,
    bumpTruncated: () => {
      truncatedRules += 1;
    },
    lookups,
    truncatedRules: () => truncatedRules,
  };
}

type GsubEmitter = ReturnType<typeof createGsubEmitter>;

function emitMarkdownLookups(reg: GlyphRegistry, gsub: GsubEmitter) {
  const { allBaseGids, bankPairs, banks, delims, gidOf } = reg;
  const md = gsub.buckets.markdown;
  const lkDim = gsub.addSingle(bankPairs(banks.dim));
  const lkHeadings = banks.headings.map((h) =>
    gsub.addSingle(bankPairs(h.plain))
  );
  const lkQuote = gsub.addSingle(bankPairs(banks.quote.plain));
  const lkCode = gsub.addSingle(bankPairs(banks.code));
  const lkBold = gsub.addSingle(bankPairs(banks.bold.plain));
  const lkStrike = gsub.addSingle(bankPairs(banks.strike));

  const hashG = gidOf('#');
  const spaceG = gidOf(' ');
  const gtG = gidOf('>');
  const btG = gidOf('`');

  if (hashG !== undefined && spaceG !== undefined) {
    gsub.addChain(
      [
        chain([[hashG]], [], [allBaseGids]),
        ...[2, 1, 0].map((idx) =>
          chain(
            [...Array.from({ length: idx + 1 }, () => [hashG]), [spaceG]],
            [
              ...substAll(lkDim, idx + 1),
              { lookupIndex: lkHeadings[idx], seqIndex: idx + 1 },
            ]
          )
        ),
      ],
      md
    );
    gsub.addChain(
      banks.headings.map((h, idx) =>
        chain([allBaseGids], subst0(lkHeadings[idx]), [[...h.plain.values()]])
      ),
      md
    );
  }

  if (gtG !== undefined && spaceG !== undefined) {
    gsub.addChain(
      [
        chain([[gtG]], [], [allBaseGids]),
        chain(
          [[gtG], [spaceG]],
          [
            { lookupIndex: lkDim, seqIndex: 0 },
            { lookupIndex: lkQuote, seqIndex: 1 },
          ]
        ),
      ],
      md
    );
    gsub.addChain(
      [
        chain([allBaseGids], subst0(lkQuote), [
          [...banks.quote.plain.values()],
        ]),
      ],
      md
    );
  }

  if (btG !== undefined && delims.btOpen > 0 && delims.btClose > 0) {
    const lkBtOpen = gsub.addSingle([[btG, delims.btOpen]]);
    const lkBtClose = gsub.addSingle([[btG, delims.btClose]]);
    const dimBtG = banks.dim.get(0x60);
    const codeAll = [...banks.code.values()];
    const nonBt = allBaseGids.filter((g) => g !== btG);
    gsub.addChain(
      [
        chain([[btG]], subst0(lkBtClose), [codeAll]),
        // Dim triple+ backtick fences so info strings like ```ts stay unstyled.
        chain([[btG], [btG], [btG]], substAll(lkDim, 3)),
        ...(dimBtG !== undefined
          ? [chain([[btG]], subst0(lkDim), [[dimBtG]])]
          : []),
        chain([nonBt], subst0(lkCode), [[delims.btOpen, ...codeAll]]),
        chain([[btG]], subst0(lkBtOpen), [], [nonBt]),
      ],
      md
    );
  }

  const emitPairedSpan = (
    delimG: number | undefined,
    openG: number,
    closeG: number,
    bodyAll: number[],
    lkBody: number,
    allowSingleInner: boolean
  ) => {
    if (delimG === undefined || openG <= 0 || closeG <= 0) return;
    const lkOpen = gsub.addSingle([[delimG, openG]]);
    const lkClose = gsub.addSingle([[delimG, closeG]]);
    const nonDelim = allBaseGids.filter((g) => g !== delimG);
    gsub.addChain(
      [
        chain([[delimG], [delimG]], substAll(lkClose, 2), [bodyAll]),
        chain([nonDelim], subst0(lkBody), [[openG, ...bodyAll]]),
        ...(allowSingleInner
          ? [chain([[delimG]], subst0(lkBody), [bodyAll], [nonDelim])]
          : []),
        chain([[delimG], [delimG]], substAll(lkOpen, 2), [], [nonDelim]),
      ],
      md
    );
  };

  emitPairedSpan(
    gidOf('*'),
    delims.starOpen,
    delims.starClose,
    [...banks.bold.plain.values()],
    lkBold,
    true
  );
  emitPairedSpan(
    gidOf('~'),
    delims.tildeOpen,
    delims.tildeClose,
    [...banks.strike.values()],
    lkStrike,
    false
  );
}

function emitRewriteLookups(
  base: ParsedTrueTypeFont,
  reg: GlyphRegistry,
  gsub: GsubEmitter,
  rewrites: readonly OpenTypeLensRewriteRule[],
  wordGids: readonly number[]
) {
  const ligatureEntries: Array<{
    components: readonly number[];
    ligatureGlyph: number;
  }> = [];
  const seenKeys = new Set<string>();
  const sorted = [...rewrites]
    .map((rule) => ({ from: rule.from.trim(), to: rule.to }))
    .filter((rule) => rule.from.length >= 2 && rule.to.length > 0)
    .sort((a, b) => b.from.length - a.from.length);

  for (const rule of sorted) {
    const toGids = charsOf(rule.to).map(reg.gidOf);
    if (toGids.some((g) => g === undefined)) continue;
    const composed = composeTextGlyph(
      (toGids as number[]).map((g) => ({
        adv: base.adv[g],
        raw: base.glyf.slice(base.loca[g], base.loca[g + 1]),
      }))
    );
    if (!composed) continue;

    const ligGid = reg.addGlyph(composed.bytes, composed.adv, composed.lsb);
    reg.bounds.points = Math.max(reg.bounds.points, composed.points);
    reg.bounds.contours = Math.max(reg.bounds.contours, composed.contours);
    reg.bounds.xMax = Math.max(reg.bounds.xMax, composed.xMax);
    reg.bounds.adv = Math.max(reg.bounds.adv, composed.adv);

    const lower = rule.from.toLowerCase();
    const titled = lower ? lower[0].toUpperCase() + lower.slice(1) : lower;
    for (const variant of new Set([rule.from, lower, titled])) {
      if (seenKeys.has(variant)) continue;
      const comps = charsOf(variant).map(reg.gidOf);
      if (comps.length < 2 || comps.some((g) => g === undefined)) continue;
      seenKeys.add(variant);
      ligatureEntries.push({
        components: comps as number[],
        ligatureGlyph: ligGid,
      });
    }
  }

  if (ligatureEntries.length === 0) return;
  const ligSubtable = encodeLigatureSubstSubtable(ligatureEntries);
  if (!ligSubtable) {
    gsub.bumpTruncated();
    return;
  }
  const lkLig = gsub.addLigature(ligSubtable);
  const wordSet = new Set(wordGids);
  const chainSubs: Uint8Array[] = [];

  for (const entry of ligatureEntries) {
    const input = entry.components.map((g) => [g]);
    const entrySubs: Array<Uint8Array | null> = [];
    if (wordSet.has(entry.components[0])) {
      entrySubs.push(chain(input, [], [wordGids]));
    }
    const lastComp = entry.components.at(-1);
    if (lastComp !== undefined && wordSet.has(lastComp)) {
      entrySubs.push(chain(input, [], [], [wordGids]));
    }
    entrySubs.push(chain(input, subst0(lkLig)));
    if (entrySubs.some((st) => st === null)) {
      gsub.bumpTruncated();
      continue;
    }
    chainSubs.push(...(entrySubs as Uint8Array[]));
  }
  if (chainSubs.length > 0) gsub.addChain(chainSubs, gsub.buckets.rewrite);
}

function emitRedactionLookups(
  base: ParsedTrueTypeFont,
  reg: GlyphRegistry,
  gsub: GsubEmitter,
  options: {
    markdown: boolean;
    redactPhrases: readonly string[];
    secrets: boolean;
  }
) {
  const { banks, colrEntries, gidOf, trackedCps } = reg;
  const st = gsub.buckets.streamer;
  const styledBanks: GlyphBank[] = options.markdown
    ? [
        banks.bold.plain,
        ...banks.headings.map((h) => h.plain),
        banks.quote.plain,
        banks.code,
        banks.strike,
      ]
    : [];

  const redactPairs = reg.bankPairs(banks.redact);
  if (options.markdown) {
    for (const cp of trackedCps) {
      const redactG = banks.redact.get(cp);
      if (redactG === undefined) continue;
      for (const bank of styledBanks) {
        const g = bank.get(cp);
        if (g !== undefined) {
          redactPairs.push([
            g,
            bank === banks.headings[0].plain
              ? (banks.redactH1.get(cp) ?? redactG)
              : redactG,
          ]);
        }
      }
    }
  }
  const lkRedact = gsub.addSingle(redactPairs);
  const redactAll = [...banks.redact.values(), ...banks.redactH1.values()];

  const variantsOfCp = (cp: number) => {
    const out: number[] = [];
    const baseG = base.cmap.get(cp);
    if (baseG !== undefined) out.push(baseG);
    for (const bank of styledBanks) {
      const g = bank.get(cp);
      if (g !== undefined) out.push(g);
    }
    return out;
  };
  const rangeVariants = (from: number, to: number) => {
    const out: number[] = [];
    for (let cp = from; cp <= to; cp++) out.push(...variantsOfCp(cp));
    return out;
  };

  const digitGids = rangeVariants(0x30, 0x39);
  const secretWordGids = [
    ...digitGids,
    ...rangeVariants(0x41, 0x5a),
    ...rangeVariants(0x61, 0x7a),
    ...variantsOfCp(0x5f),
  ];
  const dotVariants = variantsOfCp(0x2e);
  const atVariants = variantsOfCp(0x40);

  if (options.secrets) {
    // 1. Emails (user@domain.tld) run first so backward expansion sees only email redacts.
    const emailBody = [
      ...secretWordGids,
      ...variantsOfCp(0x2d),
      ...variantsOfCp(0x2b),
    ];
    if (atVariants.length > 0 && emailBody.length > 0) {
      gsub.addChain(
        [chain([atVariants], subst0(lkRedact), [emailBody], [emailBody])],
        st
      );
      gsub.addChain(
        [
          chain([emailBody], subst0(lkRedact), [redactAll]),
          ...(dotVariants.length > 0
            ? [chain([dotVariants], subst0(lkRedact), [redactAll], [emailBody])]
            : []),
        ],
        st
      );
      const emailLeft = [...emailBody, ...dotVariants];
      for (let pass = 0; pass < 18; pass++) {
        gsub.addChain(
          [chain([emailLeft], subst0(lkRedact), [], [redactAll])],
          st
        );
      }
    }

    // 2. IPv4 (a.b.c.d): require 3 numeric dots so semver (54.0.0) stays intact.
    const baseDot = gidOf('.');
    if (
      baseDot !== undefined &&
      dotVariants.length > 0 &&
      digitGids.length > 0
    ) {
      const mkDot = () => {
        const g = reg.addGlyph(
          new Uint8Array(0),
          base.adv[baseDot],
          base.lsb[baseDot]
        );
        colrEntries.push({
          gid: g,
          layers: [{ gid: baseDot, paletteIndex: FG_PALETTE }],
        });
        return g;
      };
      const [ipDot1, ipDot2, ipDot3] = [mkDot(), mkDot(), mkDot()];
      const lkIpDot1 = gsub.addSingle(
        dotVariants.map((g) => [g, ipDot1] as const)
      );
      const lkIpDot2 = gsub.addSingle([[ipDot1, ipDot2]]);
      const lkIpDot3 = gsub.addSingle([[ipDot2, ipDot3]]);
      const redactDot = banks.redact.get(0x2e);
      const lkIpDotRedact = gsub.addSingle([
        [ipDot1, redactDot ?? ipDot1],
        [ipDot2, redactDot ?? ipDot2],
        [ipDot3, redactDot ?? ipDot3],
      ]);

      gsub.addChain(
        [chain([dotVariants], subst0(lkIpDot1), [digitGids], [digitGids])],
        st
      );
      for (const [dot, lkNext] of [
        [ipDot1, lkIpDot2],
        [ipDot2, lkIpDot3],
      ] as const) {
        gsub.addChain(
          [1, 2, 3].map((n) =>
            chain(
              [[dot]],
              subst0(lkNext),
              [],
              [...Array.from({ length: n }, () => digitGids), [dot]]
            )
          ),
          st
        );
      }
      gsub.addChain(
        [3, 2, 1].map((n) =>
          chain(
            [...Array.from({ length: n }, () => digitGids), [ipDot3]],
            [
              ...substAll(lkRedact, n),
              { lookupIndex: lkIpDotRedact, seqIndex: n },
            ]
          )
        ),
        st
      );
      gsub.addChain(
        [
          chain([digitGids], subst0(lkRedact), [redactAll]),
          chain([[ipDot1, ipDot2, ipDot3]], subst0(lkIpDotRedact), [redactAll]),
        ],
        st
      );
      if (styledBanks.length > 0) {
        const restoreRules: Array<Uint8Array | null> = [];
        for (const bank of styledBanks) {
          const styledDot = bank.get(0x2e);
          if (styledDot === undefined) continue;
          const lkRestore = gsub.addSingle([
            [ipDot1, styledDot],
            [ipDot2, styledDot],
          ]);
          restoreRules.push(
            chain([[ipDot1, ipDot2]], subst0(lkRestore), [[...bank.values()]])
          );
        }
        gsub.addChain(restoreRules, st);
      }
    }

    const tokenChars = [
      ...secretWordGids,
      ...variantsOfCp(0x2d),
      ...variantsOfCp(0x3d),
    ];
    const secretSubs: Array<Uint8Array | null> = [
      chain([tokenChars], subst0(lkRedact), [redactAll]),
      ...(dotVariants.length > 0
        ? [chain([dotVariants], subst0(lkRedact), [redactAll], [tokenChars])]
        : []),
    ];
    for (const pfx of SECRET_PREFIXES) {
      const input = charsOf(pfx)
        .map((ch) => variantsOfCp(ch.charCodeAt(0)))
        .filter((a) => a.length > 0);
      if (input.length !== pfx.length) continue;
      secretSubs.push(
        chain(input, [], [secretWordGids]),
        chain(
          input,
          substAll(lkRedact, input.length),
          [],
          [tokenChars, tokenChars, tokenChars, tokenChars]
        )
      );
    }
    if (tokenChars.length > 0) gsub.addChain(secretSubs, st);
  }

  if (options.redactPhrases.length > 0) {
    const ciAllVariants = (ch: string) => {
      const lo = ch.toLowerCase().charCodeAt(0);
      const hi = ch.toUpperCase().charCodeAt(0);
      const cps = lo === hi ? [lo] : [lo, hi];
      if (ch === "'" && base.cmap.has(0x20_19)) cps.push(0x20_19);
      return cps.flatMap(variantsOfCp);
    };
    const customSubs: Uint8Array[] = [];
    for (const term of [...options.redactPhrases]
      .map((t) => t.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)) {
      const input = charsOf(term)
        .map(ciAllVariants)
        .filter((a) => a.length > 0);
      if (input.length !== term.length) continue;
      const sub = chain(input, substAll(lkRedact, input.length));
      if (!sub) {
        gsub.bumpTruncated();
        continue;
      }
      customSubs.push(sub);
    }
    if (customSubs.length > 0) gsub.addChain(customSubs, st);
  }
}

function emitXrayLookups(
  base: ParsedTrueTypeFont,
  reg: GlyphRegistry,
  gsub: GsubEmitter
) {
  const { cmap, adv, lsb } = base;
  const { colrEntries, getCodeBg, getWave, scale } = reg;
  const xrayPairs: Array<readonly [number, number]> = [];
  const pillW = Math.round(520 * scale);
  const zwDiamond = reg.addGlyph(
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
    const g = reg.addGlyph(new Uint8Array(0), pillW, 0);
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
    const g = reg.addGlyph(new Uint8Array(0), w, lsb[baseGid]);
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
    const lkXray = gsub.addSingle(xrayPairs);
    gsub.buckets.calt.push(lkXray);
    gsub.buckets.xray.push(lkXray);
  }
}

function emitGuardrailLookups(
  base: ParsedTrueTypeFont,
  reg: GlyphRegistry,
  gsub: GsubEmitter,
  phrases: readonly OpenTypeLensPhraseRule[],
  guardrailWordGids: readonly number[]
) {
  const { banks, guardrailFamilies, trackedCps } = reg;
  const errPairs = reg.bankPairs(banks.err);
  const warnPairs = reg.bankPairs(banks.warn);
  for (const cp of trackedCps) {
    for (const fam of guardrailFamilies) {
      const pG = fam.plain.get(cp);
      const eG = fam.err.get(cp);
      const wG = fam.warn.get(cp);
      if (pG !== undefined && eG !== undefined && wG !== undefined) {
        errPairs.push([pG, eG]);
        warnPairs.push([pG, wG]);
      }
    }
  }
  const lkErr = gsub.addSingle(errPairs);
  const lkWarn = gsub.addSingle(warnPairs);

  const plainBanks = guardrailFamilies.map((f) => f.plain);
  const glyphsForChar = (ch: string, caseSensitive: boolean) => {
    const cps: number[] = [];
    if (caseSensitive) {
      cps.push(ch.charCodeAt(0));
    } else {
      const lo = ch.toLowerCase().charCodeAt(0);
      const hi = ch.toUpperCase().charCodeAt(0);
      cps.push(lo);
      if (hi !== lo) cps.push(hi);
    }
    if (ch === "'" && base.cmap.has(0x20_19)) cps.push(0x20_19);
    const out: number[] = [];
    for (const cp of cps) {
      const g = base.cmap.get(cp);
      if (g !== undefined) out.push(g);
      for (const bank of plainBanks) {
        const sg = bank.get(cp);
        if (sg !== undefined) out.push(sg);
      }
    }
    return out;
  };

  // Flatten and sort terms longest-first (error before warning on ties) so shorter
  // preset terms never shadow multi-word custom rules.
  const entries = phrases.flatMap((rule, ruleIndex) => {
    const caseSensitive = Boolean(rule.caseSensitive);
    const wholeWord = rule.wholeWord !== false;
    const severity = rule.severity === 'warning' ? 'warning' : 'error';
    const exceptions = (rule.exceptions ?? [])
      .map((e) => e.trim())
      .filter(Boolean);
    return rule.terms
      .map((t) => t.trim())
      .filter(Boolean)
      .map((term) => ({
        caseSensitive,
        exceptions,
        ruleIndex,
        severity,
        term,
        wholeWord,
      }));
  });
  entries.sort(
    (a, b) =>
      b.term.length - a.term.length ||
      (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1) ||
      a.ruleIndex - b.ruleIndex
  );

  const normQuote = (s: string) => s.replaceAll('\u2019', "'");
  const seen = new Set<string>();

  for (const entry of entries) {
    const key = `${entry.caseSensitive ? entry.term : entry.term.toLowerCase()}\0${entry.caseSensitive ? 1 : 0}\0${entry.wholeWord ? 1 : 0}\0${entry.exceptions.join('\u001F')}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const termChars = charsOf(entry.term);
    const input = termChars
      .map((ch) => glyphsForChar(ch, entry.caseSensitive))
      .filter((a) => a.length > 0);
    if (input.length !== termChars.length) continue;

    const targetLk = entry.severity === 'warning' ? lkWarn : lkErr;
    const subtables: Array<Uint8Array | null> = [];
    const normTerm = normQuote(entry.term).toLowerCase();

    for (const exc of entry.exceptions) {
      const normExc = normQuote(exc).toLowerCase();
      let from = 0;
      while (from <= normExc.length - normTerm.length) {
        const hit = normExc.indexOf(normTerm, from);
        if (hit === -1) break;
        const btChars = charsOf(exc.slice(0, hit));
        const laChars = charsOf(exc.slice(hit + entry.term.length));
        const bt = btChars
          .map((ch) => glyphsForChar(ch, false))
          .filter((a) => a.length > 0);
        const la = laChars
          .map((ch) => glyphsForChar(ch, false))
          .filter((a) => a.length > 0);
        if (bt.length === btChars.length && la.length === laChars.length) {
          subtables.push(chain(input, [], bt, la));
        }
        from = hit + 1;
      }
    }

    if (entry.wholeWord) {
      if (WORD_CHAR_RE.test(termChars[0] ?? '')) {
        subtables.push(chain(input, [], [guardrailWordGids]));
      }
      if (WORD_CHAR_RE.test(termChars.at(-1) ?? '')) {
        subtables.push(chain(input, [], [], [guardrailWordGids]));
      }
    }

    subtables.push(chain(input, substAll(targetLk, input.length)));
    gsub.addChain(subtables, gsub.buckets.guardrail);
  }
}

function assembleCompiledFont(
  base: ParsedTrueTypeFont,
  reg: GlyphRegistry,
  gsub: GsubEmitter,
  options: {
    defaultCalt: boolean;
    familyName: string;
    markdown: boolean;
    theme: 'dark' | 'light';
  }
): Uint8Array<ArrayBuffer> {
  const newNumGlyphs = reg.nextGid();
  const totalNewGlyf = reg.newGlyfChunks.reduce((acc, c) => acc + c.length, 0);
  const startCursor = base.loca[base.numGlyphs];
  const finalGlyf = new Uint8Array(startCursor + totalNewGlyf);
  finalGlyf.set(base.glyf.subarray(0, startCursor));

  const finalLoca = new BinaryWriter((newNumGlyphs + 1) * 4);
  for (let i = 0; i <= base.numGlyphs; i++) finalLoca.u32(base.loca[i]);
  let gCursor = startCursor;
  for (const chunk of reg.newGlyfChunks) {
    gCursor += chunk.length;
    finalLoca.u32(gCursor);
    finalGlyf.set(chunk, gCursor - chunk.length);
  }

  const hmtxOut = new BinaryWriter(newNumGlyphs * 4);
  for (let i = 0; i < newNumGlyphs; i++) {
    hmtxOut.u16(reg.newAdv[i]);
    hmtxOut.i16(reg.newLsb[i]);
  }

  const headView = viewOf(base.headBytes);
  const hheaView = viewOf(base.hheaBytes);
  const maxpView = viewOf(base.maxpBytes);

  if (options.markdown) {
    const minNeededYMax = Math.round(2080 * reg.scale);
    if (headView.getInt16(42, false) < minNeededYMax) {
      headView.setInt16(42, minNeededYMax, false);
    }
  }
  if (reg.bounds.xMax > headView.getInt16(40, false)) {
    headView.setInt16(40, Math.min(32_767, reg.bounds.xMax), false);
  }
  if (reg.bounds.adv > hheaView.getUint16(10, false)) {
    hheaView.setUint16(10, Math.min(MAX_U16, reg.bounds.adv), false);
  }
  if (base.maxpBytes.length >= 10) {
    if (reg.bounds.points > maxpView.getUint16(6, false)) {
      maxpView.setUint16(6, Math.min(MAX_U16, reg.bounds.points), false);
    }
    if (reg.bounds.contours > maxpView.getUint16(8, false)) {
      maxpView.setUint16(8, Math.min(MAX_U16, reg.bounds.contours), false);
    }
  }
  headView.setInt16(50, 1, false);
  hheaView.setUint16(34, newNumGlyphs, false);
  maxpView.setUint16(4, newNumGlyphs, false);

  const outTables = new Map(base.tables);
  outTables.set('head', base.headBytes);
  outTables.set('hhea', base.hheaBytes);
  outTables.set('maxp', base.maxpBytes);
  outTables.set('hmtx', hmtxOut.toUint8Array());
  outTables.set('loca', finalLoca.toUint8Array());
  outTables.set('glyf', finalGlyf);
  outTables.set('name', buildNameTable(options.familyName));
  outTables.set('post', buildPostV3(base.tables.get('post')));
  outTables.set('GDEF', buildGdef(newNumGlyphs));
  outTables.set(
    'CPAL',
    buildCpal(options.theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE)
  );
  outTables.set('COLR', buildColr(reg.colrEntries));
  outTables.set(
    'GSUB',
    buildGsub(gsub.lookups, [
      ...(options.defaultCalt
        ? [{ lookupIndices: gsub.buckets.calt, tag: 'calt' }]
        : []),
      { lookupIndices: gsub.buckets.markdown, tag: 'ss01' },
      { lookupIndices: gsub.buckets.streamer, tag: 'ss02' },
      { lookupIndices: gsub.buckets.guardrail, tag: 'ss03' },
      { lookupIndices: gsub.buckets.xray, tag: 'ss04' },
      { lookupIndices: gsub.buckets.rewrite, tag: 'ss05' },
    ])
  );
  // Drop AAT morx/mort so Apple CoreText shapes via GSUB calt.
  outTables.delete('morx');
  outTables.delete('mort');

  return buildSfnt(base.sfntVersion, outTables);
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

  const base = parseTrueTypeFont(baseTtfBytes);
  if (!base) throw new Error('Base font is missing required TrueType tables');
  const bold = boldTtfBytes ? parseTrueTypeFont(boldTtfBytes) : null;
  const hasRedaction = secrets || redactPhrases.length > 0;

  const reg = createGlyphRegistry(base, bold, { hasRedaction, markdown });
  const gsub = createGsubEmitter();

  const guardrailWordGids: number[] = [];
  const pushWordCp = (cp: number) => {
    const g = base.cmap.get(cp);
    if (g !== undefined) guardrailWordGids.push(g);
    for (const fam of reg.guardrailFamilies) {
      const sg = fam.plain.get(cp);
      if (sg !== undefined) guardrailWordGids.push(sg);
    }
  };
  for (let cp = 0x30; cp <= 0x39; cp++) pushWordCp(cp);
  for (let cp = 0x41; cp <= 0x5a; cp++) pushWordCp(cp);
  for (let cp = 0x61; cp <= 0x7a; cp++) pushWordCp(cp);
  pushWordCp(0x5f);

  if (markdown) emitMarkdownLookups(reg, gsub);
  if (rewrites.length > 0) {
    emitRewriteLookups(base, reg, gsub, rewrites, guardrailWordGids);
  }
  if (hasRedaction) {
    emitRedactionLookups(base, reg, gsub, { markdown, redactPhrases, secrets });
  }
  if (xray) emitXrayLookups(base, reg, gsub);
  if (phrases.length > 0) {
    emitGuardrailLookups(base, reg, gsub, phrases, guardrailWordGids);
  }

  // Keep adjacent glyphs linked in HarfBuzz so Blink reshapes full words/lines on every keystroke.
  if (gsub.buckets.calt.length > 0 && reg.allBaseGids.length > 0) {
    const lkKeep = gsub.addSingle(reg.allBaseGids.map((g) => [g, g] as const));
    gsub.addChain(
      [chain([reg.allBaseGids], subst0(lkKeep), [reg.allBaseGids])],
      []
    );
  }

  const compiled = assembleCompiledFont(base, reg, gsub, {
    defaultCalt,
    familyName,
    markdown,
    theme,
  });

  return {
    bytes: compiled,
    stats: {
      addedGlyphs: reg.nextGid() - base.numGlyphs,
      baseBytes: baseTtfBytes.length,
      colrGlyphs: reg.colrEntries.length,
      compiledBytes: compiled.length,
      lookups: gsub.lookups.length,
      truncatedRules: gsub.truncatedRules(),
    },
  };
}
