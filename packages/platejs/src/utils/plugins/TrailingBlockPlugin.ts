import {
  canPlaceBlocksAtPath,
  type Descendant,
  ElementApi,
  getEditorUpdateRoot,
  NodeApi,
  type NodeMatch,
  PathApi,
} from '../../facade';
import type { PluginReference } from '../../lib/plugin';
import { definePlugin } from '../../lib/plugin/definePlugin';
import { BaseParagraphPlugin } from '../../lib/plugins/paragraph/BaseParagraphPlugin';
import { PLUGINS } from '../plate-keys';
import { resolveTrailingBlockType } from './resolveTrailingBlockType.internal';

/** Configuration state for `TrailingBlockPlugin`. */
export type TrailingBlockPluginState = {
  /** Match the last node before inserting the trailing block. */
  match: NodeMatch<Descendant> | null;
  /** Descriptor of the trailing block plugin. */
  type: PluginReference;
};

/** Ensures the active document root ends with a trailing block. */
export const TrailingBlockPlugin = definePlugin(PLUGINS.trailingBlock, {
  initialState: (): TrailingBlockPluginState => ({
    match: null,
    type: BaseParagraphPlugin,
  }),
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
});
