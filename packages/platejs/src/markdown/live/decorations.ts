import {
  type Descendant,
  type Editor,
  type ElementNode,
  isEditorComposing,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeKey,
  nodesPath,
  type Path,
  rangeEdges,
  selectionGet,
} from '../../core';
import type { Decoration } from '../../core/public-types';
import type { LiveBlock, LiveRow, LiveSpan } from '../grammar/live';
import {
  blockElementAt,
  childStart,
  defer,
  isPointerDragging,
  liveMarkdownGetMode,
  liveOptions,
  positionOf,
  readLive,
  subscribeMode,
  textOffset,
} from './state';

const NONE: readonly Decoration[] =
  /*#__PURE__*/
  Object.freeze([]);
/** A refresh of more blocks than this refreshes all of them. */
const MAX_BLOCKS = 64;

type Attributes = Readonly<Record<string, string>>;
/** The start and the end of a selection in the source of one block. */
type Caret = readonly [from: number, to: number];

const flag = (name: string): Attributes => ({
  [`data-live-markdown-${name}`]: 'true',
});
const LM = 'data-live-markdown';
const HIDDEN: Attributes = { [LM]: 'hidden' };
const SYNTAX: Attributes = { [LM]: 'syntax' };
/** The flag of each span that styles its text. */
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

/** What each block showed last, which stays while a composition goes on. */
const CARETS =
  /*#__PURE__*/
  new WeakMap<Editor, Map<ElementNode, Caret | null>>();

const caretIn = (
  editor: Editor,
  block: ElementNode,
  index: number
): Caret | null => {
  const carets = CARETS.get(editor) ?? new Map<ElementNode, Caret | null>();
  const known = carets.get(block);

  if (known !== undefined && isEditorComposing(editor)) return known;
  CARETS.set(editor, carets);
  carets.delete(block);
  const selection = selectionGet(editor);

  if (selection?.kind !== 'text') return null;
  const [start, end] = rangeEdges(selection);

  if (index < start.path[0] || index > end.path[0]) return null;
  const caret: Caret = [
    index === start.path[0] ? positionOf(block, start) : 0,
    index === end.path[0]
      ? positionOf(block, end)
      : childStart(block, block.children.length),
  ];

  carets.set(block, caret);

  return caret;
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

/** Draws one text node of a block: hides or shows its marks, and styles the rest. */
const drawText = (
  block: ElementNode,
  { rows, source, texts }: LiveBlock,
  path: Path,
  size: number,
  isShown: (from: number, to: number) => boolean
): readonly Decoration[] => {
  const decorations: Decoration[] = [];
  const [index, child] = path as [number, number];
  const start = childStart(block, child);
  const isOutside = (from: number, to: number) =>
    to <= start || from >= start + size;
  const rangeOf = (from: number, to: number) => ({
    anchor: { offset: Math.max(from - start, 0), path },
    focus: { offset: Math.min(to - start, size), path },
  });
  const mark = (from: number, to: number, attributes: Attributes): void => {
    if (from >= to || isOutside(from, to)) return;
    decorations.push({
      attributes,
      key: `lmd-m-${index}-${decorations.length}`,
      kind: 'mark',
      range: rangeOf(from, to),
    });
  };
  const hide = (
    from: number,
    to: number,
    isRevealed: boolean,
    { hidden = HIDDEN, revealed = SYNTAX } = {}
  ): void => {
    if (from >= to || isOutside(from, to)) return;
    if (isRevealed) mark(from, to, revealed);
    else {
      decorations.push({
        atomic: false,
        attributes: hidden,
        key: `lmd-rep-${index}-${from}-${to}`,
        kind: 'replace',
        range: rangeOf(from, to),
      });
    }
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
            [`${LM}-task-offset`]: String(textOffset(block, from + box)),
            'data-checked': String(isChecked),
          };

    // At the start of the text, the caret is behind the marker, not in it.
    hide(marker, end, isShown(from, end - 1), { hidden });
    if (isChecked) mark(end, to, flag('task-done'));
  };
  const drawCells = ({ cells, from, state, to }: LiveRow): void => {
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
      const side = state.columns?.[column];
      const attributes: Attributes = {
        [`${LM}-cell`]: `${from}:${column}`,
        ...(side === 'center' || side === 'right'
          ? { [`${LM}-align`]: side }
          : {}),
      };
      const cell = from + (text ? inner : left);

      pipe(cell, column ? 'inner' : 'start');
      last = from + right;
      if (left < right) mark(cell, last, attributes);
      else if (cell >= start && cell <= start + size) {
        // A cell without a character still needs a place in its row.
        decorations.push({
          at: { offset: cell - start, path },
          attributes: { [LM]: 'table-cell', ...attributes },
          key: `lmd-ec-${index}-${from}:${column}-${cell}`,
          kind: 'widget',
          side: 0,
        });
      }
    }
    pipe(to, 'end');
  };
  const drawSpan = (at: number, span: LiveSpan): void => {
    const [from, open] = [at + span.from, at + span.open];
    const [close, to] = [at + span.close, at + span.to];

    if (isOutside(from, to)) return;
    // Entities and line breaks show their source.
    if (span.kind === 'char' && source[from] === '\\') {
      hide(from, open, isShown(from, to));
    }
    const format = FORMATS[span.kind];

    // Without any text, only the marks can show that something is there.
    if (!format || open >= close) return;
    const isRevealed = isShown(from, to);
    const [target] =
      span.kind === 'wikilink' ? (span.value ?? '').split(/\\?\|/) : [''];

    hide(from, open, isRevealed);
    hide(close, to, isRevealed);
    mark(open, close, {
      ...flag(format),
      ...(target ? { [`${LM}-target`]: target.trim() } : {}),
      ...(span.url ? { [`${LM}-href`]: span.url } : {}),
    });
    if (span.kind !== 'math') return;
    for (const { 0: name, 1: slash, index: offset } of source
      .slice(open, close)
      .matchAll(/(\\?)[A-Za-z\u0370-\u03FF]+/g)) {
      if (!slash) {
        mark(open + offset, open + offset + name.length, flag('math-var'));
      }
    }
  };

  for (const row of rows) {
    if (isOutside(row.from, row.to)) continue;
    if (row.kind === 'hr' || row.fence || row.kind === 'table-delimiter') {
      hide(row.from, row.to, isShown(row.from, row.to));
    } else drawPrefix(row);
  }
  for (const { at, spans } of texts) {
    for (const span of spans) drawSpan(at, span);
  }
  for (const row of rows) if (row.cells.length) drawCells(row);

  return decorations;
};

