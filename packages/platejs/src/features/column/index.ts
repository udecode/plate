import {
  cloneValue,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  getNodeAtDoc,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pluginNodeType,
  type Transaction,
} from '../../core';

/** Element node representing a single column inside a column group. */
export interface ColumnItemElement extends ElementNode {
  readonly type: 'column';
  readonly width?: number;
}

export { type ColumnItemElement as ColumnElement };

/** Element node representing a multi-column layout container block. */
export interface ColumnGroupElement extends ElementNode {
  readonly children: readonly ElementNode[];
  readonly type: 'columnGroup';
}

/** Configuration options for the column layout plugins. */
export interface BaseColumnPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

/** Options for inserting, updating, or toggling column groups. */
export interface ColumnMutationOptions {
  readonly at?: ElementNode | NodeKey | Path | string;
  readonly columns?: number;
  readonly count?: number;
  readonly side?: 'after' | 'before';
  readonly widths?: readonly number[];
}

/** Options specifying two adjacent columns and their target widths. */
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
  at?: ElementNode | NodeKey | Path | string,
  tx?: Transaction
): Path | null {
  if (Array.isArray(at)) {
    return at.every((n) => typeof n === 'number') ? [...at] : null;
  }
  if (at !== undefined) {
    const entry = tx?.nodes?.get?.(at) ?? editor.read.nodes.get(at as any);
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
    const rootChildren = tx ? tx.getValue().children : editor.read.children();
    return walk(rootChildren, []);
  }
  const sel = tx?.selection() ?? editor.read.selection();
  if (sel?.kind === 'text') return [...sel.anchor.path];
  if (sel?.kind === 'node' && sel.paths.length > 0) return [...sel.paths[0]];
  return null;
}

function findNodeAtOrAbove(
  editor: Editor,
  startPath: Path | null,
  type: 'column' | 'columnGroup',
  tx?: Transaction
): readonly [ElementNode, Path] | null {
  if (!startPath || startPath.length === 0) return null;
  const doc = tx ? tx.getValue() : null;
  for (let len = startPath.length; len >= 1; len -= 1) {
    const candidatePath = startPath.slice(0, len);
    const node = doc
      ? getNodeAtDoc(doc, candidatePath)
      : editor.read.node(candidatePath);
    if (node && isElementNode(node) && node.type === type) {
      return [node, candidatePath];
    }
  }
  return null;
}

