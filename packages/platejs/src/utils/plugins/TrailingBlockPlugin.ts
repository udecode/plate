import {
  canPlaceBlocksAtPath,
  type Descendant,
  editorCommands,
  type EditorSchemaElement,
  type Element,
  ElementApi,
  getEditorUpdateRoot,
  hasNonWritableAt,
  NodeApi,
  type NodeMatch,
  type Path,
  PathApi,
  type Point,
  SelectionApi,
  TextApi,
} from '../../facade';
import type { PluginReference } from '../../lib/plugin';
import { definePlugin } from '../../lib/plugin/definePlugin';
import { BaseParagraphPlugin } from '../../lib/plugins/paragraph/BaseParagraphPlugin';
import { PLUGINS } from '../plate-keys';
import {
  isPlainTrailingBlock,
  resolveTrailingBlockType,
} from './resolveTrailingBlockType.internal';

type SchemaElementReader = (type: string) => EditorSchemaElement | null;

const findTrailingGrid = (
  node: Element,
  path: Path,
  readElement: SchemaElementReader
): readonly [Element, Path] | null => {
  let current = node;
  const currentPath = [...path];

  while (true) {
    const info = readElement(current.type);

    if (info?.structure?.kind === 'grid') {
      return [current, currentPath];
    }

    if (
      !info ||
      info.behavior.isolating ||
      info.behavior.void ||
      info.behavior.atom ||
      info.behavior.readOnly ||
      current.children.length === 0
    ) {
      return null;
    }

    const lastIndex = current.children.length - 1;
    const lastChild = current.children[lastIndex];

    if (!ElementApi.isElement(lastChild)) return null;

    current = lastChild;
    currentPath.push(lastIndex);
  }
};

const findLastWritableGridPoint = (
  node: Element,
  path: Path,
  readElement: SchemaElementReader
): Point | null => {
  const info = readElement(node.type);

  if (
    !info ||
    info.behavior.void ||
    info.behavior.atom ||
    info.behavior.readOnly
  ) {
    return null;
  }

  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const child = node.children[i];
    const childPath = [...path, i];

    if (TextApi.isText(child)) {
      return { offset: child.text.length, path: childPath };
    }

    if (ElementApi.isElement(child)) {
      const point = findLastWritableGridPoint(child, childPath, readElement);

      if (point) return point;
    }
  }

  return null;
};

/** Configuration state for `TrailingBlockPlugin`. */
export type TrailingBlockPluginState = {
  /** Match the last node before inserting the trailing block. */
  match: NodeMatch<Descendant> | null;
  /** Descriptor of the trailing block plugin. */
  type: PluginReference;
};

const DEFAULT_TRAILING_BLOCK_STATE: TrailingBlockPluginState = {
  match: null,
  type: BaseParagraphPlugin,
};

/** Ensures the active document root ends with a trailing block. */
export const TrailingBlockPlugin = definePlugin(PLUGINS.trailingBlock, {
  initialState: DEFAULT_TRAILING_BLOCK_STATE,
  corrections: [
    {
      event: 'children',
      query: 'root',
      correct({ editor, tx }) {
        // Remote sync and history replay must mirror the confirmed document without inventing unsynced trailing blocks.
        if (tx.tags.has('collaboration') || tx.tags.has('historic')) return;

        const { match, type } = editor.plugin(TrailingBlockPlugin).store.get();
        const trailingType = resolveTrailingBlockType(editor, type);

        if (!trailingType) return;

        const lastChild =
          tx.nodes.children().length > 0
            ? tx.nodes.last([], { level: 0 })
            : undefined;
        const lastChildNode = lastChild?.[0];
        const lastChildType = ElementApi.isElement(lastChildNode)
          ? lastChildNode.type
          : undefined;

        if (
          !lastChildNode ||
          (lastChildType !== trailingType &&
            (!match ||
              (NodeApi.isDescendant(lastChildNode) &&
                NodeApi.matches(lastChildNode, match, lastChild[1]))))
        ) {
          const at = lastChild ? PathApi.next(lastChild[1]) : [0];
          const block = tx.schema.create(trailingType);

          if (
            canPlaceBlocksAtPath(tx.schema, at, [block], {
              root: getEditorUpdateRoot(editor),
            })
          ) {
            tx.nodes.insert(block, { at });
          }
        }
      },
    },
  ],
}).extend(({ editor, store }) => ({
  commands: ({ handle }) => [
    handle(editorCommands.delete, ({ input, state }) => {
      if (input.direction !== 'backward') return false;

      const selection = state.selection();

      if (!selection || !state.selection.isCollapsed()) return false;

      const { match, type } = store.get();
      const trailingType = resolveTrailingBlockType(editor, type);

      if (!trailingType) return false;

      const selectionRoot = SelectionApi.root(selection);
      const children = selectionRoot
        ? state.root(selectionRoot)
        : state.children();

      if (children.length < 2) return false;

      const lastIndex = children.length - 1;
      const lastNode = children[lastIndex];
      const prevNode = children[lastIndex - 1];

      if (
        !ElementApi.isElement(lastNode) ||
        !ElementApi.isElement(prevNode) ||
        !isPlainTrailingBlock(lastNode, trailingType) ||
        isPlainTrailingBlock(prevNode, trailingType) ||
        !state.nodes.isEmpty(lastNode)
      ) {
        return false;
      }

      const prevPath = [lastIndex - 1];

      if (match && !NodeApi.matches(prevNode, match, prevPath)) {
        return false;
      }

      const lastTarget = selectionRoot ? state.key(lastNode) : [lastIndex];

      if (
        !state.points.isStart(selection.anchor, lastTarget) ||
        hasNonWritableAt(editor, selection, { root: selectionRoot })
      ) {
        return false;
      }

      const readElement = (elementType: string) =>
        state.schema.element(elementType);
      const grid = findTrailingGrid(prevNode, prevPath, readElement);

      if (!grid) return false;

      const landing = findLastWritableGridPoint(grid[0], grid[1], readElement);

      if (!landing) return false;

      const target = selectionRoot
        ? { ...landing, root: selectionRoot }
        : landing;

      // Keep the required trailing block in place instead of deleting and immediately
      // recreating it via correction, which would add a spurious undo/suggestion step.
      return state.transaction((tx) => {
        tx.selection.set({ anchor: target, focus: target });
      });
    }),
  ],
}));
