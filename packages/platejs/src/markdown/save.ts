import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
} from '../core';
import {
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { sameValue } from '../interchange/json-helpers';
import { MarkdownDiagnostics } from './diagnostics';
import {
  BYTE_ORDER_MARK,
  MARKDOWN_FRONTMATTER_KEY,
  readMarkdownFrontmatter,
} from './frontmatter';
import { type Block, parseBlocks } from './grammar/blocks';
import {
  lineStart,
  normalizeLabel,
  references,
  type References,
} from './grammar/text';
import { align, applyChange, type Manner, styleOf } from './merge';
import {
  convertMarkdownText,
  nodesOf,
  normalizeDocumentChildren,
  readMarkdownDocument,
} from './parse';
import { readTaggedMarkdown } from './read';
import {
  landsMarkdownParagraph,
  type MarkdownCodec,
  type MarkdownPart,
} from './rules/codec';
import {
  type FrontmatterReason,
  readsAsFrontmatter,
  reportMetadataDiagnostics,
  reportMissingNote,
  serializeMarkdownWithCodec,
  writeMarkdownBlocks,
  writeStoredFrontmatter,
  type WrittenBlocks,
} from './serialize';
import type {
  EditorDocumentValue,
  MarkdownDiagnostic,
  MarkdownDocumentParseResult,
  MarkdownParseOptions,
  MarkdownSerializeOptions,
  Value,
} from './types';
import type { WriterStyleOptions } from './write';

type RootKey = string;
type Range = readonly [from: number, to: number];
export type SourceUnit = Readonly<{
  blocks: readonly Descendant[];
  isLossy: boolean;
  range: Range;
  ranges: readonly Range[];
  text: string;
}>;
type SourceCut = Readonly<{
  gaps: readonly string[];
  units: readonly SourceUnit[];
}>;
export type MarkdownSource = SourceCut &
  Readonly<{
    front: string;
    frontmatter: unknown;
    newline: '\n' | '\r\n';
    nextOffset: number;
    refs: References;
    settled: number;
    style: WriterStyleOptions;
    text: string;
  }>;
type Content = Readonly<{ named: string; plain: string }>;

const contents =
  /*#__PURE__*/
  new WeakMap<Descendant, Content>();
export const contentOf = (block: Descendant): Content => {
  const known = contents.get(block);
  if (known) return known;
  let hasNames = false;
  const write = (withNames: boolean): string => {
    const lists = new Map<unknown, number>();
    const strip = (node: Descendant, isInline: boolean): object => {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(node).sort()) {
        const v: unknown = Reflect.get(node, k);
        if (k === 'id' && !isTextNode(node)) {
          hasNames ||= isInline;
          if (isInline && withNames) out.id = v;
        } else if (k === 'listId') {
          if (node === block) continue;
          if (!lists.has(v)) lists.set(v, lists.size);
          out.listId = lists.get(v);
        } else if (k !== 'children') out[k] = v;
      }
      if (isElementNode(node)) {
        const ht = node.children.some(isTextNode);
        out.children = node.children.map((c) => strip(c, ht));
      }
      return out;
    };
    return JSON.stringify(strip(block, false));
  };
  const plain = write(false);
  const res = { named: hasNames ? write(true) : plain, plain };
  contents.set(block, res);
  return res;
};
const isSameContent = (a: Descendant, b: Descendant) => {
  const [ca, cb] = [contentOf(a), contentOf(b)];
  return (
    ca.plain === cb.plain && (ca.named === ca.plain || ca.named === cb.named)
  );
};

