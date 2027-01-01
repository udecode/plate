import {
  blocksIn,
  byId,
  definePlugin,
  type Editor,
  elementOf,
  isElementNode,
  type Json,
  keymap,
  type NodeJSON,
  type NodeKey,
  removeNode,
  setBlock,
  setProps,
  type Transaction,
} from '../../core';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  upsertBlockInTx,
} from './block-utils';

/** Target location options for removing a paragraph block. */
export interface ParagraphRemoveOptions {
  readonly at?: NodeKey | { readonly id: string };
  readonly root?: string;
}

/** Converts selected blocks into paragraph blocks on `target`. */
export function paragraphToggle(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => {
    const blocks = blocksIn(tx);
    if (!blocks.length) return false;
    let changed = false;
    for (const block of [...blocks].reverse()) {
      if (block.node.type === 'summary') {
        setProps(tx, block.key, { level: null });
        changed = true;
      } else if (block.node.type !== 'paragraph') {
        setBlock(
          tx,
          { type: 'paragraph' },
          {
            anchor: {
              pos: block.start,
              assoc: 1,
              ...(block.root ? { root: block.root } : {}),
            },
            focus: {
              pos: block.end,
              assoc: -1,
              ...(block.root ? { root: block.root } : {}),
            },
          }
        );
        changed = true;
      }
    }
    return changed;
  });
}

/** Inserts or upserts a paragraph block on `target`. */
export function paragraphUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) =>
    upsertBlockInTx(
      tx,
      {
        ...props,
        children: Array.isArray(props?.children)
          ? (props.children as readonly NodeJSON[])
          : [{ text: '' }],
        type: 'paragraph',
      },
      opts
    )
  );
}

/** Removes the targeted paragraph block from `target`. */
export function paragraphRemove(
  target: Editor | Transaction,
  opts?: ParagraphRemoveOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const at = opts?.at;
    const key =
      typeof at === 'string'
        ? at
        : at && typeof at === 'object' && 'id' in at
          ? byId(tx, at.id, opts?.root)
          : null;
    if (!key) return false;
    const existing = elementOf(tx, key);
    if (
      !existing ||
      !isElementNode(existing.node) ||
      existing.node.type !== 'paragraph'
    ) {
      return false;
    }
    removeNode(tx, key);
    return true;
  });
}

/** Options for the paragraph plugin. */
export interface ParagraphPluginOptions {
  readonly enabled?: boolean;
}

/**
 * Headless plugin providing paragraph reset shortcuts.
 * Paragraph itself is built into the core default schema so bare bundles avoid schema compilation overhead.
 */
export const ParagraphPlugin =
  /*#__PURE__*/
  definePlugin<ParagraphPluginOptions>({
    build: () => [
      keymap('paragraph', {
        toggle: {
          handler: ({ editor }) => paragraphToggle(editor),
          keys: ['mod+alt+digit0', 'mod+shift+digit0'],
        },
      }),
    ],
    key: 'paragraph',
  });
