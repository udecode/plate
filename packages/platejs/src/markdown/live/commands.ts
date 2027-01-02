import {
  type Block,
  deleteRange,
  type Editor,
  editorOf,
  ends,
  insertText,
  isCollapsed,
  point,
  type Point,
  rangeOf,
  replace,
  select,
  selectionOf,
  span,
  type Transaction,
  type Unit,
} from '../../core';
import { type Cell, splitRow } from '../grammar/blocks';
import { type LivePrefix, type LiveRow, readFence } from '../grammar/live';
import {
  blockIndexAt,
  type Live,
  liveMarkdownGetMode,
  liveOptions,
  pointAt,
  positionOf,
  readLive,
} from './state';

const canEdit = (editor: Editor, isLiveOnly = false): boolean => {
  const mode = liveMarkdownGetMode(editor);
  return (isLiveOnly ? mode === 'live' : mode !== 'read') && !editor.readOnly;
};

const readCaret = (tx: Transaction) => {
  const range = rangeOf(selectionOf(tx));
  if (!range || !isCollapsed(range)) return null;
  const { anchor } = range;
  const { root } = anchor;
  const editor = editorOf(tx);
  const live = readLive(editor, root, tx);
  const index = blockIndexAt(live.blocks, anchor.pos);
  if (index < 0) return null;
  const block = live.blocks[index];
  const docBlock = live.doc.blocks[index];
  if (!block || !docBlock) return null;
  const { rows, source } = docBlock;
  const at = positionOf(tx.state, block, anchor);
  return {
    at,
    block,
    index,
    live,
    point: anchor,
    root,
    row: rows.findLast(({ from }) => from <= at) ?? rows[0],
    rows,
    source,
  };
};
type Caret = NonNullable<ReturnType<typeof readCaret>>;

const setCaret = (tx: Transaction, at: Point) => {
  select(tx, at);
};

const remove = (tx: Transaction, block: Block, from: number, to: number) => {
  if (from >= to) return;
  const start = pointAt(tx.state, block, from);
  const end = pointAt(tx.state, block, to);
  deleteRange(tx, { anchor: start, focus: end });
};

const outdentOf = (indent: string): number =>
  indent.startsWith('\t') ? 1 : Math.min(2, indent.search(/[^ ]|$/));

const stripMarker = (
  tx: Transaction,
  caret: Caret,
  from: number,
  { indent, kind, level, text }: LivePrefix
) => {
  remove(
    tx,
    caret.block,
    from + (kind === 'blockquote' && level > 1 ? text.search(/>[ \t]?$/) : 0),
    from + (outdentOf(indent) || text.length)
  );
};

const nextMarker = ({ box, isOrdered, kind, text }: LivePrefix): string =>
  kind === 'task'
    ? `${text.slice(0, box + 1)} ${text.slice(box + 2)}`
    : isOrdered
      ? text.replace(/\d+/, (m) => String(Number(m) + 1))
      : kind === 'blockquote' && text.endsWith('>')
        ? `${text} `
        : text;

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

const tableRowAt = ({ doc }: Live, index: number): LiveRow | null => {
  const { rows = [] } = doc.blocks[index] ?? {};
  return rows.length === 1 && rows[0].kind.startsWith('table') ? rows[0] : null;
};

const isDelimiter = (live: Live, index: number): boolean =>
  tableRowAt(live, index)?.kind === 'table-delimiter';

const cellsAt = ({ doc }: Live, index: number): readonly Cell[] =>
  splitRow(doc.blocks[index].source);

const cellAt = (cells: readonly Cell[], pos: number): number => {
  const i = cells.findIndex(({ left, right }) => left <= pos && pos <= right);
  return i === -1 && pos > cells[0].left ? cells.length - 1 : Math.max(i, 0);
};

const caretOf = ({ from, left, right, text }: Cell): number =>
  text ? from + text.length : right - left > 1 ? left + 1 : left;

const pointIn = (
  state: Editor['state'],
  live: Live,
  index: number,
  cell?: Cell
): Point => {
  const block = live.blocks[index];
  if (!block) return point(0);
  return pointAt(state, block, cell ? caretOf(cell) : 0);
};

const insertPosAt = (live: Live, index: number): number => {
  if (index < live.blocks.length) return live.blocks[index].at;
  const last = live.blocks.at(-1);
  return last ? last.end + 1 : 0;
};

const insertRow = (
  tx: Transaction,
  type: string,
  live: Live,
  index: number,
  columns: number,
  root?: string
) => {
  const pos = insertPosAt(live, index);
  replace(tx, pos, pos, root, [
    { children: [{ text: `|${'  |'.repeat(columns)}` }], type },
  ]);
  setCaret(tx, point(pos + 3, root));
};

