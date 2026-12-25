import {
  blockAt,
  blockCount,
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  isEditorComposing,
  isElementNode,
  isTextNode,
  nodeText,
  type Path,
  pathCompare,
  pathEquals,
  pluginOptions,
  type Point,
  rangeIsCollapsed,
  selectionGet,
} from '../../core';
import { sanitizeUrl } from '../../core/render-spec';

/** Presentation mode for `BaseLiveMarkdownPlugin` and `LiveMarkdownPlugin`. */
export type LiveMarkdownMode = 'live' | 'read' | 'source';

/** Granularity controlling when Markdown syntax delimiters reveal in `'live'` mode. */
export type LiveMarkdownReveal = 'always' | 'line' | 'token';

/** Optional dialect toggles for `BaseLiveMarkdownPlugin`. */
export type LiveMarkdownSyntaxOptions = Readonly<{
  /** Enable `==highlight==` inline syntax. Defaults to `true`. */
  highlight?: boolean;
  /** Enable `$inline$` and `$$block$$` math syntax. Defaults to `true`. */
  math?: boolean;
  /** Enable `[[wikilink]]` and `[[target|alias]]` syntax. Defaults to `true`. */
  wikilink?: boolean;
}>;

/** Configuration options for `BaseLiveMarkdownPlugin` and `LiveMarkdownPlugin`. */
export type LiveMarkdownOptions = Readonly<{
  /** Enable Tab/Shift+Tab, InsertBreak, and Delete Markdown list/block commands. Defaults to `true`. */
  commands?: boolean;
  /** Initial view-local mode when a view mounts. Defaults to `'live'`. */
  defaultMode?: LiveMarkdownMode;
  /** Syntax reveal granularity in `'live'` mode. Defaults to `'token'`. */
  reveal?: LiveMarkdownReveal;
  /** Optional Markdown dialect toggles. */
  syntax?: LiveMarkdownSyntaxOptions;
}>;

/** View-scoped presentation state stored in `viewStore` for `LiveMarkdownPlugin`. */
export type LiveMarkdownViewState = Readonly<{
  mode: LiveMarkdownMode;
}>;

type ResolvedSyntax = Readonly<{
  highlight: boolean;
  math: boolean;
  wikilink: boolean;
}>;

export type ResolvedOptions = Readonly<{
  defaultMode: LiveMarkdownMode;
  optionsKey: string;
  reveal: LiveMarkdownReveal;
  syntax: ResolvedSyntax;
}>;

type TableAlign = 'center' | 'left' | 'right';

export type BlockParserState = Readonly<{
  fenceChar: '`' | '~' | '';
  fenceLang: string;
  fenceLen: number;
  inFence: boolean;
  inMathBlock: boolean;
  inTable: boolean;
  tableAligns: readonly TableAlign[];
}>;

type LineSlice = Readonly<{
  end: number;
  start: number;
  text: string;
}>;

type DelimiterPiece = Readonly<{
  end: number;
  kind: 'hide' | 'list-bullet' | 'task-marker';
  start: number;
  tablePipe?: 'end' | 'inner' | 'start';
  taskBracketOffset?: number;
  taskChecked?: boolean;
}>;

type MarkPiece = Readonly<{
  attrs: Readonly<Record<string, string>>;
  end: number;
  start: number;
}>;

type EmptyCellWidget = Readonly<{
  align?: TableAlign;
  at: number;
  cellKey: string;
}>;

export type RevealToken = Readonly<{
  /** Delimiters that hide via `replace` when unrevealed and render muted when revealed. */
  delimiters: readonly DelimiterPiece[];
  /** Optional zero-width cell widgets emitted only when unrevealed (empty table cells). */
  emptyWidgets?: readonly EmptyCellWidget[];
  /** Exclusive end offset of the reveal trigger span in the block. */
  end: number;
  /** Marks always applied to the token content (e.g. bold, italic, link, code). */
  marks: readonly MarkPiece[];
  /** Inclusive start offset of the reveal trigger span in the block. */
  start: number;
}>;

export type ParsedBlock = Readonly<{
  blockAttrs: Readonly<Record<string, string>>;
  lines: readonly LineSlice[];
  stateAfter: BlockParserState;
  tokens: readonly RevealToken[];
}>;

type CachedBlockParse = Readonly<{
  key: string;
  parsed: ParsedBlock;
}>;

export type DocScanCache = {
  blockNodes: ElementNode[];
  docVersion: number;
  nextLineHashes: string[];
  optionsKey: string;
  pendingDirtyIndices: Set<number>;
  statesAfter: BlockParserState[];
  statesBefore: BlockParserState[];
};

export type TableCellSpan = Readonly<{
  caret: number;
  contentEnd: number;
  contentStart: number;
  empty: boolean;
  segEnd: number;
  segStart: number;
}>;

const EMPTY_ALIGNS: readonly TableAlign[] = Object.freeze([]);

export const INITIAL_BLOCK_STATE: BlockParserState = Object.freeze({
  fenceChar: '',
  fenceLang: '',
  fenceLen: 0,
  inFence: false,
  inMathBlock: false,
  inTable: false,
  tableAligns: EMPTY_ALIGNS,
});

const DOC_SCAN_CACHES = new WeakMap<Editor, Map<string, DocScanCache>>();
const BLOCK_PARSE_CACHE = new WeakMap<ElementNode, CachedBlockParse>();
export const COMPOSING_REVEAL_CACHE = new WeakMap<
  Editor,
  Map<ElementNode, readonly [number, number] | null>
>();

