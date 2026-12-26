import {
  AuthoredPolicyPort,
  cloneValue,
  type ContentSlice,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeSchema,
  nodesGet,
  nodesInsert,
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  type Path,
  provide,
  type ReadHookFn,
  type Selection,
  type Transaction,
} from '../../core';
import { fitNodesToParent } from '../../core/node-query';
import { defineBuiltinPlugin } from '../../core/plugin';
import { createDefaultChildForElement, isInline } from '../../core/repair';
import { mintRawPath } from '../../core/scope-coords';
import { gridPaths } from '../../core/selected-cells';
import { getDefaultBlockType, getNode } from '../../core/tx-operations';
import type { TxDraft } from '../../core/tx-types';
import { isDeletedTableRow, isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
import { getTableSpanIndex } from './span-index.internal';
import {
  createEmptyCell,
  getColSpan,
  getRowSpan,
  inferTableRowAndCellTypes,
  isCellElement,
  isTableRowNode,
  TableMap,
} from './table-map';
import {
  defaultTableOptions,
  type TableCellElement,
  type TableElement,
} from './types';

const spanProperty = {
  placement: 'element',
  value: {
    kind: 'number',
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
  },
};

function validTableBorders(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([side, border]) => {
    if (
      !['top', 'right', 'bottom', 'left'].includes(side) ||
      !border ||
      typeof border !== 'object' ||
      Array.isArray(border)
    ) {
      return false;
    }
    return Object.entries(border).every(([key, v]) =>
      key === 'width'
        ? typeof v === 'number' && Number.isFinite(v) && v >= 0
        : (key === 'style' || key === 'color') && typeof v === 'string'
    );
  });
}

/** Headless plugin defining table data and header cell nodes. */
export const TableCellPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<typeof defaultTableOptions>({
    build: () => [
      nodeSchema(
        {
          blockContent: false,
          content: 'block+',
          contentMin: 1,
          defaultChild: 'paragraph',
          properties: {
            borders: {
              placement: 'element',
              value: { kind: 'json', validate: validTableBorders },
            },
            colSpan: spanProperty,
            rowSpan: spanProperty,
          },
          structure: { kind: 'grid', role: 'cell' },
          type: 'tableCell',
        },
        'tableCell'
      ),
      provide(domElementSpecFacet, {
        renderer: (el) => ({
          attrs: {
            ...(getColSpan(el) > 1 ? { colspan: String(getColSpan(el)) } : {}),
            ...(getRowSpan(el) > 1 ? { rowspan: String(getRowSpan(el)) } : {}),
          },
          tag: el.type === 'th' || el.header === true ? 'th' : 'td',
        }),
        type: 'tableCell',
      }),
    ],
    key: 'tableCell',
    options: defaultTableOptions,
  });

/** Headless plugin defining table row nodes inside table elements. */
export const TableRowPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<typeof defaultTableOptions>({
    build: () => [
      nodeSchema(
        {
          blockContent: false,
          content: '(tableCell|td|th)*',
          contentMin: 0,
          defaultChild: 'tableCell',
          structure: { kind: 'grid', role: 'row' },
          type: 'tableRow',
        },
        'tableRow'
      ),
      provide(domElementSpecFacet, {
        renderer: () => ({ tag: 'tr' }),
        type: 'tableRow',
      }),
    ],
    key: 'tableRow',
    options: defaultTableOptions,
    requires: [TableCellPlugin],
  });

const isCellNode = (node: unknown): boolean => isCellElement(node);

const isTableContainerNode = (node: unknown): node is ElementNode =>
  isElementNode(node) &&
  (node.type === 'table' ||
    node.type === 'tbody' ||
    node.type === 'thead' ||
    node.type === 'tfoot');

const isTextContainerNode = (editor: Editor, parent: ElementNode): boolean => {
  const { schema } = editor.state;
  if (schema.isInline(parent.type)) return true;
  const info = schema.element(parent.type) as
    | { readonly groups?: readonly string[] }
    | undefined;
  return (
    info?.groups?.includes('textBlock') === true ||
    parent.type === 'paragraph' ||
    parent.type === 'p'
  );
};

