import type { AIEdit } from './types';

/** A page or a web address that a reply is based on. */
export type GroundedCitation = Readonly<{
  blockId?: string;
  kind: 'page' | 'web';
  pageId: string;
  snippet?: string;
  title: string;
  url?: string;
}>;
type SourceBlock = Readonly<{ id: string; markdown: string }>;
type Source = Readonly<{
  blocks?: readonly SourceBlock[] | undefined;
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
}>;

const SNIPPET = 180;
const MAX_TITLE = 120;

// ---- Markdown as plain text

/** A fence up to its end or that of the text, or code in a line. */
const CODE =
  /(?<![^\n]) {0,3}(`{3,}(?!.*`)|~{3,})[\s\S]*?(?:\n {0,3}\1[`~]*[ \t\r]*(?![^\n])|$)|(?<![\\`])(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/g;
/** The text between code, and each second time the code. */
function splitCode(text: string): string[] {
  const parts: string[] = [];
  let end = 0;
  for (const { 0: code, index } of text.matchAll(CODE)) {
    parts.push(text.slice(end, index), code);
    end = index + code.length;
  }
  return [...parts, text.slice(end)];
}
const codeIn = (part: string): string =>
  /^ {0,3}(?:`{3}|~{3})/.test(part)
    ? ` ${part.replace(/^.*\n?/, '').replace(/\n? {0,3}(?:`{3,}|~{3,})[ \t\r]*$/, '')} `
    : part.replace(/^`+ ?/, '').replace(/ ?`+$/, '');

// Private characters hold the place of text that must not be read as Markdown again.
const HELD = /\uE000(\d+)\uE001/g;
const GAP = '\uE002';
const ESCAPED = 0xe1_00;
/** Those characters, and the space without room that an empty paragraph is written as. */
const UNSEEN = /[\u200B\uE000-\uE17F]/g;

const ATTRIBUTES = String.raw`(?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>]+))?)*`;
/** A tag, but not a type such as `Array<string>` or `Map<Key, Value>`. */
const TAG = new RegExp(
  String.raw`<(\/?)(?!(?:any|boolean|never|number|object|string|unknown|void)\s*>)([a-z][\w-]*)(${ATTRIBUTES})\s*(\/?)>`,
  'g'
);
const LABEL =
  /\s(?:name|prompt|text|title|value)\s*=\s*(?:"([^"]*)"|'([^']*)')/;
/** A tag at the end that the text was cut in. */
const CUT_TAG = /<[a-z][\w-]*\s[^<>]*$/;
const CUT_LABEL = /\s(?:name|prompt|text|title|value)\s*=\s*["']([^"']*)/;
const INLINE = /^(?:a|b|code|del|em|i|ins|kbd|mark|s|span|strong|sub|sup|u)$/;
/** Takes the tags away. One without content leaves its label, such as the name of a file. */
function withoutTags(source: string): string {
  const text = source.replace(CUT_TAG, (tag) => CUT_LABEL.exec(tag)?.[1] ?? '');
  const open: Array<Readonly<{ at: number; label: string; name: string }>> = [];
  let out = '';
  let end = 0;
  const close = (from: number) => {
    for (const { at, label } of open.splice(from).reverse()) {
      if (label && !/\S/.test(out.slice(at))) out += label;
    }
  };
  for (const match of text.matchAll(TAG)) {
    const [tag, isEnd, name, rest, isEmpty] = match;
    out += text.slice(end, match.index);
    end = match.index + tag.length;
    const [, a, b] = LABEL.exec(rest) ?? [];
    const label = a ?? b ?? '';
    if (isEnd) {
      const at = open.findLastIndex((each) => each.name === name);
      if (at !== -1) close(at);
    } else if (isEmpty) out += label;
    else open.push({ at: out.length, label, name });
    if (!INLINE.test(name) && !(isEmpty && label)) out += ' ';
  }
  out += text.slice(end);
  close(0);
  return out;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
};
const decode = (text: string): string =>
  text.replace(
    /&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi,
    (raw: string, hex?: string, decimal?: string, name = '') => {
      if (name) return ENTITIES[name] ?? raw;
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : raw;
    }
  );

/** A rule, the line under a table head, or where a link goes. */
const isLayout = (line: string): boolean =>
  /^[\s:|-]+$/.test(line) ||
  /^[ \t]*([*_])(?:[ \t]*\1){2,}[ \t\r]*$/.test(line) ||
  /^[ \t]*\[[^\]\n]{1,999}\]:[ \t]*\S/.test(line);
const PREFIX =
  /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)]|#{1,6})(?=[ \t])))*(?:[ \t]+\[[ xX]\](?=[ \t]))?/;
const LINK =
  /!?\[((?:[^\\[\]]|\[[^[\]]*\])*)\]\([ \t]*(?:<[^>\n]*>|(?:[^\s()<>]|\((?:[^\s()]|\([^\s()]*\))*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE = /!?\[([^[\]\n]+)\]\[[^[\]\n]*\]/g;
const WIKILINK = /\[\[(?:[^[\]|\n]*\|)?([^[\]|\n]+)\]\]/g;
const MARKS =
  /(\*{1,3}|~~|==)(?=\S)([^\n]{1,999}?)(?<=\S)\1|(?<![\p{L}\p{N}_])(_{1,3})(?=\S)([^\n]{1,999}?)(?<=\S)\3(?![\p{L}\p{N}_])/gu;
const LEVELS = 3;

/** What Markdown says, on one line and without its signs. */
function plainText(markdown: string): string {
  const codes: string[] = [];
  const text = splitCode(markdown.replace(UNSEEN, ''))
    .map((part, i) =>
      i % 2
        ? `\uE000${codes.push(codeIn(part)) - 1}\uE001${GAP}`
        : part.replace(/\\([!-/:-@[-`{-~])/g, (_, sign: string) =>
            String.fromCodePoint(ESCAPED + sign.charCodeAt(0))
          )
    )
    .join('');
  let out = withoutTags(text)
    .split('\n')
    .flatMap((line) => {
      if (isLayout(line)) return [];
      const own = line.replace(PREFIX, '').replace(/\\\r?$/, '');
      return /^\s*\|/.test(own) ? own.replaceAll('|', ' ') : own;
    })
    .join('\n')
    .replace(LINK, `$1${GAP}`)
    .replace(REFERENCE, `$1${GAP}`)
    .replace(WIKILINK, '$1');
  for (let level = 0; level < LEVELS; level += 1) {
    out = out.replace(MARKS, '$2$4');
  }
  return decode(out)
    .replace(/\uE002(?=[\p{L}\p{N}\uE000])/gu, ' ')
    .replaceAll(GAP, '')
    .replace(HELD, (_, i: string) => codes[Number(i)])
    .replace(/[\uE121-\uE17E]/g, (sign) =>
      String.fromCodePoint(sign.charCodeAt(0) - ESCAPED)
    )
    .replace(/\s+/g, ' ')
    .trim();
}
const clip = (text: string, max: number): string =>
  text.length > max
    ? `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
    : text;
/** What a page says at the start, as plain text of at most 180 characters. Undefined when it says nothing. */
export function citationSnippet(
  markdown: string | readonly string[] | undefined,
  maxChars = SNIPPET
): string | undefined {
  const parts = typeof markdown === 'string' ? [markdown] : (markdown ?? []);
  let text = '';
  for (const part of parts) {
    text = `${text} ${plainText(part)}`.trim();
    if (text.length > maxChars) break;
  }
  return text ? clip(text, maxChars) : undefined;
}

// ---- whether a reply is about a source

/** Text for a comparison that looks at neither case nor space. */
export const normalizeMatchText = (value: string): string =>
  value.toLowerCase().replaceAll(/\s+/g, ' ').trim();
/** Whether a reply names a source, by its id or by a title that says something. */
export function textMentionsTitleOrId(
  text: string,
  id: string,
  title: string
): boolean {
  if (id.length >= 4 && text.includes(id)) return true;
  const name = normalizeMatchText(title);
  return (
    name.length >= 3 &&
    name !== 'untitled' &&
    normalizeMatchText(text).includes(name)
  );
}
const COMMON =
  /^(?:about|after|before|could|from|have|into|page|should|that|their|there|these|this|what|when|where|which|with|would)$/;
const wordsOf = (text: string, size: number): Set<string> =>
  new Set(
    normalizeMatchText(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= size && !COMMON.test(word))
  );
const inCommon = (a: ReadonlySet<string>, b: ReadonlySet<string>): number =>
  [...a].filter((word) => b.has(word)).length;
/** Whether a reply has at least two of the longer words of a page. */
export function textReflectsBlocks(
  text: string,
  blocks: ReadonlyArray<Readonly<{ markdown: string }>>
): boolean {
  const page = blocks.map(({ markdown }) => plainText(markdown)).join(' ');
  return inCommon(wordsOf(text, 5), wordsOf(page, 5)) > 1;
}

// ---- markers

const MARKER = /(?<!\\)\[([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)\](?!\()/g;
const DEFINITION = /^[ \t]{0,3}\[([1-9]\d{0,2})\]:/gm;
const numbersIn = (group: string): number[] => group.split(',').map(Number);

/** Text with its `[n]` markers, but not those in code or those that name a link. */
function markersOf(text: string) {
  const parts = splitCode(text);
  const links = new Set(
    parts.flatMap((part, i) =>
      i % 2 ? [] : [...part.matchAll(DEFINITION)].map(([, n]) => Number(n))
    )
  );
  const isLink = (numbers: readonly number[]) =>
    numbers.some((each) => links.has(each));
  return {
    /** Each number, with the sentence that it is in. */
    *read(): Generator<readonly [number: number, sentence: string]> {
      for (const [i, part] of parts.entries()) {
        if (i % 2) continue;
        for (const sentence of part.split(/(?<=[.!?])\s+|\n+/)) {
          for (const [, group] of sentence.matchAll(MARKER)) {
            const numbers = numbersIn(group);
            if (isLink(numbers)) continue;
            for (const each of numbers) yield [each, sentence];
          }
        }
      }
    },
    /** Gives the markers other numbers. One that is left without any goes away, with a space next to it. */
    write(renumber: (number: number) => number | undefined): string {
      const inPart = (part: string) => {
        let out = '';
        let end = 0;
        for (const match of part.matchAll(MARKER)) {
          const [marker, group] = match;
          out += part.slice(end, match.index);
          end = match.index + marker.length;
          const numbers = numbersIn(group);
          const next = new Set(numbers.flatMap((each) => renumber(each) ?? []));
          if (isLink(numbers)) out += marker;
          else if (next.size) out += [...next].map((n) => `[${n}]`).join('');
          else {
            const [space] = /^[ \t]*/.exec(part.slice(end)) ?? [''];
            const isLineStart =
              /(?:^|\n)[ \t]*(?:(?:[-*+>]|\d+[.)])[ \t]+)?$/.test(out);
            const isBeforeEnd = /^(?:[\n\r.,;:!?)\]}'"*_~]|$)/.test(
              part.slice(end + space.length)
            );
            if (isLineStart) end += space.length;
            else if (/[ \t]$/.test(out)) {
              if (isBeforeEnd) out = out.trimEnd();
              end += space.length;
            }
          }
        }
        return out + part.slice(end);
      };
      return parts.map((part, i) => (i % 2 ? part : inPart(part))).join('');
    },
  };
}
/** Changes what an edit writes. In a block of code, `[1]` is no marker. */
function withText(
  edit: AIEdit,
  codeBlocks: ReadonlySet<string> | undefined,
  change: (text: string) => string
): AIEdit {
  if (edit.mode === 'delete') return edit;
  const isInside =
    edit.mode !== 'insert_after' && edit.mode !== 'insert_before';
  if (isInside && codeBlocks?.has(edit.blockId)) return edit;
  if (edit.mode === 'text') return { ...edit, text: change(edit.text) };
  return edit.markdown === undefined
    ? edit
    : { ...edit, markdown: change(edit.markdown) };
}

// ---- sources

/** What a source says about the sentences that cite it. */
function resolve(
  { blocks = [], citation }: Source,
  context: string
): GroundedCitation {
  if (citation.kind === 'web') return citation;
  const words = wordsOf(context, 4);
  let best: Readonly<{ id: string; score: number; text: string }> | undefined;
  for (const { id, markdown } of blocks) {
    const text = plainText(markdown);
    const score = inCommon(wordsOf(text, 4), words);
    if (score > (best?.score ?? 0)) best = { id, score, text };
  }
  const { snippet: own, ...rest } = citation;
  if (best) {
    return { ...rest, blockId: best.id, snippet: clip(best.text, SNIPPET) };
  }
  const snippet =
    own ?? citationSnippet(blocks.map(({ markdown }) => markdown));
  return snippet ? { ...rest, snippet } : rest;
}
/** Which one of two citations to keep when they are of the same page. Null when they are not. */
function sameSource(
  a: GroundedCitation,
  b: GroundedCitation
): GroundedCitation | null {
  const title = normalizeMatchText(a.title);
  const arePages = a.kind === 'page' && b.kind === 'page';
  if (!arePages || !title || title !== normalizeMatchText(b.title)) return null;
  const [x, y] = [a, b].map(({ snippet = '' }) =>
    normalizeMatchText(snippet.replace(/(?:\.{3}|…)+$/, ''))
  );
  if (x === y) return b.blockId && !a.blockId ? b : a;
  if (x.startsWith(y)) return a;
  return y.startsWith(x) ? b : null;
}

/** The sources of one reply. */
export interface CitationSources {
  /** Gives a source its number. The same page keeps the one that it has. */
  add(
    citation: GroundedCitation,
    options?: Readonly<{
      /** What the page says, to find the block that a sentence is about. */
      blocks?: readonly SourceBlock[];
      /** Whether the reply is based on it, also without a marker. */
      grounded?: boolean;
    }>
  ): number;
  /** Numbers the sources that a reply uses from 1. Markers of nothing go away, and so do all those in edits. */
  finalize(
    text: string,
    options?: Readonly<{
      edits?: readonly AIEdit[];
      /** Blocks of code, where `[1]` is no marker. */
      skipEditBlockIds?: ReadonlySet<string>;
    }>
  ): Readonly<{
    citations: GroundedCitation[];
    edits: readonly AIEdit[];
    text: string;
  }>;
  ground(pageId: string): void;
  isGrounded(pageId: string): boolean;
  /** The list for the model, with the number of each source. */
  prompt(): string;
  /** Takes the markers out of edits that are made before the reply ends. What they cite counts as used. */
  sanitizeEdits(
    edits: readonly AIEdit[],
    options?: Readonly<{ skipBlockIds?: ReadonlySet<string> }>
  ): readonly AIEdit[];
  values(): readonly Source[];
}

/** Numbers what a model may cite, so that `[n]` in its reply can be told apart from a number that it made up. */
export function createCitationSources(): CitationSources {
  const sources = new Map<string, Source>();
  const byNumber = (number: number): Source | undefined =>
    [...sources.values()][number - 1];
  const ground = (pageId: string) => {
    const source = sources.get(pageId);
    if (source) sources.set(pageId, { ...source, grounded: true });
  };
  return {
    add(citation, { blocks, grounded = false } = {}) {
      const { pageId } = citation;
      const known = sources.get(pageId);
      const number = known?.number ?? sources.size + 1;
      const own =
        citation.kind === 'web'
          ? citation.snippet
          : citationSnippet(citation.snippet);
      const { snippet: _, ...rest } = { ...known?.citation, ...citation };
      const snippet = own ?? known?.citation.snippet;
      sources.set(pageId, {
        blocks: blocks ?? known?.blocks,
        citation: snippet === undefined ? rest : { ...rest, snippet },
        grounded: grounded || !!known?.grounded,
        number,
      });
      return number;
    },
    finalize(text, { edits = [], skipEditBlockIds } = {}) {
      const reply = markersOf(text);
      const cited = new Map<number, string[]>();
      const cite = (markers: ReturnType<typeof markersOf>) => {
        for (const [number, sentence] of markers.read()) {
          if (!byNumber(number)) continue;
          cited.set(number, [...(cited.get(number) ?? []), sentence]);
        }
      };
      cite(reply);
      const clean = edits.map((edit) =>
        withText(edit, skipEditBlockIds, (content) => {
          const markers = markersOf(content);
          cite(markers);
          return markers.write(() => undefined);
        })
      );
      for (const { grounded, number } of sources.values()) {
        if (grounded && !cited.has(number)) cited.set(number, [text]);
      }
      const citations: GroundedCitation[] = [];
      const numbers = new Map<number, number>();
      for (const [number, sentences] of cited) {
        const source = byNumber(number);
        if (!source) continue;
        const citation = resolve(source, sentences.join(' '));
        const at = citations.findIndex((each) => sameSource(each, citation));
        if (at === -1) citations.push(citation);
        else citations[at] = sameSource(citations[at], citation) ?? citation;
        numbers.set(number, at === -1 ? citations.length : at + 1);
      }
      return {
        citations,
        edits: clean,
        text: reply.write((number) => numbers.get(number)),
      };
    },
    ground,
    isGrounded: (pageId) => !!sources.get(pageId)?.grounded,
    prompt() {
      if (!sources.size) return '';
      const lines = [...sources.values()].map(({ citation, number }) => {
        const { kind, pageId, title, url = pageId } = citation;
        const name = JSON.stringify(title.slice(0, MAX_TITLE));
        const where = kind === 'web' ? url : `(id ${pageId})`;
        return `[${number}] ${kind} ${name} ${where}`;
      });
      return `<sources>\n${lines.join('\n')}\n</sources>`;
    },
    sanitizeEdits: (edits, { skipBlockIds } = {}) =>
      edits.map((edit) =>
        withText(edit, skipBlockIds, (content) => {
          const markers = markersOf(content);
          for (const [number] of markers.read()) {
            const source = byNumber(number);
            if (source) ground(source.citation.pageId);
          }
          return markers.write(() => undefined);
        })
      ),
    values: () => [...sources.values()],
  };
}
