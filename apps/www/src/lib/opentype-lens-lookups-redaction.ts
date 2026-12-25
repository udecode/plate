import { FG_PALETTE } from './opentype-lens-binary';
import { encodeSimpleGlyph } from './opentype-lens-glyph-geometry';
import type { GlyphRegistry } from './opentype-lens-glyph-registry';
import {
  charsOf,
  encodeChainContext3Subtable as chain,
  type GsubEmitter,
  subst0,
  substAll,
} from './opentype-lens-gsub';
import type { GlyphBank, ParsedTrueTypeFont } from './opentype-lens-sfnt';

const XRAY_ZERO_WIDTH_CODE_POINTS = [0x20_0b, 0xfe_ff];
const XRAY_HOMOGLYPH_CODE_POINTS = [
  0x04_10, 0x04_15, 0x04_1e, 0x04_20, 0x04_21, 0x04_25, 0x04_30, 0x04_35,
  0x04_3e, 0x04_40, 0x04_41, 0x04_45,
];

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

export function emitRedactionLookups(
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

export function emitXrayLookups(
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
