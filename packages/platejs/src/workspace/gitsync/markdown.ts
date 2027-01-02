import type {
  GitDialect,
  GitFrontmatterBlock,
  GitMarkdownConventions,
  ParseGitSourceOptions,
} from './types';

export type SplitLine = Readonly<{
  eol: string;
  lineNumber: number;
  startOffset: number;
  text: string;
}>;

export function splitLinesPreservingOffsets(source: string): SplitLine[] {
  const lines: SplitLine[] = [];
  for (const found of source.matchAll(/([^\n]*?)(\r?\n|$)/g)) {
    const [all, text, eol] = found;
    if (!all) continue;
    const lineNumber = lines.length + 1;
    lines.push({ eol, lineNumber, startOffset: found.index, text });
  }
  return lines;
}
/** The text of some lines, without the line break of the last one. */
export const joinLines = (lines: readonly SplitLine[]): string =>
  lines
    .map(({ eol, text }, index) =>
      index < lines.length - 1 ? text + eol : text
    )
    .join('');

export const countLinesBefore = (text: string, offset: number): number =>
  text.slice(0, offset).split('\n').length - 1;
/** Decodes percent codes. Text with a broken code stays as it is. */
export function decodePercent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function inferDialect(options: ParseGitSourceOptions = {}): GitDialect {
  const isMdx = options.filePath?.toLowerCase().endsWith('.mdx');
  return options.dialect ?? (isMdx ? 'mdx' : 'md');
}

/** The first line that says something must be a setting. Otherwise, the fences are rules around a text. */
const FIRST_SETTING = {
  toml: /^\s*(?:\[[^\]]+\]\s*$|(?:"(?:\\.|[^"])+"|'[^']+'|[\w.-]+)\s*=)/,
  yaml: /^\s*(?:\{|\?(?:\s|$)|(?:"(?:\\.|[^"])+"|'(?:''|[^'])+'|[^\s#][^#]*?)\s*:(?:\s|$))/,
};
export function parseLeadingFrontmatter(
  lines: readonly SplitLine[]
): GitFrontmatterBlock | null {
  const openFence = lines[0]?.text.trimEnd();
  if (openFence !== '---' && openFence !== '+++') return null;
  const format = openFence === '---' ? 'yaml' : 'toml';
  const end = lines.findIndex(({ text }, index) => {
    const fence = text.trimEnd();
    const isFence =
      fence === openFence || (format === 'yaml' && fence === '...');
    return index > 0 && isFence;
  });
  const inner = lines.slice(1, Math.max(1, end));
  const first = inner.find(({ text }) => /^\s*[^\s#]/.test(text));
  if (!first || !FIRST_SETTING[format].test(first.text)) return null;
  const raw = joinLines(lines.slice(0, end + 1));
  return {
    closeFence: lines[end].text.trimEnd(),
    endLine: end + 1,
    endOffset: raw.length,
    format,
    openFence,
    raw,
    startLine: 1,
    startOffset: 0,
    value: inner.map(({ text }) => text).join('\n'),
  };
}

export type Fence = Readonly<{ char: '`' | '~'; length: number }>;
export function matchFenceOpen(line: string): Fence | null {
  const [, run, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
  if (!run || (run.startsWith('`') && rest.includes('`'))) return null;
  return { char: run.startsWith('`') ? '`' : '~', length: run.length };
}
export function matchFenceClose(line: string, fence: Fence): boolean {
  const run = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1] ?? '';
  return run.startsWith(fence.char) && run.length >= fence.length;
}
/** Which lines are code between fences. The fences count too. In a list, a fence can be at any column. */
export function findFencedLines(
  lines: readonly string[],
  isNested = false
): readonly boolean[] {
  let fence: Fence | null = null;
  return lines.map((line) => {
    const text = isNested ? line.trimStart() : line;
    if (!fence) {
      fence = matchFenceOpen(text);
      return fence !== null;
    }
    if (matchFenceClose(text, fence)) fence = null;
    return true;
  });
}

/** Whether a line is code because of its indent. Nothing else can start on it. */
export const isIndentedCode = (line: string): boolean =>
  /^(?: {4}|\t)/.test(line);
export const isReferenceDefLine = (line: string): boolean =>
  /^ {0,3}\[[^\]]+\]:\s*\S/.test(line);
export type Heading = Readonly<{ level: number; text: string }>;
export function matchAtxHeading(line: string): Heading | null {
  const [, marks, text = ''] =
    /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/.exec(line) ?? [];
  return marks ? { level: marks.length, text: text.trim() } : null;
}
export function matchSetextLevel(line: string): 1 | 2 | null {
  const mark = /^ {0,3}(=|-)\1*[ \t]*$/.exec(line)?.[1];
  if (!mark) return null;
  return mark === '=' ? 1 : 2;
}
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
export const isThematicBreak = (line: string): boolean => RULE.test(line);
export const isListStart = (line: string): boolean =>
  /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]/.test(line);
