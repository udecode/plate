import {
  breakInsert,
  type CodecEntry,
  Delete,
  domElementSpecFacet,
  docxRule,
  type Editor,
  type ElementNode,
  getPlainText,
  htmlRule,
  isElementNode,
  keymap,
  LockPolicyPort,
  nodeSchema,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
  override,
  type Path,
  pathEquals,
  type PluginShortcutBinding,
  type Point,
  pointsEnd,
  pointsStart,
  provide,
  renderStaticFacet,
  selectionGet,
  selectionSet,
  sliceDelete,
  type Transaction,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { defineBuiltinPlugin } from '../core/plugin';
import {
  getTxDraft,
  resolveEditorFromTarget,
  TX_SURFACE_EDITOR,
} from '../core/tx-internal';

/** Void element node forcing a manual page break after its position. */
export interface PageBreakElement extends ElementNode {
  readonly children: readonly [{ readonly text: '' }];
  readonly type: 'page_break';
}
/** Options for inserting a manual page break block. */
export interface PageBreakInsertOptions {
  readonly at?: Path;
  readonly root?: string;
  readonly select?: boolean;
}
/** Configuration options for `PageBreakPlugin`. */
export interface PageBreakPluginOptions {
  readonly shortcuts?: false | Readonly<Record<string, PluginShortcutBinding>>;
  readonly [key: string]: unknown;
}

const PAGE_BREAK_TYPE = 'page_break' as const;
const PAGE_BREAK_STYLE = 'break-after: page; page-break-after: always;';
const createBreak = (): PageBreakElement => ({
  children: [{ text: '' }],
  type: PAGE_BREAK_TYPE,
});
const normRoot = (r?: string) => (r === 'main' ? undefined : r);
const eqPt = (a?: Point | null, b?: Point | null) =>
  Boolean(a && b && a.offset === b.offset && pathEquals(a.path, b.path));
const emptyPara = (tx: Transaction, at: Path): ElementNode => {
  const c = tx.schema.createDefaultChild({ at });
  return c && isElementNode(c)
    ? c
    : { children: [{ text: '' }], type: 'paragraph' };
};
const selectEdge = (
  tx: Transaction,
  path: Path,
  root: string | undefined,
  end = false
) => {
  const pt = end ? pointsEnd(tx, path, root) : pointsStart(tx, path, root);
  if (pt) selectionSet(tx, pt);
};

function insertPageBreakTx(
  tx: Transaction,
  editor: Editor | undefined,
  opts?: PageBreakInsertOptions
): boolean {
  if (!tx.schema.canInsert('root', PAGE_BREAK_TYPE)) return false;
  const lock = editor?.getPort?.(LockPolicyPort);
  const sel = tx.selection();
  const root = normRoot(
    opts?.root ??
      (sel && 'root' in sel && typeof sel.root === 'string'
        ? sel.root
        : undefined) ??
      editor?.state.root
  );
  const select = opts?.select !== false;
  const insertAt = (idx: number) => {
    nodesInsert(tx, [createBreak()], { at: [idx], root });
    const nextPath: Path = [idx + 1];
    const node = nodesGet(tx, nextPath, root)?.[0];
    if (
      !isElementNode(node) ||
      node.locked ||
      tx.schema.isVoid(node) ||
      tx.schema.getElementBehavior(node).readOnly ||
      lock?.isPathLocked(nextPath, root)
    ) {
      nodesInsert(tx, [emptyPara(tx, nextPath)], { at: nextPath, root });
    }
    if (select) selectEdge(tx, nextPath, root);
    return true;
  };
  if (opts?.at !== undefined) {
    const [idx] = opts.at;
    return idx !== undefined && idx >= 0 && !lock?.isPathLocked([idx], root)
      ? insertAt(idx)
      : false;
  }
  if (sel?.kind === 'node') {
    const top = sel.paths.at(-1)?.[0];
    return top !== undefined && !lock?.isPathLocked([top], root)
      ? insertAt(top + 1)
      : false;
  }
  const initBlk =
    sel?.kind === 'text' ? nodesBlock(tx, { at: sel.anchor, root }) : null;
  const topIdx = initBlk?.[1][0];
  if (
    !sel ||
    sel.kind !== 'text' ||
    !initBlk ||
    topIdx === undefined ||
    lock?.isPathLocked([topIdx], root)
  ) {
    return false;
  }
  if (initBlk[1].length > 1) return insertAt(topIdx + 1);
  if (!eqPt(sel.anchor, sel.focus)) sliceDelete(tx);
  const post = tx.selection();
  const blkEntry =
    post?.kind === 'text' ? nodesBlock(tx, { at: post.anchor, root }) : null;
  if (!post || post.kind !== 'text' || !blkEntry || blkEntry[1].length !== 1) {
    return false;
  }
  const [blk, [idx]] = blkEntry;
  if (idx === undefined || lock?.isPathLocked([idx], root)) return false;
  if (tx.schema.isVoid(blk)) return insertAt(idx + 1);
  if (
    blk.type === 'paragraph' &&
    !blk.listType &&
    !blk.indent &&
    !blk.pageBreakBefore &&
    !blk.pageBreakAfter &&
    getPlainText(blk.children) === ''
  ) {
    nodesReplaceChildren(tx, [createBreak(), emptyPara(tx, [idx + 1])], {
      at: [],
      count: 1,
      index: idx,
      root,
    });
    if (select) selectEdge(tx, [idx + 1], root);
    return true;
  }
  if (eqPt(post.anchor, pointsStart(tx, [idx], root))) {
    nodesInsert(tx, [createBreak()], { at: [idx], root });
    if (select) selectEdge(tx, [idx + 1], root);
    return true;
  }
  if (eqPt(post.anchor, pointsEnd(tx, [idx], root))) return insertAt(idx + 1);
  const { pageBreakAfter: hadAfter, pageBreakBefore: hadBefore } = blk;
  breakInsert(tx);
  if (hadAfter === true) {
    nodesSet(tx, { pageBreakAfter: undefined }, { at: [idx], root });
    nodesSet(tx, { pageBreakAfter: true }, { at: [idx + 1], root });
  }
  if (hadBefore === true) {
    nodesSet(tx, { pageBreakBefore: undefined }, { at: [idx + 1], root });
  }
  nodesInsert(tx, [createBreak()], { at: [idx + 1], root });
  if (select) selectEdge(tx, [idx + 2], root);
  return true;
}

/** Inserts a manual `page_break` block at the current selection or specified path. */
export function pageBreakInsert(
  target: Editor | Transaction,
  opts?: PageBreakInsertOptions
): boolean {
  if (!('tx' in target)) {
    const ed =
      (target as unknown as Record<symbol, Editor | undefined>)[
        TX_SURFACE_EDITOR
      ] ?? (getTxDraft(target)?.params.editor as Editor | undefined);
    return insertPageBreakTx(target, ed, opts);
  }
  let ok = false;
  const commit = target.tx((tx) => {
    ok = insertPageBreakTx(tx, target, opts);
  });
  return commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
    ? false
    : ok;
}

/** Headless plugin providing manual `page_break` void blocks, `Mod+Enter`, Backspace deletion, HTML, and DOCX codecs. */
export const PageBreakPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<PageBreakPluginOptions>({
    build: ({ options }) => [
      nodeSchema({ type: PAGE_BREAK_TYPE, void: true }, PAGE_BREAK_TYPE),
      provide(domElementSpecFacet, {
        renderer: () => ({
          attrs: {
            'data-editor-page-break': 'true',
            'data-editor-page-break-after': 'true',
          },
          style: { breakAfter: 'page', pageBreakAfter: 'always' },
          tag: 'div',
          void: true,
        }),
        type: PAGE_BREAK_TYPE,
      }),
      provide(renderStaticFacet, {
        options,
        render: () =>
          `<div data-editor-page-break="true" data-editor-page-break-after="true" style="${PAGE_BREAK_STYLE}"></div>`,
        type: PAGE_BREAK_TYPE,
      }),
      htmlRule(PAGE_BREAK_TYPE, {
        decode: ({
          element,
          preserve,
        }: {
          element: Pick<Element, 'hasAttribute' | 'textContent'>;
          preserve: (...attrs: string[]) => void;
        }) => {
          if (
            !element.hasAttribute('data-editor-html-page-break') &&
            !element.hasAttribute('data-editor-page-break') &&
            (element.textContent ?? '').trim()
          ) {
            return undefined;
          }
          preserve(
            'data-editor-html-page-break',
            'data-editor-page-break',
            'data-editor-page-break-after',
            'style'
          );
          return createBreak();
        },
        encode: () => ({
          attributes: {
            'data-editor-html-page-break': 'true',
            style: PAGE_BREAK_STYLE,
          },
          tag: 'div',
        }),
        match: [
          { attributes: { 'data-editor-html-page-break': true } },
          { attributes: { 'data-editor-page-break': true } },
          { styles: { breakAfter: /^page$/i }, tag: 'div' },
          { styles: { pageBreakAfter: /^always$/i }, tag: 'div' },
        ],
        priority: 20,
      } as unknown as CodecEntry),
      docxRule(PAGE_BREAK_TYPE, {
        decode: createBreak,
        encode: () => ({ kind: 'pageBreak' }),
        node: 'pageBreak',
      } as unknown as CodecEntry),
      ...(options.shortcuts === false
        ? []
        : [
            keymap(PAGE_BREAK_TYPE, {
              'Mod+Enter': {
                handler: ({ editor }: { readonly editor: Editor }) => {
                  const sel = selectionGet(editor);
                  const entry =
                    sel?.kind === 'text' &&
                    (!sel.root ||
                      sel.root === 'main' ||
                      sel.root.startsWith('tab:'))
                      ? nodesBlock(editor, {
                          at: sel.anchor,
                          root: normRoot(sel.root),
                        })
                      : null;
                  return Boolean(
                    entry &&
                    entry[1].length === 1 &&
                    entry[0].type !== 'codeBlock' &&
                    !editor.state.schema.isVoid(entry[0]) &&
                    pageBreakInsert(editor)
                  );
                },
                keys: 'mod+enter',
                priority: 10,
              },
              ...options.shortcuts,
            }),
          ]),
      override(Delete, ({ input, next, tx }) => {
        if (input?.at !== undefined) return next();
        const editor = resolveEditorFromTarget(tx);
        const sel = tx.selection() ?? (editor ? selectionGet(editor) : null);
        if (sel?.kind !== 'text' || !eqPt(sel.anchor, sel.focus)) return next();
        const root = normRoot(sel.root);
        const blk = nodesBlock(tx, { at: sel.anchor, root });
        const idx = blk?.[1].length === 1 ? blk[1][0] : undefined;
        const fwd = input?.direction === 'forward';
        const targetIdx = idx !== undefined ? (fwd ? idx + 1 : idx - 1) : -1;
        if (
          !blk ||
          idx === undefined ||
          targetIdx < 0 ||
          !eqPt(
            sel.anchor,
            fwd ? pointsEnd(tx, blk[1], root) : pointsStart(tx, blk[1], root)
          ) ||
          nodesGet(tx, [targetIdx], root)?.[0]?.type !== PAGE_BREAK_TYPE ||
          editor?.getPort?.(LockPolicyPort)?.isPathLocked([targetIdx], root)
        ) {
          return next();
        }
        nodesReplaceChildren(tx, [], {
          at: [],
          count: 1,
          index: targetIdx,
          root,
        });
        selectEdge(tx, [fwd ? idx : targetIdx], root, fwd);
        return true;
      }),
    ],
    key: PAGE_BREAK_TYPE,
    options: { shortcuts: undefined },
  });
