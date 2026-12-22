import {
  definePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type Path,
  type Point,
  type Transaction,
} from '../../core';
import { type BlockUpsertOptions, nextSiblingPath } from './block-utils';

/** Headless plugin providing horizontal rule divider void blocks. */
export const HorizontalRulePlugin =
  /*#__PURE__*/
  definePlugin({
    dom: { element: () => ({ tag: 'hr', void: true }) },
    key: 'horizontalRule',
    node: { type: 'horizontalRule', void: true },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor | undefined;
      return {
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => {
          const node: ElementNode = {
            ...props,
            children: [{ text: '' }],
            type: 'horizontalRule',
          };
          const currentBlock =
            !opts?.after && !opts?.before && !opts?.at
              ? tx.nodes.block()
              : undefined;
          if (!tx.selection() && !opts?.at && !opts?.before && !opts?.after) {
            return false;
          }
          const defaultType = (
            editor?.kit.schemaConfig?.root as { default?: { type: string } }
          )?.default?.type;
          if (
            currentBlock &&
            (tx.schema.rootMax === 1 ||
              (defaultType &&
                tx.schema.getElementBehavior(defaultType).readOnly)) &&
            currentBlock[1].length === 1
          ) {
            if (getPlainText(currentBlock[0].children)) return false;
            tx.setNodeProps(
              currentBlock[1],
              { ...props, type: 'horizontalRule' },
              opts?.root
            );
            return true;
          }
          const inserted = tx.blocks.insert(node, {
            ...(currentBlock ? { after: currentBlock[1] } : {}),
            replaceEmpty: true,
            ...opts,
            select: false,
          });
          if (inserted === false || inserted === undefined) return false;
          if (
            !opts?.select ||
            !Array.isArray(inserted) ||
            inserted.length === 0
          ) {
            return true;
          }
          const hrPath = inserted as Path;
          const sel = tx.selection();
          const rawRoot =
            opts.root ??
            (sel && 'root' in sel && typeof sel.root === 'string'
              ? sel.root
              : undefined);
          const targetRoot =
            rawRoot === undefined || rawRoot === 'main' ? undefined : rawRoot;
          const nextPath = nextSiblingPath(hrPath);
          const nextEntry = tx.nodes.get(nextPath, targetRoot);
          const nextNode = nextEntry?.[0];
          const isEmptyReplaceableTextBlock = Boolean(
            nextNode &&
            isElementNode(nextNode) &&
            !nextNode.locked &&
            !tx.schema.isVoid(nextNode) &&
            !tx.schema.getElementBehavior(nextNode).readOnly &&
            !editor
              ?.getPort?.(LockPolicyPort)
              ?.isPathLocked(nextPath, targetRoot) &&
            nextNode.children.length > 0 &&
            nextNode.children.every(isTextNode) &&
            getPlainText(nextNode.children) === ''
          );
          if (!isEmptyReplaceableTextBlock) {
            const parentPath = hrPath.slice(0, -1);
            const nextIdx = (hrPath.at(-1) ?? 0) + 1;
            tx.insertNodes(
              parentPath,
              nextIdx,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              targetRoot
            );
          }
          const pt: Point = {
            offset: 0,
            path: [...nextPath, 0],
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          };
          tx.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
          return true;
        },
      };
    },
  });