/** Source mode shows the text as it is, and only lets links open. */
const drawLinks = (
  block: ElementNode,
  { texts }: LiveBlock,
  path: Path,
  size: number
): readonly Decoration[] => {
  const start = childStart(block, path[1]);

  return texts.flatMap(({ at, spans }) =>
    spans.flatMap(({ from, to, url }): Decoration[] => {
      const anchor = Math.max(at + from - start, 0);
      const focus = Math.min(at + to - start, size);

      if (!url || anchor >= focus) return [];

      return [
        {
          attributes: { [`${LM}-href`]: url },
          key: `lmd-src-href-${path[0]}-${at + from}`,
          kind: 'mark',
          range: {
            anchor: { offset: anchor, path },
            focus: { offset: focus, path },
          },
        },
      ];
    })
  );
};

export function readBlockDecorations(
  editor: Editor,
  [node, path]: readonly [Descendant, Path],
  isStatic = false
): readonly Decoration[] {
  const [index, child] = path;
  const isBlock = isElementNode(node) && path.length === 1;

  if (
    index === undefined ||
    (!isBlock && !(isTextNode(node) && path.length === 2))
  ) {
    return NONE;
  }
  const own = liveMarkdownGetMode(editor);
  const mode = isStatic && own !== 'source' ? 'read' : own;

  if (mode === 'source' && isBlock) {
    return [{ at: path, attributes: { [`${LM}-mode`]: mode }, kind: 'node' }];
  }
  if (mode === 'source' && isStatic) return NONE;
  const { doc, nodes } = readLive(editor);
  const live = doc.blocks[index];
  const block = nodes[index];

  if (!live || !block) return NONE;
  if (mode === 'source') {
    return drawLinks(block, live, path, (node as { text: string }).text.length);
  }
  const { reveal = 'token' } = liveOptions(editor);
  const caret = mode === 'read' ? null : caretIn(editor, block, index);
  const isAlways = mode === 'live' && reveal === 'always';

  if (isBlock) {
    return [
      {
        at: path,
        attributes: {
          ...blockAttributes(live.rows[0]),
          [`${LM}-mode`]: mode,
          ...(caret || isAlways ? flag('active') : {}),
        },
        kind: 'node',
      },
    ];
  }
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

  return isTextNode(node) && child !== undefined && node.text
    ? drawText(block, live, path, node.text.length, isShown)
    : NONE;
}

