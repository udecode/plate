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
  nodeGet,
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
import { getTxDraft } from '../../core/tx-internal';
import { getDefaultBlockType, getNode } from '../../core/tx-operations';
import type { TxDraft } from '../../core/tx-types';
import { isDeletedTableRow, isTableGridLocked } from './presentation.internal';
import { readTableSelectionInfo } from './queries-selection';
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
    validate: (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v > 0,
  },
};

const validTableBorders = (value: unknown) =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([side, border]) =>
        ['top', 'right', 'bottom', 'left'].includes(side) &&
        border &&
        typeof border === 'object' &&
        !Array.isArray(border) &&
        Object.entries(border).every(([k, v]) =>
          k === 'width'
            ? typeof v === 'number' && Number.isFinite(v) && v >= 0
            : (k === 'style' || k === 'color') && typeof v === 'string'
        )
    )
  );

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

const isTableContainerNode = (node: unknown): node is ElementNode =>
  isElementNode(node) &&
  (node.type === 'table' ||
    node.type === 'tbody' ||
    node.type === 'thead' ||
    node.type === 'tfoot');

function repairOrphanTableNode(
  editor: Editor,
  tx: Transaction,
  node: ElementNode,
  parent: ElementNode | null,
  path: Path,
  root?: string
) {
  const index = path.at(-1);
  if (index === undefined) return;
  const parentPath = path.slice(0, -1);
  const { schema } = editor.state;
  const info = parent
    ? (schema.element(parent.type) as
        | { readonly groups?: readonly string[] }
        | undefined)
    : undefined;
  const inlineParent = Boolean(
    parent &&
    (schema.isInline(parent.type) ||
      info?.groups?.includes('textBlock') ||
      parent.type === 'paragraph' ||
      parent.type === 'p')
  );
  const out: Descendant[] = [];
  if (inlineParent && parent) {
    const collectInline = (nodes: readonly Descendant[]) => {
      for (const child of nodes) {
        if (isTextNode(child)) {
          if (child.text.length > 0) out.push(child);
        } else if (isElementNode(child)) {
          if (
            schema.isInline(child.type) &&
            schema.canPlace([child], { parentType: parent.type })
          ) {
            out.push(child);
          } else {
            collectInline(child.children);
          }
        }
      }
    };
    collectInline(node.children);
  } else {
    const collectBlocks = (nodes: readonly Descendant[]) => {
      let inlines: Descendant[] = [];
      const flush = () => {
        if (inlines.length) {
          out.push({ children: inlines, type: 'paragraph' });
          inlines = [];
        }
      };
      for (const child of nodes) {
        if (isTableRowNode(child) || isCellElement(child)) {
          flush();
          collectBlocks(child.children);
        } else if (
          isTextNode(child) ||
          (isElementNode(child) && schema.isInline(child.type))
        ) {
          if (!isTextNode(child) || child.text.length > 0) inlines.push(child);
        } else {
          flush();
          out.push(child);
        }
      }
      flush();
    };
    collectBlocks(node.children);
  }
  nodesReplaceChildren(tx, [], { at: parentPath, count: 1, index, root });
  if (out.length) {
    nodesInsert(tx, cloneValue(out), { at: [...parentPath, index], root });
  }
}

const VERIFIED_CLEAN_TABLES = new WeakSet<ElementNode>();