const createListPairs = () => {
  const lefts = new Map<string, string>();
  const rights = new Map<string, string>();
  return {
    block: (r: Descendant) => {
      const id = (r as ElementNode).listId;
      if (typeof id === 'string') rights.set(id, '');
    },
    fit: (l: Descendant, r: Descendant) => {
      const [a, b] = [(l as ElementNode).listId, (r as ElementNode).listId];
      if (typeof a !== 'string' || typeof b !== 'string') return true;
      if ((lefts.get(a) ?? b) !== b || (rights.get(b) ?? a) !== a) return false;
      lefts.set(a, b);
      rights.set(b, a);
      return true;
    },
  };
};
const areSameBlocks = (a: readonly Descendant[], b: readonly Descendant[]) => {
  const lp = createListPairs();
  return (
    a.length === b.length &&
    a.every((blk, i) => isSameContent(blk, b[i]) && lp.fit(blk, b[i]))
  );
};
const lineEnd = (t: string, at: number) => {
  if (at > 0 && /[\n\r]/.test(t[at - 1])) return at;
  const re = /[\n\r]/g;
  re.lastIndex = at;
  return re.exec(t)?.index ?? t.length;
};
const BLANK_LINES = /^(?:[ \t]*(?:\r\n?|\n))*/;
const BLANK_LINES_ONE = /^(?:[ \t]*(?:\r\n?|\n))+/;

type Reading = Readonly<{
  blocks: readonly ElementNode[];
  diagnostics: readonly MarkdownDiagnostic[];
  fitted: readonly Descendant[];
  from: number;
  growing: Block | null;
  offset: number;
  parts: readonly MarkdownPart[];
  text: string;
}>;
type Group = {
  end: number;
  first: number;
  from: number;
  isLossy: boolean;
  last: number;
  ranges: Array<[number, number]>;
  start: number;
  to: number;
};

const cutSource = (reading: Reading): SourceCut & { isWhole: boolean } => {
  const {
    blocks,
    diagnostics,
    fitted,
    from: top,
    growing,
    offset,
    parts,
    text,
  } = reading;
  const losses: Range[] = diagnostics
    .flatMap((d): Range[] => {
      if (!('impact' in d) || d.impact !== 'lossy') return [];
      const { end, start } = ('source' in d ? d.source : undefined) ?? {};
      return start?.offset === undefined
        ? []
        : [[start.offset - offset, (end?.offset ?? start.offset) - offset]];
    })
    .sort(([a], [b]) => a - b);
  const groupBlocks = (): Group[] | null => {
    if (blocks.length !== fitted.length) return null;
    const owners = new Map<Descendant, number>();
    const own = new Set(parts.flatMap(({ nodes }) => nodes));
    const groups: Group[] = [];
    blocks.forEach((block, idx) => {
      for (const n of own.has(block) ? [block] : block.children) {
        owners.set(n, idx);
      }
    });
    for (const { nodes, root } of parts) {
      const found = nodes.flatMap((n) => owners.get(n) ?? []);
      const [first] = found;
      if (first === undefined) continue;
      const start = (root.position?.start.offset ?? Number.NaN) - offset;
      const end = (root.position?.end.offset ?? Number.NaN) - offset;
      let group = groups.at(-1);
      if (!(start >= (group?.end ?? 0) && end >= start)) return null;
      if (
        !group ||
        (first > group.last && lineStart(text, start) >= group.to)
      ) {
        if (first !== (group?.last ?? -1) + 1) return null;
        group = {
          end,
          first,
          from: Math.max(top, lineStart(text, start)),
          isLossy: false,
          last: first,
          ranges: [],
          start,
          to: end,
        };
        groups.push(group);
      }
      const items =
        root.type === 'list' && root.children?.length === nodes.length
          ? root.children
          : [];
      group.end = end;
      group.last = found.at(-1) ?? first;
      group.to = lineEnd(text, end);
      nodes.forEach((node, at) => {
        const idx = owners.get(node);
        if (idx === undefined) return;
        const pos = items[at]?.position ?? root.position;
        const f = (pos?.start.offset ?? offset + start) - offset;
        const t = (pos?.end.offset ?? offset + end) - offset;
        const r = group.ranges[idx - group.first];
        if (r) r[1] = t;
        else group.ranges[idx - group.first] = [f, t];
      });
    }
    const last = groups.at(-1);
    if (last && (growing?.fence || growing?.kind === 'html')) {
      last.to = text.length;
    }
    return (last?.last ?? -1) + 1 === blocks.length ? groups : null;
  };
  const found = groupBlocks();
  if (!found) {
    const start =
      blocks.length > 0
        ? top + (text.slice(top).match(BLANK_LINES_ONE)?.[0].length ?? 0)
        : text.length;
    const end = Math.max(start, lineEnd(text, text.trimEnd().length));
    const range: Range = [0, end - start];
    return {
      gaps: [text.slice(top, start), text.slice(end)],
      isWhole: true,
      units: [
        {
          blocks: fitted,
          isLossy: losses.length > 0,
          range,
          ranges: fitted.map(() => range),
          text: text.slice(start, end),
        },
      ],
    };
  }
  let nextLoss = 0;
  for (const [from, to] of losses) {
    while (nextLoss < found.length && found[nextLoss].end <= from) {
      nextLoss += 1;
    }
    for (
      let at = nextLoss;
      at < found.length && found[at].start <= to;
      at += 1
    ) {
      found[at].isLossy = true;
    }
  }
  const gaps: string[] = [];
  let end = top;
  for (const g of found) {
    gaps.push(text.slice(end, g.from));
    end = g.to;
  }
  gaps.push(text.slice(end));
  return {
    gaps,
    isWhole: false,
    units: found.map((g) => {
      const own = text.slice(g.from, g.to);
      return {
        blocks: fitted.slice(g.first, g.last + 1),
        isLossy: g.isLossy || !own.isWellFormed(),
        range: [g.start - g.from, g.end - g.from],
        ranges: g.ranges.map(([s, e]) => [s - g.from, e - g.from]),
        text: own,
      };
    }),
  };
};