type Keys = ReadonlySet<NodeKey> | 'all';

/** The selected blocks, or all of them if there are many. */
const selectedKeys = (editor: Editor): Keys => {
  const keys = new Set<NodeKey>();
  const selection = selectionGet(editor);

  if (selection?.kind !== 'text') return keys;
  const [start, end] = rangeEdges(selection);

  if (end.path[0] - start.path[0] > MAX_BLOCKS) return 'all';
  for (let index = start.path[0]; index <= end.path[0]; index += 1) {
    const block = blockElementAt(editor, index, selection.root);
    const key = block && nodeKey(editor, block);

    if (key !== null) keys.add(key);
  }

  return keys;
};

const merge = (...parts: readonly Keys[]): Keys => {
  if (parts.includes('all')) return 'all';
  const keys = new Set(
    parts.flatMap((part) => (part === 'all' ? [] : [...part]))
  );

  return keys.size > MAX_BLOCKS ? 'all' : keys;
};

export function observeLiveMarkdownDecorations({
  editor,
  refresh,
}: {
  readonly editor: Editor;
  readonly refresh: (opts?: unknown) => void;
}): () => void {
  let selection = selectionGet(editor);
  let selected = selectedKeys(editor);
  let waiting: Keys = new Set();
  let cancel: (() => void) | undefined;

  const flush = () => {
    const keys = waiting;

    waiting = new Set();
    if (keys === 'all') refresh({ nodeKeys: keys });
    else if (keys.size) refresh({ nodeKeys: [...keys] });
  };
  const stopCommit = editor.subscribe((commit) => {
    const isComposing = isEditorComposing(editor);
    const next = selectionGet(editor);
    const parts: Keys[] = [];

    if (commit.docChanged) {
      const { stale } = readLive(editor);

      if (stale.size > MAX_BLOCKS) parts.push('all');
      else {
        parts.push(
          new Set(
            [...stale].flatMap((block) => {
              const key = block && nodeKey(editor, block);

              return key === null ? [] : [key];
            })
          )
        );
      }
      stale.clear();
    }
    if (!isComposing && (commit.docChanged || next !== selection)) {
      CARETS.delete(editor);
    }
    if (next !== selection) {
      const before = selected;

      selection = next;
      selected = selectedKeys(editor);
      if (
        liveMarkdownGetMode(editor) === 'live' &&
        liveOptions(editor).reveal !== 'always'
      ) {
        parts.push(before, selected);
      }
    }
    let keys = merge(...parts);

    if (keys !== 'all') {
      const indexOf = (key: NodeKey) => nodesPath(editor, key)?.[0];
      // The commit draws the blocks that it changed.
      const drawn = new Set(commit.changed.nodeKeys().map(indexOf));

      drawn.add(undefined);
      keys = new Set([...keys].filter((key) => !drawn.has(indexOf(key))));
    }
    waiting = merge(waiting, keys);
    if (isComposing || isPointerDragging(editor)) cancel = defer(editor, flush);
    else flush();
  });
  const stopMode = subscribeMode(editor, () => {
    selected = selectedKeys(editor);
    waiting = 'all';
    flush();
  });

  return () => {
    stopCommit();
    stopMode();
    cancel?.();
  };
}