const GFM_TABLE_DELIM_CELL_RE = /^:?-+:?$/;
export const HEADING_RE = /^(#{1,6})([ \t]+)(.*)$/;
export const BLOCKQUOTE_RE = /^((?:[ \t]*>[ \t]?)+)(.*)$/;
export const TASK_RE = /^([ \t]*)([-*+])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;
export const UNORDERED_LIST_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
export const ORDERED_LIST_RE = /^([ \t]*)(\d+[.)])([ \t]+)(.*)$/;
const HR_RE = /^[ \t]*((?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
export const FENCE_OPEN_RE =
  /^[ \t]*(?:(`{3,})[ \t]*([^\s`]*)(?:[ \t][^`]*)?|(~{3,})[ \t]*([^\s~]*).*)$/;
const MATH_FENCE_RE = /^[ \t]*\$\$[ \t]*$/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SPACE_CHAR_RE = /\s/;
const PUNCT_CHAR_RE = /[\p{P}\p{S}]/u;

const stateHash = (s: BlockParserState): string =>
  `${s.inFence ? 1 : 0}:${s.fenceChar}:${s.fenceLen}:${s.fenceLang}:${s.inMathBlock ? 1 : 0}:${s.inTable ? 1 : 0}:${s.tableAligns.join(',')}`;

function indentLevelOf(ws: string): number {
  let cols = 0;
  for (const ch of ws) {
    cols += ch === '\t' ? 2 : 1;
  }
  return Math.min(4, Math.floor(cols / 2));
}

function parseGfmTableAlignments(line: string): readonly TableAlign[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  if (!trimmed) return EMPTY_ALIGNS;
  return trimmed.split('|').map((raw): TableAlign => {
    const cell = raw.trim();
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function lookaheadHash(nextFirst: string): string {
  return isGfmTableDelimiterRow(nextFirst)
    ? `T:${parseGfmTableAlignments(nextFirst).join(',')}`
    : '0';
}

export const resolveOptions = (editor: Editor): ResolvedOptions => {
  const raw = pluginOptions<LiveMarkdownOptions>(editor, 'live_markdown');
  const defaultMode: LiveMarkdownMode = raw?.defaultMode ?? 'live';
  const reveal: LiveMarkdownReveal = raw?.reveal ?? 'token';
  const syntax: ResolvedSyntax = {
    highlight: raw?.syntax?.highlight !== false,
    math: raw?.syntax?.math !== false,
    wikilink: raw?.syntax?.wikilink !== false,
  };
  return {
    defaultMode,
    optionsKey: `${reveal}:${syntax.highlight ? 1 : 0}${syntax.math ? 1 : 0}${syntax.wikilink ? 1 : 0}`,
    reveal,
    syntax,
  };
};

function splitLines(text: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      lines.push({ end: i, start, text: text.slice(start, i) });
      start = i + 1;
    }
  }
  return lines;
}

export function firstLineOf(text: string): string {
  const nl = text.indexOf('\n');
  return nl === -1 ? text : text.slice(0, nl);
}

export function isClosingFence(line: string, state: BlockParserState): boolean {
  if (!state.inFence || !state.fenceChar) return false;
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  let count = 0;
  while (i < line.length && line[i] === state.fenceChar) {
    count += 1;
    i += 1;
  }
  if (count < state.fenceLen) return false;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  return i === line.length;
}

export function hasUnescapedPipe(line: string): boolean {
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && !inCode) {
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      continue;
    }
    if (ch === '|' && !inCode) return true;
  }
  return false;
}

export function isGfmTableDelimiterRow(line: string): boolean {
  if (!line.includes('|')) return false;
  let trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  if (!trimmed) return false;
  const cells = trimmed.split('|');
  for (const raw of cells) {
    if (!GFM_TABLE_DELIM_CELL_RE.test(raw.trim())) return false;
  }
  return cells.length > 0;
}

function advanceLineState(
  line: string,
  prev: BlockParserState,
  nextLine: string,
  syntax: ResolvedSyntax
): readonly [
  kind:
    | 'blockquote'
    | 'code-block'
    | 'code-fence-close'
    | 'code-fence-open'
    | 'heading'
    | 'hr'
    | 'list-ordered'
    | 'list-unordered'
    | 'math-block'
    | 'math-fence-close'
    | 'math-fence-open'
    | 'paragraph'
    | 'table-delimiter'
    | 'table-header'
    | 'table-row'
    | 'task',
  nextState: BlockParserState,
] {
  if (prev.inFence) {
    if (isClosingFence(line, prev)) {
      return ['code-fence-close', INITIAL_BLOCK_STATE];
    }
    return ['code-block', prev];
  }
  if (prev.inMathBlock) {
    if (MATH_FENCE_RE.test(line)) {
      return ['math-fence-close', INITIAL_BLOCK_STATE];
    }
    return ['math-block', prev];
  }

  const fenceMatch = FENCE_OPEN_RE.exec(line);
  if (fenceMatch) {
    const run = fenceMatch[1] ?? fenceMatch[3] ?? '';
    const fenceChar = run.startsWith('~') ? '~' : '`';
    const fenceLang = fenceMatch[2] ?? fenceMatch[4] ?? '';
    return [
      'code-fence-open',
      {
        fenceChar,
        fenceLang,
        fenceLen: run.length,
        inFence: true,
        inMathBlock: false,
        inTable: false,
        tableAligns: EMPTY_ALIGNS,
      },
    ];
  }

  if (syntax.math && MATH_FENCE_RE.test(line)) {
    return [
      'math-fence-open',
      {
        fenceChar: '',
        fenceLang: '',
        fenceLen: 0,
        inFence: false,
        inMathBlock: true,
        inTable: false,
        tableAligns: EMPTY_ALIGNS,
      },
    ];
  }

  if (prev.inTable) {
    if (isGfmTableDelimiterRow(line)) {
      return [
        'table-delimiter',
        { ...prev, tableAligns: parseGfmTableAlignments(line) },
      ];
    }
    if (line.trim().length > 0 && hasUnescapedPipe(line)) {
      return ['table-row', prev];
    }
  }

  if (
    line.trim().length > 0 &&
    hasUnescapedPipe(line) &&
    isGfmTableDelimiterRow(nextLine)
  ) {
    return [
      'table-header',
      {
        fenceChar: '',
        fenceLang: '',
        fenceLen: 0,
        inFence: false,
        inMathBlock: false,
        inTable: true,
        tableAligns: parseGfmTableAlignments(nextLine),
      },
    ];
  }

  if (HEADING_RE.test(line)) return ['heading', INITIAL_BLOCK_STATE];
  const trimmedHr = line.trim();
  if (
    HR_RE.test(line) &&
    trimmedHr !== '****' &&
    trimmedHr !== '____' &&
    trimmedHr !== '******' &&
    trimmedHr !== '______'
  ) {
    return ['hr', INITIAL_BLOCK_STATE];
  }
  if (BLOCKQUOTE_RE.test(line)) return ['blockquote', INITIAL_BLOCK_STATE];
  if (TASK_RE.test(line)) return ['task', INITIAL_BLOCK_STATE];
  if (UNORDERED_LIST_RE.test(line)) {
    return ['list-unordered', INITIAL_BLOCK_STATE];
  }
  if (ORDERED_LIST_RE.test(line)) return ['list-ordered', INITIAL_BLOCK_STATE];
  return ['paragraph', INITIAL_BLOCK_STATE];
}

function advanceBlockState(
  text: string,
  prev: BlockParserState,
  nextBlockFirstLine: string,
  syntax: ResolvedSyntax
): BlockParserState {
  const lines = splitLines(text);
  let state = prev;
  for (let i = 0; i < lines.length; i += 1) {
    const nextLine =
      i + 1 < lines.length ? lines[i + 1].text : nextBlockFirstLine;
    state = advanceLineState(lines[i].text, state, nextLine, syntax)[1];
  }
  return state;
}

const isWordChar = (ch: string | undefined): boolean =>
  Boolean(ch && WORD_CHAR_RE.test(ch));

const isDigitChar = (ch: string | undefined): boolean =>
  ch !== undefined && ch >= '0' && ch <= '9';

const isSpaceOrEdge = (ch: string | undefined): boolean =>
  ch === undefined || SPACE_CHAR_RE.test(ch);

const isPunctChar = (ch: string | undefined): boolean =>
  Boolean(ch && PUNCT_CHAR_RE.test(ch));

function canOpenFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean
): boolean {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;
  if (isSpaceOrEdge(after)) return false;
  if (
    !isUnderscore &&
    text[delimStart] === '*' &&
    ((isDigitChar(before) && isDigitChar(after)) ||
      before === '/' ||
      after === '/')
  ) {
    return false;
  }
  const leftFlanking =
    !isPunctChar(after) || isSpaceOrEdge(before) || isPunctChar(before);
  if (!leftFlanking) return false;
  if (isUnderscore && isWordChar(before)) return false;
  return true;
}

function canCloseFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean
): boolean {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;
  if (isSpaceOrEdge(before)) return false;
  if (
    !isUnderscore &&
    text[delimStart] === '*' &&
    ((isDigitChar(before) && isDigitChar(after)) ||
      before === '/' ||
      after === '/')
  ) {
    return false;
  }
  const rightFlanking =
    !isPunctChar(before) || isSpaceOrEdge(after) || isPunctChar(after);
  if (!rightFlanking) return false;
  if (isUnderscore && isWordChar(after)) return false;
  return true;
}

function findClosingBackticks(
  text: string,
  from: number,
  end: number,
  count: number
): number {
  let i = from;
  while (i <= end - count) {
    if (text[i] === '`') {
      let run = 1;
      while (i + run < end && text[i + run] === '`') run += 1;
      if (run === count) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findMatchingDelim(
  text: string,
  from: number,
  end: number,
  delim: string,
  isUnderscore: boolean,
  noCloseFrom?: Map<string, number>
): number {
  const miss = noCloseFrom?.get(delim);
  if (miss !== undefined && from >= miss) return -1;
  const len = delim.length;
  const ch0 = delim[0];
  let i = from;
  while (i <= end - len) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < end && text[i + ticks] === '`') ticks += 1;
      const close = findClosingBackticks(text, i + ticks, end, ticks);
      if (close !== -1) {
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === ch0 && text.startsWith(delim, i)) {
      if (ch0 === '*' || ch0 === '_') {
        let run = len;
        while (i + run < end && text[i + run] === ch0) run += 1;
        if (run === len && canCloseFlank(text, i, i + len, isUnderscore)) {
          return i;
        }
        if (
          run === 3 &&
          (len === 2 || len === 1) &&
          canCloseFlank(text, i, i + 3, isUnderscore)
        ) {
          const target = i + (3 - len);
          if (target > from) return target;
        }
        i += run;
        continue;
      }
      if (canCloseFlank(text, i, i + len, isUnderscore)) {
        return i;
      }
    }
    i += 1;
  }
  noCloseFrom?.set(delim, from);
  return -1;
}

function parseLinkAt(
  text: string,
  start: number,
  end: number
): Readonly<{
  isImage: boolean;
  labelEnd: number;
  labelStart: number;
  tokenEnd: number;
  url: string;
}> | null {
  const isImage = text[start] === '!' && text[start + 1] === '[';
  const openBracket = isImage ? start + 1 : start;
  if (text[openBracket] !== '[') return null;
  let depth = 0;
  let closeBracket = -1;
  for (let i = openBracket + 1; i < end; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      if (depth === 0) {
        closeBracket = i;
        break;
      }
      depth -= 1;
    }
  }
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') return null;
  let parenDepth = 0;
  let closeParen = -1;
  for (let i = closeBracket + 2; i < end; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      if (parenDepth === 0) {
        closeParen = i;
        break;
      }
      parenDepth -= 1;
    }
  }
  if (closeParen === -1) return null;
  const rawDest = text.slice(closeBracket + 2, closeParen).trim();
  if (!rawDest) return null;
  const url =
    rawDest.startsWith('<') && rawDest.endsWith('>')
      ? rawDest.slice(1, -1).trim()
      : (rawDest.split(/\s+/)[0] ?? '');
  return {
    isImage,
    labelEnd: closeBracket,
    labelStart: openBracket + 1,
    tokenEnd: closeParen + 1,
    url,
  };
}

