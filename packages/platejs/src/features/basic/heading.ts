import {
  AuthoredPolicyPort,
  definePlugin,
  type Editor,
  getPlainText,
  isElementNode,
  type Path,
  pathEquals,
  SelectionApi,
  type Transaction,
} from '../../core';
import { comparePoints } from '../../core/clone';
import {
  type BlockUpsertOptions,
  canRetype,
  nextSiblingPath,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';

const clampHeadingLevel = (raw: unknown): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.floor(n))) : 1;
};

/** Set or toggle a common heading level across the selected blocks. */
const BaseHeading =
  /*#__PURE__*/
  definePlugin({
    commands: ({ editor }) => ({
      setHeading: (path: Path, level: 1 | 2 | 3 | 4 | 5 | 6) => {
        editor.tx((tx) =>
          tx.plugin({ key: 'heading' }).setLevel(level, { at: path })
        );
      },
    }),
    dom: {
      element: (el) => ({
        tag: /^h[1-6]$/.test(el.type)
          ? el.type
          : `h${clampHeadingLevel(el.level)}`,
      }),
    },
    initialState: () => ({
      levels: [1, 2, 3, 4, 5, 6] as ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6>,
    }),
    key: 'heading',
    node: { type: 'heading' },
    read: ({ editor }) => ({
      canSetLevel: (level: number) =>
        editor.can((tx) => tx.plugin({ key: 'heading' }).setLevel(level)),
      isActive: (opts?: { readonly level?: number }) => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const above = editor.read.nodes.above({
          at: sel.anchor.path,
          root: sel.root,
          type: 'heading',
        });
        if (above) {
          if (opts?.level !== undefined) {
            return above[0].level === opts.level;
          }
          return true;
        }
        const summaryAbove = editor.read.nodes.above({
          at: sel.anchor.path,
          root: sel.root,
          type: 'summary',
        });
        if (summaryAbove && typeof summaryAbove[0].level === 'number') {
          if (opts?.level !== undefined) {
            return summaryAbove[0].level === opts.level;
          }
          return true;
        }
        return false;
      },
      level: (node: unknown): number | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        const el = node as {
          readonly level?: unknown;
          readonly type?: unknown;
        };
        if (typeof el.type !== 'string') return undefined;
        if (el.type === 'heading') {
          const raw = Number(el.level);
          return Number.isFinite(raw) && raw >= 1 && raw <= 6
            ? Math.floor(raw)
            : 1;
        }
        if (el.type === 'summary') {
          const raw = Number(el.level);
          return Number.isFinite(raw) && raw >= 1 && raw <= 6
            ? Math.floor(raw)
            : undefined;
        }
        const match = /^h([1-6])$/.exec(el.type);
        return match ? Number(match[1]) : undefined;
      },
    }),
    rules: { merge: { removeEmpty: true } },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor;
      const instance = editor.plugin({ key: 'heading' });
      const { type } = instance.schema;
      const allowed = (level: number) =>
        instance.state.get('levels').includes(level);
      const change = (
        level: number,
        toggle: boolean,
        opts?: { at?: Path; root?: string }
      ) => {
        if (!allowed(level)) return false;
        const selection = tx.selection();
        const root =
          opts?.root ?? (selection ? SelectionApi.root(selection) : undefined);
        const targets = selectedBlocks(tx, opts?.at, root).filter(
          ([block]) => !tx.schema.isVoid(block.type)
        );
        const reset =
          toggle &&
          targets.every(
            ([block]) =>
              (block.type === type || block.type === 'summary') &&
              block.level === level
          );
        const nextType = reset ? 'paragraph' : type;
        const nextLevel = reset ? undefined : level;
        const editable = targets.filter(
          ([block, path]) =>
            block.type === 'summary' ||
            canRetype(tx, path, nextType, root, nextLevel)
        );
        if (
          !editable.length ||
          (!reset && editable.length !== targets.length)
        ) {
          return false;
        }
        for (const [block, path] of editable) {
          tx.setNodeProps(
            path,
            block.type === 'summary'
              ? { level: nextLevel }
              : { level: nextLevel, type: nextType },
            root
          );
        }
        return true;
      };
      type HeadingInsertProps = {
        readonly level?: number;
        readonly [key: string]: unknown;
      };
      const insert = (
        props?: HeadingInsertProps,
        opts?: BlockUpsertOptions
      ) => {
        const level = props?.level ?? 1;
        if (!allowed(level)) return false;
        return upsertBlockInTx(
          tx,
          {
            ...props,
            children: Array.isArray(props?.children)
              ? props.children
              : [{ text: '' }],
            level,
            type,
          },
          opts
        );
      };
      return {
        insert: (props?: HeadingInsertProps, opts?: BlockUpsertOptions) =>
          insert(props, {
            reuse: tx.nodes.block()?.[0].level !== (props?.level ?? 1),
            ...opts,
          }),
        setLevel: (level: number, opts?: { at?: Path; root?: string }) =>
          change(level, false, opts),
        toggle: (opts?: { readonly level?: number } | number) =>
          change(typeof opts === 'number' ? opts : (opts?.level ?? 1), true),
        upsert: insert,
      };
    },
  });

/** Edit heading levels and handle deletion at heading boundaries. */
export const HeadingPlugin =
  /*#__PURE__*/
  BaseHeading.extend(() => ({
    commands: ({ around }) => [
      around('insertBreak', ({ next, tx }) => {
        const before = tx.nodes.block();
        const result = next();
        if (before?.[0].type !== 'heading' || before[1].length !== 1) {
          return result;
        }
        const after = tx.nodes.block();
        const root = tx.selection()?.root;
        if (
          after?.[0].type === 'heading' &&
          pathEquals(after[1], nextSiblingPath(before[1])) &&
          !getPlainText(after[0].children) &&
          canRetype(tx, after[1], 'paragraph', root)
        ) {
          tx.setNodeProps(
            after[1],
            { level: undefined, type: 'paragraph' },
            root
          );
        }
        return result;
      }),
      around('delete', ({ editor, input, next, tx }) => {
        const sel = tx.selection();
        if (
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) ||
          sel.anchor.offset ||
          sel.anchor.path.at(-1)
        ) {
          return next();
        }
        const block = tx.nodes.block();
        if (!block) return next();
        const [node, path] = block;
        if (
          editor
            .getPort(AuthoredPolicyPort)
            ?.reviewOf?.(node)
            ?.marks?.some((mark) => mark.kind === 'join')
        ) {
          return next();
        }
        if (
          path.length === 1 &&
          path[0] > 0 &&
          tx.schema.rootConstraint?.prefix[path[0] - 1]?.type === 'heading'
        ) {
          const prev = tx.nodes.get([path[0] - 1], sel.root)?.[0];
          if (
            prev &&
            isElementNode(prev) &&
            !getPlainText(prev.children) &&
            tx.children(sel.root).length > (tx.schema.rootMin ?? 0)
          ) {
            tx.removeNodes([], path[0], 1, sel.root);
            tx.removeNodes([path[0] - 1], 0, prev.children.length, sel.root);
            tx.insertNodes([path[0] - 1], 0, node.children, sel.root);
            tx.selection.set(tx.points.start([path[0] - 1], sel.root));
            return true;
          }
        }
        if (
          node.type !== 'heading' ||
          !canRetype(tx, path, 'paragraph', sel.root)
        ) {
          return next();
        }
        tx.setNodeProps(
          path,
          { level: undefined, type: 'paragraph' },
          sel.root
        );
        return true;
      }),
    ],
  }));