const breakRow = (tx: Transaction, caret: Caret, { kind }: LiveRow) => {
  const { block, index, live, root, source } = caret;
  const cells = cellsAt(live, index);
  if (kind === 'table-row' && cells.every((c) => !c.text)) {
    remove(tx, block, 0, source.length);
    return;
  }
  const below = index + (kind === 'table-header' ? 2 : 1);
  if (kind !== 'table-row' && tableRowAt(live, below)) {
    setCaret(tx, pointIn(tx.state, live, below, cellsAt(live, below)[0]));
  } else {
    insertRow(tx, block.node.type, live, below, cells.length, root);
  }
};

export const insertLiveBreak = (
  tx: Transaction,
  input: Readonly<{ soft: boolean }> | undefined,
  next: () => boolean
): boolean => {
  const caret = canEdit(editorOf(tx)) && !input?.soft ? readCaret(tx) : null;
  if (!caret) return next();
  const {
    at,
    block,
    index,
    live,
    point: before,
    root,
    row,
    rows,
    source,
  } = caret;
  const table = tableRowAt(live, index);
  if (table) {
    breakRow(tx, caret, table);
    return true;
  }
  if (row.kind === 'code-fence' && row.fence === 'open') {
    const isOpen = at === source.length && !isClosed(live, index);
    if (!next()) return false;
    if (isOpen) {
      const after = readLive(editorOf(tx), root, tx);
      const nextAnchor = rangeOf(selectionOf(tx))?.anchor;
      if (
        nextAnchor &&
        blockIndexAt(after.blocks, nextAnchor.pos) === index + 1
      ) {
        const pos = insertPosAt(after, index + 2);
        replace(tx, pos, pos, root, [
          { children: [{ text: row.state.fence }], type: block.node.type },
        ]);
      }
    }
    return true;
  }
  const owner = rows.findLast(({ from, prefix }) => prefix && from <= at);
  if (
    !owner?.prefix ||
    row.state.fence ||
    row.fence ||
    owner.prefix.kind === 'heading'
  ) {
    return next();
  }
  const start = owner.from + owner.prefix.text.length;
  if (start === owner.to && row === owner) {
    stripMarker(tx, caret, owner.from, owner.prefix);
    return true;
  }
  if (!next()) return false;
  const anchor = rangeOf(selectionOf(tx))?.anchor;
  if (at >= start && anchor && anchor.pos !== before.pos) {
    insertText(tx, nextMarker(owner.prefix), { anchor, focus: anchor });
  }
  return true;
};

export const deleteLiveMarker = (
  tx: Transaction,
  input: Readonly<{ backward: boolean; unit?: Unit }> | undefined,
  next: () => boolean
): boolean => {
  const caret = canEdit(editorOf(tx), true) ? readCaret(tx) : null;
  if (!caret) return next();
  const { at, row } = caret;
  const isBackspace = Boolean(
    input?.backward && (input.unit ?? 'character') === 'character'
  );
  if (!row.prefix || at !== row.from + row.prefix.text.length || !isBackspace) {
    return next();
  }
  stripMarker(tx, caret, row.from, row.prefix);
  return true;
};

const moveCaret = (editor: Editor, at: Point): true => {
  editor.update((tx) => setCaret(tx, at));
  return true;
};

const moveCell = (
  editor: Editor,
  live: Live,
  at: Point,
  isBack: boolean,
  root?: string
): boolean => {
  const index = blockIndexAt(live.blocks, at.pos);
  if (index < 0) return false;
  const step = isBack ? -1 : 1;
  const row = tableRowAt(live, index);
  const block = live.blocks[index];
  const cells = row ? cellsAt(live, index) : [];
  if (!block || !cells.length || row?.kind === 'table-delimiter') return false;
  const near = cells[cellAt(cells, positionOf(editor.state, block, at)) + step];
  if (near) return moveCaret(editor, pointIn(editor.state, live, index, near));
  const other = index + (isDelimiter(live, index + step) ? 2 * step : step);
  if (isBack && row?.kind === 'table-header') return true;
  if (tableRowAt(live, other)) {
    return moveCaret(
      editor,
      pointIn(
        editor.state,
        live,
        other,
        cellsAt(live, other).at(isBack ? -1 : 0)
      )
    );
  }
  if (!isBack) {
    editor.update((tx) =>
      insertRow(tx, block.node.type, live, other, cells.length, root)
    );
  }
  return true;
};

