import {
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  mapPath,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { nextSiblingPath } from './block-utils';

const canSplitLeafAt = (leaf: Descendant | null, offset: number): boolean =>
  Boolean(leaf && isTextNode(leaf) && offset > 0 && offset < leaf.text.length);

function collectLeafPathsInBlockRange(
  getBlock: (index: number) => Descendant | null,
  startPath: Path,
  endPath: Path,
  excludeStart: boolean,
  excludeEnd: boolean
): Path[] {
  const firstBlock = startPath[0] ?? 0;
  const lastBlock = endPath[0] ?? firstBlock;
  const out: Path[] = [];
  const walk = (node: Descendant, p: Path) => {
    if (isTextNode(node)) {
      const cmpStart = pathCompare(p, startPath);
      const cmpEnd = pathCompare(p, endPath);
      if (
        cmpStart < 0 ||
        cmpEnd > 0 ||
        (excludeStart && cmpStart === 0) ||
        (excludeEnd && cmpEnd === 0)
      ) {
        return;
      }
      out.push(p);
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...p, i]);
      }
    }
  };
  for (let bi = firstBlock; bi <= lastBlock; bi += 1) {
    const block = getBlock(bi);
    if (block) walk(block, [bi]);
  }
  return out;
}

const isTableCellType = (type: string): boolean =>
  type === 'td' ||
  type === 'th' ||
  type === 'tableCell' ||
  type === 'tableHeaderCell' ||
  type === 'tableHeader' ||
  type === 'table-cell' ||
  type === 'table-header';

const isTableRowType = (type: string): boolean =>
  type === 'tr' || type === 'tableRow' || type === 'table-row';

function resolveTableCellCoord(
  ed: Editor,
  path: Path,
  root?: string
): {
  readonly colIdx: number;
  readonly rowIdx: number;
  readonly table: ElementNode;
  readonly tablePath: Path;
} | null {
  for (let depth = path.length; depth >= 3; depth -= 1) {
    const cellPath = path.slice(0, depth);
    const cellNode = ed.read.node(cellPath, root);
    if (
      !cellNode ||
      !isElementNode(cellNode) ||
      !isTableCellType(cellNode.type)
    ) {
      continue;
    }
    const rowPath = cellPath.slice(0, -1);
    const rowNode = ed.read.node(rowPath, root);
    if (!rowNode || !isElementNode(rowNode) || !isTableRowType(rowNode.type)) {
      continue;
    }
    const tablePath = cellPath.slice(0, -2);
    const tableNode = ed.read.node(tablePath, root);
    if (tableNode && isElementNode(tableNode) && tableNode.type === 'table') {
      const colIdx = cellPath.at(-1);
      const rowIdx = cellPath.at(-2);
      if (colIdx !== undefined && rowIdx !== undefined) {
        return {
          colIdx,
          rowIdx,
          table: tableNode,
          tablePath,
        };
      }
    }
  }
  return null;
}

