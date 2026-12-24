import {
  blockAt,
  blockCount,
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getEditorReadOnlyState,
  getEditorViewingState,
  isEditorComposing,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeKey,
  nodesPath,
  nodeText,
  type Path,
  pathCompare,
  pathEquals,
  sanitizeUrl,
  selectionGet,
  setEditorViewing,
  type StateStore,
  subscribeEditorViewState,
} from '../../core';
import type {
  Decoration,
  MarkDecoration,
  NodeDecoration,
  ReplaceDecoration,
  WidgetDecoration,
} from '../../core/public-types';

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

type ResolvedOptions = Readonly<{
  defaultMode: LiveMarkdownMode;
  optionsKey: string;
  reveal: LiveMarkdownReveal;
  syntax: ResolvedSyntax;
}>;

type BlockParserState = Readonly<{
  fenceChar: '`' | '~' | '';
  fenceLang: string;
  fenceLen: number;
  inFence: boolean;
  inMathBlock: boolean;
  inTable: boolean;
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
  at: number;
  cellKey: string;
}>;

type RevealToken = Readonly<{
  /** Delimiters that hide via `replace` when unrevealed and render muted when revealed. */
  delimiters: readonly DelimiterPiece[];
  /** Optional zero-width cell widgets emitted only when unrevealed (empty table cells). */
  emptyWidgets?: readonly EmptyCellWidget[];
  /** Exclusive end offset of the reveal trigger span in the block. */
  end: number;
  /** Optional marks applied only when unrevealed (e.g. task-done or hidden hr). */
  hiddenMarks?: readonly MarkPiece[];
  /** Marks always applied to the token content (e.g. bold, italic, link, code). */
  marks: readonly MarkPiece[];
  /** Inclusive start offset of the reveal trigger span in the block. */
  start: number;
}>;

type ParsedBlock = Readonly<{
  blockAttrs: Readonly<Record<string, string>>;
  lines: readonly LineSlice[];
  stateAfter: BlockParserState;
  tokens: readonly RevealToken[];
}>;

type CachedBlockParse = Readonly<{
  key: string;
  parsed: ParsedBlock;
}>;

type DocScanCache = {
  blockNodes: ElementNode[];
  docVersion: number;
  nextLineHashes: string[];
  optionsKey: string;
  pendingDirtyIndices: Set<number>;
  statesAfter: BlockParserState[];
  statesBefore: BlockParserState[];
};

type PointerGuardState = {
  dragging: boolean;
  flushPending: Set<() => void>;
};

const EMPTY_DECORATIONS: readonly Decoration[] = Object.freeze([]);
const INITIAL_BLOCK_STATE: BlockParserState = Object.freeze({
  fenceChar: '',
  fenceLang: '',
  fenceLen: 0,
  inFence: false,
  inMathBlock: false,
  inTable: false,
});

const MAX_KEYED_DIRTY_BLOCKS = 64;
const OWNED_VIEWING = new WeakMap<Editor, boolean>();
const EXPLICIT_MODE_EDITORS = new WeakSet<Editor>();
const POINTER_GUARDS = new WeakMap<Editor, PointerGuardState>();
const DOC_SCAN_CACHES = new WeakMap<Editor, Map<string, DocScanCache>>();
const BLOCK_PARSE_CACHE = new WeakMap<ElementNode, CachedBlockParse>();
const COMPOSING_REVEAL_CACHE = new WeakMap<
  Editor,
  Map<ElementNode, readonly [number, number] | null>
>();

