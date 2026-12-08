import {
  ContentSlice,
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type ElementEntry,
  type Node,
  type Path,
  PathApi,
  type Range,
  RangeApi,
} from '../../../../core';
import { readNamedRootChildren } from '../../../../facade';
import type { TableElement } from '../BaseTablePlugin';
import type { TableSelection } from '../types';
import { compileTableGrid } from './grid';
import {
  isRectangularTableSelection,
  projectTableSelection,
  type TableSelectionView,
} from './selection';
import { getColumnWidthsWrite, getShownColumnSizes } from './widths';

export type LiveTableEntry = Readonly<{ node: Element; path: Path }>;

const stripAuthoredMarks = <T extends Descendant>(node: T): T => {
  if (!ElementApi.isElement(node)) {
    if (!('authored' in node)) return node;
    const { authored: _authored, ...plain } = node as Record<string, unknown>;

    return plain as T;
  }

  let changed = 'authored' in node;
  const children = node.children.map((child) => {
    const next = stripAuthoredMarks(child);

    if (next !== child) changed = true;

    return next;
  });

  if (!changed) return node;
  const { authored: _authored, ...plain } = node as Record<string, unknown>;

  return { ...plain, children } as unknown as T;
};

export const restoreLiveNestedTableWidths = <T extends Descendant>(
  editor: Editor,
  tableType: string,
  node: T
): T => {
  if (!ElementApi.isElement(node)) return node;
  let changed = false;
  const children = node.children.map((child) => {
    const next = restoreLiveNestedTableWidths(editor, tableType, child);

    if (next !== child) changed = true;

    return next;
  });
  const shownWidths =
    node.type === tableType && getColumnWidthsWrite(editor, node)
      ? getShownColumnSizes(editor, node)
      : undefined;

  if (!changed && !shownWidths) return node;

  return {
    ...node,
    ...(shownWidths ? { columnWidths: [...shownWidths] } : {}),
    children,
  };
};

export const getNodeAtPath = (
  children: readonly Descendant[],
  path: Path
): Node | undefined => {
  let current: Node | undefined = children[path[0] ?? -1];

  for (let depth = 1; depth < path.length; depth += 1) {
    if (!current || !ElementApi.isElement(current)) return undefined;
    current = current.children[path[depth] ?? -1];
  }

  return current;
};

export const collectLiveTables = (
  node: Node,
  path: Path,
  tableType: string,
  out: LiveTableEntry[]
) => {
  if (!ElementApi.isElement(node)) return;
  if (node.type === tableType) out.push({ node, path });
  node.children.forEach((child, index) => {
    collectLiveTables(child, path.concat(index), tableType, out);
  });
};

const sliceShownWidthsForFragment = (
  exportedTable: Element,
  live: LiveTableEntry,
  shownWidths: ReadonlyArray<number | null>,
  range: Range | null
): Array<number | null> | undefined => {
  const exportedWidth = compileTableGrid(exportedTable).width;

  if (exportedWidth === shownWidths.length) return [...shownWidths];
  if (!range || exportedWidth === 0) return undefined;

  const [start, end] = RangeApi.edges(range);

  if (PathApi.isAncestor(live.path, start.path)) {
    const rowIndex = start.path[live.path.length];
    const cellIndex = start.path[live.path.length + 1];

    if (rowIndex !== undefined && cellIndex !== undefined) {
      const anchor = compileTableGrid(live.node).anchors.find(
        (candidate) =>
          candidate.path[0] === rowIndex && candidate.path[1] === cellIndex
      );

      if (anchor) {
        const sliced = shownWidths.slice(
          anchor.col,
          anchor.col + exportedWidth
        );

        return sliced.length > 0 ? [...sliced] : undefined;
      }
    }
  }
  if (PathApi.isAncestor(live.path, end.path)) {
    const sliced = shownWidths.slice(0, exportedWidth);

    return sliced.length > 0 ? [...sliced] : undefined;
  }

  return undefined;
};

export const restoreShownTableColumnWidths = (
  editor: Editor,
  tableType: string,
  nodes: readonly Descendant[],
  liveTables: readonly LiveTableEntry[],
  range: Range | null,
  cursor: { index: number } = { index: 0 }
): readonly Descendant[] => {
  let changed = false;
  const next = nodes.map((node) => {
    if (!ElementApi.isElement(node)) return node;
    let live: LiveTableEntry | null = null;

    if (node.type === tableType) {
      live = liveTables[cursor.index] ?? null;
      cursor.index += 1;
    }
    const children = restoreShownTableColumnWidths(
      editor,
      tableType,
      node.children,
      liveTables,
      range,
      cursor
    );
    const shownWidths =
      live && getColumnWidthsWrite(editor, live.node)
        ? getShownColumnSizes(editor, live.node)
        : undefined;
    const restoredWidths =
      live && shownWidths
        ? sliceShownWidthsForFragment(node, live, shownWidths, range)
        : undefined;

    if (children === node.children && !restoredWidths) return node;
    changed = true;

    return {
      ...node,
      ...(restoredWidths ? { columnWidths: restoredWidths } : {}),
      children,
    };
  });

  return changed ? next : nodes;
};

