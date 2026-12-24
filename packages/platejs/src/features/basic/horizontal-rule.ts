import {
  blocksInsert,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  getPlainText,
  inputRuleFacet,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  nodeSchema,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesSet,
  type Path,
  type PluginInputRule,
  type Point,
  provide,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { defineBuiltinPlugin } from '../../core/plugin';
import type { BaseInputRule } from '../../core/public-types';
import {
  type BlockUpsertOptions,
  nextSiblingPath,
  runBlockUpdate,
} from './block-utils';

/** Inserts or upserts a horizontal rule divider block on `target`. */
export function horizontalRuleUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const node: ElementNode = {
      ...props,
      children: [{ text: '' }],
      type: 'horizontalRule',
    };
    const currentBlock =
      !opts?.after && !opts?.before && !opts?.at ? nodesBlock(tx) : undefined;
    if (!tx.selection() && !opts?.at && !opts?.before && !opts?.after) {
      return false;
    }
    const rawRootDefault = (
      (editor ? EDITOR_INTERNALS.get(editor)?.getSchemaConfig?.() : undefined)
        ?.root as { readonly default?: { readonly type?: string } } | undefined
    )?.default?.type;
    const defaultType =
      tx.schema.rootConstraint?.remainderDefault?.type ?? rawRootDefault;
    if (
      currentBlock &&
      (tx.schema.rootMax === 1 ||
        (defaultType && tx.schema.getElementBehavior(defaultType).readOnly)) &&
      currentBlock[1].length === 1
    ) {
      if (getPlainText(currentBlock[0].children)) return false;
      nodesSet(
        tx,
        { ...props, type: 'horizontalRule' },
        { at: currentBlock[1], root: opts?.root }
      );
      return true;
    }
    const inserted = blocksInsert(tx, node, {
      ...(currentBlock ? { after: currentBlock[1] } : {}),
      replaceEmpty: true,
      ...opts,
      select: false,
    });
    if (inserted === false || inserted === undefined) return false;
    if (!opts?.select || !Array.isArray(inserted) || inserted.length === 0) {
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
    const nextEntry = nodesGet(tx, nextPath, targetRoot);
    const nextNode = nextEntry?.[0];
    const isEmptyReplaceableTextBlock = Boolean(
      nextNode &&
      isElementNode(nextNode) &&
      !nextNode.locked &&
      !tx.schema.isVoid(nextNode) &&
      !tx.schema.getElementBehavior(nextNode).readOnly &&
      !editor?.getPort?.(LockPolicyPort)?.isPathLocked(nextPath, targetRoot) &&
      nextNode.children.length > 0 &&
      nextNode.children.every(isTextNode) &&
      getPlainText(nextNode.children) === ''
    );
    if (!isEmptyReplaceableTextBlock) {
      const parentPath = hrPath.slice(0, -1);
      const nextIdx = (hrPath.at(-1) ?? 0) + 1;
      const parentNode = parentPath.length
        ? nodesGet(tx, parentPath, targetRoot)?.[0]
        : undefined;
      const defaultChild =
        parentNode && isElementNode(parentNode)
          ? (tx.schema.createDefaultChild(parentNode) as
              | ElementNode
              | undefined)
          : (tx.schema.createDefaultChild({ at: [...parentPath, nextIdx] }) as
              | ElementNode
              | undefined);
      const following: ElementNode =
        defaultChild && isElementNode(defaultChild)
          ? defaultChild
          : { children: [{ text: '' }], type: 'paragraph' };
      nodesInsert(tx, [following], {
        at: [...parentPath, nextIdx],
        root: targetRoot,
      });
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
  });
}

/** Inserts a new horizontal rule divider block on `target`. */
export function horizontalRuleInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  if (opts?.before !== undefined && opts.replaceEmpty !== undefined) {
    throw new TypeError('replaceEmpty applies only to an after landing');
  }
  return horizontalRuleUpsert(target, props, { ...opts, reuse: false });
}

/** Headless plugin providing horizontal rule divider void blocks. */
export const HorizontalRulePlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<{
    readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
  }>({
    build: ({ options }) => [
      nodeSchema({ type: 'horizontalRule', void: true }, 'horizontalRule'),
      provide(domElementSpecFacet, {
        renderer: () => ({ tag: 'hr', void: true }),
        type: 'horizontalRule',
      }),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key: 'horizontalRule' },
        })
      ),
    ],
    key: 'horizontalRule',
    options: { inputRules: undefined },
  });
