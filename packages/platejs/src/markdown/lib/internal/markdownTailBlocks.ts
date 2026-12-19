import type { RootContent as MdRootContent } from '../mdast';
import type { CompiledMarkdownMappings } from './markdownMappings';
import {
  getMarkdownParser,
  type MarkdownRuntime,
  samePlugins,
} from './markdownRuntime';
import type { MarkdownTagRegistry } from './markdownTags';

export type MarkdownTailGrammar = Readonly<{
  attention: 'cjkFriendly' | 'commonmark' | null;
  math: boolean;
  strikethrough: 'cjkFriendly' | 'gfm' | null;
  table: boolean;
}>;

export type MarkdownTailHealOptions = Readonly<{
  grammar: MarkdownTailGrammar;
  incompleteLinks: 'placeholder' | 'text';
  mode: 'blocks' | 'inline';
  tags: MarkdownTagRegistry;
}>;

export type HealedMarkdownTail = Readonly<{
  healed: string;
  heldSuffix: string;
  modified: boolean;
  rawHtmlTail: boolean;
}>;

const TAIL_GRAMMAR_PROBE =
  'a**「b」**\n\n**b**\n\na~~「b」~~\n\n~~b~~\n\n$a$\n\n| a |\n| - |\n| b |';

const tailGrammars = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{
    grammar: MarkdownTailGrammar;
    remarkPlugins: readonly unknown[];
  }>
>();

const hasNodeType = (
  node: MdRootContent | undefined,
  type: string
): boolean => {
  if (!node) return false;
  if (node.type === type) return true;
  if ('children' in node) {
    return node.children.some((child) => hasNodeType(child, type));
  }

  return false;
};

export const probeMarkdownTailGrammar = (
  runtime: MarkdownRuntime
): MarkdownTailGrammar => {
  const { remarkPlugins } = runtime.options;
  const cached = tailGrammars.get(runtime.formats);

  if (cached && samePlugins(cached, remarkPlugins)) return cached.grammar;

  let grammar: MarkdownTailGrammar = {
    attention: null,
    math: false,
    strikethrough: null,
    table: false,
  };

  try {
    const { children } = getMarkdownParser(runtime).parse(TAIL_GRAMMAR_PROBE);
    const [cjkStrong, strong, cjkDelete, deleted, mathNode, tableNode] =
      children;

    grammar = {
      attention: hasNodeType(strong, 'strong')
        ? hasNodeType(cjkStrong, 'strong')
          ? 'cjkFriendly'
          : 'commonmark'
        : null,
      math: hasNodeType(mathNode, 'inlineMath'),
      strikethrough: hasNodeType(deleted, 'delete')
        ? hasNodeType(cjkDelete, 'delete')
          ? 'cjkFriendly'
          : 'gfm'
        : null,
      table: tableNode?.type === 'table',
    };
  } catch {
    // Keep conservative default grammar if a custom parser rejects the probe.
  }

  tailGrammars.set(runtime.formats, { grammar, remarkPlugins });

  return grammar;
};

const MAX_INCOMPLETE_TAG_LENGTH = 256;
export const MAX_INLINE_HEAL_WINDOW = 4096;
export const MAX_HELD_MARKERS = 3;

const isInsideInlineCodeAt = (
  source: string,
  limit: number,
  blockStart = 0
): boolean => {
  const start = Math.max(0, blockStart);
  let openTicks = 0;

  for (let i = start; i < limit; i++) {
    const ch = source[i];

    // Blank lines end any CommonMark paragraph and reset open inline code spans.
    if (ch === '\n') {
      let next = i + 1;

      while (
        next < limit &&
        (source[next] === ' ' || source[next] === '\t' || source[next] === '>')
      ) {
        next += 1;
      }
      if (next < limit && source[next] === '\n') {
        openTicks = 0;
        i = next;
        continue;
      }
    }

    if (openTicks > 0) {
      if (ch === '`') {
        let end = i;

        while (end < limit && source[end] === '`') end += 1;
        if (end - i === openTicks) openTicks = 0;
        i = end - 1;
      }
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '`') {
      let end = i;

      while (end < limit && source[end] === '`') end += 1;
      openTicks = end - i;
      i = end - 1;
    }
  }

  return openTicks > 0;
};