export const isQuoteLine = (line: string): boolean => /^ {0,3}>/.test(line);
export const isTableRow = (line: string): boolean =>
  line.includes('|') && !isIndentedCode(line);
export const isTableSeparator = (line: string): boolean =>
  /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/.test(line);

/** An escape, a code span, or backticks without an end. Only the second has group 2. */
const CODE_SPAN = /\\[^]|(`+)(?!`)(?:([^]*?[^`])\1(?!`))?/g;
/** Puts spaces in place of inline code, so that every other character keeps its place. */
export const stripCommonMarkCodeSpans = (text: string): string =>
  text.replaceAll(CODE_SPAN, (all, _ticks, code?: string) =>
    code === undefined ? all : all.replaceAll(/[^\n]/g, ' ')
  );

/** Why an editor for rich text must not touch this Markdown, if there is a reason. */
export function findUnsafeInlineSyntax(
  raw: string,
  dialect: GitDialect
): string | undefined {
  const lines = raw.split(/\r?\n/);
  const isFenced = findFencedLines(lines);
  const prose = stripCommonMarkCodeSpans(
    lines
      .map((line, index) =>
        isFenced[index] || isIndentedCode(line) ? '' : line
      )
      .join('\n')
  );
  if (/<!--|-->/.test(prose)) return 'inline-html-comment';
  if (/<\/?[a-z][\w.:-]*(?:[\s/>]|$)/im.test(prose)) {
    return 'inline-html-or-jsx';
  }
  const hasBrace = prose.replaceAll(/\\[^]/g, '').includes('{');
  return dialect === 'mdx' && hasBrace ? 'inline-mdx-expression' : undefined;
}

/** The marks that a file uses, taken from the first place where it uses each. */
export function detectConventions(
  lines: readonly SplitLine[],
  eol: '\n' | '\r\n'
): GitMarkdownConventions {
  const texts = lines.map(({ text }) => text);
  const isFenced = findFencedLines(texts);
  const prose = texts.filter((_, index) => !isFenced[index]);
  const fence = texts[isFenced.indexOf(true)]?.trim();
  const findMark = <Mark extends string>(pattern: RegExp, usual: Mark) => {
    const line = prose.find((text) => pattern.test(text));
    return ((line && pattern.exec(line)?.[1]) || usual) as Mark;
  };
  const findPair = (underscore: RegExp, star: RegExp) => {
    const line = prose.find((text) => underscore.test(text) || star.test(text));
    return line && underscore.test(line) ? '_' : '*';
  };
  return {
    bulletChar: findMark<'*' | '+' | '-'>(/^ {0,3}([-*+])[ \t]/, '-'),
    emphasisChar: findPair(
      /(?:^|[^\w_])_[^\s_][^_]*_(?:$|[^\w_])/,
      /(?:^|[^*])\*[^\s*][^*]*\*(?:$|[^*])/
    ),
    eol,
    fenceChar: fence?.startsWith('~') ? '~' : '`',
    ruleChar: findMark<'*' | '-' | '_'>(RULE, '-'),
    strongChar: findPair(/__[^\s_][^_]*__/, /\*\*[^\s*][^*]*\*\*/),
  };
}