function collectOrphanInlineReplacements(
  editor: Editor,
  parentType: string,
  nodes: readonly Descendant[],
  out: Descendant[]
) {
  for (const child of nodes) {
    if (isTextNode(child)) {
      if (child.text.length > 0) out.push(child);
    } else if (isElementNode(child)) {
      if (
        editor.state.schema.isInline(child.type) &&
        editor.state.schema.canPlace([child], { parentType })
      ) {
        out.push(child);
      } else {
        collectOrphanInlineReplacements(
          editor,
          parentType,
          child.children,
          out
        );
      }
    }
  }
}

function collectOrphanBlockReplacements(
  editor: Editor,
  nodes: readonly Descendant[],
  out: Descendant[]
) {
  let inlineRun: Descendant[] = [];
  const flushInlines = () => {
    if (!inlineRun.length) return;
    out.push({ children: inlineRun, type: 'paragraph' });
    inlineRun = [];
  };
  for (const child of nodes) {
    if (isTableRowNode(child) || isCellNode(child)) {
      flushInlines();
      collectOrphanBlockReplacements(
        editor,
        (child as ElementNode).children,
        out
      );
    } else if (
      isTextNode(child) ||
      (isElementNode(child) && editor.state.schema.isInline(child.type))
    ) {
      if (!isTextNode(child) || child.text.length > 0) {
        inlineRun.push(child);
      }
    } else {
      flushInlines();
      out.push(child);
    }
  }
  flushInlines();
}

function repairOrphanTableNode({
  editor,
  node,
  parent,
  path,
  root,
  tx,
}: {
  editor: Editor;
  node: ElementNode;
  parent: ElementNode | null;
  path: Path;
  root?: string;
  tx: Transaction;
}) {
  const index = path.at(-1);
  if (index === undefined) return;
  const parentPath = path.slice(0, -1);
  const replacements: Descendant[] = [];
  if (parent && isTextContainerNode(editor, parent)) {
    collectOrphanInlineReplacements(
      editor,
      parent.type,
      node.children,
      replacements
    );
  } else {
    collectOrphanBlockReplacements(editor, node.children, replacements);
  }
  nodesReplaceChildren(tx, [], { at: parentPath, count: 1, index, root });
  if (replacements.length > 0) {
    nodesInsert(tx, cloneValue(replacements), {
      at: [...parentPath, index],
      root,
    });
  }
}