const newlineOf = (t: string): '\n' | '\r\n' =>
  /\r\n|\n/.exec(t)?.[0] === '\r\n' ? '\r\n' : '\n';
const topOf = (t: string) => {
  const { end = Number(t.startsWith(BYTE_ORDER_MARK)), ...fm } =
    readMarkdownFrontmatter(t.toWellFormed()) ?? {};
  return {
    front: t.slice(0, end),
    frontmatter: 'value' in fm ? fm : undefined,
  };
};
export const topOfSource = (text: string): MarkdownSource => {
  const top = topOf(text);
  return {
    ...top,
    gaps: [''],
    newline: newlineOf(text),
    nextOffset: text.length + 1,
    refs: references(),
    settled: 0,
    style: {},
    text: top.front,
    units: [],
  };
};

export const readSource = <V extends Value = Value>(
  codec: MarkdownCodec,
  text: string,
  policy: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'>
):
  | {
      result: Extract<MarkdownDocumentParseResult<V>, { ok: false }>;
      source: null;
    }
  | {
      result: Extract<MarkdownDocumentParseResult<V>, { ok: true }>;
      source: MarkdownSource;
    } => {
  const { blocks, growing, parts, refs, result, unsure } =
    readMarkdownDocument<V>(codec, text, policy);
  if (!result.ok) return { result, source: null };
  const top = topOf(text);
  const { isWhole, ...cut } = cutSource({
    blocks,
    diagnostics: result.diagnostics,
    fitted: result.document.children,
    from: top.front.length,
    growing,
    offset: 0,
    parts,
    text,
  });
  let settled = 0;
  if (!isWhole && !landsMarkdownParagraph(codec.registry)) {
    let at = top.front.length;
    for (const [idx, u] of cut.units.entries()) {
      at += cut.gaps[idx].length;
      if (at > unsure) break;
      at += u.text.length;
      settled += 1;
    }
    if (unsure >= text.length) settled += 1;
  }
  return {
    result,
    source: {
      ...cut,
      ...top,
      newline: newlineOf(text),
      nextOffset: text.length + 1,
      refs,
      settled,
      style: styleOf(
        { children: parts.map(({ root }) => root), type: 'root' },
        text
      ),
      text,
    },
  };
};

type Written = Readonly<{
  base: string;
  mixed: string;
  moved: readonly SourceUnit[];
  news: WrittenBlocks;
}>;
type Stretch = Readonly<{
  first: number;
  from: number;
  last: number;
  manner: Manner;
  to: number;
  width: 0 | 1 | 2;
  written?: Written;
}>;
type Hunk = Stretch &
  Readonly<{ cut: SourceCut | null; written: Written; zone: string }>;
const isHunk = (s: Stretch): s is Hunk => 'zone' in s;
const MOST_READS = 9;
const unix = (t: string) => t.replace(/\r\n?/g, '\n');
const withoutBom = (t: string) =>
  t.startsWith(BYTE_ORDER_MARK) ? t.slice(1) : t;