const MAX_INLINE_SCAN_DEPTH = 32;

function scanInline(
  text: string,
  from: number,
  to: number,
  baseOffset: number,
  syntax: ResolvedSyntax,
  tokens: RevealToken[],
  noCloseFrom = new Map<string, number>(),
  depth = 0
): void {
  if (depth >= MAX_INLINE_SCAN_DEPTH) return;
  let i = from;
  while (i < to) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < to && PUNCT_CHAR_RE.test(text[i + 1])) {
      tokens.push({
        delimiters: [
          { end: baseOffset + i + 1, kind: 'hide', start: baseOffset + i },
        ],
        end: baseOffset + i + 2,
        marks: [],
        start: baseOffset + i,
      });
      i += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < to && text[i + ticks] === '`') ticks += 1;
      const close = findClosingBackticks(text, i + ticks, to, ticks);
      if (close !== -1 && close > i + ticks) {
        const tokenStart = baseOffset + i;
        const contentStart = baseOffset + i + ticks;
        const contentEnd = baseOffset + close;
        const tokenEnd = baseOffset + close + ticks;
        tokens.push({
          delimiters: [
            { end: contentStart, kind: 'hide', start: tokenStart },
            { end: tokenEnd, kind: 'hide', start: contentEnd },
          ],
          end: tokenEnd,
          marks: [
            {
              attrs: { 'data-live-markdown-code': 'true' },
              end: contentEnd,
              start: contentStart,
            },
          ],
          start: tokenStart,
        });
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    if (syntax.math && ch === '$' && text[i + 1] !== '$') {
      const next = text[i + 1];
      if (next && !SPACE_CHAR_RE.test(next)) {
        let close = -1;
        for (let j = i + 1; j < to; j += 1) {
          if (text[j] === '\\') {
            j += 1;
            continue;
          }
          if (
            text[j] === '$' &&
            text[j - 1] !== ' ' &&
            text[j - 1] !== '\t' &&
            text[j + 1] !== '$' &&
            !(j + 1 < to && /\d/.test(text[j + 1]))
          ) {
            close = j;
            break;
          }
        }
        if (close !== -1 && close > i + 1) {
          const mathMarks: MarkPiece[] = [
            {
              attrs: { 'data-live-markdown-math': 'true' },
              end: baseOffset + close,
              start: baseOffset + i + 1,
            },
          ];
          const mathContent = text.slice(i + 1, close);
          for (const match of mathContent.matchAll(/[A-Za-z\u0370-\u03FF]+/g)) {
            const idx = match.index;
            if (idx > 0 && mathContent[idx - 1] === '\\') continue;
            mathMarks.push({
              attrs: { 'data-live-markdown-math-var': 'true' },
              end: baseOffset + i + 1 + idx + match[0].length,
              start: baseOffset + i + 1 + idx,
            });
          }
          tokens.push({
            delimiters: [
              { end: baseOffset + i + 1, kind: 'hide', start: baseOffset + i },
              {
                end: baseOffset + close + 1,
                kind: 'hide',
                start: baseOffset + close,
              },
            ],
            end: baseOffset + close + 1,
            marks: mathMarks,
            start: baseOffset + i,
          });
          i = close + 1;
          continue;
        }
      }
    }

    if (syntax.wikilink && ch === '[' && text[i + 1] === '[') {
      const close = text.indexOf(']]', i + 2);
      if (close !== -1 && close < to && close > i + 2) {
        const inner = text.slice(i + 2, close);
        if (!inner.includes('[') && !inner.includes('\n')) {
          const pipe = inner.indexOf('|');
          const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
          const labelStart = pipe === -1 ? i + 2 : i + 2 + pipe + 1;
          const labelEnd = close;
          if (target && labelEnd > labelStart) {
            tokens.push({
              delimiters: [
                {
                  end: baseOffset + labelStart,
                  kind: 'hide',
                  start: baseOffset + i,
                },
                {
                  end: baseOffset + close + 2,
                  kind: 'hide',
                  start: baseOffset + labelEnd,
                },
              ],
              end: baseOffset + close + 2,
              marks: [
                {
                  attrs: {
                    'data-live-markdown-target': target,
                    'data-live-markdown-wikilink': 'true',
                  },
                  end: baseOffset + labelEnd,
                  start: baseOffset + labelStart,
                },
              ],
              start: baseOffset + i,
            });
            i = close + 2;
            continue;
          }
        }
      }
    }

    if (ch === '[' || (ch === '!' && text[i + 1] === '[')) {
      const link = parseLinkAt(text, i, to);
      if (link && link.labelEnd > link.labelStart) {
        const safeHref = sanitizeUrl(link.url);
        const linkAttrs: Record<string, string> = link.isImage
          ? { 'data-live-markdown-image': 'true' }
          : { 'data-live-markdown-link': 'true' };
        if (safeHref !== null) {
          linkAttrs['data-live-markdown-href'] = safeHref;
        }
        tokens.push({
          delimiters: [
            {
              end: baseOffset + link.labelStart,
              kind: 'hide',
              start: baseOffset + i,
            },
            {
              end: baseOffset + link.tokenEnd,
              kind: 'hide',
              start: baseOffset + link.labelEnd,
            },
          ],
          end: baseOffset + link.tokenEnd,
          marks: [
            {
              attrs: linkAttrs,
              end: baseOffset + link.labelEnd,
              start: baseOffset + link.labelStart,
            },
          ],
          start: baseOffset + i,
        });
        scanInline(
          text,
          link.labelStart,
          link.labelEnd,
          baseOffset,
          syntax,
          tokens,
          noCloseFrom,
          depth + 1
        );
        i = link.tokenEnd;
        continue;
      }
    }

    if (
      ch === '~' &&
      text[i + 1] === '~' &&
      canOpenFlank(text, i, i + 2, false)
    ) {
      const close = findMatchingDelim(
        text,
        i + 2,
        to,
        '~~',
        false,
        noCloseFrom
      );
      if (close !== -1 && close > i + 2) {
        tokens.push({
          delimiters: [
            { end: baseOffset + i + 2, kind: 'hide', start: baseOffset + i },
            {
              end: baseOffset + close + 2,
              kind: 'hide',
              start: baseOffset + close,
            },
          ],
          end: baseOffset + close + 2,
          marks: [
            {
              attrs: { 'data-live-markdown-strike': 'true' },
              end: baseOffset + close,
              start: baseOffset + i + 2,
            },
          ],
          start: baseOffset + i,
        });
        scanInline(
          text,
          i + 2,
          close,
          baseOffset,
          syntax,
          tokens,
          noCloseFrom,
          depth + 1
        );
        i = close + 2;
        continue;
      }
    }

    if (
      syntax.highlight &&
      ch === '=' &&
      text[i + 1] === '=' &&
      canOpenFlank(text, i, i + 2, false)
    ) {
      const close = findMatchingDelim(
        text,
        i + 2,
        to,
        '==',
        false,
        noCloseFrom
      );
      if (close !== -1 && close > i + 2) {
        tokens.push({
          delimiters: [
            { end: baseOffset + i + 2, kind: 'hide', start: baseOffset + i },
            {
              end: baseOffset + close + 2,
              kind: 'hide',
              start: baseOffset + close,
            },
          ],
          end: baseOffset + close + 2,
          marks: [
            {
              attrs: { 'data-live-markdown-highlight': 'true' },
              end: baseOffset + close,
              start: baseOffset + i + 2,
            },
          ],
          start: baseOffset + i,
        });
        scanInline(
          text,
          i + 2,
          close,
          baseOffset,
          syntax,
          tokens,
          noCloseFrom,
          depth + 1
        );
        i = close + 2;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const isUnderscore = ch === '_';
      let run = 1;
      while (i + run < to && text[i + run] === ch) run += 1;
      if (run > 3) {
        i += run;
        continue;
      }
      let matched = false;
      for (const tryLen of run === 3 ? [3, 2, 1] : run === 2 ? [2, 1] : [1]) {
        const delim = ch.repeat(tryLen);
        if (!canOpenFlank(text, i, i + tryLen, isUnderscore)) continue;
        const close = findMatchingDelim(
          text,
          i + tryLen,
          to,
          delim,
          isUnderscore,
          noCloseFrom
        );
        if (
          close !== -1 &&
          close > i + tryLen &&
          (run !== 3 ||
            tryLen !== 2 ||
            findMatchingDelim(text, i + 3, close, ch, isUnderscore) !== -1)
        ) {
          const attrs: Record<string, string> =
            tryLen === 3
              ? {
                  'data-live-markdown-bold': 'true',
                  'data-live-markdown-italic': 'true',
                }
              : tryLen === 2
                ? { 'data-live-markdown-bold': 'true' }
                : { 'data-live-markdown-italic': 'true' };
          tokens.push({
            delimiters: [
              {
                end: baseOffset + i + tryLen,
                kind: 'hide',
                start: baseOffset + i,
              },
              {
                end: baseOffset + close + tryLen,
                kind: 'hide',
                start: baseOffset + close,
              },
            ],
            end: baseOffset + close + tryLen,
            marks: [
              {
                attrs,
                end: baseOffset + close,
                start: baseOffset + i + tryLen,
              },
            ],
            start: baseOffset + i,
          });
          scanInline(
            text,
            i + tryLen,
            close,
            baseOffset,
            syntax,
            tokens,
            noCloseFrom,
            depth + 1
          );
          i = close + tryLen;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }

    i += 1;
  }
}

export function getTableCells(line: string): TableCellSpan[] {
  const pipes: number[] = [];
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && !inCode) {
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      continue;
    }
    if (ch === '|' && !inCode) pipes.push(i);
  }
  if (!pipes.length) return [];
  const firstPipe = pipes[0];
  const lastPipe = pipes.at(-1);
  if (firstPipe === undefined || lastPipe === undefined) return [];
  const hasLeading = line.slice(0, firstPipe).trim().length === 0;
  const hasTrailing = line.slice(lastPipe + 1).trim().length === 0;
  const rawBounds: Array<readonly [number, number]> = [];
  let prev = hasLeading ? firstPipe + 1 : 0;
  for (let pi = hasLeading ? 1 : 0; pi < pipes.length; pi += 1) {
    rawBounds.push([prev, pipes[pi]]);
    prev = pipes[pi] + 1;
  }
  if (!hasTrailing && prev <= line.length) {
    rawBounds.push([prev, line.length]);
  }
  return rawBounds.map(([segStart, segEnd]) => {
    let contentStart = segStart;
    while (
      contentStart < segEnd &&
      (line[contentStart] === ' ' || line[contentStart] === '\t')
    ) {
      contentStart += 1;
    }
    let contentEnd = segEnd;
    while (
      contentEnd > contentStart &&
      (line[contentEnd - 1] === ' ' || line[contentEnd - 1] === '\t')
    ) {
      contentEnd -= 1;
    }
    const empty = contentEnd === contentStart;
    const caret = empty
      ? segEnd - segStart >= 2
        ? segStart + 1
        : segStart
      : contentEnd;
    return { caret, contentEnd, contentStart, empty, segEnd, segStart };
  });
}

