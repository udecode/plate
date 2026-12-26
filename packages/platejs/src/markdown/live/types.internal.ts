import { type Editor, type ElementNode, pluginOptions } from '../../core';

/** Presentation mode for `LiveMarkdownPlugin`. */
export type LiveMarkdownMode = 'live' | 'read' | 'source';

/** Granularity controlling when Markdown syntax delimiters reveal in `'live'` mode. */
export type LiveMarkdownReveal = 'always' | 'line' | 'token';

/** Optional dialect toggles for `LiveMarkdownPlugin`. */
export type LiveMarkdownSyntaxOptions = Readonly<{
  /** Enable `==highlight==` inline syntax. Defaults to `true`. */
  highlight?: boolean;
  /** Enable `$inline$` and `$$block$$` math syntax. Defaults to `true`. */
  math?: boolean;
  /** Enable `[[wikilink]]` and `[[target|alias]]` syntax. Defaults to `true`. */
  wikilink?: boolean;
}>;

/** Configuration options for `LiveMarkdownPlugin`. */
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

export type ResolvedSyntax = Readonly<{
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

export type TableAlign = 'center' | 'left' | 'right';

export type BlockKind =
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
  | 'task';

export type BlockParserState = Readonly<{
  fenceChar: '`' | '~' | '';
  fenceLang: string;
  fenceLen: number;
  inFence: boolean;
  inMathBlock: boolean;
  inTable: boolean;
  tableAligns: readonly TableAlign[];
}>;

export type LineSlice = Readonly<{
  end: number;
  start: number;
  text: string;
}>;

export type DelimiterPiece = Readonly<{
  end: number;
  kind: 'hide' | 'list-bullet' | 'task-marker';
  start: number;
  tablePipe?: 'end' | 'inner' | 'start';
  taskBracketOffset?: number;
  taskChecked?: boolean;
}>;

export type MarkPiece = Readonly<{
  attrs: Readonly<Record<string, string>>;
  end: number;
  start: number;
}>;

export type EmptyCellWidget = Readonly<{
  align?: TableAlign;
  at: number;
  cellKey: string;
}>;

export type RevealToken = Readonly<{
  delimiters: readonly DelimiterPiece[];
  emptyWidgets?: readonly EmptyCellWidget[];
  end: number;
  marks: readonly MarkPiece[];
  start: number;
}>;

export type ParsedBlock = Readonly<{
  blockAttrs: Readonly<Record<string, string>>;
  lines: readonly LineSlice[];
  stateAfter: BlockParserState;
  tokens: readonly RevealToken[];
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

export type InlineTextSegment = Readonly<{
  end: number;
  endChildIndex: number;
  start: number;
  startChildIndex: number;
  text: string;
}>;

export type SegmentedLine = Readonly<{
  end: number;
  segments: readonly InlineTextSegment[];
  start: number;
  stateText: string;
}>;

export const EMPTY_ALIGNS: readonly TableAlign[] =
  /*#__PURE__*/
  Object.freeze([]);

export const INITIAL_BLOCK_STATE: BlockParserState =
  /*#__PURE__*/
  Object.freeze({
    fenceChar: '',
    fenceLang: '',
    fenceLen: 0,
    inFence: false,
    inMathBlock: false,
    inTable: false,
    tableAligns: EMPTY_ALIGNS,
  });

export const INLINE_OBJECT_SENTINEL = '\uFFFC';

export const FENCE_OPEN_RE =
  /^[ \t]*(?:(`{3,})[ \t]*([^\s`]*)(?:[ \t][^`]*)?|(~{3,})[ \t]*([^\s~]*).*)$/;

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

export function splitLines(text: string): LineSlice[] {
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