export function repairTableGrid({
  editor,
  node,
  path,
  root,
  tx,
}: {
  editor: Editor;
  node: unknown;
  path: Path;
  root?: string;
  tx: Transaction;
}) {
  if (!isElementNode(node)) return;
  if (isTableRowNode(node)) {
    const parent =
      path.length > 1
        ? (nodesGet(tx, path.slice(0, -1), root)?.[0] ?? null)
        : null;
    if (!isTableContainerNode(parent)) {
      repairOrphanTableNode({
        editor,
        node,
        parent: isElementNode(parent) ? parent : null,
        path,
        root,
        tx,
      });
    }
    return;
  }
  if (isCellNode(node)) {
    const parent =
      path.length > 1
        ? (nodesGet(tx, path.slice(0, -1), root)?.[0] ?? null)
        : null;
    if (isTableRowNode(parent)) return;
    if (isTableContainerNode(parent)) {
      const rowType =
        node.type === 'td' || node.type === 'th' ? 'tr' : 'tableRow';
      nodesReplace(
        tx,
        { children: [cloneValue(node)], type: rowType },
        {
          at: path,
          root,
        }
      );
      return;
    }
    repairOrphanTableNode({
      editor,
      node,
      parent: isElementNode(parent) ? parent : null,
      path,
      root,
      tx,
    });
    return;
  }
  if (node.type !== 'table' || isTableGridLocked(node as TableElement, true)) {
    return;
  }
  const rows = node.children;
  if (
    !rows.length ||
    !rows.every(
      (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
    )
  ) {
    return;
  }
  const map = TableMap.get(node);
  if (
    !map.width ||
    (!map.hasSpans && map.cellCount === map.width * map.height)
  ) {
    return;
  }
  const { cellType } = inferTableRowAndCellTypes(node);
  let ordinal = 0;
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.children.every(isCellElement)) return;
    if (isDeletedTableRow(row)) {
      ordinal += row.children.length;
      continue;
    }
    const rowPath = [...path, rowIndex];
    for (const [cellIndex, cell] of row.children.entries()) {
      if (map.cellRows[ordinal] !== rowIndex) return;
      const colSpan = map.cellColSpans[ordinal];
      const rowSpan = map.cellRowSpans[ordinal];
      if (getColSpan(cell) !== colSpan || getRowSpan(cell) !== rowSpan) {
        nodesSet(
          tx,
          {
            colSpan: colSpan > 1 ? colSpan : undefined,
            rowSpan: rowSpan > 1 ? rowSpan : undefined,
          },
          { at: [...rowPath, cellIndex], root }
        );
      }
      ordinal += 1;
    }
    let missing = 0;
    for (let col = 0; col < map.width; col++) {
      if (map.ordinalAt(rowIndex, col) < 0) missing += 1;
    }
    if (missing) {
      nodesInsert(
        tx,
        Array.from({ length: missing }, () => createEmptyCell('', cellType)),
        { at: [...rowPath, row.children.length], root }
      );
    }
  }
}

/** Replaces each cell in a grid selection with fitted slice nodes or a default cell child. */
export function replaceGridSlice(
  tx: Transaction,
  draft: TxDraft,
  targetSel: any,
  nodes: readonly Descendant[],
  selRoot: string | undefined,
  coalesceInline: (list: readonly Descendant[]) => Descendant[]
): boolean {
  const cellPaths = gridPaths(targetSel);
  if (!cellPaths.length) return false;
  const schema = draft.activeSchema;
  for (const cellPath of cellPaths) {
    const cell = getNode(draft, mintRawPath(cellPath), selRoot);
    if (!isElementNode(cell)) continue;
    const defChild = createDefaultChildForElement(draft, cell.type);
    const defType = isElementNode(defChild)
      ? defChild.type
      : getDefaultBlockType(draft);
    const blocks = fitNodesToParent(schema, nodes, cell.type, {
      coalesceInline,
      createWrapper: (_t, children) => [{ children, type: defType }],
      isInline: (n) => isInline(draft, n),
      recurseAllowed: false,
    });
    if (cell.children.length) {
      tx.removeNodes(cellPath, 0, cell.children.length, selRoot);
    }
    tx.insertNodes(cellPath, 0, blocks.length ? blocks : [defChild], selRoot);
  }
  return true;
}

export const tableSliceExportHook: ReadHookFn<
  { readonly selection: Selection | null },
  ContentSlice
