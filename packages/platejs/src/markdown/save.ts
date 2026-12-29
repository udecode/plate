import { type Descendant, type RootKey, sameValue } from '../core';
import { MarkdownDiagnostics } from './diagnostics';
import { BYTE_ORDER_MARK, MARKDOWN_FRONTMATTER_KEY } from './frontmatter';
import { parseBlocks } from './grammar/blocks';
import { normalizeLabel, references, type References } from './grammar/text';
import { align, applyChange, type Manner } from './merge';
import { getMarkdownParser } from './parser';
import type { MarkdownRuntime } from './runtime';
import {
  type MarkdownFrontmatterOmitted,
  readsAsMarkdownFrontmatter,
  reportDocumentMetadataDiagnostics,
  reportMissingNote,
  serializeMarkdownWithRuntime,
  writeMarkdownBlocks,
  writeStoredMarkdownFrontmatter,
  type WrittenBlocks,
} from './serialize';
import {
  areSameBlocks,
  contentOf,
  createListPairs,
  isSameContent,
  type MarkdownSource,
  readMarkdownSource,
  readSourcePart,
  type SourceCut,
  type SourceUnit,
} from './source';
import { type MarkdownStyle, styleOf } from './style';
import type {
  EditorDocumentValue,
  MarkdownDiagnostic,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
} from './types';

type SaveOptions = Readonly<{
  initialDiagnostics?: readonly MarkdownDiagnostic[];
  /** The memo of an earlier save of the same source with the same options. */
  memo?: SaveMemo;
  /** How the output is read back. */
  parsePolicy: MarkdownParsePolicy;
  policy: MarkdownSerializePolicy;
}>;

type SaveResult = Readonly<{
  diagnostics: MarkdownDiagnostics;
  /** Whether every block was written again. */
  isFresh: boolean;
  memo: SaveMemo;
  /** How many blocks kept their bytes. */
  preserved: number;
  /** The source of `text`, or null when it cannot be read back. */
  source: MarkdownSource | null;
  text: string;
}>;

/** What the writer makes of a stretch. */
type Written = Readonly<{
  /** Its text for the old blocks. */
  base: string;
  /** Its text for the new blocks, with the bytes of units that moved here. */
  mixed: string;
  moved: readonly SourceUnit[];
  news: WrittenBlocks;
}>;

/** Units from `first` up to `last`, which became the blocks from `from` up to `to`. */
type Stretch = Readonly<{
  first: number;
  from: number;
  last: number;
  manner: Manner;
  to: number;
  /** What it has: its own units, the units beside them as well, or every unit. */
  width: 0 | 1 | 2;
  written?: Written;
}>;

/** A stretch with its new text, from the gap above it to the gap below it. */
type Hunk = Stretch &
  Readonly<{
    /** The new text in pieces, or null when only the whole output can tell. */
    cut: SourceCut | null;
    written: Written;
    zone: string;
  }>;

/** What a save wrote, by the first unit of each stretch, for the next save. */
export type SaveMemo = Readonly<{
  hunks: ReadonlyMap<number, Hunk & Readonly<{ nodes: readonly Descendant[] }>>;
  /** Behind all offsets that a list id in `hunks` was made from. */
  nextOffset: number;
}>;

const NO_MEMO: SaveMemo = { hunks: new Map(), nextOffset: 0 };

const isHunk = (stretch: Stretch): stretch is Hunk => 'zone' in stretch;

const isAnyLossy = (units: readonly SourceUnit[]): boolean =>
  units.some(({ isLossy }) => isLossy);

/** Whether the text of a stretch depends on its own blocks alone. */
const standsAlone = (
  { cut, written: { moved, news } }: Hunk,
  nodes: readonly Descendant[]
): boolean =>
  !!cut &&
  moved.length === 0 &&
  news.readRoots.size === 0 &&
  news.diagnostics.all().length === 0 &&
  !nodes.some((node) => (node as ListBlock).listType === 'numbered');