function txMayAffectTableGrid(tx: Transaction, tablePath: Path): boolean {
  const steps = getTxDraft(tx)?.recordedSteps;
  if (!steps?.length) return true;
  const tableDepth = tablePath.length;
  for (const step of steps) {
    if (
      step.kind === 'spliceText' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setSelection' ||
      step.kind === 'recordOp' ||
      step.kind === 'setMeta'
    ) {
      continue;
    }
    if (step.kind === 'setProps') {
      if (step.path.length > tableDepth + 2) continue;
      if (step.path.length === tableDepth + 2) {
        const next = step.next as Record<string, unknown>;
        if (
          !('colSpan' in next) &&
          !('rowSpan' in next) &&
          !('authored' in next)
        ) {
          continue;
        }
      }
      return true;
    }
    if (
      (step.kind === 'spliceChildren' ||
        step.kind === 'splitNode' ||
        step.kind === 'joinNodes') &&
      step.path.length >= tableDepth + 2
    ) {
      continue;
    }
    return true;
  }
  return false;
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
  if (isTableRowNode(node) || isCellElement(node)) {
    const parent =
      path.length > 1
        ? (nodesGet(tx, path.slice(0, -1), root)?.[0] ?? null)
        : null;
    if (isTableRowNode(node)) {
      if (!isTableContainerNode(parent)) {
        repairOrphanTableNode(
          editor,
          tx,
          node,
          isElementNode(parent) ? parent : null,
          path,
          root
        );
      }
      return;
    }
    if (isTableRowNode(parent)) return;
    if (isTableContainerNode(parent)) {
      nodesReplace(
        tx,
        {
          children: [cloneValue(node)],
          type: node.type === 'td' || node.type === 'th' ? 'tr' : 'tableRow',
        },
        { at: path, root }
      );
      return;
    }
    repairOrphanTableNode(
      editor,
      tx,
      node,
      isElementNode(parent) ? parent : null,
      path,
      root
    );
    return;
  }
  if (node.type !== 'table') return;
  if (!txMayAffectTableGrid(tx, path)) {
    const prev = nodeGet(editor, path, root);
    if (isElementNode(prev) && VERIFIED_CLEAN_TABLES.has(prev)) {
      VERIFIED_CLEAN_TABLES.add(node);
      return;
    }
  }
  if (isTableGridLocked(node as TableElement, true)) return;
  const rows = node.children;
  if (!rows.length || !rows.every(isTableRowNode)) return;
  const map = TableMap.get(node);
  if (
    !map.width ||
    (!map.hasSpans && map.cellCount === map.width * map.height)
  ) {
    if (map.width > 0) VERIFIED_CLEAN_TABLES.add(node);
    return;
  }
  const { cellType } = inferTableRowAndCellTypes(node);
  let ordinal = 0;
  let repaired = false;
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.children.every(isCellElement)) return;
    if (isDeletedTableRow(row)) {
      ordinal += row.children.length;
      continue;
    }
    const rowPath = [...path, rowIndex];
    for (const [cellIndex, cell] of row.children.entries()) {
      if (map.cellRows[ordinal] !== rowIndex) return;
      const cs = map.cellColSpans[ordinal];
      const rs = map.cellRowSpans[ordinal];
      if (getColSpan(cell) !== cs || getRowSpan(cell) !== rs) {
        repaired = true;
        nodesSet(
          tx,
          {
            colSpan: cs > 1 ? cs : undefined,
            rowSpan: rs > 1 ? rs : undefined,
          },
          { at: [...rowPath, cellIndex], root }
        );
      }
      ordinal += 1;
    }
    let missing = 0;
    for (let col = 0; col < map.width; col += 1) {
      if (map.ordinalAt(rowIndex, col) < 0) missing += 1;
    }
    if (missing) {
      repaired = true;
      nodesInsert(
        tx,
        Array.from({ length: missing }, () => createEmptyCell('', cellType)),
        { at: [...rowPath, row.children.length], root }
      );
    }
  }
  if (!repaired) VERIFIED_CLEAN_TABLES.add(node);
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
  for (const cellPath of cellPaths) {
    const cell = getNode(draft, mintRawPath(cellPath), selRoot);
    if (!isElementNode(cell)) continue;
    const defChild = createDefaultChildForElement(draft, cell.type);
    const defType = isElementNode(defChild)
      ? defChild.type
      : getDefaultBlockType(draft);
    const blocks = fitNodesToParent(draft.activeSchema, nodes, cell.type, {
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
    return {
      ...base,
      content: base.content.map((block, index) => {
        if (!isElementNode(block) || block.type !== 'table') return block;
        const t = block as TableElement;
        if (!t.columnWidths && !t.colSizes) return block;
        const w = TableMap.get(t).width;
        const start = index === 0 ? -w : 0;
        const end = index === base.content.length - 1 ? w : undefined;
        return {
          ...t,
          ...(t.columnWidths && {
            columnWidths: t.columnWidths.slice(start, end),
          }),
          ...(t.colSizes && { colSizes: t.colSizes.slice(start, end) }),
        };
      }),
    };
  }
  if (!view?.rectangular || !base.content.length) return base;
  const projected = base.content[0];
  const projectedTable =
    isElementNode(projected) && projected.type === 'table' ? projected : null;
  if (view.cells.length === 1 && selection?.kind === 'text' && projectedTable) {
    const row = projectedTable.children[0];
    const cell = isElementNode(row) ? row.children[0] : null;
    if (isCellElement(cell) && cell.children.length > 1) {
      return {
        ...base,
        content: cell.children,
        openEnd: Math.max(0, base.openEnd - 3),
        openStart: Math.max(0, base.openStart - 3),
      };
    }
  }
  if (view.cells.length < 2 && selection?.kind !== 'grid') return base;
  const [table] = view.table;
  const { minCol, maxCol, minRow, maxRow } = view.bounds;
  const selected = new Set(view.cells.map(([c]) => c));
  const copied: Record<string, unknown> = {
    ...(projectedTable ?? table),
    children: table.children.slice(minRow, maxRow + 1).map((row) =>
      isElementNode(row)
        ? {
            ...row,
            children: row.children.filter((c) =>
              selected.has(c as TableCellElement)
            ),
          }
        : row
    ),
    ...(table.columnWidths
      ? { columnWidths: table.columnWidths.slice(minCol, maxCol + 1) }
      : {}),
    ...(table.colSizes
      ? { colSizes: table.colSizes.slice(minCol, maxCol + 1) }
      : {}),
  };
  let projectInput = copied;
  if (Array.isArray(copied.authored)) {
    const filtered = copied.authored.filter(
      (e) =>
        !(
          e &&
          typeof e === 'object' &&
          (e as Record<string, unknown>).kind === 'format' &&
          ((e as Record<string, unknown>).key === 'columnWidths' ||
            (e as Record<string, unknown>).key === 'colSizes')
        )
    );
    projectInput = filtered.length
      ? { ...copied, authored: filtered }
      : Object.fromEntries(
          Object.entries(copied).filter(([k]) => k !== 'authored')
        );
  }
  const authored = editor.getPort(AuthoredPolicyPort);
  const content = authored?.project(
    { children: [projectInput as ElementNode] },
    'proposed'
  ).children ?? [copied as ElementNode];
  return { ...base, content, openEnd: 0, openStart: 0 };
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
    !nodes.every((n, i) => isTableRowNode(n) && parentKeys[i] === parent)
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
  const map = TableMap.get(table);
  if (!map.hasSpans) return false;
  const gap = row + (edge === 'after' ? 1 : 0);
  const movedRows =
    intent === 'move'
      ? new Set(nodes.map((n) => table.children.indexOf(n)))
      : null;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    const rs = map.cellRowSpans[ord];
    if (rs <= 1) continue;
    const r0 = map.cellRows[ord];
    const r1 = r0 + rs;
    if (r0 < gap && r1 > gap) return true;
    if (movedRows) {
      for (let r = r0; r < r1; r += 1) {
        if (movedRows.has(r)) return true;
      }
    }
  }
  return false;
}
