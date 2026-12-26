import { type ElementNode, isTextNode, nodeText } from '../../core';
import {
  hasUnescapedPipe,
  isGfmTableDelimiterRow,
  parseGfmTableAlignments,
} from './table.internal';
import {
  type BlockKind,
  type BlockParserState,
  FENCE_OPEN_RE,
  INITIAL_BLOCK_STATE,
  INLINE_OBJECT_SENTINEL,
  type InlineTextSegment,
  type ResolvedSyntax,
  type SegmentedLine,
  splitLines,
} from './types.internal';

const HEADING_RE = /^(#{1,6})([ \t]+)(.*)$/;
const BLOCKQUOTE_RE = /^((?:[ \t]*>[ \t]?)+)(.*)$/;
const TASK_RE = /^([ \t]*)([-*+])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;
const UNORDERED_LIST_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
const ORDERED_LIST_RE = /^([ \t]*)(\d+[.)])([ \t]+)(.*)$/;
const HR_RE = /^[ \t]*((?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const MATH_FENCE_RE = /^[ \t]*\$\$[ \t]*$/;

export type MatchedBlockPrefix =
  | Readonly<{ kind: 'heading'; level: number; prefixLen: number }>
  | Readonly<{
      bullet: string;
      checked: boolean;
      indent: string;
      kind: 'task';
      prefixLen: number;
      sp1: string;
      sp2: string;
    }>
  | Readonly<{
      bullet: string;
      indent: string;
      kind: 'list-unordered';
      prefixLen: number;
      sp: string;
    }>
  | Readonly<{
      indent: string;
      kind: 'list-ordered';
      numToken: string;
      prefixLen: number;
      sp: string;
    }>
  | Readonly<{
      depth: number;
      kind: 'blockquote';
      prefix: string;
      prefixLen: number;
    }>;

export function matchBlockPrefix(line: string): MatchedBlockPrefix | null {
  const heading = HEADING_RE.exec(line);
  if (heading) {
    return {
      kind: 'heading',
      level: heading[1].length,
      prefixLen: heading[1].length + heading[2].length,
    };
  }
  const task = TASK_RE.exec(line);
  if (task) {
    const [, indent, bullet, sp1, mark, sp2] = task;
    return {
      bullet,
      checked: mark.toLowerCase() === 'x',
      indent,
      kind: 'task',
      prefixLen: indent.length + bullet.length + sp1.length + 3 + sp2.length,
      sp1,
      sp2,
    };
  }
  const ul = UNORDERED_LIST_RE.exec(line);
  if (ul) {
    const [, indent, bullet, sp] = ul;
    return {
      bullet,
      indent,
      kind: 'list-unordered',
      prefixLen: indent.length + bullet.length + sp.length,
      sp,
    };
  }
  const ol = ORDERED_LIST_RE.exec(line);
  if (ol) {
    const [, indent, numToken, sp] = ol;
    return {
      indent,
      kind: 'list-ordered',
      numToken,
      prefixLen: indent.length + numToken.length + sp.length,
      sp,
    };
  }
  const quote = BLOCKQUOTE_RE.exec(line);
  if (quote) {
    const [, prefix] = quote;
    return {
      depth: (prefix.match(/>/g) ?? []).length,
      kind: 'blockquote',
      prefix,
      prefixLen: prefix.length,
    };
  }
  return null;
}

export const stateHash = (s: BlockParserState): string =>
  `${s.inFence ? 1 : 0}:${s.fenceChar}:${s.fenceLen}:${s.fenceLang}:${s.inMathBlock ? 1 : 0}:${s.inTable ? 1 : 0}:${s.tableAligns.join(',')}`;

export function indentLevelOf(ws: string): number {
  let cols = 0;
  for (const ch of ws) cols += ch === '\t' ? 2 : 1;
  return Math.min(4, Math.floor(cols / 2));
}

export const lookaheadHash = (nextFirst: string): string =>
  isGfmTableDelimiterRow(nextFirst)
    ? `T:${parseGfmTableAlignments(nextFirst).join(',')}`
    : '0';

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

export function advanceLineState(
  line: string,
  prev: BlockParserState,
  nextLine: string,
  syntax: ResolvedSyntax
): readonly [kind: BlockKind, nextState: BlockParserState] {
  if (prev.inFence) {
    return isClosingFence(line, prev)
      ? ['code-fence-close', INITIAL_BLOCK_STATE]
      : ['code-block', prev];
  }
  if (prev.inMathBlock) {
    return MATH_FENCE_RE.test(line)
      ? ['math-fence-close', INITIAL_BLOCK_STATE]
      : ['math-block', prev];
  }

  const fenceMatch = FENCE_OPEN_RE.exec(line);
  if (fenceMatch) {
    const run = fenceMatch[1] ?? fenceMatch[3] ?? '';
    return [
      'code-fence-open',
      {
        ...INITIAL_BLOCK_STATE,
        fenceChar: run.startsWith('~') ? '~' : '`',
        fenceLang: fenceMatch[2] ?? fenceMatch[4] ?? '',
        fenceLen: run.length,
        inFence: true,
      },
    ];
  }

  if (syntax.math && MATH_FENCE_RE.test(line)) {
    return ['math-fence-open', { ...INITIAL_BLOCK_STATE, inMathBlock: true }];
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
        ...INITIAL_BLOCK_STATE,
        inTable: true,
        tableAligns: parseGfmTableAlignments(nextLine),
      },
    ];
  }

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

  const prefix = matchBlockPrefix(line);
  return [prefix ? prefix.kind : 'paragraph', INITIAL_BLOCK_STATE];
}

export function advanceBlockState(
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

export const hasInlineElementChild = (block: ElementNode): boolean =>
  block.children.some((child) => !isTextNode(child));

export function blockStateText(block: ElementNode): string {
  if (!hasInlineElementChild(block)) return nodeText(block);
  let out = '';
  for (const child of block.children) {
    out += isTextNode(child) ? child.text : INLINE_OBJECT_SENTINEL;
  }
  return out;
}

export function buildSegmentedLines(block: ElementNode): SegmentedLine[] {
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
              ...prev,
              end: absEnd,
              endChildIndex: childIndex,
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