/** Streaming preview only: hide a bounded trailing `<...` that may still become a registered tag. */
export const trimIncompleteRegisteredTag = (
  source: string,
  tags: MarkdownTagRegistry,
  blockStart = 0
): string => {
  const lt = source.lastIndexOf('<');

  if (
    lt === -1 ||
    source.length - lt > MAX_INCOMPLETE_TAG_LENGTH ||
    /[>\n\r]/.test(source.slice(lt)) ||
    isInsideInlineCodeAt(source, lt, blockStart)
  ) {
    return source;
  }
  let backslashes = 0;

  for (let i = lt - 1; i >= blockStart && source[i] === '\\'; i--) {
    backslashes += 1;
  }
  if (backslashes % 2 === 1) return source;

  const match = /^<\/?([A-Za-z][\w-]*)?/.exec(source.slice(lt));

  if (!match) return source;
  const name = match[1] ?? '';
  const typingName = match[0].length === source.length - lt;
  const couldBeTag = typingName
    ? [...tags.keys()].some((tag) => tag.startsWith(name))
    : tags.has(name);

  return couldBeTag ? source.slice(0, lt) : source;
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const CONTAINER_PREFIX_RE =
  /^(?:[ \t]*>[ \t]?|[ \t]*(?:[*+-]|\d{1,9}[.)])[ \t]+)*/;
const BLOCK_START_RE =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|(?:[*+-]|\d{1,9}[.)])[ \t])/;
export const INDENTED_CODE_RE = /^(?: {4}|\t)/;
const MATH_FENCE_RE = /^ {0,3}\$\$[ \t]*$/;
export const BLANK_RE = /^[ \t]*$/;
export const RAW_HTML_BLOCKS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [
    /^ {0,3}<(?:pre|script|style|textarea)(?=[ \t>]|$)/i,
    /<\/(?:pre|script|style|textarea)>/i,
  ],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [/^ {0,3}<![A-Za-z]/, />/],
];

export const matchFenceOpen = (
  line: string,
  pattern: RegExp = FENCE_RE
): Readonly<{ char: string; length: number }> | null => {
  const match = pattern.exec(line);

  if (
    !match ||
    (!match[1].startsWith('~') &&
      line.slice(match[0].length).includes(match[1][0]))
  ) {
    return null;
  }

  return { char: match[1][0], length: match[1].length };
};

export const isFenceClose = (
  line: string,
  fence: Readonly<{ char: string; length: number }>,
  pattern: RegExp = FENCE_RE
): boolean => {
  const match = pattern.exec(line);

  return (
    match !== null &&
    match[1].startsWith(fence.char) &&
    match[1].length >= fence.length &&
    BLANK_RE.test(line.slice(match[0].length))
  );
};
const TYPE6_HTML_TAG_RE =
  /^ {0,3}<\/?(address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \t/>]|$)/i;
export const THEMATIC_BREAK_LINE_RE =
  /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/;

// Linear character scan to avoid quadratic regex backtracking on long lines.
const parseType7HtmlTagName = (line: string): string | null => {
  let i = 0;

  while (i < 3 && i < line.length && line[i] === ' ') i += 1;
  if (line[i] !== '<') return null;
  i += 1;
  const closing = line[i] === '/';

  if (closing) i += 1;
  const nameStart = i;

  if (i >= line.length || !/[A-Za-z]/.test(line[i])) return null;
  i += 1;
  while (i < line.length && /[A-Za-z0-9-]/.test(line[i])) i += 1;
  const name = line.slice(nameStart, i);

  if (closing) {
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  } else if (i < line.length && line[i] !== '>' && line[i] !== '/') {
    if (!/[ \t]/.test(line[i])) return null;
    while (i < line.length && line[i] !== '>' && line[i] !== '<') i += 1;
  } else if (line[i] === '/') {
    i += 1;
  }
  if (line[i] !== '>') return null;
  i += 1;

  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;

  return i === line.length ? name : null;
};

export const isPartialTableSeparator = (line: string): boolean => {
  const trimmed = line.trim();

  if (!trimmed) return true;
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed;
  const parts = inner.split('|');

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim();
    const isLast = i === parts.length - 1;

    if (isLast) {
      if (!/^:?-{0,}:?$/.test(part)) return false;
    } else if (!/^:?-{1,}:?$/.test(part)) {
      return false;
    }
  }

  return true;
};

