import type { GuardrailRulepack } from 'platejs/labs/guardrails';

import { BinaryWriter, MAX_U16, viewOf } from './opentype-lens-binary';
import {
  createGlyphRegistry,
  type GlyphRegistry,
} from './opentype-lens-glyph-registry';
import {
  buildGsub,
  encodeChainContext3Subtable as chain,
  createGsubEmitter,
  type GsubEmitter,
  subst0,
} from './opentype-lens-gsub';
import {
  emitGuardrailLookups,
  emitMarkdownLookups,
  emitRewriteLookups,
} from './opentype-lens-lookups';
import {
  emitRedactionLookups,
  emitXrayLookups,
} from './opentype-lens-lookups-redaction';
import {
  buildSfnt,
  type ColrEntry,
  type ColrLayer,
  type OpenTypeLensPhraseRule,
  type OpenTypeLensRewriteRule,
  type ParsedTrueTypeFont,
  parseTrueTypeFont,
  type RgbaColor,
} from './opentype-lens-sfnt';

export type {
  OpenTypeLensPhraseRule,
  OpenTypeLensRewriteRule,
} from './opentype-lens-sfnt';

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
