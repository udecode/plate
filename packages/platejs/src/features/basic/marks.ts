import {
  AffinityPlugin,
  type Descendant,
  editingRuleFacet,
  type Editor,
  type ElementNode,
  inputRuleFacet,
  inputRuleVeto,
  isElementNode,
  isTextNode,
  keymap,
  markSchema,
  marksGet,
  nodeGet,
  type Path,
  pathEquals,
  type Plugin,
  type PluginInputRule,
  type PluginShortcutBinding,
  provide,
  type Selection,
  selectionGet,
  toggleMark,
} from '../../core';
import { unwrapParentEditor } from '../../core/commit-pipeline';
import { defineBuiltinPlugin } from '../../core/plugin';
import type { BaseInputRule } from '../../core/public-types';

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
    const cellNode = nodeGet(ed, cellPath, root);
    if (
      !cellNode ||
      !isElementNode(cellNode) ||
      !isTableCellType(cellNode.type)
    ) {
      continue;
    }
    const rowPath = cellPath.slice(0, -1);
    const rowNode = nodeGet(ed, rowPath, root);
    if (!rowNode || !isElementNode(rowNode) || !isTableRowType(rowNode.type)) {
      continue;
    }
    const tablePath = cellPath.slice(0, -2);
    const tableNode = nodeGet(ed, tablePath, root);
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
        if (nodeGet(ed, p, root)) derived.push(p);
      }
    }
    return derived.length > 0 ? { paths: derived, root } : null;
  }
  if (sel.kind === 'node' && sel.paths.length > 0) {
    const root = typeof sel.root === 'string' ? sel.root : undefined;
    const allCells = sel.paths.every((p) => {
      const node = nodeGet(ed, p, root);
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
    const node = nodeGet(ed, p, root);
    if (node) walk(node, p);
  }
  return out;
}

/** Toggles an inline basic mark key on `editor`'s current selection. */
export function toggleBasicMark(ed: Editor, mark: string): void {
  if (unwrapParentEditor(ed) !== ed && ed.state.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  const sel = selectionGet(ed);
  if (!sel) return;

  if (sel.kind === 'text') {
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
  }

  ed.tx((tx) => {
    toggleMark(tx, mark, true);
  });
}

/** Returns whether an inline basic mark key is active on `editor`'s current selection. */
export function isBasicMarkActive(ed: Editor, mark: string): boolean {
  const sel = selectionGet(ed);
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
  if (sel.kind === 'node') {
    const leaves = collectTextLeavesInPaths(ed, sel.paths, sel.root);
    const nonEmpty = leaves.filter(({ leaf }) => leaf.text.length > 0);
    const representative = nonEmpty.length > 0 ? nonEmpty : leaves;
    return (
      representative.length > 0 &&
      representative.every(({ leaf }) => Boolean(leaf[mark]))
    );
  }
  if (sel.kind !== 'text') return false;
  const curMarks = marksGet(ed);
  if (curMarks !== null) {
    return Boolean(curMarks[mark]);
  }
  const leaf = nodeGet(ed, sel.anchor.path, sel.root);
  return Boolean(leaf && isTextNode(leaf) && leaf[mark]);
}

/** Returns whether bold formatting is active on `editor`. */
export const boldIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'bold');

/** Toggles bold formatting on `editor`. */
export const boldToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'bold');

/** Returns whether italic formatting is active on `editor`. */
export const italicIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'italic');

/** Toggles italic formatting on `editor`. */
export const italicToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'italic');

/** Returns whether underline formatting is active on `editor`. */
export const underlineIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'underline');

/** Toggles underline formatting on `editor`. */
export const underlineToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'underline');

/** Returns whether strikethrough formatting is active on `editor`. */
export const strikethroughIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'strikethrough');

/** Toggles strikethrough formatting on `editor`. */
export const strikethroughToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'strikethrough');

/** Returns whether inline code formatting is active on `editor`. */
export const codeIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'code');

/** Toggles inline code formatting on `editor`. */
export const codeToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'code');

/** Returns whether highlight formatting is active on `editor`. */
export const highlightIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'highlight');

/** Toggles highlight formatting on `editor`. */
export const highlightToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'highlight');

/** Configuration options accepted by basic mark plugins. */
interface BasicMarkPluginOptions {
  readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
  readonly shortcuts?: Readonly<Record<string, PluginShortcutBinding>>;
}

const defineMarkPlugin = <const TKey extends string>(
  key: TKey,
  shortcut?: string,
  extra: readonly Plugin[] = [],
  affinity?: 'directional' | 'hard'
) =>
  defineBuiltinPlugin<BasicMarkPluginOptions>({
    build: ({ options }) => [
      markSchema(key),
      ...(affinity
        ? [
            AffinityPlugin,
            provide(editingRuleFacet, {
              pluginKey: key,
              selection: { affinity },
            }),
          ]
        : []),
      keymap(key, {
        toggle: {
          handler: ({ editor }) => {
            toggleBasicMark(editor, key);
            return true;
          },
          keys: shortcut,
        },
      }),
      ...(options.shortcuts ? [keymap(key, options.shortcuts)] : []),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key },
        })
      ),
      ...extra,
    ],
    key,
    options: { inputRules: undefined, shortcuts: undefined },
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
  defineMarkPlugin('strikethrough', undefined, [], 'directional');
/** Headless mark plugin toggling inline code formatting. */
export const CodePlugin =
  /*#__PURE__*/
  defineMarkPlugin(
    'code',
    'Mod+e',
    [inputRuleVeto.of({ mark: 'code' })],
    'hard'
  );
/** Headless mark plugin toggling inline text highlight formatting. */
export const HighlightPlugin =
  /*#__PURE__*/
  defineMarkPlugin('highlight', undefined, [], 'directional');
