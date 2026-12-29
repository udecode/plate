import {
  type Editor,
  type ElementNode,
  getEditorReadOnlyState,
  getEditorViewingState,
  nodesInsert,
  pathEquals,
  type Point,
  pointEquals,
  rangeEdges,
  rangeIsCollapsed,
  selectionGet,
  selectionSet,
  textDelete,
  textInsertAt,
  type Transaction,
} from '../../core';
import type { DeleteInput, InsertBreakInput } from '../../core/commands';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import { type Cell, splitRow } from '../grammar/blocks';
import { type LivePrefix, type LiveRow, readFence } from '../grammar/live';
import {
  blockElementAt,
  type Live,
  liveMarkdownGetMode,
  liveOptions,
  pointAt,
  positionOf,
  readLive,
} from './state';

const canEdit = (editor: Editor, isLiveOnly = false): boolean => {
  const mode = liveMarkdownGetMode(editor);

  return (
    (isLiveOnly ? mode === 'live' : mode !== 'read') &&
    !getEditorReadOnlyState(editor) &&
    !getEditorViewingState(editor)
  );
};

/** The caret of a transaction, and the document around it. */
const readCaret = (tx: Transaction) => {
  const selection = tx.selection();

  if (selection?.kind !== 'text' || !rangeIsCollapsed(selection)) return null;
  const { anchor: point, root } = selection;
  const [index = 0] = point.path;
  const live = readLive(
    resolveEditorFromTarget(tx),
    root,
    tx.steps.length ? tx : undefined
  );
  const block = live.nodes[index];

  if (!block) return null;
  const { rows, source } = live.doc.blocks[index];
  const at = positionOf(block, point);
  const row = rows.findLast(({ from }) => from <= at) ?? rows[0];

  return { at, block, index, live, point, root, row, rows, source };
};

type Caret = NonNullable<ReturnType<typeof readCaret>>;

const setCaret = (tx: Transaction, point: Point, root?: string): void => {
  selectionSet(tx, { anchor: point, focus: point, root });
};

type RemoveTarget = Readonly<{
  block: ElementNode | null;
  index: number;
  root?: string;
}>;

const remove = (
  tx: Transaction,
  { block, index, root }: RemoveTarget,
  from: number,
  to: number
): void => {
  textDelete(tx, {
    at: {
      anchor: pointAt(block, index, from),
      focus: pointAt(block, index, to),
    },
    root,
  });
};

/** How much of an indent one step back takes. */
const outdentOf = (indent: string): number =>
  indent.startsWith('\t') ? 1 : Math.min(2, indent.search(/[^ ]|$/));

/** Takes one level off a marker, or all of it. */
const stripMarker = (
  tx: Transaction,
  caret: Caret,
  from: number,
  { indent, kind, level, text }: LivePrefix
): void => {
  const isNested = kind === 'blockquote' && level > 1;

  remove(
    tx,
    caret,
    from + (isNested ? text.search(/>[ \t]?$/) : 0),
    from + (outdentOf(indent) || text.length)
  );
};

/** The marker that goes on with a quote or a list. */
const nextMarker = ({ box, isOrdered, kind, text }: LivePrefix): string => {
  if (kind === 'task') {
    return `${text.slice(0, box + 1)} ${text.slice(box + 2)}`;
  }
  if (isOrdered) return text.replace(/\d+/, (mark) => String(Number(mark) + 1));

  return kind === 'blockquote' && text.endsWith('>') ? `${text} ` : text;
};

/** Whether the code that starts in a block ends, before other code starts. */
const isClosed = ({ doc: { blocks } }: Live, index: number): boolean => {
  for (let below = index + 1; below < blocks.length; below += 1) {
    const { rows, source } = blocks[below];

    for (const { fence, from, to } of rows) {
      if (fence === 'close') return true;
      if (readFence(source.slice(from, to))) return false;
    }
  }

  return false;
};