function createColumnTxOps(tx: Transaction, editor: Editor) {
  const insert = (
    input?: ColumnMutationOptions,
    _options?: Readonly<Record<string, unknown>>
  ): boolean => {
    const targetPath = resolveTargetPath(editor, input?.at, tx);
    if (findNodeAtOrAbove(editor, targetPath, 'column', tx)) {
      return false;
    }
    const widths = resolveWidths(input);
    const groupNode: ColumnGroupElement = {
      children: widths.map((w) => createEmptyColumn(w)),
      type: 'columnGroup',
    };
    const blockCount = tx.getValue().children.length;
    const insertIndex =
      targetPath && targetPath.length > 0
        ? Math.min(blockCount, targetPath[0] + 1)
        : blockCount;

    tx.insertNodes([], insertIndex, [groupNode]);
    const pt = tx.points.start([insertIndex, 0, 0]);
    if (pt) tx.setSelection({ anchor: pt, focus: pt, kind: 'text' });
    return true;
  };

  const wrapIntoColumns = (input?: ColumnMutationOptions): boolean => {
    const widths = resolveWidths(input);
    const sel = tx.selection();
    const selRoot =
      typeof sel?.root === 'string' && sel.root !== 'main'
        ? sel.root
        : undefined;
    const targetPath = resolveTargetPath(editor, input?.at, tx);
    if (targetPath && targetPath.length > 0) {
      for (let len = targetPath.length - 1; len >= 1; len -= 1) {
        const ancEntry = tx.nodes.get(targetPath.slice(0, len), selRoot);
        if (
          ancEntry &&
          isElementNode(ancEntry[0]) &&
          !editor.read.schema.canInsert(ancEntry[0].type, 'columnGroup')
        ) {
          return false;
        }
      }
    }
    if (
      selRoot === undefined &&
      !editor.read.schema.canInsert('root', 'columnGroup')
    ) {
      return false;
    }
    const blockIdx = targetPath && targetPath.length > 0 ? targetPath[0] : 0;
    const existingBlock = getNodeAtDoc(tx.getValue(), [blockIdx]);
    const firstColChildren: Descendant[] = existingBlock
      ? [cloneValue(existingBlock)]
      : [{ children: [{ text: '' }], type: 'paragraph' }];
    const columns: ColumnItemElement[] = widths.map((w, idx) =>
      idx === 0
        ? { children: firstColChildren, type: 'column', width: w }
        : createEmptyColumn(w)
    );
    const groupNode: ColumnGroupElement = {
      children: columns,
      type: 'columnGroup',
    };

    if (existingBlock) {
      tx.removeNodes([], blockIdx, 1);
    }
    tx.insertNodes([], blockIdx, [groupNode]);
    const pt = tx.points.start([blockIdx, 0, 0]);
    if (pt) tx.setSelection({ anchor: pt, focus: pt, kind: 'text' });
    return true;
  };

  const unwrap = (options?: ColumnMutationOptions): boolean => {
    const targetPath = resolveTargetPath(editor, options?.at, tx);
    const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup', tx);
    if (!groupEntry) return false;

    const [group, groupPath] = groupEntry;
    const parentPath = groupPath.slice(0, -1);
    const groupIdx = groupPath.at(-1);
    if (groupIdx === undefined) return false;

    const extracted: Descendant[] = [];
    for (const child of group.children) {
      if (isElementNode(child) && child.type === 'column') {
        for (const item of child.children) {
          extracted.push(cloneValue(item));
        }
      } else {
        extracted.push(cloneValue(child));
      }
    }
    if (extracted.length === 0) {
      extracted.push({ children: [{ text: '' }], type: 'paragraph' });
    }

    tx.removeNodes(parentPath, groupIdx, 1);
    tx.insertNodes(parentPath, groupIdx, extracted);
    const pt = tx.points.start([...parentPath, groupIdx]);
    if (pt) tx.setSelection({ anchor: pt, focus: pt, kind: 'text' });
    return true;
  };

  const insertColumn = (options?: ColumnMutationOptions): boolean => {
    const targetPath = resolveTargetPath(editor, options?.at, tx);
    const colEntry = findNodeAtOrAbove(editor, targetPath, 'column', tx);
    const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup', tx);
    if (!groupEntry) return false;

    const [group, groupPath] = groupEntry;
    const existingCols = group.children.filter(
      (c): c is ColumnItemElement => isElementNode(c) && c.type === 'column'
    );
    const totalWidth = existingCols.reduce(
      (sum, c) =>
        sum +
        (typeof c.width === 'number' && Number.isFinite(c.width) && c.width > 0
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

    tx.insertNodes(groupPath, insertIdx, [createEmptyColumn(newWidth)]);
    return true;
  };

  const removeColumn = (options?: ColumnMutationOptions): boolean => {
    const targetPath = resolveTargetPath(editor, options?.at, tx);
    const colEntry = findNodeAtOrAbove(editor, targetPath, 'column', tx);
    const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup', tx);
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
      tx.removeNodes(parentPath, groupIdx, 1);
      if (remaining.length > 0) {
        tx.insertNodes(parentPath, groupIdx, remaining);
      }
      return true;
    }

    tx.removeNodes(groupPath, colIdx, 1);
    return true;
  };

  const resizeColumns = (options: ResizeColumnsOptions): boolean => {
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
    const pathA = resolveTargetPath(editor, options.columns[0], tx);
    const pathB = resolveTargetPath(editor, options.columns[1], tx);
    if (!pathA || !pathB) return false;
    const doc = tx.getValue();
    const nodeA = getNodeAtDoc(doc, pathA);
    const nodeB = getNodeAtDoc(doc, pathB);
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

    tx.setNodeProps(pathA, { width: widthA });
    tx.setNodeProps(pathB, { width: widthB });
    return true;
  };

  const setColumns = (options?: ColumnMutationOptions): boolean => {
    const requestedCount = options?.columns ?? options?.count;
    const targetPath = resolveTargetPath(editor, options?.at, tx);
    const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup', tx);
    if (requestedCount === 1) {
      return groupEntry ? unwrap(options) : false;
    }
    if (!groupEntry) {
      return wrapIntoColumns(options);
    }

    const [group, groupPath] = groupEntry;
    const lockPort = editor.getPort(LockPolicyPort);
    if (lockPort?.isPathLocked(groupPath, undefined)) {
      return false;
    }
    const targetWidths = resolveWidths(options);
    const targetCount = targetWidths.length;
    const currentCount = group.children.length;

    const applyUnlockedWidths = (count: number): boolean => {
      let lockedWeightSum = 0;
      let requestedLockedSum = 0;
      const unlocked: number[] = [];
      for (let i = 0; i < count; i += 1) {
        const colPath = [...groupPath, i];
        const colLocked = Boolean(
          lockPort?.isPathLocked(colPath, undefined, {
            includeDescendants: true,
          })
        );
        if (colLocked) {
          const col = group.children[i];
          const w =
            isElementNode(col) &&
            typeof (col as ColumnItemElement).width === 'number' &&
            Number.isFinite((col as ColumnItemElement).width) &&
            ((col as ColumnItemElement).width ?? 0) > 0
              ? ((col as ColumnItemElement).width as number)
              : 1;
          lockedWeightSum += w;
          requestedLockedSum += targetWidths[i];
        } else {
          unlocked.push(i);
        }
      }
      if (unlocked.length === 0) return false;
      const scale =
        unlocked.length < count && requestedLockedSum > 0
          ? lockedWeightSum / requestedLockedSum
          : 1;
      for (const i of unlocked) {
        tx.setNodeProps([...groupPath, i], { width: targetWidths[i] * scale });
      }
      return true;
    };

    if (targetCount > currentCount) {
      applyUnlockedWidths(currentCount);
      const added = targetWidths
        .slice(currentCount)
        .map((w) => createEmptyColumn(w));
      tx.insertNodes(groupPath, currentCount, added);
      return true;
    }
    if (targetCount < currentCount) {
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
      applyUnlockedWidths(targetCount);
      return true;
    }
    return applyUnlockedWidths(targetCount);
  };

  const toggle = (options?: ColumnMutationOptions): boolean => {
    const targetPath = resolveTargetPath(editor, options?.at, tx);
    const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup', tx);
    const requestedCount = options?.columns ?? options?.count;
    if (groupEntry) {
      if (
        typeof requestedCount === 'number' &&
        requestedCount >= 2 &&
        requestedCount !== groupEntry[0].children.length
      ) {
        return setColumns(options);
      }
      return unwrap(options);
    }
    if (requestedCount === 1) return false;
    return wrapIntoColumns(options);
  };

  return {
    insert,
    insertColumn,
    insertColumns: insert,
    removeColumn,
    resizeColumns,
    setColumns,
    toggle,
    unwrap,
  };
}

/** Headless plugin defining individual column nodes inside column groups. */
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

/** Headless plugin providing multi-column layout blocks and commands. */
export const BaseColumnGroupPlugin = definePlugin({
  __nodeType: pluginNodeType<ColumnGroupElement>(),
  commands: ({ editor }) => {
    const insertImpl = (
      input?: ColumnMutationOptions,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => {
      const targetPath = resolveTargetPath(editor, input?.at);
      if (findNodeAtOrAbove(editor, targetPath, 'column')) {
        return false;
      }
      const widths = resolveWidths(input);
      const groupNode: ColumnGroupElement = {
        children: widths.map((w) => createEmptyColumn(w)),
        type: 'columnGroup',
      };
      const blockCount = editor.read.blockCount();
      const insertIndex =
        targetPath && targetPath.length > 0
          ? Math.min(blockCount, targetPath[0] + 1)
          : blockCount;

      const commit = editor.tx(
        (tx) => {
          tx.insertNodes([], insertIndex, [groupNode]);
          const pt = tx.points.start([insertIndex, 0, 0]);
          if (pt) tx.setSelection({ anchor: pt, focus: pt, kind: 'text' });
        },
        { origin: 'column:insert' }
      );
      return commit !== null;
    };

    const wrapIntoColumnsImpl = (input?: ColumnMutationOptions): boolean => {
      const widths = resolveWidths(input);
      const targetPath = resolveTargetPath(editor, input?.at);
      const blockIdx = targetPath && targetPath.length > 0 ? targetPath[0] : 0;
      const existingBlock = editor.read.node([blockIdx]);
      const firstColChildren: Descendant[] = existingBlock
        ? [cloneValue(existingBlock)]
        : [{ children: [{ text: '' }], type: 'paragraph' }];
      const columns: ColumnItemElement[] = widths.map((w, idx) =>
        idx === 0
          ? { children: firstColChildren, type: 'column', width: w }
          : createEmptyColumn(w)
      );
      const groupNode: ColumnGroupElement = {
        children: columns,
        type: 'columnGroup',
      };

      const commit = editor.tx(
        (tx) => {
          if (existingBlock) {
            tx.removeNodes([], blockIdx, 1);
          }
          tx.insertNodes([], blockIdx, [groupNode]);
          const pt = tx.points.start([blockIdx, 0, 0]);
          if (pt) tx.setSelection({ anchor: pt, focus: pt, kind: 'text' });
        },
        { origin: 'column:wrap' }
      );
      return commit !== null;
    };

    const unwrapImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup');
      if (!groupEntry) return false;

      const [group, groupPath] = groupEntry;
      const parentPath = groupPath.slice(0, -1);
      const groupIdx = groupPath.at(-1);
      if (groupIdx === undefined) return false;

      const extracted: Descendant[] = [];
      for (const child of group.children) {
        if (isElementNode(child) && child.type === 'column') {
          for (const item of child.children) {
            extracted.push(cloneValue(item));
          }
        } else {
          extracted.push(cloneValue(child));
        }
      }
      if (extracted.length === 0) {
        extracted.push({ children: [{ text: '' }], type: 'paragraph' });
      }

      const commit = editor.tx(
        (tx) => {
          tx.removeNodes(parentPath, groupIdx, 1);
          tx.insertNodes(parentPath, groupIdx, extracted);
          const pt = tx.points.start([...parentPath, groupIdx]);
          if (pt) tx.setSelection({ anchor: pt, focus: pt, kind: 'text' });
        },
        { origin: 'column:unwrap' }
      );
      return commit !== null;
    };

    const insertColumnImpl = (options?: ColumnMutationOptions): boolean => {
      const targetPath = resolveTargetPath(editor, options?.at);
      const colEntry = findNodeAtOrAbove(editor, targetPath, 'column');
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup');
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
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup');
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
      const requestedCount = options?.columns ?? options?.count;
      const targetPath = resolveTargetPath(editor, options?.at);
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup');
      if (requestedCount === 1) {
        return groupEntry ? unwrapImpl(options) : false;
      }
      if (!groupEntry) {
        return wrapIntoColumnsImpl(options);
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
      const groupEntry = findNodeAtOrAbove(editor, targetPath, 'columnGroup');
      const requestedCount = options?.columns ?? options?.count;
      if (groupEntry) {
        if (
          typeof requestedCount === 'number' &&
          requestedCount >= 2 &&
          requestedCount !== groupEntry[0].children.length
        ) {
          return setColumnsImpl(options);
        }
        return unwrapImpl(options);
      }
      if (requestedCount === 1) return false;
      return wrapIntoColumnsImpl(options);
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
      upsert: insertImpl,
    };
  },
  dependencies: [BaseColumnItemPlugin],
  dom: {
    element: () => ({
      attrs: { 'data-column-group': 'true' },
      tag: 'div',
    }),
  },
  key: 'columnGroup',
  node: { content: 'column+', type: 'columnGroup' },
  options: defaultColumnOptions,
  renderStatic: (_node, childrenHtml) =>
    `<div data-column-group="true">${childrenHtml}</div>`,
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    const editor = ctx.editor as Editor;
    const ops = createColumnTxOps(tx, editor);
    return {
      ...ops,
      upsert: (
        input?: ColumnMutationOptions,
        opts?: {
          readonly after?: Path;
          readonly at?: Path;
          readonly before?: Path;
          readonly replaceEmpty?: boolean;
          readonly root?: string;
          readonly select?: boolean;
        }
      ): boolean => {
        const targetPath = resolveTargetPath(
          editor,
          opts?.at ?? opts?.after ?? opts?.before ?? input?.at,
          tx
        );
        if (findNodeAtOrAbove(editor, targetPath, 'column', tx)) {
          return false;
        }
        const widths = resolveWidths(input);
        const groupNode: ColumnGroupElement = {
          children: widths.map((w) => createEmptyColumn(w)),
          type: 'columnGroup',
        };
        const currentBlock =
          !opts?.after && !opts?.before && !opts?.at
            ? tx.nodes.block()
            : undefined;
        const inserted = tx.blocks.insert(groupNode, {
          ...(currentBlock ? { after: currentBlock[1] } : {}),
          replaceEmpty: true,
          ...opts,
        });
        if (inserted === false || inserted === undefined) return false;
        if (opts?.select && Array.isArray(inserted)) {
          const pt = tx.points.start([...(inserted as Path), 0, 0], opts.root);
          if (pt) {
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(opts.root !== undefined ? { root: opts.root } : {}),
            });
          }
        }
        return true;
      },
    };
  },
});

export {
  BaseColumnGroupPlugin as ColumnGroupPlugin,
  BaseColumnItemPlugin as ColumnItemPlugin,
};
