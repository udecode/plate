import type { RootContent as MdRootContent } from '../mdast';
import type { CompiledMarkdownMappings } from './markdownMappings';
import { getMarkdownParser } from './markdownParser';
import { type MarkdownRuntime, samePlugins } from './markdownRuntime';
import {
  BLANK_RE,
  type HealedMarkdownTail,
  isPartialTableSeparator,
  type MarkdownTailGrammar,
  type MarkdownTailHealOptions,
  MAX_INLINE_HEAL_WINDOW,
  scanMarkdownTailBlocks,
  THEMATIC_BREAK_LINE_RE,
  trimIncompleteRegisteredTag,
} from './markdownTailBlocks';
import { healInlineRegion } from './markdownTailInline';

export {
  BLANK_RE,
  countTrailingBackslashes,
  type HealedMarkdownTail,
  INDENTED_CODE_RE,
  isFenceClose,
  type MarkdownTailGrammar,
  type MarkdownTailHealOptions,
  matchFenceOpen,
  RAW_HTML_BLOCKS,
  scanMarkdownTailBlocks,
  trimIncompleteRegisteredTag,
} from './markdownTailBlocks';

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

const healIncompleteTableSeparator = (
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

export const healMarkdownTail = (
  source: string,
  options: MarkdownTailHealOptions
): HealedMarkdownTail => {
  if (!source) {
    return {
      healed: source,
      heldSuffix: '',
      modified: false,
      rawHtmlTail: false,
    };
  }

  const blockState = scanMarkdownTailBlocks(
    source,
    options.grammar.math,
    options.tags
  );
  const rawHtmlTail = blockState.inRawHtmlBeforeTrailingNewlines;

  if (blockState.inFence || blockState.inIndentedCode || blockState.inRawHtml) {
    return { healed: source, heldSuffix: '', modified: false, rawHtmlTail };
  }

  if (blockState.inMathBlock && options.grammar.math) {
    const body = source.slice(blockState.mathBodyStart);

    if (body.trim().length > 0 && !body.endsWith('\n$')) {
      const sep = body.endsWith('\n') ? '' : '\n';
      const healed = `${source.slice(0, blockState.mathBodyStart)}${body}${sep}$$`;

      return {
        healed,
        heldSuffix: '',
        modified: healed !== source,
        rawHtmlTail,
      };
    }

    return { healed: source, heldSuffix: '', modified: false, rawHtmlTail };
  }

  if (options.mode === 'blocks' && options.grammar.table) {
    const activeBlock = source.slice(blockState.activeBlockStart);
    const firstNl = activeBlock.indexOf('\n');

    if (firstNl !== -1) {
      const secondNl = activeBlock.indexOf('\n', firstNl + 1);

      if (secondNl !== -1) {
        const headerLine = activeBlock.slice(0, firstNl);
        const sepLine = activeBlock.slice(firstNl + 1, secondNl);

        if (
          headerLine.includes('|') &&
          isPartialTableSeparator(sepLine) &&
          sepLine.includes('-')
        ) {
          const lastNl = source.lastIndexOf('\n');

          if (lastNl >= blockState.activeBlockStart + secondNl) {
            const lastLine = source.slice(lastNl + 1);
            const healedRow = healTableRowTail(lastLine, options);
            const healed = `${source.slice(0, lastNl + 1)}${healedRow.healed}`;

            return {
              healed,
              heldSuffix: healedRow.heldSuffix,
              modified: healed !== source || healedRow.heldSuffix.length > 0,
              rawHtmlTail,
            };
          }
        }
      }
    }
  }

  const trimmed = trimIncompleteRegisteredTag(
    source,
    options.tags,
    blockState.activeBlockStart
  );

  // Suppress 1-2 char setext underline flashes (`Hello\n-`, `Hello\n- `, `Hello\n=`,
  // `> Hello\n> -`) before `- item` or `---` completes, without injecting zero-width
  // characters. Run for both block and inline modes so `markdown-stream-parse` parity holds.
  let blockSource = trimmed;
  let effectiveBlockStart = blockState.activeBlockStart;
  const lastNlIdx = blockSource.lastIndexOf('\n');

  if (lastNlIdx !== -1) {
    const rawTrailing = blockSource.slice(lastNlIdx + 1);
    const prevNlIdx = blockSource.lastIndexOf('\n', lastNlIdx - 1);
    const rawPrev = blockSource.slice(prevNlIdx + 1, lastNlIdx);
    const trailingQuote = /^(?: {0,3}>[ \t]?)+/.exec(rawTrailing)?.[0] ?? '';
    const prevQuote = /^(?: {0,3}>[ \t]?)+/.exec(rawPrev)?.[0] ?? '';
    const quoteDepth = (prefix: string) => (prefix.match(/>/g) ?? []).length;
    const sameQuoteDepth = quoteDepth(trailingQuote) === quoteDepth(prevQuote);
    const trailingLine = sameQuoteDepth
      ? rawTrailing.slice(trailingQuote.length)
      : rawTrailing;
    const prevLine = sameQuoteDepth ? rawPrev.slice(prevQuote.length) : rawPrev;

    if (
      sameQuoteDepth &&
      /^ {0,3}(?:-{1,2}|={1,2})[ \t]*$/.test(trailingLine) &&
      prevLine.trim().length > 0 &&
      !prevLine.endsWith('\\') &&
      !/^ {0,3}(?:>|#{1,6}(?:[ \t]|$)|(?:[-+*]|\d{1,9}[.)])(?: +|\t))/.test(
        prevLine
      ) &&
      !THEMATIC_BREAK_LINE_RE.test(prevLine)
    ) {
      blockSource = blockSource.slice(0, lastNlIdx);
      if (effectiveBlockStart > blockSource.length) {
        effectiveBlockStart = prevNlIdx + 1;
      }
    }
  }

  // Suppress a lone `*` at the start of the trailing line (the first token of
  // `**Bold**` or `*Italic*`) so CommonMark does not flash an empty bullet
  // list item before the second `*` or a space arrives.
  const trailingAfterNl =
    lastNlIdx === -1 ? blockSource : blockSource.slice(lastNlIdx + 1);

  if (
    options.mode === 'blocks' &&
    /^(?: {0,3}>[ \t]?)*[ \t]*\*$/.test(trailingAfterNl)
  ) {
    blockSource = blockSource.slice(0, -1);
  }

  if (options.mode === 'blocks' && options.grammar.table) {
    const tableHealed = healIncompleteTableSeparator(
      trimmed,
      blockState.activeBlockStart
    );

    if (tableHealed !== null) {
      return {
        healed: tableHealed,
        heldSuffix: '',
        modified: tableHealed !== source,
        rawHtmlTail,
      };
    }
  }

  const tailStart = Math.max(
    effectiveBlockStart,
    blockSource.length - MAX_INLINE_HEAL_WINDOW
  );
  const { healed: healedTail, heldSuffix } = healInlineRegion(
    blockSource.slice(tailStart),
    options
  );
  const healed = `${blockSource.slice(0, tailStart)}${healedTail}`;

  return {
    healed,
    heldSuffix,
    modified: healed !== source || heldSuffix.length > 0,
    rawHtmlTail,
  };
};

// GFM splits table cells on every unescaped `|` before inline code parsing, so
// heal only the active cell after the last unescaped `|`.
export const healTableRowTail = (
  line: string,
  options: MarkdownTailHealOptions
): HealedMarkdownTail => {
  if (!line) {
    return {
      healed: line,
      heldSuffix: '',
      modified: false,
      rawHtmlTail: false,
    };
  }

  let lastPipe = -1;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '|') lastPipe = i;
  }

  const prefix = lastPipe === -1 ? '' : line.slice(0, lastPipe + 1);
  const activeCell = lastPipe === -1 ? line : line.slice(lastPipe + 1);

  if (!activeCell || BLANK_RE.test(activeCell)) {
    return {
      healed: line,
      heldSuffix: '',
      modified: false,
      rawHtmlTail: false,
    };
  }
  const healedCell = healMarkdownTail(activeCell, {
    ...options,
    mode: 'inline',
  });

  return {
    healed: `${prefix}${healedCell.healed}`,
    heldSuffix: healedCell.heldSuffix,
    modified: healedCell.modified,
    rawHtmlTail: healedCell.rawHtmlTail,
  };
};