export function makeEmptyTableRow(colCount: number): string {
  return `|${'  |'.repeat(Math.max(1, colCount))}`;
}

function scanTablePipes(
  line: string,
  baseOffset: number,
  syntax: ResolvedSyntax,
  tokens: RevealToken[],
  isDelimiterRow: boolean,
  alignments: readonly TableAlign[]
): void {
  if (isDelimiterRow) {
    if (line.length > 0) {
      tokens.push({
        delimiters: [
          {
            end: baseOffset + line.length,
            kind: 'hide',
            start: baseOffset,
          },
        ],
        end: baseOffset + line.length,
        marks: [],
        start: baseOffset,
      });
    }
    return;
  }

  const cells = getTableCells(line);
  if (!cells.length) return;

  const delimiters: DelimiterPiece[] = [];
  const marks: MarkPiece[] = [];
  const emptyWidgets: EmptyCellWidget[] = [];

  let cursor = 0;
  for (let idx = 0; idx < cells.length; idx += 1) {
    const {
      contentEnd: trimEnd,
      contentStart: trimStart,
      segEnd,
      segStart,
    } = cells[idx];
    const pipeRole = idx === 0 ? 'start' : 'inner';
    const cellKey = `${baseOffset}:${idx}`;
    const align = alignments[idx];
    const alignAttr =
      align === 'center' || align === 'right'
        ? { 'data-live-markdown-align': align }
        : undefined;
    if (trimEnd > trimStart) {
      if (trimStart > cursor) {
        delimiters.push({
          end: baseOffset + trimStart,
          kind: 'hide',
          start: baseOffset + cursor,
          tablePipe: pipeRole,
        });
      }
      marks.push({
        attrs: {
          'data-live-markdown-cell': cellKey,
          ...alignAttr,
        },
        end: baseOffset + segEnd,
        start: baseOffset + trimStart,
      });
      scanInline(line, trimStart, trimEnd, baseOffset, syntax, tokens);
      cursor = segEnd;
    } else if (segEnd > segStart) {
      if (segStart > cursor) {
        delimiters.push({
          end: baseOffset + segStart,
          kind: 'hide',
          start: baseOffset + cursor,
          tablePipe: pipeRole,
        });
      }
      marks.push({
        attrs: {
          'data-live-markdown-cell': cellKey,
          ...alignAttr,
        },
        end: baseOffset + segEnd,
        start: baseOffset + segStart,
      });
      cursor = segEnd;
    } else {
      if (segStart > cursor) {
        delimiters.push({
          end: baseOffset + segStart,
          kind: 'hide',
          start: baseOffset + cursor,
          tablePipe: pipeRole,
        });
      }
      emptyWidgets.push({
        ...(align && align !== 'left' ? { align } : {}),
        at: baseOffset + segStart,
        cellKey,
      });
      cursor = segStart;
    }
  }
  if (cursor < line.length) {
    delimiters.push({
      end: baseOffset + line.length,
      kind: 'hide',
      start: baseOffset + cursor,
      tablePipe: 'end',
    });
  }

  tokens.push({
    delimiters,
    ...(emptyWidgets.length ? { emptyWidgets } : {}),
    end: baseOffset + line.length,
    marks,
    start: baseOffset,
  });
}

const INLINE_OBJECT_SENTINEL = '\uFFFC';

const hasInlineElementChild = (block: ElementNode): boolean => {
  for (const child of block.children) {
    if (!isTextNode(child)) return true;
  }
  return false;
};

/**
 * Text representation of a block for cross-block state tracking (fences, math,
 * tables). Inline element children (such as mention or cite void chips) are
 * replaced with `\uFFFC` so they never spoof line-start prefixes or fences.
 */
export function blockStateText(block: ElementNode): string {
  if (!hasInlineElementChild(block)) return nodeText(block);
  let out = '';
  for (const child of block.children) {
    out += isTextNode(child) ? child.text : INLINE_OBJECT_SENTINEL;
  }
  return out;
}

type InlineTextSegment = Readonly<{
  end: number;
  endChildIndex: number;
  start: number;
  startChildIndex: number;
  text: string;
}>;

type SegmentedLine = Readonly<{
  end: number;
  segments: readonly InlineTextSegment[];
  start: number;
  stateText: string;
}>;

/**
 * Splits a block containing inline element children into visual lines while
 * preserving exact DFS text offsets matching `getLeafOffsetInBlock`. Each
 * inline element breaks text continuity so Markdown delimiters never pair
 * across void chips.
 */