const BLANK_LINES = /^(?:[ \t]*(?:\r\n?|\n))*/;
/** How often the whole output is read before it is written fresh. */
const MOST_READS = 9;

const unixText = (text: string): string => text.replace(/\r\n?/g, '\n');

const withoutMark = (text: string): string =>
  text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;

type ListBlock = Readonly<{
  indent?: unknown;
  listId?: unknown;
  listType?: unknown;
}>;

const isDeep = ({ indent }: ListBlock): boolean =>
  typeof indent === 'number' && indent > 1;

/** Whether a writer puts a block into the list of the block above it. */
const isJoined = (above?: Descendant, block?: Descendant): boolean => {
  if (!above || !block) return false;
  const upper = above as ListBlock;
  const lower = block as ListBlock;

  return (
    (!!upper.listType || isDeep(upper)) &&
    (isDeep(lower) || (!!lower.listType && lower.listId === upper.listId))
  );
};

/** Finds the units that a document keeps, and returns what stands between them. */
const findStretches = (
  units: readonly SourceUnit[],
  blocks: readonly Descendant[]
): Stretch[] => {
  const olds = units.flatMap((unit) => unit.blocks);
  const found = align(
    olds.map((block) => contentOf(block).plain),
    blocks.map((block) => contentOf(block).plain)
  );
  const lists = createListPairs();
  const unitAt = new Map<number, number>();
  const stretches: Stretch[] = [];
  let first = 0;
  let from = 0;
  let at = 0;
  /** Whether no list joins the blocks on both sides of a place, unless it did before. */
  const isApart = (place: number): boolean =>
    !isJoined(blocks[place - 1], blocks[place]) ||
    (found[place - 1] >= 0 &&
      found[place - 1] + 1 === found[place] &&
      isJoined(olds[found[place - 1]], olds[found[place]]));
  const add = (last: number, to: number) => {
    if (last > first || to > from) {
      stretches.push({ first, from, last, manner: 'merged', to, width: 0 });
    }
  };

  for (const [index, unit] of units.entries()) {
    unitAt.set(at, index);
    at += unit.blocks.length;
  }
  at = 0;
  while (at < blocks.length) {
    const start = at;
    const index = unitAt.get(found[start]);
    const own = index === undefined ? [] : units[index].blocks;

    if (
      index !== undefined &&
      isApart(start) &&
      isApart(start + own.length) &&
      own.every((block, i) => {
        const next = blocks[start + i];

        return (
          found[start + i] === found[start] + i &&
          isSameContent(block, next) &&
          lists.fit(block, next)
        );
      })
    ) {
      add(index, start);
      at += own.length;
      first = index + 1;
      from = at;
    } else {
      lists.block(blocks[start]);
      at += 1;
    }
  }
  add(units.length, blocks.length);

  return stretches;
};

/** Where the text of each unit starts. */
const startsOf = ({ front, gaps, units }: MarkdownSource): number[] => {
  let at = front.length;

  return units.map(({ text }, index) => {
    const start = at + gaps[index].length;

    at = start + text.length;

    return start;
  });
};

/** Gives a source the front matter of a document. */
const adoptFrontmatter = (
  source: MarkdownSource,
  document: EditorDocumentValue
): Readonly<{
  omitted: MarkdownFrontmatterOmitted['reason'] | null;
  source: MarkdownSource;
}> => {
  const frontmatter = document.meta?.[MARKDOWN_FRONTMATTER_KEY];

  if (sameValue(frontmatter, source.frontmatter)) {
    return { omitted: null, source };
  }
  const { newline, text } = source;
  const written = writeStoredMarkdownFrontmatter(document);
  const block = written && 'block' in written ? written.block : '';
  const mark = text.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : '';
  const front = mark + block.replaceAll('\n', newline);
  const [top, ...gaps] = source.gaps;
  const had = source.frontmatter !== undefined;
  const gap = block
    ? (had || /^[ \t]*[\r\n]/.test(top) ? '' : newline) + top
    : top.replace(had ? BLANK_LINES : '', '');

  return {
    omitted: written && 'reason' in written ? written.reason : null,
    source: {
      ...source,
      front,
      frontmatter: block ? frontmatter : undefined,
      gaps: [gap, ...gaps],
      text: front + gap + text.slice(source.front.length + top.length),
    },
  };
};

