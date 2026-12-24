import type { Descendant, Editor, Path, Transaction } from '../../core';
import { definePlugin as defineLeafPlugin } from '../../core/define-plugin';
import { nodesById, nodesGet } from '../../core/queries/nodes';
import { pathSetProps } from '../../core/verbs/path-ops';
import { nodesRemove } from '../../core/verbs/remove';
import {
  type BlockUpsertOptions,
  canRetype,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';

/** Target location options for removing a paragraph block. */
export interface ParagraphRemoveOptions {
  readonly at?: Path | { readonly id: string };
  readonly root?: string;
}

const toggleParagraphInTx = (tx: Transaction): boolean => {
  const root = tx.selection()?.root;
  let ok = false;
  for (const [block, path] of selectedBlocks(tx)) {
    const isSummary = block.type === 'summary';
    if (isSummary || canRetype(tx, path, 'paragraph', root)) {
      pathSetProps(
        tx,
        path,
        isSummary
          ? { level: undefined }
          : { level: undefined, type: 'paragraph' },
        root
      );
      ok = true;
    }
  }
  return ok;
};

const upsertParagraphInTx = (
  tx: Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean =>
  upsertBlockInTx(
    tx,
    {
      ...props,
      children: Array.isArray(props?.children)
        ? (props.children as readonly Descendant[])
        : [{ text: '' }],
      type: 'paragraph',
    },
    opts
  );

/** Converts selected blocks into paragraph blocks on `target`. */
export function paragraphToggle(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, toggleParagraphInTx);
}

/** Inserts or upserts a paragraph block on `target`. */
export function paragraphUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => upsertParagraphInTx(tx, props, opts));
}

/** Removes the targeted paragraph block from `target`. */
export function paragraphRemove(
  target: Editor | Transaction,
  opts?: ParagraphRemoveOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const at = opts?.at;
    let resolvedPath: Path | undefined;
    let resolvedRoot = opts?.root;
    if (Array.isArray(at)) {
      resolvedPath = at;
    } else if (
      at &&
      typeof at === 'object' &&
      'id' in at &&
      typeof at.id === 'string'
    ) {
      const found = nodesById(editor, at.id, resolvedRoot);
      if (!found) return false;
      resolvedPath = found.path;
      resolvedRoot = found.root ?? resolvedRoot;
    } else {
      return false;
    }
    const existing = nodesGet(tx, resolvedPath, resolvedRoot)?.[0];
    if (!existing || !('type' in existing) || existing.type !== 'paragraph') {
      return false;
    }
    nodesRemove(tx, {
      at: resolvedPath,
      ...(resolvedRoot !== undefined ? { root: resolvedRoot } : {}),
    });
    return true;
  });
}

/** Headless plugin providing paragraph block nodes and reset shortcuts. */
export const ParagraphPlugin =
  /*#__PURE__*/
  defineLeafPlugin({
    key: 'paragraph',
    node: { type: 'paragraph' },
    shortcuts: {
      toggle: {
        handler: ({ editor }) => {
          let ok = false;
          editor.tx((tx) => {
            ok = toggleParagraphInTx(tx);
          });
          return ok;
        },
        keys: ['Mod+Alt+digit0', 'Mod+Shift+digit0'],
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        toggle: (): boolean => toggleParagraphInTx(tx),
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => upsertParagraphInTx(tx, props, opts),
      };
    },
  });