function buildSegmentedLines(block: ElementNode): SegmentedLine[] {
  const lines: Array<{
    end: number;
    segments: InlineTextSegment[];
    start: number;
    stateText: string;
  }> = [];

  let lineStart = 0;
  let lineSegments: InlineTextSegment[] = [];
  let lineStateText = '';
  let offset = 0;
  let separatedByElement = false;

  const pushTextChunk = (raw: string, childIndex: number) => {
    let segStart = 0;
    for (let i = 0; i <= raw.length; i += 1) {
      if (i === raw.length || raw.charCodeAt(i) === 10) {
        const piece = raw.slice(segStart, i);
        const absStart = offset + segStart;
        const absEnd = offset + i;
        if (piece.length > 0) {
          const prev = lineSegments.at(-1);
          if (!separatedByElement && prev && prev.end === absStart) {
            lineSegments[lineSegments.length - 1] = {
              end: absEnd,
              endChildIndex: childIndex,
              start: prev.start,
              startChildIndex: prev.startChildIndex,
              text: prev.text + piece,
            };
          } else {
            lineSegments.push({
              end: absEnd,
              endChildIndex: childIndex,
              start: absStart,
              startChildIndex: childIndex,
              text: piece,
            });
          }
          separatedByElement = false;
          lineStateText += piece;
        }
        if (i < raw.length) {
          lines.push({
            end: absEnd,
            segments: lineSegments,
            start: lineStart,
            stateText: lineStateText,
          });
          lineStart = absEnd + 1;
          lineSegments = [];
          lineStateText = '';
          separatedByElement = false;
        }
        segStart = i + 1;
      }
    }
    offset += raw.length;
  };

  for (let i = 0; i < block.children.length; i += 1) {
    const child = block.children[i];
    if (isTextNode(child)) {
      pushTextChunk(child.text, i);
    } else {
      lineStateText += INLINE_OBJECT_SENTINEL;
      separatedByElement = true;
      offset += nodeText(child).length;
    }
  }

  lines.push({
    end: offset,
    segments: lineSegments,
    start: lineStart,
    stateText: lineStateText,
  });

  return lines;
}