type BlockScanResult = Readonly<{
  activeBlockStart: number;
  inFence: boolean;
  inIndentedCode: boolean;
  inMathBlock: boolean;
  inRawHtml: boolean;
  inRawHtmlBeforeTrailingNewlines: boolean;
  mathBodyStart: number;
}>;

const startsType6Or7HtmlBlock = (
  line: string,
  tags: MarkdownTagRegistry
): boolean => {
  const m6 = TYPE6_HTML_TAG_RE.exec(line);

  if (m6) return !tags.has(m6[1]) && !tags.has(m6[1].toLowerCase());
  const name7 = parseType7HtmlTagName(line);

  if (name7) return !tags.has(name7) && !tags.has(name7.toLowerCase());

  return false;
};

export const scanMarkdownTailBlocks = (
  source: string,
  allowMath: boolean,
  tags: MarkdownTagRegistry
): BlockScanResult => {
  let offset = 0;
  const state: {
    fence: { char: string; inContainer: boolean; length: number } | null;
    inMathBlock: boolean;
    inType6Html: boolean;
    mathBodyStart: number;
    rawEnd: RegExp | null;
    singleLineRawHtml: boolean;
  } = {
    fence: null,
    inMathBlock: false,
    inType6Html: false,
    mathBodyStart: -1,
    rawEnd: null,
    singleLineRawHtml: false,
  };
  let inIndentedCode = false;
  let activeBlockStart = 0;
  let afterBlank = true;
  let strippedEnd = source.length;

  while (
    strippedEnd > 0 &&
    (source[strippedEnd - 1] === '\n' || source[strippedEnd - 1] === '\r')
  ) {
    strippedEnd -= 1;
  }
  let inRawHtmlBeforeTrailingNewlines = false;

  const stripContainerPrefix = (line: string): string => {
    const match = CONTAINER_PREFIX_RE.exec(line);

    return match ? line.slice(match[0].length) : line;
  };

  const enterLineBlock = (line: string, nl: number) => {
    state.singleLineRawHtml = false;
    const inner = stripContainerPrefix(line);
    const directFence = matchFenceOpen(line);
    const openFence = directFence ?? matchFenceOpen(inner);

    if (openFence) {
      state.fence = {
        char: openFence.char,
        inContainer: !directFence,
        length: openFence.length,
      };
    } else if (allowMath && MATH_FENCE_RE.test(line)) {
      state.inMathBlock = true;
      state.mathBodyStart = nl === -1 ? source.length : nl + 1;
    } else {
      const raw = RAW_HTML_BLOCKS.find(([start]) => start.test(line));

      if (raw) {
        if (raw[1].test(line)) {
          state.singleLineRawHtml = true;
        } else {
          state.rawEnd = raw[1];
        }
      } else if (startsType6Or7HtmlBlock(line, tags)) {
        state.inType6Html = true;
      }
    }
  };

  while (offset < source.length) {
    const nl = source.indexOf('\n', offset);
    const lineEnd = nl === -1 ? source.length : nl;
    const contentEnd =
      lineEnd > offset && source[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;
    const line = source.slice(offset, contentEnd);

    if (state.fence) {
      state.singleLineRawHtml = false;
      const closeTarget = state.fence.inContainer
        ? stripContainerPrefix(line)
        : line;

      if (isFenceClose(closeTarget, state.fence)) {
        state.fence = null;
        afterBlank = true;
        activeBlockStart = nl === -1 ? source.length : nl + 1;
      }
    } else if (state.inMathBlock) {
      state.singleLineRawHtml = false;
      if (MATH_FENCE_RE.test(line)) {
        state.inMathBlock = false;
        state.mathBodyStart = -1;
        afterBlank = true;
        activeBlockStart = nl === -1 ? source.length : nl + 1;
      }
    } else if (state.rawEnd) {
      state.singleLineRawHtml = false;
      if (state.rawEnd.test(line)) {
        state.rawEnd = null;
        state.singleLineRawHtml = true;
        afterBlank = true;
        activeBlockStart = nl === -1 ? source.length : nl + 1;
      }
    } else if (state.inType6Html) {
      state.singleLineRawHtml = false;
      if (BLANK_RE.test(line)) {
        state.inType6Html = false;
        afterBlank = true;
        activeBlockStart = nl === -1 ? source.length : nl + 1;
      }
    } else if (inIndentedCode) {
      state.singleLineRawHtml = false;
      const inner = stripContainerPrefix(line);

      if (!BLANK_RE.test(inner) && !INDENTED_CODE_RE.test(inner)) {
        inIndentedCode = false;
        activeBlockStart = offset;
        afterBlank = false;
        enterLineBlock(line, nl);
      }
    } else if (BLANK_RE.test(line)) {
      state.singleLineRawHtml = false;
      afterBlank = true;
      if (nl !== -1) {
        activeBlockStart = nl + 1;
      }
    } else {
      if (afterBlank) {
        activeBlockStart = offset;
        afterBlank = false;
        const inner = stripContainerPrefix(line);

        if (INDENTED_CODE_RE.test(line) || INDENTED_CODE_RE.test(inner)) {
          inIndentedCode = true;
          if (offset < strippedEnd) {
            inRawHtmlBeforeTrailingNewlines = false;
          }
          offset = nl === -1 ? source.length : nl + 1;
          continue;
        }
      } else if (
        BLOCK_START_RE.test(line) ||
        THEMATIC_BREAK_LINE_RE.test(line) ||
        state.singleLineRawHtml
      ) {
        activeBlockStart = offset;
      }
      enterLineBlock(line, nl);
    }

    if (offset < strippedEnd) {
      inRawHtmlBeforeTrailingNewlines =
        state.rawEnd !== null || state.inType6Html || state.singleLineRawHtml;
    }

    offset = nl === -1 ? source.length : nl + 1;
  }

  return {
    activeBlockStart,
    inFence: state.fence !== null,
    inIndentedCode,
    inMathBlock: state.inMathBlock,
    inRawHtml:
      state.rawEnd !== null || state.inType6Html || state.singleLineRawHtml,
    inRawHtmlBeforeTrailingNewlines,
    mathBodyStart: state.mathBodyStart,
  };
};

const countTableCells = (line: string): number => {
  const trimmed = line.trim();

  if (!trimmed.includes('|')) return 0;
  let start = 0;
  let end = trimmed.length;

  if (trimmed.startsWith('|')) start += 1;
  if (end > start && trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    end -= 1;
  }
  let count = 1;

  for (let i = start; i < end; i++) {
    if (trimmed[i] === '\\') {
      i += 1;
      continue;
    }
    if (trimmed[i] === '|') count += 1;
  }

  return count;
};

export const healIncompleteTableSeparator = (
  source: string,
  activeBlockStart: number
): string | null => {
  const block = source.slice(activeBlockStart);
  const firstNl = block.indexOf('\n');

  if (firstNl === -1) return null;
  if (block.includes('\n', firstNl + 1)) return null;

  const headerLine = block.slice(0, firstNl);
  const sepLine = block.slice(firstNl + 1);

  if (!sepLine.includes('---') && !/\|[ \t]*:?-{1,}:?[ \t]*\|/.test(sepLine)) {
    return null;
  }
  if (!isPartialTableSeparator(sepLine)) {
    return null;
  }
  const headerCols = countTableCells(headerLine);

  if (headerCols === 0) return null;

  const trimmedSep = sepLine.trim();
  const hasLeadingPipe = trimmedSep.startsWith('|');
  const inner = hasLeadingPipe ? trimmedSep.slice(1) : trimmedSep;
  const parts = inner.split('|');

  // Only heal once the separator already has all columns (avoid inventing
  // columns before they arrive, which false-triggers on mismatched tables).
  const activeCols =
    parts.length > 1 && parts.at(-1)?.trim() === ''
      ? parts.length - 1
      : parts.length;

  if (activeCols !== headerCols) return null;

  const completed = Array.from({ length: headerCols }, (_, index) => {
    const part = parts[index]?.trim() ?? '';

    if (/^:?-{1,}:?$/.test(part)) return part;
    if (part === ':') return ':---';

    return '---';
  });

  const rebuilt = `${source.slice(0, activeBlockStart)}${headerLine}\n| ${completed.join(' | ')} |`;

  return rebuilt === source ? null : rebuilt;
};
