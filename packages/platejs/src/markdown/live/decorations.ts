import {
  type Block,
  type DecorationContext,
  type DOMPart,
  type EditorState,
  ends,
  type NodeKey,
  type ObserveContext,
  point,
  rangeOf,
  selectionOf,
  type Span,
  type ViewScope,
} from '../../core';
import type { LiveBlock, LiveRow, LiveSpan } from '../grammar/live';
import {
  defer,
  isPointerDragging,
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  liveOptions,
  pointAt,
  positionOf,
  readLive,
  subscribeMode,
  textOffset,
} from './state';

/** A part of a block, with the block. */
type Drawn = readonly [NodeKey, DOMPart];
type Attributes = Readonly<Record<string, string>>;
type Caret = readonly [from: number, to: number];

const LM = 'data-live-markdown';
const flag = (name: string): Attributes => ({ [`${LM}-${name}`]: 'true' });
const HIDDEN: Attributes = { [LM]: 'hidden' };
const SYNTAX: Attributes = { [LM]: 'syntax' };
const FORMATS: Partial<Record<LiveSpan['kind'], string>> = {
  autolink: 'link',
  bold: 'bold',
  code: 'code',
  highlight: 'highlight',
  image: 'image',
  italic: 'italic',
  link: 'link',
  math: 'math',
  strike: 'strike',
  wikilink: 'wikilink',
};

const caretIn = (
  state: EditorState,
  block: Block,
  range: Span
): Caret | null => {
  const { from, to, root } = ends(range);
  if (root !== block.root) return null;
  if (to < block.start || from > block.end) return null;
  const start =
    from <= block.start ? 0 : positionOf(state, block, point(from, root));
  const end =
    to >= block.end
      ? positionOf(state, block, point(block.end, root))
      : positionOf(state, block, point(to, root));
  return [start, end];
};

const blockAttributes = ({
  fence,
  kind,
  prefix,
  state,
}: LiveRow): Attributes => {
  const attributes: Record<string, string> = { [`${LM}-block`]: kind };
  const set = (name: string, value: string) => {
    if (value) attributes[`${LM}-${name}`] = value;
  };
  if (fence) set('fence', fence);
  if (kind.startsWith('code')) set('lang', state.language);
  if (!prefix) return attributes;
  const { indent, isChecked, isOrdered, level } = prefix;
  const width = indent.replaceAll('\t', '  ').length;
  if (kind === 'heading') set('level', String(level));
  if (kind === 'blockquote') set('quote-depth', String(Math.min(level, 4)));
  if (kind === 'task') set('checked', String(isChecked));
  if (kind === 'list-item') {
    set('list-kind', isOrdered ? 'ordered' : 'unordered');
  }
  if (width > 1) set('indent', String(Math.min(width >> 1, 4)));
  return attributes;
};

/** Marks a part of the source of a block. */
const markOf = (
  state: EditorState,
  block: Block,
  from: number,
  to: number,
  attrs: Attributes
): readonly DOMPart[] => {
  const start = from < to ? pointAt(state, block, from).pos : 0;
  const end = from < to ? pointAt(state, block, to).pos : 0;
  return start < end
    ? [
        {
          kind: 'mark',
          from: start - block.start,
          to: end - block.start,
          spec: { tag: 'span', attrs },
        },
      ]
    : [];
};