const GFM_TABLE_DELIM_CELL_RE = /^:?-+:?$/;
const HEADING_RE = /^(#{1,6})([ \t]+)(.*)$/;
const BLOCKQUOTE_RE = /^((?:[ \t]*>[ \t]?)+)(.*)$/;
const TASK_RE = /^([ \t]*)([-*+])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;
const UNORDERED_LIST_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
const ORDERED_LIST_RE = /^([ \t]*)(\d+[.)])([ \t]+)(.*)$/;
const HR_RE = /^[ \t]*((?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE_OPEN_RE =
  /^[ \t]*(?:(`{3,})[ \t]*([^\s`]*)(?:[ \t][^`]*)?|(~{3,})[ \t]*([^\s~]*).*)$/;
const MATH_FENCE_RE = /^[ \t]*\$\$[ \t]*$/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SPACE_CHAR_RE = /\s/;
const PUNCT_CHAR_RE = /[\p{P}\p{S}]/u;

const stateHash = (s: BlockParserState): string =>
  `${s.inFence ? 1 : 0}:${s.fenceChar}:${s.fenceLen}:${s.fenceLang}:${s.inMathBlock ? 1 : 0}:${s.inTable ? 1 : 0}`;

const resolveOptions = (editor: Editor): ResolvedOptions => {
  const raw = editor.kit.pluginsByKey.get('live_markdown')?.options as
    | LiveMarkdownOptions
    | undefined;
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

const getViewStore = (
  editor: Editor
): StateStore<LiveMarkdownViewState> | undefined => {
  const entry = editor.kit.pluginsByKey.get('live_markdown');
  if (!entry) return undefined;
  return editor.plugin(entry.handle).viewStore as
    | StateStore<LiveMarkdownViewState>
    | undefined;
};

const releaseParentOwnedViewing = (editor: Editor): void => {
  for (const cur of viewChainOf(editor)) {
    if (cur === editor) continue;
    if (OWNED_VIEWING.get(cur)) {
      OWNED_VIEWING.set(cur, false);
      if (!getEditorReadOnlyState(cur)) {
        setEditorViewing(cur, false);
      }
    }
  }
};

/** Internal helper keeping view-local read-only synced with `'read'` mode. */
export const syncLiveMarkdownReadMode = (
  editor: Editor,
  mode: LiveMarkdownMode
): void => {
  releaseParentOwnedViewing(editor);
  if (mode === 'read') {
    if (!getEditorViewingState(editor)) {
      OWNED_VIEWING.set(editor, true);
      setEditorViewing(editor, true);
    }
    return;
  }
  if (OWNED_VIEWING.get(editor)) {
    OWNED_VIEWING.set(editor, false);
    if (!getEditorReadOnlyState(editor)) {
      setEditorViewing(editor, false);
    }
  }
};

/** Internal helper syncing a view's `viewStore` to its resolved mode on mount. */
export const syncLiveMarkdownViewStore = (editor: Editor): LiveMarkdownMode => {
  releaseParentOwnedViewing(editor);
  const resolved = liveMarkdownGetMode(editor);
  const store = getViewStore(editor);
  if (
    store &&
    !EXPLICIT_MODE_EDITORS.has(editor) &&
    store.get('mode') !== resolved
  ) {
    store.set({ mode: resolved });
  }
  return resolved;
};

/** Internal helper keeping `'read'` viewing locked if host `readOnly` toggles off. */
export const observeLiveMarkdownReadLock = (editor: Editor): (() => void) =>
  subscribeEditorViewState(editor, () => {
    if (
      liveMarkdownGetMode(editor) === 'read' &&
      !getEditorViewingState(editor)
    ) {
      OWNED_VIEWING.set(editor, true);
      setEditorViewing(editor, true);
    }
  });

const parentViewOf = (editor: Editor): Editor | undefined => {
  const parent = (editor as { readonly editor?: Editor }).editor;
  return parent && typeof parent === 'object' && parent !== editor
    ? parent
    : undefined;
};

const viewChainOf = (editor: Editor): Editor[] => {
  const chain: Editor[] = [];
  let cur: Editor | undefined = editor;
  while (cur && !chain.includes(cur)) {
    chain.push(cur);
    cur = parentViewOf(cur);
  }
  return chain;
};

/** Returns the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownGetMode(editor: Editor): LiveMarkdownMode {
  for (const cur of viewChainOf(editor)) {
    const store = getViewStore(cur);
    if (!store) continue;
    const mode = store.get('mode');
    if (
      (mode === 'live' || mode === 'source' || mode === 'read') &&
      EXPLICIT_MODE_EDITORS.has(cur)
    ) {
      return mode;
    }
  }
  const own = getViewStore(editor)?.get('mode');
  if (own === 'live' || own === 'source' || own === 'read') return own;
  return resolveOptions(editor).defaultMode;
}

/** Updates the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownSetMode(
  editor: Editor,
  mode: LiveMarkdownMode
): LiveMarkdownMode {
  EXPLICIT_MODE_EDITORS.add(editor);
  const store = getViewStore(editor);
  if (store && store.get('mode') !== mode) {
    store.set({ mode });
  }
  syncLiveMarkdownReadMode(editor, mode);
  return mode;
}

/** Internal helper subscribing to mode updates along a view's scope chain. */
export function subscribeLiveMarkdownMode(
  editor: Editor,
  listener: () => void
): () => void {
  const ownStore = getViewStore(editor);
  const syncInherited = () => {
    const resolved = liveMarkdownGetMode(editor);
    if (
      ownStore &&
      !EXPLICIT_MODE_EDITORS.has(editor) &&
      ownStore.get('mode') !== resolved
    ) {
      ownStore.set({ mode: resolved });
      return;
    }
    listener();
  };
  const unsubs: Array<() => void> = [];
  for (const cur of viewChainOf(editor)) {
    const st = getViewStore(cur);
    if (!st) continue;
    unsubs.push(st.subscribe(cur === editor ? listener : syncInherited));
  }
  return () => {
    for (const u of unsubs) u();
  };
}

/** Internal pointer-drag reveal deferral hook used by `LiveMarkdownPlugin`'s React slot. */
export function setLiveMarkdownPointerDragging(
  editor: Editor,
  dragging: boolean
): void {
  let state = POINTER_GUARDS.get(editor);
  if (!state) {
    state = { dragging: false, flushPending: new Set() };
    POINTER_GUARDS.set(editor, state);
  }
  if (state.dragging === dragging) return;
  state.dragging = dragging;
  if (!dragging) flushLiveMarkdownDeferred(editor);
}

/** Internal helper flushing deferred reveal refreshes after pointer drag or IME composition ends. */
export function flushLiveMarkdownDeferred(editor: Editor): void {
  const state = POINTER_GUARDS.get(editor);
  if (!state || state.dragging || state.flushPending.size === 0) return;
  const fns = [...state.flushPending];
  state.flushPending.clear();
  for (const fn of fns) fn();
}

const isPointerDragging = (editor: Editor): boolean =>
  Boolean(POINTER_GUARDS.get(editor)?.dragging);

const scheduleAfterPointerDrag = (editor: Editor, fn: () => void): void => {
  let state = POINTER_GUARDS.get(editor);
  if (!state) {
    state = { dragging: false, flushPending: new Set() };
    POINTER_GUARDS.set(editor, state);
  }
  state.flushPending.add(fn);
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

function firstLineOf(text: string): string {
  const nl = text.indexOf('\n');
  return nl === -1 ? text : text.slice(0, nl);
}

function isClosingFence(line: string, state: BlockParserState): boolean {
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

function hasUnescapedPipe(line: string): boolean {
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

function isGfmTableDelimiterRow(line: string): boolean {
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
      },
    ];
  }

  if (prev.inTable) {
    if (isGfmTableDelimiterRow(line)) {
      return ['table-delimiter', prev];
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
      },
    ];
  }

  if (HEADING_RE.test(line)) return ['heading', INITIAL_BLOCK_STATE];
  if (HR_RE.test(line) && line.trim() !== '****') {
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
  const rightFlanking =
    !isPunctChar(before) || isSpaceOrEdge(after) || isPunctChar(after);
  if (!rightFlanking) return false;
  if (isUnderscore && isWordChar(after)) return false;
  return true;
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

function scanInline(
  text: string,
  from: number,
  to: number,
  baseOffset: number,
  syntax: ResolvedSyntax,
  tokens: RevealToken[],
  noCloseFrom = new Map<string, number>()
): void {
  let i = from;
  while (i < to) {
    const ch = text[i];

    // Escaped ASCII punctuation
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

    // Inline code span (`...` or ``...``)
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

    // Inline math ($...$)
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
          // Italicize letter variables inside inline math while keeping digits, operators, and \commands upright.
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

    // Wikilink ([[Target]] or [[Target|Alias]])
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

    // Links [label](url) and images ![alt](url)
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
          tokens
        );
        i = link.tokenEnd;
        continue;
      }
    }

    // Strikethrough (~~text~~)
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
        scanInline(text, i + 2, close, baseOffset, syntax, tokens);
        i = close + 2;
        continue;
      }
    }

    // Highlight (==text==)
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
        scanInline(text, i + 2, close, baseOffset, syntax, tokens);
        i = close + 2;
        continue;
      }
    }

    // Emphasis / Strong (*** / ___ / ** / __ / * / _)
    if (ch === '*' || ch === '_') {
      const isUnderscore = ch === '_';
      let run = 1;
      while (i + run < to && text[i + run] === ch && run < 3) run += 1;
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
        if (close !== -1 && close > i + tryLen) {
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
          scanInline(text, i + tryLen, close, baseOffset, syntax, tokens);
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

function scanTablePipes(
  line: string,
  baseOffset: number,
  syntax: ResolvedSyntax,
  tokens: RevealToken[],
  isDelimiterRow: boolean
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

  // Locate unescaped `|` indices outside backtick code spans.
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
  if (!pipes.length) return;

  // Build cell segments between pipes, hiding each pipe + padding whitespace at rest.
  const delimiters: DelimiterPiece[] = [];
  const marks: MarkPiece[] = [];
  const emptyWidgets: EmptyCellWidget[] = [];
  const rawBounds: Array<readonly [number, number]> = [];
  const firstPipe = pipes[0];
  const lastPipe = pipes.at(-1);
  if (firstPipe === undefined || lastPipe === undefined) return;
  const hasLeadingPipe = line.slice(0, firstPipe).trim().length === 0;
  const hasTrailingPipe = line.slice(lastPipe + 1).trim().length === 0;

  let prev = hasLeadingPipe ? firstPipe + 1 : 0;
  for (let pi = hasLeadingPipe ? 1 : 0; pi < pipes.length; pi += 1) {
    const p = pipes[pi];
    if (p === undefined) continue;
    rawBounds.push([prev, p]);
    prev = p + 1;
  }
  if (!hasTrailingPipe && prev <= line.length) {
    rawBounds.push([prev, line.length]);
  }

  let cursor = 0;
  for (let idx = 0; idx < rawBounds.length; idx += 1) {
    const [segStart, segEnd] = rawBounds[idx];
    let trimStart = segStart;
    while (
      trimStart < segEnd &&
      (line[trimStart] === ' ' || line[trimStart] === '\t')
    ) {
      trimStart += 1;
    }
    let trimEnd = segEnd;
    while (
      trimEnd > trimStart &&
      (line[trimEnd - 1] === ' ' || line[trimEnd - 1] === '\t')
    ) {
      trimEnd -= 1;
    }
    const pipeRole = idx === 0 ? 'start' : 'inner';
    const cellKey = `${baseOffset}:${idx}`;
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
      emptyWidgets.push({ at: baseOffset + segStart, cellKey });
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

function parseBlock(
  blockNode: ElementNode,
  stateBefore: BlockParserState,
  nextBlockFirstLine: string,
  options: ResolvedOptions
): ParsedBlock {
  const cacheKey = `${stateHash(stateBefore)}|${isGfmTableDelimiterRow(nextBlockFirstLine) ? 'T' : '0'}|${options.optionsKey}`;
  const cached = BLOCK_PARSE_CACHE.get(blockNode);
  if (cached && cached.key === cacheKey) return cached.parsed;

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
          const indent = Math.floor((m?.[1].length ?? 0) / 2);
          blockAttrs = {
            'data-live-markdown-block': 'task',
            'data-live-markdown-checked': checked ? 'true' : 'false',
            ...(indent > 0 && { 'data-live-markdown-indent': String(indent) }),
          };
          break;
        }
        case 'list-unordered': {
          const m = UNORDERED_LIST_RE.exec(line.text);
          const indent = Math.floor((m?.[1].length ?? 0) / 2);
          blockAttrs = {
            'data-live-markdown-block': 'list-item',
            'data-live-markdown-list-kind': 'unordered',
            ...(indent > 0 && { 'data-live-markdown-indent': String(indent) }),
          };
          break;
        }
        case 'list-ordered': {
          const m = ORDERED_LIST_RE.exec(line.text);
          const indent = Math.floor((m?.[1].length ?? 0) / 2);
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
            // Only reveal raw `- [ ] ` when caret enters the marker prefix itself.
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
            start: markerStart,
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
            start: line.start + indentLen,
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
            start: line.start + indentLen,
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
          kind === 'table-delimiter'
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
    const nextFirst = nextBlk ? firstLineOf(nodeText(nextBlk)) : '';
    const nextLook = isGfmTableDelimiterRow(nextFirst) ? 'T' : '0';
    const nodeChanged = cache.blockNodes[i] !== blk;
    const nextAfter = advanceBlockState(nodeText(blk), cur, nextFirst, syntax);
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

function commitChangedBlockIndices(commit: Commit): readonly number[] | null {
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

function ensureDocScanCache(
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
        i + 1 < nextNodes.length ? firstLineOf(nodeText(nextNodes[i + 1])) : '';
      statesBefore[i] = cur;
      nextLineHashes[i] = isGfmTableDelimiterRow(nextFirst) ? 'T' : '0';
      cur = advanceBlockState(
        nodeText(nextNodes[i]),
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

function getLeafOffsetInBlock(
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

function getBlockSelectionSpan(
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

function activeSelectionBlockKeys(editor: Editor): Set<NodeKey> {
  const keys = new Set<NodeKey>();
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return keys;
  const { root } = sel;
  const minB = Math.min(sel.anchor.path[0], sel.focus.path[0]);
  const maxB = Math.max(sel.anchor.path[0], sel.focus.path[0]);
  if (maxB - minB > MAX_KEYED_DIRTY_BLOCKS) return keys;
  for (let i = minB; i <= maxB; i += 1) {
    const blk = blockAt(editor, i, root);
    if (blk) {
      const k = nodeKey(editor, blk);
      if (k !== null) keys.add(k);
    }
  }
  return keys;
}

function readBlockDecorations(
  editor: Editor,
  entry: readonly [Descendant, Path],
  isStatic = false
): readonly Decoration[] {
  const [node, path] = entry;
  if (!path.length) return EMPTY_DECORATIONS;
  const blockIndex = path[0];
  const rawMode = liveMarkdownGetMode(editor);
  const mode: LiveMarkdownMode =
    isStatic && rawMode !== 'source' ? 'read' : rawMode;
  const lastCommit = isStatic ? null : editor.lastCommit?.();
  const commitIndices =
    lastCommit && lastCommit.docChanged
      ? commitChangedBlockIndices(lastCommit)
      : null;

  if (isElementNode(node)) {
    if (path.length !== 1) return EMPTY_DECORATIONS;
    if (mode === 'source') {
      const dec: NodeDecoration = {
        at: path,
        attributes: { 'data-live-markdown-mode': 'source' },
        kind: 'node',
      };
      return [dec];
    }
    const options = resolveOptions(editor);
    const [cache] = ensureDocScanCache(
      editor,
      undefined,
      options,
      commitIndices
    );
    const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
    const nextBlock = blockAt(editor, blockIndex + 1);
    const nextFirst =
      nextBlock && isElementNode(nextBlock)
        ? firstLineOf(nodeText(nextBlock))
        : '';
    const parsed = parseBlock(node, stateBefore, nextFirst, options);
    const selSpan =
      mode === 'read' ? null : getBlockSelectionSpan(editor, node, blockIndex);
    const active = Boolean(
      selSpan !== null || (mode !== 'read' && options.reveal === 'always')
    );
    const dec: NodeDecoration = {
      at: path,
      attributes: {
        ...parsed.blockAttrs,
        'data-live-markdown-mode': mode,
        ...(active && { 'data-live-markdown-active': 'true' }),
      },
      kind: 'node',
    };
    return [dec];
  }

  if (!isTextNode(node) || mode === 'source') return EMPTY_DECORATIONS;

  const block = blockAt(editor, blockIndex);
  if (!block || !isElementNode(block)) return EMPTY_DECORATIONS;
  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, undefined, options, commitIndices);
  const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  const nextBlock = blockAt(editor, blockIndex + 1);
  const nextFirst =
    nextBlock && isElementNode(nextBlock)
      ? firstLineOf(nodeText(nextBlock))
      : '';
  const parsed = parseBlock(block, stateBefore, nextFirst, options);
  if (!parsed.tokens.length) return EMPTY_DECORATIONS;

  const [leafStart, leafEnd] = getLeafOffsetInBlock(block, path);
  if (leafEnd <= leafStart) return EMPTY_DECORATIONS;

  const selSpan =
    mode === 'read' ? null : getBlockSelectionSpan(editor, block, blockIndex);

  const decorations: Decoration[] = [];
  let keySeq = 0;

  const isTokenRevealed = (token: RevealToken): boolean => {
    if (mode === 'read') return false;
    if (options.reveal === 'always') return true;
    if (!selSpan) return false;
    const [selStart, selEnd] = selSpan;
    if (options.reveal === 'line') {
      for (const line of parsed.lines) {
        if (token.start >= line.start && token.start <= line.end) {
          return line.start <= selEnd && selStart <= line.end;
        }
      }
    }
    return token.start <= selEnd && selStart <= token.end;
  };

  for (const token of parsed.tokens) {
    if (token.end <= leafStart || token.start >= leafEnd) continue;
    const revealed = isTokenRevealed(token);

    for (const d of token.delimiters) {
      const a = Math.max(d.start, leafStart) - leafStart;
      const b = Math.min(d.end, leafEnd) - leafStart;
      if (b <= a) continue;
      if (revealed) {
        const mark: MarkDecoration = {
          attributes: d.tablePipe
            ? {
                'data-live-markdown': 'syntax',
                'data-live-markdown-table-pipe': d.tablePipe,
              }
            : { 'data-live-markdown': 'syntax' },
          key: `lmd-syn-${blockIndex}-${(keySeq += 1)}`,
          kind: 'mark',
          range: {
            anchor: { offset: a, path },
            focus: { offset: b, path },
          },
        };
        decorations.push(mark);
      } else {
        const attrs: Record<string, string> =
          d.kind === 'task-marker'
            ? {
                'data-checked': d.taskChecked ? 'true' : 'false',
                'data-live-markdown': 'task-marker',
                'data-live-markdown-task-offset': String(
                  d.taskBracketOffset ?? d.start
                ),
              }
            : d.kind === 'list-bullet'
              ? { 'data-live-markdown': 'list-bullet' }
              : { 'data-live-markdown': 'hidden' };
        const rep: ReplaceDecoration = {
          atomic: false,
          attributes: attrs,
          key: `lmd-rep-${blockIndex}-${d.start}-${d.end}`,
          kind: 'replace',
          range: {
            anchor: { offset: a, path },
            focus: { offset: b, path },
          },
        };
        decorations.push(rep);
      }
    }

    if (token.emptyWidgets) {
      for (const ew of token.emptyWidgets) {
        if (ew.at < leafStart || ew.at > leafEnd) continue;
        const w: WidgetDecoration = {
          at: { offset: ew.at - leafStart, path },
          attributes: {
            'data-live-markdown': 'table-cell',
            'data-live-markdown-cell': ew.cellKey,
          },
          key: `lmd-ec-${blockIndex}-${ew.cellKey}-${ew.at}`,
          kind: 'widget',
          side: 0,
        };
        decorations.push(w);
      }
    }

    for (const m of token.marks) {
      const a = Math.max(m.start, leafStart) - leafStart;
      const b = Math.min(m.end, leafEnd) - leafStart;
      if (b <= a) continue;
      const mark: MarkDecoration = {
        attributes: m.attrs,
        key: `lmd-m-${blockIndex}-${(keySeq += 1)}`,
        kind: 'mark',
        range: {
          anchor: { offset: a, path },
          focus: { offset: b, path },
        },
      };
      decorations.push(mark);
    }
  }

  return decorations;
}

const defaultLiveMarkdownOptions: LiveMarkdownOptions = {
  defaultMode: 'live',
  reveal: 'token',
  syntax: {
    highlight: true,
    math: true,
    wikilink: true,
  },
};

/**
 * Headless Bear 2 / Obsidian-style live Markdown preview plugin.
 *
 * Decorates plain-text Markdown paragraphs with inline replace and mark
 * decorations that hide syntax delimiters when the caret leaves a token and
 * reveal them on caret entry without mutating the document.
 */
export const BaseLiveMarkdownPlugin = definePlugin({
  activate: ({ editor, options, viewStore }) => {
    const ed = editor as Editor;
    const vs = viewStore as StateStore<LiveMarkdownViewState> | undefined;
    const configuredDefault = (options as LiveMarkdownOptions | undefined)
      ?.defaultMode;
    const initialMode = EXPLICIT_MODE_EDITORS.has(ed)
      ? liveMarkdownGetMode(ed)
      : (configuredDefault ?? vs?.get('mode') ?? 'live');
    if (vs && vs.get('mode') !== initialMode) {
      vs.set({ mode: initialMode });
    }
    if (parentViewOf(ed)) {
      syncLiveMarkdownReadMode(ed, initialMode);
    }
    const stopView = vs?.subscribe(() => {
      if (parentViewOf(ed)) {
        syncLiveMarkdownReadMode(ed, liveMarkdownGetMode(ed));
      }
    });
    const stopReadLock = parentViewOf(ed)
      ? observeLiveMarkdownReadLock(ed)
      : undefined;
    return () => {
      stopView?.();
      stopReadLock?.();
      if (OWNED_VIEWING.get(ed)) {
        OWNED_VIEWING.set(ed, false);
        if (!getEditorReadOnlyState(ed)) {
          setEditorViewing(ed, false);
        }
      }
    };
  },
  api: ({ editor }) => ({
    getMode: (): LiveMarkdownMode => liveMarkdownGetMode(editor),
    setMode: (mode: LiveMarkdownMode): LiveMarkdownMode =>
      liveMarkdownSetMode(editor, mode),
  }),
  commands: ({ editor }) => ({
    setMode: (mode: LiveMarkdownMode): LiveMarkdownMode =>
      liveMarkdownSetMode(editor, mode),
  }),
  decorate: {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: (opts?: unknown) => void;
    }) => {
      let prevKeys = activeSelectionBlockKeys(editor);
      const initSel = selectionGet(editor);
      let prevWasLarge = Boolean(
        initSel?.kind === 'text' &&
        Math.abs(initSel.focus.path[0] - initSel.anchor.path[0]) >
          MAX_KEYED_DIRTY_BLOCKS
      );
      let prevSelKey = '';
      let deferredKeys: Set<NodeKey> | 'all' | null = null;

      const selectionSignature = (): string => {
        const sel = selectionGet(editor);
        if (!sel || sel.kind !== 'text') return '';
        return `${sel.anchor.path.join('.')}:${sel.anchor.offset}-${sel.focus.path.join('.')}:${sel.focus.offset}`;
      };
      prevSelKey = selectionSignature();

      const flushRefresh = (target: Set<NodeKey> | 'all') => {
        if (target === 'all') {
          refresh({ nodeKeys: 'all' });
          return;
        }
        if (target.size > MAX_KEYED_DIRTY_BLOCKS) {
          refresh({ nodeKeys: 'all' });
          return;
        }
        if (target.size > 0) {
          refresh({ nodeKeys: [...target] });
        }
      };

      const flushDeferred = () => {
        if (!deferredKeys) return;
        const next = deferredKeys;
        deferredKeys = null;
        flushRefresh(next);
      };

      const enqueueDirty = (dirty: Set<NodeKey> | 'all') => {
        if (isPointerDragging(editor) || isEditorComposing(editor)) {
          if (dirty === 'all' || deferredKeys === 'all') {
            deferredKeys = 'all';
          } else {
            deferredKeys ??= new Set();
            for (const k of dirty) deferredKeys.add(k);
          }
          scheduleAfterPointerDrag(editor, flushDeferred);
          return;
        }
        flushRefresh(dirty);
      };

      const stopCommit = editor.subscribe((commit) => {
        const mode = liveMarkdownGetMode(editor);
        const options = resolveOptions(editor);
        const dirty = new Set<NodeKey>();
        let forceAll = false;

        let commitIndices: readonly number[] | null = null;
        if (commit.docChanged) {
          if (!isEditorComposing(editor)) {
            COMPOSING_REVEAL_CACHE.get(editor)?.clear();
          }
          commitIndices = commitChangedBlockIndices(commit);
          const [scanCache] = ensureDocScanCache(
            editor,
            undefined,
            options,
            commitIndices
          );
          const changedIndices = [...scanCache.pendingDirtyIndices];
          scanCache.pendingDirtyIndices.clear();
          if (changedIndices.length > MAX_KEYED_DIRTY_BLOCKS) {
            forceAll = true;
          } else {
            for (const idx of changedIndices) {
              const blk = blockAt(editor, idx);
              const k = blk ? nodeKey(editor, blk) : null;
              if (k !== null) dirty.add(k);
            }
          }
        }

        const nextSelKey = selectionSignature();
        if (nextSelKey !== prevSelKey) {
          prevSelKey = nextSelKey;
          if (!isEditorComposing(editor)) {
            COMPOSING_REVEAL_CACHE.get(editor)?.clear();
          }
          const nextKeys = activeSelectionBlockKeys(editor);
          const sel = selectionGet(editor);
          const spansLarge = Boolean(
            sel?.kind === 'text' &&
            Math.abs(sel.focus.path[0] - sel.anchor.path[0]) >
              MAX_KEYED_DIRTY_BLOCKS
          );
          if (mode === 'live' && options.reveal !== 'always') {
            if (spansLarge || prevWasLarge) {
              forceAll = true;
            } else {
              for (const k of prevKeys) {
                if (nodesPath(editor, k)) dirty.add(k);
              }
              for (const k of nextKeys) dirty.add(k);
            }
          }
          prevWasLarge = spansLarge;
          prevKeys = nextKeys;
        }

        if (commit.docChanged && commitIndices && !forceAll && dirty.size > 0) {
          for (const idx of commitIndices) {
            const blk = blockAt(editor, idx);
            const bk = blk ? nodeKey(editor, blk) : null;
            if (bk !== null) dirty.delete(bk);
          }
        }

        if (forceAll) {
          enqueueDirty('all');
        } else if (dirty.size > 0) {
          enqueueDirty(dirty);
        }
      });

      const stopView = subscribeLiveMarkdownMode(editor, () => {
        prevKeys = activeSelectionBlockKeys(editor);
        deferredKeys = null;
        refresh({ nodeKeys: 'all' });
      });

      return () => {
        stopCommit();
        stopView?.();
        POINTER_GUARDS.get(editor)?.flushPending.delete(flushDeferred);
      };
    },
    read: ({
      editor,
      entry,
      static: isStatic,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
      readonly static?: boolean;
    }) => readBlockDecorations(editor, entry, Boolean(isStatic)),
    static: true,
  },
  initialViewState: (opts?: LiveMarkdownOptions): LiveMarkdownViewState => ({
    mode: opts?.defaultMode ?? 'live',
  }),
  key: 'live_markdown',
  options: defaultLiveMarkdownOptions,
  stateFields: (): LiveMarkdownViewState => ({ mode: 'live' }),
});
