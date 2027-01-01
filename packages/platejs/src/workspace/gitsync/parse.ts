import { sha256HexSync } from '../../internal/edge-crypto';
import {
  detectConventions,
  type Fence,
  findUnsafeInlineSyntax,
  type Heading,
  inferDialect,
  isIndentedCode,
  isListStart,
  isQuoteLine,
  isReferenceDefLine,
  isTableRow,
  isTableSeparator,
  isThematicBreak,
  joinLines,
  matchAtxHeading,
  matchFenceClose,
  matchFenceOpen,
  matchSetextLevel,
  parseLeadingFrontmatter,
  type SplitLine,
  splitLinesPreservingOffsets,
} from './markdown';
import {
  findEsmEnd,
  findJsxEnd,
  isHtmlCommentStart,
  isMdxCommentStart,
  isMdxEsmStart,
  matchJsxStart,
} from './mdx-scanners';
import type {
  GitDialect,
  GitSourceDiagnostic,
  GitSourceDocument,
  GitSourceUnit,
  GitSourceUnitKind,
  ParseGitSourceOptions,
} from './types';

type Reader = Readonly<{
  body: string;
  dialect: GitDialect;
  lines: readonly SplitLine[];
}>;
type Block = Readonly<{
  /** The index of its last line. */
  end: number;
  heading?: Heading;
  kind?: GitSourceUnitKind;
  /** Set when the block does not end. Then it takes the rest of the file. */
  problem?: Pick<GitSourceDiagnostic, 'code' | 'message'>;
  /** Why a visual editor cannot change it, when its text alone does not say so. */
  reason?: string;
}>;

const isBlank = (line: SplitLine | undefined) => line?.text.trim() === '';
/** Whether a line belongs to the list item or definition above it. */
const isContinuation = (text: string) => /^(?: {2}|\t)/.test(text);

function findLine(
  lines: readonly SplitLine[],
  start: number,
  test: (text: string) => boolean
): number | null {
  for (let at = start; at < lines.length; at += 1) {
    if (test(lines[at].text)) return at;
  }
  return null;
}
/** The last line of a run where the test holds. The first line always belongs to it. */
function runEnd(
  lines: readonly SplitLine[],
  start: number,
  test: (text: string) => boolean
): number {
  let end = start;
  while (end + 1 < lines.length && test(lines[end + 1].text)) end += 1;
  return end;
}
/** The same for a run that blank lines can interrupt. */
function looseRunEnd(
  lines: readonly SplitLine[],
  start: number,
  test: (text: string) => boolean,
  testBehindBlank = test
): number {
  let end = start;
  for (;;) {
    let next = end + 1;
    while (isBlank(lines[next])) next += 1;
    const isFit = next === end + 1 ? test : testBehindBlank;
    if (next >= lines.length || !isFit(lines[next].text)) return end;
    end = next;
  }
}

/** Whether a line ends the list or the paragraph above it, without a blank line between them. */
const startsBlock = (text: string, dialect: GitDialect): boolean =>
  matchAtxHeading(text) !== null ||
  isThematicBreak(text) ||
  matchFenceOpen(text) !== null ||
  isQuoteLine(text) ||
  (dialect === 'mdx' && (isMdxEsmStart(text) || matchJsxStart(text) !== null));

function readOpaqueBlock(
  { body, dialect, lines }: Reader,
  start: number
): Block | null {
  const { text } = lines[start];
  const opaque = (
    kind: GitSourceUnitKind,
    end: number | null,
    code: GitSourceDiagnostic['code'],
    message: string
  ): Block =>
    end === null
      ? { end: lines.length - 1, kind, problem: { code, message } }
      : { end, kind };
  const findEnd = (mark: string) =>
    findLine(lines, start, (line) => line.includes(mark));
  if (isHtmlCommentStart(text)) {
    const message = 'Unbalanced HTML comment starting at';
    const end = findEnd('-->');
    return opaque('html-comment', end, 'unbalanced-html-comment', message);
  }
  if (dialect !== 'mdx') return null;
  if (isMdxEsmStart(text)) {
    const message = 'Unbalanced MDX import/export statement at';
    const end = findEsmEnd(lines, start);
    return opaque('mdx-esm', end, 'unbalanced-mdx-esm', message);
  }
  if (isMdxCommentStart(text)) {
    const message = 'Unbalanced MDX comment starting at';
    return opaque('mdx-jsx', findEnd('*/}'), 'unbalanced-mdx-jsx', message);
  }
  const name = matchJsxStart(text);
  if (name === null) return null;
  const message = `Unbalanced MDX JSX block <${name || 'Fragment'}> at`;
  const end = findJsxEnd(body, lines, start, name);
  return opaque('mdx-jsx', end, 'unbalanced-mdx-jsx', message);
}

function readParagraph({ dialect, lines }: Reader, start: number): Block {
  const end = runEnd(
    lines,
    start,
    (text) =>
      text.trim() !== '' &&
      matchSetextLevel(text) === null &&
      !startsBlock(text, dialect) &&
      !isListStart(text) &&
      !isHtmlCommentStart(text) &&
      !isReferenceDefLine(text) &&
      !(dialect === 'mdx' && isMdxCommentStart(text))
  );
  const level = matchSetextLevel(lines[end + 1]?.text ?? '');
  if (!level) return { end };
  const title = lines.slice(start, end + 1).map(({ text }) => text.trim());
  return {
    end: end + 1,
    heading: { level, text: title.join(' ') },
    reason: 'setext-heading',
  };
}