const drawBlockText = (
  state: EditorState,
  block: Block,
  { rows, source, texts }: LiveBlock,
  isShown: (from: number, to: number) => boolean
): readonly DOMPart[] => {
  const parts: DOMPart[] = [];
  const mark = (from: number, to: number, attrs: Attributes): void => {
    parts.push(...markOf(state, block, from, to, attrs));
  };
  const hide = (
    from: number,
    to: number,
    isRevealed: boolean,
    { hidden = HIDDEN, revealed = SYNTAX } = {}
  ): void => {
    if (from >= to) return;
    mark(from, to, isRevealed ? revealed : hidden);
  };
  const drawPrefix = ({ from, kind, prefix, to }: LiveRow): void => {
    if (!prefix) return;
    const { box, indent, isChecked, isOrdered, level, text } = prefix;
    const end = from + text.length;
    const marker = from + indent.length;
    if (kind === 'heading' || kind === 'blockquote') {
      hide(from, end, isShown(from, to));
      if (kind === 'heading') {
        mark(end, to, { [`${LM}-heading`]: String(level) });
      }
      return;
    }
    if (isOrdered) {
      mark(marker, from + text.trimEnd().length, { [LM]: 'list-number' });
      return;
    }
    const hidden: Attributes =
      box < 0
        ? { [LM]: 'list-bullet' }
        : {
            [LM]: 'task-marker',
            [`${LM}-task-offset`]: String(textOffset(block.node, from + box)),
            'data-checked': String(isChecked),
          };
    hide(marker, end, isShown(from, end - 1), { hidden });
    if (isChecked) mark(end, to, flag('task-done'));
  };
  const drawCells = ({ cells, from, state: rowState, to }: LiveRow): void => {
    const isRevealed = isShown(from, to);
    let last = from;
    const pipe = (end: number, side: 'end' | 'inner' | 'start') => {
      hide(last, end, isRevealed, {
        revealed: { ...SYNTAX, [`${LM}-table-pipe`]: side },
      });
    };
    for (const [
      column,
      { from: inner, left, right, text },
    ] of cells.entries()) {
      const side = rowState.columns?.[column];
      const attrs: Attributes = {
        [LM]: 'table-cell',
        [`${LM}-cell`]: `${from}:${column}`,
        ...(side === 'center' || side === 'right'
          ? { [`${LM}-align`]: side }
          : {}),
      };
      const cell = from + (text ? inner : left);
      pipe(cell, column ? 'inner' : 'start');
      last = from + right;
      if (left < right) mark(cell, last, attrs);
      else {
        parts.push({
          kind: 'widget',
          at: pointAt(state, block, cell).pos - block.start,
          key: `lmd-ec-${block.key}-${from}:${column}-${cell}`,
        });
      }
    }
    pipe(to, 'end');
  };
  const drawSpan = (at: number, liveSpan: LiveSpan): void => {
    const [from, open] = [at + liveSpan.from, at + liveSpan.open];
    const [close, to] = [at + liveSpan.close, at + liveSpan.to];
    if (liveSpan.kind === 'char' && source[from] === '\\') {
      hide(from, open, isShown(from, to));
    }
    const format = FORMATS[liveSpan.kind];
    if (!format || open >= close) return;
    const isRevealed = isShown(from, to);
    const [target] =
      liveSpan.kind === 'wikilink'
        ? (liveSpan.value ?? '').split(/\\?\|/)
        : [''];
    hide(from, open, isRevealed);
    hide(close, to, isRevealed);
    mark(open, close, {
      ...flag(format),
      ...(target ? { [`${LM}-target`]: target.trim() } : {}),
      ...(liveSpan.url ? { [`${LM}-href`]: liveSpan.url } : {}),
    });
    if (liveSpan.kind !== 'math') return;
    for (const { 0: name, 1: slash, index: offset } of source
      .slice(open, close)
      .matchAll(/(\\?)[A-Za-z\u0370-\u03FF]+/g)) {
      if (!slash && offset !== undefined) {
        mark(open + offset, open + offset + name.length, flag('math-var'));
      }
    }
  };
  for (const row of rows) {
    if (row.kind === 'hr' || row.fence || row.kind === 'table-delimiter') {
      hide(row.from, row.to, isShown(row.from, row.to));
    } else drawPrefix(row);
  }
  for (const { at, spans } of texts) {
    for (const liveSpan of spans) drawSpan(at, liveSpan);
  }
  for (const row of rows) if (row.cells.length) drawCells(row);
  return parts;
};

const drawLinks = (
  state: EditorState,
  block: Block,
  { texts }: LiveBlock
): readonly DOMPart[] =>
  texts.flatMap(({ at, spans }) =>
    spans.flatMap(({ from, to, url }) =>
      url
        ? markOf(state, block, at + from, at + to, { [`${LM}-href`]: url })
        : []
    )
  );

