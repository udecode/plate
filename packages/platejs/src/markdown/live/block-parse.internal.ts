import { type ElementNode, nodeText } from '../../core';
import {
  advanceLineState,
  buildSegmentedLines,
  hasInlineElementChild,
  indentLevelOf,
  lookaheadHash,
  matchBlockPrefix,
  stateHash,
} from './block-state.internal';
import { scanInline } from './inline-scanner.internal';
import { scanTablePipes } from './table.internal';
import {
  type BlockKind,
  type BlockParserState,
  INLINE_OBJECT_SENTINEL,
  type LineSlice,
  type ParsedBlock,
  type ResolvedOptions,
  type RevealToken,
  splitLines,
} from './types.internal';

type CachedBlockParse = Readonly<{ key: string; parsed: ParsedBlock }>;

const BLOCK_PARSE_CACHE =
  /*#__PURE__*/
  new WeakMap<ElementNode, CachedBlockParse>();

function buildBlockAttrs(
  kind: BlockKind,
  lineText: string,
  state: BlockParserState,
  nextState: BlockParserState
): Record<string, string> {
  if (
    kind === 'heading' ||
    kind === 'blockquote' ||
    kind === 'task' ||
    kind === 'list-unordered' ||
    kind === 'list-ordered'
  ) {
    const prefix = matchBlockPrefix(lineText);
    if (kind === 'heading') {
      return {
        'data-live-markdown-block': 'heading',
        'data-live-markdown-level': String(
          prefix?.kind === 'heading' ? prefix.level : 1
        ),
      };
    }
    if (kind === 'blockquote') {
      const depth = prefix?.kind === 'blockquote' ? prefix.depth : 1;
      return {
        'data-live-markdown-block': 'blockquote',
        'data-live-markdown-quote-depth': String(Math.min(depth, 4)),
      };
    }
    const indent =
      prefix && prefix.kind !== 'heading' && prefix.kind !== 'blockquote'
        ? indentLevelOf(prefix.indent)
        : 0;
    const indentAttr =
      indent > 0 ? { 'data-live-markdown-indent': String(indent) } : undefined;
    if (kind === 'task') {
      return {
        'data-live-markdown-block': 'task',
        'data-live-markdown-checked':
          prefix?.kind === 'task' && prefix.checked ? 'true' : 'false',
        ...indentAttr,
      };
    }
    return {
      'data-live-markdown-block': 'list-item',
      'data-live-markdown-list-kind':
        kind === 'list-unordered' ? 'unordered' : 'ordered',
      ...indentAttr,
    };
  }
  if (kind === 'code-fence-open' || kind === 'code-fence-close') {
    return {
      'data-live-markdown-block': 'code-fence',
      'data-live-markdown-fence': kind === 'code-fence-open' ? 'open' : 'close',
      ...(kind === 'code-fence-open' &&
        nextState.fenceLang && {
          'data-live-markdown-lang': nextState.fenceLang,
        }),
    };
  }
  if (kind === 'code-block') {
    return {
      'data-live-markdown-block': 'code-block',
      ...(state.fenceLang && { 'data-live-markdown-lang': state.fenceLang }),
    };
  }
  if (kind === 'math-fence-open' || kind === 'math-fence-close') {
    return {
      'data-live-markdown-block': 'math-fence',
      'data-live-markdown-fence': kind === 'math-fence-open' ? 'open' : 'close',
    };
  }
  return { 'data-live-markdown-block': kind };
}

type PrefixEmitResult = Readonly<{
  inlineStart: number;
  trailingMarkAttrs: Record<string, string> | null;
}>;