/** The block that starts on a line with text. */
function readBlock(reader: Reader, start: number): Block {
  const { dialect, lines } = reader;
  const { text } = lines[start];
  const fence = matchFenceOpen(text);
  if (fence) {
    const end = findLine(lines, start + 1, (line) =>
      matchFenceClose(line, fence)
    );
    if (end !== null) return { end };
    const message = `Unclosed ${fence.char.repeat(fence.length)} code fence starting at`;
    const problem = { code: 'unclosed-fence', message } as const;
    return { end: lines.length - 1, problem };
  }
  const opaque = readOpaqueBlock(reader, start);
  if (opaque) return opaque;
  if (isReferenceDefLine(text)) {
    const isMore = (line: string) =>
      isReferenceDefLine(line) || isContinuation(line);
    return { end: runEnd(lines, start, isMore), kind: 'reference-defs' };
  }
  const heading = matchAtxHeading(text);
  if (heading) return { end: start, heading };
  if (isThematicBreak(text)) return { end: start };
  if (isQuoteLine(text)) {
    const isMore = (line: string) =>
      isQuoteLine(line) ||
      (line.trim() !== '' && !isListStart(line) && !matchAtxHeading(line));
    return { end: runEnd(lines, start, isMore) };
  }
  if (isListStart(text)) {
    let inner: Fence | null = null;
    const isItem = (line: string) => {
      if (inner) {
        if (matchFenceClose(line.trimStart(), inner)) inner = null;
        return true;
      }
      if (/^ {2}/.test(line)) inner = matchFenceOpen(line.trimStart());
      return isListStart(line) || isContinuation(line);
    };
    const isMore = (line: string) =>
      isItem(line) || !startsBlock(line, dialect);
    return { end: looseRunEnd(lines, start, isMore, isItem) };
  }
  if (isTableRow(text) && isTableSeparator(lines[start + 1]?.text ?? '')) {
    return { end: runEnd(lines, start + 1, isTableRow) };
  }
  if (isIndentedCode(text)) {
    const end = looseRunEnd(lines, start, isIndentedCode);
    return { end, reason: 'indented-code-block' };
  }
  return readParagraph(reader, start);
}

/**
 * Partitions a `.md` or `.mdx` file into ordered top-level source units preserving exact raw spans,
 * BOM, EOLs, frontmatter, MDX ESM/JSX islands, HTML comments, reference definitions, and heading paths.
 */
export function parseGitSourceDocument(
  source: string,
  options?: ParseGitSourceOptions
): GitSourceDocument {
  const dialect = inferDialect(options);
  const bom = source.startsWith('\uFEFF');
  const body = bom ? source.slice(1) : source;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = splitLinesPreservingOffsets(body);
  const reader: Reader = { body, dialect, lines };
  const diagnostics: GitSourceDiagnostic[] = [];
  const units: GitSourceUnit[] = [];
  const idCounts = new Map<string, number>();
  let headings: readonly Heading[] = [];
  let at = 0;

  const passBlankLines = (): string => {
    const from = at;
    while (isBlank(lines[at])) at += 1;
    return lines
      .slice(from, at)
      .map((line) => line.text + line.eol)
      .join('');
  };
  const addUnit = (block: Block, fixedId?: string) => {
    const { end, heading, kind = 'markdown', problem } = block;
    const { lineNumber: startLine, startOffset } = lines[at];
    const raw = joinLines(lines.slice(at, end + 1));
    const rawDigest = sha256HexSync(raw);
    const base = `u_${kind.replace('-', '_')}_${rawDigest.slice(0, 8)}`;
    const count = idCounts.get(base) ?? 0;
    if (!fixedId) idCounts.set(base, count + 1);
    if (problem) {
      const message = `${problem.message} line ${startLine}`;
      diagnostics.push({ code: problem.code, line: startLine, message });
    }
    if (heading) {
      const above = headings.filter(({ level }) => level < heading.level);
      headings = [...above, heading];
    }
    const editabilityReason =
      block.reason ??
      (kind === 'markdown'
        ? findUnsafeInlineSyntax(raw, dialect)
        : `opaque-${kind}`);
    at = end + 1;
    units.push({
      editable: editabilityReason === undefined,
      ...(editabilityReason ? { editabilityReason } : {}),
      endLine: lines[end].lineNumber,
      endOffset: startOffset + raw.length,
      ...(heading
        ? { headingLevel: heading.level, headingText: heading.text }
        : {}),
      id: fixedId ?? (count === 0 ? base : `${base}_${count}`),
      kind,
      raw,
      rawDigest,
      sectionPath: headings.map(({ text }) => text),
      separatorAfter: lines[end].eol + passBlankLines(),
      startLine,
      startOffset,
    });
  };

  const frontmatter = parseLeadingFrontmatter(lines);
  const leadingPrefix = frontmatter ? '' : passBlankLines();
  if (frontmatter) {
    const reason = 'frontmatter-uses-structured-patch';
    const end = frontmatter.endLine - 1;
    addUnit({ end, kind: 'frontmatter', reason }, 'u_frontmatter');
  }
  while (at < lines.length) addUnit(readBlock(reader, at));
  return {
    baseSourceSha256: sha256HexSync(source),
    bom,
    conventions: detectConventions(lines, eol),
    dialect,
    diagnostics,
    eol,
    frontmatter,
    leadingPrefix,
    source,
    trailingNewline: body.endsWith('\n'),
    units,
  };
}