interface Look {
  readonly mode: LiveMarkdownMode;
  readonly readOnly: boolean;
  readonly reveal: NonNullable<LiveMarkdownOptions['reveal']>;
  readonly caret: Caret | null;
}
const drawBlock = (
  state: EditorState,
  block: Block,
  live: LiveBlock,
  { caret, mode, readOnly, reveal }: Look
): readonly DOMPart[] => {
  if (mode === 'source') {
    return [
      { kind: 'node', attrs: { [`${LM}-mode`]: mode } },
      ...(readOnly ? [] : drawLinks(state, block, live)),
    ];
  }
  const isAlways = mode === 'live' && reveal === 'always';
  const { source } = live;
  const isShown = (from: number, to: number): boolean => {
    if (isAlways || !caret) return isAlways;
    if (reveal !== 'line') return from <= caret[1] && caret[0] <= to;
    const end = source.indexOf('\n', to);
    return (
      (from ? source.lastIndexOf('\n', from - 1) + 1 : 0) <= caret[1] &&
      caret[0] <= (end === -1 ? source.length : end)
    );
  };
  const attrs = {
    ...blockAttributes(live.rows[0]),
    [`${LM}-mode`]: mode,
    ...(caret || isAlways ? flag('active') : {}),
  };
  return [
    { kind: 'node', attrs },
    ...drawBlockText(state, block, live, isShown),
  ];
};

interface Known {
  readonly node: Block['node'];
  readonly name: string;
  readonly parts: readonly Drawn[];
}
/** What each block was drawn as, so that a draw reads only those of which something changed. */
const known =
  /*#__PURE__*/
  new WeakMap<LiveBlock, Known>();
/** The selection that a view shows. While the user drags, it is the one from before that. */
const shown =
  /*#__PURE__*/
  new WeakMap<ViewScope, Span | null>();

/** Shows Markdown as what it means, and the syntax of it only around the caret. */
export function* drawLiveMarkdown(
  state: EditorState,
  { editor, readOnly, scope, visible }: DecorationContext
): Generator<Drawn> {
  const own = liveMarkdownGetMode(editor);
  const mode = readOnly && own !== 'source' ? 'read' : own;
  const { reveal = 'token' } = liveOptions(editor);
  if (!shown.has(scope) || !isPointerDragging(editor)) {
    shown.set(scope, rangeOf(selectionOf(state)));
  }
  const selected = mode === 'live' ? (shown.get(scope) ?? null) : null;
  for (const range of visible) {
    const { from, root, to } = ends(range);
    const { blocks, doc } = readLive(editor, root);
    const first = blocks.findIndex(({ end }) => end >= from);
    for (let i = first; i >= 0 && i < blocks.length; i += 1) {
      const block = blocks[i];
      const live = doc.blocks[i];
      if (!block || !live || block.start > to) break;
      const caret = selected && caretIn(state, block, selected);
      const { key, node } = block;
      const name = `${live.version} ${key} ${mode} ${reveal} ${readOnly} ${caret}`;
      let now = known.get(live);
      if (now?.node !== node || now.name !== name) {
        const look = { caret, mode, readOnly, reveal };
        const parts = drawBlock(state, block, live, look);
        now = { node, name, parts: parts.map((part) => [key, part]) };
        known.set(live, now);
      }
      yield* now.parts;
    }
  }
}

/** Each commit draws the view, except for a selection that the user still drags. */
export function observeLiveMarkdown({
  editor,
  refresh,
}: ObserveContext): () => void {
  const draw = () => refresh([]);
  let cancel: (() => void) | undefined;
  const stopCommit = editor.subscribe(() => {
    if (!isPointerDragging(editor)) return;
    cancel?.();
    cancel = defer(editor, draw);
  });
  const stopMode = subscribeMode(editor, draw);
  return () => {
    stopCommit();
    stopMode();
    cancel?.();
  };
}