/** The table line that a block is, or null. */
const tableRowAt = ({ doc }: Live, index: number): LiveRow | null => {
  const { rows = [] } = doc.blocks[index] ?? {};

  return rows.length === 1 && rows[0].kind.startsWith('table') ? rows[0] : null;
};

const isDelimiter = (live: Live, index: number): boolean =>
  tableRowAt(live, index)?.kind === 'table-delimiter';

const cellsAt = ({ doc }: Live, index: number): readonly Cell[] =>
  splitRow(doc.blocks[index].source);

const cellAt = (cells: readonly Cell[], position: number): number => {
  const index = cells.findIndex(
    ({ left, right }) => left <= position && position <= right
  );

  return index === -1 && position > cells[0].left
    ? cells.length - 1
    : Math.max(index, 0);
};

/** Behind the text of a cell, or in the middle of an empty one. */
const caretOf = ({ from, left, right, text }: Cell): number => {
  if (text) return from + text.length;

  return right - left > 1 ? left + 1 : left;
};

const pointIn = (live: Live, index: number, cell?: Cell): Point =>
  pointAt(live.nodes[index], index, cell ? caretOf(cell) : 0);

/** Adds an empty row with the caret in its first cell. */
const insertRow = (
  tx: Transaction,
  { type }: ElementNode,
  index: number,
  columns: number,
  root?: string
): void => {
  const text = `|${'  |'.repeat(columns)}`;

  nodesInsert(tx, { children: [{ text }], type }, { at: [index], root });
  setCaret(tx, { offset: 2, path: [index, 0] }, root);
};

const breakRow = (tx: Transaction, caret: Caret, { kind }: LiveRow): void => {
  const { block, index, live, root, source } = caret;
  const cells = cellsAt(live, index);

  if (kind === 'table-row' && cells.every((cell) => !cell.text)) {
    remove(tx, caret, 0, source.length);

    return;
  }
  const below = index + (kind === 'table-header' ? 2 : 1);

  if (kind !== 'table-row' && tableRowAt(live, below)) {
    setCaret(tx, pointIn(live, below, cellsAt(live, below)[0]), root);
  } else insertRow(tx, block, below, cells.length, root);
};

/** Enter goes on with a list or a quote, ends an empty one, and closes code. */
export const insertLiveBreak = (
  tx: Transaction,
  input: InsertBreakInput | undefined,
  next: () => boolean
): boolean => {
  const isEditable = canEdit(resolveEditorFromTarget(tx));
  const caret = isEditable && !input?.at ? readCaret(tx) : null;

  if (!caret) return next();
  const { at, block, index, live, point, root, row, rows, source } = caret;
  const table = tableRowAt(live, index);

  if (table) {
    breakRow(tx, caret, table);

    return true;
  }
  if (row.kind === 'code-fence' && row.fence === 'open') {
    const isOpen = at === source.length && !isClosed(live, index);

    if (!next()) return false;
    if (isOpen && tx.selection()?.anchor?.path[0] === index + 1) {
      nodesInsert(
        tx,
        { children: [{ text: row.state.fence }], type: block.type },
        { at: [index + 2], root }
      );
    }

    return true;
  }
  const owner = rows.findLast(({ from, prefix }) => prefix && from <= at);

  if (!owner?.prefix || row.state.fence || row.fence) return next();
  const { prefix } = owner;

  if (prefix.kind === 'heading') return next();
  const start = owner.from + prefix.text.length;

  if (start === owner.to && row === owner) {
    stripMarker(tx, caret, owner.from, prefix);

    return true;
  }
  if (!next()) return false;
  const { anchor } = tx.selection() ?? {};

  if (at >= start && anchor && !pointEquals(anchor, point)) {
    textInsertAt(tx, anchor, nextMarker(prefix), root);
  }

  return true;
};