export function parseBlock(
  blockNode: ElementNode,
  stateBefore: BlockParserState,
  nextBlockFirstLine: string,
  options: ResolvedOptions
): ParsedBlock {
  const cacheKey = `${stateHash(stateBefore)}|${lookaheadHash(nextBlockFirstLine)}|${options.optionsKey}`;
  const cached = BLOCK_PARSE_CACHE.get(blockNode);
  if (cached && cached.key === cacheKey) return cached.parsed;

  if (hasInlineElementChild(blockNode)) {
    const segLines = buildSegmentedLines(blockNode);
    const lines: LineSlice[] = [];
    const tokens: RevealToken[] = [];
    let state = stateBefore;
    let blockAttrs: Record<string, string> = {};

    for (let li = 0; li < segLines.length; li += 1) {
      const segLine = segLines[li];
      lines.push({
        end: segLine.end,
        start: segLine.start,
        text: segLine.stateText,
      });
      const nextLine =
        li + 1 < segLines.length
          ? segLines[li + 1].stateText
          : nextBlockFirstLine;
      const [kind, nextState] = advanceLineState(
        segLine.stateText,
        state,
        nextLine,
        options.syntax
      );

      if (li === 0) {
        switch (kind) {
          case 'heading': {
            const m = HEADING_RE.exec(segLine.stateText);
            blockAttrs = {
              'data-live-markdown-block': 'heading',
              'data-live-markdown-level': String(m ? m[1].length : 1),
            };
            break;
          }
          case 'blockquote': {
            const m = BLOCKQUOTE_RE.exec(segLine.stateText);
            const depth = (m?.[1].match(/>/g) ?? ['>']).length;
            blockAttrs = {
              'data-live-markdown-block': 'blockquote',
              'data-live-markdown-quote-depth': String(Math.min(depth, 4)),
            };
            break;
          }
          case 'task': {
            const m = TASK_RE.exec(segLine.stateText);
            const checked = m ? m[4].toLowerCase() === 'x' : false;
            const indent = indentLevelOf(m?.[1] ?? '');
            blockAttrs = {
              'data-live-markdown-block': 'task',
              'data-live-markdown-checked': checked ? 'true' : 'false',
              ...(indent > 0 && {
                'data-live-markdown-indent': String(indent),
              }),
            };
            break;
          }
          case 'list-unordered': {
            const m = UNORDERED_LIST_RE.exec(segLine.stateText);
            const indent = indentLevelOf(m?.[1] ?? '');
            blockAttrs = {
              'data-live-markdown-block': 'list-item',
              'data-live-markdown-list-kind': 'unordered',
              ...(indent > 0 && {
                'data-live-markdown-indent': String(indent),
              }),
            };
            break;
          }
          case 'list-ordered': {
            const m = ORDERED_LIST_RE.exec(segLine.stateText);
            const indent = indentLevelOf(m?.[1] ?? '');
            blockAttrs = {
              'data-live-markdown-block': 'list-item',
              'data-live-markdown-list-kind': 'ordered',
              ...(indent > 0 && {
                'data-live-markdown-indent': String(indent),
              }),
            };
            break;
          }
          case 'code-fence-open': {
            blockAttrs = {
              'data-live-markdown-block': 'code-fence',
              'data-live-markdown-fence': 'open',
              ...(nextState.fenceLang && {
                'data-live-markdown-lang': nextState.fenceLang,
              }),
            };
            break;
          }
          case 'code-fence-close': {
            blockAttrs = {
              'data-live-markdown-block': 'code-fence',
              'data-live-markdown-fence': 'close',
            };
            break;
          }
          case 'code-block': {
            blockAttrs = {
              'data-live-markdown-block': 'code-block',
              ...(state.fenceLang && {
                'data-live-markdown-lang': state.fenceLang,
              }),
            };
            break;
          }
          case 'math-block': {
            blockAttrs = { 'data-live-markdown-block': 'math-block' };
            break;
          }
          default: {
            blockAttrs = { 'data-live-markdown-block': 'paragraph' };
            break;
          }
        }
      }

      if (kind === 'code-block' || kind === 'math-block') {
        state = nextState;
        continue;
      }

      const firstSeg = segLine.segments[0];
      const startsWithText =
        firstSeg !== undefined &&
        firstSeg.start === segLine.start &&
        !segLine.stateText.startsWith(INLINE_OBJECT_SENTINEL);
      let firstSegInlineStart = 0;
      let lineTrailingMarkAttrs: Record<string, string> | null = null;

      if (startsWithText) {
        switch (kind) {
          case 'heading': {
            const m = HEADING_RE.exec(firstSeg.text);
            if (m) {
              const prefixLen = m[1].length + m[2].length;
              const level = String(m[1].length);
              lineTrailingMarkAttrs = { 'data-live-markdown-heading': level };
              tokens.push({
                delimiters: [
                  {
                    end: firstSeg.start + prefixLen,
                    kind: 'hide',
                    start: firstSeg.start,
                  },
                ],
                end: segLine.end,
                marks:
                  firstSeg.end > firstSeg.start + prefixLen
                    ? [
                        {
                          attrs: lineTrailingMarkAttrs,
                          end: firstSeg.end,
                          start: firstSeg.start + prefixLen,
                        },
                      ]
                    : [],
                start: firstSeg.start,
              });
              firstSegInlineStart = prefixLen;
            }
            break;
          }
          case 'blockquote': {
            const m = BLOCKQUOTE_RE.exec(firstSeg.text);
            if (m) {
              const prefixLen = m[1].length;
              tokens.push({
                delimiters: [
                  {
                    end: firstSeg.start + prefixLen,
                    kind: 'hide',
                    start: firstSeg.start,
                  },
                ],
                end: segLine.end,
                marks: [],
                start: firstSeg.start,
              });
              firstSegInlineStart = prefixLen;
            }
            break;
          }
          case 'task': {
            const m = TASK_RE.exec(firstSeg.text);
            if (m) {
              const indentLen = m[1].length;
              const markerStart = firstSeg.start + indentLen;
              const bracketOffset =
                firstSeg.start + indentLen + m[2].length + m[3].length;
              const prefixLen =
                indentLen + m[2].length + m[3].length + 3 + m[5].length;
              const checked = m[4].toLowerCase() === 'x';
              if (checked) {
                lineTrailingMarkAttrs = {
                  'data-live-markdown-task-done': 'true',
                };
              }
              tokens.push({
                delimiters: [
                  {
                    end: firstSeg.start + prefixLen,
                    kind: 'task-marker',
                    start: markerStart,
                    taskBracketOffset: bracketOffset,
                    taskChecked: checked,
                  },
                ],
                end: firstSeg.start + prefixLen - 1,
                marks:
                  checked && firstSeg.end > firstSeg.start + prefixLen
                    ? [
                        {
                          attrs: { 'data-live-markdown-task-done': 'true' },
                          end: firstSeg.end,
                          start: firstSeg.start + prefixLen,
                        },
                      ]
                    : [],
                start: firstSeg.start,
              });
              firstSegInlineStart = prefixLen;
            }
            break;
          }
          case 'list-unordered': {
            const m = UNORDERED_LIST_RE.exec(firstSeg.text);
            if (m) {
              const indentLen = m[1].length;
              const prefixLen = indentLen + m[2].length + m[3].length;
              tokens.push({
                delimiters: [
                  {
                    end: firstSeg.start + prefixLen,
                    kind: 'list-bullet',
                    start: firstSeg.start + indentLen,
                  },
                ],
                end: firstSeg.start + prefixLen - 1,
                marks: [],
                start: firstSeg.start,
              });
              firstSegInlineStart = prefixLen;
            }
            break;
          }
          case 'list-ordered': {
            const m = ORDERED_LIST_RE.exec(firstSeg.text);
            if (m) {
              const indentLen = m[1].length;
              const markerEnd = indentLen + m[2].length;
              const prefixLen = markerEnd + m[3].length;
              tokens.push({
                delimiters: [],
                end: firstSeg.start + markerEnd,
                marks: [
                  {
                    attrs: { 'data-live-markdown': 'list-number' },
                    end: firstSeg.start + markerEnd,
                    start: firstSeg.start + indentLen,
                  },
                ],
                start: firstSeg.start,
              });
              firstSegInlineStart = prefixLen;
            }
            break;
          }
          case 'code-fence-open':
          case 'code-fence-close':
          case 'math-fence-open':
          case 'math-fence-close': {
            if (firstSeg.end > firstSeg.start) {
              tokens.push({
                delimiters: [
                  {
                    end: firstSeg.end,
                    kind: 'hide',
                    start: firstSeg.start,
                  },
                ],
                end: firstSeg.end,
                marks: [],
                start: firstSeg.start,
              });
            }
            firstSegInlineStart = firstSeg.text.length;
            break;
          }
          default: {
            break;
          }
        }
      }

      for (let si = 0; si < segLine.segments.length; si += 1) {
        const seg = segLine.segments[si];
        const scanFrom = si === 0 && startsWithText ? firstSegInlineStart : 0;
        if (si > 0 && lineTrailingMarkAttrs && seg.end > seg.start) {
          tokens.push({
            delimiters: [],
            end: seg.end,
            marks: [
              {
                attrs: lineTrailingMarkAttrs,
                end: seg.end,
                start: seg.start,
              },
            ],
            start: seg.start,
          });
        }
        if (scanFrom < seg.text.length) {
          scanInline(
            seg.text,
            scanFrom,
            seg.text.length,
            seg.start,
            options.syntax,
            tokens
          );
        }
      }

      state = nextState;
    }

    const parsed: ParsedBlock = {
      blockAttrs,
      lines,
      stateAfter: state,
      tokens,
    };
    BLOCK_PARSE_CACHE.set(blockNode, { key: cacheKey, parsed });
    return parsed;
  }

  const text = nodeText(blockNode);
  const lines = splitLines(text);
  const tokens: RevealToken[] = [];
  let state = stateBefore;
  let blockAttrs: Record<string, string> = {};

  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li];
    const nextLine =
      li + 1 < lines.length ? lines[li + 1].text : nextBlockFirstLine;
    const [kind, nextState] = advanceLineState(
      line.text,
      state,
      nextLine,
      options.syntax
    );

    if (li === 0) {
      switch (kind) {
        case 'heading': {
          const m = HEADING_RE.exec(line.text);
          blockAttrs = {
            'data-live-markdown-block': 'heading',
            'data-live-markdown-level': String(m ? m[1].length : 1),
          };
          break;
        }
        case 'blockquote': {
          const m = BLOCKQUOTE_RE.exec(line.text);
          const depth = (m?.[1].match(/>/g) ?? ['>']).length;
          blockAttrs = {
            'data-live-markdown-block': 'blockquote',
            'data-live-markdown-quote-depth': String(Math.min(depth, 4)),
          };
          break;
        }
        case 'task': {
          const m = TASK_RE.exec(line.text);
          const checked = m ? m[4].toLowerCase() === 'x' : false;
          const indent = indentLevelOf(m?.[1] ?? '');
          blockAttrs = {
            'data-live-markdown-block': 'task',
            'data-live-markdown-checked': checked ? 'true' : 'false',
            ...(indent > 0 && { 'data-live-markdown-indent': String(indent) }),
          };
          break;
        }
        case 'list-unordered': {
          const m = UNORDERED_LIST_RE.exec(line.text);
          const indent = indentLevelOf(m?.[1] ?? '');
          blockAttrs = {
            'data-live-markdown-block': 'list-item',
            'data-live-markdown-list-kind': 'unordered',
            ...(indent > 0 && { 'data-live-markdown-indent': String(indent) }),
          };
          break;
        }
        case 'list-ordered': {
          const m = ORDERED_LIST_RE.exec(line.text);
          const indent = indentLevelOf(m?.[1] ?? '');
          blockAttrs = {
            'data-live-markdown-block': 'list-item',
            'data-live-markdown-list-kind': 'ordered',
            ...(indent > 0 && { 'data-live-markdown-indent': String(indent) }),
          };
          break;
        }
        case 'hr': {
          blockAttrs = { 'data-live-markdown-block': 'hr' };
          break;
        }
        case 'code-fence-open': {
          blockAttrs = {
            'data-live-markdown-block': 'code-fence',
            'data-live-markdown-fence': 'open',
            ...(nextState.fenceLang && {
              'data-live-markdown-lang': nextState.fenceLang,
            }),
          };
          break;
        }
        case 'code-fence-close': {
          blockAttrs = {
            'data-live-markdown-block': 'code-fence',
            'data-live-markdown-fence': 'close',
          };
          break;
        }
        case 'code-block': {
          blockAttrs = {
            'data-live-markdown-block': 'code-block',
            ...(state.fenceLang && {
              'data-live-markdown-lang': state.fenceLang,
            }),
          };
          break;
        }
        case 'math-fence-open':
        case 'math-fence-close': {
          blockAttrs = {
            'data-live-markdown-block': 'math-fence',
            'data-live-markdown-fence':
              kind === 'math-fence-open' ? 'open' : 'close',
          };
          break;
        }
        case 'math-block': {
          blockAttrs = { 'data-live-markdown-block': 'math-block' };
          break;
        }
        case 'table-header': {
          blockAttrs = { 'data-live-markdown-block': 'table-header' };
          break;
        }
        case 'table-delimiter': {
          blockAttrs = { 'data-live-markdown-block': 'table-delimiter' };
          break;
        }
        case 'table-row': {
          blockAttrs = { 'data-live-markdown-block': 'table-row' };
          break;
        }
        default: {
          blockAttrs = { 'data-live-markdown-block': 'paragraph' };
          break;
        }
      }
    }

    switch (kind) {
      case 'heading': {
        const m = HEADING_RE.exec(line.text);
        if (m) {
          const prefixLen = m[1].length + m[2].length;
          const level = String(m[1].length);
          tokens.push({
            delimiters: [
              {
                end: line.start + prefixLen,
                kind: 'hide',
                start: line.start,
              },
            ],
            end: line.end,
            marks:
              line.end > line.start + prefixLen
                ? [
                    {
                      attrs: {
                        'data-live-markdown-heading': level,
                      },
                      end: line.end,
                      start: line.start + prefixLen,
                    },
                  ]
                : [],
            start: line.start,
          });
          scanInline(
            line.text,
            prefixLen,
            line.text.length,
            line.start,
            options.syntax,
            tokens
          );
        }
        break;
      }
      case 'hr': {
        tokens.push({
          delimiters: [
            {
              end: line.end,
              kind: 'hide',
              start: line.start,
            },
          ],
          end: line.end,
          marks: [],
          start: line.start,
        });
        break;
      }
      case 'blockquote': {
        const m = BLOCKQUOTE_RE.exec(line.text);
        if (m) {
          const prefixLen = m[1].length;
          tokens.push({
            delimiters: [
              {
                end: line.start + prefixLen,
                kind: 'hide',
                start: line.start,
              },
            ],
            end: line.end,
            marks: [],
            start: line.start,
          });
          scanInline(
            line.text,
            prefixLen,
            line.text.length,
            line.start,
            options.syntax,
            tokens
          );
        }
        break;
      }
      case 'task': {
        const m = TASK_RE.exec(line.text);
        if (m) {
          const indentLen = m[1].length;
          const markerStart = line.start + indentLen;
          const bracketOffset =
            line.start + indentLen + m[2].length + m[3].length;
          const prefixLen =
            indentLen + m[2].length + m[3].length + 3 + m[5].length;
          const checked = m[4].toLowerCase() === 'x';
          tokens.push({
            delimiters: [
              {
                end: line.start + prefixLen,
                kind: 'task-marker',
                start: markerStart,
                taskBracketOffset: bracketOffset,
                taskChecked: checked,
              },
            ],
            end: line.start + prefixLen - 1,
            marks:
              checked && line.end > line.start + prefixLen
                ? [
                    {
                      attrs: { 'data-live-markdown-task-done': 'true' },
                      end: line.end,
                      start: line.start + prefixLen,
                    },
                  ]
                : [],
            start: line.start,
          });
          scanInline(
            line.text,
            prefixLen,
            line.text.length,
            line.start,
            options.syntax,
            tokens
          );
        }
        break;
      }
      case 'list-unordered': {
        const m = UNORDERED_LIST_RE.exec(line.text);
        if (m) {
          const indentLen = m[1].length;
          const prefixLen = indentLen + m[2].length + m[3].length;
          tokens.push({
            delimiters: [
              {
                end: line.start + prefixLen,
                kind: 'list-bullet',
                start: line.start + indentLen,
              },
            ],
            end: line.start + prefixLen - 1,
            marks: [],
            start: line.start,
          });
          scanInline(
            line.text,
            prefixLen,
            line.text.length,
            line.start,
            options.syntax,
            tokens
          );
        }
        break;
      }
      case 'list-ordered': {
        const m = ORDERED_LIST_RE.exec(line.text);
        if (m) {
          const indentLen = m[1].length;
          const markerEnd = indentLen + m[2].length;
          const prefixLen = markerEnd + m[3].length;
          tokens.push({
            delimiters: [],
            end: line.start + markerEnd,
            marks: [
              {
                attrs: { 'data-live-markdown': 'list-number' },
                end: line.start + markerEnd,
                start: line.start + indentLen,
              },
            ],
            start: line.start,
          });
          scanInline(
            line.text,
            prefixLen,
            line.text.length,
            line.start,
            options.syntax,
            tokens
          );
        }
        break;
      }
      case 'code-fence-open':
      case 'code-fence-close':
      case 'math-fence-open':
      case 'math-fence-close': {
        if (line.end > line.start) {
          tokens.push({
            delimiters: [
              {
                end: line.end,
                kind: 'hide',
                start: line.start,
              },
            ],
            end: line.end,
            marks: [],
            start: line.start,
          });
        }
        break;
      }
      case 'code-block':
      case 'math-block': {
        break;
      }
      case 'table-header':
      case 'table-delimiter':
      case 'table-row': {
        scanTablePipes(
          line.text,
          line.start,
          options.syntax,
          tokens,
          kind === 'table-delimiter',
          nextState.tableAligns
        );
        break;
      }
      default: {
        scanInline(
          line.text,
          0,
          line.text.length,
          line.start,
          options.syntax,
          tokens
        );
        break;
      }
    }

    state = nextState;
  }

  const parsed: ParsedBlock = {
    blockAttrs,
    lines,
    stateAfter: state,
    tokens,
  };
  BLOCK_PARSE_CACHE.set(blockNode, { key: cacheKey, parsed });
  return parsed;
}