function resolveSelectedCellPaths(
  ed: Editor,
  sel: Selection
): {
  readonly paths: readonly Path[];
  readonly root: string | undefined;
} | null {
  if (sel.kind === 'grid') {
    const root = sel.root ?? undefined;
    if (
      'paths' in sel &&
      Array.isArray((sel as { readonly paths?: unknown }).paths) &&
      (sel as { readonly paths: readonly Path[] }).paths.length > 0
    ) {
      return {
        paths: (sel as { readonly paths: readonly Path[] }).paths,
        root,
      };
    }
    const minRow = Math.min(sel.anchorCell[0], sel.focusCell[0]);
    const maxRow = Math.max(sel.anchorCell[0], sel.focusCell[0]);
    const minCol = Math.min(sel.anchorCell[1], sel.focusCell[1]);
    const maxCol = Math.max(sel.anchorCell[1], sel.focusCell[1]);
    const derived: Path[] = [];
    for (let r = minRow; r <= maxRow; r += 1) {
      for (let c = minCol; c <= maxCol; c += 1) {
        const p: Path = [...sel.tablePath, r, c];
        if (ed.read.node(p, root)) derived.push(p);
      }
    }
    return derived.length > 0 ? { paths: derived, root } : null;
  }
  if (sel.kind === 'node' && sel.paths.length > 0) {
    const root = typeof sel.root === 'string' ? sel.root : undefined;
    const allCells = sel.paths.every((p) => {
      const node = ed.read.node(p, root);
      return Boolean(node && isElementNode(node) && isTableCellType(node.type));
    });
    if (allCells) {
      return { paths: sel.paths, root };
    }
  }
  if (sel.kind === 'text') {
    const root = typeof sel.root === 'string' ? sel.root : undefined;
    const anchorCell = resolveTableCellCoord(ed, sel.anchor.path, root);
    const focusCell = resolveTableCellCoord(ed, sel.focus.path, root);
    if (
      anchorCell &&
      focusCell &&
      pathEquals(anchorCell.tablePath, focusCell.tablePath) &&
      (anchorCell.rowIdx !== focusCell.rowIdx ||
        anchorCell.colIdx !== focusCell.colIdx)
    ) {
      const minRow = Math.min(anchorCell.rowIdx, focusCell.rowIdx);
      const maxRow = Math.max(anchorCell.rowIdx, focusCell.rowIdx);
      const minCol = Math.min(anchorCell.colIdx, focusCell.colIdx);
      const maxCol = Math.max(anchorCell.colIdx, focusCell.colIdx);
      const paths: Path[] = [];
      for (let r = minRow; r <= maxRow; r += 1) {
        const rowNode = anchorCell.table.children[r];
        if (
          !rowNode ||
          !isElementNode(rowNode) ||
          !isTableRowType(rowNode.type)
        ) {
          continue;
        }
        for (let c = minCol; c <= maxCol; c += 1) {
          const cellNode = rowNode.children[c];
          if (
            cellNode &&
            isElementNode(cellNode) &&
            isTableCellType(cellNode.type)
          ) {
            paths.push([...anchorCell.tablePath, r, c]);
          }
        }
      }
      if (paths.length > 0) {
        return { paths, root };
      }
    }
  }
  return null;
}

function collectTextLeavesInPaths(
  ed: Editor,
  paths: readonly Path[],
  root?: string
): Array<{
  readonly leaf: Extract<Descendant, { readonly text: string }>;
  readonly path: Path;
}> {
  const out: Array<{
    readonly leaf: Extract<Descendant, { readonly text: string }>;
    readonly path: Path;
  }> = [];
  const walk = (node: Descendant, p: Path) => {
    if (isTextNode(node)) {
      out.push({ leaf: node, path: p });
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...p, i]);
      }
    }
  };
  for (const p of paths) {
    const node = ed.read.node(p, root);
    if (node) walk(node, p);
  }
  return out;
}

