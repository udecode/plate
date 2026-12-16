import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  isElementNode,
  type NodeKey,
  type Path,
  pluginNodeType,
} from '../../core';

export interface ColumnItemElement extends ElementNode {
  readonly type: 'column';
  readonly width?: number;
}

export { type ColumnItemElement as ColumnElement };

export interface ColumnGroupElement extends ElementNode {
  readonly children: readonly ElementNode[];
  readonly type: 'column_group';
}

export interface BaseColumnPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

export interface ColumnMutationOptions {
  readonly at?: ElementNode | NodeKey | Path | string;
  readonly columns?: number;
  readonly count?: number;
  readonly side?: 'after' | 'before';
  readonly widths?: readonly number[];
}

export interface ResizeColumnsOptions {
  readonly columns: readonly [
    ElementNode | NodeKey | Path | string,
    ElementNode | NodeKey | Path | string,
  ];
  readonly widths: readonly [number, number];
}

const defaultColumnOptions: BaseColumnPluginOptions = {};

function createEmptyColumn(width: number): ColumnItemElement {
  return {
    children: [{ children: [{ text: '' }], type: 'paragraph' }],
    type: 'column',
    width,
  };
}

function resolveEqualWidths(count: number): number[] {
  const safeCount = Math.max(1, Math.floor(count));
  const base = Math.round((100 / safeCount) * 100) / 100;
  return Array.from({ length: safeCount }, () => base);
}

function resolveWidths(options?: ColumnMutationOptions): number[] {
  if (options?.widths && options.widths.length > 0) {
    return options.widths.map((w) => (Number.isFinite(w) && w > 0 ? w : 1));
  }
  const count = options?.columns ?? options?.count ?? 2;
  return resolveEqualWidths(Math.max(2, Math.floor(count)));
}

function resolveTargetPath(
  editor: Editor,
  at?: ElementNode | NodeKey | Path | string
): Path | null {
  if (Array.isArray(at)) {
    return at.every((n) => typeof n === 'number') ? [...at] : null;
  }
  if (at !== undefined) {
    const entry = editor.read.nodes.get(at as any);
    if (entry) return [...entry[1]];

    const targetId =
      typeof at === 'string'
        ? at
        : isElementNode(at) && typeof at.id === 'string'
          ? at.id
          : null;
    const walk = (nodes: readonly Descendant[], prefix: Path): Path | null => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (!isElementNode(node)) continue;
        const path = [...prefix, i];
        if (node === at || (targetId !== null && node.id === targetId)) {
          return path;
        }
        const nested = walk(node.children, path);
        if (nested) return nested;
      }
      return null;
    };
    return walk(editor.read.children(), []);
  }
  const sel = editor.read.selection();
  if (sel?.kind === 'text') return [...sel.anchor.path];
  if (sel?.kind === 'node' && sel.paths.length > 0) return [...sel.paths[0]];
  return null;
}

function findNodeAtOrAbove(
  editor: Editor,
  startPath: Path | null,
  type: 'column' | 'column_group'
): readonly [ElementNode, Path] | null {
  if (!startPath || startPath.length === 0) return null;
  for (let len = startPath.length; len >= 1; len -= 1) {
    const candidatePath = startPath.slice(0, len);
    const node = editor.read.node(candidatePath);
    if (node && isElementNode(node) && node.type === type) {
      return [node, candidatePath];
    }
  }
  return null;
}

export const BaseColumnItemPlugin = definePlugin({
  __nodeType: pluginNodeType<ColumnItemElement>(),
  dom: {
    element: (el) => ({
      attrs: {
        'data-column-width':
          typeof el.width === 'number' ? String(el.width) : undefined,
      },
      tag: 'div',
    }),
  },
  key: 'column',
  node: { content: 'block+', type: 'column' },
  options: defaultColumnOptions,
  renderStatic: (node, childrenHtml) => {
    const { width } = node as ColumnItemElement;
    const attr =
      typeof width === 'number'
        ? ` data-column-width="${escapeHtmlAttr(String(width))}"`
        : '';
    return `<div data-column="true"${attr}>${childrenHtml}</div>`;
  },
});

