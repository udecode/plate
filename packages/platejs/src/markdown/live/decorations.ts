import {
  type Block,
  type DecorationEntry,
  draw,
  type Editor,
  type EditorState,
  ends,
  hasEdits,
  point,
  rangeOf,
  selectionOf,
  type Span,
} from '../../core';
import type { LiveBlock, LiveRow, LiveSpan } from '../grammar/live';
import {
  defer,
  isPointerDragging,
  liveMarkdownGetMode,
  liveOptions,
  pointAt,
  positionOf,
  readLive,
  subscribeMode,
  textOffset,
} from './state';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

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
  index: number,
  blocks: readonly Block[]
): Caret | null => {
  const range = rangeOf(selectionOf(state));
  if (!range) return null;
  const { from, to, root } = ends(range);
  if (root !== block.root) return null;
  if (to < block.start || from > block.end) return null;
  const start =
    from <= block.start ? 0 : positionOf(state, block, point(from, root));
  const end =
    to >= block.end
      ? positionOf(state, block, point(block.end, root))
      : positionOf(state, block, point(to, root));
  void index;
  void blocks;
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

const drawBlockText = (
  state: EditorState,
  block: Block,
  index: number,
  { rows, source, texts }: LiveBlock,
  isShown: (from: number, to: number) => boolean
): readonly Decoration[] => {
  const decorations: Decoration[] = [];
  const rangeFor = (from: number, to: number): Span | null => {
    if (from >= to) return null;
    const anchor = pointAt(state, block, from);
    const focus = pointAt(state, block, to);
    if (anchor.pos >= focus.pos) return null;
    return { anchor, focus };
  };
  const mark = (from: number, to: number, attrs: Attributes): void => {
    const range = rangeFor(from, to);
    if (!range) return;
    decorations.push({
      kind: 'mark',
      range,
      spec: draw({ attrs, tag: 'span' }),
    });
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
        decorations.push({
          at: pointAt(state, block, cell),
          block: false,
          key: `lmd-ec-${index}-${from}:${column}-${cell}`,
          kind: 'widget',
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
  return decorations;
};

const drawLinks = (
  state: EditorState,
  block: Block,
  { texts }: LiveBlock
): readonly Decoration[] => {
  const out: Decoration[] = [];
  for (const { at, spans } of texts) {
    for (const { from, to, url } of spans) {
      if (!url) continue;
      const anchor = pointAt(state, block, at + from);
      const focus = pointAt(state, block, at + to);
      if (anchor.pos >= focus.pos) continue;
      out.push({
        kind: 'mark',
        range: { anchor, focus },
        spec: draw({ attrs: { [`${LM}-href`]: url }, tag: 'span' }),
      });
    }
  }
  return out;
};

export function decorateLiveMarkdown({
  editor,
  readOnly,
  state,
  visible,
}: Readonly<{
  editor: Editor;
  readOnly: boolean;
  state: EditorState;
  visible: readonly Span[];
}>): readonly Decoration[] {
  const own = liveMarkdownGetMode(editor);
  const mode = readOnly && own !== 'source' ? 'read' : own;
  const roots = new Set<string | undefined>(
    visible.length ? visible.map((range) => ends(range).root) : [undefined]
  );
  const out: Decoration[] = [];
  const { reveal = 'token' } = liveOptions(editor);
  const isAlways = mode === 'live' && reveal === 'always';

  for (const root of roots) {
    const { blocks, doc } = readLive(editor, root);
    const rootVisible = visible.filter((range) => ends(range).root === root);
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index];
      const live = doc.blocks[index];
      if (!block || !live) continue;
      if (
        rootVisible.length > 0 &&
        !rootVisible.some((range) => {
          const { from, to } = ends(range);
          return block.end >= from && block.start <= to;
        })
      ) {
        continue;
      }
      if (mode === 'source') {
        out.push({
          attrs: { [`${LM}-mode`]: mode },
          kind: 'node',
          node: block.key,
        });
        if (!readOnly) {
          out.push(...drawLinks(state, block, live));
        }
        continue;
      }
      const caret =
        mode === 'read' ? null : caretIn(state, block, index, blocks);
      out.push({
        attrs: {
          ...blockAttributes(live.rows[0]),
          [`${LM}-mode`]: mode,
          ...(caret || isAlways ? flag('active') : {}),
        },
        kind: 'node',
        node: block.key,
      });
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
      out.push(...drawBlockText(state, block, index, live, isShown));
    }
  }
  return out;
}

export function observeLiveMarkdownDecorations({
  editor,
  refresh,
}: Readonly<{
  editor: Editor;
  refresh: () => void;
}>): () => void {
  let selection = selectionOf(editor);
  let cancel: (() => void) | undefined;
  const trigger = () => {
    if (isPointerDragging(editor)) cancel = defer(editor, refresh);
    else refresh();
  };
  const stopCommit = editor.subscribe((receipt) => {
    const next = selectionOf(editor);
    const docChanged = hasEdits(receipt);
    let needsRefresh = false;
    if (docChanged) {
      const { stale } = readLive(editor);
      if (stale.size > 0) {
        stale.clear();
        needsRefresh = true;
      }
    }
    if (next !== selection) {
      selection = next;
      if (
        liveMarkdownGetMode(editor) === 'live' &&
        liveOptions(editor).reveal !== 'always'
      ) {
        needsRefresh = true;
      }
    }
    if (needsRefresh) trigger();
  });
  const stopMode = subscribeMode(editor, () => {
    refresh();
  });
  return () => {
    stopCommit();
    stopMode();
    cancel?.();
  };
}
