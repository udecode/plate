export type OpenTypeLensPhraseRule = Readonly<{
  caseSensitive?: boolean;
  exceptions?: readonly string[];
  severity?: 'error' | 'warning';
  terms: readonly string[];
  wholeWord?: boolean;
}>;

export type OpenTypeLensRewriteRule = Readonly<{ from: string; to: string }>;

export type RgbaColor = readonly [number, number, number, number];
export type ColrLayer = { gid: number; paletteIndex: number };
export type ColrEntry = { gid: number; layers: ColrLayer[] };
export type GsubLookup = { subtables: Uint8Array[]; type: number };
export type GlyphBank = Map<number, number>;
export type StyledFamily = {
  err: GlyphBank;
  plain: GlyphBank;
  warn: GlyphBank;
};
export type GlyphVariant = { adv: number; gid: number; lsb: number };
export type ParsedSimpleGlyph = Readonly<{
  endPts: number[];
  flags: number[];
  xs: number[];
  ys: number[];
}>;
export type ParsedTrueTypeFont = Readonly<{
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

export const FG_PALETTE = 0xff_ff;
export const MAX_U16 = 0xff_ff;

export class BinaryWriter {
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

export const viewOf = (bytes: Uint8Array) =>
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

export function parseTrueTypeFont(
  bytes: Uint8Array
): ParsedTrueTypeFont | null {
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

export function buildSfnt(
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