/** Whether the input deletes the character in front of a caret. */
const isBackspace = (
  caret: Point,
  { at, direction, unit = 'character' }: DeleteInput = {}
): boolean => {
  if (direction === 'forward' || unit !== 'character') return false;
  if (at === undefined) return true;
  const { anchor, focus } = (at ?? {}) as {
    readonly anchor?: Point;
    readonly focus?: Point;
  };

  if (!anchor || !focus) return false;
  const [start, end] = rangeEdges({ anchor, focus });

  return (
    pointEquals(end, caret) &&
    pathEquals(start.path, end.path) &&
    start.offset < end.offset
  );
};

/** Backspace behind a marker takes it as one. */
export const deleteLiveMarker = (
  tx: Transaction,
  input: DeleteInput | undefined,
  next: () => boolean
): boolean => {
  const isEditable = canEdit(resolveEditorFromTarget(tx), true);
  const caret = isEditable ? readCaret(tx) : null;

  if (!caret) return next();
  const { at, point, row } = caret;

  if (
    !row.prefix ||
    at !== row.from + row.prefix.text.length ||
    point.path.length !== 2 ||
    !isBackspace(point, input)
  ) {
    return next();
  }
  stripMarker(tx, caret, row.from, row.prefix);

  return true;
};

const moveCaret = (editor: Editor, point: Point, root?: string): true => {
  editor.tx((tx) => setCaret(tx, point, root));

  return true;
};

/** Goes to the next or the last cell, and adds a row at the end of a table. */
const moveCell = (
  editor: Editor,
  live: Live,
  point: Point,
  isBack: boolean,
  root?: string
): boolean => {
  const [index = 0] = point.path;
  const step = isBack ? -1 : 1;
  const row = tableRowAt(live, index);
  const block = live.nodes[index];
  const cells = row ? cellsAt(live, index) : [];

  if (!block || !cells.length || row?.kind === 'table-delimiter') return false;
  const near = cells[cellAt(cells, positionOf(block, point)) + step];

  if (near) return moveCaret(editor, pointIn(live, index, near), root);
  const other = index + (isDelimiter(live, index + step) ? 2 * step : step);

  // Nothing is in front of the first cell of a table.
  if (isBack && row?.kind === 'table-header') return true;
  if (tableRowAt(live, other)) {
    return moveCaret(
      editor,
      pointIn(live, other, cellsAt(live, other).at(isBack ? -1 : 0)),
      root
    );
  }
  if (!isBack) {
    editor.tx((tx) => insertRow(tx, block, other, cells.length, root));
  }

  return true;
};

/** Tab moves between cells, or indents every list item that is selected. */
export const indentLive = (editor: Editor, isBack: boolean): boolean => {
  const selection = selectionGet(editor);

  if (selection?.kind !== 'text' || !canEdit(editor)) return false;
  const { anchor, root } = selection;
  const live = readLive(editor, root);

  if (
    rangeIsCollapsed(selection) &&
    moveCell(editor, live, anchor, isBack, root)
  ) {
    return true;
  }
  const [start, end] = rangeEdges(selection);
  const items: Array<{ from: number; index: number; indent: string }> = [];

  for (let index = start.path[0]; index <= end.path[0]; index += 1) {
    const block = live.nodes[index];
    const { rows = [], source = '' } = live.doc.blocks[index] ?? {};

    if (!block) continue;
    const from = index === start.path[0] ? positionOf(block, start) : 0;
    const to = index === end.path[0] ? positionOf(block, end) : source.length;
    let item: LiveRow | null = null;

    for (const row of rows) {
      if (row.prefix) item = row;
      if (!item?.prefix || row.from > to || row.to < from) continue;
      const { indent, kind } = item.prefix;
      const last = items.at(-1);

      if (kind !== 'list-item' && kind !== 'task') continue;
      if (last?.index === index && last.from === item.from) continue;
      items.push({ from: item.from, indent, index });
    }
  }
  if (!items.length) return false;
  // From the end, so that no change moves the next one.
  items.reverse();
  editor.tx(
    (tx) => {
      for (const { from, indent, index } of items) {
        const block = blockElementAt(tx, index, root);
        const size = outdentOf(indent);

        if (!isBack) textInsertAt(tx, pointAt(block, index, from), '  ', root);
        else if (size) remove(tx, { block, index, root }, from, from + size);
      }
    },
    { merge: false }
  );

  return true;
};