function toggleMarkAt(ed: Editor, mark: string): void {
  const sel = ed.read.selection();
  if (!sel) return;

  const cellSelection = resolveSelectedCellPaths(ed, sel);
  if (cellSelection) {
    const leaves = collectTextLeavesInPaths(
      ed,
      cellSelection.paths,
      cellSelection.root
    );
    if (leaves.length === 0) return;
    const nonEmpty = leaves.filter(({ leaf }) => leaf.text.length > 0);
    const allActive =
      nonEmpty.length > 0
        ? nonEmpty.every(({ leaf }) => Boolean(leaf[mark]))
        : leaves.every(({ leaf }) => Boolean(leaf[mark]));
    const nextVal = allActive ? undefined : true;
    ed.tx((tx) => {
      for (const { path } of leaves) {
        tx.setLeafMarks(path, { [mark]: nextVal }, cellSelection.root);
      }
    });
    return;
  }

  if (sel.kind !== 'text') return;

  const cmp = comparePoints(sel.anchor, sel.focus);
  const backward = cmp > 0;
  const start = backward ? sel.focus : sel.anchor;
  const end = backward ? sel.anchor : sel.focus;
  const rootField = sel.root !== undefined ? { root: sel.root } : {};
  const buildSel = (nextStart: Point, nextEnd: Point) => ({
    anchor: backward ? nextEnd : nextStart,
    focus: backward ? nextStart : nextEnd,
    kind: 'text' as const,
    ...rootField,
  });

  if (cmp === 0) {
    const leaf = ed.read.node(start.path, sel.root);
    const curMarks = ed.read.marks();
    const leafMarks: Record<string, unknown> = {};
    if (leaf && isTextNode(leaf)) {
      for (const [k, v] of Object.entries(leaf)) {
        if (k !== 'text' && v !== undefined && v !== false) leafMarks[k] = v;
      }
    }
    const baseMarks: Record<string, unknown> =
      curMarks !== null ? { ...curMarks } : { ...leafMarks };
    const active = Boolean(
      Object.hasOwn(baseMarks, mark) ? baseMarks[mark] : leafMarks[mark]
    );
    if (active) {
      if (leafMarks[mark]) baseMarks[mark] = false;
      else delete baseMarks[mark];
    } else {
      baseMarks[mark] = true;
    }
    ed.tx((tx) => {
      tx.setStoredMarks(Object.keys(baseMarks).length > 0 ? baseMarks : null);
    });
    return;
  }

  if (pathEquals(start.path, end.path)) {
    const leaf = ed.read.node(start.path, sel.root);
    if (!leaf || !isTextNode(leaf)) return;
    const from = Math.max(0, Math.min(start.offset, leaf.text.length));
    const to = Math.max(from, Math.min(end.offset, leaf.text.length));
    const nextVal = leaf[mark] ? undefined : true;
    ed.tx((tx) => {
      if (to < leaf.text.length) tx.splitLeaf(start.path, to, sel.root);
      if (from > 0) tx.splitLeaf(start.path, from, sel.root);
      const targetPath = nextSiblingPath(start.path, from > 0 ? 1 : 0);
      tx.setLeafMarks(targetPath, { [mark]: nextVal }, sel.root);
      tx.setSelection(
        buildSel(
          { offset: 0, path: targetPath },
          { offset: to - from, path: targetPath }
        )
      );
    });
    return;
  }

  const startLeaf = ed.read.node(start.path, sel.root);
  const endLeaf = ed.read.node(end.path, sel.root);
  const excludeStart = Boolean(
    startLeaf && isTextNode(startLeaf) && start.offset >= startLeaf.text.length
  );
  const excludeEnd = end.offset === 0;
  const leafPaths = collectLeafPathsInBlockRange(
    (bi) => ed.read.blockAt(bi, sel.root),
    start.path,
    end.path,
    excludeStart,
    excludeEnd
  );
  if (leafPaths.length === 0) return;
  const firstLeaf = ed.read.node(leafPaths[0], sel.root);
  if (!firstLeaf || !isTextNode(firstLeaf)) return;
  const nextVal = firstLeaf[mark] ? undefined : true;
  const splitEnd = canSplitLeafAt(endLeaf, end.offset);
  const splitStart = canSplitLeafAt(startLeaf, start.offset);

  ed.tx((tx) => {
    if (splitEnd) tx.splitLeaf(end.path, end.offset, sel.root);
    if (splitStart) tx.splitLeaf(start.path, start.offset, sel.root);
    const nextStartPath = splitStart ? nextSiblingPath(start.path) : start.path;
    const nextEndPath: Path = splitStart
      ? (mapPath(
          end.path,
          {
            kind: 'splitNode',
            path: start.path,
            position: start.offset,
            props: {},
            ...rootField,
          },
          sel.root
        ) ?? end.path)
      : end.path;
    const val = tx.getValue();
    const formattedLeafPaths = collectLeafPathsInBlockRange(
      (bi) => getNodeAtDoc(val, [bi], sel.root),
      nextStartPath,
      nextEndPath,
      excludeStart,
      excludeEnd
    );
    for (const lp of formattedLeafPaths) {
      tx.setLeafMarks(lp, { [mark]: nextVal }, sel.root);
    }
    let nextEndPoint: Point = { offset: end.offset, path: nextEndPath };
    if (excludeEnd && formattedLeafPaths.length > 0) {
      const lastFormattedPath = formattedLeafPaths.at(-1);
      if (lastFormattedPath) {
        const lastFormattedLeaf = getNodeAtDoc(
          tx.getValue(),
          lastFormattedPath,
          sel.root
        );
        if (lastFormattedLeaf && isTextNode(lastFormattedLeaf)) {
          nextEndPoint = {
            offset: lastFormattedLeaf.text.length,
            path: lastFormattedPath,
          };
        }
      }
    }
    tx.setSelection(
      buildSel(
        { offset: splitStart ? 0 : start.offset, path: nextStartPath },
        nextEndPoint
      )
    );
  });
}