function emitPrefixToken(
  kind: BlockKind,
  text: string,
  segStart: number,
  segEnd: number,
  lineEnd: number,
  tokens: RevealToken[]
): PrefixEmitResult {
  if (
    kind === 'hr' ||
    kind === 'code-fence-open' ||
    kind === 'code-fence-close' ||
    kind === 'math-fence-open' ||
    kind === 'math-fence-close'
  ) {
    if (kind === 'hr' || segEnd > segStart) {
      tokens.push({
        delimiters: [{ end: segEnd, kind: 'hide', start: segStart }],
        end: segEnd,
        marks: [],
        start: segStart,
      });
    }
    return { inlineStart: text.length, trailingMarkAttrs: null };
  }

  const prefix = matchBlockPrefix(text);
  if (!prefix || prefix.kind !== kind) {
    return { inlineStart: 0, trailingMarkAttrs: null };
  }

  const { prefixLen } = prefix;
  if (prefix.kind === 'heading' || prefix.kind === 'blockquote') {
    const trailingMarkAttrs =
      prefix.kind === 'heading'
        ? { 'data-live-markdown-heading': String(prefix.level) }
        : null;
    tokens.push({
      delimiters: [
        { end: segStart + prefixLen, kind: 'hide', start: segStart },
      ],
      end: lineEnd,
      marks:
        trailingMarkAttrs && segEnd > segStart + prefixLen
          ? [
              {
                attrs: trailingMarkAttrs,
                end: segEnd,
                start: segStart + prefixLen,
              },
            ]
          : [],
      start: segStart,
    });
    return { inlineStart: prefixLen, trailingMarkAttrs };
  }

  const indentLen = prefix.indent.length;
  if (prefix.kind === 'task') {
    const trailingMarkAttrs = prefix.checked
      ? { 'data-live-markdown-task-done': 'true' }
      : null;
    tokens.push({
      delimiters: [
        {
          end: segStart + prefixLen,
          kind: 'task-marker',
          start: segStart + indentLen,
          taskBracketOffset:
            segStart + indentLen + prefix.bullet.length + prefix.sp1.length,
          taskChecked: prefix.checked,
        },
      ],
      end: segStart + prefixLen - 1,
      marks:
        trailingMarkAttrs && segEnd > segStart + prefixLen
          ? [
              {
                attrs: trailingMarkAttrs,
                end: segEnd,
                start: segStart + prefixLen,
              },
            ]
          : [],
      start: segStart,
    });
    return { inlineStart: prefixLen, trailingMarkAttrs };
  }

  if (prefix.kind === 'list-unordered') {
    tokens.push({
      delimiters: [
        {
          end: segStart + prefixLen,
          kind: 'list-bullet',
          start: segStart + indentLen,
        },
      ],
      end: segStart + prefixLen - 1,
      marks: [],
      start: segStart,
    });
    return { inlineStart: prefixLen, trailingMarkAttrs: null };
  }

  const markerEnd = indentLen + prefix.numToken.length;
  tokens.push({
    delimiters: [],
    end: segStart + markerEnd,
    marks: [
      {
        attrs: { 'data-live-markdown': 'list-number' },
        end: segStart + markerEnd,
        start: segStart + indentLen,
      },
    ],
    start: segStart,
  });
  return { inlineStart: prefixLen, trailingMarkAttrs: null };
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

  const tokens: RevealToken[] = [];
  let state = stateBefore;
  let blockAttrs: Record<string, string> = {};
  let lines: LineSlice[];

  if (hasInlineElementChild(blockNode)) {
    const segLines = buildSegmentedLines(blockNode);
    lines = [];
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
        blockAttrs = buildBlockAttrs(kind, segLine.stateText, state, nextState);
      }
      if (kind !== 'code-block' && kind !== 'math-block') {
        const firstSeg = segLine.segments[0];
        const startsWithText =
          firstSeg !== undefined &&
          firstSeg.start === segLine.start &&
          !segLine.stateText.startsWith(INLINE_OBJECT_SENTINEL);
        const { inlineStart, trailingMarkAttrs } = startsWithText
          ? emitPrefixToken(
              kind,
              firstSeg.text,
              firstSeg.start,
              firstSeg.end,
              segLine.end,
              tokens
            )
          : { inlineStart: 0, trailingMarkAttrs: null };

        for (let si = 0; si < segLine.segments.length; si += 1) {
          const seg = segLine.segments[si];
          const scanFrom = si === 0 && startsWithText ? inlineStart : 0;
          if (si > 0 && trailingMarkAttrs && seg.end > seg.start) {
            tokens.push({
              delimiters: [],
              end: seg.end,
              marks: [
                { attrs: trailingMarkAttrs, end: seg.end, start: seg.start },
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
      }
      state = nextState;
    }
  } else {
    lines = splitLines(nodeText(blockNode));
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
        blockAttrs = buildBlockAttrs(kind, line.text, state, nextState);
      }
      if (
        kind === 'table-header' ||
        kind === 'table-delimiter' ||
        kind === 'table-row'
      ) {
        scanTablePipes(
          line.text,
          line.start,
          options.syntax,
          tokens,
          kind === 'table-delimiter',
          nextState.tableAligns
        );
      } else if (kind !== 'code-block' && kind !== 'math-block') {
        const { inlineStart } = emitPrefixToken(
          kind,
          line.text,
          line.start,
          line.end,
          line.end,
          tokens
        );
        if (inlineStart < line.text.length) {
          scanInline(
            line.text,
            inlineStart,
            line.text.length,
            line.start,
            options.syntax,
            tokens
          );
        }
      }
      state = nextState;
    }
  }

  const parsed: ParsedBlock = { blockAttrs, lines, stateAfter: state, tokens };
  BLOCK_PARSE_CACHE.set(blockNode, { key: cacheKey, parsed });
  return parsed;
}