/** Whether the caret still has a line above or below it in the same box. */
const hasVisualLine = (
  event: unknown,
  selector: string,
  direction: -1 | 1
): boolean => {
  const { target } = (event ?? {}) as { readonly target?: Node | null };
  const dom = target?.ownerDocument;
  const { focusNode = null, focusOffset = 0 } =
    dom?.defaultView?.getSelection?.() ?? {};

  if (!dom || !focusNode) return false;
  const element =
    focusNode.nodeType === 1 ? (focusNode as Element) : focusNode.parentElement;
  const box = element?.closest(selector);

  if (!box) return false;
  const caret = dom.createRange();
  const content = dom.createRange();

  try {
    caret.setStart(focusNode, focusOffset);
    caret.collapse(true);
  } catch {
    return false;
  }
  content.selectNodeContents(box);
  const at = [...caret.getClientRects()].findLast(({ height }) => height > 0);

  return (
    !!at &&
    [...content.getClientRects()].some(
      ({ bottom, height, top, width }) =>
        height > 0 &&
        width > 0 &&
        (direction > 0 ? top >= at.bottom - 2 : bottom <= at.top + 2)
    )
  );
};

/** An arrow key keeps the column of a table and skips its hidden second line. */
export const moveLiveLine = (
  editor: Editor,
  direction: -1 | 1,
  isExtending: boolean,
  event?: unknown
): boolean => {
  const selection = selectionGet(editor);

  if (selection?.kind !== 'text' || !canEdit(editor, true)) return false;
  const { root } = selection;
  const live = readLive(editor, root);
  const { blocks } = live.doc;
  const [start, end] = rangeEdges(selection);
  const edge = direction > 0 ? end : start;
  const origin = isExtending ? selection.focus : edge;
  const [index = 0] = origin.path;
  const block = live.nodes[index];
  const isHidden = liveOptions(editor).reveal !== 'always';
  const row = tableRowAt(live, index);
  const isSkipped = (at: number) => isHidden && isDelimiter(live, at);

  // Out of a table, only the line under a hidden one needs help.
  if (!block || (!row && (direction > 0 || !isSkipped(index - 1)))) {
    return false;
  }
  if (
    row?.kind !== 'table-delimiter' &&
    (isExtending || rangeIsCollapsed(selection)) &&
    hasVisualLine(
      event,
      row
        ? '[data-live-markdown="table-cell"]'
        : '[data-editor-node="element"]',
      direction
    )
  ) {
    return false;
  }
  const position = positionOf(block, origin);
  const cells = row ? cellsAt(live, index) : [];

  if (row && !cells.length) return false;
  const column = row ? cellAt(cells, position) : 0;
  const { from, text } = cells[column] ?? { from: 0, text: null };
  const offset = Math.max(position - from, 0);
  const inner =
    row?.kind === 'table-delimiter'
      ? 0
      : Math.min(offset, text?.length ?? offset);
  let to = index + direction;

  while (isSkipped(to)) to += direction;
  const other = live.nodes[to];
  let point: Point;

  if (to < 0 || to >= blocks.length) {
    // The document ends here.
    if (!row) return false;
    point = pointAt(
      block,
      index,
      direction > 0 ? blocks[index].source.length : 0
    );
  } else if (!other) return false;
  else if (tableRowAt(live, to)) {
    const targets = cellsAt(live, to);
    const cell = targets[Math.min(column, targets.length - 1)];

    point = pointAt(
      other,
      to,
      cell?.text ? cell.from + Math.min(inner, cell.text.length) : caretOf(cell)
    );
  } else {
    point = pointAt(other, to, direction > 0 ? 0 : blocks[to].source.length);
  }
  editor.tx((tx) => {
    selectionSet(tx, {
      anchor: isExtending ? selection.anchor : point,
      focus: point,
      root,
    });
  });

  return true;
};