function isMarkActive(ed: Editor, mark: string): boolean {
  const sel = ed.read.selection();
  if (!sel) return false;
  const cellSelection = resolveSelectedCellPaths(ed, sel);
  if (cellSelection) {
    const leaves = collectTextLeavesInPaths(
      ed,
      cellSelection.paths,
      cellSelection.root
    );
    const nonEmpty = leaves.filter(({ leaf }) => leaf.text.length > 0);
    return (
      nonEmpty.length > 0 && nonEmpty.every(({ leaf }) => Boolean(leaf[mark]))
    );
  }
  if (sel.kind !== 'text') return false;
  const curMarks = ed.read.marks();
  if (curMarks !== null && Object.hasOwn(curMarks, mark)) {
    return Boolean(curMarks[mark]);
  }
  const leaf = ed.read.node(sel.anchor.path, sel.root);
  return Boolean(leaf && isTextNode(leaf) && leaf[mark]);
}

const defineMarkPlugin = <const TKey extends string>(
  key: TKey,
  shortcut?: string
) =>
  definePlugin({
    commands: ({ editor }) => ({ toggle: () => toggleMarkAt(editor, key) }),
    key,
    read: ({ editor }) => ({ isActive: () => isMarkActive(editor, key) }),
    schema: { mark: { key } },
    ...(shortcut
      ? {
          shortcuts: {
            toggle: { keys: shortcut },
          },
        }
      : {}),
  });

/** Headless mark plugin toggling bold inline text formatting. */
export const BoldPlugin =
  /*#__PURE__*/
  defineMarkPlugin('bold', 'Mod+b');
/** Headless mark plugin toggling italic inline text formatting. */
export const ItalicPlugin =
  /*#__PURE__*/
  defineMarkPlugin('italic', 'Mod+i');
/** Headless mark plugin toggling underline inline text formatting. */
export const UnderlinePlugin =
  /*#__PURE__*/
  defineMarkPlugin('underline', 'Mod+u');
/** Headless mark plugin toggling strikethrough inline text formatting. */
export const StrikethroughPlugin =
  /*#__PURE__*/
  defineMarkPlugin('strikethrough');
const BaseCodeMarkPlugin =
  /*#__PURE__*/
  defineMarkPlugin('code', 'Mod+e');
/** Headless mark plugin toggling inline code formatting. */
export const CodePlugin =
  /*#__PURE__*/
  BaseCodeMarkPlugin.extend((context) => ({
    contributions: [
      {
        point: { id: 'input-rules.veto' },
        value: { mark: context.schema.key },
      },
    ],
  }));
/** Headless mark plugin toggling inline text highlight formatting. */
export const HighlightPlugin =
  /*#__PURE__*/
  defineMarkPlugin('highlight');