export const BaseColumnGroupPlugin = definePlugin({
  __nodeType: pluginNodeType<ColumnGroupElement>(),
  commands: ({ editor }) => {
    const insertImpl = (
      input?: ColumnMutationOptions,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => {
      const widths = resolveWidths(input);
      const groupNode: ColumnGroupElement = {
        children: widths.map((w) => createEmptyColumn(w)),
        type: 'column_group',
      };
      const targetPath = resolveTargetPath(editor, input?.at);
      const blockCount = editor.read.blockCount();
      const insertIndex =
        targetPath && targetPath.length > 0
          ? Math.min(blockCount, targetPath[0] + 1)
          : blockCount;

      const commit = editor.tx(
        (tx) => {
          tx.insertNodes([], insertIndex, [groupNode]);
        },
        { origin: 'column:insert' }
      );
      return commit !== null;
    };

    const unwrapImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'column_group');
      if (!groupEntry) return false;

      const [group, groupPath] = groupEntry;
      const parentPath = groupPath.slice(0, -1);
      const groupIdx = groupPath.at(-1);
      if (groupIdx === undefined) return false;

      const extracted: Descendant[] = [];
      for (const child of group.children) {
        if (isElementNode(child) && child.type === 'column') {
          extracted.push(...child.children);
        } else {
          extracted.push(child);
        }
      }
      if (extracted.length === 0) {
        extracted.push({ children: [{ text: '' }], type: 'paragraph' });
      }

      const commit = editor.tx(
        (tx) => {
          tx.removeNodes(parentPath, groupIdx, 1);
          tx.insertNodes(parentPath, groupIdx, extracted);
        },
        { origin: 'column:unwrap' }
      );
      return commit !== null;
    };

    const insertColumnImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const colEntry = findNodeAtOrAbove(editor, targetPath, 'column');
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'column_group');
      if (!groupEntry) return false;

      const [group, groupPath] = groupEntry;
      const existingCols = group.children.filter(
        (c): c is ColumnItemElement => isElementNode(c) && c.type === 'column'
      );
      const totalWidth = existingCols.reduce(
        (sum, c) =>
          sum +
          (typeof c.width === 'number' &&
          Number.isFinite(c.width) &&
          c.width > 0
            ? c.width
            : 50),
        0
      );
      const newWidth =
        existingCols.length > 0
          ? Math.round((totalWidth / existingCols.length) * 100) / 100
          : 50;

      let insertIdx = options?.side === 'before' ? 0 : group.children.length;
      if (colEntry) {
        const colIdx = colEntry[1].at(-1) ?? 0;
        insertIdx = options?.side === 'before' ? colIdx : colIdx + 1;
      }

      const commit = editor.tx(
        (tx) => {
          tx.insertNodes(groupPath, insertIdx, [createEmptyColumn(newWidth)]);
        },
        { origin: 'column:insert-column' }
      );
      return commit !== null;
    };

    const removeColumnImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const colEntry = findNodeAtOrAbove(editor, targetPath, 'column');
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'column_group');
      if (!colEntry || !groupEntry) return false;

      const [, colPath] = colEntry;
      const [group, groupPath] = groupEntry;
      const colIdx = colPath.at(-1);
      if (colIdx === undefined) return false;

      if (group.children.length <= 2) {
        const parentPath = groupPath.slice(0, -1);
        const groupIdx = groupPath.at(-1);
        if (groupIdx === undefined) return false;
        const remaining: Descendant[] = [];
        for (let i = 0; i < group.children.length; i += 1) {
          if (i === colIdx) continue;
          const sibling = group.children[i];
          if (isElementNode(sibling) && sibling.type === 'column') {
            remaining.push(...sibling.children);
          } else {
            remaining.push(sibling);
          }
        }
        const commit = editor.tx(
          (tx) => {
            tx.removeNodes(parentPath, groupIdx, 1);
            if (remaining.length > 0) {
              tx.insertNodes(parentPath, groupIdx, remaining);
            }
          },
          { origin: 'column:remove-column' }
        );
        return commit !== null;
      }

      const commit = editor.tx(
        (tx) => {
          tx.removeNodes(groupPath, colIdx, 1);
        },
        { origin: 'column:remove-column' }
      );
      return commit !== null;
    };

    const resizeColumnsImpl = (options: ResizeColumnsOptions): boolean => {
      if (!options?.columns || !options?.widths) return false;
      const [widthA, widthB] = options.widths;
      if (
        !Number.isFinite(widthA) ||
        !Number.isFinite(widthB) ||
        widthA <= 0 ||
        widthB <= 0
      ) {
        return false;
      }
      const pathA = resolveTargetPath(editor, options.columns[0]);
      const pathB = resolveTargetPath(editor, options.columns[1]);
      if (!pathA || !pathB) return false;
      const nodeA = editor.read.node(pathA);
      const nodeB = editor.read.node(pathB);
      if (
        !nodeA ||
        !nodeB ||
        !isElementNode(nodeA) ||
        !isElementNode(nodeB) ||
        nodeA.type !== 'column' ||
        nodeB.type !== 'column'
      ) {
        return false;
      }

      const commit = editor.tx(
        (tx) => {
          tx.setNodeProps(pathA, { width: widthA });
          tx.setNodeProps(pathB, { width: widthB });
        },
        { origin: 'column:resize' }
      );
      return commit !== null;
    };

    const setColumnsImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'column_group');
      if (!groupEntry) {
        return insertImpl(options);
      }

      const [group, groupPath] = groupEntry;
      const targetWidths = resolveWidths(options);
      const targetCount = targetWidths.length;
      const currentCount = group.children.length;

      const commit = editor.tx(
        (tx) => {
          if (targetCount > currentCount) {
            for (let i = 0; i < currentCount; i += 1) {
              tx.setNodeProps([...groupPath, i], { width: targetWidths[i] });
            }
            const added = targetWidths
              .slice(currentCount)
              .map((w) => createEmptyColumn(w));
            tx.insertNodes(groupPath, currentCount, added);
          } else if (targetCount < currentCount) {
            const lastKeptIdx = targetCount - 1;
            const lastKept = group.children[lastKeptIdx];
            const overflowBlocks: Descendant[] = [];
            for (let i = targetCount; i < currentCount; i += 1) {
              const col = group.children[i];
              if (isElementNode(col)) {
                overflowBlocks.push(...col.children);
              }
            }
            if (isElementNode(lastKept) && overflowBlocks.length > 0) {
              tx.insertNodes(
                [...groupPath, lastKeptIdx],
                lastKept.children.length,
                overflowBlocks
              );
            }
            tx.removeNodes(groupPath, targetCount, currentCount - targetCount);
            for (let i = 0; i < targetCount; i += 1) {
              tx.setNodeProps([...groupPath, i], { width: targetWidths[i] });
            }
          } else {
            for (let i = 0; i < targetCount; i += 1) {
              tx.setNodeProps([...groupPath, i], { width: targetWidths[i] });
            }
          }
        },
        { origin: 'column:set-columns' }
      );
      return commit !== null;
    };

    const toggleImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'column_group');
      return groupEntry ? unwrapImpl(options) : insertImpl(options);
    };

    return {
      insert: insertImpl,
      insertColumn: insertColumnImpl,
      insertColumns: insertImpl,
      removeColumn: removeColumnImpl,
      resizeColumns: resizeColumnsImpl,
      setColumns: setColumnsImpl,
      toggle: toggleImpl,
      unwrap: unwrapImpl,
    };
  },
  dependencies: [BaseColumnItemPlugin],
  dom: {
    element: () => ({
      attrs: { 'data-column-group': 'true' },
      tag: 'div',
    }),
  },
  key: 'column_group',
  node: { content: 'column+', type: 'column_group' },
  options: defaultColumnOptions,
  renderStatic: (_node, childrenHtml) =>
    `<div data-column-group="true">${childrenHtml}</div>`,
});