const pruneDeletedContent = (
  node: Descendant,
  isContent: (node: Descendant) => boolean,
  cellType: string,
  paragraphType: string
): Descendant | null => {
  if (!isContent(node)) return null;
  if (!ElementApi.isElement(node)) return node;

  const nextChildren: Descendant[] = [];
  let changed = false;

  for (const child of node.children) {
    const filtered = pruneDeletedContent(
      child,
      isContent,
      cellType,
      paragraphType
    );

    if (filtered === null) {
      changed = true;
      continue;
    }
    if (filtered !== child) changed = true;
    nextChildren.push(filtered);
  }

  if (!changed) return node;
  if (nextChildren.length === 0) {
    if (node.type === cellType) {
      return {
        ...node,
        children: [{ children: [{ text: '' }], type: paragraphType }],
      };
    }

    return { ...node, children: [{ text: '' }] };
  }

  return { ...node, children: nextChildren };
};

export const projectTableSelectionSlice = (
  editor: Editor,
  slice: ContentSlice,
  view: TableSelectionView,
  contentFilter?: Readonly<{
    cellType: string;
    isContent: (node: Descendant) => boolean;
    paragraphType: string;
  }>
) => {
  const projection = projectTableSelection(view);
  const prunedChildren = contentFilter
    ? projection.children.flatMap((child) => {
        const filtered = pruneDeletedContent(
          child,
          contentFilter.isContent,
          contentFilter.cellType,
          contentFilter.paragraphType
        );

        return filtered ? [filtered] : [];
      })
    : projection.children;
  const restoredChildren = prunedChildren.map((child) =>
    restoreLiveNestedTableWidths(editor, view.table.type, child)
  );
  const shownSizes = getShownColumnSizes(editor, view.table);
  const slicedSizes = shownSizes?.slice(
    view.bounds.minCol,
    view.bounds.maxCol + 1
  );
  const columnWidths =
    slicedSizes && slicedSizes.length > 0 ? [...slicedSizes] : undefined;
  const exportedTable =
    slice.content.length === 1 &&
    ElementApi.isElement(slice.content[0]) &&
    slice.content[0].type === view.table.type
      ? slice.content[0]
      : null;
  const merged = exportedTable
    ? { ...projection, ...exportedTable, children: restoredChildren }
    : { ...projection, children: restoredChildren };
  const cleaned = stripAuthoredMarks(merged);
  const withWidths = (() => {
    if (columnWidths) return { ...cleaned, columnWidths };
    if (shownSizes && 'columnWidths' in cleaned) {
      const { columnWidths: _widths, ...rest } = cleaned as Record<
        string,
        unknown
      >;

      return rest as unknown as Element;
    }

    return cleaned;
  })();

  const projected = ContentSlice.withContent(slice, [withWidths], {
    open: 'closed',
  });

  if (!projected.roots) return projected;
  const roots: Record<string, readonly Descendant[]> = {};
  const visited = new Set<string>();
  const collectRoots = (children: readonly Descendant[]) => {
    for (const node of children) {
      if (!ElementApi.isElement(node)) continue;

      for (const root of Object.values(
        editor.read.schema.getElementContentRoots(node)
      )) {
        if (visited.has(root)) continue;
        const rootChildren = readNamedRootChildren(projected.roots, root);

        if (!rootChildren) {
          throw new Error(`Missing content slice source root "${root}".`);
        }
        visited.add(root);
        roots[root] = rootChildren;
        collectRoots(rootChildren);
      }
      collectRoots(node.children);
    }
  };

  collectRoots(projected.content);

  return ContentSlice.fromJSON({
    content: projected.content,
    openEnd: projected.openEnd,
    openStart: projected.openStart,
    ...(visited.size > 0 ? { roots } : {}),
  });
};

export const toPublicTableSelection = (
  view: TableSelectionView
): TableSelection => {
  const anchor = view.cellKeys[view.anchors.indexOf(view.anchor)];
  const focus = view.cellKeys[view.anchors.indexOf(view.focus)];

  if (!anchor || !focus) {
    throw new Error('Table selection endpoints must be selected cells.');
  }

  return Object.freeze({
    anchor,
    bounds: view.bounds,
    cells: Object.freeze([...view.cellEntries]),
    focus,
    rectangular: isRectangularTableSelection(view),
    ...(view.root === undefined ? {} : { root: view.root }),
    table: [
      view.table as TableElement,
      view.tablePath,
    ] as ElementEntry<TableElement>,
    tableKey: view.tableKey,
  });
};
