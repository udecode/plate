import { scanInline } from './inline-scanner.internal';
import {
  type DelimiterPiece,
  EMPTY_ALIGNS,
  type EmptyCellWidget,
  type MarkPiece,
  type ResolvedSyntax,
  type RevealToken,
  type TableAlign,
  type TableCellSpan,
} from './types.internal';

const GFM_TABLE_DELIM_CELL_RE = /^:?-+:?$/;

function scanUnescapedPipes(
  line: string,
  onPipe: (index: number) => boolean | void
): void {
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
    if (ch === '|' && !inCode && onPipe(i) === true) return;
  }
}

function splitGfmTableRow(line: string): string[] | null {
  let trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed ? trimmed.split('|') : null;
}

export function hasUnescapedPipe(line: string): boolean {
  let found = false;
  scanUnescapedPipes(line, () => {
    found = true;
    return true;
  });
  return found;
}

export function isGfmTableDelimiterRow(line: string): boolean {
  if (!line.includes('|')) return false;
  const cells = splitGfmTableRow(line);
  return Boolean(
    cells &&
    cells.length > 0 &&
    cells.every((raw) => GFM_TABLE_DELIM_CELL_RE.test(raw.trim()))
  );
}

export function parseGfmTableAlignments(line: string): readonly TableAlign[] {
  const cells = splitGfmTableRow(line);
  if (!cells) return EMPTY_ALIGNS;
  return cells.map((raw): TableAlign => {
    const cell = raw.trim();
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    return right ? 'right' : 'left';
  });
}

export function getTableCells(line: string): TableCellSpan[] {
  const pipes: number[] = [];
  scanUnescapedPipes(line, (index) => {
    pipes.push(index);
  });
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

export function findTableCellIndex(
  cells: readonly TableCellSpan[],
  offset: number
): number {
  const ci = cells.findIndex((c) => offset >= c.segStart && offset <= c.segEnd);
  if (ci !== -1) return ci;
  return offset <= cells[0].segStart ? 0 : cells.length - 1;
}

export function makeEmptyTableRow(colCount: number): string {
  return `|${'  |'.repeat(Math.max(1, colCount))}`;
}

export function scanTablePipes(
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
          { end: baseOffset + line.length, kind: 'hide', start: baseOffset },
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
  const pushPipe = (
    start: number,
    end: number,
    tablePipe: 'end' | 'inner' | 'start'
  ) => {
    if (end > start) {
      delimiters.push({
        end: baseOffset + end,
        kind: 'hide',
        start: baseOffset + start,
        tablePipe,
      });
    }
  };

  let cursor = 0;
  for (let idx = 0; idx < cells.length; idx += 1) {
    const {
      contentEnd: trimEnd,
      contentStart: trimStart,
      segEnd,
      segStart,
    } = cells[idx];
    const cellKey = `${baseOffset}:${idx}`;
    const align = alignments[idx];
    const alignAttr =
      align === 'center' || align === 'right'
        ? { 'data-live-markdown-align': align }
        : undefined;
    const hasContent = trimEnd > trimStart;
    const cellStart = hasContent ? trimStart : segStart;

    pushPipe(cursor, cellStart, idx === 0 ? 'start' : 'inner');
    if (hasContent || segEnd > segStart) {
      marks.push({
        attrs: { 'data-live-markdown-cell': cellKey, ...alignAttr },
        end: baseOffset + segEnd,
        start: baseOffset + cellStart,
      });
      if (hasContent) {
        scanInline(line, trimStart, trimEnd, baseOffset, syntax, tokens);
      }
      cursor = segEnd;
    } else {
      emptyWidgets.push({
        ...(align && align !== 'left' ? { align } : {}),
        at: baseOffset + segStart,
        cellKey,
      });
      cursor = segStart;
    }
  }
  pushPipe(cursor, line.length, 'end');

  tokens.push({
    delimiters,
    ...(emptyWidgets.length ? { emptyWidgets } : {}),
    end: baseOffset + line.length,
    marks,
    start: baseOffset,
  });
}
