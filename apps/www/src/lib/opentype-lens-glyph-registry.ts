import { FG_PALETTE, viewOf } from './opentype-lens-binary';
import {
  makeRectGlyph,
  makeWaveGlyph,
  scaleSimpleGlyph,
} from './opentype-lens-glyph-geometry';
import type {
  ColrEntry,
  ColrLayer,
  GlyphBank,
  GlyphVariant,
  ParsedTrueTypeFont,
  StyledFamily,
} from './opentype-lens-sfnt';

const ASCII_START = 0x20;
const ASCII_END = 0x7e;
const EXTRA_CODE_POINTS = [
  0x00_b7, 0x20_18, 0x20_19, 0x20_1c, 0x20_1d, 0x20_14, 0x20_13,
];

export function createGlyphRegistry(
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

export type GlyphRegistry = ReturnType<typeof createGlyphRegistry>;
