import type { Descendant, ElementNode, Transaction } from '../../core';
import { definePlugin as defineLeafPlugin } from '../../core/define-plugin';
import {
  type BlockUpsertOptions,
  canRetype,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';

/** Headless plugin providing paragraph block nodes and reset shortcuts. */
export const ParagraphPlugin =
  /*#__PURE__*/
  defineLeafPlugin({
    key: 'paragraph',
    node: { type: 'paragraph' },
    shortcuts: {
      toggle: {
        handler: ({ editor }) =>
          editor.plugin({ key: 'paragraph' }).update.toggle(),
        keys: ['Mod+Alt+digit0', 'Mod+Shift+digit0'],
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        toggle: () => {
          const root = tx.selection()?.root;
          const targets = selectedBlocks(tx).filter(
            ([block, path]) =>
              block.type === 'summary' || canRetype(tx, path, 'paragraph', root)
          );
          if (!targets.length) return false;
          for (const [block, path] of targets) {
            tx.setNodeProps(
              path,
              block.type === 'summary'
                ? { level: undefined }
                : { level: undefined, type: 'paragraph' },
              root
            );
          }
          return true;
        },
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => {
          const node: ElementNode = {
            ...props,
            children: Array.isArray(props?.children)
              ? (props.children as readonly Descendant[])
              : [{ text: '' }],
            type: 'paragraph',
          };
          return upsertBlockInTx(tx, node, opts);
        },
      };
    },
  });