/**
 * Writes a document into the source it came from. Text that the document did not
 * change keeps its bytes, and every changed stretch is read back before it counts.
 */
export const saveMarkdownSource = (
  runtime: MarkdownRuntime,
  saved: MarkdownSource,
  document: EditorDocumentValue,
  { initialDiagnostics = [], memo = NO_MEMO, parsePolicy, policy }: SaveOptions
): SaveResult => {
  const { omitted, source } = adoptFrontmatter(saved, document);
  const { gaps, newline, refs, settled, units } = source;
  const { children: blocks } = document;
  const parser = getMarkdownParser(runtime);
  const starts = startsOf(source);
  const oldDocument = { children: units.flatMap((unit) => unit.blocks) };
  /** How many blocks stand above each unit. */
  const counts = [0];
  const previous = source === saved ? memo : NO_MEMO;
  let nextOffset = Math.max(source.nextOffset, previous.nextOffset);
  let byContent: Map<string, number[]> | undefined;
  /** Whether a part of the output reads alone as it does in the whole. */
  let isLocal = true;

  for (const [index, unit] of units.entries()) {
    counts.push(counts[index] + unit.blocks.length);
  }

  const withStyle = (style?: MarkdownStyle): MarkdownSerializePolicy => {
    const { bulletOther, ...options } = {
      ...source.style,
      ...(policy.remarkStringifyOptions ??
        runtime.options.remarkStringifyOptions),
      ...style,
    };

    return {
      ...policy,
      remarkStringifyOptions: {
        ...options,
        ...(bulletOther && bulletOther !== options.bullet
          ? { bulletOther }
          : {}),
      },
    };
  };
  const readPart = (text: string, goesOn: boolean, known: References) => {
    const offset = nextOffset;

    nextOffset += text.length + 1;

    return readSourcePart(runtime, text, parsePolicy, {
      goesOn,
      offset,
      refs: known,
    });
  };
  const unitsIn = ({ first, last }: Stretch) => units.slice(first, last);
  const piecesOf = ({ first, last }: Stretch): string[] => [
    gaps[first],
    ...units
      .slice(first, last)
      .flatMap(({ text }, index) => [text, gaps[first + index + 1]]),
  ];

  /** The first unit elsewhere in the source that reads as the blocks from \`at\` on. */
  const findMoved = (
    { first, last, to }: Stretch,
    at: number
  ): SourceUnit | undefined => {
    if (!byContent) {
      byContent = new Map();
      for (const [index, unit] of units.entries()) {
        const { plain } = contentOf(unit.blocks[0]);
        const same = byContent.get(plain) ?? [];

        if (same.length < 8) same.push(index);
        byContent.set(plain, same);
      }
    }
    const index = byContent.get(contentOf(blocks[at]).plain)?.find((unit) => {
      const own = units[unit].blocks;
      const end = at + own.length;

      return (
        (unit < first || unit >= last) &&
        end <= to &&
        areSameBlocks(own, blocks.slice(at, end)) &&
        !isJoined(blocks[at - 1], blocks[at]) &&
        !isJoined(blocks[end - 1], blocks[end])
      );
    });

    return index === undefined ? undefined : units[index];
  };
  const write = (stretch: Stretch): Written => {
    const { first, from, last, to } = stretch;
    const old = units.slice(first, last).map(({ text }) => text);
    const oldText = old.join(newline + newline);
    const options = withStyle(
      oldText ? styleOf(parser.read(oldText), oldText) : undefined
    );
    const writeNew = (start: number, end: number) =>
      writeMarkdownBlocks(
        runtime,
        document,
        blocks.slice(start, end),
        start,
        options
      );
    const news = writeNew(from, to);
    const moved: SourceUnit[] = [];
    const parts: string[] = [];
    let start = from;
    let at = from;

    while (at < to) {
      const unit = findMoved(stretch, at);

      if (!unit) {
        at += 1;
        continue;
      }
      if (at > start) parts.push(writeNew(start, at).text);
      parts.push(unit.text);
      moved.push(unit);
      at += unit.blocks.length;
      start = at;
    }
    if (moved.length > 0 && start < to) parts.push(writeNew(start, to).text);

    return {
      base: unixText(
        writeMarkdownBlocks(
          runtime,
          oldDocument,
          oldDocument.children.slice(counts[first], counts[last]),
          counts[first],
          { ...options, lossPolicy: 'allow' }
        ).text
      ),
      mixed: unixText(
        moved.length > 0
          ? parts.map((part) => part.replace(/[\r\n]+$/, '')).join('\n\n')
          : news.text
      ),
      moved,
      news: { ...news, text: unixText(news.text) },
    };
  };

  /** Whether new text says what the document says, as far as Markdown can. */
  const isRight = (
    stretch: Stretch,
    { news }: Written,
    found: readonly SourceUnit[],
    known: References
  ): boolean => {
    const read = found.flatMap((unit) => unit.blocks);
    const isSame = areSameBlocks(read, blocks.slice(stretch.from, stretch.to));
    // A heading that slides into the item above it says so only through a loss.
    const isLossy = isAnyLossy(found) && !isAnyLossy(unitsIn(stretch));

    if (isSame && !isLossy) return true;
    // Markdown cannot hold all of it, so the text of the writer is the measure.
    const own = readPart(news.text, false, known);

    return (
      !!own &&
      (!isLossy || isAnyLossy(own.units)) &&
      areSameBlocks(
        own.units.flatMap((unit) => unit.blocks),
        read
      )
    );
  };
  /** Whether two texts define the same, so no text elsewhere changes its meaning. */
  const isSameDefined = (before: string, after: string): boolean => {
    const [a, b] = [before, after].map((text) => {
      const own = references();

      if (text.includes(']:')) {
        parseBlocks(text, parser.syntax, { refs: own });
      }

      return [[...own.links], [...own.notes]];
    });

    return sameValue(a, b);
  };
  const isUnit = (unit: SourceUnit | undefined, other: SourceUnit): boolean =>
    unit?.text === other.text && areSameBlocks(unit.blocks, other.blocks);
  /** Whether text goes on behind a unit. */
  const isAbove = (at: number): boolean =>
    at + 1 < units.length || gaps[at + 1] !== '';
  const readsAlone = (at: number): boolean => {
    if (at < 0 || at >= units.length) return true;
    const unit = units[at];
    const alone = readPart(unit.text, isAbove(at), refs)?.units;

    return alone?.length === 1 && isUnit(alone[0], unit);
  };

  /** Writes a stretch in its way, or returns null when that reads wrong. */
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

  /** The next way to write a stretch, or null when there is none. */
  const goOn = (stretch: Stretch): Stretch | null => {
    const { first, from, last, manner, to, width, written } = stretch;
    const same = { first, from, last, to, width, written };

    if (manner === 'merged') return { ...same, manner: 'plain' };
    if (
      manner === 'plain' &&
      gaps.slice(first + 1, last).some((gap) => gap.trim())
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
  /** The new text, with a blank line on top when its start would read as no text. */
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
    const isMisread =
      (source.front === '' && body.startsWith(BYTE_ORDER_MARK)) ||
      (source.frontmatter === undefined &&
        readsAsMarkdownFrontmatter(runtime, source.front + body));
    const guard = isMisread ? newline : '';

    return { guard, text: source.front + guard + body };
  };

  /** Reads the whole output, and returns what reads wrong in it. */
  const confirm = (
    hunks: readonly Hunk[]
  ): Readonly<{
    checked: readonly Hunk[];
    whole: MarkdownSource | null;
    wrong: readonly Stretch[];
  }> => {
    const { guard, text } = textWith(hunks);
    const { source: whole } = readMarkdownSource(runtime, text, parsePolicy);

    if (!whole) return { checked: [], whole, wrong: hunks };
    const places = startsOf(whole);
    const checked: Hunk[] = [];
    const wrong: Stretch[] = [];
    let shift = guard.length;
    let next = 0;
    let unit = 0;
    let block = 0;
    const takeUntil = (end: number): SourceUnit[] => {
      const start = next;

      while (next < places.length && places[next] < end) next += 1;

      return whole.units.slice(start, next);
    };
    const checkKept = (last: number) => {
      for (; unit < last; unit += 1) {
        const own = units[unit];
        const place = starts[unit] + shift;
        const isHere = places[next] === place;
        const found = takeUntil(place + Math.max(1, own.text.length));
        const to = block + own.blocks.length;

        if (!isHere || found.length !== 1 || !isUnit(found[0], own)) {
          // Its own text reads as something else now, so the writer has to help.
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
      const { first, last, to, written, zone } = hunk;

      checkKept(first);
      const before = piecesOf(hunk).join('').length;
      const start =
        (first > 0
          ? starts[first - 1] + units[first - 1].text.length
          : source.front.length) + shift;
      const found = takeUntil(start + zone.length);

      if (isRight(hunk, written, found, whole.refs)) {
        checked.push({ ...hunk, cut: { gaps: [], units: found } });
      } else wrong.push(hunk);
      shift += zone.length - before;
      unit = last;
      block = to;
    }
    checkKept(units.length);

    return { checked, whole, wrong };
  };

  const report = (hunks: readonly Hunk[], known: References) => {
    const diagnostics = new MarkdownDiagnostics();
    const readRoots = new Set<RootKey>();

    for (const { written } of hunks) {
      const { news } = written;

      for (const root of news.readRoots) readRoots.add(root);
      for (const diagnostic of news.diagnostics.all()) {
        diagnostics.report(diagnostic);
      }
      for (const label of news.missingNotes) {
        if (!known.links.has(normalizeLabel(`^${label}`))) {
          reportMissingNote(label, diagnostics.report);
        }
      }
    }

    return reportDocumentMetadataDiagnostics(
      document,
      readRoots,
      omitted,
      policy.lossPolicy,
      diagnostics,
      initialDiagnostics
    );
  };
  const countPreserved = (hunks: readonly Hunk[]): number => {
    let count = blocks.length;

    for (const hunk of hunks) {
      const textsOf = ({ ranges, text }: SourceUnit) =>
        ranges.map(([start, end]) => text.slice(start, end));
      const olds = new Set(
        [...unitsIn(hunk), ...hunk.written.moved].flatMap(textsOf)
      );
      const kept = (hunk.cut?.units ?? [])
        .flatMap(textsOf)
        .filter((text) => olds.has(text));

      count -= hunk.to - hunk.from - Math.min(kept.length, hunk.to - hunk.from);
    }

    return count;
  };
  const finish = (
    hunks: readonly Hunk[],
    whole: MarkdownSource | null
  ): SaveResult => {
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
      const put = (unitBelow: SourceUnit, gap: string) => {
        cut.gaps.push(above);
        cut.units.push(unitBelow);
        above = gap;
      };

      for (const hunk of [...hunks, null]) {
        for (; unit < (hunk?.first ?? units.length); unit += 1) {
          put(units[unit], gaps[unit + 1]);
        }
        if (!hunk?.cut) continue;
        above = (hunk.first > 0 ? '' : guard) + hunk.cut.gaps[0];
        for (const [index, own] of hunk.cut.units.entries()) {
          put(own, hunk.cut.gaps[index + 1]);
        }
        unit = hunk.last;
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

    return {
      diagnostics: report(hunks, next.refs),
      isFresh,
      memo:
        whole || source !== saved
          ? memo
          : {
              hunks: new Map(
                hunks
                  .map((hunk) => ({
                    ...hunk,
                    nodes: blocks.slice(hunk.from, hunk.to),
                  }))
                  .filter((hunk) => standsAlone(hunk, hunk.nodes))
                  .map((hunk) => [hunk.first, hunk])
              ),
              nextOffset,
            },
      preserved: isFresh ? 0 : countPreserved(hunks),
      source: next,
      text,
    };
  };
  const writeFresh = (): SaveResult => {
    const written = serializeMarkdownWithRuntime(
      runtime,
      document,
      withStyle(),
      initialDiagnostics,
      { skipAssertDocument: true }
    );
    const result = {
      diagnostics: new MarkdownDiagnostics(written.diagnostics),
      isFresh: true,
      memo,
      preserved: 0,
    };

    if (!written.ok) return { ...result, source: null, text: '' };
    const { frontmatter } = source;
    const stored = writeStoredMarkdownFrontmatter(document);
    const block = stored && 'block' in stored ? stored.block : '';
    const data = unixText(written.data);
    const body = source.front ? withoutMark(data).slice(block.length) : data;
    const space =
      body && frontmatter !== undefined
        ? (BLANK_LINES.exec(gaps[0])?.[0] ?? '')
        : '';
    const front =
      !body || frontmatter === undefined || /[\r\n]$/.test(source.front)
        ? source.front
        : source.front + newline;
    const text = front + space + body.replaceAll('\n', newline);

    return {
      ...result,
      source: readMarkdownSource(runtime, text, parsePolicy).source,
      text,
    };
  };

  if (!source.text.slice(source.front.length).trim() || blocks.length === 0) {
    return writeFresh();
  }
  /** The stretches to write, the first one at the end. */
  let todo: Stretch[] = findStretches(units, blocks).reverse();
  let done: Hunk[] = [];

  for (let reads = 0; reads < MOST_READS; reads += 1) {
    for (let stretch = todo.pop(); stretch; stretch = todo.pop()) {
      const above = done.at(-1);
      const below = todo.at(-1);
      let other: Stretch | undefined;

      if (above && stretch.first <= above.last) other = done.pop();
      else if (below && below.first <= stretch.last) other = todo.pop();
      if (other) {
        todo.push({
          first: Math.min(stretch.first, other.first),
          from: Math.min(stretch.from, other.from),
          last: Math.max(stretch.last, other.last),
          manner: 'merged',
          to: Math.max(stretch.to, other.to),
          width: stretch.width > other.width ? stretch.width : other.width,
        });
        continue;
      }
      if (isHunk(stretch)) {
        done.push(stretch);
        continue;
      }
      const same = previous.hunks.get(stretch.first);
      const { from, to } = stretch;

      if (
        isLocal &&
        same?.last === stretch.last &&
        same.nodes.length === to - from &&
        same.nodes.every((node, at) => node === blocks[from + at])
      ) {
        done.push({ ...same, from, to });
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
    if (done.every(({ cut }) => cut)) return finish(done, null);
    const { checked, whole, wrong } = confirm(done);

    if (whole && wrong.length === 0) return finish(checked, whole);
    const next = wrong.map((stretch) =>
      isHunk(stretch) ? goOn(stretch) : stretch
    );

    isLocal = false;
    todo = [];
    for (const stretch of [...checked, ...next]) {
      if (!stretch) return writeFresh();
      todo.push(stretch);
    }
    todo.sort((a, b) => b.first - a.first || b.last - a.last);
    done = [];
  }

  return writeFresh();
};