const isDeep = (b: Descendant) =>
  isElementNode(b) && typeof b.indent === 'number' && b.indent > 1;
const isJoined = (a?: Descendant, b?: Descendant) =>
  !!a &&
  !!b &&
  isElementNode(a) &&
  isElementNode(b) &&
  (!!a.listType || isDeep(a)) &&
  (isDeep(b) || (!!b.listType && b.listId === a.listId));

const findStretches = (
  units: readonly SourceUnit[],
  blocks: readonly Descendant[]
): Stretch[] => {
  const olds = units.flatMap((u) => u.blocks);
  const found = align(
    olds.map((b) => contentOf(b).plain),
    blocks.map((b) => contentOf(b).plain)
  );
  const lists = createListPairs();
  const unitAt = new Map<number, number>();
  let at = 0;
  units.forEach((u, i) => {
    unitAt.set(at, i);
    at += u.blocks.length;
  });
  const isApart = (p: number) =>
    !isJoined(blocks[p - 1], blocks[p]) ||
    (found[p - 1] >= 0 &&
      found[p - 1] + 1 === found[p] &&
      isJoined(olds[found[p - 1]], olds[found[p]]));
  const stretches: Stretch[] = [];
  let [first, from] = [0, 0];
  at = 0;
  const add = (last: number, to: number) => {
    if (last > first || to > from) {
      stretches.push({ first, from, last, manner: 'merged', to, width: 0 });
    }
  };
  while (at < blocks.length) {
    const idx = unitAt.get(found[at]);
    const own = idx === undefined ? [] : units[idx].blocks;
    if (
      idx !== undefined &&
      isApart(at) &&
      isApart(at + own.length) &&
      own.every(
        (b, i) =>
          found[at + i] === found[at] + i &&
          isSameContent(b, blocks[at + i]) &&
          lists.fit(b, blocks[at + i])
      )
    ) {
      add(idx, at);
      at += own.length;
      first = idx + 1;
      from = at;
    } else {
      lists.block(blocks[at]);
      at += 1;
    }
  }
  add(units.length, blocks.length);
  return stretches;
};
const startsOf = ({ front, gaps, units }: MarkdownSource): number[] => {
  let at = front.length;
  return units.map(({ text }, i) => {
    const s = at + gaps[i].length;
    at = s + text.length;
    return s;
  });
};