function propagateIncrementalScan(
  cache: DocScanCache,
  count: number,
  firstDiff: number,
  lastDiff: number,
  getBlock: (i: number) => ElementNode | null,
  syntax: ResolvedSyntax
): number[] {
  const dirty: number[] = [];
  const startIdx = Math.max(0, firstDiff - 1);
  let cur =
    startIdx > 0 ? cache.statesAfter[startIdx - 1] : INITIAL_BLOCK_STATE;
  for (let i = startIdx; i < count; i += 1) {
    const blk = getBlock(i);
    if (!blk) break;
    const prevBeforeHash = stateHash(cache.statesBefore[i]);
    const prevAfterHash = stateHash(cache.statesAfter[i]);
    const prevLook = cache.nextLineHashes[i];
    const nextBlk = i + 1 < count ? getBlock(i + 1) : null;
    const nextFirst = nextBlk ? firstLineOf(blockStateText(nextBlk)) : '';
    const nextLook = lookaheadHash(nextFirst);
    const nodeChanged = cache.blockNodes[i] !== blk;
    const nextAfter = advanceBlockState(
      blockStateText(blk),
      cur,
      nextFirst,
      syntax
    );
    const beforeChanged = stateHash(cur) !== prevBeforeHash;
    const lookChanged = nextLook !== prevLook;
    cache.blockNodes[i] = blk;
    cache.statesBefore[i] = cur;
    cache.statesAfter[i] = nextAfter;
    cache.nextLineHashes[i] = nextLook;
    if (nodeChanged || beforeChanged || lookChanged) {
      dirty.push(i);
      if (beforeChanged || lookChanged) {
        cache.pendingDirtyIndices.add(i);
      }
    }
    cur = nextAfter;
    if (
      i > lastDiff &&
      !beforeChanged &&
      !lookChanged &&
      stateHash(nextAfter) === prevAfterHash
    ) {
      break;
    }
  }
  return dirty;
}

export function commitChangedBlockIndices(
  commit: Commit
): readonly number[] | null {
  if (!commit.steps.length) return null;
  const indices = new Set<number>();
  for (const step of commit.steps) {
    if (
      step.kind === 'spliceText' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setProps'
    ) {
      const p = (step as { readonly path?: Path }).path;
      if (Array.isArray(p) && typeof p[0] === 'number') {
        indices.add(p[0]);
      }
      continue;
    }
    if (step.kind === 'setSelection') continue;
    return null;
  }
  return indices.size ? [...indices] : null;
}

export function ensureDocScanCache(
  editor: Editor,
  root: string | undefined,
  options: ResolvedOptions,
  changedIndices?: readonly number[] | null
): readonly [DocScanCache, readonly number[]] {
  const rootKey = root ?? 'main';
  let byRoot = DOC_SCAN_CACHES.get(editor);
  if (!byRoot) {
    byRoot = new Map();
    DOC_SCAN_CACHES.set(editor, byRoot);
  }
  const { docVersion } = editor.state;
  let cache = byRoot.get(rootKey);
  if (
    cache &&
    cache.docVersion === docVersion &&
    cache.optionsKey === options.optionsKey
  ) {
    return [cache, []];
  }

  const count = blockCount(editor, root);
  const readBlock = (i: number): ElementNode | null => {
    const b = blockAt(editor, i, root);
    return b && isElementNode(b) ? b : null;
  };

  if (
    cache &&
    cache.optionsKey === options.optionsKey &&
    cache.blockNodes.length === count &&
    changedIndices &&
    changedIndices.length > 0
  ) {
    let firstDiff = count;
    let lastDiff = -1;
    for (const idx of changedIndices) {
      if (idx >= 0 && idx < count) {
        if (idx < firstDiff) firstDiff = idx;
        if (idx > lastDiff) lastDiff = idx;
      }
    }
    if (lastDiff >= 0 && firstDiff <= lastDiff) {
      const dirty = propagateIncrementalScan(
        cache,
        count,
        firstDiff,
        lastDiff,
        readBlock,
        options.syntax
      );
      cache.docVersion = docVersion;
      return [cache, dirty];
    }
  }

  const nextNodes: ElementNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const blk = readBlock(i);
    if (blk) nextNodes.push(blk);
  }

  if (
    !cache ||
    cache.optionsKey !== options.optionsKey ||
    cache.blockNodes.length !== nextNodes.length
  ) {
    const statesBefore: BlockParserState[] = new Array(nextNodes.length);
    const statesAfter: BlockParserState[] = new Array(nextNodes.length);
    const nextLineHashes: string[] = new Array(nextNodes.length);
    let cur = INITIAL_BLOCK_STATE;
    for (let i = 0; i < nextNodes.length; i += 1) {
      const nextFirst =
        i + 1 < nextNodes.length
          ? firstLineOf(blockStateText(nextNodes[i + 1]))
          : '';
      statesBefore[i] = cur;
      nextLineHashes[i] = lookaheadHash(nextFirst);
      cur = advanceBlockState(
        blockStateText(nextNodes[i]),
        cur,
        nextFirst,
        options.syntax
      );
      statesAfter[i] = cur;
    }
    const dirty: number[] = [];
    if (cache) {
      const limit = Math.min(cache.blockNodes.length, nextNodes.length);
      for (let i = 0; i < limit; i += 1) {
        if (
          cache.blockNodes[i] !== nextNodes[i] ||
          stateHash(cache.statesBefore[i]) !== stateHash(statesBefore[i]) ||
          cache.nextLineHashes[i] !== nextLineHashes[i]
        ) {
          dirty.push(i);
        }
      }
      for (let i = limit; i < nextNodes.length; i += 1) dirty.push(i);
    }
    cache = {
      blockNodes: nextNodes,
      docVersion,
      nextLineHashes,
      optionsKey: options.optionsKey,
      pendingDirtyIndices: new Set(dirty),
      statesAfter,
      statesBefore,
    };
    byRoot.set(rootKey, cache);
    return [cache, dirty];
  }

  let firstDiff = -1;
  let lastDiff = -1;
  for (let i = 0; i < nextNodes.length; i += 1) {
    if (cache.blockNodes[i] !== nextNodes[i]) {
      if (firstDiff === -1) firstDiff = i;
      lastDiff = i;
    }
  }

  const dirty =
    firstDiff !== -1
      ? propagateIncrementalScan(
          cache,
          nextNodes.length,
          firstDiff,
          lastDiff,
          (i) => nextNodes[i] ?? null,
          options.syntax
        )
      : [];

  cache.docVersion = docVersion;
  return [cache, dirty];
}

