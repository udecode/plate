import {
  BLANK_RE,
  type HealedMarkdownTail,
  healIncompleteTableSeparator,
  isPartialTableSeparator,
  type MarkdownTailHealOptions,
  MAX_INLINE_HEAL_WINDOW,
  scanMarkdownTailBlocks,
  THEMATIC_BREAK_LINE_RE,
  trimIncompleteRegisteredTag,
} from './markdownTailBlocks';
import { healInlineRegion } from './markdownTailInline';

export {
  BLANK_RE,
  type HealedMarkdownTail,
  INDENTED_CODE_RE,
  isFenceClose,
  type MarkdownTailGrammar,
  type MarkdownTailHealOptions,
  matchFenceOpen,
  probeMarkdownTailGrammar,
  RAW_HTML_BLOCKS,
  scanMarkdownTailBlocks,
  trimIncompleteRegisteredTag,
} from './markdownTailBlocks';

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

  if (options.mode === 'inline') {
    const windowStart = Math.max(
      effectiveBlockStart,
      blockSource.length - MAX_INLINE_HEAL_WINDOW
    );
    const prefix = blockSource.slice(0, windowStart);
    const { healed: healedRegion, heldSuffix } = healInlineRegion(
      blockSource.slice(windowStart),
      options
    );
    const healed = `${prefix}${healedRegion}`;

    return {
      healed,
      heldSuffix,
      modified: healed !== source || heldSuffix.length > 0,
      rawHtmlTail,
    };
  }

  if (options.grammar.table) {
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