export const indentLive = (editor: Editor, isBack: boolean): boolean => {
  const range = rangeOf(selectionOf(editor));
  if (!range || !canEdit(editor)) return false;
  const { from, to, root } = ends(range);
  const live = readLive(editor, root);
  if (
    isCollapsed(range) &&
    moveCell(editor, live, range.anchor, isBack, root)
  ) {
    return true;
  }
  const startIndex = blockIndexAt(live.blocks, from);
  const endIndex = blockIndexAt(live.blocks, to);
  if (startIndex < 0 || endIndex < 0) return false;
  const items: Array<{ from: number; index: number; indent: string }> = [];
  for (let index = startIndex; index <= endIndex; index += 1) {
    const block = live.blocks[index];
    const { rows = [], source = '' } = live.doc.blocks[index] ?? {};
    if (!block) continue;
    const blockFrom =
      index === startIndex
        ? positionOf(editor.state, block, point(from, root))
        : 0;
    const blockTo =
      index === endIndex
        ? positionOf(editor.state, block, point(to, root))
        : source.length;
    let item: LiveRow | null = null;
    for (const row of rows) {
      if (row.prefix) item = row;
      if (!item?.prefix || row.from > blockTo || row.to < blockFrom) continue;
      const { indent, kind } = item.prefix;
      const last = items.at(-1);
      if (
        (kind !== 'list-item' && kind !== 'task') ||
        (last?.index === index && last.from === item.from)
      ) {
        continue;
      }
      items.push({ from: item.from, indent, index });
    }
  }
  if (!items.length) return false;
  items.reverse();
  editor.update(
    (tx) => {
      for (const { from: offset, indent, index } of items) {
        const curLive = readLive(editor, root, tx);
        const block = curLive.blocks[index];
        if (!block) continue;
        const size = outdentOf(indent);
        if (!isBack) {
          const at = pointAt(tx.state, block, offset);
          insertText(tx, '  ', span(at.pos, at.pos, root));
        } else if (size) {
          remove(tx, block, offset, offset + size);
        }
      }
    },
    { merge: false }
  );
  return true;
};

const hasVisualLine = (
  event: unknown,
  selector: string,
  direction: -1 | 1
): boolean => {
  const dom = ((event ?? {}) as { readonly target?: Node | null }).target
    ?.ownerDocument;
  const { focusNode = null, focusOffset = 0 } =
    dom?.defaultView?.getSelection?.() ?? {};
  if (!dom || !focusNode) return false;
  const box = (
    focusNode.nodeType === 1 ? (focusNode as Element) : focusNode.parentElement
  )?.closest(selector);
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

export const moveLiveLine = (
  editor: Editor,
  direction: -1 | 1,
  isExtending: boolean,
  event?: unknown
): boolean => {
  const range = rangeOf(selectionOf(editor));
  if (!range || !canEdit(editor, true)) return false;
  const { from, to, root } = ends(range);
  const live = readLive(editor, root);
  const { blocks } = live.doc;
  const origin = isExtending
    ? range.focus
    : point(direction > 0 ? to : from, root);
  const index = blockIndexAt(live.blocks, origin.pos);
  if (index < 0) return false;
  const block = live.blocks[index];
  const isHidden = liveOptions(editor).reveal !== 'always';
  const row = tableRowAt(live, index);
  const isSkipped = (at: number) => isHidden && isDelimiter(live, at);
  if (!block || (!row && (direction > 0 || !isSkipped(index - 1)))) {
    return false;
  }
  if (
    row?.kind !== 'table-delimiter' &&
    (isExtending || isCollapsed(range)) &&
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
  const cells = row ? cellsAt(live, index) : [];
  if (row && !cells.length) return false;
  const position = positionOf(editor.state, block, origin);
  const column = row ? cellAt(cells, position) : 0;
  const { from: cellFrom, text } = cells[column] ?? { from: 0, text: null };
  const offset = Math.max(position - cellFrom, 0);
  const inner =
    row?.kind === 'table-delimiter'
      ? 0
      : Math.min(offset, text?.length ?? offset);
  let targetIndex = index + direction;
  while (isSkipped(targetIndex)) targetIndex += direction;
  const other = live.blocks[targetIndex];
  let nextPoint: Point;
  if (targetIndex < 0 || targetIndex >= blocks.length) {
    if (!row) return false;
    nextPoint = pointAt(
      editor.state,
      block,
      direction > 0 ? blocks[index].source.length : 0
    );
  } else if (!other) return false;
  else if (tableRowAt(live, targetIndex)) {
    const targets = cellsAt(live, targetIndex);
    const cell = targets[Math.min(column, targets.length - 1)];
    nextPoint = pointAt(
      editor.state,
      other,
      cell?.text ? cell.from + Math.min(inner, cell.text.length) : caretOf(cell)
    );
  } else {
    nextPoint = pointAt(
      editor.state,
      other,
      direction > 0 ? 0 : blocks[targetIndex].source.length
    );
  }
  editor.update((tx) => {
    select(tx, {
      anchor: isExtending ? range.anchor : nextPoint,
      focus: nextPoint,
    });
  });
  return true;
};
