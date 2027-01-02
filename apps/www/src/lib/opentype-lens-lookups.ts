import { composeTextGlyph } from './opentype-lens-glyph-geometry';
import type { GlyphRegistry } from './opentype-lens-glyph-registry';
import {
  charsOf,
  encodeChainContext3Subtable as chain,
  encodeLigatureSubstSubtable,
  type GsubEmitter,
  subst0,
  substAll,
} from './opentype-lens-gsub';
import type {
  OpenTypeLensPhraseRule,
  OpenTypeLensRewriteRule,
  ParsedTrueTypeFont,
} from './opentype-lens-sfnt';

const WORD_CHAR_RE = /[A-Za-z0-9_]/;

export function emitMarkdownLookups(reg: GlyphRegistry, gsub: GsubEmitter) {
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

export function emitRewriteLookups(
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

export function emitGuardrailLookups(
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
