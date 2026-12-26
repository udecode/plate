import {
  blockNodeSchema,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  keymapFacet,
  type Path,
  pathCompare,
  provide,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { nodesById, nodesGet } from '../../core/queries/nodes';
import { resolveSelectionRoot } from '../../core/selection-root';
import { nodesRemove } from '../../core/verbs/remove';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  upsertBlockInTx,
} from './block-utils';

/** Target location options for removing a paragraph block. */
export interface ParagraphRemoveOptions {
  readonly at?: Path | { readonly id: string };
  readonly root?: string;
}

/** Converts selected blocks into paragraph blocks on `target`. */
export function paragraphToggle(target: Editor | Transaction): boolean {
  if ('tx' in target) {
    let ok = false;
    return (
      target.tx((tx) => {
        ok = paragraphToggle(tx);
      }) !== null && ok
    );
  }
  const sel = target.selection();
  if (sel?.kind !== 'node' && sel?.kind !== 'text') return false;
  const root = resolveSelectionRoot(sel);
  const doc = target.getValue();
  const sc = target.schema;
  const at = (p: Path) => getNodeAtDoc(doc, p, root);
  const isBlk = (n: Descendant): n is ElementNode =>
    isElementNode(n) && !sc.isInline(n);
  let ok = false;
  const apply = (block: ElementNode, path: Path) => {
    const sum = block.type === 'summary';
    const par = !sum && path.length > 1 && at(path.slice(0, -1));
    if (
      sum ||
      sc.canInsert(isElementNode(par) ? par.type : 'root', 'paragraph', root)
    ) {
      target.setNodeProps(
        path,
        sum ? { level: undefined } : { level: undefined, type: 'paragraph' },
        root
      );
      ok = true;
    }
  };
  if (sel.kind === 'node') {
    for (const p of sel.paths) {
      const n = at(p);
      if (n && isBlk(n)) apply(n, p);
    }
    return ok;
  }
  const ap = sel.anchor.path;
  const fp = sel.focus.path;
  const [a, b] = pathCompare(ap, fp) <= 0 ? [ap, fp] : [fp, ap];
  const walk = (nodes: readonly Descendant[], pre: Path) => {
    const d = pre.length + 1;
    const lo = a.slice(0, d);
    const up = b.slice(0, d);
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...pre, i];
      if (!isBlk(n) || pathCompare(p, lo) < 0 || pathCompare(p, up) > 0) {
        continue;
      }
      if (n.children.some(isBlk)) walk(n.children, p);
      else apply(n, p);
    }
  };
  walk(target.children(root), []);
  return ok;
}

/** Inserts or upserts a paragraph block on `target`. */
export function paragraphUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) =>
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
    )
  );
}

/** Removes the targeted paragraph block from `target`. */
export function paragraphRemove(
  target: Editor | Transaction,
  opts?: ParagraphRemoveOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const at = opts?.at;
    const found =
      at && !Array.isArray(at) && 'id' in at && typeof at.id === 'string'
        ? nodesById(editor, at.id, opts?.root)
        : null;
    const path = Array.isArray(at) ? at : found?.path;
    const root = found?.root ?? opts?.root;
    const existing = path && nodesGet(tx, path, root)?.[0];
    if (!isElementNode(existing) || existing.type !== 'paragraph') return false;
    nodesRemove(tx, { at: path, ...(root !== undefined ? { root } : {}) });
    return true;
  });
}

/** Options for the paragraph plugin. */
export interface ParagraphPluginOptions {
  readonly enabled?: boolean;
}

/** Headless plugin providing paragraph block nodes and reset shortcuts. */
export const ParagraphPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<ParagraphPluginOptions>({
    build: () => {
      const toggle = ({ editor }: { readonly editor: Editor }) =>
        paragraphToggle(editor);
      return [
        blockNodeSchema({ type: 'paragraph' }, 'paragraph'),
        provide(keymapFacet, {
          pluginKey: 'paragraph',
          shortcuts: {
            toggle: {
              handler: toggle,
              keys: ['Mod+Alt+digit0', 'Mod+Shift+digit0'],
            },
          },
        }),
      ];
    },
    key: 'paragraph',
  });
