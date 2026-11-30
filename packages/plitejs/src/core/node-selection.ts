import type {
  EditorStateView,
  EditorTransactionSpecBuilder,
  NamedRootKey,
  NodeKey,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import { type Descendant, NodeApi, type NodeEntry } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import {
  type NodeSelection,
  SelectionApi,
  type TextSelection,
} from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import {
  canPlaceBlocksAtPath,
  getInternalEditorSchemaFromApi,
  type InternalEditorSchemaApi,
} from './editor-schema';
import { toPublicRoot } from './public-root';
import { sealsText, valueSite } from './set-root';
import { isTextCell } from './writable-text';

export type SelectedBlocksReplacement = Readonly<{
  index: number;
  keys: readonly NodeKey[];
  parentPath: Path;
  replacements: readonly Descendant[];
  root: NamedRootKey | undefined;
  selection: TextSelection;
}>;

export const getGridStructure = (
  schema: Pick<InternalEditorSchemaApi, 'element'>,
  node: unknown
) => {
  if (!NodeApi.isElement(node)) return null;
  const structure = schema.element(node.type)?.structure;

  return structure?.kind === 'grid' ? structure : null;
};

export const isGridStructureElement = (
  schema: Pick<InternalEditorSchemaApi, 'element'>,
  node: unknown
) => {
  const role = getGridStructure(schema, node)?.role;

  return role === 'cell' || role === 'row';
};

export const getCurrentNodeSelection = (
  state: EditorStateView
): NodeSelection | null => {
  const current = state.selection.value();

  return SelectionApi.isNode(current) ? current : null;
};

export const asBlockEntries = (
  state: EditorStateView,
  entries: readonly NodeEntry[]
): ReadonlyArray<NodeEntry<Element>> | null => {
  const blocks = entries.filter(
    (entry): entry is NodeEntry<Element> =>
      NodeApi.isElement(entry[0]) && state.schema.isBlock(entry[0])
  );

  return blocks.length > 0 && blocks.length === entries.length ? blocks : null;
};

export const getNodeSelectionReplacement = (
  state: EditorStateView,
  blocks: ReadonlyArray<NodeEntry<Element>>,
  root: string,
  replacements: readonly Descendant[]
): SelectedBlocksReplacement | null => {
  const [, firstPath] = getDefined(blocks[0]);
  const schema = getInternalEditorSchemaFromApi(state.schema);

  if (
    sealsText(
      valueSite(schema, () => state.value()),
      {
        root,
        selection: SelectionApi.nodes(
          blocks.map(([, path]) => path) as [Path, ...Path[]],
          {
            mode: 'block',
            ...(toPublicRoot(root) ? { root: toPublicRoot(root) } : {}),
          }
        ),
      }
    )
  ) {
    return null;
  }
  const lastReplacement = replacements.at(-1);
  const textEntry = lastReplacement
    ? [...NodeApi.texts(lastReplacement)].at(-1)
    : undefined;

  if (!textEntry) return null;

  const parentPath = PathApi.parent(firstPath);
  const index = getDefined(firstPath.at(-1));
  const publicRoot = toPublicRoot(root);

  if (
    blocks.some(([, path]) => !PathApi.equals(PathApi.parent(path), parentPath))
  ) {
    return null;
  }

  let hasGridCell = false;

  for (const [block] of blocks) {
    const role = getGridStructure(schema, block)?.role;

    if (role === 'row') return null;
    if (role === 'cell') hasGridCell = true;
  }

  const dividesTextCell =
    replacements.length > blocks.length &&
    blocks.some(([block]) => isTextCell(schema, block));

  if (dividesTextCell) return null;

  let nextReplacements = replacements;

  if (hasGridCell) {
    if (
      replacements.length !== blocks.length ||
      !blocks.every(
        ([, path], offset) => getDefined(path.at(-1)) === index + offset
      )
    ) {
      return null;
    }

    nextReplacements = replacements.map((replacement, offset) => {
      if (!NodeApi.isElement(replacement)) return replacement;
      const [sourceBlock] = getDefined(blocks[offset]);
      const structure = getGridStructure(schema, sourceBlock);

      if (!structure) return replacement;

      const next = { ...replacement } as Record<string, unknown>;
      let changed = false;

      for (const spanHandle of [structure.rowSpan, structure.columnSpan]) {
        const spanKey =
          typeof spanHandle === 'string' ? spanHandle : spanHandle?.key;

        if (!spanKey) continue;

        if (Object.hasOwn(sourceBlock, spanKey)) {
          const sourceSpan = (sourceBlock as Record<string, unknown>)[spanKey];

          if (next[spanKey] !== sourceSpan) {
            next[spanKey] = sourceSpan;
            changed = true;
          }
        } else if (Object.hasOwn(next, spanKey)) {
          delete next[spanKey];
          changed = true;
        }
      }

      return changed ? (next as Descendant) : replacement;
    });
  }

  if (
    !canPlaceBlocksAtPath(state.schema, firstPath, nextReplacements, {
      removing: blocks.map(([, path]) => getDefined(path.at(-1))),
      root,
    })
  ) {
    return null;
  }

  const point: Point = {
    offset: textEntry[0].text.length,
    path: [...parentPath, index + nextReplacements.length - 1, ...textEntry[1]],
    ...(publicRoot ? { root: publicRoot } : {}),
  };

  return {
    index,
    keys: blocks.map(([block]) => state.key(block)),
    parentPath,
    replacements: nextReplacements,
    root: publicRoot,
    selection: { anchor: point, focus: point, kind: 'text' },
  };
};

export const replaceSelectedBlocks = (
  transaction: EditorTransactionSpecBuilder,
  replacement: SelectedBlocksReplacement
) => {
  for (const key of replacement.keys.slice(1).toReversed()) {
    transaction.nodes.remove({ at: key });
  }
  transaction.nodes.replaceChildren(replacement.replacements, {
    at: replacement.parentPath,
    count: 1,
    index: replacement.index,
    ...(replacement.root ? { root: replacement.root } : {}),
    newSelection: replacement.selection,
  });
};