export function getLeafOffsetInBlock(
  block: ElementNode,
  leafPath: Path
): readonly [number, number] {
  if (leafPath.length === 2 && block.children.length === 1) {
    const child = block.children[0];
    return [0, isTextNode(child) ? child.text.length : 0];
  }
  let offset = 0;
  const walk = (
    node: Descendant,
    curPath: Path
  ): readonly [number, number] | null => {
    if (isTextNode(node)) {
      const start = offset;
      offset += node.text.length;
      if (pathEquals(curPath, leafPath)) return [start, offset];
      return null;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        const hit = walk(node.children[i], [...curPath, i]);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(block, [leafPath[0]]) ?? [0, 0];
}

export function getBlockSelectionSpan(
  editor: Editor,
  block: ElementNode,
  blockIndex: number
): readonly [number, number] | null {
  if (isEditorComposing(editor)) {
    const cached = COMPOSING_REVEAL_CACHE.get(editor)?.get(block);
    if (cached !== undefined) return cached;
  }
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') {
    COMPOSING_REVEAL_CACHE.get(editor)?.delete(block);
    return null;
  }
  const [startPt, endPt] =
    pathCompare(sel.anchor.path, sel.focus.path) < 0 ||
    (pathEquals(sel.anchor.path, sel.focus.path) &&
      sel.anchor.offset <= sel.focus.offset)
      ? [sel.anchor, sel.focus]
      : [sel.focus, sel.anchor];
  if (blockIndex < startPt.path[0] || blockIndex > endPt.path[0]) {
    COMPOSING_REVEAL_CACHE.get(editor)?.delete(block);
    return null;
  }
  const totalLen = nodeText(block).length;
  const selStart =
    blockIndex === startPt.path[0]
      ? getLeafOffsetInBlock(block, startPt.path)[0] + startPt.offset
      : 0;
  const selEnd =
    blockIndex === endPt.path[0]
      ? getLeafOffsetInBlock(block, endPt.path)[0] + endPt.offset
      : totalLen;
  const span: readonly [number, number] = [selStart, selEnd];
  let compMap = COMPOSING_REVEAL_CACHE.get(editor);
  if (!compMap) {
    compMap = new Map();
    COMPOSING_REVEAL_CACHE.set(editor, compMap);
  }
  compMap.set(block, span);
  return span;
}

const isOffsetInsideInlineBackticks = (
  text: string,
  limit: number
): boolean => {
  let openTicks = 0;
  let i = 0;
  const end = Math.min(limit, text.length);

  while (i < end) {
    if (openTicks === 0 && text.charCodeAt(i) === 0x5c) {
      i += 2;
      continue;
    }

    if (text.charCodeAt(i) === 0x60) {
      let run = 1;
      while (i + run < text.length && text.charCodeAt(i + run) === 0x60) {
        run += 1;
      }
      if (openTicks === 0) {
        openTicks = run;
      } else if (openTicks === run) {
        openTicks = 0;
      }
      i += run;
      continue;
    }

    i += 1;
  }

  return openTicks > 0;
};

/**
 * Returns true when `point` (or the collapsed selection anchor) sits inside a
 * fenced code block (```` ``` ```` or `~~~`), on a fence delimiter line, or
 * inside an inline backtick code span. Backed by the incremental document scan
 * cache so cross-block fence state stays O(1) amortized on edits.
 */
export function isLiveMarkdownCodeContext(
  editor: Editor,
  point?: Point
): boolean {
  let targetPoint: Point;
  let root: string | undefined;

  if (point) {
    targetPoint = point;
  } else {
    const sel = selectionGet(editor);
    if (!sel || sel.kind !== 'text' || !rangeIsCollapsed(sel)) return false;
    targetPoint = sel.anchor;
    ({ root } = sel);
  }

  const blockIndex = targetPoint.path[0];
  if (typeof blockIndex !== 'number') return false;
  const block = blockAt(editor, blockIndex, root);
  if (!block || !isElementNode(block)) return false;

  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, root, options);
  let state = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  const nextBlock = blockAt(editor, blockIndex + 1, root);
  const nextFirst =
    nextBlock && isElementNode(nextBlock)
      ? firstLineOf(blockStateText(nextBlock))
      : '';
  const offsetInBlock =
    getLeafOffsetInBlock(block, targetPoint.path)[0] + targetPoint.offset;

  if (!hasInlineElementChild(block)) {
    const lines = splitLines(nodeText(block));
    for (let li = 0; li < lines.length; li += 1) {
      const line = lines[li];
      const nextLine = li + 1 < lines.length ? lines[li + 1].text : nextFirst;
      const [kind, nextState] = advanceLineState(
        line.text,
        state,
        nextLine,
        options.syntax
      );
      if (offsetInBlock >= line.start && offsetInBlock <= line.end) {
        if (
          kind === 'code-block' ||
          kind === 'code-fence-open' ||
          kind === 'code-fence-close'
        ) {
          return true;
        }
        return isOffsetInsideInlineBackticks(
          line.text,
          offsetInBlock - line.start
        );
      }
      state = nextState;
    }
    return false;
  }

  const segLines = buildSegmentedLines(block);
  const targetChildIndex = targetPoint.path[1];
  for (let li = 0; li < segLines.length; li += 1) {
    const segLine = segLines[li];
    const nextLine =
      li + 1 < segLines.length ? segLines[li + 1].stateText : nextFirst;
    const [kind, nextState] = advanceLineState(
      segLine.stateText,
      state,
      nextLine,
      options.syntax
    );
    if (offsetInBlock >= segLine.start && offsetInBlock <= segLine.end) {
      if (
        kind === 'code-block' ||
        kind === 'code-fence-open' ||
        kind === 'code-fence-close'
      ) {
        return true;
      }
      const matchedSeg =
        typeof targetChildIndex === 'number'
          ? segLine.segments.find(
              (seg) =>
                targetChildIndex >= seg.startChildIndex &&
                targetChildIndex <= seg.endChildIndex &&
                offsetInBlock >= seg.start &&
                offsetInBlock <= seg.end
            )
          : segLine.segments.find(
              (seg) => offsetInBlock >= seg.start && offsetInBlock <= seg.end
            );
      if (matchedSeg) {
        return isOffsetInsideInlineBackticks(
          matchedSeg.text,
          offsetInBlock - matchedSeg.start
        );
      }
      return false;
    }
    state = nextState;
  }

  return false;
}
