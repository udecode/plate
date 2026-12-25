import { BinaryWriter, MAX_U16 } from './opentype-lens-binary';
import type { GsubLookup } from './opentype-lens-sfnt';

export const charsOf = (str: string): string[] => Array.from(str);
export const subst0 = (lookupIndex: number) => [{ lookupIndex, seqIndex: 0 }];
export const substAll = (lookupIndex: number, count: number) =>
  Array.from({ length: count }, (_, seqIndex) => ({ lookupIndex, seqIndex }));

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

export function encodeLigatureSubstSubtable(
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

export function encodeChainContext3Subtable(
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

export function buildGsub(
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

export function createGsubEmitter() {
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

export type GsubEmitter = ReturnType<typeof createGsubEmitter>;