> = ({ editor, input, next }) => {
  const { selection } = input;
  const view = readTableSelectionInfo(editor, selection);
  const base: ContentSlice = next();
  if (
    selection?.kind === 'text' &&
    selection.anchor.path[0] !== selection.focus.path[0]
  ) {
    const content = base.content.map((block, index) => {
      if (!isElementNode(block) || block.type !== 'table') return block;
      const table = block as TableElement;
      if (!table.columnWidths && !table.colSizes) return block;
      const widths = TableMap.get(table).width;
      const start = index === 0 ? -widths : 0;
      const end = index === base.content.length - 1 ? widths : undefined;
      return {
        ...table,
        ...(table.columnWidths && {
          columnWidths: table.columnWidths.slice(start, end),
        }),
        ...(table.colSizes && { colSizes: table.colSizes.slice(start, end) }),
      };
    });
    return { ...base, content };
  }
  if (!view?.rectangular || !base.content.length) return base;
  const projected = base.content[0];
  const projectedTable =
    isElementNode(projected) && projected.type === 'table' ? projected : null;
  if (view.cells.length === 1 && selection?.kind === 'text' && projectedTable) {
    const row = projectedTable.children[0];
    const cell = row && isElementNode(row) ? row.children[0] : null;
    if (
      cell &&
      isElementNode(cell) &&
      isCellElement(cell) &&
      cell.children.length > 1
    ) {
      return {
        ...base,
        content: cell.children,
        openStart: Math.max(0, base.openStart - 3),
        openEnd: Math.max(0, base.openEnd - 3),
      };
    }
  }
  if (view.cells.length < 2 && selection?.kind !== 'grid') return base;
  const [table] = view.table;
  const { minCol, maxCol, minRow, maxRow } = view.bounds;
  const selected = new Set(view.cells.map(([cell]) => cell));
  const rows = table.children.slice(minRow, maxRow + 1).map((row) => {
    if (!isElementNode(row)) return row;
    return {
      ...row,
      children: row.children.filter((cell) =>
        selected.has(cell as TableCellElement)
      ),
    };
  });
  const copied = {
    ...(projectedTable ?? table),
    children: rows,
    ...(table.columnWidths
      ? { columnWidths: table.columnWidths.slice(minCol, maxCol + 1) }
      : {}),
    ...(table.colSizes
      ? { colSizes: table.colSizes.slice(minCol, maxCol + 1) }
      : {}),
  };
  const copiedRec = copied as Record<string, unknown>;
  const filteredAuthored = Array.isArray(copiedRec.authored)
    ? copiedRec.authored.filter(
        (entry) =>
          !(
            entry &&
            typeof entry === 'object' &&
            (entry as Record<string, unknown>).kind === 'format' &&
            ((entry as Record<string, unknown>).key === 'columnWidths' ||
              (entry as Record<string, unknown>).key === 'colSizes')
          )
      )
    : undefined;
  const projectInput =
    filteredAuthored !== undefined
      ? filteredAuthored.length > 0
        ? { ...copied, authored: filteredAuthored }
        : (Object.fromEntries(
            Object.entries(copiedRec).filter(([k]) => k !== 'authored')
          ) as typeof copied)
      : copied;
  const authored = editor.getPort(AuthoredPolicyPort);
  const content = authored?.project({ children: [projectInput] }, 'proposed')
    .children ?? [copied];
  return { ...base, content, openStart: 0, openEnd: 0 };
};

export function vetoTableTransfer({
  edge,
  from,
  intent,
  payload,
  relation,
  target: [target, path],
}: {
  edge: 'after' | 'before' | 'inside';
  from: Editor;
  intent: 'copy' | 'move';
  payload: {
    kind: string;
    nodes: readonly ElementNode[];
    parentKeys: ReadonlyArray<NodeKey | null>;
  };
  relation: string;
  target: readonly [ElementNode, Path];
}) {
  if (payload.kind !== 'nodes') return false;
  const { nodes, parentKeys } = payload;
  if (nodes.some(isCellElement)) return true;
  if (!nodes.some(isTableRowNode)) return false;
  const parent = parentKeys[0];
  if (
    !parent ||
    relation !== 'document' ||
    edge === 'inside' ||
    !isTableRowNode(target) ||
    !nodes.every((node, i) => isTableRowNode(node) && parentKeys[i] === parent)
  ) {
    return true;
  }
  const table = nodesGet(from, parent)?.[0];
  const row = path.at(-1);
  if (
    !isElementNode(table) ||
    row === undefined ||
    table.children[row] !== target
  ) {
    return true;
  }
  const { rowIndex, spannedRows, spannedGaps } = getTableSpanIndex(
    table,
    from.state.version
  );
  return (
    spannedGaps.has(row + (edge === 'after' ? 1 : 0)) ||
    (intent === 'move' &&
      nodes.some((node) => spannedRows.has(rowIndex.get(node) ?? -1)))
  );
}