export const saveSource = (
  codec: MarkdownCodec,
  saved: MarkdownSource,
  document: EditorDocumentValue,
  {
    initialDiagnostics = [],
    parsePolicy,
    policy,
  }: {
    initialDiagnostics?: readonly MarkdownDiagnostic[];
    parsePolicy: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'>;
    policy: MarkdownSerializeOptions;
  }
) => {
  const adoptFm = (): {
    omitted: FrontmatterReason | null;
    source: MarkdownSource;
  } => {
    const fm = document.meta?.[MARKDOWN_FRONTMATTER_KEY];
    if (sameValue(fm, saved.frontmatter)) {
      return { omitted: null, source: saved };
    }
    const written = writeStoredFrontmatter(document);
    const block = written && 'block' in written ? written.block : '';
    const front =
      (saved.text.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : '') +
      block.replaceAll('\n', saved.newline);
    const [top, ...rest] = saved.gaps;
    const had = saved.frontmatter !== undefined;
    const gap = block
      ? (had || /^[ \t]*[\r\n]/.test(top) ? '' : saved.newline) + top
      : top.replace(had ? BLANK_LINES : '', '');
    return {
      omitted: written && 'reason' in written ? written.reason : null,
      source: {
        ...saved,
        front,
        frontmatter: block ? fm : undefined,
        gaps: [gap, ...rest],
        text: front + gap + saved.text.slice(saved.front.length + top.length),
      },
    };
  };
  const { omitted, source } = adoptFm();
  const { gaps, newline, refs, settled, units } = source;
  const { children: blocks } = document;
  const starts = startsOf(source);
  const oldDoc = { children: units.flatMap((u) => u.blocks) };
  const counts = [0];
  units.forEach((u, i) => counts.push(counts[i] + u.blocks.length));
  let { nextOffset } = source;
  let byContent: Map<string, number[]> | undefined;
  const limits = resolveTextParseLimits('Markdown', parsePolicy.limits);
  const parseLoss = resolveLossPolicy(parsePolicy.lossPolicy);
  const withStyle = (extra?: WriterStyleOptions) => ({
    ...policy,
    format: {
      ...source.style,
      ...(policy.format ?? codec.options.format),
      ...extra,
    },
  });
  const readPart = (text: string, goesOn: boolean, known: References) => {
    const offset = nextOffset;
    nextOffset += text.length + 1;
    const diags = new MarkdownDiagnostics();
    const read = convertMarkdownText(
      codec,
      text.toWellFormed(),
      limits,
      parseLoss,
      diags,
      { goesOn, place: { lines: 0, offset }, refs: references(known) }
    );
    if (!read || diags.failure()) return null;
    const blks = normalizeDocumentChildren(codec, nodesOf(read.parts));
    return {
      ...cutSource({
        blocks: blks,
        diagnostics: diags.all(),
        fitted: blks.map((b) => codec.schema.fitBlock(b)),
        from: 0,
        growing: read.growing,
        offset,
        parts: read.parts,
        text,
      }),
      unsure: read.unsure,
    };
  };
  const unitsIn = ({ first, last }: Stretch) => units.slice(first, last);
  const piecesOf = ({ first, last }: Stretch) => [
    gaps[first],
    ...units
      .slice(first, last)
      .flatMap(({ text }, i) => [text, gaps[first + i + 1]]),
  ];
  const findMoved = ({ first, last, to }: Stretch, at: number) => {
    if (!byContent) {
      byContent = new Map();
      units.forEach((u, i) => {
        const p = contentOf(u.blocks[0]).plain;
        const a = byContent?.get(p) ?? [];
        if (a.length < 8) a.push(i);
        byContent?.set(p, a);
      });
    }
    const idx = byContent.get(contentOf(blocks[at]).plain)?.find((u) => {
      const own = units[u].blocks;
      const end = at + own.length;
      return (
        (u < first || u >= last) &&
        end <= to &&
        areSameBlocks(own, blocks.slice(at, end)) &&
        !isJoined(blocks[at - 1], blocks[at]) &&
        !isJoined(blocks[end - 1], blocks[end])
      );
    });
    return idx === undefined ? undefined : units[idx];
  };
  const write = (stretch: Stretch): Written => {
    const { first, from, last, to } = stretch;
    const oldText = units
      .slice(first, last)
      .map((u) => u.text)
      .join(newline + newline);
    const opts = withStyle(
      oldText
        ? styleOf(readTaggedMarkdown(oldText, codec.syntax).tree, oldText)
        : undefined
    );
    const writeNew = (s: number, e: number) =>
      writeMarkdownBlocks(codec, document, blocks.slice(s, e), s, opts);
    const news = writeNew(from, to);
    const moved: SourceUnit[] = [];
    const parts: string[] = [];
    let [start, at] = [from, from];
    while (at < to) {
      const u = findMoved(stretch, at);
      if (!u) {
        at += 1;
        continue;
      }
      if (at > start) parts.push(writeNew(start, at).text);
      parts.push(u.text);
      moved.push(u);
      at += u.blocks.length;
      start = at;
    }
    if (moved.length && start < to) parts.push(writeNew(start, to).text);
    return {
      base: unix(
        writeMarkdownBlocks(
          codec,
          oldDoc,
          oldDoc.children.slice(counts[first], counts[last]),
          counts[first],
          { ...opts, lossPolicy: 'allow' }
        ).text
      ),
      mixed: unix(
        moved.length
          ? parts.map((p) => p.replace(/[\r\n]+$/, '')).join('\n\n')
          : news.text
      ),
      moved,
      news: { ...news, text: unix(news.text) },
    };
  };
  const isRight = (
    stretch: Stretch,
    { news }: Written,
    found: readonly SourceUnit[],
    known: References
  ): boolean => {
    const read = found.flatMap((u) => u.blocks);
    const isLossy =
      found.some((u) => u.isLossy) && !unitsIn(stretch).some((u) => u.isLossy);
    if (
      areSameBlocks(read, blocks.slice(stretch.from, stretch.to)) &&
      !isLossy
    ) {
      return true;
    }
    const own = readPart(news.text, false, known);
    if (!own || (isLossy && !own.units.some((u) => u.isLossy))) return false;
    const ob = own.units.flatMap((u) => u.blocks);
    return (
      areSameBlocks(ob, read) ||
      (!ob.length &&
        read.length === 1 &&
        areSameBlocks(
          codec.schema.fitDocument({ children: [] }).children,
          read
        ))
    );
  };
  const isSameDefined = (a: string, b: string) => {
    const defs = (t: string) => {
      const own = references();
      if (t.includes(']:')) parseBlocks(t, codec.syntax, { refs: own });
      return [[...own.links], [...own.notes]];
    };
    return sameValue(defs(a), defs(b));
  };
  const isUnit = (a: SourceUnit | undefined, b: SourceUnit) =>
    a?.text === b.text &&
    a.isLossy === b.isLossy &&
    sameValue(a.range, b.range) &&
    sameValue(a.ranges, b.ranges) &&
    areSameBlocks(a.blocks, b.blocks);
  const isAbove = (at: number) => at + 1 < units.length || gaps[at + 1] !== '';
  const readsAlone = (at: number) => {
    if (at < 0 || at >= units.length) return true;
    const a = readPart(units[at].text, isAbove(at), refs)?.units;
    return a?.length === 1 && isUnit(a[0], units[at]);
  };
  let isLocal = true;
  const solve = (stretch: Stretch, written: Written): Hunk | null => {
    const { first, last, manner } = stretch;
    const ours = piecesOf(stretch);
    const before = ours.join('');
    const zone = applyChange({
      base: written.base,
      hasAbove: first > 0,
      hasBelow: last < units.length,
      manner,
      newline,
      ours,
      theirs: manner === 'merged' ? written.mixed : written.news.text,
    }).toWellFormed();
    const hunk: Hunk = { ...stretch, cut: null, written, zone };
    if (!isLocal) return hunk;
    if (zone === before) {
      return isRight(stretch, written, unitsIn(stretch), refs)
        ? {
            ...hunk,
            cut: { gaps: gaps.slice(first, last + 1), units: unitsIn(stretch) },
          }
        : null;
    }
    if (last >= settled) return hunk;
    const above = first > 0 ? units[first - 1] : undefined;
    const below = last < units.length ? units[last] : undefined;
    const goesOn = !!below && isAbove(last);
    const read = readPart(
      (above?.text ?? '') + zone + (below?.text ?? ''),
      goesOn,
      refs
    );
    if (!read) return null;
    const found = [...read.units];
    if (
      (above && !isUnit(found.shift(), above)) ||
      (below && !isUnit(found.pop(), below))
    ) {
      return readsAlone(first - 1) && readsAlone(last) ? null : hunk;
    }
    if (!isRight(stretch, written, found, refs)) return null;
    if (
      (goesOn && read.unsure !== Number.POSITIVE_INFINITY) ||
      !isSameDefined(before, zone)
    ) {
      return hunk;
    }
    return {
      ...hunk,
      cut: {
        gaps: read.gaps.slice(
          above ? 1 : 0,
          below ? read.gaps.length - 1 : undefined
        ),
        units: found,
      },
    };
  };
  const goOn = ({
    first,
    from,
    last,
    manner,
    to,
    width,
    written,
  }: Stretch): Stretch | null => {
    const same = { first, from, last, to, width, written };
    if (manner === 'merged') return { ...same, manner: 'plain' };
    if (
      manner === 'plain' &&
      gaps.slice(first + 1, last).some((g) => g.trim())
    ) {
      return { ...same, manner: 'gathered' };
    }
    if (width === 2 || (first === 0 && last === units.length)) return null;
    if (width === 1) {
      return {
        first: 0,
        from: 0,
        last: units.length,
        manner: 'merged',
        to: blocks.length,
        width: 2,
      };
    }
    const low = Math.max(0, first - 1);
    const high = Math.min(units.length, last + 1);
    return {
      first: low,
      from: from - counts[first] + counts[low],
      last: high,
      manner: 'merged',
      to: to + counts[high] - counts[last],
      width: 1,
    };
  };
  const textWith = (hunks: readonly Hunk[]) => {
    let at = source.front.length;
    let body = '';
    for (const { first, last, zone } of hunks) {
      const end =
        first > 0
          ? starts[first - 1] + units[first - 1].text.length
          : source.front.length;
      body += source.text.slice(at, end) + zone;
      at = last < units.length ? starts[last] : source.text.length;
    }
    body += source.text.slice(at);
    const guard =
      (source.front === '' && body.startsWith(BYTE_ORDER_MARK)) ||
      (source.frontmatter === undefined &&
        readsAsFrontmatter(source.front + body))
        ? newline
        : '';
    return { guard, text: source.front + guard + body };
  };
  const confirm = (hunks: readonly Hunk[]) => {
    const { guard, text } = textWith(hunks);
    const { source: whole } = readSource(codec, text, parsePolicy);
    if (!whole) {
      return {
        checked: [] as Hunk[],
        whole,
        wrong: hunks as readonly Stretch[],
      };
    }
    const places = startsOf(whole);
    const checked: Hunk[] = [];
    const wrong: Stretch[] = [];
    let [shift, next, unit, block] = [guard.length, 0, 0, 0];
    const takeUntil = (end: number) => {
      const s = next;
      while (next < places.length && places[next] < end) next += 1;
      return whole.units.slice(s, next);
    };
    const checkKept = (last: number) => {
      for (; unit < last; unit += 1) {
        const own = units[unit];
        const place = starts[unit] + shift;
        const found = takeUntil(place + Math.max(1, own.text.length));
        const to = block + own.blocks.length;
        if (
          places[next - found.length] !== place ||
          found.length !== 1 ||
          !isUnit(found[0], own)
        ) {
          wrong.push({
            first: unit,
            from: block,
            last: unit + 1,
            manner: 'plain',
            to,
            width: 1,
          });
        }
        block = to;
      }
    };
    for (const hunk of hunks) {
      checkKept(hunk.first);
      const before = piecesOf(hunk).join('').length;
      const start =
        (hunk.first > 0
          ? starts[hunk.first - 1] + units[hunk.first - 1].text.length
          : source.front.length) + shift;
      const found = takeUntil(start + hunk.zone.length);
      if (isRight(hunk, hunk.written, found, whole.refs)) {
        checked.push({ ...hunk, cut: { gaps: [], units: found } });
      } else wrong.push(hunk);
      shift += hunk.zone.length - before;
      unit = hunk.last;
      block = hunk.to;
    }
    checkKept(units.length);
    return { checked, whole, wrong };
  };
  const writeFresh = () => {
    const written = serializeMarkdownWithCodec(
      codec,
      document,
      withStyle(),
      initialDiagnostics,
      true
    );
    const baseRes = {
      diagnostics: new MarkdownDiagnostics(written.diagnostics),
      isFresh: true,
      preserved: 0,
    };
    if (!written.ok) {
      return { ...baseRes, source: null as MarkdownSource | null, text: '' };
    }
    const stored = writeStoredFrontmatter(document);
    const fmBlock = stored && 'block' in stored ? stored.block : '';
    const body = source.front
      ? withoutBom(unix(written.data)).slice(fmBlock.length)
      : unix(written.data);
    const space =
      body && source.frontmatter !== undefined
        ? (BLANK_LINES.exec(gaps[0])?.[0] ?? '')
        : '';
    const front =
      !body || source.frontmatter === undefined || /[\r\n]$/.test(source.front)
        ? source.front
        : source.front + newline;
    const text = front + space + body.replaceAll('\n', newline);
    return {
      ...baseRes,
      source: readSource(codec, text, parsePolicy).source,
      text,
    };
  };
  const finish = (hunks: readonly Hunk[], whole: MarkdownSource | null) => {
    const { guard, text } = textWith(hunks);
    const isFresh = hunks.some(
      ({ first, last, width }) =>
        width > 0 && first === 0 && last === units.length
    );
    let next = whole && { ...whole, style: source.style };
    if (!next) {
      const cut = { gaps: [] as string[], units: [] as SourceUnit[] };
      let above = guard + gaps[0];
      let unit = 0;
      const put = (u: SourceUnit, g: string) => {
        cut.gaps.push(above);
        cut.units.push(u);
        above = g;
      };
      for (const h of [...hunks, null]) {
        for (; unit < (h?.first ?? units.length); unit += 1) {
          put(units[unit], gaps[unit + 1]);
        }
        const hunkCut = h?.cut;
        if (!hunkCut) continue;
        above = (h.first > 0 ? '' : guard) + hunkCut.gaps[0];
        hunkCut.units.forEach((u, i) => put(u, hunkCut.gaps[i + 1]));
        unit = h.last;
      }
      cut.gaps.push(above);
      next = {
        ...source,
        ...cut,
        nextOffset,
        settled: settled + cut.units.length - units.length,
        text,
      };
    }
    const diags = new MarkdownDiagnostics();
    const readRoots = new Set<RootKey>();
    for (const {
      written: { news },
    } of hunks) {
      for (const r of news.readRoots) readRoots.add(r);
      news.diagnostics.all().forEach(diags.report);
      for (const l of news.missingNotes) {
        if (!next.refs.links.has(normalizeLabel(`^${l}`))) {
          reportMissingNote(l, diags.report);
        }
      }
    }
    let preserved = blocks.length;
    for (const h of hunks) {
      const textsOf = ({ ranges, text: t }: SourceUnit) =>
        ranges.map(([s, e]) => t.slice(s, e));
      const olds = new Set(
        [...unitsIn(h), ...h.written.moved].flatMap(textsOf)
      );
      preserved -=
        h.to -
        h.from -
        Math.min(
          (h.cut?.units ?? []).flatMap(textsOf).filter((t) => olds.has(t))
            .length,
          h.to - h.from
        );
    }
    return {
      diagnostics: reportMetadataDiagnostics(
        document,
        readRoots,
        omitted,
        policy.lossPolicy,
        diags,
        initialDiagnostics
      ),
      isFresh,
      preserved: isFresh ? 0 : preserved,
      source: next,
      text,
    };
  };

  const initialStretches = findStretches(units, blocks);
  if (initialStretches.length === 0 && source.text.trim()) {
    return finish([], null);
  }
  if (!source.text.slice(source.front.length).trim() || blocks.length === 0) {
    return writeFresh();
  }

  let todo: Stretch[] = initialStretches.reverse();
  let done: Hunk[] = [];
  for (let reads = 0; reads < MOST_READS; reads += 1) {
    for (let stretch = todo.pop(); stretch; stretch = todo.pop()) {
      const above = done.at(-1);
      const below = todo.at(-1);
      const other =
        above && stretch.first <= above.last
          ? done.pop()
          : below && below.first <= stretch.last
            ? todo.pop()
            : undefined;
      if (other) {
        todo.push({
          first: Math.min(stretch.first, other.first),
          from: Math.min(stretch.from, other.from),
          last: Math.max(stretch.last, other.last),
          manner: 'merged',
          to: Math.max(stretch.to, other.to),
          width: Math.max(stretch.width, other.width) as 0 | 1 | 2,
        });
        continue;
      }
      if (isHunk(stretch)) {
        done.push(stretch);
        continue;
      }
      const written = stretch.written ?? write(stretch);
      if (written.news.diagnostics.failure()) return writeFresh();
      const hunk = solve(stretch, written);
      if (hunk) done.push(hunk);
      else {
        const next = goOn({ ...stretch, written });
        if (!next) return writeFresh();
        todo.push(next);
      }
    }
    if (
      done.every(({ cut }) => cut !== null) &&
      done.reduce(
        (s, h) => s + (h.cut?.units.length ?? 0),
        units.length - done.reduce((s, h) => s + (h.last - h.first), 0)
      ) > 0
    ) {
      return finish(done, null);
    }
    const { checked, whole, wrong } = confirm(done);
    if (whole && wrong.length === 0) return finish(checked, whole);
    isLocal = false;
    todo = [];
    for (const item of [
      ...checked.map((h) => ({ ...h, cut: null })),
      ...wrong.map((w) => (isHunk(w) ? goOn(w) : w)),
    ]) {
      if (!item) return writeFresh();
      todo.push(item);
    }
    todo.sort((a, b) => b.first - a.first || b.last - a.last);
    done = [];
  }
  return writeFresh();
};
